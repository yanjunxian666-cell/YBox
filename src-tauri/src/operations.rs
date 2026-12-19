use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    net::{IpAddr, Ipv4Addr, SocketAddrV4, TcpListener},
    path::Path,
    process::Stdio,
    time::Duration,
};
use tauri::State;
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWriteExt},
    process::{Child, Command},
    sync::Mutex,
    time::{sleep, timeout},
};
use url::Url;

mod proxy;
pub(crate) mod sessions;
pub(crate) mod terminal;

const MAX_OUTPUT: usize = 128 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshEndpoint {
    host: String,
    port: u16,
    username: String,
    #[serde(flatten)]
    options: sessions::Options,
}

impl SshEndpoint {
    fn validate(&self) -> Result<(), String> {
        validate_host(&self.host)?;
        if !self.username.is_empty()
            && self.username.len() <= 128
            && self
                .username
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
            && self.port != 0
        {
            Ok(())
        } else {
            Err("请输入有效的 SSH 用户名和端口".into())
        }
    }
}

fn validate_host(host: &str) -> Result<(), String> {
    if host.parse::<IpAddr>().is_ok()
        || (!host.is_empty()
            && host.len() <= 253
            && !host.starts_with('-')
            && host
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b".-_".contains(&byte)))
    {
        Ok(())
    } else {
        Err("请输入有效的主机名或 IP 地址".into())
    }
}

fn sftp_host(host: &str) -> String {
    if host.contains(':') {
        format!("[{host}]")
    } else {
        host.to_owned()
    }
}

fn validate_remote_directory(directory: &str) -> Result<(), String> {
    if directory.starts_with('/')
        && directory.len() <= 2048
        && !directory.chars().any(char::is_control)
    {
        Ok(())
    } else {
        Err("远程目录必须是以 / 开头的绝对路径".into())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RemoteMode {
    Terminal,
    Files,
}

#[tauri::command]
pub async fn open_remote_session(
    endpoint: SshEndpoint,
    mode: RemoteMode,
    remote_directory: Option<String>,
) -> Result<(), String> {
    sessions::launch(endpoint, mode, remote_directory).await
}

fn sftp_path(path: &str) -> Result<String, String> {
    if path.chars().any(char::is_control) || path.contains(['*', '?', '[', ']']) {
        return Err("路径不可包含控制字符或通配符".into());
    }
    Ok(format!(
        "\"{}\"",
        path.replace('\\', "\\\\").replace('"', "\\\"")
    ))
}

#[tauri::command]
pub async fn upload_site_file(
    endpoint: SshEndpoint,
    remote_directory: String,
    local_path: String,
) -> Result<(), String> {
    endpoint.validate()?;
    validate_remote_directory(&remote_directory)?;
    if !Path::new(&local_path).is_file() {
        return Err("请选择存在的本地文件".into());
    }
    let file_name = Path::new(&local_path)
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| "无法读取本地文件名".to_owned())?;
    let directory = remote_directory.trim_end_matches('/');
    let destination = format!("{directory}/{file_name}");
    let staged = format!("{directory}/.ybox-upload-{}", uuid::Uuid::new_v4());
    let local_path = if cfg!(windows) {
        local_path.replace('\\', "/")
    } else {
        local_path
    };
    // Quoted operands are still interpreted as glob patterns by OpenSSH SFTP.
    // Restrict the source to a literal file.
    if local_path.contains(['[', ']', '*', '?']) {
        return Err("请选择文件名不含方括号、星号或问号的本地文件".into());
    }
    let batch = format!(
        "put {} {}\nrename {} {}\n",
        sftp_path(&local_path)?,
        sftp_path(&staged)?,
        sftp_path(&staged)?,
        sftp_path(&destination)?
    );
    let command = sessions::background(&endpoint, sessions::Purpose::Upload).await?;
    if let Err(error) = capture_command("sftp", command, Duration::from_secs(90), Some(batch)).await
    {
        let cleanup = format!("-rm {}\n", sftp_path(&staged)?);
        if let Ok(command) = sessions::background(&endpoint, sessions::Purpose::Upload).await {
            let _ = capture_command("sftp", command, Duration::from_secs(10), Some(cleanup)).await;
        }
        return Err(error);
    }
    Ok(())
}

async fn read_output(reader: impl AsyncRead + Unpin) -> std::io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    reader
        .take(MAX_OUTPUT as u64 + 1)
        .read_to_end(&mut bytes)
        .await?;
    Ok(bytes)
}

