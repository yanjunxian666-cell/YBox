use super::{
    proxy, sftp_host, sftp_path, validate_host, validate_remote_directory, RemoteMode, SshEndpoint,
};
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, net::IpAddr, path::Path, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::Command,
    time::timeout,
};
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Forward {
    kind: String,
    bind: String,
    port: u16,
    target: String,
    target_port: u16,
}
#[derive(Deserialize)]
struct Variable {
    name: String,
    value: String,
}

#[derive(Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Options {
    pub(super) protocol: String,
    auth: String,
    identity: String,
    credential: String,
    forwards: Vec<Forward>,
    variables: Vec<Variable>,
    pub(super) proxy: String,
    pub(super) proxy_host: String,
    pub(super) proxy_port: u16,
    pub(super) proxy_user: String,
    pub(super) proxy_timeout: u64,
    sftp: bool,
    lrzsz: bool,
    trzsz: bool,
    sudo: bool,
    x11: bool,
    enhanced: bool,
    pure: bool,
    log: bool,
    display: String,
    sftp_command: String,
    heartbeat: u16,
    pub(super) timeout: u64,
    encoding: String,
    term: String,
    directory: String,
    expires: String,
    baud: u32,
    bits: u8,
    parity: String,
    stop: u8,
}
impl Default for Options {
    fn default() -> Self {
        Self {
            protocol: "ssh".into(),
            auth: "auto".into(),
            identity: String::new(),
            credential: String::new(),
            forwards: vec![],
            variables: vec![],
            proxy: "off".into(),
            proxy_host: String::new(),
            proxy_port: 7890,
            proxy_user: String::new(),
            proxy_timeout: 5,
            sftp: true,
            lrzsz: false,
            trzsz: false,
            sudo: false,
            x11: false,
            enhanced: false,
            pure: false,
            log: false,
            display: "localhost:0.0".into(),
            sftp_command: String::new(),
            heartbeat: 0,
            timeout: 15,
            encoding: "UTF-8".into(),
            term: "xterm-256color".into(),
            directory: String::new(),
            expires: String::new(),
            baud: 115200,
            bits: 8,
            parity: "n".into(),
            stop: 1,
        }
    }
}

fn safe_token(s: &str, extra: &[u8]) -> bool {
    !s.is_empty()
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || extra.contains(&b))
}

