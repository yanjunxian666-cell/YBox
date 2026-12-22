use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use reqwest::{Client, Method, Url};
use serde::{Deserialize, Serialize};
use std::net::{IpAddr, SocketAddr, UdpSocket};
use std::time::{Duration, Instant};

pub(crate) const MAX_HTTP_RESPONSE_BYTES: usize = 1_048_576;
const MAX_HTTP_REQUEST_BYTES: usize = 1_048_576;
pub(crate) const MAX_HTTP_URL_BYTES: usize = 8_192;
const MAX_HTTP_HEADERS: usize = 64;
const MAX_HTTP_HEADER_BYTES: usize = 16_384;

#[derive(Debug, Deserialize, Serialize)]
pub struct HttpHeader {
    pub(crate) name: String,
    pub(crate) value: String,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Deserialize)]
pub struct HttpRequest {
    url: String,
    method: String,
    headers: Vec<HttpHeader>,
    body: Option<String>,
    body_base64: Option<String>,
    timeout_ms: u64,
    #[serde(default = "default_true")]
    allow_private: bool,
}

#[derive(Debug, Serialize)]
pub struct HttpResponse {
    status: u16,
    status_text: String,
    http_version: String,
    headers: Vec<HttpHeader>,
    body: String,
    bytes_received: usize,
    truncated: bool,
    duration_ms: u64,
}

fn allowed_address(ip: std::net::IpAddr, private: bool) -> bool {
    match ip.to_canonical() {
        std::net::IpAddr::V4(ip) => {
            let [a, b, _, _] = ip.octets();
            if a == 0
                || a >= 224
                || ip.is_link_local()
                || ip.is_documentation()
                || (a == 100 && (64..=127).contains(&b))
                || (a == 198 && matches!(b, 18 | 19))
                || (a == 192 && b == 0)
                || ip.octets() == [168, 63, 129, 16]
            {
                return false;
            }
            private || !(ip.is_loopback() || ip.is_private())
        }
        std::net::IpAddr::V6(ip) => {
            let [a, b, ..] = ip.segments();
            (private && (ip.is_loopback() || ip.is_unique_local()))
                || ((a & 0xe000) == 0x2000
                    && a != 0x2002
                    && !(a == 0x2001 && (b < 0x200 || b == 0xdb8)))
        }
    }
}

async fn resolve_addresses(url: &Url) -> Result<Vec<SocketAddr>, String> {
    let host = url
        .host_str()
        .ok_or("缺少网络地址")?
        .trim_matches(['[', ']']);
    let port = url.port_or_known_default().ok_or("端口无效")?;
    let addresses = tokio::time::timeout(
        Duration::from_secs(5),
        tokio::net::lookup_host((host, port)),
    )
    .await
    .map_err(|_| "地址解析超时")?
    .map_err(|_| "地址解析失败")?;
    Ok(addresses.collect())
}

// Resolve once. Pin the validated destination while preserving the original host for TLS.
pub(crate) async fn checked_destination(url: &Url, private: bool) -> Result<SocketAddr, String> {
    let mut selected = None;
    for address in resolve_addresses(url).await? {
        if !allowed_address(address.ip(), private) {
            return Err("已阻止访问本机、内网或保留地址".into());
        }
        if selected.is_none() || address.is_ipv4() {
            selected = Some(address);
        }
    }
    selected.ok_or_else(|| "未找到可用地址".into())
}

fn is_probe_url(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port_or_known_default() == Some(443)
        && url.username().is_empty()
        && url.password().is_none()
        && matches!(
            url.host_str(),
            Some(
                "mirrors.tuna.tsinghua.edu.cn"
                    | "mirrors.nju.edu.cn"
                    | "mirrors.hust.edu.cn"
                    | "mirrors.sustech.edu.cn"
                    | "mirrors.cloud.tencent.com"
                    | "la.speedtest.clouvider.net"
                    | "speed.cloudflare.com"
                    | "myip.ipip.net"
                    | "ipinfo.io"
            )
        )
}

fn fake_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => matches!(v4.octets(), [198, 18 | 19, _, _]),
        IpAddr::V6(v6) => matches!(v6.segments(), [0x2001, 2, 0, ..]),
    }
}

