use serde::Serialize;
use std::collections::HashMap;
use std::process::Command;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ListeningPort {
    pub port: u16,
    pub process_name: String,
    pub pid: u32,
    pub local_address: String,
    pub state: String,
    pub protocol: String,
}

#[tauri::command]
pub async fn list_listening_ports() -> Result<Vec<ListeningPort>, String> {
    tauri::async_runtime::spawn_blocking(list_ports_blocking)
        .await
        .map_err(|error| format!("读取端口占用失败：{error}"))?
}

#[tauri::command]
pub async fn kill_port_process(pid: u32) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || kill_pid(pid))
        .await
        .map_err(|error| format!("结束进程失败：{error}"))?
}

#[cfg(windows)]
fn hidden_command(program: &str) -> Command {
    use std::os::windows::process::CommandExt;
    let mut command = Command::new(program);
    command.creation_flags(0x0800_0000);
    command
}

#[cfg(windows)]
fn run_hidden(program: &str, args: &[&str]) -> Result<String, String> {
    let output = hidden_command(program)
        .args(args)
        .output()
        .map_err(|error| format!("执行 {program} 失败：{error}"))?;
    if !output.status.success() {
        let message = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if message.is_empty() {
            format!("{program} 执行失败")
        } else {
            format!("{program} 执行失败：{message}")
        });
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

#[cfg(windows)]
fn list_ports_blocking() -> Result<Vec<ListeningPort>, String> {
    let netstat = run_hidden("netstat", &["-ano"])?;
    let names = run_hidden("tasklist", &["/FO", "CSV", "/NH"])
        .map(|text| parse_tasklist(&text))
        .unwrap_or_default();
    Ok(parse_netstat(&netstat, &names))
}

#[cfg(not(windows))]
fn list_ports_blocking() -> Result<Vec<ListeningPort>, String> {
    let output = Command::new("lsof")
        .args(["-nP", "-iTCP", "-sTCP:LISTEN"])
        .output()
        .map_err(|error| format!("当前系统需要 lsof 才能读取监听端口：{error}"))?;
    if !output.status.success() {
        let message = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if message.is_empty() {
            "读取监听端口失败".to_owned()
        } else {
            format!("读取监听端口失败：{message}")
        });
    }
    Ok(parse_lsof(&String::from_utf8_lossy(&output.stdout)))
}

#[cfg(windows)]
fn kill_pid(pid: u32) -> Result<(), String> {
    if pid <= 4 {
        return Err("不能结束系统进程。".to_owned());
    }
    if pid == std::process::id() {
        return Err("不能结束 YBox 自身进程。".to_owned());
    }
    let pid_text = pid.to_string();
    let output = hidden_command("taskkill")
        .args(["/PID", &pid_text, "/T", "/F"])
        .output()
        .map_err(|error| format!("结束进程失败：{error}"))?;
    if output.status.success() {
        return Ok(());
    }
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let message = if !stderr.is_empty() { stderr } else { stdout };
    Err(if message.is_empty() {
        "结束进程失败，请确认进程仍存在且当前用户有权限。".to_owned()
    } else {
        format!("结束进程失败：{message}")
    })
}

#[cfg(not(windows))]
fn kill_pid(pid: u32) -> Result<(), String> {
    if pid <= 1 {
        return Err("不能结束系统进程。".to_owned());
    }
    if pid == std::process::id() {
        return Err("不能结束 YBox 自身进程。".to_owned());
    }
    let status = Command::new("kill")
        .args(["-TERM", &pid.to_string()])
        .status()
        .map_err(|error| format!("结束进程失败：{error}"))?;
    if status.success() {
        Ok(())
    } else {
        Err("结束进程失败，请确认进程仍存在且当前用户有权限。".to_owned())
    }
}

fn parse_port(local_address: &str) -> Option<u16> {
    let (_, port) = local_address.rsplit_once(':')?;
    port.parse::<u16>().ok().filter(|port| *port > 0)
}

fn parse_netstat(text: &str, names: &HashMap<u32, String>) -> Vec<ListeningPort> {
    let mut index: HashMap<(u16, u32), usize> = HashMap::new();
    let mut ports: Vec<ListeningPort> = Vec::new();
    for line in text.lines() {
        let columns: Vec<&str> = line.split_whitespace().collect();
        if columns.len() < 5 || !columns[0].eq_ignore_ascii_case("tcp") {
            continue;
        }
        if !columns[3].to_ascii_uppercase().starts_with("LISTEN") {
            continue;
        }
        let local_address = columns[1];
        let Some(port) = parse_port(local_address) else {
            continue;
        };
        let Ok(pid) = columns[4].parse::<u32>() else {
            continue;
        };
        let key = (port, pid);
        if let Some(&position) = index.get(&key) {
            // 同一进程同时监听 IPv4/IPv6 时合并为一行，优先展示 IPv4 地址。
            let existing = &mut ports[position];
            if existing.local_address.starts_with('[') && !local_address.starts_with('[') {
                existing.local_address = local_address.to_owned();
            }
            continue;
        }
        index.insert(key, ports.len());
        ports.push(ListeningPort {
            port,
            process_name: names
                .get(&pid)
                .cloned()
                .unwrap_or_else(|| "未知进程".to_owned()),
            pid,
            local_address: local_address.to_owned(),
            state: "LISTENING".to_owned(),
            protocol: "TCP".to_owned(),
        });
    }
    ports.sort_by(|left, right| {
        (left.port, left.pid, &left.local_address).cmp(&(
            right.port,
            right.pid,
            &right.local_address,
        ))
    });
    ports
}