impl SshEndpoint {
    fn check_profile(&self, connecting: bool) -> Result<(), String> {
        let o = &self.options;
        match o.protocol.as_str() {
            "serial" => {
                let port = self
                    .host
                    .strip_prefix("COM")
                    .and_then(|v| v.parse::<u16>().ok());
                if port.unwrap_or(0) == 0
                    || !(1..=4000000).contains(&o.baud)
                    || !(5..=8).contains(&o.bits)
                    || !(1..=2).contains(&o.stop)
                    || !matches!(o.parity.as_str(), "n" | "o" | "e" | "m" | "s")
                {
                    return Err("请检查 COM 端口、波特率和串口参数".into());
                }
                return Ok(());
            }
            "telnet" | "rdp" => {
                validate_host(&self.host)?;
                return if self.port == 0 {
                    Err("端口必须大于 0".into())
                } else {
                    Ok(())
                };
            }
            "ssh" | "tunnel" => self.validate()?,
            _ => return Err("未知连接类型".into()),
        }
        if !(1..=120).contains(&o.timeout) {
            return Err("连接超时应为 1–120 秒".into());
        }
        if !o.expires.is_empty() {
            let date = chrono::NaiveDate::parse_from_str(&o.expires, "%Y-%m-%d")
                .map_err(|_| "到期时间无效")?;
            if connecting && date < chrono::Local::now().date_naive() {
                return Err("连接已到期，请编辑到期时间".into());
            }
        }
        match o.auth.as_str() {
            "key" => {
                if !Path::new(&o.identity).is_absolute()
                    || !Path::new(&o.identity).is_file()
                    || o.identity.contains(['\r', '\n', '"', '%'])
                {
                    return Err("请选择有效的私钥文件".into());
                }
            }
            "auto" | "agent" | "none" | "password" => {}
            _ => return Err("未知认证方式".into()),
        }
        if o.proxy != "off" {
            validate_host(&o.proxy_host)?;
            if !matches!(o.proxy.as_str(), "http" | "socks5")
                || o.proxy_port == 0
                || !(1..=120).contains(&o.proxy_timeout)
                || o.proxy_user.len() > 255
                || o.proxy_user.contains(':')
            {
                return Err("请检查代理方式、端口、超时和用户名".into());
            }
        }
        if !o.directory.is_empty() {
            validate_remote_directory(&o.directory)?;
            sftp_path(&o.directory)?;
        }
        if !o.sftp_command.is_empty()
            && (!o.sftp_command.starts_with('/') || !safe_token(&o.sftp_command, b"/_-.+"))
        {
            return Err("SFTP 命令应为远端程序绝对路径，不含参数".into());
        }
        if !safe_token(&o.term, b"-_.+")
            || !matches!(o.encoding.as_str(), "UTF-8" | "GBK" | "Big5")
            || o.x11 && !safe_token(&o.display, b".:-[]_")
        {
            return Err("终端类型、编码或 X11 Display 无效".into());
        }
        let mut names = HashSet::new();
        for var in &o.variables {
            if !safe_token(&var.name, b"_")
                || var.name.as_bytes()[0].is_ascii_digit()
                || !names.insert(&var.name)
                || var.value.chars().any(char::is_control)
                || var.value.contains(['"', '\\'])
            {
                return Err("环境变量名无效、重复，或值包含控制字符、双引号、反斜杠".into());
            }
        }
        if o.protocol == "tunnel" && o.forwards.is_empty() {
            return Err("请在隧道页添加转发规则".into());
        }
        let mut ports = HashSet::new();
        for f in &o.forwards {
            let ip = f.bind.parse::<IpAddr>().map_err(|_| "绑定 IP 无效")?;
            if !matches!(f.kind.as_str(), "local" | "remote" | "dynamic")
                || f.port == 0
                || !ports.insert((f.kind == "remote", ip, f.port))
            {
                return Err("请检查隧道类型、绑定端口或重复规则".into());
            }
            if f.kind != "dynamic" {
                validate_host(&f.target)?;
                if f.target_port == 0 {
                    return Err("请填写隧道目标端口".into());
                }
            }
        }
        Ok(())
    }
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Secrets {
    password: Option<String>,
    proxy_password: Option<String>,
}
#[derive(Serialize, Deserialize, Default)]
struct Stored {
    login: String,
    password: String,
    proxy: String,
    proxy_password: String,
}
fn entry(id: &str) -> Result<keyring::Entry, String> {
    Uuid::parse_str(id).map_err(|_| "无效的凭据编号")?;
    keyring::Entry::new("com.ybox.ops.ssh", id).map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn forget_server_secret(credential: String) -> Result<(), String> {
    match entry(&credential)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("清理系统凭据失败：{e}")),
    }
}
fn resolve(server: &SshEndpoint, input: Secrets) -> Result<Stored, String> {
    let o = &server.options;
    if !matches!(o.protocol.as_str(), "ssh" | "tunnel") {
        return Ok(Stored::default());
    }
    let login = format!(
        "{:?}",
        (
            &server.host,
            server.port,
            &server.username,
            &o.auth,
            &o.identity
        )
    );
    let proxy = format!(
        "{:?}",
        (&o.proxy_host, o.proxy_port, &o.proxy_user, &o.proxy)
    );
    let need_login = matches!(o.auth.as_str(), "password" | "key");
    let need_proxy = o.proxy != "off";
    let old: Stored = if o.credential.is_empty()
        || ((!need_login || input.password.is_some())
            && (!need_proxy || input.proxy_password.is_some()))
    {
        Stored::default()
    } else {
        serde_json::from_str(
            &entry(&o.credential)?
                .get_password()
                .map_err(|_| "无法读取系统凭据，请重新输入密码或清除原密码")?,
        )
        .map_err(|_| "凭据格式错误")?
    };
    let resolve_one =
        |needed: bool, new: Option<String>, old: String, same: bool| -> Result<String, String> {
            if !needed {
                return Ok(String::new());
            }
            if new.is_none() && !old.is_empty() && !same {
                return Err("登录或代理信息已更改，请重新输入对应密码或清除已保存密码".into());
            }
            let v = new.unwrap_or(old);
            if v.contains(['\r', '\n', '\0']) {
                return Err("密码不可包含换行或空字符".into());
            }
            Ok(v)
        };
    let password = resolve_one(need_login, input.password, old.password, old.login == login)?;
    let proxy_password = resolve_one(
        need_proxy,
        input.proxy_password,
        old.proxy_password,
        old.proxy == proxy,
    )?;
    if proxy_password.len() > 255 || (!proxy_password.is_empty() && o.proxy_user.is_empty()) {
        return Err("请检查代理账号和密码长度".into());
    }
    Ok(Stored {
        login,
        password,
        proxy,
        proxy_password,
    })
}

