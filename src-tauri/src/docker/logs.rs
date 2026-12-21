use super::*;

pub(super) async fn container_tty(
    connection: &DockerConnection,
    container_id: &str,
) -> Result<bool, String> {
    let inspect: Value = connection
        .get_json(&format!("/containers/{container_id}/json"), &[])
        .await?;
    Ok(inspect
        .get("Config")
        .and_then(|config| config.get("Tty"))
        .and_then(|value| value.as_bool())
        .unwrap_or(false))
}

pub(super) fn truncate_text(mut value: String, max: usize) -> String {
    if value.chars().count() <= max {
        return value;
    }
    let cut = value
        .char_indices()
        .nth(max)
        .map(|(index, _)| index)
        .unwrap_or(value.len());
    value.truncate(cut);
    value.push_str("\n[输出过长，已截断]");
    value
}

#[tauri::command]
pub async fn read_docker_logs(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    container_id: String,
    tail: Option<u32>,
) -> Result<String, String> {
    validate_container_id(&container_id)?;
    let tail = normalize_log_tail(tail).to_string();
    let connection = docker_connection(&storage, &state).await?;
    let tty = container_tty(&connection, &container_id)
        .await
        .unwrap_or(false);
    let body = connection
        .open_stream(
            Method::GET,
            &format!("/containers/{container_id}/logs"),
            &[
                ("follow", "false"),
                ("stdout", "true"),
                ("stderr", "true"),
                ("timestamps", "true"),
                ("tail", &tail),
            ],
            STREAM_OPEN_TIMEOUT,
        )
        .await?;
    let bytes = collect_body(body, REQUEST_TIMEOUT).await?;
    let mut decoder = DockerLogDecoder::new(tty);
    let mut text = decoder.push(&bytes);
    text.push_str(&decoder.finish());
    Ok(truncate_text(text, 200_000))
}

pub(super) struct DockerLogDecoder {
    pub(super) tty: bool,
    pub(super) pending: Vec<u8>,
}

impl DockerLogDecoder {
    pub(super) fn new(tty: bool) -> Self {
        Self {
            tty,
            pending: Vec::new(),
        }
    }

    pub(super) fn push(&mut self, data: &[u8]) -> String {
        if self.tty {
            self.pending.extend_from_slice(data);
            return take_valid_utf8(&mut self.pending);
        }
        self.pending.extend_from_slice(data);
        let mut output = Vec::new();
        let mut offset = 0usize;
        while self.pending.len().saturating_sub(offset) >= 8 {
            let size = u32::from_be_bytes([
                self.pending[offset + 4],
                self.pending[offset + 5],
                self.pending[offset + 6],
                self.pending[offset + 7],
            ]) as usize;
            if size > 64 * 1024 * 1024 {
                offset = self.pending.len();
                break;
            }
            if self.pending.len() - offset < 8 + size {
                break;
            }
            output.extend_from_slice(&self.pending[offset + 8..offset + 8 + size]);
            offset += 8 + size;
        }
        if offset > 0 {
            self.pending.drain(..offset);
        }
        String::from_utf8_lossy(&output).into_owned()
    }

    pub(super) fn finish(&mut self) -> String {
        if self.pending.is_empty() {
            return String::new();
        }
        let remaining = std::mem::take(&mut self.pending);
        String::from_utf8_lossy(&remaining).into_owned()
    }
}

pub(super) fn take_valid_utf8(pending: &mut Vec<u8>) -> String {
    match std::str::from_utf8(pending) {
        Ok(text) => {
            let output = text.to_owned();
            pending.clear();
            output
        }
        Err(error) => {
            let valid = error.valid_up_to();
            if valid > 0 {
                let output = String::from_utf8_lossy(&pending[..valid]).into_owned();
                pending.drain(..valid);
                output
            } else if error.error_len().is_some() {
                pending.drain(..1);
                "\u{FFFD}".to_owned()
            } else {
                String::new()
            }
        }
    }
}

pub(super) struct LogSessionBuffer {
    pub(super) text: String,
    pub(super) truncated: bool,
    pub(super) finished: bool,
    pub(super) error: Option<String>,
}

pub(super) struct LogSession {
    pub(super) buffer: StdMutex<LogSessionBuffer>,
    pub(super) notify: Notify,
    pub(super) cancelled: CancellationToken,
}

pub(super) fn update_log_session(session: &LogSession, update: impl FnOnce(&mut LogSessionBuffer)) {
    if let Ok(mut buffer) = session.buffer.lock() {
        update(&mut buffer);
    }
    session.notify.notify_one();
}

pub(super) fn append_log_text(buffer: &mut LogSessionBuffer, text: &str) {
    buffer.text.push_str(text);
    if buffer.text.len() > MAX_LOG_LENGTH {
        buffer.truncated = true;
        let mut cut = buffer.text.len() - MAX_LOG_LENGTH;
        while cut < buffer.text.len() && !buffer.text.is_char_boundary(cut) {
            cut += 1;
        }
        buffer.text.drain(..cut);
    }
}

