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
    if matches!(input.connect_timeout_secs, Some(0 | 121..)) {
        return Err(AppError::validation(
            "Connection timeout must be 1-120 seconds",
        ));
    }
    if input.database_type != DatabaseType::Sqlite {
        let host = input.host.as_deref().unwrap_or_default();
        if input.port == Some(0)
            || host.chars().any(|c| c.is_control() || c.is_whitespace())
            || host.contains(['/', '\\', '?', '#', '@', '%'])
            || (host.contains([':', '[', ']']) && host.parse::<std::net::Ipv6Addr>().is_err())
        {
            return Err(AppError::validation("Invalid database host or port"));
        }
        if !matches!(
            input.ssl_mode.as_deref(),
            None | Some(
                "prefer"
                    | "preferred"
                    | "disable"
                    | "disabled"
                    | "require"
                    | "required"
                    | "verify-ca"
                    | "verify-full"
                    | "verify_ca"
                    | "verify_identity"
                    | "verify-identity"
            )
        ) {
            return Err(AppError::validation("Unsupported SSL mode"));
        }
    }
    if input.database_type.requires_username()
        && input
            .username
            .as_deref()
            .is_none_or(|user| user.trim().is_empty())
    {
        return Err(AppError::validation("Username is required"));
    }
    match input.database_type {
        DatabaseType::Sqlite => {
            if input.database.trim().is_empty() {
                return Err(AppError::validation("SQLite file path is required"));
            }
        }
        DatabaseType::Mysql
        | DatabaseType::Mariadb
        | DatabaseType::Postgres
        | DatabaseType::Sqlserver => {
            if input
                .host
                .as_deref()
                .is_none_or(|host| host.trim().is_empty())
            {
                return Err(AppError::validation("Host is required"));
            }
        }
        DatabaseType::Oracle => {
            if input
                .host
                .as_deref()
                .is_none_or(|host| host.trim().is_empty())
            {
                return Err(AppError::validation("Host is required"));
            }
            if input.database.trim().is_empty() {
                return Err(AppError::validation("Oracle service name is required"));
            }
        }
        DatabaseType::Mongodb => {
            if input
                .host
                .as_deref()
                .is_none_or(|host| host.trim().is_empty())
            {
                return Err(AppError::validation("Host is required"));
            }
        }
    }
    if let Some(ssh) = input.ssh.as_ref().filter(|ssh| !ssh.host.trim().is_empty()) {
        let host = ssh.host.trim();
        if host.len() > 253
            || host.starts_with('-')
            || host
                .chars()
                .any(|c| c.is_control() || c.is_whitespace())
            || host.contains(['/', '\\', '?', '#', '@', '%'])
            || (host.contains([':', '[', ']']) && host.parse::<std::net::Ipv6Addr>().is_err())
        {
            return Err(AppError::validation("Invalid SSH host or port"));
        }
        if ssh.port == 0 {
            return Err(AppError::validation("Invalid SSH host or port"));
        }
        if ssh.username.trim().is_empty() || ssh.username.len() > 128 {
            return Err(AppError::validation("SSH username is required"));
        }
        if !matches!(
            ssh.auth_method.as_str(),
            "password" | "agent" | "key" | "auto" | "none"
        ) {
            return Err(AppError::validation("Unsupported SSH authentication method"));
        }
        if ssh.auth_method == "key" {
            let identity = ssh.identity.as_deref().unwrap_or_default();
            if identity.is_empty()
                || identity.contains(['\r', '\n'])
                || !std::path::Path::new(identity).is_absolute()
                || !std::path::Path::new(identity).is_file()
            {
                return Err(AppError::validation("SSH private key path is required"));
            }
        }
    }
    Ok(())
}

fn stored_from_input(input: ConnectionInput, id: String) -> StoredConnection {
    let now = chrono::Utc::now().to_rfc3339();
    let port = input.port.or_else(|| input.database_type.default_port());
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
        ssh: input.ssh.as_ref().and_then(|ssh| {
            if ssh.host.trim().is_empty() {
                None
            } else {
                Some(SshTunnelConfig {
                    host: ssh.host.trim().to_string(),
                    port: ssh.port,
                    username: ssh.username.trim().to_string(),
                    auth_method: if ssh.auth_method.is_empty() {
                        default_ssh_auth()
                    } else {
                        ssh.auth_method.clone()
                    },
                    identity: ssh
                        .identity
                        .as_deref()
                        .map(str::trim)
                        .filter(|value| !value.is_empty())
                        .map(str::to_string),
                    timeout_secs: input.connect_timeout_secs,
                })
            }
        }),
        created_at: now.clone(),
        updated_at: now,
    }
}

