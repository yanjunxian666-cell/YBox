use crate::http_tools::checked_destination;
use reqwest::{Client, Url};
use serde::{Deserialize, Serialize};
use std::net::IpAddr;
use std::str::FromStr;
use std::time::Duration;

const IPIP_URL: &str = "https://myip.ipip.net";
const IPINFO_URL: &str = "https://ipinfo.io/json";
const MAX_BODY_BYTES: usize = 64 * 1024;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IpInfo {
    pub ip: String,
    pub family: &'static str,
    pub country: Option<String>,
    pub region: Option<String>,
    pub city: Option<String>,
    pub isp: Option<String>,
    pub timezone: Option<String>,
    pub source: &'static str,
}

#[derive(Deserialize)]
struct IpInfoIoResponse {
    ip: Option<String>,
    city: Option<String>,
    region: Option<String>,
    country: Option<String>,
    org: Option<String>,
    timezone: Option<String>,
}

fn non_empty(value: Option<String>) -> Option<String> {
    value
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
}

fn build(
    raw_ip: &str,
    country: Option<String>,
    region: Option<String>,
    city: Option<String>,
    isp: Option<String>,
    timezone: Option<String>,
    source: &'static str,
) -> Result<IpInfo, String> {
    let parsed = IpAddr::from_str(raw_ip.trim()).map_err(|_| "无法识别公网 IP 地址".to_owned())?;
    Ok(IpInfo {
        ip: parsed.to_string(),
        family: if parsed.is_ipv4() { "IPv4" } else { "IPv6" },
        country: non_empty(country),
        region: non_empty(region),
        city: non_empty(city),
        isp: non_empty(isp),
        timezone: non_empty(timezone),
        source,
    })
}

fn parse_ipip(text: &str) -> Result<IpInfo, String> {
    let (_, after_ip) = text
        .split_once("IP：")
        .or_else(|| text.split_once("IP:"))
        .ok_or_else(|| "ipip.net 返回格式无法识别".to_owned())?;
    let ip = after_ip
        .split_whitespace()
        .next()
        .ok_or_else(|| "ipip.net 未返回 IP 地址".to_owned())?;
    let location = text
        .split_once("来自于：")
        .or_else(|| text.split_once("来自于:"))
        .map(|(_, value)| value.trim())
        .unwrap_or_default();
    let parts: Vec<&str> = location.split_whitespace().collect();
    let country = parts.first().map(|value| (*value).to_owned());
    let (region, isp) = match parts.len() {
        0 | 1 => (None, None),
        2 => (Some(parts[1].to_owned()), None),
        _ => (
            Some(parts[1..parts.len() - 1].join(" ")),
            Some(parts[parts.len() - 1].to_owned()),
        ),
    };
    build(ip, country, region, None, isp, None, "ipip.net")
}

fn parse_ipinfo(text: &str) -> Result<IpInfo, String> {
    let response: IpInfoIoResponse =
        serde_json::from_str(text).map_err(|_| "ipinfo.io 返回格式无法识别".to_owned())?;
    let ip = response
        .ip
        .as_deref()
        .ok_or_else(|| "ipinfo.io 未返回 IP 地址".to_owned())?;
    build(
        ip,
        response.country,
        response.region,
        response.city,
        response.org,
        response.timezone,
        "ipinfo.io",
    )
}

