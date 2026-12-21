use crate::{
    network::ip_info::{cloudflare_exit, IpInfo},
    network::speed_route::{Mode, Path},
    testing::http_tools::speed_client,
};
use futures_util::{stream, StreamExt};
use reqwest::{Client, Url};
use serde::{Deserialize, Serialize};
use std::net::IpAddr;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::State;
use tauri::{AppHandle, Emitter};
use tokio_util::sync::CancellationToken;

const DOMESTIC_LATENCY_URL: &str =
    "https://mirrors.cloud.tencent.com/ubuntu/dists/noble/Release.gpg";
const DOMESTIC_DOWNLOAD_URL: &str = "https://mirrors.cloud.tencent.com/ubuntu/ls-lR.gz";
const DOMESTIC_UPLOAD_URL: &str = "https://la.speedtest.clouvider.net/backend/empty.php";
const OVERSEAS_LATENCY_URL: &str = "https://speed.cloudflare.com/__down?bytes=0";
const OVERSEAS_DOWNLOAD_URL: &str = "https://speed.cloudflare.com/__down";
const OVERSEAS_UPLOAD_URL: &str = "https://speed.cloudflare.com/__up";
const MIN_DOWNLOAD_BYTES: usize = 64 * 1024;

const PROGRESS_EVENT: &str = "speed-test-progress";
const LATENCY_SAMPLES: usize = 20;
const LATENCY_TIMEOUT: Duration = Duration::from_secs(15);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(20);
const UPLOAD_TIMEOUT: Duration = Duration::from_secs(30);
const DOWNLOAD_DURATION: Duration = Duration::from_secs(12);
const DOWNLOAD_LIMIT_BYTES: usize = 64 * 1024 * 1024;
const UPLOAD_BATCH_BYTES: usize = 256 * 1024;
const UPLOAD_BATCHES: usize = 64;
const UPLOAD_CONCURRENCY: usize = 2;

#[derive(Clone, Copy)]
struct SamplePlan {
    streams: Option<usize>,
    download_limit: usize,
    batch_bytes: usize,
    batches: usize,
    interval: Duration,
}

const STANDARD: SamplePlan = SamplePlan {
    streams: None,
    download_limit: DOWNLOAD_LIMIT_BYTES,
    batch_bytes: UPLOAD_BATCH_BYTES,
    batches: UPLOAD_BATCHES,
    interval: Duration::from_millis(60),
};
const LITE: SamplePlan = SamplePlan {
    streams: None,
    download_limit: 4 * 1024 * 1024,
    batch_bytes: 64 * 1024,
    batches: 8,
    interval: Duration::from_millis(30),
};

fn sample_plan(lite: Option<bool>) -> SamplePlan {
    if lite == Some(true) {
        LITE
    } else {
        STANDARD
    }
}

type ProgressCallback = Arc<dyn Fn(f64, u64, Duration) + Send + Sync>;

#[derive(Clone, Copy, Deserialize, Serialize, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum SpeedTestNode {
    Domestic,
    Overseas,
    Beijing,
    Nanjing,
    Wuhan,
    Shenzhen,
    Custom,
}

#[derive(Clone, Copy, Default)]
struct Route {
    mode: Mode,
    source: Option<IpAddr>,
    ipv6: Option<bool>,
    custom: bool,
}

#[derive(Deserialize, Default)]
pub struct SpeedOptions {
    #[serde(default)]
    mode: Mode,
    ipv6: Option<bool>,
    streams: Option<usize>,
    custom: Option<[String; 3]>,
}

impl SpeedOptions {
    fn route(&self, node: SpeedTestNode, source: Option<IpAddr>) -> Route {
        Route {
            source,
            mode: self.mode,
            ipv6: self.ipv6,
            custom: node == SpeedTestNode::Custom,
        }
    }
    fn urls(&self, node: SpeedTestNode) -> Result<(&str, &str, &str), String> {
        if node != SpeedTestNode::Custom {
            return Ok(node.profile());
        }
        let [ping, down, up] = self.custom.as_ref().ok_or("请填写自定义测速地址")?;
        for raw in [ping, down, up] {
            let url = Url::parse(raw).map_err(|_| "自定义节点地址无效")?;
            if url.scheme() != "https"
                || !url.username().is_empty()
                || url.password().is_some()
                || url.fragment().is_some()
            {
                return Err("请输入不含凭据或片段的 HTTPS 地址".into());
            }
        }
        Ok((ping, down, up))
    }
    fn plan(&self, lite: Option<bool>) -> SamplePlan {
        let mut plan = sample_plan(lite);
        plan.streams = self.streams.filter(|n| matches!(n, 2 | 4));
        plan
    }
}

const REGIONS: [SpeedTestNode; 5] = [
    SpeedTestNode::Domestic,
    SpeedTestNode::Beijing,
    SpeedTestNode::Nanjing,
    SpeedTestNode::Wuhan,
    SpeedTestNode::Shenzhen,
];

