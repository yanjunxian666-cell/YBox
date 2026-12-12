mod commands;
mod db;
mod error;
mod models;
pub(crate) use error::AppResult;
mod security;
mod storage;

use db::SessionManager;
use storage::Storage;
use tauri::Manager;

pub fn run() {
    sqlx::any::install_default_drivers();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let directory = app
                .path()
                .app_data_dir()
                .expect("app data directory is available");
            let storage = Storage::open(directory.join("ybox.db")).expect("local storage opens");
            app.manage(storage);
            app.manage(tokio::sync::Mutex::new(SessionManager::default()));
            Ok(())
        })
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
        ])
        .build(tauri::generate_context!())
        .expect("YBox starts")
        .run(|_app_handle, _event| {});
}
