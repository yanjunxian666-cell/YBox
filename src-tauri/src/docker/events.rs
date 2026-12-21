use super::*;

pub(super) fn summarize_docker_event(value: &Value) -> Option<Value> {
    let action = value
        .get("Action")
        .or_else(|| value.get("status"))
        .and_then(|entry| entry.as_str())
        .unwrap_or("");
    if action.is_empty()
        || action.starts_with("exec_")
        || matches!(action, "attach" | "detach" | "resize" | "copy" | "top")
    {
        return None;
    }
    let kind = value
        .get("Type")
        .and_then(|entry| entry.as_str())
        .unwrap_or("");
    let actor = value.get("Actor");
    let id = actor
        .and_then(|entry| entry.get("ID"))
        .and_then(|entry| entry.as_str())
        .unwrap_or("");
    let attributes = actor.and_then(|entry| entry.get("Attributes"));
    let name = attributes
        .and_then(|entry| entry.get("name"))
        .and_then(|entry| entry.as_str())
        .unwrap_or("");
    let image = attributes
        .and_then(|entry| entry.get("image"))
        .and_then(|entry| entry.as_str())
        .unwrap_or("");
    let time = value
        .get("time")
        .and_then(|entry| entry.as_i64())
        .unwrap_or_else(|| chrono::Utc::now().timestamp());
    let scope = attributes
        .and_then(|entry| entry.get("com.docker.compose.project"))
        .and_then(|entry| entry.as_str())
        .unwrap_or("");
    Some(json!({
        "type": kind,
        "action": action,
        "id": id,
        "name": name,
        "image": image,
        "project": scope,
        "time": time,
    }))
}

pub(super) async fn wait_event_backoff(token: &CancellationToken, duration: Duration) -> bool {
    tokio::select! {
        _ = token.cancelled() => false,
        _ = tokio::time::sleep(duration) => true,
    }
}

pub(super) async fn watch_events_once(
    connection: &DockerConnection,
    app: &AppHandle,
    token: &CancellationToken,
    backoff: &mut Duration,
) -> Result<(), String> {
    if token.is_cancelled() {
        return Ok(());
    }
    let mut body = connection
        .open_stream(
            Method::GET,
            "/events",
            &[("filters", EVENT_FILTERS)],
            STREAM_OPEN_TIMEOUT,
        )
        .await?;
    *backoff = Duration::from_secs(2);
    let _ = app.emit("docker-events-status", json!({ "connected": true }));
    let mut pending: Vec<u8> = Vec::new();
    loop {
        tokio::select! {
            _ = token.cancelled() => return Ok(()),
            frame = body.frame() => {
                match frame {
                    None => return Ok(()),
                    Some(Ok(frame)) => {
                        let Some(data) = frame.data_ref() else { continue };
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
                            if let Some(payload) = summarize_docker_event(&value) {
                                let _ = app.emit("docker-event", payload);
                            }
                        }
                    }
                    Some(Err(error)) => return Err(format!("Docker 事件流中断：{error}")),
                }
            }
        }
    }
}

#[tauri::command]
pub fn start_docker_events(
    app: AppHandle,
    state: State<'_, DockerState>,
) -> Result<String, String> {
    let session_id = Uuid::new_v4().to_string();
    let token = CancellationToken::new();
    {
        let mut active = state.events.lock().map_err(|_| "Docker 事件状态异常")?;
        if let Some((_, previous)) = active.replace((session_id.clone(), token.clone())) {
            previous.cancel();
        }
    }
    let app_handle = app.clone();
    // Sync commands run on the Tauri main thread without a Tokio reactor context.
    tauri::async_runtime::spawn(async move {
        let mut backoff = Duration::from_secs(2);
        while !token.is_cancelled() {
            let connection = {
                let storage = app_handle.state::<Storage>();
                let docker_state = app_handle.state::<DockerState>();
                docker_connection(&storage, &docker_state).await
            };
            let connection = match connection {
                Ok(connection) => connection,
                Err(error) => {
                    let _ = app_handle.emit(
                        "docker-events-status",
                        json!({ "connected": false, "error": error }),
                    );
                    if !wait_event_backoff(&token, backoff).await {
                        break;
                    }
                    backoff = (backoff * 2).min(Duration::from_secs(30));
                    continue;
                }
            };
            if let Err(error) =
                watch_events_once(&connection, &app_handle, &token, &mut backoff).await
            {
                let _ = app_handle.emit(
                    "docker-events-status",
                    json!({ "connected": false, "error": error }),
                );
            }
            if token.is_cancelled() {
                break;
            }
            if !wait_event_backoff(&token, backoff).await {
                break;
            }
            backoff = (backoff * 2).min(Duration::from_secs(30));
        }
    });
    Ok(session_id)
}

#[tauri::command]
pub fn stop_docker_events(
    state: State<'_, DockerState>,
    session_id: Option<String>,
) -> Result<(), String> {
    let mut active = state.events.lock().map_err(|_| "Docker 事件状态异常")?;
    let matches = match (session_id.as_deref(), active.as_ref()) {
        (Some(requested), Some((current, _))) => requested == current,
        (None, Some(_)) => true,
        _ => false,
    };
    if matches {
        if let Some((_, token)) = active.take() {
            token.cancel();
        }
    }
    Ok(())
}
