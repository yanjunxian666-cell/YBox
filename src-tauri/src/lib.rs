mod appdata;
mod assistant;
mod core;
mod db;
mod docker;
mod network;
mod operations;
mod redis_store;
mod testing;

pub(crate) use core::{desktop, error, models, security, storage};
pub(crate) use db::commands;
pub(crate) use error::AppResult;

use db::SessionManager;
use storage::Storage;
use tauri::Manager;

pub fn run() {
    operations::sessions::handle_askpass();
    sqlx::any::install_default_drivers();
    // Tiberius and oracle-rs build rustls clients with the process default provider.
    // MongoDB uses aws-lc-rs explicitly, so installing ring here keeps both working.
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .on_permission_request(|_, kind| match kind {
            tauri::webview::PermissionKind::Microphone => tauri::webview::PermissionResponse::Allow,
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
            app.manage(network::speed_test::SpeedTests::default());
            app.manage(network::live::Diagnostics::default());
            app.manage(testing::local_benchmark::BenchmarkState::default());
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
            testing::storage::get_testing_data,
            testing::storage::save_testing_section,
            appdata::get_app_data,
            appdata::save_app_section,
            desktop::get_desktop_preferences,
            desktop::save_desktop_preferences,
            testing::http_tools::send_http_request,
            network::live::network_adapters,
            network::live::run_diagnostic,
            network::live::stop_diagnostic,
            network::speed_test::wifi_speed_cancel,
            network::speed_test::wifi_speed_latency,
            network::speed_test::wifi_speed_choose,
            network::check::compare_dns,
            network::live::adapter_details,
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
            network::speed_test::wifi_speed_download,
            network::speed_test::wifi_speed_upload,
            network::check::probe_network_target,
            network::check::cancel_network_probe,
            network::check::open_network_target,
            network::port_tools::list_listening_ports,
            network::port_tools::kill_port_process,
            network::ip_info::lookup_ip_info,
            network::ip_info::open_ip_map,
            testing::local_benchmark::run_local_benchmark,
            testing::local_benchmark::run_target_benchmark,
            testing::local_benchmark::cancel_target_benchmark,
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
            docker::rename_docker_container,
            docker::update_docker_container,
            docker::get_docker_image_history,
            docker::create_docker_container,
            docker::prune_docker_resources,
            docker::inspect_docker_container,
            docker::docker_container_stats,
            docker::start_docker_logs_stream,
            docker::read_docker_logs_stream,
            docker::stop_docker_logs_stream,
            docker::list_docker_images,
            docker::remove_docker_image,
            docker::tag_docker_image,
            docker::untag_docker_image,
            docker::pull_docker_image,
            docker::cancel_docker_pull_image,
            docker::build_docker_image,
            docker::cancel_docker_build_image,
            docker::run_docker_compose,
            docker::list_docker_networks,
            docker::inspect_docker_network,
            docker::create_docker_network,
            docker::remove_docker_network,
            docker::connect_docker_network,
            docker::disconnect_docker_network,
            docker::list_docker_volumes,
            docker::inspect_docker_volume,
            docker::create_docker_volume,
            docker::remove_docker_volume,
            docker::get_docker_overview,
            docker::retry_docker_connection,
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
                db::tunnel::stop_all();
            }
        });
}
