use crate::db::{self, SessionManager};
use crate::error::{AppError, AppResult};
use crate::models::*;
use crate::security;
use crate::storage::Storage;
use serde_json::Value;
use std::time::Instant;
use tauri::State;

fn validate_connection_input(input: &ConnectionInput) -> AppResult<()> {
    if input.name.trim().is_empty() {
        return Err(AppError::validation("Connection name is required"));
    }
    match input.database_type {
        DatabaseType::Sqlite => {
            if input.database.trim().is_empty() {
                return Err(AppError::validation("SQLite file path is required"));
            }
        }
        DatabaseType::Mysql => {
            if input
                .host
                .as_deref()
                .is_none_or(|host| host.trim().is_empty())
            {
                return Err(AppError::validation("Host is required"));
            }
            if input
                .username
                .as_deref()
                .is_none_or(|user| user.trim().is_empty())
            {
                return Err(AppError::validation("Username is required"));
            }
        }
        DatabaseType::Postgres => {
            if input
                .host
                .as_deref()
                .is_none_or(|host| host.trim().is_empty())
            {
                return Err(AppError::validation("Host is required"));
            }
            if input
                .username
                .as_deref()
                .is_none_or(|user| user.trim().is_empty())
            {
                return Err(AppError::validation("Username is required"));
            }
        }
    }
    Ok(())
}

fn stored_from_input(input: ConnectionInput, id: String) -> StoredConnection {
    let now = chrono::Utc::now().to_rfc3339();
    let port = input.port.or_else(|| match input.database_type {
        DatabaseType::Mysql => Some(3306),
        DatabaseType::Postgres => Some(5432),
        DatabaseType::Sqlite => None,
    });
    StoredConnection {
        id,
        name: input.name,
        group_name: input.group_name,
        database_type: input.database_type,
        host: input.host,
        port,
        database: input.database,
        username: input.username,
        ssl_mode: input.ssl_mode,
        connect_timeout_secs: input.connect_timeout_secs,
        readonly: input.readonly.unwrap_or(false),
        created_at: now.clone(),
        updated_at: now,
    }
}

async fn connection_password(
    storage: &Storage,
    stored: &StoredConnection,
) -> AppResult<Option<String>> {
    if stored.database_type == DatabaseType::Sqlite {
        return Ok(None);
    }
    security::get_password(&stored.id)
}

#[tauri::command]
pub async fn list_connections(storage: State<'_, Storage>) -> AppResult<Vec<SavedConnection>> {
    Ok(storage
        .list_connections()?
        .into_iter()
        .map(|stored| {
            let has_password = security::credential_present(&stored);
            SavedConnection::from_stored(stored, has_password)
        })
        .collect())
}

#[tauri::command]
pub async fn save_connection(
    storage: State<'_, Storage>,
    input: ConnectionInput,
) -> AppResult<SavedConnection> {
    validate_connection_input(&input)?;
    let id = input
        .id
        .clone()
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let now = chrono::Utc::now().to_rfc3339();
    storage.save_connection(&input, &id, &now)?;
    if input.clear_password == Some(true) {
        security::delete_password(&id)?;
    }
    if let Some(password) = input
        .password
        .as_deref()
        .filter(|password| !password.is_empty())
    {
        security::save_password(&id, password)?;
    }
    let stored = storage
        .get_connection(&id)?
        .ok_or_else(|| AppError::validation("Saved connection could not be loaded"))?;
    let has_password = security::credential_present(&stored);
    Ok(SavedConnection::from_stored(stored, has_password))
}

#[tauri::command]
pub async fn delete_connection(
    storage: State<'_, Storage>,
    sessions: State<'_, tokio::sync::Mutex<SessionManager>>,
    connection_id: String,
) -> AppResult<()> {
    if !storage.get_connection(&connection_id)?.is_some() {
        return Err(AppError::validation("Connection was not found"));
    }
    security::delete_password(&connection_id)?;
    sessions.lock().await.remove(&connection_id);
    storage.delete_connection(&connection_id)?;
    Ok(())
}

