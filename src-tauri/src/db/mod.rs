mod ddl;
mod export;
mod mysql;
mod postgres;
mod query;
mod sqlite;

pub use query::{execute_sql, execute_sql_cancellable, parse_statements, StatementKind};

use crate::error::{AppError, AppResult};
use crate::models::*;
use sqlx::any::{AnyConnectOptions, AnyRow};
use sqlx::{Column, ConnectOptions, Database, Executor, Row};
use std::str::FromStr;
pub type AnyPool = sqlx::AnyPool;
use std::collections::HashMap;
use std::time::Duration;
use std::time::Instant;
use tokio_util::sync::CancellationToken;

#[derive(Clone)]
pub struct ActiveSession {
    pub pool: AnyPool,
    pub stored: StoredConnection,
    pub active_database: String,
    pub connected_at: chrono::DateTime<chrono::Utc>,
}

#[derive(Default)]
pub struct SessionManager {
    pub(crate) sessions: HashMap<String, ActiveSession>,
    queries: std::sync::Mutex<HashMap<String, CancellationToken>>,
}

impl SessionManager {
    pub fn get(&self, id: &str) -> AppResult<&ActiveSession> {
        self.sessions
            .get(id)
            .ok_or_else(|| AppError::validation(format!("Connection '{id}' is not connected")))
    }

    pub fn insert(&mut self, session: ActiveSession) {
        self.sessions.insert(session.stored.id.clone(), session);
    }

    pub fn remove(&mut self, id: &str) {
        self.sessions.remove(id);
    }

    pub fn list(&self) -> Vec<SessionInfo> {
        self.sessions
            .values()
            .map(|session| SessionInfo {
                connection_id: session.stored.id.clone(),
                database: session.active_database.clone(),
                active_database: session.active_database.clone(),
                database_type: session.stored.database_type,
                connected_at: session.connected_at,
            })
            .collect()
    }

    pub fn ids(&self) -> Vec<String> {
        self.sessions.keys().cloned().collect()
    }

    pub async fn close_all(&mut self) {
        let ids = self.ids();
        for id in ids {
            if let Some(session) = self.sessions.remove(&id) {
                session.pool.close().await;
            }
        }
    }

    pub fn register_query(&self, query_id: String, token: CancellationToken) {
        self.queries.lock().unwrap().insert(query_id, token);
    }

    pub fn remove_query(&self, query_id: &str) {
        self.queries.lock().unwrap().remove(query_id);
    }

    pub fn cancel_query(&self, query_id: &str) -> bool {
        self.queries
            .lock()
            .unwrap()
            .get(query_id)
            .map(|token| {
                token.cancel();
                true
            })
            .unwrap_or(false)
    }
}

pub async fn build_pool(
    stored: &StoredConnection,
    password: Option<&str>,
    readonly: bool,
) -> AppResult<AnyPool> {
    sqlx::any::install_default_drivers();
    let timeout = stored.connect_timeout_secs.unwrap_or(10).max(1);
    let options: AnyConnectOptions = match stored.database_type {
        DatabaseType::Sqlite => {
            AnyConnectOptions::from_str(&sqlite_connection_url(&stored.database, readonly)?)?
        }
        DatabaseType::Mysql => {
            let host = stored.host.as_deref().unwrap_or("127.0.0.1");
            let user = stored.username.as_deref().unwrap_or("root");
            let port = stored.port.unwrap_or(3306);
            let username = encode_component(user);
            let secret = password.unwrap_or("");
            let ssl_mode = match stored.ssl_mode.as_deref().unwrap_or("preferred") {
                "prefer" => "preferred",
                "disable" => "disabled",
                "require" => "required",
                "verify-ca" => "verify_ca",
                "verify-full" => "verify_identity",
                other => other,
            };
            let database_path = if stored.database.trim().is_empty() {
                String::new()
            } else {
                format!("/{}", encode_component(&stored.database))
            };
            let url = format!("mysql://{username}:{}@{host}:{port}{database_path}?ssl-mode={ssl_mode}&connect-timeout={timeout}s", encode_component(secret));
            AnyConnectOptions::from_str(&url)?
        }
        DatabaseType::Postgres => {
            let mut options = sqlx::postgres::PgConnectOptions::new()
                .host(stored.host.as_deref().unwrap_or("127.0.0.1"))
                .port(stored.port.unwrap_or(5432))
                .username(stored.username.as_deref().unwrap_or("postgres"))
                .application_name("YBox");
            if !stored.database.trim().is_empty() {
                options = options.database(&stored.database);
            }
            if let Some(password) = password {
                options = options.password(password);
            }
            options = match stored.ssl_mode.as_deref().unwrap_or("preferred") {
                "disable" | "disabled" => options.ssl_mode(sqlx::postgres::PgSslMode::Disable),
                "require" | "required" => options.ssl_mode(sqlx::postgres::PgSslMode::Require),
                "verify-ca" => options.ssl_mode(sqlx::postgres::PgSslMode::VerifyCa),
                "verify-full" => options.ssl_mode(sqlx::postgres::PgSslMode::VerifyFull),
                _ => options.ssl_mode(sqlx::postgres::PgSslMode::Prefer),
            };
            AnyConnectOptions::from_str(&options.to_url_lossy().to_string())?
        }
    };
    let pool = sqlx::any::AnyPoolOptions::new()
        .max_connections(5)
        .acquire_timeout(Duration::from_secs(timeout))
        .connect_with(options)
        .await?;
    Ok(pool)
}

