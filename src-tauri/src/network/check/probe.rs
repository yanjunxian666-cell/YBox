use super::dns::*;
use super::http::*;
use super::icmp::*;
use super::target::*;
use super::tls::*;
use super::types::*;
use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::str::FromStr;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::time::timeout;
use tokio_util::sync::CancellationToken;

#[derive(Default)]
pub(super) struct ProbeTasks {
    pub(super) active: HashMap<String, CancellationToken>,
    pub(super) early: std::collections::VecDeque<String>,
}

pub(super) fn probe_tasks() -> &'static Mutex<ProbeTasks> {
    static TASKS: OnceLock<Mutex<ProbeTasks>> = OnceLock::new();
    TASKS.get_or_init(Default::default)
}

/// 无论检测成功、返回业务错误还是被取消，离开作用域时都清理任务表中的记录。
pub(super) struct ProbeTaskGuard(String);

impl Drop for ProbeTaskGuard {
    fn drop(&mut self) {
        if let Ok(mut tasks) = probe_tasks().lock() {
            tasks.active.remove(&self.0);
        }
    }
}

pub(super) fn report_stage(
    progress: &Option<ProgressReporter>,
    stage: &str,
    ok: bool,
    message: Option<String>,
    elapsed: Duration,
) {
    if let Some(report) = progress {
        report(ProbeProgress {
            run_id: None,
            stage: stage.to_owned(),
            status: "done".to_owned(),
            ok,
            message,
            elapsed_ms: Some(round_ms(elapsed)),
        });
    }
}

pub(super) struct ProbeRequest {
    pub(super) host: String,
    pub(super) ports: Vec<u16>,
    pub(super) options: ProbeOptions,
}

