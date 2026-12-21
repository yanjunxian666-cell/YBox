//! Route selection is limited to the speed test and public exit lookup.
use reqwest::{Proxy, Url};
use serde::{Deserialize, Serialize};

#[derive(Default, Debug, Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    #[default]
    Auto,
    Proxy,
    System,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Path {
    pub via_proxy: bool,
    pub label: String,
}

impl Path {
    pub async fn describe_peer(
        &mut self,
        source: Option<std::net::IpAddr>,
        peer: Option<std::net::SocketAddr>,
    ) {
        if self.via_proxy {
            return;
        }
        if let Some(ip) =
            source.or_else(|| peer.and_then(crate::testing::http_tools::route_source))
        {
            if let Some(name) = crate::network::live::route_name(ip).await {
                self.label = format!("系统路由 · {name}");
            }
        }
    }
}

pub fn proxy_client(proxy: Proxy, timeout: std::time::Duration) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .no_proxy()
        .proxy(proxy)
        .connect_timeout(std::time::Duration::from_secs(6))
        .timeout(timeout)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "无法初始化系统代理连接".to_owned())
}

pub struct Selected {
    pub proxy: Option<Proxy>,
    pub path: Path,
}

fn matches_bypass(host: &str, list: &str) -> bool {
    list.split([';', ',', ' '])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .any(|pattern| {
            let pattern = pattern.trim_end_matches(":443").to_ascii_lowercase();
            let suffix = pattern.trim_start_matches('*');
            pattern == "*"
                || pattern == host
                || (pattern == "<local>" && !host.contains('.'))
                || (suffix.starts_with('.') && (host.ends_with(suffix) || host == &suffix[1..]))
        })
}

// Windows accepts a single proxy or a semicolon-separated per-protocol map.
fn https_proxy(list: &str) -> Option<String> {
    let mut fallback = None;
    for item in list.split([';', ' ', '\t']).filter(|s| !s.is_empty()) {
        if let Some((key, value)) = item.split_once('=') {
            if key.eq_ignore_ascii_case("https") {
                return Some(value.to_owned());
            }
            if key.eq_ignore_ascii_case("socks") {
                fallback = Some(format!("socks5h://{value}"))
            }
        } else if fallback.is_none() {
            fallback = Some(item.to_owned())
        }
    }
    fallback
}

#[cfg(windows)]
fn windows_proxy(url: &Url) -> Result<Option<String>, String> {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::{Foundation::GlobalFree, Networking::WinHttp::*};
    // WinHTTP allocates the output strings with GlobalAlloc. Copy and release
    // them on this thread, never include the raw configuration in UI errors.
    unsafe fn take(ptr: *mut u16) -> String {
        if ptr.is_null() {
            return String::new();
        }
        let mut len = 0;
        while *ptr.add(len) != 0 {
            len += 1
        }
        let s = String::from_utf16_lossy(std::slice::from_raw_parts(ptr, len));
        GlobalFree(ptr.cast());
        s
    }
    unsafe {
        let mut config = WINHTTP_CURRENT_USER_IE_PROXY_CONFIG::default();
        if WinHttpGetIEProxyConfigForCurrentUser(&mut config) == 0 {
            return Err("无法读取 Windows 代理配置，请检查系统网络设置".into());
        }
        let manual = take(config.lpszProxy);
        let bypass = take(config.lpszProxyBypass);
        let pac = take(config.lpszAutoConfigUrl);
        if !pac.is_empty() {
            let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<_>>();
            let script = wide(&pac);
            let target = wide(url.as_str());
            let session = WinHttpOpen(null(), WINHTTP_ACCESS_TYPE_NO_PROXY, null(), null(), 0);
            if session.is_null() {
                return Err("无法初始化 PAC 解析".into());
            }
            WinHttpSetTimeouts(session, 2500, 2500, 2500, 2500);
            let mut opts = WINHTTP_AUTOPROXY_OPTIONS {
                dwFlags: WINHTTP_AUTOPROXY_CONFIG_URL,
                lpszAutoConfigUrl: script.as_ptr(),
                ..Default::default()
            };
            let mut result = WINHTTP_PROXY_INFO {
                dwAccessType: 0,
                lpszProxy: null_mut(),
                lpszProxyBypass: null_mut(),
            };
            let ok = WinHttpGetProxyForUrl(session, target.as_ptr(), &mut opts, &mut result);
            WinHttpCloseHandle(session);
            if ok == 0 {
                return Err("PAC 代理解析失败，已停止请求".into());
            }
            let list = take(result.lpszProxy);
            let _ = take(result.lpszProxyBypass);
            return match result.dwAccessType {
                WINHTTP_ACCESS_TYPE_NO_PROXY => Ok(None),
                WINHTTP_ACCESS_TYPE_NAMED_PROXY => https_proxy(&list)
                    .map(Some)
                    .ok_or_else(|| "PAC 未返回可用代理".into()),
                _ => Err("无法识别 PAC 代理类型".into()),
            };
        }
        if !manual.is_empty() {
            if matches_bypass(url.host_str().unwrap_or_default(), &bypass) {
                return Ok(None);
            }
            return Ok(https_proxy(&manual));
        }
    }
    Ok(environment_proxy(url))
}

