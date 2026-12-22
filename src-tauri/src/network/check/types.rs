use serde::Serialize;
use std::collections::HashSet;
use std::net::{IpAddr, SocketAddr};
use std::str::FromStr;
use std::sync::Arc;
use std::time::Duration;

pub(super) const DEFAULT_TIMEOUT_MS: u64 = 6000;
pub(super) const MIN_TIMEOUT_MS: u64 = 1000;
pub(super) const MAX_TIMEOUT_MS: u64 = 30000;
pub(super) const PING_COUNT: u32 = 4;
pub(super) const MAX_PORTS: usize = 8;
pub(super) const MAX_HTTP_SAMPLES: u32 = 5;
pub(super) const BODY_PREFIX_LIMIT: usize = 64 * 1024;
pub(super) const MAX_HEADERS: usize = 40;
pub(super) const MAX_HEADER_VALUE_CHARS: usize = 300;
pub(super) const DNS_TYPE_A: u16 = 1;
pub(super) const DNS_TYPE_CNAME: u16 = 5;
pub(super) const DNS_TYPE_MX: u16 = 15;
pub(super) const DNS_TYPE_TXT: u16 = 16;
pub(super) const DNS_TYPE_AAAA: u16 = 28;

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
    pub(super) fn failed(message: impl Into<String>) -> Self {
        Self {
            reachable: false,
            latency_ms: None,
            status: None,
            message: Some(message.into()),
            skipped: false,
        }
    }

    pub(super) fn skipped() -> Self {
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
    pub(super) fn skipped() -> Self {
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
    pub(super) fn failed(
        message: impl Into<String>,
        final_url: String,
        redirects: Vec<RedirectHop>,
    ) -> Self {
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

    pub(super) fn skipped() -> Self {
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
    pub(super) fn skipped() -> Self {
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
    pub(super) fn skipped() -> Self {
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

pub(super) type ProgressReporter = Arc<dyn Fn(ProbeProgress) + Send + Sync>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum IpFamily {
    Auto,
    V4,
    V6,
}

#[derive(Clone, Copy, Debug)]
pub(super) struct Checks {
    pub(super) dns: bool,
    pub(super) icmp: bool,
    pub(super) tcp: bool,
    pub(super) http: bool,
    pub(super) tls: bool,
}

impl Checks {
    pub(super) fn all() -> Self {
        Self {
            dns: true,
            icmp: true,
            tcp: true,
            http: true,
            tls: true,
        }
    }

    pub(super) fn from_args(value: Option<Vec<String>>) -> Self {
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

pub(super) struct ProbeOptions {
    pub(super) timeout: Duration,
    pub(super) method: reqwest::Method,
    pub(super) ip_family: IpFamily,
    pub(super) dual_stack: bool,
    pub(super) https_only: bool,
    pub(super) dns_server: Option<String>,
    pub(super) dns_server_addr: Option<SocketAddr>,
    pub(super) record_types: Vec<String>,
    pub(super) samples: u32,
    pub(super) checks: Checks,
    pub(super) host_header: Option<String>,
    pub(super) sni: Option<String>,
}

pub(super) fn parse_dns_server(
    value: Option<String>,
) -> Result<Option<(String, Option<SocketAddr>)>, String> {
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

pub(super) fn normalize_record_types(value: Option<Vec<String>>) -> Vec<String> {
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

pub(super) fn parse_host_override(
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
    pub(super) fn from_args(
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