#[tauri::command]
pub async fn agent_diagnostic(command: String) -> Result<String, String> {
    if !cfg!(windows) {
        return Err("系统诊断目前仅支持 Windows".into());
    }
    // Only fixed scripts reach PowerShell. No model-supplied arguments or interpolation.
    let script = match command.as_str() {
        "time" => "Get-Date -Format o",
        "os" => "[Environment]::OSVersion.VersionString",
        "memory" => "Get-CimInstance Win32_OperatingSystem | Select-Object TotalVisibleMemorySize,FreePhysicalMemory | ConvertTo-Json -Compress",
        "disk" => "Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Select-Object DeviceID,Size,FreeSpace | ConvertTo-Json -Compress",
        _ => return Err("不支持的诊断命令".into()),
    };
    let root = std::env::var("SystemRoot").map_err(|_| "无法定位系统目录")?;
    let program = format!(r"{root}\System32\WindowsPowerShell\v1.0\powershell.exe");
    let args = ["-NoProfile", "-NonInteractive", "-Command", script].map(String::from);
    let (output, errors) = capture(&program, &args, Duration::from_secs(12), None).await?;
    if output.trim().is_empty() {
        // PowerShell can write warnings to stderr on a successful run, so only an empty
        // result means the diagnostic actually failed.
        let detail: String = errors.trim().chars().take(400).collect();
        return Err(if detail.is_empty() {
            "系统诊断失败".into()
        } else {
            format!("系统诊断失败：{detail}")
        });
    }
    Ok(output.trim().to_owned())
}

async fn capture(
    program: &str,
    args: &[String],
    limit: Duration,
    input: Option<String>,
) -> Result<(String, String), String> {
    let mut command = Command::new(program);
    command.args(args);
    capture_command(program, command, limit, input).await
}

async fn capture_command(
    program: &str,
    mut command: Command,
    limit: Duration,
    input: Option<String>,
) -> Result<(String, String), String> {
    command
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let mut child = command
        .spawn()
        .map_err(|error| format!("无法运行 {program}：{error}"))?;
    let stdout = child.stdout.take().expect("process has a stdout pipe");
    let stderr = child.stderr.take().expect("process has a stderr pipe");
    let stdin = child.stdin.take();

    let (status, out, err, _) = timeout(limit, async {
        tokio::try_join!(
            child.wait(),
            read_output(stdout),
            read_output(stderr),
            async {
                if let (Some(mut stdin), Some(input)) = (stdin, input) {
                    stdin.write_all(input.as_bytes()).await?;
                    stdin.shutdown().await?;
                }
                Ok(())
            }
        )
    })
    .await
    .map_err(|_| format!("{program} 操作超时"))?
    .map_err(|error| format!("读取 {program} 结果失败：{error}"))?;

    let to_text = |bytes: Vec<u8>| {
        let length = bytes.len().min(MAX_OUTPUT);
        let mut value = String::from_utf8_lossy(&bytes[..length]).into_owned();
        if bytes.len() > MAX_OUTPUT {
            value.push_str("\n[输出已截断]");
        }
        value
    };
    let out = to_text(out);
    let err = to_text(err);
    if status.success() {
        Ok((out, err))
    } else {
        let detail: String = err.trim().chars().take(800).collect();
        Err(format!("{program} 操作失败（{status}）：{detail}"))
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all(deserialize = "PascalCase", serialize = "camelCase"))]
pub struct DockerContainer {
    #[serde(rename(deserialize = "ID"))]
    id: String,
    names: String,
    image: String,
    status: String,
    #[serde(default)]
    ports: String,
    #[serde(default)]
    state: String,
    #[serde(default)]
    created_at: String,
    #[serde(default)]
    running_for: String,
    #[serde(default)]
    command: String,
    #[serde(default)]
    size: String,
    #[serde(default)]
    networks: String,
    #[serde(default)]
    mounts: String,
    #[serde(default)]
    labels: String,
}