#[tauri::command]
pub async fn test_connection(
    storage: State<'_, Storage>,
    input: ConnectionInput,
) -> AppResult<ConnectionTestResult> {
    validate_connection_input(&input)?;
    let started = Instant::now();
    let mut password = input.password.clone();
    if let Some(id) = input.id.as_deref() {
        if let Some(existing) = storage.get_connection(id)? {
            if password.as_deref().is_none_or(|value| value.is_empty()) {
                password = security::get_password(id)?;
            }
        }
    }
    let stored = stored_from_input(input, "test".into());
    let pool = db::build_pool(&stored, password.as_deref(), false).await;
    match pool {
        Ok(pool) => {
            let result = db::database_version(&pool, stored.database_type).await;
            pool.close().await;
            match result {
                Ok(version) => Ok(ConnectionTestResult {
                    success: true,
                    message: "Connection successful".into(),
                    version: Some(version),
                    latency_ms: Some(started.elapsed().as_millis()),
                }),
                Err(error) => Ok(ConnectionTestResult {
                    success: false,
                    message: error.to_string(),
                    version: None,
                    latency_ms: Some(started.elapsed().as_millis()),
                }),
            }
        }
        Err(error) => Ok(ConnectionTestResult {
            success: false,
            message: error.to_string(),
            version: None,
            latency_ms: Some(started.elapsed().as_millis()),
        }),
    }
}

#[tauri::command]
pub async fn connect_connection(
    storage: State<'_, Storage>,
    sessions: State<'_, tokio::sync::Mutex<SessionManager>>,
    connection_id: String,
) -> AppResult<SessionInfo> {
    let stored = storage
        .get_connection(&connection_id)?
        .ok_or_else(|| AppError::validation("Connection was not found"))?;
    let secret = connection_password(&storage, &stored).await?;
    let pool = db::build_pool(&stored, secret.as_deref(), stored.readonly).await?;
    let mut sessions = sessions.lock().await;
    if let Some(old) = sessions.sessions.get(&connection_id) {
        old.pool.close().await;
    }
    sessions.insert(db::ActiveSession {
        pool,
        stored: stored.clone(),
        active_database: stored.database.clone(),
        connected_at: chrono::Utc::now(),
    });
    Ok(SessionInfo {
        connection_id: stored.id,
        database: stored.database.clone(),
        active_database: stored.database,
        database_type: stored.database_type,
        connected_at: chrono::Utc::now(),
    })
}

#[tauri::command]
pub async fn disconnect_connection(
    sessions: State<'_, tokio::sync::Mutex<SessionManager>>,
    connection_id: String,
) -> AppResult<()> {
    if let Some(session) = sessions.lock().await.sessions.get(&connection_id).cloned() {
        session.pool.close().await;
    }
    sessions.lock().await.remove(&connection_id);
    Ok(())
}

#[tauri::command]
pub async fn list_sessions(
    sessions: State<'_, tokio::sync::Mutex<SessionManager>>,
) -> AppResult<Vec<SessionInfo>> {
    Ok(sessions.lock().await.list())
}

#[tauri::command]
pub async fn list_databases(
    storage: State<'_, Storage>,
    sessions: State<'_, tokio::sync::Mutex<SessionManager>>,
    connection_id: String,
) -> AppResult<Vec<DatabaseInfo>> {
    let stored = storage
        .get_connection(&connection_id)?
        .ok_or_else(|| AppError::validation("Connection was not found"))?;
    let session = sessions.lock().await.get(&connection_id)?.clone();
    let _ = stored;
    db::list_databases(
        &session.pool,
        session.stored.database_type,
        if session.stored.database_type == DatabaseType::Sqlite {
            &session.stored.database
        } else {
            &session.active_database
        },
    )
    .await
}

