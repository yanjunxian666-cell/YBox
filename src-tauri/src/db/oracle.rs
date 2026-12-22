use super::{quote_ident, qualified_table, QueryOutput};
use crate::error::{AppError, AppResult};
use crate::models::*;
use base64::Engine as _;
use oracle_rs::{ColumnInfo as OracleColumnInfo, Config, Connection, LobValue, OracleType, QueryResult, Value as OracleValue};
use serde_json::{Map, Value};
use std::sync::Arc;
use std::time::Duration;

pub struct OraclePool {
    connection: Arc<Connection>,
}

impl Clone for OraclePool {
    fn clone(&self) -> Self {
        Self {
            connection: self.connection.clone(),
        }
    }
}

fn oracle_error(error: impl std::fmt::Display) -> AppError {
    AppError::validation(format!("Oracle: {error}"))
}

pub async fn connect(
    stored: &StoredConnection,
    password: Option<&str>,
    timeout_secs: u64,
) -> AppResult<OraclePool> {
    let host = stored
        .host
        .as_deref()
        .map(str::trim)
        .filter(|host| !host.is_empty())
        .ok_or_else(|| AppError::validation("Oracle host is required"))?;
    let port = stored.port.unwrap_or(1521);
    let service = stored.database.trim();
    if service.is_empty() {
        return Err(AppError::validation("Oracle service name is required"));
    }
    let username = stored.username.as_deref().unwrap_or("").trim();
    if username.is_empty() {
        return Err(AppError::validation("Oracle username is required"));
    }
    let timeout = Duration::from_secs(timeout_secs.clamp(1, 120));
    let mut config = Config::new(
        host,
        port,
        service,
        username,
        password.unwrap_or(""),
    )
    .connect_timeout(timeout)
    .with_statement_cache_size(64);
    if matches!(
        stored.ssl_mode.as_deref().unwrap_or("prefer"),
        "require" | "required" | "verify-ca" | "verify_ca" | "verify-full" | "verify_identity" | "verify-identity"
    ) {
        config = config.with_tls().map_err(oracle_error)?;
    } else if !matches!(
        stored.ssl_mode.as_deref().unwrap_or("prefer"),
        "prefer" | "preferred" | "disable" | "disabled"
    ) {
        return Err(AppError::validation(format!(
            "Unsupported Oracle SSL mode: {}",
            stored.ssl_mode.as_deref().unwrap_or_default()
        )));
    }
    let connection = tokio::time::timeout(timeout, Connection::connect_with_config(config))
        .await
        .map_err(|_| AppError::validation("连接 Oracle 超时"))?
        .map_err(oracle_error)?;
    Ok(OraclePool {
        connection: Arc::new(connection),
    })
}

fn bind_values(values: &[Option<&str>]) -> Vec<OracleValue> {
    values
        .iter()
        .map(|value| match value {
            Some(value) => OracleValue::String((*value).to_string()),
            None => OracleValue::Null,
        })
        .collect()
}

fn value_to_json(value: &OracleValue, column: Option<&OracleColumnInfo>) -> Value {
    match value {
        OracleValue::Null => Value::Null,
        OracleValue::String(value) => Value::String(value.clone()),
        OracleValue::Bytes(value) => Value::String(
            base64::engine::general_purpose::STANDARD.encode(value),
        ),
        OracleValue::Integer(value) => Value::Number((*value).into()),
        OracleValue::Float(value) => serde_json::Number::from_f64(*value)
            .map(Value::Number)
            .unwrap_or(Value::Null),
        OracleValue::Number(number) => {
            if let Ok(value) = number.to_i64() {
                Value::Number(value.into())
            } else if let Ok(value) = number.to_f64() {
                serde_json::Number::from_f64(value)
                    .map(Value::Number)
                    .unwrap_or_else(|| Value::String(number.as_str().to_string()))
            } else {
                Value::String(number.as_str().to_string())
            }
        }
        OracleValue::Date(date) => Value::String(format!(
            "{:04}-{:02}-{:02} {:02}:{:02}:{:02}",
            date.year, date.month, date.day, date.hour, date.minute, date.second
        )),
        OracleValue::Timestamp(timestamp) => {
            let mut text = format!(
                "{:04}-{:02}-{:02} {:02}:{:02}:{:02}.{:06}",
                timestamp.year,
                timestamp.month,
                timestamp.day,
                timestamp.hour,
                timestamp.minute,
                timestamp.second,
                timestamp.microsecond
            );
            if timestamp.has_timezone() {
                text.push_str(&format!(
                    " {:+03}:{:02}",
                    timestamp.tz_hour_offset, timestamp.tz_minute_offset
                ));
            }
            Value::String(text)
        }
        OracleValue::RowId(rowid) => Value::String(format!("{rowid}")),
        OracleValue::Boolean(value) => Value::Bool(*value),
        OracleValue::Lob(lob) => match lob {
            LobValue::Inline(bytes) => {
                if column.is_some_and(|column| column.oracle_type == OracleType::Clob) {
                    Value::String(String::from_utf8_lossy(bytes).into_owned())
                } else {
                    Value::String(base64::engine::general_purpose::STANDARD.encode(bytes.as_ref()))
                }
            }
            LobValue::Empty => Value::String(String::new()),
            LobValue::Null => Value::Null,
            LobValue::Locator(_) => Value::String("[LOB]".into()),
        },
        OracleValue::Json(value) => value.clone(),
        OracleValue::Vector(_) | OracleValue::Cursor(_) | OracleValue::Collection(_) => {
            Value::String(value.to_string())
        }
    }
}