fn encode_component(value: &str) -> String {
    let mut encoded = String::with_capacity(value.len());
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                encoded.push(byte as char)
            }
            _ => encoded.push_str(&format!("%{byte:02X}")),
        }
    }
    encoded
}

/// `AnyPool` keeps the connection as a URL, so a SQLite file path has to
/// survive a URL round-trip. Windows drive letters (`C:\...`) are not valid
/// in a URL authority and make sqlx panic while building the URL, so the
/// path is percent-encoded before it reaches sqlx.
fn sqlite_connection_url(path: &str, readonly: bool) -> AppResult<String> {
    if path == ":memory:" {
        return Ok("sqlite://:memory:?mode=memory&cache=shared".to_string());
    }
    let absolute = std::path::absolute(path)?;
    if !absolute.exists() {
        return Err(AppError::validation(format!(
            "SQLite 文件不存在：{}",
            absolute.display()
        )));
    }
    let mode = if readonly { "ro" } else { "rw" };
    Ok(format!(
        "sqlite://{}?mode={mode}&cache=private",
        encode_url_path(&absolute.to_string_lossy())
    ))
}

fn encode_url_path(path: &str) -> String {
    let mut encoded = String::with_capacity(path.len() + 8);
    for byte in path.replace('\\', "/").bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' | b'/' => {
                encoded.push(byte as char)
            }
            _ => encoded.push_str(&format!("%{byte:02X}")),
        }
    }
    encoded
}

pub async fn database_version(pool: &AnyPool, database_type: DatabaseType) -> AppResult<String> {
    let sql = match database_type {
        DatabaseType::Mysql => "SELECT VERSION() AS version",
        DatabaseType::Postgres => "SHOW server_version",
        DatabaseType::Sqlite => "SELECT sqlite_version() AS version",
    };
    let row = sqlx::query(sql).fetch_one(pool).await?;
    Ok(row
        .try_get::<String, _>(0)
        .unwrap_or_else(|_| "Unknown".to_string()))
}

pub async fn list_databases(
    pool: &AnyPool,
    database_type: DatabaseType,
    sqlite_file: &str,
) -> AppResult<Vec<DatabaseInfo>> {
    let sql = match database_type {
        DatabaseType::Mysql => "SELECT SCHEMA_NAME AS name, NULL AS size_bytes FROM information_schema.SCHEMATA ORDER BY SCHEMA_NAME",
        DatabaseType::Postgres => "SELECT datname AS name, pg_database_size(datname) AS size_bytes FROM pg_database WHERE datistemplate = false ORDER BY datname",
        DatabaseType::Sqlite => "SELECT 'main' AS name, 0 AS size_bytes",
    };
    let rows = sqlx::query(sql).fetch_all(pool).await?;
    rows.iter()
        .map(|row| {
            Ok(DatabaseInfo {
                name: row.try_get("name")?,
                size_bytes: row.try_get::<Option<i64>, _>("size_bytes").ok().flatten().or_else(|| {
                    if database_type == DatabaseType::Sqlite {
                        std::fs::metadata(sqlite_file).ok().map(|value| value.len() as i64)
                    } else {
                        None
                    }
                }),
            })
        })
        .collect()
}

