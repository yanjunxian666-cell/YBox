use crate::{error::AppError, storage::Storage, AppResult};
use serde::{Deserialize, Serialize};
use std::{
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, State, WindowEvent,
};

const SETTINGS_KEY: &str = "desktop_preferences";
const TRAY_ID: &str = "ybox-tray";

#[derive(Default)]
pub(crate) struct DesktopState {
    minimize_to_tray: AtomicBool,
    settings_lock: tokio::sync::Mutex<()>,
}

#[derive(Clone, Copy, Default, Deserialize, Serialize)]
pub(crate) struct DesktopPreferences {
    tray_enabled: bool,
    minimize_to_tray: bool,
    launch_at_login: bool,
}

#[derive(Serialize)]
pub(crate) struct DesktopDetails {
    preferences: DesktopPreferences,
    autostart_available: bool,
    version: &'static str,
}

fn load_preferences(storage: &Storage) -> AppResult<DesktopPreferences> {
    storage.get_setting(SETTINGS_KEY)?.map_or_else(
        || Ok(DesktopPreferences::default()),
        |value| serde_json::from_value(value).map_err(Into::into),
    )
}

fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn apply_tray(app: &AppHandle, enabled: bool) -> tauri::Result<()> {
    if !enabled {
        if let Some(tray) = app.remove_tray_by_id(TRAY_ID) {
            tray.set_visible(false)?;
        }
        return Ok(());
    }
    if app.tray_by_id(TRAY_ID).is_some() {
        return Ok(());
    }

    let open = MenuItem::with_id(app, "ybox-open", "打开 YBox", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "ybox-quit", "退出 YBox", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;
    let mut tray = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("YBox")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "ybox-open" => show_main(app),
            "ybox-quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app).map(|_| ())
}

pub(crate) fn restore_tray(app: &AppHandle) -> AppResult<()> {
    let preferences = load_preferences(&app.state::<Storage>())?;
    apply_tray(app, preferences.tray_enabled)
        .map_err(|error| AppError::Message(error.to_string()))?;
    app.state::<DesktopState>().minimize_to_tray.store(
        preferences.tray_enabled && preferences.minimize_to_tray,
        Ordering::Release,
    );
    Ok(())
}

pub(crate) fn handle_window_event(window: &tauri::Window, event: &WindowEvent) {
    if let WindowEvent::CloseRequested { api, .. } = event {
        if window.label() == "main"
            && window
                .state::<DesktopState>()
                .minimize_to_tray
                .load(Ordering::Acquire)
            && window.hide().is_ok()
        {
            api.prevent_close();
        }
    }
}

#[cfg(target_os = "windows")]
fn set_startup(enabled: bool) -> AppResult<()> {
    use std::{os::windows::process::CommandExt, process::Command};
    const RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
    let mut command = Command::new("reg.exe");
    command.creation_flags(0x08000000);
    if enabled {
        let path = std::env::current_exe()?;
        let value = format!("\"{}\"", path.display());
        command.args([
            "add", RUN_KEY, "/v", "YBox", "/t", "REG_SZ", "/d", &value, "/f",
        ]);
    } else {
        let status = Command::new("reg.exe")
            .creation_flags(0x08000000)
            .args(["query", RUN_KEY, "/v", "YBox"])
            .output()?;
        if !status.status.success() {
            return Ok(());
        }
        command.args(["delete", RUN_KEY, "/v", "YBox", "/f"]);
    }
    if !command.output()?.status.success() {
        return Err(AppError::Message("无法更新 Windows 登录启动设置。".into()));
    }
    Ok(())
}

#[cfg(not(target_os = "windows"))]
fn set_startup(_enabled: bool) -> AppResult<()> {
    Err(AppError::Message("当前平台尚未提供登录启动选项。".into()))
}

#[tauri::command]
pub(crate) fn get_desktop_preferences(storage: State<'_, Storage>) -> AppResult<DesktopDetails> {
    Ok(DesktopDetails {
        preferences: load_preferences(&storage)?,
        autostart_available: cfg!(target_os = "windows"),
        version: env!("CARGO_PKG_VERSION"),
    })
}

#[tauri::command]
pub(crate) async fn save_desktop_preferences(
    app: AppHandle,
    storage: State<'_, Storage>,
    desktop: State<'_, DesktopState>,
    preferences: DesktopPreferences,
) -> AppResult<DesktopPreferences> {
    let _lock = desktop.settings_lock.lock().await;
    let previous = load_preferences(&storage)?;
    let preferences = DesktopPreferences {
        minimize_to_tray: preferences.tray_enabled && preferences.minimize_to_tray,
        ..preferences
    };

    apply_tray(&app, preferences.tray_enabled)
        .map_err(|error| AppError::Message(error.to_string()))?;
    if previous.launch_at_login != preferences.launch_at_login {
        if let Err(error) = set_startup(preferences.launch_at_login) {
            let _ = apply_tray(&app, previous.tray_enabled);
            return Err(error);
        }
    }
    if let Err(error) = storage.set_setting(SETTINGS_KEY, &serde_json::to_value(preferences)?) {
        let _ = apply_tray(&app, previous.tray_enabled);
        if previous.launch_at_login != preferences.launch_at_login {
            let _ = set_startup(previous.launch_at_login);
        }
        return Err(error);
    }
    desktop
        .minimize_to_tray
        .store(preferences.minimize_to_tray, Ordering::Release);
    Ok(preferences)
}

#[derive(Serialize)]
pub(crate) struct LocalService {
    id: &'static str,
    version: Option<String>,
    message: Option<String>,
}

async fn probe_tool(id: &'static str, executable: &str, arguments: &[&str]) -> LocalService {
    let mut command = tokio::process::Command::new(executable);
    command
        .args(arguments)
        .kill_on_drop(true)
        .stdin(std::process::Stdio::null());
    #[cfg(target_os = "windows")]
    command.creation_flags(0x08000000);
    let result = tokio::time::timeout(Duration::from_secs(4), command.output()).await;
    let (version, message) = match result {
        Ok(Ok(output)) if output.status.success() => {
            let lines = if output.stdout.is_empty() {
                &output.stderr
            } else {
                &output.stdout
            };
            let detail = String::from_utf8_lossy(lines);
            (
                detail
                    .lines()
                    .next()
                    .map(|line| line.trim().chars().take(240).collect()),
                None,
            )
        }
        Ok(Ok(_)) => (None, Some("命令执行失败".into())),
        Ok(Err(error)) if error.kind() == std::io::ErrorKind::NotFound => {
            (None, Some("未找到命令行工具".into()))
        }
        Ok(Err(error)) => (None, Some(error.to_string())),
        Err(_) => (None, Some("检测超时".into())),
    };
    LocalService {
        id,
        version,
        message,
    }
}

#[tauri::command]
pub(crate) async fn inspect_local_services() -> Vec<LocalService> {
    let (docker, ssh, mysql, postgres, sqlite) = tokio::join!(
        probe_tool("docker", "docker", &["--version"]),
        probe_tool("ssh", "ssh", &["-V"]),
        probe_tool("mysql", "mysql", &["--version"]),
        probe_tool("postgres", "psql", &["--version"]),
        probe_tool("sqlite", "sqlite3", &["--version"]),
    );
    vec![docker, ssh, mysql, postgres, sqlite]
}