fn result_to_output(result: QueryResult) -> QueryOutput {
    let columns = result
        .columns
        .iter()
        .map(|column| column.name.clone())
        .collect::<Vec<_>>();
    let rows = result
        .rows
        .iter()
        .map(|row| {
            let mut values = Map::new();
            for (index, value) in row.values().iter().enumerate() {
                let name = columns
                    .get(index)
                    .cloned()
                    .unwrap_or_else(|| format!("column_{}", index + 1));
                values.insert(name, value_to_json(value, result.columns.get(index)));
            }
            values
        })
        .collect();
    QueryOutput { columns, rows }
}

impl OraclePool {
    pub async fn query(&self, sql: &str, binds: &[Option<&str>]) -> AppResult<QueryOutput> {
        let values = bind_values(binds);
        let result = self
            .connection
            .query(sql, &values)
            .await
            .map_err(oracle_error)?;
        Ok(result_to_output(result))
    }

    async fn execute_transaction_control(&self, sql: &str) -> AppResult<Option<u64>> {
        let trimmed = sql.trim();
        let upper = trimmed.to_ascii_uppercase();
        if upper == "COMMIT" || upper.starts_with("COMMIT ") {
            self.connection.commit().await.map_err(oracle_error)?;
            return Ok(Some(0));
        }
        if upper == "ROLLBACK" || upper == "ROLLBACK WORK" {
            self.connection.rollback().await.map_err(oracle_error)?;
            return Ok(Some(0));
        }
        if let Some(name) = upper.strip_prefix("SAVEPOINT ") {
            self.connection
                .savepoint(name.trim())
                .await
                .map_err(oracle_error)?;
            return Ok(Some(0));
        }
        if let Some(rest) = upper.strip_prefix("ROLLBACK TO ") {
            let name = rest.trim().strip_prefix("SAVEPOINT ").unwrap_or(rest.trim());
            self.connection
                .rollback_to_savepoint(name)
                .await
                .map_err(oracle_error)?;
            return Ok(Some(0));
        }
        Ok(None)
    }

    /// Execute a statement inside a multi-statement batch without committing.
    pub async fn execute_in_batch(&self, sql: &str, binds: &[Option<&str>]) -> AppResult<u64> {
        if let Some(affected) = self.execute_transaction_control(sql).await? {
            return Ok(affected);
        }
        let values = bind_values(binds);
        let result = self
            .connection
            .execute(sql.trim(), &values)
            .await
            .map_err(oracle_error)?;
        Ok(result.rows_affected)
    }

    pub async fn execute(&self, sql: &str, binds: &[Option<&str>]) -> AppResult<u64> {
        if let Some(affected) = self.execute_transaction_control(sql).await? {
            return Ok(affected);
        }
        let affected = self.execute_in_batch(sql, binds).await?;
        // oracle-rs keeps transactions open until an explicit commit. Match the
        // autocommit behaviour of the other SQL engines for standalone statements.
        self.connection.commit().await.map_err(oracle_error)?;
        Ok(affected)
    }