pub async fn list_schemas(
    pool: &AnyPool,
    database_type: DatabaseType,
    active_database: &str,
) -> AppResult<Vec<SchemaInfo>> {
    match database_type {
        DatabaseType::Postgres => {
            let rows = sqlx::query("SELECT nspname AS name, pg_get_userbyid(nspowner) AS owner FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema' ORDER BY nspname").fetch_all(pool).await?;
            rows.iter()
                .map(|row| {
                    Ok(SchemaInfo {
                        name: row.try_get("name")?,
                        owner: row.try_get("owner")?,
                    })
                })
                .collect()
        }
        DatabaseType::Mysql => {
            let rows = sqlx::query("SELECT SCHEMA_NAME AS name, NULL AS owner FROM information_schema.SCHEMATA WHERE SCHEMA_NAME=? ORDER BY SCHEMA_NAME").bind(active_database).fetch_all(pool).await?;
            rows.iter()
                .map(|row| {
                    Ok(SchemaInfo {
                        name: row.try_get("name")?,
                        owner: None,
                    })
                })
                .collect()
        }
        DatabaseType::Sqlite => Ok(vec![SchemaInfo {
            name: "main".into(),
            owner: None,
        }]),
    }
}

pub async fn list_tables(
    pool: &AnyPool,
    database_type: DatabaseType,
    database: &str,
    schema: Option<&str>,
) -> AppResult<Vec<TableSummary>> {
    match database_type {
        DatabaseType::Sqlite => sqlite::list_tables(pool, database).await,
        DatabaseType::Mysql => mysql::list_tables(pool, database, schema).await,
        DatabaseType::Postgres => postgres::list_tables(pool, database, schema).await,
    }
}

pub async fn get_table_metadata(
    pool: &AnyPool,
    database_type: DatabaseType,
    database: &str,
    schema: Option<&str>,
    table: &str,
) -> AppResult<TableMetadata> {
    match database_type {
        DatabaseType::Sqlite => sqlite::get_table_metadata(pool, database, table).await,
        DatabaseType::Mysql => mysql::get_table_metadata(pool, database, schema, table).await,
        DatabaseType::Postgres => postgres::get_table_metadata(pool, database, schema, table).await,
    }
}

pub async fn get_object_counts(
    pool: &AnyPool,
    database_type: DatabaseType,
    database: &str,
    schema: Option<&str>,
) -> AppResult<DatabaseObjectCounts> {
    let tables = list_tables(pool, database_type, database, schema).await?;
    Ok(match database_type {
        DatabaseType::Mysql => mysql::get_object_counts(pool, database, &tables).await?,
        DatabaseType::Postgres => postgres::get_object_counts(pool, schema, &tables).await?,
        DatabaseType::Sqlite => sqlite::get_object_counts(pool, &tables).await?,
    })
}

pub async fn get_er_model(
    pool: &AnyPool,
    database_type: DatabaseType,
    database: &str,
    schema: Option<&str>,
) -> AppResult<ErModel> {
    let tables = list_tables(pool, database_type, database, schema).await?;
    let mut metadata = Vec::new();
    for table in tables {
        if matches!(table.kind.as_str(), "BASE TABLE" | "TABLE") {
            let table = get_table_metadata(pool, database_type, database, schema, &table.name)
                .await
                .map_err(|error| {
                    AppError::validation(format!(
                        "Could not read metadata for table '{}': {error}",
                        table.name
                    ))
                })?;
            metadata.push(table);
        }
    }
    Ok(ErModel {
        database: database.to_string(),
        schema: schema.map(str::to_string),
        tables: metadata,
    })
}

pub async fn get_overview(
    pool: &AnyPool,
    database_type: DatabaseType,
    database: &str,
    schema: Option<&str>,
) -> AppResult<DatabaseOverview> {
    let tables = list_tables(pool, database_type, database, schema).await?;
    let table_count = tables
        .iter()
        .filter(|table| matches!(table.kind.as_str(), "BASE TABLE" | "TABLE"))
        .count();
    let view_count = tables.iter().filter(|table| table.kind == "VIEW").count();
    let mut index_count = 0usize;
    for table in &tables {
        if let Ok(metadata) =
            get_table_metadata(pool, database_type, database, schema, &table.name).await
        {
            index_count += metadata.indexes.len();
        }
    }
    let (size_bytes, active_connections, charset) = match database_type {
        DatabaseType::Mysql => {
            let row = sqlx::query("SELECT SUM(data_length + index_length) AS size_bytes, (SELECT COUNT(*) FROM information_schema.PROCESSLIST) AS active_connections, DEFAULT_CHARACTER_SET_NAME AS charset FROM information_schema.SCHEMATA WHERE SCHEMA_NAME=?").bind(database).fetch_one(pool).await.ok();
            (
                row.as_ref()
                    .and_then(|row| row.try_get::<Option<i64>, _>("size_bytes").ok().flatten()),
                row.as_ref().and_then(|row| {
                    row.try_get::<Option<i64>, _>("active_connections")
                        .ok()
                        .flatten()
                }),
                row.as_ref()
                    .and_then(|row| row.try_get::<Option<String>, _>("charset").ok().flatten()),
            )
        }
        DatabaseType::Postgres => {
            let row = sqlx::query("SELECT pg_database_size(current_database()) AS size_bytes, (SELECT COUNT(*) FROM pg_stat_activity) AS active_connections, pg_encoding_to_char(encoding) AS charset FROM pg_database WHERE datname=current_database()").fetch_one(pool).await.ok();
            (
                row.as_ref()
                    .and_then(|row| row.try_get::<Option<i64>, _>("size_bytes").ok().flatten()),
                row.as_ref().and_then(|row| {
                    row.try_get::<Option<i64>, _>("active_connections")
                        .ok()
                        .flatten()
                }),
                row.as_ref()
                    .and_then(|row| row.try_get::<Option<String>, _>("charset").ok().flatten()),
            )
        }
        DatabaseType::Sqlite => {
            let size = std::fs::metadata(database)
                .ok()
                .map(|value| value.len() as i64);
            (size, None, Some("UTF-8".into()))
        }
    };
    Ok(DatabaseOverview {
        database: database.into(),
        database_type,
        version: database_version(pool, database_type)
            .await
            .unwrap_or_else(|_| "Unavailable".into()),
        table_count,
        view_count,
        index_count,
        size_bytes,
        schema: schema.map(str::to_string),
        tables,
        active_connections,
        charset,
    })
}

