use crate::operations::terminal::Terminals;
use crate::storage::Storage;
use bytes::Bytes;
use http_body_util::{BodyExt, Full, Limited};
use hyper::body::Incoming;
use hyper::{header, Method, Request, StatusCode};
use hyper_util::rt::TokioIo;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io;
use std::path::{Component, Path, PathBuf};
use std::pin::Pin;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering as AtomicOrdering};
use std::sync::{Arc, Mutex as StdMutex};
use std::task::{Context, Poll};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadBuf};
use tokio::process::Command;
use tokio::sync::{mpsc, Mutex, Notify};
use tokio::time::timeout;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const SETTINGS_KEY: &str = "docker_preferences";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(12);
const STREAM_OPEN_TIMEOUT: Duration = Duration::from_secs(20);
const PING_TIMEOUT: Duration = Duration::from_secs(2);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const CONNECT_ATTEMPTS: usize = 2;
const CONNECT_RETRY_DELAY: Duration = Duration::from_millis(200);
const MAX_RESPONSE_BYTES: usize = 64 * 1024 * 1024;
const MAX_BUILD_OUTPUT: usize = 256 * 1024;
const MAX_LOG_LENGTH: usize = 512 * 1024;
const MAX_LOG_SESSIONS: usize = 12;
const MAX_PULL_SECONDS: u64 = 600;
const CONNECTION_TTL: Duration = Duration::from_secs(10);
const CONNECT_FAILURE_TTL: Duration = Duration::from_secs(12);
const EVENT_FILTERS: &str = r#"{"type":["container","image","network","volume"]}"#;
const LOG_READ_WAIT: Duration = Duration::from_secs(1);
const WSL_ENGINE_PORT: u16 = 23750;

fn docker_cli() -> std::path::PathBuf {
    #[cfg(windows)]
    {
        // Docker Desktop ships both a POSIX shell wrapper named `docker` and `docker.exe`.
        // Resolving the `.exe` explicitly avoids CreateProcessW picking the non-executable script.
        if let Some(path) = std::env::var_os("PATH") {
            for directory in std::env::split_paths(&path) {
                let candidate = directory.join("docker.exe");
                if candidate.is_file() {
                    return candidate;
                }
            }
        }
        std::path::PathBuf::from("docker.exe")
    }
    #[cfg(not(windows))]
    {
        std::path::PathBuf::from("docker")
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum DockerTransport {
    UnixSocket { path: String },
    NamedPipe { path: String },
    Wsl { distro: String, port: u16 },
}

impl DockerTransport {
    fn label(&self) -> String {
        match self {
            DockerTransport::UnixSocket { path } => format!("unix://{path}"),
            DockerTransport::NamedPipe { path } => {
                let name = path.strip_prefix(r"\\.\pipe\").unwrap_or(path);
                format!("npipe:////./pipe/{name}")
            }
            DockerTransport::Wsl { distro, .. } => format!("wsl://{distro}"),
        }
    }

    fn kind(&self) -> &'static str {
        match self {
            DockerTransport::UnixSocket { .. } => "Unix Socket",
            DockerTransport::NamedPipe { .. } => "命名管道",
            DockerTransport::Wsl { .. } => "WSL 虚拟环境",
        }
    }
}

fn parse_transport(raw: &str) -> Result<DockerTransport, String> {
    let value = raw.trim();
    if value.is_empty() {
        return Err("Docker 端点不能为空".into());
    }
    if value.len() > 512 || value.chars().any(char::is_control) {
        return Err("Docker 端点格式无效".into());
    }
    if value.starts_with("tcp://") || value.starts_with("http://") || value.starts_with("https://")
    {
        return Err(
            "暂不支持 TCP 远程 Docker 引擎，请使用 WSL 虚拟 Docker 环境或本机命名管道/Unix Socket"
                .into(),
        );
    }
    if value.starts_with("npipe://")
        || value.starts_with(r"\\.\pipe\")
        || value.starts_with("//./pipe/")
    {
        let stripped = value
            .strip_prefix("npipe://")
            .unwrap_or(value)
            .replace('/', "\\");
        if let Some(name) = stripped.strip_prefix(r"\\.\pipe\") {
            if !name.is_empty()
                && name.len() <= 128
                && name
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
            {
                return Ok(DockerTransport::NamedPipe {
                    path: format!(r"\\.\pipe\{name}"),
                });
            }
        }
        return Err("Docker 命名管道格式无效，应类似 npipe:////./pipe/docker_engine".into());
    }
    if let Some(path) = value.strip_prefix("unix://") {
        if path.starts_with('/') && path.len() <= 512 {
            return Ok(DockerTransport::UnixSocket {
                path: path.to_owned(),
            });
        }
        return Err("Docker Unix Socket 路径必须以 / 开头".into());
    }
    Err("无法识别的 Docker 端点格式，请使用 npipe:// 或 unix://".into())
}

fn push_candidate(list: &mut Vec<(String, String)>, raw: &str, source: &str) {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return;
    }
    if list
        .iter()
        .any(|(existing, _)| existing.eq_ignore_ascii_case(trimmed))
    {
        return;
    }
    list.push((trimmed.to_owned(), source.to_owned()));
}

fn docker_config_dir() -> Option<PathBuf> {
    if let Some(directory) = std::env::var_os("DOCKER_CONFIG").filter(|value| !value.is_empty()) {
        return Some(PathBuf::from(directory));
    }
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))?;
    Some(PathBuf::from(home).join(".docker"))
}

