use super::http::*;
use super::target::*;
use super::types::*;
use std::net::{IpAddr, SocketAddr};
use std::str::FromStr;
use std::time::Duration;
use tokio::process::Command;
use tokio::time::timeout;

pub(super) fn parse_ping_latency(line: &str) -> Option<f64> {
    let lower = line.to_lowercase();
    let (start, keyword_len) = if let Some(index) = lower.find("time") {
        (index, 4)
    } else {
        (lower.find("时间")?, "时间".len())
    };
    let rest = lower.get(start + keyword_len..)?.trim_start();
    let (less, rest) = if let Some(value) = rest.strip_prefix('<') {
        (true, value)
    } else {
        (false, rest.strip_prefix('=')?)
    };
    let rest = rest.trim_start();
    let number_end = rest
        .find(|ch: char| !(ch.is_ascii_digit() || ch == '.'))
        .unwrap_or(rest.len());
    let number: f64 = rest[..number_end].parse().ok()?;
    let after = rest[number_end..].trim_start();
    if !after.starts_with("ms") {
        return None;
    }
    Some(if less && number <= 1.0 { 0.5 } else { number })
}

pub(super) fn parse_ping_source_ip(line: &str) -> Option<IpAddr> {
    let lower = line.to_lowercase();
    let (start, keyword_len) = if let Some(index) = lower.find("from ") {
        (index, 5)
    } else {
        (line.find("来自 ")?, "来自 ".len())
    };
    let rest = line.get(start + keyword_len..)?.trim_start();
    let token = rest.split_whitespace().next()?;
    let token = token.trim_end_matches(':');
    IpAddr::from_str(token).ok()
}

pub(super) fn parse_ping_output(text: &str, sent: u32) -> IcmpInfo {
    let mut values = Vec::new();
    let mut target_ip = None;
    for line in text.lines() {
        if let Some(value) = parse_ping_latency(line) {
            values.push(value);
            if target_ip.is_none() {
                target_ip = parse_ping_source_ip(line).map(|ip| ip.to_string());
            }
        }
    }
    let received = (values.len() as u32).min(sent);
    let loss = if sent == 0 {
        0.0
    } else {
        ((sent.saturating_sub(received)) as f64 / sent as f64 * 1000.0).round() / 10.0
    };
    let min = values.iter().copied().fold(f64::INFINITY, f64::min);
    let max = values.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let avg = if values.is_empty() {
        0.0
    } else {
        values.iter().sum::<f64>() / values.len() as f64
    };
    let jitter = if values.len() > 1 {
        let delta: f64 = values
            .windows(2)
            .map(|pair| (pair[1] - pair[0]).abs())
            .sum();
        Some(round_two(delta / (values.len() - 1) as f64))
    } else {
        None
    };
    IcmpInfo {
        available: true,
        sent,
        received,
        packet_loss_percent: Some(loss),
        min_ms: if values.is_empty() {
            None
        } else {
            Some(round_two(min))
        },
        avg_ms: if values.is_empty() {
            None
        } else {
            Some(round_two(avg))
        },
        max_ms: if values.is_empty() {
            None
        } else {
            Some(round_two(max))
        },
        message: if values.is_empty() {
            Some("ICMP 无响应或目标禁 ping".into())
        } else {
            None
        },
        jitter_ms: jitter,
        target_ip,
        skipped: false,
    }
}

#[cfg(windows)]
pub(super) fn hidden_command(program: &str) -> Command {
    let mut command = Command::new(program);
    command.creation_flags(0x0800_0000);
    command
}

#[cfg(not(windows))]
pub(super) fn hidden_command(program: &str) -> Command {
    Command::new(program)
}