#[tauri::command]
pub async fn prepare_server(
    endpoint: SshEndpoint,
    secrets: Secrets,
    test: bool,
) -> Result<String, String> {
    endpoint.check_profile(test)?;
    let saved = resolve(&endpoint, secrets)?;
    if test {
        return probe(&endpoint, &saved).await;
    }
    if saved.password.is_empty() && saved.proxy_password.is_empty() {
        return Ok(String::new());
    }
    let id = Uuid::new_v4().to_string();
    entry(&id)?
        .set_password(&serde_json::to_string(&saved).map_err(|e| e.to_string())?)
        .map_err(|e| format!("写入系统凭据失败：{e}"))?;
    Ok(id)
}

// OpenSSH invokes the same executable as SSH_ASKPASS before Tauri starts.
// Only a short-lived random capability is inherited, never the password.
const ASK: &str = "YBOX_SSH_PROMPT";
pub(crate) fn handle_askpass() {
    let Ok(ticket) = std::env::var(ASK) else {
        return;
    };
    let prompt = std::env::args().nth(1).unwrap_or_default();
    if prompt.contains("Are you sure you want to continue connecting") {
        #[cfg(windows)]
        {
            #[link(name = "user32")]
            unsafe extern "system" {
                fn MessageBoxW(hwnd: usize, text: *const u16, title: *const u16, flags: u32)
                    -> i32;
            }
            let msg: Vec<u16> = prompt.encode_utf16().chain([0]).collect();
            let title: Vec<u16> = "YBox · 请核对 SSH 主机指纹"
                .encode_utf16()
                .chain([0])
                .collect();
            // SAFETY: Both UTF-16 strings are nul-terminated and live until the modal call returns.
            if unsafe { MessageBoxW(0, msg.as_ptr(), title.as_ptr(), 0x134) } == 6 {
                println!("yes");
                std::process::exit(0)
            }
        }
        std::process::exit(1)
    }
    // Never answer unrelated challenges with the saved login secret.
    let lower = prompt.to_ascii_lowercase();
    if !lower.contains("password:") && !lower.contains("passphrase for key") {
        std::process::exit(1);
    }
    let result = (|| -> std::io::Result<()> {
        use std::io::{Read, Write};
        let (port, nonce) = ticket
            .split_once(':')
            .ok_or(std::io::ErrorKind::InvalidInput)?;
        let mut s = std::net::TcpStream::connect((
            std::net::Ipv4Addr::LOCALHOST,
            port.parse().map_err(|_| std::io::ErrorKind::InvalidInput)?,
        ))?;
        s.set_read_timeout(Some(Duration::from_secs(5)))?;
        s.write_all(nonce.as_bytes())?;
        let mut pass = String::new();
        s.read_to_string(&mut pass)?;
        if pass.is_empty() {
            return Err(std::io::ErrorKind::PermissionDenied.into());
        }
        writeln!(std::io::stdout(), "{pass}")
    })();
    std::process::exit(i32::from(result.is_err()))
}
async fn askpass(cmd: &mut Command, pass: &str) -> Result<(), String> {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let nonce = Uuid::new_v4().to_string();
    cmd.env(ASK, format!("{port}:{nonce}"))
        .env("SSH_ASKPASS_REQUIRE", "force")
        .env(
            "SSH_ASKPASS",
            std::env::current_exe().map_err(|e| e.to_string())?,
        );
    let password = pass.to_owned();
    tokio::spawn(async move {
        let _ = timeout(Duration::from_secs(180), async {
            while let Ok((mut client, _)) = listener.accept().await {
                let mut buf = [0; 36];
                if matches!(
                    timeout(Duration::from_secs(2), client.read_exact(&mut buf)).await,
                    Ok(Ok(_))
                ) && buf == nonce.as_bytes()
                {
                    let _ = client.write_all(password.as_bytes()).await;
                    break;
                }
            }
        })
        .await;
    });
    Ok(())
}

