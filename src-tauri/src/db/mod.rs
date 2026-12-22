pub(crate) mod commands;
mod ddl;
mod export;
mod mongo;
mod mysql;
mod mysql_rows;
mod oracle;
mod postgres;
mod postgres_rows;
mod query;
mod sqlite;
mod sqlserver;
pub(crate) mod tunnel;

#[cfg(all(test, feature = "live-tests"))]
pub use query::execute_sql;
pub use query::{execute_sql_cancellable, parse_statements, StatementKind};

use crate::error::{AppError, AppResult};
use crate::models::*;
use sqlx::any::{AnyConnectOptions, AnyRow};
use sqlx::mysql::{MySqlConnectOptions, MySqlPoolOptions};
#[cfg(all(test, feature = "live-tests"))]
use sqlx::Connection;
use sqlx::{
    Column, Database, Encode, Executor, IntoArguments, MySqlPool, Row, Type, TypeInfo, ValueRef,
};
use std::str::FromStr;
pub type AnyPool = sqlx::AnyPool;
use base64::Engine as _;
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Weak};
use std::time::Duration;
use std::time::Instant;
use tokio_util::sync::CancellationToken;

pub(super) struct QueryOutput {
    pub(super) columns: Vec<String>,
    pub(super) rows: Vec<serde_json::Map<String, serde_json::Value>>,
}

pub struct ActiveSession {
    pub stored: StoredConnection,
    runtime: StoredConnection,
    active_database: String,
    pools: HashMap<String, DatabasePool>,
    pub catalog: Vec<DatabaseInfo>,
    pub connected_at: chrono::DateTime<chrono::Utc>,
}

impl ActiveSession {
    pub async fn connect(
        stored: StoredConnection,
        password: Option<&str>,
        open_default: bool,
    ) -> AppResult<Self> {
        let runtime = tunnel::effective_connection(&stored, &stored.id, None).await?;
        let mut initial = runtime.clone();
        if !open_default
            && matches!(
                stored.database_type,
                DatabaseType::Mysql
                    | DatabaseType::Mariadb
                    | DatabaseType::Sqlserver
                    | DatabaseType::Mongodb
            )
        {
            initial.database.clear();
        }
        let initial_pool = build_pool(&initial, password, initial.readonly).await?;
        let catalog = list_databases(&initial_pool, initial.database_type, &stored.database).await;
        let mut session = Self {
            stored,
            runtime,
            active_database: String::new(),
            pools: HashMap::new(),
            catalog: Vec::new(),
            connected_at: chrono::Utc::now(),
        };
        if open_default && !initial.database.trim().is_empty() {
            let name = if initial.database_type == DatabaseType::Sqlite {
                "main".to_owned()
            } else {
                initial.database.clone()
            };
            session.catalog = catalog.unwrap_or_else(|_| {
                vec![DatabaseInfo {
                    name: name.clone(),
                    size_bytes: None,
                }]
            });
            session.insert_database(name, initial_pool);
        } else {
            initial_pool.close().await;
            session.catalog = catalog?;
        }
        Ok(session)
    }

    pub fn info(&self) -> SessionInfo {
        let mut connected_databases: Vec<_> = self.pools.keys().cloned().collect();
        connected_databases.sort_unstable();
        SessionInfo {
            connection_id: self.stored.id.clone(),
            database: self.active_database.clone(),
            active_database: self.active_database.clone(),
            connected_databases,
            database_type: self.stored.database_type,
            connected_at: self.connected_at,
        }
    }

    pub fn database_name<'a>(&self, name: &'a str) -> AppResult<&'a str> {
        if self.stored.database_type == DatabaseType::Sqlite {
            // Prior workspace snapshots can use the saved file path as the database name.
            return if name == "main" || name == self.stored.database {
                Ok("main")
            } else {
                Err(AppError::validation("SQLite 当前仅支持 main 数据库。"))
            };
        }
        if name.trim().is_empty() {
            return Err(AppError::validation("请选择已连接的数据库。"));
        }
        Ok(name)
    }

    pub fn runtime_connection(&self) -> &StoredConnection {
        &self.runtime
    }

    pub fn database(&self, name: Option<&str>) -> AppResult<DatabaseAccess> {
        let name = self.database_name(name.unwrap_or(&self.active_database))?;
        let pool = self
            .pools
            .get(name)
            .cloned()
            .ok_or_else(|| AppError::validation(format!("数据库「{name}」未连接。")))?;
        Ok(DatabaseAccess {
            pool,
            database: name.to_owned(),
            database_type: self.stored.database_type,
            readonly: self.stored.readonly,
            connection_name: self.stored.name.clone(),
        })
    }

    pub fn select_database(&mut self, name: &str) -> bool {
        if self.pools.contains_key(name) {
            self.active_database = name.to_owned();
            return true;
        }
        false
    }

    pub fn insert_database(&mut self, name: String, pool: DatabasePool) {
        self.active_database.clone_from(&name);
        self.pools.insert(name, pool);
    }

    pub fn remove_database(&mut self, name: &str) -> Option<DatabasePool> {
        let removed = self.pools.remove(name);
        if self.active_database == name {
            self.active_database = self.pools.keys().min().cloned().unwrap_or_default();
        }
        removed
    }

    pub async fn close(self) {
        for pool in self.pools.into_values() {
            pool.close().await;
        }
    }
}

pub struct DatabaseAccess {
    pub pool: DatabasePool,
    pub database: String,
    pub database_type: DatabaseType,
    pub readonly: bool,
    pub connection_name: String,
}

#[derive(Clone)]
pub enum DatabasePool {
    Any(AnyPool),
    Postgres {
        any: AnyPool,
        pg: sqlx::postgres::PgPool,
    },
    Mysql(MySqlPool),
    SqlServer(sqlserver::SqlServerPool),
    Oracle(oracle::OraclePool),
    Mongo(mongo::MongoPool),
}

impl DatabasePool {
    pub async fn close(&self) {
        match self {
            Self::Any(pool) => pool.close().await,
            Self::Postgres { any, pg } => {
                any.close().await;
                pg.close().await;
            }
            Self::Mysql(pool) => pool.close().await,
            Self::SqlServer(_) | Self::Oracle(_) | Self::Mongo(_) => {}
        }
    }

    fn any(&self) -> AppResult<&AnyPool> {
        match self {
            Self::Any(pool) | Self::Postgres { any: pool, .. } => Ok(pool),
            _ => Err(AppError::validation("Unexpected non-Any database connection")),
        }
    }

    fn mysql(&self) -> AppResult<&MySqlPool> {
        match self {
            Self::Mysql(pool) => Ok(pool),
            _ => Err(AppError::validation("Expected a MySQL connection")),
        }
    }

    fn sqlserver(&self) -> AppResult<&sqlserver::SqlServerPool> {
        match self {
            Self::SqlServer(pool) => Ok(pool),
            _ => Err(AppError::validation("Expected a SQL Server connection")),
        }
    }

    fn oracle(&self) -> AppResult<&oracle::OraclePool> {
        match self {
            Self::Oracle(pool) => Ok(pool),
            _ => Err(AppError::validation("Expected an Oracle connection")),
        }
    }

    fn mongo(&self) -> AppResult<&mongo::MongoPool> {
        match self {
            Self::Mongo(pool) => Ok(pool),
            _ => Err(AppError::validation("Expected a MongoDB connection")),
        }
    }

    #[cfg(all(test, feature = "live-tests"))]
    pub async fn select_mysql_database(
        &self,
        database: &str,
    ) -> AppResult<sqlx::pool::PoolConnection<sqlx::MySql>> {
        let pool = self.mysql()?;
        let mut connection = pool.acquire().await?;
        connection.clear_cached_statements().await?;
        let use_database = format!("USE {}", quote_ident(database, DatabaseType::Mysql));
        connection.execute(use_database.as_str()).await?;
        pool.set_connect_options(pool.connect_options().as_ref().clone().database(database));
        // The caller publishes the new database before allowing the next checkout.
        Ok(connection)
    }
}

#[derive(Default)]
pub struct SessionManager {
    sessions: HashMap<String, ActiveSession>,
    operations: HashMap<String, Weak<tokio::sync::Mutex<()>>>,
    queries: HashMap<String, ScopedQuery>,
}

struct ScopedQuery {
    connection_id: String,
    database: String,
    token: CancellationToken,
}

impl SessionManager {
    pub fn get(&self, id: &str) -> AppResult<&ActiveSession> {
        self.sessions
            .get(id)
            .ok_or_else(|| AppError::validation(format!("Connection '{id}' is not connected")))
    }

    pub fn get_mut(&mut self, id: &str) -> AppResult<&mut ActiveSession> {
        self.sessions
            .get_mut(id)
            .ok_or_else(|| AppError::validation(format!("Connection '{id}' is not connected")))
    }