fn docker_context_endpoint() -> Option<(String, String)> {
    let root = docker_config_dir()?;
    let context = std::env::var("DOCKER_CONTEXT")
        .ok()
        .filter(|value| !value.is_empty() && value != "default")
        .or_else(|| {
            let config = std::fs::read_to_string(root.join("config.json")).ok()?;
            let value: Value = serde_json::from_str(&config).ok()?;
            value
                .get("currentContext")
                .and_then(|entry| entry.as_str())
                .filter(|name| !name.is_empty() && *name != "default")
                .map(str::to_owned)
        })?;
    let meta_root = root.join("contexts").join("meta");
    for entry in std::fs::read_dir(meta_root).ok()? {
        let Ok(entry) = entry else { continue };
        let Ok(text) = std::fs::read_to_string(entry.path().join("meta.json")) else {
            continue;
        };
        let Ok(meta) = serde_json::from_str::<Value>(&text) else {
            continue;
        };
        if meta.get("Name").and_then(|value| value.as_str()) != Some(context.as_str()) {
            continue;
        }
        let host = meta
            .get("Endpoints")
            .and_then(|value| value.get("docker"))
            .and_then(|value| value.get("Host"))
            .and_then(|value| value.as_str())?;
        return Some((context, host.to_owned()));
    }
    None
}

fn endpoint_candidates(custom: Option<&str>) -> Vec<(String, String)> {
    let mut list = Vec::new();
    if let Some(custom) = custom.filter(|value| !value.trim().is_empty()) {
        push_candidate(&mut list, custom, "自定义端点");
        return list;
    }
    if let Ok(host) = std::env::var("DOCKER_HOST") {
        push_candidate(&mut list, &host, "环境变量 DOCKER_HOST");
    }
    if let Some((context, host)) = docker_context_endpoint() {
        push_candidate(&mut list, &host, &format!("Docker 上下文 {context}"));
    }
    #[cfg(windows)]
    for pipe in ["docker_engine", "dockerDesktopLinuxEngine"] {
        push_candidate(&mut list, &format!("npipe:////./pipe/{pipe}"), "自动检测");
    }
    #[cfg(unix)]
    {
        push_candidate(&mut list, "unix:///var/run/docker.sock", "自动检测");
        if let Ok(runtime) = std::env::var("XDG_RUNTIME_DIR") {
            if !runtime.is_empty() {
                push_candidate(
                    &mut list,
                    &format!("unix://{}/docker.sock", runtime.trim_end_matches('/')),
                    "自动检测",
                );
            }
        }
        if let Some(home) = std::env::var_os("HOME") {
            let socket = PathBuf::from(home).join(".docker/run/docker.sock");
            push_candidate(
                &mut list,
                &format!("unix://{}", socket.display()),
                "自动检测",
            );
        }
    }
    list
}

enum Socket {
    #[cfg(windows)]
    Pipe(tokio::net::windows::named_pipe::NamedPipeClient),
    #[cfg(unix)]
    Unix(tokio::net::UnixStream),
    Tcp(tokio::net::TcpStream),
}