fn option(cmd: &mut Command, value: impl AsRef<std::ffi::OsStr>) {
    cmd.arg("-o").arg(value);
}
fn forward_args(cmd: &mut Command, rules: &[Forward]) {
    if !rules.is_empty() {
        option(cmd, "ExitOnForwardFailure=yes")
    }
    for f in rules {
        let bind = format!("{}:{}", sftp_host(&f.bind), f.port);
        if f.kind == "dynamic" {
            cmd.arg("-D").arg(bind);
        } else {
            cmd.arg(if f.kind == "local" { "-L" } else { "-R" })
                .arg(format!("{bind}:{}:{}", sftp_host(&f.target), f.target_port));
        }
    }
}
pub(super) enum Purpose {
    Terminal,
    Files(Option<String>),
    Probe,
    Upload,
    Forward(String),
    DbForward(String),
}

pub(super) async fn background(server: &SshEndpoint, purpose: Purpose) -> Result<Command, String> {
    server.check_profile(true)?;
    if server.options.protocol != "ssh" {
        return Err("请选择 SSH 连接".into());
    }
    ssh_command(server, &resolve(server, Secrets::default())?, purpose).await
}

async fn ssh_command(
    server: &SshEndpoint,
    stored: &Stored,
    purpose: Purpose,
) -> Result<Command, String> {
    let o = &server.options;
    let files = matches!(purpose, Purpose::Files(_) | Purpose::Upload);
    let test = matches!(purpose, Purpose::Probe);
    let batch = matches!(
        purpose,
        Purpose::Probe | Purpose::Upload | Purpose::Forward(_) | Purpose::DbForward(_)
    );
    let terminal = matches!(purpose, Purpose::Terminal) && o.protocol == "ssh";
    let wrapper = terminal && !o.pure && (o.trzsz || o.lrzsz);
    let mut cmd = Command::new(if wrapper {
        "trzsz"
    } else if files {
        "sftp"
    } else {
        "ssh"
    });
    if wrapper {
        if o.lrzsz {
            cmd.arg("-z");
        }
        cmd.arg("ssh");
    }
    if o.auth != "auto"
        || o.proxy != "off"
        || matches!(purpose, Purpose::Forward(_) | Purpose::DbForward(_))
    {
        cmd.args(["-F", "none"]);
    }
    let mut host = server.host.clone();
    let mut port = server.port;
    if o.proxy != "off" {
        port = proxy::relay(server, &stored.proxy_password).await?;
        let alias = if server.port == 22 {
            host.clone()
        } else {
            format!("[{host}]:{}", server.port)
        };
        option(&mut cmd, format!("HostKeyAlias={alias}"));
        host = "127.0.0.1".into();
    }
    cmd.arg(if files { "-P" } else { "-p" })
        .arg(port.to_string());
    option(&mut cmd, format!("User={}", server.username));
    option(&mut cmd, format!("ConnectTimeout={}", o.timeout));
    // 本地端口转发默认启用保活，服务器断开后可及时发现并清理失效隧道。
    let heartbeat = if matches!(purpose, Purpose::Forward(_) | Purpose::DbForward(_)) {
        o.heartbeat.max(15)
    } else {
        o.heartbeat
    };
    option(&mut cmd, format!("ServerAliveInterval={heartbeat}"));
    option(&mut cmd, "NumberOfPasswordPrompts=1");
    option(
        &mut cmd,
        if test || matches!(purpose, Purpose::DbForward(_)) {
            // 首次测试连接时自动记录新主机指纹；已记录指纹发生变化时仍会拒绝。
            "StrictHostKeyChecking=accept-new"
        } else if batch {
            "StrictHostKeyChecking=yes"
        } else {
            "StrictHostKeyChecking=ask"
        },
    );
    match o.auth.as_str() {
        "password" => option(&mut cmd, "PreferredAuthentications=password"),
        "key" => {
            option(&mut cmd, "PreferredAuthentications=publickey");
            option(&mut cmd, "IdentitiesOnly=yes");
            cmd.arg("-i").arg(&o.identity);
        }
        "agent" => {
            option(&mut cmd, "PreferredAuthentications=publickey");
            option(&mut cmd, "IdentityFile=none");
        }
        "none" => option(&mut cmd, "PreferredAuthentications=none"),
        _ => {}
    }
    if !stored.password.is_empty() {
        askpass(&mut cmd, &stored.password).await?;
    } else if batch {
        option(&mut cmd, "BatchMode=yes");
    }
    if test {
        cmd.args(["-v", "-N", "-T"]);
        option(&mut cmd, "ClearAllForwardings=yes");
    } else if let Purpose::Forward(ref forwarding) | Purpose::DbForward(ref forwarding) =
        purpose
    {
        cmd.args([
            "-N",
            "-T",
            "-o",
            "ExitOnForwardFailure=yes",
            "-L",
            forwarding,
        ]);
    } else if files {
        if !o.sftp || o.pure || o.protocol != "ssh" {
            return Err("此连接未启用 SFTP".into());
        }
        if o.sudo || !o.sftp_command.is_empty() {
            let path = if o.sftp_command.is_empty() {
                "/usr/lib/openssh/sftp-server"
            } else {
                &o.sftp_command
            };
            cmd.arg("-s").arg(if o.sudo {
                format!("sudo -n {path}")
            } else {
                path.to_owned()
            });
        }
        host = sftp_host(&host);
        let path = if let Purpose::Files(directory) = purpose {
            directory.unwrap_or_else(|| o.directory.clone())
        } else {
            if !stored.password.is_empty() {
                option(&mut cmd, "BatchMode=no");
            }
            cmd.args(["-b", "-"]);
            String::new()
        };
        if !path.is_empty() {
            validate_remote_directory(&path)?;
            sftp_path(&path)?;
            host = format!("{host}:{}/", path.trim_end_matches('/'));
        }
    } else {
        forward_args(&mut cmd, &o.forwards);
        if !terminal {
            cmd.args(["-N", "-T"]);
        } else {
            cmd.env("TERM", &o.term);
            if o.x11 {
                cmd.arg("-X").env("DISPLAY", &o.display);
            }
            if o.enhanced && !o.pure {
                cmd.args(["-C", "-t"]);
            }
            if o.log {
                let base = std::env::var_os("LOCALAPPDATA")
                    .map(std::path::PathBuf::from)
                    .ok_or("无法定位日志目录")?
                    .join("YBox")
                    .join("logs");
                std::fs::create_dir_all(&base).map_err(|e| e.to_string())?;
                cmd.arg("-v")
                    .arg("-E")
                    .arg(base.join(format!("ssh-{}.log", Uuid::new_v4())));
            }
            // OpenSSH keeps only the first SetEnv directive.
            let mut env = o
                .variables
                .iter()
                .map(|v| format!("{}=\"{}\"", v.name, v.value))
                .collect::<Vec<_>>();
            if !o.variables.iter().any(|v| v.name == "LANG") {
                let locale = match o.encoding.as_str() {
                    "GBK" => "zh_CN.GBK",
                    "Big5" => "zh_TW.Big5",
                    _ => "C.UTF-8",
                };
                env.push(format!("LANG={locale}"));
            }
            option(&mut cmd, format!("SetEnv={}", env.join(" ")));
        }
    }
    cmd.arg("--").arg(host);
    Ok(cmd)
}

