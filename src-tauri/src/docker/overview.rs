use super::*;

#[derive(Deserialize, Default)]
#[serde(rename_all = "PascalCase")]
pub(super) struct RawDiskUsage {
    #[serde(default)]
    images: Vec<RawDfImage>,
    #[serde(default)]
    containers: Vec<RawDfContainer>,
    #[serde(default)]
    volumes: Vec<RawDfVolume>,
    #[serde(default)]
    build_cache: Vec<RawDfBuildCache>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "PascalCase")]
pub(super) struct RawDfImage {
    #[serde(default)]
    size: u64,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "PascalCase")]
pub(super) struct RawDfContainer {
    #[serde(default)]
    size_rw: Option<u64>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "PascalCase")]
pub(super) struct RawDfVolume {
    #[serde(default)]
    usage_data: Option<RawVolumeUsage>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "PascalCase")]
pub(super) struct RawDfBuildCache {
    #[serde(default)]
    size: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerDiskUsage {
    pub(super) images_size: u64,
    pub(super) containers_size: u64,
    pub(super) volumes_size: u64,
    pub(super) build_cache_size: u64,
    pub(super) total_size: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerOverview {
    endpoint: String,
    source: String,
    transport: String,
    server_version: String,
    api_version: String,
    os: String,
    os_type: String,
    architecture: String,
    kernel_version: String,
    storage_driver: String,
    docker_root_dir: String,
    name: String,
    cpus: u32,
    memory_total: u64,
    containers_total: u32,
    containers_running: u32,
    containers_paused: u32,
    containers_stopped: u32,
    images: u32,
    volumes: usize,
    networks: usize,
}

pub(super) fn summarize_disk(raw: &RawDiskUsage) -> DockerDiskUsage {
    let images_size = raw
        .images
        .iter()
        .map(|item| item.size)
        .fold(0u64, u64::saturating_add);
    let containers_size = raw
        .containers
        .iter()
        .map(|item| item.size_rw.unwrap_or(0))
        .fold(0u64, u64::saturating_add);
    let volumes_size = raw
        .volumes
        .iter()
        .map(|item| {
            item.usage_data
                .as_ref()
                .and_then(|usage| usage.size)
                .unwrap_or(0)
                .max(0) as u64
        })
        .fold(0u64, u64::saturating_add);
    let build_cache_size = raw
        .build_cache
        .iter()
        .map(|item| item.size)
        .fold(0u64, u64::saturating_add);
    DockerDiskUsage {
        images_size,
        containers_size,
        volumes_size,
        build_cache_size,
        total_size: images_size
            .saturating_add(containers_size)
            .saturating_add(volumes_size)
            .saturating_add(build_cache_size),
    }
}

#[tauri::command]
pub async fn get_docker_overview(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
) -> Result<DockerOverview, String> {
    let connection = docker_connection(&storage, &state).await?;
    let (info_result, networks_result, volumes_result) = tokio::join!(
        connection.get_json::<Value>("/info", &[]),
        connection.get_json::<Vec<RawNetwork>>("/networks", &[]),
        connection.get_json::<RawVolumeList>("/volumes", &[]),
    );
    let info = info_result?;
    let text = |key: &str| {
        info.get(key)
            .and_then(|value| value.as_str())
            .unwrap_or("")
            .to_owned()
    };
    let number = |key: &str| info.get(key).and_then(|value| value.as_u64()).unwrap_or(0);
    let networks = networks_result.map(|items| items.len()).unwrap_or(0);
    let volumes = volumes_result
        .ok()
        .and_then(|list| list.volumes)
        .map(|items| items.len())
        .unwrap_or(0);
    let server_version = if connection.server_version.is_empty() {
        text("ServerVersion")
    } else {
        connection.server_version.clone()
    };
    Ok(DockerOverview {
        endpoint: connection.endpoint.clone(),
        source: connection.source.clone(),
        transport: connection.transport.kind().to_owned(),
        server_version,
        api_version: connection.api_version.clone().unwrap_or_default(),
        os: text("OperatingSystem"),
        os_type: text("OSType"),
        architecture: text("Architecture"),
        kernel_version: text("KernelVersion"),
        storage_driver: text("Driver"),
        docker_root_dir: text("DockerRootDir"),
        name: text("Name"),
        cpus: number("NCPU") as u32,
        memory_total: number("MemTotal"),
        containers_total: number("Containers") as u32,
        containers_running: number("ContainersRunning") as u32,
        containers_paused: number("ContainersPaused") as u32,
        containers_stopped: number("ContainersStopped") as u32,
        images: number("Images") as u32,
        volumes,
        networks,
    })
}

#[tauri::command]
pub async fn get_docker_disk_usage(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
) -> Result<DockerDiskUsage, String> {
    let connection = docker_connection(&storage, &state).await?;
    let usage: RawDiskUsage = connection
        .get_json_timeout("/system/df", &[], Duration::from_secs(30))
        .await?;
    Ok(summarize_disk(&usage))
}

pub(super) fn validate_shell(raw: Option<&str>) -> Result<String, String> {
    let value = raw
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("/bin/sh");
    if value.len() > 128
        || value.starts_with('-')
        || value
            .chars()
            .any(|ch| ch.is_control() || ch.is_whitespace())
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"/._-".contains(&byte))
    {
        return Err("Shell 命令格式无效".into());
    }
    Ok(value.to_owned())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn docker_terminal_open(
    terminals: State<'_, Terminals>,
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    id: Uuid,
    container_id: String,
    shell: Option<String>,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    validate_container_id(&container_id)?;
    let shell = validate_shell(shell.as_deref())?;
    let cli = active_docker_cli(&storage, &state).await?;
    let mut command = cli.command();
    command.args(["exec", "-i", "-t", &container_id, &shell]);
    crate::operations::terminal::open_command(&terminals, id, command, cols, rows).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_overview_with_frontend_field_names() {
        let value = serde_json::to_value(DockerOverview {
            endpoint: "wsl://Ubuntu".into(),
            source: "WSL 虚拟环境".into(),
            transport: "wsl".into(),
            server_version: "29.1.3".into(),
            api_version: "1.52".into(),
            os: "Ubuntu 22.04".into(),
            os_type: "linux".into(),
            architecture: "x86_64".into(),
            kernel_version: "5.15".into(),
            storage_driver: "overlay2".into(),
            docker_root_dir: "/var/lib/docker".into(),
            name: "ybox".into(),
            cpus: 4,
            memory_total: 8_589_934_592,
            containers_total: 3,
            containers_running: 1,
            containers_paused: 0,
            containers_stopped: 2,
            images: 5,
            volumes: 2,
            networks: 4,
        })
        .unwrap();
        let object = value.as_object().unwrap();
        assert_eq!(object.len(), 21);
        for key in [
            "serverVersion",
            "apiVersion",
            "osType",
            "kernelVersion",
            "storageDriver",
            "dockerRootDir",
            "memoryTotal",
            "containersTotal",
            "containersRunning",
            "containersPaused",
            "containersStopped",
        ] {
            assert!(object.contains_key(key), "missing {key}");
        }
        assert_eq!(value["serverVersion"], "29.1.3");
        assert_eq!(value["containersStopped"], 2);
    }
}
