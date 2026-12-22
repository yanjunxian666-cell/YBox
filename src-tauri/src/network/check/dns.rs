use super::icmp::*;
use super::target::*;
use super::types::*;
use std::collections::HashSet;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::str::FromStr;
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::time::timeout;

pub(super) fn next_dns_id() -> u16 {
    static NEXT: AtomicU16 = AtomicU16::new(0x1000);
    NEXT.fetch_add(1, Ordering::Relaxed)
}

pub(super) fn encode_dns_name(name: &str, out: &mut Vec<u8>) {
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

pub(super) fn build_dns_query(id: u16, name: &str, qtype: u16) -> Vec<u8> {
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

pub(super) struct DnsAnswer {
    pub(super) record_type: String,
    pub(super) name: String,
    pub(super) value: String,
    pub(super) ttl: u32,
}

pub(super) struct ParsedDns {
    pub(super) rcode: u8,
    pub(super) truncated: bool,
    pub(super) answers: Vec<DnsAnswer>,
}

pub(super) fn parse_dns_name(data: &[u8], offset: usize) -> Option<(String, usize)> {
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

pub(super) fn parse_txt_rdata(rdata: &[u8]) -> Option<String> {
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

pub(super) fn parse_dns_response(data: &[u8], id: u16) -> Result<ParsedDns, String> {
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

pub(super) async fn dns_query_tcp(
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

pub(super) async fn dns_query(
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

#[cfg(any(windows, test))]
pub(super) fn parse_ipconfig_dns_output(text: &str) -> Vec<IpAddr> {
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
pub(super) fn parse_resolv_conf(text: &str) -> Vec<IpAddr> {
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
pub(super) async fn discover_system_dns_servers() -> Vec<IpAddr> {
    let mut command = hidden_command("ipconfig");
    command.arg("/all").kill_on_drop(true);
    match command.output().await {
        Ok(output) => parse_ipconfig_dns_output(&decode_oem_output(&output.stdout)),
        Err(_) => Vec::new(),
    }
}

#[cfg(unix)]
pub(super) async fn discover_system_dns_servers() -> Vec<IpAddr> {
    std::fs::read_to_string("/etc/resolv.conf")
        .map(|text| parse_resolv_conf(&text))
        .unwrap_or_default()
}

#[cfg(not(any(windows, unix)))]
pub(super) async fn discover_system_dns_servers() -> Vec<IpAddr> {
    Vec::new()
}

pub(super) async fn system_dns_servers() -> Vec<IpAddr> {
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

pub(super) async fn resolve_host_addresses(host: &str, timeout_duration: Duration) -> Vec<String> {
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

pub(super) fn dns_type_code(record_type: &str) -> Option<u16> {
    match record_type {
        "A" => Some(DNS_TYPE_A),
        "AAAA" => Some(DNS_TYPE_AAAA),
        "CNAME" => Some(DNS_TYPE_CNAME),
        "MX" => Some(DNS_TYPE_MX),
        "TXT" => Some(DNS_TYPE_TXT),
        _ => None,
    }
}

pub(super) async fn dns_probe(host: &str, options: &ProbeOptions) -> DnsInfo {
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

pub(super) fn push_dns_record(records: &mut Vec<DnsRecord>, record: DnsRecord) {
    let exists = records.iter().any(|item| {
        item.record_type == record.record_type
            && item.name == record.name
            && item.value == record.value
    });
    if !exists {
        records.push(record);
    }
}

pub(super) async fn dns_probe_lookup_fallback(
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

pub(super) fn friendly_dns_error(error: &std::io::Error) -> String {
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
