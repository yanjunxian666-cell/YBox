use crate::network::speed_test::SpeedTests;
use serde::Serialize;
use std::net::IpAddr;
use tauri::{ipc::Channel, State};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Adapter {
    index: u32,
    name: String,
    kind: &'static str,
    addresses: Vec<IpAddr>,
    preferred: bool,
    rx: u64,
    tx: u64,
    link_mbps: Option<u64>,
    transmit_mbps: Option<u64>,
    software: bool,
    wifi: Option<Wifi>,
}
#[derive(Serialize)]
struct Wifi {
    ssid: String,
    signal: u32,
    channel: Option<u32>,
    protocol: &'static str,
    mhz: Option<u32>,
}

#[cfg(windows)]
mod win {
    use super::*;
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::{
        NetworkManagement::{IpHelper::*, Ndis::IfOperStatusUp, WiFi::*},
        Networking::WinSock::*,
    };

    struct Table<T>(*mut T);
    impl<T> Drop for Table<T> {
        fn drop(&mut self) {
            unsafe { FreeMibTable(self.0.cast()) }
        }
    }

    fn wireless(row: &MIB_IF_ROW2) -> Option<Wifi> {
        // Only query the current association. No network scan or saved profiles.
        unsafe {
            let mut handle = null_mut();
            let mut version = 0;
            if WlanOpenHandle(2, null(), &mut version, &mut handle) != 0 {
                return None;
            }
            let mut size = 0;
            let mut data = null_mut();
            let result = if WlanQueryInterface(
                handle,
                &row.InterfaceGuid,
                wlan_intf_opcode_current_connection,
                null(),
                &mut size,
                &mut data,
                null_mut(),
            ) == 0
            {
                let info = if size as usize >= std::mem::size_of::<WLAN_CONNECTION_ATTRIBUTES>() {
                    let attrs =
                        (*data.cast::<WLAN_CONNECTION_ATTRIBUTES>()).wlanAssociationAttributes;
                    let id = attrs.dot11Ssid;
                    let mut list = null_mut();
                    let mut mhz = None;
                    // Match the connected BSSID in the cached list. Channel numbers alone overlap across bands.
                    if WlanGetNetworkBssList(
                        handle,
                        &row.InterfaceGuid,
                        null(),
                        dot11_BSS_type_any,
                        0,
                        null(),
                        &mut list,
                    ) == 0
                    {
                        let count = (*list).dwNumberOfItems as usize;
                        let bytes = ((*list).dwTotalSize as usize)
                            .saturating_sub(std::mem::offset_of!(WLAN_BSS_LIST, wlanBssEntries));
                        if count <= bytes / std::mem::size_of::<WLAN_BSS_ENTRY>() {
                            let entries = std::slice::from_raw_parts(
                                std::ptr::addr_of!((*list).wlanBssEntries).cast::<WLAN_BSS_ENTRY>(),
                                count,
                            );
                            mhz = entries
                                .iter()
                                .find(|item| item.dot11Bssid == attrs.dot11Bssid)
                                .map(|item| item.ulChCenterFrequency / 1000);
                        }
                        WlanFreeMemory(list.cast());
                    }
                    Some(Wifi {
                        mhz,
                        protocol: match attrs.dot11PhyType {
                            11 => "Wi-Fi 7 (802.11be)",
                            10 => "Wi-Fi 6 (802.11ax)",
                            8 => "Wi-Fi 5 (802.11ac)",
                            7 => "Wi-Fi 4 (802.11n)",
                            6 => "802.11g",
                            5 => "802.11b",
                            4 => "802.11a",
                            _ => "未知协议",
                        },
                        ssid: String::from_utf8_lossy(
                            &id.ucSSID[..(id.uSSIDLength as usize).min(32)],
                        )
                        .into_owned(),
                        signal: attrs.wlanSignalQuality,
                        channel: None,
                    })
                } else {
                    None
                };
                WlanFreeMemory(data);
                info
            } else {
                None
            };
            let mut result = result;
            if let Some(info) = &mut result {
                data = null_mut();
                if WlanQueryInterface(
                    handle,
                    &row.InterfaceGuid,
                    wlan_intf_opcode_channel_number,
                    null(),
                    &mut size,
                    &mut data,
                    null_mut(),
                ) == 0
                {
                    if size >= 4 {
                        info.channel = Some(*data.cast::<u32>());
                    }
                    WlanFreeMemory(data);
                }
            }
            WlanCloseHandle(handle, null());
            result
        }
    }

