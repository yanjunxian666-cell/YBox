use super::*;

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
pub(super) struct RawNetwork {
    #[serde(rename = "Id")]
    id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    driver: String,
    #[serde(default)]
    scope: String,
    #[serde(default)]
    internal: bool,
    #[serde(default)]
    attachable: bool,
    #[serde(default, rename = "EnableIPv6")]
    enable_ipv6: bool,
    #[serde(default, rename = "IPAM")]
    ipam: Option<RawIpam>,
    #[serde(default)]
    created: String,
    #[serde(default)]
    containers: Option<HashMap<String, RawNetworkEndpoint>>,
    #[serde(default)]
    labels: HashMap<String, String>,
    #[serde(default)]
    options: HashMap<String, String>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "PascalCase")]
pub(super) struct RawIpam {
    #[serde(default)]
    config: Option<Vec<RawIpamConfig>>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "PascalCase")]
pub(super) struct RawIpamConfig {
    #[serde(default)]
    subnet: Option<String>,
    #[serde(default)]
    gateway: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "PascalCase")]
pub(super) struct RawNetworkEndpoint {
    #[serde(default)]
    name: Option<String>,
    #[serde(default, rename = "EndpointID")]
    endpoint_id: Option<String>,
    #[serde(default, rename = "MacAddress")]
    mac_address: Option<String>,
    #[serde(default, rename = "IPv4Address")]
    ipv4_address: Option<String>,
    #[serde(default, rename = "IPv6Address")]
    ipv6_address: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerNetwork {
    pub(super) id: String,
    pub(super) name: String,
    pub(super) driver: String,
    pub(super) scope: String,
    pub(super) internal: bool,
    pub(super) attachable: bool,
    pub(super) ipv6: bool,
    pub(super) subnet: String,
    pub(super) gateway: String,
    pub(super) created: String,
    pub(super) container_count: usize,
    pub(super) containers: Vec<String>,
    pub(super) compose_project: Option<String>,
}

pub(super) fn map_network(raw: RawNetwork) -> DockerNetwork {
    let compose_project = compose_project_from_labels(&raw.labels);
    let mut subnets = Vec::new();
    let mut gateways = Vec::new();
    if let Some(configs) = raw.ipam.and_then(|ipam| ipam.config) {
        for config in configs {
            if let Some(subnet) = config.subnet.filter(|value| !value.is_empty()) {
                if !subnets.contains(&subnet) {
                    subnets.push(subnet);
                }
            }
            if let Some(gateway) = config.gateway.filter(|value| !value.is_empty()) {
                if !gateways.contains(&gateway) {
                    gateways.push(gateway);
                }
            }
        }
    }
    let container_count = raw.containers.as_ref().map(|map| map.len()).unwrap_or(0);
    let mut containers: Vec<String> = raw
        .containers
        .unwrap_or_default()
        .into_values()
        .filter_map(|endpoint| endpoint.name.or(endpoint.ipv4_address))
        .map(|name| name.trim_start_matches('/').to_owned())
        .filter(|name| !name.is_empty())
        .collect();
    containers.sort();
    DockerNetwork {
        id: raw.id,
        name: raw.name,
        driver: raw.driver,
        scope: raw.scope,
        internal: raw.internal,
        attachable: raw.attachable,
        ipv6: raw.enable_ipv6,
        subnet: subnets.join(", "),
        gateway: gateways.join(", "),
        created: raw.created,
        container_count,
        containers,
        compose_project,
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerNetworkIpamConfig {
    pub(super) subnet: String,
    pub(super) gateway: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerNetworkContainer {
    pub(super) id: String,
    pub(super) name: String,
    pub(super) endpoint_id: String,
    pub(super) mac_address: String,
    pub(super) ipv4_address: String,
    pub(super) ipv6_address: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerNetworkDetail {
    pub(super) id: String,
    pub(super) name: String,
    pub(super) driver: String,
    pub(super) scope: String,
    pub(super) internal: bool,
    pub(super) attachable: bool,
    pub(super) ipv6: bool,
    pub(super) created: String,
    pub(super) ipam: Vec<DockerNetworkIpamConfig>,
    pub(super) labels: Vec<(String, String)>,
    pub(super) options: Vec<(String, String)>,
    pub(super) containers: Vec<DockerNetworkContainer>,
    pub(super) compose_project: Option<String>,
}

pub(super) fn map_network_detail(raw: RawNetwork) -> DockerNetworkDetail {
    let compose_project = compose_project_from_labels(&raw.labels);
    let ipam: Vec<DockerNetworkIpamConfig> = raw
        .ipam
        .and_then(|ipam| ipam.config)
        .unwrap_or_default()
        .into_iter()
        .map(|config| DockerNetworkIpamConfig {
            subnet: config.subnet.unwrap_or_default(),
            gateway: config.gateway.unwrap_or_default(),
        })
        .collect();
    let mut containers: Vec<DockerNetworkContainer> = raw
        .containers
        .unwrap_or_default()
        .into_iter()
        .map(|(id, endpoint)| DockerNetworkContainer {
            name: endpoint
                .name
                .unwrap_or_default()
                .trim_start_matches('/')
                .to_owned(),
            id,
            endpoint_id: endpoint.endpoint_id.unwrap_or_default(),
            mac_address: endpoint.mac_address.unwrap_or_default(),
            ipv4_address: endpoint.ipv4_address.unwrap_or_default(),
            ipv6_address: endpoint.ipv6_address.unwrap_or_default(),
        })
        .collect();
    containers.sort_by(|left, right| {
        left.name
            .to_lowercase()
            .cmp(&right.name.to_lowercase())
            .then_with(|| left.id.cmp(&right.id))
    });
    DockerNetworkDetail {
        id: raw.id,
        name: raw.name,
        driver: raw.driver,
        scope: raw.scope,
        internal: raw.internal,
        attachable: raw.attachable,
        ipv6: raw.enable_ipv6,
        created: raw.created,
        ipam,
        labels: sorted_labels(&raw.labels),
        options: sorted_labels(&raw.options),
        containers,
        compose_project,
    }
}

#[tauri::command]
pub async fn list_docker_networks(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
) -> Result<Vec<DockerNetwork>, String> {
    let connection = docker_connection(&storage, &state).await?;
    let raw: Vec<RawNetwork> = connection.get_json("/networks", &[]).await?;
    let mut networks: Vec<DockerNetwork> = raw.into_iter().map(map_network).collect();
    networks.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(networks)
}

pub(super) fn validate_network_name(raw: &str) -> Result<String, String> {
    let value = raw.trim();
    if value.is_empty()
        || value.len() > 64
        || !value.as_bytes()[0].is_ascii_alphanumeric()
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
        || value.contains("..")
    {
        return Err(
            "网络名称需为 1-64 位字母、数字、点、下划线或连字符，且以字母或数字开头".into(),
        );
    }
    Ok(value.to_owned())
}

pub(super) fn validate_cidr(raw: &str) -> Result<String, String> {
    let (address, prefix) = raw
        .split_once('/')
        .ok_or("子网格式应为 CIDR，例如 172.30.0.0/16")?;
    if let Ok(ip) = address.parse::<std::net::Ipv4Addr>() {
        let prefix: u8 = prefix.parse().map_err(|_| "CIDR 前缀无效")?;
        if prefix <= 32 {
            return Ok(format!("{ip}/{prefix}"));
        }
    } else if let Ok(ip) = address.parse::<std::net::Ipv6Addr>() {
        let prefix: u8 = prefix.parse().map_err(|_| "CIDR 前缀无效")?;
        if prefix <= 128 {
            return Ok(format!("{ip}/{prefix}"));
        }
    }
    Err("子网格式应为 IPv4/IPv6 CIDR，例如 172.30.0.0/16".into())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerNetworkRequest {
    name: String,
    #[serde(default)]
    driver: Option<String>,
    #[serde(default)]
    internal: Option<bool>,
    #[serde(default)]
    subnet: Option<String>,
}

#[tauri::command]
pub async fn create_docker_network(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    request: DockerNetworkRequest,
) -> Result<String, String> {
    let name = validate_network_name(&request.name)?;
    let driver = request
        .driver
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("bridge")
        .to_ascii_lowercase();
    if !matches!(driver.as_str(), "bridge" | "overlay" | "macvlan" | "ipvlan") {
        return Err("网络驱动仅支持 bridge、overlay、macvlan 或 ipvlan".into());
    }
    let subnet = request
        .subnet
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(validate_cidr)
        .transpose()?;
    let mut payload = json!({
        "Name": name.as_str(),
        "Driver": driver.as_str(),
        "Internal": request.internal.unwrap_or(false),
        "CheckDuplicate": true,
    });
    if let Some(subnet) = subnet {
        payload["IPAM"] = json!({ "Driver": "default", "Config": [{ "Subnet": subnet }] });
    }
    let connection = docker_connection(&storage, &state).await?;
    let response = connection.post_json("/networks/create", payload).await?;
    let id = response
        .get("Id")
        .and_then(|value| value.as_str())
        .unwrap_or_default()
        .to_owned();
    Ok(if id.is_empty() { name } else { id })
}

#[tauri::command]
pub async fn remove_docker_network(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    network_id: String,
) -> Result<(), String> {
    validate_hex_id(&network_id, "网络")?;
    let connection = docker_connection(&storage, &state).await?;
    connection
        .delete(&format!("/networks/{network_id}"), &[])
        .await
}

#[tauri::command]
pub async fn inspect_docker_network(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    network_id: String,
) -> Result<DockerNetworkDetail, String> {
    validate_hex_id(&network_id, "网络")?;
    let connection = docker_connection(&storage, &state).await?;
    let raw: RawNetwork = connection
        .get_json(&format!("/networks/{network_id}"), &[])
        .await?;
    Ok(map_network_detail(raw))
}

#[tauri::command]
pub async fn connect_docker_network(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    network_id: String,
    container_id: String,
) -> Result<(), String> {
    validate_hex_id(&network_id, "网络")?;
    validate_container_id(&container_id)?;
    let connection = docker_connection(&storage, &state).await?;
    connection
        .post_json(
            &format!("/networks/{network_id}/connect"),
            json!({ "Container": container_id }),
        )
        .await?;
    Ok(())
}

#[tauri::command]
pub async fn disconnect_docker_network(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    network_id: String,
    container_id: String,
    force: Option<bool>,
) -> Result<(), String> {
    validate_hex_id(&network_id, "网络")?;
    validate_container_id(&container_id)?;
    let connection = docker_connection(&storage, &state).await?;
    connection
        .post_json(
            &format!("/networks/{network_id}/disconnect"),
            json!({ "Container": container_id, "Force": force.unwrap_or(false) }),
        )
        .await?;
    Ok(())
}