async fn probe(server: &SshEndpoint, stored: &Stored) -> Result<String, String> {
    match server.options.protocol.as_str() {
        "serial" => {
            #[cfg(windows)]
            {
                use std::os::windows::fs::OpenOptionsExt;
                std::fs::OpenOptions::new()
                    .read(true)
                    .write(true)
                    .share_mode(0)
                    .open(format!(r"\\.\{}", server.host))
                    .map_err(|e| format!("串口不可用：{e}"))?;
                return Ok("串口可打开".into());
            }
            #[cfg(not(windows))]
            return Err("当前仅支持 Windows 串口".into());
        }
        "telnet" | "rdp" => {
            timeout(
                Duration::from_secs(5),
                tokio::net::TcpStream::connect((server.host.as_str(), server.port)),
            )
            .await
            .map_err(|_| "连接超时")?
            .map_err(|e| format!("连接失败：{e}"))?;
            return Ok("TCP 端口可达，未验证登录".into());
        }
        _ => {}
    }
    ensure_known_hosts_dir()?;
    let cmd = ssh_command(server, stored, Purpose::Probe).await?;
    probe_ssh(cmd, server.options.timeout).await
}
fn ensure_known_hosts_dir() -> Result<(), String> {
    #[cfg(windows)]
    let home = std::env::var_os("USERPROFILE");
    #[cfg(not(windows))]
    let home = std::env::var_os("HOME");
    let Some(home) = home else {
        return Ok(());
    };
    let dir = std::path::PathBuf::from(home).join(".ssh");
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建 SSH 配置目录失败：{e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
    }
    Ok(())
}
async fn probe_ssh(mut cmd: Command, seconds: u64) -> Result<String, String> {
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    let mut child = cmd
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("启动 OpenSSH 失败：{e}"))?;
    let mut lines = BufReader::new(child.stderr.take().unwrap()).lines();
    let result = timeout(Duration::from_secs(seconds + 2), async {
        let mut last = String::new();
        while let Some(line) = lines.next_line().await.map_err(|e| e.to_string())? {
            if line.starts_with("Authenticated to ") && line.contains(" using ") {
                return Ok("SSH 身份验证成功（未启动转发）".into());
            }
            if line.contains("Host key verification failed") {
                return Err(
                    "主机指纹校验失败：主机密钥已更改或无法记录，请核对 known_hosts 后重试。"
                        .into(),
                );
            }
            if !line.starts_with("debug") && !line.is_empty() {
                last = line;
            }
        }
        Err(format!(
            "SSH 未通过认证，请检查凭据和已知主机。{}",
            last.chars().take(240).collect::<String>()
        ))
    })
    .await;
    let _ = child.kill().await;
    result.map_err(|_| "SSH 测试超时")?
}

