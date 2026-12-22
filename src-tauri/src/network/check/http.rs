use super::target::*;
use super::types::*;
use std::net::SocketAddr;
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use url::Url;

pub(super) fn friendly_http_text(raw: &str) -> String {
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

pub(super) fn http_error_message(error: reqwest::Error) -> String {
    if error.is_timeout() {
        return "请求超时".into();
    }
    friendly_http_text(&error.without_url().to_string())
}

pub(super) fn truncate_chars(value: &str, limit: usize) -> String {
    value.chars().take(limit).collect()
}

pub(super) fn http_version_label(version: reqwest::Version) -> String {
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

pub(super) fn build_http_client(resolve: Option<(&str, SocketAddr)>) -> reqwest::Client {
    let mut builder = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .user_agent("YBox/0.1");
    if let Some((host, address)) = resolve {
        builder = builder.resolve(host, address);
    }
    builder.build().unwrap_or_else(|_| reqwest::Client::new())
}

pub(super) fn shared_http_client() -> reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| build_http_client(None)).clone()
}

pub(super) fn decode_basic_entities(raw: &str) -> String {
    raw.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
}

pub(super) fn extract_html_title(html: &str) -> Option<String> {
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

pub(super) fn collect_headers(headers: &reqwest::header::HeaderMap) -> Vec<HttpHeader> {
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

pub(super) fn header_value(headers: &[HttpHeader], name: &str) -> Option<String> {
    headers
        .iter()
        .find(|item| item.name.eq_ignore_ascii_case(name))
        .map(|item| item.value.clone())
}

pub(super) fn latency_stats(values: &[f64]) -> LatencyStats {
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
pub(super) struct HttpSettings {
    pub(super) method: reqwest::Method,
    pub(super) timeout: Duration,
    pub(super) samples: u32,
    pub(super) host_header: Option<String>,
    pub(super) read_body: bool,
}

pub(super) struct HttpRoundOutcome {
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

pub(super) async fn read_response_title(mut response: reqwest::Response) -> Option<String> {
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

pub(super) async fn http_round(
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

pub(super) async fn http_probe(
    client: &reqwest::Client,
    url: String,
    settings: &HttpSettings,
) -> HttpProbe {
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

pub(super) fn fill_timings(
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
