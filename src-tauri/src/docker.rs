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
const MAX_RESPONSE_BYTES: usize = 64 * 1024 * 1024;
const MAX_BUILD_OUTPUT: usize = 256 * 1024;
const MAX_LOG_LENGTH: usize = 512 * 1024;
const MAX_LOG_SESSIONS: usize = 12;
const MAX_PULL_SECONDS: u64 = 600;
const CONNECTION_TTL: Duration = Duration::from_secs(10);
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

async fn open_socket(transport: &DockerTransport) -> Result<Socket, String> {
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
            timeout(PING_TIMEOUT, tokio::net::UnixStream::connect(path))
                .await
                .map_err(|_| format!("连接 Docker Unix Socket {path} 超时"))?
                .map(Socket::Unix)
                .map_err(|error| format!("无法连接 Docker Unix Socket {path}：{error}"))
        }
        #[cfg(not(unix))]
        DockerTransport::UnixSocket { .. } => Err("当前系统不支持 Unix Socket".into()),
        DockerTransport::Wsl { port, .. } => timeout(
            PING_TIMEOUT,
            tokio::net::TcpStream::connect(("127.0.0.1", *port)),
        )
        .await
        .map_err(|_| format!("连接 WSL 虚拟 Docker 引擎端口 {port} 超时"))?
        .map(Socket::Tcp)
        .map_err(|error| format!("无法连接 WSL 虚拟 Docker 引擎端口 {port}：{error}")),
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
        let socket = open_socket(&self.transport).await?;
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
        let payload = serde_json::to_vec(&body).map_err(|error| error.to_string())?;
        let response = self
            .send(Method::POST, path, &[], Some(payload), REQUEST_TIMEOUT)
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

#[cfg(windows)]
fn wsl_program() -> std::path::PathBuf {
    std::env::var_os("SystemRoot")
        .map(|root| PathBuf::from(root).join("System32").join("wsl.exe"))
        .filter(|path| path.is_file())
        .unwrap_or_else(|| PathBuf::from("wsl.exe"))
}

#[cfg(not(windows))]
fn wsl_program() -> std::path::PathBuf {
    PathBuf::from("wsl")
}

fn wsl_command() -> Command {
    let mut command = Command::new(wsl_program());
    command.env("WSL_UTF8", "1");
    command
}

fn validate_distro_name(raw: &str) -> Result<String, String> {
    let value = raw.trim();
    if value.is_empty()
        || value.len() > 128
        || value.starts_with('-')
        || !value
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-'))
    {
        return Err("WSL 发行版名称只能包含字母、数字、点、下划线和连字符".into());
    }
    Ok(value.to_owned())
}

fn is_docker_desktop_distro(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    lower.starts_with("docker-desktop")
}

fn decode_wsl_list(bytes: &[u8]) -> Vec<String> {
    let text = if bytes.iter().take(64).any(|byte| *byte == 0) {
        let units: Vec<u16> = bytes
            .chunks_exact(2)
            .map(|chunk| u16::from_le_bytes([chunk[0], chunk[1]]))
            .collect();
        String::from_utf16_lossy(&units)
    } else {
        String::from_utf8_lossy(bytes).into_owned()
    };
    let mut names = Vec::new();
    for line in text.trim_start_matches('\u{feff}').split(['\r', '\n']) {
        let name = line.replace('\0', "").trim().to_owned();
        if !name.is_empty() && !names.contains(&name) {
            names.push(name);
        }
    }
    names
}

fn tail_chars(value: &str, max: usize) -> String {
    let chars: Vec<char> = value.chars().collect();
    if chars.len() <= max {
        value.to_owned()
    } else {
        chars[chars.len() - max..].iter().collect()
    }
}

struct WslScriptOutput {
    success: bool,
    stdout: String,
    stderr: String,
}

fn summarize_wsl_error(output: &WslScriptOutput) -> String {
    let detail = if output.stderr.trim().is_empty() {
        output.stdout.trim().to_owned()
    } else if output.stdout.trim().is_empty() {
        output.stderr.trim().to_owned()
    } else {
        format!("{}\n{}", output.stdout.trim(), output.stderr.trim())
    };
    let clipped = tail_chars(&detail, 1600);
    if clipped.is_empty() {
        "未返回错误详情".to_owned()
    } else {
        clipped
    }
}

fn decode_wsl_bytes(bytes: &[u8]) -> String {
    let text = if bytes.iter().take(64).any(|byte| *byte == 0) {
        let units: Vec<u16> = bytes
            .chunks_exact(2)
            .map(|chunk| u16::from_le_bytes([chunk[0], chunk[1]]))
            .collect();
        String::from_utf16_lossy(&units)
    } else {
        String::from_utf8_lossy(bytes).into_owned()
    };
    text.replace('\0', "")
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !(line.contains("localhost") && line.contains("WSL")))
        .collect::<Vec<_>>()
        .join("\n")
}

async fn run_wsl_script(
    distro: &str,
    script: &str,
    limit: Duration,
) -> Result<WslScriptOutput, String> {
    #[cfg(windows)]
    {
        // wsl.exe rejoins arguments and executes them through a shell, so complex scripts
        // are piped through stdin (`sh -s`) to avoid quoting and metacharacter mangling.
        let mut command = wsl_command();
        command.args(["-d", distro, "-u", "root", "--", "sh", "-s"]);
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        command.creation_flags(0x0800_0000);
        let mut child = command
            .spawn()
            .map_err(|error| format!("无法运行 wsl.exe：{error}"))?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin
                .write_all(script.as_bytes())
                .await
                .map_err(|error| format!("写入 WSL 脚本失败：{error}"))?;
            let _ = stdin.shutdown().await;
        }
        let output = timeout(limit, child.wait_with_output())
            .await
            .map_err(|_| format!("WSL 操作超时（{} 秒）", limit.as_secs()))?
            .map_err(|error| format!("等待 WSL 命令失败：{error}"))?;
        Ok(WslScriptOutput {
            success: output.status.success(),
            stdout: decode_wsl_bytes(&output.stdout),
            stderr: decode_wsl_bytes(&output.stderr),
        })
    }
    #[cfg(not(windows))]
    {
        let _ = (distro, script, limit);
        Err("WSL 虚拟 Docker 环境仅支持 Windows".into())
    }
}

async fn list_wsl_distros_all() -> Result<Vec<String>, String> {
    #[cfg(windows)]
    {
        let mut command = wsl_command();
        command.args(["-l", "-q"]);
        command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        command.creation_flags(0x0800_0000);
        let output = timeout(Duration::from_secs(10), command.output())
            .await
            .map_err(|_| "查询 WSL 发行版超时".to_string())?
            .map_err(|error| format!("无法运行 wsl.exe：{error}"))?;
        if !output.status.success() {
            // wsl.exe exits non-zero when no distributions are installed.
            return Ok(Vec::new());
        }
        Ok(decode_wsl_list(&output.stdout))
    }
    #[cfg(not(windows))]
    {
        Err("WSL 虚拟 Docker 环境仅支持 Windows".into())
    }
}

async fn resolve_wsl_distro(preferred: Option<&str>) -> Result<String, String> {
    let all = list_wsl_distros_all().await?;
    if let Some(preferred) = preferred.map(str::trim).filter(|value| !value.is_empty()) {
        let wanted = validate_distro_name(preferred)?;
        if let Some(found) = all.iter().find(|name| name.eq_ignore_ascii_case(&wanted)) {
            return Ok(found.clone());
        }
        let available = all
            .iter()
            .filter(|name| !is_docker_desktop_distro(name))
            .cloned()
            .collect::<Vec<_>>()
            .join("、");
        return Err(format!(
            "未找到 WSL 发行版「{wanted}」{}",
            if available.is_empty() {
                String::new()
            } else {
                format!("，可用发行版：{available}")
            }
        ));
    }
    if all.is_empty() {
        return Err("未检测到 WSL 发行版，请先执行 wsl --install -d Ubuntu 安装 Ubuntu".into());
    }
    if let Some(found) = all
        .iter()
        .find(|name| name.to_ascii_lowercase().starts_with("ubuntu"))
    {
        return Ok(found.clone());
    }
    let available = all
        .iter()
        .filter(|name| !is_docker_desktop_distro(name))
        .cloned()
        .collect::<Vec<_>>()
        .join("、");
    Err(format!(
        "未找到 Ubuntu WSL 发行版（已安装：{available}），请在连接设置中指定发行版或安装 Ubuntu"
    ))
}

fn wsl_prepare_script(force_restart: bool) -> String {
    let script = r#"set -e
if [ ! -x /usr/bin/dockerd ] || [ ! -x /usr/bin/docker ]; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq docker.io
fi
CONF=/etc/systemd/system/docker.service.d/ybox.conf
WANT='[Service]
ExecStart=
ExecStart=/usr/bin/dockerd -H unix:///var/run/docker.sock -H tcp://127.0.0.1:__PORT__ --containerd=/run/containerd/containerd.sock'
if [ -d /run/systemd/system ]; then
  i=0
  while [ "$i" -lt 10 ]; do
    state=$(systemctl is-system-running 2>/dev/null || true)
    case "$state" in running|degraded) break;; esac
    sleep 1
    i=$((i + 1))
  done
fi
if [ -d /run/systemd/system ] && systemctl is-system-running 2>/dev/null | grep -Eq 'running|degraded'; then
  mkdir -p /etc/systemd/system/docker.service.d
  need_restart=__FORCE__
  if [ ! -f "$CONF" ] || ! grep -q "tcp://127.0.0.1:__PORT__" "$CONF" || ! grep -q "/usr/bin/dockerd" "$CONF"; then
    printf '%s\n' "$WANT" > "$CONF"
    need_restart=1
  fi
  systemctl daemon-reload
  systemctl disable --now docker.socket >/dev/null 2>&1 || true
  systemctl enable docker.service >/dev/null 2>&1 || true
  if [ "$need_restart" = "1" ]; then
    systemctl restart docker.service
  else
    systemctl start docker.service
  fi
  if ! systemctl is-active --quiet docker.service; then
    systemctl --no-pager -l status docker.service >&2 || true
    exit 1
  fi
else
  if [ "__FORCE__" = "1" ]; then
    pkill -x dockerd 2>/dev/null || true
    sleep 1
  fi
  if ! pgrep -x containerd >/dev/null 2>&1 && [ -x /usr/bin/containerd ]; then
    nohup /usr/bin/containerd >/var/log/ybox-containerd.log 2>&1 &
    sleep 1
  fi
  if ! pgrep -x dockerd >/dev/null 2>&1; then
    nohup /usr/bin/dockerd -H unix:///var/run/docker.sock -H tcp://127.0.0.1:__PORT__ --containerd=/run/containerd/containerd.sock >/var/log/ybox-dockerd.log 2>&1 &
    sleep 2
  fi
fi
echo YBOX_WSL_DOCKER_READY
"#;
    script
        .replace("__PORT__", &WSL_ENGINE_PORT.to_string())
        .replace("__FORCE__", if force_restart { "1" } else { "0" })
}

const WSL_STOP_SCRIPT: &str = r#"if systemctl is-system-running 2>/dev/null | grep -Eq 'running|degraded'; then
  systemctl stop docker.service docker.socket >/dev/null 2>&1 || true
fi
pkill -x dockerd 2>/dev/null || true
echo YBOX_WSL_DOCKER_STOPPED
"#;

async fn ensure_wsl_docker_engine(distro: &str, force_restart: bool) -> Result<(), String> {
    let output = run_wsl_script(
        distro,
        &wsl_prepare_script(force_restart),
        Duration::from_secs(600),
    )
    .await?;
    if output.success && output.stdout.contains("YBOX_WSL_DOCKER_READY") {
        Ok(())
    } else {
        Err(format!(
            "初始化 WSL 虚拟 Docker 环境失败：{}",
            summarize_wsl_error(&output)
        ))
    }
}