impl AsyncRead for Socket {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        match &mut *self {
            #[cfg(windows)]
            Socket::Pipe(stream) => Pin::new(stream).poll_read(cx, buf),
            #[cfg(unix)]
            Socket::Unix(stream) => Pin::new(stream).poll_read(cx, buf),
            Socket::Tcp(stream) => Pin::new(stream).poll_read(cx, buf),
        }
    }
}

impl AsyncWrite for Socket {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        match &mut *self {
            #[cfg(windows)]
            Socket::Pipe(stream) => Pin::new(stream).poll_write(cx, buf),
            #[cfg(unix)]
            Socket::Unix(stream) => Pin::new(stream).poll_write(cx, buf),
            Socket::Tcp(stream) => Pin::new(stream).poll_write(cx, buf),
        }
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        match &mut *self {
            #[cfg(windows)]
            Socket::Pipe(stream) => Pin::new(stream).poll_flush(cx),
            #[cfg(unix)]
            Socket::Unix(stream) => Pin::new(stream).poll_flush(cx),
            Socket::Tcp(stream) => Pin::new(stream).poll_flush(cx),
        }
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        match &mut *self {
            #[cfg(windows)]
            Socket::Pipe(stream) => Pin::new(stream).poll_shutdown(cx),
            #[cfg(unix)]
            Socket::Unix(stream) => Pin::new(stream).poll_shutdown(cx),
            Socket::Tcp(stream) => Pin::new(stream).poll_shutdown(cx),
        }
    }
}

enum ConnectError {
    Timeout,
    Io(io::Error),
}

async fn connect_with_retry<T, F, Fut>(
    attempt_timeout: Duration,
    mut connect: F,
) -> Result<T, ConnectError>
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = io::Result<T>>,
{
    let mut last_error = ConnectError::Timeout;
    for attempt in 0..CONNECT_ATTEMPTS {
        match timeout(attempt_timeout, connect()).await {
            Ok(Ok(stream)) => return Ok(stream),
            Ok(Err(error)) => last_error = ConnectError::Io(error),
            Err(_) => last_error = ConnectError::Timeout,
        }
        if attempt + 1 < CONNECT_ATTEMPTS {
            tokio::time::sleep(CONNECT_RETRY_DELAY).await;
        }
    }
    Err(last_error)
}

async fn open_socket(transport: &DockerTransport, limit: Duration) -> Result<Socket, String> {
    let attempt_timeout = limit.min(CONNECT_TIMEOUT);
    match transport {
        #[cfg(windows)]
        DockerTransport::NamedPipe { path } => {
            tokio::net::windows::named_pipe::ClientOptions::new()
                .open(path)
                .map(Socket::Pipe)
                .map_err(|error| format!("无法打开 Docker 命名管道 {path}：{error}"))
        }
        #[cfg(not(windows))]
        DockerTransport::NamedPipe { .. } => Err("当前系统不支持 Windows 命名管道".into()),
        #[cfg(unix)]
        DockerTransport::UnixSocket { path } => {
            match connect_with_retry(attempt_timeout, || tokio::net::UnixStream::connect(path))
                .await
            {
                Ok(stream) => Ok(Socket::Unix(stream)),
                Err(ConnectError::Timeout) => Err(format!("连接 Docker Unix Socket {path} 超时")),
                Err(ConnectError::Io(error)) => {
                    Err(format!("无法连接 Docker Unix Socket {path}：{error}"))
                }
            }
        }
        #[cfg(not(unix))]
        DockerTransport::UnixSocket { .. } => Err("当前系统不支持 Unix Socket".into()),
        DockerTransport::Wsl { port, .. } => {
            match connect_with_retry(attempt_timeout, || {
                tokio::net::TcpStream::connect(("127.0.0.1", *port))
            })
            .await
            {
                Ok(stream) => Ok(Socket::Tcp(stream)),
                Err(ConnectError::Timeout) => {
                    Err(format!("连接 WSL 虚拟 Docker 引擎端口 {port} 超时"))
                }
                Err(ConnectError::Io(error)) => {
                    let detail = if error.raw_os_error() == Some(10061) {
                        "引擎没有在监听，可能尚未启动".to_owned()
                    } else {
                        error.to_string()
                    };
                    Err(format!(
                        "无法连接 WSL 虚拟 Docker 引擎端口 {port}：{detail}"
                    ))
                }
            }
        }
    }
}

