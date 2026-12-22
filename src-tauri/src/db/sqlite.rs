use super::quote_ident;
use super::AnyPool;
use crate::error::{AppError, AppResult};
use crate::models::*;
use sqlx::Row;

pub async fn list_tables(pool: &AnyPool, _database: &str) -> AppResult<Vec<TableSummary>> {
    let rows = sqlx::query("SELECT name, type FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name").fetch_all(pool).await?;
    rows.iter()
        .map(|row| {
            Ok(TableSummary {
                name: row.try_get("name")?,
                schema: Some("main".into()),
                kind: match row.try_get::<String, _>("type")?.as_str() {
                    "view" => "VIEW".to_string(),
                    _ => "TABLE".to_string(),
                },
                comment: None,
                estimated_rows: None,
                size_bytes: None,
            })
        })
        .collect()
}

pub async fn get_table_metadata(
    pool: &AnyPool,
    database: &str,
    table: &str,
) -> AppResult<TableMetadata> {
    validate_table(table)?;
    let column_rows = sqlx::query("SELECT cid,name,type,\"notnull\" AS not_null,dflt_value,pk FROM pragma_table_info(?) ORDER BY cid").bind(table).fetch_all(pool).await?;
    let (kind, table_sql) = sqlx::query_as::<_, (String, String)>(
        "SELECT type, sql FROM sqlite_master WHERE type IN ('table','view') AND name=? COLLATE NOCASE")
        .bind(table).fetch_optional(pool).await?
        .ok_or_else(|| AppError::validation("Table or view not found"))?;
    let writable = kind == "table";
    let primary_key_count = column_rows
        .iter()
        .filter_map(|row| row.try_get::<i64, _>("pk").ok())
        .filter(|pk| *pk > 0)
        .count();
    let declares_autoincrement = table_sql.to_uppercase().contains("AUTOINCREMENT");
    let mut columns = Vec::new();
    for row in column_rows {
        let data_type: String = row.try_get("type").unwrap_or_default();
        let primary: i64 = row.try_get("pk")?;
        let default_value: Option<String> = row.try_get("dflt_value")?;
        let column_name: String = row.try_get("name")?;
        // SQLite only allows AUTOINCREMENT on a single INTEGER PRIMARY KEY column.
        let auto_increment = primary > 0
            && primary_key_count == 1
            && data_type.trim().eq_ignore_ascii_case("INTEGER")
            && declares_autoincrement;
        columns.push(ColumnInfo {
            name: column_name,
            data_type,
            postgres_bind_type: None,
            postgres_generated_expression: None,
            length: None,
            precision: None,
            scale: None,
            nullable: row.try_get::<i64, _>("not_null")? == 0 && primary == 0,
            primary_key: primary > 0,
            auto_increment,
            default_value,
            comment: None,
        });
    }
    let index_rows = sqlx::query(
        "SELECT name,\"unique\" AS is_unique,origin FROM pragma_index_list(?) ORDER BY name",
    )
    .bind(table)
    .fetch_all(pool)
    .await?;
    let mut indexes = Vec::new();
    for row in index_rows {
        let name: String = row.try_get("name")?;
        let columns_rows = sqlx::query("SELECT name FROM pragma_index_info(?) ORDER BY seqno")
            .bind(&name)
            .fetch_all(pool)
            .await?;
        let columns = columns_rows
            .iter()
            .filter_map(|row| row.try_get::<Option<String>, _>("name").ok().flatten())
            .collect();
        indexes.push(IndexInfo {
            name,
            columns,
            unique: row.try_get::<i64, _>("is_unique")? != 0,
            primary: row.try_get::<String, _>("origin")? == "pk",
            index_type: Some("BTREE".into()),
        });
    }
    let foreign_rows = sqlx::query("SELECT id,seq,\"table\" AS ref_table,\"from\" AS from_column,\"to\" AS to_column,on_update,on_delete,match FROM pragma_foreign_key_list(?) ORDER BY id,seq").bind(table).fetch_all(pool).await?;
    let mut foreign_keys: Vec<ForeignKeyInfo> = Vec::new();
    for row in foreign_rows {
        let id: i64 = row.try_get("id")?;
        let from_column: String = row.try_get("from_column")?;
        let referenced_table: String = row.try_get("ref_table")?;
        let referenced_column: Option<String> = row.try_get("to_column")?;
        if let Some(existing) = foreign_keys
            .iter_mut()
            .find(|foreign: &&mut ForeignKeyInfo| foreign.name == format!("fk_{id}"))
        {
            existing.columns.push(from_column);
            if let Some(column) = referenced_column {
                existing.referenced_columns.push(column);
            }
        } else {
            let name = format!("fk_{id}");
            foreign_keys.push(ForeignKeyInfo {
                name: name.clone(),
                columns: vec![from_column],
                referenced_schema: None,
                referenced_table,
                referenced_columns: referenced_column.into_iter().collect(),
                on_update: row.try_get("on_update")?,
                on_delete: row.try_get("on_delete")?,
            });
        }
    }
    Ok(TableMetadata {
        name: table.into(),
        schema: Some("main".into()),
        database: database.into(),
        kind: kind.to_ascii_uppercase(),
        comment: None,
        columns,
        indexes,
        foreign_keys,
        ddl: Some(table_sql),
        capabilities: TableCapabilities {
            insert: writable,
            update: writable,
            delete: writable,
            create: writable,
            alter: writable,
            truncate: false,
        },
    })
}

