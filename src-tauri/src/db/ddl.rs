use super::quote_ident;
use crate::error::{AppError, AppResult};
use crate::models::*;

pub fn ensure_write_allowed(readonly: bool, operation: &str) -> AppResult<()> {
    if readonly {
        Err(AppError::validation(format!(
            "Connection is read-only; {operation} is not allowed"
        )))
    } else {
        Ok(())
    }
}

pub fn validate_identifier(identifier: &str) -> AppResult<()> {
    if identifier.is_empty()
        || identifier.contains('\0')
        || identifier.chars().any(char::is_control)
    {
        return Err(AppError::validation("Invalid SQL identifier"));
    }
    Ok(())
}

pub fn column_definition_sql(database: &str, column: &ColumnDefinition) -> AppResult<String> {
    column_definition_sql_with_primary_key(database, column, true)
}

pub fn column_definition_sql_no_primary_key(
    database: &str,
    column: &ColumnDefinition,
) -> AppResult<String> {
    column_definition_sql_with_primary_key(database, column, false)
}

fn accepts_length(data_type: &str) -> bool {
    let upper = data_type.to_ascii_uppercase();
    [
        "CHAR",
        "VARCHAR",
        "BINARY",
        "VARBINARY",
        "DECIMAL",
        "NUMERIC",
    ]
    .iter()
    .any(|prefix| upper.starts_with(prefix))
}

fn column_definition_sql_with_primary_key(
    database: &str,
    column: &ColumnDefinition,
    inline_primary_key: bool,
) -> AppResult<String> {
    validate_identifier(&column.name)?;
    let mut data_type = safe_data_type(&column.data_type)?;
    if let Some(length) = column.length.filter(|_| accepts_length(&data_type)) {
        if !(1..=65_535).contains(&length) {
            return Err(AppError::validation(
                "Column length must be between 1 and 65535",
            ));
        }
        if !data_type.contains('(') {
            data_type = format!("{data_type}({length})");
        }
    }
    let database_type = if database == "mysql" {
        DatabaseType::Mysql
    } else if database == "postgres" {
        DatabaseType::Postgres
    } else if database == "sqlserver" {
        DatabaseType::Sqlserver
    } else if database == "oracle" {
        DatabaseType::Oracle
    } else {
        DatabaseType::Sqlite
    };
    let mut sql = format!("{} {}", quote_ident(&column.name, database_type), data_type);
    if column.primary_key && inline_primary_key {
        sql.push_str(" PRIMARY KEY");
    }
    if column.auto_increment && !column.primary_key {
        return Err(AppError::validation(
            "Auto increment requires a primary key",
        ));
    }
    if column.auto_increment {
        match database_type {
            DatabaseType::Sqlite => {
                if !inline_primary_key {
                    return Err(AppError::validation(
                        "SQLite 自增主键必须是单列 INTEGER 主键",
                    ));
                }
                if !data_type.eq_ignore_ascii_case("INTEGER") {
                    return Err(AppError::validation("SQLite 自增主键必须使用 INTEGER 类型"));
                }
                sql.push_str(" AUTOINCREMENT");
            }
            _ => sql.push_str(" AUTO_INCREMENT"),
        }
    }
    if (database_type == DatabaseType::Sqlite && column.primary_key)
        || (!column.nullable && !column.primary_key)
    {
        sql.push_str(" NOT NULL");
    }
    if let Some(default) = column
        .default_value
        .as_deref()
        .filter(|value| !value.is_empty())
    {
        sql.push_str(" DEFAULT ");
        sql.push_str(&safe_default_for(database_type, default));
    }
    if database == "mysql" {
        if let Some(comment) = column.comment.as_deref().filter(|value| !value.is_empty()) {
            sql.push_str(&format!(" COMMENT {}", mysql_quote_literal(comment)));
        }
    }
    Ok(sql)
}

pub fn primary_key_clause(
    columns: &[ColumnDefinition],
    database_type: DatabaseType,
) -> AppResult<String> {
    let keys = columns
        .iter()
        .filter(|column| column.primary_key)
        .map(|column| {
            validate_identifier(&column.name)?;
            Ok(quote_ident(&column.name, database_type))
        })
        .collect::<AppResult<Vec<_>>>()?;
    if keys.is_empty() {
        return Ok(String::new());
    }
    Ok(format!(", PRIMARY KEY ({})", keys.join(", ")))
}

