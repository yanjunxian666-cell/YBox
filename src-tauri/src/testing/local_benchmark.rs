use std::net::Ipv4Addr;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use reqwest::header::HeaderMap;
use reqwest::{redirect::Policy, Client, Method, Url};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Mutex;
use tokio::task::JoinSet;
use tokio::time::timeout;
use tokio_util::sync::CancellationToken;

use crate::testing::http_tools::{
    allows_request_body, checked_destination, request_body, request_headers, HttpHeader,
    MAX_HTTP_URL_BYTES,
};

// This local benchmark has no target argument. It can only reach its own listener.
static ACTIVE_RUN: Mutex<()> = Mutex::const_new(());
const REQUEST_TIMEOUT: Duration = Duration::from_secs(1);
const RUN_TIMEOUT: Duration = Duration::from_secs(6);
const FIXTURE_BODY: &str = r#"{"status":"ok"}"#;
const TARGET_MAX_REQUESTS: usize = 500;
const TARGET_MAX_CONCURRENCY: usize = 20;
const TARGET_MAX_RESPONSE_BYTES: usize = 1_048_576;
const TARGET_MAX_DURATION_MS: u64 = 300_000;
const TARGET_MAX_DURATION_REQUESTS: usize = 1_000;
const TARGET_MAX_RATE: u32 = 1_000;

#[derive(Default)]
pub struct BenchmarkState(Mutex<Option<ActiveBenchmark>>);

