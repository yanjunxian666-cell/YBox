use super::*;

pub(super) fn validate_image_reference(raw: &str) -> Result<String, String> {
    let value = raw.trim();
    if value.is_empty()
        || value.len() > 256
        || value.starts_with('-')
        || value.contains("..")
        || value.ends_with('/')
        || value.ends_with(':')
        || value.ends_with('@')
        || value.contains("//")
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._/:@-".contains(&byte))
        || value
            .split('/')
            .any(|part| part.is_empty() || part.starts_with('-'))
    {
        return Err("镜像名称格式无效".into());
    }
    Ok(value.to_owned())
}

pub(super) fn split_image_reference(reference: &str) -> (String, Option<String>) {
    if let Some((name, digest)) = reference.split_once('@') {
        return (name.to_owned(), Some(digest.to_owned()));
    }
    let search_from = reference.rfind('/').map(|index| index + 1).unwrap_or(0);
    if let Some(offset) = reference[search_from..].find(':') {
        let index = search_from + offset;
        return (
            reference[..index].to_owned(),
            Some(reference[index + 1..].to_owned()),
        );
    }
    (reference.to_owned(), None)
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
pub(super) struct RawImage {
    #[serde(rename = "Id")]
    id: String,
    #[serde(default)]
    repo_tags: Option<Vec<String>>,
    #[serde(default)]
    repo_digests: Option<Vec<String>>,
    #[serde(default)]
    size: u64,
    #[serde(default)]
    created: i64,
    #[serde(default)]
    containers: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerImage {
    id: String,
    repo_tags: Vec<String>,
    repo_digests: Vec<String>,
    size: u64,
    created: i64,
    containers: i64,
    dangling: bool,
}

#[tauri::command]
pub async fn list_docker_images(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
) -> Result<Vec<DockerImage>, String> {
    let connection = docker_connection(&storage, &state).await?;
    let raw: Vec<RawImage> = connection.get_json("/images/json", &[]).await?;
    let mut images: Vec<DockerImage> = raw
        .into_iter()
        .map(|image| {
            let repo_tags = image.repo_tags.unwrap_or_default();
            let dangling =
                repo_tags.is_empty() || repo_tags.iter().all(|tag| tag == "<none>:<none>");
            DockerImage {
                id: image.id,
                repo_tags,
                repo_digests: image.repo_digests.unwrap_or_default(),
                size: image.size,
                created: image.created,
                containers: image.containers,
                dangling,
            }
        })
        .collect();
    images.sort_by(|a, b| b.created.cmp(&a.created));
    Ok(images)
}

#[tauri::command]
pub async fn remove_docker_image(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    image: String,
) -> Result<(), String> {
    let image = validate_image_reference(&image)?;
    let connection = docker_connection(&storage, &state).await?;
    connection.delete(&format!("/images/{image}"), &[]).await
}

/// The image tag endpoint only honours `repo` and `tag` when they are query parameters.
pub(super) fn image_tag_query<'a>(repo: &'a str, tag: Option<&'a str>) -> Vec<(&'a str, &'a str)> {
    let mut query: Vec<(&str, &str)> = vec![("repo", repo)];
    if let Some(tag) = tag {
        query.push(("tag", tag));
    }
    query
}

/// Tag an existing image with an additional repository name.
#[tauri::command]
pub async fn tag_docker_image(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    image: String,
    repo: String,
    tag: Option<String>,
) -> Result<(), String> {
    let image = validate_image_reference(&image)?;
    let repo = validate_image_reference(&repo)?;
    let tag = tag
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned);
    if let Some(tag) = tag.as_deref() {
        if tag.len() > 128
            || !tag
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
            || !tag.bytes().next().is_some_and(|byte| byte.is_ascii_alphanumeric())
        {
            return Err("镜像标签只能包含字母、数字、点、下划线与连字符，且以字母或数字开头".into());
        }
    }
    let reference = match tag.as_deref() {
        Some(tag) => format!("{repo}:{tag}"),
        None => repo.clone(),
    };
    let connection = docker_connection(&storage, &state).await?;
    let query = image_tag_query(&repo, tag.as_deref());
    connection
        .post_json_with_query(&format!("/images/{image}/tag"), &query, json!({}))
        .await
        .map(|_| ())
        .map_err(|error| {
            if error.contains("already exists") {
                format!("标签 {reference} 已存在")
            } else {
                error
            }
        })
}

