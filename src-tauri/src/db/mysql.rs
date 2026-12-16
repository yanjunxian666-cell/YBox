use super::qualified_table;
use crate::error::{AppError, AppResult};
use crate::models::*;
use sqlx::{mysql::MySqlRow, MySql, MySqlPool, Row, Type, ValueRef};

pub async fn list_databases(pool: &MySqlPool) -> AppResult<Vec<DatabaseInfo>> {
    let rows = sqlx::query(
        "SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA ORDER BY SCHEMA_NAME",
    )
    .fetch_all(pool)
    .await?;
    rows.iter()
        .map(|row| {
            Ok(DatabaseInfo {
                name: required_text(row, "name")?,
                size_bytes: None,
            })
        })
        .collect()
}

pub async fn list_schemas(pool: &MySqlPool, active_database: &str) -> AppResult<Vec<SchemaInfo>> {
    let rows = sqlx::query(
        "SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA WHERE SCHEMA_NAME=? ORDER BY SCHEMA_NAME",
    )
    .bind(active_database)
    .fetch_all(pool)
    .await?;
    rows.iter()
        .map(|row| {
            Ok(SchemaInfo {
                name: required_text(row, "name")?,
                owner: None,
            })
        })
        .collect()
}

pub async fn overview_metrics(
    pool: &MySqlPool,
    database: &str,
) -> (Option<i64>, Option<i64>, Option<String>) {
    let size_bytes = sqlx::query_scalar::<_, String>(
        "SELECT CAST(COALESCE(SUM(CAST(DATA_LENGTH AS DECIMAL(65, 0)) + INDEX_LENGTH), 0) AS CHAR) FROM information_schema.TABLES WHERE TABLE_SCHEMA=?",
    )
    .bind(database)
    .fetch_one(pool)
    .await
    .ok()
    .and_then(|size| size.parse().ok());
    let active_connections = sqlx::query_scalar::<_, i64>(
        "SELECT CAST(COUNT(*) AS SIGNED) FROM information_schema.PROCESSLIST",
    )
    .fetch_one(pool)
    .await
    .ok();
    let charset = sqlx::query_scalar::<_, String>(
        "SELECT DEFAULT_CHARACTER_SET_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME=?",
    )
    .bind(database)
    .fetch_optional(pool)
    .await
    .ok()
    .flatten();
    (size_bytes, active_connections, charset)
}

pub async fn list_tables(
    pool: &MySqlPool,
    database: &str,
    schema: Option<&str>,
) -> AppResult<Vec<TableSummary>> {
    let schema_name = schema
        .filter(|value| !value.trim().is_empty())
        .unwrap_or(database);
    let rows = sqlx::query("SELECT TABLE_NAME AS name,TABLE_TYPE AS kind,CONVERT(TABLE_COMMENT USING utf8mb4) AS comment,TABLE_ROWS AS estimated_rows,DATA_LENGTH + INDEX_LENGTH AS size_bytes FROM information_schema.TABLES WHERE TABLE_SCHEMA=? ORDER BY TABLE_NAME").bind(schema_name).fetch_all(pool).await?;
    rows.iter()
        .map(|row| {
            Ok(TableSummary {
                name: required_text(row, "name")?,
                schema: Some(schema_name.into()),
                kind: required_text(row, "kind")?.to_uppercase(),
                comment: non_empty(optional_text(row, "comment")),
                estimated_rows: optional_integer(row, "estimated_rows")?,
                size_bytes: optional_integer(row, "size_bytes")?,
            })
        })
        .collect()
}