#[tauri::command]
pub async fn select_database(
    storage: State<'_, Storage>,
    sessions: State<'_, tokio::sync::Mutex<SessionManager>>,
    connection_id: String,
    database: String,
) -> AppResult<SessionInfo> {
    if database.trim().is_empty() {
        return Err(AppError::validation("Database name is required"));
    }
    if database == "main" {
        let sessions = sessions.lock().await;
        let session = sessions
            .get(&connection_id)
            .map_err(|_| AppError::validation("Connection is not connected"))?;
        if session.stored.database_type == DatabaseType::Sqlite {
            return Ok(SessionInfo {
                connection_id: session.stored.id.clone(),
                database: session.active_database.clone(),
                active_database: session.active_database.clone(),
                database_type: session.stored.database_type,
                connected_at: session.connected_at,
            });
        }
    }
    let existing = {
        let sessions = sessions.lock().await;
        sessions
            .get(&connection_id)
            .cloned()
            .map_err(|_| AppError::validation("Connection is not connected"))?
    };
    if existing.stored.database_type == DatabaseType::Sqlite && database != "main" {
        return Err(AppError::validation("SQLite 当前仅支持 main 数据库。"));
    }
    let secret = connection_password(&storage, &existing.stored).await?;
    let mut target = existing.stored.clone();
    target.database = database.clone();
    let pool = db::build_pool(&target, secret.as_deref(), target.readonly).await?;
    let mut sessions = sessions.lock().await;
    let session = sessions
        .sessions
        .get_mut(&connection_id)
        .ok_or_else(|| AppError::validation("Connection is not connected"))?;
    let old_pool = std::mem::replace(&mut session.pool, pool);
    session.active_database = database.clone();
    old_pool.close().await;
    Ok(SessionInfo {
        connection_id: session.stored.id.clone(),
        database: session.active_database.clone(),
        active_database: session.active_database.clone(),
        database_type: session.stored.database_type,
        connected_at: session.connected_at,
    })
}

#[tauri::command]
pub async fn list_schemas(
    storage: State<'_, Storage>,
    sessions: State<'_, tokio::sync::Mutex<SessionManager>>,
    connection_id: String,
) -> AppResult<Vec<SchemaInfo>> {
    let _ = storage;
    let session = sessions.lock().await.get(&connection_id)?.clone();
    db::list_schemas(
        &session.pool,
        session.stored.database_type,
        &session.active_database,
    )
    .await
}

#[tauri::command]
pub async fn list_tables(
    storage: State<'_, Storage>,
    sessions: State<'_, tokio::sync::Mutex<SessionManager>>,
    connection_id: String,
    database: String,
    schema: Option<String>,
) -> AppResult<Vec<TableSummary>> {
    let _ = storage;
    let session = sessions.lock().await.get(&connection_id)?.clone();
    db::list_tables(
        &session.pool,
        session.stored.database_type,
        &database,
        schema.as_deref(),
    )
    .await
}

#[tauri::command]
pub async fn get_table_metadata(
    storage: State<'_, Storage>,
    sessions: State<'_, tokio::sync::Mutex<SessionManager>>,
    connection_id: String,
    database: String,
    schema: Option<String>,
    table: String,
) -> AppResult<TableMetadata> {
    let _ = storage;
    let session = sessions.lock().await.get(&connection_id)?.clone();
    db::get_table_metadata(
        &session.pool,
        session.stored.database_type,
        &database,
        schema.as_deref(),
        &table,
    )
    .await
}

#[tauri::command]
pub async fn get_er_model(
    storage: State<'_, Storage>,
    sessions: State<'_, tokio::sync::Mutex<SessionManager>>,
    connection_id: String,
    database: String,
    schema: Option<String>,
) -> AppResult<ErModel> {
    let _ = storage;
    let session = sessions.lock().await.get(&connection_id)?.clone();
    db::get_er_model(
        &session.pool,
        session.stored.database_type,
        &database,
        schema.as_deref(),
    )
    .await
}

#[tauri::command]
pub async fn get_overview(
    storage: State<'_, Storage>,
    sessions: State<'_, tokio::sync::Mutex<SessionManager>>,
    connection_id: String,
    database: String,
    schema: Option<String>,
) -> AppResult<DatabaseOverview> {
    let _ = storage;
    let session = sessions.lock().await.get(&connection_id)?.clone();
    db::get_overview(
        &session.pool,
        session.stored.database_type,
        &database,
        schema.as_deref(),
    )
    .await
}

#[tauri::command]
pub async fn get_object_counts(
    sessions: State<'_, tokio::sync::Mutex<SessionManager>>,
    connection_id: String,
    database: String,
    schema: Option<String>,
) -> AppResult<DatabaseObjectCounts> {
    let session = sessions.lock().await.get(&connection_id)?.clone();
    db::get_object_counts(
        &session.pool,
        session.stored.database_type,
        &database,
        schema.as_deref(),
    )
    .await
}