fn validate_docker_id(container_id: &str) -> Result<(), String> {
    if !(12..=64).contains(&container_id.len())
        || !container_id.bytes().all(|byte| byte.is_ascii_hexdigit())
    {
        return Err("Docker 容器 ID 无效".into());
    }
    Ok(())
}

fn normalize_log_tail(tail: Option<u32>) -> u32 {
    tail.unwrap_or(200).clamp(10, 2000)
}

fn docker_action_args(container_id: &str, action: &str) -> Result<Vec<String>, String> {
    validate_docker_id(container_id)?;
    let action = action.trim().to_ascii_lowercase();
    let args: Vec<&str> = match action.as_str() {
        "start" => vec!["start", "--", container_id],
        "stop" => vec!["stop", "--time", "10", "--", container_id],
        "restart" => vec!["restart", "--time", "10", "--", container_id],
        "remove" => vec!["rm", "--", container_id],
        _ => return Err("不支持的容器操作".into()),
    };
    Ok(args.into_iter().map(String::from).collect())
}

#[tauri::command]
pub async fn list_docker_containers() -> Result<Vec<DockerContainer>, String> {
    let args = ["ps", "--all", "--last", "200", "--format", "{{json .}}"].map(String::from);
    let (out, _) = capture("docker", &args, Duration::from_secs(12), None).await?;
    out.lines()
        .filter(|line| !line.trim().is_empty())
        .map(|line| {
            serde_json::from_str(line).map_err(|error| format!("读取 Docker 容器失败：{error}"))
        })
        .collect()
}

#[tauri::command]
pub async fn read_docker_logs(container_id: String, tail: Option<u32>) -> Result<String, String> {
    validate_docker_id(&container_id)?;
    let tail = normalize_log_tail(tail).to_string();
    let args = ["logs", "--tail", &tail, "--timestamps", "--", &container_id].map(String::from);
    let (stdout, stderr) = capture("docker", &args, Duration::from_secs(12), None).await?;
    Ok([stdout, stderr].concat())
}

#[tauri::command]
pub async fn docker_container_action(container_id: String, action: String) -> Result<(), String> {
    let args = docker_action_args(&container_id, &action)?;
    capture("docker", &args, Duration::from_secs(30), None).await?;
    Ok(())
}