async fn wsl_connection(
    state: &DockerState,
    preferred: Option<&str>,
) -> Result<DockerConnection, String> {
    if state.wsl_stopped.load(AtomicOrdering::Acquire) {
        return Err("WSL 虚拟 Docker 环境已手动停止，请在「连接设置」中启动".into());
    }
    let distro = resolve_wsl_distro(preferred).await?;
    let transport = DockerTransport::Wsl {
        distro: distro.clone(),
        port: WSL_ENGINE_PORT,
    };
    if let Ok(mut connection) = negotiate(&transport).await {
        connection.source = format!("WSL 虚拟环境（{distro}）");
        return Ok(connection);
    }
    ensure_wsl_docker_engine(&distro, false).await?;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(30);
    loop {
        match negotiate(&transport).await {
            Ok(mut connection) => {
                connection.source = format!("WSL 虚拟环境（{distro}）");
                return Ok(connection);
            }
            Err(error) => {
                if tokio::time::Instant::now() >= deadline {
                    return Err(format!("WSL 虚拟 Docker 环境启动后仍无法连接：{error}"));
                }
            }
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WslDockerStatus {
    wsl_available: bool,
    distro: Option<String>,
    running: bool,
    server_version: Option<String>,
    api_version: Option<String>,
    endpoint: Option<String>,
    error: Option<String>,
}

async fn wsl_status_for(preferred: Option<&str>, stopped_manually: bool) -> WslDockerStatus {
    let distros = match list_wsl_distros_all().await {
        Ok(distros) => distros,
        Err(error) => {
            return WslDockerStatus {
                wsl_available: false,
                distro: None,
                running: false,
                server_version: None,
                api_version: None,
                endpoint: None,
                error: Some(error),
            }
        }
    };
    if distros.is_empty() {
        return WslDockerStatus {
            wsl_available: false,
            distro: None,
            running: false,
            server_version: None,
            api_version: None,
            endpoint: None,
            error: Some("未检测到 WSL 发行版，请先安装 WSL2 Ubuntu".into()),
        };
    }
    let distro = match resolve_wsl_distro(preferred).await {
        Ok(distro) => distro,
        Err(error) => {
            return WslDockerStatus {
                wsl_available: true,
                distro: None,
                running: false,
                server_version: None,
                api_version: None,
                endpoint: None,
                error: Some(error),
            }
        }
    };
    let transport = DockerTransport::Wsl {
        distro: distro.clone(),
        port: WSL_ENGINE_PORT,
    };
    match negotiate(&transport).await {
        Ok(connection) => WslDockerStatus {
            wsl_available: true,
            distro: Some(distro),
            running: true,
            server_version: (!connection.server_version.is_empty())
                .then_some(connection.server_version),
            api_version: connection.api_version,
            endpoint: Some(transport.label()),
            error: None,
        },
        Err(_) => WslDockerStatus {
            wsl_available: true,
            distro: Some(distro),
            running: false,
            server_version: None,
            api_version: None,
            endpoint: Some(transport.label()),
            error: stopped_manually.then(|| "Docker 引擎已停止".to_owned()),
        },
    }
}

#[tauri::command]
pub async fn list_wsl_distros() -> Result<Vec<String>, String> {
    let distros = list_wsl_distros_all().await?;
    Ok(distros
        .into_iter()
        .filter(|name| !is_docker_desktop_distro(name))
        .collect())
}

#[tauri::command]
pub async fn get_wsl_docker_status(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
) -> Result<WslDockerStatus, String> {
    let preferences = load_preferences(&storage);
    Ok(wsl_status_for(
        preferences.wsl_distro.as_deref(),
        state.wsl_stopped.load(AtomicOrdering::Acquire),
    )
    .await)
}

#[tauri::command]
pub async fn control_wsl_docker(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    action: String,
) -> Result<WslDockerStatus, String> {
    let action = action.trim().to_ascii_lowercase();
    let preferences = load_preferences(&storage);
    let distro = resolve_wsl_distro(preferences.wsl_distro.as_deref()).await?;
    match action.as_str() {
        "prepare" | "start" => {
            state.wsl_stopped.store(false, AtomicOrdering::Release);
            ensure_wsl_docker_engine(&distro, false).await?;
        }
        "restart" => {
            state.wsl_stopped.store(false, AtomicOrdering::Release);
            ensure_wsl_docker_engine(&distro, true).await?;
        }
        "stop" => {
            let output = run_wsl_script(&distro, WSL_STOP_SCRIPT, Duration::from_secs(60)).await?;
            if !output.success {
                return Err(format!(
                    "停止 WSL Docker 引擎失败：{}",
                    summarize_wsl_error(&output)
                ));
            }
            state.wsl_stopped.store(true, AtomicOrdering::Release);
        }
        _ => return Err("不支持的环境操作".into()),
    }
    *state.connection.lock().await = None;
    let transport = DockerTransport::Wsl {
        distro: distro.clone(),
        port: WSL_ENGINE_PORT,
    };
    if action == "stop" {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
        while negotiate(&transport).await.is_ok() && tokio::time::Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    } else {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(30);
        loop {
            if negotiate(&transport).await.is_ok() {
                break;
            }
            if tokio::time::Instant::now() >= deadline {
                return Err("WSL Docker 引擎启动后仍无法连接".into());
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
    }
    Ok(wsl_status_for(
        Some(&distro),
        action == "stop" || state.wsl_stopped.load(AtomicOrdering::Acquire),
    )
    .await)
}

#[derive(Default)]
pub struct DockerState {
    connection: Mutex<Option<(DockerConnection, Instant)>>,
    logs: StdMutex<HashMap<String, Arc<LogSession>>>,
    pull: StdMutex<Option<CancellationToken>>,
    build: StdMutex<Option<CancellationToken>>,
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

fn summarize_docker_event(value: &Value) -> Option<Value> {
    let action = value
        .get("Action")
        .or_else(|| value.get("status"))
        .and_then(|entry| entry.as_str())
        .unwrap_or("");
    if action.is_empty()
        || action.starts_with("exec_")
        || matches!(action, "attach" | "detach" | "resize" | "copy" | "top")
    {
        return None;
    }
    let kind = value
        .get("Type")
        .and_then(|entry| entry.as_str())
        .unwrap_or("");
    let actor = value.get("Actor");
    let id = actor
        .and_then(|entry| entry.get("ID"))
        .and_then(|entry| entry.as_str())
        .unwrap_or("");
    let name = actor
        .and_then(|entry| entry.get("Attributes"))
        .and_then(|entry| entry.get("name"))
        .and_then(|entry| entry.as_str())
        .unwrap_or("");
    Some(json!({ "type": kind, "action": action, "id": id, "name": name }))
}

async fn wait_event_backoff(token: &CancellationToken, duration: Duration) -> bool {
    tokio::select! {
        _ = token.cancelled() => false,
        _ = tokio::time::sleep(duration) => true,
    }
}

async fn watch_events_once(
    connection: &DockerConnection,
    app: &AppHandle,
    token: &CancellationToken,
    backoff: &mut Duration,
) -> Result<(), String> {
    if token.is_cancelled() {
        return Ok(());
    }
    let mut body = connection
        .open_stream(
            Method::GET,
            "/events",
            &[("filters", EVENT_FILTERS)],
            STREAM_OPEN_TIMEOUT,
        )
        .await?;
    *backoff = Duration::from_secs(2);
    let _ = app.emit("docker-events-status", json!({ "connected": true }));
    let mut pending: Vec<u8> = Vec::new();
    loop {
        tokio::select! {
            _ = token.cancelled() => return Ok(()),
            frame = body.frame() => {
                match frame {
                    None => return Ok(()),
                    Some(Ok(frame)) => {
                        let Some(data) = frame.data_ref() else { continue };
                        pending.extend_from_slice(data);
                        while let Some(position) = pending.iter().position(|byte| *byte == b'\n') {
                            let line: Vec<u8> = pending.drain(..=position).collect();
                            let line = String::from_utf8_lossy(&line);
                            let line = line.trim();
                            if line.is_empty() {
                                continue;
                            }
                            let Ok(value) = serde_json::from_str::<Value>(line) else {
                                continue;
                            };
                            if let Some(payload) = summarize_docker_event(&value) {
                                let _ = app.emit("docker-event", payload);
                            }
                        }
                    }
                    Some(Err(error)) => return Err(format!("Docker 事件流中断：{error}")),
                }
            }
        }
    }
}

#[tauri::command]
pub fn start_docker_events(
    app: AppHandle,
    state: State<'_, DockerState>,
) -> Result<String, String> {
    let session_id = Uuid::new_v4().to_string();
    let token = CancellationToken::new();
    {
        let mut active = state.events.lock().map_err(|_| "Docker 事件状态异常")?;
        if let Some((_, previous)) = active.replace((session_id.clone(), token.clone())) {
            previous.cancel();
        }
    }
    let app_handle = app.clone();
    // Sync commands run on the Tauri main thread without a Tokio reactor context.
    tauri::async_runtime::spawn(async move {
        let mut backoff = Duration::from_secs(2);
        while !token.is_cancelled() {
            let connection = {
                let storage = app_handle.state::<Storage>();
                let docker_state = app_handle.state::<DockerState>();
                docker_connection(&storage, &docker_state).await
            };
            let connection = match connection {
                Ok(connection) => connection,
                Err(error) => {
                    let _ = app_handle.emit(
                        "docker-events-status",
                        json!({ "connected": false, "error": error }),
                    );
                    if !wait_event_backoff(&token, backoff).await {
                        break;
                    }
                    backoff = (backoff * 2).min(Duration::from_secs(30));
                    continue;
                }
            };
            if let Err(error) =
                watch_events_once(&connection, &app_handle, &token, &mut backoff).await
            {
                let _ = app_handle.emit(
                    "docker-events-status",
                    json!({ "connected": false, "error": error }),
                );
            }
            if token.is_cancelled() {
                break;
            }
            if !wait_event_backoff(&token, backoff).await {
                break;
            }
            backoff = (backoff * 2).min(Duration::from_secs(30));
        }
    });
    Ok(session_id)
}

#[tauri::command]
pub fn stop_docker_events(
    state: State<'_, DockerState>,
    session_id: Option<String>,
) -> Result<(), String> {
    let mut active = state.events.lock().map_err(|_| "Docker 事件状态异常")?;
    let matches = match (session_id.as_deref(), active.as_ref()) {
        (Some(requested), Some((current, _))) => requested == current,
        (None, Some(_)) => true,
        _ => false,
    };
    if matches {
        if let Some((_, token)) = active.take() {
            token.cancel();
        }
    }
    Ok(())
}

async fn docker_connection(
    storage: &Storage,
    state: &DockerState,
) -> Result<DockerConnection, String> {
    let mut cached = state.connection.lock().await;
    if let Some((connection, checked_at)) = cached.as_ref() {
        if checked_at.elapsed() < CONNECTION_TTL {
            return Ok(connection.clone());
        }
    }
    if let Some((transport, source)) = cached
        .as_ref()
        .map(|(connection, _)| (connection.transport.clone(), connection.source.clone()))
    {
        match negotiate(&transport).await {
            Ok(mut fresh) => {
                fresh.source = source;
                let snapshot = fresh.clone();
                *cached = Some((fresh, Instant::now()));
                return Ok(snapshot);
            }
            Err(_) => *cached = None,
        }
    }
    let preferences = load_preferences(storage);
    let mode = preferences.effective_mode();
    let mut failures = Vec::new();
    if matches!(mode, "wsl" | "auto") {
        match wsl_connection(state, preferences.wsl_distro.as_deref()).await {
            Ok(connection) => {
                *cached = Some((connection.clone(), Instant::now()));
                return Ok(connection);
            }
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
                        *cached = Some((connection.clone(), Instant::now()));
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
    *state.connection.lock().await = None;
    let same_wsl_environment = matches!(previous.effective_mode(), "wsl" | "auto")
        && previous.effective_mode() == stored.effective_mode()
        && previous.wsl_distro == stored.wsl_distro;
    if !same_wsl_environment {
        state.wsl_stopped.store(false, AtomicOrdering::Release);
    }
    Ok(stored)
}

fn validate_container_id(container_id: &str) -> Result<(), String> {
    if !(12..=64).contains(&container_id.len())
        || !container_id.bytes().all(|byte| byte.is_ascii_hexdigit())
    {
        return Err("Docker 容器 ID 无效".into());
    }
    Ok(())
}

fn validate_hex_id(value: &str, label: &str) -> Result<(), String> {
    if !(12..=64).contains(&value.len()) || !value.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(format!("Docker {label} ID 无效"));
    }
    Ok(())
}

fn normalize_log_tail(tail: Option<u32>) -> u32 {
    tail.unwrap_or(200).clamp(10, 2000)
}

fn relative_time(created: i64, now: i64) -> String {
    let diff = (now - created).max(0);
    if diff < 60 {
        format!("{diff} 秒前")
    } else if diff < 3600 {
        format!("{} 分钟前", diff / 60)
    } else if diff < 86_400 {
        format!("{} 小时前", diff / 3600)
    } else {
        format!("{} 天前", diff / 86_400)
    }
}

const COMPOSE_PROJECT_LABEL: &str = "com.docker.compose.project";

fn label_text(labels: &HashMap<String, String>, key: &str) -> Option<String> {
    labels
        .get(key)
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

fn compose_project_from_labels(labels: &HashMap<String, String>) -> Option<String> {
    label_text(labels, COMPOSE_PROJECT_LABEL)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerContainer {
    id: String,
    names: String,
    image: String,
    image_id: String,
    status: String,
    ports: String,
    state: String,
    created_at: String,
    running_for: String,
    command: String,
    size: String,
    networks: String,
    mounts: String,
    compose_project: Option<String>,
    compose_service: Option<String>,
    compose_working_dir: Option<String>,
    compose_config_files: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct RawContainer {
    #[serde(rename = "Id")]
    id: String,
    #[serde(default)]
    names: Vec<String>,
    #[serde(default)]
    image: String,
    #[serde(default, rename = "ImageID")]
    image_id: String,
    #[serde(default)]
    command: String,
    #[serde(default)]
    created: i64,
    #[serde(default)]
    ports: Vec<RawPort>,
    #[serde(default)]
    state: String,
    #[serde(default)]
    status: String,
    #[serde(default)]
    mounts: Vec<RawMount>,
    #[serde(default)]
    network_settings: Option<RawNetworkSettings>,
    #[serde(default)]
    labels: HashMap<String, String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct RawPort {
    #[serde(default, rename = "IP")]
    ip: Option<String>,
    #[serde(default)]
    private_port: u16,
    #[serde(default)]
    public_port: Option<u16>,
    #[serde(default, rename = "Type")]
    kind: String,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "PascalCase")]
struct RawMount {
    #[serde(default)]
    source: String,
    #[serde(default)]
    destination: String,
    #[serde(default, rename = "Type")]
    kind: String,
    #[serde(default)]
    name: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "PascalCase")]
struct RawNetworkSettings {
    #[serde(default)]
    networks: Option<HashMap<String, Value>>,
}

fn map_container(raw: RawContainer, now: i64) -> DockerContainer {
    let names = raw
        .names
        .iter()
        .map(|name| name.trim_start_matches('/').to_owned())
        .collect::<Vec<_>>()
        .join(",");
    let mut ports: Vec<String> = raw
        .ports
        .iter()
        .map(|port| {
            let kind = if port.kind.is_empty() {
                "tcp"
            } else {
                &port.kind
            };
            match port.public_port {
                Some(public) => format!(
                    "{}:{}->{}/{}",
                    port.ip
                        .as_deref()
                        .filter(|ip| !ip.is_empty())
                        .unwrap_or("0.0.0.0"),
                    public,
                    port.private_port,
                    kind
                ),
                None => format!("{}/{}", port.private_port, kind),
            }
        })
        .collect();
    ports.sort();
    ports.dedup();
    let mut networks: Vec<String> = raw
        .network_settings
        .and_then(|settings| settings.networks)
        .map(|networks| networks.into_keys().collect())
        .unwrap_or_default();
    networks.sort();
    let mounts = raw
        .mounts
        .iter()
        .filter_map(|mount| {
            let destination = if mount.destination.is_empty() {
                return None;
            } else {
                &mount.destination
            };
            let kind = if mount.kind.is_empty() {
                ""
            } else {
                mount.kind.as_str()
            };
            let source = mount
                .name
                .as_deref()
                .filter(|name| !name.is_empty())
                .unwrap_or(mount.source.as_str());
            let label = if source.is_empty() {
                destination.clone()
            } else {
                format!("{source}:{destination}")
            };
            Some(if kind.is_empty() {
                label
            } else {
                format!("{kind} {label}")
            })
        })
        .collect::<Vec<_>>()
        .join(", ");
    let compose_project = compose_project_from_labels(&raw.labels);
    let compose_service = label_text(&raw.labels, "com.docker.compose.service");
    let compose_working_dir = label_text(&raw.labels, "com.docker.compose.project.working_dir");
    let compose_config_files = label_text(&raw.labels, "com.docker.compose.project.config_files");
    DockerContainer {
        id: raw.id,
        names,
        image: raw.image,
        image_id: raw.image_id,
        status: raw.status,
        ports: ports.join(", "),
        state: raw.state,
        created_at: chrono::DateTime::from_timestamp(raw.created, 0)
            .map(|value| value.to_rfc3339())
            .unwrap_or_default(),
        running_for: relative_time(raw.created, now),
        command: raw.command,
        size: String::new(),
        networks: networks.join(", "),
        mounts,
        compose_project,
        compose_service,
        compose_working_dir,
        compose_config_files,
    }
}

#[tauri::command]
pub async fn list_docker_containers(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
) -> Result<Vec<DockerContainer>, String> {
    let connection = docker_connection(&storage, &state).await?;
    let raw: Vec<RawContainer> = connection
        .get_json("/containers/json", &[("all", "true"), ("limit", "200")])
        .await?;
    let now = chrono::Utc::now().timestamp();
    Ok(raw
        .into_iter()
        .map(|item| map_container(item, now))
        .collect())
}

fn is_sensitive_key(key: &str) -> bool {
    let upper = key.to_ascii_uppercase();
    if upper == "KEY" || upper.ends_with("_KEY") {
        return true;
    }
    [
        "PASSWORD",
        "PASSWD",
        "SECRET",
        "TOKEN",
        "APIKEY",
        "API_KEY",
        "ACCESS_KEY",
        "PRIVATE",
        "CREDENTIAL",
        "AUTH",
        "COOKIE",
        "SESSION",
        "SIGNATURE",
    ]
    .iter()
    .any(|marker| upper.contains(marker))
}

fn summarize_environment(item: &Value) -> Vec<Value> {
    item.get("Config")
        .and_then(|config| config.get("Env"))
        .and_then(|env| env.as_array())
        .map(|entries| {
            entries
                .iter()
                .take(300)
                .filter_map(|entry| entry.as_str())
                .map(|pair| {
                    let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
                    let masked = is_sensitive_key(key);
                    let shown = if masked {
                        "••••••••".to_owned()
                    } else {
                        value.chars().take(2048).collect::<String>()
                    };
                    json!({ "key": key, "value": shown, "masked": masked })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn summarize_docker_inspect(value: &Value) -> Value {
    let item = value
        .as_array()
        .and_then(|list| list.first())
        .unwrap_or(value);
    let text = |path: &[&str]| -> Option<String> {
        let mut current = item;
        for key in path {
            current = current.get(*key)?;
        }
        match current {
            Value::String(value) => Some(value.clone()),
            Value::Number(value) => Some(value.to_string()),
            Value::Bool(value) => Some(value.to_string()),
            _ => None,
        }
    };
    let join_array = |path: &[&str]| -> Option<String> {
        let mut current = item;
        for key in path {
            current = current.get(*key)?;
        }
        let parts = current
            .as_array()?
            .iter()
            .filter_map(|part| part.as_str())
            .collect::<Vec<_>>()
            .join(" ");
        if parts.is_empty() {
            None
        } else {
            Some(parts)
        }
    };
    let command = join_array(&["Config", "Cmd"])
        .or_else(|| join_array(&["Config", "Entrypoint"]))
        .unwrap_or_default();
    let ports: Vec<Value> = item
        .get("NetworkSettings")
        .and_then(|settings| settings.get("Ports"))
        .and_then(|ports| ports.as_object())
        .map(|map| {
            let mut rows = Vec::new();
            for (container_port, bindings) in map {
                match bindings.as_array() {
                    Some(list) if !list.is_empty() => {
                        for binding in list {
                            rows.push(json!({
                                "containerPort": container_port,
                                "hostIp": binding.get("HostIp").and_then(|v| v.as_str()).unwrap_or(""),
                                "hostPort": binding.get("HostPort").and_then(|v| v.as_str()).unwrap_or(""),
                            }));
                        }
                    }
                    _ => rows.push(json!({
                        "containerPort": container_port,
                        "hostIp": null,
                        "hostPort": null,
                    })),
                }
            }
            rows.sort_by(|a, b| a["containerPort"].as_str().cmp(&b["containerPort"].as_str()));
            rows
        })
        .unwrap_or_default();
    let mounts: Vec<Value> = item
        .get("Mounts")
        .and_then(|mounts| mounts.as_array())
        .map(|list| {
            list.iter()
                .map(|mount| {
                    json!({
                        "type": mount.get("Type").and_then(|v| v.as_str()).unwrap_or(""),
                        "source": mount.get("Source").and_then(|v| v.as_str()).unwrap_or(""),
                        "destination": mount.get("Destination").and_then(|v| v.as_str()).unwrap_or(""),
                        "readOnly": mount.get("RW").and_then(|v| v.as_bool()).map(|rw| !rw).unwrap_or(false),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let networks: Vec<Value> = item
        .get("NetworkSettings")
        .and_then(|settings| settings.get("Networks"))
        .and_then(|networks| networks.as_object())
        .map(|map| {
            let mut rows: Vec<Value> = map
                .iter()
                .map(|(name, network)| {
                    json!({
                        "name": name,
                        "ipAddress": network.get("IPAddress").and_then(|v| v.as_str()).unwrap_or(""),
                        "gateway": network.get("Gateway").and_then(|v| v.as_str()).unwrap_or(""),
                    })
                })
                .collect();
            rows.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
            rows
        })
        .unwrap_or_default();
    json!({
        "id": text(&["Id"]).unwrap_or_default(),
        "name": text(&["Name"]).unwrap_or_default().trim_start_matches('/').to_owned(),
        "image": text(&["Config", "Image"]).unwrap_or_default(),
        "imageId": text(&["Image"]).unwrap_or_default(),
        "composeProject": text(&["Config", "Labels", "com.docker.compose.project"]).unwrap_or_default(),
        "composeService": text(&["Config", "Labels", "com.docker.compose.service"]).unwrap_or_default(),
        "composeWorkingDir": text(&["Config", "Labels", "com.docker.compose.project.working_dir"]).unwrap_or_default(),
        "composeConfigFiles": text(&["Config", "Labels", "com.docker.compose.project.config_files"]).unwrap_or_default(),
        "created": text(&["Created"]).unwrap_or_default(),
        "platform": text(&["Platform"]).unwrap_or_default(),
        "command": command,
        "status": text(&["State", "Status"]).unwrap_or_default(),
        "running": item.get("State").and_then(|state| state.get("Running")).and_then(|v| v.as_bool()).unwrap_or(false),
        "health": text(&["State", "Health", "Status"]).unwrap_or_default(),
        "startedAt": text(&["State", "StartedAt"]).unwrap_or_default(),
        "finishedAt": text(&["State", "FinishedAt"]).unwrap_or_default(),
        "exitCode": item.get("State").and_then(|state| state.get("ExitCode")).and_then(|v| v.as_i64()).unwrap_or(0),
        "restartCount": item.get("RestartCount").and_then(|v| v.as_i64()).unwrap_or(0),
        "restartPolicy": text(&["HostConfig", "RestartPolicy", "Name"]).unwrap_or_default(),
        "ports": ports,
        "mounts": mounts,
        "networks": networks,
        "environment": summarize_environment(item),
    })
}

#[tauri::command]
pub async fn inspect_docker_container(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    container_id: String,
) -> Result<Value, String> {
    validate_container_id(&container_id)?;
    let connection = docker_connection(&storage, &state).await?;
    let value: Value = connection
        .get_json(&format!("/containers/{container_id}/json"), &[])
        .await?;
    Ok(summarize_docker_inspect(&value))
}

#[tauri::command]
pub async fn docker_container_action(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    container_id: String,
    action: String,
) -> Result<(), String> {
    validate_container_id(&container_id)?;
    let action = action.trim().to_ascii_lowercase();
    if !matches!(action.as_str(), "start" | "stop" | "restart" | "remove") {
        return Err("不支持的容器操作".into());
    }
    let connection = docker_connection(&storage, &state).await?;
    let limit = Duration::from_secs(30);
    match action.as_str() {
        "start" => {
            connection
                .post_empty(&format!("/containers/{container_id}/start"), &[], limit)
                .await
        }
        "stop" => {
            connection
                .post_empty(
                    &format!("/containers/{container_id}/stop"),
                    &[("t", "10")],
                    limit,
                )
                .await
        }
        "restart" => {
            connection
                .post_empty(
                    &format!("/containers/{container_id}/restart"),
                    &[("t", "10")],
                    limit,
                )
                .await
        }
        "remove" => {
            connection
                .delete(&format!("/containers/{container_id}"), &[])
                .await
        }
        _ => Err("不支持的容器操作".into()),
    }
}

async fn container_tty(connection: &DockerConnection, container_id: &str) -> Result<bool, String> {
    let inspect: Value = connection
        .get_json(&format!("/containers/{container_id}/json"), &[])
        .await?;
    Ok(inspect
        .get("Config")
        .and_then(|config| config.get("Tty"))
        .and_then(|value| value.as_bool())
        .unwrap_or(false))
}

fn truncate_text(mut value: String, max: usize) -> String {
    if value.chars().count() <= max {
        return value;
    }
    let cut = value
        .char_indices()
        .nth(max)
        .map(|(index, _)| index)
        .unwrap_or(value.len());
    value.truncate(cut);
    value.push_str("\n[输出过长，已截断]");
    value
}

#[tauri::command]
pub async fn read_docker_logs(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    container_id: String,
    tail: Option<u32>,
) -> Result<String, String> {
    validate_container_id(&container_id)?;
    let tail = normalize_log_tail(tail).to_string();
    let connection = docker_connection(&storage, &state).await?;
    let tty = container_tty(&connection, &container_id)
        .await
        .unwrap_or(false);
    let body = connection
        .open_stream(
            Method::GET,
            &format!("/containers/{container_id}/logs"),
            &[
                ("follow", "false"),
                ("stdout", "true"),
                ("stderr", "true"),
                ("timestamps", "true"),
                ("tail", &tail),
            ],
            STREAM_OPEN_TIMEOUT,
        )
        .await?;
    let bytes = collect_body(body, REQUEST_TIMEOUT).await?;
    let mut decoder = DockerLogDecoder::new(tty);
    let mut text = decoder.push(&bytes);
    text.push_str(&decoder.finish());
    Ok(truncate_text(text, 200_000))
}

struct DockerLogDecoder {
    tty: bool,
    pending: Vec<u8>,
}

impl DockerLogDecoder {
    fn new(tty: bool) -> Self {
        Self {
            tty,
            pending: Vec::new(),
        }
    }

    fn push(&mut self, data: &[u8]) -> String {
        if self.tty {
            self.pending.extend_from_slice(data);
            return take_valid_utf8(&mut self.pending);
        }
        self.pending.extend_from_slice(data);
        let mut output = Vec::new();
        let mut offset = 0usize;
        while self.pending.len().saturating_sub(offset) >= 8 {
            let size = u32::from_be_bytes([
                self.pending[offset + 4],
                self.pending[offset + 5],
                self.pending[offset + 6],
                self.pending[offset + 7],
            ]) as usize;
            if size > 64 * 1024 * 1024 {
                offset = self.pending.len();
                break;
            }
            if self.pending.len() - offset < 8 + size {
                break;
            }
            output.extend_from_slice(&self.pending[offset + 8..offset + 8 + size]);
            offset += 8 + size;
        }
        if offset > 0 {
            self.pending.drain(..offset);
        }
        String::from_utf8_lossy(&output).into_owned()
    }

    fn finish(&mut self) -> String {
        if self.pending.is_empty() {
            return String::new();
        }
        let remaining = std::mem::take(&mut self.pending);
        String::from_utf8_lossy(&remaining).into_owned()
    }
}

fn take_valid_utf8(pending: &mut Vec<u8>) -> String {
    match std::str::from_utf8(pending) {
        Ok(text) => {
            let output = text.to_owned();
            pending.clear();
            output
        }
        Err(error) => {
            let valid = error.valid_up_to();
            if valid > 0 {
                let output = String::from_utf8_lossy(&pending[..valid]).into_owned();
                pending.drain(..valid);
                output
            } else if error.error_len().is_some() {
                pending.drain(..1);
                "\u{FFFD}".to_owned()
            } else {
                String::new()
            }
        }
    }
}

struct LogSessionBuffer {
    text: String,
    truncated: bool,
    finished: bool,
    error: Option<String>,
}

struct LogSession {
    buffer: StdMutex<LogSessionBuffer>,
    notify: Notify,
    cancelled: CancellationToken,
}

fn update_log_session(session: &LogSession, update: impl FnOnce(&mut LogSessionBuffer)) {
    if let Ok(mut buffer) = session.buffer.lock() {
        update(&mut buffer);
    }
    session.notify.notify_one();
}

fn append_log_text(buffer: &mut LogSessionBuffer, text: &str) {
    buffer.text.push_str(text);
    if buffer.text.len() > MAX_LOG_LENGTH {
        buffer.truncated = true;
        let mut cut = buffer.text.len() - MAX_LOG_LENGTH;
        while cut < buffer.text.len() && !buffer.text.is_char_boundary(cut) {
            cut += 1;
        }
        buffer.text.drain(..cut);
    }
}

fn log_session_idle(session: &Arc<LogSession>) -> bool {
    session
        .buffer
        .lock()
        .map(|buffer| buffer.finished && buffer.text.is_empty())
        .unwrap_or(true)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerLogChunk {
    text: String,
    finished: bool,
    truncated: bool,
    error: Option<String>,
}

#[tauri::command]
pub async fn start_docker_logs_stream(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    container_id: String,
    tail: Option<u32>,
) -> Result<String, String> {
    validate_container_id(&container_id)?;
    let tail = normalize_log_tail(tail).to_string();
    let connection = docker_connection(&storage, &state).await?;
    let tty = container_tty(&connection, &container_id)
        .await
        .unwrap_or(false);
    let body = connection
        .open_stream(
            Method::GET,
            &format!("/containers/{container_id}/logs"),
            &[
                ("follow", "true"),
                ("stdout", "true"),
                ("stderr", "true"),
                ("timestamps", "true"),
                ("tail", &tail),
            ],
            STREAM_OPEN_TIMEOUT,
        )
        .await?;
    let session_id = Uuid::new_v4().to_string();
    let session = Arc::new(LogSession {
        buffer: StdMutex::new(LogSessionBuffer {
            text: String::new(),
            truncated: false,
            finished: false,
            error: None,
        }),
        notify: Notify::new(),
        cancelled: CancellationToken::new(),
    });
    {
        let mut logs = state.logs.lock().map_err(|_| "Docker 日志状态异常")?;
        if logs.len() >= MAX_LOG_SESSIONS {
            logs.retain(|_, existing| !log_session_idle(existing));
        }
        if logs.len() >= MAX_LOG_SESSIONS {
            return Err("同时打开的日志流过多，请先关闭其他日志窗口".into());
        }
        logs.insert(session_id.clone(), session.clone());
    }
    let task_session = session.clone();
    tokio::spawn(async move {
        let mut body = body;
        let mut decoder = DockerLogDecoder::new(tty);
        loop {
            tokio::select! {
                _ = task_session.cancelled.cancelled() => break,
                frame = body.frame() => {
                    match frame {
                        None => {
                            update_log_session(&task_session, |buffer| {
                                buffer.finished = true;
                                buffer.text.push_str(&decoder.finish());
                            });
                            break;
                        }
                        Some(Ok(frame)) => {
                            if let Some(data) = frame.data_ref() {
                                let text = decoder.push(data);
                                if !text.is_empty() {
                                    update_log_session(&task_session, |buffer| append_log_text(buffer, &text));
                                }
                            }
                        }
                        Some(Err(error)) => {
                            update_log_session(&task_session, |buffer| {
                                buffer.finished = true;
                                buffer.error = Some(format!("日志流中断：{error}"));
                            });
                            break;
                        }
                    }
                }
            }
        }
    });
    Ok(session_id)
}

fn drain_log_chunk(session: &LogSession) -> DockerLogChunk {
    match session.buffer.lock() {
        Ok(mut buffer) => DockerLogChunk {
            text: std::mem::take(&mut buffer.text),
            finished: buffer.finished,
            truncated: buffer.truncated,
            error: buffer.error.clone(),
        },
        Err(_) => DockerLogChunk {
            text: String::new(),
            finished: true,
            truncated: false,
            error: Some("Docker 日志状态异常".into()),
        },
    }
}

async fn read_log_chunk(session: &LogSession, max_wait: Duration) -> DockerLogChunk {
    let deadline = tokio::time::Instant::now() + max_wait;
    loop {
        let ready = session
            .buffer
            .lock()
            .map(|buffer| !buffer.text.is_empty() || buffer.finished || buffer.error.is_some())
            .unwrap_or(true);
        if ready {
            return drain_log_chunk(session);
        }
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() {
            return drain_log_chunk(session);
        }
        tokio::select! {
            _ = session.notify.notified() => {}
            _ = session.cancelled.cancelled() => {
                let mut chunk = drain_log_chunk(session);
                chunk.finished = true;
                return chunk;
            }
            _ = tokio::time::sleep(remaining) => {}
        }
    }
}

#[tauri::command]
pub async fn read_docker_logs_stream(
    state: State<'_, DockerState>,
    session_id: String,
) -> Result<DockerLogChunk, String> {
    let session = {
        state
            .logs
            .lock()
            .map_err(|_| "Docker 日志状态异常")?
            .get(&session_id)
            .cloned()
    }
    .ok_or("日志流已关闭")?;
    Ok(read_log_chunk(&session, LOG_READ_WAIT).await)
}

#[tauri::command]
pub async fn stop_docker_logs_stream(
    state: State<'_, DockerState>,
    session_id: String,
) -> Result<(), String> {
    let removed = state
        .logs
        .lock()
        .map_err(|_| "Docker 日志状态异常")?
        .remove(&session_id);
    if let Some(session) = removed {
        session.cancelled.cancel();
        session.notify.notify_one();
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerContainerStats {
    cpu_percent: f64,
    memory_usage: u64,
    memory_limit: u64,
    memory_percent: f64,
    network_rx: u64,
    network_tx: u64,
    block_read: u64,
    block_write: u64,
    pids: u64,
}

#[derive(Deserialize, Default)]
struct RawCpuStats {
    #[serde(default)]
    cpu_usage: Option<RawCpuUsage>,
    #[serde(default)]
    system_cpu_usage: Option<u64>,
    #[serde(default)]
    online_cpus: Option<u64>,
}

#[derive(Deserialize, Default)]
struct RawCpuUsage {
    #[serde(default)]
    total_usage: Option<u64>,
    #[serde(default)]
    percpu_usage: Option<Vec<u64>>,
}

#[derive(Deserialize, Default)]
struct RawMemoryStats {
    #[serde(default)]
    usage: Option<u64>,
    #[serde(default)]
    limit: Option<u64>,
    #[serde(default)]
    stats: Option<HashMap<String, Value>>,
}

#[derive(Deserialize, Default)]
struct RawIoBytes {
    #[serde(default)]
    rx_bytes: u64,
    #[serde(default)]
    tx_bytes: u64,
}

#[derive(Deserialize, Default)]
struct RawBlkio {
    #[serde(default)]
    io_service_bytes_recursive: Option<Vec<RawBlkioEntry>>,
}

#[derive(Deserialize, Default)]
struct RawBlkioEntry {
    #[serde(default)]
    op: String,
    #[serde(default)]
    value: u64,
}

#[derive(Deserialize, Default)]
struct RawPids {
    #[serde(default)]
    current: u64,
}

#[derive(Deserialize, Default)]
struct RawStats {
    #[serde(default)]
    cpu_stats: Option<RawCpuStats>,
    #[serde(default)]
    precpu_stats: Option<RawCpuStats>,
    #[serde(default)]
    memory_stats: Option<RawMemoryStats>,
    #[serde(default)]
    networks: Option<HashMap<String, RawIoBytes>>,
    #[serde(default)]
    blkio_stats: Option<RawBlkio>,
    #[serde(default)]
    pids_stats: Option<RawPids>,
}

fn round2(value: f64) -> f64 {
    (value * 100.0).round() / 100.0
}

fn summarize_stats(raw: &RawStats) -> DockerContainerStats {
    let current = raw.cpu_stats.as_ref();
    let previous = raw.precpu_stats.as_ref();
    let total = |stats: Option<&RawCpuStats>| {
        stats
            .and_then(|item| item.cpu_usage.as_ref())
            .and_then(|usage| usage.total_usage)
            .unwrap_or(0)
    };
    let cpu_delta = total(current).saturating_sub(total(previous)) as f64;
    let system_delta = current
        .and_then(|item| item.system_cpu_usage)
        .unwrap_or(0)
        .saturating_sub(previous.and_then(|item| item.system_cpu_usage).unwrap_or(0))
        as f64;
    let cpu_count = current
        .and_then(|item| {
            item.online_cpus.or_else(|| {
                item.cpu_usage
                    .as_ref()
                    .and_then(|usage| usage.percpu_usage.as_ref())
                    .map(|list| list.len() as u64)
            })
        })
        .unwrap_or(1)
        .max(1) as f64;
    let cpu_percent = if cpu_delta > 0.0 && system_delta > 0.0 {
        (cpu_delta / system_delta) * cpu_count * 100.0
    } else {
        0.0
    };
    let memory = raw.memory_stats.as_ref();
    let usage = memory.and_then(|item| item.usage).unwrap_or(0);
    let limit = memory.and_then(|item| item.limit).unwrap_or(0);
    let cache = memory
        .and_then(|item| item.stats.as_ref())
        .and_then(|stats| {
            [
                "total_inactive_file",
                "inactive_file",
                "total_cache",
                "cache",
            ]
            .iter()
            .find_map(|key| stats.get(*key).and_then(|value| value.as_u64()))
        })
        .unwrap_or(0);
    let memory_usage = usage.saturating_sub(cache);
    let memory_percent = if limit > 0 {
        memory_usage as f64 / limit as f64 * 100.0
    } else {
        0.0
    };
    let mut network_rx = 0u64;
    let mut network_tx = 0u64;
    if let Some(networks) = raw.networks.as_ref() {
        for network in networks.values() {
            network_rx = network_rx.saturating_add(network.rx_bytes);
            network_tx = network_tx.saturating_add(network.tx_bytes);
        }
    }
    let mut block_read = 0u64;
    let mut block_write = 0u64;
    if let Some(entries) = raw
        .blkio_stats
        .as_ref()
        .and_then(|blkio| blkio.io_service_bytes_recursive.as_ref())
    {
        for entry in entries {
            if entry.op.eq_ignore_ascii_case("read") {
                block_read = block_read.saturating_add(entry.value);
            } else if entry.op.eq_ignore_ascii_case("write") {
                block_write = block_write.saturating_add(entry.value);
            }
        }
    }
    DockerContainerStats {
        cpu_percent: round2(cpu_percent),
        memory_usage,
        memory_limit: limit,
        memory_percent: round2(memory_percent),
        network_rx,
        network_tx,
        block_read,
        block_write,
        pids: raw
            .pids_stats
            .as_ref()
            .map(|pids| pids.current)
            .unwrap_or(0),
    }
}

#[tauri::command]
pub async fn docker_container_stats(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    container_id: String,
) -> Result<DockerContainerStats, String> {
    validate_container_id(&container_id)?;
    let connection = docker_connection(&storage, &state).await?;
    let raw: RawStats = connection
        .get_json(
            &format!("/containers/{container_id}/stats"),
            &[("stream", "false")],
        )
        .await?;
    Ok(summarize_stats(&raw))
}

fn validate_image_reference(raw: &str) -> Result<String, String> {
    let value = raw.trim();
    if value.is_empty()
        || value.len() > 256
        || value.starts_with('-')
        || value.contains("..")
        || value.ends_with('/')
        || value.ends_with(':')
        || value.ends_with('@')
        || value.contains("//")
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._/:@-".contains(&byte))
        || value
            .split('/')
            .any(|part| part.is_empty() || part.starts_with('-'))
    {
        return Err("镜像名称格式无效".into());
    }
    Ok(value.to_owned())
}

fn split_image_reference(reference: &str) -> (String, Option<String>) {
    if let Some((name, digest)) = reference.split_once('@') {
        return (name.to_owned(), Some(digest.to_owned()));
    }
    let search_from = reference.rfind('/').map(|index| index + 1).unwrap_or(0);
    if let Some(offset) = reference[search_from..].find(':') {
        let index = search_from + offset;
        return (
            reference[..index].to_owned(),
            Some(reference[index + 1..].to_owned()),
        );
    }
    (reference.to_owned(), None)
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct RawImage {
    #[serde(rename = "Id")]
    id: String,
    #[serde(default)]
    repo_tags: Option<Vec<String>>,
    #[serde(default)]
    repo_digests: Option<Vec<String>>,
    #[serde(default)]
    size: u64,
    #[serde(default)]
    created: i64,
    #[serde(default)]
    containers: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerImage {
    id: String,
    repo_tags: Vec<String>,
    repo_digests: Vec<String>,
    size: u64,
    created: i64,
    containers: i64,
    dangling: bool,
}

#[tauri::command]
pub async fn list_docker_images(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
) -> Result<Vec<DockerImage>, String> {
    let connection = docker_connection(&storage, &state).await?;
    let raw: Vec<RawImage> = connection.get_json("/images/json", &[]).await?;
    let mut images: Vec<DockerImage> = raw
        .into_iter()
        .map(|image| {
            let repo_tags = image.repo_tags.unwrap_or_default();
            let dangling =
                repo_tags.is_empty() || repo_tags.iter().all(|tag| tag == "<none>:<none>");
            DockerImage {
                id: image.id,
                repo_tags,
                repo_digests: image.repo_digests.unwrap_or_default(),
                size: image.size,
                created: image.created,
                containers: image.containers,
                dangling,
            }
        })
        .collect();
    images.sort_by(|a, b| b.created.cmp(&a.created));
    Ok(images)
}

#[tauri::command]
pub async fn remove_docker_image(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    image: String,
) -> Result<(), String> {
    let image = validate_image_reference(&image)?;
    let connection = docker_connection(&storage, &state).await?;
    connection.delete(&format!("/images/{image}"), &[]).await
}

#[tauri::command]
pub async fn pull_docker_image(
    app: AppHandle,
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    reference: String,
) -> Result<String, String> {
    let reference = validate_image_reference(&reference)?;
    let connection = docker_connection(&storage, &state).await?;
    let token = begin_docker_task(&state.pull, "镜像拉取")?;
    let result = pull_image_stream(&app, &connection, &reference, &token).await;
    end_docker_task(&state.pull);
    result
}

async fn pull_image_stream(
    app: &AppHandle,
    connection: &DockerConnection,
    reference: &str,
    token: &CancellationToken,
) -> Result<String, String> {
    let (from_image, tag) = split_image_reference(reference);
    let tag = tag.unwrap_or_else(|| "latest".to_owned());
    let query: Vec<(&str, &str)> = vec![("fromImage", &from_image), ("tag", &tag)];
    let mut body = tokio::select! {
        _ = token.cancelled() => return Err("已取消拉取镜像".to_string()),
        result = connection.open_stream(Method::POST, "/images/create", &query, STREAM_OPEN_TIMEOUT) => result?,
    };
    let mut pending: Vec<u8> = Vec::new();
    let mut last_status = String::new();
    let mut last_emit = Instant::now() - Duration::from_secs(1);
    let mut errors: Vec<String> = Vec::new();
    let read = async {
        while let Some(frame) = body.frame().await {
            let frame = frame.map_err(|error| format!("读取镜像拉取进度失败：{error}"))?;
            let Some(data) = frame.data_ref() else {
                continue;
            };
            pending.extend_from_slice(data);
            while let Some(position) = pending.iter().position(|byte| *byte == b'\n') {
                let line: Vec<u8> = pending.drain(..=position).collect();
                let line = String::from_utf8_lossy(&line);
                let line = line.trim();
                if line.is_empty() {
                    continue;
                }
                let Ok(value) = serde_json::from_str::<Value>(line) else {
                    continue;
                };
                if let Some(error) = value.get("error").and_then(|entry| entry.as_str()) {
                    errors.push(error.to_owned());
                    continue;
                }
                let status = value
                    .get("status")
                    .and_then(|entry| entry.as_str())
                    .unwrap_or("");
                let id = value
                    .get("id")
                    .and_then(|entry| entry.as_str())
                    .unwrap_or("");
                let progress = value
                    .get("progress")
                    .and_then(|entry| entry.as_str())
                    .unwrap_or("");
                let combined = if id.is_empty() {
                    if progress.is_empty() {
                        status.to_owned()
                    } else {
                        format!("{status} {progress}")
                    }
                } else if progress.is_empty() {
                    format!("{id}: {status}")
                } else {
                    format!("{id}: {status} {progress}")
                };
                if combined.trim().is_empty() {
                    continue;
                }
                last_status = combined.clone();
                if last_emit.elapsed() >= Duration::from_millis(150)
                    || status.starts_with("Status:")
                    || status.starts_with("Digest:")
                {
                    last_emit = Instant::now();
                    let _ = app.emit(
                        "docker-pull-progress",
                        json!({ "reference": reference, "status": combined }),
                    );
                }
            }
        }
        Ok::<(), String>(())
    };
    let outcome = tokio::select! {
        _ = token.cancelled() => Err("已取消拉取镜像".to_string()),
        outcome = timeout(Duration::from_secs(MAX_PULL_SECONDS), read) => {
            outcome.map_err(|_| "镜像拉取超时".to_string()).and_then(|result| result)
        }
    };
    outcome?;
    if !errors.is_empty() {
        return Err(format!("拉取镜像失败：{}", errors.join("；")));
    }
    let _ = app.emit(
        "docker-pull-progress",
        json!({ "reference": reference, "status": last_status }),
    );
    Ok(if last_status.is_empty() {
        format!("已拉取镜像 {reference}")
    } else {
        last_status
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerBuildRequest {
    context: String,
    #[serde(default)]
    dockerfile: Option<String>,
    #[serde(default)]
    tag: Option<String>,
    #[serde(default)]
    build_args: Option<Vec<String>>,
    #[serde(default)]
    no_cache: Option<bool>,
    #[serde(default)]
    target: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerBuildResult {
    success: bool,
    output: String,
}

fn validate_build_context(raw: &str) -> Result<String, String> {
    let value = raw.trim();
    if value.is_empty() || value.len() > 4096 || value.chars().any(char::is_control) {
        return Err("构建上下文路径无效".into());
    }
    let path = Path::new(value);
    if !path.is_absolute() || !path.is_dir() {
        return Err("构建上下文必须是存在的本地绝对目录".into());
    }
    Ok(value.to_owned())
}

fn validate_dockerfile(context: &str, raw: &str) -> Result<PathBuf, String> {
    if raw.is_empty() || raw.len() > 512 || raw.chars().any(char::is_control) {
        return Err("Dockerfile 路径无效".into());
    }
    let relative = Path::new(raw);
    if relative.is_absolute()
        || relative
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err("Dockerfile 必须是构建上下文内的相对路径".into());
    }
    let full = Path::new(context).join(relative);
    if !full.is_file() {
        return Err("指定的 Dockerfile 不存在".into());
    }
    Ok(full)
}

fn validate_stage_name(raw: &str) -> Result<String, String> {
    let value = raw.trim();
    if value.is_empty()
        || value.len() > 128
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
    {
        return Err("构建目标阶段名称无效".into());
    }
    Ok(value.to_owned())
}

fn validate_build_args(args: &[String]) -> Result<Vec<String>, String> {
    if args.len() > 50 {
        return Err("构建参数最多 50 条".into());
    }
    let mut output = Vec::with_capacity(args.len());
    for raw in args {
        let value = raw.trim();
        let (key, value) = value.split_once('=').ok_or("构建参数格式应为 KEY=VALUE")?;
        let mut chars = key.chars();
        let Some(first) = chars.next() else {
            return Err("构建参数名称不能为空".into());
        };
        if !(first.is_ascii_alphabetic() || first == '_')
            || !chars.all(|ch| ch.is_ascii_alphanumeric() || ch == '_')
            || key.len() > 128
        {
            return Err("构建参数名称格式无效".into());
        }
        if value.len() > 4096 || value.chars().any(char::is_control) {
            return Err("构建参数值无效".into());
        }
        output.push(format!("{key}={value}"));
    }
    Ok(output)
}

fn is_wsl_proxy_warning(line: &str) -> bool {
    let trimmed = line.trim_start();
    trimmed.starts_with("wsl:") && trimmed.contains("localhost") && trimmed.contains("WSL")
}

async fn read_build_pipe(
    mut reader: impl AsyncRead + Unpin,
    sender: mpsc::Sender<String>,
    limit: usize,
) {
    let mut buffer = [0u8; 4096];
    let mut sent = 0usize;
    let mut pending = String::new();
    loop {
        match reader.read(&mut buffer).await {
            Ok(0) | Err(_) => break,
            Ok(length) => {
                if sent >= limit {
                    continue;
                }
                let take = length.min(limit - sent);
                sent += take;
                pending.push_str(&String::from_utf8_lossy(&buffer[..take]));
                while let Some(position) = pending.find('\n') {
                    let line: String = pending.drain(..=position).collect();
                    if is_wsl_proxy_warning(&line) {
                        continue;
                    }
                    if sender.send(line).await.is_err() {
                        return;
                    }
                }
            }
        }
    }
    if !pending.is_empty() && !is_wsl_proxy_warning(&pending) {
        let _ = sender.send(pending).await;
    }
}

enum DockerCli {
    Local(PathBuf),
    Wsl { distro: String },
}

impl DockerCli {
    fn command(&self) -> Command {
        match self {
            DockerCli::Local(path) => Command::new(path),
            DockerCli::Wsl { distro } => {
                let mut command = wsl_command();
                command.args(["-d", distro, "-u", "root", "--", "/usr/bin/docker"]);
                command
            }
        }
    }
}

async fn active_docker_cli(storage: &Storage, state: &DockerState) -> Result<DockerCli, String> {
    let connection = docker_connection(storage, state).await?;
    match connection.transport {
        DockerTransport::Wsl { distro, .. } => Ok(DockerCli::Wsl { distro }),
        _ => Ok(DockerCli::Local(docker_cli())),
    }
}

fn windows_path_to_wsl(raw: &str) -> Result<String, String> {
    let normalized = raw.replace('\\', "/");
    let bytes = normalized.as_bytes();
    if bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && bytes[2] == b'/' {
        let drive = (bytes[0] as char).to_ascii_lowercase();
        let rest = normalized[3..].trim_start_matches('/');
        return Ok(format!("/mnt/{drive}/{rest}"));
    }
    Err("WSL 构建仅支持本机盘符绝对路径（例如 C:\\project）".into())
}

fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

struct PreparedBuild {
    command: Command,
    stdin_data: Option<String>,
}

fn prepare_build_command(
    request: DockerBuildRequest,
    cli: &DockerCli,
) -> Result<PreparedBuild, String> {
    let context = validate_build_context(&request.context)?;
    let dockerfile = match request
        .dockerfile
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        Some(raw) => Some(validate_dockerfile(&context, raw)?),
        None => None,
    };
    let tag = match request
        .tag
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        Some(raw) => Some(validate_image_reference(raw)?),
        None => None,
    };
    let target = match request
        .target
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        Some(raw) => Some(validate_stage_name(raw)?),
        None => None,
    };
    let build_args = validate_build_args(request.build_args.as_deref().unwrap_or(&[]))?;
    let build_context = match cli {
        DockerCli::Wsl { .. } => windows_path_to_wsl(&context)?,
        DockerCli::Local(_) => context.clone(),
    };
    let dockerfile_arg = match (dockerfile.as_deref(), cli) {
        (Some(path), DockerCli::Wsl { .. }) => Some(windows_path_to_wsl(&path.to_string_lossy())?),
        (Some(path), DockerCli::Local(_)) => Some(path.to_string_lossy().into_owned()),
        (None, _) => None,
    };
    let mut args: Vec<String> = vec!["build".into()];
    if let Some(tag) = tag {
        args.push("--tag".into());
        args.push(tag);
    }
    if let Some(dockerfile) = dockerfile_arg {
        args.push("--file".into());
        args.push(dockerfile);
    }
    if request.no_cache.unwrap_or(false) {
        args.push("--no-cache".into());
    }
    if let Some(target) = target {
        args.push("--target".into());
        args.push(target);
    }
    for arg in build_args {
        args.push("--build-arg".into());
        args.push(arg);
    }
    args.push(build_context);
    match cli {
        DockerCli::Local(path) => {
            let mut command = Command::new(path);
            command.args(&args);
            Ok(PreparedBuild {
                command,
                stdin_data: None,
            })
        }
        DockerCli::Wsl { distro } => {
            let quoted = args
                .iter()
                .map(|arg| shell_quote(arg))
                .collect::<Vec<_>>()
                .join(" ");
            let script = format!("exec /usr/bin/docker {quoted}\n");
            let mut command = wsl_command();
            command.args(["-d", distro, "-u", "root", "--", "sh", "-s"]);
            Ok(PreparedBuild {
                command,
                stdin_data: Some(script),
            })
        }
    }
}

async fn run_build_command(
    mut command: Command,
    stdin_data: Option<String>,
    limit: Duration,
    app: Option<&AppHandle>,
    token: &CancellationToken,
) -> Result<DockerBuildResult, String> {
    command
        .stdin(if stdin_data.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let mut child = command.spawn().map_err(|error| {
        format!(
            "无法运行 docker CLI：{error}。构建镜像需要安装 Docker CLI 或可用的 WSL Ubuntu 环境。"
        )
    })?;
    if let (Some(mut stdin), Some(data)) = (child.stdin.take(), stdin_data) {
        tokio::spawn(async move {
            let _ = stdin.write_all(data.as_bytes()).await;
            let _ = stdin.shutdown().await;
        });
    }
    let stdout = child.stdout.take().ok_or("无法读取 docker 输出")?;
    let stderr = child.stderr.take().ok_or("无法读取 docker 输出")?;
    let (sender, mut receiver) = mpsc::channel::<String>(64);
    let stdout_task = tokio::spawn(read_build_pipe(stdout, sender.clone(), MAX_BUILD_OUTPUT));
    let stderr_task = tokio::spawn(read_build_pipe(stderr, sender, MAX_BUILD_OUTPUT));
    let worker = async {
        let mut output = String::new();
        let mut truncated = false;
        let mut closed = false;
        let mut exit: Option<std::process::ExitStatus> = None;
        let mut pending_emit = String::new();
        let mut last_emit = Instant::now() - Duration::from_secs(1);
        while !(closed && exit.is_some()) {
            tokio::select! {
                message = receiver.recv(), if !closed => {
                    match message {
                        Some(text) => {
                            if output.len() < MAX_BUILD_OUTPUT && !truncated {
                                output.push_str(&text);
                                if output.len() > MAX_BUILD_OUTPUT {
                                    truncated = true;
                                    let mut cut = MAX_BUILD_OUTPUT;
                                    while cut > 0 && !output.is_char_boundary(cut) {
                                        cut -= 1;
                                    }
                                    output.truncate(cut);
                                }
                                if app.is_some() {
                                    pending_emit.push_str(&text);
                                    if last_emit.elapsed() >= Duration::from_millis(120) {
                                        let chunk = std::mem::take(&mut pending_emit);
                                        if let (Some(app), false) = (app, chunk.is_empty()) {
                                            let _ = app.emit("docker-build-progress", json!({ "text": chunk }));
                                        }
                                        last_emit = Instant::now();
                                    }
                                }
                            }
                        }
                        None => closed = true,
                    }
                }
                _ = tokio::time::sleep(Duration::from_millis(100)), if exit.is_none() => {
                    if let Some(status) = child.try_wait().map_err(|error| format!("读取镜像构建状态失败：{error}"))? {
                        exit = Some(status);
                    }
                }
                _ = token.cancelled() => {
                    let _ = child.start_kill();
                    return Err("已取消构建镜像".to_string());
                }
            }
        }
        if let Some(app) = app {
            let chunk = std::mem::take(&mut pending_emit);
            if !chunk.is_empty() {
                let _ = app.emit("docker-build-progress", json!({ "text": chunk }));
            }
        }
        let status = exit.expect("build process exited");
        if truncated {
            output.push_str("\n[输出已截断]");
        }
        Ok::<DockerBuildResult, String>(DockerBuildResult {
            success: status.success(),
            output: output.trim().to_owned(),
        })
    };
    let outcome = timeout(limit, worker).await;
    stdout_task.abort();
    stderr_task.abort();
    match outcome {
        Ok(result) => result,
        Err(_) => {
            let _ = child.start_kill();
            Err("镜像构建超时".to_string())
        }
    }
}

#[tauri::command]
pub async fn build_docker_image(
    app: AppHandle,
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    request: DockerBuildRequest,
) -> Result<DockerBuildResult, String> {
    let cli = active_docker_cli(&storage, &state).await?;
    let prepared = prepare_build_command(request, &cli)?;
    let token = begin_docker_task(&state.build, "镜像构建")?;
    let result = run_build_command(
        prepared.command,
        prepared.stdin_data,
        Duration::from_secs(600),
        Some(&app),
        &token,
    )
    .await;
    end_docker_task(&state.build);
    result
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct RawNetwork {
    #[serde(rename = "Id")]
    id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    driver: String,
    #[serde(default)]
    scope: String,
    #[serde(default)]
    internal: bool,
    #[serde(default)]
    attachable: bool,
    #[serde(default, rename = "EnableIPv6")]
    enable_ipv6: bool,
    #[serde(default, rename = "IPAM")]
    ipam: Option<RawIpam>,
    #[serde(default)]
    created: String,
    #[serde(default)]
    containers: Option<HashMap<String, RawNetworkEndpoint>>,
    #[serde(default)]
    labels: HashMap<String, String>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "PascalCase")]
struct RawIpam {
    #[serde(default)]
    config: Option<Vec<RawIpamConfig>>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "PascalCase")]
struct RawIpamConfig {
    #[serde(default)]
    subnet: Option<String>,
    #[serde(default)]
    gateway: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "PascalCase")]
struct RawNetworkEndpoint {
    #[serde(default)]
    name: Option<String>,
    #[serde(default, rename = "IPv4Address")]
    ipv4_address: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerNetwork {
    id: String,
    name: String,
    driver: String,
    scope: String,
    internal: bool,
    attachable: bool,
    ipv6: bool,
    subnet: String,
    gateway: String,
    created: String,
    container_count: usize,
    containers: Vec<String>,
    compose_project: Option<String>,
}

fn map_network(raw: RawNetwork) -> DockerNetwork {
    let compose_project = compose_project_from_labels(&raw.labels);
    let mut subnets = Vec::new();
    let mut gateways = Vec::new();
    if let Some(configs) = raw.ipam.and_then(|ipam| ipam.config) {
        for config in configs {
            if let Some(subnet) = config.subnet.filter(|value| !value.is_empty()) {
                if !subnets.contains(&subnet) {
                    subnets.push(subnet);
                }
            }
            if let Some(gateway) = config.gateway.filter(|value| !value.is_empty()) {
                if !gateways.contains(&gateway) {
                    gateways.push(gateway);
                }
            }
        }
    }
    let container_count = raw.containers.as_ref().map(|map| map.len()).unwrap_or(0);
    let mut containers: Vec<String> = raw
        .containers
        .unwrap_or_default()
        .into_values()
        .filter_map(|endpoint| endpoint.name.or(endpoint.ipv4_address))
        .map(|name| name.trim_start_matches('/').to_owned())
        .filter(|name| !name.is_empty())
        .collect();
    containers.sort();
    DockerNetwork {
        id: raw.id,
        name: raw.name,
        driver: raw.driver,
        scope: raw.scope,
        internal: raw.internal,
        attachable: raw.attachable,
        ipv6: raw.enable_ipv6,
        subnet: subnets.join(", "),
        gateway: gateways.join(", "),
        created: raw.created,
        container_count,
        containers,
        compose_project,
    }
}

#[tauri::command]
pub async fn list_docker_networks(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
) -> Result<Vec<DockerNetwork>, String> {
    let connection = docker_connection(&storage, &state).await?;
    let raw: Vec<RawNetwork> = connection.get_json("/networks", &[]).await?;
    let mut networks: Vec<DockerNetwork> = raw.into_iter().map(map_network).collect();
    networks.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(networks)
}

fn validate_network_name(raw: &str) -> Result<String, String> {
    let value = raw.trim();
    if value.is_empty()
        || value.len() > 64
        || !value.as_bytes()[0].is_ascii_alphanumeric()
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
        || value.contains("..")
    {
        return Err(
            "网络名称需为 1-64 位字母、数字、点、下划线或连字符，且以字母或数字开头".into(),
        );
    }
    Ok(value.to_owned())
}

fn validate_cidr(raw: &str) -> Result<String, String> {
    let (address, prefix) = raw
        .split_once('/')
        .ok_or("子网格式应为 CIDR，例如 172.30.0.0/16")?;
    if let Ok(ip) = address.parse::<std::net::Ipv4Addr>() {
        let prefix: u8 = prefix.parse().map_err(|_| "CIDR 前缀无效")?;
        if prefix <= 32 {
            return Ok(format!("{ip}/{prefix}"));
        }
    } else if let Ok(ip) = address.parse::<std::net::Ipv6Addr>() {
        let prefix: u8 = prefix.parse().map_err(|_| "CIDR 前缀无效")?;
        if prefix <= 128 {
            return Ok(format!("{ip}/{prefix}"));
        }
    }
    Err("子网格式应为 IPv4/IPv6 CIDR，例如 172.30.0.0/16".into())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerNetworkRequest {
    name: String,
    #[serde(default)]
    driver: Option<String>,
    #[serde(default)]
    internal: Option<bool>,
    #[serde(default)]
    subnet: Option<String>,
}

#[tauri::command]
pub async fn create_docker_network(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    request: DockerNetworkRequest,
) -> Result<String, String> {
    let name = validate_network_name(&request.name)?;
    let driver = request
        .driver
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("bridge")
        .to_ascii_lowercase();
    if !matches!(driver.as_str(), "bridge" | "overlay" | "macvlan" | "ipvlan") {
        return Err("网络驱动仅支持 bridge、overlay、macvlan 或 ipvlan".into());
    }
    let subnet = request
        .subnet
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(validate_cidr)
        .transpose()?;
    let mut payload = json!({
        "Name": name.as_str(),
        "Driver": driver.as_str(),
        "Internal": request.internal.unwrap_or(false),
        "CheckDuplicate": true,
    });
    if let Some(subnet) = subnet {
        payload["IPAM"] = json!({ "Driver": "default", "Config": [{ "Subnet": subnet }] });
    }
    let connection = docker_connection(&storage, &state).await?;
    let response = connection.post_json("/networks/create", payload).await?;
    let id = response
        .get("Id")
        .and_then(|value| value.as_str())
        .unwrap_or_default()
        .to_owned();
    Ok(if id.is_empty() { name } else { id })
}

#[tauri::command]
pub async fn remove_docker_network(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    network_id: String,
) -> Result<(), String> {
    validate_hex_id(&network_id, "网络")?;
    let connection = docker_connection(&storage, &state).await?;
    connection
        .delete(&format!("/networks/{network_id}"), &[])
        .await
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct RawVolumeList {
    #[serde(default)]
    volumes: Option<Vec<RawVolume>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct RawVolume {
    #[serde(default)]
    name: String,
    #[serde(default)]
    driver: String,
    #[serde(default)]
    mountpoint: String,
    #[serde(default)]
    created_at: String,
    #[serde(default)]
    scope: String,
    #[serde(default)]
    usage_data: Option<RawVolumeUsage>,
    #[serde(default)]
    labels: HashMap<String, String>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "PascalCase")]
struct RawVolumeUsage {
    #[serde(default)]
    size: Option<i64>,
    #[serde(default)]
    ref_count: Option<i64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerVolume {
    name: String,
    driver: String,
    mountpoint: String,
    created_at: String,
    scope: String,
    size: Option<i64>,
    ref_count: Option<i64>,
    in_use: bool,
    compose_project: Option<String>,
}

fn map_volume(volume: RawVolume) -> DockerVolume {
    let compose_project = compose_project_from_labels(&volume.labels);
    let size = volume.usage_data.as_ref().and_then(|usage| usage.size);
    let ref_count = volume.usage_data.as_ref().and_then(|usage| usage.ref_count);
    DockerVolume {
        name: volume.name,
        driver: volume.driver,
        mountpoint: volume.mountpoint,
        created_at: volume.created_at,
        scope: volume.scope,
        size,
        ref_count,
        in_use: ref_count.map(|count| count > 0).unwrap_or(false),
        compose_project,
    }
}

#[tauri::command]
pub async fn list_docker_volumes(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
) -> Result<Vec<DockerVolume>, String> {
    let connection = docker_connection(&storage, &state).await?;
    let raw: RawVolumeList = connection.get_json("/volumes", &[]).await?;
    let mut volumes: Vec<DockerVolume> = raw
        .volumes
        .unwrap_or_default()
        .into_iter()
        .map(map_volume)
        .collect();
    volumes.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(volumes)
}

fn validate_volume_name(raw: &str) -> Result<String, String> {
    let value = raw.trim();
    if value.is_empty()
        || value.len() > 128
        || !value.as_bytes()[0].is_ascii_alphanumeric()
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_.-".contains(&byte))
        || value.contains("..")
    {
        return Err("卷名称需为 1-128 位字母、数字、点、下划线或连字符，且以字母或数字开头".into());
    }
    Ok(value.to_owned())
}

#[tauri::command]
pub async fn create_docker_volume(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    name: String,
    driver: Option<String>,
) -> Result<String, String> {
    let name = validate_volume_name(&name)?;
    let driver = driver
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("local")
        .to_owned();
    if driver.len() > 64
        || !driver.as_bytes()[0].is_ascii_alphanumeric()
        || !driver
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
    {
        return Err("卷驱动名称无效".into());
    }
    let connection = docker_connection(&storage, &state).await?;
    let response = connection
        .post_json(
            "/volumes/create",
            json!({ "Name": name.as_str(), "Driver": driver.as_str() }),
        )
        .await?;
    Ok(response
        .get("Name")
        .and_then(|value| value.as_str())
        .unwrap_or(name.as_str())
        .to_owned())
}

#[tauri::command]
pub async fn remove_docker_volume(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    name: String,
) -> Result<(), String> {
    let name = validate_volume_name(&name)?;
    let connection = docker_connection(&storage, &state).await?;
    connection.delete(&format!("/volumes/{name}"), &[]).await
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "PascalCase")]
struct RawDiskUsage {
    #[serde(default)]
    images: Vec<RawDfImage>,
    #[serde(default)]
    containers: Vec<RawDfContainer>,
    #[serde(default)]
    volumes: Vec<RawDfVolume>,
    #[serde(default)]
    build_cache: Vec<RawDfBuildCache>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "PascalCase")]
struct RawDfImage {
    #[serde(default)]
    size: u64,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "PascalCase")]
struct RawDfContainer {
    #[serde(default)]
    size_rw: Option<u64>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "PascalCase")]
struct RawDfVolume {
    #[serde(default)]
    usage_data: Option<RawVolumeUsage>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "PascalCase")]
struct RawDfBuildCache {
    #[serde(default)]
    size: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerDiskUsage {
    images_size: u64,
    containers_size: u64,
    volumes_size: u64,
    build_cache_size: u64,
    total_size: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerOverview {
    endpoint: String,
    source: String,
    transport: String,
    server_version: String,
    api_version: String,
    os: String,
    os_type: String,
    architecture: String,
    kernel_version: String,
    storage_driver: String,
    docker_root_dir: String,
    name: String,
    cpus: u32,
    memory_total: u64,
    containers_total: u32,
    containers_running: u32,
    containers_paused: u32,
    containers_stopped: u32,
    images: u32,
    volumes: usize,
    networks: usize,
}

fn summarize_disk(raw: &RawDiskUsage) -> DockerDiskUsage {
    let images_size = raw
        .images
        .iter()
        .map(|item| item.size)
        .fold(0u64, u64::saturating_add);
    let containers_size = raw
        .containers
        .iter()
        .map(|item| item.size_rw.unwrap_or(0))
        .fold(0u64, u64::saturating_add);
    let volumes_size = raw
        .volumes
        .iter()
        .map(|item| {
            item.usage_data
                .as_ref()
                .and_then(|usage| usage.size)
                .unwrap_or(0)
                .max(0) as u64
        })
        .fold(0u64, u64::saturating_add);
    let build_cache_size = raw
        .build_cache
        .iter()
        .map(|item| item.size)
        .fold(0u64, u64::saturating_add);
    DockerDiskUsage {
        images_size,
        containers_size,
        volumes_size,
        build_cache_size,
        total_size: images_size
            .saturating_add(containers_size)
            .saturating_add(volumes_size)
            .saturating_add(build_cache_size),
    }
}

#[tauri::command]
pub async fn get_docker_overview(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
) -> Result<DockerOverview, String> {
    let connection = docker_connection(&storage, &state).await?;
    let (info_result, networks_result, volumes_result) = tokio::join!(
        connection.get_json::<Value>("/info", &[]),
        connection.get_json::<Vec<RawNetwork>>("/networks", &[]),
        connection.get_json::<RawVolumeList>("/volumes", &[]),
    );
    let info = info_result?;
    let text = |key: &str| {
        info.get(key)
            .and_then(|value| value.as_str())
            .unwrap_or("")
            .to_owned()
    };
    let number = |key: &str| info.get(key).and_then(|value| value.as_u64()).unwrap_or(0);
    let networks = networks_result.map(|items| items.len()).unwrap_or(0);
    let volumes = volumes_result
        .ok()
        .and_then(|list| list.volumes)
        .map(|items| items.len())
        .unwrap_or(0);
    let server_version = if connection.server_version.is_empty() {
        text("ServerVersion")
    } else {
        connection.server_version.clone()
    };
    Ok(DockerOverview {
        endpoint: connection.endpoint.clone(),
        source: connection.source.clone(),
        transport: connection.transport.kind().to_owned(),
        server_version,
        api_version: connection.api_version.clone().unwrap_or_default(),
        os: text("OperatingSystem"),
        os_type: text("OSType"),
        architecture: text("Architecture"),
        kernel_version: text("KernelVersion"),
        storage_driver: text("Driver"),
        docker_root_dir: text("DockerRootDir"),
        name: text("Name"),
        cpus: number("NCPU") as u32,
        memory_total: number("MemTotal"),
        containers_total: number("Containers") as u32,
        containers_running: number("ContainersRunning") as u32,
        containers_paused: number("ContainersPaused") as u32,
        containers_stopped: number("ContainersStopped") as u32,
        images: number("Images") as u32,
        volumes,
        networks,
    })
}

#[tauri::command]
pub async fn get_docker_disk_usage(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
) -> Result<DockerDiskUsage, String> {
    let connection = docker_connection(&storage, &state).await?;
    let usage: RawDiskUsage = connection
        .get_json_timeout("/system/df", &[], Duration::from_secs(30))
        .await?;
    Ok(summarize_disk(&usage))
}

fn validate_shell(raw: Option<&str>) -> Result<String, String> {
    let value = raw
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("/bin/sh");
    if value.len() > 128
        || value.starts_with('-')
        || value
            .chars()
            .any(|ch| ch.is_control() || ch.is_whitespace())
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"/._-".contains(&byte))
    {
        return Err("Shell 命令格式无效".into());
    }
    Ok(value.to_owned())
}

#[tauri::command]
pub async fn docker_terminal_open(
    terminals: State<'_, Terminals>,
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    id: Uuid,
    container_id: String,
    shell: Option<String>,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    validate_container_id(&container_id)?;
    let shell = validate_shell(shell.as_deref())?;
    let cli = active_docker_cli(&storage, &state).await?;
    let mut command = cli.command();
    command.args(["exec", "-i", "-t", &container_id, &shell]);
    crate::operations::terminal::open_command(&terminals, id, command, cols, rows).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_local_docker_endpoints_and_rejects_remote_tcp() {
        assert_eq!(
            parse_transport("npipe:////./pipe/docker_engine").unwrap(),
            DockerTransport::NamedPipe {
                path: r"\\.\pipe\docker_engine".into()
            }
        );
        assert_eq!(
            parse_transport(r"\\.\pipe\dockerDesktopLinuxEngine").unwrap(),
            DockerTransport::NamedPipe {
                path: r"\\.\pipe\dockerDesktopLinuxEngine".into()
            }
        );
        assert_eq!(
            parse_transport("unix:///var/run/docker.sock").unwrap(),
            DockerTransport::UnixSocket {
                path: "/var/run/docker.sock".into()
            }
        );
        assert_eq!(
            parse_transport("npipe:////./pipe/docker_engine")
                .unwrap()
                .label(),
            "npipe:////./pipe/docker_engine"
        );
        assert!(parse_transport("tcp://10.0.0.5:2375")
            .unwrap_err()
            .contains("TCP"));
        assert!(parse_transport("https://docker.example:2376").is_err());
        assert!(parse_transport("npipe:////./pipe/bad*name").is_err());
        assert!(parse_transport("unix://relative.sock").is_err());
        assert!(parse_transport("docker.sock").is_err());
    }

    #[test]
    fn validates_container_ids_names_and_shells() {
        let id = "a1b2c3d4e5f6";
        assert!(validate_container_id(id).is_ok());
        assert!(validate_container_id("short").is_err());
        assert!(validate_container_id("a1b2c3d4e5f6; rm -rf /").is_err());
        assert!(validate_hex_id("0123456789abcdef", "网络").is_ok());
        assert!(validate_hex_id("../../etc", "网络").is_err());

        assert_eq!(validate_network_name("app_net-1").unwrap(), "app_net-1");
        assert!(validate_network_name("-bad").is_err());
        assert!(validate_network_name("bad name").is_err());
        assert!(validate_network_name("a/b").is_err());

        assert_eq!(validate_volume_name("pgdata").unwrap(), "pgdata");
        assert!(validate_volume_name("../escape").is_err());

        assert_eq!(validate_cidr("172.30.0.0/16").unwrap(), "172.30.0.0/16");
        assert!(validate_cidr("172.30.0.0/33").is_err());
        assert!(validate_cidr("not-a-cidr").is_err());

        assert_eq!(validate_shell(None).unwrap(), "/bin/sh");
        assert_eq!(validate_shell(Some(" /bin/bash ")).unwrap(), "/bin/bash");
        assert!(validate_shell(Some("/bin/sh -c")).is_err());
        assert!(validate_shell(Some("--rm")).is_err());

        assert!(validate_image_reference("nginx:latest").is_ok());
        assert!(validate_image_reference("ghcr.io/u/app:1.0").is_ok());
        assert!(validate_image_reference("sha256:0123abcd").is_ok());
        assert!(validate_image_reference("--flag").is_err());
        assert!(validate_image_reference("repo/../escape").is_err());
        assert_eq!(
            split_image_reference("localhost:5000/app:1.2"),
            ("localhost:5000/app".into(), Some("1.2".into()))
        );
        assert_eq!(split_image_reference("nginx"), ("nginx".into(), None));
        assert_eq!(
            split_image_reference("nginx@sha256:abc"),
            ("nginx".into(), Some("sha256:abc".into()))
        );
    }

    #[test]
    fn validates_build_arguments_and_dockerfiles() {
        let args = validate_build_args(&["NODE_ENV=production".into(), "EMPTY=".into()]).unwrap();
        assert_eq!(args, vec!["NODE_ENV=production", "EMPTY="]);
        assert!(validate_build_args(&["NO_EQUALS".into()]).is_err());
        assert!(validate_build_args(&["1BAD=x".into()]).is_err());
        assert!(validate_build_args(&["A=line\nbreak".into()]).is_err());

        let dir = tempfile::tempdir().unwrap();
        let context = dir.path().to_string_lossy().into_owned();
        assert!(validate_build_context(&context).is_ok());
        assert!(validate_build_context("relative/path").is_err());
        assert!(validate_build_context(&format!("{context}/missing")).is_err());
        std::fs::write(dir.path().join("Dockerfile"), "FROM scratch\n").unwrap();
        assert!(validate_dockerfile(&context, "Dockerfile").is_ok());
        assert!(validate_dockerfile(&context, "../Dockerfile").is_err());
        assert!(validate_dockerfile(&context, "missing.Dockerfile").is_err());
        assert!(validate_stage_name("builder").is_ok());
        assert!(validate_stage_name("bad stage").is_err());
    }

    #[test]
    fn maps_engine_container_payload() {
        let raw = RawContainer {
            id: "c26388064d09a850e6598bebf72e99320544267b721a9e0905d08c43d8004f5a".into(),
            names: vec!["/web".into()],
            image: "nginx".into(),
            image_id: "sha256:image".into(),
            command: "nginx -g 'daemon off;'".into(),
            created: 1_700_000_000,
            ports: vec![
                RawPort {
                    ip: Some("0.0.0.0".into()),
                    private_port: 80,
                    public_port: Some(8080),
                    kind: "tcp".into(),
                },
                RawPort {
                    ip: None,
                    private_port: 443,
                    public_port: None,
                    kind: "tcp".into(),
                },
            ],
            state: "running".into(),
            status: "Up 2 hours".into(),
            mounts: vec![RawMount {
                source: "/data".into(),
                destination: "/usr/share/nginx/html".into(),
                kind: "bind".into(),
                name: None,
            }],
            network_settings: Some(RawNetworkSettings {
                networks: Some(HashMap::from([("bridge".into(), json!({}))])),
            }),
            labels: HashMap::from([
                (
                    "com.docker.compose.project".into(),
                    "backend".into(),
                ),
                ("com.docker.compose.service".into(), "web".into()),
                (
                    "com.docker.compose.project.working_dir".into(),
                    r"C:\projects\backend".into(),
                ),
                (
                    "com.docker.compose.project.config_files".into(),
                    r"C:\projects\backend\docker-compose.yml".into(),
                ),
            ]),
        };
        let container = map_container(raw, 1_700_000_000 + 7_200);
        assert_eq!(container.names, "web");
        assert_eq!(container.image_id, "sha256:image");
        assert_eq!(container.ports, "0.0.0.0:8080->80/tcp, 443/tcp");
        assert_eq!(container.networks, "bridge");
        assert_eq!(container.mounts, "bind /data:/usr/share/nginx/html");
        assert_eq!(container.running_for, "2 小时前");
        assert_eq!(container.state, "running");
        assert_eq!(container.compose_project.as_deref(), Some("backend"));
        assert_eq!(container.compose_service.as_deref(), Some("web"));
        assert_eq!(
            container.compose_working_dir.as_deref(),
            Some(r"C:\projects\backend")
        );
        assert_eq!(
            container.compose_config_files.as_deref(),
            Some(r"C:\projects\backend\docker-compose.yml")
        );
    }

    #[test]
    fn summarizes_inspect_with_masked_environment() {
        let sample = json!({
            "Id": "a1b2c3d4e5f6a1b2c3d4e5f6",
            "Name": "/web",
            "Image": "sha256:image",
            "Created": "2026-12-19T10:00:00Z",
            "Platform": "linux",
            "RestartCount": 2,
            "State": {
                "Status": "running",
                "Running": true,
                "StartedAt": "2026-12-19T10:00:01Z",
                "FinishedAt": "0001-01-01T00:00:00Z",
                "ExitCode": 0,
                "Health": { "Status": "healthy" }
            },
            "Config": {
                "Image": "nginx:latest",
                "Cmd": ["nginx", "-g", "daemon off;"],
                "Labels": {
                    "com.docker.compose.project": "backend",
                    "com.docker.compose.service": "web",
                    "com.docker.compose.project.working_dir": "/srv/backend",
                    "com.docker.compose.project.config_files": "/srv/backend/docker-compose.yml"
                },
                "Env": [
                    "NODE_ENV=production",
                    "SECRET_TOKEN=should-not-leak",
                    "DB_PASSWORD=hunter2",
                    "API_KEY=abc",
                    "PLAIN=visible"
                ]
            },
            "HostConfig": { "RestartPolicy": { "Name": "always" } },
            "NetworkSettings": {
                "Ports": {
                    "80/tcp": [{ "HostIp": "0.0.0.0", "HostPort": "8080" }],
                    "443/tcp": null
                },
                "Networks": {
                    "bridge": { "IPAddress": "172.17.0.2", "Gateway": "172.17.0.1" }
                }
            },
            "Mounts": [{
                "Type": "bind",
                "Source": "/data",
                "Destination": "/usr/share/nginx/html",
                "RW": false
            }]
        });
        let summary = summarize_docker_inspect(&sample);
        assert_eq!(summary["id"], "a1b2c3d4e5f6a1b2c3d4e5f6");
        assert_eq!(summary["name"], "web");
        assert_eq!(summary["image"], "nginx:latest");
        assert_eq!(summary["imageId"], "sha256:image");
        assert_eq!(summary["composeProject"], "backend");
        assert_eq!(summary["composeService"], "web");
        assert_eq!(summary["composeWorkingDir"], "/srv/backend");
        assert_eq!(summary["composeConfigFiles"], "/srv/backend/docker-compose.yml");
        assert_eq!(summary["status"], "running");
        assert_eq!(summary["health"], "healthy");
        assert_eq!(summary["running"], true);
        assert_eq!(summary["command"], "nginx -g daemon off;");
        assert_eq!(summary["restartCount"], 2);
        assert_eq!(summary["restartPolicy"], "always");
        assert_eq!(summary["ports"].as_array().unwrap().len(), 2);
        assert_eq!(summary["ports"][0]["containerPort"], "443/tcp");
        assert_eq!(summary["ports"][1]["hostPort"], "8080");
        assert_eq!(summary["mounts"][0]["readOnly"], true);
        assert_eq!(summary["networks"][0]["name"], "bridge");
        assert_eq!(summary["networks"][0]["ipAddress"], "172.17.0.2");
        let environment = summary["environment"].as_array().unwrap();
        assert_eq!(environment.len(), 5);
        assert_eq!(environment[0]["key"], "NODE_ENV");
        assert_eq!(environment[0]["value"], "production");
        assert_eq!(environment[0]["masked"], false);
        for index in [1, 2, 3] {
            assert_eq!(environment[index]["masked"], true);
            assert_eq!(environment[index]["value"], "••••••••");
        }
        assert_eq!(environment[4]["value"], "visible");
        let serialized = summary.to_string();
        assert!(!serialized.contains("should-not-leak"));
        assert!(!serialized.contains("hunter2"));
        assert!(!serialized.contains("\"abc\""));
    }

    #[test]
    fn computes_container_stats() {
        let sample: RawStats = serde_json::from_value(json!({
            "cpu_stats": {
                "cpu_usage": { "total_usage": 2_000_000_000u64 },
                "system_cpu_usage": 20_000_000_000u64,
                "online_cpus": 4
            },
            "precpu_stats": {
                "cpu_usage": { "total_usage": 1_000_000_000u64 },
                "system_cpu_usage": 10_000_000_000u64,
                "online_cpus": 4
            },
            "memory_stats": {
                "usage": 220_000_000u64,
                "limit": 1_000_000_000u64,
                "stats": { "inactive_file": 20_000_000u64 }
            },
            "networks": {
                "eth0": { "rx_bytes": 1000u64, "tx_bytes": 2000u64 },
                "eth1": { "rx_bytes": 500u64, "tx_bytes": 250u64 }
            },
            "blkio_stats": {
                "io_service_bytes_recursive": [
                    { "op": "read", "value": 4096u64 },
                    { "op": "write", "value": 8192u64 },
                    { "op": "Read", "value": 1024u64 }
                ]
            },
            "pids_stats": { "current": 12u64 }
        }))
        .unwrap();
        let stats = summarize_stats(&sample);
        assert!((stats.cpu_percent - 40.0).abs() < 0.001);
        assert_eq!(stats.memory_usage, 200_000_000);
        assert_eq!(stats.memory_limit, 1_000_000_000);
        assert!((stats.memory_percent - 20.0).abs() < 0.001);
        assert_eq!(stats.network_rx, 1500);
        assert_eq!(stats.network_tx, 2250);
        assert_eq!(stats.block_read, 5120);
        assert_eq!(stats.block_write, 8192);
        assert_eq!(stats.pids, 12);

        let empty = summarize_stats(&RawStats::default());
        assert_eq!(empty.cpu_percent, 0.0);
        assert_eq!(empty.memory_percent, 0.0);
    }

    #[test]
    fn decodes_multiplexed_and_tty_log_streams() {
        let mut decoder = DockerLogDecoder::new(false);
        let frame = |stream: u8, payload: &[u8]| {
            let mut bytes = vec![stream, 0, 0, 0];
            bytes.extend_from_slice(&(payload.len() as u32).to_be_bytes());
            bytes.extend_from_slice(payload);
            bytes
        };
        let mut data = frame(1, b"hello ");
        data.extend(frame(2, b"world\n"));
        let first = decoder.push(&data[..10]);
        let rest = decoder.push(&data[10..]);
        assert_eq!(format!("{first}{rest}"), "hello world\n");

        let mut tty = DockerLogDecoder::new(true);
        let text = "日志\n";
        let bytes = text.as_bytes();
        let partial = tty.push(&bytes[..4]);
        let remainder = tty.push(&bytes[4..]);
        assert_eq!(format!("{partial}{remainder}"), text);
    }

    #[test]
    fn summarizes_network_volume_and_disk_payloads() {
        let network: RawNetwork = serde_json::from_value(json!({
            "Name": "app_net",
            "Id": "0123456789abcdef0123456789abcdef",
            "Driver": "bridge",
            "Scope": "local",
            "Internal": true,
            "Attachable": true,
            "EnableIPv6": false,
            "IPAM": { "Config": [{ "Subnet": "172.30.0.0/16", "Gateway": "172.30.0.1" }] },
            "Created": "2026-12-19T10:00:00Z",
            "Containers": { "abc": { "Name": "web", "IPv4Address": "172.30.0.2/16" } },
            "Labels": { "com.docker.compose.project": "backend" }
        }))
        .unwrap();
        let mapped = map_network(network);
        assert_eq!(mapped.name, "app_net");
        assert_eq!(mapped.subnet, "172.30.0.0/16");
        assert_eq!(mapped.gateway, "172.30.0.1");
        assert_eq!(mapped.container_count, 1);
        assert_eq!(mapped.containers, vec!["web"]);
        assert_eq!(mapped.compose_project.as_deref(), Some("backend"));

        let list: RawVolumeList = serde_json::from_value(json!({
            "Volumes": [{
                "Name": "pgdata",
                "Driver": "local",
                "Mountpoint": "/var/lib/docker/volumes/pgdata/_data",
                "CreatedAt": "2026-12-19T10:00:00Z",
                "Scope": "local",
                "UsageData": { "Size": 1234, "RefCount": 2 },
                "Labels": { "com.docker.compose.project": "backend" }
            }],
            "Warnings": null
        }))
        .unwrap();
        let volumes: Vec<DockerVolume> = list
            .volumes
            .unwrap()
            .into_iter()
            .map(map_volume)
            .collect();
        assert_eq!(volumes[0].name, "pgdata");
        assert_eq!(volumes[0].size, Some(1234));
        assert_eq!(volumes[0].ref_count, Some(2));
        assert!(volumes[0].in_use);
        assert_eq!(volumes[0].compose_project.as_deref(), Some("backend"));

        let disk: RawDiskUsage = serde_json::from_value(json!({
            "Images": [{ "Size": 100 }, { "Size": 50 }],
            "Containers": [{ "SizeRw": 30 }],
            "Volumes": [{ "UsageData": { "Size": 20 } }],
            "BuildCache": [{ "Size": 5 }]
        }))
        .unwrap();
        let summary = summarize_disk(&disk);
        assert_eq!(summary.images_size, 150);
        assert_eq!(summary.containers_size, 30);
        assert_eq!(summary.volumes_size, 20);
        assert_eq!(summary.build_cache_size, 5);
        assert_eq!(summary.total_size, 205);
    }

    #[test]
    fn wsl_preferences_paths_and_distro_validation() {
        let mut preferences = DockerPreferences::default();
        assert_eq!(
            preferences.effective_mode(),
            if cfg!(windows) { "wsl" } else { "auto" }
        );
        preferences.endpoint = Some("npipe:////./pipe/docker_engine".into());
        assert_eq!(preferences.effective_mode(), "custom");
        preferences.mode = Some("auto".into());
        assert_eq!(preferences.effective_mode(), "auto");
        assert!(validate_distro_name("Ubuntu-22.04").is_ok());
        assert!(validate_distro_name("Ubuntu_22.04").is_ok());
        assert!(validate_distro_name("Ubuntu 22.04").is_err());
        assert!(validate_distro_name("bad\nname").is_err());
        assert!(validate_distro_name("-bad").is_err());
        assert_eq!(
            windows_path_to_wsl(r"C:\Users\demo\app").unwrap(),
            "/mnt/c/Users/demo/app"
        );
        assert_eq!(
            windows_path_to_wsl("D:/data/shop").unwrap(),
            "/mnt/d/data/shop"
        );
        assert!(windows_path_to_wsl("relative/path").is_err());
        assert!(windows_path_to_wsl(r"\\server\share").is_err());
    }

    #[test]
    fn decodes_wsl_distro_list_encodings() {
        let utf16: Vec<u8> = "Ubuntu-22.04\r\ndocker-desktop\r\n"
            .encode_utf16()
            .flat_map(|unit| unit.to_le_bytes())
            .collect();
        assert_eq!(
            decode_wsl_list(&utf16),
            vec!["Ubuntu-22.04", "docker-desktop"]
        );
        assert_eq!(
            decode_wsl_list(b"Ubuntu-22.04\ndocker-desktop\n"),
            vec!["Ubuntu-22.04", "docker-desktop"]
        );
        assert_eq!(decode_wsl_list(b""), Vec::<String>::new());
    }

    #[test]
    fn wsl_prepare_script_targets_loopback_only() {
        let script = wsl_prepare_script(false);
        assert!(script.contains("tcp://127.0.0.1:23750"));
        assert!(script.contains("apt-get install -y -qq docker.io"));
        assert!(!script.contains("0.0.0.0:23750"));
        assert!(!script.contains("__PORT__"));
        assert!(!script.contains("__FORCE__"));
        assert!(wsl_prepare_script(true).contains("need_restart=1"));
    }

    #[test]
    fn wsl_build_script_quotes_paths_and_arguments() {
        let directory = tempfile::tempdir().unwrap();
        std::fs::write(directory.path().join("Dockerfile"), "FROM scratch\n").unwrap();
        let prepared = prepare_build_command(
            DockerBuildRequest {
                context: directory.path().to_string_lossy().into_owned(),
                dockerfile: Some("Dockerfile".into()),
                tag: Some("demo:1".into()),
                build_args: Some(vec!["A=1".into()]),
                no_cache: Some(true),
                target: None,
            },
            &DockerCli::Wsl {
                distro: "Ubuntu-22.04".into(),
            },
        )
        .unwrap();
        let script = prepared
            .stdin_data
            .expect("wsl build should feed script via stdin");
        assert!(script.starts_with("exec /usr/bin/docker 'build' "));
        assert!(script.contains("'--tag' 'demo:1'"));
        assert!(script.contains("'--build-arg' 'A=1'"));
        assert!(script.contains("'--no-cache'"));
        assert!(script.contains("'/mnt/"));
        assert_eq!(shell_quote("a'b c"), "'a'\\''b c'");
    }

    #[test]
    fn filters_wsl_localhost_proxy_warning() {
        let warning = "wsl: 检测到 localhost 代理配置，但未镜像到 WSL。\nreal output";
        let decoded = decode_wsl_bytes(warning.as_bytes());
        assert_eq!(decoded, "real output");
        let utf16: Vec<u8> = "wsl: localhost proxy warning for WSL\r\nready\r\n"
            .encode_utf16()
            .flat_map(|unit| unit.to_le_bytes())
            .collect();
        assert_eq!(decode_wsl_bytes(&utf16), "ready");
        assert!(is_wsl_proxy_warning(
            "wsl: 检测到 localhost 代理配置，但未镜像到 WSL。"
        ));
        assert!(!is_wsl_proxy_warning("docker build output"));
        assert!(!is_wsl_proxy_warning("wsl: other warning"));
    }

    #[tokio::test]
    #[ignore = "requires a configured WSL Ubuntu Docker environment"]
    async fn smoke_wsl_engine_ping() {
        let state = DockerState::default();
        let connection = wsl_connection(&state, None).await.unwrap();
        println!(
            "wsl engine {} api {:?} transport {}",
            connection.server_version, connection.api_version, connection.endpoint
        );
        assert!(matches!(connection.transport, DockerTransport::Wsl { .. }));
        let info: Value = connection.get_json("/info", &[]).await.unwrap();
        assert_eq!(info["OSType"], "linux");
        let containers: Vec<RawContainer> = connection
            .get_json("/containers/json", &[("all", "true"), ("limit", "10")])
            .await
            .unwrap();
        println!("wsl containers {}", containers.len());
    }

    #[test]
    fn resolves_executable_docker_cli_for_pty() {
        let program = docker_cli();
        if cfg!(windows) {
            assert_eq!(
                program.file_name().and_then(|name| name.to_str()),
                Some("docker.exe")
            );
        } else {
            assert_eq!(
                program.file_name().and_then(|name| name.to_str()),
                Some("docker")
            );
        }
    }

    #[test]
    fn event_task_spawns_from_sync_command_context() {
        // start_docker_events is a sync command running on the main thread without a Tokio reactor.
        let (sender, receiver) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            tauri::async_runtime::spawn(async move {
                let _ = sender.send(());
            });
        })
        .join()
        .unwrap();
        receiver
            .recv_timeout(Duration::from_secs(2))
            .expect("event task should spawn without an existing Tokio context");
    }

    #[test]
    fn summarizes_docker_events_and_skips_terminal_noise() {
        let event = json!({
            "Type": "container",
            "Action": "start",
            "Actor": { "ID": "abc123", "Attributes": { "name": "web" } }
        });
        assert_eq!(
            summarize_docker_event(&event).unwrap(),
            json!({ "type": "container", "action": "start", "id": "abc123", "name": "web" })
        );
        assert!(summarize_docker_event(&json!({
            "Type": "container",
            "Action": "exec_start",
            "Actor": { "ID": "abc123" }
        }))
        .is_none());
        assert!(
            summarize_docker_event(&json!({ "Type": "container", "Action": "resize" })).is_none()
        );
        assert!(summarize_docker_event(&json!({ "Action": "" })).is_none());
    }

    #[tokio::test]
    async fn log_chunks_wait_for_notification_and_cancellation() {
        let session = Arc::new(LogSession {
            buffer: StdMutex::new(LogSessionBuffer {
                text: String::new(),
                truncated: false,
                finished: false,
                error: None,
            }),
            notify: Notify::new(),
            cancelled: CancellationToken::new(),
        });
        let reader = session.clone();
        let pending =
            tokio::spawn(async move { read_log_chunk(&reader, Duration::from_secs(2)).await });
        tokio::time::sleep(Duration::from_millis(30)).await;
        update_log_session(&session, |buffer| append_log_text(buffer, "line\n"));
        let chunk = pending.await.unwrap();
        assert_eq!(chunk.text, "line\n");
        assert!(!chunk.finished);

        let heartbeat = read_log_chunk(&session, Duration::from_millis(20)).await;
        assert!(heartbeat.text.is_empty());
        assert!(!heartbeat.finished);

        update_log_session(&session, |buffer| buffer.finished = true);
        let finished = read_log_chunk(&session, Duration::from_millis(20)).await;
        assert!(finished.finished);

        let waiting = Arc::new(LogSession {
            buffer: StdMutex::new(LogSessionBuffer {
                text: String::new(),
                truncated: false,
                finished: false,
                error: None,
            }),
            notify: Notify::new(),
            cancelled: CancellationToken::new(),
        });
        let waiting_reader = waiting.clone();
        let pending =
            tokio::spawn(
                async move { read_log_chunk(&waiting_reader, Duration::from_secs(5)).await },
            );
        tokio::time::sleep(Duration::from_millis(20)).await;
        waiting.cancelled.cancel();
        let cancelled = pending.await.unwrap();
        assert!(cancelled.finished);
        assert!(cancelled.text.is_empty());
    }

    #[test]
    fn rejects_trailing_separators_in_image_reference() {
        assert!(validate_image_reference("nginx:").is_err());
        assert!(validate_image_reference("nginx@").is_err());
        assert!(validate_image_reference("nginx:latest").is_ok());
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn collects_build_output_and_supports_cancellation() {
        let mut command = Command::new("powershell.exe");
        command.args([
            "-NoProfile",
            "-Command",
            "Write-Output 'build-out'; [Console]::Error.WriteLine('build-err')",
        ]);
        let result = run_build_command(
            command,
            None,
            Duration::from_secs(20),
            None,
            &CancellationToken::new(),
        )
        .await
        .unwrap();
        assert!(result.success);
        assert!(result.output.contains("build-out"));
        assert!(result.output.contains("build-err"));

        let mut slow = Command::new("powershell.exe");
        slow.args(["-NoProfile", "-Command", "Start-Sleep -Seconds 30"]);
        let token = CancellationToken::new();
        let cancel = token.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(200)).await;
            cancel.cancel();
        });
        let error = run_build_command(slow, None, Duration::from_secs(20), None, &token)
            .await
            .unwrap_err();
        assert_eq!(error, "已取消构建镜像");
    }

    #[test]
    fn normalizes_log_tails_and_relative_times() {
        assert_eq!(normalize_log_tail(None), 200);
        assert_eq!(normalize_log_tail(Some(5)), 10);
        assert_eq!(normalize_log_tail(Some(9999)), 2000);
        assert_eq!(relative_time(100, 130), "30 秒前");
        assert_eq!(relative_time(100, 100 + 7200), "2 小时前");
        assert_eq!(relative_time(100, 100 + 3 * 86_400), "3 天前");
    }

    async fn local_connection() -> DockerConnection {
        for (raw, source) in endpoint_candidates(None) {
            if let Ok(transport) = parse_transport(&raw) {
                if let Ok(mut connection) = negotiate(&transport).await {
                    connection.source = source;
                    return connection;
                }
            }
        }
        panic!("未找到可用的本地 Docker 引擎");
    }

    #[tokio::test]
    #[ignore = "requires a running local Docker engine"]
    async fn smoke_local_engine_read_only() {
        let connection = local_connection().await;
        let containers: Vec<RawContainer> = connection
            .get_json("/containers/json", &[("all", "true"), ("limit", "5")])
            .await
            .unwrap();
        let images: Vec<RawImage> = connection.get_json("/images/json", &[]).await.unwrap();
        let networks: Vec<RawNetwork> = connection.get_json("/networks", &[]).await.unwrap();
        let volumes: RawVolumeList = connection.get_json("/volumes", &[]).await.unwrap();
        let info: Value = connection.get_json("/info", &[]).await.unwrap();
        assert!(!info.is_null());
        let _ = volumes;
        println!(
            "engine {} api {:?} containers {} images {} networks {}",
            connection.server_version,
            connection.api_version,
            containers.len(),
            images.len(),
            networks.len()
        );
        if let Some(container) = containers.iter().find(|item| item.state == "running") {
            validate_container_id(&container.id).unwrap();
            let inspect: Value = connection
                .get_json(&format!("/containers/{}/json", container.id), &[])
                .await
                .unwrap();
            assert_eq!(summarize_docker_inspect(&inspect)["id"], container.id);
            let stats: RawStats = connection
                .get_json(
                    &format!("/containers/{}/stats", container.id),
                    &[("stream", "false")],
                )
                .await
                .unwrap();
            println!("cpu {}%", summarize_stats(&stats).cpu_percent);
            let body = connection
                .open_stream(
                    Method::GET,
                    &format!("/containers/{}/logs", container.id),
                    &[
                        ("follow", "false"),
                        ("stdout", "true"),
                        ("stderr", "true"),
                        ("timestamps", "true"),
                        ("tail", "5"),
                    ],
                    STREAM_OPEN_TIMEOUT,
                )
                .await
                .unwrap();
            let bytes = collect_body(body, REQUEST_TIMEOUT).await.unwrap();
            println!("logs {} bytes", bytes.len());
            let mut stream = connection
                .open_stream(
                    Method::GET,
                    &format!("/containers/{}/logs", container.id),
                    &[
                        ("follow", "false"),
                        ("stdout", "true"),
                        ("stderr", "true"),
                        ("timestamps", "true"),
                        ("tail", "5"),
                    ],
                    STREAM_OPEN_TIMEOUT,
                )
                .await
                .unwrap();
            let mut streamed = 0usize;
            let mut frames = 0usize;
            while let Some(frame) = stream.frame().await {
                let frame = frame.unwrap();
                if let Some(data) = frame.data_ref() {
                    streamed += data.len();
                    frames += 1;
                }
            }
            assert_eq!(streamed, bytes.len());
            println!("stream frames {frames} / {streamed} bytes");
        }
        let _ = connection
            .get_json_timeout::<RawDiskUsage>("/system/df", &[], Duration::from_secs(30))
            .await;
    }

    #[tokio::test]
    #[ignore = "requires a running local Docker engine"]
    async fn smoke_local_engine_build_image() {
        let directory = tempfile::tempdir().unwrap();
        std::fs::write(
            directory.path().join("Dockerfile"),
            "FROM scratch\nLABEL ybox.smoke=true\n",
        )
        .unwrap();
        let suffix = Uuid::new_v4().simple().to_string();
        let tag = format!("ybox-smoke-build:{suffix}");
        let prepared = prepare_build_command(
            DockerBuildRequest {
                context: directory.path().to_string_lossy().into_owned(),
                dockerfile: Some("Dockerfile".into()),
                tag: Some(tag.clone()),
                build_args: Some(vec!["SMOKE=1".into()]),
                no_cache: Some(true),
                target: None,
            },
            &DockerCli::Local(docker_cli()),
        )
        .unwrap();
        let result = run_build_command(
            prepared.command,
            prepared.stdin_data,
            Duration::from_secs(600),
            None,
            &CancellationToken::new(),
        )
        .await
        .unwrap();
        assert!(result.success, "{}", result.output);
        println!("build output: {}", result.output);
        let connection = local_connection().await;
        connection
            .delete(&format!("/images/{tag}"), &[])
            .await
            .unwrap();
    }

    #[tokio::test]
    #[ignore = "requires a running local Docker engine"]
    async fn smoke_local_engine_temp_volume_and_network() {
        let connection = local_connection().await;
        let suffix = Uuid::new_v4().simple().to_string();
        let volume = format!("ybox-smoke-{suffix}");
        let network = format!("ybox-smoke-{suffix}");
        let volume_name = validate_volume_name(&volume).unwrap();
        let response = connection
            .post_json(
                "/volumes/create",
                json!({ "Name": volume_name, "Driver": "local" }),
            )
            .await
            .unwrap();
        assert_eq!(response["Name"], volume);
        let volume_list: RawVolumeList = connection.get_json("/volumes", &[]).await.unwrap();
        assert!(volume_list
            .volumes
            .unwrap_or_default()
            .iter()
            .any(|item| item.name == volume));
        connection
            .delete(&format!("/volumes/{volume}"), &[])
            .await
            .unwrap();

        let network_name = validate_network_name(&network).unwrap();
        let response = connection
            .post_json(
                "/networks/create",
                json!({
                    "Name": network_name,
                    "Driver": "bridge",
                    "Internal": false,
                    "CheckDuplicate": true
                }),
            )
            .await
            .unwrap();
        let id = response["Id"].as_str().unwrap().to_owned();
        validate_hex_id(&id, "网络").unwrap();
        connection
            .delete(&format!("/networks/{id}"), &[])
            .await
            .unwrap();
    }
}
