use crate::http_tools::checked_destination;
use futures_util::stream;
use reqwest::{Client, Url};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::State;
use tauri::{AppHandle, Emitter};
use tokio_util::sync::CancellationToken;

const DOMESTIC_LATENCY_URL: &str = "https://mirrors.cloud.tencent.com/";
const DOMESTIC_DOWNLOAD_URL: &str = "https://mirrors.cloud.tencent.com/ubuntu/ls-lR.gz";
const OVERSEAS_LATENCY_URL: &str = "https://cdn.jsdelivr.net/npm/react@19.2.0/package.json";
const OVERSEAS_DOWNLOAD_URL: &str =
    "https://cdn.jsdelivr.net/npm/typescript@5.9.3/lib/typescript.js";
const OVERSEAS_UPLOAD_URL: &str = "https://speed.cloudflare.com/__up";
const ECHO_URL: &str = "https://httpbun.com/post";
const ECHO_BYTES: usize = 8192;
const MIN_DOWNLOAD_BYTES: usize = 64 * 1024;

const PROGRESS_EVENT: &str = "speed-test-progress";
const LATENCY_SAMPLES: usize = 5;
const LATENCY_TIMEOUT: Duration = Duration::from_secs(8);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(20);
const UPLOAD_TIMEOUT: Duration = Duration::from_secs(30);
const DOWNLOAD_DURATION: Duration = Duration::from_secs(12);
const DOWNLOAD_LIMIT_BYTES: usize = 20 * 1024 * 1024;
const UPLOAD_BYTES: usize = 2 * 1024 * 1024;
const UPLOAD_CHUNK_BYTES: usize = 64 * 1024;
const PROGRESS_INTERVAL: Duration = Duration::from_millis(120);

type ProgressCallback = Arc<dyn Fn(f64, u64) + Send + Sync>;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SpeedTestNode {
    Domestic,
    Overseas,
}

