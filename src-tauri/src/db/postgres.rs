use super::qualified_table;
use super::AnyPool;
use crate::error::AppResult;
use crate::models::*;
use sqlx::Row;

pub(super) fn table_projection(columns: &[ColumnInfo]) -> String {
    columns
        .iter()
        .map(|column| {
            let name = super::quote_ident(&column.name, DatabaseType::Postgres);
            // SQLx Any supports only a subset of PostgreSQL's result types.
            match column.postgres_bind_type.as_deref() {
                Some("bytea") => format!("encode(ybox_row.{name}, 'base64') AS {name}"),
                Some(
                    "boolean" | "smallint" | "integer" | "bigint" | "real" | "double precision"
                    | "text" | "character varying",
                ) => format!("ybox_row.{name}"),
                _ => format!("ybox_row.{name}::text AS {name}"),
            }
        })
        .collect::<Vec<_>>()
        .join(", ")
}

pub async fn list_tables(
    pool: &AnyPool,
    _database: &str,
    schema: Option<&str>,
) -> AppResult<Vec<TableSummary>> {
    let schema_name = schema
        .filter(|value| !value.trim().is_empty())
        .unwrap_or("public");
    let rows = sqlx::query("SELECT c.relname::text AS name,CASE c.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'VIEW' ELSE 'BASE TABLE' END AS kind,obj_description(c.oid,'pg_class') AS comment,c.reltuples::bigint AS estimated_rows,pg_total_relation_size(c.oid) AS size_bytes FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname::text=$1 AND c.relkind IN ('r','p','v','m') ORDER BY c.relname").bind(schema_name).fetch_all(pool).await?;
    rows.iter()
        .map(|row| {
            Ok(TableSummary {
                name: row.try_get("name")?,
                schema: Some(schema_name.into()),
                kind: row.try_get("kind")?,
                comment: row.try_get("comment")?,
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
    let schema_name = schema
        .filter(|value| !value.trim().is_empty())
        .unwrap_or("public");
    let column_rows = sqlx::query("SELECT a.attname::text AS name,format_type(a.atttypid,a.atttypmod) AS data_type,format_type(a.atttypid,NULL) AS bind_type,a.attnotnull AS not_null,pg_get_expr(d.adbin,d.adrelid) AS default_value,col_description(a.attrelid,a.attnum) AS comment,a.attidentity <> '' AS identity,a.attgenerated <> '' AS generated,COALESCE((SELECT true FROM pg_constraint con JOIN unnest(con.conkey) WITH ORDINALITY AS keys(attnum,ord) ON keys.attnum=a.attnum WHERE con.conrelid=a.attrelid AND con.contype='p' LIMIT 1),false) AS primary_key FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE n.nspname::text=$1 AND c.relname::text=$2 AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum").bind(schema_name).bind(table).fetch_all(pool).await?;
    let columns = column_rows
        .iter()
        .map(|row| {
            let generated = row.try_get::<bool, _>("generated")?;
            let default_value: Option<String> = row.try_get("default_value")?;
            Ok(ColumnInfo {
                name: row.try_get("name")?,
                data_type: row.try_get("data_type")?,
                postgres_bind_type: Some(row.try_get("bind_type")?),
                postgres_generated_expression: if generated {
                    default_value.clone()
                } else {
                    None
                },
                length: None,
                precision: None,
                scale: None,
                nullable: !row.try_get::<bool, _>("not_null")?
                    && !row.try_get::<bool, _>("primary_key")?,
                primary_key: row.try_get("primary_key")?,
                auto_increment: row.try_get::<bool, _>("identity")? || generated,
                default_value: if generated { None } else { default_value },
                comment: row.try_get("comment")?,
            })
        })
        .collect::<AppResult<Vec<_>>>()?;
    let index_rows = sqlx::query("SELECT i.relname::text AS name,ix.indisunique AS is_unique,ix.indisprimary AS is_primary,am.amname::text AS index_type,pg_get_indexdef(ix.indexrelid) AS definition FROM pg_index ix JOIN pg_class t ON t.oid=ix.indrelid JOIN pg_namespace n ON n.oid=t.relnamespace JOIN pg_class i ON i.oid=ix.indexrelid JOIN pg_am am ON am.oid=i.relam WHERE n.nspname::text=$1 AND t.relname::text=$2 ORDER BY i.relname").bind(schema_name).bind(table).fetch_all(pool).await?;
    let mut indexes = Vec::new();
    for row in index_rows {
        let definition: String = row.try_get("definition")?;
        let columns = definition
            .split_once('(')
            .map(|(_, rest)| {
                rest.trim_end_matches(')')
                    .split(',')
                    .map(|value| value.trim().trim_matches('"').to_string())
                    .collect()
            })
            .unwrap_or_default();
        indexes.push(IndexInfo {
            name: row.try_get("name")?,
            columns,
            unique: row.try_get::<bool, _>("is_unique")?,
            primary: row.try_get::<bool, _>("is_primary")?,
            index_type: row.try_get("index_type")?,
        });
    }
    let foreign_rows = sqlx::query("SELECT con.conname::text AS name,pg_get_constraintdef(con.oid) AS definition FROM pg_constraint con JOIN pg_class t ON t.oid=con.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname::text=$1 AND t.relname::text=$2 AND con.contype='f' ORDER BY con.conname").bind(schema_name).bind(table).fetch_all(pool).await?;
    let mut foreign_keys = Vec::new();
    for row in foreign_rows {
        let definition: String = row.try_get("definition")?;
        if let Some((_, columns)) = definition.split_once("FOREIGN KEY (") {
            if let Some((columns, rest)) = columns.split_once(") REFERENCES ") {
                let referenced_table = rest
                    .split('(')
                    .next()
                    .unwrap_or("")
                    .trim()
                    .split('.')
                    .next_back()
                    .unwrap_or("")
                    .trim_matches('"')
                    .to_string();
                let referenced_columns = rest
                    .split_once('(')
                    .map(|(_, rest)| {
                        rest.trim_end_matches(')')
                            .split(',')
                            .map(|value| value.trim().trim_matches('"').to_string())
                            .collect()
                    })
                    .unwrap_or_default();
                let on_delete = rest
                    .split_once("ON DELETE ")
                    .map(|(_, rest)| rest.split_whitespace().next().unwrap_or("").to_string());
                let on_update = rest
                    .split_once("ON UPDATE ")
                    .map(|(_, rest)| rest.split_whitespace().next().unwrap_or("").to_string());
                foreign_keys.push(ForeignKeyInfo {
                    name: row.try_get("name")?,
                    columns: columns
                        .split(',')
                        .map(|value| value.trim().trim_matches('"').to_string())
                        .collect(),
                    referenced_schema: None,
                    referenced_table,
                    referenced_columns,
                    on_update,
                    on_delete,
                });
            }
        }
    }
    let ddl_row = sqlx::query("SELECT CASE c.relkind WHEN 'v' THEN pg_get_viewdef(c.oid,true) ELSE NULL END AS definition,obj_description(c.oid,'pg_class') AS comment FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname::text=$1 AND c.relname::text=$2").bind(schema_name).bind(table).fetch_optional(pool).await?;
    let relation_kind: String = sqlx::query_scalar("SELECT c.relkind::text FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname::text=$1 AND c.relname::text=$2").bind(schema_name).bind(table).fetch_one(pool).await?;
    let is_view = matches!(relation_kind.as_str(), "v" | "m");
    let ddl = Some(
        match ddl_row.as_ref().and_then(|row| {
            row.try_get::<Option<String>, _>("definition")
                .ok()
                .flatten()
        }) {
            Some(view) => format!(
                "CREATE OR REPLACE VIEW {} AS\n{};",
                qualified_table(DatabaseType::Postgres, database, Some(schema_name), table),
                view
            ),
            None => build_table_ddl(schema_name, table, &columns, &indexes, &foreign_keys),
        },
    );
    Ok(TableMetadata {
        name: table.into(),
        schema: Some(schema_name.into()),
        database: database.into(),
        kind: if is_view {
            "VIEW".to_string()
        } else {
            "BASE TABLE".to_string()
        },
        comment: ddl_row.as_ref().and_then(|row| row.try_get("comment").ok()),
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
    pool: &AnyPool,
    schema: Option<&str>,
    tables: &[TableSummary],
) -> AppResult<DatabaseObjectCounts> {
    let schema_name = schema
        .filter(|value| !value.trim().is_empty())
        .unwrap_or("public");
    let table_count = tables
        .iter()
        .filter(|table| !table.kind.to_lowercase().contains("view"))
        .count() as i64;
    let view_count = tables
        .iter()
        .filter(|table| table.kind.to_lowercase().contains("view"))
        .count() as i64;
    let routine_counts = sqlx::query(
        "SELECT COUNT(*) FILTER (WHERE p.prokind='p') AS procedures, COUNT(*) FILTER (WHERE p.prokind IN ('f','w')) AS functions FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname::text=$1",
    )
    .bind(schema_name)
    .fetch_one(pool)
    .await
    .ok();
    let triggers = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname::text=$1 AND NOT t.tgisinternal",
    )
    .bind(schema_name)
    .fetch_one(pool)
    .await
    .ok();
    Ok(DatabaseObjectCounts {
        tables: table_count,
        views: view_count,
        procedures: routine_counts
            .as_ref()
            .and_then(|row| row.try_get("procedures").ok()),
        functions: routine_counts
            .as_ref()
            .and_then(|row| row.try_get("functions").ok()),
        triggers,
        events: None,
    })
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
                super::quote_ident(&column.name, DatabaseType::Postgres),
                column.data_type
            );
            if column.primary_key {
                definition.push_str(" PRIMARY KEY");
            }
            if !column.nullable && !column.primary_key {
                definition.push_str(" NOT NULL");
            }
            if let Some(expression) = &column.postgres_generated_expression {
                definition.push_str(&format!(" GENERATED ALWAYS AS ({expression}) STORED"));
            } else if column.auto_increment {
                definition.push_str(" GENERATED BY DEFAULT AS IDENTITY");
            } else if let Some(default) = column.default_value.as_deref() {
                definition.push_str(&format!(" DEFAULT {default}"));
            }
            definition
        })
        .collect::<Vec<_>>();
    let mut sql = format!(
        "CREATE TABLE {} (\n  {}\n);",
        qualified_table(DatabaseType::Postgres, "", Some(schema), table),
        definitions.join(",\n  ")
    );
    for index in indexes.iter().filter(|index| !index.primary) {
        sql.push_str(&format!(
            "\nCREATE {} INDEX {} ON {} ({});",
            if index.unique { "UNIQUE " } else { "" },
            super::quote_ident(&index.name, DatabaseType::Postgres),
            qualified_table(DatabaseType::Postgres, "", Some(schema), table),
            index
                .columns
                .iter()
                .map(|column| super::quote_ident(column, DatabaseType::Postgres))
                .collect::<Vec<_>>()
                .join(", ")
        ));
    }
    for foreign in foreign_keys {
        sql.push_str(&format!(
            "\nALTER TABLE {} ADD CONSTRAINT {} FOREIGN KEY ({}) REFERENCES {} ({});",
            qualified_table(DatabaseType::Postgres, "", Some(schema), table),
            super::quote_ident(&foreign.name, DatabaseType::Postgres),
            foreign
                .columns
                .iter()
                .map(|column| super::quote_ident(column, DatabaseType::Postgres))
                .collect::<Vec<_>>()
                .join(", "),
            qualified_table(
                DatabaseType::Postgres,
                "",
                foreign.referenced_schema.as_deref().or(Some(schema)),
                &foreign.referenced_table
            ),
            foreign
                .referenced_columns
                .iter()
                .map(|column| super::quote_ident(column, DatabaseType::Postgres))
                .collect::<Vec<_>>()
                .join(", ")
        ));
    }
    sql
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_generated_columns_with_expression_ddl() {
        let columns = vec![ColumnInfo {
            name: "total".into(),
            data_type: "integer".into(),
            postgres_bind_type: Some("integer".into()),
            postgres_generated_expression: Some("(a + b)".into()),
            length: None,
            precision: None,
            scale: None,
            nullable: true,
            primary_key: false,
            auto_increment: true,
            default_value: None,
            comment: None,
        }];
        let ddl = build_table_ddl("public", "items", &columns, &[], &[]);
        assert!(
            ddl.contains("GENERATED ALWAYS AS ((a + b)) STORED"),
            "{ddl}"
        );
        assert!(!ddl.contains("IDENTITY"), "{ddl}");
    }

    #[test]
    fn projects_bytea_columns_as_base64_text() {
        let columns = vec![ColumnInfo {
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
        }];
        let projection = table_projection(&columns);
        assert_eq!(
            projection,
            "encode(ybox_row.\"payload\", 'base64') AS \"payload\""
        );
    }
}
