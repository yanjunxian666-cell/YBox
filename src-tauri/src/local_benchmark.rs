use std::net::Ipv4Addr;
use std::time::{Duration, Instant};

use reqwest::{redirect::Policy, Client};
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Mutex;
use tokio::task::JoinSet;
use tokio::time::timeout;

// This benchmark has no target argument. It can only reach its own listener.
static ACTIVE_RUN: Mutex<()> = Mutex::const_new(());
const REQUEST_TIMEOUT: Duration = Duration::from_secs(1);
const RUN_TIMEOUT: Duration = Duration::from_secs(6);
const FIXTURE_BODY: &str = r#"{"status":"ok"}"#;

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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkSample {
    elapsed_ms: f64,
    latency_ms: f64,
    status: Option<u16>,
    error: Option<&'static str>,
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
                Ok(_) => Some("本地端点返回了意外响应"),
                Err(error) if error.is_timeout() => Some("读取响应超时"),
                Err(_) => Some("读取响应失败"),
            };
            (Some(status.as_u16()), error)
        }
        Err(error) if error.is_timeout() => (None, Some("请求超时")),
        Err(_) => (None, Some("本地端点不可达")),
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
    // Dropping the join sets closes the listener and cancels remaining tasks.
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
}
