use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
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

const MAX_OUTPUT: usize = 128 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshEndpoint {
    host: String,
    port: u16,
    username: String,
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

    fn ssh_args(&self) -> Vec<String> {
        vec![
            "-p".into(),
            self.port.to_string(),
            "-l".into(),
            self.username.clone(),
        ]
    }

    fn sftp_args(&self) -> Vec<String> {
        vec![
            "-P".into(),
            self.port.to_string(),
            "-o".into(),
            format!("User={}", self.username),
        ]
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
    endpoint.validate()?;
    let (program, mut args) = match mode {
        RemoteMode::Terminal => {
            let mut args = endpoint.ssh_args();
            args.extend(["--".into(), endpoint.host]);
            ("ssh", args)
        }
        RemoteMode::Files => {
            let mut args = endpoint.sftp_args();
            let mut destination = sftp_host(&endpoint.host);
            if let Some(directory) = remote_directory {
                validate_remote_directory(&directory)?;
                destination.push(':');
                destination.push_str(&directory);
                if !directory.ends_with('/') {
                    destination.push('/');
                }
            }
            args.extend(["--".into(), destination]);
            ("sftp", args)
        }
    };

    args.insert(0, "ConnectTimeout=8".into());
    args.insert(0, "-o".into());
    launch_terminal(program, &args)
}

#[cfg(windows)]
fn launch_terminal(program: &str, args: &[String]) -> Result<(), String> {
    use std::os::windows::process::CommandExt;

    let child = std::process::Command::new(program)
        .args(args)
        .creation_flags(0x0000_0010) // CREATE_NEW_CONSOLE
        .spawn()
        .map_err(|error| format!("无法打开系统 {program}：{error}"))?;
    // The user owns the interactive console once it has opened.
    drop(child);
    Ok(())
}

#[cfg(all(unix, not(target_os = "macos")))]
fn launch_terminal(program: &str, args: &[String]) -> Result<(), String> {
    std::process::Command::new("x-terminal-emulator")
        .arg("-e")
        .arg(program)
        .args(args)
        .spawn()
        .map_err(|error| format!("无法打开系统终端：{error}"))?;
    Ok(())
}

#[cfg(not(any(windows, all(unix, not(target_os = "macos")))))]
fn launch_terminal(_program: &str, _args: &[String]) -> Result<(), String> {
    Err("当前平台的系统终端启动尚未接入".into())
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
    let mut args = endpoint.sftp_args();
    args.extend([
        "-o".into(),
        "BatchMode=yes".into(),
        "-o".into(),
        "StrictHostKeyChecking=yes".into(),
        "-o".into(),
        "ConnectTimeout=8".into(),
        "-b".into(),
        "-".into(),
        "--".into(),
        sftp_host(&endpoint.host),
    ]);
    if let Err(error) = capture("sftp", &args, Duration::from_secs(90), Some(batch)).await {
        let cleanup = format!("-rm {}\n", sftp_path(&staged)?);
        let _ = capture("sftp", &args, Duration::from_secs(10), Some(cleanup)).await;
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
    command
        .args(args)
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
    ports: String,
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
pub async fn read_docker_logs(container_id: String) -> Result<String, String> {
    if !(12..=64).contains(&container_id.len())
        || !container_id.bytes().all(|byte| byte.is_ascii_hexdigit())
    {
        return Err("Docker 容器 ID 无效".into());
    }
    let args = ["logs", "--tail", "200", "--timestamps", "--", &container_id].map(String::from);
    let (stdout, stderr) = capture("docker", &args, Duration::from_secs(12), None).await?;
    Ok([stdout, stderr].concat())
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
pub struct TunnelManager(Mutex<HashMap<u16, (Tunnel, Child)>>);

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
        TcpListener::bind(listen).map_err(|_| format!("本地端口 {local_port} 已被占用"))?;
    Ok(listen)
}

#[tauri::command]
pub async fn list_ssh_tunnels(manager: State<'_, TunnelManager>) -> Result<Vec<Tunnel>, String> {
    let mut entries = manager.0.lock().await;
    active_tunnels(&mut entries);
    let mut tunnels: Vec<_> = entries.values().map(|(tunnel, _)| tunnel.clone()).collect();
    tunnels.sort_by_key(|tunnel| tunnel.local_port);
    Ok(tunnels)
}

#[tauri::command]
pub async fn stop_ssh_tunnel(
    manager: State<'_, TunnelManager>,
    local_port: u16,
) -> Result<(), String> {
    if let Some((_, mut child)) = manager.0.lock().await.remove(&local_port) {
        child
            .kill()
            .await
            .map_err(|error| format!("停止 SSH 转发失败：{error}"))?;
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
    let mut entries = manager.0.lock().await;
    active_tunnels(&mut entries);
    if entries.contains_key(&local_port) {
        return Err(format!("本地端口 {local_port} 已被占用"));
    }
    let listen = available_listen_address(local_port)?;
    let forwarding = format!(
        "127.0.0.1:{local_port}:{}:{target_port}",
        sftp_host(&target_host)
    );
    let mut command = Command::new("ssh");
    command
        .args(endpoint.ssh_args())
        .args([
            "-N",
            "-T",
            "-F",
            "none",
            "-o",
            "ExitOnForwardFailure=yes",
            "-o",
            "ConnectTimeout=5",
            "-o",
            "StrictHostKeyChecking=yes",
            "-o",
            "BatchMode=yes",
            "-L",
            &forwarding,
            "--",
            &endpoint.host,
        ])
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
    let result = timeout(Duration::from_secs(7), async {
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
        ssh_host: endpoint.host,
        target_host,
        target_port,
    };
    entries.insert(local_port, (tunnel.clone(), child));
    Ok(tunnel)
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
    fn refuses_occupied_forward_port() {
        let occupied = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        assert!(available_listen_address(occupied.local_addr().unwrap().port()).is_err());
        assert_eq!(
            *available_listen_address(0).unwrap().ip(),
            Ipv4Addr::LOCALHOST
        );
    }
}