    pub fn operation_lock(&mut self, id: &str) -> Arc<tokio::sync::Mutex<()>> {
        self.operations.retain(|_, lock| lock.strong_count() > 0);
        if let Some(lock) = self.operations.get(id).and_then(Weak::upgrade) {
            return lock;
        }
        let lock = Arc::new(tokio::sync::Mutex::new(()));
        self.operations.insert(id.to_owned(), Arc::downgrade(&lock));
        lock
    }

    pub fn insert(&mut self, session: ActiveSession) -> Option<ActiveSession> {
        self.cancel_scoped_queries(&session.stored.id, None);
        self.sessions.insert(session.stored.id.clone(), session)
    }

    pub fn remove(&mut self, id: &str) -> Option<ActiveSession> {
        self.cancel_scoped_queries(id, None);
        self.sessions.remove(id)
    }

    pub fn list(&self) -> Vec<SessionInfo> {
        self.sessions.values().map(ActiveSession::info).collect()
    }

    pub fn register_query(
        &mut self,
        query_id: String,
        connection_id: String,
        database: String,
        token: CancellationToken,
    ) -> AppResult<()> {
        if query_id.trim().is_empty() || self.queries.contains_key(&query_id) {
            return Err(AppError::validation("Query ID is empty or already active"));
        }
        self.queries.insert(
            query_id,
            ScopedQuery {
                connection_id,
                database,
                token,
            },
        );
        Ok(())
    }

    pub fn remove_query(&mut self, query_id: &str) {
        self.queries.remove(query_id);
    }

    pub fn cancel_query(&self, query_id: &str) -> bool {
        self.queries
            .get(query_id)
            .map(|query| {
                query.token.cancel();
                true
            })
            .unwrap_or(false)
    }

    pub fn cancel_scoped_queries(&self, connection_id: &str, database: Option<&str>) {
        for query in self.queries.values() {
            if query.connection_id == connection_id
                && database.is_none_or(|name| query.database == name)
            {
                query.token.cancel();
            }
        }
    }
}

pub async fn build_pool(
    stored: &StoredConnection,
    password: Option<&str>,
    readonly: bool,
) -> AppResult<DatabasePool> {
    let timeout = stored.connect_timeout_secs.unwrap_or(10).max(1);
    sqlx::any::install_default_drivers();
    let options: AnyConnectOptions = match stored.database_type {
        DatabaseType::Sqlite => {
            AnyConnectOptions::from_str(&sqlite_connection_url(&stored.database, readonly)?)?
        }
        DatabaseType::Mysql | DatabaseType::Mariadb => {
            let options = MySqlConnectOptions::from_str(&mysql_connection_url(stored, password))?;
            let pool = MySqlPoolOptions::new()
                .max_connections(1)
                .acquire_timeout(Duration::from_secs(timeout))
                .connect_with(options)
                .await?;
            return Ok(DatabasePool::Mysql(pool));
        }
        DatabaseType::Sqlserver => {
            return Ok(DatabasePool::SqlServer(
                sqlserver::connect(stored, password, timeout).await?,
            ));
        }
        DatabaseType::Oracle => {
            return Ok(DatabasePool::Oracle(
                oracle::connect(stored, password, timeout).await?,
            ));
        }
        DatabaseType::Mongodb => {
            return Ok(DatabasePool::Mongo(
                mongo::connect(stored, password, timeout).await?,
            ));
        }
        DatabaseType::Postgres => {
            let any = sqlx::any::AnyPoolOptions::new()
                .max_connections(5)
                .acquire_timeout(Duration::from_secs(timeout))
                .connect_with(AnyConnectOptions::from_str(&postgres_connection_url(
                    stored, password,
                )?)?)
                .await?;
            let mut pg_options = sqlx::postgres::PgConnectOptions::new()
                .host(stored.host.as_deref().unwrap_or("127.0.0.1"))
                .port(stored.port.unwrap_or(5432))
                .username(stored.username.as_deref().unwrap_or("postgres"))
                .application_name("YBox");
            if !stored.database.trim().is_empty() {
                pg_options = pg_options.database(stored.database.trim());
            }
            if let Some(password) = password {
                pg_options = pg_options.password(password);
            }
            pg_options = match stored.ssl_mode.as_deref() {
                None | Some("prefer" | "preferred") => {
                    pg_options.ssl_mode(sqlx::postgres::PgSslMode::Prefer)
                }
                Some("disable" | "disabled") => {
                    pg_options.ssl_mode(sqlx::postgres::PgSslMode::Disable)
                }
                Some("require" | "required") => {
                    pg_options.ssl_mode(sqlx::postgres::PgSslMode::Require)
                }
                Some("verify-ca" | "verify_ca") => {
                    pg_options.ssl_mode(sqlx::postgres::PgSslMode::VerifyCa)
                }
                Some("verify-full" | "verify_identity" | "verify-identity") => {
                    pg_options.ssl_mode(sqlx::postgres::PgSslMode::VerifyFull)
                }
                Some(other) => {
                    any.close().await;
                    return Err(AppError::validation(format!(
                        "Unsupported SSL mode: {other}"
                    )));
                }
            };
            let pg = match sqlx::postgres::PgPoolOptions::new()
                .max_connections(5)
                .acquire_timeout(Duration::from_secs(timeout))
                .connect_with(pg_options)
                .await
            {
                Ok(pg) => pg,
                Err(error) => {
                    any.close().await;
                    return Err(error.into());
                }
            };
            return Ok(DatabasePool::Postgres { any, pg });
        }
    };
    let pool = sqlx::any::AnyPoolOptions::new()
        .max_connections(5)
        .acquire_timeout(Duration::from_secs(timeout))
        .connect_with(options)
        .await?;
    Ok(DatabasePool::Any(pool))
}

fn mysql_connection_url(stored: &StoredConnection, password: Option<&str>) -> String {
    let host = stored.host.as_deref().unwrap_or("127.0.0.1");
    let host = if host.parse::<std::net::Ipv6Addr>().is_ok() {
        format!("[{host}]")
    } else {
        host.to_string()
    };
    let username = encode_component(stored.username.as_deref().unwrap_or("root"));
    let secret = encode_component(password.unwrap_or(""));
    let port = stored.port.unwrap_or(3306);
    let timeout = stored.connect_timeout_secs.unwrap_or(10).max(1);
    let ssl_mode = match stored.ssl_mode.as_deref().unwrap_or("preferred") {
        "prefer" => "preferred",
        "disable" => "disabled",
        "require" => "required",
        "verify-ca" => "verify_ca",
        "verify-full" | "verify-identity" => "verify_identity",
        other => other,
    };
    let database_path = if stored.database.trim().is_empty() {
        String::new()
    } else {
        format!("/{}", encode_component(&stored.database))
    };
    format!("mysql://{username}:{secret}@{host}:{port}{database_path}?ssl-mode={ssl_mode}&connect-timeout={timeout}s")
}