/// Remove a single tag from an image without deleting the image itself.
#[tauri::command]
pub async fn untag_docker_image(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    image: String,
) -> Result<(), String> {
    let image = validate_image_reference(&image)?;
    let connection = docker_connection(&storage, &state).await?;
    connection.delete(&format!("/images/{image}"), &[]).await
}

#[tauri::command]
pub async fn pull_docker_image(
    app: AppHandle,
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    reference: String,
) -> Result<String, String> {
    let reference = validate_image_reference(&reference)?;
    let connection = docker_connection(&storage, &state).await?;
    let token = begin_docker_task(&state.pull, "镜像拉取")?;
    let result = pull_image_stream(&app, &connection, &reference, &token).await;
    end_docker_task(&state.pull);
    result
}

pub(super) async fn pull_image_stream(
    app: &AppHandle,
    connection: &DockerConnection,
    reference: &str,
    token: &CancellationToken,
) -> Result<String, String> {
    let (from_image, tag) = split_image_reference(reference);
    let tag = tag.unwrap_or_else(|| "latest".to_owned());
    let query: Vec<(&str, &str)> = vec![("fromImage", &from_image), ("tag", &tag)];
    let mut body = tokio::select! {
        _ = token.cancelled() => return Err("已取消拉取镜像".to_string()),
        result = connection.open_stream(Method::POST, "/images/create", &query, STREAM_OPEN_TIMEOUT) => result?,
    };
    let mut pending: Vec<u8> = Vec::new();
    let mut last_status = String::new();
    let mut last_emit = Instant::now() - Duration::from_secs(1);
    let mut errors: Vec<String> = Vec::new();
    let read = async {
        while let Some(frame) = body.frame().await {
            let frame = frame.map_err(|error| format!("读取镜像拉取进度失败：{error}"))?;
            let Some(data) = frame.data_ref() else {
                continue;
            };
            pending.extend_from_slice(data);
            while let Some(position) = pending.iter().position(|byte| *byte == b'\n') {
                let line: Vec<u8> = pending.drain(..=position).collect();
                let line = String::from_utf8_lossy(&line);
                let line = line.trim();
                if line.is_empty() {
                    continue;
                }
                let Ok(value) = serde_json::from_str::<Value>(line) else {
                    continue;
                };
                if let Some(error) = value.get("error").and_then(|entry| entry.as_str()) {
                    errors.push(error.to_owned());
                    continue;
                }
                let status = value
                    .get("status")
                    .and_then(|entry| entry.as_str())
                    .unwrap_or("");
                let id = value
                    .get("id")
                    .and_then(|entry| entry.as_str())
                    .unwrap_or("");
                let progress = value
                    .get("progress")
                    .and_then(|entry| entry.as_str())
                    .unwrap_or("");
                let combined = if id.is_empty() {
                    if progress.is_empty() {
                        status.to_owned()
                    } else {
                        format!("{status} {progress}")
                    }
                } else if progress.is_empty() {
                    format!("{id}: {status}")
                } else {
                    format!("{id}: {status} {progress}")
                };
                if combined.trim().is_empty() {
                    continue;
                }
                last_status = combined.clone();
                if last_emit.elapsed() >= Duration::from_millis(150)
                    || status.starts_with("Status:")
                    || status.starts_with("Digest:")
                {
                    last_emit = Instant::now();
                    let _ = app.emit(
                        "docker-pull-progress",
                        json!({ "reference": reference, "status": combined }),
                    );
                }
            }
        }
        Ok::<(), String>(())
    };
    let outcome = tokio::select! {
        _ = token.cancelled() => Err("已取消拉取镜像".to_string()),
        outcome = timeout(Duration::from_secs(MAX_PULL_SECONDS), read) => {
            outcome.map_err(|_| "镜像拉取超时".to_string()).and_then(|result| result)
        }
    };
    outcome?;
    if !errors.is_empty() {
        return Err(format!("拉取镜像失败：{}", errors.join("；")));
    }
    let _ = app.emit(
        "docker-pull-progress",
        json!({ "reference": reference, "status": last_status }),
    );
    Ok(if last_status.is_empty() {
        format!("已拉取镜像 {reference}")
    } else {
        last_status
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerBuildRequest {
    pub(super) context: String,
    #[serde(default)]
    pub(super) dockerfile: Option<String>,
    #[serde(default)]
    pub(super) tag: Option<String>,
    #[serde(default)]
    pub(super) build_args: Option<Vec<String>>,
    #[serde(default)]
    pub(super) no_cache: Option<bool>,
    #[serde(default)]
    pub(super) target: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerBuildResult {
    pub(super) success: bool,
    pub(super) output: String,
}

pub(super) fn validate_build_context(raw: &str) -> Result<String, String> {
    let value = raw.trim();
    if value.is_empty() || value.len() > 4096 || value.chars().any(char::is_control) {
        return Err("构建上下文路径无效".into());
    }
    let path = Path::new(value);
    if !path.is_absolute() || !path.is_dir() {
        return Err("构建上下文必须是存在的本地绝对目录".into());
    }
    Ok(value.to_owned())
}

pub(super) fn validate_dockerfile(context: &str, raw: &str) -> Result<PathBuf, String> {
    if raw.is_empty() || raw.len() > 512 || raw.chars().any(char::is_control) {
        return Err("Dockerfile 路径无效".into());
    }
    let relative = Path::new(raw);
    if relative.is_absolute()
        || relative
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err("Dockerfile 必须是构建上下文内的相对路径".into());
    }
    let full = Path::new(context).join(relative);
    if !full.is_file() {
        return Err("指定的 Dockerfile 不存在".into());
    }
    Ok(full)
}

pub(super) fn validate_stage_name(raw: &str) -> Result<String, String> {
    let value = raw.trim();
    if value.is_empty()
        || value.len() > 128
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
    {
        return Err("构建目标阶段名称无效".into());
    }
    Ok(value.to_owned())
}

pub(super) fn validate_build_args(args: &[String]) -> Result<Vec<String>, String> {
    if args.len() > 50 {
        return Err("构建参数最多 50 条".into());
    }
    let mut output = Vec::with_capacity(args.len());
    for raw in args {
        let value = raw.trim();
        let (key, value) = value.split_once('=').ok_or("构建参数格式应为 KEY=VALUE")?;
        let mut chars = key.chars();
        let Some(first) = chars.next() else {
            return Err("构建参数名称不能为空".into());
        };
        if !(first.is_ascii_alphabetic() || first == '_')
            || !chars.all(|ch| ch.is_ascii_alphanumeric() || ch == '_')
            || key.len() > 128
        {
            return Err("构建参数名称格式无效".into());
        }
        if value.len() > 4096 || value.chars().any(char::is_control) {
            return Err("构建参数值无效".into());
        }
        output.push(format!("{key}={value}"));
    }
    Ok(output)
}

pub(super) fn is_wsl_proxy_warning(line: &str) -> bool {
    let trimmed = line.trim_start();
    trimmed.starts_with("wsl:") && trimmed.contains("localhost") && trimmed.contains("WSL")
}

pub(super) async fn read_build_pipe(
    mut reader: impl AsyncRead + Unpin,
    sender: mpsc::Sender<String>,
    limit: usize,
) {
    let mut buffer = [0u8; 4096];
    let mut sent = 0usize;
    let mut pending = String::new();
    loop {
        match reader.read(&mut buffer).await {
            Ok(0) | Err(_) => break,
            Ok(length) => {
                if sent >= limit {
                    continue;
                }
                let take = length.min(limit - sent);
                sent += take;
                pending.push_str(&String::from_utf8_lossy(&buffer[..take]));
                while let Some(position) = pending.find('\n') {
                    let line: String = pending.drain(..=position).collect();
                    if is_wsl_proxy_warning(&line) {
                        continue;
                    }
                    if sender.send(line).await.is_err() {
                        return;
                    }
                }
            }
        }
    }
    if !pending.is_empty() && !is_wsl_proxy_warning(&pending) {
        let _ = sender.send(pending).await;
    }
}

pub(super) enum DockerCli {
    Local(PathBuf),
    Wsl { distro: String },
}

impl DockerCli {
    pub(super) fn command(&self) -> Command {
        match self {
            DockerCli::Local(path) => Command::new(path),
            DockerCli::Wsl { distro } => {
                let mut command = wsl_command();
                command.args(["-d", distro, "-u", "root", "--", "/usr/bin/docker"]);
                command
            }
        }
    }

    fn is_wsl(&self) -> bool {
        matches!(self, DockerCli::Wsl { .. })
    }

    /// Compose sub-command arguments; WSL runs the plugin inside Ubuntu.
    fn compose_args(&self, args: &[String]) -> Vec<String> {
        let mut all = vec!["compose".to_owned()];
        all.extend(args.iter().cloned());
        all
    }
}

/// Compose CLI arguments already include the `compose` sub-command prefix.
pub(super) fn compose_command_line(args: &[String]) -> String {
    args.iter()
        .map(|arg| shell_quote(arg))
        .collect::<Vec<_>>()
        .join(" ")
}

pub(super) async fn active_docker_cli(storage: &Storage, state: &DockerState) -> Result<DockerCli, String> {
    let connection = docker_connection(storage, state).await?;
    match connection.transport {
        DockerTransport::Wsl { distro, .. } => Ok(DockerCli::Wsl { distro }),
        _ => Ok(DockerCli::Local(docker_cli())),
    }
}

pub(super) fn windows_path_to_wsl(raw: &str) -> Result<String, String> {
    let normalized = raw.replace('\\', "/");
    let bytes = normalized.as_bytes();
    if bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && bytes[2] == b'/' {
        let drive = (bytes[0] as char).to_ascii_lowercase();
        let rest = normalized[3..].trim_start_matches('/');
        return Ok(format!("/mnt/{drive}/{rest}"));
    }
    Err("WSL 构建仅支持本机盘符绝对路径（例如 C:\\project）".into())
}

pub(super) fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

pub(super) struct PreparedBuild {
    pub(super) command: Command,
    pub(super) stdin_data: Option<String>,
}

pub(super) fn prepare_build_command(
    request: DockerBuildRequest,
    cli: &DockerCli,
) -> Result<PreparedBuild, String> {
    let context = validate_build_context(&request.context)?;
    let dockerfile = match request
        .dockerfile
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        Some(raw) => Some(validate_dockerfile(&context, raw)?),
        None => None,
    };
    let tag = match request
        .tag
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        Some(raw) => Some(validate_image_reference(raw)?),
        None => None,
    };
    let target = match request
        .target
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        Some(raw) => Some(validate_stage_name(raw)?),
        None => None,
    };
    let build_args = validate_build_args(request.build_args.as_deref().unwrap_or(&[]))?;
    let build_context = match cli {
        DockerCli::Wsl { .. } => windows_path_to_wsl(&context)?,
        DockerCli::Local(_) => context.clone(),
    };
    let dockerfile_arg = match (dockerfile.as_deref(), cli) {
        (Some(path), DockerCli::Wsl { .. }) => Some(windows_path_to_wsl(&path.to_string_lossy())?),
        (Some(path), DockerCli::Local(_)) => Some(path.to_string_lossy().into_owned()),
        (None, _) => None,
    };
    let mut args: Vec<String> = vec!["build".into()];
    if let Some(tag) = tag {
        args.push("--tag".into());
        args.push(tag);
    }
    if let Some(dockerfile) = dockerfile_arg {
        args.push("--file".into());
        args.push(dockerfile);
    }
    if request.no_cache.unwrap_or(false) {
        args.push("--no-cache".into());
    }
    if let Some(target) = target {
        args.push("--target".into());
        args.push(target);
    }
    for arg in build_args {
        args.push("--build-arg".into());
        args.push(arg);
    }
    args.push(build_context);
    match cli {
        DockerCli::Local(path) => {
            let mut command = Command::new(path);
            command.args(&args);
            Ok(PreparedBuild {
                command,
                stdin_data: None,
            })
        }
        DockerCli::Wsl { distro } => {
            let quoted = args
                .iter()
                .map(|arg| shell_quote(arg))
                .collect::<Vec<_>>()
                .join(" ");
            let script = format!("exec /usr/bin/docker {quoted}\n");
            let mut command = wsl_command();
            command.args(["-d", distro, "-u", "root", "--", "sh", "-s"]);
            Ok(PreparedBuild {
                command,
                stdin_data: Some(script),
            })
        }
    }
}

