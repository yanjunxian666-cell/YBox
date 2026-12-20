//! Embedded clients share the validated connection builder with external sessions.
use super::{sessions, RemoteMode, SshEndpoint};
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use std::{
    collections::HashMap,
    fs::File,
    io::{Read, Write},
    path::PathBuf,
    sync::{Arc, Mutex, OnceLock},
    thread,
};
use tauri::{ipc::Response, State};
use tokio::sync::{mpsc, Mutex as AsyncMutex};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

type Output = Result<Vec<u8>, String>;
struct Client {
    input: mpsc::Sender<String>,
    output: AsyncMutex<mpsc::Receiver<Output>>,
    master: Arc<Mutex<Option<Box<dyn MasterPty + Send>>>>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
}
impl Drop for Client {
    fn drop(&mut self) {
        if let Ok(killer) = self.killer.get_mut() {
            let _ = killer.kill();
        }
    }
}

#[derive(Default)]
struct Session {
    cancelled: CancellationToken,
    client: OnceLock<Client>,
}
impl Session {
    fn client(&self) -> Result<&Client, String> {
        self.client.get().ok_or_else(|| "终端尚未启动".into())
    }
}
#[derive(Default)]
pub struct Terminals(Mutex<HashMap<Uuid, Arc<Session>>>);
impl Terminals {
    pub(crate) fn close_all(&self) {
        let sessions = self
            .0
            .lock()
            .map(|mut active| std::mem::take(&mut *active))
            .unwrap_or_default();
        for session in sessions.into_values() {
            session.cancelled.cancel();
        }
    }
    fn reserve(&self, id: Uuid) -> Result<Arc<Session>, String> {
        let mut active = self.0.lock().map_err(|_| "终端状态异常")?;
        if active.len() >= 12 {
            return Err("最多同时打开 12 个终端".into());
        }
        if active.contains_key(&id) {
            return Err("此终端已启动".into());
        }
        let session = Arc::new(Session::default());
        active.insert(id, session.clone());
        Ok(session)
    }
    fn get(&self, id: Uuid) -> Result<Arc<Session>, String> {
        self.0
            .lock()
            .map_err(|_| "终端状态异常")?
            .get(&id)
            .cloned()
            .ok_or_else(|| "终端已关闭".into())
    }
    fn close(&self, id: Uuid) {
        let removed = self.0.lock().ok().and_then(|mut active| active.remove(&id));
        if let Some(s) = removed {
            s.cancelled.cancel();
        }
    }
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        cols: cols.clamp(2, 600),
        rows: rows.clamp(1, 250),
        pixel_width: 0,
        pixel_height: 0,
    }
}

fn spawn(
    cmd: tokio::process::Command,
    dimensions: PtySize,
    mut log: Option<File>,
) -> anyhow::Result<Client> {
    let source = cmd.as_std();
    let mut builder = CommandBuilder::new(source.get_program());
    builder.args(source.get_args());
    for (name, value) in source.get_envs() {
        if let Some(v) = value {
            builder.env(name, v)
        } else {
            builder.env_remove(name)
        }
    }
    let pair = native_pty_system().openpty(dimensions)?;
    let mut reader = pair.master.try_clone_reader()?;
    let mut writer = pair.master.take_writer()?;
    let mut child = pair.slave.spawn_command(builder)?;
    drop(pair.slave);
    let killer = Mutex::new(child.clone_killer());
    let master = Arc::new(Mutex::new(Some(pair.master)));
    let holder = master.clone();
    // Close the pseudoconsole on process exit so the output pipe reaches EOF on Windows.
    thread::spawn(move || {
        let _ = child.wait();
        let console = holder.lock().ok().and_then(|mut slot| slot.take());
        drop(console);
    });
    let (input, mut keys) = mpsc::channel::<String>(32);
    thread::spawn(move || {
        while let Some(text) = keys.blocking_recv() {
            if writer
                .write_all(text.as_bytes())
                .and_then(|_| writer.flush())
                .is_err()
            {
                break;
            }
        }
    });
    // Bounded queues keep a slow or hidden webview from accumulating unbounded output.
    let (tx, output) = mpsc::channel(16);
    thread::spawn(move || {
        let mut buf = [0; 16384];
        loop {
            let len = match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => n,
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(e)
                    if e.kind() == std::io::ErrorKind::BrokenPipe
                        || cfg!(unix) && e.raw_os_error() == Some(5) =>
                {
                    break
                }
                Err(e) => {
                    let _ = tx.blocking_send(Err(format!("终端读取失败：{e}")));
                    break;
                }
            };
            if let Some(file) = log.as_mut() {
                if let Err(err) = file.write_all(&buf[..len]) {
                    let _ = tx
                        .blocking_send(Ok(format!("\r\n[YBox] 录制中止：{err}\r\n").into_bytes()));
                    log = None;
                }
            }
            if tx.blocking_send(Ok(buf[..len].to_vec())).is_err() {
                break;
            }
        }
    });
    Ok(Client {
        input,
        output: AsyncMutex::new(output),
        master,
        killer,
    })
}