fn parse_tasklist(text: &str) -> HashMap<u32, String> {
    let mut names = HashMap::new();
    for line in text.lines() {
        let columns = parse_csv_line(line);
        if columns.len() >= 2 {
            if let Ok(pid) = columns[1].trim().parse::<u32>() {
                let name = columns[0].trim();
                if !name.is_empty() {
                    names.insert(pid, name.to_owned());
                }
            }
        }
    }
    names
}

fn parse_csv_line(line: &str) -> Vec<String> {
    let mut fields = Vec::new();
    let mut current = String::new();
    let mut quoted = false;
    let mut chars = line.chars().peekable();
    while let Some(ch) = chars.next() {
        match ch {
            '"' if quoted && chars.peek() == Some(&'"') => {
                current.push('"');
                chars.next();
            }
            '"' => quoted = !quoted,
            ',' if !quoted => fields.push(std::mem::take(&mut current)),
            _ => current.push(ch),
        }
    }
    fields.push(current);
    fields
}

#[cfg(not(windows))]
fn parse_lsof(text: &str) -> Vec<ListeningPort> {
    let mut index: HashMap<(u16, u32), usize> = HashMap::new();
    let mut ports: Vec<ListeningPort> = Vec::new();
    for line in text.lines().skip(1) {
        let columns: Vec<&str> = line.split_whitespace().collect();
        if columns.len() < 9 {
            continue;
        }
        let Some(local_address) = columns.last() else {
            continue;
        };
        let Some(port) = parse_port(local_address) else {
            continue;
        };
        let Ok(pid) = columns[1].parse::<u32>() else {
            continue;
        };
        let key = (port, pid);
        if let Some(&position) = index.get(&key) {
            let existing = &mut ports[position];
            if existing.local_address.starts_with('[') && !local_address.starts_with('[') {
                existing.local_address = (*local_address).to_owned();
            }
            continue;
        }
        index.insert(key, ports.len());
        ports.push(ListeningPort {
            port,
            process_name: columns[0].to_owned(),
            pid,
            local_address: (*local_address).to_owned(),
            state: "LISTENING".to_owned(),
            protocol: "TCP".to_owned(),
        });
    }
    ports.sort_by(|left, right| {
        (left.port, left.pid, &left.local_address).cmp(&(
            right.port,
            right.pid,
            &right.local_address,
        ))
    });
    ports
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_windows_netstat_listeners_and_process_names() {
        let netstat = "\
Active Connections

  Proto  Local Address          Foreign Address        State           PID
  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1876
  TCP    127.0.0.1:3306         0.0.0.0:0              LISTENING       7216
  TCP    [::]:3306              [::]:0                 LISTENING       7216
  TCP    [::]:8080              [::]:0                 LISTENING       9999
  TCP    127.0.0.1:5000         127.0.0.1:6000         ESTABLISHED     4321
  UDP    0.0.0.0:5353           *:*                                    1234
";
        let names = HashMap::from([
            (1876, "svchost.exe".to_owned()),
            (7216, "mysqld.exe".to_owned()),
        ]);
        let ports = parse_netstat(netstat, &names);
        assert_eq!(ports.len(), 3);
        assert_eq!(ports[0].port, 135);
        assert_eq!(ports[0].process_name, "svchost.exe");
        assert_eq!(ports[1].port, 3306);
        assert_eq!(ports[1].local_address, "127.0.0.1:3306");
        assert_eq!(ports[1].process_name, "mysqld.exe");
        assert_eq!(ports[2].port, 8080);
        assert_eq!(ports[2].process_name, "未知进程");
        assert_eq!(ports[2].pid, 9999);
    }

    #[test]
    fn parses_tasklist_csv_with_commas_in_memory_column() {
        let text = "\"mysqld.exe\",\"7216\",\"Console\",\"1\",\"12,345 K\"\r\n\"node.exe\",\"24808\",\"Console\",\"1\",\"80,000 K\"\r\n";
        let names = parse_tasklist(text);
        assert_eq!(names.get(&7216).map(String::as_str), Some("mysqld.exe"));
        assert_eq!(names.get(&24808).map(String::as_str), Some("node.exe"));
    }

    #[test]
    fn parses_ports_from_ipv4_and_ipv6_addresses() {
        assert_eq!(parse_port("127.0.0.1:3306"), Some(3306));
        assert_eq!(parse_port("[::]:8080"), Some(8080));
        assert_eq!(parse_port("0.0.0.0:0"), None);
        assert_eq!(parse_port("invalid"), None);
    }
}
