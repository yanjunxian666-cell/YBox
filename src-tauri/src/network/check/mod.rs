use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::Emitter;
use url::Url;

mod dns;
mod http;
mod icmp;
mod probe;
mod target;
mod tls;
mod types;

use dns::*;
use probe::*;
use types::*;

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
    crate::network::ip_info::open_in_browser(parsed.as_str())
}

#[cfg(test)]
mod tests;