    pub fn snapshot() -> Result<Vec<Adapter>, String> {
        // Both tables are OS allocations with NumEntries trailing rows; retain
        // ownership until all aliases, addresses and counters have been copied.
        unsafe {
            let mut rows = null_mut();
            if GetIfTable2(&mut rows) != 0 {
                return Err("无法读取网卡计数器".into());
            }
            let rows = Table(rows);
            let mut ips = null_mut();
            if GetUnicastIpAddressTable(AF_UNSPEC, &mut ips) != 0 {
                return Err("无法读取网卡地址".into());
            }
            let ips = Table(ips);
            let addrs = std::slice::from_raw_parts(
                std::ptr::addr_of!((*ips.0).Table).cast::<MIB_UNICASTIPADDRESS_ROW>(),
                (*ips.0).NumEntries as usize,
            );
            let interfaces = std::slice::from_raw_parts(
                std::ptr::addr_of!((*rows.0).Table).cast::<MIB_IF_ROW2>(),
                (*rows.0).NumEntries as usize,
            );
            let mut best = 0;
            GetBestInterface(u32::from_ne_bytes([1, 1, 1, 1]), &mut best);
            let mut output = vec![];
            for row in interfaces
                .iter()
                .filter(|r| r.OperStatus == IfOperStatusUp && r.Type != MIB_IF_TYPE_LOOPBACK)
            {
                let addresses: Vec<IpAddr> = addrs
                    .iter()
                    .filter(|a| {
                        a.InterfaceIndex == row.InterfaceIndex
                            && !a.SkipAsSource
                            && a.DadState == IpDadStatePreferred
                    })
                    .filter_map(|a| match a.Address.si_family {
                        AF_INET => Some(IpAddr::from(
                            a.Address.Ipv4.sin_addr.S_un.S_addr.to_ne_bytes(),
                        )),
                        AF_INET6 => Some(IpAddr::from(a.Address.Ipv6.sin6_addr.u.Byte)),
                        _ => None,
                    })
                    .filter(|ip| {
                        !matches!(ip,IpAddr::V6(v) if v.is_unicast_link_local())
                            && !matches!(ip,IpAddr::V4(v) if v.is_link_local())
                    })
                    .collect();
                // Windows also reports protocol/filter layers as active Wi-Fi rows.
                // They have no bindable address and cannot supply interface details.
                if addresses.is_empty() {
                    continue;
                }
                let speed = row.ReceiveLinkSpeed;
                output.push(Adapter {
                    index: row.InterfaceIndex,
                    preferred: row.InterfaceIndex == best,
                    name: String::from_utf16_lossy(
                        row.Alias.split(|x| *x == 0).next().unwrap_or_default(),
                    ),
                    kind: match row.Type {
                        71 => "Wi-Fi",
                        53 | 131 | 23 => "隧道或点对点接口",
                        6 => "以太网",
                        _ => "其他接口",
                    },
                    software: row.InterfaceAndOperStatusFlags._bitfield & 1 == 0,
                    transmit_mbps: (row.TransmitLinkSpeed > 0 && row.TransmitLinkSpeed != u64::MAX)
                        .then_some(row.TransmitLinkSpeed / 1_000_000),
                    rx: row.InOctets,
                    tx: row.OutOctets,
                    addresses,
                    link_mbps: (speed > 0 && speed != u64::MAX).then_some(speed / 1_000_000),
                    wifi: if row.Type == 71 { wireless(row) } else { None },
                });
            }
            output.sort_by_key(|r| (!r.preferred, r.index));
            Ok(output)
        }
    }
}

#[tauri::command]
pub async fn network_adapters() -> Result<Vec<Adapter>, String> {
    #[cfg(windows)]
    return tokio::task::spawn_blocking(win::snapshot)
        .await
        .map_err(|_| "网卡读取中断".to_owned())?;
    #[cfg(not(windows))]
    Err("当前系统暂不支持网卡信息".into())
}

#[tauri::command]
pub async fn adapter_details(index: u32) -> Result<serde_json::Value, String> {
    #[cfg(not(windows))]
    {
        let _ = index;
        Err("仅 Windows 可读取网卡详情".into())
    }
    #[cfg(windows)]
    {
        let exe =
            std::path::PathBuf::from(std::env::var_os("SystemRoot").ok_or("无法定位系统目录")?)
                .join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
        let output = tokio::time::timeout(
            std::time::Duration::from_secs(8),
            tokio::process::Command::new(exe)
                .args([
                    "-NoLogo",
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    include_str!("scripts/adapter_details.ps1"),
                ])
                .env("YBOX_ADAPTER", index.to_string())
                .creation_flags(0x08000000)
                .kill_on_drop(true)
                .output(),
        )
        .await
        .map_err(|_| "网卡详情查询超时")?
        .map_err(|_| "无法启动网卡查询")?;
        if !output.status.success() {
            return Err("无法查询网卡，请检查连接".into());
        }
        serde_json::from_slice(&output.stdout).map_err(|_| "网卡信息不可用".into())
    }
}

pub(crate) async fn route_name(source: IpAddr) -> Option<String> {
    let adapter = network_adapters()
        .await
        .ok()?
        .into_iter()
        .find(|a| a.addresses.contains(&source))?;
    let kind = if adapter.kind == "隧道或点对点接口" {
        "VPN / TUN 候选接口"
    } else if adapter.software {
        "虚拟接口"
    } else {
        adapter.kind
    };
    Some(format!("{} · {}", adapter.name, kind))
}

#[derive(Default)]
pub struct Diagnostics(pub SpeedTests);

#[tauri::command]
pub fn stop_diagnostic(state: State<'_, Diagnostics>, run_id: String) {
    state.0.cancel(&run_id);
}