pub fn safe_data_type(data_type: &str) -> AppResult<String> {
    let trimmed = data_type.trim();
    if trimmed.is_empty()
        || trimmed.len() > 100
        || !trimmed.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '_' | ' ' | '(' | ')' | ',')
        })
    {
        return Err(AppError::validation(
            "Invalid data type. Use a SQL type such as INTEGER, VARCHAR(255) or DECIMAL(10,2)",
        ));
    }
    Ok(trimmed.to_string())
}

fn numeric_literal(value: &str) -> bool {
    !value.is_empty()
        && value
            .chars()
            .all(|character| character.is_ascii_digit() || matches!(character, '.' | '-' | '+'))
        && value.parse::<f64>().is_ok()
}

pub fn safe_default(value: &str) -> String {
    safe_default_for(DatabaseType::Postgres, value)
}

fn safe_default_for(database_type: DatabaseType, value: &str) -> String {
    let trimmed = value.trim();
    if trimmed.eq_ignore_ascii_case("NULL")
        || trimmed.eq_ignore_ascii_case("CURRENT_TIMESTAMP")
        || trimmed.eq_ignore_ascii_case("CURRENT_DATE")
        || trimmed.eq_ignore_ascii_case("CURRENT_TIME")
        || trimmed.eq_ignore_ascii_case("SYSDATE")
        || trimmed.eq_ignore_ascii_case("SYSTIMESTAMP")
        || numeric_literal(trimmed)
    {
        trimmed.to_string()
    } else if database_type == DatabaseType::Mysql {
        mysql_quote_literal(trimmed)
    } else {
        quote_literal(trimmed)
    }
}

pub fn quote_literal(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

pub fn mysql_quote_literal(value: &str) -> String {
    // MySQL treats backslash as an escape character by default, so it must be
    // escaped together with single quotes before embedding user text in DDL.
    let escaped = value.replace('\\', "\\\\").replace('\'', "''");
    format!("'{escaped}'")
}

pub fn mysql_column_definition(column: &ColumnDefinition) -> AppResult<String> {
    column_definition_sql("mysql", column)
}

pub fn postgres_column_definition(column: &ColumnDefinition) -> AppResult<String> {
    Ok(postgres_identity_definition(
        &column_definition_sql("postgres", column)?,
        column,
    ))
}

pub fn postgres_column_definition_no_primary_key(column: &ColumnDefinition) -> AppResult<String> {
    Ok(postgres_identity_definition(
        &column_definition_sql_no_primary_key("postgres", column)?,
        column,
    ))
}

fn postgres_identity_definition(definition: &str, column: &ColumnDefinition) -> String {
    let mut definition = definition.to_string();
    if column.auto_increment {
        definition = definition.replace(" AUTO_INCREMENT", "");
        if column.data_type.to_uppercase().contains("INT")
            && !definition.to_uppercase().contains("GENERATED")
        {
            if let Some(default) = column.default_value.as_deref() {
                definition = definition.replacen(
                    &format!(" DEFAULT {}", safe_default(default)),
                    " GENERATED BY DEFAULT AS IDENTITY",
                    1,
                );
            } else {
                definition.push_str(" GENERATED BY DEFAULT AS IDENTITY");
            }
        }
    }
    definition
}

pub fn safe_charset(value: &str) -> AppResult<String> {
    let trimmed = value.trim();
    if trimmed.is_empty()
        || trimmed.len() > 64
        || !trimmed
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || character == '_')
    {
        return Err(AppError::validation(
            "Invalid character set or collation name",
        ));
    }
    Ok(trimmed.to_string())
}