pub(super) async fn probe_inner(
    request: ProbeRequest,
    progress: Option<ProgressReporter>,
) -> Result<TargetProbe, String> {
    let ProbeRequest {
        host: raw_host,
        ports: raw_ports,
        mut options,
    } = request;
    let (host, derived_port, path) = normalize_target(&raw_host)?;
    let scheme = raw_host
        .trim()
        .split_once("://")
        .map(|(scheme, _)| scheme.to_ascii_lowercase());
    options.https_only =
        scheme.as_deref() == Some("https") || (scheme.is_none() && path.contains('?'));
    let mut ports: Vec<u16> = Vec::new();
    let mut push_port = |value: u16| {
        if !ports.contains(&value) {
            ports.push(value);
        }
    };
    if let Some(port) = derived_port {
        push_port(port);
    }
    for port in raw_ports {
        push_port(port);
    }
    if ports.len() > MAX_PORTS {
        return Err(format!("最多同时检测 {MAX_PORTS} 个端口"));
    }
    if ports.contains(&0) {
        return Err("端口应为 1–65535 之间的整数".into());
    }
    // 非 80/443 的自定义端口同时用于 HTTP、HTTPS 与 TLS 探测，避免仍去访问默认端口造成误导。
    let probe_port = ports
        .iter()
        .copied()
        .find(|port| *port != 80 && *port != 443);
    let sni = options.sni.clone();
    let url_host = sni.clone().unwrap_or_else(|| host.clone());
    let scheme_host = bracket_host(&url_host);
    let authority = match probe_port {
        Some(value) => format!("{scheme_host}:{value}"),
        None => scheme_host.clone(),
    };
    let host_header = options.host_header.clone();

    let dns_started = Instant::now();
    let dns = if options.checks.dns {
        dns_probe(&host, &options).await
    } else {
        DnsInfo::skipped()
    };
    report_stage(
        &progress,
        "dns",
        dns.skipped || dns.resolved,
        dns.message.clone(),
        dns_started.elapsed(),
    );

    let internal_addresses: Vec<String> = if dns.addresses.is_empty() && !options.checks.dns {
        resolve_host_addresses(&host, options.timeout).await
    } else {
        dns.addresses.clone()
    };
    let family_ip = |family: IpFamily| -> Option<IpAddr> {
        internal_addresses
            .iter()
            .filter_map(|address| IpAddr::from_str(address).ok())
            .find(|ip| match family {
                IpFamily::V4 => ip.is_ipv4(),
                IpFamily::V6 => ip.is_ipv6(),
                IpFamily::Auto => true,
            })
    };
    let forced_ip = match options.ip_family {
        IpFamily::V4 => {
            let found = family_ip(IpFamily::V4);
            if found.is_none() {
                return Err("未解析到 IPv4 地址，请检查目标或切换 IP 协议。".into());
            }
            found
        }
        IpFamily::V6 => {
            let found = family_ip(IpFamily::V6);
            if found.is_none() {
                return Err("未解析到 IPv6 地址，请检查目标或切换 IP 协议。".into());
            }
            found
        }
        IpFamily::Auto => {
            if options.dns_server_addr.is_some() || sni.is_some() {
                let found = family_ip(IpFamily::Auto);
                if found.is_none() && sni.is_some() {
                    return Err("未解析到目标地址，无法使用自定义 SNI 探测。".into());
                }
                found
            } else {
                None
            }
        }
    };
    let tls_connect_ip = forced_ip.or_else(|| family_ip(IpFamily::Auto));
    let http_port = probe_port.unwrap_or(80);
    let https_port = probe_port.unwrap_or(443);
    let (http_client, https_client) = match forced_ip {
        Some(ip) => (
            build_http_client(Some((&url_host, SocketAddr::new(ip, http_port)))),
            build_http_client(Some((&url_host, SocketAddr::new(ip, https_port)))),
        ),
        None => (shared_http_client(), shared_http_client()),
    };
    let http_url = format!("http://{authority}{path}");
    let https_url = format!("https://{authority}{path}");
    let http_settings = HttpSettings {
        method: options.method.clone(),
        timeout: options.timeout,
        samples: options.samples,
        host_header: host_header.clone(),
        read_body: true,
    };
    let checks = options.checks;
    let timeout_duration = options.timeout;

    let tcp_future = async {
        let started = Instant::now();
        let (tcp80, tcp443, custom_ports) = if checks.tcp {
            let (tcp80, tcp443) = tokio::join!(
                tcp_probe(&host, 80, forced_ip, timeout_duration),
                tcp_probe(&host, 443, forced_ip, timeout_duration),
            );
            let custom = futures_util::future::join_all(ports.iter().map(|port| async {
                let port = *port;
                let endpoint = match port {
                    80 => tcp80.clone(),
                    443 => tcp443.clone(),
                    _ => tcp_probe(&host, port, forced_ip, timeout_duration).await,
                };
                CustomPortProbe { port, endpoint }
            }))
            .await;
            (tcp80, tcp443, custom)
        } else {
            let custom = ports
                .iter()
                .map(|port| CustomPortProbe {
                    port: *port,
                    endpoint: ProbeEndpoint::skipped(),
                })
                .collect();
            (ProbeEndpoint::skipped(), ProbeEndpoint::skipped(), custom)
        };
        let ok = !checks.tcp
            || tcp80.reachable
            || tcp443.reachable
            || custom_ports.iter().any(|item| item.endpoint.reachable);
        report_stage(&progress, "tcp", ok, None, started.elapsed());
        (tcp80, tcp443, custom_ports)
    };
    let http_future = async {
        let started = Instant::now();
        let (http, https) = if checks.http {
            tokio::join!(
                async {
                    if options.https_only {
                        HttpProbe::skipped()
                    } else {
                        http_probe(&http_client, http_url, &http_settings).await
                    }
                },
                http_probe(&https_client, https_url, &http_settings),
            )
        } else {
            (HttpProbe::skipped(), HttpProbe::skipped())
        };
        let ok = !checks.http || http.endpoint.reachable || https.endpoint.reachable;
        report_stage(&progress, "http", ok, None, started.elapsed());
        (http, https)
    };
    let tls_future = async {
        let started = Instant::now();
        let tls = if checks.tls {
            tls_probe(
                tls_connect_ip,
                host.clone(),
                https_port,
                url_host.clone(),
                timeout_duration,
            )
            .await
        } else {
            TlsInfo::skipped()
        };
        let ok = tls.skipped || (tls.verify_ok != Some(false) && tls.subject.is_some());
        report_stage(&progress, "tls", ok, tls.message.clone(), started.elapsed());
        tls
    };
    let icmp_future = async {
        let started = Instant::now();
        let result = if checks.icmp {
            icmp_probe_auto(
                &host,
                &internal_addresses,
                options.ip_family,
                timeout_duration,
            )
            .await
        } else {
            (IcmpInfo::skipped(), None, None)
        };
        report_stage(
            &progress,
            "icmp",
            result.0.skipped || result.0.received > 0,
            result.0.message.clone(),
            started.elapsed(),
        );
        result
    };
    let dual_future = async {
        if !options.dual_stack {
            return None;
        }
        let started = Instant::now();
        let result = dual_stack_probe(
            &url_host,
            &path,
            &internal_addresses,
            probe_port,
            &options,
            host_header.as_deref(),
        )
        .await;
        let ok = result
            .ipv4
            .as_ref()
            .is_some_and(|item| item.https.reachable || item.tcp443.reachable)
            || result
                .ipv6
                .as_ref()
                .is_some_and(|item| item.https.reachable || item.tcp443.reachable);
        report_stage(&progress, "dual", ok, None, started.elapsed());
        Some(result)
    };

    let (
        (tcp80, tcp443, custom_ports),
        (mut http, https),
        tls,
        (icmp, icmp_v4, icmp_v6),
        dual_stack,
    ) = tokio::join!(
        tcp_future,
        http_future,
        tls_future,
        icmp_future,
        dual_future
    );

    let mut https = https;
    https.tls = Some(tls.clone());
    let dns_ms = if dns.skipped { None } else { dns.latency_ms };
    let primary = probe_port.and_then(|port| custom_ports.iter().find(|item| item.port == port));
    let tcp_for = |fallback: &ProbeEndpoint| {
        primary.map_or(fallback.latency_ms, |item| item.endpoint.latency_ms)
    };
    fill_timings(&mut http, dns_ms, tcp_for(&tcp80), None);
    fill_timings(&mut https, dns_ms, tcp_for(&tcp443), tls.handshake_ms);
    let first_custom = primary.or_else(|| custom_ports.first()).cloned();
    let custom_port = first_custom.as_ref().map(|item| item.endpoint.clone());
    let custom_port_number = first_custom.as_ref().map(|item| item.port);
    let ping = if checks.tcp {
        custom_port
            .clone()
            .unwrap_or_else(|| pick_ping(&tcp443, &tcp80, None))
    } else {
        ProbeEndpoint::skipped()
    };
    let mut dual_stack = dual_stack;
    if let Some(dual) = dual_stack.as_mut() {
        if let Some(ipv4) = dual.ipv4.as_mut() {
            ipv4.icmp = icmp_v4;
        }
        if let Some(ipv6) = dual.ipv6.as_mut() {
            ipv6.icmp = icmp_v6;
        }
    }
    let probe_ip = forced_ip
        .map(|ip| ip.to_string())
        .or_else(|| https.remote_ip.clone())
        .or_else(|| http.remote_ip.clone())
        .or_else(|| icmp.target_ip.clone())
        .or_else(|| dns.addresses.first().cloned());
    Ok(TargetProbe {
        scheme: if options.https_only {
            Some("https".into())
        } else {
            scheme
        },
        host,
        path,
        probe_ip,
        dns,
        icmp,
        ping,
        tcp80,
        tcp443,
        http,
        https,
        custom_port,
        custom_port_number,
        custom_ports,
        dual_stack,
    })
}

pub(super) async fn run_probe_command(
    run_id: Option<String>,
    request: ProbeRequest,
    progress: Option<ProgressReporter>,
) -> Result<TargetProbe, String> {
    let limit = request.options.timeout;
    let token = CancellationToken::new();
    let _guard = if let Some(id) = run_id.filter(|id| !id.trim().is_empty()) {
        let mut active = probe_tasks().lock().map_err(|_| "无法管理检测任务")?;
        if let Some(index) = active.early.iter().position(|cancelled| cancelled == &id) {
            active.early.remove(index);
            return Err("检测已取消".into());
        }
        if active.active.contains_key(&id) {
            return Err("检测编号重复".into());
        }
        active.active.insert(id.clone(), token.clone());
        Some(ProbeTaskGuard(id))
    } else {
        None
    };
    tokio::select! {
        biased;
        _=token.cancelled()=>Err("检测已取消".into()),
        result=timeout(limit,probe_inner(request,progress))=>result.map_err(|_|"检测总耗时超过设定时间，请提高超时或减少检测项".to_string())?
    }
}
