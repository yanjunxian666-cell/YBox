use super::{quote_ident, qualified_table, QueryOutput};
use crate::error::{AppError, AppResult};
use crate::models::*;
use base64::Engine as _;
use serde_json::{Map, Value};
use std::sync::Arc;
use std::time::Duration;
use tiberius::{AuthMethod, Client, ColumnData, Config, EncryptionLevel, Row, ToSql};
use tokio::net::TcpStream;
use tokio::sync::Mutex;
use tokio_util::compat::{Compat, TokioAsyncWriteCompatExt};

pub struct SqlServerPool {
    client: Arc<Mutex<Client<Compat<TcpStream>>>>,
}

impl Clone for SqlServerPool {
    fn clone(&self) -> Self {
        Self {
            client: self.client.clone(),
        }
    }
}

fn sql_error(error: impl std::fmt::Display) -> AppError {
    AppError::validation(format!("SQL Server: {error}"))
}

pub async fn connect(
    stored: &StoredConnection,
    password: Option<&str>,
    timeout_secs: u64,
) -> AppResult<SqlServerPool> {
    let host = stored
        .host
        .as_deref()
        .map(str::trim)
        .filter(|host| !host.is_empty())
        .ok_or_else(|| AppError::validation("SQL Server host is required"))?;
    let port = stored.port.unwrap_or(1433);
    let timeout = Duration::from_secs(timeout_secs.clamp(1, 120));
    let mut config = Config::new();
    config.host(host);
    config.port(port);
    config.application_name("YBox");
    config.handshake_timeout(Some(timeout));
    config.command_timeout(Some(Duration::from_secs(60)));
    let username = stored.username.as_deref().unwrap_or("").trim();
    let secret = password.unwrap_or("");
    config.authentication(AuthMethod::sql_server(username, secret));
    let database = stored.database.trim();
    if !database.is_empty() {
        config.database(database);
    }
    match stored.ssl_mode.as_deref().unwrap_or("prefer") {
        "disable" | "disabled" => {
            config.encryption(EncryptionLevel::NotSupported);
        }
        "prefer" | "preferred" => {
            config.encryption(EncryptionLevel::On);
            config.trust_cert();
        }
        "require" | "required" => {
            config.encryption(EncryptionLevel::Required);
            config.trust_cert();
        }
        "verify-ca" | "verify_ca" | "verify-full" | "verify_identity" | "verify-identity" => {
            config.encryption(EncryptionLevel::Required);
        }
        other => {
            return Err(AppError::validation(format!(
                "Unsupported SQL Server SSL mode: {other}"
            )))
        }
    }
    let tcp = tokio::time::timeout(timeout, TcpStream::connect((host, port)))
        .await
        .map_err(|_| AppError::validation("连接 SQL Server 超时"))?
        .map_err(|error| AppError::validation(format!("无法连接 SQL Server：{error}")))?;
    let _ = tcp.set_nodelay(true);
    let client = tokio::time::timeout(timeout, Client::connect(config, tcp.compat_write()))
        .await
        .map_err(|_| AppError::validation("SQL Server 登录握手超时"))?
        .map_err(sql_error)?;
    Ok(SqlServerPool {
        client: Arc::new(Mutex::new(client)),
    })
}