/// Build a background OpenSSH local-forward command for a database connection.
/// The password is handed to OpenSSH through the one-shot askpass channel, never as an argument.
pub(crate) async fn local_forward_command(
    host: &str,
    port: u16,
    username: &str,
    auth: &str,
    identity: &str,
    password: &str,
    timeout: u64,
    local_port: u16,
    target_host: &str,
    target_port: u16,
) -> Result<Command, String> {
    let endpoint: SshEndpoint = serde_json::from_value(serde_json::json!({
        "host": host,
        "port": port,
        "username": username,
        "protocol": "ssh",
        "auth": auth,
        "identity": identity,
        "timeout": timeout,
        "pure": true,
    }))
    .map_err(|error| error.to_string())?;
    endpoint.check_profile(true)?;
    let stored = Stored {
        password: password.to_string(),
        ..Default::default()
    };
    let forwarding = format!(
        "127.0.0.1:{local_port}:{}:{target_port}",
        sftp_host(target_host)
    );
    let mut command = ssh_command(&endpoint, &stored, Purpose::DbForward(forwarding)).await?;
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    Ok(command)
}

pub(super) async fn client(
    server: &SshEndpoint,
    mode: RemoteMode,
    directory: Option<String>,
) -> Result<Command, String> {
    server.check_profile(true)?;
    let o = &server.options;
    let cmd = match o.protocol.as_str() {
        "rdp" => {
            let mut c = Command::new("mstsc");
            c.arg(format!("/v:{}:{}", sftp_host(&server.host), server.port));
            c
        }
        "telnet" => {
            let native = std::env::var_os("SystemRoot")
                .map(std::path::PathBuf::from)
                .unwrap_or_default()
                .join("System32/telnet.exe");
            if native.is_file() {
                let mut c = Command::new(native);
                c.arg(&server.host).arg(server.port.to_string());
                c
            } else {
                let mut c = Command::new("curl.exe");
                c.args([
                    "-q",
                    "--noproxy",
                    "*",
                    "--no-buffer",
                    "--silent",
                    "--show-error",
                    "--connect-timeout",
                    "10",
                    "--url",
                ])
                .arg(format!(
                    "telnet://{}:{}",
                    sftp_host(&server.host),
                    server.port
                ));
                c
            }
        }
        "serial" => {
            let mut c = Command::new("powershell.exe");
            c.args([
                "-NoLogo",
                "-NoProfile",
                "-Command",
                include_str!("scripts/serial.ps1"),
            ])
            .env("YBOX_DEVICE", &server.host)
            .env("YBOX_BAUD", o.baud.to_string())
            .env("YBOX_BITS", o.bits.to_string())
            .env("YBOX_PARITY", &o.parity)
            .env("YBOX_STOP", o.stop.to_string());
            c
        }
        _ => {
            ssh_command(
                server,
                &resolve(server, Secrets::default())?,
                match mode {
                    RemoteMode::Files => Purpose::Files(directory),
                    RemoteMode::Terminal => Purpose::Terminal,
                },
            )
            .await?
        }
    };
    Ok(cmd)
}