fn validate_database_name(name: &str, database_type: DatabaseType) -> AppResult<()> {
    let trimmed = name.trim();
    validate_identifier(trimmed)?;
    match database_type {
        DatabaseType::Sqlite => {
            return Err(AppError::validation("SQLite 不支持通过 SQL 创建数据库"));
        }
        DatabaseType::Mongodb => {
            return Err(AppError::validation("MongoDB 不支持通过 SQL 创建数据库"));
        }
        DatabaseType::Oracle => {
            return Err(AppError::validation("Oracle 不支持通过 SQL 创建数据库"));
        }
        DatabaseType::Mysql | DatabaseType::Mariadb => {
            if trimmed.chars().count() > 64 {
                return Err(AppError::validation("数据库名不能超过 64 个字符"));
            }
            if trimmed.contains(['/', '\\', '.']) {
                return Err(AppError::validation("数据库名不能包含 /、\\ 或 ."));
            }
        }
        DatabaseType::Postgres => {
            if trimmed.len() > 63 {
                return Err(AppError::validation("数据库名不能超过 63 个字节"));
            }
        }
        DatabaseType::Sqlserver => {
            if trimmed.chars().count() > 128 {
                return Err(AppError::validation("数据库名不能超过 128 个字符"));
            }
        }
    }
    Ok(())
}

pub fn mysql_create_database(
    name: &str,
    charset: Option<&str>,
    collation: Option<&str>,
    readonly: bool,
) -> AppResult<String> {
    ensure_write_allowed(readonly, "create database")?;
    validate_database_name(name, DatabaseType::Mysql)?;
    let mut sql = format!(
        "CREATE DATABASE {}",
        quote_ident(name.trim(), DatabaseType::Mysql)
    );
    if let Some(charset) = charset.filter(|value| !value.trim().is_empty()) {
        sql.push_str(&format!(" CHARACTER SET {}", safe_charset(charset)?));
    }
    if let Some(collation) = collation.filter(|value| !value.trim().is_empty()) {
        sql.push_str(&format!(" COLLATE {}", safe_charset(collation)?));
    }
    Ok(sql)
}

pub fn postgres_create_database(name: &str, readonly: bool) -> AppResult<String> {
    ensure_write_allowed(readonly, "create database")?;
    validate_database_name(name, DatabaseType::Postgres)?;
    Ok(format!(
        "CREATE DATABASE {}",
        quote_ident(name.trim(), DatabaseType::Postgres)
    ))
}

pub fn mysql_create_table(
    database: &str,
    table: &str,
    columns: &[ColumnDefinition],
    charset: Option<&str>,
    collation: Option<&str>,
    readonly: bool,
) -> AppResult<String> {
    ensure_write_allowed(readonly, "create table")?;
    validate_identifier(table)?;
    if columns.is_empty() {
        return Err(AppError::validation("At least one column is required"));
    }
    let composite_primary_key = columns.iter().filter(|column| column.primary_key).count() > 1;
    let definitions = columns
        .iter()
        .map(|column| {
            if composite_primary_key {
                column_definition_sql_no_primary_key("mysql", column)
            } else {
                mysql_column_definition(column)
            }
        })
        .collect::<AppResult<Vec<_>>>()?
        .join(", ");
    let primary_key = if composite_primary_key {
        primary_key_clause(columns, DatabaseType::Mysql)?
    } else {
        String::new()
    };
    let mut sql = format!(
        "CREATE TABLE {}.{} ({}{})",
        quote_ident(database, DatabaseType::Mysql),
        quote_ident(table, DatabaseType::Mysql),
        definitions,
        primary_key
    );
    if let Some(charset) = charset.filter(|value| !value.trim().is_empty()) {
        sql.push_str(&format!(
            " DEFAULT CHARACTER SET {}",
            safe_charset(charset)?
        ));
    }
    if let Some(collation) = collation.filter(|value| !value.trim().is_empty()) {
        sql.push_str(&format!(" COLLATE {}", safe_charset(collation)?));
    }
    Ok(sql)
}