struct DockerResponse {
    status: StatusCode,
    headers: header::HeaderMap,
    body: Incoming,
}

async fn collect_body(body: Incoming, limit: Duration) -> Result<Bytes, String> {
    let limited = Limited::new(body, MAX_RESPONSE_BYTES);
    let collected = timeout(limit, limited.collect())
        .await
        .map_err(|_| "读取 Docker 响应超时".to_string())?
        .map_err(|error| format!("读取 Docker 响应失败：{error}"))?;
    Ok(collected.to_bytes())
}

fn docker_error(status: StatusCode, body: &[u8]) -> String {
    let message = serde_json::from_slice::<Value>(body)
        .ok()
        .and_then(|value| {
            value
                .get("message")
                .and_then(|entry| entry.as_str())
                .map(str::to_owned)
        })
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| {
            let text = String::from_utf8_lossy(body);
            let trimmed = text.trim();
            if trimmed.is_empty() {
                status.canonical_reason().unwrap_or("请求失败").to_owned()
            } else {
                trimmed.chars().take(400).collect()
            }
        });
    format!("Docker 引擎错误（{}）：{message}", status.as_u16())
}

impl DockerResponse {
    async fn ok(self, limit: Duration) -> Result<Bytes, String> {
        let status = self.status;
        let body = collect_body(self.body, limit).await?;
        if status.is_success() || status.as_u16() == 304 {
            Ok(body)
        } else {
            Err(docker_error(status, &body))
        }
    }

    async fn stream(self) -> Result<Incoming, String> {
        if self.status.is_success() {
            Ok(self.body)
        } else {
            let status = self.status;
            let body = collect_body(self.body, Duration::from_secs(10))
                .await
                .unwrap_or_default();
            Err(docker_error(status, &body))
        }
    }
}

#[derive(Clone)]
struct DockerConnection {
    transport: DockerTransport,
    api_version: Option<String>,
    endpoint: String,
    source: String,
    server_version: String,
}

impl DockerConnection {
    fn versioned(&self, path: &str) -> String {
        match self.api_version.as_deref() {
            Some(version) if !version.is_empty() => format!("/v{version}{path}"),
            _ => path.to_owned(),
        }
    }

    async fn send(
        &self,
        method: Method,
        path: &str,
        query: &[(&str, &str)],
        body: Option<Vec<u8>>,
        limit: Duration,
    ) -> Result<DockerResponse, String> {
        let mut target = self.versioned(path);
        if !query.is_empty() {
            let mut serializer = url::form_urlencoded::Serializer::new(String::new());
            for (key, value) in query {
                serializer.append_pair(key, value);
            }
            target.push('?');
            target.push_str(&serializer.finish());
        }
        let socket = open_socket(&self.transport, limit).await?;
        let mut builder = Request::builder()
            .method(method)
            .uri(target)
            .header(header::HOST, "docker")
            .header(header::CONNECTION, "close");
        if body.is_some() {
            builder = builder.header(header::CONTENT_TYPE, "application/json");
        }
        let request = builder
            .body(Full::new(Bytes::from(body.unwrap_or_default())))
            .map_err(|error| format!("构造 Docker 请求失败：{error}"))?;
        let (mut sender, connection) = timeout(
            limit,
            hyper::client::conn::http1::handshake(TokioIo::new(socket)),
        )
        .await
        .map_err(|_| "连接 Docker 引擎超时".to_string())?
        .map_err(|error| format!("连接 Docker 引擎失败：{error}"))?;
        tokio::spawn(async move {
            let _ = connection.await;
        });
        let response = timeout(limit, sender.send_request(request))
            .await
            .map_err(|_| "Docker 引擎响应超时".to_string())?
            .map_err(|error| format!("Docker 请求失败：{error}"))?;
        Ok(DockerResponse {
            status: response.status(),
            headers: response.headers().clone(),
            body: response.into_body(),
        })
    }

    async fn get_json<T: DeserializeOwned>(
        &self,
        path: &str,
        query: &[(&str, &str)],
    ) -> Result<T, String> {
        self.get_json_timeout(path, query, REQUEST_TIMEOUT).await
    }

