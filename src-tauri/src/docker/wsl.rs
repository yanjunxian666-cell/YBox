use super::*;

#[cfg(windows)]
pub(super) fn wsl_program() -> std::path::PathBuf {
    std::env::var_os("SystemRoot")
        .map(|root| PathBuf::from(root).join("System32").join("wsl.exe"))
        .filter(|path| path.is_file())
        .unwrap_or_else(|| PathBuf::from("wsl.exe"))
}

#[cfg(not(windows))]
pub(super) fn wsl_program() -> std::path::PathBuf {
    PathBuf::from("wsl")
}

pub(super) fn wsl_command() -> Command {
    let mut command = Command::new(wsl_program());
    command.env("WSL_UTF8", "1");
    command
}

pub(super) fn validate_distro_name(raw: &str) -> Result<String, String> {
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

pub(super) fn is_docker_desktop_distro(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    lower.starts_with("docker-desktop")
}

pub(super) fn decode_wsl_list(bytes: &[u8]) -> Vec<String> {
    let text = if bytes.iter().take(64).any(|byte| *byte == 0) {
        let units: Vec<u16> = bytes
            .as_chunks::<2>()
            .0
            .iter()
            .map(|chunk| u16::from_le_bytes(*chunk))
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

pub(super) fn tail_chars(value: &str, max: usize) -> String {
    let chars: Vec<char> = value.chars().collect();
    if chars.len() <= max {
        value.to_owned()
    } else {
        chars[chars.len() - max..].iter().collect()
    }
}

pub(super) struct WslScriptOutput {
    success: bool,
    stdout: String,
    stderr: String,
}

pub(super) fn summarize_wsl_error(output: &WslScriptOutput) -> String {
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

pub(super) fn decode_wsl_bytes(bytes: &[u8]) -> String {
    let text = if bytes.iter().take(64).any(|byte| *byte == 0) {
        let units: Vec<u16> = bytes
            .as_chunks::<2>()
            .0
            .iter()
            .map(|chunk| u16::from_le_bytes(*chunk))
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

pub(super) async fn run_wsl_script(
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

pub(super) async fn list_wsl_distros_all() -> Result<Vec<String>, String> {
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

pub(super) fn wsl_prepare_script(force_restart: bool) -> String {
    let script = r#"set -e
if [ ! -x /usr/bin/dockerd ] || [ ! -x /usr/bin/docker ]; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq docker.io
fi
if ! /usr/bin/docker compose version >/dev/null 2>&1; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq docker-compose-v2 || true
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

pub(super) const WSL_STOP_SCRIPT: &str = r#"if systemctl is-system-running 2>/dev/null | grep -Eq 'running|degraded'; then
  systemctl stop docker.service docker.socket >/dev/null 2>&1 || true
fi
pkill -x dockerd 2>/dev/null || true
echo YBOX_WSL_DOCKER_STOPPED
"#;

pub(super) async fn ensure_wsl_docker_engine(
    distro: &str,
    force_restart: bool,
) -> Result<(), String> {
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

pub(super) async fn wsl_connection(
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

pub(super) async fn wsl_status_for(
    preferred: Option<&str>,
    stopped_manually: bool,
) -> WslDockerStatus {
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
    super::clear_docker_connection(&state).await;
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