pub async fn get_table_data(
    pool: &AnyPool,
    database_type: DatabaseType,
    request: &TableDataRequest,
    enforce_readonly: bool,
) -> AppResult<TableDataResult> {
    let started = Instant::now();
    let metadata = get_table_metadata(
        pool,
        database_type,
        &request.database,
        request.schema.as_deref(),
        &request.table,
    )
    .await?;
    let known: Vec<&str> = metadata
        .columns
        .iter()
        .map(|column| column.name.as_str())
        .collect();
    if let Some(sort) = &request.sort {
        if !known.contains(&sort.column.as_str()) {
            return Err(AppError::validation("Unknown sort column"));
        }
    }
    for filter in &request.filters {
        if !known.contains(&filter.column.as_str()) {
            return Err(AppError::validation(format!(
                "Unknown filter column '{}'",
                filter.column
            )));
        }
    }
    let target = qualified_table(
        database_type,
        request.database.as_str(),
        request.schema.as_deref(),
        request.table.as_str(),
    );
    let mut conditions = Vec::new();
    let mut binds: Vec<String> = Vec::new();
    for filter in &request.filters {
        let column = quote_ident(&filter.column, database_type);
        match filter.operator {
            FilterOperator::IsNull => conditions.push(format!("{column} IS NULL")),
            FilterOperator::NotNull => conditions.push(format!("{column} IS NOT NULL")),
            FilterOperator::Eq => {
                conditions.push(format!("{column} = ?"));
                binds.push(filter.value.clone().unwrap_or_default());
            }
            FilterOperator::Neq => {
                conditions.push(format!("{column} <> ?"));
                binds.push(filter.value.clone().unwrap_or_default());
            }
            FilterOperator::Gt => {
                conditions.push(format!("{column} > ?"));
                binds.push(filter.value.clone().unwrap_or_default());
            }
            FilterOperator::Gte => {
                conditions.push(format!("{column} >= ?"));
                binds.push(filter.value.clone().unwrap_or_default());
            }
            FilterOperator::Lt => {
                conditions.push(format!("{column} < ?"));
                binds.push(filter.value.clone().unwrap_or_default());
            }
            FilterOperator::Lte => {
                conditions.push(format!("{column} <= ?"));
                binds.push(filter.value.clone().unwrap_or_default());
            }
            FilterOperator::Contains => {
                conditions.push(format!(
                    "LOWER(CAST({column} AS {})) LIKE LOWER(?)",
                    text_type(database_type)
                ));
                binds.push(format!("%{}%", filter.value.as_deref().unwrap_or("")));
            }
        }
    }
    if let Some(search) = request.search.as_deref().filter(|value| !value.is_empty()) {
        let term = format!("%{}%", search.to_lowercase());
        let mut search_conditions = Vec::new();
        for column in &metadata.columns {
            let quoted = quote_ident(&column.name, database_type);
            search_conditions.push(format!(
                "LOWER(CAST({quoted} AS {})) LIKE LOWER(?)",
                text_type(database_type)
            ));
            binds.push(term.clone());
        }
        if !search_conditions.is_empty() {
            conditions.push(format!("({})", search_conditions.join(" OR ")));
        }
    }
    let where_clause = if conditions.is_empty() {
        String::new()
    } else {
        format!(" WHERE {}", conditions.join(" AND "))
    };
    let count_sql = format!("SELECT COUNT(*) AS count FROM {target}{where_clause}");
    let mut count_query = sqlx::query(&count_sql);
    for bind in &binds {
        count_query = count_query.bind(bind);
    }
    let total = match count_query.fetch_one(pool).await {
        Ok(row) => row
            .try_get::<i64, _>(0)
            .ok()
            .map(|value| value.max(0) as u64),
        Err(_) => None,
    };
    let page_size = request.page_size.clamp(1, 1000);
    let page = request.page.max(1);
    let order = if let Some(sort) = &request.sort {
        let direction = match sort.direction {
            SortDirection::Asc => "ASC",
            SortDirection::Desc => "DESC",
        };
        format!(
            " ORDER BY {} {direction}",
            quote_ident(&sort.column, database_type)
        )
    } else {
        let primary: Vec<&str> = metadata
            .columns
            .iter()
            .filter(|column| column.primary_key)
            .map(|column| column.name.as_str())
            .collect();
        if !primary.is_empty() {
            format!(
                " ORDER BY {}",
                primary
                    .iter()
                    .map(|name| quote_ident(name, database_type))
                    .collect::<Vec<_>>()
                    .join(", ")
            )
        } else {
            let mut order = metadata
                .columns
                .first()
                .map(|column| quote_ident(&column.name, database_type))
                .unwrap_or_else(|| "1".into());
            order.push_str(" ASC");
            format!(" ORDER BY {order}")
        }
    };
    let data_sql = format!("SELECT * FROM {target}{where_clause}{order} LIMIT ? OFFSET ?");
    let mut query = sqlx::query(&data_sql);
    for bind in &binds {
        query = query.bind(bind);
    }
    query = query
        .bind(page_size as i64)
        .bind(((page - 1) * page_size) as i64);
    let rows = query.fetch_all(pool).await?;
    let columns: Vec<String> = rows
        .first()
        .map(|row| {
            row.columns()
                .iter()
                .map(|column| column.name().to_string())
                .collect()
        })
        .unwrap_or_else(|| {
            metadata
                .columns
                .iter()
                .map(|column| column.name.clone())
                .collect()
        });
    let data = rows
        .into_iter()
        .map(|row| {
            let mut values = serde_json::Map::new();
            for (index, column) in columns.iter().enumerate() {
                values.insert(column.clone(), decode_dynamic(&row, index));
            }
            DataRow { values }
        })
        .collect();
    Ok(TableDataResult {
        columns: metadata.columns,
        rows: data,
        total,
        page,
        page_size,
        duration_ms: started.elapsed().as_millis() as u64,
    })
}