// UDP connect selects a local interface without sending a packet.
pub(crate) fn route_source(destination: SocketAddr) -> Option<IpAddr> {
    let socket = UdpSocket::bind(if destination.is_ipv4() {
        "0.0.0.0:0"
    } else {
        "[::]:0"
    })
    .ok()?;
    socket.connect(destination).ok()?;
    Some(socket.local_addr().ok()?.ip())
}

fn probe_route(
    addresses: &[SocketAddr],
    source: impl Fn(SocketAddr) -> Option<IpAddr>,
) -> Result<(SocketAddr, Option<IpAddr>), String> {
    let mut public = None;
    let mut tunnel = None;
    for &address in addresses {
        if allowed_address(address.ip(), false) {
            if public.is_none() || address.is_ipv4() {
                public = Some(address);
            }
        } else if fake_ip(address.ip()) {
            // Only use a synthetic destination with a matching tunnel source.
            // A paired synthetic AAAA must not invalidate a usable IPv4 tunnel.
            if tunnel.is_some() && address.is_ipv6() {
                continue;
            }
            if let Some(local) = source(address).filter(|ip| {
                ip.is_ipv4()==address.is_ipv4() && *ip != address.ip() &&
                (fake_ip(*ip) || matches!(ip,IpAddr::V6(v6) if v6.segments()==[0xfdfe,0xdcba,0x9876,0,0,0,0,1]))
            }) {
                tunnel = Some((address, Some(local)));
            }
        } else {
            return Err("节点解析到本机、内网或保留地址，请检查 DNS 设置".into());
        }
    }
    public.map(|ip| (ip, None)).or(tunnel).ok_or_else(|| {
        if addresses.is_empty() {
            "未找到可用地址".into()
        } else {
            "检测到 Fake-IP，但未找到对应虚拟网卡，请检查代理的 TUN 模式或 DNS 设置".into()
        }
    })
}

use crate::network::speed_route::{self, Mode, Path};

pub(crate) async fn speed_client(
    url: &Url,
    timeout: Duration,
    source: Option<IpAddr>,
    ipv6: Option<bool>,
    custom: bool,
    mode: Mode,
) -> Result<(Client, Path), String> {
    if custom {
        if url.scheme() != "https"
            || !url.username().is_empty()
            || url.password().is_some()
            || url.fragment().is_some()
            || url.as_str().len() > 2048
        {
            return Err("自定义测速地址必须为无凭据、无片段的公网 HTTPS 地址".into());
        }
    } else if !is_probe_url(url) {
        return Err("不支持的网络检测节点".into());
    }
    let selected = speed_route::resolve(url, mode).await?;
    if let Some(proxy) = selected.proxy {
        if custom {
            return Err("自定义节点需要固定已校验的公网地址，请选择「系统路由」".into());
        }
        if source.is_some() || ipv6.is_some() {
            return Err(
                "代理服务器决定出口和目标协议。请将测速协议与网卡设为自动，或改用系统路由".into(),
            );
        }
        // Only fixed HTTPS targets reach this branch. The proxy resolves the
        // destination; resolving locally could leak DNS or pin a TUN Fake-IP.
        let client = speed_route::proxy_client(proxy, timeout)?;
        return Ok((client, selected.path));
    }
    let mut resolved = resolve_addresses(url).await?;
    if custom && resolved.iter().any(|a| !allowed_address(a.ip(), false)) {
        return Err("自定义节点不能使用内网、本机、Fake-IP 或保留地址".into());
    }
    if let Some(v6) = ipv6 {
        if source.is_some_and(|s| s.is_ipv6() != v6) {
            return Err("所选 IP 协议与绑定网卡地址冲突".into());
        }
        resolved.retain(|a| a.is_ipv6() == v6 && a.ip().to_canonical().is_ipv6() == v6);
        if resolved.is_empty() {
            return Err("该节点不支持所选 IP 协议".into());
        }
    }
    let (destination, local) = probe_route(&resolved, route_source)?;
    let mut candidates = vec![destination];
    if local.is_none() {
        for addr in resolved {
            if allowed_address(addr.ip(), false) && !candidates.contains(&addr) {
                candidates.push(addr)
            }
        }
    }
    let local = if let Some(source) = source {
        if local.is_some_and(|v| v != source) {
            return Err("所选网卡与代理隧道路由不匹配".into());
        }
        candidates.retain(|addr| addr.is_ipv4() == source.is_ipv4());
        if candidates.is_empty() {
            return Err("节点与所选网卡的 IP 协议不匹配".into());
        }
        if source.is_unspecified()
            || source.is_loopback()
            || UdpSocket::bind(SocketAddr::new(source, 0)).is_err()
        {
            return Err("网卡地址已失效，请重新选择".into());
        }
        Some(source)
    } else {
        local
    };
    Client::builder()
        .connect_timeout(Duration::from_secs(4))
        .timeout(timeout)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .local_address(local)
        .resolve_to_addrs(url.host_str().ok_or("缺少节点地址")?, &candidates)
        .build()
        .map(|client| (client, selected.path))
        .map_err(|error| format!("无法初始化网络检测请求：{error}"))
}

