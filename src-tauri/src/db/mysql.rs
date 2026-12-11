use super::qualified_table;
use super::AnyPool;
use crate::error::AppResult;
use crate::models::*;
use sqlx::Row;

pub async fn list_tables(
    pool: &AnyPool,
    database: &str,
    schema: Option<&str>,
) -> AppResult<Vec<TableSummary>> {
    let schema_name = schema.unwrap_or(database);
    let rows = sqlx::query("SELECT TABLE_NAME AS name,TABLE_TYPE AS kind,TABLE_COMMENT AS comment,TABLE_ROWS AS estimated_rows,DATA_LENGTH + INDEX_LENGTH AS size_bytes FROM information_schema.TABLES WHERE TABLE_SCHEMA=?1 ORDER BY TABLE_NAME").bind(schema_name).fetch_all(pool).await?;
    rows.iter()
        .map(|row| {
            Ok(TableSummary {
                name: row.try_get("name")?,
                schema: Some(schema_name.into()),
                kind: row.try_get::<String, _>("kind")?.to_uppercase(),
                comment: non_empty(row.try_get("comment")?),
                estimated_rows: row.try_get("estimated_rows")?,
                size_bytes: row.try_get("size_bytes")?,
            })
        })
        .collect()
}

pub async fn get_table_metadata(
    pool: &AnyPool,
    database: &str,
    schema: Option<&str>,
    table: &str,
) -> AppResult<TableMetadata> {
    let schema_name = schema.unwrap_or(database);
    let column_rows = sqlx::query("SELECT COLUMN_NAME AS name,DATA_TYPE AS data_type,CHARACTER_MAXIMUM_LENGTH AS char_length,NUMERIC_PRECISION AS precision,NUMERIC_SCALE AS scale,IS_NULLABLE AS nullable,COLUMN_KEY AS column_key,EXTRA AS extra,COLUMN_DEFAULT AS default_value,COLUMN_COMMENT AS comment FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=?1 AND TABLE_NAME=?2 ORDER BY ORDINAL_POSITION").bind(schema_name).bind(table).fetch_all(pool).await?;
    let columns = column_rows
        .iter()
        .map(|row| {
            let nullable: String = row.try_get("nullable").unwrap_or_default();
            let key: String = row.try_get("column_key").unwrap_or_default();
            let extra: String = row.try_get("extra").unwrap_or_default();
            Ok(ColumnInfo {
                name: row.try_get("name")?,
                data_type: row.try_get("data_type")?,
                length: row.try_get("char_length")?,
                precision: row.try_get("precision")?,
                scale: row.try_get("scale")?,
                nullable: nullable.eq_ignore_ascii_case("YES"),
                primary_key: key == "PRI",
                auto_increment: extra.to_uppercase().contains("AUTO_INCREMENT"),
                default_value: row.try_get("default_value")?,
                comment: non_empty(row.try_get("comment")?),
            })
        })
        .collect::<AppResult<Vec<_>>>()?;
    let index_rows = sqlx::query("SELECT INDEX_NAME AS name,MIN(NON_UNIQUE) AS non_unique,GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS columns_value,INDEX_TYPE AS index_type FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=?1 AND TABLE_NAME=?2 GROUP BY INDEX_NAME,INDEX_TYPE ORDER BY INDEX_NAME").bind(schema_name).bind(table).fetch_all(pool).await?;
    let indexes = index_rows
        .iter()
        .map(|row| {
            Ok(IndexInfo {
                name: row.try_get("name")?,
                columns: row
                    .try_get::<String, _>("columns_value")?
                    .split(',')
                    .map(str::to_string)
                    .collect(),
                unique: row.try_get::<i64, _>("non_unique")? == 0,
                primary: row.try_get::<String, _>("name")? == "PRIMARY",
                index_type: row.try_get("index_type")?,
            })
        })
        .collect::<AppResult<Vec<_>>>()?;
    let foreign_rows = sqlx::query("SELECT k.CONSTRAINT_NAME AS name,GROUP_CONCAT(k.COLUMN_NAME ORDER BY k.ORDINAL_POSITION) AS columns_value,k.REFERENCED_TABLE_SCHEMA AS ref_schema,k.REFERENCED_TABLE_NAME AS ref_table,GROUP_CONCAT(k.REFERENCED_COLUMN_NAME ORDER BY k.ORDINAL_POSITION) AS ref_columns,r.UPDATE_RULE AS on_update,r.DELETE_RULE AS on_delete FROM information_schema.KEY_COLUMN_USAGE k JOIN information_schema.REFERENTIAL_CONSTRAINTS r ON r.CONSTRAINT_SCHEMA=k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME=k.CONSTRAINT_NAME AND r.TABLE_NAME=k.TABLE_NAME WHERE k.TABLE_SCHEMA=?1 AND k.TABLE_NAME=?2 AND k.REFERENCED_TABLE_NAME IS NOT NULL GROUP BY k.CONSTRAINT_NAME,k.REFERENCED_TABLE_SCHEMA,k.REFERENCED_TABLE_NAME,r.UPDATE_RULE,r.DELETE_RULE").bind(schema_name).bind(table).fetch_all(pool).await?;
    let foreign_keys = foreign_rows
        .iter()
        .map(|row| {
            Ok(ForeignKeyInfo {
                name: row.try_get("name")?,
                columns: row
                    .try_get::<String, _>("columns_value")?
                    .split(',')
                    .map(str::to_string)
                    .collect(),
                referenced_schema: row.try_get("ref_schema")?,
                referenced_table: row.try_get("ref_table")?,
                referenced_columns: row
                    .try_get::<String, _>("ref_columns")?
                    .split(',')
                    .map(str::to_string)
                    .collect(),
                on_update: row.try_get("on_update")?,
                on_delete: row.try_get("on_delete")?,
            })
        })
        .collect::<AppResult<Vec<_>>>()?;
    let ddl = sqlx::query(&format!(
        "SHOW CREATE TABLE {}",
        qualified_table(DatabaseType::Mysql, database, Some(schema_name), table)
    ))
    .fetch_optional(pool)
    .await?
    .and_then(|row| row.try_get::<Option<String>, _>(1).ok().flatten());
    let table_rows = sqlx::query("SELECT TABLE_COMMENT AS comment,TABLE_TYPE AS kind FROM information_schema.TABLES WHERE TABLE_SCHEMA=?1 AND TABLE_NAME=?2").bind(schema_name).bind(table).fetch_optional(pool).await?;
    Ok(TableMetadata {
        name: table.into(),
        schema: Some(schema_name.into()),
        database: database.into(),
        kind: table_rows
            .as_ref()
            .and_then(|row| row.try_get::<String, _>("kind").ok())
            .map(|kind| kind.to_uppercase())
            .unwrap_or_else(|| "BASE TABLE".into()),
        comment: table_rows
            .as_ref()
            .and_then(|row| row.try_get::<Option<String>, _>("comment").ok().flatten())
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

fn non_empty(value: Option<String>) -> Option<String> {
    value.filter(|value| !value.is_empty())
}