fn connection_password(stored: &StoredConnection) -> AppResult<Option<String>> {
    if stored.database_type == DatabaseType::Sqlite {
        return Ok(None);
    }
    if stored.database_type == DatabaseType::Mongodb
        && stored
            .username
            .as_deref()
            .is_none_or(|user| user.trim().is_empty())
    {
        return Ok(None);
    }
    security::get_password(&stored.id)
}

async fn lock_connection(
    sessions: &tokio::sync::Mutex<SessionManager>,
    connection_id: &str,
) -> tokio::sync::OwnedMutexGuard<()> {
    let lock = sessions.lock().await.operation_lock(connection_id);
    lock.lock_owned().await
}

async fn database_access(
    sessions: &tokio::sync::Mutex<SessionManager>,
    connection_id: &str,
    database: &str,
) -> AppResult<db::DatabaseAccess> {
    sessions
        .lock()
        .await
        .get(connection_id)?
        .database(Some(database))
}

#[tauri::command]
pub async fn list_connections(storage: State<'_, Storage>) -> AppResult<Vec<SavedConnection>> {
    Ok(storage
        .list_connections()?
        .into_iter()
        .map(|stored| {
            let has_password = security::credential_present(&stored);
            let has_ssh_password = security::ssh_credential_present(&stored);
            SavedConnection::from_stored(stored, has_password, has_ssh_password)
        })
        .collect())
}

fn ssh_config_changed(previous: Option<&SshTunnelConfig>, input: &ConnectionInput) -> bool {
    let next = input.ssh.as_ref().filter(|ssh| !ssh.host.trim().is_empty());
    match (previous, next) {
        (None, None) => false,
        (Some(previous), Some(next)) => {
            previous.host.trim() != next.host.trim()
                || previous.port != next.port
                || previous.username.trim() != next.username.trim()
                || previous.auth_method != next.auth_method
                || previous.identity.as_deref().unwrap_or("")
                    != next.identity.as_deref().map(str::trim).unwrap_or("")
        }
        _ => true,
    }
}

#[tauri::command]
pub async fn save_connection(
    storage: State<'_, Storage>,
    input: ConnectionInput,
    sessions: State<'_, tokio::sync::Mutex<SessionManager>>,
) -> AppResult<SavedConnection> {
    validate_connection_input(&input)?;
    let id = input
        .id
        .clone()
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let now = chrono::Utc::now().to_rfc3339();
    let _operation = lock_connection(&sessions, &id).await;
    let previous = storage.get_connection(&id)?;
    let previous_ssh_secret = if previous.is_some() {
        security::get_ssh_password(&id).unwrap_or(None)
    } else {
        None
    };
    let ssh_input = input.ssh.as_ref().filter(|ssh| !ssh.host.trim().is_empty());
    if let Some(previous) = previous.as_ref() {
        if ssh_config_changed(previous.ssh.as_ref(), &input)
            && ssh_input.is_some_and(|ssh| ssh.auth_method == "password")
            && ssh_input
                .and_then(|ssh| ssh.password.as_deref())
                .is_none_or(str::is_empty)
            && previous_ssh_secret.as_deref().is_some_and(|value| !value.is_empty())
        {
            return Err(AppError::validation(
                "SSH 隧道配置已变更，请重新输入 SSH 密码后再保存连接",
            ));
        }
    }
    let next_ssh_secret: Option<String> = match ssh_input {
        None => None,
        Some(ssh) => {
            if let Some(secret) = ssh.password.as_deref().filter(|value| !value.is_empty()) {
                Some(secret.to_string())
            } else if ssh.clear_password == Some(true) {
                None
            } else if ssh.auth_method == "password" {
                previous_ssh_secret.clone()
            } else {
                None
            }
        }
    };
    if ssh_input.is_some_and(|ssh| ssh.auth_method == "password")
        && next_ssh_secret.as_deref().is_none_or(str::is_empty)
    {
        return Err(AppError::validation(
            "启用 SSH 隧道时需要输入或保存 SSH 密码",
        ));
    }
    let password = input.password.as_deref().filter(|p| !p.is_empty());
    let persist = || -> AppResult<()> {
        security::with_ssh_password_change(&id, next_ssh_secret.as_deref(), || {
            if password.is_some() || input.clear_password == Some(true) {
                security::with_password_change(&id, password, || {
                    storage.save_connection(&input, &id, &now)
                })
            } else {
                storage.save_connection(&input, &id, &now)
            }
        })
    };
    persist()?;
    let stored = storage
        .get_connection(&id)?
        .ok_or_else(|| AppError::validation("Saved connection could not be loaded"))?;
    crate::db::tunnel::stop(&id);
    let old_session = sessions.lock().await.remove(&id);
    if let Some(session) = old_session {
        session.close().await;
    }
    let has_password = security::credential_present(&stored);
    let has_ssh_password = security::ssh_credential_present(&stored);
    Ok(SavedConnection::from_stored(stored, has_password, has_ssh_password))
}