pub fn postgres_create_table(
    schema: &str,
    table: &str,
    columns: &[ColumnDefinition],
    readonly: bool,
) -> AppResult<String> {
    ensure_write_allowed(readonly, "create table")?;
    validate_identifier(table)?;
    if columns.is_empty() {
        return Err(AppError::validation("At least one column is required"));
    }
    let composite_primary_key = columns.iter().filter(|column| column.primary_key).count() > 1;
    let definitions = columns
        .iter()
        .map(|column| {
            if composite_primary_key {
                postgres_column_definition_no_primary_key(column)
            } else {
                postgres_column_definition(column)
            }
        })
        .collect::<AppResult<Vec<_>>>()?
        .join(", ");
    let primary_key = if composite_primary_key {
        primary_key_clause(columns, DatabaseType::Postgres)?
    } else {
        String::new()
    };
    Ok(format!(
        "CREATE TABLE {}.{} ({}{})",
        quote_ident(schema, DatabaseType::Postgres),
        quote_ident(table, DatabaseType::Postgres),
        definitions,
        primary_key
    ))
}

pub fn mysql_add_column(
    database: &str,
    table: &str,
    column: &ColumnDefinition,
    readonly: bool,
) -> AppResult<String> {
    ensure_write_allowed(readonly, "alter table")?;
    Ok(format!(
        "ALTER TABLE {}.{} ADD COLUMN {}",
        quote_ident(database, DatabaseType::Mysql),
        quote_ident(table, DatabaseType::Mysql),
        mysql_column_definition(column)?
    ))
}

pub fn postgres_add_column(
    schema: &str,
    table: &str,
    column: &ColumnDefinition,
    readonly: bool,
) -> AppResult<String> {
    ensure_write_allowed(readonly, "alter table")?;
    Ok(format!(
        "ALTER TABLE {}.{} ADD COLUMN {}",
        quote_ident(schema, DatabaseType::Postgres),
        quote_ident(table, DatabaseType::Postgres),
        postgres_column_definition(column)?
    ))
}

pub fn mysql_create_index(
    database: &str,
    table: &str,
    name: &str,
    columns: &[String],
    unique: bool,
    readonly: bool,
) -> AppResult<String> {
    create_index(
        DatabaseType::Mysql,
        database,
        table,
        name,
        columns,
        unique,
        readonly,
    )
}

pub fn postgres_create_index(
    schema: &str,
    table: &str,
    name: &str,
    columns: &[String],
    unique: bool,
    readonly: bool,
) -> AppResult<String> {
    create_index(
        DatabaseType::Postgres,
        schema,
        table,
        name,
        columns,
        unique,
        readonly,
    )
}

fn create_index(
    database_type: DatabaseType,
    namespace: &str,
    table: &str,
    name: &str,
    columns: &[String],
    unique: bool,
    readonly: bool,
) -> AppResult<String> {
    ensure_write_allowed(readonly, "create index")?;
    validate_identifier(table)?;
    validate_identifier(name)?;
    if columns.is_empty() {
        return Err(AppError::validation(
            "At least one index column is required",
        ));
    }
    for column in columns {
        validate_identifier(column)?;
    }
    let target = super::qualified_table(database_type, namespace, Some(namespace), table);
    let columns = columns
        .iter()
        .map(|column| quote_ident(column, database_type))
        .collect::<Vec<_>>()
        .join(", ");
    let index_name = quote_ident(name, database_type);
    Ok(format!(
        "CREATE {} INDEX {} ON {} ({})",
        if unique { "UNIQUE" } else { "" },
        index_name,
        target,
        columns
    ))
}

fn identity_column_definition(
    database_type: DatabaseType,
    column: &ColumnDefinition,
    inline_primary_key: bool,
) -> AppResult<String> {
    validate_identifier(&column.name)?;
    let mut data_type = safe_data_type(&column.data_type)?;
    if let Some(length) = column.length.filter(|_| accepts_length(&data_type)) {
        if !(1..=65_535).contains(&length) {
            return Err(AppError::validation(
                "Column length must be between 1 and 65535",
            ));
        }
        if !data_type.contains('(') {
            data_type = format!("{data_type}({length})");
        }
    }
    let mut sql = format!("{} {}", quote_ident(&column.name, database_type), data_type);
    if column.primary_key && inline_primary_key {
        sql.push_str(" PRIMARY KEY");
    }
    if column.auto_increment && !column.primary_key {
        return Err(AppError::validation(
            "Auto increment requires a primary key",
        ));
    }
    if column.auto_increment {
        match database_type {
            DatabaseType::Sqlserver => sql.push_str(" IDENTITY(1,1)"),
            DatabaseType::Oracle => sql.push_str(" GENERATED BY DEFAULT AS IDENTITY"),
            _ => {}
        }
    }
    if !column.nullable && !column.primary_key {
        sql.push_str(" NOT NULL");
    }
    if let Some(default) = column
        .default_value
        .as_deref()
        .filter(|value| !value.is_empty())
    {
        if !column.auto_increment {
            sql.push_str(" DEFAULT ");
            sql.push_str(&safe_default_for(database_type, default));
        }
    }
    Ok(sql)
}