fn environment_proxy(url: &Url) -> Option<String> {
    let env = |names: &[&str]| {
        names
            .iter()
            .find_map(|n| std::env::var(n).ok().filter(|s| !s.is_empty()))
    };
    if matches_bypass(
        url.host_str().unwrap_or_default(),
        &env(&["NO_PROXY", "no_proxy"]).unwrap_or_default(),
    ) {
        return None;
    }
    env(&["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"])
}

fn select(mode: Mode, raw: Option<String>) -> Result<Selected, String> {
    let Some(raw) = raw else {
        if mode == Mode::Proxy {
            return Err(
                "此目标未匹配到 HTTPS 代理，已阻止直连。仅开启 VPN / TUN 时请选择系统路由".into(),
            );
        }
        return Ok(Selected {
            proxy: None,
            path: Path {
                via_proxy: false,
                label: "系统路由".into(),
            },
        });
    };
    let invalid = "系统代理格式不支持，请检查代理设置";
    let addr = if raw.contains("://") {
        raw
    } else {
        format!("http://{raw}")
    };
    let url = Url::parse(&addr).map_err(|_| invalid)?;
    if !matches!(url.scheme(), "http" | "https" | "socks5" | "socks5h")
        || url.host().is_none()
        || url.query().is_some()
        || url.fragment().is_some()
        || !url.path().trim_matches('/').is_empty()
    {
        return Err(invalid.into());
    }
    let proxy = Proxy::all(url.clone()).map_err(|_| invalid)?;
    let port = url.port_or_known_default().unwrap_or(1080);
    let label = format!("系统代理 · {}:{}", url.host_str().unwrap_or_default(), port);
    Ok(Selected {
        proxy: Some(proxy),
        path: Path {
            via_proxy: true,
            label,
        },
    })
}

pub async fn resolve(url: &Url, mode: Mode) -> Result<Selected, String> {
    if mode == Mode::System {
        return select(mode, None);
    }
    #[cfg(windows)]
    let raw = {
        let target = url.clone();
        tokio::time::timeout(
            std::time::Duration::from_secs(6),
            tokio::task::spawn_blocking(move || windows_proxy(&target)),
        )
        .await
        .map_err(|_| "代理配置查询超时")?
        .map_err(|_| "读取系统代理失败")??
    };
    #[cfg(not(windows))]
    let raw = environment_proxy(url);
    select(mode, raw)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn failed_proxy_never_retries_direct() {
        use tokio::{
            io::{AsyncReadExt, AsyncWriteExt},
            net::TcpListener,
        };
        let proxy = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let target = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let selected = select(Mode::Proxy, Some(proxy.local_addr().unwrap().to_string())).unwrap();
        let client =
            proxy_client(selected.proxy.unwrap(), std::time::Duration::from_secs(2)).unwrap();
        let task = async {
            let (mut stream, _) = proxy.accept().await.unwrap();
            let mut bytes = Vec::new();
            while !bytes.ends_with(b"\r\n\r\n") {
                bytes.push(stream.read_u8().await.unwrap())
            }
            assert!(bytes.starts_with(b"CONNECT "));
            stream
                .write_all(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n")
                .await
                .unwrap();
        };
        let url = format!("https://{}/", target.local_addr().unwrap());
        tokio::time::timeout(std::time::Duration::from_secs(3),async{
            tokio::select!{
                _=target.accept()=>panic!("unexpected direct connection"),
                ((),result)=async{tokio::join!(task,client.get(url).send())}=>assert!(result.is_err())
            }
        }).await.unwrap();
    }

    #[test]
    fn respects_protocol_bypass_and_required_proxy() {
        assert_eq!(
            https_proxy("http=one:80;https=localhost:7890").as_deref(),
            Some("localhost:7890")
        );
        assert_eq!(
            https_proxy("127.0.0.1:7890").as_deref(),
            Some("127.0.0.1:7890")
        );
        assert!(matches_bypass(
            "speed.cloudflare.com",
            "<local>;*.cloudflare.com"
        ));
        assert!(!matches_bypass(
            "speed.cloudflare.com",
            "localhost;*.example.com"
        ));
        assert!(select(Mode::Proxy, None).is_err());
        assert!(select(Mode::Auto, Some("invalid://bad".into())).is_err());
        let selected = select(
            Mode::Proxy,
            Some("http://user:secret@localhost:8080".into()),
        )
        .unwrap();
        assert!(selected.path.via_proxy);
        assert_eq!(selected.path.label, "系统代理 · localhost:8080");
    }
}