/// Windows 控制台程序（ping/ipconfig）按 OEM 代码页输出，需要按系统代码页解码。
#[cfg(windows)]
pub(super) fn decode_oem_output(bytes: &[u8]) -> String {
    #[link(name = "kernel32")]
    extern "system" {
        fn MultiByteToWideChar(
            code_page: u32,
            flags: u32,
            multi_byte_str: *const u8,
            cb_multi_byte: i32,
            wide_char_str: *mut u16,
            cch_wide_char: i32,
        ) -> i32;
    }
    const CP_OEMCP: u32 = 1;
    unsafe {
        let needed = MultiByteToWideChar(
            CP_OEMCP,
            0,
            bytes.as_ptr(),
            bytes.len() as i32,
            std::ptr::null_mut(),
            0,
        );
        if needed <= 0 {
            return String::from_utf8_lossy(bytes).into_owned();
        }
        let mut wide = vec![0u16; needed as usize];
        let written = MultiByteToWideChar(
            CP_OEMCP,
            0,
            bytes.as_ptr(),
            bytes.len() as i32,
            wide.as_mut_ptr(),
            needed,
        );
        if written <= 0 {
            return String::from_utf8_lossy(bytes).into_owned();
        }
        wide.truncate(written as usize);
        String::from_utf16_lossy(&wide)
    }
}