pub(super) async fn run_build_command(
    mut command: Command,
    stdin_data: Option<String>,
    limit: Duration,
    app: Option<&AppHandle>,
    token: &CancellationToken,
) -> Result<DockerBuildResult, String> {
    command
        .stdin(if stdin_data.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let mut child = command.spawn().map_err(|error| {
        format!(
            "无法运行 docker CLI：{error}。构建镜像需要安装 Docker CLI 或可用的 WSL Ubuntu 环境。"
        )
    })?;
    if let (Some(mut stdin), Some(data)) = (child.stdin.take(), stdin_data) {
        tokio::spawn(async move {
            let _ = stdin.write_all(data.as_bytes()).await;
            let _ = stdin.shutdown().await;
        });
    }
    let stdout = child.stdout.take().ok_or("无法读取 docker 输出")?;
    let stderr = child.stderr.take().ok_or("无法读取 docker 输出")?;
    let (sender, mut receiver) = mpsc::channel::<String>(64);
    let stdout_task = tokio::spawn(read_build_pipe(stdout, sender.clone(), MAX_BUILD_OUTPUT));
    let stderr_task = tokio::spawn(read_build_pipe(stderr, sender, MAX_BUILD_OUTPUT));
    let worker = async {
        let mut output = String::new();
        let mut truncated = false;
        let mut closed = false;
        let mut exit: Option<std::process::ExitStatus> = None;
        let mut pending_emit = String::new();
        let mut last_emit = Instant::now() - Duration::from_secs(1);
        while !(closed && exit.is_some()) {
            tokio::select! {
                message = receiver.recv(), if !closed => {
                    match message {
                        Some(text) => {
                            if output.len() < MAX_BUILD_OUTPUT && !truncated {
                                output.push_str(&text);
                                if output.len() > MAX_BUILD_OUTPUT {
                                    truncated = true;
                                    let mut cut = MAX_BUILD_OUTPUT;
                                    while cut > 0 && !output.is_char_boundary(cut) {
                                        cut -= 1;
                                    }
                                    output.truncate(cut);
                                }
                                if app.is_some() {
                                    pending_emit.push_str(&text);
                                    if last_emit.elapsed() >= Duration::from_millis(120) {
                                        let chunk = std::mem::take(&mut pending_emit);
                                        if let (Some(app), false) = (app, chunk.is_empty()) {
                                            let _ = app.emit("docker-build-progress", json!({ "text": chunk }));
                                        }
                                        last_emit = Instant::now();
                                    }
                                }
                            }
                        }
                        None => closed = true,
                    }
                }
                _ = tokio::time::sleep(Duration::from_millis(100)), if exit.is_none() => {
                    if let Some(status) = child.try_wait().map_err(|error| format!("读取镜像构建状态失败：{error}"))? {
                        exit = Some(status);
                    }
                }
                _ = token.cancelled() => {
                    let _ = child.start_kill();
                    return Err("已取消构建镜像".to_string());
                }
            }
        }
        if let Some(app) = app {
            let chunk = std::mem::take(&mut pending_emit);
            if !chunk.is_empty() {
                let _ = app.emit("docker-build-progress", json!({ "text": chunk }));
            }
        }
        let status = exit.expect("build process exited");
        if truncated {
            output.push_str("\n[输出已截断]");
        }
        Ok::<DockerBuildResult, String>(DockerBuildResult {
            success: status.success(),
            output: output.trim().to_owned(),
        })
    };
    let outcome = timeout(limit, worker).await;
    stdout_task.abort();
    stderr_task.abort();
    match outcome {
        Ok(result) => result,
        Err(_) => {
            let _ = child.start_kill();
            Err("镜像构建超时".to_string())
        }
    }
}

#[tauri::command]
pub async fn build_docker_image(
    app: AppHandle,
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    request: DockerBuildRequest,
) -> Result<DockerBuildResult, String> {
    let cli = active_docker_cli(&storage, &state).await?;
    let prepared = prepare_build_command(request, &cli)?;
    let token = begin_docker_task(&state.build, "镜像构建")?;
    let result = run_build_command(
        prepared.command,
        prepared.stdin_data,
        Duration::from_secs(600),
        Some(&app),
        &token,
    )
    .await;
    end_docker_task(&state.build);
    result
}

pub(super) fn validate_compose_project(raw: &str) -> Result<String, String> {
    let value = raw.trim();
    if value.is_empty()
        || value.len() > 128
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || b"-_".contains(&byte))
        || !value
            .bytes()
            .next()
            .is_some_and(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
    {
        return Err("Compose 项目名只能包含小写字母、数字、连字符或下划线".into());
    }
    Ok(value.to_owned())
}

pub(super) fn validate_compose_file(raw: &str) -> Result<String, String> {
    let value = raw.trim();
    if value.is_empty() || value.len() > 2_048 || value.chars().any(char::is_control) {
        return Err("Compose 文件路径无效".into());
    }
    Ok(value.to_owned())
}

/// Compose commands need the project directory so the CLI can resolve relative paths.
pub(super) fn compose_project_dir(request: &DockerComposeRequest) -> Result<String, String> {
    let dir = request
        .working_dir
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or("请先提供 Compose 项目所在目录")?;
    Ok(dir.to_owned())
}

/// Compose global options must precede the sub-command, otherwise the CLI rejects them.
pub(super) fn compose_cli_args(
    request: &DockerComposeRequest,
    cli: &DockerCli,
    subcommand: &[&str],
) -> Result<Vec<String>, String> {
    let project = validate_compose_project(&request.project)?;
    let mut args: Vec<String> = vec!["compose".into()];
    args.push("--project-name".into());
    args.push(project);
    if let Some(file) = request
        .file
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        let file = validate_compose_file(file)?;
        let file = match cli {
            DockerCli::Wsl { .. } => windows_path_to_wsl(&file)?,
            DockerCli::Local(_) => file,
        };
        args.push("--file".into());
        args.push(file);
    }
    args.extend(subcommand.iter().map(|value| (*value).to_owned()));
    Ok(args)
}