impl SpeedTestNode {
    fn profile(self) -> (&'static str, &'static str, &'static str) {
        match self {
            Self::Custom => unreachable!("custom endpoints are resolved from options"),
            Self::Beijing => (
                "https://mirrors.tuna.tsinghua.edu.cn/ubuntu/dists/noble/Release.gpg",
                "https://mirrors.tuna.tsinghua.edu.cn/ubuntu/ls-lR.gz",
                DOMESTIC_UPLOAD_URL,
            ),
            Self::Nanjing => (
                "https://mirrors.nju.edu.cn/ubuntu/dists/noble/Release.gpg",
                "https://mirrors.nju.edu.cn/ubuntu/ls-lR.gz",
                DOMESTIC_UPLOAD_URL,
            ),
            Self::Wuhan => (
                "https://mirrors.hust.edu.cn/ubuntu/dists/noble/Release.gpg",
                "https://mirrors.hust.edu.cn/ubuntu/ls-lR.gz",
                DOMESTIC_UPLOAD_URL,
            ),
            Self::Shenzhen => (
                "https://mirrors.sustech.edu.cn/ubuntu/dists/noble/Release.gpg",
                "https://mirrors.sustech.edu.cn/ubuntu/ls-lR.gz",
                DOMESTIC_UPLOAD_URL,
            ),
            Self::Domestic => (
                DOMESTIC_LATENCY_URL,
                DOMESTIC_DOWNLOAD_URL,
                DOMESTIC_UPLOAD_URL,
            ),
            Self::Overseas => (
                OVERSEAS_LATENCY_URL,
                OVERSEAS_DOWNLOAD_URL,
                OVERSEAS_UPLOAD_URL,
            ),
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedProgress {
    pub run_id: String,
    pub stage: &'static str,
    pub elapsed_ms: f64,
    pub bytes: u64,
    pub mbps: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LatencyResult {
    pub exit: Option<IpInfo>,
    pub path: Option<Path>,
    pub latency_ms: f64,
    pub jitter_ms: f64,
    pub samples: usize,
    pub p95_ms: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferResult {
    #[serde(skip)]
    peer: Option<std::net::SocketAddr>,
    pub exit: Option<IpInfo>,
    pub path: Option<Path>,
    pub loaded: Option<LatencyResult>,
    pub mbps: f64,
    pub connections: usize,
    pub warmup_bytes: u64,
    pub bytes: u64,
    pub elapsed_ms: f64,
}

fn rounded(value: f64) -> f64 {
    (value * 100.0).round() / 100.0
}

fn network_error(error: reqwest::Error) -> String {
    if error.is_timeout() {
        "请求超时".to_owned()
    } else {
        format!("网络请求失败：{}", error.without_url())
    }
}

async fn client_for(
    raw: &str,
    timeout: Duration,
    route: Route,
) -> Result<(Client, Url, Path), String> {
    let url = Url::parse(raw).map_err(|_| "测速地址无效".to_owned())?;
    let (client, path) = speed_client(
        &url,
        timeout,
        route.source,
        route.ipv6,
        route.custom,
        route.mode,
    )
    .await?;
    Ok((client, url, path))
}

fn summarize_latency(mut samples: Vec<f64>) -> Result<LatencyResult, String> {
    let count = samples.len();
    if count < 3 {
        return Err(format!("延迟有效样本不足（{count}/{LATENCY_SAMPLES}）"));
    }
    // Jitter depends on arrival order. Sort only after calculating it.
    let jitter = samples.windows(2).map(|p| (p[1] - p[0]).abs()).sum::<f64>() / (count - 1) as f64;
    samples.sort_by(f64::total_cmp);
    let median = (samples[(count - 1) / 2] + samples[count / 2]) / 2.0;
    Ok(LatencyResult {
        exit: None,
        path: None,
        latency_ms: rounded(median),
        p95_ms: rounded(samples[(count * 95).div_ceil(100) - 1]),
        jitter_ms: rounded(jitter),
        samples: count,
    })
}

async fn measure_latency(
    raw: &str,
    route: Route,
    progress: impl Fn(f64, usize),
) -> Result<LatencyResult, String> {
    let (client, url, mut path) = client_for(raw, LATENCY_TIMEOUT, route).await?;
    let mut peer = None;
    let mut exit = None;
    let mut samples = Vec::with_capacity(LATENCY_SAMPLES);
    let deadline = tokio::time::Instant::now() + LATENCY_TIMEOUT;
    // The first successful request warms up DNS/TLS and the connection pool.
    let mut warm = false;
    'requests: for _ in 0..=LATENCY_SAMPLES {
        let started = Instant::now();
        let request = client
            .get(url.clone())
            .header(reqwest::header::CACHE_CONTROL, "no-cache")
            .send();
        let mut response = match tokio::time::timeout_at(deadline, request).await {
            Ok(Ok(response)) => response,
            Ok(Err(e)) if samples.is_empty() => return Err(network_error(e)),
            Ok(Err(_)) => continue,
            Err(_) if samples.len() < 3 => return Err("延迟请求超时".into()),
            Err(_) => break,
        };
        if !response.status().is_success() {
            if samples.len() >= 3 {
                break;
            }
            return Err(format!("节点返回 HTTP {}", response.status().as_u16()));
        }
        let ms = started.elapsed().as_secs_f64() * 1000.0;
        peer = response.remote_addr();
        if let Some(info) = cloudflare_exit(&response, Some(path.clone())) {
            exit = Some(info)
        }
        let mut size = 0;
        loop {
            match tokio::time::timeout_at(deadline, response.chunk()).await {
                Ok(Ok(Some(chunk))) => {
                    size += chunk.len();
                    if size > 512 * 1024 {
                        return Err("延迟节点响应过大".into());
                    }
                }
                Ok(Ok(None)) => break,
                Ok(Err(error)) => return Err(network_error(error)),
                Err(_) if samples.len() < 3 => return Err("延迟请求超时".into()),
                Err(_) => break 'requests,
            }
        }
        if warm {
            samples.push(ms);
            progress(ms, samples.len());
        }
        warm = true;
        if samples.len() == LATENCY_SAMPLES {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let mut result = summarize_latency(samples)?;
    path.describe_peer(route.source, peer).await;
    result.exit = exit;
    result.path = Some(path);
    Ok(result)
}

fn rate(bytes: u64, elapsed: Duration) -> f64 {
    if elapsed.is_zero() {
        return 0.0;
    }
    bytes as f64 * 8.0 / 1_000_000.0 / elapsed.as_secs_f64()
}

async fn measure_download(
    raw: &str,
    route: Route,
    plan: SamplePlan,
    progress: &ProgressCallback,
) -> Result<TransferResult, String> {
    let (client, url, mut path) = client_for(raw, DOWNLOAD_TIMEOUT, route).await?;
    let mut result = tokio::time::timeout(
        DOWNLOAD_TIMEOUT,
        receive_download(client, url, plan, progress),
    )
    .await
    .map_err(|_| "下载请求超时")??;
    path.describe_peer(route.source, result.peer).await;
    result.path = Some(path);
    Ok(result)
}

async fn download_stream(
    client: &Client,
    url: Url,
    limit: usize,
) -> Result<reqwest::Response, String> {
    let request = if url.as_str() == OVERSEAS_DOWNLOAD_URL {
        let mut url = url;
        url.query_pairs_mut()
            .append_pair("bytes", &limit.to_string());
        client.get(url)
    } else {
        client
            .get(url)
            .header(reqwest::header::RANGE, format!("bytes=0-{}", limit - 1))
    };
    let response = request
        .header(reqwest::header::CACHE_CONTROL, "no-cache")
        .header(reqwest::header::ACCEPT_ENCODING, "identity")
        .send()
        .await
        .map_err(network_error)?;
    if !response.status().is_success() {
        return Err(format!("下载节点返回 HTTP {}", response.status().as_u16()));
    }
    if response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.starts_with("text/html"))
    {
        return Err("下载节点返回网页，请检查网络登录状态".into());
    }
    Ok(response)
}

async fn receive_download(
    client: Client,
    url: Url,
    plan: SamplePlan,
    progress: &ProgressCallback,
) -> Result<TransferResult, String> {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let cloudflare = url.as_str() == OVERSEAS_DOWNLOAD_URL;
    let connections = plan.streams.unwrap_or(
        if plan.download_limit == LITE.download_limit || cloudflare {
            2
        } else {
            4
        },
    );
    let quota = (plan.download_limit / connections).min(20 * 1024 * 1024);
    let total = AtomicUsize::new(0);
    let exit = std::sync::OnceLock::new();
    let peer = std::sync::OnceLock::new();
    // Each worker has a hard quota, and dropping the group drops all response streams.
    let workers = futures_util::future::try_join_all((0..connections).map(|_| async {
        let mut response = download_stream(&client, url.clone(), quota).await?;
        let _ = peer.set(response.remote_addr());
        if let Some(info) = cloudflare_exit(&response, None) {
            let _ = exit.set(info);
        }
        let mut received = 0;
        while received < quota {
            let Some(chunk) = response.chunk().await.map_err(network_error)? else {
                break;
            };
            let n = chunk.len().min(quota - received);
            received += n;
            total.fetch_add(n, Ordering::Relaxed);
            tokio::task::yield_now().await;
        }
        if received < MIN_DOWNLOAD_BYTES {
            return Err("下载分流样本不足".to_owned());
        }
        Ok(())
    }));
    tokio::pin!(workers);
    let mut tick = tokio::time::interval(plan.interval);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let initial = Instant::now();
    let mut done = false;
    let baseline = loop {
        tokio::select! {
            result=&mut workers=>{result?;done=true;break 0}
            _=tick.tick()=>{
                let received=total.load(Ordering::Relaxed);
                if received>=quota*connections/2{break 0}
                if received>=MIN_DOWNLOAD_BYTES*connections{break received}
                if initial.elapsed()>=Duration::from_secs(6){return Err("下载预热超时".into())}
            }
        }
    };
    let started = if baseline == 0 {
        initial
    } else {
        Instant::now()
    };
    let mut last_data = started;
    let mut bytes = 0;
    let deadline = tokio::time::sleep(DOWNLOAD_DURATION);
    tokio::pin!(deadline);
    // Average the most recent three time windows, keeping zero-throughput windows.
    let mut windows = std::collections::VecDeque::from([(started, 0usize)]);
    let mut report = |bytes: usize, final_sample: bool| {
        let now = Instant::now();
        let &(previous, previous_bytes) = windows.back().unwrap();
        if final_sample && bytes == previous_bytes {
            return;
        }
        if bytes > 0 && (previous_bytes == 0 || now.duration_since(previous) >= plan.interval / 2) {
            let (start, baseline) = windows[0];
            progress(
                rate((bytes - baseline) as u64, now.duration_since(start)),
                bytes as u64,
                now.duration_since(started),
            );
            if windows.len() == 3 {
                windows.pop_front();
            }
            windows.push_back((now, bytes));
        }
    };
    while !done {
        tokio::select! {
            result=&mut workers=>{result?;done=true;}
            _=&mut deadline=>break,
            _=tick.tick()=>{
                let measured=total.load(Ordering::Relaxed)-baseline;
                if measured>bytes{last_data=Instant::now();}
                if last_data.elapsed()>=Duration::from_secs(4){return Err("下载中断，等待数据超时".into())}
                bytes=measured;
                report(bytes,false);
            }
        }
    }
    bytes = total.load(Ordering::Relaxed) - baseline;
    let elapsed = started.elapsed();
    if bytes < MIN_DOWNLOAD_BYTES || elapsed.is_zero() {
        return Err("下载样本不足 64 KiB，请切换线路重试".into());
    }
    report(bytes, true);
    Ok(TransferResult {
        peer: peer.get().copied().flatten(),
        exit: exit.get().cloned(),
        path: None,
        loaded: None,
        mbps: rounded(rate(bytes as u64, elapsed)),
        bytes: bytes as u64,
        connections,
        warmup_bytes: baseline as u64,
        elapsed_ms: elapsed.as_secs_f64() * 1000.,
    })
}

async fn measure_upload(
    raw: &str,
    route: Route,
    plan: SamplePlan,
    progress: &ProgressCallback,
) -> Result<TransferResult, String> {
    let (client, url, path) = client_for(raw, UPLOAD_TIMEOUT, route).await?;
    let mut result = tokio::time::timeout(UPLOAD_TIMEOUT, send_upload(client, url, plan, progress))
        .await
        .map_err(|_| "上传请求超时".to_owned())??;
    result.path = Some(path);
    Ok(result)
}

async fn send_upload(
    client: Client,
    url: Url,
    plan: SamplePlan,
    progress: &ProgressCallback,
) -> Result<TransferResult, String> {
    let warm_start = Instant::now();
    futures_util::future::try_join_all(
        (0..UPLOAD_CONCURRENCY).map(|_| upload_batch(&client, &url, plan.batch_bytes)),
    )
    .await?;
    let connections = plan.streams.unwrap_or(
        if url.as_str() != OVERSEAS_UPLOAD_URL
            && warm_start.elapsed() < Duration::from_millis(1200)
            && plan.batches == STANDARD.batches
        {
            4
        } else {
            2
        },
    );
    let mut batches = stream::iter(UPLOAD_CONCURRENCY..plan.batches)
        .map(|_| upload_batch(&client, &url, plan.batch_bytes))
        .buffer_unordered(connections);
    let started = Instant::now();
    let mut total = 0;
    let mut previous = vec![Duration::ZERO; connections];
    let mut completed = 0usize;
    while let Some(receipt) = batches.next().await {
        receipt?;
        total += plan.batch_bytes as u64;
        let elapsed = started.elapsed();
        // Adjacent receipts can arrive together. Measure across both in-flight requests.
        let index = completed % connections;
        let window = elapsed - previous[index];
        previous[index] = elapsed;
        completed += 1;
        let window_bytes = plan.batch_bytes * completed.min(connections);
        let mbps = if window < plan.interval {
            rate(total, elapsed)
        } else {
            rate(window_bytes as u64, window)
        };
        progress(mbps, total, elapsed);
        if completed >= connections && elapsed >= Duration::from_secs(5) {
            break;
        }
    }
    let elapsed = started.elapsed();
    Ok(TransferResult {
        peer: None,
        exit: None,
        path: None,
        loaded: None,
        mbps: rounded(rate(total, elapsed)),
        bytes: total,
        connections,
        warmup_bytes: (UPLOAD_CONCURRENCY * plan.batch_bytes) as u64,
        elapsed_ms: elapsed.as_secs_f64() * 1000.,
    })
}

async fn upload_batch(client: &Client, url: &Url, bytes: usize) -> Result<(), String> {
    static PAYLOAD: [u8; UPLOAD_BATCH_BYTES] = [0x5a; UPLOAD_BATCH_BYTES];
    let mut response = client
        .post(url.clone())
        .header(reqwest::header::CONTENT_TYPE, "application/octet-stream")
        .body(&PAYLOAD[..bytes])
        .send()
        .await
        .map_err(network_error)?;
    if !response.status().is_success() {
        return Err(format!("上传节点返回 HTTP {}", response.status().as_u16()));
    }
    // LibreSpeed returns an empty body. Cloudflare may include a small receipt.
    let mut size = 0;
    while let Some(chunk) = response.chunk().await.map_err(network_error)? {
        size += chunk.len();
        if size > 8192
            || (url.as_str() == DOMESTIC_UPLOAD_URL && size != 0)
            || chunk.iter().find(|c| !c.is_ascii_whitespace()) == Some(&b'<')
        {
            return Err("上传节点响应异常，请检查网络登录状态".into());
        }
    }
    Ok(())
}

fn progress_callback(app: &AppHandle, run_id: &str, stage: &'static str) -> ProgressCallback {
    let app = app.clone();
    let run_id = run_id.to_owned();
    Arc::new(move |mbps, bytes, elapsed| {
        let _ = app.emit(
            PROGRESS_EVENT,
            SpeedProgress {
                run_id: run_id.clone(),
                stage,
                mbps: rounded(mbps),
                elapsed_ms: elapsed.as_secs_f64() * 1000.,
                bytes,
            },
        );
    })
}

#[derive(Default)]
pub struct SpeedTests(Mutex<RunState>);

#[derive(Default)]
struct RunState {
    current: Option<(String, CancellationToken)>,
    // Cancellation can reach Tauri before the next stage has registered.
    cancelled: std::collections::VecDeque<String>,
}

impl SpeedTests {
    pub(crate) fn cancel(&self, id: &str) {
        let mut state = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((key, token)) = &state.current {
            if key == id {
                token.cancel();
            }
        }
        if state.cancelled.len() >= 32 {
            state.cancelled.pop_front();
        }
        state.cancelled.push_back(id.to_owned());
    }

    pub(crate) async fn run<T>(
        &self,
        id: &str,
        future: impl std::future::Future<Output = Result<T, String>>,
    ) -> Result<T, String> {
        let token = CancellationToken::new();
        {
            let mut state = self.0.lock().unwrap_or_else(|e| e.into_inner());
            if state.cancelled.iter().any(|key| key == id) {
                return Err("已停止测速".into());
            }
            if state
                .current
                .as_ref()
                .is_some_and(|(_, t)| !t.is_cancelled())
            {
                return Err("已有测速正在进行".into());
            }
            state.current = Some((id.to_owned(), token.clone()));
        }
        let outcome = tokio::select! {
            biased;
            _ = token.cancelled() => Err("已停止测速".into()),
            value = future => value,
        };
        let mut state = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if state.current.as_ref().is_some_and(|(key, _)| key == id) {
            state.current = None;
        }
        outcome
    }
}

#[tauri::command]
pub fn wifi_speed_cancel(tests: State<'_, SpeedTests>, run_id: String) {
    tests.cancel(&run_id);
}

async fn latency_sample(client: &Client, url: &Url) -> Option<f64> {
    let start = Instant::now();
    let mut response = client
        .get(url.clone())
        .header(reqwest::header::CACHE_CONTROL, "no-cache")
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let ms = start.elapsed().as_secs_f64() * 1000.;
    let mut bytes = 0;
    while let Some(chunk) = response.chunk().await.ok()? {
        bytes += chunk.len();
        if bytes > 512 * 1024 {
            return None;
        }
    }
    Some(ms)
}

// Sampling shares the transfer's lifetime; cancellation drops both futures.
// Count only complete requests after warmup while payload is moving.
async fn loaded_transfer(
    ping: &str,
    route: Route,
    progress: &ProgressCallback,
    url: &str,
    plan: SamplePlan,
    upload: bool,
) -> Result<TransferResult, String> {
    let started = Arc::new(tokio::sync::Notify::new());
    let signal = started.clone();
    let progress = progress.clone();
    let wrapped: ProgressCallback = Arc::new(move |rate, bytes, elapsed| {
        signal.notify_one();
        progress(rate, bytes, elapsed)
    });
    let mut samples = Vec::new();
    let result = tokio::select! {
        result=async {if upload{measure_upload(url,route,plan,&wrapped).await}else{measure_download(url,route,plan,&wrapped).await}}=>result,
        _=async{
            if let Ok((client,url,_))=client_for(ping,Duration::from_secs(3),route).await {
                let _=latency_sample(&client,&url).await;
                started.notified().await;
                loop{
                    if let Some(ms)=latency_sample(&client,&url).await{samples.push(ms)}
                    tokio::time::sleep(Duration::from_millis(160)).await;
                }
            }
            std::future::pending::<()>().await
        }=>unreachable!()
    };
    let mut result = result?;
    result.loaded = summarize_latency(samples).ok();
    Ok(result)
}

async fn choose_region(route: Route) -> Result<SpeedTestNode, String> {
    let candidates = futures_util::future::join_all(REGIONS.map(|node| async move {
        tokio::time::timeout(Duration::from_secs(6), async {
            let (latency, download, _) = node.profile();
            let (client, url, _) = client_for(latency, Duration::from_secs(3), route)
                .await
                .ok()?;
            let body = download_stream(&client, Url::parse(download).ok()?, 1024)
                .await
                .ok()?;
            if body.status() != 206
                || body.content_length() != Some(1024)
                || body.bytes().await.ok()?.len() != 1024
            {
                return None;
            }
            let mut samples = Vec::new();
            for _ in 0..3 {
                samples.push(latency_sample(&client, &url).await?)
            }
            Some((node, summarize_latency(samples).ok()?.latency_ms))
        })
        .await
        .ok()
        .flatten()
    }))
    .await;
    candidates
        .into_iter()
        .flatten()
        .min_by(|a, b| a.1.total_cmp(&b.1))
        .map(|p| p.0)
        .ok_or_else(|| "没有可用的国内节点，请检查 IP 协议或切换线路".into())
}

#[tauri::command]
pub async fn wifi_speed_choose(
    tests: State<'_, SpeedTests>,
    run_id: String,
    source: Option<IpAddr>,
    ipv6: Option<bool>,
    mode: Option<Mode>,
) -> Result<SpeedTestNode, String> {
    tests
        .run(
            &run_id,
            choose_region(Route {
                mode: mode.unwrap_or_default(),
                source,
                ipv6,
                custom: false,
            }),
        )
        .await
}

#[tauri::command]
pub async fn wifi_speed_latency(
    app: AppHandle,
    tests: State<'_, SpeedTests>,
    run_id: String,
    node: SpeedTestNode,
    options: Option<SpeedOptions>,
    source: Option<IpAddr>,
) -> Result<LatencyResult, String> {
    let config = options.unwrap_or_default();
    let ping = config.urls(node)?.0;
    tests
        .run(
            &run_id,
            measure_latency(ping, config.route(node, source), |ms, samples| {
                let _ = app.emit(
                    PROGRESS_EVENT,
                    serde_json::json!({
                        "runId": run_id, "stage": "latency", "latencyMs": ms, "samples": samples
                    }),
                );
            }),
        )
        .await
}

#[tauri::command]
pub async fn wifi_speed_download(
    app: AppHandle,
    tests: State<'_, SpeedTests>,
    run_id: String,
    node: SpeedTestNode,
    options: Option<SpeedOptions>,
    source: Option<IpAddr>,
    lite: Option<bool>,
) -> Result<TransferResult, String> {
    let config = options.unwrap_or_default();
    let (ping, url, _) = config.urls(node)?;
    let route = config.route(node, source);
    let progress = progress_callback(&app, &run_id, "download");
    tests
        .run(
            &run_id,
            loaded_transfer(ping, route, &progress, url, config.plan(lite), false),
        )
        .await
}

#[tauri::command]
pub async fn wifi_speed_upload(
    app: AppHandle,
    tests: State<'_, SpeedTests>,
    run_id: String,
    node: SpeedTestNode,
    options: Option<SpeedOptions>,
    source: Option<IpAddr>,
    lite: Option<bool>,
) -> Result<TransferResult, String> {
    let config = options.unwrap_or_default();
    let (ping, _, url) = config.urls(node)?;
    let route = config.route(node, source);
    let progress = progress_callback(&app, &run_id, "upload");
    tests
        .run(
            &run_id,
            loaded_transfer(ping, route, &progress, url, config.plan(lite), true),
        )
        .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn node_profiles_point_to_https_endpoints() {
        for node in [SpeedTestNode::Domestic, SpeedTestNode::Overseas] {
            let (latency, download, upload) = node.profile();
            for url in [latency, download, upload] {
                assert!(url.starts_with("https://"), "{url}");
            }
        }
    }

    #[test]
    fn median_rejects_outliers_without_reordering_jitter() {
        let result = summarize_latency(vec![10., 40., 11., 12., 10.]).unwrap();
        assert_eq!(result.latency_ms, 11.);
        assert_eq!(result.p95_ms, 40.);
        assert_eq!(result.jitter_ms, 15.5);
        assert_eq!(
            summarize_latency(vec![8., 11., 15., 13.])
                .unwrap()
                .latency_ms,
            12.
        );
        assert!(summarize_latency(vec![8., 11.]).is_err());
        assert_eq!(rate(1_000_000, Duration::from_secs(1)), 8.);
    }

    #[tokio::test]
    async fn cancel_drops_the_pending_stage_and_allows_restart() {
        let tests = SpeedTests::default();
        let (sender, mut receiver) = tokio::sync::oneshot::channel::<()>();
        let stage = tests.run("first", async move {
            let _sender = sender;
            std::future::pending::<Result<(), String>>().await
        });
        tokio::pin!(stage);
        tokio::select! {
            _ = &mut stage => panic!("stage ended early"),
            _ = tokio::task::yield_now() => {}
        }
        tests.cancel("stale");
        assert!(tests.run("other", async { Ok(()) }).await.is_err());
        tests.cancel("first");
        assert!(tests.run("first", async { Ok(()) }).await.is_err());
        assert_eq!(stage.await.unwrap_err(), "已停止测速");
        assert_eq!(
            receiver.try_recv(),
            Err(tokio::sync::oneshot::error::TryRecvError::Closed)
        );
        assert!(tests.run("next", async { Ok(()) }).await.is_ok());
    }

    #[tokio::test]
    async fn download_uses_parallel_streams_and_cancels_them_together() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        for cancel in [false, true] {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let url = Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
            let client = Client::builder().no_proxy().build().unwrap();
            let tests = SpeedTests::default();
            let progress: ProgressCallback = Arc::new(|_, _, _| {});
            let pending = tests.run("download", receive_download(client, url, LITE, &progress));
            let server = async {
                let mut requests = Vec::new();
                for _ in 0..2 {
                    let (mut s, _) = listener.accept().await.unwrap();
                    let mut header = vec![];
                    while !header.ends_with(b"\r\n\r\n") {
                        header.push(s.read_u8().await.unwrap())
                    }
                    assert!(String::from_utf8_lossy(&header)
                        .to_lowercase()
                        .contains("range: bytes=0-2097151"));
                    s.write_all(b"HTTP/1.1 206 Partial Content\r\nContent-Length: 2097152\r\nConnection: close\r\n\r\n").await.unwrap();
                    requests.push(s);
                }
                if cancel {
                    tests.cancel("download");
                }
                for mut s in requests {
                    if cancel {
                        let mut buf = [0u8; 1];
                        assert!(matches!(s.read(&mut buf).await, Ok(0) | Err(_)));
                    } else {
                        s.write_all(&vec![1; LITE.download_limit / 2])
                            .await
                            .unwrap();
                    }
                }
            };
            let (result, _) = tokio::time::timeout(Duration::from_secs(5), async {
                tokio::join!(pending, server)
            })
            .await
            .unwrap();
            if cancel {
                assert_eq!(result.unwrap_err(), "已停止测速")
            } else {
                let measured = result.unwrap();
                assert_eq!(measured.connections, 2);
                assert_eq!(
                    measured.bytes + measured.warmup_bytes,
                    LITE.download_limit as u64
                );
            }
        }
    }

    #[tokio::test]
    async fn upload_waits_for_server_acceptance_and_can_be_cancelled() {
        use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
        for mode in ["success", "lite", "cancel", "unavailable"] {
            let plan = sample_plan(Some(mode == "lite"));
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let url = Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
            let tests = SpeedTests::default();
            let events = Arc::new(Mutex::new(Vec::new()));
            let sink = events.clone();
            let progress: ProgressCallback =
                Arc::new(move |_, bytes, _| sink.lock().unwrap().push(bytes));
            let client = Client::builder()
                .no_proxy()
                .timeout(Duration::from_secs(5))
                .build()
                .unwrap();
            let upload = tests.run("upload", send_upload(client, url, plan, &progress));
            let server = async {
                if mode == "cancel" {
                    let mut sockets = Vec::new();
                    for _ in 0..UPLOAD_CONCURRENCY {
                        let (mut socket, _) = listener.accept().await.unwrap();
                        let mut first = [0; 1];
                        socket.read_exact(&mut first).await.unwrap();
                        sockets.push(socket);
                    }
                    tests.cancel("upload");
                    for mut socket in sockets {
                        let mut pending = Vec::new();
                        let closed = tokio::time::timeout(
                            Duration::from_secs(2),
                            socket.read_to_end(&mut pending),
                        )
                        .await
                        .expect("cancelled POST still connected");
                        if let Err(e) = closed {
                            assert!(matches!(
                                e.kind(),
                                std::io::ErrorKind::ConnectionReset
                                    | std::io::ErrorKind::ConnectionAborted
                            ));
                        }
                    }
                    return;
                }
                for _ in 0..plan.batches {
                    let (socket, _) = listener.accept().await.unwrap();
                    let mut reader = BufReader::new(socket);
                    loop {
                        let mut line = String::new();
                        assert!(reader.read_line(&mut line).await.unwrap() > 0);
                        if line == "\r\n" {
                            break;
                        }
                    }
                    if mode == "unavailable" {
                        let mut payload = vec![0; plan.batch_bytes];
                        reader.read_exact(&mut payload).await.unwrap();
                        reader
                            .get_mut()
                            .write_all(
                                b"HTTP/1.1 503 Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                            )
                            .await
                            .unwrap();
                        break;
                    } else {
                        let mut payload = vec![0; plan.batch_bytes];
                        reader.read_exact(&mut payload).await.unwrap();
                        assert!(payload.iter().all(|&b| b == 0x5a));
                        reader
                            .get_mut()
                            .write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n")
                            .await
                            .unwrap();
                    }
                }
            };
            let (result, _) = tokio::time::timeout(Duration::from_secs(8), async {
                tokio::join!(upload, server)
            })
            .await
            .unwrap();
            let events = events.lock().unwrap();
            if mode == "unavailable" {
                assert!(result.unwrap_err().contains("503"));
                assert!(events.is_empty());
            } else if mode == "cancel" {
                assert!(events.is_empty());
                assert_eq!(result.unwrap_err(), "已停止测速");
            } else {
                let result = result.unwrap();
                assert_eq!(
                    result.bytes + result.warmup_bytes,
                    (plan.batch_bytes * plan.batches) as u64
                );
                assert!(result.elapsed_ms > 0.);
                assert_eq!(events.len(), plan.batches - UPLOAD_CONCURRENCY);
                assert_eq!(events.last(), Some(&result.bytes));
            }
        }
    }

    #[tokio::test]
    async fn custom_endpoint_and_family_guards() {
        let route = Route {
            mode: Mode::System,
            custom: true,
            ..Default::default()
        };
        for raw in [
            "http://example.org/",
            "https://user:pass@example.org/",
            "https://127.0.0.1/",
            "https://[::1]/",
            "https://192.168.0.1/",
        ] {
            assert!(client_for(raw, LATENCY_TIMEOUT, route).await.is_err())
        }
        assert!(client_for(
            "https://1.1.1.1/",
            LATENCY_TIMEOUT,
            Route {
                ipv6: Some(true),
                ..route
            }
        )
        .await
        .is_err());
    }
    #[tokio::test]
    #[ignore = "requires internet"]
    async fn live_region_and_load() {
        let route = Route {
            mode: Mode::System,
            ipv6: Some(false),
            ..Default::default()
        };
        let node = choose_region(route).await.unwrap();
        eprintln!("selected {node:?}");
        let (ping, down, up) = node.profile();
        let p: ProgressCallback = Arc::new(|_, _, _| {});
        let result = loaded_transfer(ping, route, &p, down, STANDARD, false)
            .await
            .unwrap();
        eprintln!("download {result:?}");
        let result = loaded_transfer(ping, route, &p, up, STANDARD, true)
            .await
            .unwrap();
        eprintln!("upload {result:?}");
    }

    #[tokio::test]
    #[ignore = "requires native IPv6 internet"]
    async fn live_ipv6_only() {
        let route = Route {
            mode: Mode::System,
            ipv6: Some(true),
            ..Default::default()
        };
        let (ping, download, upload) = SpeedTestNode::Overseas.profile();
        let p: ProgressCallback = Arc::new(|_, _, _| {});
        measure_latency(ping, route, |_, _| {}).await.unwrap();
        measure_download(download, route, LITE, &p).await.unwrap();
        measure_upload(upload, route, LITE, &p).await.unwrap();
    }

    #[tokio::test]
    #[ignore = "requires configured system proxy with internet access"]
    async fn live_system_proxy() {
        let route = Route {
            mode: Mode::Proxy,
            ..Default::default()
        };
        let (ping, download, upload) = SpeedTestNode::Overseas.profile();
        let p: ProgressCallback = Arc::new(|_, _, _| {});
        let ip = crate::network::ip_info::lookup_ip_info(Some(Mode::Auto), None, None)
            .await
            .unwrap();
        assert!(ip.path.unwrap().via_proxy);
        let idle = measure_latency(ping, route, |_, _| {}).await.unwrap();
        let down = loaded_transfer(ping, route, &p, download, LITE, false)
            .await
            .unwrap();
        let up = loaded_transfer(ping, route, &p, upload, LITE, true)
            .await
            .unwrap();
        for path in [idle.path, down.path, up.path] {
            assert!(path.unwrap().via_proxy)
        }
        eprintln!(
            "same exit for lookup/latency/download={} · ping {}ms · down {}Mbps · up {}Mbps",
            idle.exit.unwrap().ip == ip.ip && down.exit.unwrap().ip == ip.ip,
            idle.latency_ms,
            down.mbps,
            up.mbps
        );
        assert!(down.mbps > 0. && up.mbps > 0.);
    }

    #[test]
    fn rounds_to_two_decimals() {
        assert_eq!(rounded(12.3456), 12.35);
        assert_eq!(rounded(0.0), 0.0);
    }

    #[tokio::test]
    #[ignore = "requires internet access"]
    async fn live_default() {
        live(SpeedTestNode::Domestic, STANDARD).await;
    }

    #[tokio::test]
    #[ignore = "requires internet access"]
    async fn live_cloudflare() {
        live(SpeedTestNode::Overseas, STANDARD).await;
    }

    #[tokio::test]
    #[ignore = "requires internet access"]
    async fn live_default_lite() {
        live(SpeedTestNode::Domestic, LITE).await;
    }

    async fn live(node: SpeedTestNode, plan: SamplePlan) {
        live_on(node, plan, None).await;
    }

    #[cfg(windows)]
    #[tokio::test]
    #[ignore = "requires internet access and a default IPv4 interface"]
    async fn live_bound_adapter() {
        let rows = crate::network::live::network_adapters().await.unwrap();
        let value = serde_json::to_value(rows).unwrap();
        let ip = value
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["preferred"] == true)
            .and_then(|r| r["addresses"].as_array())
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str()?.parse::<IpAddr>().ok())
            .find(IpAddr::is_ipv4)
            .unwrap();
        live_on(SpeedTestNode::Domestic, LITE, Some(ip)).await;
    }

    async fn live_on(node: SpeedTestNode, plan: SamplePlan, source: Option<IpAddr>) {
        let (latency, down, up) = node.profile();
        let source = Route {
            mode: Mode::System,
            source,
            ..Default::default()
        };
        let ping = measure_latency(latency, source, |_, _| {}).await.unwrap();
        eprintln!("Ping {ping:?}");
        let progress: ProgressCallback = Arc::new(|mbps, bytes, elapsed| {
            eprintln!("{bytes} bytes at {elapsed:?}: {mbps:.2} Mbps")
        });
        let download = measure_download(down, source, plan, &progress)
            .await
            .unwrap();
        eprintln!("Download {download:?}");
        let upload = measure_upload(up, source, plan, &progress).await.unwrap();
        eprintln!("Upload {upload:?}");
        assert!(download.bytes <= plan.download_limit as u64);
        assert!(upload.bytes + upload.warmup_bytes <= (plan.batch_bytes * plan.batches) as u64);
        assert!(ping.latency_ms > 0. && download.mbps > 0. && upload.mbps > 0.);
    }
}