pub async fn get_table_metadata(
    pool: &MySqlPool,
    database: &str,
    schema: Option<&str>,
    table: &str,
) -> AppResult<TableMetadata> {
    let schema_name = schema
        .filter(|value| !value.trim().is_empty())
        .unwrap_or(database);
    let column_rows = sqlx::query("SELECT COLUMN_NAME AS name,DATA_TYPE AS data_type,CHARACTER_MAXIMUM_LENGTH AS char_length,NUMERIC_PRECISION AS numeric_precision,NUMERIC_SCALE AS numeric_scale,IS_NULLABLE AS nullable,COLUMN_KEY AS column_key,EXTRA AS extra,CONVERT(COLUMN_DEFAULT USING utf8mb4) AS default_value,CONVERT(COLUMN_COMMENT USING utf8mb4) AS comment FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME=? ORDER BY ORDINAL_POSITION").bind(schema_name).bind(table).fetch_all(pool).await?;
    let columns = column_rows
        .iter()
        .map(|row| {
            let nullable = optional_text(row, "nullable").unwrap_or_default();
            let key = optional_text(row, "column_key").unwrap_or_default();
            let extra = optional_text(row, "extra").unwrap_or_default();
            Ok(ColumnInfo {
                name: required_text(row, "name")?,
                data_type: required_text(row, "data_type")?,
                postgres_bind_type: None,
                postgres_generated_expression: None,
                length: optional_integer(row, "char_length")?,
                precision: optional_integer(row, "numeric_precision")?,
                scale: optional_integer(row, "numeric_scale")?,
                nullable: nullable.eq_ignore_ascii_case("YES"),
                primary_key: key == "PRI",
                auto_increment: extra.to_uppercase().contains("AUTO_INCREMENT"),
                default_value: optional_text(row, "default_value"),
                comment: non_empty(optional_text(row, "comment")),
            })
        })
        .collect::<AppResult<Vec<_>>>()?;
    let index_rows = sqlx::query("SELECT INDEX_NAME AS name,MIN(NON_UNIQUE) AS non_unique,CONVERT(GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) USING utf8mb4) AS columns_value,INDEX_TYPE AS index_type FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=? AND TABLE_NAME=? GROUP BY INDEX_NAME,INDEX_TYPE ORDER BY INDEX_NAME").bind(schema_name).bind(table).fetch_all(pool).await?;
    let indexes = index_rows
        .iter()
        .map(|row| {
            Ok(IndexInfo {
                name: required_text(row, "name")?,
                columns: optional_text(row, "columns_value")
                    .unwrap_or_default()
                    .split(',')
                    .map(str::to_string)
                    .collect(),
                unique: optional_integer(row, "non_unique")? == Some(0),
                primary: required_text(row, "name")? == "PRIMARY",
                index_type: optional_text(row, "index_type"),
            })
        })
        .collect::<AppResult<Vec<_>>>()?;
    let foreign_rows = sqlx::query("SELECT k.CONSTRAINT_NAME AS name,CONVERT(GROUP_CONCAT(k.COLUMN_NAME ORDER BY k.ORDINAL_POSITION) USING utf8mb4) AS columns_value,k.REFERENCED_TABLE_SCHEMA AS ref_schema,k.REFERENCED_TABLE_NAME AS ref_table,CONVERT(GROUP_CONCAT(k.REFERENCED_COLUMN_NAME ORDER BY k.ORDINAL_POSITION) USING utf8mb4) AS ref_columns,r.UPDATE_RULE AS on_update,r.DELETE_RULE AS on_delete FROM information_schema.KEY_COLUMN_USAGE k JOIN information_schema.REFERENTIAL_CONSTRAINTS r ON r.CONSTRAINT_SCHEMA=k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME=k.CONSTRAINT_NAME AND r.TABLE_NAME=k.TABLE_NAME WHERE k.TABLE_SCHEMA=? AND k.TABLE_NAME=? AND k.REFERENCED_TABLE_NAME IS NOT NULL GROUP BY k.CONSTRAINT_NAME,k.REFERENCED_TABLE_SCHEMA,k.REFERENCED_TABLE_NAME,r.UPDATE_RULE,r.DELETE_RULE").bind(schema_name).bind(table).fetch_all(pool).await?;
    let foreign_keys = foreign_rows
        .iter()
        .map(|row| {
            Ok(ForeignKeyInfo {
                name: required_text(row, "name")?,
                columns: optional_text(row, "columns_value")
                    .unwrap_or_default()
                    .split(',')
                    .map(str::to_string)
                    .collect(),
                referenced_schema: optional_text(row, "ref_schema"),
                referenced_table: required_text(row, "ref_table")?,
                referenced_columns: optional_text(row, "ref_columns")
                    .unwrap_or_default()
                    .split(',')
                    .map(str::to_string)
                    .collect(),
                on_update: optional_text(row, "on_update"),
                on_delete: optional_text(row, "on_delete"),
            })
        })
        .collect::<AppResult<Vec<_>>>()?;
    let ddl = sqlx::query(&format!(
        "SHOW CREATE TABLE {}",
        qualified_table(DatabaseType::Mysql, database, Some(schema_name), table)
    ))
    .fetch_optional(pool)
    .await?
    .and_then(|row| optional_text(&row, "Create Table"));
    let table_rows = sqlx::query("SELECT CONVERT(TABLE_COMMENT USING utf8mb4) AS comment,TABLE_TYPE AS kind FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_NAME=?").bind(schema_name).bind(table).fetch_optional(pool).await?;
    Ok(TableMetadata {
        name: table.into(),
        schema: Some(schema_name.into()),
        database: database.into(),
        kind: table_rows
            .as_ref()
            .and_then(|row| optional_text(row, "kind"))
            .map(|kind| kind.to_uppercase())
            .unwrap_or_else(|| "BASE TABLE".into()),
        comment: table_rows
            .as_ref()
            .and_then(|row| optional_text(row, "comment"))
            .filter(|value| !value.is_empty()),
        columns,
        indexes,
        foreign_keys,
        ddl,
        capabilities: TableCapabilities {
            insert: true,
            update: true,
            delete: true,
            create: true,
            alter: true,
            truncate: true,
        },
    })
}