fn request_error(error: reqwest::Error) -> String {
    if error.is_timeout() {
        return "请求超时".to_owned();
    }
    format!("HTTP 请求失败：{}", error.without_url())
}

pub(crate) fn request_headers(headers: Vec<HttpHeader>) -> Result<HeaderMap, String> {
    if headers.len() > MAX_HTTP_HEADERS {
        return Err("最多支持 64 个请求头".to_owned());
    }
    let size: usize = headers
        .iter()
        .map(|entry| entry.name.len() + entry.value.len())
        .sum();
    if size > MAX_HTTP_HEADER_BYTES {
        return Err("请求头总大小不能超过 16 KiB".to_owned());
    }
    let mut result = HeaderMap::new();
    for entry in headers {
        let name = HeaderName::from_bytes(entry.name.as_bytes())
            .map_err(|_| "请求头名称包含无效字符".to_owned())?;
        if matches!(
            name.as_str(),
            "host"
                | "connection"
                | "content-length"
                | "keep-alive"
                | "proxy-authorization"
                | "te"
                | "trailer"
                | "transfer-encoding"
                | "upgrade"
        ) {
            return Err(format!("请求头 {} 由客户端管理", name));
        }
        let value = HeaderValue::from_str(&entry.value)
            .map_err(|_| format!("请求头 {} 的值包含无效字符", name))?;
        result.append(name, value);
    }
    Ok(result)
}

pub(crate) fn request_body(
    text: Option<String>,
    encoded: Option<String>,
) -> Result<Option<Vec<u8>>, String> {
    let bytes = match (text, encoded) {
        (Some(_), Some(_)) => return Err("请求只能包含一个请求体".to_owned()),
        (Some(text), None) => text.into_bytes(),
        (None, Some(encoded)) => {
            if encoded.len() > MAX_HTTP_REQUEST_BYTES.div_ceil(3) * 4 {
                return Err("请求体不能超过 1 MiB".to_owned());
            }
            STANDARD
                .decode(encoded)
                .map_err(|_| "二进制请求体无效".to_owned())?
        }
        (None, None) => return Ok(None),
    };
    if bytes.len() > MAX_HTTP_REQUEST_BYTES {
        return Err("请求体不能超过 1 MiB".to_owned());
    }
    Ok(Some(bytes))
}

pub(crate) fn allows_request_body(method: &Method) -> bool {
    !matches!(*method, Method::GET | Method::HEAD)
}

