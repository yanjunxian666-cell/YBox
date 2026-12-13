use base64::{engine::general_purpose::STANDARD, Engine};
use chrono::{NaiveDate, NaiveDateTime};
use serde_json::{Number, Value};
use sqlx::{mysql::types::MySqlTime, mysql::MySqlRow, MySql, Row, Type, TypeInfo, ValueRef};

use crate::error::{AppError, AppResult};

const MAX_SAFE_INTEGER: i128 = 9_007_199_254_740_991;

pub(super) fn decode(row: &MySqlRow, index: usize) -> AppResult<Value> {
    let raw = row.try_get_raw(index)?;
    if raw.is_null() {
        return Ok(Value::Null);
    }

    let type_info = raw.type_info();
    if <i64 as Type<MySql>>::compatible(&type_info) {
        return Ok(integer_value(i128::from(row.try_get::<i64, _>(index)?)));
    }
    if <u64 as Type<MySql>>::compatible(&type_info) {
        return Ok(integer_value(i128::from(row.try_get::<u64, _>(index)?)));
    }

    Ok(match type_info.name() {
        "YEAR" | "BIT" => integer_value(i128::from(row.try_get_unchecked::<u64, _>(index)?)),
        "FLOAT" | "DOUBLE" => {
            let value = row.try_get::<f64, _>(index)?;
            Number::from_f64(value).map_or_else(|| Value::String(value.to_string()), Value::Number)
        }
        // Keep decimal precision and distinguish a JSON document containing null from SQL NULL.
        "DECIMAL" | "JSON" | "ENUM" | "SET" | "CHAR" | "VARCHAR" | "TINYTEXT" | "TEXT"
        | "MEDIUMTEXT" | "LONGTEXT" => Value::String(row.try_get_unchecked::<String, _>(index)?),
        "DATE" => Value::String(row.try_get::<NaiveDate, _>(index)?.to_string()),
        "DATETIME" | "TIMESTAMP" => Value::String(
            row.try_get::<NaiveDateTime, _>(index)?
                .format("%Y-%m-%d %H:%M:%S%.f")
                .to_string(),
        ),
        "TIME" => Value::String(row.try_get::<MySqlTime, _>(index)?.to_string()),
        "BINARY" | "VARBINARY" | "TINYBLOB" | "BLOB" | "MEDIUMBLOB" | "LONGBLOB" | "GEOMETRY" => {
            Value::String(STANDARD.encode(row.try_get_unchecked::<&[u8], _>(index)?))
        }
        name => {
            return Err(AppError::Message(format!(
                "Unsupported MySQL column type: {name}"
            )))
        }
    })
}