pub async fn insert_row(
    pool: &AnyPool,
    database_type: DatabaseType,
    request: &RowMutationRequest,
    enforce_readonly: bool,
) -> AppResult<u64> {
    ensure_write_allowed(enforce_readonly, "insert")?;
    ensure_columns(
        pool,
        database_type,
        &request.database,
        request.schema.as_deref(),
        &request.table,
        request.values.keys().map(String::as_str),
    )
    .await?;
    if request.values.is_empty() {
        return Err(AppError::validation("At least one value is required"));
    }
    let target = qualified_table(
        database_type,
        &request.database,
        request.schema.as_deref(),
        &request.table,
    );
    let columns: Vec<&String> = request.values.keys().collect();
    let names = columns
        .iter()
        .map(|column| quote_ident(column, database_type))
        .collect::<Vec<_>>()
        .join(", ");
    let placeholders = vec!["?"; columns.len()].join(", ");
    let insert_sql = format!("INSERT INTO {target} ({names}) VALUES ({placeholders})");
    let query = sqlx::query(&insert_sql);
    let result = bind_values(query, request.values.values())
        .execute(pool)
        .await?;
    Ok(result.rows_affected())
}

pub async fn update_row(
    pool: &AnyPool,
    database_type: DatabaseType,
    request: &UpdateRowRequest,
    enforce_readonly: bool,
) -> AppResult<u64> {
    ensure_write_allowed(enforce_readonly, "update")?;
    if request.values.is_empty() || request.key_values.is_empty() {
        return Err(AppError::validation(
            "Values and row identity keys are required",
        ));
    }
    let metadata = get_table_metadata(
        pool,
        database_type,
        &request.database,
        request.schema.as_deref(),
        &request.table,
    )
    .await?;
    let primary_keys = metadata
        .columns
        .iter()
        .filter(|column| column.primary_key)
        .map(|column| column.name.as_str())
        .collect::<Vec<_>>();
    if primary_keys.is_empty()
        || !primary_keys
            .iter()
            .all(|key| request.key_values.contains_key(*key))
    {
        return Err(AppError::validation(
            "A complete primary key is required to update a row",
        ));
    }
    ensure_columns(
        pool,
        database_type,
        &request.database,
        request.schema.as_deref(),
        &request.table,
        request
            .values
            .keys()
            .chain(request.key_values.keys())
            .map(String::as_str),
    )
    .await?;
    let target = qualified_table(
        database_type,
        &request.database,
        request.schema.as_deref(),
        &request.table,
    );
    let assignments = request
        .values
        .keys()
        .map(|column| format!("{} = ?", quote_ident(column, database_type)))
        .collect::<Vec<_>>()
        .join(", ");
    let conditions = request
        .key_values
        .iter()
        .map(|(column, value)| match value {
            None => format!("{} IS NULL", quote_ident(column, database_type)),
            Some(_) => format!("{} = ?", quote_ident(column, database_type)),
        })
        .collect::<Vec<_>>()
        .join(" AND ");
    let query_text = format!("UPDATE {target} SET {assignments} WHERE {conditions}");
    let mut query = sqlx::query(&query_text);
    for value in request.values.values() {
        query = query.bind(value);
    }
    for value in request.key_values.values() {
        query = query.bind(value);
    }
    let result = query.execute(pool).await?;
    Ok(result.rows_affected())
}