fn summarize_docker_inspect(value: &serde_json::Value) -> serde_json::Value {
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
            serde_json::Value::String(value) => Some(value.clone()),
            serde_json::Value::Number(value) => Some(value.to_string()),
            serde_json::Value::Bool(value) => Some(value.to_string()),
            _ => None,
        }
    };
    let command = item
        .get("Config")
        .and_then(|config| config.get("Cmd"))
        .and_then(|cmd| cmd.as_array())
        .map(|parts| {
            parts
                .iter()
                .filter_map(|part| part.as_str())
                .collect::<Vec<_>>()
                .join(" ")
        })
        .filter(|cmd| !cmd.is_empty())
        .or_else(|| {
            item.get("Config")
                .and_then(|config| config.get("Entrypoint"))
                .and_then(|entry| entry.as_array())
                .map(|parts| {
                    parts
                        .iter()
                        .filter_map(|part| part.as_str())
                        .collect::<Vec<_>>()
                        .join(" ")
                })
        })
        .unwrap_or_default();
    let ports: Vec<serde_json::Value> = item
        .get("NetworkSettings")
        .and_then(|settings| settings.get("Ports"))
        .and_then(|ports| ports.as_object())
        .map(|map| {
            let mut rows = Vec::new();
            for (container_port, bindings) in map {
                match bindings.as_array() {
                    Some(list) if !list.is_empty() => {
                        for binding in list {
                            rows.push(serde_json::json!({
                                "containerPort": container_port,
                                "hostIp": binding.get("HostIp").and_then(|v| v.as_str()).unwrap_or(""),
                                "hostPort": binding.get("HostPort").and_then(|v| v.as_str()).unwrap_or(""),
                            }));
                        }
                    }
                    _ => rows.push(serde_json::json!({
                        "containerPort": container_port,
                        "hostIp": null,
                        "hostPort": null,
                    })),
                }
            }
            rows.sort_by(|a, b| {
                a["containerPort"]
                    .as_str()
                    .cmp(&b["containerPort"].as_str())
            });
            rows
        })
        .unwrap_or_default();
    let mounts: Vec<serde_json::Value> = item
        .get("Mounts")
        .and_then(|mounts| mounts.as_array())
        .map(|list| {
            list.iter()
                .map(|mount| {
                    serde_json::json!({
                        "type": mount.get("Type").and_then(|v| v.as_str()).unwrap_or(""),
                        "source": mount.get("Source").and_then(|v| v.as_str()).unwrap_or(""),
                        "destination": mount.get("Destination").and_then(|v| v.as_str()).unwrap_or(""),
                        "readOnly": mount.get("RW").and_then(|v| v.as_bool()).map(|rw| !rw).unwrap_or(false),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let networks: Vec<serde_json::Value> = item
        .get("NetworkSettings")
        .and_then(|settings| settings.get("Networks"))
        .and_then(|networks| networks.as_object())
        .map(|map| {
            let mut rows: Vec<serde_json::Value> = map
                .iter()
                .map(|(name, network)| {
                    serde_json::json!({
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
    serde_json::json!({
        "id": text(&["Id"]).unwrap_or_default(),
        "name": text(&["Name"]).unwrap_or_default().trim_start_matches('/').to_owned(),
        "image": text(&["Config", "Image"]).unwrap_or_default(),
        "created": text(&["Created"]).unwrap_or_default(),
        "platform": text(&["Platform"]).unwrap_or_default(),
        "command": command,
        "status": text(&["State", "Status"]).unwrap_or_default(),
        "running": item.get("State").and_then(|state| state.get("Running")).and_then(|v| v.as_bool()).unwrap_or(false),
        "startedAt": text(&["State", "StartedAt"]).unwrap_or_default(),
        "finishedAt": text(&["State", "FinishedAt"]).unwrap_or_default(),
        "exitCode": item.get("State").and_then(|state| state.get("ExitCode")).and_then(|v| v.as_i64()).unwrap_or(0),
        "restartCount": item.get("RestartCount").and_then(|v| v.as_i64()).unwrap_or(0),
        "restartPolicy": text(&["HostConfig", "RestartPolicy", "Name"]).unwrap_or_default(),
        "ports": ports,
        "mounts": mounts,
        "networks": networks,
    })
}

#[tauri::command]
pub async fn inspect_docker_container(container_id: String) -> Result<serde_json::Value, String> {
    validate_docker_id(&container_id)?;
    let args = ["inspect", "--", &container_id].map(String::from);
    let (out, _) = capture("docker", &args, Duration::from_secs(12), None).await?;
    let parsed: serde_json::Value =
        serde_json::from_str(&out).map_err(|error| format!("解析 Docker 容器详情失败：{error}"))?;
    Ok(summarize_docker_inspect(&parsed))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebsiteResult {
    status_code: u16,
    duration_ms: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CertificateResult {
    website: WebsiteResult,
    subject: String,
    issuer: String,
    starts_at: String,
    expires_at: String,
}

async fn request_metadata(
    url: &str,
    inspect_certificate: bool,
    allow_private: bool,
) -> Result<(WebsiteResult, String), String> {
    let target = Url::parse(url).map_err(|_| "请输入完整的 HTTP 或 HTTPS 地址".to_owned())?;
    if target.host_str().is_none()
        || !matches!(target.scheme(), "http" | "https")
        || (inspect_certificate && target.scheme() != "https")
        || !target.username().is_empty()
        || target.password().is_some()
    {
        return Err(if inspect_certificate {
            "请输入不含用户名和密码的 HTTPS 地址".into()
        } else {
            "请输入不含用户名和密码的 HTTP 或 HTTPS 地址".into()
        });
    }
    let destination = crate::http_tools::checked_destination(&target, allow_private).await?;
    let connect = format!("::{}", destination);
    let mut format = "%{http_code}\n%{time_total}\n";
    if inspect_certificate {
        format = "%{http_code}\n%{time_total}\n%{certs}";
    }
    let args = [
        "--disable",
        "--silent",
        "--show-error",
        "--head",
        "--globoff",
        "--noproxy",
        "*",
        "--connect-to",
        &connect,
        "--proto",
        "=http,https",
        "--max-time",
        "10",
        "--output",
        if cfg!(windows) { "NUL" } else { "/dev/null" },
        "--write-out",
        format,
        "--",
        target.as_str(),
    ]
    .map(String::from);
    let (out, _) = capture("curl", &args, Duration::from_secs(12), None).await?;
    let mut parts = out.splitn(3, '\n');
    let status_code = parts
        .next()
        .and_then(|status| status.trim().parse().ok())
        .filter(|code| (100..=599).contains(code))
        .ok_or_else(|| "未能读取 HTTP 状态码".to_owned())?;
    let duration_ms = parts
        .next()
        .and_then(|seconds| seconds.trim().parse::<f64>().ok())
        .map(|seconds| (seconds * 1000.0).round() as u64)
        .unwrap_or_default();
    Ok((
        WebsiteResult {
            status_code,
            duration_ms,
        },
        parts.next().unwrap_or_default().to_owned(),
    ))
}

#[tauri::command]
pub async fn check_website(
    url: String,
    allow_private: Option<bool>,
) -> Result<WebsiteResult, String> {
    request_metadata(&url, false, allow_private.unwrap_or(false))
        .await
        .map(|(website, _)| website)
}

#[tauri::command]
pub async fn inspect_certificate(url: String) -> Result<CertificateResult, String> {
    let (website, certificate) = request_metadata(&url, true, false).await?;
    let field = |key: &str| {
        certificate
            .lines()
            .find_map(|line| {
                let (name, value) = line.split_once(':')?;
                name.trim().eq_ignore_ascii_case(key).then_some(value)
            })
            .map(str::trim)
            .unwrap_or_default()
            .to_owned()
    };
    let subject = field("Subject");
    let expires_at = field("Expire date");
    if subject.is_empty() || expires_at.is_empty() {
        return Err("系统 curl 未返回证书详情。请使用支持 %{certs} 的 curl。".into());
    }
    Ok(CertificateResult {
        website,
        subject,
        issuer: field("Issuer"),
        starts_at: field("Start date"),
        expires_at,
    })
}

#[derive(Default)]
pub struct TunnelManager(Mutex<TunnelState>);

#[derive(Default)]
struct TunnelState {
    tunnels: HashMap<u16, (Tunnel, Child)>,
    starting: HashSet<u16>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tunnel {
    local_port: u16,
    ssh_host: String,
    target_host: String,
    target_port: u16,
}

fn active_tunnels(entries: &mut HashMap<u16, (Tunnel, Child)>) {
    entries.retain(|_, (_, child)| matches!(child.try_wait(), Ok(None)));
}

fn available_listen_address(local_port: u16) -> Result<SocketAddrV4, String> {
    let listen = SocketAddrV4::new(Ipv4Addr::LOCALHOST, local_port);
    let _probe =
        TcpListener::bind(listen).map_err(|_| format!("本地端口 {local_port} 已被其他程序占用"))?;
    Ok(listen)
}

#[tauri::command]
pub async fn list_ssh_tunnels(manager: State<'_, TunnelManager>) -> Result<Vec<Tunnel>, String> {
    let mut state = manager.0.lock().await;
    active_tunnels(&mut state.tunnels);
    let mut tunnels: Vec<_> = state
        .tunnels
        .values()
        .map(|(tunnel, _)| tunnel.clone())
        .collect();
    tunnels.sort_by_key(|tunnel| tunnel.local_port);
    Ok(tunnels)
}

#[tauri::command]
pub async fn stop_ssh_tunnel(
    manager: State<'_, TunnelManager>,
    local_port: u16,
) -> Result<(), String> {
    let entry = manager.0.lock().await.tunnels.remove(&local_port);
    if let Some((_, mut child)) = entry {
        if !matches!(child.try_wait(), Ok(Some(_))) {
            child
                .kill()
                .await
                .map_err(|error| format!("停止 SSH 转发失败：{error}"))?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn start_ssh_tunnel(
    manager: State<'_, TunnelManager>,
    endpoint: SshEndpoint,
    local_port: u16,
    target_host: String,
    target_port: u16,
) -> Result<Tunnel, String> {
    endpoint.validate()?;
    validate_host(&target_host)?;
    if local_port == 0 || target_port == 0 {
        return Err("请输入有效的本地端口和目标端口".into());
    }
    {
        let mut state = manager.0.lock().await;
        active_tunnels(&mut state.tunnels);
        if state.tunnels.contains_key(&local_port) {
            return Err(format!(
                "本地端口 {local_port} 已在转发中，请先停止或更换端口"
            ));
        }
        if !state.starting.insert(local_port) {
            return Err(format!("本地端口 {local_port} 正在启动转发，请稍候"));
        }
    }
    let result = spawn_tunnel(&endpoint, local_port, &target_host, target_port).await;
    let mut state = manager.0.lock().await;
    state.starting.remove(&local_port);
    match result {
        Ok((tunnel, child)) => {
            state.tunnels.insert(local_port, (tunnel.clone(), child));
            Ok(tunnel)
        }
        Err(error) => Err(error),
    }
}

async fn spawn_tunnel(
    endpoint: &SshEndpoint,
    local_port: u16,
    target_host: &str,
    target_port: u16,
) -> Result<(Tunnel, Child), String> {
    let listen = available_listen_address(local_port)?;
    let forwarding = format!(
        "127.0.0.1:{local_port}:{}:{target_port}",
        sftp_host(target_host)
    );
    let mut command =
        sessions::background(endpoint, sessions::Purpose::Forward(forwarding)).await?;
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let mut child = command
        .spawn()
        .map_err(|error| format!("无法运行 ssh：{error}"))?;
    let stderr = child.stderr.take().expect("process has a stderr pipe");
    let stderr = tokio::spawn(read_output(stderr));
    let result = timeout(Duration::from_secs(endpoint.options.timeout + 2), async {
        loop {
            if child
                .try_wait()
                .map_err(|error| error.to_string())?
                .is_some()
            {
                return Err("SSH 转发启动失败".to_owned());
            }
            if tokio::net::TcpStream::connect(listen).await.is_ok() {
                return Ok(());
            }
            sleep(Duration::from_millis(150)).await;
        }
    })
    .await;
    match result {
        Ok(Ok(())) => {}
        Ok(Err(error)) => {
            let detail = timeout(Duration::from_secs(1), stderr)
                .await
                .ok()
                .and_then(Result::ok)
                .and_then(Result::ok)
                .map(|bytes| {
                    String::from_utf8_lossy(&bytes)
                        .chars()
                        .take(600)
                        .collect::<String>()
                })
                .unwrap_or_default();
            return Err(if detail.trim().is_empty() {
                error
            } else {
                format!("{error}：{}", detail.trim())
            });
        }
        Err(_) => return Err("SSH 转发启动超时。请检查主机地址、已知主机和 SSH 密钥。".into()),
    }
    let tunnel = Tunnel {
        local_port,
        ssh_host: endpoint.host.clone(),
        target_host: target_host.to_owned(),
        target_port,
    };
    Ok((tunnel, child))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[tokio::test]
    async fn agent_diagnostics_accept_only_fixed_commands() {
        assert!(agent_diagnostic("time; echo extra".into()).await.is_err());
        let time = agent_diagnostic("time".into()).await.unwrap();
        assert!(chrono::DateTime::parse_from_rfc3339(&time).is_ok());
    }

    #[test]
    fn rejects_option_like_hosts_and_multiline_sftp_paths() {
        for host in [
            "-oProxyCommand",
            "host name",
            "host\nother",
            "user@example.com",
        ] {
            assert!(validate_host(host).is_err());
        }
        for host in ["example.com", "localhost", "10.0.0.1", "::1"] {
            assert!(validate_host(host).is_ok());
        }
        assert!(validate_remote_directory("deploy").is_err());
        assert!(sftp_path("/site/*.txt").is_err());
        assert!(sftp_path("/site/file\nget /other").is_err());
        assert_eq!(sftp_path("/site/my file").unwrap(), "\"/site/my file\"");
    }

    #[test]
    fn validates_docker_container_actions() {
        let id = "a1b2c3d4e5f6";
        assert!(validate_docker_id(id).is_ok());
        assert!(validate_docker_id("short").is_err());
        assert!(validate_docker_id("a1b2c3d4e5f6; rm -rf /").is_err());
        assert_eq!(
            docker_action_args(id, "START").unwrap(),
            vec!["start", "--", id]
        );
        assert_eq!(
            docker_action_args(id, "stop").unwrap(),
            vec!["stop", "--time", "10", "--", id]
        );
        assert_eq!(
            docker_action_args(id, "restart").unwrap(),
            vec!["restart", "--time", "10", "--", id]
        );
        assert_eq!(
            docker_action_args(id, "remove").unwrap(),
            vec!["rm", "--", id]
        );
        assert!(docker_action_args(id, "exec").is_err());
        assert_eq!(normalize_log_tail(None), 200);
        assert_eq!(normalize_log_tail(Some(5)), 10);
        assert_eq!(normalize_log_tail(Some(9999)), 2000);
    }

    #[test]
    fn summarizes_docker_inspect_without_environment() {
        let sample = serde_json::json!([{
            "Id": "a1b2c3d4e5f6a1b2c3d4e5f6",
            "Name": "/web",
            "Created": "2026-12-19T10:00:00Z",
            "Platform": "linux",
            "RestartCount": 2,
            "State": {
                "Status": "running",
                "Running": true,
                "StartedAt": "2026-12-19T10:00:01Z",
                "FinishedAt": "0001-01-01T00:00:00Z",
                "ExitCode": 0
            },
            "Config": {
                "Image": "nginx:latest",
                "Cmd": ["nginx", "-g", "daemon off;"],
                "Env": ["SECRET_TOKEN=should-not-leak"]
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
        }]);
        let summary = summarize_docker_inspect(&sample);
        assert_eq!(summary["id"], "a1b2c3d4e5f6a1b2c3d4e5f6");
        assert_eq!(summary["name"], "web");
        assert_eq!(summary["image"], "nginx:latest");
        assert_eq!(summary["status"], "running");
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
        assert!(!summary.to_string().contains("SECRET_TOKEN"));
    }

    #[test]
    fn refuses_occupied_forward_port() {
        let occupied = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        assert!(available_listen_address(occupied.local_addr().unwrap().port()).is_err());
        assert_eq!(
            *available_listen_address(0).unwrap().ip(),
            Ipv4Addr::LOCALHOST
        );
    }
}