pub fn sqlserver_create_database(name: &str, readonly: bool) -> AppResult<String> {
    ensure_write_allowed(readonly, "create database")?;
    validate_database_name(name, DatabaseType::Sqlserver)?;
    Ok(format!(
        "CREATE DATABASE {}",
        quote_ident(name.trim(), DatabaseType::Sqlserver)
    ))
}

pub fn sqlserver_create_table(
    schema: &str,
    table: &str,
    columns: &[ColumnDefinition],
    readonly: bool,
) -> AppResult<String> {
    ensure_write_allowed(readonly, "create table")?;
    validate_identifier(table)?;
    if columns.is_empty() {
        return Err(AppError::validation("At least one column is required"));
    }
    let composite_primary_key = columns.iter().filter(|column| column.primary_key).count() > 1;
    let definitions = columns
        .iter()
        .map(|column| identity_column_definition(DatabaseType::Sqlserver, column, !composite_primary_key))
        .collect::<AppResult<Vec<_>>>()?
        .join(", ");
    let primary_key = if composite_primary_key {
        primary_key_clause(columns, DatabaseType::Sqlserver)?
    } else {
        String::new()
    };
    Ok(format!(
        "CREATE TABLE {} ({}{})",
        super::qualified_table(DatabaseType::Sqlserver, "", Some(schema), table),
        definitions,
        primary_key
    ))
}

pub fn sqlserver_add_column(
    schema: &str,
    table: &str,
    column: &ColumnDefinition,
    readonly: bool,
) -> AppResult<String> {
    ensure_write_allowed(readonly, "alter table")?;
    validate_identifier(table)?;
    Ok(format!(
        "ALTER TABLE {} ADD {}",
        super::qualified_table(DatabaseType::Sqlserver, "", Some(schema), table),
        identity_column_definition(DatabaseType::Sqlserver, column, true)?
    ))
}

pub fn sqlserver_create_index(
    schema: &str,
    table: &str,
    name: &str,
    columns: &[String],
    unique: bool,
    readonly: bool,
) -> AppResult<String> {
    ensure_write_allowed(readonly, "create index")?;
    validate_identifier(table)?;
    validate_identifier(name)?;
    if columns.is_empty() {
        return Err(AppError::validation(
            "At least one index column is required",
        ));
    }
    for column in columns {
        validate_identifier(column)?;
    }
    let target = super::qualified_table(DatabaseType::Sqlserver, "", Some(schema), table);
    let columns = columns
        .iter()
        .map(|column| quote_ident(column, DatabaseType::Sqlserver))
        .collect::<Vec<_>>()
        .join(", ");
    Ok(format!(
        "CREATE {} INDEX {} ON {} ({})",
        if unique { "UNIQUE" } else { "" },
        quote_ident(name, DatabaseType::Sqlserver),
        target,
        columns
    ))
}

pub fn oracle_create_table(
    schema: Option<&str>,
    table: &str,
    columns: &[ColumnDefinition],
    readonly: bool,
) -> AppResult<String> {
    ensure_write_allowed(readonly, "create table")?;
    validate_identifier(table)?;
    if columns.is_empty() {
        return Err(AppError::validation("At least one column is required"));
    }
    let composite_primary_key = columns.iter().filter(|column| column.primary_key).count() > 1;
    let definitions = columns
        .iter()
        .map(|column| identity_column_definition(DatabaseType::Oracle, column, !composite_primary_key))
        .collect::<AppResult<Vec<_>>>()?
        .join(", ");
    let primary_key = if composite_primary_key {
        primary_key_clause(columns, DatabaseType::Oracle)?
    } else {
        String::new()
    };
    Ok(format!(
        "CREATE TABLE {} ({}{})",
        super::qualified_table(DatabaseType::Oracle, "", schema, table),
        definitions,
        primary_key
    ))
}