    async fn get_json_timeout<T: DeserializeOwned>(
        &self,
        path: &str,
        query: &[(&str, &str)],
        limit: Duration,
    ) -> Result<T, String> {
        let response = self.send(Method::GET, path, query, None, limit).await?;
        let bytes = response.ok(limit).await?;
        serde_json::from_slice(&bytes).map_err(|error| format!("解析 Docker 响应失败：{error}"))
    }

    async fn post_json(&self, path: &str, body: Value) -> Result<Value, String> {
        self.post_json_with_query(path, &[], body).await
    }

    async fn post_json_with_query(
        &self,
        path: &str,
        query: &[(&str, &str)],
        body: Value,
    ) -> Result<Value, String> {
        let payload = serde_json::to_vec(&body).map_err(|error| error.to_string())?;
        let response = self
            .send(Method::POST, path, query, Some(payload), REQUEST_TIMEOUT)
            .await?;
        let bytes = response.ok(REQUEST_TIMEOUT).await?;
        if bytes.is_empty() {
            return Ok(Value::Null);
        }
        Ok(serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    async fn post_empty(
        &self,
        path: &str,
        query: &[(&str, &str)],
        limit: Duration,
    ) -> Result<(), String> {
        let response = self.send(Method::POST, path, query, None, limit).await?;
        response.ok(limit).await?;
        Ok(())
    }

    async fn delete(&self, path: &str, query: &[(&str, &str)]) -> Result<(), String> {
        let response = self
            .send(Method::DELETE, path, query, None, REQUEST_TIMEOUT)
            .await?;
        response.ok(REQUEST_TIMEOUT).await?;
        Ok(())
    }

    async fn open_stream(
        &self,
        method: Method,
        path: &str,
        query: &[(&str, &str)],
        limit: Duration,
    ) -> Result<Incoming, String> {
        let response = self.send(method, path, query, None, limit).await?;
        response.stream().await
    }
}

fn is_api_version(value: &str) -> bool {
    let mut parts = value.split('.');
    matches!(
        (parts.next(), parts.next(), parts.next()),
        (Some(major), Some(minor), None)
            if !major.is_empty()
                && !minor.is_empty()
                && major.bytes().all(|byte| byte.is_ascii_digit())
                && minor.bytes().all(|byte| byte.is_ascii_digit())
    )
}

async fn negotiate(transport: &DockerTransport) -> Result<DockerConnection, String> {
    let probe = DockerConnection {
        transport: transport.clone(),
        api_version: None,
        endpoint: transport.label(),
        source: String::new(),
        server_version: String::new(),
    };
    let response = probe
        .send(Method::GET, "/_ping", &[], None, PING_TIMEOUT)
        .await?;
    let header_version = response
        .headers
        .get("api-version")
        .and_then(|value| value.to_str().ok())
        .map(|value| value.trim().to_owned())
        .filter(|value| is_api_version(value));
    let _ = response.ok(PING_TIMEOUT).await?;
    let mut api_version = header_version;
    let mut server_version = String::new();
    if let Ok(version) = probe
        .get_json_timeout::<Value>("/version", &[], PING_TIMEOUT)
        .await
    {
        if api_version.is_none() {
            api_version = version
                .get("ApiVersion")
                .and_then(|value| value.as_str())
                .map(str::to_owned)
                .filter(|value| is_api_version(value));
        }
        server_version = version
            .get("Version")
            .and_then(|value| value.as_str())
            .unwrap_or("")
            .to_owned();
    }
    Ok(DockerConnection {
        transport: transport.clone(),
        api_version,
        endpoint: transport.label(),
        source: String::new(),
        server_version,
    })
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerPreferences {
    #[serde(default)]
    endpoint: Option<String>,
    #[serde(default)]
    mode: Option<String>,
    #[serde(default)]
    wsl_distro: Option<String>,
}

impl DockerPreferences {
    fn effective_mode(&self) -> &'static str {
        match self.mode.as_deref() {
            Some("auto") => "auto",
            Some("custom") => "custom",
            Some("wsl") => "wsl",
            _ => {
                if self
                    .endpoint
                    .as_deref()
                    .is_some_and(|value| !value.trim().is_empty())
                {
                    "custom"
                } else {
                    #[cfg(windows)]
                    {
                        "wsl"
                    }
                    #[cfg(not(windows))]
                    {
                        "auto"
                    }
                }
            }
        }
    }
}

fn load_preferences(storage: &Storage) -> DockerPreferences {
    storage
        .get_setting(SETTINGS_KEY)
        .ok()
        .flatten()
        .and_then(|value| serde_json::from_value(value).ok())
        .unwrap_or_default()
}

#[derive(Default)]
pub struct DockerState {
    connection: Mutex<Option<(DockerConnection, Instant)>>,
    connect_failure: Mutex<Option<(String, Instant)>>,
    connect_gate: Mutex<()>,
    logs: StdMutex<HashMap<String, Arc<LogSession>>>,
    pull: StdMutex<Option<CancellationToken>>,
    build: StdMutex<Option<CancellationToken>>,
    compose: StdMutex<Option<CancellationToken>>,
    events: StdMutex<Option<(String, CancellationToken)>>,
    wsl_stopped: AtomicBool,
}

fn begin_docker_task(
    slot: &StdMutex<Option<CancellationToken>>,
    label: &str,
) -> Result<CancellationToken, String> {
    let mut active = slot.lock().map_err(|_| "Docker 任务状态异常")?;
    if active.is_some() {
        return Err(format!("已有{label}任务正在进行，请等待完成或先取消"));
    }
    let token = CancellationToken::new();
    *active = Some(token.clone());
    Ok(token)
}

fn end_docker_task(slot: &StdMutex<Option<CancellationToken>>) {
    if let Ok(mut active) = slot.lock() {
        *active = None;
    }
}

fn cancel_docker_task(slot: &StdMutex<Option<CancellationToken>>) {
    if let Ok(active) = slot.lock() {
        if let Some(token) = active.as_ref() {
            token.cancel();
        }
    }
}

#[tauri::command]
pub fn cancel_docker_pull_image(state: State<'_, DockerState>) -> Result<(), String> {
    cancel_docker_task(&state.pull);
    Ok(())
}

#[tauri::command]
pub fn cancel_docker_build_image(state: State<'_, DockerState>) -> Result<(), String> {
    cancel_docker_task(&state.build);
    Ok(())
}

async fn fresh_connection(state: &DockerState) -> Option<DockerConnection> {
    let cached = state.connection.lock().await;
    let (connection, checked_at) = cached.as_ref()?;
    (checked_at.elapsed() < CONNECTION_TTL).then(|| connection.clone())
}

async fn recent_connection_failure(state: &DockerState) -> Option<String> {
    let cached = state.connect_failure.lock().await;
    let (message, failed_at) = cached.as_ref()?;
    (failed_at.elapsed() < CONNECT_FAILURE_TTL).then(|| message.clone())
}

pub(super) async fn clear_docker_connection(state: &DockerState) {
    *state.connection.lock().await = None;
    *state.connect_failure.lock().await = None;
}

async fn docker_connection(
    storage: &Storage,
    state: &DockerState,
) -> Result<DockerConnection, String> {
    if let Some(connection) = fresh_connection(state).await {
        return Ok(connection);
    }
    if let Some(message) = recent_connection_failure(state).await {
        return Err(message);
    }
    // 同一时间只允许一个连接检查。其他页面不等待启动过程，避免操作被卡住。
    let Ok(_gate) = state.connect_gate.try_lock() else {
        return Err("正在连接虚拟 Docker 环境，请稍候。可以先切换其他功能或打开连接设置。".into());
    };
    if let Some(connection) = fresh_connection(state).await {
        return Ok(connection);
    }
    let previous = {
        let cached = state.connection.lock().await;
        cached
            .as_ref()
            .map(|(connection, _)| (connection.transport.clone(), connection.source.clone()))
    };
    if let Some((transport, source)) = previous {
        match negotiate(&transport).await {
            Ok(mut fresh) => {
                fresh.source = source;
                let snapshot = fresh.clone();
                *state.connection.lock().await = Some((fresh, Instant::now()));
                *state.connect_failure.lock().await = None;
                return Ok(snapshot);
            }
            Err(_) => *state.connection.lock().await = None,
        }
    }
    match open_preferred_connection(storage, state).await {
        Ok(connection) => {
            *state.connection.lock().await = Some((connection.clone(), Instant::now()));
            *state.connect_failure.lock().await = None;
            Ok(connection)
        }
        Err(error) => {
            *state.connect_failure.lock().await = Some((error.clone(), Instant::now()));
            Err(error)
        }
    }
}

async fn open_preferred_connection(
    storage: &Storage,
    state: &DockerState,
) -> Result<DockerConnection, String> {
    let preferences = load_preferences(storage);
    let mode = preferences.effective_mode();
    let mut failures = Vec::new();
    if matches!(mode, "wsl" | "auto") {
        match wsl_connection(state, preferences.wsl_distro.as_deref()).await {
            Ok(connection) => return Ok(connection),
            Err(error) => failures.push(format!("WSL 虚拟环境：{error}")),
        }
    }
    if mode != "wsl" {
        let custom = if mode == "custom" {
            preferences.endpoint.as_deref()
        } else {
            None
        };
        if mode == "custom" && custom.is_none() {
            failures.push("自定义模式：未配置 Docker 端点".into());
        } else {
            for (raw, source) in endpoint_candidates(custom) {
                let transport = match parse_transport(&raw) {
                    Ok(transport) => transport,
                    Err(error) => {
                        failures.push(format!("{}：{error}", raw.trim()));
                        continue;
                    }
                };
                match negotiate(&transport).await {
                    Ok(mut connection) => {
                        connection.source = source;
                        return Ok(connection);
                    }
                    Err(error) => failures.push(format!("{}：{error}", transport.label())),
                }
            }
        }
    }
    let detail = if failures.is_empty() {
        String::new()
    } else {
        format!("已尝试：{}", failures.join("；"))
    };
    let hint = if mode == "wsl" {
        "请在「连接设置」中初始化并启动 WSL 虚拟 Docker 环境"
    } else {
        "请确认虚拟 Docker 环境或 Docker 服务已启动，或在「连接设置」中选择正确的模式"
    };
    Err(format!("无法连接 Docker 环境。{hint}。{detail}"))
}

#[tauri::command]
pub async fn retry_docker_connection(state: State<'_, DockerState>) -> Result<(), String> {
    clear_docker_connection(&state).await;
    Ok(())
}

#[tauri::command]
pub fn get_docker_preferences(storage: State<'_, Storage>) -> DockerPreferences {
    load_preferences(&storage)
}

#[tauri::command]
pub async fn save_docker_preferences(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    preferences: DockerPreferences,
) -> Result<DockerPreferences, String> {
    let previous = load_preferences(&storage);
    let mode = preferences
        .mode
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|value| value.to_ascii_lowercase());
    if let Some(mode) = mode.as_deref() {
        if !matches!(mode, "wsl" | "auto" | "custom") {
            return Err("不支持的 Docker 连接模式".into());
        }
    }
    let endpoint = preferences
        .endpoint
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty());
    let wsl_distro = preferences
        .wsl_distro
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty());
    let effective = match mode.as_deref() {
        Some(mode) => mode,
        None if endpoint.is_some() => "custom",
        None => "wsl",
    };
    let stored = if effective == "custom" {
        let endpoint = endpoint.ok_or("自定义模式需要填写 Docker 端点")?;
        parse_transport(&endpoint)?;
        DockerPreferences {
            endpoint: Some(endpoint),
            mode: Some("custom".into()),
            wsl_distro: None,
        }
    } else {
        if let Some(distro) = wsl_distro.as_deref() {
            validate_distro_name(distro)?;
        }
        DockerPreferences {
            endpoint: None,
            mode: Some(effective.to_owned()),
            wsl_distro,
        }
    };
    let value = serde_json::to_value(&stored).map_err(|error| error.to_string())?;
    storage
        .set_setting(SETTINGS_KEY, &value)
        .map_err(|error| error.to_string())?;
    clear_docker_connection(&state).await;
    let same_wsl_environment = matches!(previous.effective_mode(), "wsl" | "auto")
        && previous.effective_mode() == stored.effective_mode()
        && previous.wsl_distro == stored.wsl_distro;
    if !same_wsl_environment {
        state.wsl_stopped.store(false, AtomicOrdering::Release);
    }
    Ok(stored)
}

mod containers;
mod events;
mod images;
mod logs;
mod networks;
mod overview;
#[cfg(test)]
mod tests;
mod volumes;
mod wsl;

pub use containers::*;
pub use events::*;
pub use images::*;
pub use logs::*;
pub use networks::*;
pub use overview::*;
pub use volumes::*;
pub use wsl::*;