fn same_database_target(input: &ConnectionInput, stored: &StoredConnection) -> bool {
    if input.database_type != stored.database_type {
        return false;
    }
    let default_port = input.database_type.default_port().unwrap_or(0);
    let input_host = input.host.as_deref().unwrap_or("").trim();
    let stored_host = stored.host.as_deref().unwrap_or("").trim();
    input_host.eq_ignore_ascii_case(stored_host)
        && input.port.unwrap_or(default_port) == stored.port.unwrap_or(default_port)
        && input.username.as_deref().unwrap_or("").trim()
            == stored.username.as_deref().unwrap_or("").trim()
        && input.database.trim() == stored.database.trim()
}

#[cfg(test)]
fn same_connection_target(input: &ConnectionInput, stored: &StoredConnection) -> bool {
    same_database_target(input, stored) && !ssh_config_changed(stored.ssh.as_ref(), input)
}

#[tauri::command]
pub async fn delete_connection(
    storage: State<'_, Storage>,
    sessions: State<'_, tokio::sync::Mutex<SessionManager>>,
    connection_id: String,
) -> AppResult<()> {
    let _operation = lock_connection(&sessions, &connection_id).await;
    if storage.get_connection(&connection_id)?.is_none() {
        return Err(AppError::validation("Connection was not found"));
    }
    crate::db::tunnel::stop(&connection_id);
    security::with_ssh_password_change(&connection_id, None, || {
        security::with_password_change(&connection_id, None, || {
            storage.delete_connection(&connection_id)
        })
    })?;
    let old_session = sessions.lock().await.remove(&connection_id);
    if let Some(session) = old_session {
        session.close().await;
    }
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
    let mut ssh_secret = input
        .ssh
        .as_ref()
        .and_then(|ssh| ssh.password.clone())
        .filter(|value| !value.is_empty());
    if input.database_type != DatabaseType::Sqlite {
        if let Some(id) = input.id.as_deref() {
            if let Some(saved) = storage.get_connection(id)? {
                let same_database = same_database_target(&input, &saved);
                if same_database && password.as_deref().is_none_or(str::is_empty) {
                    password = security::get_password(id)?;
                }
                if !same_database && password.as_deref().is_none_or(str::is_empty) {
                    return Err(AppError::validation(
                        "连接目标已变更，请重新输入数据库密码后再测试连接",
                    ));
                }
                let has_ssh = input
                    .ssh
                    .as_ref()
                    .is_some_and(|ssh| !ssh.host.trim().is_empty());
                if has_ssh && ssh_secret.is_none() {
                    if !ssh_config_changed(saved.ssh.as_ref(), &input) {
                        ssh_secret = security::get_ssh_password(id)?;
                    } else if input
                        .ssh
                        .as_ref()
                        .is_some_and(|ssh| ssh.auth_method == "password")
                    {
                        return Err(AppError::validation(
                            "SSH 隧道配置已变更，请重新输入 SSH 密码后再测试连接",
                        ));
                    }
                }
            }
        }
    }
    let stored = stored_from_input(input, "test".into());
    let test_key = format!("test:{}", uuid::Uuid::new_v4());
    let effective = match crate::db::tunnel::effective_connection(
        &stored,
        &test_key,
        ssh_secret.as_deref(),
    )
    .await
    {
        Ok(effective) => effective,
        Err(error) => {
            return Ok(ConnectionTestResult {
                success: false,
                message: error.to_string(),
                version: None,
                latency_ms: Some(started.elapsed().as_millis()),
            })
        }
    };
    let pool = db::build_pool(&effective, password.as_deref(), false).await;
    let result = match pool {
        Ok(pool) => {
            let result = db::database_version(&pool, effective.database_type).await;
            pool.close().await;
            match result {
                Ok(version) => ConnectionTestResult {
                    success: true,
                    message: "Connection successful".into(),
                    version: Some(version),
                    latency_ms: Some(started.elapsed().as_millis()),
                },
                Err(error) => ConnectionTestResult {
                    success: false,
                    message: error.to_string(),
                    version: None,
                    latency_ms: Some(started.elapsed().as_millis()),
                },
            }
        }
        Err(error) => ConnectionTestResult {
            success: false,
            message: error.to_string(),
            version: None,
            latency_ms: Some(started.elapsed().as_millis()),
        },
    };
    crate::db::tunnel::stop(&test_key);
    Ok(result)
}