fn params<'a>(values: &'a [Option<&'a str>]) -> Vec<&'a dyn ToSql> {
    values
        .iter()
        .map(|value| value as &dyn ToSql)
        .collect::<Vec<_>>()
}

fn decode_value(row: &Row, index: usize, data: &ColumnData<'static>) -> Value {
    match data {
        ColumnData::U8(Some(value)) => Value::Number((*value as u64).into()),
        ColumnData::I16(Some(value)) => Value::Number((*value).into()),
        ColumnData::I32(Some(value)) => Value::Number((*value).into()),
        ColumnData::I64(Some(value)) => Value::Number((*value).into()),
        ColumnData::F32(Some(value)) => serde_json::Number::from_f64(*value as f64)
            .map(Value::Number)
            .unwrap_or(Value::Null),
        ColumnData::F64(Some(value)) => serde_json::Number::from_f64(*value)
            .map(Value::Number)
            .unwrap_or(Value::Null),
        ColumnData::Bit(Some(value)) => Value::Bool(*value),
        ColumnData::String(Some(value)) => Value::String(value.to_string()),
        ColumnData::Guid(Some(value)) => Value::String(value.to_string()),
        ColumnData::Binary(Some(value)) => Value::String(
            base64::engine::general_purpose::STANDARD.encode(value.as_ref()),
        ),
        ColumnData::Numeric(Some(value)) => Value::String(value.to_string()),
        ColumnData::Xml(Some(value)) => Value::String(value.to_string()),
        ColumnData::DateTime(Some(_)) | ColumnData::SmallDateTime(Some(_)) | ColumnData::DateTime2(Some(_)) => {
            match row.try_get::<chrono::NaiveDateTime, _>(index) {
                Ok(Some(value)) => Value::String(value.format("%Y-%m-%d %H:%M:%S%.f").to_string()),
                _ => Value::Null,
            }
        }
        ColumnData::Date(Some(_)) => match row.try_get::<chrono::NaiveDate, _>(index) {
            Ok(Some(value)) => Value::String(value.format("%Y-%m-%d").to_string()),
            _ => Value::Null,
        },
        ColumnData::Time(Some(_)) => match row.try_get::<chrono::NaiveTime, _>(index) {
            Ok(Some(value)) => Value::String(value.format("%H:%M:%S%.f").to_string()),
            _ => Value::Null,
        },
        ColumnData::DateTimeOffset(Some(_)) => {
            match row.try_get::<chrono::DateTime<chrono::FixedOffset>, _>(index) {
                Ok(Some(value)) => Value::String(value.to_rfc3339()),
                _ => Value::Null,
            }
        }
        _ => Value::Null,
    }
}

fn rows_to_output(rows: &[Row]) -> QueryOutput {
    let columns = rows
        .first()
        .map(|row| {
            row.columns()
                .iter()
                .map(|column| column.name().to_string())
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let rows = rows
        .iter()
        .map(|row| {
            let mut values = Map::new();
            for (index, (column, data)) in row.cells().enumerate() {
                values.insert(column.name().to_string(), decode_value(row, index, data));
            }
            values
        })
        .collect();
    QueryOutput { columns, rows }
}

impl SqlServerPool {
    pub async fn query(&self, sql: &str, binds: &[Option<&str>]) -> AppResult<QueryOutput> {
        let mut client = self.client.lock().await;
        let bound = params(binds);
        let mut stream = client.query(sql, &bound).await.map_err(sql_error)?;
        let columns = stream
            .columns()
            .await
            .map_err(sql_error)?
            .map(|columns| {
                columns
                    .iter()
                    .map(|column| column.name().to_string())
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let rows = stream.into_first_result().await.map_err(sql_error)?;
        let mut output = rows_to_output(&rows);
        if output.columns.is_empty() {
            output.columns = columns;
        }
        Ok(output)
    }

    pub async fn execute(&self, sql: &str, binds: &[Option<&str>]) -> AppResult<u64> {
        let mut client = self.client.lock().await;
        let bound = params(binds);
        let result = client.execute(sql, &bound).await.map_err(sql_error)?;
        Ok(result.total())
    }

    pub async fn rollback_if_needed(&self) {
        let mut client = self.client.lock().await;
        let result = client
            .simple_query("IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION")
            .await;
        if let Ok(stream) = result {
            let _ = stream.into_results().await;
        }
    }

    pub async fn transaction_control(&self, sql: &str) -> AppResult<()> {
        let mut client = self.client.lock().await;
        let stream = client.simple_query(sql).await.map_err(sql_error)?;
        let _ = stream.into_results().await.map_err(sql_error)?;
        Ok(())
    }
}

fn opt_string(row: &Map<String, Value>, key: &str) -> Option<String> {
    match row.get(key) {
        Some(Value::String(value)) => Some(value.clone()),
        Some(Value::Null) | None => None,
        Some(other) => Some(other.to_string()),
    }
}

fn opt_i64(row: &Map<String, Value>, key: &str) -> Option<i64> {
    match row.get(key) {
        Some(Value::Number(value)) => value.as_i64(),
        Some(Value::String(value)) => value.parse().ok(),
        Some(Value::Bool(value)) => Some(i64::from(*value)),
        _ => None,
    }
}

fn opt_bool(row: &Map<String, Value>, key: &str) -> bool {
    match row.get(key) {
        Some(Value::Bool(value)) => *value,
        Some(Value::Number(value)) => value.as_i64().unwrap_or(0) != 0,
        Some(Value::String(value)) => matches!(value.to_ascii_lowercase().as_str(), "1" | "true" | "yes"),
        _ => false,
    }
}

pub async fn version(pool: &SqlServerPool) -> AppResult<String> {
    let rows = pool
        .query(
            "SELECT CAST(SERVERPROPERTY('ProductVersion') AS NVARCHAR(128)) AS version, CAST(SERVERPROPERTY('Edition') AS NVARCHAR(128)) AS edition",
            &[],
        )
        .await?;
    let Some(row) = rows.rows.first() else {
        return Ok("Unknown".into());
    };
    let version = opt_string(row, "version").unwrap_or_else(|| "Unknown".into());
    let edition = opt_string(row, "edition").unwrap_or_default();
    if edition.is_empty() {
        Ok(version)
    } else {
        Ok(format!("{version} ({edition})"))
    }
}

pub async fn list_databases(pool: &SqlServerPool) -> AppResult<Vec<DatabaseInfo>> {
    let rows = pool
        .query(
            "SELECT d.name AS name, (SELECT SUM(CAST(f.size AS BIGINT)) * 8192 FROM sys.master_files f WHERE f.database_id = d.database_id) AS size_bytes FROM sys.databases d ORDER BY d.name",
            &[],
        )
        .await?;
    Ok(rows
        .rows
        .iter()
        .filter_map(|row| {
            opt_string(row, "name").map(|name| DatabaseInfo {
                name,
                size_bytes: opt_i64(row, "size_bytes"),
            })
        })
        .collect())
}

pub async fn list_schemas(pool: &SqlServerPool) -> AppResult<Vec<SchemaInfo>> {
    let rows = pool
        .query(
            "SELECT s.name AS name, dp.name AS owner FROM sys.schemas s LEFT JOIN sys.database_principals dp ON dp.principal_id = s.principal_id WHERE s.name NOT IN ('sys', 'INFORMATION_SCHEMA', 'guest') ORDER BY s.name",
            &[],
        )
        .await?;
    Ok(rows
        .rows
        .iter()
        .filter_map(|row| {
            opt_string(row, "name").map(|name| SchemaInfo {
                name,
                owner: opt_string(row, "owner"),
            })
        })
        .collect())
}

fn schema_name(schema: Option<&str>) -> &str {
    schema
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("dbo")
}

pub async fn list_tables(
    pool: &SqlServerPool,
    schema: Option<&str>,
) -> AppResult<Vec<TableSummary>> {
    let schema = schema_name(schema);
    let tables = pool
        .query(
            "SELECT t.name AS name, CAST(ep.value AS NVARCHAR(MAX)) AS comment, (SELECT SUM(p.rows) FROM sys.partitions p WHERE p.object_id = t.object_id AND p.index_id IN (0, 1)) AS estimated_rows, (SELECT SUM(a.total_pages) * 8192 FROM sys.partitions p JOIN sys.allocation_units a ON a.container_id = p.partition_id WHERE p.object_id = t.object_id) AS size_bytes FROM sys.tables t JOIN sys.schemas s ON s.schema_id = t.schema_id LEFT JOIN sys.extended_properties ep ON ep.major_id = t.object_id AND ep.minor_id = 0 AND ep.name = 'MS_Description' WHERE s.name = @P1 ORDER BY t.name",
            &[Some(schema)],
        )
        .await?;
    let views = pool
        .query(
            "SELECT v.name AS name, CAST(ep.value AS NVARCHAR(MAX)) AS comment FROM sys.views v JOIN sys.schemas s ON s.schema_id = v.schema_id LEFT JOIN sys.extended_properties ep ON ep.major_id = v.object_id AND ep.minor_id = 0 AND ep.name = 'MS_Description' WHERE s.name = @P1 ORDER BY v.name",
            &[Some(schema)],
        )
        .await?;
    let mut result = Vec::new();
    for row in &tables.rows {
        if let Some(name) = opt_string(row, "name") {
            result.push(TableSummary {
                name,
                schema: Some(schema.to_string()),
                kind: "BASE TABLE".into(),
                comment: opt_string(row, "comment"),
                estimated_rows: opt_i64(row, "estimated_rows"),
                size_bytes: opt_i64(row, "size_bytes"),
            });
        }
    }
    for row in &views.rows {
        if let Some(name) = opt_string(row, "name") {
            result.push(TableSummary {
                name,
                schema: Some(schema.to_string()),
                kind: "VIEW".into(),
                comment: opt_string(row, "comment"),
                estimated_rows: None,
                size_bytes: None,
            });
        }
    }
    result.sort_by(|left, right| left.name.cmp(&right.name));
    Ok(result)
}

fn build_table_ddl(
    schema: &str,
    table: &str,
    columns: &[ColumnInfo],
    indexes: &[IndexInfo],
    foreign_keys: &[ForeignKeyInfo],
) -> String {
    let definitions = columns
        .iter()
        .map(|column| {
            let mut definition = format!(
                "{} {}",
                quote_ident(&column.name, DatabaseType::Sqlserver),
                column.data_type
            );
            if column.auto_increment {
                definition.push_str(" IDENTITY(1,1)");
            }
            if column.primary_key {
                definition.push_str(" PRIMARY KEY");
            }
            if !column.nullable && !column.primary_key {
                definition.push_str(" NOT NULL");
            }
            if let Some(default) = column.default_value.as_deref() {
                definition.push_str(&format!(" DEFAULT {default}"));
            }
            definition
        })
        .collect::<Vec<_>>()
        .join(",\n  ");
    let target = qualified_table(DatabaseType::Sqlserver, "", Some(schema), table);
    let mut sql = format!("CREATE TABLE {target} (\n  {definitions}\n);");
    for index in indexes.iter().filter(|index| !index.primary) {
        sql.push_str(&format!(
            "\nCREATE {}INDEX {} ON {} ({});",
            if index.unique { "UNIQUE " } else { "" },
            quote_ident(&index.name, DatabaseType::Sqlserver),
            target,
            index
                .columns
                .iter()
                .map(|column| quote_ident(column, DatabaseType::Sqlserver))
                .collect::<Vec<_>>()
                .join(", ")
        ));
    }
    for foreign in foreign_keys {
        let referenced = qualified_table(
            DatabaseType::Sqlserver,
            "",
            foreign.referenced_schema.as_deref().or(Some(schema)),
            &foreign.referenced_table,
        );
        sql.push_str(&format!(
            "\nALTER TABLE {target} ADD CONSTRAINT {} FOREIGN KEY ({}) REFERENCES {referenced} ({});",
            quote_ident(&foreign.name, DatabaseType::Sqlserver),
            foreign
                .columns
                .iter()
                .map(|column| quote_ident(column, DatabaseType::Sqlserver))
                .collect::<Vec<_>>()
                .join(", "),
            foreign
                .referenced_columns
                .iter()
                .map(|column| quote_ident(column, DatabaseType::Sqlserver))
                .collect::<Vec<_>>()
                .join(", ")
        ));
    }
    sql
}

pub async fn get_table_metadata(
    pool: &SqlServerPool,
    database: &str,
    schema: Option<&str>,
    table: &str,
) -> AppResult<TableMetadata> {
    let schema = schema_name(schema);
    let column_rows = pool
        .query(
            "SELECT c.name AS name, ty.name AS data_type, c.max_length AS max_length, c.precision AS numeric_precision, c.scale AS numeric_scale, c.is_nullable AS nullable, c.is_identity AS is_identity, CAST(dc.definition AS NVARCHAR(MAX)) AS default_value, CAST(ep.value AS NVARCHAR(MAX)) AS comment, CASE WHEN pk.column_id IS NOT NULL THEN 1 ELSE 0 END AS is_primary_key FROM sys.columns c JOIN sys.objects o ON o.object_id = c.object_id AND o.type IN ('U', 'V') JOIN sys.schemas s ON s.schema_id = o.schema_id JOIN sys.types ty ON ty.user_type_id = c.user_type_id LEFT JOIN sys.default_constraints dc ON dc.parent_object_id = c.object_id AND dc.parent_column_id = c.column_id LEFT JOIN sys.extended_properties ep ON ep.major_id = c.object_id AND ep.minor_id = c.column_id AND ep.name = 'MS_Description' LEFT JOIN (SELECT ic.object_id, ic.column_id FROM sys.indexes i JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id WHERE i.is_primary_key = 1) pk ON pk.object_id = c.object_id AND pk.column_id = c.column_id WHERE s.name = @P1 AND o.name = @P2 ORDER BY c.column_id",
            &[Some(schema), Some(table)],
        )
        .await?;
    let columns = column_rows
        .rows
        .iter()
        .map(|row| {
            let data_type = opt_string(row, "data_type").unwrap_or_else(|| "nvarchar".into());
            let max_length = opt_i64(row, "max_length");
            let length = if matches!(
                data_type.to_ascii_lowercase().as_str(),
                "nvarchar" | "nchar"
            ) {
                max_length.filter(|value| *value > 0).map(|value| value / 2)
            } else {
                max_length.filter(|value| *value > 0)
            };
            ColumnInfo {
                name: opt_string(row, "name").unwrap_or_default(),
                data_type,
                postgres_bind_type: None,
                postgres_generated_expression: None,
                length,
                precision: opt_i64(row, "numeric_precision"),
                scale: opt_i64(row, "numeric_scale"),
                nullable: opt_bool(row, "nullable"),
                primary_key: opt_bool(row, "is_primary_key"),
                auto_increment: opt_bool(row, "is_identity"),
                default_value: opt_string(row, "default_value"),
                comment: opt_string(row, "comment"),
            }
        })
        .collect::<Vec<_>>();
    let index_rows = pool
        .query(
            "SELECT i.name AS name, i.is_unique AS is_unique, i.is_primary_key AS is_primary, i.type_desc AS index_type, CAST(STUFF((SELECT ',' + c.name FROM sys.index_columns ic JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id WHERE ic.object_id = i.object_id AND ic.index_id = i.index_id AND ic.is_included_column = 0 ORDER BY ic.key_ordinal FOR XML PATH('')), 1, 1, '') AS NVARCHAR(MAX)) AS columns_value FROM sys.indexes i JOIN sys.objects o ON o.object_id = i.object_id JOIN sys.schemas s ON s.schema_id = o.schema_id WHERE s.name = @P1 AND o.name = @P2 AND i.name IS NOT NULL ORDER BY i.name",
            &[Some(schema), Some(table)],
        )
        .await?;
    let indexes = index_rows
        .rows
        .iter()
        .map(|row| IndexInfo {
            name: opt_string(row, "name").unwrap_or_default(),
            columns: opt_string(row, "columns_value")
                .unwrap_or_default()
                .split(',')
                .filter(|value| !value.is_empty())
                .map(str::to_string)
                .collect(),
            unique: opt_bool(row, "is_unique"),
            primary: opt_bool(row, "is_primary"),
            index_type: opt_string(row, "index_type"),
        })
        .collect::<Vec<_>>();
    let foreign_rows = pool
        .query(
            "SELECT fk.name AS name, CAST(STUFF((SELECT ',' + c.name FROM sys.foreign_key_columns fkc JOIN sys.columns c ON c.object_id = fkc.parent_object_id AND c.column_id = fkc.parent_column_id WHERE fkc.constraint_object_id = fk.object_id ORDER BY fkc.constraint_column_id FOR XML PATH('')), 1, 1, '') AS NVARCHAR(MAX)) AS columns_value, rs.name AS ref_schema, rt.name AS ref_table, CAST(STUFF((SELECT ',' + rc.name FROM sys.foreign_key_columns fkc JOIN sys.columns rc ON rc.object_id = fkc.referenced_object_id AND rc.column_id = fkc.referenced_column_id WHERE fkc.constraint_object_id = fk.object_id ORDER BY fkc.constraint_column_id FOR XML PATH('')), 1, 1, '') AS NVARCHAR(MAX)) AS ref_columns, fk.update_referential_action_desc AS on_update, fk.delete_referential_action_desc AS on_delete FROM sys.foreign_keys fk JOIN sys.objects o ON o.object_id = fk.parent_object_id JOIN sys.schemas s ON s.schema_id = o.schema_id JOIN sys.tables rt ON rt.object_id = fk.referenced_object_id JOIN sys.schemas rs ON rs.schema_id = rt.schema_id WHERE s.name = @P1 AND o.name = @P2 ORDER BY fk.name",
            &[Some(schema), Some(table)],
        )
        .await?;
    let foreign_keys = foreign_rows
        .rows
        .iter()
        .map(|row| ForeignKeyInfo {
            name: opt_string(row, "name").unwrap_or_default(),
            columns: opt_string(row, "columns_value")
                .unwrap_or_default()
                .split(',')
                .filter(|value| !value.is_empty())
                .map(str::to_string)
                .collect(),
            referenced_schema: opt_string(row, "ref_schema"),
            referenced_table: opt_string(row, "ref_table").unwrap_or_default(),
            referenced_columns: opt_string(row, "ref_columns")
                .unwrap_or_default()
                .split(',')
                .filter(|value| !value.is_empty())
                .map(str::to_string)
                .collect(),
            on_update: opt_string(row, "on_update"),
            on_delete: opt_string(row, "on_delete"),
        })
        .collect::<Vec<_>>();
    let object_row = pool
        .query(
            "SELECT o.type AS type, CAST(ep.value AS NVARCHAR(MAX)) AS comment FROM sys.objects o JOIN sys.schemas s ON s.schema_id = o.schema_id LEFT JOIN sys.extended_properties ep ON ep.major_id = o.object_id AND ep.minor_id = 0 AND ep.name = 'MS_Description' WHERE s.name = @P1 AND o.name = @P2",
            &[Some(schema), Some(table)],
        )
        .await?;
    let object = object_row.rows.first();
    let kind = object
        .and_then(|row| opt_string(row, "type"))
        .map(|value| if value.trim() == "V" { "VIEW" } else { "BASE TABLE" })
        .unwrap_or("BASE TABLE");
    let is_view = kind == "VIEW";
    let ddl = if is_view {
        let definition = pool
            .query(
                "SELECT OBJECT_DEFINITION(OBJECT_ID(QUOTENAME(@P1) + N'.' + QUOTENAME(@P2))) AS definition",
                &[Some(schema), Some(table)],
            )
            .await
            .ok()
            .and_then(|rows| rows.rows.first().and_then(|row| opt_string(row, "definition")));
        definition.or_else(|| Some(build_table_ddl(schema, table, &columns, &indexes, &foreign_keys)))
    } else {
        Some(build_table_ddl(schema, table, &columns, &indexes, &foreign_keys))
    };
    Ok(TableMetadata {
        name: table.into(),
        schema: Some(schema.into()),
        database: database.into(),
        kind: kind.into(),
        comment: object.and_then(|row| opt_string(row, "comment")),
        columns,
        indexes,
        foreign_keys,
        ddl,
        capabilities: TableCapabilities {
            insert: !is_view,
            update: !is_view,
            delete: !is_view,
            create: true,
            alter: true,
            truncate: !is_view,
        },
    })
}

pub async fn get_object_counts(
    pool: &SqlServerPool,
    schema: Option<&str>,
    tables: &[TableSummary],
) -> AppResult<DatabaseObjectCounts> {
    let schema = schema_name(schema);
    let table_count = tables
        .iter()
        .filter(|table| !table.kind.to_lowercase().contains("view"))
        .count() as i64;
    let view_count = tables
        .iter()
        .filter(|table| table.kind.to_lowercase().contains("view"))
        .count() as i64;
    let rows = pool
        .query(
            "SELECT SUM(CASE WHEN o.type = 'P' THEN 1 ELSE 0 END) AS procedures, SUM(CASE WHEN o.type IN ('FN', 'IF', 'TF') THEN 1 ELSE 0 END) AS functions, SUM(CASE WHEN o.type = 'TR' THEN 1 ELSE 0 END) AS triggers FROM sys.objects o JOIN sys.schemas s ON s.schema_id = o.schema_id WHERE s.name = @P1",
            &[Some(schema)],
        )
        .await
        .ok();
    let row = rows.as_ref().and_then(|output| output.rows.first());
    Ok(DatabaseObjectCounts {
        tables: table_count,
        views: view_count,
        procedures: row.and_then(|row| opt_i64(row, "procedures")),
        functions: row.and_then(|row| opt_i64(row, "functions")),
        triggers: row.and_then(|row| opt_i64(row, "triggers")),
        events: None,
    })
}

pub async fn index_count(pool: &SqlServerPool, schema: Option<&str>) -> Option<usize> {
    let schema = schema_name(schema);
    let output = pool
        .query(
            "SELECT COUNT(*) AS count FROM sys.indexes i JOIN sys.objects o ON o.object_id = i.object_id JOIN sys.schemas s ON s.schema_id = o.schema_id WHERE i.name IS NOT NULL AND o.is_ms_shipped = 0 AND s.name = @P1",
            &[Some(schema)],
        )
        .await
        .ok()?;
    output
        .rows
        .first()
        .and_then(|row| opt_i64(row, "count"))
        .and_then(|value| usize::try_from(value).ok())
}

pub async fn overview_metrics(
    pool: &SqlServerPool,
) -> (Option<i64>, Option<i64>, Option<String>) {
    let size_bytes = pool
        .query(
            "SELECT SUM(CAST(size AS BIGINT)) * 8192 AS size_bytes FROM sys.database_files",
            &[],
        )
        .await
        .ok()
        .and_then(|output| output.rows.first().and_then(|row| opt_i64(row, "size_bytes")));
    let active_connections = pool
        .query(
            "SELECT COUNT(*) AS active_connections FROM sys.dm_exec_sessions WHERE is_user_process = 1",
            &[],
        )
        .await
        .ok()
        .and_then(|output| {
            output
                .rows
                .first()
                .and_then(|row| opt_i64(row, "active_connections"))
        });
    let charset = pool
        .query(
            "SELECT CAST(DATABASEPROPERTYEX(DB_NAME(), 'Collation') AS NVARCHAR(128)) AS charset",
            &[],
        )
        .await
        .ok()
        .and_then(|output| output.rows.first().and_then(|row| opt_string(row, "charset")));
    (size_bytes, active_connections, charset)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quotes_and_qualifies_sql_server_identifiers() {
        assert_eq!(quote_ident("a]b", DatabaseType::Sqlserver), "[a]]b]");
        assert_eq!(
            qualified_table(DatabaseType::Sqlserver, "shop", None, "users"),
            "[shop].[dbo].[users]"
        );
        assert_eq!(
            qualified_table(DatabaseType::Sqlserver, "", Some("sales"), "orders"),
            "[sales].[orders]"
        );
    }

    #[test]
    fn renders_sql_server_table_ddl() {
        let columns = vec![ColumnInfo {
            name: "id".into(),
            data_type: "int".into(),
            postgres_bind_type: None,
            postgres_generated_expression: None,
            length: None,
            precision: None,
            scale: None,
            nullable: false,
            primary_key: true,
            auto_increment: true,
            default_value: None,
            comment: None,
        }];
        let ddl = build_table_ddl("dbo", "items", &columns, &[], &[]);
        assert!(ddl.contains("CREATE TABLE [dbo].[items]"), "{ddl}");
        assert!(ddl.contains("[id] int IDENTITY(1,1) PRIMARY KEY"), "{ddl}");
    }
}