    pub async fn commit(&self) -> AppResult<()> {
        self.connection.commit().await.map_err(oracle_error)
    }

    pub async fn rollback(&self) -> AppResult<()> {
        self.connection.rollback().await.map_err(oracle_error)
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
        Some(Value::String(value)) => value.trim().parse().ok(),
        Some(Value::Bool(value)) => Some(i64::from(*value)),
        _ => None,
    }
}

fn opt_bool(row: &Map<String, Value>, key: &str) -> bool {
    match row.get(key) {
        Some(Value::Bool(value)) => *value,
        Some(Value::Number(value)) => value.as_i64().unwrap_or(0) != 0,
        Some(Value::String(value)) => matches!(value.trim().to_ascii_uppercase().as_str(), "Y" | "YES" | "1" | "TRUE"),
        _ => false,
    }
}

pub async fn version(pool: &OraclePool) -> AppResult<String> {
    let rows = pool
        .query(
            "SELECT version AS \"version\" FROM product_component_version WHERE ROWNUM = 1",
            &[],
        )
        .await?;
    Ok(rows
        .rows
        .first()
        .and_then(|row| opt_string(row, "version"))
        .unwrap_or_else(|| "Unknown".into()))
}

pub async fn list_databases(pool: &OraclePool, service: &str) -> AppResult<Vec<DatabaseInfo>> {
    let size_bytes = pool
        .query(
            "SELECT SUM(bytes) AS \"size_bytes\" FROM user_segments",
            &[],
        )
        .await
        .ok()
        .and_then(|output| {
            output
                .rows
                .first()
                .and_then(|row| opt_i64(row, "size_bytes"))
        });
    let name = if service.trim().is_empty() {
        "ORCL".to_string()
    } else {
        service.trim().to_string()
    };
    Ok(vec![DatabaseInfo { name, size_bytes }])
}

pub async fn list_schemas(pool: &OraclePool) -> AppResult<Vec<SchemaInfo>> {
    let rows = pool
        .query(
            "SELECT owner AS \"name\" FROM (SELECT DISTINCT owner FROM all_tables WHERE owner NOT IN ('SYS', 'SYSTEM', 'OUTLN', 'XDB', 'WMSYS', 'CTXSYS', 'MDSYS', 'ORDSYS', 'ORDDATA', 'OLAPSYS', 'DBSNMP', 'APPQOSSYS', 'AUDSYS', 'GSMADMIN_INTERNAL', 'OJVMSYS', 'LBACSYS', 'DVSYS', 'DVF', 'GGSYS', 'ANONYMOUS', 'EXFSYS', 'SI_INFORMTN_SCHEMA', 'MDDATA', 'DIP', 'ORACLE_OCM', 'FLOWS_FILES', 'APEX_PUBLIC_USER', 'SYSBACKUP', 'SYSDG', 'SYSKM', 'SYSRAC', 'DBSFWUSER', 'REMOTE_SCHEDULER_AGENT') UNION SELECT SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA') FROM dual) ORDER BY CASE WHEN owner = SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA') THEN 0 ELSE 1 END, owner",
            &[],
        )
        .await?;
    Ok(rows
        .rows
        .iter()
        .filter_map(|row| {
            opt_string(row, "name").map(|name| SchemaInfo {
                name,
                owner: None,
            })
        })
        .collect())
}

pub async fn index_count(pool: &OraclePool, schema: Option<&str>) -> Option<usize> {
    let schema = resolve_schema(pool, schema).await.ok()?;
    let output = pool
        .query(
            "SELECT COUNT(*) AS \"count\" FROM all_indexes WHERE table_owner = :1",
            &[Some(schema.as_str())],
        )
        .await
        .ok()?;
    output
        .rows
        .first()
        .and_then(|row| opt_i64(row, "count"))
        .and_then(|value| usize::try_from(value).ok())
}

async fn resolve_schema(pool: &OraclePool, schema: Option<&str>) -> AppResult<String> {
    if let Some(schema) = schema.map(str::trim).filter(|value| !value.is_empty()) {
        return Ok(schema.to_ascii_uppercase());
    }
    let rows = pool
        .query(
            "SELECT SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA') AS \"schema\" FROM dual",
            &[],
        )
        .await?;
    rows.rows
        .first()
        .and_then(|row| opt_string(row, "schema"))
        .filter(|value| !value.trim().is_empty())
        .map(|value| value.to_ascii_uppercase())
        .ok_or_else(|| AppError::validation("无法读取 Oracle 当前模式"))
}