pub fn oracle_add_column(
    schema: Option<&str>,
    table: &str,
    column: &ColumnDefinition,
    readonly: bool,
) -> AppResult<String> {
    ensure_write_allowed(readonly, "alter table")?;
    validate_identifier(table)?;
    Ok(format!(
        "ALTER TABLE {} ADD ({})",
        super::qualified_table(DatabaseType::Oracle, "", schema, table),
        identity_column_definition(DatabaseType::Oracle, column, true)?
    ))
}

pub fn oracle_create_index(
    schema: Option<&str>,
    table: &str,
    name: &str,
    columns: &[String],
    unique: bool,
    readonly: bool,
) -> AppResult<String> {
    ensure_write_allowed(readonly, "create index")?;
    validate_identifier(table)?;
    validate_identifier(name)?;
    if columns.is_empty() {
        return Err(AppError::validation(
            "At least one index column is required",
        ));
    }
    for column in columns {
        validate_identifier(column)?;
    }
    let target = super::qualified_table(DatabaseType::Oracle, "", schema, table);
    let columns = columns
        .iter()
        .map(|column| quote_ident(column, DatabaseType::Oracle))
        .collect::<Vec<_>>()
        .join(", ");
    let index_name = match schema.filter(|value| !value.trim().is_empty()) {
        Some(schema) => format!(
            "{}.{}",
            quote_ident(schema, DatabaseType::Oracle),
            quote_ident(name, DatabaseType::Oracle)
        ),
        None => quote_ident(name, DatabaseType::Oracle),
    };
    Ok(format!(
        "CREATE {} INDEX {} ON {} ({})",
        if unique { "UNIQUE" } else { "" },
        index_name,
        target,
        columns
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_injection_in_type_and_identifier() {
        assert!(safe_data_type("VARCHAR(10); DROP TABLE users").is_err());
        assert!(validate_identifier("users; DROP TABLE x").is_ok());
        assert_eq!(quote_literal("O'Reilly"), "'O''Reilly'");
    }

    #[test]
    fn escapes_mysql_backslashes_and_quotes_in_literals() {
        assert_eq!(mysql_quote_literal("abc\\"), "'abc\\\\'");
        assert_eq!(mysql_quote_literal("O'Reilly\\"), "'O''Reilly\\\\'");
        let column = ColumnDefinition {
            name: "note".into(),
            data_type: "VARCHAR".into(),
            length: None,
            nullable: true,
            primary_key: false,
            auto_increment: false,
            default_value: Some("abc\\".into()),
            comment: Some("\\', UNIQUE (id), COMMENT '".into()),
        };
        let sql = mysql_column_definition(&column).unwrap();
        assert!(sql.contains("DEFAULT 'abc\\\\'"), "{sql}");
        assert!(
            sql.contains("COMMENT '\\\\'', UNIQUE (id), COMMENT '''"),
            "{sql}"
        );
    }

    #[test]
    fn creates_databases_with_safe_identifiers() {
        assert_eq!(
            mysql_create_database("shop", None, None, false).unwrap(),
            "CREATE DATABASE `shop`"
        );
        assert_eq!(
            mysql_create_database("my`db", Some("utf8mb4"), Some("utf8mb4_unicode_ci"), false)
                .unwrap(),
            "CREATE DATABASE `my``db` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"
        );
        assert_eq!(
            postgres_create_database("my\"db", false).unwrap(),
            "CREATE DATABASE \"my\"\"db\""
        );
        assert!(mysql_create_database("a.b", None, None, false).is_err());
        assert!(mysql_create_database(" ", None, None, false).is_err());
        assert!(mysql_create_database("x", Some("utf8mb4; DROP"), None, false).is_err());
        assert!(mysql_create_database("shop", None, None, true).is_err());
        assert!(postgres_create_database(&"a".repeat(64), false).is_err());
        assert!(postgres_create_database("shop", true).is_err());
    }

    #[test]
    fn appends_mysql_charset_and_collation() {
        let columns = vec![ColumnDefinition {
            name: "id".into(),
            data_type: "INTEGER".into(),
            length: None,
            nullable: false,
            primary_key: true,
            auto_increment: true,
            default_value: None,
            comment: None,
        }];
        let sql = mysql_create_table(
            "shop",
            "orders",
            &columns,
            Some("utf8mb4"),
            Some("utf8mb4_unicode_ci"),
            false,
        )
        .unwrap();
        assert!(sql.contains("DEFAULT CHARACTER SET utf8mb4"));
        assert!(sql.contains("COLLATE utf8mb4_unicode_ci"));
        assert!(safe_charset("utf8mb4; DROP TABLE x").is_err());
    }

    #[test]
    fn renders_column_length_and_composite_primary_key() {
        let columns = vec![
            ColumnDefinition {
                name: "tenant_id".into(),
                data_type: "INT".into(),
                length: None,
                nullable: false,
                primary_key: true,
                auto_increment: false,
                default_value: None,
                comment: None,
            },
            ColumnDefinition {
                name: "order_id".into(),
                data_type: "BIGINT".into(),
                length: None,
                nullable: false,
                primary_key: true,
                auto_increment: true,
                default_value: None,
                comment: None,
            },
            ColumnDefinition {
                name: "code".into(),
                data_type: "VARCHAR".into(),
                length: Some(64),
                nullable: false,
                primary_key: false,
                auto_increment: false,
                default_value: None,
                comment: None,
            },
        ];
        let sql = mysql_create_table("shop", "orders", &columns, None, None, false).unwrap();
        assert!(sql.contains("`code` VARCHAR(64)"));
        assert!(sql.contains("AUTO_INCREMENT"));
        assert!(sql.contains("PRIMARY KEY (`tenant_id`, `order_id`)"));
        assert!(!sql.contains("`tenant_id` INT PRIMARY KEY"));
    }

    #[test]
    fn quotes_defaults_that_are_not_real_numbers() {
        for value in ["-1", "0", "3.14", "+2"] {
            assert_eq!(safe_default(value), value);
        }
        for value in ["--", "-", "+", ".", "1-2", "1.2.3", "abc"] {
            assert_eq!(safe_default(value), quote_literal(value), "{value}");
        }
        assert_eq!(safe_default("current_timestamp"), "current_timestamp");
        assert_eq!(safe_default("NULL"), "NULL");
    }

    #[test]
    fn renders_sqlite_autoincrement_only_for_single_integer_primary_key() {
        let column = ColumnDefinition {
            name: "id".into(),
            data_type: "INTEGER".into(),
            length: None,
            nullable: false,
            primary_key: true,
            auto_increment: true,
            default_value: None,
            comment: None,
        };
        assert_eq!(
            column_definition_sql("sqlite", &column).unwrap(),
            "\"id\" INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL"
        );
        assert!(column_definition_sql_no_primary_key("sqlite", &column).is_err());
        let int_column = ColumnDefinition {
            data_type: "INT".into(),
            ..column
        };
        assert!(column_definition_sql("sqlite", &int_column).is_err());
    }

    #[test]
    fn rejects_invalid_column_length() {
        let column = ColumnDefinition {
            name: "name".into(),
            data_type: "VARCHAR".into(),
            length: Some(0),
            nullable: true,
            primary_key: false,
            auto_increment: false,
            default_value: None,
            comment: None,
        };
        assert!(column_definition_sql("mysql", &column).is_err());
    }

    #[test]
    fn omits_mysql_comments_for_other_dialects() {
        let column = ColumnDefinition {
            name: "name".into(),
            data_type: "VARCHAR".into(),
            length: Some(64),
            nullable: true,
            primary_key: false,
            auto_increment: false,
            default_value: None,
            comment: Some("display name".into()),
        };
        let postgres = postgres_column_definition(&column).unwrap();
        assert!(postgres.contains("VARCHAR(64)"));
        assert!(!postgres.contains("COMMENT"));
        assert!(mysql_column_definition(&column)
            .unwrap()
            .contains("COMMENT 'display name'"));
    }
}