fn integer_value(value: i128) -> Value {
    if (-MAX_SAFE_INTEGER..=MAX_SAFE_INTEGER).contains(&value) {
        Value::Number((value as i64).into())
    } else {
        Value::String(value.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::{integer_value, MAX_SAFE_INTEGER};
    use crate::{
        db::{self, mysql_connection_url},
        models::{
            ColumnDefinition, CreateTableRequest, DatabaseType, DeleteRowsRequest,
            DropObjectRequest, DropObjectType, ExportRequest, RowMutationRequest, SortDirection,
            SortSpec, SqlRequest, StoredConnection, TableDataRequest, UpdateRowRequest,
        },
    };
    use serde_json::json;
    use std::collections::BTreeMap;

    #[test]
    fn preserves_integers_outside_the_javascript_safe_range() {
        assert_eq!(
            integer_value(MAX_SAFE_INTEGER),
            json!(9_007_199_254_740_991_i64)
        );
        assert_eq!(
            integer_value(-MAX_SAFE_INTEGER),
            json!(-9_007_199_254_740_991_i64)
        );
        assert_eq!(
            integer_value(MAX_SAFE_INTEGER + 1),
            json!("9007199254740992")
        );
        assert_eq!(
            integer_value(-MAX_SAFE_INTEGER - 1),
            json!("-9007199254740992")
        );
        assert_eq!(
            integer_value(i128::from(u64::MAX)),
            json!("18446744073709551615")
        );
        assert_eq!(
            integer_value(i128::from(i64::MIN)),
            json!("-9223372036854775808")
        );
    }

    fn fixture_connection(database: &str, readonly: bool) -> (StoredConnection, String) {
        let password = std::env::var("YBOX_MYSQL_TEST_PASSWORD").expect("fixture password");
        let stored = StoredConnection {
            id: "mysql-types".into(),
            name: "Isolated MySQL type fixture".into(),
            group_name: None,
            database_type: DatabaseType::Mysql,
            host: Some("127.0.0.1".into()),
            port: Some(
                std::env::var("YBOX_MYSQL_TEST_PORT")
                    .expect("fixture port")
                    .parse()
                    .unwrap(),
            ),
            database: database.into(),
            username: Some(std::env::var("YBOX_MYSQL_TEST_USERNAME").expect("fixture username")),
            ssl_mode: Some("required".into()),
            connect_timeout_secs: Some(5),
            readonly,
            created_at: String::new(),
            updated_at: String::new(),
        };
        (stored, password)
    }

    #[tokio::test]
    #[ignore = "requires the isolated ybox_type_fixture MySQL server"]
    async fn reads_advertisements_with_mysql_native_types() {
        let (stored, password) = fixture_connection("ybox_type_fixture", true);
        let database = stored.database.clone();
        sqlx::any::install_default_drivers();
        let any = sqlx::AnyPool::connect(&mysql_connection_url(&stored, Some(&password)))
            .await
            .unwrap();
        let failure = sqlx::query("SELECT enabled FROM advertisements LIMIT 1")
            .fetch_all(&any)
            .await
            .err()
            .expect("Any driver must reject TINYINT")
            .to_string();
        assert!(failure.contains("Tiny"), "{failure}");
        any.close().await;

        let pool = db::build_pool(&stored, Some(&password), stored.readonly)
            .await
            .unwrap();

        let request = TableDataRequest {
            connection_id: stored.id.clone(),
            database: database.clone(),
            schema: None,
            table: "advertisements".into(),
            page: 1,
            page_size: 1,
            filters: vec![],
            search: Some("promotion".into()),
            sort: Some(SortSpec {
                column: "id".into(),
                direction: SortDirection::Asc,
            }),
        };
        let (first, overview) = tokio::join!(
            db::get_table_data(&pool, DatabaseType::Mysql, &request, true),
            db::get_overview(&pool, DatabaseType::Mysql, &database, None)
        );
        let first = first.unwrap();
        let overview = overview.unwrap();
        assert_eq!(overview.table_count, 1);
        assert!(overview.index_count > 0);
        assert!(overview.size_bytes.is_some());
        assert!(overview.charset.is_some());
        assert_eq!(first.total, Some(2));
        assert_eq!(first.rows.len(), 1);
        assert!(first
            .columns
            .iter()
            .any(|column| column.name == "placement"
                && column.data_type.eq_ignore_ascii_case("enum")));
        let row = &first.rows[0].values;
        assert_eq!(row["enabled"], json!(-1));
        assert_eq!(row["placement"], json!("home"));
        assert_eq!(row["created_at"], json!("2025-02-03 04:05:06"));
        assert_eq!(row["amount"], json!("1234567890123456789012.12345678"));
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(row["payload"].as_str().unwrap()).unwrap()
                ["active"],
            json!(true)
        );
        assert_eq!(row["asset"], json!("AP+A"));

        let second_request = TableDataRequest {
            page: 2,
            ..request.clone()
        };
        let second = db::get_table_data(&pool, DatabaseType::Mysql, &second_request, true)
            .await
            .unwrap();
        assert_eq!(second.rows.len(), 1);
        assert_eq!(second.rows[0].values["placement"], json!("sidebar"));
        assert_eq!(second.rows[0].values["enabled"], json!(1));
        assert_eq!(second.rows[0].values["created_at"], serde_json::Value::Null);
        assert_eq!(second.rows[0].values["asset"], json!(""));

        let export = db::export_table(
            &pool,
            DatabaseType::Mysql,
            &ExportRequest {
                data: request,
                format: "json".into(),
            },
        )
        .await
        .unwrap();
        let exported: serde_json::Value = serde_json::from_str(&export.content).unwrap();
        assert_eq!(exported[0]["placement"], json!("home"));
        assert_eq!(exported[1]["enabled"], json!(1));

        let sql = SqlRequest {
            connection_id: stored.id,
            database,
            schema: None,
            sql: "SELECT * FROM advertisements ORDER BY id".into(),
            max_rows: 5,
            timeout_secs: 5,
            confirm_unsafe: None,
            query_id: None,
        };
        let result = db::execute_sql_cancellable(&pool, DatabaseType::Mysql, &sql, true, None)
            .await
            .unwrap();
        assert_eq!(result.rows[0], first.rows[0].values);
        assert_eq!(result.rows[1], second.rows[0].values);

        let switch_probe = SqlRequest {
            sql: "SELECT id FROM advertisements ORDER BY id".into(),
            ..sql
        };
        let before =
            db::execute_sql_cancellable(&pool, DatabaseType::Mysql, &switch_probe, true, None)
                .await
                .unwrap();
        assert_eq!(before.rows.len(), 2);
        assert_eq!(before.rows[0]["id"], first.rows[0].values["id"]);

        let switched_database = "ybox_type_fixture_switch";
        drop(pool.select_mysql_database(switched_database).await.unwrap());
        assert!(
            db::execute_sql_cancellable(&pool, DatabaseType::Mysql, &switch_probe, true, None)
                .await
                .is_err()
        );
        let switched = SqlRequest {
            database: switched_database.into(),
            ..switch_probe
        };
        let result = db::execute_sql_cancellable(&pool, DatabaseType::Mysql, &switched, true, None)
            .await
            .unwrap();
        assert_eq!(result.rows.len(), 1);
        assert_eq!(result.rows[0]["id"], json!(9));
        pool.close().await;
    }

    #[tokio::test]
    #[ignore = "requires write access to the isolated ybox_type_fixture_switch MySQL database"]
    async fn writes_and_deletes_rows_with_mysql_native_pool() -> anyhow::Result<()> {
        let (stored, password) = fixture_connection("ybox_type_fixture_switch", false);
        let pool = db::build_pool(&stored, Some(&password), stored.readonly).await?;
        let table = format!("ybox_crud_smoke_{}", uuid::Uuid::new_v4().simple());
        let create = CreateTableRequest {
            connection_id: stored.id.clone(),
            database: stored.database.clone(),
            schema: None,
            charset: None,
            collation: None,
            table: table.clone(),
            columns: [
                ("id", "INT", false, true),
                ("enabled", "TINYINT", false, false),
                ("note", "VARCHAR(80)", true, false),
            ]
            .into_iter()
            .map(
                |(name, data_type, nullable, primary_key)| ColumnDefinition {
                    name: name.into(),
                    data_type: data_type.into(),
                    length: None,
                    nullable,
                    primary_key,
                    auto_increment: false,
                    default_value: None,
                    comment: None,
                },
            )
            .collect(),
        };
        db::create_table(&pool, DatabaseType::Mysql, &create, stored.readonly).await?;

        let key = |id: i32| BTreeMap::from([("id".into(), Some(id.to_string()))]);
        let read = TableDataRequest {
            connection_id: stored.id.clone(),
            database: stored.database.clone(),
            schema: None,
            table: table.clone(),
            page: 1,
            page_size: 10,
            filters: vec![],
            search: None,
            sort: Some(SortSpec {
                column: "id".into(),
                direction: SortDirection::Asc,
            }),
        };
        let result = async {
            for id in [1, 2] {
                let mut values = key(id);
                values.insert("enabled".into(), Some("1".into()));
                values.insert("note".into(), Some("draft '预览'".into()));
                let insert = RowMutationRequest {
                    connection_id: stored.id.clone(),
                    database: stored.database.clone(),
                    schema: None,
                    table: table.clone(),
                    values,
                };
                let count =
                    db::insert_row(&pool, DatabaseType::Mysql, &insert, stored.readonly).await?;
                anyhow::ensure!(count == 1, "inserted {count} rows for id {id}");
            }

            let update = UpdateRowRequest {
                connection_id: stored.id.clone(),
                database: stored.database.clone(),
                schema: None,
                table: table.clone(),
                values: BTreeMap::from([
                    ("enabled".into(), Some("-1".into())),
                    ("note".into(), None),
                ]),
                key_values: key(2),
            };
            let count =
                db::update_row(&pool, DatabaseType::Mysql, &update, stored.readonly).await?;
            anyhow::ensure!(count == 1, "updated {count} rows");

            let page =
                db::get_table_data(&pool, DatabaseType::Mysql, &read, stored.readonly).await?;
            anyhow::ensure!(
                page.total == Some(2) && page.rows.len() == 2,
                "expected both inserts in the data grid"
            );
            anyhow::ensure!(
                page.rows[0].values["note"] == json!("draft '预览'"),
                "update changed the other row"
            );
            anyhow::ensure!(
                page.rows[1].values["enabled"] == json!(-1)
                    && page.rows[1].values["note"].is_null(),
                "update did not persist the signed TINYINT and NULL"
            );

            let delete = DeleteRowsRequest {
                connection_id: stored.id.clone(),
                database: stored.database.clone(),
                schema: None,
                table: table.clone(),
                key_values: vec![key(1), key(2)],
            };
            let count =
                db::delete_rows(&pool, DatabaseType::Mysql, &delete, stored.readonly).await?;
            anyhow::ensure!(count == 2, "delete transaction affected {count} rows");
            let page =
                db::get_table_data(&pool, DatabaseType::Mysql, &read, stored.readonly).await?;
            anyhow::ensure!(
                page.total == Some(0) && page.rows.is_empty(),
                "deleted rows remain visible"
            );
            Ok::<(), anyhow::Error>(())
        }
        .await;

        let drop = DropObjectRequest {
            connection_id: stored.id,
            database: stored.database,
            schema: None,
            object_type: DropObjectType::Table,
            name: table,
            table: None,
            confirm: true,
        };
        let cleanup = db::drop_object(&pool, DatabaseType::Mysql, &drop, stored.readonly).await;
        pool.close().await;
        anyhow::ensure!(
            result.is_ok() && cleanup.is_ok(),
            "CRUD result: {result:?}, cleanup result: {cleanup:?}"
        );
        Ok(())
    }
}
