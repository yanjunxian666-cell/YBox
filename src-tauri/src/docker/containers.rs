use super::*;

pub(super) fn validate_container_id(container_id: &str) -> Result<(), String> {
    if !(12..=64).contains(&container_id.len())
        || !container_id.bytes().all(|byte| byte.is_ascii_hexdigit())
    {
        return Err("Docker 容器 ID 无效".into());
    }
    Ok(())
}

pub(super) fn validate_hex_id(value: &str, label: &str) -> Result<(), String> {
    if !(12..=64).contains(&value.len()) || !value.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(format!("Docker {label} ID 无效"));
    }
    Ok(())
}

pub(super) fn normalize_log_tail(tail: Option<u32>) -> u32 {
    tail.unwrap_or(200).clamp(10, 2000)
}

pub(super) fn relative_time(created: i64, now: i64) -> String {
    let diff = (now - created).max(0);
    if diff < 60 {
        format!("{diff} 秒前")
    } else if diff < 3600 {
        format!("{} 分钟前", diff / 60)
    } else if diff < 86_400 {
        format!("{} 小时前", diff / 3600)
    } else {
        format!("{} 天前", diff / 86_400)
    }
}

pub(super) const COMPOSE_PROJECT_LABEL: &str = "com.docker.compose.project";

pub(super) fn label_text(labels: &HashMap<String, String>, key: &str) -> Option<String> {
    labels
        .get(key)
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

pub(super) fn compose_project_from_labels(labels: &HashMap<String, String>) -> Option<String> {
    label_text(labels, COMPOSE_PROJECT_LABEL)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerContainer {
    pub(super) id: String,
    pub(super) names: String,
    pub(super) image: String,
    pub(super) image_id: String,
    pub(super) status: String,
    pub(super) ports: String,
    pub(super) state: String,
    pub(super) created_at: String,
    pub(super) running_for: String,
    pub(super) command: String,
    pub(super) size: String,
    pub(super) networks: String,
    pub(super) mounts: String,
    pub(super) compose_project: Option<String>,
    pub(super) compose_service: Option<String>,
    pub(super) compose_working_dir: Option<String>,
    pub(super) compose_config_files: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
pub(super) struct RawContainer {
    #[serde(rename = "Id")]
    pub(super) id: String,
    #[serde(default)]
    pub(super) names: Vec<String>,
    #[serde(default)]
    pub(super) image: String,
    #[serde(default, rename = "ImageID")]
    pub(super) image_id: String,
    #[serde(default)]
    pub(super) command: String,
    #[serde(default)]
    pub(super) created: i64,
    #[serde(default)]
    pub(super) ports: Vec<RawPort>,
    #[serde(default)]
    pub(super) state: String,
    #[serde(default)]
    pub(super) status: String,
    #[serde(default)]
    pub(super) mounts: Vec<RawMount>,
    #[serde(default)]
    pub(super) network_settings: Option<RawNetworkSettings>,
    #[serde(default)]
    pub(super) labels: HashMap<String, String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
pub(super) struct RawPort {
    #[serde(default, rename = "IP")]
    pub(super) ip: Option<String>,
    #[serde(default)]
    pub(super) private_port: u16,
    #[serde(default)]
    pub(super) public_port: Option<u16>,
    #[serde(default, rename = "Type")]
    pub(super) kind: String,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "PascalCase")]
pub(super) struct RawMount {
    #[serde(default)]
    pub(super) source: String,
    #[serde(default)]
    pub(super) destination: String,
    #[serde(default, rename = "Type")]
    pub(super) kind: String,
    #[serde(default)]
    pub(super) name: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "PascalCase")]
pub(super) struct RawNetworkSettings {
    #[serde(default)]
    pub(super) networks: Option<HashMap<String, Value>>,
}

pub(super) fn map_container(raw: RawContainer, now: i64) -> DockerContainer {
    let names = raw
        .names
        .iter()
        .map(|name| name.trim_start_matches('/').to_owned())
        .collect::<Vec<_>>()
        .join(",");
    let mut ports: Vec<String> = raw
        .ports
        .iter()
        .map(|port| {
            let kind = if port.kind.is_empty() {
                "tcp"
            } else {
                &port.kind
            };
            match port.public_port {
                Some(public) => format!(
                    "{}:{}->{}/{}",
                    port.ip
                        .as_deref()
                        .filter(|ip| !ip.is_empty())
                        .unwrap_or("0.0.0.0"),
                    public,
                    port.private_port,
                    kind
                ),
                None => format!("{}/{}", port.private_port, kind),
            }
        })
        .collect();
    ports.sort();
    ports.dedup();
    let mut networks: Vec<String> = raw
        .network_settings
        .and_then(|settings| settings.networks)
        .map(|networks| networks.into_keys().collect())
        .unwrap_or_default();
    networks.sort();
    let mounts = raw
        .mounts
        .iter()
        .filter_map(|mount| {
            let destination = if mount.destination.is_empty() {
                return None;
            } else {
                &mount.destination
            };
            let kind = if mount.kind.is_empty() {
                ""
            } else {
                mount.kind.as_str()
            };
            let source = mount
                .name
                .as_deref()
                .filter(|name| !name.is_empty())
                .unwrap_or(mount.source.as_str());
            let label = if source.is_empty() {
                destination.clone()
            } else {
                format!("{source}:{destination}")
            };
            Some(if kind.is_empty() {
                label
            } else {
                format!("{kind} {label}")
            })
        })
        .collect::<Vec<_>>()
        .join(", ");
    let compose_project = compose_project_from_labels(&raw.labels);
    let compose_service = label_text(&raw.labels, "com.docker.compose.service");
    let compose_working_dir = label_text(&raw.labels, "com.docker.compose.project.working_dir");
    let compose_config_files = label_text(&raw.labels, "com.docker.compose.project.config_files");
    DockerContainer {
        id: raw.id,
        names,
        image: raw.image,
        image_id: raw.image_id,
        status: raw.status,
        ports: ports.join(", "),
        state: raw.state,
        created_at: chrono::DateTime::from_timestamp(raw.created, 0)
            .map(|value| value.to_rfc3339())
            .unwrap_or_default(),
        running_for: relative_time(raw.created, now),
        command: raw.command,
        size: String::new(),
        networks: networks.join(", "),
        mounts,
        compose_project,
        compose_service,
        compose_working_dir,
        compose_config_files,
    }
}

#[tauri::command]
pub async fn list_docker_containers(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
) -> Result<Vec<DockerContainer>, String> {
    let connection = docker_connection(&storage, &state).await?;
    let raw: Vec<RawContainer> = connection
        .get_json("/containers/json", &[("all", "true"), ("limit", "200")])
        .await?;
    let now = chrono::Utc::now().timestamp();
    let mut containers: Vec<DockerContainer> = raw
        .into_iter()
        .map(|item| map_container(item, now))
        .collect();
    containers.sort_by(|left, right| right.created_at.cmp(&left.created_at));
    Ok(containers)
}

fn is_sensitive_key(key: &str) -> bool {
    let upper = key.to_ascii_uppercase();
    if upper == "KEY" || upper.ends_with("_KEY") {
        return true;
    }
    [
        "PASSWORD",
        "PASSWD",
        "SECRET",
        "TOKEN",
        "APIKEY",
        "API_KEY",
        "ACCESS_KEY",
        "PRIVATE",
        "CREDENTIAL",
        "AUTH",
        "COOKIE",
        "SESSION",
        "SIGNATURE",
    ]
    .iter()
    .any(|marker| upper.contains(marker))
}

fn summarize_environment(item: &Value) -> Vec<Value> {
    item.get("Config")
        .and_then(|config| config.get("Env"))
        .and_then(|env| env.as_array())
        .map(|entries| {
            entries
                .iter()
                .take(300)
                .filter_map(|entry| entry.as_str())
                .map(|pair| {
                    let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
                    let masked = is_sensitive_key(key);
                    let shown = if masked {
                        "••••••••".to_owned()
                    } else {
                        value.chars().take(2048).collect::<String>()
                    };
                    json!({ "key": key, "value": shown, "masked": masked })
                })
                .collect()
        })
        .unwrap_or_default()
}

const MIN_MEMORY_LIMIT: i64 = 6 * 1024 * 1024;
const MEMORY_UNLIMITED: i64 = 9_223_372_036_854_771_712;
const MIN_NANO_CPUS: i64 = 10_000_000;
const MAX_NANO_CPUS: i64 = 1_000_000_000_000;
const MIN_CPU_SHARES: i64 = 1;
const MAX_CPU_SHARES: i64 = 262_144;
const DEFAULT_CPU_PERIOD: i64 = 100_000;
const NANO_CPUS_PER_CPU: i64 = 1_000_000_000;

fn normalize_memory_limit(value: i64) -> i64 {
    if value <= 0 || value >= MEMORY_UNLIMITED {
        0
    } else {
        value
    }
}

pub(super) fn summarize_docker_inspect(value: &Value) -> Value {
    let item = value
        .as_array()
        .and_then(|list| list.first())
        .unwrap_or(value);
    let text = |path: &[&str]| -> Option<String> {
        let mut current = item;
        for key in path {
            current = current.get(*key)?;
        }
        match current {
            Value::String(value) => Some(value.clone()),
            Value::Number(value) => Some(value.to_string()),
            Value::Bool(value) => Some(value.to_string()),
            _ => None,
        }
    };
    let join_array = |path: &[&str]| -> Option<String> {
        let mut current = item;
        for key in path {
            current = current.get(*key)?;
        }
        let parts = current
            .as_array()?
            .iter()
            .filter_map(|part| part.as_str())
            .collect::<Vec<_>>()
            .join(" ");
        if parts.is_empty() {
            None
        } else {
            Some(parts)
        }
    };
    let command = join_array(&["Config", "Cmd"])
        .or_else(|| join_array(&["Config", "Entrypoint"]))
        .unwrap_or_default();
    let ports: Vec<Value> = item
        .get("NetworkSettings")
        .and_then(|settings| settings.get("Ports"))
        .and_then(|ports| ports.as_object())
        .map(|map| {
            let mut rows = Vec::new();
            for (container_port, bindings) in map {
                match bindings.as_array() {
                    Some(list) if !list.is_empty() => {
                        for binding in list {
                            rows.push(json!({
                                "containerPort": container_port,
                                "hostIp": binding.get("HostIp").and_then(|v| v.as_str()).unwrap_or(""),
                                "hostPort": binding.get("HostPort").and_then(|v| v.as_str()).unwrap_or(""),
                            }));
                        }
                    }
                    _ => rows.push(json!({
                        "containerPort": container_port,
                        "hostIp": null,
                        "hostPort": null,
                    })),
                }
            }
            rows.sort_by(|a, b| a["containerPort"].as_str().cmp(&b["containerPort"].as_str()));
            rows
        })
        .unwrap_or_default();
    let mounts: Vec<Value> = item
        .get("Mounts")
        .and_then(|mounts| mounts.as_array())
        .map(|list| {
            list.iter()
                .map(|mount| {
                    json!({
                        "type": mount.get("Type").and_then(|v| v.as_str()).unwrap_or(""),
                        "source": mount.get("Source").and_then(|v| v.as_str()).unwrap_or(""),
                        "destination": mount.get("Destination").and_then(|v| v.as_str()).unwrap_or(""),
                        "readOnly": mount.get("RW").and_then(|v| v.as_bool()).map(|rw| !rw).unwrap_or(false),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let networks: Vec<Value> = item
        .get("NetworkSettings")
        .and_then(|settings| settings.get("Networks"))
        .and_then(|networks| networks.as_object())
        .map(|map| {
            let mut rows: Vec<Value> = map
                .iter()
                .map(|(name, network)| {
                    json!({
                        "name": name,
                        "networkId": network.get("NetworkID").and_then(|v| v.as_str()).unwrap_or(""),
                        "ipAddress": network.get("IPAddress").and_then(|v| v.as_str()).unwrap_or(""),
                        "gateway": network.get("Gateway").and_then(|v| v.as_str()).unwrap_or(""),
                    })
                })
                .collect();
            rows.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
            rows
        })
        .unwrap_or_default();
    let number = |path: &[&str]| -> i64 {
        let mut current = item;
        for key in path {
            current = match current.get(*key) {
                Some(value) => value,
                None => return 0,
            };
        }
        current.as_i64().unwrap_or(0)
    };
    let cpu_quota_raw = number(&["HostConfig", "CpuQuota"]);
    let cpu_quota = if cpu_quota_raw > 0 { cpu_quota_raw } else { 0 };
    let nano_cpus = if cpu_quota_raw < 0 {
        0
    } else {
        number(&["HostConfig", "NanoCpus"]).max(0)
    };
    let cpu_period = number(&["HostConfig", "CpuPeriod"]).max(0);
    let cpu_shares = number(&["HostConfig", "CpuShares"]).max(0);
    let memory_limit = normalize_memory_limit(number(&["HostConfig", "Memory"]));
    let memory_swap = normalize_memory_limit(number(&["HostConfig", "MemorySwap"]));
    let pids_limit = number(&["HostConfig", "PidsLimit"]).max(0);
    json!({
        "id": text(&["Id"]).unwrap_or_default(),
        "name": text(&["Name"]).unwrap_or_default().trim_start_matches('/').to_owned(),
        "image": text(&["Config", "Image"]).unwrap_or_default(),
        "imageId": text(&["Image"]).unwrap_or_default(),
        "composeProject": text(&["Config", "Labels", "com.docker.compose.project"]).unwrap_or_default(),
        "composeService": text(&["Config", "Labels", "com.docker.compose.service"]).unwrap_or_default(),
        "composeWorkingDir": text(&["Config", "Labels", "com.docker.compose.project.working_dir"]).unwrap_or_default(),
        "composeConfigFiles": text(&["Config", "Labels", "com.docker.compose.project.config_files"]).unwrap_or_default(),
        "created": text(&["Created"]).unwrap_or_default(),
        "platform": text(&["Platform"]).unwrap_or_default(),
        "command": command,
        "status": text(&["State", "Status"]).unwrap_or_default(),
        "running": item.get("State").and_then(|state| state.get("Running")).and_then(|v| v.as_bool()).unwrap_or(false),
        "health": text(&["State", "Health", "Status"]).unwrap_or_default(),
        "startedAt": text(&["State", "StartedAt"]).unwrap_or_default(),
        "finishedAt": text(&["State", "FinishedAt"]).unwrap_or_default(),
        "exitCode": item.get("State").and_then(|state| state.get("ExitCode")).and_then(|v| v.as_i64()).unwrap_or(0),
        "restartCount": item.get("RestartCount").and_then(|v| v.as_i64()).unwrap_or(0),
        "restartPolicy": text(&["HostConfig", "RestartPolicy", "Name"]).unwrap_or_default(),
        "restartMaxRetries": item.get("HostConfig").and_then(|host| host.get("RestartPolicy")).and_then(|policy| policy.get("MaximumRetryCount")).and_then(|v| v.as_i64()).unwrap_or(0),
        "cpuShares": cpu_shares,
        "cpuQuota": cpu_quota,
        "cpuPeriod": cpu_period,
        "nanoCpus": nano_cpus,
        "memoryLimit": memory_limit,
        "memorySwap": memory_swap,
        "pidsLimit": pids_limit,
        "ports": ports,
        "mounts": mounts,
        "networks": networks,
        "environment": summarize_environment(item),
    })
}

#[tauri::command]
pub async fn inspect_docker_container(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    container_id: String,
) -> Result<Value, String> {
    validate_container_id(&container_id)?;
    let connection = docker_connection(&storage, &state).await?;
    let value: Value = connection
        .get_json(&format!("/containers/{container_id}/json"), &[])
        .await?;
    Ok(summarize_docker_inspect(&value))
}

/// Container actions accepted by `docker_container_action`.
pub(super) const SUPPORTED_CONTAINER_ACTIONS: [&str; 6] =
    ["start", "stop", "restart", "remove", "pause", "unpause"];

#[tauri::command]
pub async fn docker_container_action(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    container_id: String,
    action: String,
) -> Result<(), String> {
    validate_container_id(&container_id)?;
    let action = action.trim().to_ascii_lowercase();
    if !SUPPORTED_CONTAINER_ACTIONS.contains(&action.as_str()) {
        return Err("不支持的容器操作".into());
    }
    let connection = docker_connection(&storage, &state).await?;
    let limit = Duration::from_secs(30);
    match action.as_str() {
        "start" => {
            connection
                .post_empty(&format!("/containers/{container_id}/start"), &[], limit)
                .await
        }
        "stop" => {
            connection
                .post_empty(
                    &format!("/containers/{container_id}/stop"),
                    &[("t", "10")],
                    limit,
                )
                .await
        }
        "restart" => {
            connection
                .post_empty(
                    &format!("/containers/{container_id}/restart"),
                    &[("t", "10")],
                    limit,
                )
                .await
        }
        "pause" => {
            connection
                .post_empty(&format!("/containers/{container_id}/pause"), &[], limit)
                .await
        }
        "unpause" => {
            connection
                .post_empty(&format!("/containers/{container_id}/unpause"), &[], limit)
                .await
        }
        "remove" => {
            connection
                .delete(&format!("/containers/{container_id}"), &[])
                .await
        }
        _ => Err("不支持的容器操作".into()),
    }
}

pub(super) fn validate_container_name(raw: &str) -> Result<String, String> {
    let value = raw.trim();
    if value.is_empty()
        || value.len() > 128
        || !value
            .bytes()
            .next()
            .is_some_and(|byte| byte.is_ascii_alphanumeric())
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
    {
        return Err(
            "容器名称需为 1-128 位字母、数字、点、下划线或连字符，且以字母或数字开头".into(),
        );
    }
    Ok(value.to_owned())
}

#[tauri::command]
pub async fn rename_docker_container(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    container_id: String,
    name: String,
) -> Result<(), String> {
    validate_container_id(&container_id)?;
    let name = validate_container_name(&name)?;
    let connection = docker_connection(&storage, &state).await?;
    connection
        .post_json(
            &format!("/containers/{container_id}/rename"),
            json!({ "name": name }),
        )
        .await
        .map(|_| ())
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DockerUpdateRequest {
    #[serde(default)]
    nano_cpus: Option<i64>,
    #[serde(default)]
    cpu_shares: Option<i64>,
    #[serde(default)]
    memory: Option<i64>,
    #[serde(default)]
    memory_swap: Option<i64>,
    #[serde(default)]
    pids_limit: Option<i64>,
}

pub(super) fn validate_update_request(request: &DockerUpdateRequest) -> Result<(), String> {
    if let Some(nano_cpus) = request.nano_cpus {
        if nano_cpus != 0 && !(MIN_NANO_CPUS..=MAX_NANO_CPUS).contains(&nano_cpus) {
            return Err("CPU 限制需在 0.01 至 1000 核之间".into());
        }
    }
    if let Some(cpu_shares) = request.cpu_shares {
        if !(MIN_CPU_SHARES..=MAX_CPU_SHARES).contains(&cpu_shares) {
            return Err("Docker 引擎不支持解除 CPU 权重，请填写 1 至 262144 之间的权重值".into());
        }
    }
    if let Some(memory) = request.memory {
        if memory < 0 {
            return Err("内存限制不能为负数".into());
        }
        if memory > 0 && memory < MIN_MEMORY_LIMIT {
            return Err("内存限制不能小于 6 MB".into());
        }
    }
    if let Some(memory_swap) = request.memory_swap {
        if memory_swap == 0 || memory_swap < -1 {
            return Err("内存交换上限需为正数或 -1（不限制）".into());
        }
        if memory_swap > 0 {
            if let Some(memory) = request.memory.filter(|value| *value > 0) {
                if memory_swap < memory {
                    return Err("内存交换上限不能小于内存限制".into());
                }
            }
        }
    }
    if let Some(pids_limit) = request.pids_limit {
        if pids_limit < 0 {
            return Err("PID 限制需为正整数".into());
        }
    }
    Ok(())
}

fn host_config_number(host: &Value, key: &str) -> i64 {
    host.get(key).and_then(Value::as_i64).unwrap_or(0)
}

pub(super) fn build_container_update_payload(
    request: &DockerUpdateRequest,
    inspect: &Value,
) -> Result<Option<Value>, String> {
    let host = inspect.get("HostConfig").cloned().unwrap_or(Value::Null);
    let mut payload = serde_json::Map::new();

    if let Some(nano_cpus) = request.nano_cpus {
        let current_nano = host_config_number(&host, "NanoCpus");
        let current_quota = host_config_number(&host, "CpuQuota");
        let current_period = host_config_number(&host, "CpuPeriod");
        let fresh_nano_mode = current_nano > 0 && current_quota == 0 && current_period == 0;
        let cleared_nano = current_nano > 0 && current_quota < 0 && current_period == 0;
        if nano_cpus == 0 {
            if current_quota > 0 || fresh_nano_mode {
                payload.insert("CpuQuota".to_owned(), json!(-1));
            }
        } else if cleared_nano {
            return Err("该容器解除 CPU 限制后，Docker 引擎无法在重启后保留新设置的 CPU 限制，请重新创建容器".into());
        } else if current_period > 0 {
            let quota = (nano_cpus / (NANO_CPUS_PER_CPU / DEFAULT_CPU_PERIOD)).max(1000);
            payload.insert("CpuQuota".to_owned(), json!(quota));
            payload.insert("CpuPeriod".to_owned(), json!(current_period));
        } else {
            payload.insert("NanoCpus".to_owned(), json!(nano_cpus));
        }
    }
    if let Some(cpu_shares) = request.cpu_shares {
        payload.insert("CpuShares".to_owned(), json!(cpu_shares));
    }
    if let Some(pids_limit) = request.pids_limit {
        payload.insert(
            "PidsLimit".to_owned(),
            json!(if pids_limit == 0 { -1 } else { pids_limit }),
        );
    }

    let current_memory = normalize_memory_limit(host_config_number(&host, "Memory"));
    let current_swap = normalize_memory_limit(host_config_number(&host, "MemorySwap"));
    match request.memory {
        Some(0) => {
            if matches!(request.memory_swap, Some(value) if value > 0) {
                return Err("清除内存限制时不能单独设置内存交换上限".into());
            }
            if current_memory > 0 || current_swap > 0 {
                payload.insert("Memory".to_owned(), json!(MEMORY_UNLIMITED));
                payload.insert("MemorySwap".to_owned(), json!(MEMORY_UNLIMITED));
            }
        }
        Some(memory) => {
            let swap = match request.memory_swap {
                Some(-1) => -1,
                Some(value) => value,
                None => {
                    if current_swap > 0 && current_swap >= memory {
                        current_swap
                    } else {
                        -1
                    }
                }
            };
            payload.insert("Memory".to_owned(), json!(memory));
            payload.insert("MemorySwap".to_owned(), json!(swap));
        }
        None => {
            if let Some(swap) = request.memory_swap {
                if current_memory == 0 {
                    if swap > 0 {
                        return Err("请先设置内存限制再设置内存交换上限".into());
                    }
                } else {
                    if swap > 0 && swap < current_memory {
                        return Err("内存交换上限不能小于内存限制".into());
                    }
                    payload.insert("MemorySwap".to_owned(), json!(swap));
                }
            }
        }
    }

    if payload.is_empty() {
        Ok(None)
    } else {
        Ok(Some(Value::Object(payload)))
    }
}

#[tauri::command]
pub async fn update_docker_container(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    container_id: String,
    request: DockerUpdateRequest,
) -> Result<(), String> {
    validate_container_id(&container_id)?;
    validate_update_request(&request)?;
    let connection = docker_connection(&storage, &state).await?;
    let inspect: Value = connection
        .get_json(&format!("/containers/{container_id}/json"), &[])
        .await?;
    let Some(payload) = build_container_update_payload(&request, &inspect)? else {
        return Ok(());
    };
    connection
        .post_json(&format!("/containers/{container_id}/update"), payload)
        .await
        .map(|_| ())
}

/// Validate a `host:container[/protocol]` port mapping.
pub(super) fn validate_port_mapping(raw: &str) -> Result<String, String> {
    let value = raw.trim();
    if value.is_empty() || value.len() > 64 || value.chars().any(char::is_control) {
        return Err("端口映射格式无效".into());
    }
    let (ports, protocol) = match value.split_once('/') {
        Some((ports, protocol)) => {
            let protocol = protocol.to_ascii_lowercase();
            if !matches!(protocol.as_str(), "tcp" | "udp" | "sctp") {
                return Err("端口协议仅支持 tcp、udp 或 sctp".into());
            }
            (ports, Some(protocol))
        }
        None => (value, None),
    };
    let mut parts = ports.rsplitn(3, ':');
    let container_port = parts.next().unwrap_or_default();
    let host_port = parts.next();
    let host_ip = parts.next();
    let check_port = |port: &str| -> Result<(), String> {
        let number: u16 = port
            .parse()
            .map_err(|_| "端口号需为 1-65535 之间的数字".to_string())?;
        if number == 0 {
            return Err("端口号需为 1-65535 之间的数字".into());
        }
        Ok(())
    };
    check_port(container_port)?;
    if let Some(host_port) = host_port {
        check_port(host_port)?;
    }
    if let Some(host_ip) = host_ip {
        if !host_ip.is_empty()
            && !host_ip
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b".:_-".contains(&byte))
        {
            return Err("宿主机地址格式无效".into());
        }
    }
    Ok(match protocol {
        Some(protocol) => format!("{value}/{protocol}"),
        None => value.to_owned(),
    })
}

fn validate_port_mappings(raw: &[String]) -> Result<Vec<String>, String> {
    if raw.len() > 50 {
        return Err("端口映射最多 50 条".into());
    }
    raw.iter()
        .map(|value| validate_port_mapping(value))
        .collect()
}

/// Validate a `source:destination[:ro]` volume mount.
pub(super) fn validate_volume_mount(raw: &str) -> Result<String, String> {
    let value = raw.trim();
    if value.is_empty() || value.len() > 512 || value.chars().any(char::is_control) {
        return Err("挂载格式无效".into());
    }
    let mut parts = value.split(':');
    let source = parts.next().unwrap_or_default();
    let destination = parts.next().ok_or("挂载需为 源路径:目标路径[:ro] 格式")?;
    if source.is_empty() || destination.is_empty() {
        return Err("挂载需为 源路径:目标路径[:ro] 格式".into());
    }
    for path in [source, destination] {
        if path.len() > 256
            || !path
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"/._:-".contains(&byte))
        {
            return Err("挂载路径只支持字母、数字、斜杠、点、下划线、连字符与冒号".into());
        }
    }
    let mode = parts.next();
    if parts.next().is_some() {
        return Err("挂载参数过多".into());
    }
    if let Some(mode) = mode {
        if !matches!(mode, "ro" | "rw") {
            return Err("挂载权限仅支持 ro 或 rw".into());
        }
    }
    Ok(value.to_owned())
}

fn validate_volume_mounts(raw: &[String]) -> Result<Vec<String>, String> {
    if raw.len() > 50 {
        return Err("挂载最多 50 条".into());
    }
    raw.iter()
        .map(|value| validate_volume_mount(value))
        .collect()
}

/// Validate a `KEY=VALUE` environment entry.
pub(super) fn validate_environment_entry(raw: &str) -> Result<String, String> {
    let value = raw.trim();
    let (key, val) = value.split_once('=').ok_or("环境变量格式应为 KEY=VALUE")?;
    if key.is_empty() || key.len() > 128 {
        return Err("环境变量名称无效".into());
    }
    let mut chars = key.chars();
    let Some(first) = chars.next() else {
        return Err("环境变量名称无效".into());
    };
    if !(first.is_ascii_alphabetic() || first == '_')
        || !chars.all(|ch| ch.is_ascii_alphanumeric() || ch == '_')
    {
        return Err("环境变量名称只能包含字母、数字与下划线，且不能以数字开头".into());
    }
    if val.len() > 4096 || val.chars().any(char::is_control) {
        return Err("环境变量值无效".into());
    }
    Ok(format!("{key}={val}"))
}

fn validate_environment(raw: &[String]) -> Result<Vec<String>, String> {
    if raw.len() > 100 {
        return Err("环境变量最多 100 条".into());
    }
    raw.iter()
        .map(|value| validate_environment_entry(value))
        .collect()
}

/// Validate a container command argument.
pub(super) fn validate_command_argument(raw: &str) -> Result<String, String> {
    let value = raw.trim();
    if value.is_empty() {
        return Err("启动命令不能为空".into());
    }
    if value.len() > 512 || value.chars().any(char::is_control) {
        return Err("启动命令包含无效字符".into());
    }
    Ok(value.to_owned())
}

fn validate_command(raw: &[String]) -> Result<Vec<String>, String> {
    if raw.len() > 50 {
        return Err("启动命令参数过多".into());
    }
    raw.iter()
        .map(|value| validate_command_argument(value))
        .collect()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerContainerRequest {
    image: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    command: Vec<String>,
    #[serde(default)]
    ports: Vec<String>,
    #[serde(default)]
    environment: Vec<String>,
    #[serde(default)]
    volumes: Vec<String>,
    #[serde(default)]
    restart: Option<String>,
    #[serde(default)]
    compose_project: Option<String>,
    #[serde(default)]
    compose_service: Option<String>,
    #[serde(default)]
    auto_remove: Option<bool>,
    #[serde(default)]
    nano_cpus: Option<i64>,
    #[serde(default)]
    cpu_shares: Option<i64>,
    #[serde(default)]
    memory: Option<i64>,
    #[serde(default)]
    memory_swap: Option<i64>,
    #[serde(default)]
    pids_limit: Option<i64>,
}

#[derive(Debug, PartialEq)]
pub(super) struct ContainerResourceLimits {
    pub(super) nano_cpus: Option<i64>,
    pub(super) cpu_shares: Option<i64>,
    pub(super) memory: Option<i64>,
    pub(super) memory_swap: Option<i64>,
    pub(super) pids_limit: Option<i64>,
}

pub(super) fn validate_container_resources(
    nano_cpus: Option<i64>,
    cpu_shares: Option<i64>,
    memory: Option<i64>,
    memory_swap: Option<i64>,
    pids_limit: Option<i64>,
) -> Result<ContainerResourceLimits, String> {
    let nano_cpus = match nano_cpus {
        Some(0) | None => None,
        Some(value) if (MIN_NANO_CPUS..=MAX_NANO_CPUS).contains(&value) => Some(value),
        Some(_) => return Err("CPU 限制需在 0.01 至 1000 核之间".into()),
    };
    let cpu_shares = match cpu_shares {
        Some(0) | None => None,
        Some(value) if (MIN_CPU_SHARES..=MAX_CPU_SHARES).contains(&value) => Some(value),
        Some(_) => return Err("CPU 权重需在 1 至 262144 之间".into()),
    };
    let memory = match memory {
        Some(0) | None => None,
        Some(value) if value >= MIN_MEMORY_LIMIT => Some(value),
        Some(_) => return Err("内存限制不能小于 6 MB".into()),
    };
    let memory_swap = match memory_swap {
        Some(0) | None => None,
        Some(-1) => {
            if memory.is_none() {
                return Err("设置内存交换上限前需要先设置内存限制".into());
            }
            Some(-1)
        }
        Some(value) if value > 0 => {
            let Some(limit) = memory else {
                return Err("设置内存交换上限前需要先设置内存限制".into());
            };
            if value < limit {
                return Err("内存交换上限不能小于内存限制".into());
            }
            Some(value)
        }
        Some(_) => return Err("内存交换上限需为正数或 -1（不限制）".into()),
    };
    let pids_limit = match pids_limit {
        Some(0) | None => None,
        Some(value) if value > 0 => Some(value),
        Some(_) => return Err("PID 限制需为正整数".into()),
    };
    Ok(ContainerResourceLimits {
        nano_cpus,
        cpu_shares,
        memory,
        memory_swap,
        pids_limit,
    })
}

#[tauri::command]
pub async fn create_docker_container(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    request: DockerContainerRequest,
) -> Result<String, String> {
    let image = validate_image_reference(&request.image)?;
    let name = match request
        .name
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        Some(value) => Some(validate_container_name(value)?),
        None => None,
    };
    let command = validate_command(&request.command)?;
    let ports = validate_port_mappings(&request.ports)?;
    let environment = validate_environment(&request.environment)?;
    let volumes = validate_volume_mounts(&request.volumes)?;
    let resources = validate_container_resources(
        request.nano_cpus,
        request.cpu_shares,
        request.memory,
        request.memory_swap,
        request.pids_limit,
    )?;
    let restart = match request
        .restart
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        Some("no") | Some("always") | Some("on-failure") | Some("unless-stopped") => {
            Some(request.restart.as_deref().unwrap().trim().to_owned())
        }
        Some(_) => return Err("重启策略仅支持 no、always、on-failure 或 unless-stopped".into()),
        None => None,
    };
    let compose_project = match request
        .compose_project
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        Some(value) => Some(validate_compose_project(value)?),
        None => None,
    };
    let compose_service = match request
        .compose_service
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        Some(value) => {
            if value.len() > 128
                || !value
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
            {
                return Err("Compose 服务名格式无效".into());
            }
            Some(value.to_owned())
        }
        None => None,
    };

    let mut labels = serde_json::Map::new();
    if let Some(project) = compose_project.as_deref() {
        labels.insert(
            COMPOSE_PROJECT_LABEL.to_owned(),
            Value::String(project.to_owned()),
        );
    }
    if let Some(service) = compose_service.as_deref() {
        labels.insert(
            "com.docker.compose.service".to_owned(),
            Value::String(service.to_owned()),
        );
    }

    let mut host_config = serde_json::Map::new();
    if let Some(restart) = restart.as_deref() {
        host_config.insert("RestartPolicy".to_owned(), json!({ "Name": restart }));
    }
    if request.auto_remove.unwrap_or(false) {
        host_config.insert("AutoRemove".to_owned(), Value::Bool(true));
    }
    if let Some(nano_cpus) = resources.nano_cpus {
        host_config.insert("NanoCpus".to_owned(), json!(nano_cpus));
    }
    if let Some(cpu_shares) = resources.cpu_shares {
        host_config.insert("CpuShares".to_owned(), json!(cpu_shares));
    }
    if let Some(memory) = resources.memory {
        host_config.insert("Memory".to_owned(), json!(memory));
        if let Some(memory_swap) = resources.memory_swap {
            host_config.insert("MemorySwap".to_owned(), json!(memory_swap));
        }
    }
    if let Some(pids_limit) = resources.pids_limit {
        host_config.insert("PidsLimit".to_owned(), json!(pids_limit));
    }
    if !volumes.is_empty() {
        let binds: Vec<Value> = volumes
            .iter()
            .map(|value| {
                let mut parts = value.split(':');
                let source = parts.next().unwrap_or_default();
                let destination = parts.next().unwrap_or_default();
                let mode = parts.next().unwrap_or("rw");
                json!({
                    "Source": source,
                    "Destination": destination,
                    "Type": "bind",
                    "RW": mode != "ro",
                })
            })
            .collect();
        host_config.insert("Binds".to_owned(), Value::Array(binds));
    }
    if !ports.is_empty() {
        let mut bindings = serde_json::Map::new();
        for value in &ports {
            let (ports, protocol) = match value.split_once('/') {
                Some((ports, protocol)) => (ports, Some(protocol)),
                None => (value.as_str(), None),
            };
            let mut parts = ports.rsplitn(3, ':');
            let container_port = parts.next().unwrap_or_default();
            let host_port = parts.next().unwrap_or_default();
            let host_ip = parts.next().unwrap_or("");
            let container = format!("{container_port}/{}", protocol.unwrap_or("tcp"));
            bindings.insert(
                container,
                json!([{ "HostIp": host_ip, "HostPort": host_port }]),
            );
        }
        host_config.insert("PortBindings".to_owned(), Value::Object(bindings));
    }

    let mut payload = json!({
        "Image": image,
        "Cmd": command,
        "Env": environment,
    });
    if let Some(name) = name.as_deref() {
        payload["name"] = Value::String(name.to_owned());
    }
    if !host_config.is_empty() {
        payload["HostConfig"] = Value::Object(host_config);
    }
    if !labels.is_empty() {
        payload["Labels"] = Value::Object(labels);
    }

    let connection = docker_connection(&storage, &state).await?;
    let response = connection.post_json("/containers/create", payload).await?;
    let id = response
        .get("Id")
        .and_then(|value| value.as_str())
        .unwrap_or_default()
        .to_owned();
    if id.is_empty() {
        return Err("Docker 引擎未返回容器 ID".into());
    }
    Ok(id)
}

#[tauri::command]
pub async fn prune_docker_resources(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    containers: Option<bool>,
    images: Option<bool>,
    volumes: Option<bool>,
    networks: Option<bool>,
    build_cache: Option<bool>,
) -> Result<String, String> {
    let connection = docker_connection(&storage, &state).await?;
    let mut report = String::new();
    if containers.unwrap_or(false) {
        let response = connection.post_json("/containers/prune", json!({})).await?;
        report.push_str(&summarize_prune(&response, "容器"));
    }
    if images.unwrap_or(false) {
        let response = connection.post_json("/images/prune", json!({})).await?;
        report.push_str(&summarize_prune(&response, "镜像"));
    }
    if volumes.unwrap_or(false) {
        let response = connection.post_json("/volumes/prune", json!({})).await?;
        report.push_str(&summarize_prune(&response, "数据卷"));
    }
    if networks.unwrap_or(false) {
        let response = connection.post_json("/networks/prune", json!({})).await?;
        report.push_str(&summarize_prune(&response, "网络"));
    }
    if build_cache.unwrap_or(false) {
        let response = connection.post_json("/build/prune", json!({})).await?;
        report.push_str(&summarize_prune(&response, "构建缓存"));
    }
    if report.is_empty() {
        return Ok("没有需要清理的资源".into());
    }
    Ok(report)
}

pub(super) fn summarize_prune(response: &Value, label: &str) -> String {
    let deleted = [
        "ContainersDeleted",
        "ImagesDeleted",
        "VolumesDeleted",
        "NetworksDeleted",
        "CachesDeleted",
    ]
    .iter()
    .find_map(|key| response.get(*key).and_then(|value| value.as_array()))
    .map(|items| items.len())
    .unwrap_or(0);
    let reclaimed = response
        .get("SpaceReclaimed")
        .and_then(|value| value.as_i64())
        .unwrap_or(0);
    format!(
        "已清理 {deleted} 个{label}，释放 {}。",
        format_bytes(reclaimed.max(0) as u64)
    )
}

pub(super) fn format_bytes(bytes: u64) -> String {
    const UNITS: [&str; 5] = ["B", "KB", "MB", "GB", "TB"];
    if bytes == 0 {
        return "0 B".into();
    }
    let mut value = bytes as f64;
    let mut index = 0usize;
    while value >= 1024.0 && index < UNITS.len() - 1 {
        value /= 1024.0;
        index += 1;
    }
    if index == 0 {
        format!("{} {}", bytes, UNITS[0])
    } else {
        format!("{value:.1} {}", UNITS[index])
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerImageHistory {
    id: String,
    created: i64,
    size: i64,
    comment: String,
    created_by: String,
}

#[tauri::command]
pub async fn get_docker_image_history(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    image: String,
) -> Result<Vec<DockerImageHistory>, String> {
    let image = validate_image_reference(&image)?;
    let connection = docker_connection(&storage, &state).await?;
    let raw: Vec<RawImageHistory> = connection
        .get_json(&format!("/images/{image}/history"), &[])
        .await?;
    Ok(raw
        .into_iter()
        .map(|item| DockerImageHistory {
            id: item.id,
            created: item.created,
            size: item.size,
            comment: item.comment,
            created_by: item.created_by,
        })
        .collect())
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
pub(super) struct RawImageHistory {
    #[serde(default)]
    id: String,
    #[serde(default)]
    created: i64,
    #[serde(default)]
    size: i64,
    #[serde(default)]
    comment: String,
    #[serde(default, rename = "CreatedBy")]
    created_by: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerContainerStats {
    pub(super) cpu_percent: f64,
    pub(super) memory_usage: u64,
    pub(super) memory_limit: u64,
    pub(super) memory_percent: f64,
    pub(super) network_rx: u64,
    pub(super) network_tx: u64,
    pub(super) block_read: u64,
    pub(super) block_write: u64,
    pub(super) pids: u64,
}

#[derive(Deserialize, Default)]
pub(super) struct RawCpuStats {
    #[serde(default)]
    cpu_usage: Option<RawCpuUsage>,
    #[serde(default)]
    system_cpu_usage: Option<u64>,
    #[serde(default)]
    online_cpus: Option<u64>,
}

#[derive(Deserialize, Default)]
pub(super) struct RawCpuUsage {
    #[serde(default)]
    total_usage: Option<u64>,
    #[serde(default)]
    percpu_usage: Option<Vec<u64>>,
}

#[derive(Deserialize, Default)]
pub(super) struct RawMemoryStats {
    #[serde(default)]
    usage: Option<u64>,
    #[serde(default)]
    limit: Option<u64>,
    #[serde(default)]
    stats: Option<HashMap<String, Value>>,
}

#[derive(Deserialize, Default)]
pub(super) struct RawIoBytes {
    #[serde(default)]
    rx_bytes: u64,
    #[serde(default)]
    tx_bytes: u64,
}

#[derive(Deserialize, Default)]
pub(super) struct RawBlkio {
    #[serde(default)]
    io_service_bytes_recursive: Option<Vec<RawBlkioEntry>>,
}

#[derive(Deserialize, Default)]
pub(super) struct RawBlkioEntry {
    #[serde(default)]
    op: String,
    #[serde(default)]
    value: u64,
}

#[derive(Deserialize, Default)]
pub(super) struct RawPids {
    #[serde(default)]
    current: u64,
}

#[derive(Deserialize, Default)]
pub(super) struct RawStats {
    #[serde(default)]
    cpu_stats: Option<RawCpuStats>,
    #[serde(default)]
    precpu_stats: Option<RawCpuStats>,
    #[serde(default)]
    memory_stats: Option<RawMemoryStats>,
    #[serde(default)]
    networks: Option<HashMap<String, RawIoBytes>>,
    #[serde(default)]
    blkio_stats: Option<RawBlkio>,
    #[serde(default)]
    pids_stats: Option<RawPids>,
}

pub(super) fn round2(value: f64) -> f64 {
    (value * 100.0).round() / 100.0
}

pub(super) fn summarize_stats(raw: &RawStats) -> DockerContainerStats {
    let current = raw.cpu_stats.as_ref();
    let previous = raw.precpu_stats.as_ref();
    let total = |stats: Option<&RawCpuStats>| {
        stats
            .and_then(|item| item.cpu_usage.as_ref())
            .and_then(|usage| usage.total_usage)
            .unwrap_or(0)
    };
    let cpu_delta = total(current).saturating_sub(total(previous)) as f64;
    let system_delta = current
        .and_then(|item| item.system_cpu_usage)
        .unwrap_or(0)
        .saturating_sub(previous.and_then(|item| item.system_cpu_usage).unwrap_or(0))
        as f64;
    let cpu_count = current
        .and_then(|item| {
            item.online_cpus.or_else(|| {
                item.cpu_usage
                    .as_ref()
                    .and_then(|usage| usage.percpu_usage.as_ref())
                    .map(|list| list.len() as u64)
            })
        })
        .unwrap_or(1)
        .max(1) as f64;
    let cpu_percent = if cpu_delta > 0.0 && system_delta > 0.0 {
        (cpu_delta / system_delta) * cpu_count * 100.0
    } else {
        0.0
    };
    let memory = raw.memory_stats.as_ref();
    let usage = memory.and_then(|item| item.usage).unwrap_or(0);
    let limit = memory.and_then(|item| item.limit).unwrap_or(0);
    let cache = memory
        .and_then(|item| item.stats.as_ref())
        .and_then(|stats| {
            [
                "total_inactive_file",
                "inactive_file",
                "total_cache",
                "cache",
            ]
            .iter()
            .find_map(|key| stats.get(*key).and_then(|value| value.as_u64()))
        })
        .unwrap_or(0);
    let memory_usage = usage.saturating_sub(cache);
    let memory_percent = if limit > 0 {
        memory_usage as f64 / limit as f64 * 100.0
    } else {
        0.0
    };
    let mut network_rx = 0u64;
    let mut network_tx = 0u64;
    if let Some(networks) = raw.networks.as_ref() {
        for network in networks.values() {
            network_rx = network_rx.saturating_add(network.rx_bytes);
            network_tx = network_tx.saturating_add(network.tx_bytes);
        }
    }
    let mut block_read = 0u64;
    let mut block_write = 0u64;
    if let Some(entries) = raw
        .blkio_stats
        .as_ref()
        .and_then(|blkio| blkio.io_service_bytes_recursive.as_ref())
    {
        for entry in entries {
            if entry.op.eq_ignore_ascii_case("read") {
                block_read = block_read.saturating_add(entry.value);
            } else if entry.op.eq_ignore_ascii_case("write") {
                block_write = block_write.saturating_add(entry.value);
            }
        }
    }
    DockerContainerStats {
        cpu_percent: round2(cpu_percent),
        memory_usage,
        memory_limit: limit,
        memory_percent: round2(memory_percent),
        network_rx,
        network_tx,
        block_read,
        block_write,
        pids: raw
            .pids_stats
            .as_ref()
            .map(|pids| pids.current)
            .unwrap_or(0),
    }
}

#[tauri::command]
pub async fn docker_container_stats(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    container_id: String,
) -> Result<DockerContainerStats, String> {
    validate_container_id(&container_id)?;
    let connection = docker_connection(&storage, &state).await?;
    let raw: RawStats = connection
        .get_json(
            &format!("/containers/{container_id}/stats"),
            &[("stream", "false")],
        )
        .await?;
    Ok(summarize_stats(&raw))
}