pub async fn delete_rows(
    pool: &AnyPool,
    database_type: DatabaseType,
    request: &DeleteRowsRequest,
    enforce_readonly: bool,
) -> AppResult<u64> {
    ensure_write_allowed(enforce_readonly, "delete")?;
    if request.key_values.is_empty() {
        return Err(AppError::validation(
            "At least one row identity is required",
        ));
    }
    let metadata = get_table_metadata(
        pool,
        database_type,
        &request.database,
        request.schema.as_deref(),
        &request.table,
    )
    .await?;
    let primary_keys = metadata
        .columns
        .iter()
        .filter(|column| column.primary_key)
        .map(|column| column.name.as_str())
        .collect::<Vec<_>>();
    if primary_keys.is_empty() {
        return Err(AppError::validation(
            "A primary key is required for safe row deletion",
        ));
    }
    for keys in &request.key_values {
        if !primary_keys.iter().all(|key| keys.contains_key(*key)) {
            return Err(AppError::validation(
                "Every row identity must contain the complete primary key",
            ));
        }
        ensure_columns(
            pool,
            database_type,
            &request.database,
            request.schema.as_deref(),
            &request.table,
            keys.keys().map(String::as_str),
        )
        .await?;
    }
    let target = qualified_table(
        database_type,
        &request.database,
        request.schema.as_deref(),
        &request.table,
    );
    let mut affected = 0u64;
    let mut transaction = pool.begin().await?;
    for keys in &request.key_values {
        if keys.is_empty() {
            return Err(AppError::validation("Row identity keys cannot be empty"));
        }
        let conditions = keys
            .iter()
            .map(|(column, value)| match value {
                None => format!("{} IS NULL", quote_ident(column, database_type)),
                Some(_) => format!("{} = ?", quote_ident(column, database_type)),
            })
            .collect::<Vec<_>>()
            .join(" AND ");
        let delete_sql = format!("DELETE FROM {target} WHERE {conditions}");
        let mut query = sqlx::query(&delete_sql);
        for value in keys.values() {
            query = query.bind(value);
        }
        affected += query.execute(&mut *transaction).await?.rows_affected();
    }
    transaction.commit().await?;
    Ok(affected)
}

async fn ensure_columns<'a>(
    pool: &AnyPool,
    database_type: DatabaseType,
    database: &str,
    schema: Option<&str>,
    table: &str,
    columns: impl Iterator<Item = &'a str>,
) -> AppResult<()> {
    let requested: Vec<&str> = columns.collect();
    if requested.is_empty() {
        return Ok(());
    }
    let metadata = get_table_metadata(pool, database_type, database, schema, table).await?;
    for column in requested {
        if !metadata.columns.iter().any(|known| known.name == column) {
            return Err(AppError::validation(format!(
                "Column '{column}' does not exist on table '{table}'",
            )));
        }
    }
    Ok(())
}

fn ensure_write_allowed(readonly: bool, operation: &str) -> AppResult<()> {
    if readonly {
        Err(AppError::validation(format!(
            "Connection is read-only; {operation} is not allowed"
        )))
    } else {
        Ok(())
    }
}