pub(super) async fn launch(
    server: SshEndpoint,
    mode: RemoteMode,
    directory: Option<String>,
) -> Result<(), String> {
    let mut cmd = client(&server, mode, directory).await?;
    #[cfg(windows)]
    cmd.creation_flags(0x10);
    #[cfg(all(unix, not(target_os = "macos")))]
    if matches!(server.options.protocol.as_str(), "ssh" | "tunnel") {
        let original = cmd.as_std();
        let mut term = Command::new("x-terminal-emulator");
        term.arg("-e")
            .arg(original.get_program())
            .args(original.get_args());
        for (k, v) in original.get_envs() {
            if let Some(v) = v {
                term.env(k, v);
            }
        }
        cmd = term;
    }
    let program = cmd.as_std().get_program().to_string_lossy().to_string();
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("无法启动 {program}，请检查安装和 PATH：{e}"))?;
    // Keep ownership with the system console but surface immediate client errors.
    if let Ok(status) = timeout(Duration::from_millis(350), child.wait()).await {
        let status = status.map_err(|e| e.to_string())?;
        if !status.success() {
            return Err(format!(
                "{program} 启动后退出（{status}），请检查客户端配置并测试连接。"
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn endpoint(extra: serde_json::Value) -> SshEndpoint {
        let mut json = json!({"host":"127.0.0.1","port":22,"username":"root"});
        json.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        serde_json::from_value(json).unwrap()
    }
    #[test]
    fn profile_validation() {
        assert!(endpoint(json!({})).check_profile(true).is_ok());
        for bad in [
            json!({"protocol":"tunnel"}),
            json!({"protocol":"serial","host":"COM1 -load other"}),
            json!({"protocol":"rdp","host":"/admin"}),
            json!({"expires":"2020-01-01"}),
            json!({"variables":[{"name":"LANG","value":"a\nb"}]}),
            json!({"variables":[{"name":"X","value":"a"},{"name":"X","value":"b"}]}),
            json!({"sftpCommand":"/bin/sh -c extra"}),
            json!({"proxy":"http","proxyHost":"host\nother"}),
            json!({"auth":"key","identity":"missing"}),
            json!({"directory":"/tmp/*"}),
        ] {
            assert!(endpoint(bad.clone()).check_profile(true).is_err(), "{bad}")
        }
    }
    #[tokio::test]
    async fn forwards_and_environment_are_single_arguments() {
        let s = endpoint(
            json!({"auth":"agent","variables":[{"name":"ABC","value":"a b"},{"name":"DEF","value":"cat"}],"forwards":[
                {"kind":"local","bind":"127.0.0.1","port":1234,"target":"::1","targetPort":80},
                {"kind":"dynamic","bind":"::1","port":1235,"target":"","targetPort":0},
                {"kind":"remote","bind":"127.0.0.1","port":1236,"target":"localhost","targetPort":81}
            ]}),
        );
        s.check_profile(true).unwrap();
        let c = ssh_command(&s, &Stored::default(), Purpose::Terminal)
            .await
            .unwrap();
        let args = c
            .as_std()
            .get_args()
            .map(|s| s.to_str().unwrap())
            .collect::<Vec<_>>();
        assert!(args.contains(&"127.0.0.1:1234:[::1]:80"));
        assert!(args.contains(&"[::1]:1235"));
        assert!(args.contains(&"127.0.0.1:1236:localhost:81"));
        assert!(args.contains(&r#"SetEnv=ABC="a b" DEF="cat" LANG=C.UTF-8"#));
        assert!(args.contains(&"IdentityFile=none"));
        let c = ssh_command(&s, &Stored::default(), Purpose::Probe)
            .await
            .unwrap();
        assert!(!c
            .as_std()
            .get_args()
            .any(|s| s == "-L" || s == "-D" || s == "-R"));
    }
    #[tokio::test]
    async fn credentials_are_one_use_and_not_in_command() {
        let s = endpoint(json!({"auth":"password"}));
        let secret = Stored {
            password: "test-example".into(),
            ..Default::default()
        };
        let cmd = ssh_command(&s, &secret, Purpose::Probe).await.unwrap();
        assert!(!format!("{cmd:?}").contains("test-example"));
        let ticket = cmd
            .as_std()
            .get_envs()
            .find(|(k, _)| *k == ASK)
            .unwrap()
            .1
            .unwrap()
            .to_str()
            .unwrap();
        let (port, nonce) = ticket.split_once(':').unwrap();
        let addr = format!("127.0.0.1:{port}");
        let mut client = tokio::net::TcpStream::connect(&addr).await.unwrap();
        client.write_all(nonce.as_bytes()).await.unwrap();
        let mut password = String::new();
        client.read_to_string(&mut password).await.unwrap();
        assert_eq!(password, secret.password);
        assert!(tokio::net::TcpStream::connect(&addr).await.is_err());
    }
    #[cfg(windows)]
    #[tokio::test]
    async fn keyring_round_trip_is_bound_to_destination() {
        let mut s = endpoint(json!({"auth":"password"}));
        let id = prepare_server(
            endpoint(json!({"auth":"password"})),
            Secrets {
                password: Some("sample".into()),
                proxy_password: None,
            },
            false,
        )
        .await
        .unwrap();
        s.options.credential = id.clone();
        let saved = resolve(&s, Secrets::default());
        s.host = "localhost".into();
        let changed = resolve(&s, Secrets::default());
        forget_server_secret(id).await.unwrap();
        assert_eq!(saved.unwrap().password, "sample");
        assert!(changed.is_err());
    }
    #[tokio::test]
    async fn proxy_handshakes_pass_bytes_both_ways() {
        for protocol in ["http", "socks5"] {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let s = endpoint(
                json!({"proxy":protocol,"proxyHost":"127.0.0.1","proxyPort":listener.local_addr().unwrap().port(),"proxyUser":"a"}),
            );
            let task = tokio::spawn(async move {
                let (mut sock, _) = listener.accept().await.unwrap();
                if protocol == "http" {
                    let mut bytes = Vec::new();
                    while !bytes.ends_with(b"\r\n\r\n") {
                        bytes.push(sock.read_u8().await.unwrap())
                    }
                    let text = String::from_utf8(bytes).unwrap();
                    assert!(text.starts_with("CONNECT 127.0.0.1:22 "));
                    assert!(text.contains("Basic YTpi"));
                    sock.write_all(b"HTTP/1.1 200 OK\r\n\r\n").await.unwrap();
                } else {
                    let mut buf = [0; 10];
                    sock.read_exact(&mut buf[..3]).await.unwrap();
                    assert_eq!(&buf[..3], &[5, 1, 2]);
                    sock.write_all(&[5, 2]).await.unwrap();
                    sock.read_exact(&mut buf[..5]).await.unwrap();
                    assert_eq!(&buf[..5], &[1, 1, b'a', 1, b'b']);
                    sock.write_all(&[1, 0]).await.unwrap();
                    sock.read_exact(&mut buf).await.unwrap();
                    assert_eq!(buf, [5, 1, 0, 1, 127, 0, 0, 1, 0, 22]);
                    sock.write_all(&[5, 0, 0, 1, 127, 0, 0, 1, 0, 22])
                        .await
                        .unwrap();
                }
                assert_eq!(sock.read_u8().await.unwrap(), 42);
                sock.write_u8(43).await.unwrap();
            });
            let port = proxy::relay(&s, "b").await.unwrap();
            let mut client = tokio::net::TcpStream::connect(("127.0.0.1", port))
                .await
                .unwrap();
            client.write_u8(42).await.unwrap();
            assert_eq!(client.read_u8().await.unwrap(), 43);
            task.await.unwrap();
        }
    }
}