#[cfg(not(windows))]
pub(super) fn decode_oem_output(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

pub(super) async fn icmp_probe_family(
    host: &str,
    family: Option<IpFamily>,
    timeout_duration: Duration,
) -> IcmpInfo {
    let mut command = hidden_command("ping");
    command.kill_on_drop(true);
    match family {
        Some(IpFamily::V4) => {
            command.arg("-4");
        }
        Some(IpFamily::V6) => {
            command.arg("-6");
        }
        _ => {
            if host.contains(':') {
                command.arg("-6");
            }
        }
    }
    if cfg!(windows) {
        command.args(["-n", &PING_COUNT.to_string(), "-w", "1500", host]);
    } else {
        command.args(["-c", &PING_COUNT.to_string(), "-W", "2", host]);
    }
    let output = match timeout(timeout_duration + Duration::from_secs(2), command.output()).await {
        Ok(Ok(output)) => output,
        Ok(Err(error)) => {
            return IcmpInfo {
                available: false,
                sent: PING_COUNT,
                message: Some(format!("无法运行系统 ping：{error}")),
                ..Default::default()
            };
        }
        Err(_) => {
            return IcmpInfo {
                available: false,
                sent: PING_COUNT,
                message: Some("ICMP Ping 超时".into()),
                ..Default::default()
            };
        }
    };
    let mut text = decode_oem_output(&output.stdout);
    text.push('\n');
    text.push_str(&decode_oem_output(&output.stderr));
    let mut info = parse_ping_output(&text, PING_COUNT);
    if info.received == 0 && !output.status.success() && info.message.is_none() {
        info.message = Some("ICMP 无响应或目标禁 ping".into());
    }
    info
}

pub(super) async fn icmp_probe_auto(
    host: &str,
    addresses: &[String],
    ip_family: IpFamily,
    timeout_duration: Duration,
) -> (IcmpInfo, Option<IcmpInfo>, Option<IcmpInfo>) {
    let has_v4 = addresses
        .iter()
        .filter_map(|address| IpAddr::from_str(address).ok())
        .any(|ip| ip.is_ipv4());
    let has_v6 = addresses
        .iter()
        .filter_map(|address| IpAddr::from_str(address).ok())
        .any(|ip| ip.is_ipv6());
    match ip_family {
        IpFamily::V4 => (
            icmp_probe_family(host, Some(IpFamily::V4), timeout_duration).await,
            None,
            None,
        ),
        IpFamily::V6 => (
            icmp_probe_family(host, Some(IpFamily::V6), timeout_duration).await,
            None,
            None,
        ),
        IpFamily::Auto => {
            if has_v4 && has_v6 {
                let (v4, v6) = tokio::join!(
                    icmp_probe_family(host, Some(IpFamily::V4), timeout_duration),
                    icmp_probe_family(host, Some(IpFamily::V6), timeout_duration),
                );
                let primary = if v4.received > 0 || v6.received == 0 {
                    v4.clone()
                } else {
                    v6.clone()
                };
                (primary, Some(v4), Some(v6))
            } else if has_v4 {
                (
                    icmp_probe_family(host, Some(IpFamily::V4), timeout_duration).await,
                    None,
                    None,
                )
            } else if has_v6 {
                (
                    icmp_probe_family(host, Some(IpFamily::V6), timeout_duration).await,
                    None,
                    None,
                )
            } else {
                (
                    icmp_probe_family(host, None, timeout_duration).await,
                    None,
                    None,
                )
            }
        }
    }
}

// ---------------------------------------------------------------------------
// 双栈对比
// ---------------------------------------------------------------------------

pub(super) async fn family_probe(
    family: &str,
    ip: IpAddr,
    url_host: &str,
    path: &str,
    host_header: Option<&str>,
    probe_port: Option<u16>,
    options: &ProbeOptions,
) -> FamilyProbe {
    let http_port = probe_port.unwrap_or(80);
    let https_port = probe_port.unwrap_or(443);
    let http_client = build_http_client(Some((url_host, SocketAddr::new(ip, http_port))));
    let https_client = build_http_client(Some((url_host, SocketAddr::new(ip, https_port))));
    let settings = HttpSettings {
        method: options.method.clone(),
        timeout: options.timeout,
        samples: 1,
        host_header: host_header.map(str::to_owned),
        read_body: false,
    };
    let scheme_host = bracket_host(url_host);
    let authority = match probe_port {
        Some(port) => format!("{scheme_host}:{port}"),
        None => scheme_host,
    };
    let tcp = |port| async move {
        if options.checks.tcp {
            tcp_probe_ip(ip, port, options.timeout).await
        } else {
            ProbeEndpoint::skipped()
        }
    };
    let (tcp443, tcp80, tcp_port, http, https) = tokio::join!(
        tcp(443),
        tcp(80),
        async {
            match probe_port {
                Some(port) => Some(tcp(port).await),
                None => None,
            }
        },
        async {
            if options.checks.http && !options.https_only {
                http_probe(&http_client, format!("http://{authority}{path}"), &settings).await
            } else {
                HttpProbe::skipped()
            }
        },
        async {
            if options.checks.http {
                http_probe(
                    &https_client,
                    format!("https://{authority}{path}"),
                    &settings,
                )
                .await
            } else {
                HttpProbe::skipped()
            }
        },
    );
    FamilyProbe {
        family: family.to_owned(),
        address: ip.to_string(),
        tcp443,
        tcp80,
        tcp_port,
        tcp_port_number: probe_port,
        https: https.endpoint,
        http: http.endpoint,
        icmp: None,
    }
}

pub(super) async fn dual_stack_probe(
    url_host: &str,
    path: &str,
    addresses: &[String],
    probe_port: Option<u16>,
    options: &ProbeOptions,
    host_header: Option<&str>,
) -> DualStackInfo {
    let v4 = addresses
        .iter()
        .filter_map(|address| IpAddr::from_str(address).ok())
        .find(IpAddr::is_ipv4);
    let v6 = addresses
        .iter()
        .filter_map(|address| IpAddr::from_str(address).ok())
        .find(IpAddr::is_ipv6);
    let (ipv4, ipv6) = tokio::join!(
        async {
            match v4 {
                Some(ip) => Some(
                    family_probe("IPv4", ip, url_host, path, host_header, probe_port, options)
                        .await,
                ),
                None => None,
            }
        },
        async {
            match v6 {
                Some(ip) => Some(
                    family_probe("IPv6", ip, url_host, path, host_header, probe_port, options)
                        .await,
                ),
                None => None,
            }
        },
    );
    DualStackInfo { ipv4, ipv6 }
}

// ---------------------------------------------------------------------------
// 主探测流程
// ---------------------------------------------------------------------------

pub(super) fn pick_ping(
    tcp443: &ProbeEndpoint,
    tcp80: &ProbeEndpoint,
    custom: Option<&ProbeEndpoint>,
) -> ProbeEndpoint {
    for candidate in [Some(tcp443), Some(tcp80), custom].into_iter().flatten() {
        if candidate.reachable {
            return candidate.clone();
        }
    }
    ProbeEndpoint::failed("TCP 80/443 均不可达")
}
