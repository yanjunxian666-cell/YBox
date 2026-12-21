mod assistant;
mod commands;
mod db;
mod desktop;
mod docker;
mod error;
mod http_tools;
mod ip_info;
mod local_benchmark;
mod models;
mod network_check;
mod network_live;
mod operations;
mod port_tools;
mod redis_store;
pub(crate) use error::AppResult;
mod security;
mod speed_route;
mod speed_test;
mod storage;
mod testing_storage;

use db::SessionManager;
use storage::Storage;
use tauri::Manager;

pub fn run() {
    operations::sessions::handle_askpass();
    sqlx::any::install_default_drivers();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .on_permission_request(|_, kind| match kind {
            tauri::webview::PermissionKind::Microphone => {
                tauri::webview::PermissionResponse::Allow
            }
            _ => tauri::webview::PermissionResponse::Default,
        })
        .setup(|app| {
            let directory = app
                .path()
                .app_data_dir()
                .expect("app data directory is available");
            let storage = Storage::open(directory.join("ybox.db")).expect("local storage opens");
            app.manage(storage);
            app.manage(tokio::sync::Mutex::new(SessionManager::default()));
            app.manage(desktop::DesktopState::default());
            app.manage(operations::TunnelManager::default());
            app.manage(operations::terminal::Terminals::default());
            app.manage(docker::DockerState::default());
            app.manage(assistant::ChatRequests::default());
            app.manage(speed_test::SpeedTests::default());
            app.manage(network_live::Diagnostics::default());
            app.manage(local_benchmark::BenchmarkState::default());
            app.manage(redis_store::RedisState::default());
            if let Err(error) = desktop::restore_tray(app.handle()) {
                eprintln!("Could not restore the YBox tray icon: {error}");
            }
            Ok(())
        })
        .on_page_load(|webview, payload| {
            if webview.label() == "main"
                && matches!(payload.event(), tauri::webview::PageLoadEvent::Started)
            {
                if let Some(terminals) = webview.try_state::<operations::terminal::Terminals>() {
                    terminals.close_all();
                }
            }
        })
        .on_window_event(desktop::handle_window_event)
        .invoke_handler(tauri::generate_handler![
            commands::list_connections,
            commands::save_connection,
            commands::delete_connection,
            commands::test_connection,
            commands::connect_connection,
            commands::disconnect_connection,
            commands::list_sessions,
            commands::list_databases,
            commands::list_schemas,
            commands::list_tables,
            commands::get_table_metadata,
            commands::get_er_model,
            commands::get_overview,
            commands::get_object_counts,
            commands::get_table_data,
            commands::insert_row,
            commands::update_row,
            commands::delete_rows,
            commands::execute_sql,
            commands::cancel_query,
            commands::select_database,
            commands::disconnect_database,
            commands::create_database,
            commands::create_table,
            commands::add_column,
            commands::create_index,
            commands::drop_object,
            commands::export_data,
            commands::list_sql_history,
            commands::add_sql_history,
            commands::toggle_sql_favorite,
            commands::delete_sql_history,
            commands::list_recent_tables,
            commands::add_recent_table,
            commands::get_workspace,
            commands::save_workspace,
            commands::list_er_layouts,
            commands::save_er_layout,
            commands::delete_er_layout,
            commands::get_setting,
            commands::set_setting,
            testing_storage::get_testing_data,
            testing_storage::save_testing_section,
            desktop::get_desktop_preferences,
            desktop::save_desktop_preferences,
            http_tools::send_http_request,
            network_live::network_adapters,
            network_live::run_diagnostic,
            network_live::stop_diagnostic,
            speed_test::wifi_speed_cancel,
            speed_test::wifi_speed_latency,
            speed_test::wifi_speed_choose,
            network_check::compare_dns,
            network_live::adapter_details,
            redis_store::redis_status,
            redis_store::redis_open,
            redis_store::redis_remove,
            redis_store::redis_disconnect,
            redis_store::redis_select,
            redis_store::redis_command,
            redis_store::redis_create,
            redis_store::redis_replace,
            redis_store::redis_member,
            redis_store::redis_agent_read,
            speed_test::wifi_speed_download,
            speed_test::wifi_speed_upload,
            network_check::probe_network_target,
            network_check::cancel_network_probe,
            network_check::open_network_target,
            port_tools::list_listening_ports,
            port_tools::kill_port_process,
            ip_info::lookup_ip_info,
            ip_info::open_ip_map,
            local_benchmark::run_local_benchmark,
            local_benchmark::run_target_benchmark,
            local_benchmark::cancel_target_benchmark,
            assistant::get_ai_config,
            assistant::list_ai_models,
            assistant::save_ai_config,
            assistant::test_ai_connection,
            assistant::send_ai_chat,
            assistant::cancel_ai_chat,
            assistant::transcribe_ai_audio,
            operations::agent_diagnostic,
            operations::terminal::terminal_open,
            operations::terminal::terminal_read,
            operations::terminal::terminal_input,
            operations::terminal::terminal_resize,
            operations::terminal::terminal_close,
            operations::terminal::terminal_logs,
            operations::sessions::prepare_server,
            operations::sessions::forget_server_secret,
            operations::open_remote_session,
            operations::upload_site_file,
            docker::get_docker_preferences,
            docker::save_docker_preferences,
            docker::list_docker_containers,
            docker::read_docker_logs,
            docker::docker_container_action,
            docker::inspect_docker_container,
            docker::docker_container_stats,
            docker::start_docker_logs_stream,
            docker::read_docker_logs_stream,
            docker::stop_docker_logs_stream,
            docker::list_docker_images,
            docker::remove_docker_image,
            docker::pull_docker_image,
            docker::cancel_docker_pull_image,
            docker::build_docker_image,
            docker::cancel_docker_build_image,
            docker::list_docker_networks,
            docker::create_docker_network,
            docker::remove_docker_network,
            docker::list_docker_volumes,
            docker::create_docker_volume,
            docker::remove_docker_volume,
            docker::get_docker_overview,
            docker::get_docker_disk_usage,
            docker::list_wsl_distros,
            docker::get_wsl_docker_status,
            docker::control_wsl_docker,
            docker::start_docker_events,
            docker::stop_docker_events,
            docker::docker_terminal_open,
            operations::check_website,
            operations::inspect_certificate,
            operations::start_ssh_tunnel,
            operations::list_ssh_tunnels,
            operations::stop_ssh_tunnel,
        ])
        .build(tauri::generate_context!())
        .expect("YBox starts")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                app.state::<operations::terminal::Terminals>().close_all();
            }
        });
}