#[tauri::command]
pub async fn connect_connection(
    storage: State<'_, Storage>,
    sessions: State<'_, tokio::sync::Mutex<SessionManager>>,
    connection_id: String,
    open_default: Option<bool>,
) -> AppResult<SessionInfo> {
    let _operation = lock_connection(&sessions, &connection_id).await;
    let stored = storage
        .get_connection(&connection_id)?
        .ok_or_else(|| AppError::validation("Connection was not found"))?;
    if let Ok(session) = sessions.lock().await.get(&connection_id) {
        if session.stored.updated_at == stored.updated_at {
            return Ok(session.info());
        }
    }
    let secret = connection_password(&stored)?;
    let session = match db::ActiveSession::connect(
        stored,
        secret.as_deref(),
        open_default.unwrap_or(true),
    )
    .await
    {
        Ok(session) => session,
        Err(error) => {
            crate::db::tunnel::stop(&connection_id);
            return Err(error);
        }
    };
    let info = session.info();
    let old = sessions.lock().await.insert(session);
    if let Some(old) = old {
        old.close().await;
    }
    Ok(info)
}

#[tauri::command]
pub async fn disconnect_connection(
    sessions: State<'_, tokio::sync::Mutex<SessionManager>>,
    connection_id: String,
) -> AppResult<()> {
    let _operation = lock_connection(&sessions, &connection_id).await;
    let old_session = sessions.lock().await.remove(&connection_id);
    if let Some(session) = old_session {
        session.close().await;
    }
    crate::db::tunnel::stop(&connection_id);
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
    sessions: State<'_, tokio::sync::Mutex<SessionManager>>,
    connection_id: String,
) -> AppResult<Vec<DatabaseInfo>> {
    refresh_database_catalog(&sessions, &connection_id).await
}

async fn refresh_database_catalog(
    sessions: &tokio::sync::Mutex<SessionManager>,
    connection_id: &str,
) -> AppResult<Vec<DatabaseInfo>> {
    let snapshot = || async {
        let manager = sessions.lock().await;
        let session = manager.get(connection_id)?;
        Ok::<_, AppError>((
            session.database(None).ok(),
            session.stored.clone(),
            session.connected_at,
            session.catalog.clone(),
        ))
    };
    let mut current = snapshot().await?;
    let operation = if current.0.is_none() {
        let operation = lock_connection(sessions, connection_id).await;
        current = snapshot().await?;
        Some(operation)
    } else {
        None
    };
    let (access, stored, connected_at, cached) = current;
    let catalog = if let Some(access) = access {
        drop(operation);
        db::list_databases(&access.pool, access.database_type, &stored.database).await?
    } else {
        let Ok(password) = connection_password(&stored) else {
            return Ok(cached);
        };
        let Ok(discovery) = db::ActiveSession::connect(stored, password.as_deref(), false).await
        else {
            return Ok(cached);
        };
        discovery.catalog
    };
    if let Ok(session) = sessions.lock().await.get_mut(connection_id) {
        if session.connected_at == connected_at {
            session.catalog = catalog.clone();
        }
    }
    Ok(catalog)
}

#[tauri::command]
pub async fn select_database(
    sessions: State<'_, tokio::sync::Mutex<SessionManager>>,
    connection_id: String,
    database: String,
) -> AppResult<SessionInfo> {
    select_database_session(&sessions, &connection_id, &database, connection_password).await
}

async fn select_database_session(
    sessions: &tokio::sync::Mutex<SessionManager>,
    connection_id: &str,
    database: &str,
    password: impl FnOnce(&StoredConnection) -> AppResult<Option<String>>,
) -> AppResult<SessionInfo> {
    let _operation = lock_connection(sessions, connection_id).await;
    let (name, target) = {
        let mut manager = sessions.lock().await;
        let session = manager.get_mut(connection_id)?;
        let name = session.database_name(database)?.to_owned();
        if session.select_database(&name) {
            return Ok(session.info());
        }
        let mut target = session.runtime_connection().clone();
        if target.database_type != DatabaseType::Sqlite {
            target.database.clone_from(&name);
        }
        (name, target)
    };
    let secret = password(&target)?;
    let pool = db::build_pool(&target, secret.as_deref(), target.readonly).await?;
    let mut manager = sessions.lock().await;
    let session = manager.get_mut(connection_id)?;
    session.insert_database(name, pool);
    Ok(session.info())
}

#[tauri::command]
pub async fn disconnect_database(
    sessions: State<'_, tokio::sync::Mutex<SessionManager>>,
    connection_id: String,
    database: String,
) -> AppResult<SessionInfo> {
    disconnect_database_session(&sessions, &connection_id, &database).await
}

async fn disconnect_database_session(
    sessions: &tokio::sync::Mutex<SessionManager>,
    connection_id: &str,
    database: &str,
) -> AppResult<SessionInfo> {
    let _operation = lock_connection(sessions, connection_id).await;
    let (pool, info) = {
        let mut manager = sessions.lock().await;
        let session = manager.get_mut(connection_id)?;
        let name = session.database_name(database)?.to_owned();
        let pool = session.remove_database(&name);
        let info = session.info();
        manager.cancel_scoped_queries(connection_id, Some(&name));
        (pool, info)
    };
    if let Some(pool) = pool {
        pool.close().await;
    }
    Ok(info)
}

