use chrono::{DateTime, NaiveDate, TimeZone, Utc};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::client::WebPkiServerVerifier;
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{DigitallySignedStruct, ProtocolVersion, SignatureScheme};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fmt;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::str::FromStr;
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::Emitter;
use tokio::process::Command;
use tokio::time::timeout;
use tokio_util::sync::CancellationToken;
use url::Url;

const DEFAULT_TIMEOUT_MS: u64 = 6000;
const MIN_TIMEOUT_MS: u64 = 1000;
const MAX_TIMEOUT_MS: u64 = 30000;
const PING_COUNT: u32 = 4;
const MAX_PORTS: usize = 8;
const MAX_HTTP_SAMPLES: u32 = 5;
const BODY_PREFIX_LIMIT: usize = 64 * 1024;
const MAX_HEADERS: usize = 40;
const MAX_HEADER_VALUE_CHARS: usize = 300;
const DNS_TYPE_A: u16 = 1;
const DNS_TYPE_CNAME: u16 = 5;
const DNS_TYPE_MX: u16 = 15;
const DNS_TYPE_TXT: u16 = 16;
const DNS_TYPE_AAAA: u16 = 28;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeEndpoint {
    pub reachable: bool,
    pub latency_ms: Option<f64>,
    pub status: Option<u16>,
    pub message: Option<String>,
    #[serde(default)]
    pub skipped: bool,
}

impl ProbeEndpoint {
    fn failed(message: impl Into<String>) -> Self {
        Self {
            reachable: false,
            latency_ms: None,
            status: None,
            message: Some(message.into()),
            skipped: false,
        }
    }