#[tauri::command]
pub async fn send_http_request(request: HttpRequest) -> Result<HttpResponse, String> {
    if request.url.len() > MAX_HTTP_URL_BYTES {
        return Err("请求 URL 不能超过 8 KiB".to_owned());
    }
    let mut url =
        Url::parse(request.url.trim()).map_err(|_| "请输入有效的 HTTP 或 HTTPS URL".to_owned())?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err("请输入有效的 HTTP 或 HTTPS URL".to_owned());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("请在授权页设置凭据".to_owned());
    }
    url.set_fragment(None);
    let method = match request.method.as_str() {
        "GET" => Method::GET,
        "POST" => Method::POST,
        "PUT" => Method::PUT,
        "PATCH" => Method::PATCH,
        "DELETE" => Method::DELETE,
        "HEAD" => Method::HEAD,
        "OPTIONS" => Method::OPTIONS,
        _ => return Err("不支持此 HTTP 方法".to_owned()),
    };
    let payload = request_body(request.body, request.body_base64)?;
    let headers = request_headers(request.headers)?;
    let timeout = Duration::from_millis(request.timeout_ms.clamp(1_000, 120_000));
    let destination = checked_destination(&url, request.allow_private).await?;
    let client = Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(timeout)
        .resolve(url.host_str().ok_or("缺少主机")?, destination)
        .build()
        .map_err(request_error)?;
    let mut builder = client.request(method.clone(), url).headers(headers);
    if allows_request_body(&method) {
        if let Some(body) = payload {
            builder = builder.body(body);
        }
    }
    let started = Instant::now();
    let mut response = builder.send().await.map_err(request_error)?;
    let status = response.status();
    let http_version = format!("{:?}", response.version());
    let headers = response
        .headers()
        .iter()
        .map(|(name, value)| HttpHeader {
            name: name.to_string(),
            value: String::from_utf8_lossy(value.as_bytes()).into_owned(),
        })
        .collect();
    let mut body = Vec::new();
    let mut truncated = false;
    // HEAD 的 Content-Length 表示对应 GET 的正文长度，响应本身没有正文。
    if method != Method::HEAD {
        while let Some(chunk) = response.chunk().await.map_err(request_error)? {
            let remaining = MAX_HTTP_RESPONSE_BYTES - body.len();
            body.extend_from_slice(&chunk[..chunk.len().min(remaining)]);
            if chunk.len() > remaining {
                truncated = true;
                break;
            }
        }
    }

    Ok(HttpResponse {
        status: status.as_u16(),
        status_text: status.canonical_reason().unwrap_or_default().to_owned(),
        http_version,
        headers,
        body: String::from_utf8_lossy(&body).into_owned(),
        bytes_received: body.len(),
        truncated,
        duration_ms: started.elapsed().as_millis() as u64,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::{
        io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
        net::TcpListener,
    };

    #[tokio::test]
    async fn sends_file_bytes_without_text_conversion() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let expected = [0, 255, 13, 10, 42, 128];
        let server = tokio::spawn(async move {
            let (socket, _) = listener.accept().await.unwrap();
            let mut reader = BufReader::new(socket);
            let mut line = String::new();
            reader.read_line(&mut line).await.unwrap();
            assert_eq!(line, "POST /upload HTTP/1.1\r\n");
            let mut length = None;
            loop {
                line.clear();
                assert!(reader.read_line(&mut line).await.unwrap() > 0);
                if line == "\r\n" {
                    break;
                }
                if let Some((name, value)) = line.split_once(':') {
                    if name.eq_ignore_ascii_case("content-length") {
                        length = Some(value.trim().parse().unwrap());
                    }
                }
            }
            let mut bytes = vec![0; length.unwrap()];
            reader.read_exact(&mut bytes).await.unwrap();
            assert_eq!(bytes, expected);
            reader
                .get_mut()
                .write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n")
                .await
                .unwrap();
        });
        let response = send_http_request(HttpRequest {
            url: format!("http://{address}/upload"),
            method: "POST".into(),
            headers: vec![HttpHeader {
                name: "Content-Type".into(),
                value: "application/octet-stream".into(),
            }],
            body: None,
            body_base64: Some(STANDARD.encode(expected)),
            timeout_ms: 1_000,
            allow_private: true,
        })
        .await
        .unwrap();
        server.await.unwrap();
        assert_eq!(response.status, 204);
    }

    #[tokio::test]
    async fn get_and_head_drop_request_bodies_and_head_keeps_the_response_empty() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            for expected in ["GET", "HEAD"] {
                let (socket, _) = listener.accept().await.unwrap();
                let mut reader = BufReader::new(socket);
                let mut line = String::new();
                reader.read_line(&mut line).await.unwrap();
                assert!(line.starts_with(expected), "{line}");
                let mut saw_length = false;
                loop {
                    line.clear();
                    reader.read_line(&mut line).await.unwrap();
                    if line == "\r\n" {
                        break;
                    }
                    let name = line.split(':').next().unwrap_or("");
                    if name.eq_ignore_ascii_case("content-length") {
                        saw_length = true;
                    }
                }
                assert!(!saw_length, "{expected} 不应携带请求体");
                let response: &[u8] = if expected == "HEAD" {
                    b"HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nhello"
                } else {
                    b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n"
                };
                reader.get_mut().write_all(response).await.unwrap();
            }
        });
        for method in ["GET", "HEAD"] {
            let response = send_http_request(HttpRequest {
                url: format!("http://{address}/item"),
                method: method.into(),
                headers: vec![],
                body: Some("should-not-send".into()),
                body_base64: None,
                timeout_ms: 1_000,
                allow_private: true,
            })
            .await
            .unwrap();
            assert!(response.body.is_empty(), "{method}");
            if method == "HEAD" {
                assert_eq!(response.status, 200);
                assert!(response.headers.iter().any(|header| {
                    header.name.eq_ignore_ascii_case("content-length") && header.value == "5"
                }));
            }
        }
        server.await.unwrap();
    }

    #[test]
    fn restricts_private_and_special_addresses() {
        for host in [
            "127.0.0.1",
            "::1",
            "::ffff:127.0.0.1",
            "10.1.1.2",
            "fd00::1",
            "169.254.169.254",
        ] {
            assert!(!allowed_address(host.parse().unwrap(), false));
        }
        assert!(allowed_address("10.1.1.2".parse().unwrap(), true));
        assert!(!allowed_address("169.254.169.254".parse().unwrap(), true));
        assert!(allowed_address("1.1.1.1".parse().unwrap(), false));
    }

    #[test]
    fn only_builtin_https_probes_can_use_the_tunnel() {
        assert!(is_probe_url(&Url::parse("https://myip.ipip.net/").unwrap()));
        for raw in [
            "http://myip.ipip.net",
            "https://ipinfo.io:8443/json",
            "https://ipinfo.io.example.org",
            "https://user@speed.cloudflare.com",
            "https://198.18.0.112",
        ] {
            assert!(!is_probe_url(&Url::parse(raw).unwrap()));
        }
        let fake: SocketAddr = "198.18.0.112:443".parse().unwrap();
        let local: IpAddr = "198.18.0.1".parse().unwrap();
        let public: SocketAddr = "1.1.1.1:443".parse().unwrap();
        assert!(!allowed_address(fake.ip(), false));
        assert!(!allowed_address(fake.ip(), true));
        assert_eq!(
            probe_route(&[fake], |_| Some(local)),
            Ok((fake, Some(local)))
        );
        assert_eq!(
            probe_route(&[public, fake], |_| Some(local)),
            Ok((public, None))
        );
        let fake6: SocketAddr = "[2001:2::42]:443".parse().unwrap();
        let local6: IpAddr = "fdfe:dcba:9876::1".parse().unwrap();
        for pair in [[fake, fake6], [fake6, fake]] {
            assert_eq!(
                probe_route(&pair, |ip| Some(if ip.is_ipv4() { local } else { local6 })),
                Ok((fake, Some(local)))
            );
        }
        assert_eq!(
            probe_route(&[fake6], |_| Some(local6)),
            Ok((fake6, Some(local6)))
        );
        assert!(probe_route(&[fake6], |_| Some("fd00::1".parse().unwrap())).is_err());
        assert!(probe_route(&[fake], |_| None).is_err());
        assert!(probe_route(&[fake], |_| Some(fake.ip())).is_err());
        assert!(probe_route(&[fake], |_| Some("192.168.1.2".parse().unwrap())).is_err());
        for blocked in [
            "127.0.0.1:443",
            "10.0.0.1:443",
            "169.254.169.254:443",
            "[::1]:443",
        ] {
            assert!(probe_route(&[fake, blocked.parse().unwrap()], |_| Some(local)).is_err());
        }
    }

    #[test]
    fn enforces_the_decoded_body_limit() {
        let oversized = vec![0; MAX_HTTP_REQUEST_BYTES + 1];
        assert!(request_body(None, Some(STANDARD.encode(oversized))).is_err());
        assert!(request_body(None, Some("invalid base64".into())).is_err());
        assert!(request_body(Some("text".into()), Some("AA==".into())).is_err());
    }

    #[test]
    fn serializes_http_response_with_frontend_field_names() {
        let value = serde_json::to_value(HttpResponse {
            status: 204,
            status_text: "No Content".into(),
            http_version: "HTTP/1.1".into(),
            headers: vec![HttpHeader {
                name: "content-type".into(),
                value: "application/json".into(),
            }],
            body: String::new(),
            bytes_received: 0,
            truncated: false,
            duration_ms: 12,
        })
        .unwrap();
        assert_eq!(
            value,
            serde_json::json!({
                "status": 204,
                "status_text": "No Content",
                "http_version": "HTTP/1.1",
                "headers": [{"name": "content-type", "value": "application/json"}],
                "body": "",
                "bytes_received": 0,
                "truncated": false,
                "duration_ms": 12
            })
        );
    }
}