#[tauri::command]
pub async fn get_table_data(
    storage: State<'_, Storage>,
    sessions: State<'_, tokio::sync::Mutex<SessionManager>>,
    request: TableDataRequest,
) -> AppResult<TableDataResult> {
    let _ = storage;
    let session = sessions.lock().await.get(&request.connection_id)?.clone();
    db::get_table_data(
        &session.pool,
        session.stored.database_type,
        &request,
        session.stored.readonly,
    )
    .await
}

#[tauri::command]
pub async fn insert_row(
    storage: State<'_, Storage>,
    sessions: State<'_, tokio::sync::Mutex<SessionManager>>,
    request: RowMutationRequest,
) -> AppResult<u64> {
    let _ = storage;
    let session = sessions.lock().await.get(&request.connection_id)?.clone();
    db::insert_row(
        &session.pool,
        session.stored.database_type,
        &request,
        session.stored.readonly,
    )
    .await
}

#[tauri::command]
pub async fn update_row(
    storage: State<'_, Storage>,
    sessions: State<'_, tokio::sync::Mutex<SessionManager>>,
    request: UpdateRowRequest,
) -> AppResult<u64> {
    let _ = storage;
    let session = sessions.lock().await.get(&request.connection_id)?.clone();
    db::update_row(
        &session.pool,
        session.stored.database_type,
        &request,
        session.stored.readonly,
    )
    .await
}

#[tauri::command]
pub async fn delete_rows(
    storage: State<'_, Storage>,
    sessions: State<'_, tokio::sync::Mutex<SessionManager>>,
    request: DeleteRowsRequest,
) -> AppResult<u64> {
    let _ = storage;
    let session = sessions.lock().await.get(&request.connection_id)?.clone();
    db::delete_rows(
        &session.pool,
        session.stored.database_type,
        &request,
        session.stored.readonly,
    )
    .await
}

#[tauri::command]
pub async fn execute_sql(
    storage: State<'_, Storage>,
    sessions: State<'_, tokio::sync::Mutex<SessionManager>>,
    request: SqlRequest,
) -> AppResult<SqlResult> {
    let session = sessions.lock().await.get(&request.connection_id)?.clone();
    let cancellation = request.query_id.as_ref().map(|_| tokio_util::sync::CancellationToken::new());
    if let (Some(query_id), Some(token)) = (request.query_id.as_ref(), cancellation.as_ref()) {
        sessions.lock().await.register_query(query_id.clone(), token.clone());
    }
    let result = db::execute_sql_cancellable(
        &session.pool,
        session.stored.database_type,
        &request,
        session.stored.readonly,
        cancellation,
    )
    .await;
    if let Some(query_id) = request.query_id.as_deref() {
        sessions.lock().await.remove_query(query_id);
    }
    let now = chrono::Utc::now().to_rfc3339();
    let entry = SqlHistoryEntry {
        id: uuid::Uuid::new_v4().to_string(),
        connection_id: request.connection_id,
        connection_name: Some(session.stored.name.clone()),
        database: request.database.clone(),
        sql: request.sql.clone(),
        status: if result.is_ok() { "success" } else { "error" }.into(),
        duration_ms: result
            .as_ref()
            .map(|value| value.duration_ms as i64)
            .unwrap_or_default(),
        error: result.as_ref().err().map(ToString::to_string),
        favorite: false,
        executed_at: now,
    };
    let _ = storage.add_sql_history(&entry);
    result
}

#[tauri::command]
pub async fn cancel_query(
    sessions: State<'_, tokio::sync::Mutex<SessionManager>>,
    query_id: String,
) -> AppResult<bool> {
    Ok(sessions.lock().await.cancel_query(&query_id))
}

#[tauri::command]
pub async fn create_table(
    storage: State<'_, Storage>,
    sessions: State<'_, tokio::sync::Mutex<SessionManager>>,
    request: CreateTableRequest,
) -> AppResult<()> {
    let _ = storage;
    let session = sessions.lock().await.get(&request.connection_id)?.clone();
    db::create_table(
        &session.pool,
        session.stored.database_type,
        &request,
        session.stored.readonly,
    )
    .await
}

