use crate::error::{AppError, AppResult};
use crate::models::{SshTunnelConfig, StoredConnection};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::io::AsyncReadExt;
use tokio::process::Child;

struct RunningTunnel {
    child: Child,
    local_port: u16,
    target_host: String,
    target_port: u16,
}

static REGISTRY: OnceLock<Mutex<HashMap<String, RunningTunnel>>> = OnceLock::new();

fn registry() -> &'static Mutex<HashMap<String, RunningTunnel>> {
    REGISTRY.get_or_init(|| Mutex::new(HashMap::new()))
}

fn lock_registry() -> std::sync::MutexGuard<'static, HashMap<String, RunningTunnel>> {
    registry().lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn free_local_port() -> AppResult<u16> {
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0))
        .map_err(|error| AppError::validation(format!("无法分配 SSH 隧道本地端口：{error}")))?;
    listener
        .local_addr()
        .map(|address| address.port())
        .map_err(|error| AppError::validation(format!("无法读取 SSH 隧道本地端口：{error}")))
}

async fn ssh_secret(
    stored: &StoredConnection,
    ssh: &SshTunnelConfig,
    explicit: Option<&str>,
) -> AppResult<Option<String>> {
    if ssh.auth_method != "password" {
        return Ok(None);
    }
    if let Some(secret) = explicit.filter(|value| !value.is_empty()) {
        return Ok(Some(secret.to_string()));
    }
    match crate::security::get_ssh_password(&stored.id) {
        Ok(Some(secret)) if !secret.is_empty() => Ok(Some(secret)),
        _ => Err(AppError::validation(
            "启用 SSH 隧道时需要输入或保存 SSH 密码",
        )),
    }
}

fn existing_tunnel(key: &str, target_host: &str, target_port: u16) -> Option<u16> {
    let mut tunnels = lock_registry();
    let existing = tunnels.get_mut(key)?;
    if matches!(existing.child.try_wait(), Ok(None))
        && existing.target_host == target_host
        && existing.target_port == target_port
    {
        Some(existing.local_port)
    } else {
        if let Some(mut stale) = tunnels.remove(key) {
            let _ = stale.child.start_kill();
        }
        None
    }
}

async fn ensure_tunnel(
    key: &str,
    stored: &StoredConnection,
    ssh: &SshTunnelConfig,
    secret: Option<&str>,
    target_host: &str,
    target_port: u16,
) -> AppResult<u16> {
    if let Some(port) = existing_tunnel(key, target_host, target_port) {
        return Ok(port);
    }
    let timeout_secs = ssh
        .timeout_secs
        .or(stored.connect_timeout_secs)
        .unwrap_or(15)
        .clamp(1, 120);
    let local_port = free_local_port()?;
    let mut command = crate::operations::sessions::local_forward_command(
        ssh.host.trim(),
        ssh.port,
        ssh.username.trim(),
        &ssh.auth_method,
        ssh.identity.as_deref().unwrap_or(""),
        secret.unwrap_or(""),
        timeout_secs,
        local_port,
        target_host,
        target_port,
    )
    .await
    .map_err(AppError::validation)?;
    let mut child = command
        .spawn()
        .map_err(|error| AppError::validation(format!("无法启动 OpenSSH 隧道：{error}")))?;
    let stderr_log = Arc::new(tokio::sync::Mutex::new(String::new()));
    if let Some(mut stderr) = child.stderr.take() {
        let log = stderr_log.clone();
        tokio::spawn(async move {
            let mut buffer = [0u8; 2048];
            loop {
                match stderr.read(&mut buffer).await {
                    Ok(0) | Err(_) => break,
                    Ok(read) => {
                        let mut guard = log.lock().await;
                        if guard.len() < 4096 {
                            guard.push_str(&String::from_utf8_lossy(&buffer[..read]));
                        }
                    }
                }
            }
        });
    }
    let deadline = Duration::from_secs((timeout_secs + 5) as u64);
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let log = stderr_log.lock().await;
                let detail = log.trim();
                return Err(AppError::validation(if detail.is_empty() {
                    format!("SSH 隧道进程提前退出（{status}）")
                } else {
                    format!(
                        "SSH 隧道启动失败：{}",
                        detail.chars().take(600).collect::<String>()
                    )
                }));
            }
            Ok(None) => {}
            Err(error) => {
                let _ = child.start_kill();
                return Err(AppError::validation(format!(
                    "无法检查 SSH 隧道进程：{error}"
                )));
            }
        }
        if tokio::net::TcpStream::connect(("127.0.0.1", local_port))
            .await
            .is_ok()
        {
            break;
        }
        if started.elapsed() >= deadline {
            let _ = child.start_kill();
            return Err(AppError::validation(
                "SSH 隧道启动超时。请检查 SSH 主机、端口、认证方式和已知主机指纹。",
            ));
        }
        tokio::time::sleep(Duration::from_millis(120)).await;
    }
    let mut tunnels = lock_registry();
    if let Some(existing) = tunnels.get_mut(key) {
        if matches!(existing.child.try_wait(), Ok(None))
            && existing.target_host == target_host
            && existing.target_port == target_port
        {
            let port = existing.local_port;
            let _ = child.start_kill();
            return Ok(port);
        }
        if let Some(mut stale) = tunnels.remove(key) {
            let _ = stale.child.start_kill();
        }
    }
    tunnels.insert(
        key.to_string(),
        RunningTunnel {
            child,
            local_port,
            target_host: target_host.to_string(),
            target_port,
        },
    );
    Ok(local_port)
}

/// Ensure an SSH local forward exists for the saved connection and return a
/// copy of the connection pointing at the local forwarded port.
pub async fn effective_connection(
    stored: &StoredConnection,
    registry_key: &str,
    explicit_ssh_secret: Option<&str>,
) -> AppResult<StoredConnection> {
    let Some(ssh) = stored.ssh.as_ref() else {
        return Ok(stored.clone());
    };
    let target_host = stored
        .host
        .as_deref()
        .map(str::trim)
        .filter(|host| !host.is_empty())
        .ok_or_else(|| AppError::validation("启用 SSH 隧道时数据库主机不能为空"))?
        .to_string();
    let target_port = stored
        .port
        .or_else(|| stored.database_type.default_port())
        .filter(|port| *port > 0)
        .ok_or_else(|| AppError::validation("启用 SSH 隧道时数据库端口不能为空"))?;
    let secret = ssh_secret(stored, ssh, explicit_ssh_secret).await?;
    let local_port = ensure_tunnel(
        registry_key,
        stored,
        ssh,
        secret.as_deref(),
        &target_host,
        target_port,
    )
    .await?;
    let mut effective = stored.clone();
    effective.host = Some("127.0.0.1".into());
    effective.port = Some(local_port);
    Ok(effective)
}

pub fn stop(key: &str) {
    let removed = lock_registry().remove(key);
    if let Some(mut tunnel) = removed {
        let _ = tunnel.child.start_kill();
    }
}

pub fn stop_all() {
    let removed: Vec<_> = lock_registry().drain().map(|(_, value)| value).collect();
    for mut tunnel in removed {
        let _ = tunnel.child.start_kill();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn free_port_is_available_on_loopback() {
        let port = free_local_port().unwrap();
        assert!(port > 0);
        let listener = std::net::TcpListener::bind(("127.0.0.1", port));
        assert!(listener.is_ok());
    }
}