fn log_directory() -> Result<PathBuf, String> {
    let path = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .ok_or("无法定位本地应用目录")?
        .join("YBox")
        .join("logs");
    std::fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    Ok(path)
}
#[tauri::command]
pub async fn terminal_logs() -> Result<(), String> {
    std::process::Command::new("explorer.exe")
        .arg(log_directory()?)
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

pub(crate) async fn open_command(
    state: &Terminals,
    id: Uuid,
    command: tokio::process::Command,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let session = state.reserve(id)?;
    let client = tokio::task::spawn_blocking(move || spawn(command, size(cols, rows), None))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| format!("启动内置终端失败：{error}"))?;
    if session.client.set(client).is_err() {
        state.close(id);
        return Err("终端已启动".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn terminal_open(
    state: State<'_, Terminals>,
    id: Uuid,
    endpoint: SshEndpoint,
    mode: RemoteMode,
    cols: u16,
    rows: u16,
    record: bool,
) -> Result<(), String> {
    if endpoint.options.protocol == "rdp" {
        return Err("请使用系统远程桌面".into());
    }
    let session = state.reserve(id)?;
    let start = async {
        let cmd = sessions::client(&endpoint, mode, None).await?;
        let log = if record {
            let name = format!(
                "terminal-{}-{id}.log",
                chrono::Local::now().format("%Y%m%d-%H%M%S")
            );
            Some(
                File::create_new(log_directory()?.join(name))
                    .map_err(|e| format!("创建录制文件失败：{e}"))?,
            )
        } else {
            None
        };
        let client = tokio::task::spawn_blocking(move || spawn(cmd, size(cols, rows), log))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| format!("启动内置终端失败：{e}"))?;
        session
            .client
            .set(client)
            .map_err(|_| "终端已启动".to_string())
    };
    let result = tokio::select! {
        _=session.cancelled.cancelled()=>return Err("已取消连接".into()),
        result=start=>result
    };
    if result.is_err() {
        state.close(id)
    }
    result
}

#[tauri::command]
pub async fn terminal_read(state: State<'_, Terminals>, id: Uuid) -> Result<Response, String> {
    let session = state.get(id)?;
    let mut queue = session.client()?.output.lock().await;
    let mut data = tokio::select! {
        _=session.cancelled.cancelled()=>Vec::new(),
        chunk=queue.recv()=>chunk.transpose()?.unwrap_or_default()
    };
    while data.len() < 65536 {
        match queue.try_recv() {
            Ok(chunk) => data.extend(chunk?),
            Err(_) => break,
        }
    }
    Ok(Response::new(data))
}
#[tauri::command]
pub async fn terminal_input(
    state: State<'_, Terminals>,
    id: Uuid,
    text: String,
) -> Result<(), String> {
    if text.len() > 262144 {
        return Err("单次输入过大".into());
    }
    let session = state.get(id)?;
    let client = session.client()?;
    tokio::select! {
        _=session.cancelled.cancelled()=>Ok(()),
        result=client.input.send(text)=>result.map_err(|_|"终端输入已关闭".into())
    }
}
#[tauri::command]
pub async fn terminal_resize(
    state: State<'_, Terminals>,
    id: Uuid,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let master = state.get(id)?.client()?.master.clone();
    tokio::task::spawn_blocking(move || {
        let guard = master.lock().map_err(|_| "终端状态异常")?;
        if let Some(master) = guard.as_ref() {
            master.resize(size(cols, rows)).map_err(|e| e.to_string())?;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn terminal_close(state: State<'_, Terminals>, id: Uuid) -> Result<(), String> {
    state.close(id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn duplicate_ids_and_cancellation() {
        let manager = Terminals::default();
        let id = Uuid::new_v4();
        let first = manager.reserve(id).unwrap();
        assert!(manager.reserve(id).is_err());
        manager.close(id);
        assert!(first.cancelled.is_cancelled());
        assert!(manager.get(id).is_err());
        let second = manager.reserve(id).unwrap();
        manager.close_all();
        assert!(second.cancelled.is_cancelled());
        assert!(manager.get(id).is_err());
    }
    #[cfg(windows)]
    #[tokio::test]
    async fn closing_session_stops_a_waiting_process() {
        let mut cmd = tokio::process::Command::new("powershell.exe");
        cmd.args(["-NoProfile", "-Command", "Start-Sleep -Seconds 90"]);
        let client = spawn(cmd, size(80, 24), None).unwrap();
        let master = client.master.clone();
        let manager = Terminals::default();
        let id = Uuid::new_v4();
        let session = manager.reserve(id).unwrap();
        assert!(session.client.set(client).is_ok());
        drop(session);
        manager.close(id);
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            while master.lock().unwrap().is_some() {
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("child process did not exit");
    }
    #[cfg(windows)]
    #[tokio::test]
    async fn windows_pty_input_output_resize_and_recording() {
        let mut cmd = tokio::process::Command::new("powershell.exe");
        cmd.args([
            "-NoLogo",
            "-NoProfile",
            "-Command",
            "[Console]::WriteLine('READY'); $text=[Console]::ReadLine(); [Console]::WriteLine('RESULT:' + $text)",
        ]);
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.log");
        let client = spawn(cmd, size(80, 24), Some(File::create_new(&path).unwrap())).unwrap();
        client
            .master
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .resize(size(90, 26))
            .unwrap();
        let mut sent = false;
        let mut buf = Vec::new();
        tokio::time::timeout(std::time::Duration::from_secs(10), async {
            let mut queue = client.output.lock().await;
            while let Some(chunk) = queue.recv().await {
                // ConPTY requests the initial cursor position. xterm.js normally replies.
                let data = chunk.unwrap();
                if data.windows(4).any(|w| w == b"\x1b[6n") {
                    client.input.send("\x1b[1;1R".into()).await.unwrap();
                }
                buf.extend(data);
                if !sent && String::from_utf8_lossy(&buf).contains("READY") {
                    sent = true;
                    client.input.send("hello\r".into()).await.unwrap();
                }
            }
        })
        .await
        .unwrap_or_else(|_| panic!("Timed out: {:?}", String::from_utf8_lossy(&buf)));
        assert!(
            String::from_utf8_lossy(&buf).contains("RESULT:hello"),
            "{:?}",
            String::from_utf8_lossy(&buf)
        );
        assert_eq!(std::fs::read(path).unwrap(), buf);
    }
}