fn postgres_connection_url(stored: &StoredConnection, password: Option<&str>) -> AppResult<String> {
    let host = stored.host.as_deref().unwrap_or("127.0.0.1");
    let host = if host.parse::<std::net::Ipv6Addr>().is_ok() {
        format!("[{host}]")
    } else {
        host.to_string()
    };
    let username = encode_component(stored.username.as_deref().unwrap_or("postgres"));
    let credentials = match password {
        Some(password) => format!("{username}:{}", encode_component(password)),
        None => username,
    };
    let port = stored.port.unwrap_or(5432);
    let database = if stored.database.trim().is_empty() {
        String::new()
    } else {
        format!("/{}", encode_component(stored.database.trim()))
    };
    let ssl_mode = match stored.ssl_mode.as_deref() {
        None | Some("prefer" | "preferred") => "prefer",
        Some("disable" | "disabled") => "disable",
        Some("require" | "required") => "require",
        Some("verify-ca" | "verify_ca") => "verify-ca",
        Some("verify-full" | "verify_identity" | "verify-identity") => "verify-full",
        Some(other) => {
            return Err(AppError::validation(format!(
                "Unsupported SSL mode: {other}"
            )))
        }
    };
    Ok(format!(
        "postgres://{credentials}@{host}:{port}{database}?sslmode={ssl_mode}&application_name=YBox"
    ))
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

pub async fn database_version(
    pool: &DatabasePool,
    database_type: DatabaseType,
) -> AppResult<String> {
    let sql = match database_type {
        DatabaseType::Mysql | DatabaseType::Mariadb => {
            return Ok(sqlx::query_scalar("SELECT VERSION()")
                .fetch_one(pool.mysql()?)
                .await?);
        }
        DatabaseType::Sqlserver => return sqlserver::version(pool.sqlserver()?).await,
        DatabaseType::Oracle => return oracle::version(pool.oracle()?).await,
        DatabaseType::Mongodb => return mongo::version(pool.mongo()?).await,
        DatabaseType::Postgres => "SHOW server_version",
        DatabaseType::Sqlite => "SELECT sqlite_version() AS version",
    };
    let row = sqlx::query(sql).fetch_one(pool.any()?).await?;
    Ok(row
        .try_get::<String, _>(0)
        .unwrap_or_else(|_| "Unknown".to_string()))
}

pub async fn list_databases(
    pool: &DatabasePool,
    database_type: DatabaseType,
    sqlite_file: &str,
) -> AppResult<Vec<DatabaseInfo>> {
    let sql = match database_type {
        DatabaseType::Mysql | DatabaseType::Mariadb => {
            return mysql::list_databases(pool.mysql()?).await
        }
        DatabaseType::Sqlserver => return sqlserver::list_databases(pool.sqlserver()?).await,
        DatabaseType::Oracle => return oracle::list_databases(pool.oracle()?, sqlite_file).await,
        DatabaseType::Mongodb => return mongo::list_databases(pool.mongo()?).await,
        DatabaseType::Postgres => {
            "SELECT datname::text AS name,
                    CASE WHEN has_database_privilege(datname, 'CONNECT')
                         THEN pg_database_size(datname) END AS size_bytes
               FROM pg_database WHERE datistemplate = false ORDER BY datname"
        }
        DatabaseType::Sqlite => "SELECT 'main' AS name, 0 AS size_bytes",
    };
    let rows = sqlx::query(sql).fetch_all(pool.any()?).await?;
    rows.iter()
        .map(|row| {
            Ok(DatabaseInfo {
                name: row.try_get("name")?,
                size_bytes: row
                    .try_get::<Option<i64>, _>("size_bytes")
                    .ok()
                    .flatten()
                    .or_else(|| {
                        if database_type == DatabaseType::Sqlite {
                            std::fs::metadata(sqlite_file)
                                .ok()
                                .map(|value| value.len() as i64)
                        } else {
                            None
                        }
                    }),
            })
        })
        .collect()
}

pub async fn list_schemas(
    pool: &DatabasePool,
    database_type: DatabaseType,
    active_database: &str,
) -> AppResult<Vec<SchemaInfo>> {
    match database_type {
        DatabaseType::Postgres => {
            let rows = sqlx::query("SELECT nspname::text AS name, pg_get_userbyid(nspowner)::text AS owner FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema' ORDER BY nspname").fetch_all(pool.any()?).await?;
            rows.iter()
                .map(|row| {
                    Ok(SchemaInfo {
                        name: row.try_get("name")?,
                        owner: row.try_get("owner")?,
                    })
                })
                .collect()
        }
        DatabaseType::Mysql | DatabaseType::Mariadb => {
            mysql::list_schemas(pool.mysql()?, active_database).await
        }
        DatabaseType::Sqlserver => sqlserver::list_schemas(pool.sqlserver()?).await,
        DatabaseType::Oracle => oracle::list_schemas(pool.oracle()?).await,
        DatabaseType::Mongodb => mongo::list_schemas().await,
        DatabaseType::Sqlite => Ok(vec![SchemaInfo {
            name: "main".into(),
            owner: None,
        }]),
    }
}

pub async fn list_tables(
    pool: &DatabasePool,
    database_type: DatabaseType,
    database: &str,
    schema: Option<&str>,
) -> AppResult<Vec<TableSummary>> {
    match database_type {
        DatabaseType::Sqlite => sqlite::list_tables(pool.any()?, database).await,
        DatabaseType::Mysql | DatabaseType::Mariadb => {
            mysql::list_tables(pool.mysql()?, database, schema).await
        }
        DatabaseType::Postgres => postgres::list_tables(pool.any()?, database, schema).await,
        DatabaseType::Sqlserver => sqlserver::list_tables(pool.sqlserver()?, schema).await,
        DatabaseType::Oracle => oracle::list_tables(pool.oracle()?, schema).await,
        DatabaseType::Mongodb => mongo::list_tables(pool.mongo()?, database).await,
    }
}

pub async fn get_table_metadata(
    pool: &DatabasePool,
    database_type: DatabaseType,
    database: &str,
    schema: Option<&str>,
    table: &str,
) -> AppResult<TableMetadata> {
    match database_type {
        DatabaseType::Sqlite => sqlite::get_table_metadata(pool.any()?, database, table).await,
        DatabaseType::Mysql | DatabaseType::Mariadb => {
            mysql::get_table_metadata(pool.mysql()?, database, schema, table).await
        }
        DatabaseType::Postgres => {
            postgres::get_table_metadata(pool.any()?, database, schema, table).await
        }
        DatabaseType::Sqlserver => {
            sqlserver::get_table_metadata(pool.sqlserver()?, database, schema, table).await
        }
        DatabaseType::Oracle => {
            oracle::get_table_metadata(pool.oracle()?, database, schema, table).await
        }
        DatabaseType::Mongodb => mongo::get_table_metadata(pool.mongo()?, database, table).await,
    }
}

pub async fn get_object_counts(
    pool: &DatabasePool,
    database_type: DatabaseType,
    database: &str,
    schema: Option<&str>,
) -> AppResult<DatabaseObjectCounts> {
    if database_type == DatabaseType::Mongodb {
        return mongo::get_object_counts(pool.mongo()?, database).await;
    }
    let tables = list_tables(pool, database_type, database, schema).await?;
    Ok(match database_type {
        DatabaseType::Mysql | DatabaseType::Mariadb => {
            mysql::get_object_counts(pool.mysql()?, database, &tables).await?
        }
        DatabaseType::Postgres => postgres::get_object_counts(pool.any()?, schema, &tables).await?,
        DatabaseType::Sqlite => sqlite::get_object_counts(pool.any()?, &tables).await?,
        DatabaseType::Sqlserver => {
            sqlserver::get_object_counts(pool.sqlserver()?, schema, &tables).await?
        }
        DatabaseType::Oracle => oracle::get_object_counts(pool.oracle()?, schema, &tables).await?,
        DatabaseType::Mongodb => unreachable!("handled above"),
    })
}

pub async fn get_er_model(
    pool: &DatabasePool,
    database_type: DatabaseType,
    database: &str,
    schema: Option<&str>,
) -> AppResult<ErModel> {
    if database_type == DatabaseType::Mongodb {
        return Ok(ErModel {
            database: database.to_string(),
            schema: None,
            tables: Vec::new(),
        });
    }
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
    pool: &DatabasePool,
    database_type: DatabaseType,
    database: &str,
    schema: Option<&str>,
) -> AppResult<DatabaseOverview> {
    let tables = list_tables(pool, database_type, database, schema).await?;
    let table_count = tables
        .iter()
        .filter(|table| matches!(table.kind.as_str(), "BASE TABLE" | "TABLE" | "COLLECTION"))
        .count();
    let view_count = tables.iter().filter(|table| table.kind == "VIEW").count();
    let mut index_count = 0usize;
    if database_type == DatabaseType::Sqlserver {
        index_count = sqlserver::index_count(pool.sqlserver()?, schema)
            .await
            .unwrap_or(0);
    } else if database_type == DatabaseType::Oracle {
        index_count = oracle::index_count(pool.oracle()?, schema)
            .await
            .unwrap_or(0);
    } else if database_type != DatabaseType::Mongodb {
        for table in &tables {
            if let Ok(metadata) =
                get_table_metadata(pool, database_type, database, schema, &table.name).await
            {
                index_count += metadata.indexes.len();
            }
        }
    }
    let (size_bytes, active_connections, charset) = match database_type {
        DatabaseType::Mysql | DatabaseType::Mariadb => {
            mysql::overview_metrics(pool.mysql()?, database).await
        }
        DatabaseType::Sqlserver => sqlserver::overview_metrics(pool.sqlserver()?).await,
        DatabaseType::Oracle => oracle::overview_metrics(pool.oracle()?).await,
        DatabaseType::Mongodb => mongo::overview_metrics(pool.mongo()?, database).await,
        DatabaseType::Postgres => {
            let row = sqlx::query("SELECT pg_database_size(current_database()) AS size_bytes, (SELECT COUNT(*) FROM pg_stat_activity) AS active_connections, pg_encoding_to_char(encoding) AS charset FROM pg_database WHERE datname=current_database()").fetch_one(pool.any()?).await.ok();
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
            let file = sqlx::query_scalar::<_, String>(
                "SELECT file FROM pragma_database_list WHERE name='main'",
            )
            .fetch_optional(pool.any()?)
            .await?;
            let size = file
                .and_then(|path| std::fs::metadata(path).ok())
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

struct TableQueryPlan {
    metadata: TableMetadata,
    target: String,
    where_clause: String,
    binds: Vec<String>,
    order: String,
    projection: String,
}

async fn build_table_query(
    pool: &DatabasePool,
    database_type: DatabaseType,
    request: &TableDataRequest,
) -> AppResult<TableQueryPlan> {
    let metadata = get_table_metadata(
        pool,
        database_type,
        &request.database,
        request.schema.as_deref(),
        &request.table,
    )
    .await?;
    if let Some(sort) = &request.sort {
        table_column(&metadata, &sort.column)?;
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
        let info = table_column(&metadata, &filter.column)?;
        let column = quote_ident(&filter.column, database_type);
        let index = binds.len() + 1;
        let value = filter.value.as_deref().unwrap_or_default();
        let operator = match filter.operator {
            FilterOperator::IsNull => {
                conditions.push(format!("{column} IS NULL"));
                continue;
            }
            FilterOperator::NotNull => {
                conditions.push(format!("{column} IS NOT NULL"));
                continue;
            }
            FilterOperator::Contains => {
                conditions.push(contains_condition(database_type, &column, index));
                binds.push(format!("%{value}%"));
                continue;
            }
            FilterOperator::Eq => "=",
            FilterOperator::Neq => "<>",
            FilterOperator::Gt => ">",
            FilterOperator::Gte => ">=",
            FilterOperator::Lt => "<",
            FilterOperator::Lte => "<=",
        };
        let parameter = column_parameter(database_type, index, info);
        conditions.push(format!("{column} {operator} {parameter}"));
        binds.push(value.to_owned());
    }
    if let Some(search) = request.search.as_deref().filter(|value| !value.is_empty()) {
        let term = format!("%{}%", search.to_lowercase());
        let mut search_conditions = Vec::new();
        for column in &metadata.columns {
            if matches!(
                database_type,
                DatabaseType::Oracle | DatabaseType::Sqlserver
            ) && is_binary_column(database_type, column)
            {
                continue;
            }
            let quoted = quote_ident(&column.name, database_type);
            search_conditions.push(contains_condition(database_type, &quoted, binds.len() + 1));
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
    let order = if let Some(sort) = &request.sort {
        let direction = match sort.direction {
            SortDirection::Asc => "ASC",
            SortDirection::Desc => "DESC",
        };
        format!(
            " ORDER BY ybox_row.{} {direction}",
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
                    .map(|name| format!("ybox_row.{}", quote_ident(name, database_type)))
                    .collect::<Vec<_>>()
                    .join(", ")
            )
        } else {
            let mut order = metadata
                .columns
                .first()
                .map(|column| format!("ybox_row.{}", quote_ident(&column.name, database_type)))
                .unwrap_or_else(|| "1".into());
            order.push_str(" ASC");
            format!(" ORDER BY {order}")
        }
    };
    let projection = if database_type == DatabaseType::Postgres && !metadata.columns.is_empty() {
        postgres::table_projection(&metadata.columns)
    } else {
        "*".into()
    };
    Ok(TableQueryPlan {
        metadata,
        target,
        where_clause,
        binds,
        order,
        projection,
    })
}

fn table_select_sql(
    database_type: DatabaseType,
    plan: &TableQueryPlan,
    limit: usize,
    offset: i64,
) -> String {
    let alias = if database_type == DatabaseType::Oracle {
        " "
    } else {
        " AS "
    };
    let page = match database_type {
        DatabaseType::Sqlserver | DatabaseType::Oracle => {
            format!(" OFFSET {offset} ROWS FETCH NEXT {limit} ROWS ONLY")
        }
        _ => format!(" LIMIT {limit} OFFSET {offset}"),
    };
    format!(
        "SELECT {} FROM {}{}ybox_row{}{}{}",
        plan.projection, plan.target, alias, plan.where_clause, plan.order, page
    )
}

pub async fn get_table_data(
    pool: &DatabasePool,
    database_type: DatabaseType,
    request: &TableDataRequest,
    _enforce_readonly: bool,
) -> AppResult<TableDataResult> {
    if database_type == DatabaseType::Mongodb {
        return mongo::get_table_data(pool.mongo()?, request).await;
    }
    let started = Instant::now();
    let plan = build_table_query(pool, database_type, request).await?;
    let count_sql = format!(
        "SELECT COUNT(*) AS count FROM {}{}",
        plan.target, plan.where_clause
    );
    let binds: Vec<_> = plan
        .binds
        .iter()
        .map(|value| Some(value.as_str()))
        .collect();
    let total = pool.count_rows(&count_sql, &binds).await;
    let page_size = request.page_size.clamp(1, 1000);
    let page = request.page.max(1);
    let offset = (page - 1).saturating_mul(page_size);
    let offset =
        i64::try_from(offset).map_err(|_| AppError::validation("Page offset is too large"))?;
    let data_sql = table_select_sql(database_type, &plan, page_size as usize, offset);
    let result = pool
        .fetch_rows(&data_sql, &binds, None, page_size as usize)
        .await?;
    Ok(TableDataResult {
        columns: plan.metadata.columns,
        rows: result
            .rows
            .into_iter()
            .map(|values| DataRow { values })
            .collect(),
        total,
        page,
        page_size,
        duration_ms: started.elapsed().as_millis() as u64,
    })
}

pub async fn export_table_rows(
    pool: &DatabasePool,
    database_type: DatabaseType,
    request: &TableDataRequest,
) -> AppResult<(
    Vec<ColumnInfo>,
    Vec<serde_json::Map<String, serde_json::Value>>,
)> {
    if database_type == DatabaseType::Mongodb {
        return mongo::export_rows(pool.mongo()?, request).await;
    }
    let plan = build_table_query(pool, database_type, request).await?;
    let binds: Vec<_> = plan
        .binds
        .iter()
        .map(|value| Some(value.as_str()))
        .collect();
    let data_sql = table_select_sql(database_type, &plan, 100_001, 0);
    let result = pool.fetch_rows(&data_sql, &binds, None, 100_001).await?;
    if result.rows.len() > 100_000 {
        return Err(AppError::validation(
            "Export exceeds 100,000 rows. Add a filter to reduce the result.",
        ));
    }
    Ok((plan.metadata.columns, result.rows))
}

pub async fn insert_row(
    pool: &DatabasePool,
    database_type: DatabaseType,
    request: &RowMutationRequest,
    enforce_readonly: bool,
) -> AppResult<u64> {
    ensure_write_allowed(enforce_readonly, "insert")?;
    if database_type == DatabaseType::Mongodb {
        return mongo::insert_row(pool.mongo()?, request, false).await;
    }
    let metadata = get_table_metadata(
        pool,
        database_type,
        &request.database,
        request.schema.as_deref(),
        &request.table,
    )
    .await?;
    if !metadata.capabilities.insert {
        return Err(AppError::validation("Object does not support insert"));
    }
    if request.values.is_empty() {
        return Err(AppError::validation("At least one value is required"));
    }
    let target = qualified_table(
        database_type,
        &request.database,
        request.schema.as_deref(),
        &request.table,
    );
    // Older clients submitted null for generated fields. Keep intentional NULLs elsewhere.
    let columns: Vec<&String> = request
        .values
        .iter()
        .filter_map(|(name, value)| {
            let generated = value.is_none()
                && metadata.columns.iter().any(|c| {
                    c.name == *name
                        && (c.auto_increment
                            || c.default_value
                                .as_deref()
                                .is_some_and(|d| d.to_ascii_lowercase().starts_with("nextval(")))
                });
            (!generated).then_some(name)
        })
        .collect();
    if columns.is_empty() {
        if database_type == DatabaseType::Oracle {
            return Err(AppError::validation("Oracle 插入至少需要一个字段值"));
        }
        let defaults = if database_type.is_mysql_family() {
            "() VALUES ()"
        } else {
            "DEFAULT VALUES"
        };
        return pool
            .execute(&format!("INSERT INTO {target} {defaults}"), &[])
            .await;
    }
    let names = columns
        .iter()
        .map(|column| quote_ident(column, database_type))
        .collect::<Vec<_>>()
        .join(", ");
    let mut placeholders = Vec::with_capacity(columns.len());
    let mut values: Vec<Option<&str>> = Vec::with_capacity(columns.len());
    for column in &columns {
        let info = table_column(&metadata, column)?;
        let value = request.values[*column].as_deref();
        if is_binary_column(database_type, info) {
            placeholders.push(binary_literal(database_type, value)?);
        } else {
            values.push(value);
            placeholders.push(column_parameter(database_type, values.len(), info));
        }
    }
    let insert_sql = format!(
        "INSERT INTO {target} ({names}) VALUES ({})",
        placeholders.join(", ")
    );
    pool.execute(&insert_sql, &values).await
}

pub async fn update_row(
    pool: &DatabasePool,
    database_type: DatabaseType,
    request: &UpdateRowRequest,
    enforce_readonly: bool,
) -> AppResult<u64> {
    ensure_write_allowed(enforce_readonly, "update")?;
    if database_type == DatabaseType::Mongodb {
        return mongo::update_row(pool.mongo()?, request, false).await;
    }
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
    if !metadata.capabilities.update {
        return Err(AppError::validation("Object does not support update"));
    }
    let target = qualified_table(
        database_type,
        &request.database,
        request.schema.as_deref(),
        &request.table,
    );
    let mut assignments = Vec::with_capacity(request.values.len());
    let mut values: Vec<Option<&str>> = Vec::with_capacity(request.values.len());
    for (column, value) in &request.values {
        let info = table_column(&metadata, column)?;
        let parameter = if is_binary_column(database_type, info) {
            binary_literal(database_type, value.as_deref())?
        } else {
            values.push(value.as_deref());
            column_parameter(database_type, values.len(), info)
        };
        assignments.push(format!(
            "{} = {parameter}",
            quote_ident(column, database_type)
        ));
    }
    let assignments = assignments.join(", ");
    let conditions = row_conditions(&metadata, database_type, &request.key_values, &mut values)?;
    let query_text = format!("UPDATE {target} SET {assignments} WHERE {conditions}");
    pool.execute_row_changes(&[(query_text, values)]).await
}

pub async fn delete_rows(
    pool: &DatabasePool,
    database_type: DatabaseType,
    request: &DeleteRowsRequest,
    enforce_readonly: bool,
) -> AppResult<u64> {
    ensure_write_allowed(enforce_readonly, "delete")?;
    if database_type == DatabaseType::Mongodb {
        return mongo::delete_rows(pool.mongo()?, request, false).await;
    }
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
    if !metadata.capabilities.delete {
        return Err(AppError::validation("Object does not support delete"));
    }
    let target = qualified_table(
        database_type,
        &request.database,
        request.schema.as_deref(),
        &request.table,
    );
    let mut statements = Vec::with_capacity(request.key_values.len());
    for keys in &request.key_values {
        let mut values = Vec::new();
        let conditions = row_conditions(&metadata, database_type, keys, &mut values)?;
        let delete_sql = format!("DELETE FROM {target} WHERE {conditions}");
        statements.push((delete_sql, values));
    }
    pool.execute_row_changes(&statements).await
}

fn row_conditions<'a>(
    metadata: &TableMetadata,
    database_type: DatabaseType,
    keys: &'a BTreeMap<String, Option<String>>,
    values: &mut Vec<Option<&'a str>>,
) -> AppResult<String> {
    let mut primary = metadata
        .columns
        .iter()
        .filter(|column| column.primary_key)
        .peekable();
    if primary.peek().is_none()
        || !primary.all(|column| matches!(keys.get(&column.name), Some(Some(_))))
    {
        return Err(AppError::validation(
            "A complete, non-NULL primary key is required to modify a row",
        ));
    }
    let conditions = keys
        .iter()
        .map(|(column, value)| {
            let info = table_column(metadata, column)?;
            let name = quote_ident(column, database_type);
            let Some(value) = value else {
                return Ok(format!("{name} IS NULL"));
            };
            if is_binary_column(database_type, info) {
                return Ok(format!(
                    "{name} = {}",
                    binary_literal(database_type, Some(value.as_str()))?
                ));
            }
            let parameter = column_parameter(database_type, values.len() + 1, info);
            values.push(Some(value.as_str()));
            Ok(format!("{name} = {parameter}"))
        })
        .collect::<AppResult<Vec<_>>>()?;
    Ok(conditions.join(" AND "))
}

fn table_column<'a>(metadata: &'a TableMetadata, name: &str) -> AppResult<&'a ColumnInfo> {
    metadata
        .columns
        .iter()
        .find(|column| column.name == name)
        .ok_or_else(|| {
            AppError::validation(format!(
                "Column '{name}' does not exist on table '{}'",
                metadata.name
            ))
        })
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

fn bound_query<'a, DB: Database>(
    sql: &'a str,
    values: &[Option<&'a str>],
) -> sqlx::query::Query<'a, DB, DB::Arguments<'a>>
where
    Option<&'a str>: Encode<'a, DB> + Type<DB>,
{
    let mut query = sqlx::query(sql);
    for value in values {
        query = query.bind(*value);
    }
    query
}

async fn execute_batch<DB: Database>(
    pool: &sqlx::Pool<DB>,
    statements: &[(String, Vec<Option<&str>>)],
    affected_rows: impl Fn(DB::QueryResult) -> u64,
) -> AppResult<u64>
where
    for<'a> Option<&'a str>: Encode<'a, DB> + Type<DB>,
    for<'a> &'a mut DB::Connection: Executor<'a, Database = DB>,
    for<'a> DB::Arguments<'a>: IntoArguments<'a, DB>,
{
    let mut affected = 0;
    let mut transaction = pool.begin().await?;
    for (sql, values) in statements {
        let changed = affected_rows(bound_query(sql, values).execute(&mut *transaction).await?);
        if changed > 1 {
            transaction.rollback().await?;
            return Err(AppError::validation(
                "Row identity matched more than one record",
            ));
        }
        affected += changed;
    }
    transaction.commit().await?;
    Ok(affected)
}

pub fn quote_ident(identifier: &str, database_type: DatabaseType) -> String {
    match database_type {
        DatabaseType::Mysql | DatabaseType::Mariadb => {
            format!("`{}`", identifier.replace('`', "``"))
        }
        DatabaseType::Sqlserver => format!("[{}]", identifier.replace(']', "]]")),
        _ => format!("\"{}\"", identifier.replace('"', "\"\"")),
    }
}

pub fn qualified_table(
    database_type: DatabaseType,
    database: &str,
    schema: Option<&str>,
    table: &str,
) -> String {
    match database_type {
        DatabaseType::Sqlite | DatabaseType::Mongodb => quote_ident(table, database_type),
        DatabaseType::Mysql | DatabaseType::Mariadb => format!(
            "{}.{}",
            quote_ident(database, database_type),
            quote_ident(table, database_type)
        ),
        DatabaseType::Postgres => format!(
            "{}.{}",
            quote_ident(
                schema
                    .filter(|value| !value.trim().is_empty())
                    .unwrap_or("public"),
                database_type
            ),
            quote_ident(table, database_type)
        ),
        DatabaseType::Sqlserver => {
            let schema = schema
                .filter(|value| !value.trim().is_empty())
                .unwrap_or("dbo");
            if database.trim().is_empty() {
                format!(
                    "{}.{}",
                    quote_ident(schema, database_type),
                    quote_ident(table, database_type)
                )
            } else {
                format!(
                    "{}.{}.{}",
                    quote_ident(database, database_type),
                    quote_ident(schema, database_type),
                    quote_ident(table, database_type)
                )
            }
        }
        DatabaseType::Oracle => match schema.filter(|value| !value.trim().is_empty()) {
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
        DatabaseType::Mysql | DatabaseType::Mariadb => "CHAR",
        DatabaseType::Sqlserver => "NVARCHAR(MAX)",
        DatabaseType::Postgres | DatabaseType::Sqlite => "TEXT",
        DatabaseType::Oracle => "VARCHAR2(4000)",
        DatabaseType::Mongodb => "TEXT",
    }
}

fn parameter(database_type: DatabaseType, index: usize) -> String {
    match database_type {
        DatabaseType::Postgres => format!("${index}"),
        DatabaseType::Sqlserver => format!("@P{index}"),
        DatabaseType::Oracle => format!(":{index}"),
        _ => "?".into(),
    }
}

fn column_parameter(database_type: DatabaseType, index: usize, column: &ColumnInfo) -> String {
    let parameter = parameter(database_type, index);
    if let Some(data_type) = &column.postgres_bind_type {
        // The type is returned by PostgreSQL's format_type, without a length or precision modifier.
        format!("CAST({parameter}::text AS {data_type})")
    } else {
        parameter
    }
}

fn is_binary_column(database_type: DatabaseType, column: &ColumnInfo) -> bool {
    let data_type = column.data_type.trim().to_ascii_uppercase();
    match database_type {
        DatabaseType::Mysql | DatabaseType::Mariadb => matches!(
            data_type.as_str(),
            "BINARY" | "VARBINARY" | "TINYBLOB" | "BLOB" | "MEDIUMBLOB" | "LONGBLOB" | "GEOMETRY"
        ),
        DatabaseType::Sqlite => {
            data_type.contains("BLOB")
                || data_type.starts_with("BINARY")
                || data_type.starts_with("VARBINARY")
                || data_type.starts_with("GEOMETRY")
        }
        // PostgreSQL 网格列经 encode(..., 'base64') 投影返回 Base64 文本，与 SQL 查询结果一致。
        DatabaseType::Postgres => data_type == "BYTEA",
        DatabaseType::Sqlserver => matches!(
            data_type.as_str(),
            "BINARY" | "VARBINARY" | "IMAGE" | "ROWVERSION" | "TIMESTAMP"
        ),
        DatabaseType::Oracle => matches!(data_type.as_str(), "RAW" | "LONG RAW" | "BLOB" | "BFILE"),
        DatabaseType::Mongodb => matches!(data_type.as_str(), "BINARY"),
    }
}

fn binary_literal(database_type: DatabaseType, value: Option<&str>) -> AppResult<String> {
    let Some(value) = value else {
        return Ok("NULL".into());
    };
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(value.trim())
        .map_err(|_| AppError::validation("二进制列的值必须是有效的 Base64 编码"))?;
    let hex: String = bytes.iter().map(|byte| format!("{byte:02X}")).collect();
    match database_type {
        DatabaseType::Postgres => Ok(format!(
            "decode('{}', 'base64')",
            base64::engine::general_purpose::STANDARD.encode(bytes)
        )),
        DatabaseType::Mysql | DatabaseType::Mariadb | DatabaseType::Sqlite => {
            Ok(format!("X'{hex}'"))
        }
        DatabaseType::Sqlserver => Ok(format!("0x{hex}")),
        DatabaseType::Oracle => Ok(format!("HEXTORAW('{hex}')")),
        DatabaseType::Mongodb => Ok("NULL".into()),
    }
}

fn contains_condition(database_type: DatabaseType, column: &str, index: usize) -> String {
    let parameter = parameter(database_type, index);
    match database_type {
        DatabaseType::Sqlserver => {
            format!("LOWER(CAST({column} AS NVARCHAR(MAX))) LIKE LOWER({parameter})")
        }
        DatabaseType::Oracle => {
            format!("LOWER(TO_CHAR({column})) LIKE LOWER({parameter})")
        }
        _ => format!(
            "LOWER(CAST({column} AS {})) LIKE LOWER({parameter})",
            text_type(database_type)
        ),
    }
}

pub fn decode_dynamic(row: &AnyRow, index: usize) -> serde_json::Value {
    use serde_json::Value;
    let binary = row.try_get_raw(index).ok().is_some_and(|raw| {
        let name = raw.type_info().name().to_ascii_uppercase();
        name.contains("BLOB") || matches!(name.as_str(), "BYTEA" | "BINARY" | "VARBINARY")
    });
    if binary {
        if let Ok(value) = row.try_get::<Option<Vec<u8>>, _>(index) {
            return value
                .map(|value| Value::String(base64::engine::general_purpose::STANDARD.encode(value)))
                .unwrap_or(Value::Null);
        }
    }
    if let Ok(value) = row.try_get::<Option<String>, _>(index) {
        return value.map(Value::String).unwrap_or(Value::Null);
    }
    if let Ok(value) = row.try_get::<Option<i64>, _>(index) {
        return value
            .map(|value| integer_value(i128::from(value)))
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

const MAX_SAFE_INTEGER: i128 = 9_007_199_254_740_991;

fn integer_value(value: i128) -> serde_json::Value {
    if (-MAX_SAFE_INTEGER..=MAX_SAFE_INTEGER).contains(&value) {
        serde_json::Value::Number((value as i64).into())
    } else {
        serde_json::Value::String(value.to_string())
    }
}

struct DisplayRows {
    columns: Vec<String>,
    rows: Vec<serde_json::Map<String, serde_json::Value>>,
    truncated: bool,
}

fn output_first_u64(output: &QueryOutput) -> Option<u64> {
    let value = output.rows.first()?.values().next()?;
    match value {
        serde_json::Value::Number(value) => value.as_u64(),
        serde_json::Value::String(value) => value.trim().parse().ok(),
        _ => None,
    }
}

fn output_to_display(output: QueryOutput, max_rows: usize) -> DisplayRows {
    let truncated = output.rows.len() > max_rows;
    let rows = output.rows.into_iter().take(max_rows).collect();
    DisplayRows {
        columns: output.columns,
        rows,
        truncated,
    }
}

impl DatabasePool {
    async fn execute_row_changes(
        &self,
        statements: &[(String, Vec<Option<&str>>)],
    ) -> AppResult<u64> {
        match self {
            Self::Any(pool) | Self::Postgres { any: pool, .. } => {
                execute_batch(pool, statements, |result| result.rows_affected()).await
            }
            Self::Mysql(pool) => {
                execute_batch(pool, statements, |result| result.rows_affected()).await
            }
            Self::SqlServer(pool) => {
                pool.transaction_control("BEGIN TRANSACTION").await?;
                let mut affected = 0;
                for (sql, values) in statements {
                    match pool.execute(sql, values).await {
                        Ok(changed) if changed <= 1 => affected += changed,
                        Ok(_) => {
                            let _ = pool.transaction_control("ROLLBACK TRANSACTION").await;
                            return Err(AppError::validation(
                                "Row identity matched more than one record",
                            ));
                        }
                        Err(error) => {
                            let _ = pool.transaction_control("ROLLBACK TRANSACTION").await;
                            return Err(error);
                        }
                    }
                }
                pool.transaction_control("COMMIT TRANSACTION").await?;
                Ok(affected)
            }
            Self::Oracle(pool) => {
                let mut affected = 0;
                for (sql, values) in statements {
                    match pool.execute_in_batch(sql, values).await {
                        Ok(changed) if changed <= 1 => affected += changed,
                        Ok(_) => {
                            let _ = pool.rollback().await;
                            return Err(AppError::validation(
                                "Row identity matched more than one record",
                            ));
                        }
                        Err(error) => {
                            let _ = pool.rollback().await;
                            return Err(error);
                        }
                    }
                }
                pool.commit().await?;
                Ok(affected)
            }
            Self::Mongo(_) => Err(AppError::validation(
                "MongoDB uses document mutations instead of SQL batches",
            )),
        }
    }

    async fn count_rows(&self, sql: &str, values: &[Option<&str>]) -> Option<u64> {
        match self {
            Self::Any(pool) | Self::Postgres { any: pool, .. } => {
                let count = bound_query(sql, values)
                    .fetch_one(pool)
                    .await
                    .ok()?
                    .try_get::<i64, _>(0)
                    .ok()?;
                u64::try_from(count).ok()
            }
            Self::Mysql(pool) => {
                let count = bound_query(sql, values)
                    .fetch_one(pool)
                    .await
                    .ok()?
                    .try_get_unchecked::<i64, _>(0)
                    .ok()?;
                u64::try_from(count).ok()
            }
            Self::SqlServer(pool) => output_first_u64(&pool.query(sql, values).await.ok()?),
            Self::Oracle(pool) => output_first_u64(&pool.query(sql, values).await.ok()?),
            Self::Mongo(_) => None,
        }
    }

    async fn fetch_rows(
        &self,
        sql: &str,
        values: &[Option<&str>],
        pagination: Option<(i64, i64)>,
        max_rows: usize,
    ) -> AppResult<DisplayRows> {
        match self {
            Self::Mysql(pool) => {
                let mut query = bound_query(sql, values);
                if let Some((limit, offset)) = pagination {
                    query = query.bind(limit).bind(offset);
                }
                let rows = query.fetch_all(pool).await?;
                display_rows(&rows, max_rows, mysql_rows::decode)
            }
            Self::Any(pool) | Self::Postgres { any: pool, .. } => {
                let mut query = bound_query(sql, values);
                if let Some((limit, offset)) = pagination {
                    query = query.bind(limit).bind(offset);
                }
                let rows = query.fetch_all(pool).await?;
                display_rows(&rows, max_rows, |row, index| Ok(decode_dynamic(row, index)))
            }
            Self::SqlServer(pool) => Ok(output_to_display(pool.query(sql, values).await?, max_rows)),
            Self::Oracle(pool) => Ok(output_to_display(pool.query(sql, values).await?, max_rows)),
            Self::Mongo(_) => Err(AppError::validation(
                "MongoDB uses document queries instead of SQL",
            )),
        }
    }

    async fn execute(&self, sql: &str, values: &[Option<&str>]) -> AppResult<u64> {
        match self {
            Self::Mysql(pool) => Ok(bound_query(sql, values)
                .execute(pool)
                .await?
                .rows_affected()),
            Self::Any(pool) | Self::Postgres { any: pool, .. } => Ok(bound_query(sql, values)
                .execute(pool)
                .await?
                .rows_affected()),
            Self::SqlServer(pool) => pool.execute(sql, values).await,
            Self::Oracle(pool) => pool.execute(sql, values).await,
            Self::Mongo(_) => Err(AppError::validation(
                "MongoDB does not execute SQL statements",
            )),
        }
    }
}

fn display_rows<R: Row>(
    rows: &[R],
    max_rows: usize,
    decode: impl Fn(&R, usize) -> AppResult<serde_json::Value>,
) -> AppResult<DisplayRows> {
    let columns = rows
        .first()
        .map(|row| {
            row.columns()
                .iter()
                .map(|column| column.name().to_string())
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let mut values = Vec::with_capacity(rows.len().min(max_rows));
    for row in rows.iter().take(max_rows) {
        let mut row_values = serde_json::Map::new();
        for (index, column) in columns.iter().enumerate() {
            row_values.insert(column.clone(), decode(row, index)?);
        }
        values.push(row_values);
    }
    Ok(DisplayRows {
        columns,
        rows: values,
        truncated: rows.len() > max_rows,
    })
}

pub async fn export_table(
    pool: &DatabasePool,
    database_type: DatabaseType,
    request: &ExportRequest,
) -> AppResult<ExportResult> {
    export::export_table(pool, database_type, request, false).await
}

pub async fn create_database(
    pool: &DatabasePool,
    database_type: DatabaseType,
    request: &CreateDatabaseRequest,
    readonly: bool,
) -> AppResult<()> {
    let sql = match database_type {
        DatabaseType::Sqlite => {
            return Err(AppError::validation("SQLite 不支持通过 SQL 创建数据库"));
        }
        DatabaseType::Mongodb => {
            return Err(AppError::validation("MongoDB 数据库在写入集合时自动创建"));
        }
        DatabaseType::Oracle => {
            return Err(AppError::validation(
                "Oracle 不支持通过 SQL 创建数据库，请连接目标服务并创建模式对象",
            ));
        }
        DatabaseType::Mysql | DatabaseType::Mariadb => ddl::mysql_create_database(
            &request.name,
            request.charset.as_deref(),
            request.collation.as_deref(),
            readonly,
        )?,
        DatabaseType::Postgres => ddl::postgres_create_database(&request.name, readonly)?,
        DatabaseType::Sqlserver => ddl::sqlserver_create_database(&request.name, readonly)?,
    };
    pool.execute(&sql, &[]).await?;
    Ok(())
}

pub async fn create_table(
    pool: &DatabasePool,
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
        DatabaseType::Mysql | DatabaseType::Mariadb => ddl::mysql_create_table(
            &request.database,
            &request.table,
            &request.columns,
            request.charset.as_deref(),
            request.collation.as_deref(),
            readonly,
        )?,
        DatabaseType::Postgres => ddl::postgres_create_table(
            request.schema.as_deref().unwrap_or("public"),
            &request.table,
            &request.columns,
            readonly,
        )?,
        DatabaseType::Sqlserver => ddl::sqlserver_create_table(
            request.schema.as_deref().unwrap_or("dbo"),
            &request.table,
            &request.columns,
            readonly,
        )?,
        DatabaseType::Oracle => ddl::oracle_create_table(
            request.schema.as_deref(),
            &request.table,
            &request.columns,
            readonly,
        )?,
        DatabaseType::Mongodb => {
            return Err(AppError::validation(
                "MongoDB 不支持通过 SQL 创建表，请直接写入文档",
            ));
        }
    };
    pool.execute(&sql, &[]).await?;
    Ok(())
}

pub async fn add_column(
    pool: &DatabasePool,
    database_type: DatabaseType,
    request: &AddColumnRequest,
    readonly: bool,
) -> AppResult<()> {
    let sql = match database_type {
        DatabaseType::Sqlite => {
            sqlite::add_column_sql(&request.database, &request.table, &request.column, readonly)?
        }
        DatabaseType::Mysql | DatabaseType::Mariadb => {
            ddl::mysql_add_column(&request.database, &request.table, &request.column, readonly)?
        }
        DatabaseType::Postgres => ddl::postgres_add_column(
            request.schema.as_deref().unwrap_or("public"),
            &request.table,
            &request.column,
            readonly,
        )?,
        DatabaseType::Sqlserver => ddl::sqlserver_add_column(
            request.schema.as_deref().unwrap_or("dbo"),
            &request.table,
            &request.column,
            readonly,
        )?,
        DatabaseType::Oracle => ddl::oracle_add_column(
            request.schema.as_deref(),
            &request.table,
            &request.column,
            readonly,
        )?,
        DatabaseType::Mongodb => {
            return Err(AppError::validation(
                "MongoDB 集合字段在写入文档时自动出现，无需新增列",
            ));
        }
    };
    pool.execute(&sql, &[]).await?;
    Ok(())
}

pub async fn create_index(
    pool: &DatabasePool,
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
        DatabaseType::Mysql | DatabaseType::Mariadb => ddl::mysql_create_index(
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
        DatabaseType::Sqlserver => ddl::sqlserver_create_index(
            request.schema.as_deref().unwrap_or("dbo"),
            &request.table,
            &request.name,
            &request.columns,
            request.unique,
            readonly,
        )?,
        DatabaseType::Oracle => ddl::oracle_create_index(
            request.schema.as_deref(),
            &request.table,
            &request.name,
            &request.columns,
            request.unique,
            readonly,
        )?,
        DatabaseType::Mongodb => {
            return Err(AppError::validation(
                "MongoDB 暂不支持在数据浏览中创建索引",
            ));
        }
    };
    pool.execute(&sql, &[]).await?;
    Ok(())
}

pub async fn drop_object(
    pool: &DatabasePool,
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
    if database_type == DatabaseType::Mongodb {
        return Err(AppError::validation(
            "MongoDB 暂不支持在数据浏览中删除集合或索引",
        ));
    }
    ddl::validate_identifier(&request.name)?;
    let database = request.database.as_str();
    let schema = request
        .schema
        .as_deref()
        .filter(|value| !value.trim().is_empty())
        .or(match database_type {
            DatabaseType::Mysql | DatabaseType::Mariadb => Some(database),
            DatabaseType::Postgres => Some("public"),
            DatabaseType::Sqlserver => Some("dbo"),
            _ => None,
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
                qualified_table(database_type, database, schema, &request.name)
            )
        }
        DropObjectType::Column => {
            let table = request
                .table
                .as_deref()
                .ok_or_else(|| AppError::validation("Table is required"))?;
            format!(
                "ALTER TABLE {} DROP COLUMN {}",
                qualified_table(database_type, database, schema, table),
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
                DatabaseType::Mysql | DatabaseType::Mariadb => format!(
                    "DROP INDEX {} ON {}",
                    quote_ident(&request.name, database_type),
                    qualified_table(database_type, database, schema, table)
                ),
                DatabaseType::Postgres => format!(
                    "DROP INDEX {}.{}",
                    quote_ident(schema.unwrap_or("public"), database_type),
                    quote_ident(&request.name, database_type)
                ),
                DatabaseType::Sqlserver => format!(
                    "DROP INDEX {} ON {}",
                    quote_ident(&request.name, database_type),
                    qualified_table(database_type, database, schema, table)
                ),
                DatabaseType::Oracle => match schema {
                    Some(schema) => format!(
                        "DROP INDEX {}.{}",
                        quote_ident(schema, database_type),
                        quote_ident(&request.name, database_type)
                    ),
                    None => format!("DROP INDEX {}", quote_ident(&request.name, database_type)),
                },
                DatabaseType::Mongodb => unreachable!("handled above"),
            }
        }
    };
    pool.execute(&sql, &[]).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::ConnectOptions;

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
        assert_eq!(
            options.get_filename().to_string_lossy(),
            path.replace('\\', "/")
        );
        assert!(url.contains("mode=rw"));

        let readonly = sqlite_connection_url(&path, true).unwrap();
        assert!(readonly.contains("mode=ro"));
        assert!(sqlite_connection_url("missing-file.db", false).is_err());
    }

    #[test]
    fn query_cancellation_tokens_are_scoped() {
        let mut sessions = SessionManager::default();
        let token = CancellationToken::new();
        let sibling = CancellationToken::new();
        let other = CancellationToken::new();
        sessions
            .register_query(
                "query-one".into(),
                "conn".into(),
                "first".into(),
                token.clone(),
            )
            .unwrap();
        sessions
            .register_query(
                "query-two".into(),
                "conn".into(),
                "second".into(),
                sibling.clone(),
            )
            .unwrap();
        sessions
            .register_query(
                "query-three".into(),
                "other-conn".into(),
                "first".into(),
                other.clone(),
            )
            .unwrap();
        assert!(sessions
            .register_query(
                "query-one".into(),
                "other".into(),
                "db".into(),
                CancellationToken::new()
            )
            .is_err());
        sessions.cancel_scoped_queries("conn", Some("first"));
        assert!(token.is_cancelled());
        assert!(!sibling.is_cancelled());
        assert!(!other.is_cancelled());
        assert!(sessions.cancel_query("query-one"));
        sessions.cancel_scoped_queries("conn", None);
        assert!(sibling.is_cancelled());
        assert!(!other.is_cancelled());
        assert!(!sessions.cancel_query("missing"));
        sessions.remove_query("query-one");
        assert!(!sessions.cancel_query("query-one"));
    }

    #[test]
    fn postgres_url_handles_ipv6_and_special_credentials() {
        use std::str::FromStr;
        let stored = StoredConnection {
            id: "pg".into(),
            name: "pg".into(),
            group_name: None,
            database_type: DatabaseType::Postgres,
            host: Some("::1".into()),
            port: Some(5432),
            database: "my db".into(),
            username: Some("user:name/@".into()),
            ssl_mode: Some("verify_ca".into()),
            connect_timeout_secs: Some(10),
            readonly: false,
            ssh: None,
            created_at: String::new(),
            updated_at: String::new(),
        };
        let url = postgres_connection_url(&stored, Some("p@ss:word")).unwrap();
        assert!(
            url.starts_with("postgres://user%3Aname%2F%40:p%40ss%3Aword@[::1]:5432/my%20db?"),
            "{url}"
        );
        assert!(url.contains("sslmode=verify-ca"), "{url}");
        let options = sqlx::postgres::PgConnectOptions::from_str(&url).unwrap();
        assert_eq!(options.get_host().trim_matches(['[', ']']), "::1");
        assert!(AnyConnectOptions::from_str(&url).is_ok());

        let verify_identity = StoredConnection {
            ssl_mode: Some("verify_identity".into()),
            ..stored
        };
        let url = postgres_connection_url(&verify_identity, None).unwrap();
        assert!(url.contains("sslmode=verify-full"), "{url}");
        assert!(!url.contains(":word@"), "{url}");
        let invalid_ssl = StoredConnection {
            ssl_mode: Some("bogus".into()),
            ..verify_identity
        };
        assert!(postgres_connection_url(&invalid_ssl, None).is_err());
    }

    #[test]
    fn encodes_binary_values_as_sql_literals() {
        let postgres_bytea = ColumnInfo {
            name: "payload".into(),
            data_type: "bytea".into(),
            postgres_bind_type: Some("bytea".into()),
            postgres_generated_expression: None,
            length: None,
            precision: None,
            scale: None,
            nullable: true,
            primary_key: false,
            auto_increment: false,
            default_value: None,
            comment: None,
        };
        assert!(is_binary_column(DatabaseType::Postgres, &postgres_bytea));
        assert_eq!(
            binary_literal(DatabaseType::Mysql, Some("AAEC/w==")).unwrap(),
            "X'000102FF'"
        );
        assert_eq!(
            binary_literal(DatabaseType::Sqlite, Some("")).unwrap(),
            "X''"
        );
        assert_eq!(
            binary_literal(DatabaseType::Postgres, Some("AAEC/w==")).unwrap(),
            "decode('AAEC/w==', 'base64')"
        );
        assert_eq!(binary_literal(DatabaseType::Mysql, None).unwrap(), "NULL");
        assert!(binary_literal(DatabaseType::Mysql, Some("not base64!")).is_err());
    }

    #[tokio::test]
    async fn sqlite_binary_columns_round_trip_base64_values() {
        sqlx::any::install_default_drivers();
        let pool = sqlx::any::AnyPoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::query("CREATE TABLE blobs (id BLOB PRIMARY KEY, payload BLOB, note TEXT)")
            .execute(&pool)
            .await
            .unwrap();
        let database = DatabasePool::Any(pool);
        let insert = RowMutationRequest {
            connection_id: "test".into(),
            database: "main".into(),
            schema: None,
            table: "blobs".into(),
            values: BTreeMap::from([
                ("id".into(), Some("AAEC/w==".into())),
                ("payload".into(), Some("AQID".into())),
                ("note".into(), Some("first".into())),
            ]),
        };
        assert_eq!(
            insert_row(&database, DatabaseType::Sqlite, &insert, false)
                .await
                .unwrap(),
            1
        );
        let read = TableDataRequest {
            connection_id: "test".into(),
            database: "main".into(),
            schema: None,
            table: "blobs".into(),
            page: 1,
            page_size: 10,
            filters: vec![],
            search: None,
            sort: None,
        };
        let page = get_table_data(&database, DatabaseType::Sqlite, &read, false)
            .await
            .unwrap();
        assert_eq!(page.rows.len(), 1);
        assert_eq!(page.rows[0].values["id"], serde_json::json!("AAEC/w=="));
        assert_eq!(page.rows[0].values["payload"], serde_json::json!("AQID"));
        let update = UpdateRowRequest {
            connection_id: "test".into(),
            database: "main".into(),
            schema: None,
            table: "blobs".into(),
            values: BTreeMap::from([("payload".into(), Some("BAUG".into()))]),
            key_values: BTreeMap::from([("id".into(), Some("AAEC/w==".into()))]),
        };
        assert_eq!(
            update_row(&database, DatabaseType::Sqlite, &update, false)
                .await
                .unwrap(),
            1
        );
        let page = get_table_data(&database, DatabaseType::Sqlite, &read, false)
            .await
            .unwrap();
        assert_eq!(page.rows[0].values["payload"], serde_json::json!("BAUG"));
        let delete = DeleteRowsRequest {
            connection_id: "test".into(),
            database: "main".into(),
            schema: None,
            table: "blobs".into(),
            key_values: vec![BTreeMap::from([("id".into(), Some("AAEC/w==".into()))])],
        };
        assert_eq!(
            delete_rows(&database, DatabaseType::Sqlite, &delete, false)
                .await
                .unwrap(),
            1
        );
        let page = get_table_data(&database, DatabaseType::Sqlite, &read, false)
            .await
            .unwrap();
        assert!(page.rows.is_empty());
    }

    #[test]
    fn url_components_preserve_reserved_characters() {
        assert_eq!(
            encode_component("user+tag@example.com"),
            "user%2Btag%40example.com"
        );
        assert_eq!(
            encode_component("p@ss:/?#% word"),
            "p%40ss%3A%2F%3F%23%25%20word"
        );
        assert_eq!(encode_component("campus_media-test"), "campus_media-test");
    }

    #[test]
    fn renders_dialect_specific_paging_and_predicates() {
        let metadata = TableMetadata {
            name: "users".into(),
            schema: Some("dbo".into()),
            database: "shop".into(),
            kind: "BASE TABLE".into(),
            comment: None,
            columns: Vec::new(),
            indexes: Vec::new(),
            foreign_keys: Vec::new(),
            ddl: None,
            capabilities: TableCapabilities {
                insert: true,
                update: true,
                delete: true,
                create: true,
                alter: true,
                truncate: true,
            },
        };
        let plan = |database_type: DatabaseType, schema: Option<&str>| TableQueryPlan {
            metadata: metadata.clone(),
            target: qualified_table(database_type, "shop", schema, "users"),
            where_clause: String::new(),
            binds: Vec::new(),
            order: format!(" ORDER BY ybox_row.{} ASC", quote_ident("id", database_type)),
            projection: "*".into(),
        };
        let sqlserver = table_select_sql(
            DatabaseType::Sqlserver,
            &plan(DatabaseType::Sqlserver, None),
            20,
            40,
        );
        assert_eq!(
            sqlserver,
            "SELECT * FROM [shop].[dbo].[users] AS ybox_row ORDER BY ybox_row.[id] ASC OFFSET 40 ROWS FETCH NEXT 20 ROWS ONLY"
        );
        let oracle = table_select_sql(
            DatabaseType::Oracle,
            &plan(DatabaseType::Oracle, Some("HR")),
            20,
            40,
        );
        assert_eq!(
            oracle,
            "SELECT * FROM \"HR\".\"users\" ybox_row ORDER BY ybox_row.\"id\" ASC OFFSET 40 ROWS FETCH NEXT 20 ROWS ONLY"
        );
        assert_eq!(parameter(DatabaseType::Sqlserver, 2), "@P2");
        assert_eq!(parameter(DatabaseType::Oracle, 2), ":2");
        assert_eq!(parameter(DatabaseType::Mariadb, 2), "?");
        assert!(contains_condition(DatabaseType::Sqlserver, "[name]", 1)
            .contains("NVARCHAR(MAX)"));
        assert!(contains_condition(DatabaseType::Oracle, "\"NAME\"", 1).contains("TO_CHAR"));
        assert_eq!(
            binary_literal(DatabaseType::Sqlserver, Some("AAEC/w==")).unwrap(),
            "0x000102FF"
        );
        assert_eq!(
            binary_literal(DatabaseType::Oracle, Some("AAEC/w==")).unwrap(),
            "HEXTORAW('000102FF')"
        );
    }
}