pub async fn list_tables(
    pool: &OraclePool,
    schema: Option<&str>,
) -> AppResult<Vec<TableSummary>> {
    let schema = resolve_schema(pool, schema).await?;
    let tables = pool
        .query(
            "SELECT t.table_name AS \"name\", c.comments AS \"comment\", t.num_rows AS \"estimated_rows\", (SELECT SUM(b.bytes) FROM all_segments b WHERE b.owner = t.owner AND b.segment_name = t.table_name) AS \"size_bytes\" FROM all_tables t LEFT JOIN all_tab_comments c ON c.owner = t.owner AND c.table_name = t.table_name WHERE t.owner = :1 ORDER BY t.table_name",
            &[Some(schema.as_str())],
        )
        .await?;
    let views = pool
        .query(
            "SELECT v.view_name AS \"name\", c.comments AS \"comment\" FROM all_views v LEFT JOIN all_tab_comments c ON c.owner = v.owner AND c.table_name = v.view_name WHERE v.owner = :1 ORDER BY v.view_name",
            &[Some(schema.as_str())],
        )
        .await?;
    let mut result = Vec::new();
    for row in &tables.rows {
        if let Some(name) = opt_string(row, "name") {
            result.push(TableSummary {
                name,
                schema: Some(schema.clone()),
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
                schema: Some(schema.clone()),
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
    schema: Option<&str>,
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
                quote_ident(&column.name, DatabaseType::Oracle),
                column.data_type
            );
            if column.auto_increment {
                definition.push_str(" GENERATED BY DEFAULT AS IDENTITY");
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
    let target = qualified_table(DatabaseType::Oracle, "", schema, table);
    let mut sql = format!("CREATE TABLE {target} (\n  {definitions}\n);");
    for index in indexes.iter().filter(|index| !index.primary) {
        sql.push_str(&format!(
            "\nCREATE {}INDEX {} ON {} ({});",
            if index.unique { "UNIQUE " } else { "" },
            quote_ident(&index.name, DatabaseType::Oracle),
            target,
            index
                .columns
                .iter()
                .map(|column| quote_ident(column, DatabaseType::Oracle))
                .collect::<Vec<_>>()
                .join(", ")
        ));
    }
    for foreign in foreign_keys {
        let referenced = qualified_table(
            DatabaseType::Oracle,
            "",
            foreign.referenced_schema.as_deref().or(schema),
            &foreign.referenced_table,
        );
        sql.push_str(&format!(
            "\nALTER TABLE {target} ADD CONSTRAINT {} FOREIGN KEY ({}) REFERENCES {referenced} ({});",
            quote_ident(&foreign.name, DatabaseType::Oracle),
            foreign
                .columns
                .iter()
                .map(|column| quote_ident(column, DatabaseType::Oracle))
                .collect::<Vec<_>>()
                .join(", "),
            foreign
                .referenced_columns
                .iter()
                .map(|column| quote_ident(column, DatabaseType::Oracle))
                .collect::<Vec<_>>()
                .join(", ")
        ));
    }
    sql
}

pub async fn get_table_metadata(
    pool: &OraclePool,
    database: &str,
    schema: Option<&str>,
    table: &str,
) -> AppResult<TableMetadata> {
    let schema = resolve_schema(pool, schema).await?;
    let table_bind = table.trim().to_ascii_uppercase();
    let column_rows = pool
        .query(
            "SELECT c.column_name AS \"name\", c.data_type AS \"data_type\", c.data_length AS \"data_length\", c.data_precision AS \"data_precision\", c.data_scale AS \"data_scale\", c.nullable AS \"nullable\", c.data_default AS \"default_value\", cc.comments AS \"comment\", c.identity_column AS \"identity_column\", c.virtual_column AS \"virtual_column\", CASE WHEN pk.column_name IS NOT NULL THEN 1 ELSE 0 END AS \"is_primary_key\" FROM all_tab_columns c LEFT JOIN all_col_comments cc ON cc.owner = c.owner AND cc.table_name = c.table_name AND cc.column_name = c.column_name LEFT JOIN (SELECT cols.owner, cols.table_name, cols.column_name FROM all_constraints cons JOIN all_cons_columns cols ON cols.owner = cons.owner AND cols.constraint_name = cons.constraint_name WHERE cons.constraint_type = 'P') pk ON pk.owner = c.owner AND pk.table_name = c.table_name AND pk.column_name = c.column_name WHERE c.owner = :1 AND c.table_name = :2 ORDER BY c.column_id",
            &[Some(schema.as_str()), Some(table_bind.as_str())],
        )
        .await?;
    let columns = column_rows
        .rows
        .iter()
        .map(|row| {
            let identity = opt_string(row, "identity_column")
                .is_some_and(|value| value.eq_ignore_ascii_case("YES"));
            let nullable = opt_string(row, "nullable")
                .is_some_and(|value| value.eq_ignore_ascii_case("Y"));
            let default_value = opt_string(row, "default_value")
                .map(|value| value.trim().trim_end_matches(' ').to_string())
                .filter(|value| !value.is_empty() && !value.eq_ignore_ascii_case("NULL"));
            ColumnInfo {
                name: opt_string(row, "name").unwrap_or_default(),
                data_type: opt_string(row, "data_type").unwrap_or_default(),
                postgres_bind_type: None,
                postgres_generated_expression: opt_string(row, "virtual_column")
                    .is_some_and(|value| value.eq_ignore_ascii_case("YES"))
                    .then_some(default_value.clone().unwrap_or_default()),
                length: opt_i64(row, "data_length"),
                precision: opt_i64(row, "data_precision"),
                scale: opt_i64(row, "data_scale"),
                nullable,
                primary_key: opt_bool(row, "is_primary_key"),
                auto_increment: identity,
                default_value,
                comment: opt_string(row, "comment"),
            }
        })
        .collect::<Vec<_>>();
    let index_rows = pool
        .query(
            "SELECT i.index_name AS \"name\", i.uniqueness AS \"uniqueness\", i.index_type AS \"index_type\", MAX(CASE WHEN cons.constraint_type = 'P' THEN 1 ELSE 0 END) AS \"is_primary\", LISTAGG(ic.column_name, ',') WITHIN GROUP (ORDER BY ic.column_position) AS \"columns_value\" FROM all_indexes i JOIN all_ind_columns ic ON ic.index_owner = i.owner AND ic.index_name = i.index_name LEFT JOIN all_constraints cons ON cons.owner = i.owner AND cons.index_name = i.index_name AND cons.constraint_type = 'P' WHERE i.table_owner = :1 AND i.table_name = :2 GROUP BY i.index_name, i.uniqueness, i.index_type ORDER BY i.index_name",
            &[Some(schema.as_str()), Some(table_bind.as_str())],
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
            unique: opt_string(row, "uniqueness")
                .is_some_and(|value| value.eq_ignore_ascii_case("UNIQUE")),
            primary: opt_bool(row, "is_primary"),
            index_type: opt_string(row, "index_type"),
        })
        .collect::<Vec<_>>();
    let foreign_rows = pool
        .query(
            "SELECT c.constraint_name AS \"name\", LISTAGG(cc.column_name, ',') WITHIN GROUP (ORDER BY cc.position) AS \"columns_value\", r.owner AS \"ref_schema\", r.table_name AS \"ref_table\", LISTAGG(rc.column_name, ',') WITHIN GROUP (ORDER BY rc.position) AS \"ref_columns\", c.delete_rule AS \"on_delete\" FROM all_constraints c JOIN all_cons_columns cc ON cc.owner = c.owner AND cc.constraint_name = c.constraint_name JOIN all_constraints r ON r.owner = c.r_owner AND r.constraint_name = c.r_constraint_name JOIN all_cons_columns rc ON rc.owner = r.owner AND rc.constraint_name = r.constraint_name AND rc.position = cc.position WHERE c.constraint_type = 'R' AND c.owner = :1 AND c.table_name = :2 GROUP BY c.constraint_name, r.owner, r.table_name, c.delete_rule ORDER BY c.constraint_name",
            &[Some(schema.as_str()), Some(table_bind.as_str())],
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
            on_update: None,
            on_delete: opt_string(row, "on_delete"),
        })
        .collect::<Vec<_>>();
    let object_row = pool
        .query(
            "SELECT object_type AS \"object_type\" FROM all_objects WHERE owner = :1 AND object_name = :2 AND object_type IN ('TABLE', 'VIEW')",
            &[Some(schema.as_str()), Some(table_bind.as_str())],
        )
        .await?;
    let kind = object_row
        .rows
        .first()
        .and_then(|row| opt_string(row, "object_type"))
        .map(|value| if value.eq_ignore_ascii_case("VIEW") { "VIEW" } else { "BASE TABLE" })
        .unwrap_or("BASE TABLE");
    let is_view = kind == "VIEW";
    let ddl = if is_view {
        let definition = pool
            .query(
                "SELECT text AS \"text\" FROM all_views WHERE owner = :1 AND view_name = :2",
                &[Some(schema.as_str()), Some(table_bind.as_str())],
            )
            .await
            .ok()
            .and_then(|rows| rows.rows.first().and_then(|row| opt_string(row, "text")));
        definition.map(|text| {
            format!(
                "CREATE OR REPLACE VIEW {} AS\n{text};",
                qualified_table(DatabaseType::Oracle, database, Some(schema.as_str()), table)
            )
        })
    } else {
        Some(build_table_ddl(Some(schema.as_str()), table, &columns, &indexes, &foreign_keys))
    };
    Ok(TableMetadata {
        name: table.into(),
        schema: Some(schema),
        database: database.into(),
        kind: kind.into(),
        comment: None,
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
    pool: &OraclePool,
    schema: Option<&str>,
    tables: &[TableSummary],
) -> AppResult<DatabaseObjectCounts> {
    let schema = resolve_schema(pool, schema).await?;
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
            "SELECT object_type AS \"object_type\", COUNT(*) AS \"count\" FROM all_objects WHERE owner = :1 AND object_type IN ('PROCEDURE', 'FUNCTION', 'TRIGGER') GROUP BY object_type",
            &[Some(schema.as_str())],
        )
        .await
        .ok();
    let count_of = |kind: &str| {
        rows.as_ref().and_then(|output| {
            output.rows.iter().find_map(|row| {
                opt_string(row, "object_type")
                    .filter(|value| value.eq_ignore_ascii_case(kind))
                    .and_then(|_| opt_i64(row, "count"))
            })
        })
    };
    Ok(DatabaseObjectCounts {
        tables: table_count,
        views: view_count,
        procedures: count_of("PROCEDURE"),
        functions: count_of("FUNCTION"),
        triggers: count_of("TRIGGER"),
        events: None,
    })
}

pub async fn overview_metrics(
    pool: &OraclePool,
) -> (Option<i64>, Option<i64>, Option<String>) {
    let size_bytes = pool
        .query(
            "SELECT SUM(bytes) AS \"size_bytes\" FROM user_segments",
            &[],
        )
        .await
        .ok()
        .and_then(|output| {
            output
                .rows
                .first()
                .and_then(|row| opt_i64(row, "size_bytes"))
        });
    let active_connections = pool
        .query(
            "SELECT COUNT(*) AS \"active_connections\" FROM v$session WHERE type = 'USER'",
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
            "SELECT value AS \"charset\" FROM nls_database_parameters WHERE parameter = 'NLS_CHARACTERSET'",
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
    fn qualifies_oracle_identifiers() {
        assert_eq!(quote_ident("a\"b", DatabaseType::Oracle), "\"a\"\"b\"");
        assert_eq!(
            qualified_table(DatabaseType::Oracle, "ORCL", Some("HR"), "EMPLOYEES"),
            "\"HR\".\"EMPLOYEES\""
        );
        assert_eq!(
            qualified_table(DatabaseType::Oracle, "ORCL", None, "EMPLOYEES"),
            "\"EMPLOYEES\""
        );
    }

    #[test]
    fn renders_oracle_identity_ddl() {
        let columns = vec![ColumnInfo {
            name: "ID".into(),
            data_type: "NUMBER".into(),
            postgres_bind_type: None,
            postgres_generated_expression: None,
            length: None,
            precision: Some(19),
            scale: Some(0),
            nullable: false,
            primary_key: true,
            auto_increment: true,
            default_value: None,
            comment: None,
        }];
        let ddl = build_table_ddl(Some("HR"), "ITEMS", &columns, &[], &[]);
        assert!(ddl.contains("CREATE TABLE \"HR\".\"ITEMS\""), "{ddl}");
        assert!(ddl.contains("\"ID\" NUMBER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY"), "{ddl}");
    }
}