pub async fn get_object_counts(
    pool: &AnyPool,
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
    let triggers =
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM sqlite_master WHERE type='trigger'")
            .fetch_one(pool)
            .await
            .ok();
    Ok(DatabaseObjectCounts {
        tables: table_count,
        views: view_count,
        procedures: None,
        functions: None,
        triggers,
        events: None,
    })
}

pub fn create_table_sql(
    _database: &str,
    table: &str,
    columns: &[ColumnDefinition],
    readonly: bool,
) -> AppResult<String> {
    super::ddl::ensure_write_allowed(readonly, "create table")?;
    validate_table(table)?;
    if columns.is_empty() {
        return Err(AppError::validation("At least one column is required"));
    }
    let composite_primary_key = columns.iter().filter(|column| column.primary_key).count() > 1;
    let definitions = columns
        .iter()
        .map(|column| {
            if composite_primary_key {
                super::ddl::column_definition_sql_no_primary_key("sqlite", column)
            } else {
                super::ddl::column_definition_sql("sqlite", column)
            }
        })
        .collect::<Result<Vec<_>, _>>()?;
    let primary_key = if composite_primary_key {
        super::ddl::primary_key_clause(columns, DatabaseType::Sqlite)?
    } else {
        String::new()
    };
    Ok(format!(
        "CREATE TABLE {} ({}{})",
        quote_ident(table, DatabaseType::Sqlite),
        definitions.join(", "),
        primary_key
    ))
}

pub fn add_column_sql(
    _database: &str,
    table: &str,
    column: &ColumnDefinition,
    readonly: bool,
) -> AppResult<String> {
    super::ddl::ensure_write_allowed(readonly, "alter table")?;
    validate_table(table)?;
    if column.primary_key {
        return Err(AppError::validation(
            "SQLite cannot add a primary key with ALTER TABLE",
        ));
    }
    Ok(format!(
        "ALTER TABLE {} ADD COLUMN {}",
        quote_ident(table, DatabaseType::Sqlite),
        super::ddl::column_definition_sql("sqlite", column)?
    ))
}

pub fn create_index_sql(
    table: &str,
    name: &str,
    columns: &[String],
    unique: bool,
    readonly: bool,
) -> AppResult<String> {
    super::ddl::ensure_write_allowed(readonly, "create index")?;
    validate_table(table)?;
    if columns.is_empty() {
        return Err(AppError::validation(
            "At least one index column is required",
        ));
    }
    let columns = columns
        .iter()
        .map(|column| quote_ident(column, DatabaseType::Sqlite))
        .collect::<Vec<_>>()
        .join(", ");
    Ok(format!(
        "CREATE {} INDEX {} ON {} ({})",
        if unique { "UNIQUE" } else { "" },
        quote_ident(name, DatabaseType::Sqlite),
        quote_ident(table, DatabaseType::Sqlite),
        columns
    ))
}