fn bind_values<'a>(
    query: sqlx::query::Query<'a, sqlx::Any, <sqlx::Any as Database>::Arguments<'a>>,
    values: impl Iterator<Item = &'a Option<String>>,
) -> sqlx::query::Query<'a, sqlx::Any, <sqlx::Any as Database>::Arguments<'a>> {
    let mut query = query;
    for value in values {
        query = query.bind(value);
    }
    query
}

pub fn quote_ident(identifier: &str, database_type: DatabaseType) -> String {
    let quote = match database_type {
        DatabaseType::Mysql => "`",
        _ => "\"",
    };
    format!(
        "{quote}{}{quote}",
        identifier.replace(quote, &format!("{quote}{quote}"))
    )
}

pub fn qualified_table(
    database_type: DatabaseType,
    database: &str,
    schema: Option<&str>,
    table: &str,
) -> String {
    match database_type {
        DatabaseType::Sqlite => quote_ident(table, database_type),
        DatabaseType::Mysql => format!(
            "{}.{}",
            quote_ident(database, database_type),
            quote_ident(table, database_type)
        ),
        DatabaseType::Postgres => match schema {
            Some(schema) => format!(
                "{}.{}",
                quote_ident(schema, database_type),
                quote_ident(table, database_type)
            ),
            None => quote_ident(table, database_type),
        },
    }
}

fn text_type(database_type: DatabaseType) -> &'static str {
    match database_type {
        DatabaseType::Mysql => "CHAR",
        DatabaseType::Postgres => "TEXT",
        DatabaseType::Sqlite => "TEXT",
    }
}

pub fn decode_dynamic(row: &AnyRow, index: usize) -> serde_json::Value {
    use serde_json::Value;
    if let Ok(value) = row.try_get::<Option<String>, _>(index) {
        return value.map(Value::String).unwrap_or(Value::Null);
    }
    if let Ok(value) = row.try_get::<Option<i64>, _>(index) {
        return value
            .map(|value| Value::Number(value.into()))
            .unwrap_or(Value::Null);
    }
    if let Ok(value) = row.try_get::<Option<f64>, _>(index) {
        return value
            .and_then(|value| serde_json::Number::from_f64(value).map(Value::Number))
            .unwrap_or(Value::Null);
    }
    if let Ok(value) = row.try_get::<Option<bool>, _>(index) {
        return value.map(Value::Bool).unwrap_or(Value::Null);
    }
    if let Ok(value) = row.try_get::<Option<Vec<u8>>, _>(index) {
        return value
            .map(|value| {
                Value::String(base64::Engine::encode(
                    &base64::engine::general_purpose::STANDARD,
                    value,
                ))
            })
            .unwrap_or(Value::Null);
    }
    Value::Null
}

pub async fn export_table(
    pool: &AnyPool,
    database_type: DatabaseType,
    request: &ExportRequest,
) -> AppResult<ExportResult> {
    export::export_table(pool, database_type, request, false).await
}

pub async fn create_table(
    pool: &AnyPool,
    database_type: DatabaseType,
    request: &CreateTableRequest,
    readonly: bool,
) -> AppResult<()> {
    let sql = match database_type {
        DatabaseType::Sqlite => sqlite::create_table_sql(
            &request.database,
            &request.table,
            &request.columns,
            readonly,
        )?,
        DatabaseType::Mysql => ddl::mysql_create_table(
            &request.database,
            &request.table,
            &request.columns,
            readonly,
        )?,
        DatabaseType::Postgres => ddl::postgres_create_table(
            request.schema.as_deref().unwrap_or("public"),
            &request.table,
            &request.columns,
            readonly,
        )?,
    };
    sqlx::query(&sql).execute(pool).await?;
    Ok(())
}

pub async fn add_column(
    pool: &AnyPool,
    database_type: DatabaseType,
    request: &AddColumnRequest,
    readonly: bool,
) -> AppResult<()> {
    let sql = match database_type {
        DatabaseType::Sqlite => {
            sqlite::add_column_sql(&request.database, &request.table, &request.column, readonly)?
        }
        DatabaseType::Mysql => {
            ddl::mysql_add_column(&request.database, &request.table, &request.column, readonly)?
        }
        DatabaseType::Postgres => ddl::postgres_add_column(
            request.schema.as_deref().unwrap_or("public"),
            &request.table,
            &request.column,
            readonly,
        )?,
    };
    sqlx::query(&sql).execute(pool).await?;
    Ok(())
}