#[tauri::command]
pub async fn add_column(
    storage: State<'_, Storage>,
    sessions: State<'_, tokio::sync::Mutex<SessionManager>>,
    request: AddColumnRequest,
) -> AppResult<()> {
    let _ = storage;
    let session = sessions.lock().await.get(&request.connection_id)?.clone();
    db::add_column(
        &session.pool,
        session.stored.database_type,
        &request,
        session.stored.readonly,
    )
    .await
}

#[tauri::command]
pub async fn create_index(
    storage: State<'_, Storage>,
    sessions: State<'_, tokio::sync::Mutex<SessionManager>>,
    request: CreateIndexRequest,
) -> AppResult<()> {
    let _ = storage;
    let session = sessions.lock().await.get(&request.connection_id)?.clone();
    db::create_index(
        &session.pool,
        session.stored.database_type,
        &request,
        session.stored.readonly,
    )
    .await
}

#[tauri::command]
pub async fn drop_object(
    storage: State<'_, Storage>,
    sessions: State<'_, tokio::sync::Mutex<SessionManager>>,
    request: DropObjectRequest,
) -> AppResult<()> {
    let _ = storage;
    let session = sessions.lock().await.get(&request.connection_id)?.clone();
    db::drop_object(
        &session.pool,
        session.stored.database_type,
        &request,
        session.stored.readonly,
    )
    .await
}

#[tauri::command]
pub async fn export_data(
    storage: State<'_, Storage>,
    sessions: State<'_, tokio::sync::Mutex<SessionManager>>,
    request: ExportRequest,
) -> AppResult<ExportResult> {
    let _ = storage;
    let session = sessions
        .lock()
        .await
        .get(&request.data.connection_id)?
        .clone();
    db::export_table(&session.pool, session.stored.database_type, &request).await
}

#[tauri::command]
pub async fn list_sql_history(
    storage: State<'_, Storage>,
    limit: Option<u64>,
) -> AppResult<Vec<SqlHistoryEntry>> {
    storage.list_sql_history(limit.unwrap_or(100).clamp(1, 1000))
}

#[tauri::command]
pub async fn add_sql_history(storage: State<'_, Storage>, entry: SqlHistoryEntry) -> AppResult<()> {
    storage.add_sql_history(&entry)
}

#[tauri::command]
pub async fn toggle_sql_favorite(
    storage: State<'_, Storage>,
    id: String,
    favorite: bool,
) -> AppResult<()> {
    storage.set_favorite(&id, favorite)
}

#[tauri::command]
pub async fn delete_sql_history(storage: State<'_, Storage>, id: String) -> AppResult<()> {
    storage.delete_sql_history(&id)
}

#[tauri::command]
pub async fn list_recent_tables(
    storage: State<'_, Storage>,
    limit: Option<u64>,
) -> AppResult<Vec<RecentTable>> {
    storage.list_recent_tables(limit.unwrap_or(20).clamp(1, 200))
}

#[tauri::command]
pub async fn add_recent_table(storage: State<'_, Storage>, recent: RecentTable) -> AppResult<()> {
    storage.add_recent_table(&recent)
}

#[tauri::command]
pub async fn get_workspace(storage: State<'_, Storage>) -> AppResult<WorkspaceSnapshot> {
    storage.get_workspace()
}

#[tauri::command]
pub async fn save_workspace(
    storage: State<'_, Storage>,
    workspace: WorkspaceSnapshot,
) -> AppResult<()> {
    storage.save_workspace(&workspace)
}

#[tauri::command]
pub async fn list_er_layouts(
    storage: State<'_, Storage>,
    connection_id: String,
    database: String,
) -> AppResult<Vec<ErLayout>> {
    storage.list_er_layouts(&connection_id, &database)
}

#[tauri::command]
pub async fn save_er_layout(storage: State<'_, Storage>, layout: ErLayout) -> AppResult<()> {
    storage.save_er_layout(&layout)
}

#[tauri::command]
pub async fn delete_er_layout(storage: State<'_, Storage>, id: String) -> AppResult<()> {
    storage.delete_er_layout(&id)
}

#[tauri::command]
pub async fn get_setting(storage: State<'_, Storage>, key: String) -> AppResult<Option<Value>> {
    storage.get_setting(&key)
}

#[tauri::command]
pub async fn set_setting(storage: State<'_, Storage>, key: String, value: Value) -> AppResult<()> {
    storage.set_setting(&key, &value)
}