struct ActiveBenchmark {
    run_id: String,
    cancel: CancellationToken,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum BenchmarkPreset {
    Smoke,
    Light,
    Standard,
    Pressure,
}

impl BenchmarkPreset {
    fn limits(self) -> (usize, usize) {
        match self {
            Self::Smoke => (8, 1),
            Self::Light => (20, 2),
            Self::Standard => (40, 3),
            Self::Pressure => (80, 4),
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct TargetBenchmarkRequest {
    url: String,
    method: String,
    headers: Vec<HttpHeader>,
    body: Option<String>,
    body_base64: Option<String>,
    timeout_ms: u64,
    #[serde(default = "default_true")]
    allow_private: bool,
    count: usize,
    concurrency: usize,
    #[serde(default = "default_true")]
    keep_alive: bool,
    #[serde(default)]
    duration_ms: Option<u64>,
    #[serde(default)]
    rate: Option<u32>,
    #[serde(default)]
    failure_threshold_percent: Option<f64>,
}

fn default_true() -> bool {
    true
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkSample {
    elapsed_ms: f64,
    latency_ms: f64,
    status: Option<u16>,
    error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkResult {
    preset: BenchmarkPreset,
    planned_requests: usize,
    concurrency: usize,
    duration_ms: f64,
    samples: Vec<BenchmarkSample>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetBenchmarkResult {
    method: String,
    url: String,
    planned_requests: usize,
    concurrency: usize,
    duration_ms: f64,
    samples: Vec<BenchmarkSample>,
    cancelled: bool,
    stop_reason: String,
    rate: Option<u32>,
    target_duration_ms: Option<u64>,
    failure_threshold_percent: Option<f64>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct BenchmarkProgress {
    run_id: String,
    completed: usize,
    failed: usize,
    total: usize,
    elapsed_ms: f64,
    latency_ms: f64,
    status: Option<u16>,
    error: Option<String>,
}

struct TargetSpec {
    method: Method,
    url: Url,
    headers: HeaderMap,
    body: Option<Arc<Vec<u8>>>,
    request_timeout: Duration,
}

fn elapsed_ms(since: Instant) -> f64 {
    since.elapsed().as_secs_f64() * 1_000.0
}

async fn respond(mut stream: TcpStream, request_line: &str, response: &str) -> std::io::Result<()> {
    let mut request = [0; 2_048];
    let mut bytes_read = 0;

    while bytes_read < request.len() {
        let read = stream.read(&mut request[bytes_read..]).await?;
        if read == 0 {
            return Ok(());
        }
        bytes_read += read;
        if request[..bytes_read]
            .windows(4)
            .any(|bytes| bytes == b"\r\n\r\n")
        {
            break;
        }
    }

    if request[..bytes_read].starts_with(request_line.as_bytes()) {
        stream.write_all(response.as_bytes()).await?;
    }
    stream.shutdown().await
}

async fn serve_fixture(listener: TcpListener, path: String, total: usize, concurrency: usize) {
    let request_line = format!("GET {path} HTTP/1.1\r\n");
    let response = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{FIXTURE_BODY}",
        FIXTURE_BODY.len()
    );
    let mut connections = JoinSet::new();
    for _ in 0..total {
        if connections.len() >= concurrency {
            let _ = connections.join_next().await;
        }
        let Ok((stream, _)) = listener.accept().await else {
            break;
        };
        let request_line = request_line.clone();
        let response = response.clone();
        connections.spawn(async move {
            let _ = timeout(REQUEST_TIMEOUT, respond(stream, &request_line, &response)).await;
        });
    }
    while connections.join_next().await.is_some() {}
}

async fn measure_request(client: &Client, endpoint: &str, started: Instant) -> BenchmarkSample {
    let sent = Instant::now();
    let (status, error) = match client.get(endpoint).send().await {
        Ok(response) => {
            let status = response.status();
            let error = match response.bytes().await {
                Ok(body) if status.as_u16() == 200 && body == FIXTURE_BODY.as_bytes() => None,
                Ok(_) => Some("本地端点返回了意外响应".to_owned()),
                Err(error) if error.is_timeout() => Some("读取响应超时".to_owned()),
                Err(_) => Some("读取响应失败".to_owned()),
            };
            (Some(status.as_u16()), error)
        }
        Err(error) if error.is_timeout() => (None, Some("请求超时".to_owned())),
        Err(_) => (None, Some("本地端点不可达".to_owned())),
    };
    BenchmarkSample {
        elapsed_ms: elapsed_ms(started),
        latency_ms: elapsed_ms(sent),
        status,
        error,
    }
}

async fn run_fixture(preset: BenchmarkPreset) -> Result<BenchmarkResult, String> {
    let (planned_requests, concurrency) = preset.limits();
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .await
        .map_err(|error| format!("无法创建本地基准端点：{error}"))?;
    let address = listener.local_addr().map_err(|error| error.to_string())?;
    let path = format!("/ybox-benchmark/{}", uuid::Uuid::new_v4());
    let endpoint = format!("http://{address}{path}");
    let client = Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .timeout(REQUEST_TIMEOUT)
        .pool_max_idle_per_host(0)
        .build()
        .map_err(|error| format!("无法初始化本地基准：{error}"))?;
    // Dropping the join set closes the listener and cancels remaining tasks.
    let mut server = JoinSet::new();
    server.spawn(serve_fixture(listener, path, planned_requests, concurrency));
    let mut workers = JoinSet::new();
    let started = Instant::now();
    for worker in 0..concurrency {
        let client = client.clone();
        let endpoint = endpoint.clone();
        workers.spawn(async move {
            let mut samples = Vec::new();
            for _ in (worker..planned_requests).step_by(concurrency) {
                samples.push(measure_request(&client, &endpoint, started).await);
            }
            samples
        });
    }
    let mut samples = Vec::with_capacity(planned_requests);
    while let Some(result) = workers.join_next().await {
        samples.extend(result.map_err(|_| "本地基准任务异常退出".to_owned())?);
    }
    samples.sort_by(|left, right| left.elapsed_ms.total_cmp(&right.elapsed_ms));
    Ok(BenchmarkResult {
        preset,
        planned_requests,
        concurrency,
        duration_ms: elapsed_ms(started),
        samples,
    })
}

#[tauri::command]
pub async fn run_local_benchmark(preset: BenchmarkPreset) -> Result<BenchmarkResult, String> {
    let _active = ACTIVE_RUN
        .try_lock()
        .map_err(|_| "本地基准正在运行".to_owned())?;
    timeout(RUN_TIMEOUT, run_fixture(preset))
        .await
        .map_err(|_| "本地基准已超时".to_owned())?
}

struct TargetOptions {
    duration_ms: Option<u64>,
    rate: Option<u32>,
    failure_threshold_percent: Option<f64>,
}

fn validate_target_options(
    duration_ms: Option<u64>,
    rate: Option<u32>,
    failure_threshold_percent: Option<f64>,
) -> Result<TargetOptions, String> {
    if let Some(value) = duration_ms {
        if !(1_000..=TARGET_MAX_DURATION_MS).contains(&value) {
            return Err("持续时间应为 1 至 300 秒".to_owned());
        }
    }
    if let Some(value) = rate {
        if !(1..=TARGET_MAX_RATE).contains(&value) {
            return Err("速率限制应为 1 至 1000 次/秒".to_owned());
        }
    }
    if let Some(value) = failure_threshold_percent {
        if !value.is_finite() || !(1.0..=100.0).contains(&value) {
            return Err("失败率阈值应为 1 至 100 之间的百分比".to_owned());
        }
    }
    Ok(TargetOptions {
        duration_ms,
        rate,
        failure_threshold_percent,
    })
}

fn rate_offset(index: usize, rate: u32) -> Duration {
    Duration::from_nanos((index as u64).saturating_mul(1_000_000_000) / u64::from(rate))
}

fn scheduled_start(
    started: Instant,
    deadline: Option<Instant>,
    index: usize,
    rate: u32,
) -> Instant {
    let scheduled = started + rate_offset(index, rate);
    match deadline {
        Some(deadline) if scheduled >= deadline => deadline,
        _ => scheduled,
    }
}

fn target_error(error: reqwest::Error) -> String {
    if error.is_timeout() {
        "请求超时".to_owned()
    } else if error.is_connect() {
        "连接失败".to_owned()
    } else {
        "请求失败".to_owned()
    }
}

async fn measure_target(
    client: &Client,
    spec: &TargetSpec,
    started: Instant,
    cancel: &CancellationToken,
) -> Option<BenchmarkSample> {
    let sent = Instant::now();
    let request_future = async {
        let mut builder = client
            .request(spec.method.clone(), spec.url.clone())
            .headers(spec.headers.clone());
        if allows_request_body(&spec.method) {
            if let Some(body) = &spec.body {
                builder = builder.body(body.as_ref().clone());
            }
        }
        let mut response = match builder.send().await {
            Ok(response) => response,
            Err(error) => return (None, Some(target_error(error))),
        };
        let status = response.status().as_u16();
        let mut error_message = if status >= 400 {
            Some(format!("HTTP {status}"))
        } else {
            None
        };
        let mut received = 0usize;
        if spec.method != Method::HEAD {
            loop {
                match response.chunk().await {
                    Ok(Some(chunk)) => {
                        received += chunk.len();
                        if received >= TARGET_MAX_RESPONSE_BYTES {
                            break;
                        }
                    }
                    Ok(None) => break,
                    Err(error) => {
                        error_message = Some(target_error(error));
                        break;
                    }
                }
            }
        }
        (Some(status), error_message)
    };
    let (status, error) = tokio::select! {
        _ = cancel.cancelled() => return None,
        result = timeout(spec.request_timeout, request_future) => match result {
            Ok(outcome) => outcome,
            Err(_) => (None, Some("请求超时".to_owned())),
        },
    };
    Some(BenchmarkSample {
        elapsed_ms: elapsed_ms(started),
        latency_ms: elapsed_ms(sent),
        status,
        error,
    })
}

async fn run_target(
    app: &AppHandle,
    run_id: &str,
    request: TargetBenchmarkRequest,
    cancel: CancellationToken,
) -> Result<TargetBenchmarkResult, String> {
    if request.url.len() > MAX_HTTP_URL_BYTES {
        return Err("请求 URL 不能超过 8 KiB".to_owned());
    }
    let mut url =
        Url::parse(request.url.trim()).map_err(|_| "请输入有效的 HTTP 或 HTTPS URL".to_owned())?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err("请输入有效的 HTTP 或 HTTPS URL".to_owned());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("请在授权页设置凭据".to_owned());
    }
    url.set_fragment(None);
    let method = match request.method.as_str() {
        "GET" => Method::GET,
        "POST" => Method::POST,
        "PUT" => Method::PUT,
        "PATCH" => Method::PATCH,
        "DELETE" => Method::DELETE,
        "HEAD" => Method::HEAD,
        "OPTIONS" => Method::OPTIONS,
        _ => return Err("不支持此 HTTP 方法".to_owned()),
    };
    let mut payload = request_body(request.body, request.body_base64)?;
    if !allows_request_body(&method) {
        payload = None;
    }
    let headers = request_headers(request.headers)?;
    let options = validate_target_options(
        request.duration_ms,
        request.rate,
        request.failure_threshold_percent,
    )?;
    let request_timeout = Duration::from_millis(request.timeout_ms.clamp(1_000, 120_000));
    let target_duration = options.duration_ms.map(Duration::from_millis);
    let planned = match target_duration {
        Some(_) => TARGET_MAX_DURATION_REQUESTS,
        None => request.count.clamp(1, TARGET_MAX_REQUESTS),
    };
    let concurrency = request
        .concurrency
        .clamp(1, TARGET_MAX_CONCURRENCY)
        .min(planned);
    let destination = checked_destination(&url, request.allow_private).await?;
    let host = url.host_str().ok_or("缺少主机")?.to_owned();
    let mut builder = Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .timeout(request_timeout)
        .resolve(&host, destination);
    if !request.keep_alive {
        builder = builder.pool_max_idle_per_host(0);
    }
    let client = builder
        .build()
        .map_err(|error| format!("无法初始化压测客户端：{}", error.without_url()))?;
    let method_label = method.as_str().to_owned();
    let url_label = url.to_string();
    let spec = Arc::new(TargetSpec {
        method,
        url,
        headers,
        body: payload.map(Arc::new),
        request_timeout,
    });
    let started = Instant::now();
    let deadline = target_duration.map(|duration| started + duration);
    let next = Arc::new(AtomicUsize::new(0));
    let completed = Arc::new(AtomicUsize::new(0));
    let failed = Arc::new(AtomicUsize::new(0));
    let threshold_hit = Arc::new(AtomicBool::new(false));
    let minimum_samples = planned.min(5);
    let mut workers = JoinSet::new();
    for _ in 0..concurrency {
        let client = client.clone();
        let spec = spec.clone();
        let next = next.clone();
        let completed = completed.clone();
        let failed = failed.clone();
        let threshold_hit = threshold_hit.clone();
        let cancel = cancel.clone();
        let app = app.clone();
        let run_id = run_id.to_owned();
        let rate = options.rate;
        let failure_threshold = options.failure_threshold_percent;
        workers.spawn(async move {
            let mut samples = Vec::new();
            loop {
                if cancel.is_cancelled() {
                    break;
                }
                if deadline.is_some_and(|deadline| Instant::now() >= deadline) {
                    break;
                }
                let index = next.fetch_add(1, Ordering::Relaxed);
                if index >= planned {
                    break;
                }
                if let Some(rate) = rate {
                    let scheduled = scheduled_start(started, deadline, index, rate);
                    if scheduled > Instant::now() {
                        tokio::select! {
                            _ = cancel.cancelled() => break,
                            _ = tokio::time::sleep_until(tokio::time::Instant::from_std(scheduled)) => {}
                        }
                    }
                    if cancel.is_cancelled()
                        || deadline.is_some_and(|deadline| Instant::now() >= deadline)
                    {
                        break;
                    }
                }
                let Some(sample) = measure_target(&client, &spec, started, &cancel).await else {
                    break;
                };
                let failed_count = if sample.error.is_some() {
                    failed.fetch_add(1, Ordering::Relaxed) + 1
                } else {
                    failed.load(Ordering::Relaxed)
                };
                let done = completed.fetch_add(1, Ordering::Relaxed) + 1;
                let _ = app.emit(
                    "benchmark-progress",
                    BenchmarkProgress {
                        run_id: run_id.clone(),
                        completed: done,
                        failed: failed_count,
                        total: planned,
                        elapsed_ms: elapsed_ms(started),
                        latency_ms: sample.latency_ms,
                        status: sample.status,
                        error: sample.error.clone(),
                    },
                );
                samples.push(sample);
                if let Some(threshold) = failure_threshold {
                    if done >= minimum_samples
                        && (failed_count as f64) * 100.0 >= threshold * (done as f64)
                    {
                        threshold_hit.store(true, Ordering::Relaxed);
                        cancel.cancel();
                        break;
                    }
                }
            }
            samples
        });
    }
    let mut samples = Vec::with_capacity(planned);
    while let Some(result) = workers.join_next().await {
        if let Ok(mut worker_samples) = result {
            samples.append(&mut worker_samples);
        }
    }
    let stop_reason = if threshold_hit.load(Ordering::Relaxed) {
        "failure-threshold"
    } else if deadline.is_some() && cancel.is_cancelled() {
        "cancelled"
    } else if deadline.is_none() && samples.len() >= planned {
        "completed"
    } else if deadline.is_none() {
        "cancelled"
    } else if samples.len() >= planned {
        "limit"
    } else {
        "duration"
    };
    let cancelled = matches!(stop_reason, "cancelled" | "failure-threshold");
    samples.sort_by(|left, right| left.elapsed_ms.total_cmp(&right.elapsed_ms));
    Ok(TargetBenchmarkResult {
        method: method_label,
        url: url_label,
        planned_requests: planned,
        concurrency,
        duration_ms: elapsed_ms(started),
        samples,
        cancelled,
        stop_reason: stop_reason.to_owned(),
        rate: options.rate,
        target_duration_ms: options.duration_ms,
        failure_threshold_percent: options.failure_threshold_percent,
    })
}

#[tauri::command]
pub async fn run_target_benchmark(
    app: AppHandle,
    state: State<'_, BenchmarkState>,
    run_id: String,
    request: TargetBenchmarkRequest,
) -> Result<TargetBenchmarkResult, String> {
    if run_id.trim().is_empty() || run_id.len() > 128 {
        return Err("压测标识无效".to_owned());
    }
    let cancel = CancellationToken::new();
    {
        let mut active = state.0.lock().await;
        if active.is_some() {
            return Err("已有压测正在运行".to_owned());
        }
        *active = Some(ActiveBenchmark {
            run_id: run_id.clone(),
            cancel: cancel.clone(),
        });
    }
    let result = run_target(&app, &run_id, request, cancel).await;
    {
        let mut active = state.0.lock().await;
        if active
            .as_ref()
            .is_some_and(|benchmark| benchmark.run_id == run_id)
        {
            *active = None;
        }
    }
    result
}

#[tauri::command]
pub async fn cancel_target_benchmark(
    state: State<'_, BenchmarkState>,
    run_id: Option<String>,
) -> Result<(), String> {
    let active = state.0.lock().await;
    match active.as_ref() {
        Some(benchmark)
            if run_id
                .as_deref()
                .is_none_or(|value| value == benchmark.run_id) =>
        {
            benchmark.cancel.cancel();
            Ok(())
        }
        Some(_) => Err("压测任务已变化".to_owned()),
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn pressure_preset_measures_the_whole_bounded_fixture() {
        let result = run_local_benchmark(BenchmarkPreset::Pressure)
            .await
            .expect("loopback benchmark");
        assert_eq!(result.samples.len(), 80);
        assert_eq!(result.planned_requests, 80);
        assert_eq!(result.concurrency, 4);
        assert!(result.duration_ms.is_finite() && result.duration_ms > 0.0);
        assert!(result.samples.iter().all(|sample| {
            sample.status == Some(200) && sample.error.is_none() && sample.latency_ms >= 0.0
        }));
    }

    #[test]
    fn validates_target_duration_rate_and_failure_threshold() {
        assert!(validate_target_options(None, None, None).is_ok());
        assert!(validate_target_options(Some(10_000), Some(50), Some(25.5)).is_ok());
        assert!(validate_target_options(Some(500), None, None).is_err());
        assert!(validate_target_options(Some(300_001), None, None).is_err());
        assert!(validate_target_options(None, Some(0), None).is_err());
        assert!(validate_target_options(None, Some(1_001), None).is_err());
        assert!(validate_target_options(None, None, Some(0.0)).is_err());
        assert!(validate_target_options(None, None, Some(f64::NAN)).is_err());
    }

    #[test]
    fn rate_offset_paces_requests_evenly() {
        assert_eq!(rate_offset(0, 100), Duration::ZERO);
        assert_eq!(rate_offset(1, 100), Duration::from_millis(10));
        assert_eq!(rate_offset(9, 100), Duration::from_millis(90));
    }

    #[test]
    fn rate_schedule_is_capped_at_deadline() {
        let started = Instant::now();
        let deadline = started + Duration::from_secs(1);
        assert_eq!(
            scheduled_start(started, Some(deadline), 1, 100),
            started + Duration::from_millis(10)
        );
        assert_eq!(scheduled_start(started, Some(deadline), 100, 1), deadline);
    }
}
