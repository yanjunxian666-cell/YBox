use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DatabaseType {
    Mysql,
    Mariadb,
    Postgres,
    Sqlite,
    Sqlserver,
    Oracle,
    Mongodb,
}

impl DatabaseType {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Mysql => "mysql",
            Self::Mariadb => "mariadb",
            Self::Postgres => "postgres",
            Self::Sqlite => "sqlite",
            Self::Sqlserver => "sqlserver",
            Self::Oracle => "oracle",
            Self::Mongodb => "mongodb",
        }
    }

    pub fn from_str(value: &str) -> Option<Self> {
        match value {
            "mysql" => Some(Self::Mysql),
            "mariadb" => Some(Self::Mariadb),
            "postgres" => Some(Self::Postgres),
            "sqlite" => Some(Self::Sqlite),
            "sqlserver" => Some(Self::Sqlserver),
            "oracle" => Some(Self::Oracle),
            "mongodb" => Some(Self::Mongodb),
            _ => None,
        }
    }

    /// MySQL and MariaDB share the MySQL wire protocol and SQL dialect.
    pub fn is_mysql_family(self) -> bool {
        matches!(self, Self::Mysql | Self::Mariadb)
    }

    pub fn is_document(self) -> bool {
        matches!(self, Self::Mongodb)
    }

    pub fn default_port(self) -> Option<u16> {
        match self {
            Self::Mysql | Self::Mariadb => Some(3306),
            Self::Postgres => Some(5432),
            Self::Sqlite => None,
            Self::Sqlserver => Some(1433),
            Self::Oracle => Some(1521),
            Self::Mongodb => Some(27017),
        }
    }

    pub fn requires_username(self) -> bool {
        matches!(
            self,
            Self::Mysql | Self::Mariadb | Self::Postgres | Self::Sqlserver | Self::Oracle
        )
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SshTunnelConfig {
    pub host: String,
    pub port: u16,
    pub username: String,
    #[serde(default = "default_ssh_auth")]
    pub auth_method: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub identity: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeout_secs: Option<u64>,
}

pub(crate) fn default_ssh_auth() -> String {
    "password".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct SshTunnelInput {
    pub host: String,
    pub port: u16,
    pub username: String,
    #[serde(default = "default_ssh_auth")]
    pub auth_method: String,
    #[serde(default)]
    pub identity: Option<String>,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub clear_password: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConnectionInput {
    pub id: Option<String>,
    pub name: String,
    pub group_name: Option<String>,
    pub database_type: DatabaseType,
    pub host: Option<String>,
    pub port: Option<u16>,
    pub database: String,
    pub username: Option<String>,
    pub password: Option<String>,
    pub clear_password: Option<bool>,
    pub ssl_mode: Option<String>,
    pub connect_timeout_secs: Option<u64>,
    pub readonly: Option<bool>,
    #[serde(default)]
    pub ssh: Option<SshTunnelInput>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredConnection {
    pub id: String,
    pub name: String,
    pub group_name: Option<String>,
    pub database_type: DatabaseType,
    pub host: Option<String>,
    pub port: Option<u16>,
    pub database: String,
    pub username: Option<String>,
    pub ssl_mode: Option<String>,
    pub connect_timeout_secs: Option<u64>,
    pub readonly: bool,
    #[serde(default)]
    pub ssh: Option<SshTunnelConfig>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct SavedConnection {
    pub id: String,
    pub name: String,
    pub group_name: Option<String>,
    pub database_type: DatabaseType,
    pub host: Option<String>,
    pub port: Option<u16>,
    pub database: String,
    pub username: Option<String>,
    pub ssl_mode: Option<String>,
    pub connect_timeout_secs: Option<u64>,
    pub readonly: bool,
    pub has_password: bool,
    pub ssh: Option<SshTunnelConfig>,
    pub has_ssh_password: bool,
    pub created_at: String,
    pub updated_at: String,
}

impl SavedConnection {
    pub fn from_stored(
        stored: StoredConnection,
        has_password: bool,
        has_ssh_password: bool,
    ) -> Self {
        Self {
            id: stored.id,
            name: stored.name,
            group_name: stored.group_name,
            database_type: stored.database_type,
            host: stored.host,
            port: stored.port,
            database: stored.database,
            username: stored.username,
            ssl_mode: stored.ssl_mode,
            connect_timeout_secs: stored.connect_timeout_secs,
            readonly: stored.readonly,
            has_password,
            ssh: stored.ssh,
            has_ssh_password,
            created_at: stored.created_at,
            updated_at: stored.updated_at,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ColumnInfo {
    pub name: String,
    pub data_type: String,
    #[serde(skip)]
    pub postgres_bind_type: Option<String>,
    #[serde(skip)]
    pub postgres_generated_expression: Option<String>,
    pub length: Option<i64>,
    pub precision: Option<i64>,
    pub scale: Option<i64>,
    pub nullable: bool,
    pub primary_key: bool,
    pub auto_increment: bool,
    pub default_value: Option<String>,
    pub comment: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IndexInfo {
    pub name: String,
    pub columns: Vec<String>,
    pub unique: bool,
    pub primary: bool,
    pub index_type: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ForeignKeyInfo {
    pub name: String,
    pub columns: Vec<String>,
    pub referenced_schema: Option<String>,
    pub referenced_table: String,
    pub referenced_columns: Vec<String>,
    pub on_update: Option<String>,
    pub on_delete: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TableSummary {
    pub name: String,
    pub schema: Option<String>,
    pub kind: String,
    pub comment: Option<String>,
    pub estimated_rows: Option<i64>,
    pub size_bytes: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DatabaseObjectCounts {
    pub tables: i64,
    pub views: i64,
    pub procedures: Option<i64>,
    pub functions: Option<i64>,
    pub triggers: Option<i64>,
    pub events: Option<i64>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct TableCapabilities {
    pub insert: bool,
    pub update: bool,
    pub delete: bool,
    pub create: bool,
    pub alter: bool,
    pub truncate: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TableMetadata {
    pub name: String,
    pub schema: Option<String>,
    pub database: String,
    pub kind: String,
    pub comment: Option<String>,
    pub columns: Vec<ColumnInfo>,
    pub indexes: Vec<IndexInfo>,
    pub foreign_keys: Vec<ForeignKeyInfo>,
    pub ddl: Option<String>,
    pub capabilities: TableCapabilities,
}

#[derive(Debug, Clone, Serialize)]
pub struct SchemaInfo {
    pub name: String,
    pub owner: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DatabaseInfo {
    pub name: String,
    pub size_bytes: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ErModel {
    pub database: String,
    pub schema: Option<String>,
    pub tables: Vec<TableMetadata>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DatabaseOverview {
    pub database: String,
    pub database_type: DatabaseType,
    pub version: String,
    pub table_count: usize,
    pub view_count: usize,
    pub index_count: usize,
    pub size_bytes: Option<i64>,
    pub schema: Option<String>,
    pub tables: Vec<TableSummary>,
    pub active_connections: Option<i64>,
    pub charset: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FilterOperator {
    Eq,
    Neq,
    Contains,
    Gt,
    Gte,
    Lt,
    Lte,
    IsNull,
    NotNull,
}

#[derive(Debug, Clone, Deserialize)]
pub struct DataFilter {
    pub column: String,
    pub operator: FilterOperator,
    pub value: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SortSpec {
    pub column: String,
    pub direction: SortDirection,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SortDirection {
    Asc,
    Desc,
}

#[derive(Debug, Clone, Deserialize)]
pub struct TableDataRequest {
    pub connection_id: String,
    pub database: String,
    pub schema: Option<String>,
    pub table: String,
    pub page: u64,
    pub page_size: u64,
    pub filters: Vec<DataFilter>,
    pub search: Option<String>,
    pub sort: Option<SortSpec>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DataRow {
    pub values: serde_json::Map<String, Value>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TableDataResult {
    pub columns: Vec<ColumnInfo>,
    pub rows: Vec<DataRow>,
    pub total: Option<u64>,
    pub page: u64,
    pub page_size: u64,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SqlRequest {
    pub connection_id: String,
    pub database: String,
    pub schema: Option<String>,
    pub sql: String,
    pub max_rows: usize,
    pub timeout_secs: u64,
    pub confirm_unsafe: Option<bool>,
    pub query_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SqlResult {
    pub columns: Vec<String>,
    pub rows: Vec<serde_json::Map<String, Value>>,
    pub affected_rows: Option<u64>,
    pub duration_ms: u64,
    pub statement_type: String,
    pub truncated: bool,
    pub messages: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ColumnDefinition {
    pub name: String,
    pub data_type: String,
    pub length: Option<i64>,
    pub nullable: bool,
    pub primary_key: bool,
    pub auto_increment: bool,
    pub default_value: Option<String>,
    pub comment: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateTableRequest {
    pub connection_id: String,
    pub database: String,
    pub schema: Option<String>,
    pub table: String,
    pub columns: Vec<ColumnDefinition>,
    pub charset: Option<String>,
    pub collation: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateDatabaseRequest {
    pub connection_id: String,
    pub name: String,
    pub charset: Option<String>,
    pub collation: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AddColumnRequest {
    pub connection_id: String,
    pub database: String,
    pub schema: Option<String>,
    pub table: String,
    pub column: ColumnDefinition,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateIndexRequest {
    pub connection_id: String,
    pub database: String,
    pub schema: Option<String>,
    pub table: String,
    pub name: String,
    pub columns: Vec<String>,
    pub unique: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RowMutationRequest {
    pub connection_id: String,
    pub database: String,
    pub schema: Option<String>,
    pub table: String,
    pub values: std::collections::BTreeMap<String, Option<String>>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpdateRowRequest {
    pub connection_id: String,
    pub database: String,
    pub schema: Option<String>,
    pub table: String,
    pub values: std::collections::BTreeMap<String, Option<String>>,
    pub key_values: std::collections::BTreeMap<String, Option<String>>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct DeleteRowsRequest {
    pub connection_id: String,
    pub database: String,
    pub schema: Option<String>,
    pub table: String,
    pub key_values: Vec<std::collections::BTreeMap<String, Option<String>>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DropObjectType {
    Table,
    Column,
    Index,
}

#[derive(Debug, Clone, Deserialize)]
pub struct DropObjectRequest {
    pub connection_id: String,
    pub database: String,
    pub schema: Option<String>,
    pub object_type: DropObjectType,
    pub name: String,
    pub table: Option<String>,
    pub confirm: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct ConnectionTestResult {
    pub success: bool,
    pub message: String,
    pub version: Option<String>,
    pub latency_ms: Option<u128>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SessionInfo {
    pub connection_id: String,
    pub database: String,
    pub active_database: String,
    pub connected_databases: Vec<String>,
    pub database_type: DatabaseType,
    pub connected_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SqlHistoryEntry {
    pub id: String,
    pub connection_id: String,
    pub connection_name: Option<String>,
    pub database: String,
    pub sql: String,
    pub status: String,
    pub duration_ms: i64,
    pub error: Option<String>,
    pub favorite: bool,
    pub executed_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecentTable {
    pub connection_id: String,
    pub connection_name: String,
    pub database: String,
    pub schema: Option<String>,
    pub table: String,
    pub visited_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ErPosition {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ErViewport {
    pub x: f64,
    pub y: f64,
    pub zoom: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ErLayout {
    pub id: String,
    pub connection_id: String,
    pub database: String,
    pub schema: Option<String>,
    pub name: String,
    pub positions: std::collections::BTreeMap<String, ErPosition>,
    pub viewport: Option<ErViewport>,
    pub show_fields: bool,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkspaceTab {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub table: Option<String>,
    pub schema: Option<String>,
    pub database: Option<String>,
    pub connection_id: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct WorkspaceSnapshot {
    pub active_connection_id: Option<String>,
    pub database: Option<String>,
    pub schema: Option<String>,
    pub tabs: Vec<WorkspaceTab>,
    pub active_tab_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ExportRequest {
    #[serde(flatten)]
    pub data: TableDataRequest,
    pub format: String,
    /// 可选：目标文件路径。提供时由后端直接写入文件，不回传大段内容。
    #[serde(default)]
    pub path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ExportResult {
    pub filename: String,
    pub content: String,
    pub mime_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rows: Option<usize>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_session_info_with_frontend_field_names() {
        let connected_at = DateTime::parse_from_rfc3339("2026-01-02T03:04:05Z")
            .unwrap()
            .with_timezone(&Utc);
        let value = serde_json::to_value(SessionInfo {
            connection_id: "c1".into(),
            database: "main".into(),
            active_database: "main".into(),
            connected_databases: vec!["main".into()],
            database_type: DatabaseType::Postgres,
            connected_at,
        })
        .unwrap();
        assert_eq!(
            value,
            serde_json::json!({
                "connection_id": "c1",
                "database": "main",
                "active_database": "main",
                "connected_databases": ["main"],
                "database_type": "postgres",
                "connected_at": "2026-01-02T03:04:05Z"
            })
        );
    }
}