pub async fn create_index(
    pool: &AnyPool,
    database_type: DatabaseType,
    request: &CreateIndexRequest,
    readonly: bool,
) -> AppResult<()> {
    let sql = match database_type {
        DatabaseType::Sqlite => sqlite::create_index_sql(
            &request.table,
            &request.name,
            &request.columns,
            request.unique,
            readonly,
        )?,
        DatabaseType::Mysql => ddl::mysql_create_index(
            &request.database,
            &request.table,
            &request.name,
            &request.columns,
            request.unique,
            readonly,
        )?,
        DatabaseType::Postgres => ddl::postgres_create_index(
            request.schema.as_deref().unwrap_or("public"),
            &request.table,
            &request.name,
            &request.columns,
            request.unique,
            readonly,
        )?,
    };
    sqlx::query(&sql).execute(pool).await?;
    Ok(())
}

pub async fn drop_object(
    pool: &AnyPool,
    database_type: DatabaseType,
    request: &DropObjectRequest,
    readonly: bool,
) -> AppResult<()> {
    if !request.confirm {
        return Err(AppError::validation("Explicit confirmation is required"));
    }
    if readonly {
        return Err(AppError::validation(
            "Connection is read-only; object changes are not allowed",
        ));
    }
    ddl::validate_identifier(&request.name)?;
    let database = request.database.as_str();
    let schema = request
        .schema
        .as_deref()
        .unwrap_or(if database_type == DatabaseType::Mysql {
            database
        } else {
            "public"
        });
    let sql = match request.object_type {
        DropObjectType::Table => {
            ddl::validate_identifier(
                &request
                    .table
                    .clone()
                    .unwrap_or_else(|| request.name.clone()),
            )?;
            format!(
                "DROP TABLE {}",
                qualified_table(database_type, database, Some(schema), &request.name)
            )
        }
        DropObjectType::Column => {
            let table = request
                .table
                .as_deref()
                .ok_or_else(|| AppError::validation("Table is required"))?;
            format!(
                "ALTER TABLE {} DROP COLUMN {}",
                qualified_table(database_type, database, Some(schema), table),
                quote_ident(&request.name, database_type)
            )
        }
        DropObjectType::Index => {
            let table = request
                .table
                .as_deref()
                .ok_or_else(|| AppError::validation("Table is required"))?;
            match database_type {
                DatabaseType::Sqlite => {
                    format!("DROP INDEX {}", quote_ident(&request.name, database_type))
                }
                DatabaseType::Mysql => format!(
                    "DROP INDEX {} ON {}",
                    quote_ident(&request.name, database_type),
                    qualified_table(database_type, database, Some(schema), table)
                ),
                DatabaseType::Postgres => format!(
                    "DROP INDEX {}.{}",
                    quote_ident(schema, database_type),
                    quote_ident(&request.name, database_type)
                ),
            }
        }
    };
    sqlx::query(&sql).execute(pool).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quotes_identifiers_by_dialect() {
        assert_eq!(quote_ident("users", DatabaseType::Sqlite), "\"users\"");
        assert_eq!(quote_ident("a`b", DatabaseType::Mysql), "`a``b`");
        assert_eq!(quote_ident("a\"b", DatabaseType::Postgres), "\"a\"\"b\"");
    }

    #[test]
    fn sqlite_paths_survive_the_url_round_trip() {
        let directory = tempfile::tempdir().unwrap();
        let file = directory.path().join("my db.sqlite");
        std::fs::write(&file, b"").unwrap();
        let path = file.to_string_lossy().to_string();

        let url = sqlite_connection_url(&path, false).unwrap();
        let parsed = url::Url::parse(&url).unwrap();
        let options = sqlx::sqlite::SqliteConnectOptions::from_url(&parsed).unwrap();
        assert_eq!(options.get_filename().to_string_lossy(), path.replace('\\', "/"));
        assert!(url.contains("mode=rw"));

        let readonly = sqlite_connection_url(&path, true).unwrap();
        assert!(readonly.contains("mode=ro"));
        assert!(sqlite_connection_url("missing-file.db", false).is_err());
    }

    #[test]
    fn query_cancellation_tokens_are_scoped() {
        let sessions = SessionManager::default();
        let token = CancellationToken::new();
        sessions.register_query("query-one".into(), token.clone());
        assert!(sessions.cancel_query("query-one"));
        assert!(token.is_cancelled());
        assert!(!sessions.cancel_query("missing"));
        sessions.remove_query("query-one");
        assert!(!sessions.cancel_query("query-one"));
    }

    #[test]
    fn url_components_preserve_reserved_characters() {
        assert_eq!(encode_component("user+tag@example.com"), "user%2Btag%40example.com");
        assert_eq!(encode_component("p@ss:/?#% word"), "p%40ss%3A%2F%3F%23%25%20word");
        assert_eq!(encode_component("campus_media-test"), "campus_media-test");
    }
}