pub async fn get_object_counts(
    pool: &MySqlPool,
    database: &str,
    tables: &[TableSummary],
) -> AppResult<DatabaseObjectCounts> {
    let table_count = tables
        .iter()
        .filter(|table| !table.kind.to_lowercase().contains("view"))
        .count() as i64;
    let view_count = tables
        .iter()
        .filter(|table| table.kind.to_lowercase().contains("view"))
        .count() as i64;
    let procedures = sqlx::query_scalar::<_, i64>(
        "SELECT CAST(COUNT(*) AS SIGNED) FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA=? AND ROUTINE_TYPE='PROCEDURE'",
    )
    .bind(database)
    .fetch_one(pool)
    .await
    .ok();
    let functions = sqlx::query_scalar::<_, i64>(
        "SELECT CAST(COUNT(*) AS SIGNED) FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA=? AND ROUTINE_TYPE='FUNCTION'",
    )
    .bind(database)
    .fetch_one(pool)
    .await
    .ok();
    let triggers = sqlx::query_scalar::<_, i64>(
        "SELECT CAST(COUNT(*) AS SIGNED) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=?",
    )
    .bind(database)
    .fetch_one(pool)
    .await
    .ok();
    let events = sqlx::query_scalar::<_, i64>(
        "SELECT CAST(COUNT(*) AS SIGNED) FROM information_schema.EVENTS WHERE EVENT_SCHEMA=?",
    )
    .bind(database)
    .fetch_one(pool)
    .await
    .ok();
    Ok(DatabaseObjectCounts {
        tables: table_count,
        views: view_count,
        procedures,
        functions,
        triggers,
        events,
    })
}

fn non_empty(value: Option<String>) -> Option<String> {
    value.filter(|value| !value.is_empty())
}

fn optional_integer(row: &MySqlRow, column: &str) -> AppResult<Option<i64>> {
    let raw = row.try_get_raw(column)?;
    if raw.is_null() {
        return Ok(None);
    }
    if <u64 as Type<MySql>>::compatible(&raw.type_info()) {
        return Ok(i64::try_from(row.try_get::<u64, _>(column)?).ok());
    }
    Ok(Some(row.try_get::<i64, _>(column)?))
}

fn optional_text(row: &MySqlRow, column: &str) -> Option<String> {
    row.try_get_unchecked::<Option<&[u8]>, _>(column)
        .ok()
        .flatten()
        .map(|value| String::from_utf8_lossy(value).into_owned())
}

fn required_text(row: &MySqlRow, column: &str) -> AppResult<String> {
    optional_text(row, column).ok_or_else(|| {
        AppError::validation(format!("MySQL metadata field '{column}' is unavailable"))
    })
}
