use super::*;

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
pub(super) struct RawVolumeList {
    #[serde(default)]
    pub(super) volumes: Option<Vec<RawVolume>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
pub(super) struct RawVolume {
    #[serde(default)]
    pub(super) name: String,
    #[serde(default)]
    pub(super) driver: String,
    #[serde(default)]
    pub(super) mountpoint: String,
    #[serde(default)]
    pub(super) created_at: String,
    #[serde(default)]
    pub(super) scope: String,
    #[serde(default)]
    pub(super) usage_data: Option<RawVolumeUsage>,
    #[serde(default)]
    pub(super) labels: HashMap<String, String>,
    #[serde(default)]
    pub(super) options: HashMap<String, String>,
}

#[derive(Deserialize, Default, Serialize)]
#[serde(rename_all = "PascalCase")]
pub(super) struct RawVolumeUsage {
    #[serde(default)]
    pub(super) size: Option<i64>,
    #[serde(default)]
    pub(super) ref_count: Option<i64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerVolumeDetail {
    name: String,
    driver: String,
    mountpoint: String,
    created_at: String,
    scope: String,
    labels: Vec<(String, String)>,
    options: Vec<(String, String)>,
    usage_data: Option<RawVolumeUsage>,
    compose_project: Option<String>,
}

#[tauri::command]
pub async fn inspect_docker_volume(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    name: String,
) -> Result<DockerVolumeDetail, String> {
    let name = validate_volume_name(&name)?;
    let connection = docker_connection(&storage, &state).await?;
    let raw: RawVolume = connection
        .get_json(&format!("/volumes/{name}"), &[])
        .await?;
    Ok(DockerVolumeDetail {
        compose_project: compose_project_from_labels(&raw.labels),
        name: raw.name,
        driver: raw.driver,
        mountpoint: raw.mountpoint,
        created_at: raw.created_at,
        scope: raw.scope,
        labels: sorted_labels(&raw.labels),
        options: sorted_labels(&raw.options),
        usage_data: raw.usage_data,
    })
}

pub(super) fn sorted_labels(labels: &HashMap<String, String>) -> Vec<(String, String)> {
    let mut entries: Vec<(String, String)> = labels
        .iter()
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect();
    entries.sort_by(|left, right| left.0.cmp(&right.0));
    entries
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerVolume {
    pub(super) name: String,
    pub(super) driver: String,
    pub(super) mountpoint: String,
    pub(super) created_at: String,
    pub(super) scope: String,
    pub(super) size: Option<i64>,
    pub(super) ref_count: Option<i64>,
    pub(super) in_use: bool,
    pub(super) compose_project: Option<String>,
}

pub(super) fn map_volume(volume: RawVolume) -> DockerVolume {
    let compose_project = compose_project_from_labels(&volume.labels);
    let size = volume.usage_data.as_ref().and_then(|usage| usage.size);
    let ref_count = volume.usage_data.as_ref().and_then(|usage| usage.ref_count);
    DockerVolume {
        name: volume.name,
        driver: volume.driver,
        mountpoint: volume.mountpoint,
        created_at: volume.created_at,
        scope: volume.scope,
        size,
        ref_count,
        in_use: ref_count.map(|count| count > 0).unwrap_or(false),
        compose_project,
    }
}

#[tauri::command]
pub async fn list_docker_volumes(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
) -> Result<Vec<DockerVolume>, String> {
    let connection = docker_connection(&storage, &state).await?;
    let raw: RawVolumeList = connection.get_json("/volumes", &[]).await?;
    let mut volumes: Vec<DockerVolume> = raw
        .volumes
        .unwrap_or_default()
        .into_iter()
        .map(map_volume)
        .collect();
    volumes.sort_by_key(|volume| volume.name.to_lowercase());
    Ok(volumes)
}

pub(super) fn validate_volume_name(raw: &str) -> Result<String, String> {
    let value = raw.trim();
    if value.is_empty()
        || value.len() > 128
        || !value.as_bytes()[0].is_ascii_alphanumeric()
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_.-".contains(&byte))
        || value.contains("..")
    {
        return Err("卷名称需为 1-128 位字母、数字、点、下划线或连字符，且以字母或数字开头".into());
    }
    Ok(value.to_owned())
}

#[tauri::command]
pub async fn create_docker_volume(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    name: String,
    driver: Option<String>,
) -> Result<String, String> {
    let name = validate_volume_name(&name)?;
    let driver = driver
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("local")
        .to_owned();
    if driver.len() > 64
        || !driver.as_bytes()[0].is_ascii_alphanumeric()
        || !driver
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
    {
        return Err("卷驱动名称无效".into());
    }
    let connection = docker_connection(&storage, &state).await?;
    let response = connection
        .post_json(
            "/volumes/create",
            json!({ "Name": name.as_str(), "Driver": driver.as_str() }),
        )
        .await?;
    Ok(response
        .get("Name")
        .and_then(|value| value.as_str())
        .unwrap_or(name.as_str())
        .to_owned())
}

#[tauri::command]
pub async fn remove_docker_volume(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    name: String,
) -> Result<(), String> {
    let name = validate_volume_name(&name)?;
    let connection = docker_connection(&storage, &state).await?;
    connection.delete(&format!("/volumes/{name}"), &[]).await
}