impl SpeedTestNode {
    fn profile(
        self,
    ) -> (
        &'static str,
        &'static str,
        &'static str,
        Option<&'static str>,
    ) {
        match self {
            Self::Domestic => (
                "domestic",
                DOMESTIC_LATENCY_URL,
                DOMESTIC_DOWNLOAD_URL,
                None,
            ),
            Self::Overseas => (
                "overseas",
                OVERSEAS_LATENCY_URL,
                OVERSEAS_DOWNLOAD_URL,
                Some(OVERSEAS_UPLOAD_URL),
            ),
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedProgress {
    pub run_id: String,
    pub stage: &'static str,
    pub mbps: f64,
    pub bytes: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LatencyResult {
    pub latency_ms: f64,
    pub jitter_ms: f64,
    pub samples: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferResult {
    pub mbps: f64,
    pub bytes: u64,
    pub small_sample: bool,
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

async fn client_for(raw: &str, timeout: Duration) -> Result<(Client, Url), String> {
    let url = Url::parse(raw).map_err(|_| "测速地址无效".to_owned())?;
    let destination = checked_destination(&url, false).await?;
    let host = url.host_str().ok_or("测速地址缺少主机")?;
    let client = Client::builder()
        .connect_timeout(Duration::from_secs(4))
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(timeout)
        .resolve(host, destination)
        .build()
        .map_err(|error| format!("无法初始化测速请求：{error}"))?;
    Ok((client, url))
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
        latency_ms: rounded(median),
        jitter_ms: rounded(jitter),
        samples: count,
    })
}

async fn measure_latency(raw: &str) -> Result<LatencyResult, String> {
    let (client, url) = client_for(raw, LATENCY_TIMEOUT).await?;
    let mut samples = Vec::with_capacity(LATENCY_SAMPLES);
    let deadline = tokio::time::Instant::now() + LATENCY_TIMEOUT;
    // The first successful request warms up DNS/TLS and the connection pool.
    let mut warm = false;
    for _ in 0..=LATENCY_SAMPLES {
        let started = Instant::now();
        let request = client.get(url.clone()).send();
        let mut response = match tokio::time::timeout_at(deadline, request).await {
            Ok(Ok(response)) => response,
            Ok(Err(e)) if samples.is_empty() => return Err(network_error(e)),
            Ok(Err(_)) => continue,
            Err(_) => break,
        };
        if !response.status().is_success() {
            if samples.len() >= 3 {
                break;
            }
            return Err(format!("节点返回 HTTP {}", response.status().as_u16()));
        }
        let ms = started.elapsed().as_secs_f64() * 1000.0;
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
                _ => return summarize_latency(samples),
            }
        }
        if warm {
            samples.push(ms);
        }
        warm = true;
        if samples.len() == LATENCY_SAMPLES {
            break;
        }
        tokio::time::sleep(Duration::from_millis(80)).await;
    }
    summarize_latency(samples)
}

fn rate(bytes: u64, elapsed: Duration) -> f64 {
    if elapsed.is_zero() {
        return 0.0;
    }
    bytes as f64 * 8.0 / 1_000_000.0 / elapsed.as_secs_f64()
}

async fn measure_download(
    raw: &str,
    progress: &ProgressCallback,
) -> Result<TransferResult, String> {
    let (client, url) = client_for(raw, DOWNLOAD_TIMEOUT).await?;
    let mut response = client
        .get(url)
        .header(reqwest::header::ACCEPT_ENCODING, "identity")
        .send()
        .await
        .map_err(network_error)?;
    // Download throughput excludes connection setup and time to response headers.
    let started = Instant::now();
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
    let mut bytes = 0usize;
    let deadline = tokio::time::sleep(DOWNLOAD_DURATION);
    tokio::pin!(deadline);
    let mut tick = tokio::time::interval(PROGRESS_INTERVAL);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    tick.tick().await;
    let mut last_emit = started;
    let mut last_emit_bytes = 0usize;
    while bytes < DOWNLOAD_LIMIT_BYTES {
        tokio::select! {
            biased;
            _ = &mut deadline => break,
            _ = tick.tick() => {
                if bytes > 0 {
                    progress(rate((bytes - last_emit_bytes) as u64, last_emit.elapsed()), bytes as u64);
                }
                last_emit = Instant::now();
                last_emit_bytes = bytes;
            }
            next = response.chunk() => {
                match next {
                    Ok(Some(chunk)) => bytes += chunk.len().min(DOWNLOAD_LIMIT_BYTES - bytes),
                    Ok(None) => break,
                    // A connection reset after enough data still yields a usable sample.
                    Err(error) if bytes >= MIN_DOWNLOAD_BYTES => {
                        let _ = error;
                        break;
                    }
                    Err(error) => return Err(network_error(error)),
                }
            }
        }
    }
    let elapsed = started.elapsed().as_secs_f64();
    if bytes < MIN_DOWNLOAD_BYTES || elapsed <= 0.0 {
        return Err("下载样本不足 64 KiB，请切换节点重试".into());
    }
    let mbps = bytes as f64 * 8.0 / 1_000_000.0 / elapsed;
    Ok(TransferResult {
        mbps: rounded(mbps),
        bytes: bytes as u64,
        small_sample: false,
    })
}

async fn measure_upload(raw: &str, progress: &ProgressCallback) -> Result<TransferResult, String> {
    let sent = Arc::new(AtomicU64::new(0));
    let outcome = upload_full(raw, progress, sent.clone()).await;
    // Never repeat an upload once any part of its body was handed to the transport.
    if outcome.is_err() && sent.load(Ordering::Relaxed) == 0 {
        return echo_sample(progress).await;
    }
    outcome
}

async fn echo_sample(progress: &ProgressCallback) -> Result<TransferResult, String> {
    let (client, url) = client_for(ECHO_URL, Duration::from_secs(4)).await?;
    let mut total = 0;
    let mut elapsed = Duration::ZERO;
    for _ in 0..3 {
        let payload = "Z".repeat(ECHO_BYTES);
        let start = Instant::now();
        let mut response = client
            .post(url.clone())
            .header(reqwest::header::CONTENT_TYPE, "text/plain")
            .body(payload.clone())
            .send()
            .await
            .map_err(network_error)?
            .error_for_status()
            .map_err(network_error)?;
        let duration = start.elapsed();
        // This echo service only returns a limited prefix for large payloads.
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(network_error)? {
            if body.len() + chunk.len() > 32768 {
                return Err("小包响应过大".into());
            }
            body.extend_from_slice(&chunk);
        }
        let echo: serde_json::Value =
            serde_json::from_slice(&body).map_err(|_| "无法验证上传回执")?;
        if echo["data"].as_str() != Some(payload.as_str()) {
            return Err("小包上传回执不匹配".into());
        }
        total += ECHO_BYTES as u64;
        elapsed += duration;
        progress(rate(total, elapsed), total);
    }
    Ok(TransferResult {
        mbps: rounded(rate(total, elapsed)),
        bytes: total,
        small_sample: true,
    })
}

async fn upload_full(
    raw: &str,
    progress: &ProgressCallback,
    sent: Arc<AtomicU64>,
) -> Result<TransferResult, String> {
    let (client, url) = client_for(raw, UPLOAD_TIMEOUT).await?;
    send_upload(client, url, progress, sent).await
}

async fn send_upload(
    client: Client,
    url: Url,
    progress: &ProgressCallback,
    sent: Arc<AtomicU64>,
) -> Result<TransferResult, String> {
    let total_chunks = UPLOAD_BYTES.div_ceil(UPLOAD_CHUNK_BYTES);
    let sent_for_stream = sent.clone();
    let body_stream = stream::unfold(0usize, move |index| {
        let sent_for_stream = sent_for_stream.clone();
        async move {
            if index >= total_chunks {
                return None;
            }
            let size = UPLOAD_CHUNK_BYTES.min(UPLOAD_BYTES - index * UPLOAD_CHUNK_BYTES);
            sent_for_stream.fetch_add(size as u64, Ordering::Relaxed);
            Some((Ok::<Vec<u8>, std::io::Error>(vec![0x5Au8; size]), index + 1))
        }
    });
    let started = Instant::now();
    let request = client
        .post(url)
        .header(reqwest::header::CONTENT_TYPE, "application/octet-stream")
        .header(reqwest::header::CONTENT_LENGTH, UPLOAD_BYTES)
        .body(reqwest::Body::wrap_stream(body_stream))
        .send();
    tokio::pin!(request);
    let mut tick = tokio::time::interval(PROGRESS_INTERVAL);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    tick.tick().await;
    // Keep monitoring in the request future so cancellation drops both together.
    let response = loop {
        tokio::select! {
            response = &mut request => break response.map_err(network_error)?,
            _ = tick.tick() => {
                let bytes = sent.load(Ordering::Relaxed);
                if bytes > 0 { progress(rate(bytes, started.elapsed()), bytes); }
            }
        }
    };
    let elapsed = started.elapsed().as_secs_f64();
    if !response.status().is_success() {
        return Err(format!("上传节点返回 HTTP {}", response.status().as_u16()));
    }
    if sent.load(Ordering::Relaxed) != UPLOAD_BYTES as u64 {
        return Err("上传数据未完整发送".into());
    }
    if elapsed <= 0.0 {
        return Err("上传测速耗时异常".into());
    }
    let mbps = UPLOAD_BYTES as f64 * 8.0 / 1_000_000.0 / elapsed;
    Ok(TransferResult {
        mbps: rounded(mbps),
        bytes: UPLOAD_BYTES as u64,
        small_sample: false,
    })
}

fn progress_callback(app: &AppHandle, run_id: &str, stage: &'static str) -> ProgressCallback {
    let app = app.clone();
    let run_id = run_id.to_owned();
    Arc::new(move |mbps, bytes| {
        let _ = app.emit(
            PROGRESS_EVENT,
            SpeedProgress {
                run_id: run_id.clone(),
                stage,
                mbps: rounded(mbps),
                bytes,
            },
        );
    })
}

#[derive(Default)]
pub struct SpeedTests(Mutex<Option<(String, CancellationToken)>>);

impl SpeedTests {
    fn cancel(&self, id: &str) {
        let mut current = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if current.as_ref().is_some_and(|(key, _)| key == id) {
            if let Some((_, token)) = current.take() {
                token.cancel();
            }
        }
    }

    async fn run<T>(
        &self,
        id: &str,
        future: impl std::future::Future<Output = Result<T, String>>,
    ) -> Result<T, String> {
        let token = CancellationToken::new();
        {
            let mut current = self.0.lock().unwrap_or_else(|e| e.into_inner());
            if current.is_some() {
                return Err("已有测速正在进行".into());
            }
            *current = Some((id.to_owned(), token.clone()));
        }
        let outcome = tokio::select! {
            biased;
            _ = token.cancelled() => Err("已停止测速".into()),
            value = future => value,
        };
        self.cancel(id);
        outcome
    }
}

#[tauri::command]
pub fn wifi_speed_cancel(tests: State<'_, SpeedTests>, run_id: String) {
    tests.cancel(&run_id);
}

#[tauri::command]
pub async fn wifi_speed_latency(
    tests: State<'_, SpeedTests>,
    run_id: String,
    node: SpeedTestNode,
) -> Result<LatencyResult, String> {
    tests.run(&run_id, measure_latency(node.profile().1)).await
}

#[tauri::command]
pub async fn wifi_speed_download(
    app: AppHandle,
    tests: State<'_, SpeedTests>,
    run_id: String,
    node: SpeedTestNode,
) -> Result<TransferResult, String> {
    let progress = progress_callback(&app, &run_id, "download");
    tests
        .run(&run_id, measure_download(node.profile().2, &progress))
        .await
}

#[tauri::command]
pub async fn wifi_speed_upload(
    app: AppHandle,
    tests: State<'_, SpeedTests>,
    run_id: String,
    node: SpeedTestNode,
) -> Result<TransferResult, String> {
    let url = node
        .profile()
        .3
        .ok_or_else(|| "国内节点暂未提供上传测试".to_owned())?;
    let progress = progress_callback(&app, &run_id, "upload");
    tests.run(&run_id, measure_upload(url, &progress)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn no_progress() -> ProgressCallback {
        Arc::new(|_, _| {})
    }

    #[test]
    fn node_profiles_point_to_https_endpoints() {
        for node in [SpeedTestNode::Domestic, SpeedTestNode::Overseas] {
            let (label, latency, download, upload) = node.profile();
            assert!(!label.is_empty());
            for url in [Some(latency), Some(download), upload]
                .into_iter()
                .flatten()
            {
                assert!(url.starts_with("https://"), "{url}");
            }
        }
        assert!(SpeedTestNode::Domestic.profile().3.is_none());
        assert!(SpeedTestNode::Overseas.profile().3.is_some());
    }

    #[test]
    fn median_rejects_outliers_without_reordering_jitter() {
        let result = summarize_latency(vec![10., 40., 11., 12., 10.]).unwrap();
        assert_eq!(result.latency_ms, 11.);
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
        assert_eq!(stage.await.unwrap_err(), "已停止测速");
        assert_eq!(
            receiver.try_recv(),
            Err(tokio::sync::oneshot::error::TryRecvError::Closed)
        );
        assert!(tests.run("next", async { Ok(()) }).await.is_ok());
    }

    #[tokio::test]
    async fn upload_waits_for_server_acceptance_and_can_be_cancelled() {
        use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
        for cancel in [false, true] {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let url = Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
            let tests = SpeedTests::default();
            let progress = no_progress();
            let client = Client::builder()
                .no_proxy()
                .timeout(Duration::from_secs(5))
                .build()
                .unwrap();
            let upload = tests.run(
                "upload",
                send_upload(client, url, &progress, Arc::new(AtomicU64::new(0))),
            );
            let server = async {
                let (socket, _) = listener.accept().await.unwrap();
                let mut reader = BufReader::new(socket);
                loop {
                    let mut line = String::new();
                    assert!(reader.read_line(&mut line).await.unwrap() > 0);
                    if line == "\r\n" {
                        break;
                    }
                }
                if cancel {
                    tests.cancel("upload");
                } else {
                    let mut payload = vec![0; UPLOAD_BYTES];
                    reader.read_exact(&mut payload).await.unwrap();
                    assert!(payload.iter().all(|&b| b == 0x5a));
                    reader
                        .get_mut()
                        .write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n")
                        .await
                        .unwrap();
                }
            };
            let (result, _) = tokio::join!(upload, server);
            if cancel {
                assert_eq!(result.unwrap_err(), "已停止测速");
            } else {
                let result = result.unwrap();
                assert_eq!(result.bytes, UPLOAD_BYTES as u64);
                assert_eq!(serde_json::to_value(result).unwrap()["smallSample"], false);
            }
        }
    }

    #[test]
    fn rounds_to_two_decimals() {
        assert_eq!(rounded(12.3456), 12.35);
        assert_eq!(rounded(0.0), 0.0);
    }

    #[tokio::test]
    #[ignore = "requires internet access"]
    async fn domestic_and_overseas_nodes_report_live_metrics() {
        let progress = no_progress();
        let domestic_latency = measure_latency(SpeedTestNode::Domestic.profile().1)
            .await
            .unwrap();
        assert!(domestic_latency.latency_ms > 0.0);
        let domestic_download = measure_download(SpeedTestNode::Domestic.profile().2, &progress)
            .await
            .unwrap();
        assert!(domestic_download.mbps > 0.0 && domestic_download.bytes > 0);
        assert!(SpeedTestNode::Domestic.profile().3.is_none());

        let overseas_latency = measure_latency(SpeedTestNode::Overseas.profile().1)
            .await
            .unwrap();
        assert!(overseas_latency.latency_ms > 0.0);
        let overseas_download = measure_download(SpeedTestNode::Overseas.profile().2, &progress)
            .await
            .unwrap();
        assert!(overseas_download.mbps > 0.0 && overseas_download.bytes > 0);
        let overseas_upload =
            measure_upload(SpeedTestNode::Overseas.profile().3.unwrap(), &progress)
                .await
                .unwrap();
        eprintln!("Upload sample: {overseas_upload:?}");
        assert!(overseas_upload.mbps > 0.0 && overseas_upload.bytes > 0);
    }
}