pub(super) fn log_session_idle(session: &Arc<LogSession>) -> bool {
    session
        .buffer
        .lock()
        .map(|buffer| buffer.finished && buffer.text.is_empty())
        .unwrap_or(true)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerLogChunk {
    pub(super) text: String,
    pub(super) finished: bool,
    pub(super) truncated: bool,
    pub(super) error: Option<String>,
}

#[tauri::command]
pub async fn start_docker_logs_stream(
    storage: State<'_, Storage>,
    state: State<'_, DockerState>,
    container_id: String,
    tail: Option<u32>,
) -> Result<String, String> {
    validate_container_id(&container_id)?;
    let tail = normalize_log_tail(tail).to_string();
    let connection = docker_connection(&storage, &state).await?;
    let tty = container_tty(&connection, &container_id)
        .await
        .unwrap_or(false);
    let body = connection
        .open_stream(
            Method::GET,
            &format!("/containers/{container_id}/logs"),
            &[
                ("follow", "true"),
                ("stdout", "true"),
                ("stderr", "true"),
                ("timestamps", "true"),
                ("tail", &tail),
            ],
            STREAM_OPEN_TIMEOUT,
        )
        .await?;
    let session_id = Uuid::new_v4().to_string();
    let session = Arc::new(LogSession {
        buffer: StdMutex::new(LogSessionBuffer {
            text: String::new(),
            truncated: false,
            finished: false,
            error: None,
        }),
        notify: Notify::new(),
        cancelled: CancellationToken::new(),
    });
    {
        let mut logs = state.logs.lock().map_err(|_| "Docker 日志状态异常")?;
        if logs.len() >= MAX_LOG_SESSIONS {
            logs.retain(|_, existing| !log_session_idle(existing));
        }
        if logs.len() >= MAX_LOG_SESSIONS {
            return Err("同时打开的日志流过多，请先关闭其他日志窗口".into());
        }
        logs.insert(session_id.clone(), session.clone());
    }
    let task_session = session.clone();
    tokio::spawn(async move {
        let mut body = body;
        let mut decoder = DockerLogDecoder::new(tty);
        loop {
            tokio::select! {
                _ = task_session.cancelled.cancelled() => break,
                frame = body.frame() => {
                    match frame {
                        None => {
                            update_log_session(&task_session, |buffer| {
                                buffer.finished = true;
                                buffer.text.push_str(&decoder.finish());
                            });
                            break;
                        }
                        Some(Ok(frame)) => {
                            if let Some(data) = frame.data_ref() {
                                let text = decoder.push(data);
                                if !text.is_empty() {
                                    update_log_session(&task_session, |buffer| append_log_text(buffer, &text));
                                }
                            }
                        }
                        Some(Err(error)) => {
                            update_log_session(&task_session, |buffer| {
                                buffer.finished = true;
                                buffer.error = Some(format!("日志流中断：{error}"));
                            });
                            break;
                        }
                    }
                }
            }
        }
    });
    Ok(session_id)
}

pub(super) fn drain_log_chunk(session: &LogSession) -> DockerLogChunk {
    match session.buffer.lock() {
        Ok(mut buffer) => DockerLogChunk {
            text: std::mem::take(&mut buffer.text),
            finished: buffer.finished,
            truncated: buffer.truncated,
            error: buffer.error.clone(),
        },
        Err(_) => DockerLogChunk {
            text: String::new(),
            finished: true,
            truncated: false,
            error: Some("Docker 日志状态异常".into()),
        },
    }
}

pub(super) async fn read_log_chunk(session: &LogSession, max_wait: Duration) -> DockerLogChunk {
    let deadline = tokio::time::Instant::now() + max_wait;
    loop {
        let ready = session
            .buffer
            .lock()
            .map(|buffer| !buffer.text.is_empty() || buffer.finished || buffer.error.is_some())
            .unwrap_or(true);
        if ready {
            return drain_log_chunk(session);
        }
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() {
            return drain_log_chunk(session);
        }
        tokio::select! {
            _ = session.notify.notified() => {}
            _ = session.cancelled.cancelled() => {
                let mut chunk = drain_log_chunk(session);
                chunk.finished = true;
                return chunk;
            }
            _ = tokio::time::sleep(remaining) => {}
        }
    }
}

#[tauri::command]
pub async fn read_docker_logs_stream(
    state: State<'_, DockerState>,
    session_id: String,
) -> Result<DockerLogChunk, String> {
    let session = {
        state
            .logs
            .lock()
            .map_err(|_| "Docker 日志状态异常")?
            .get(&session_id)
            .cloned()
    }
    .ok_or("日志流已关闭")?;
    Ok(read_log_chunk(&session, LOG_READ_WAIT).await)
}

#[tauri::command]
pub async fn stop_docker_logs_stream(
    state: State<'_, DockerState>,
    session_id: String,
) -> Result<(), String> {
    let removed = state
        .logs
        .lock()
        .map_err(|_| "Docker 日志状态异常")?
        .remove(&session_id);
    if let Some(session) = removed {
        session.cancelled.cancel();
        session.notify.notify_one();
    }
    Ok(())
}