#[derive(serde::Deserialize, Serialize, Debug)]
pub struct Reply {
    seq: u32,
    address: Option<String>,
    ms: Option<u64>,
    status: String,
}

#[tauri::command]
pub async fn run_diagnostic(
    state: State<'_, Diagnostics>,
    run_id: String,
    host: String,
    trace: bool,
    events: Channel<Reply>,
) -> Result<(), String> {
    state
        .0
        .run(
            &run_id,
            diagnose(&host, trace, |reply| events.send(reply).is_ok()),
        )
        .await
}

async fn diagnose(
    raw: &str,
    trace: bool,
    mut emit: impl FnMut(Reply) -> bool,
) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        let _ = (raw, trace, &mut emit);
        Err("持续检测暂仅支持 Windows".into())
    }
    #[cfg(windows)]
    {
        use tokio::{
            io::{AsyncBufReadExt, BufReader},
            time::{timeout, Duration},
        };
        let host = raw.trim();
        if host.is_empty()
            || host.len() > 253
            || !host
                .chars()
                .all(|c| c.is_alphanumeric() || ".-:".contains(c))
        {
            return Err("请填写域名或 IP，不含协议、路径和端口".into());
        }
        let ip = if let Ok(ip) = host.parse::<IpAddr>() {
            ip
        } else {
            if host.contains(':') {
                return Err("无效的 IP 地址".into());
            }
            timeout(Duration::from_secs(5), tokio::net::lookup_host((host, 0)))
                .await
                .map_err(|_| "域名解析超时")?
                .map_err(|_| "域名解析失败")?
                .next()
                .ok_or("未解析到 IP")?
                .ip()
        };
        if ip.is_unspecified()
            || ip.is_multicast()
            || matches!(ip,IpAddr::V4(v) if v.is_broadcast())
        {
            return Err("请使用单播地址".into());
        }
        // One cancellable process per run. The script is constant and receives
        // only a numeric address and fixed mode via environment variables.
        let exe =
            std::path::PathBuf::from(std::env::var_os("SystemRoot").ok_or("无法定位系统目录")?)
                .join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
        let mut child = tokio::process::Command::new(exe)
            .args([
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                include_str!("scripts/network_ping.ps1"),
            ])
            .env("YBOX_IP", ip.to_string())
            .env("YBOX_TRACE", if trace { "1" } else { "0" })
            .creation_flags(0x08000000)
            .kill_on_drop(true)
            .stdout(std::process::Stdio::piped())
            .spawn()
            .map_err(|e| format!("无法启动 ICMP 检测：{e}"))?;
        let mut lines = BufReader::new(child.stdout.take().ok_or("无法读取检测输出")?).lines();
        let mut finished = false;
        while let Some(line) = timeout(Duration::from_secs(10), lines.next_line())
            .await
            .map_err(|_| "等待 ICMP 响应超时")?
            .map_err(|_| "检测输出异常")?
        {
            let reply: Reply = serde_json::from_str(&line).map_err(|_| "ICMP 输出格式异常")?;
            finished = trace && (reply.seq == 30 || reply.status == "Success");
            if !emit(reply) {
                return Err("检测页面已关闭".into());
            }
        }
        if !child.wait().await.is_ok_and(|s| s.success()) || !finished {
            return Err("ICMP 检测中断，请检查网络与系统权限".into());
        }
        Ok(())
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    #[tokio::test]
    async fn loopback_and_cancel() {
        let mut reached = false;
        diagnose("127.0.0.1", true, |r| {
            reached = r.seq == 1 && r.status == "Success";
            true
        })
        .await
        .unwrap();
        assert!(reached);
        assert!(diagnose("host:8080", false, |_| true).await.is_err());
        let state = SpeedTests::default();
        let result = state
            .run(
                "ping",
                diagnose("127.0.0.1", false, |r| {
                    assert_eq!(r.status, "Success");
                    state.cancel("ping");
                    true
                }),
            )
            .await;
        assert!(result.is_err());
    }
    #[tokio::test]
    #[ignore = "requires network access"]
    async fn live_wifi_dns() {
        let rows = network_adapters().await.unwrap();
        for row in rows.iter().filter(|r| r.kind == "Wi-Fi") {
            if let Some(wifi) = &row.wifi {
                eprintln!("protocol={} MHz={:?}", wifi.protocol, wifi.mhz)
            } else {
                eprintln!("association details unavailable")
            }
            let details = adapter_details(row.index).await.unwrap();
            eprintln!(
                "dns count={} gateway replies={}",
                details["dns"].as_array().unwrap().len(),
                details["replies"]
            );
        }
        let results = crate::network::check::compare_dns("example.com".into())
            .await
            .unwrap();
        assert_eq!(results.len(), 4);
        eprintln!(
            "DNS with answers={}",
            results
                .iter()
                .filter(|r| !r["addresses"].as_array().unwrap().is_empty())
                .count()
        );
    }
    #[test]
    fn reads_adapters() {
        let _ = win::snapshot().unwrap();
    }
}
