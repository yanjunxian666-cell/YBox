use super::types::*;
use std::net::{IpAddr, SocketAddr};
use std::str::FromStr;
use std::time::{Duration, Instant};
use tokio::time::timeout;
use url::Url;

pub(super) fn round_two(value: f64) -> f64 {
    (value * 100.0).round() / 100.0
}

pub(super) fn round_ms(duration: Duration) -> f64 {
    round_two(duration.as_secs_f64() * 1000.0)
}

pub(super) fn bracket_host(host: &str) -> String {
    if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]")
    } else {
        host.to_owned()
    }
}

pub(super) fn sanitize_path(raw: &str) -> Result<String, String> {
    let without_fragment = raw.split('#').next().unwrap_or("");
    let trimmed = without_fragment.trim();
    if trimmed.is_empty() {
        return Ok("/".into());
    }
    if trimmed
        .chars()
        .any(|ch| ch.is_control() || (ch.is_whitespace() && ch != ' '))
    {
        return Err("目标路径包含无效字符".into());
    }
    // 浏览器复制的 URL 常含空格，按 URL 规范自动编码为 %20。
    let mut path = trimmed.replace(' ', "%20");
    if !path.starts_with('/') {
        path.insert(0, '/');
    }
    if path.len() > 1024 {
        return Err("目标路径过长".into());
    }
    Ok(path)
}

pub(super) fn normalize_target(input: &str) -> Result<(String, Option<u16>, String), String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("请输入域名或 IP 地址".into());
    }
    if trimmed.len() > 2048 {
        return Err("目标地址过长".into());
    }
    let mut derived_port = None;
    let mut host;
    let path;
    if trimmed.contains("://") {
        let url = Url::parse(trimmed).map_err(|_| "目标地址格式无效".to_owned())?;
        if !matches!(url.scheme(), "http" | "https") {
            return Err("仅支持 http:// 或 https:// 地址".into());
        }
        if !url.username().is_empty() || url.password().is_some() {
            return Err("请移除 URL 中的登录凭据".into());
        }
        derived_port = url.port();
        host = url
            .host_str()
            .ok_or_else(|| "目标地址缺少主机名".to_owned())?
            .trim_start_matches('[')
            .trim_end_matches(']')
            .to_owned();
        let mut raw_path = url.path().to_owned();
        if let Some(query) = url.query() {
            raw_path.push('?');
            raw_path.push_str(query);
        }
        path = sanitize_path(&raw_path)?;
    } else {
        let split_index = trimmed.find(['/', '?', '#']).unwrap_or(trimmed.len());
        let host_part = trimmed[..split_index].trim();
        let rest = &trimmed[split_index..];
        path = sanitize_path(rest)?;
        if let Some(rest) = host_part.strip_prefix('[') {
            let Some((inner, tail)) = rest.split_once(']') else {
                return Err("目标地址格式无效".into());
            };
            if !tail.is_empty() {
                let Some(port) = tail.strip_prefix(':') else {
                    return Err("目标地址格式无效".into());
                };
                if port.is_empty() || !port.bytes().all(|b| b.is_ascii_digit()) {
                    return Err("端口应为 1–65535 之间的整数".into());
                }
                let parsed = port
                    .parse::<u16>()
                    .map_err(|_| "端口应为 1–65535 之间的整数".to_owned())?;
                if parsed == 0 {
                    return Err("端口应为 1–65535 之间的整数".into());
                }
                derived_port = Some(parsed);
            }
            host = inner.to_owned();
        } else if let Some((name, port)) = host_part.rsplit_once(':') {
            if !name.contains(':') {
                if port.is_empty() || !port.bytes().all(|b| b.is_ascii_digit()) {
                    return Err("端口应为 1–65535 之间的整数".into());
                }
                let parsed = port
                    .parse::<u16>()
                    .map_err(|_| "端口应为 1–65535 之间的整数".to_owned())?;
                if parsed == 0 {
                    return Err("端口应为 1–65535 之间的整数".into());
                }
                derived_port = Some(parsed);
                host = name.to_owned();
            } else {
                host = host_part.to_owned();
            }
        } else {
            host = host_part.to_owned();
        }
    }
    if derived_port == Some(0) {
        return Err("端口应为 1–65535 之间的整数".into());
    }
    host = host.trim().to_owned();
    let valid_ip = IpAddr::from_str(&host).is_ok();
    let valid_name = !host.is_empty()
        && host.len() <= 253
        && !host.starts_with('-')
        && host
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b".-_".contains(&byte));
    if !valid_ip && !valid_name {
        return Err("请输入有效的域名或 IP 地址".into());
    }
    Ok((host, derived_port, path))
}

pub(super) fn address_for(host: &str, port: u16) -> String {
    if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    }
}

pub(super) fn tcp_message(error: &std::io::Error) -> String {
    use std::io::ErrorKind;
    match error.kind() {
        ErrorKind::ConnectionRefused => "连接被拒绝".into(),
        ErrorKind::TimedOut => "连接超时".into(),
        ErrorKind::HostUnreachable | ErrorKind::NetworkUnreachable => "网络不可达".into(),
        ErrorKind::ConnectionReset | ErrorKind::ConnectionAborted => "连接被重置".into(),
        ErrorKind::AddrNotAvailable => "本地网络地址不可用".into(),
        ErrorKind::PermissionDenied => "网络访问被系统拒绝".into(),
        ErrorKind::InvalidInput => "目标地址无效".into(),
        _ => format!("连接失败：{}", error),
    }
}

pub(super) async fn tcp_probe(
    host: &str,
    port: u16,
    forced_ip: Option<IpAddr>,
    timeout_duration: Duration,
) -> ProbeEndpoint {
    let started = Instant::now();
    let connect = async {
        match forced_ip {
            Some(ip) => tokio::net::TcpStream::connect(SocketAddr::new(ip, port)).await,
            None => tokio::net::TcpStream::connect(address_for(host, port)).await,
        }
    };
    match timeout(timeout_duration, connect).await {
        Ok(Ok(_stream)) => ProbeEndpoint {
            reachable: true,
            latency_ms: Some(round_ms(started.elapsed())),
            status: None,
            message: None,
            skipped: false,
        },
        Ok(Err(error)) => ProbeEndpoint::failed(tcp_message(&error)),
        Err(_) => ProbeEndpoint::failed("连接超时"),
    }
}

pub(super) async fn tcp_probe_ip(
    ip: IpAddr,
    port: u16,
    timeout_duration: Duration,
) -> ProbeEndpoint {
    tcp_probe("", port, Some(ip), timeout_duration).await
}

// ---------------------------------------------------------------------------
// DNS
// ---------------------------------------------------------------------------