async fn fetch_text(raw: &str) -> Result<String, String> {
    let url = Url::parse(raw).map_err(|_| "IP 查询地址无效".to_owned())?;
    let destination = checked_destination(&url, false).await?;
    let host = url.host_str().ok_or("IP 查询地址缺少主机")?;
    let client = Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(REQUEST_TIMEOUT)
        .resolve(host, destination)
        .build()
        .map_err(|error| format!("无法初始化查询请求：{error}"))?;
    let mut response = client
        .get(url)
        .header(reqwest::header::USER_AGENT, "YBox/0.1")
        .send()
        .await
        .map_err(|error| {
            if error.is_timeout() {
                "请求超时".to_owned()
            } else {
                format!("网络请求失败：{}", error.without_url())
            }
        })?;
    if !response.status().is_success() {
        return Err(format!("节点返回 HTTP {}", response.status().as_u16()));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| format!("读取结果失败：{}", error.without_url()))?
    {
        if bytes.len() + chunk.len() > MAX_BODY_BYTES {
            return Err("返回内容超过大小限制".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

async fn lookup_ipip() -> Result<IpInfo, String> {
    let text = fetch_text(IPIP_URL).await?;
    parse_ipip(&text)
}

async fn lookup_ipinfo() -> Result<IpInfo, String> {
    let text = fetch_text(IPINFO_URL).await?;
    parse_ipinfo(&text)
}

#[tauri::command]
pub async fn lookup_ip_info() -> Result<IpInfo, String> {
    // Start the fallback immediately so a slow or blocked ipip.net does not double the wait.
    let fallback = tokio::spawn(lookup_ipinfo());
    match lookup_ipip().await {
        Ok(info) => {
            fallback.abort();
            Ok(info)
        }
        Err(first) => match fallback.await {
            Ok(Ok(info)) => Ok(info),
            Ok(Err(second)) => Err(format!(
                "无法获取公网 IP 信息：ipip.net：{first}；ipinfo.io：{second}"
            )),
            Err(error) => Err(format!(
                "无法获取公网 IP 信息：ipip.net：{first}；ipinfo.io：{error}"
            )),
        },
    }
}

fn map_url(query: &str) -> Result<Url, String> {
    let query = query.trim();
    if query.is_empty() || query.chars().count() > 200 || query.chars().any(char::is_control) {
        return Err("位置信息无效，无法打开地图".into());
    }
    let mut url =
        Url::parse("https://uri.amap.com/search").map_err(|_| "地图地址无效".to_owned())?;
    url.query_pairs_mut()
        .append_pair("keyword", query)
        .append_pair("src", "ybox")
        .append_pair("callnative", "0");
    Ok(url)
}

fn open_in_browser(url: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("rundll32.exe")
            .args(["url.dll,FileProtocolHandler", url])
            .creation_flags(0x0800_0000)
            .spawn()
            .map_err(|error| format!("无法打开系统浏览器：{error}"))?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(url)
            .spawn()
            .map_err(|error| format!("无法打开系统浏览器：{error}"))?;
        Ok(())
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(url)
            .spawn()
            .map_err(|error| format!("无法打开系统浏览器：{error}"))?;
        Ok(())
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos", unix)))]
    {
        let _ = url;
        Err("当前平台暂不支持打开地图".into())
    }
}

#[tauri::command]
pub fn open_ip_map(query: String) -> Result<(), String> {
    let url = map_url(&query)?;
    open_in_browser(url.as_str())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ipip_text_response() {
        let info = parse_ipip("当前 IP：14.119.122.133 来自于：中国 广东 珠海 电信\n").unwrap();
        assert_eq!(info.ip, "14.119.122.133");
        assert_eq!(info.family, "IPv4");
        assert_eq!(info.country.as_deref(), Some("中国"));
        assert_eq!(info.region.as_deref(), Some("广东 珠海"));
        assert_eq!(info.city, None);
        assert_eq!(info.isp.as_deref(), Some("电信"));
        assert_eq!(info.source, "ipip.net");
    }

    #[test]
    fn parses_ipip_ipv6_text_response() {
        let info = parse_ipip("当前 IP：240e:3b7:1a00::1 来自于：中国 广东 电信").unwrap();
        assert_eq!(info.family, "IPv6");
        assert_eq!(info.region.as_deref(), Some("广东"));
        assert_eq!(info.isp.as_deref(), Some("电信"));
    }

    #[test]
    fn parses_ipinfo_json_response() {
        let info = parse_ipinfo(
            r#"{"ip":"14.119.122.133","city":"Guangzhou","region":"Guangdong","country":"CN","org":"AS4134 CHINANET BACKBONE","timezone":"Asia/Shanghai"}"#,
        )
        .unwrap();
        assert_eq!(info.ip, "14.119.122.133");
        assert_eq!(info.country.as_deref(), Some("CN"));
        assert_eq!(info.region.as_deref(), Some("Guangdong"));
        assert_eq!(info.city.as_deref(), Some("Guangzhou"));
        assert_eq!(info.isp.as_deref(), Some("AS4134 CHINANET BACKBONE"));
        assert_eq!(info.timezone.as_deref(), Some("Asia/Shanghai"));
        assert_eq!(info.source, "ipinfo.io");
    }

    #[test]
    fn rejects_unrecognized_payloads() {
        assert!(parse_ipip("unexpected").is_err());
        assert!(parse_ipip("当前 IP：not-an-ip 来自于：中国").is_err());
        assert!(parse_ipinfo("<html>challenge</html>").is_err());
        assert!(parse_ipinfo("{}").is_err());
    }

    #[test]
    fn builds_encoded_amap_search_url() {
        let url = map_url("中国 广东 珠海").unwrap();
        assert_eq!(url.scheme(), "https");
        assert_eq!(url.host_str(), Some("uri.amap.com"));
        assert_eq!(url.path(), "/search");
        let pairs: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
        assert_eq!(
            pairs.get("keyword").map(String::as_str),
            Some("中国 广东 珠海")
        );
        assert_eq!(pairs.get("src").map(String::as_str), Some("ybox"));
        assert!(map_url("  ").is_err());
        assert!(map_url("bad\nlocation").is_err());
        assert!(map_url(&"很".repeat(201)).is_err());
        assert!(open_ip_map(String::new()).is_err());
    }

    #[tokio::test]
    #[ignore = "requires internet access"]
    async fn looks_up_public_ip_info_live() {
        let info = lookup_ip_info().await.unwrap();
        assert!(!info.ip.is_empty());
        assert!(info.family == "IPv4" || info.family == "IPv6");
    }
}
