use super::cancel_network_probe;
use super::dns::*;
use super::http::*;
use super::icmp::*;
use super::probe::*;
use super::target::*;
use super::tls::*;
use super::types::*;
use std::net::{IpAddr, SocketAddr};
use std::str::FromStr;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::time::timeout;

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
        extract_html_title("<html><head><title>  Example &amp; Demo\n Page </title></head></html>")
            .as_deref(),
        Some("Example & Demo Page")
    );
    assert_eq!(
        extract_html_title("<HTML><TITLE lang=\"zh\">测试 &lt;标题&gt;</TITLE></HTML>").as_deref(),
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
    assert!(result.http.endpoint.skipped && result.dual_stack.unwrap().ipv4.unwrap().http.skipped);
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
#[cfg(feature = "live-tests")]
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