    fn skipped() -> Self {
        Self {
            reachable: false,
            latency_ms: None,
            status: None,
            message: Some("已跳过".into()),
            skipped: true,
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RedirectHop {
    pub url: String,
    pub status: u16,
    pub location: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CertSummary {
    pub subject: Option<String>,
    pub issuer: Option<String>,
    pub valid_to: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TlsInfo {
    pub subject: Option<String>,
    pub issuer: Option<String>,
    pub valid_from: Option<String>,
    pub valid_to: Option<String>,
    pub days_remaining: Option<i64>,
    pub verify_ok: Option<bool>,
    pub message: Option<String>,
    pub protocol: Option<String>,
    pub cipher: Option<String>,
    pub sans: Vec<String>,
    pub san_match: Option<bool>,
    pub chain: Vec<CertSummary>,
    pub handshake_ms: Option<f64>,
    #[serde(default)]
    pub skipped: bool,
}

impl TlsInfo {
    fn skipped() -> Self {
        Self {
            message: Some("已跳过 TLS 证书检测".into()),
            skipped: true,
            ..Default::default()
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpHeader {
    pub name: String,
    pub value: String,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpTimings {
    pub dns_ms: Option<f64>,
    pub tcp_ms: Option<f64>,
    pub tls_ms: Option<f64>,
    pub ttfb_ms: Option<f64>,
    pub total_ms: Option<f64>,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LatencyStats {
    pub samples: u32,
    pub min_ms: Option<f64>,
    pub avg_ms: Option<f64>,
    pub max_ms: Option<f64>,
    pub jitter_ms: Option<f64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpProbe {
    #[serde(flatten)]
    pub endpoint: ProbeEndpoint,
    pub final_url: Option<String>,
    pub redirects: Vec<RedirectHop>,
    pub server: Option<String>,
    pub content_type: Option<String>,
    pub http_version: Option<String>,
    pub remote_ip: Option<String>,
    pub title: Option<String>,
    pub headers: Vec<HttpHeader>,
    pub timings: Option<HttpTimings>,
    pub stats: Option<LatencyStats>,
    pub tls: Option<TlsInfo>,
}

impl HttpProbe {
    fn failed(message: impl Into<String>, final_url: String, redirects: Vec<RedirectHop>) -> Self {
        Self {
            endpoint: ProbeEndpoint::failed(message),
            final_url: Some(final_url),
            redirects,
            server: None,
            content_type: None,
            http_version: None,
            remote_ip: None,
            title: None,
            headers: Vec::new(),
            timings: None,
            stats: None,
            tls: None,
        }
    }

    fn skipped() -> Self {
        Self {
            endpoint: ProbeEndpoint::skipped(),
            final_url: None,
            redirects: Vec::new(),
            server: None,
            content_type: None,
            http_version: None,
            remote_ip: None,
            title: None,
            headers: Vec::new(),
            timings: None,
            stats: None,
            tls: None,
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DnsRecord {
    pub record_type: String,
    pub name: String,
    pub value: String,
    pub ttl: Option<u32>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DnsInfo {
    pub resolved: bool,
    pub addresses: Vec<String>,
    pub latency_ms: Option<f64>,
    pub message: Option<String>,
    pub server: Option<String>,
    pub records: Vec<DnsRecord>,
    pub cname_chain: Vec<String>,
    pub used_types: Vec<String>,
    #[serde(default)]
    pub skipped: bool,
}

impl DnsInfo {
    fn skipped() -> Self {
        Self {
            resolved: false,
            addresses: Vec::new(),
            latency_ms: None,
            message: Some("已跳过 DNS 检测".into()),
            server: None,
            records: Vec::new(),
            cname_chain: Vec::new(),
            used_types: Vec::new(),
            skipped: true,
        }
    }
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IcmpInfo {
    pub available: bool,
    pub sent: u32,
    pub received: u32,
    pub packet_loss_percent: Option<f64>,
    pub min_ms: Option<f64>,
    pub avg_ms: Option<f64>,
    pub max_ms: Option<f64>,
    pub message: Option<String>,
    pub jitter_ms: Option<f64>,
    pub target_ip: Option<String>,
    #[serde(default)]
    pub skipped: bool,
}

impl IcmpInfo {
    fn skipped() -> Self {
        Self {
            available: false,
            message: Some("已跳过 ICMP 检测".into()),
            skipped: true,
            ..Default::default()
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomPortProbe {
    pub port: u16,
    pub endpoint: ProbeEndpoint,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FamilyProbe {
    pub family: String,
    pub address: String,
    pub tcp443: ProbeEndpoint,
    pub tcp80: ProbeEndpoint,
    pub tcp_port: Option<ProbeEndpoint>,
    pub tcp_port_number: Option<u16>,
    pub https: ProbeEndpoint,
    pub http: ProbeEndpoint,
    pub icmp: Option<IcmpInfo>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DualStackInfo {
    pub ipv4: Option<FamilyProbe>,
    pub ipv6: Option<FamilyProbe>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetProbe {
    pub scheme: Option<String>,
    pub host: String,
    pub path: String,
    pub probe_ip: Option<String>,
    pub dns: DnsInfo,
    pub icmp: IcmpInfo,
    pub ping: ProbeEndpoint,
    pub tcp80: ProbeEndpoint,
    pub tcp443: ProbeEndpoint,
    pub http: HttpProbe,
    pub https: HttpProbe,
    pub custom_port: Option<ProbeEndpoint>,
    pub custom_port_number: Option<u16>,
    pub custom_ports: Vec<CustomPortProbe>,
    pub dual_stack: Option<DualStackInfo>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeProgress {
    pub run_id: Option<String>,
    pub stage: String,
    pub status: String,
    pub ok: bool,
    pub message: Option<String>,
    pub elapsed_ms: Option<f64>,
}

type ProgressReporter = Arc<dyn Fn(ProbeProgress) + Send + Sync>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum IpFamily {
    Auto,
    V4,
    V6,
}

#[derive(Clone, Copy, Debug)]
struct Checks {
    dns: bool,
    icmp: bool,
    tcp: bool,
    http: bool,
    tls: bool,
}

impl Checks {
    fn all() -> Self {
        Self {
            dns: true,
            icmp: true,
            tcp: true,
            http: true,
            tls: true,
        }
    }

    fn from_args(value: Option<Vec<String>>) -> Self {
        let Some(list) = value else {
            return Self::all();
        };
        let set: HashSet<String> = list
            .into_iter()
            .map(|item| item.trim().to_ascii_lowercase())
            .collect();
        if !["dns", "icmp", "tcp", "http", "tls"]
            .iter()
            .any(|name| set.contains(*name))
        {
            return Self::all();
        }
        Self {
            dns: set.contains("dns"),
            icmp: set.contains("icmp"),
            tcp: set.contains("tcp"),
            http: set.contains("http"),
            tls: set.contains("tls"),
        }
    }
}

struct ProbeOptions {
    timeout: Duration,
    method: reqwest::Method,
    ip_family: IpFamily,
    dual_stack: bool,
    https_only: bool,
    dns_server: Option<String>,
    dns_server_addr: Option<SocketAddr>,
    record_types: Vec<String>,
    samples: u32,
    checks: Checks,
    host_header: Option<String>,
    sni: Option<String>,
}

fn parse_dns_server(value: Option<String>) -> Result<Option<(String, Option<SocketAddr>)>, String> {
    let Some(raw) = value else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.contains("://")
        || trimmed
            .chars()
            .any(|ch| ch.is_whitespace() || ch.is_control())
    {
        return Err("DNS 服务器应为有效的 IP 地址".into());
    }
    if let Ok(ip) = IpAddr::from_str(trimmed) {
        return Ok(Some((trimmed.to_owned(), Some(SocketAddr::new(ip, 53)))));
    }
    if let Ok(addr) = SocketAddr::from_str(trimmed) {
        if addr.port() == 0 {
            return Err("DNS 服务器端口应为 1–65535 之间的整数".into());
        }
        return Ok(Some((trimmed.to_owned(), Some(addr))));
    }
    Err("DNS 服务器应为有效的 IP 地址（如 223.5.5.5 或 8.8.8.8:53）".into())
}

fn normalize_record_types(value: Option<Vec<String>>) -> Vec<String> {
    let mut list: Vec<String> = value
        .unwrap_or_default()
        .into_iter()
        .map(|item| item.trim().to_ascii_uppercase())
        .filter(|item| matches!(item.as_str(), "A" | "AAAA" | "CNAME" | "MX" | "TXT"))
        .collect();
    list.sort();
    list.dedup();
    if list.is_empty() {
        return vec![
            "A".into(),
            "AAAA".into(),
            "CNAME".into(),
            "MX".into(),
            "TXT".into(),
        ];
    }
    list
}

fn parse_host_override(
    value: Option<String>,
    label: &str,
    allow_port: bool,
) -> Result<Option<String>, String> {
    let Some(raw) = value else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.len() > 255
        || trimmed.contains("://")
        || trimmed.contains('/')
        || trimmed.contains('?')
        || trimmed.contains('#')
        || trimmed
            .chars()
            .any(|ch| ch.is_whitespace() || ch.is_control())
    {
        return Err(format!("{label}格式无效"));
    }
    let valid = if trimmed.starts_with('[') {
        let inner = trimmed.trim_start_matches('[');
        match inner.split_once(']') {
            Some((host, tail)) => {
                IpAddr::from_str(host).is_ok()
                    && (tail.is_empty()
                        || (allow_port
                            && tail.strip_prefix(':').is_some_and(|port| {
                                !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit())
                            })))
            }
            None => false,
        }
    } else if trimmed.contains(':') {
        if IpAddr::from_str(trimmed).is_ok() {
            true
        } else if allow_port {
            trimmed
                .rsplit_once(':')
                .map(|(host, port)| {
                    !host.contains(':')
                        && !host.is_empty()
                        && !port.is_empty()
                        && port.bytes().all(|b| b.is_ascii_digit())
                        && host
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b".-_".contains(&b))
                })
                .unwrap_or(false)
        } else {
            false
        }
    } else {
        !trimmed.starts_with('-')
            && trimmed
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b".-_".contains(&byte))
    };
    if !valid {
        return Err(format!("{label}格式无效"));
    }
    Ok(Some(trimmed.to_owned()))
}

impl ProbeOptions {
    #[allow(clippy::too_many_arguments)]
    fn from_args(
        timeout_ms: Option<u64>,
        method: Option<String>,
        ip_family: Option<String>,
        dns_server: Option<String>,
        record_types: Option<Vec<String>>,
        samples: Option<u32>,
        checks: Option<Vec<String>>,
        host_header: Option<String>,
        sni: Option<String>,
    ) -> Result<Self, String> {
        let timeout = Duration::from_millis(
            timeout_ms
                .unwrap_or(DEFAULT_TIMEOUT_MS)
                .clamp(MIN_TIMEOUT_MS, MAX_TIMEOUT_MS),
        );
        let method = match method
            .as_deref()
            .map(str::trim)
            .map(str::to_ascii_uppercase)
            .as_deref()
        {
            Some("HEAD") => reqwest::Method::HEAD,
            _ => reqwest::Method::GET,
        };
        let family_arg = ip_family
            .as_deref()
            .map(str::trim)
            .map(str::to_ascii_lowercase);
        let (ip_family, dual_stack) = match family_arg.as_deref() {
            Some("ipv4") => (IpFamily::V4, false),
            Some("ipv6") => (IpFamily::V6, false),
            Some("both") => (IpFamily::Auto, true),
            _ => (IpFamily::Auto, false),
        };
        let (dns_server, dns_server_addr) = match parse_dns_server(dns_server)? {
            Some((label, addr)) => (Some(label), addr),
            None => (None, None),
        };
        let record_types = normalize_record_types(record_types);
        let samples = samples.unwrap_or(3).clamp(1, MAX_HTTP_SAMPLES);
        let checks = Checks::from_args(checks);
        let host_header = parse_host_override(host_header, "Host 头", true)?;
        let sni = parse_host_override(sni, "SNI", false)?;
        Ok(Self {
            timeout,
            method,
            ip_family,
            dual_stack,
            https_only: false,
            dns_server,
            dns_server_addr,
            record_types,
            samples,
            checks,
            host_header,
            sni,
        })
    }
}

fn round_two(value: f64) -> f64 {
    (value * 100.0).round() / 100.0
}

fn round_ms(duration: Duration) -> f64 {
    round_two(duration.as_secs_f64() * 1000.0)
}

fn bracket_host(host: &str) -> String {
    if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]")
    } else {
        host.to_owned()
    }
}

fn sanitize_path(raw: &str) -> Result<String, String> {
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

fn normalize_target(input: &str) -> Result<(String, Option<u16>, String), String> {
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

fn address_for(host: &str, port: u16) -> String {
    if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    }
}

fn tcp_message(error: &std::io::Error) -> String {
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

async fn tcp_probe(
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

async fn tcp_probe_ip(ip: IpAddr, port: u16, timeout_duration: Duration) -> ProbeEndpoint {
    tcp_probe("", port, Some(ip), timeout_duration).await
}

// ---------------------------------------------------------------------------
// DNS
// ---------------------------------------------------------------------------

fn next_dns_id() -> u16 {
    static NEXT: AtomicU16 = AtomicU16::new(0x1000);
    NEXT.fetch_add(1, Ordering::Relaxed)
}

fn encode_dns_name(name: &str, out: &mut Vec<u8>) {
    for label in name.trim_end_matches('.').split('.') {
        if label.is_empty() {
            continue;
        }
        let bytes = label.as_bytes();
        let len = bytes.len().min(63);
        out.push(len as u8);
        out.extend_from_slice(&bytes[..len]);
    }
    out.push(0);
}

fn build_dns_query(id: u16, name: &str, qtype: u16) -> Vec<u8> {
    let mut out = Vec::with_capacity(64);
    out.extend_from_slice(&id.to_be_bytes());
    out.extend_from_slice(&0x0100u16.to_be_bytes());
    out.extend_from_slice(&1u16.to_be_bytes());
    out.extend_from_slice(&[0, 0, 0, 0, 0, 0]);
    encode_dns_name(name, &mut out);
    out.extend_from_slice(&qtype.to_be_bytes());
    out.extend_from_slice(&1u16.to_be_bytes());
    out
}

struct DnsAnswer {
    record_type: String,
    name: String,
    value: String,
    ttl: u32,
}

struct ParsedDns {
    rcode: u8,
    truncated: bool,
    answers: Vec<DnsAnswer>,
}

fn parse_dns_name(data: &[u8], offset: usize) -> Option<(String, usize)> {
    let mut labels = Vec::new();
    let mut pos = offset;
    let mut end_offset = None;
    let mut jumps = 0;
    loop {
        let len = *data.get(pos)?;
        if len == 0 {
            if end_offset.is_none() {
                end_offset = Some(pos + 1);
            }
            break;
        }
        if len & 0xC0 == 0xC0 {
            let pointer = ((len as usize & 0x3F) << 8) | *data.get(pos + 1)? as usize;
            if end_offset.is_none() {
                end_offset = Some(pos + 2);
            }
            jumps += 1;
            if jumps > 20 {
                return None;
            }
            pos = pointer;
            continue;
        }
        if len & 0xC0 != 0 {
            return None;
        }
        let start = pos + 1;
        let end = start + len as usize;
        let label = data.get(start..end)?;
        labels.push(String::from_utf8_lossy(label).into_owned());
        pos = end;
        if labels.len() > 64 {
            return None;
        }
    }
    Some((labels.join("."), end_offset?))
}

fn parse_txt_rdata(rdata: &[u8]) -> Option<String> {
    if rdata.is_empty() {
        return None;
    }
    let mut pos = 0;
    let mut out = String::new();
    while pos < rdata.len() {
        let len = rdata[pos] as usize;
        pos += 1;
        let end = pos.checked_add(len)?;
        let part = rdata.get(pos..end)?;
        out.push_str(&String::from_utf8_lossy(part));
        pos = end;
    }
    Some(out)
}

fn parse_dns_response(data: &[u8], id: u16) -> Result<ParsedDns, String> {
    if data.len() < 12 {
        return Err("DNS 响应过短".into());
    }
    let resp_id = u16::from_be_bytes([data[0], data[1]]);
    if resp_id != id {
        return Err("DNS 响应 ID 不匹配".into());
    }
    let flags = u16::from_be_bytes([data[2], data[3]]);
    let rcode = (flags & 0x000F) as u8;
    let truncated = flags & 0x0200 != 0;
    let qdcount = u16::from_be_bytes([data[4], data[5]]) as usize;
    let ancount = u16::from_be_bytes([data[6], data[7]]) as usize;
    let mut pos = 12;
    for _ in 0..qdcount {
        let (_, next) = parse_dns_name(data, pos).ok_or_else(|| "DNS 问题区解析失败".to_owned())?;
        pos = next + 4;
        if pos > data.len() {
            return Err("DNS 响应格式无效".into());
        }
    }
    let mut answers = Vec::new();
    for _ in 0..ancount {
        let (name, next) =
            parse_dns_name(data, pos).ok_or_else(|| "DNS 答案名称解析失败".to_owned())?;
        pos = next;
        let header = data
            .get(pos..pos + 10)
            .ok_or_else(|| "DNS 答案不完整".to_owned())?;
        let rtype = u16::from_be_bytes([header[0], header[1]]);
        let ttl = u32::from_be_bytes([header[4], header[5], header[6], header[7]]);
        let rdlen = u16::from_be_bytes([header[8], header[9]]) as usize;
        pos += 10;
        let rdata_start = pos;
        let rdata_end = pos + rdlen;
        if rdata_end > data.len() {
            return Err("DNS 答案数据不完整".into());
        }
        let value = match rtype {
            DNS_TYPE_A if rdlen == 4 => Some(
                Ipv4Addr::new(
                    data[rdata_start],
                    data[rdata_start + 1],
                    data[rdata_start + 2],
                    data[rdata_start + 3],
                )
                .to_string(),
            ),
            DNS_TYPE_AAAA if rdlen == 16 => {
                let mut bytes = [0u8; 16];
                bytes.copy_from_slice(&data[rdata_start..rdata_end]);
                Some(Ipv6Addr::from(bytes).to_string())
            }
            DNS_TYPE_CNAME => parse_dns_name(data, rdata_start).map(|(value, _)| value),
            DNS_TYPE_MX if rdlen >= 3 => {
                let preference = u16::from_be_bytes([data[rdata_start], data[rdata_start + 1]]);
                parse_dns_name(data, rdata_start + 2).map(|(exchange, _)| {
                    if exchange.is_empty() {
                        format!("{preference} .")
                    } else {
                        format!("{preference} {exchange}")
                    }
                })
            }
            DNS_TYPE_TXT => parse_txt_rdata(&data[rdata_start..rdata_end]),
            _ => None,
        };
        if let Some(value) = value {
            let record_type = match rtype {
                DNS_TYPE_A => "A",
                DNS_TYPE_AAAA => "AAAA",
                DNS_TYPE_CNAME => "CNAME",
                DNS_TYPE_MX => "MX",
                DNS_TYPE_TXT => "TXT",
                _ => "OTHER",
            };
            answers.push(DnsAnswer {
                record_type: record_type.to_owned(),
                name,
                value,
                ttl,
            });
        }
        pos = rdata_end;
    }
    Ok(ParsedDns {
        rcode,
        truncated,
        answers,
    })
}

async fn dns_query_tcp(
    server: SocketAddr,
    query: &[u8],
    id: u16,
    timeout_duration: Duration,
) -> Result<ParsedDns, String> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut stream = timeout(timeout_duration, tokio::net::TcpStream::connect(server))
        .await
        .map_err(|_| "DNS TCP 连接超时".to_owned())?
        .map_err(|error| format!("DNS TCP 连接失败：{error}"))?;
    let mut framed = Vec::with_capacity(query.len() + 2);
    framed.extend_from_slice(&(query.len() as u16).to_be_bytes());
    framed.extend_from_slice(query);
    timeout(timeout_duration, stream.write_all(&framed))
        .await
        .map_err(|_| "DNS TCP 请求超时".to_owned())?
        .map_err(|error| format!("DNS TCP 请求失败：{error}"))?;
    let mut len_buf = [0u8; 2];
    timeout(timeout_duration, stream.read_exact(&mut len_buf))
        .await
        .map_err(|_| "DNS TCP 响应超时".to_owned())?
        .map_err(|error| format!("DNS TCP 响应失败：{error}"))?;
    let len = u16::from_be_bytes(len_buf) as usize;
    let mut response = vec![0u8; len];
    timeout(timeout_duration, stream.read_exact(&mut response))
        .await
        .map_err(|_| "DNS TCP 响应超时".to_owned())?
        .map_err(|error| format!("DNS TCP 响应失败：{error}"))?;
    parse_dns_response(&response, id)
}

async fn dns_query(
    server: SocketAddr,
    name: &str,
    qtype: u16,
    timeout_duration: Duration,
) -> Result<ParsedDns, String> {
    let id = next_dns_id();
    let query = build_dns_query(id, name, qtype);
    let bind = if server.is_ipv6() {
        "[::]:0"
    } else {
        "0.0.0.0:0"
    };
    let socket = tokio::net::UdpSocket::bind(bind)
        .await
        .map_err(|error| format!("无法创建 DNS 套接字：{error}"))?;
    socket
        .connect(server)
        .await
        .map_err(|error| format!("无法连接 DNS 服务器：{error}"))?;
    socket
        .send(&query)
        .await
        .map_err(|error| format!("DNS 请求发送失败：{error}"))?;
    let mut buf = [0u8; 4096];
    let parsed = match timeout(timeout_duration, socket.recv(&mut buf)).await {
        Ok(Ok(size)) => parse_dns_response(&buf[..size], id)?,
        Ok(Err(error)) => return Err(format!("DNS 响应接收失败：{error}")),
        Err(_) => return Err("DNS 查询超时".into()),
    };
    if parsed.truncated {
        return dns_query_tcp(server, &query, id, timeout_duration).await;
    }
    Ok(parsed)
}

#[tauri::command]
pub async fn compare_dns(host: String) -> Result<Vec<serde_json::Value>, String> {
    let name = host.trim().trim_end_matches('.').to_ascii_lowercase();
    if name.len() > 253
        || !name.contains('.')
        || name.parse::<IpAddr>().is_ok()
        || name.split('.').any(|l| {
            l.is_empty()
                || l.len() > 63
                || l.starts_with('-')
                || l.ends_with('-')
                || !l.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
    {
        return Err("请输入完整公网域名，不含协议和路径".into());
    }
    let name = &name;
    Ok(futures_util::future::join_all(["223.5.5.5","119.29.29.29","1.1.1.1","8.8.8.8"].map(|server|async move{
        let addr=SocketAddr::new(server.parse().unwrap(),53);
        let start=Instant::now();
        let query=|kind|dns_query(addr,name,kind,Duration::from_secs(3));
        let (a,aaaa)=tokio::join!(query(1),query(28));
        let mut answers=Vec::new();
        let mut errors=Vec::new();
        for (typ,reply) in [("A",a),("AAAA",aaaa)]{
            match reply {
                Ok(d) if d.rcode==0=>answers.extend(d.answers.into_iter().filter(|r|r.record_type==typ).map(|r|r.value)),
                Ok(d)=>errors.push(format!("{typ} 返回代码 {}",d.rcode)),
                Err(e)=>errors.push(format!("{typ} {e}"))
            }
        }
        answers.sort();answers.dedup();
        serde_json::json!({"server":server,"addresses":answers,"errors":errors,"ms":start.elapsed().as_secs_f64()*1000.})
    })).await)
}

#[cfg(any(windows, test))]
fn parse_ipconfig_dns_output(text: &str) -> Vec<IpAddr> {
    let mut result: Vec<IpAddr> = Vec::new();
    let mut collecting = false;
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            collecting = false;
            continue;
        }
        let lower = trimmed.to_ascii_lowercase();
        let is_dns_label = (lower.contains("dns")
            && !lower.contains("suffix")
            && !lower.contains("netbios")
            && !lower.contains("adapter"))
            || trimmed.contains("DNS 服务器");
        if is_dns_label && trimmed.contains(':') {
            if let Some((_, value)) = trimmed.split_once(':') {
                collecting = true;
                for token in value.split_whitespace() {
                    if let Ok(ip) = IpAddr::from_str(token) {
                        if !result.contains(&ip) {
                            result.push(ip);
                        }
                    }
                }
                continue;
            }
        }
        if collecting {
            let tokens: Vec<&str> = trimmed.split_whitespace().collect();
            if !tokens.is_empty() && tokens.iter().all(|token| IpAddr::from_str(token).is_ok()) {
                for token in tokens {
                    if let Ok(ip) = IpAddr::from_str(token) {
                        if !result.contains(&ip) {
                            result.push(ip);
                        }
                    }
                }
            } else {
                collecting = false;
            }
        }
    }
    result
}

#[cfg(any(unix, test))]
fn parse_resolv_conf(text: &str) -> Vec<IpAddr> {
    let mut result: Vec<IpAddr> = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('#') || trimmed.starts_with(';') {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        if parts.next() == Some("nameserver") {
            if let Some(ip) = parts.next().and_then(|token| IpAddr::from_str(token).ok()) {
                if !result.contains(&ip) {
                    result.push(ip);
                }
            }
        }
    }
    result
}

#[cfg(windows)]
async fn discover_system_dns_servers() -> Vec<IpAddr> {
    let mut command = hidden_command("ipconfig");
    command.arg("/all").kill_on_drop(true);
    match command.output().await {
        Ok(output) => parse_ipconfig_dns_output(&decode_oem_output(&output.stdout)),
        Err(_) => Vec::new(),
    }
}

#[cfg(unix)]
async fn discover_system_dns_servers() -> Vec<IpAddr> {
    std::fs::read_to_string("/etc/resolv.conf")
        .map(|text| parse_resolv_conf(&text))
        .unwrap_or_default()
}

#[cfg(not(any(windows, unix)))]
async fn discover_system_dns_servers() -> Vec<IpAddr> {
    Vec::new()
}

async fn system_dns_servers() -> Vec<IpAddr> {
    type ServerCache = Mutex<Option<(Instant, Vec<IpAddr>)>>;
    static CACHE: OnceLock<ServerCache> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some((at, list)) = guard.as_ref() {
            if at.elapsed() < Duration::from_secs(30) {
                return list.clone();
            }
        }
    }
    let list = discover_system_dns_servers().await;
    if let Ok(mut guard) = cache.lock() {
        *guard = Some((Instant::now(), list.clone()));
    }
    list
}

async fn resolve_host_addresses(host: &str, timeout_duration: Duration) -> Vec<String> {
    if IpAddr::from_str(host).is_ok() {
        return vec![host.to_owned()];
    }
    match timeout(timeout_duration, tokio::net::lookup_host((host, 0))).await {
        Ok(Ok(addresses)) => {
            let mut list: Vec<String> = addresses.map(|address| address.ip().to_string()).collect();
            list.sort();
            list.dedup();
            list
        }
        _ => Vec::new(),
    }
}

fn dns_type_code(record_type: &str) -> Option<u16> {
    match record_type {
        "A" => Some(DNS_TYPE_A),
        "AAAA" => Some(DNS_TYPE_AAAA),
        "CNAME" => Some(DNS_TYPE_CNAME),
        "MX" => Some(DNS_TYPE_MX),
        "TXT" => Some(DNS_TYPE_TXT),
        _ => None,
    }
}

async fn dns_probe(host: &str, options: &ProbeOptions) -> DnsInfo {
    if IpAddr::from_str(host).is_ok() {
        let family = if host.contains(':') { "AAAA" } else { "A" };
        let records = if options
            .record_types
            .iter()
            .any(|item| item == family || item == "CNAME" || item == "MX" || item == "TXT")
        {
            vec![DnsRecord {
                record_type: family.to_owned(),
                name: host.to_owned(),
                value: host.to_owned(),
                ttl: None,
            }]
        } else {
            Vec::new()
        };
        return DnsInfo {
            resolved: true,
            addresses: vec![host.to_owned()],
            latency_ms: Some(0.0),
            message: None,
            server: Some("本机 IP".into()),
            records,
            cname_chain: Vec::new(),
            used_types: options.record_types.clone(),
            skipped: false,
        };
    }

    let (server_addr, server_label) = match options.dns_server_addr {
        Some(addr) => (
            Some(addr),
            Some(
                options
                    .dns_server
                    .clone()
                    .unwrap_or_else(|| addr.to_string()),
            ),
        ),
        None => {
            let chosen = system_dns_servers().await.into_iter().find(|ip| {
                !ip.is_unspecified() && !matches!(ip, IpAddr::V6(v6) if v6.is_unicast_link_local())
            });
            match chosen {
                Some(ip) => (
                    Some(SocketAddr::new(ip, 53)),
                    Some(format!("系统默认（{ip}）")),
                ),
                None => (None, Some("系统默认".into())),
            }
        }
    };

    let Some(server) = server_addr else {
        return dns_probe_lookup_fallback(host, options, server_label).await;
    };

    let started = Instant::now();
    let deadline = started + options.timeout;
    let selected: HashSet<&str> = options.record_types.iter().map(String::as_str).collect();
    let mut query_types: Vec<u16> = vec![DNS_TYPE_A, DNS_TYPE_AAAA];
    for name in ["CNAME", "MX", "TXT", "A", "AAAA"] {
        if selected.contains(name) {
            if let Some(code) = dns_type_code(name) {
                if !query_types.contains(&code) {
                    query_types.push(code);
                }
            }
        }
    }
    let mut addresses: Vec<String> = Vec::new();
    let mut records: Vec<DnsRecord> = Vec::new();
    let mut cname_chain: Vec<String> = Vec::new();
    let mut errors: Vec<String> = Vec::new();
    let mut first_latency: Option<f64> = None;
    let mut nxdomain = false;

    for (index, qtype) in query_types.iter().enumerate() {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            errors.push("DNS 查询超时".into());
            break;
        }
        let query_started = Instant::now();
        let result = dns_query(server, host, *qtype, remaining.min(Duration::from_secs(3))).await;
        if index == 0 {
            first_latency = Some(round_ms(query_started.elapsed()));
        }
        match result {
            Ok(parsed) => {
                if parsed.rcode == 3 {
                    nxdomain = true;
                    errors.push("域名不存在（NXDOMAIN）".into());
                    break;
                }
                if parsed.rcode != 0 {
                    errors.push(format!("DNS 查询失败（RCODE {}）", parsed.rcode));
                    continue;
                }
                for answer in parsed.answers {
                    match answer.record_type.as_str() {
                        "CNAME" => {
                            if !cname_chain.contains(&answer.value) {
                                cname_chain.push(answer.value.clone());
                            }
                            if selected.contains("CNAME") {
                                push_dns_record(
                                    &mut records,
                                    DnsRecord {
                                        record_type: "CNAME".into(),
                                        name: answer.name,
                                        value: answer.value,
                                        ttl: Some(answer.ttl),
                                    },
                                );
                            }
                        }
                        "A" | "AAAA" => {
                            if !addresses.contains(&answer.value) {
                                addresses.push(answer.value.clone());
                            }
                            if selected.contains(answer.record_type.as_str()) {
                                push_dns_record(
                                    &mut records,
                                    DnsRecord {
                                        record_type: answer.record_type,
                                        name: answer.name,
                                        value: answer.value,
                                        ttl: Some(answer.ttl),
                                    },
                                );
                            }
                        }
                        "MX" | "TXT" if selected.contains(answer.record_type.as_str()) => {
                            push_dns_record(
                                &mut records,
                                DnsRecord {
                                    record_type: answer.record_type,
                                    name: answer.name,
                                    value: answer.value,
                                    ttl: Some(answer.ttl),
                                },
                            );
                        }
                        _ => {}
                    }
                }
            }
            Err(error) => {
                errors.push(error);
                if index == 0 && addresses.is_empty() && records.is_empty() {
                    break;
                }
            }
        }
    }

    // 递归服务器只返回 CNAME 时，继续解析规范名。
    if addresses.is_empty() && !nxdomain {
        let mut target = cname_chain.last().cloned();
        for _ in 0..2 {
            let Some(name) = target.clone() else { break };
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                break;
            }
            let mut found = false;
            for qtype in [DNS_TYPE_A, DNS_TYPE_AAAA] {
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    break;
                }
                if let Ok(parsed) =
                    dns_query(server, &name, qtype, remaining.min(Duration::from_secs(3))).await
                {
                    if parsed.rcode == 0 {
                        for answer in parsed.answers {
                            if answer.record_type == "A" || answer.record_type == "AAAA" {
                                found = true;
                                if !addresses.contains(&answer.value) {
                                    addresses.push(answer.value.clone());
                                }
                                if selected.contains(answer.record_type.as_str()) {
                                    push_dns_record(
                                        &mut records,
                                        DnsRecord {
                                            record_type: answer.record_type,
                                            name: answer.name,
                                            value: answer.value,
                                            ttl: Some(answer.ttl),
                                        },
                                    );
                                }
                            } else if answer.record_type == "CNAME"
                                && !cname_chain.contains(&answer.value)
                            {
                                cname_chain.push(answer.value.clone());
                            }
                        }
                    }
                }
            }
            if found {
                break;
            }
            target = cname_chain.last().cloned().filter(|value| value != &name);
        }
    }

    // 系统 DNS 未返回地址时回退到系统解析（支持 hosts 文件、搜索域等）。
    if addresses.is_empty() && options.dns_server_addr.is_none() && !nxdomain {
        let fallback = resolve_host_addresses(host, options.timeout).await;
        if !fallback.is_empty() {
            for address in &fallback {
                if !addresses.contains(address) {
                    addresses.push(address.clone());
                }
                if let Ok(ip) = IpAddr::from_str(address) {
                    let record_type = if ip.is_ipv4() { "A" } else { "AAAA" };
                    if selected.contains(record_type) {
                        push_dns_record(
                            &mut records,
                            DnsRecord {
                                record_type: record_type.to_owned(),
                                name: host.to_owned(),
                                value: address.clone(),
                                ttl: None,
                            },
                        );
                    }
                }
            }
            errors.clear();
        }
    }

    addresses.sort();
    addresses.dedup();
    let resolved = !addresses.is_empty() || !records.is_empty();
    let message = if resolved {
        None
    } else if errors.is_empty() {
        Some("未解析到地址".into())
    } else {
        Some(errors.join("；"))
    };
    DnsInfo {
        resolved,
        addresses,
        latency_ms: first_latency,
        message,
        server: server_label,
        records,
        cname_chain,
        used_types: options.record_types.clone(),
        skipped: false,
    }
}

fn push_dns_record(records: &mut Vec<DnsRecord>, record: DnsRecord) {
    let exists = records.iter().any(|item| {
        item.record_type == record.record_type
            && item.name == record.name
            && item.value == record.value
    });
    if !exists {
        records.push(record);
    }
}

async fn dns_probe_lookup_fallback(
    host: &str,
    options: &ProbeOptions,
    server_label: Option<String>,
) -> DnsInfo {
    let started = Instant::now();
    match timeout(options.timeout, tokio::net::lookup_host((host, 0))).await {
        Ok(Ok(addresses)) => {
            let mut list: Vec<String> = addresses.map(|address| address.ip().to_string()).collect();
            list.sort();
            list.dedup();
            let latency_ms = Some(round_ms(started.elapsed()));
            let selected: HashSet<&str> = options.record_types.iter().map(String::as_str).collect();
            let mut records = Vec::new();
            for address in &list {
                if let Ok(ip) = IpAddr::from_str(address) {
                    let record_type = if ip.is_ipv4() { "A" } else { "AAAA" };
                    if selected.contains(record_type) {
                        push_dns_record(
                            &mut records,
                            DnsRecord {
                                record_type: record_type.to_owned(),
                                name: host.to_owned(),
                                value: address.clone(),
                                ttl: None,
                            },
                        );
                    }
                }
            }
            if list.is_empty() {
                DnsInfo {
                    resolved: false,
                    addresses: list,
                    latency_ms,
                    message: Some("未解析到地址".into()),
                    server: server_label,
                    records,
                    cname_chain: Vec::new(),
                    used_types: options.record_types.clone(),
                    skipped: false,
                }
            } else {
                DnsInfo {
                    resolved: true,
                    addresses: list,
                    latency_ms,
                    message: None,
                    server: server_label,
                    records,
                    cname_chain: Vec::new(),
                    used_types: options.record_types.clone(),
                    skipped: false,
                }
            }
        }
        Ok(Err(error)) => DnsInfo {
            resolved: false,
            addresses: Vec::new(),
            latency_ms: Some(round_ms(started.elapsed())),
            message: Some(friendly_dns_error(&error)),
            server: server_label,
            records: Vec::new(),
            cname_chain: Vec::new(),
            used_types: options.record_types.clone(),
            skipped: false,
        },
        Err(_) => DnsInfo {
            resolved: false,
            addresses: Vec::new(),
            latency_ms: None,
            message: Some("DNS 解析超时".into()),
            server: server_label,
            records: Vec::new(),
            cname_chain: Vec::new(),
            used_types: options.record_types.clone(),
            skipped: false,
        },
    }
}

fn friendly_dns_error(error: &std::io::Error) -> String {
    let raw = error.to_string();
    let lower = raw.to_lowercase();
    if lower.contains("no such host")
        || lower.contains("failed to lookup")
        || lower.contains("name or service not known")
    {
        "域名无法解析".into()
    } else if lower.contains("timed out") || lower.contains("timeout") {
        "DNS 解析超时".into()
    } else {
        format!("DNS 解析失败：{raw}")
    }
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

fn friendly_http_text(raw: &str) -> String {
    let lower = raw.to_lowercase();
    if lower.contains("certificate") || lower.contains("tls") || lower.contains("ssl") {
        return "TLS 证书校验失败：证书无效、已过期或域名不匹配".into();
    }
    if lower.contains("dns") || lower.contains("resolve") || lower.contains("failed to lookup") {
        return "DNS 解析失败：无法解析主机".into();
    }
    if lower.contains("connection refused") {
        return "连接被拒绝".into();
    }
    if lower.contains("connection reset") {
        return "连接被重置".into();
    }
    if lower.contains("unexpected eof") || lower.contains("closed before message completed") {
        return "连接被对方关闭".into();
    }
    if lower.contains("timed out") || lower.contains("timeout") {
        return "请求超时".into();
    }
    let brief: String = raw.chars().take(160).collect();
    format!("网络请求失败：{brief}")
}

fn http_error_message(error: reqwest::Error) -> String {
    if error.is_timeout() {
        return "请求超时".into();
    }
    friendly_http_text(&error.without_url().to_string())
}

fn truncate_chars(value: &str, limit: usize) -> String {
    value.chars().take(limit).collect()
}

fn http_version_label(version: reqwest::Version) -> String {
    match version {
        reqwest::Version::HTTP_09 => "HTTP/0.9",
        reqwest::Version::HTTP_10 => "HTTP/1.0",
        reqwest::Version::HTTP_11 => "HTTP/1.1",
        reqwest::Version::HTTP_2 => "HTTP/2",
        reqwest::Version::HTTP_3 => "HTTP/3",
        _ => "HTTP",
    }
    .to_owned()
}

fn build_http_client(resolve: Option<(&str, SocketAddr)>) -> reqwest::Client {
    let mut builder = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .user_agent("YBox/0.1");
    if let Some((host, address)) = resolve {
        builder = builder.resolve(host, address);
    }
    builder.build().unwrap_or_else(|_| reqwest::Client::new())
}

fn shared_http_client() -> reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| build_http_client(None)).clone()
}

fn decode_basic_entities(raw: &str) -> String {
    raw.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
}

fn extract_html_title(html: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let start = lower.find("<title")?;
    let after = &html[start..];
    let open_end = after.find('>')? + 1;
    let rest = &after[open_end..];
    let rest_lower = rest.to_ascii_lowercase();
    let end = rest_lower.find("</title")?;
    let raw = rest[..end].trim();
    if raw.is_empty() {
        return None;
    }
    let decoded = decode_basic_entities(raw);
    let collapsed = decoded.split_whitespace().collect::<Vec<_>>().join(" ");
    let brief = truncate_chars(&collapsed, 200);
    if brief.is_empty() {
        None
    } else {
        Some(brief)
    }
}

fn collect_headers(headers: &reqwest::header::HeaderMap) -> Vec<HttpHeader> {
    headers
        .iter()
        .filter(|(name, _)| {
            !matches!(
                name.as_str(),
                "set-cookie" | "set-cookie2" | "authorization" | "proxy-authorization" | "location"
            ) && !["token", "secret", "api-key", "session"]
                .iter()
                .any(|p| name.as_str().contains(p))
        })
        .take(MAX_HEADERS)
        .map(|(name, value)| HttpHeader {
            name: name.as_str().to_owned(),
            value: truncate_chars(
                &String::from_utf8_lossy(value.as_bytes()),
                MAX_HEADER_VALUE_CHARS,
            ),
        })
        .collect()
}

fn header_value(headers: &[HttpHeader], name: &str) -> Option<String> {
    headers
        .iter()
        .find(|item| item.name.eq_ignore_ascii_case(name))
        .map(|item| item.value.clone())
}

fn latency_stats(values: &[f64]) -> LatencyStats {
    if values.is_empty() {
        return LatencyStats::default();
    }
    let min = values.iter().copied().fold(f64::INFINITY, f64::min);
    let max = values.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let avg = values.iter().sum::<f64>() / values.len() as f64;
    let jitter = if values.len() > 1 {
        let delta: f64 = values
            .windows(2)
            .map(|pair| (pair[1] - pair[0]).abs())
            .sum();
        Some(round_two(delta / (values.len() - 1) as f64))
    } else {
        None
    };
    LatencyStats {
        samples: values.len() as u32,
        min_ms: Some(round_two(min)),
        avg_ms: Some(round_two(avg)),
        max_ms: Some(round_two(max)),
        jitter_ms: jitter,
    }
}

#[derive(Clone)]
struct HttpSettings {
    method: reqwest::Method,
    timeout: Duration,
    samples: u32,
    host_header: Option<String>,
    read_body: bool,
}

struct HttpRoundOutcome {
    status: u16,
    version: String,
    headers: Vec<HttpHeader>,
    server: Option<String>,
    content_type: Option<String>,
    remote_ip: Option<String>,
    title: Option<String>,
    final_url: String,
    redirects: Vec<RedirectHop>,
    ttfb_ms: f64,
    total_ms: f64,
}

async fn read_response_title(mut response: reqwest::Response) -> Option<String> {
    let mut buffer: Vec<u8> = Vec::new();
    while buffer.len() < BODY_PREFIX_LIMIT {
        match response.chunk().await {
            Ok(Some(chunk)) => {
                let remaining = BODY_PREFIX_LIMIT - buffer.len();
                buffer.extend_from_slice(&chunk[..chunk.len().min(remaining)]);
            }
            Ok(None) => break,
            Err(_) => break,
        }
    }
    let text = String::from_utf8_lossy(&buffer);
    extract_html_title(&text)
}

async fn http_round(
    client: &reqwest::Client,
    url: &str,
    settings: &HttpSettings,
    follow_redirects: bool,
) -> Result<HttpRoundOutcome, (String, String, Vec<RedirectHop>)> {
    let mut current = url.to_owned();
    let mut redirects = Vec::new();
    let max_redirects = if follow_redirects { 5 } else { 0 };
    loop {
        let started = Instant::now();
        let mut builder = client
            .request(settings.method.clone(), &current)
            .timeout(settings.timeout);
        if let Some(host) = settings
            .host_header
            .as_deref()
            .filter(|_| redirects.is_empty())
        {
            builder = builder.header(reqwest::header::HOST, host);
        }
        let response = match builder.send().await {
            Ok(response) => response,
            Err(error) => return Err((http_error_message(error), current, redirects)),
        };
        let ttfb_ms = round_ms(started.elapsed());
        let status = response.status().as_u16();
        let version = http_version_label(response.version());
        let headers = collect_headers(response.headers());
        let location = response
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned);
        let server = header_value(&headers, "server");
        let content_type = header_value(&headers, "content-type");
        let remote_ip = response.remote_addr().map(|addr| addr.ip().to_string());
        if follow_redirects && (300..400).contains(&status) {
            if let Some(location_value) = location.clone() {
                if redirects.len() < max_redirects {
                    if let Ok(base) = Url::parse(&current) {
                        if let Ok(next) = base.join(&location_value) {
                            if base.scheme() == "https" && next.scheme() == "http"
                                || !next.username().is_empty()
                                || next.password().is_some()
                            {
                                return Err(("已阻止不安全的重定向".into(), current, redirects));
                            }
                            if matches!(next.scheme(), "http" | "https") {
                                redirects.push(RedirectHop {
                                    url: current.clone(),
                                    status,
                                    location: Some(location_value),
                                });
                                current = next.to_string();
                                continue;
                            }
                        }
                    }
                } else {
                    return Err(("重定向次数过多".into(), current, redirects));
                }
            }
        }
        let should_read = settings.read_body
            && settings.method == reqwest::Method::GET
            && content_type
                .as_deref()
                .map(|value| {
                    let lower = value.to_ascii_lowercase();
                    lower.contains("html") || lower.contains("xml")
                })
                .unwrap_or(true);
        let title = if should_read {
            read_response_title(response).await
        } else {
            None
        };
        let total_ms = round_ms(started.elapsed());
        return Ok(HttpRoundOutcome {
            status,
            version,
            headers,
            server,
            content_type,
            remote_ip,
            title,
            final_url: current,
            redirects,
            ttfb_ms,
            total_ms,
        });
    }
}

async fn http_probe(client: &reqwest::Client, url: String, settings: &HttpSettings) -> HttpProbe {
    let first = match http_round(client, &url, settings, true).await {
        Ok(outcome) => outcome,
        Err((message, final_url, redirects)) => {
            return HttpProbe::failed(message, final_url, redirects);
        }
    };
    let mut ttfb_samples = vec![first.ttfb_ms];
    if settings.samples > 1 {
        let single = HttpSettings {
            samples: 1,
            read_body: false,
            ..settings.clone()
        };
        for _ in 1..settings.samples {
            match http_round(client, &first.final_url, &single, true).await {
                Ok(outcome) => ttfb_samples.push(outcome.ttfb_ms),
                Err(_) => break,
            }
        }
    }
    let stats = if settings.samples > 1 {
        Some(latency_stats(&ttfb_samples))
    } else {
        None
    };
    let latency_ms = if ttfb_samples.len() > 1 {
        round_two(ttfb_samples.iter().sum::<f64>() / ttfb_samples.len() as f64)
    } else {
        first.ttfb_ms
    };
    HttpProbe {
        endpoint: ProbeEndpoint {
            reachable: true,
            latency_ms: Some(latency_ms),
            status: Some(first.status),
            message: None,
            skipped: false,
        },
        final_url: Some(first.final_url),
        redirects: first.redirects,
        server: first.server,
        content_type: first.content_type,
        http_version: Some(first.version),
        remote_ip: first.remote_ip,
        title: first.title,
        headers: first.headers,
        timings: Some(HttpTimings {
            dns_ms: None,
            tcp_ms: None,
            tls_ms: None,
            ttfb_ms: Some(first.ttfb_ms),
            total_ms: Some(first.total_ms),
        }),
        stats,
        tls: None,
    }
}

fn fill_timings(
    probe: &mut HttpProbe,
    dns_ms: Option<f64>,
    tcp_ms: Option<f64>,
    tls_ms: Option<f64>,
) {
    if let Some(timings) = probe.timings.as_mut() {
        timings.dns_ms = dns_ms;
        timings.tcp_ms = tcp_ms;
        timings.tls_ms = tls_ms;
    }
}

// ---------------------------------------------------------------------------
// TLS（rustls + 内置根证书）
// ---------------------------------------------------------------------------

#[allow(deprecated)]
fn ensure_crypto_provider() {
    static ONCE: OnceLock<()> = OnceLock::new();
    ONCE.get_or_init(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
}

fn tls_verify_error(error: &rustls::Error) -> String {
    use rustls::CertificateError;
    match error {
        rustls::Error::InvalidCertificate(cert_error) => match cert_error {
            CertificateError::Expired | CertificateError::ExpiredContext { .. } => {
                "证书已过期".into()
            }
            CertificateError::NotValidYet | CertificateError::NotValidYetContext { .. } => {
                "证书尚未生效".into()
            }
            CertificateError::NotValidForName | CertificateError::NotValidForNameContext { .. } => {
                "证书域名不匹配".into()
            }
            CertificateError::UnknownIssuer => "证书颁发者不受信任".into(),
            CertificateError::Revoked => "证书已被吊销".into(),
            CertificateError::BadSignature => "证书签名无效".into(),
            CertificateError::BadEncoding => "证书编码无效".into(),
            _ => "证书无效".into(),
        },
        _ => "证书校验失败".into(),
    }
}

struct RecordingVerifier {
    inner: Arc<WebPkiServerVerifier>,
    result: Arc<Mutex<Option<Result<(), String>>>>,
}

impl fmt::Debug for RecordingVerifier {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("RecordingVerifier")
    }
}

impl ServerCertVerifier for RecordingVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        intermediates: &[CertificateDer<'_>],
        server_name: &ServerName<'_>,
        ocsp_response: &[u8],
        now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        let outcome = self.inner.verify_server_cert(
            end_entity,
            intermediates,
            server_name,
            ocsp_response,
            now,
        );
        if let Ok(mut slot) = self.result.lock() {
            *slot = Some(match &outcome {
                Ok(_) => Ok(()),
                Err(error) => Err(tls_verify_error(error)),
            });
        }
        // 始终继续握手，以便读取证书、协议版本与加密套件；校验结果单独记录。
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        self.inner.verify_tls12_signature(message, cert, dss)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        self.inner.verify_tls13_signature(message, cert, dss)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.inner.supported_verify_schemes()
    }
}

struct DerReader<'a> {
    data: &'a [u8],
    pos: usize,
}

impl<'a> DerReader<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self { data, pos: 0 }
    }

    fn read_tlv(&mut self) -> Option<(u8, &'a [u8])> {
        let tag = *self.data.get(self.pos)?;
        self.pos += 1;
        let first = *self.data.get(self.pos)?;
        self.pos += 1;
        let len = if first & 0x80 == 0 {
            first as usize
        } else {
            let count = (first & 0x7F) as usize;
            if count == 0 || count > 4 {
                return None;
            }
            let mut value = 0usize;
            for _ in 0..count {
                value = (value << 8) | *self.data.get(self.pos)? as usize;
                self.pos += 1;
            }
            value
        };
        let end = self.pos.checked_add(len)?;
        let slice = self.data.get(self.pos..end)?;
        self.pos = end;
        Some((tag, slice))
    }

    fn peek_tag(&self) -> Option<u8> {
        self.data.get(self.pos).copied()
    }
}

struct X509Summary {
    subject: Option<String>,
    issuer: Option<String>,
    valid_from: Option<String>,
    valid_to: Option<String>,
    not_after: Option<DateTime<Utc>>,
    sans: Vec<String>,
}

fn decode_asn1_string(tag: u8, bytes: &[u8]) -> Option<String> {
    match tag {
        0x0C | 0x13 | 0x16 | 0x1A => Some(String::from_utf8_lossy(bytes).into_owned()),
        0x14 => Some(bytes.iter().map(|byte| *byte as char).collect()),
        0x1E => {
            let units: Vec<u16> = bytes
                .as_chunks::<2>()
                .0
                .iter()
                .map(|pair| u16::from_be_bytes([pair[0], pair[1]]))
                .collect();
            Some(String::from_utf16_lossy(&units))
        }
        _ => Some(String::from_utf8_lossy(bytes).into_owned()),
    }
}

fn parse_x509_name(raw: &[u8]) -> Option<String> {
    let mut reader = DerReader::new(raw);
    let mut parts = Vec::new();
    while let Some((tag, set_raw)) = reader.read_tlv() {
        if tag != 0x31 {
            continue;
        }
        let mut set = DerReader::new(set_raw);
        while let Some((seq_tag, seq_raw)) = set.read_tlv() {
            if seq_tag != 0x30 {
                continue;
            }
            let mut attr = DerReader::new(seq_raw);
            let Some((oid_tag, oid)) = attr.read_tlv() else {
                continue;
            };
            if oid_tag != 0x06 {
                continue;
            }
            let Some((value_tag, value_raw)) = attr.read_tlv() else {
                continue;
            };
            let label = match oid {
                [0x55, 0x04, 0x03] => "CN",
                [0x55, 0x04, 0x06] => "C",
                [0x55, 0x04, 0x07] => "L",
                [0x55, 0x04, 0x08] => "ST",
                [0x55, 0x04, 0x0A] => "O",
                [0x55, 0x04, 0x0B] => "OU",
                _ => continue,
            };
            let Some(value) = decode_asn1_string(value_tag, value_raw) else {
                continue;
            };
            let value = value.trim();
            if !value.is_empty() {
                parts.push(format!("{label}={value}"));
            }
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join(", "))
    }
}

fn parse_asn1_time(tag: u8, bytes: &[u8]) -> Option<DateTime<Utc>> {
    let text = std::str::from_utf8(bytes).ok()?.trim_end_matches('Z');
    let (year, rest) = match tag {
        0x17 => {
            if text.len() < 12 {
                return None;
            }
            let yy: i32 = text[0..2].parse().ok()?;
            let year = if yy >= 50 { 1900 + yy } else { 2000 + yy };
            (year, &text[2..])
        }
        0x18 => {
            if text.len() < 14 {
                return None;
            }
            let year: i32 = text[0..4].parse().ok()?;
            (year, &text[4..])
        }
        _ => return None,
    };
    if rest.len() < 10 {
        return None;
    }
    let month: u32 = rest[0..2].parse().ok()?;
    let day: u32 = rest[2..4].parse().ok()?;
    let hour: u32 = rest[4..6].parse().ok()?;
    let minute: u32 = rest[6..8].parse().ok()?;
    let second: u32 = rest[8..10].parse().ok()?;
    let naive = NaiveDate::from_ymd_opt(year, month, day)?.and_hms_opt(hour, minute, second)?;
    Some(Utc.from_utc_datetime(&naive))
}

fn format_cert_date(value: &DateTime<Utc>) -> String {
    format!("{} GMT", value.format("%Y-%m-%d %H:%M:%S"))
}

fn parse_x509_validity(raw: &[u8]) -> (Option<DateTime<Utc>>, Option<DateTime<Utc>>) {
    let mut reader = DerReader::new(raw);
    let not_before = reader
        .read_tlv()
        .and_then(|(tag, value)| parse_asn1_time(tag, value));
    let not_after = reader
        .read_tlv()
        .and_then(|(tag, value)| parse_asn1_time(tag, value));
    (not_before, not_after)
}

fn parse_san_extension(value: &[u8], out: &mut Vec<String>) {
    let mut seq = DerReader::new(value);
    let Some((0x30, names_raw)) = seq.read_tlv() else {
        return;
    };
    let mut names = DerReader::new(names_raw);
    while let Some((tag, data)) = names.read_tlv() {
        match tag {
            0x82 => {
                let name = String::from_utf8_lossy(data).trim().to_owned();
                if !name.is_empty() && !out.contains(&name) {
                    out.push(name);
                }
            }
            0x87 => {
                let ip = match data.len() {
                    4 => Some(IpAddr::from(Ipv4Addr::new(
                        data[0], data[1], data[2], data[3],
                    ))),
                    16 => {
                        let mut bytes = [0u8; 16];
                        bytes.copy_from_slice(data);
                        Some(IpAddr::from(bytes))
                    }
                    _ => None,
                };
                if let Some(ip) = ip {
                    let text = ip.to_string();
                    if !out.contains(&text) {
                        out.push(text);
                    }
                }
            }
            _ => {}
        }
    }
}

fn parse_x509_summary(der: &[u8]) -> Option<X509Summary> {
    let mut outer = DerReader::new(der);
    let (tag, cert_body) = outer.read_tlv()?;
    if tag != 0x30 {
        return None;
    }
    let mut cert = DerReader::new(cert_body);
    let (tag, tbs) = cert.read_tlv()?;
    if tag != 0x30 {
        return None;
    }
    let mut reader = DerReader::new(tbs);
    let (mut tag, mut value) = reader.read_tlv()?;
    if tag == 0xA0 {
        let next = reader.read_tlv()?;
        tag = next.0;
        value = next.1;
    }
    if tag != 0x02 {
        return None;
    }
    let _ = value;
    let _signature_algorithm = reader.read_tlv()?;
    let (issuer_tag, issuer_raw) = reader.read_tlv()?;
    if issuer_tag != 0x30 {
        return None;
    }
    let issuer = parse_x509_name(issuer_raw);
    let (validity_tag, validity_raw) = reader.read_tlv()?;
    if validity_tag != 0x30 {
        return None;
    }
    let (not_before, not_after) = parse_x509_validity(validity_raw);
    let (subject_tag, subject_raw) = reader.read_tlv()?;
    if subject_tag != 0x30 {
        return None;
    }
    let subject = parse_x509_name(subject_raw);
    let _subject_public_key = reader.read_tlv()?;
    let mut sans = Vec::new();
    while let Some((field_tag, field_value)) = reader.read_tlv() {
        if field_tag != 0xA3 {
            continue;
        }
        let mut wrapper = DerReader::new(field_value);
        let Some((0x30, extensions_raw)) = wrapper.read_tlv() else {
            continue;
        };
        let mut extensions = DerReader::new(extensions_raw);
        while let Some((0x30, extension_raw)) = extensions.read_tlv() {
            let mut fields = DerReader::new(extension_raw);
            let Some((0x06, oid)) = fields.read_tlv() else {
                continue;
            };
            if fields.peek_tag() == Some(0x01) {
                let _ = fields.read_tlv();
            }
            let Some((0x04, extension_value)) = fields.read_tlv() else {
                continue;
            };
            if oid == [0x55, 0x1D, 0x11] {
                parse_san_extension(extension_value, &mut sans);
            }
        }
    }
    Some(X509Summary {
        subject,
        issuer,
        valid_from: not_before.as_ref().map(format_cert_date),
        valid_to: not_after.as_ref().map(format_cert_date),
        not_after,
        sans,
    })
}

fn san_matches(server_name: &str, sans: &[String]) -> bool {
    let target = server_name
        .trim()
        .trim_end_matches('.')
        .to_ascii_lowercase();
    if let Ok(ip) = IpAddr::from_str(&target) {
        return sans.iter().any(|san| {
            IpAddr::from_str(san.trim())
                .map(|value| value == ip)
                .unwrap_or(false)
        });
    }
    sans.iter().any(|san| {
        let pattern = san.trim().trim_end_matches('.').to_ascii_lowercase();
        if pattern == target {
            return true;
        }
        if let Some(suffix) = pattern.strip_prefix("*.") {
            if let Some((label, rest)) = target.split_once('.') {
                return !label.is_empty() && rest == suffix;
            }
        }
        false
    })
}

fn cipher_label(suite: rustls::CipherSuite) -> String {
    let raw = format!("{suite:?}");
    if let Some(rest) = raw.strip_prefix("TLS13_") {
        format!("TLS_{rest}")
    } else {
        raw
    }
}

fn protocol_label(version: ProtocolVersion) -> String {
    match version {
        ProtocolVersion::TLSv1_3 => "TLS 1.3",
        ProtocolVersion::TLSv1_2 => "TLS 1.2",
        ProtocolVersion::TLSv1_1 => "TLS 1.1",
        ProtocolVersion::TLSv1_0 => "TLS 1.0",
        _ => "TLS",
    }
    .to_owned()
}

fn tls_handshake_error(error: &std::io::Error) -> String {
    use std::io::ErrorKind;
    match error.kind() {
        ErrorKind::ConnectionRefused => "连接被拒绝".into(),
        ErrorKind::TimedOut | ErrorKind::WouldBlock => "TLS 握手超时".into(),
        ErrorKind::UnexpectedEof | ErrorKind::ConnectionReset | ErrorKind::ConnectionAborted => {
            "连接被对方关闭".into()
        }
        _ => {
            let raw = error.to_string();
            if raw.contains("timed out") {
                "TLS 握手超时".into()
            } else {
                format!("TLS 握手失败：{raw}")
            }
        }
    }
}

async fn tls_connect(
    connect_ip: Option<IpAddr>,
    connect_host: &str,
    port: u16,
    server_name: &str,
) -> TlsInfo {
    ensure_crypto_provider();
    let server_name_owned = match ServerName::try_from(server_name.to_owned()) {
        Ok(name) => name,
        Err(_) => {
            return TlsInfo {
                message: Some("SNI 或目标主机名无效".into()),
                ..Default::default()
            };
        }
    };
    let stream = match match connect_ip {
        Some(ip) => tokio::net::TcpStream::connect((ip, port)).await,
        None => tokio::net::TcpStream::connect((connect_host, port)).await,
    } {
        Ok(stream) => stream,
        Err(error) => {
            return TlsInfo {
                message: Some(tcp_message(&error)),
                ..Default::default()
            }
        }
    };
    let mut roots = rustls::RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let verify_result: Arc<Mutex<Option<Result<(), String>>>> = Arc::new(Mutex::new(None));
    let inner = match WebPkiServerVerifier::builder(Arc::new(roots)).build() {
        Ok(verifier) => verifier,
        Err(error) => {
            return TlsInfo {
                message: Some(format!("初始化 TLS 校验器失败：{error}")),
                ..Default::default()
            };
        }
    };
    let verifier = Arc::new(RecordingVerifier {
        inner,
        result: verify_result.clone(),
    });
    let config = rustls::ClientConfig::builder()
        .dangerous()
        .with_custom_certificate_verifier(verifier)
        .with_no_client_auth();
    let handshake_started = Instant::now();
    let socket = match tokio_rustls::TlsConnector::from(Arc::new(config))
        .connect(server_name_owned, stream)
        .await
    {
        Ok(socket) => socket,
        Err(error) => {
            return TlsInfo {
                message: Some(tls_handshake_error(&error)),
                verify_ok: Some(false),
                ..Default::default()
            }
        }
    };
    let connection = socket.get_ref().1;
    let handshake_ms = Some(round_ms(handshake_started.elapsed()));
    let protocol = connection.protocol_version().map(protocol_label);
    let cipher = connection
        .negotiated_cipher_suite()
        .map(|suite| cipher_label(suite.suite()));
    let peer_certs: Vec<CertificateDer<'static>> = connection
        .peer_certificates()
        .map(|certs| certs.to_vec())
        .unwrap_or_default();
    let recorded = verify_result.lock().ok().and_then(|guard| guard.clone());
    let verify_ok = recorded.as_ref().map(|result| result.is_ok());
    let verify_message = match &recorded {
        Some(Err(message)) => Some(format!("TLS 证书校验失败：{message}")),
        _ => None,
    };

    let parsed_certs: Vec<X509Summary> = peer_certs
        .iter()
        .filter_map(|der| parse_x509_summary(der.as_ref()))
        .collect();
    let leaf = parsed_certs.first();
    let subject = leaf.and_then(|item| item.subject.clone());
    let issuer = leaf.and_then(|item| item.issuer.clone());
    let valid_from = leaf.and_then(|item| item.valid_from.clone());
    let valid_to = leaf.and_then(|item| item.valid_to.clone());
    let days_remaining = leaf
        .and_then(|item| item.not_after)
        .map(|expiry| (expiry - Utc::now()).num_days());
    let sans = leaf.map(|item| item.sans.clone()).unwrap_or_default();
    let san_match = leaf.map(|item| san_matches(server_name, &item.sans));
    let chain: Vec<CertSummary> = parsed_certs
        .iter()
        .map(|item| CertSummary {
            subject: item.subject.clone(),
            issuer: item.issuer.clone(),
            valid_to: item.valid_to.clone(),
        })
        .collect();

    TlsInfo {
        subject,
        issuer,
        valid_from,
        valid_to,
        days_remaining,
        verify_ok,
        message: verify_message,
        protocol,
        cipher,
        sans,
        san_match,
        chain,
        handshake_ms,
        skipped: false,
    }
}

async fn tls_probe(
    connect_ip: Option<IpAddr>,
    connect_host: String,
    port: u16,
    server_name: String,
    timeout_duration: Duration,
) -> TlsInfo {
    timeout(
        timeout_duration,
        tls_connect(connect_ip, &connect_host, port, &server_name),
    )
    .await
    .unwrap_or_else(|_| TlsInfo {
        message: Some("TLS 检测超时".into()),
        ..Default::default()
    })
}

// ---------------------------------------------------------------------------
// ICMP
// ---------------------------------------------------------------------------

fn parse_ping_latency(line: &str) -> Option<f64> {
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

fn parse_ping_source_ip(line: &str) -> Option<IpAddr> {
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

fn parse_ping_output(text: &str, sent: u32) -> IcmpInfo {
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
fn hidden_command(program: &str) -> Command {
    let mut command = Command::new(program);
    command.creation_flags(0x0800_0000);
    command
}

#[cfg(not(windows))]
fn hidden_command(program: &str) -> Command {
    Command::new(program)
}

/// Windows 控制台程序（ping/ipconfig）按 OEM 代码页输出，需要按系统代码页解码。
#[cfg(windows)]
fn decode_oem_output(bytes: &[u8]) -> String {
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
fn decode_oem_output(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

async fn icmp_probe_family(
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

async fn icmp_probe_auto(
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

async fn family_probe(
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

async fn dual_stack_probe(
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

fn pick_ping(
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

#[derive(Default)]
struct ProbeTasks {
    active: HashMap<String, CancellationToken>,
    early: std::collections::VecDeque<String>,
}

fn probe_tasks() -> &'static Mutex<ProbeTasks> {
    static TASKS: OnceLock<Mutex<ProbeTasks>> = OnceLock::new();
    TASKS.get_or_init(Default::default)
}

/// 无论检测成功、返回业务错误还是被取消，离开作用域时都清理任务表中的记录。
struct ProbeTaskGuard(String);

impl Drop for ProbeTaskGuard {
    fn drop(&mut self) {
        if let Ok(mut tasks) = probe_tasks().lock() {
            tasks.active.remove(&self.0);
        }
    }
}

fn report_stage(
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

struct ProbeRequest {
    host: String,
    ports: Vec<u16>,
    options: ProbeOptions,
}

async fn probe_inner(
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

async fn run_probe_command(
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

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn probe_network_target(
    app: tauri::AppHandle,
    run_id: Option<String>,
    host: String,
    port: Option<u16>,
    ports: Option<Vec<u16>>,
    timeout_ms: Option<u64>,
    method: Option<String>,
    ip_family: Option<String>,
    dns_server: Option<String>,
    record_types: Option<Vec<String>>,
    samples: Option<u32>,
    checks: Option<Vec<String>>,
    host_header: Option<String>,
    sni: Option<String>,
) -> Result<TargetProbe, String> {
    let options = ProbeOptions::from_args(
        timeout_ms,
        method,
        ip_family,
        dns_server,
        record_types,
        samples,
        checks,
        host_header,
        sni,
    )?;
    let mut port_list: Vec<u16> = ports.unwrap_or_default();
    if let Some(value) = port {
        if !port_list.contains(&value) {
            port_list.insert(0, value);
        }
    }
    let request = ProbeRequest {
        host,
        ports: port_list,
        options,
    };
    let progress_run_id = run_id.clone();
    let progress: ProgressReporter = Arc::new(move |event: ProbeProgress| {
        let mut event = event;
        event.run_id = progress_run_id.clone();
        let _ = app.emit("network-probe-progress", event);
    });
    run_probe_command(run_id, request, Some(progress)).await
}

#[tauri::command]
pub fn cancel_network_probe(run_id: String) {
    if let Ok(mut tasks) = probe_tasks().lock() {
        if let Some(token) = tasks.active.get(&run_id) {
            token.cancel();
        } else {
            if tasks.early.len() >= 32 {
                tasks.early.pop_front();
            }
            tasks.early.push_back(run_id);
        }
    }
}

#[tauri::command]
pub fn open_network_target(url: String) -> Result<(), String> {
    let parsed = Url::parse(url.trim()).map_err(|_| "目标地址格式无效".to_owned())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("仅支持打开 http:// 或 https:// 地址".into());
    }
    crate::ip_info::open_in_browser(parsed.as_str())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn default_options() -> ProbeOptions {
        ProbeOptions::from_args(None, None, None, None, None, None, None, None, None).unwrap()
    }

    fn request(host: &str, ports: Vec<u16>, options: ProbeOptions) -> ProbeRequest {
        ProbeRequest {
            host: host.to_owned(),
            ports,
            options,
        }
    }

    #[test]
    fn normalizes_targets_and_rejects_invalid_input() {
        assert_eq!(
            normalize_target(" example.com ").unwrap(),
            ("example.com".to_owned(), None, "/".to_owned())
        );
        assert_eq!(
            normalize_target("https://example.com/path?q=1").unwrap(),
            ("example.com".to_owned(), None, "/path?q=1".to_owned())
        );
        assert_eq!(
            normalize_target("https://example.com:8443/path?q=1").unwrap(),
            ("example.com".to_owned(), Some(8443), "/path?q=1".to_owned())
        );
        assert_eq!(
            normalize_target("https://example.com/path?q=1#section").unwrap(),
            ("example.com".to_owned(), None, "/path?q=1".to_owned())
        );
        assert_eq!(
            normalize_target("example.com/path").unwrap(),
            ("example.com".to_owned(), None, "/path".to_owned())
        );
        assert_eq!(
            normalize_target("example.com?q=1#top").unwrap(),
            ("example.com".to_owned(), None, "/?q=1".to_owned())
        );
        assert_eq!(
            normalize_target("example.com:8080").unwrap(),
            ("example.com".to_owned(), Some(8080), "/".to_owned())
        );
        assert_eq!(
            normalize_target("example.com:8080/status").unwrap(),
            ("example.com".to_owned(), Some(8080), "/status".to_owned())
        );
        assert_eq!(
            normalize_target("127.0.0.1").unwrap(),
            ("127.0.0.1".to_owned(), None, "/".to_owned())
        );
        assert_eq!(
            normalize_target("::1").unwrap(),
            ("::1".to_owned(), None, "/".to_owned())
        );
        assert_eq!(
            normalize_target("[::1]:8080").unwrap(),
            ("::1".to_owned(), Some(8080), "/".to_owned())
        );
        assert_eq!(
            normalize_target("[::1]:8080/path").unwrap(),
            ("::1".to_owned(), Some(8080), "/path".to_owned())
        );
        assert_eq!(
            normalize_target("example.com/a b?q=c d").unwrap(),
            ("example.com".to_owned(), None, "/a%20b?q=c%20d".to_owned())
        );
        assert_eq!(
            normalize_target("https://example.com/a b?q=c d").unwrap(),
            ("example.com".to_owned(), None, "/a%20b?q=c%20d".to_owned())
        );
        assert!(normalize_target("").is_err());
        assert!(normalize_target("bad host").is_err());
        assert!(normalize_target("user@example.com").is_err());
        assert!(normalize_target("-bad.com").is_err());
        assert!(normalize_target("example.com:0").is_err());
        assert!(normalize_target("example.com:70000").is_err());
        assert!(normalize_target("example.com:abc").is_err());
        assert!(normalize_target("example.com:").is_err());
        assert!(normalize_target("ftp://example.com/file").is_err());
        assert_eq!(
            normalize_target("ftp://example.com/file").unwrap_err(),
            "仅支持 http:// 或 https:// 地址"
        );
        assert!(normalize_target("[::1]abc").is_err());
        assert!(normalize_target("[::1]:abc").is_err());
        assert!(normalize_target("[::1").is_err());
        assert!(normalize_target("example.com/a\tb").is_err());
        assert!(normalize_target(&format!("example.com/{}", "a".repeat(1100))).is_err());
    }

    #[test]
    fn parses_probe_options_with_defaults_and_bounds() {
        let defaults = default_options();
        assert_eq!(defaults.timeout, Duration::from_millis(DEFAULT_TIMEOUT_MS));
        assert_eq!(defaults.method, reqwest::Method::GET);
        assert_eq!(defaults.ip_family, IpFamily::Auto);
        assert!(!defaults.dual_stack);
        assert_eq!(defaults.samples, 3);
        assert!(
            defaults.checks.dns
                && defaults.checks.icmp
                && defaults.checks.tcp
                && defaults.checks.http
                && defaults.checks.tls
        );
        assert_eq!(
            defaults.record_types,
            vec!["A", "AAAA", "CNAME", "MX", "TXT"]
        );

        let head_v6 = ProbeOptions::from_args(
            Some(500),
            Some(" head ".into()),
            Some("IPv6".into()),
            Some("223.5.5.5".into()),
            Some(vec!["mx".into(), "TXT".into()]),
            Some(99),
            Some(vec!["http".into(), "tls".into()]),
            Some("Example.COM".into()),
            Some("sni.example.com".into()),
        )
        .unwrap();
        assert_eq!(head_v6.timeout, Duration::from_millis(MIN_TIMEOUT_MS));
        assert_eq!(head_v6.method, reqwest::Method::HEAD);
        assert_eq!(head_v6.ip_family, IpFamily::V6);
        assert_eq!(head_v6.samples, MAX_HTTP_SAMPLES);
        assert_eq!(
            head_v6.dns_server_addr,
            Some(SocketAddr::new(IpAddr::from([223, 5, 5, 5]), 53))
        );
        assert_eq!(head_v6.record_types, vec!["MX", "TXT"]);
        assert!(!head_v6.checks.dns && head_v6.checks.http && head_v6.checks.tls);
        assert_eq!(head_v6.host_header.as_deref(), Some("Example.COM"));
        assert_eq!(head_v6.sni.as_deref(), Some("sni.example.com"));

        let both = ProbeOptions::from_args(
            Some(999_999),
            None,
            Some("both".into()),
            Some("8.8.8.8:5353".into()),
            None,
            Some(0),
            None,
            None,
            None,
        )
        .unwrap();
        assert_eq!(both.timeout, Duration::from_millis(MAX_TIMEOUT_MS));
        assert_eq!(both.ip_family, IpFamily::Auto);
        assert!(both.dual_stack);
        assert_eq!(both.samples, 1);
        assert_eq!(
            both.dns_server_addr,
            Some(SocketAddr::new(IpAddr::from([8, 8, 8, 8]), 5353))
        );

        assert!(ProbeOptions::from_args(
            None,
            None,
            None,
            Some("not-an-ip".into()),
            None,
            None,
            None,
            None,
            None
        )
        .is_err());
        assert!(ProbeOptions::from_args(
            None,
            None,
            None,
            None,
            None,
            None,
            None,
            Some("bad host".into()),
            None
        )
        .is_err());
        assert!(ProbeOptions::from_args(
            None,
            None,
            None,
            None,
            None,
            None,
            None,
            None,
            Some("https://bad".into())
        )
        .is_err());
    }

    #[test]
    fn picks_first_reachable_port_for_ping() {
        let ok = ProbeEndpoint {
            reachable: true,
            latency_ms: Some(12.5),
            status: None,
            message: None,
            skipped: false,
        };
        let down = ProbeEndpoint::failed("连接被拒绝");
        assert_eq!(pick_ping(&ok, &down, None).latency_ms, Some(12.5));
        assert_eq!(pick_ping(&down, &ok, None).latency_ms, Some(12.5));
        assert!(!pick_ping(&down, &down, None).reachable);
        assert_eq!(pick_ping(&down, &down, Some(&ok)).latency_ms, Some(12.5));
    }

    #[test]
    fn parses_english_and_chinese_ping_output() {
        let english = "\
Reply from 93.184.216.34: bytes=32 time=12ms TTL=56
Reply from 93.184.216.34: bytes=32 time=15ms TTL=56
Reply from 93.184.216.34: bytes=32 time<1ms TTL=56
Request timed out.
";
        let info = parse_ping_output(english, 4);
        assert!(info.available);
        assert_eq!(info.sent, 4);
        assert_eq!(info.received, 3);
        assert_eq!(info.packet_loss_percent, Some(25.0));
        assert_eq!(info.min_ms, Some(0.5));
        assert_eq!(info.max_ms, Some(15.0));
        assert_eq!(info.avg_ms, Some(9.17));
        assert_eq!(info.target_ip.as_deref(), Some("93.184.216.34"));
        assert!(info.jitter_ms.is_some());

        let chinese = "\
来自 127.0.0.1 的回复: 字节=32 时间=10ms TTL=128
来自 127.0.0.1 的回复: 字节=32 时间=20ms TTL=128
请求超时。
";
        let info = parse_ping_output(chinese, 4);
        assert_eq!(info.received, 2);
        assert_eq!(info.packet_loss_percent, Some(50.0));
        assert_eq!(info.avg_ms, Some(15.0));
        assert_eq!(info.target_ip.as_deref(), Some("127.0.0.1"));
        assert_eq!(info.jitter_ms, Some(10.0));

        let linux = "64 bytes from 1.1.1.1: icmp_seq=1 ttl=57 time=12.3 ms";
        assert_eq!(
            parse_ping_source_ip(linux).map(|ip| ip.to_string()),
            Some("1.1.1.1".into())
        );
        assert_eq!(parse_ping_latency(linux), Some(12.3));
    }

    #[test]
    fn localizes_common_network_errors() {
        assert_eq!(
            friendly_http_text("error trying to connect: dns error"),
            "DNS 解析失败：无法解析主机"
        );
        assert_eq!(
            friendly_http_text("invalid peer certificate"),
            "TLS 证书校验失败：证书无效、已过期或域名不匹配"
        );
        assert_eq!(friendly_http_text("connection reset by peer"), "连接被重置");
        assert_eq!(
            tls_verify_error(&rustls::Error::InvalidCertificate(
                rustls::CertificateError::Expired
            )),
            "证书已过期"
        );
        assert_eq!(
            tls_verify_error(&rustls::Error::InvalidCertificate(
                rustls::CertificateError::NotValidForName
            )),
            "证书域名不匹配"
        );
        assert_eq!(
            tls_verify_error(&rustls::Error::InvalidCertificate(
                rustls::CertificateError::UnknownIssuer
            )),
            "证书颁发者不受信任"
        );
    }

    #[test]
    fn extracts_html_title_and_entities() {
        assert_eq!(
            extract_html_title(
                "<html><head><title>  Example &amp; Demo\n Page </title></head></html>"
            )
            .as_deref(),
            Some("Example & Demo Page")
        );
        assert_eq!(
            extract_html_title("<HTML><TITLE lang=\"zh\">测试 &lt;标题&gt;</TITLE></HTML>")
                .as_deref(),
            Some("测试 <标题>")
        );
        assert_eq!(
            extract_html_title("<html><body>no title</body></html>"),
            None
        );
        assert_eq!(extract_html_title("<title>   </title>"), None);
    }

    #[test]
    fn parses_system_dns_configuration() {
        let ipconfig = "\
   DNS Servers . . . . . . . . . . . : 10.189.110.37
                                       2408:8459:2680:c32::56
   NetBIOS over Tcpip. . . . . . . . : Enabled
   DNS Servers . . . . . . . . . . . : 223.5.5.5
";
        assert_eq!(
            parse_ipconfig_dns_output(ipconfig),
            vec![
                IpAddr::from_str("10.189.110.37").unwrap(),
                IpAddr::from_str("2408:8459:2680:c32::56").unwrap(),
                IpAddr::from_str("223.5.5.5").unwrap(),
            ]
        );
        let resolv = "# comment\nnameserver 1.1.1.1\nnameserver 8.8.8.8\nsearch local\n";
        assert_eq!(
            parse_resolv_conf(resolv),
            vec![
                IpAddr::from_str("1.1.1.1").unwrap(),
                IpAddr::from_str("8.8.8.8").unwrap(),
            ]
        );
    }

    #[test]
    fn matches_wildcard_san_names() {
        let sans = vec![
            "example.com".to_owned(),
            "*.example.com".to_owned(),
            "93.184.216.34".to_owned(),
        ];
        assert!(san_matches("example.com", &sans));
        assert!(san_matches("www.example.com", &sans));
        assert!(!san_matches("a.b.example.com", &sans));
        assert!(!san_matches("other.com", &sans));
        assert!(san_matches("93.184.216.34", &sans));
    }

    fn der_tlv(tag: u8, value: &[u8]) -> Vec<u8> {
        let mut out = vec![tag];
        let len = value.len();
        if len < 0x80 {
            out.push(len as u8);
        } else if len <= 0xFF {
            out.push(0x81);
            out.push(len as u8);
        } else {
            out.push(0x82);
            out.push((len >> 8) as u8);
            out.push((len & 0xFF) as u8);
        }
        out.extend_from_slice(value);
        out
    }

    fn der_name(cn: &str) -> Vec<u8> {
        let mut attr = der_tlv(0x06, &[0x55, 0x04, 0x03]);
        attr.extend(der_tlv(0x0C, cn.as_bytes()));
        let set = der_tlv(0x31, &der_tlv(0x30, &attr));
        der_tlv(0x30, &set)
    }

    fn build_test_certificate() -> Vec<u8> {
        let mut tbs = Vec::new();
        tbs.extend(der_tlv(0xA0, &der_tlv(0x02, &[0x02])));
        tbs.extend(der_tlv(0x02, &[0x01]));
        tbs.extend(der_tlv(0x30, &[]));
        tbs.extend(der_name("Test Issuer"));
        let mut validity = der_tlv(0x17, b"260101000000Z");
        validity.extend(der_tlv(0x17, b"270101000000Z"));
        tbs.extend(der_tlv(0x30, &validity));
        tbs.extend(der_name("example.com"));
        tbs.extend(der_tlv(0x30, &[]));
        // SAN 扩展：DNS example.com、*.example.com、IP 127.0.0.1
        let mut san_names = der_tlv(0x82, b"example.com");
        san_names.extend(der_tlv(0x82, b"*.example.com"));
        san_names.extend(der_tlv(0x87, &[127, 0, 0, 1]));
        let san_value = der_tlv(0x30, &san_names);
        let mut extension = der_tlv(0x06, &[0x55, 0x1D, 0x11]);
        extension.extend(der_tlv(0x04, &san_value));
        let extensions = der_tlv(0x30, &der_tlv(0x30, &extension));
        tbs.extend(der_tlv(0xA3, &extensions));
        let mut cert = der_tlv(0x30, &tbs);
        cert.extend(der_tlv(0x30, &[]));
        cert.extend(der_tlv(0x03, &[0x00]));
        der_tlv(0x30, &cert)
    }

    #[test]
    fn parses_x509_certificate_summary() {
        let der = build_test_certificate();
        let summary = parse_x509_summary(&der).unwrap();
        assert_eq!(summary.subject.as_deref(), Some("CN=example.com"));
        assert_eq!(summary.issuer.as_deref(), Some("CN=Test Issuer"));
        assert_eq!(
            summary.valid_from.as_deref(),
            Some("2026-01-01 00:00:00 GMT")
        );
        assert_eq!(summary.valid_to.as_deref(), Some("2027-01-01 00:00:00 GMT"));
        assert_eq!(
            summary.sans,
            vec!["example.com", "*.example.com", "127.0.0.1"]
        );
        assert!(san_matches("www.example.com", &summary.sans));
        assert!(san_matches("127.0.0.1", &summary.sans));
        assert!(parse_x509_summary(b"not-a-cert").is_none());
    }

    #[test]
    fn builds_and_parses_dns_packets() {
        let query = build_dns_query(0x1234, "example.com", DNS_TYPE_A);
        assert_eq!(&query[0..2], &[0x12, 0x34]);
        assert_eq!(&query[2..4], &[0x01, 0x00]);
        assert_eq!(parse_dns_name(&query, 12).unwrap().0, "example.com");

        // 构造一个包含 A 记录的响应，使用指针压缩名称
        let mut response = Vec::new();
        response.extend_from_slice(&query[0..2]);
        response.extend_from_slice(&0x8180u16.to_be_bytes());
        response.extend_from_slice(&1u16.to_be_bytes());
        response.extend_from_slice(&1u16.to_be_bytes());
        response.extend_from_slice(&[0, 0, 0, 0]);
        response.extend_from_slice(&query[12..]);
        response.extend_from_slice(&[0xC0, 0x0C]);
        response.extend_from_slice(&DNS_TYPE_A.to_be_bytes());
        response.extend_from_slice(&1u16.to_be_bytes());
        response.extend_from_slice(&300u32.to_be_bytes());
        response.extend_from_slice(&4u16.to_be_bytes());
        response.extend_from_slice(&[93, 184, 216, 34]);
        let parsed = parse_dns_response(&response, 0x1234).unwrap();
        assert_eq!(parsed.rcode, 0);
        assert_eq!(parsed.answers.len(), 1);
        assert_eq!(parsed.answers[0].record_type, "A");
        assert_eq!(parsed.answers[0].value, "93.184.216.34");
        assert_eq!(parsed.answers[0].ttl, 300);
    }

    fn dns_answer_record(name_pointer: &[u8], rtype: u16, ttl: u32, rdata: &[u8]) -> Vec<u8> {
        let mut out = name_pointer.to_vec();
        out.extend_from_slice(&rtype.to_be_bytes());
        out.extend_from_slice(&1u16.to_be_bytes());
        out.extend_from_slice(&ttl.to_be_bytes());
        out.extend_from_slice(&(rdata.len() as u16).to_be_bytes());
        out.extend_from_slice(rdata);
        out
    }

    fn dns_response_for(query: &[u8], answers: &[(u16, u32, Vec<u8>)]) -> Vec<u8> {
        let mut response = Vec::new();
        response.extend_from_slice(&query[0..2]);
        response.extend_from_slice(&0x8180u16.to_be_bytes());
        response.extend_from_slice(&1u16.to_be_bytes());
        response.extend_from_slice(&(answers.len() as u16).to_be_bytes());
        response.extend_from_slice(&[0, 0, 0, 0]);
        response.extend_from_slice(&query[12..]);
        for (rtype, ttl, rdata) in answers {
            response.extend(dns_answer_record(&[0xC0, 0x0C], *rtype, *ttl, rdata));
        }
        response
    }

    #[tokio::test]
    async fn dns_probe_queries_custom_server_with_records() {
        let socket = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let addr = socket.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let mut buf = [0u8; 512];
            while let Ok((size, peer)) = socket.recv_from(&mut buf).await {
                let query = &buf[..size];
                let qtype = u16::from_be_bytes([query[size - 4], query[size - 3]]);
                let mut cname_target = Vec::new();
                encode_dns_name("edge.demo.test", &mut cname_target);
                let answers: Vec<(u16, u32, Vec<u8>)> = match qtype {
                    DNS_TYPE_A => vec![
                        (DNS_TYPE_CNAME, 120, cname_target),
                        (DNS_TYPE_A, 300, vec![93, 184, 216, 34]),
                    ],
                    DNS_TYPE_AAAA => vec![(DNS_TYPE_AAAA, 300, {
                        let mut bytes = vec![0u8; 16];
                        bytes[15] = 1;
                        bytes
                    })],
                    DNS_TYPE_CNAME => vec![(DNS_TYPE_CNAME, 120, {
                        let mut value = Vec::new();
                        encode_dns_name("edge.demo.test", &mut value);
                        value
                    })],
                    DNS_TYPE_MX => vec![(DNS_TYPE_MX, 600, {
                        let mut value = vec![0, 10];
                        encode_dns_name("mail.demo.test", &mut value);
                        value
                    })],
                    DNS_TYPE_TXT => vec![(DNS_TYPE_TXT, 60, {
                        let text = b"v=spf1 -all";
                        let mut value = vec![text.len() as u8];
                        value.extend_from_slice(text);
                        value
                    })],
                    _ => Vec::new(),
                };
                let response = dns_response_for(query, &answers);
                let _ = socket.send_to(&response, peer).await;
            }
        });
        let options = ProbeOptions::from_args(
            Some(2000),
            None,
            None,
            Some(addr.to_string()),
            None,
            None,
            None,
            None,
            None,
        )
        .unwrap();
        let info = dns_probe("demo.test", &options).await;
        assert!(info.resolved);
        assert_eq!(info.server.as_deref(), Some(addr.to_string().as_str()));
        assert!(info.addresses.contains(&"93.184.216.34".to_owned()));
        assert!(info.addresses.contains(&"::1".to_owned()));
        assert!(info.cname_chain.contains(&"edge.demo.test".to_owned()));
        let record = |kind: &str| info.records.iter().find(|item| item.record_type == kind);
        assert_eq!(record("A").unwrap().ttl, Some(300));
        assert_eq!(record("CNAME").unwrap().ttl, Some(120));
        assert_eq!(record("MX").unwrap().value, "10 mail.demo.test");
        assert_eq!(record("TXT").unwrap().value, "v=spf1 -all");
        server.abort();
    }

    #[tokio::test]
    async fn failed_probe_releases_registered_task() {
        let early = uuid::Uuid::new_v4().to_string();
        cancel_network_probe(early.clone());
        let cancelled = run_probe_command(
            Some(early),
            request("bad host", Vec::new(), default_options()),
            None,
        )
        .await;
        assert_eq!(cancelled.unwrap_err(), "检测已取消");
        let run_id = "failed-probe-cleanup-test".to_owned();
        let error = run_probe_command(
            Some(run_id.clone()),
            request("bad host", Vec::new(), default_options()),
            None,
        )
        .await
        .unwrap_err();
        assert_eq!(error, "请输入有效的域名或 IP 地址");
        assert!(!probe_tasks()
            .lock()
            .map(|tasks| tasks.active.contains_key(&run_id))
            .unwrap_or(true));
    }

    struct TestHttpServer {
        port: u16,
        received_hosts: Arc<Mutex<Vec<String>>>,
        requests: Arc<Mutex<u32>>,
        task: tokio::task::JoinHandle<()>,
    }

    impl TestHttpServer {
        async fn start(bind: &str) -> Option<Self> {
            let listener = tokio::net::TcpListener::bind(bind).await.ok()?;
            let port = listener.local_addr().unwrap().port();
            let received_hosts = Arc::new(Mutex::new(Vec::new()));
            let requests = Arc::new(Mutex::new(0u32));
            let hosts = received_hosts.clone();
            let count = requests.clone();
            let task = tokio::spawn(async move {
                while let Ok((mut socket, _)) = listener.accept().await {
                    let hosts = hosts.clone();
                    let count = count.clone();
                    tokio::spawn(async move {
                        use tokio::io::{AsyncReadExt, AsyncWriteExt};
                        let mut buf = [0u8; 4096];
                        let size = match socket.read(&mut buf).await {
                            Ok(size) if size > 0 => size,
                            _ => return,
                        };
                        let request = String::from_utf8_lossy(&buf[..size]).into_owned();
                        let mut lines = request.lines();
                        let request_line = lines.next().unwrap_or("");
                        let mut parts = request_line.split_whitespace();
                        let method = parts.next().unwrap_or("GET");
                        let path = parts.next().unwrap_or("/");
                        let host = lines
                            .find_map(|line| {
                                let (name, value) = line.split_once(':')?;
                                name.trim()
                                    .eq_ignore_ascii_case("host")
                                    .then(|| value.trim().to_owned())
                            })
                            .unwrap_or_default();
                        if let Ok(mut list) = hosts.lock() {
                            list.push(host.clone());
                        }
                        if let Ok(mut value) = count.lock() {
                            *value += 1;
                        }
                        let (status, extra_headers, body) = match path {
                            "/start" => (
                                "302 Found",
                                "Location: /final\r\n".to_owned(),
                                String::new(),
                            ),
                            "/loop" => ("302 Found", "Location: /loop\r\n".to_owned(), String::new()),
                            "/slow" => {
                                tokio::time::sleep(Duration::from_millis(1600)).await;
                                ("200 OK", String::new(), "slow".to_owned())
                            }
                            "/missing" => ("404 Not Found", String::new(), "missing".to_owned()),
                            "/error" => (
                                "500 Internal Server Error",
                                String::new(),
                                "error".to_owned(),
                            ),
                            "/final" => (
                                "200 OK",
                                "Content-Type: text/html; charset=utf-8\r\nX-Server-Test: ok\r\n".to_owned(),
                                "<html><head><title>Final Page</title></head><body>ok</body></html>".to_owned(),
                            ),
                            _ => (
                                "200 OK",
                                "Content-Type: text/html; charset=utf-8\r\nX-Server-Test: ok\r\n".to_owned(),
                                format!("<html><head><title>Path {path}</title></head><body>ok</body></html>"),
                            ),
                        };
                        let response = format!(
                            "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\nX-Echo-Host: {host}\r\n{extra_headers}\r\n{body}",
                            body.len()
                        );
                        if method == "HEAD" {
                            let head_only = format!(
                                "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\nX-Echo-Host: {host}\r\n{extra_headers}\r\n",
                                body.len()
                            );
                            let _ = socket.write_all(head_only.as_bytes()).await;
                        } else {
                            let _ = socket.write_all(response.as_bytes()).await;
                        }
                        let _ = socket.shutdown().await;
                    });
                }
            });
            Some(Self {
                port,
                received_hosts,
                requests,
                task,
            })
        }
    }

    impl Drop for TestHttpServer {
        fn drop(&mut self) {
            self.task.abort();
        }
    }

    #[tokio::test]
    async fn probes_custom_port_and_path_on_local_http_server() {
        let Some(server) = TestHttpServer::start("127.0.0.1:0").await else {
            return;
        };
        let options = ProbeOptions::from_args(
            Some(3000),
            None,
            Some("ipv4".into()),
            None,
            None,
            Some(2),
            None,
            None,
            None,
        )
        .unwrap();
        let target = format!("http://127.0.0.1:{}/final", server.port);
        let probe = probe_inner(request(&target, Vec::new(), options), None)
            .await
            .unwrap();
        assert_eq!(probe.host, "127.0.0.1");
        assert_eq!(probe.path, "/final");
        assert_eq!(probe.custom_port_number, Some(server.port));
        assert_eq!(probe.probe_ip.as_deref(), Some("127.0.0.1"));
        assert!(probe
            .custom_port
            .as_ref()
            .is_some_and(|item| item.reachable));
        assert!(probe.http.endpoint.reachable);
        assert_eq!(probe.http.endpoint.status, Some(200));
        assert_eq!(probe.http.http_version.as_deref(), Some("HTTP/1.1"));
        assert_eq!(probe.http.final_url.as_deref(), Some(target.as_str()));
        assert_eq!(probe.http.title.as_deref(), Some("Final Page"));
        assert!(probe
            .http
            .headers
            .iter()
            .any(|header| header.name == "x-server-test" && header.value == "ok"));
        let timings = probe.http.timings.as_ref().unwrap();
        assert_eq!(
            timings.tcp_ms,
            probe.custom_port.as_ref().unwrap().latency_ms
        );
        assert_eq!(probe.ping.latency_ms, timings.tcp_ms);
        assert!(timings.ttfb_ms.is_some());
        assert!(timings.total_ms.is_some());
        assert!(timings.dns_ms.is_some());
        let stats = probe.http.stats.as_ref().unwrap();
        assert_eq!(stats.samples, 2);
        assert!(stats.min_ms.is_some() && stats.max_ms.is_some());
        assert!(*server.requests.lock().unwrap() >= 2);
        assert!(!probe.https.endpoint.reachable);
    }

    #[tokio::test]
    async fn handles_redirects_and_detects_redirect_loops() {
        let Some(server) = TestHttpServer::start("127.0.0.1:0").await else {
            return;
        };
        let options = ProbeOptions::from_args(
            Some(2000),
            None,
            None,
            None,
            None,
            Some(1),
            Some(vec!["http".into()]),
            None,
            None,
        )
        .unwrap();
        let target = format!("http://127.0.0.1:{}/start", server.port);
        let probe = probe_inner(request(&target, Vec::new(), options), None)
            .await
            .unwrap();
        assert!(probe.http.endpoint.reachable);
        assert_eq!(probe.http.endpoint.status, Some(200));
        assert_eq!(probe.http.redirects.len(), 1);
        assert_eq!(probe.http.redirects[0].status, 302);
        assert_eq!(probe.http.title.as_deref(), Some("Final Page"));
        assert!(probe.dns.skipped);
        assert!(probe.icmp.skipped);
        assert!(probe.tcp80.skipped);
        assert!(probe.https.tls.as_ref().is_some_and(|tls| tls.skipped));

        let options = ProbeOptions::from_args(
            Some(2000),
            None,
            None,
            None,
            None,
            Some(1),
            Some(vec!["http".into()]),
            None,
            None,
        )
        .unwrap();
        let loop_target = format!("http://127.0.0.1:{}/loop", server.port);
        let probe = probe_inner(request(&loop_target, Vec::new(), options), None)
            .await
            .unwrap();
        assert!(!probe.http.endpoint.reachable);
        assert_eq!(probe.http.redirects.len(), 5);
        assert_eq!(
            probe.http.endpoint.message.as_deref(),
            Some("重定向次数过多")
        );
    }

    #[tokio::test]
    async fn handles_head_error_statuses_and_timeouts() {
        let Some(server) = TestHttpServer::start("127.0.0.1:0").await else {
            return;
        };
        let options = ProbeOptions::from_args(
            Some(2000),
            Some("HEAD".into()),
            None,
            None,
            None,
            Some(1),
            Some(vec!["http".into()]),
            None,
            None,
        )
        .unwrap();
        let target = format!("http://127.0.0.1:{}/missing", server.port);
        let probe = probe_inner(request(&target, Vec::new(), options), None)
            .await
            .unwrap();
        assert!(probe.http.endpoint.reachable);
        assert_eq!(probe.http.endpoint.status, Some(404));
        assert_eq!(probe.http.title, None);

        let options = ProbeOptions::from_args(
            Some(2000),
            None,
            None,
            None,
            None,
            Some(1),
            Some(vec!["http".into()]),
            None,
            None,
        )
        .unwrap();
        let target = format!("http://127.0.0.1:{}/error", server.port);
        let probe = probe_inner(request(&target, Vec::new(), options), None)
            .await
            .unwrap();
        assert!(probe.http.endpoint.reachable);
        assert_eq!(probe.http.endpoint.status, Some(500));

        let options = ProbeOptions::from_args(
            Some(1000),
            None,
            None,
            None,
            None,
            Some(1),
            Some(vec!["http".into()]),
            None,
            None,
        )
        .unwrap();
        let target = format!("http://127.0.0.1:{}/slow", server.port);
        let probe = probe_inner(request(&target, Vec::new(), options), None)
            .await
            .unwrap();
        assert!(!probe.http.endpoint.reachable);
        assert_eq!(probe.http.endpoint.message.as_deref(), Some("请求超时"));
    }

    #[tokio::test]
    async fn supports_host_header_multiple_ports_and_samples() {
        let Some(first) = TestHttpServer::start("127.0.0.1:0").await else {
            return;
        };
        let Some(second) = TestHttpServer::start("127.0.0.1:0").await else {
            return;
        };
        let options = ProbeOptions::from_args(
            Some(2000),
            None,
            None,
            None,
            None,
            Some(3),
            Some(vec!["tcp".into(), "http".into()]),
            Some("example.test".into()),
            None,
        )
        .unwrap();
        let target = format!("http://127.0.0.1:{}/hello?x=1", first.port);
        let probe = probe_inner(
            request(&target, vec![first.port, second.port], options),
            None,
        )
        .await
        .unwrap();
        assert_eq!(probe.custom_ports.len(), 2);
        assert!(probe
            .custom_ports
            .iter()
            .all(|item| item.endpoint.reachable));
        assert_eq!(probe.custom_port_number, Some(first.port));
        assert!(probe.http.endpoint.reachable);
        assert_eq!(
            probe
                .http
                .headers
                .iter()
                .find(|header| header.name == "x-echo-host")
                .map(|header| header.value.as_str()),
            Some("example.test")
        );
        let hosts = first.received_hosts.lock().unwrap().clone();
        let http_hosts: Vec<&String> = hosts.iter().filter(|host| !host.is_empty()).collect();
        assert!(http_hosts.len() >= 3);
        assert!(http_hosts
            .iter()
            .all(|host| host.as_str() == "example.test"));
        let stats = probe.http.stats.as_ref().unwrap();
        assert_eq!(stats.samples, 3);
        assert!(stats.jitter_ms.is_some());
        assert_eq!(probe.http.title.as_deref(), Some("Path /hello?x=1"));
    }

    #[tokio::test]
    async fn skips_requested_modules() {
        let Some(server) = TestHttpServer::start("127.0.0.1:0").await else {
            return;
        };
        let options = ProbeOptions::from_args(
            Some(2000),
            None,
            None,
            None,
            None,
            Some(1),
            Some(vec!["http".into()]),
            None,
            None,
        )
        .unwrap();
        let target = format!("http://127.0.0.1:{}/final", server.port);
        let probe = probe_inner(request(&target, Vec::new(), options), None)
            .await
            .unwrap();
        assert!(probe.dns.skipped);
        assert!(probe.icmp.skipped);
        assert!(probe.tcp80.skipped);
        assert!(probe.ping.skipped);
        assert!(probe.https.tls.as_ref().unwrap().skipped);
        assert!(probe.http.endpoint.reachable);
    }

    #[tokio::test]
    async fn https_never_replays_path_over_plain_http_and_dual_respects_checks() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let mut options = default_options();
        options.dual_stack = true;
        options.checks = Checks::from_args(Some(vec!["dns".into()]));
        let target = format!("https://127.0.0.1:{port}/private?token=fixture");
        let result = probe_inner(request(&target, vec![], options), None)
            .await
            .unwrap();
        let family = result.dual_stack.unwrap().ipv4.unwrap();
        assert!(
            family.tcp443.skipped
                && family.tcp80.skipped
                && family.http.skipped
                && family.https.skipped
        );
        assert!(timeout(Duration::from_millis(100), listener.accept())
            .await
            .is_err());
        let mut options = default_options();
        options.dual_stack = true;
        options.checks = Checks::from_args(Some(vec!["http".into()]));
        let server = async {
            use tokio::io::AsyncReadExt;
            for _ in 0..2 {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut byte = [0u8; 1];
                socket.read_exact(&mut byte).await.unwrap();
                assert_eq!(byte[0], 22, "expected TLS handshake only");
            }
        };
        let (result, _) = timeout(Duration::from_secs(4), async {
            tokio::join!(probe_inner(request(&target, vec![], options), None), server)
        })
        .await
        .unwrap();
        let result = result.unwrap();
        assert!(
            result.http.endpoint.skipped && result.dual_stack.unwrap().ipv4.unwrap().http.skipped
        );
    }

    #[tokio::test]
    async fn cancel_and_timeout_release_inflight_tls_socket() {
        use tokio::io::AsyncReadExt;
        for cancel in [true, false] {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = listener.local_addr().unwrap().port();
            let mut options = default_options();
            options.timeout = Duration::from_secs(1);
            options.checks = Checks::from_args(Some(vec!["tls".into()]));
            let id = uuid::Uuid::new_v4().to_string();
            let pending = run_probe_command(
                Some(id.clone()),
                request("127.0.0.1", vec![port], options),
                None,
            );
            let server = async {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut data = [0; 4096];
                assert!(socket.read(&mut data).await.unwrap() > 0);
                if cancel {
                    cancel_network_probe(id.clone());
                }
                let _ = socket.read_to_end(&mut Vec::new()).await;
            };
            let (result, _) = timeout(Duration::from_secs(3), async {
                tokio::join!(pending, server)
            })
            .await
            .unwrap();
            if cancel {
                assert_eq!(result.unwrap_err(), "检测已取消")
            } else {
                assert!(
                    result.is_err()
                        || result
                            .unwrap()
                            .https
                            .tls
                            .unwrap()
                            .message
                            .unwrap()
                            .contains("超时")
                )
            }
            assert!(!probe_tasks().lock().unwrap().active.contains_key(&id));
        }
    }

    #[tokio::test]
    async fn reports_dual_stack_families() {
        let Some(v4) = TestHttpServer::start("127.0.0.1:0").await else {
            return;
        };
        let v6 = TestHttpServer::start(&format!("[::1]:{}", v4.port)).await;
        let options = ProbeOptions::from_args(
            Some(2000),
            None,
            Some("both".into()),
            None,
            None,
            Some(1),
            Some(vec!["tcp".into(), "http".into()]),
            None,
            None,
        )
        .unwrap();
        let target = format!("http://localhost:{}/final", v4.port);
        let probe = probe_inner(request(&target, Vec::new(), options), None)
            .await
            .unwrap();
        let dual = probe.dual_stack.expect("dual stack result");
        let ipv4 = dual.ipv4.expect("ipv4 family");
        assert_eq!(ipv4.address, "127.0.0.1");
        assert_eq!(ipv4.tcp_port_number, Some(v4.port));
        assert!(ipv4.tcp_port.as_ref().is_some_and(|item| item.reachable));
        assert!(ipv4.http.reachable);
        assert_eq!(ipv4.http.status, Some(200));
        if let Some(_server) = v6 {
            let ipv6 = dual.ipv6.expect("ipv6 family");
            assert_eq!(ipv6.address, "::1");
            assert!(ipv6.tcp_port.as_ref().is_some_and(|item| item.reachable));
            assert!(ipv6.http.reachable);
            assert_eq!(ipv6.http.status, Some(200));
        }
    }

    #[tokio::test]
    #[ignore = "requires internet access"]
    async fn live_probe_example() {
        let options = ProbeOptions::from_args(
            Some(8000),
            None,
            None,
            None,
            None,
            Some(2),
            None,
            None,
            None,
        )
        .unwrap();
        let probe = probe_inner(
            request("https://example.com/?ybox=1", Vec::new(), options),
            None,
        )
        .await
        .unwrap();
        assert_eq!(probe.host, "example.com");
        assert_eq!(probe.path, "/?ybox=1");
        assert!(probe.dns.resolved);
        assert!(!probe.dns.addresses.is_empty());
        assert!(!probe.dns.records.is_empty());
        assert!(probe.dns.server.is_some());
        assert!(probe.tcp443.reachable);
        assert!(probe.https.endpoint.reachable);
        assert_eq!(probe.https.endpoint.status, Some(200));
        assert!(probe.https.http_version.is_some());
        assert!(probe.https.title.is_some());
        assert!(!probe.https.headers.is_empty());
        assert!(probe
            .https
            .timings
            .as_ref()
            .is_some_and(|t| t.tls_ms.is_some()));
        assert!(probe.https.stats.as_ref().is_some_and(|s| s.samples >= 1));
        assert!(probe
            .https
            .final_url
            .as_deref()
            .is_some_and(|url| url.contains("ybox=1")));
        let tls = probe.https.tls.as_ref().unwrap();
        assert!(tls.issuer.is_some());
        assert!(tls.valid_to.is_some());
        assert!(tls.protocol.is_some());
        assert!(tls.cipher.is_some());
        assert!(tls.san_match == Some(true));
        assert!(!tls.chain.is_empty());
        assert!(probe.icmp.available);
        assert!(probe.icmp.target_ip.is_some());
        assert!(probe.probe_ip.is_some());
    }
}