fn validate_table(table: &str) -> AppResult<()> {
    if table.is_empty() || table.contains('\0') {
        Err(AppError::validation("Invalid table name"))
    } else {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{
        create_table, delete_rows, get_table_data, insert_row, query, update_row, DatabasePool,
    };
    use crate::models::{ColumnDefinition, CreateTableRequest};
    use std::collections::BTreeMap;

    async fn pool() -> AnyPool {
        sqlx::any::install_default_drivers();
        sqlx::any::AnyPoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap()
    }

    fn request(connection_id: &str, table: &str, page: u64) -> TableDataRequest {
        TableDataRequest {
            connection_id: connection_id.into(),
            database: "main".into(),
            schema: Some("main".into()),
            table: table.into(),
            page,
            page_size: 2,
            filters: vec![],
            search: None,
            sort: None,
        }
    }

    fn value_map(values: &[(&str, Option<&str>)]) -> BTreeMap<String, Option<String>> {
        values
            .iter()
            .map(|(key, value)| (key.to_string(), value.map(str::to_string)))
            .collect()
    }

    #[tokio::test]
    async fn large_primary_keys_round_trip_as_exact_strings() {
        let pool = pool().await;
        sqlx::raw_sql("CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT);
                       INSERT INTO items VALUES (9007199254740992, 'first'), (9007199254740993, 'second');")
            .execute(&pool).await.unwrap();
        let database_pool = DatabasePool::Any(pool.clone());
        let page = get_table_data(
            &database_pool,
            DatabaseType::Sqlite,
            &request("test", "items", 1),
            false,
        )
        .await
        .unwrap();
        assert_eq!(page.rows[0].values["id"].as_str(), Some("9007199254740992"));
        let key = page.rows[1].values["id"].as_str().unwrap();
        assert_eq!(key, "9007199254740993");
        let changed = delete_rows(
            &database_pool,
            DatabaseType::Sqlite,
            &DeleteRowsRequest {
                connection_id: "test".into(),
                database: "main".into(),
                schema: None,
                table: "items".into(),
                key_values: vec![value_map(&[("id", Some(key))])],
            },
            false,
        )
        .await
        .unwrap();
        assert_eq!(changed, 1);
        let remaining: String = sqlx::query_scalar("SELECT name FROM items")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(remaining, "first");
    }

    #[tokio::test]
    async fn rejects_null_primary_keys_for_legacy_row_changes_and_new_tables() {
        let pool = pool().await;
        sqlx::raw_sql(
            "CREATE TABLE legacy (a TEXT, b INTEGER, name TEXT, PRIMARY KEY (a,b));
                       INSERT INTO legacy VALUES (NULL, 1, 'first'), (NULL, 1, 'second');",
        )
        .execute(&pool)
        .await
        .unwrap();
        let database_pool = DatabasePool::Any(pool.clone());
        let keys = value_map(&[("a", None), ("b", Some("1"))]);
        let legacy = get_table_metadata(&pool, "main", "legacy").await.unwrap();
        assert!(legacy.columns.iter().all(|column| !column.auto_increment));
        assert!(update_row(
            &database_pool,
            DatabaseType::Sqlite,
            &UpdateRowRequest {
                connection_id: "test".into(),
                database: "main".into(),
                schema: None,
                table: "legacy".into(),
                values: value_map(&[("name", Some("changed"))]),
                key_values: keys.clone(),
            },
            false
        )
        .await
        .is_err());
        assert!(delete_rows(
            &database_pool,
            DatabaseType::Sqlite,
            &DeleteRowsRequest {
                connection_id: "test".into(),
                database: "main".into(),
                schema: None,
                table: "legacy".into(),
                key_values: vec![keys],
            },
            false
        )
        .await
        .is_err());
        let names: Vec<String> = sqlx::query_scalar("SELECT name FROM legacy ORDER BY name")
            .fetch_all(&pool)
            .await
            .unwrap();
        assert_eq!(names, ["first", "second"]);

        let columns = [("a", "TEXT"), ("b", "INTEGER")].map(|(name, data_type)| ColumnDefinition {
            name: name.into(),
            data_type: data_type.into(),
            length: None,
            nullable: true,
            primary_key: true,
            auto_increment: false,
            default_value: None,
            comment: None,
        });
        let sql = create_table_sql("main", "new_table", &columns, false).unwrap();
        sqlx::query(&sql).execute(&pool).await.unwrap();
        assert!(sqlx::query("INSERT INTO new_table VALUES (NULL, 1)")
            .execute(&pool)
            .await
            .is_err());
    }

    #[tokio::test]
    async fn sqlite_real_metadata_crud_and_query_safety() {
        let pool = pool().await;
        sqlx::query("CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, active INTEGER DEFAULT 1)").execute(&pool).await.unwrap();
        sqlx::query("CREATE TABLE orders (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, total REAL, FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE)").execute(&pool).await.unwrap();

        let users = get_table_metadata(&pool, "main", "users").await.unwrap();
        assert_eq!(users.columns.len(), 3);
        assert!(users.columns[0].primary_key);
        assert!(users.columns[0].auto_increment);
        assert_eq!(users.indexes.len(), 0);
        let orders = get_table_metadata(&pool, "main", "orders").await.unwrap();
        assert_eq!(orders.foreign_keys.len(), 1);
        assert_eq!(orders.foreign_keys[0].referenced_table, "users");
        assert_eq!(orders.foreign_keys[0].on_delete.as_deref(), Some("CASCADE"));
        assert!(!orders.columns[0].auto_increment);
        assert!(get_table_metadata(&pool, "main", "missing").await.is_err());

        let database_pool = DatabasePool::Any(pool.clone());
        for name in ["Ada", "Grace", "Linus"] {
            insert_row(
                &database_pool,
                DatabaseType::Sqlite,
                &RowMutationRequest {
                    connection_id: "test".into(),
                    database: "main".into(),
                    schema: None,
                    table: "users".into(),
                    values: value_map(&[("name", Some(name))]),
                },
                false,
            )
            .await
            .unwrap();
        }
        let mut data_request = request("test", "users", 1);
        let data = get_table_data(&database_pool, DatabaseType::Sqlite, &data_request, false)
            .await
            .unwrap();
        assert_eq!(data.total, Some(3));
        assert_eq!(data.rows.len(), 2);
        assert_eq!(data.rows[0].values["id"], serde_json::json!(1));
        data_request.search = Some("gra".into());
        let data = get_table_data(&database_pool, DatabaseType::Sqlite, &data_request, false)
            .await
            .unwrap();
        assert_eq!(data.total, Some(1));
        assert_eq!(data.rows[0].values["name"], serde_json::json!("Grace"));

        let affected = update_row(
            &database_pool,
            DatabaseType::Sqlite,
            &UpdateRowRequest {
                connection_id: "test".into(),
                database: "main".into(),
                schema: None,
                table: "users".into(),
                values: value_map(&[("name", Some("Ada Lovelace"))]),
                key_values: value_map(&[("id", Some("1"))]),
            },
            false,
        )
        .await
        .unwrap();
        assert_eq!(affected, 1);
        assert!(update_row(
            &database_pool,
            DatabaseType::Sqlite,
            &UpdateRowRequest {
                connection_id: "test".into(),
                database: "main".into(),
                schema: None,
                table: "users".into(),
                values: value_map(&[("name", Some("bad"))]),
                key_values: BTreeMap::new(),
            },
            false
        )
        .await
        .is_err());
        assert!(delete_rows(
            &database_pool,
            DatabaseType::Sqlite,
            &DeleteRowsRequest {
                connection_id: "test".into(),
                database: "main".into(),
                schema: None,
                table: "users".into(),
                key_values: vec![BTreeMap::new()],
            },
            false
        )
        .await
        .is_err());
        let affected = delete_rows(
            &database_pool,
            DatabaseType::Sqlite,
            &DeleteRowsRequest {
                connection_id: "test".into(),
                database: "main".into(),
                schema: None,
                table: "users".into(),
                key_values: vec![value_map(&[("id", Some("3"))])],
            },
            false,
        )
        .await
        .unwrap();
        assert_eq!(affected, 1);

        let read_request = SqlRequest {
            connection_id: "test".into(),
            database: "main".into(),
            schema: None,
            sql: "SELECT id, name FROM users ORDER BY id".into(),
            max_rows: 10,
            timeout_secs: 5,
            confirm_unsafe: None,
            query_id: None,
        };
        let result = query::execute_sql(&database_pool, DatabaseType::Sqlite, &read_request, true)
            .await
            .unwrap();
        assert_eq!(result.rows.len(), 2);
        let write_request = SqlRequest {
            sql: "DELETE FROM users".into(),
            confirm_unsafe: Some(true),
            ..read_request.clone()
        };
        assert!(
            query::execute_sql(&database_pool, DatabaseType::Sqlite, &write_request, true)
                .await
                .is_err()
        );
        assert!(query::execute_sql(
            &database_pool,
            DatabaseType::Sqlite,
            &SqlRequest {
                confirm_unsafe: None,
                query_id: None,
                ..write_request
            },
            false
        )
        .await
        .is_err());

        create_table(
            &database_pool,
            DatabaseType::Sqlite,
            &CreateTableRequest {
                connection_id: "test".into(),
                database: "main".into(),
                schema: None,
                charset: None,
                collation: None,
                table: "logs".into(),
                columns: vec![ColumnDefinition {
                    name: "id".into(),
                    data_type: "INTEGER".into(),
                    length: None,
                    nullable: false,
                    primary_key: true,
                    auto_increment: true,
                    default_value: None,
                    comment: None,
                }],
            },
            false,
        )
        .await
        .unwrap();
        let logs = get_table_metadata(&pool, "main", "logs").await.unwrap();
        assert!(logs.ddl.unwrap().contains("CREATE TABLE"));
        assert!(logs.capabilities.insert);
    }

    #[tokio::test]
    async fn rejects_export_past_row_limit() {
        let pool = pool().await;
        sqlx::query("CREATE TABLE numbers (n INTEGER PRIMARY KEY)")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n < 100001) INSERT INTO numbers SELECT n FROM seq").execute(&pool).await.unwrap();
        let data = request("conn", "numbers", 1);
        let result = crate::db::export_table(
            &DatabasePool::Any(pool.clone()),
            DatabaseType::Sqlite,
            &ExportRequest {
                data: data.clone(),
                format: "csv".into(),
                path: None,
            },
        )
        .await;
        assert!(result.unwrap_err().to_string().contains("100,000"));

        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("numbers.csv");
        let result = crate::db::export_table(
            &DatabasePool::Any(pool),
            DatabaseType::Sqlite,
            &ExportRequest {
                data,
                format: "csv".into(),
                path: Some(path.to_string_lossy().into_owned()),
            },
        )
        .await;
        assert!(result.unwrap_err().to_string().contains("100,000"));
        assert!(!path.exists());
        assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 0);
    }

    #[tokio::test]
    async fn writes_export_files_in_chunks_without_returning_content() {
        let pool = pool().await;
        sqlx::query("CREATE TABLE numbers (n INTEGER PRIMARY KEY, label TEXT)")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO numbers VALUES (1, '=1'), (2, '\"quoted\"'), (3, NULL)")
            .execute(&pool)
            .await
            .unwrap();
        let directory = tempfile::tempdir().unwrap();
        let csv_path = directory.path().join("numbers.csv");
        let csv = crate::db::export_table(
            &DatabasePool::Any(pool.clone()),
            DatabaseType::Sqlite,
            &ExportRequest {
                data: request("conn", "numbers", 1),
                format: "csv".into(),
                path: Some(csv_path.to_string_lossy().into_owned()),
            },
        )
        .await
        .unwrap();
        assert_eq!(csv.rows, Some(3));
        assert!(csv.content.is_empty());
        assert_eq!(
            std::fs::read_to_string(&csv_path).unwrap(),
            "n,label\n1,'=1\n2,\"\"\"quoted\"\"\"\n3,"
        );

        let json_path = directory.path().join("numbers.json");
        let json = crate::db::export_table(
            &DatabasePool::Any(pool),
            DatabaseType::Sqlite,
            &ExportRequest {
                data: request("conn", "numbers", 1),
                format: "json".into(),
                path: Some(json_path.to_string_lossy().into_owned()),
            },
        )
        .await
        .unwrap();
        assert_eq!(json.rows, Some(3));
        assert!(json.content.is_empty());
        let exported: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&json_path).unwrap()).unwrap();
        assert_eq!(
            exported,
            serde_json::json!([
                {"n": 1, "label": "=1"},
                {"n": 2, "label": "\"quoted\""},
                {"n": 3, "label": null}
            ])
        );
    }

    #[tokio::test]
    async fn sqlite_object_counts_include_views_and_triggers() {
        let pool = pool().await;
        sqlx::query("CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT)")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("CREATE VIEW active_users AS SELECT id, name FROM users")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("CREATE TRIGGER users_touch AFTER UPDATE ON users BEGIN SELECT 1; END")
            .execute(&pool)
            .await
            .unwrap();

        let database_pool = DatabasePool::Any(pool.clone());
        let tables = crate::db::list_tables(&database_pool, DatabaseType::Sqlite, "main", None)
            .await
            .unwrap();
        let view = get_table_metadata(&pool, "main", "active_users")
            .await
            .unwrap();
        assert!(
            !view.capabilities.insert && !view.capabilities.update && !view.capabilities.delete
        );
        let counts = get_object_counts(&pool, &tables).await.unwrap();
        assert_eq!(counts.tables, 1);
        assert_eq!(counts.views, 1);
        assert_eq!(counts.triggers, Some(1));
        assert_eq!(counts.procedures, None);
        assert_eq!(counts.functions, None);
        assert_eq!(counts.events, None);
    }

    #[tokio::test]
    async fn creates_sqlite_autoincrement_primary_key_and_reads_metadata() {
        let pool = pool().await;
        let database_pool = DatabasePool::Any(pool.clone());
        let create = CreateTableRequest {
            connection_id: "test".into(),
            database: "main".into(),
            schema: None,
            table: "auto_items".into(),
            charset: None,
            collation: None,
            columns: vec![
                ColumnDefinition {
                    name: "id".into(),
                    data_type: "INTEGER".into(),
                    length: None,
                    nullable: false,
                    primary_key: true,
                    auto_increment: true,
                    default_value: None,
                    comment: None,
                },
                ColumnDefinition {
                    name: "name".into(),
                    data_type: "TEXT".into(),
                    length: None,
                    nullable: false,
                    primary_key: false,
                    auto_increment: false,
                    default_value: None,
                    comment: None,
                },
            ],
        };
        create_table(&database_pool, DatabaseType::Sqlite, &create, false)
            .await
            .unwrap();
        let metadata = get_table_metadata(&pool, "main", "auto_items")
            .await
            .unwrap();
        assert!(metadata.columns[0].auto_increment);
        sqlx::query("INSERT INTO auto_items (name) VALUES ('first')")
            .execute(&pool)
            .await
            .unwrap();
        let page = get_table_data(
            &database_pool,
            DatabaseType::Sqlite,
            &request("test", "auto_items", 1),
            false,
        )
        .await
        .unwrap();
        assert_eq!(page.rows[0].values["id"], serde_json::json!(1));
        assert_eq!(page.rows[0].values["name"], serde_json::json!("first"));
    }
}