#[tauri::command]
pub async fn list_schemas(
    sessions: State<'_, tokio::sync::Mutex<SessionManager>>,
    connection_id: String,
    database: Option<String>,
) -> AppResult<Vec<SchemaInfo>> {
    let access = sessions
        .lock()
        .await
        .get(&connection_id)?
        .database(database.as_deref())?;
    db::list_schemas(&access.pool, access.database_type, &access.database).await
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
    let access = database_access(&sessions, &connection_id, &database).await?;
    db::list_tables(
        &access.pool,
        access.database_type,
        &access.database,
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
    let access = database_access(&sessions, &connection_id, &database).await?;
    db::get_table_metadata(
        &access.pool,
        access.database_type,
        &access.database,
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
    let access = database_access(&sessions, &connection_id, &database).await?;
    db::get_er_model(
        &access.pool,
        access.database_type,
        &access.database,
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
    let access = database_access(&sessions, &connection_id, &database).await?;
    db::get_overview(
        &access.pool,
        access.database_type,
        &access.database,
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
    let access = database_access(&sessions, &connection_id, &database).await?;
    db::get_object_counts(
        &access.pool,
        access.database_type,
        &access.database,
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
    let access = database_access(&sessions, &request.connection_id, &request.database).await?;
    db::get_table_data(
        &access.pool,
        access.database_type,
        &request,
        access.readonly,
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
    let access = database_access(&sessions, &request.connection_id, &request.database).await?;
    db::insert_row(
        &access.pool,
        access.database_type,
        &request,
        access.readonly,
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
    let access = database_access(&sessions, &request.connection_id, &request.database).await?;
    db::update_row(
        &access.pool,
        access.database_type,
        &request,
        access.readonly,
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
    let access = database_access(&sessions, &request.connection_id, &request.database).await?;
    db::delete_rows(
        &access.pool,
        access.database_type,
        &request,
        access.readonly,
    )
    .await
}

#[tauri::command]
pub async fn execute_sql(
    storage: State<'_, Storage>,
    sessions: State<'_, tokio::sync::Mutex<SessionManager>>,
    request: SqlRequest,
    agent_session: Option<chrono::DateTime<chrono::Utc>>,
) -> AppResult<SqlResult> {
    let query_id = request
        .query_id
        .clone()
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let cancellation = tokio_util::sync::CancellationToken::new();
    let access = {
        let mut manager = sessions.lock().await;
        let session = manager.get(&request.connection_id)?;
        let access = session.database(Some(&request.database))?;
        if let Some(expected) = agent_session {
            if expected != session.connected_at {
                return Err(AppError::validation("Agent 任务期间数据库会话已变化"));
            }
            let parsed = db::parse_statements(&request.sql, access.database_type)?;
            if parsed.len() != 1 {
                return Err(AppError::validation("Agent 每次只允许执行一条 SQL"));
            }
            if matches!(
                parsed[0].kind,
                db::StatementKind::Dangerous | db::StatementKind::Unknown
            ) {
                return Err(AppError::validation(
                    "Agent 不自动执行高风险或无法识别的语句",
                ));
            }
        }
        manager.register_query(
            query_id.clone(),
            request.connection_id.clone(),
            access.database.clone(),
            cancellation.clone(),
        )?;
        access
    };
    let result = db::execute_sql_cancellable(
        &access.pool,
        access.database_type,
        &request,
        access.readonly,
        Some(cancellation),
    )
    .await;
    sessions.lock().await.remove_query(&query_id);
    let now = chrono::Utc::now().to_rfc3339();
    let entry = SqlHistoryEntry {
        id: uuid::Uuid::new_v4().to_string(),
        connection_id: request.connection_id,
        connection_name: Some(access.connection_name),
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
pub async fn create_database(
    storage: State<'_, Storage>,
    sessions: State<'_, tokio::sync::Mutex<SessionManager>>,
    request: CreateDatabaseRequest,
) -> AppResult<()> {
    let _ = storage;
    let (access, stored) = {
        let manager = sessions.lock().await;
        let session = manager.get(&request.connection_id)?;
        (session.database(None).ok(), session.stored.clone())
    };
    if let Some(access) = access {
        return db::create_database(
            &access.pool,
            access.database_type,
            &request,
            access.readonly,
        )
        .await;
    }
    if stored.database_type == DatabaseType::Sqlite {
        return Err(AppError::validation("SQLite 不支持通过 SQL 创建数据库"));
    }
    if stored.database_type == DatabaseType::Mongodb {
        return Err(AppError::validation("MongoDB 数据库在写入集合时自动创建"));
    }
    if stored.database_type == DatabaseType::Oracle {
        return Err(AppError::validation(
            "Oracle 不支持通过 SQL 创建数据库，请连接目标服务并创建模式对象",
        ));
    }
    if stored.readonly {
        return Err(AppError::validation(
            "Connection is read-only; create database is not allowed",
        ));
    }
    let password = connection_password(&stored)?;
    let mut target =
        crate::db::tunnel::effective_connection(&stored, &stored.id, None).await?;
    target.database.clear();
    let pool = db::build_pool(&target, password.as_deref(), target.readonly).await?;
    let result = db::create_database(&pool, target.database_type, &request, target.readonly).await;
    pool.close().await;
    result
}

#[tauri::command]
pub async fn create_table(
    storage: State<'_, Storage>,
    sessions: State<'_, tokio::sync::Mutex<SessionManager>>,
    request: CreateTableRequest,
) -> AppResult<()> {
    let _ = storage;
    let access = database_access(&sessions, &request.connection_id, &request.database).await?;
    db::create_table(
        &access.pool,
        access.database_type,
        &request,
        access.readonly,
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
    let access = database_access(&sessions, &request.connection_id, &request.database).await?;
    db::add_column(
        &access.pool,
        access.database_type,
        &request,
        access.readonly,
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
    let access = database_access(&sessions, &request.connection_id, &request.database).await?;
    db::create_index(
        &access.pool,
        access.database_type,
        &request,
        access.readonly,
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
    let access = database_access(&sessions, &request.connection_id, &request.database).await?;
    db::drop_object(
        &access.pool,
        access.database_type,
        &request,
        access.readonly,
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
    let access = database_access(
        &sessions,
        &request.data.connection_id,
        &request.data.database,
    )
    .await?;
    db::export_table(&access.pool, access.database_type, &request).await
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
    if key == crate::redis_store::PROFILES {
        return Err(AppError::validation(
            "Redis profiles must be saved through redis_open",
        ));
    }
    storage.set_setting(&key, &value)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::sync::Mutex;

    fn stored_connection(database_type: DatabaseType, database: String) -> StoredConnection {
        StoredConnection {
            id: "independent-databases".into(),
            name: "Isolated database fixture".into(),
            group_name: None,
            database_type,
            host: None,
            port: None,
            database,
            username: None,
            ssl_mode: None,
            connect_timeout_secs: Some(5),
            readonly: true,
            ssh: None,
            created_at: String::new(),
            updated_at: String::new(),
        }
    }

    #[test]
    fn password_reuse_requires_the_same_connection_target() {
        let stored = StoredConnection {
            id: "saved".into(),
            name: "Saved".into(),
            group_name: None,
            database_type: DatabaseType::Postgres,
            host: Some("db.example.com".into()),
            port: Some(5432),
            database: "shop".into(),
            username: Some("app".into()),
            ssl_mode: Some("require".into()),
            connect_timeout_secs: Some(10),
            readonly: false,
            ssh: None,
            created_at: String::new(),
            updated_at: String::new(),
        };
        let input = ConnectionInput {
            id: Some("saved".into()),
            name: "Saved".into(),
            group_name: None,
            database_type: DatabaseType::Postgres,
            host: Some("DB.EXAMPLE.COM".into()),
            port: None,
            database: "shop".into(),
            username: Some("app".into()),
            ssl_mode: Some("require".into()),
            connect_timeout_secs: Some(10),
            readonly: Some(false),
            password: None,
            clear_password: None,
            ssh: None,
        };
        assert!(same_connection_target(&input, &stored));
        assert!(!same_connection_target(
            &ConnectionInput {
                host: Some("attacker.example.com".into()),
                ..input.clone()
            },
            &stored
        ));
        assert!(!same_connection_target(
            &ConnectionInput {
                database: "other".into(),
                ..input
            },
            &stored
        ));
    }

    #[test]
    fn ssh_changes_do_not_invalidate_the_database_credential_scope() {
        let stored = StoredConnection {
            id: "saved".into(),
            name: "Saved".into(),
            group_name: None,
            database_type: DatabaseType::Postgres,
            host: Some("db.example.com".into()),
            port: Some(5432),
            database: "shop".into(),
            username: Some("app".into()),
            ssl_mode: Some("require".into()),
            connect_timeout_secs: Some(10),
            readonly: false,
            ssh: Some(SshTunnelConfig {
                host: "old-ssh.example.com".into(),
                port: 22,
                username: "deploy".into(),
                auth_method: "password".into(),
                identity: None,
                timeout_secs: Some(10),
            }),
            created_at: String::new(),
            updated_at: String::new(),
        };
        let input = ConnectionInput {
            id: Some("saved".into()),
            name: "Saved".into(),
            group_name: None,
            database_type: DatabaseType::Postgres,
            host: Some("db.example.com".into()),
            port: Some(5432),
            database: "shop".into(),
            username: Some("app".into()),
            ssl_mode: Some("require".into()),
            connect_timeout_secs: Some(10),
            readonly: Some(false),
            password: None,
            clear_password: None,
            ssh: Some(SshTunnelInput {
                host: "new-ssh.example.com".into(),
                port: 22,
                username: "deploy".into(),
                auth_method: "password".into(),
                identity: None,
                password: None,
                clear_password: None,
            }),
        };
        assert!(same_database_target(&input, &stored));
        assert!(!same_connection_target(&input, &stored));
    }

    #[tokio::test]
    async fn sqlite_catalog_stays_available_after_disconnecting_main() {
        let file = tempfile::NamedTempFile::new().unwrap();
        let stored = stored_connection(
            DatabaseType::Sqlite,
            file.path().to_string_lossy().into_owned(),
        );
        let session = db::ActiveSession::connect(stored.clone(), None, false)
            .await
            .unwrap();
        assert!(session.info().connected_databases.is_empty());
        assert_eq!(session.catalog[0].name, "main");
        let sessions = Mutex::new(SessionManager::default());
        sessions.lock().await.insert(session);

        let opened = select_database_session(&sessions, &stored.id, "main", connection_password)
            .await
            .unwrap();
        assert_eq!(opened.active_database, "main");
        assert_eq!(opened.connected_databases, ["main"]);
        assert!(database_access(&sessions, &stored.id, &stored.database)
            .await
            .is_ok());

        let closed = disconnect_database_session(&sessions, &stored.id, "main")
            .await
            .unwrap();
        assert!(closed.active_database.is_empty());
        assert!(closed.connected_databases.is_empty());
        assert!(database_access(&sessions, &stored.id, "main")
            .await
            .is_err());
        assert_eq!(
            sessions.lock().await.get(&stored.id).unwrap().catalog[0].name,
            "main"
        );

        sessions.lock().await.get_mut(&stored.id).unwrap().catalog[0].name = "cached".into();
        let refreshed = refresh_database_catalog(&sessions, &stored.id)
            .await
            .unwrap();
        assert_eq!(refreshed[0].name, "main");
        assert!(database_access(&sessions, &stored.id, "main")
            .await
            .is_err());

        sessions
            .lock()
            .await
            .get_mut(&stored.id)
            .unwrap()
            .stored
            .database = file
            .path()
            .join("missing.sqlite")
            .to_string_lossy()
            .into_owned();
        let fallback = refresh_database_catalog(&sessions, &stored.id)
            .await
            .unwrap();
        assert_eq!(fallback[0].name, "main");
    }

    #[tokio::test]
    #[cfg(feature = "live-tests")]
    async fn postgres_readonly_and_generated_key() -> anyhow::Result<()> {
        sqlx::any::install_default_drivers();
        let mut stored = stored_connection(DatabaseType::Postgres, "postgres".into());
        stored.host = Some("127.0.0.1".into());
        stored.username = Some("postgres".into());
        stored.port = Some(std::env::var("YBOX_PG_TEST_PORT")?.parse()?);
        stored.ssl_mode = Some("disable".into());
        let secret = std::env::var("YBOX_PG_TEST_PASSWORD")?;
        let pool = db::build_pool(&stored, Some(&secret), false).await?;
        let table = format!("ybox_test_{}", uuid::Uuid::new_v4().simple());
        let request = |sql: String| SqlRequest {
            connection_id: stored.id.clone(),
            database: stored.database.clone(),
            schema: Some("public".into()),
            sql,
            max_rows: 20,
            timeout_secs: 5,
            confirm_unsafe: Some(true),
            query_id: None,
        };
        let execute = async |req: SqlRequest, readonly| {
            db::execute_sql(&pool, DatabaseType::Postgres, &req, readonly).await
        };
        execute(request(format!("CREATE TABLE {table}(id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, name TEXT NOT NULL)")), false).await?;
        db::insert_row(
            &pool,
            DatabaseType::Postgres,
            &RowMutationRequest {
                connection_id: stored.id.clone(),
                database: stored.database.clone(),
                schema: Some("public".into()),
                table: table.clone(),
                values: [("id".into(), None), ("name".into(), Some("alice".into()))].into(),
            },
            false,
        )
        .await?;
        for sql in [
            format!("WITH changed AS (DELETE FROM {table} RETURNING id) SELECT * FROM changed"),
            format!("EXPLAIN ANALYZE DELETE FROM {table}"),
            format!("SELECT * INTO {table}_copy FROM {table}"),
        ] {
            assert!(execute(request(sql), true)
                .await
                .unwrap_err()
                .to_string()
                .contains("read-only"));
        }
        let result = execute(
            request(format!(
                "SELECT name, current_setting('transaction_read_only') AS ro FROM {table}"
            )),
            true,
        )
        .await?;
        assert_eq!(result.rows.len(), 1);
        assert_eq!(result.rows[0]["name"], "alice");
        assert_eq!(result.rows[0]["ro"], "on");
        execute(request(format!("DROP TABLE {table}")), false).await?;
        pool.close().await;
        Ok(())
    }

    #[cfg(feature = "live-tests")]
    async fn fixture_rows(
        sessions: &Mutex<SessionManager>,
        connection_id: &str,
        database: &str,
    ) -> AppResult<(u64, Vec<u64>)> {
        let access = database_access(sessions, connection_id, database).await?;
        let request = SqlRequest {
            connection_id: connection_id.into(),
            database: database.into(),
            schema: None,
            sql: "SELECT CONNECTION_ID() AS physical_session, id FROM advertisements ORDER BY id"
                .into(),
            max_rows: 10,
            timeout_secs: 5,
            confirm_unsafe: None,
            query_id: None,
        };
        let result = db::execute_sql(
            &access.pool,
            access.database_type,
            &request,
            access.readonly,
        )
        .await?;
        let session_id = result.rows[0]["physical_session"].as_u64().unwrap();
        let rows = result
            .rows
            .iter()
            .map(|row| row["id"].as_u64().unwrap())
            .collect();
        Ok((session_id, rows))
    }

    #[tokio::test]
    #[cfg(feature = "live-tests")]
    async fn mysql_database_connections_are_independent() {
        let first = "ybox_type_fixture";
        let second = "ybox_type_fixture_switch";
        let mut stored = stored_connection(DatabaseType::Mysql, first.into());
        stored.host = Some("127.0.0.1".into());
        stored.port = Some(
            std::env::var("YBOX_MYSQL_TEST_PORT")
                .unwrap()
                .parse()
                .unwrap(),
        );
        stored.username = Some(std::env::var("YBOX_MYSQL_TEST_USERNAME").unwrap());
        stored.ssl_mode = Some("required".into());
        let password = std::env::var("YBOX_MYSQL_TEST_PASSWORD").unwrap();
        let credentials = |_: &StoredConnection| Ok(Some(password.clone()));
        let session = db::ActiveSession::connect(stored.clone(), Some(&password), true)
            .await
            .unwrap();
        assert_eq!(session.info().connected_databases, [first]);
        let sessions = Mutex::new(SessionManager::default());
        sessions.lock().await.insert(session);

        let opened = select_database_session(&sessions, &stored.id, second, credentials)
            .await
            .unwrap();
        assert_eq!(opened.active_database, second);
        assert_eq!(opened.connected_databases, [first, second]);
        let first_access = database_access(&sessions, &stored.id, first).await.unwrap();
        let (first_rows, second_rows) = tokio::try_join!(
            fixture_rows(&sessions, &stored.id, first),
            fixture_rows(&sessions, &stored.id, second)
        )
        .unwrap();
        assert_eq!(first_rows.1, [1, 2]);
        assert_eq!(second_rows.1, [9]);
        assert_ne!(first_rows.0, second_rows.0);

        let selected = select_database_session(&sessions, &stored.id, first, |_| {
            panic!("selecting an open database should reuse its pool")
        })
        .await
        .unwrap();
        assert_eq!(selected.active_database, first);
        assert_eq!(
            fixture_rows(&sessions, &stored.id, first).await.unwrap(),
            first_rows
        );
        let closed = disconnect_database_session(&sessions, &stored.id, first)
            .await
            .unwrap();
        assert_eq!(closed.active_database, second);
        assert_eq!(closed.connected_databases, [second]);
        let db::DatabasePool::Mysql(first_pool) = first_access.pool else {
            panic!("expected MySQL pool")
        };
        assert!(first_pool.is_closed());
        assert!(database_access(&sessions, &stored.id, first).await.is_err());
        assert_eq!(
            fixture_rows(&sessions, &stored.id, second).await.unwrap(),
            second_rows
        );

        let reopened = select_database_session(&sessions, &stored.id, first, credentials)
            .await
            .unwrap();
        assert_eq!(reopened.connected_databases, [first, second]);
        assert_ne!(
            fixture_rows(&sessions, &stored.id, first).await.unwrap().0,
            first_rows.0
        );
        disconnect_database_session(&sessions, &stored.id, first)
            .await
            .unwrap();
        let closed = disconnect_database_session(&sessions, &stored.id, second)
            .await
            .unwrap();
        assert!(closed.active_database.is_empty());
        assert!(closed.connected_databases.is_empty());
        let manager = sessions.lock().await;
        let catalog = &manager.get(&stored.id).unwrap().catalog;
        assert!(catalog.iter().any(|item| item.name == first));
        assert!(catalog.iter().any(|item| item.name == second));
    }
}