pub(super) fn prepare_compose_command(
    request: DockerComposeRequest,
    cli: &DockerCli,
    subcommand: &[&str],
) -> Result<PreparedBuild, String> {
    let args = compose_cli_args(&request, cli, subcommand)?;
    let directory = compose_project_dir(&request)?;
    let directory = match cli {
        DockerCli::Wsl { .. } => windows_path_to_wsl(&directory)?,
        DockerCli::Local(_) => directory,
    };
    match cli {
        DockerCli::Local(path) => {
            let mut command = Command::new(path);
            command.args(&args);
            command.current_dir(&directory);
            Ok(PreparedBuild {
                command,
                stdin_data: None,
            })
        }
        DockerCli::Wsl { distro } => {
            let quoted = compose_command_line(&args);
            let script = format!(
                "cd {dir} && exec /usr/bin/docker {quoted}\n",
                dir = shell_quote(&directory)
            );
            let mut command = wsl_command();
            command.args(["-d", distro, "-u", "root", "--", "sh", "-s"]);
            Ok(PreparedBuild {
                command,
                stdin_data: Some(script),
            })
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerComposeRequest {
    pub(super) project: String,
    #[serde(default)]
    pub(super) working_dir: Option<String>,
    #[serde(default)]
    pub(super) file: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerComposeResult {
    success: bool,
    output: String,
}

#[tauri::command]
pub async fn run_docker_compose(
    app: AppHandle,
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    request: DockerComposeRequest,
    action: String,
) -> Result<DockerComposeResult, String> {
    let action = action.trim().to_ascii_lowercase();
    let subcommand: Vec<&str> = match action.as_str() {
        "up" => vec!["up", "--detach"],
        "down" => vec!["down"],
        "logs" => vec!["logs", "--no-color", "--tail", "200"],
        "ps" => vec!["ps", "--format", "{{.Service}}\t{{.State}}\t{{.Image}}"],
        other => return Err(format!("不支持的 Compose 操作：{other}")),
    };
    let cli = active_docker_cli(&storage, &state).await?;
    let prepared = prepare_compose_command(request, &cli, &subcommand)?;
    let token = begin_docker_task(&state.compose, "Compose 操作")?;
    let limit = if action == "logs" {
        Duration::from_secs(90)
    } else {
        Duration::from_secs(600)
    };
    let result = run_build_command(
        prepared.command,
        prepared.stdin_data,
        limit,
        Some(&app),
        &token,
    )
    .await;
    end_docker_task(&state.compose);
    Ok(DockerComposeResult {
        success: result.as_ref().map(|value| value.success).unwrap_or(false),
        output: match result {
            Ok(value) => value.output,
            Err(reason) => return Err(reason),
        },
    })
}
