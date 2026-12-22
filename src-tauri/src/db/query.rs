use super::{decode_dynamic, display_rows, mysql_rows, oracle, postgres_rows, sqlserver, DatabasePool};
use crate::error::{AppError, AppResult};
use crate::models::*;
use sqlparser::ast::{Expr, Fetch, LimitClause, Query, SetExpr, Value};
use sqlparser::{
    ast::Statement,
    dialect::{GenericDialect, MsSqlDialect, MySqlDialect, PostgreSqlDialect},
    parser::Parser,
};
use sqlx::Connection;
use std::time::Instant;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StatementKind {
    Read,
    Write,
    Dangerous,
    Unknown,
}

#[derive(Debug, Clone)]
pub struct ClassifiedStatement {
    pub sql: String,
    pub kind: StatementKind,
    pub name: String,
    pub transaction_control: bool,
    returns_rows: bool,
    limit_required: bool,
}

fn dialect_for(database_type: DatabaseType) -> Box<dyn sqlparser::dialect::Dialect> {
    match database_type {
        DatabaseType::Mysql | DatabaseType::Mariadb => Box::new(MySqlDialect {}),
        DatabaseType::Postgres => Box::new(PostgreSqlDialect {}),
        DatabaseType::Sqlserver => Box::new(MsSqlDialect {}),
        DatabaseType::Sqlite | DatabaseType::Oracle | DatabaseType::Mongodb => {
            Box::new(GenericDialect {})
        }
    }
}

fn query_writes(query: &Query) -> bool {
    query
        .with
        .as_ref()
        .is_some_and(|with| with.cte_tables.iter().any(|cte| query_writes(&cte.query)))
        || body_writes(&query.body)
}

fn body_writes(body: &SetExpr) -> bool {
    match body {
        SetExpr::Select(select) => select.into.is_some(),
        SetExpr::Query(query) => query_writes(query),
        SetExpr::SetOperation { left, right, .. } => body_writes(left) || body_writes(right),
        SetExpr::Values(_) | SetExpr::Table(_) => false,
        SetExpr::Insert(_) | SetExpr::Update(_) | SetExpr::Delete(_) | SetExpr::Merge(_) => true,
    }
}

pub fn classify_statement(statement: &Statement) -> StatementKind {
    match statement {
        Statement::Query(query) if query_writes(query) => StatementKind::Write,
        Statement::Query(_)
        | Statement::ShowFunctions { .. }
        | Statement::ShowVariable { .. }
        | Statement::ShowStatus { .. }
        | Statement::ShowVariables { .. }
        | Statement::ShowCreate { .. }
        | Statement::ShowColumns { .. }
        | Statement::ShowDatabases { .. }
        | Statement::ShowSchemas { .. }
        | Statement::ShowCharset(_)
        | Statement::ShowObjects(_)
        | Statement::ShowTables { .. }
        | Statement::ShowViews { .. }
        | Statement::ShowCollation { .. }
        | Statement::ExplainTable { .. } => StatementKind::Read,
        Statement::Explain {
            analyze,
            options,
            statement,
            ..
        } => {
            let analyze = *analyze
                || options.iter().flatten().any(|option| {
                    option.name.value.eq_ignore_ascii_case("analyze")
                        && !option.arg.as_ref().is_some_and(|value| {
                            matches!(
                                value.to_string().to_ascii_lowercase().as_str(),
                                "false" | "off" | "0"
                            )
                        })
                });
            if analyze {
                classify_statement(statement)
            } else {
                StatementKind::Read
            }
        }
        Statement::Insert(_)
        | Statement::Update { .. }
        | Statement::Delete(_)
        | Statement::CreateTable(_)
        | Statement::CreateIndex(_)
        | Statement::CreateView { .. }
        | Statement::AlterTable { .. }
        | Statement::Merge { .. } => StatementKind::Write,
        Statement::Drop {
            object_type:
                sqlparser::ast::ObjectType::Table
                | sqlparser::ast::ObjectType::View
                | sqlparser::ast::ObjectType::Index
                | sqlparser::ast::ObjectType::Schema
                | sqlparser::ast::ObjectType::Database,
            ..
        } => StatementKind::Dangerous,
        Statement::Drop { .. } => StatementKind::Write,
        Statement::Truncate { .. } => StatementKind::Dangerous,
        Statement::CreateSchema { .. } | Statement::CreateDatabase { .. } => {
            StatementKind::Dangerous
        }
        _ => StatementKind::Unknown,
    }
}

fn is_transaction_control(statement: &Statement) -> bool {
    matches!(
        statement,
        Statement::StartTransaction { .. }
            | Statement::Commit { .. }
            | Statement::Rollback { .. }
            | Statement::Savepoint { .. }
            | Statement::ReleaseSavepoint { .. }
    )
}

fn validate_transaction_sequence(
    statements: &[Statement],
    database_type: DatabaseType,
) -> AppResult<()> {
    if statements.len() == 1 && is_transaction_control(&statements[0]) {
        // 单条事务控制语句由执行层给出更明确的提示。
        return Ok(());
    }
    if database_type == DatabaseType::Oracle {
        // Oracle starts an implicit transaction on the first DML statement and the
        // execution layer commits it after the batch, so explicit BEGIN is not required.
        return Ok(());
    }
    let mut in_transaction = false;
    let mut savepoints: Vec<String> = Vec::new();
    for statement in statements {
        match statement {
            Statement::StartTransaction { .. } => {
                if in_transaction {
                    return Err(AppError::validation(
                        "不支持嵌套事务；请先提交或回滚当前事务。",
                    ));
                }
                in_transaction = true;
                savepoints.clear();
            }
            Statement::Commit { chain, .. } => {
                if !in_transaction {
                    return Err(AppError::validation(
                        "COMMIT 缺少匹配的 BEGIN 或 START TRANSACTION。",
                    ));
                }
                in_transaction = *chain;
                savepoints.clear();
            }
            Statement::Rollback {
                chain, savepoint, ..
            } => {
                if !in_transaction {
                    return Err(AppError::validation(
                        "ROLLBACK 缺少匹配的 BEGIN 或 START TRANSACTION。",
                    ));
                }
                if let Some(name) = savepoint {
                    if let Some(index) = savepoints.iter().rposition(|item| item == &name.value) {
                        savepoints.truncate(index + 1);
                    } else {
                        return Err(AppError::validation(format!(
                            "未找到保存点 {}。",
                            name.value
                        )));
                    }
                } else {
                    in_transaction = *chain;
                    savepoints.clear();
                }
            }
            Statement::Savepoint { name } => {
                if !in_transaction {
                    return Err(AppError::validation("SAVEPOINT 需要在显式事务中使用。"));
                }
                savepoints.push(name.value.clone());
            }
            Statement::ReleaseSavepoint { name } => {
                if !in_transaction {
                    return Err(AppError::validation(
                        "RELEASE SAVEPOINT 需要在显式事务中使用。",
                    ));
                }
                if let Some(index) = savepoints.iter().rposition(|item| item == &name.value) {
                    savepoints.truncate(index);
                } else {
                    return Err(AppError::validation(format!(
                        "未找到保存点 {}。",
                        name.value
                    )));
                }
            }
            _ => {}
        }
    }
    if in_transaction {
        return Err(AppError::validation(
            "事务尚未提交或回滚；请在本次执行中包含 COMMIT 或 ROLLBACK。",
        ));
    }
    Ok(())
}

fn literal_number(expression: &Expr) -> Option<u64> {
    match expression {
        Expr::Value(value) => match &value.value {
            Value::Number(number, _) => number.parse().ok(),
            _ => None,
        },
        _ => None,
    }
}

fn bounded_select_sql(sql: &str, database_type: DatabaseType, max_rows: usize) -> Option<String> {
    let row_cap = max_rows.clamp(1, 100_000) as u64 + 1;
    if database_type == DatabaseType::Sqlserver {
        let dialect = dialect_for(database_type);
        if let Ok(mut statements) = Parser::new(dialect.as_ref())
            .try_with_sql(sql)
            .and_then(|mut parser| parser.parse_statements())
        {
            if let Some(Statement::Query(query)) = statements.first_mut() {
                if query.limit_clause.is_some()
                    || query.fetch.is_some()
                    || query.for_clause.is_some()
                {
                    return statements.first().map(ToString::to_string);
                }
                let rendered = query.to_string();
                return Some(if query.order_by.is_some() {
                    format!("{rendered} OFFSET 0 ROWS FETCH NEXT {row_cap} ROWS ONLY")
                } else {
                    format!("{rendered} ORDER BY (SELECT NULL) OFFSET 0 ROWS FETCH NEXT {row_cap} ROWS ONLY")
                });
            }
        }
        let trimmed = sql.trim().trim_end_matches(';').trim_end();
        let upper = trimmed.to_ascii_uppercase();
        if upper.starts_with("SELECT") || upper.starts_with("WITH") {
            if (upper.contains(" OFFSET ") && upper.contains(" FETCH "))
                || upper.starts_with("SELECT TOP")
                || upper.starts_with("SELECT DISTINCT TOP")
            {
                return Some(trimmed.to_string());
            }
            return Some(if upper.contains(" ORDER BY ") {
                format!("{trimmed} OFFSET 0 ROWS FETCH NEXT {row_cap} ROWS ONLY")
            } else {
                format!("{trimmed} ORDER BY (SELECT NULL) OFFSET 0 ROWS FETCH NEXT {row_cap} ROWS ONLY")
            });
        }
        return None;
    }
    if database_type == DatabaseType::Oracle {
        let dialect = dialect_for(database_type);
        if let Ok(mut statements) = Parser::new(dialect.as_ref())
            .try_with_sql(sql)
            .and_then(|mut parser| parser.parse_statements())
        {
            if let Some(Statement::Query(query)) = statements.first_mut() {
                if query.limit_clause.is_some() || query.fetch.is_some() {
                    return statements.first().map(ToString::to_string);
                }
                query.fetch = Some(Fetch {
                    with_ties: false,
                    percent: false,
                    quantity: Some(Expr::value(Value::Number(row_cap.to_string(), false))),
                });
                return statements.first().map(ToString::to_string);
            }
        }
        let trimmed = sql.trim().trim_end_matches(';').trim_end();
        let upper = trimmed.to_ascii_uppercase();
        if upper.starts_with("SELECT") || upper.starts_with("WITH") {
            if upper.contains(" FETCH FIRST ")
                || upper.contains(" FETCH NEXT ")
                || upper.contains(" ROWNUM")
            {
                return Some(trimmed.to_string());
            }
            return Some(format!("{trimmed} FETCH FIRST {row_cap} ROWS ONLY"));
        }
        return None;
    }
    let dialect = dialect_for(database_type);
    let mut statements = Parser::new(dialect.as_ref())
        .try_with_sql(sql)
        .ok()?
        .parse_statements()
        .ok()?;
    let Statement::Query(query) = statements.first_mut()? else {
        return None;
    };
    query.limit_clause = Some(match query.limit_clause.take() {
        Some(LimitClause::LimitOffset {
            limit: Some(limit),
            offset,
            limit_by,
        }) if literal_number(&limit).is_some_and(|value| value < row_cap) => {
            LimitClause::LimitOffset {
                limit: Some(limit),
                offset,
                limit_by,
            }
        }
        Some(LimitClause::LimitOffset {
            offset, limit_by, ..
        }) => LimitClause::LimitOffset {
            limit: Some(Expr::value(Value::Number(row_cap.to_string(), false))),
            offset,
            limit_by,
        },
        Some(LimitClause::OffsetCommaLimit { offset, limit })
            if literal_number(&limit).is_some_and(|value| value < row_cap) =>
        {
            LimitClause::OffsetCommaLimit { offset, limit }
        }
        Some(LimitClause::OffsetCommaLimit { offset, .. }) => LimitClause::OffsetCommaLimit {
            offset,
            limit: Expr::value(Value::Number(row_cap.to_string(), false)),
        },
        None => LimitClause::LimitOffset {
            limit: Some(Expr::value(Value::Number(row_cap.to_string(), false))),
            offset: None,
            limit_by: vec![],
        },
    });
    statements.first().map(ToString::to_string)
}

pub fn parse_statements(
    sql: &str,
    database_type: DatabaseType,
) -> AppResult<Vec<ClassifiedStatement>> {
    if database_type.is_document() {
        return Err(AppError::validation(
            "MongoDB 不支持 SQL 语句，请在数据浏览中查看和编辑文档。",
        ));
    }
    if sql.trim().is_empty() {
        return Err(AppError::validation("SQL is empty"));
    }
    if sql.len() > 2_000_000 {
        return Err(AppError::validation("SQL exceeds the 2 MB limit"));
    }
    let dialect = dialect_for(database_type);
    let statements = Parser::new(dialect.as_ref())
        .try_with_sql(sql)
        .map_err(|error| AppError::validation(error.to_string()))?
        .parse_statements()
        .map_err(|error| AppError::validation(format!("SQL parse error: {error}")))?;
    if statements.len() > 200 {
        return Err(AppError::validation(
            "At most 200 statements can be executed at once",
        ));
    }
    validate_transaction_sequence(&statements, database_type)?;
    statements
        .into_iter()
        .map(|statement| {
            let kind = classify_statement(&statement);
            let (returns_rows, limit_required) = match &statement {
                Statement::Explain { .. } => (true, false),
                Statement::Query(query) => {
                    let rows = kind == StatementKind::Read
                        || matches!(&*query.body, SetExpr::Select(select) if select.into.is_none());
                    (rows, rows)
                }
                _ => (kind == StatementKind::Read, false),
            };
            Ok(ClassifiedStatement {
                sql: statement.to_string(),
                kind,
                transaction_control: is_transaction_control(&statement),
                returns_rows,
                limit_required,
                name: format!("{statement:?}")
                    .split_whitespace()
                    .next()
                    .unwrap_or("Unknown")
                    .to_string(),
            })
        })
        .collect()
}

#[cfg(test)]
pub async fn execute_sql(
    pool: &DatabasePool,
    database_type: DatabaseType,
    request: &SqlRequest,
    readonly: bool,
) -> AppResult<SqlResult> {
    execute_sql_cancellable(pool, database_type, request, readonly, None).await
}

enum SqlConnection {
    Mysql(sqlx::pool::PoolConnection<sqlx::MySql>),
    Postgres(sqlx::pool::PoolConnection<sqlx::postgres::Postgres>),
    Any(sqlx::pool::PoolConnection<sqlx::Any>),
    SqlServer(sqlserver::SqlServerPool),
    Oracle(oracle::OraclePool),
}

pub async fn execute_sql_cancellable(
    pool: &DatabasePool,
    database_type: DatabaseType,
    request: &SqlRequest,
    readonly: bool,
    cancellation: Option<tokio_util::sync::CancellationToken>,
) -> AppResult<SqlResult> {
    let statements = parse_statements(&request.sql, database_type)?;
    if readonly
        && statements
            .iter()
            .any(|statement| statement.kind != StatementKind::Read)
    {
        return Err(AppError::validation("This connection is read-only. Only SELECT, SHOW, EXPLAIN and other read statements are allowed."));
    }
    if statements.len() == 1 && statements[0].transaction_control {
        return Err(AppError::validation(
            "显式事务语句需与后续语句在同一次执行中提交，避免事务停留在连接池连接上。",
        ));
    }
    if request.confirm_unsafe != Some(true)
        && statements.iter().any(|s| s.kind != StatementKind::Read)
    {
        return Err(AppError::validation(
            "This SQL modifies the database. Confirm the risk to continue.",
        ));
    }
    let mut connection = match pool {
        DatabasePool::Mysql(pool) => {
            let mut connection = pool.acquire().await?;
            if pool.connect_options().get_database().unwrap_or_default() != request.database {
                return Err(AppError::validation(
                    "当前会话的数据库已改变。请重新选择查询所在的数据库。",
                ));
            }
            connection.close_on_drop();
            SqlConnection::Mysql(connection)
        }
        DatabasePool::Postgres { pg, .. } => {
            let mut connection = pg.acquire().await?;
            connection.close_on_drop();
            SqlConnection::Postgres(connection)
        }
        DatabasePool::Any(pool) => {
            let mut connection = pool.acquire().await?;
            connection.close_on_drop();
            SqlConnection::Any(connection)
        }
        DatabasePool::SqlServer(pool) => SqlConnection::SqlServer(pool.clone()),
        DatabasePool::Oracle(pool) => SqlConnection::Oracle(pool.clone()),
        DatabasePool::Mongo(_) => {
            return Err(AppError::validation(
                "MongoDB 不支持 SQL 语句，请在数据浏览中查看和编辑文档。",
            ))
        }
    };
    if database_type == DatabaseType::Postgres {
        if let Some(schema) = request
            .schema
            .as_deref()
            .filter(|schema| !schema.is_empty())
        {
            let schema_query = "SELECT pg_catalog.set_config('search_path', pg_catalog.quote_ident(nspname::text) || ', pg_catalog, pg_temp', false)
                 FROM pg_catalog.pg_namespace
                 WHERE nspname::text = $1 AND pg_catalog.has_schema_privilege(oid, 'USAGE')";
            let selected = match &mut connection {
                SqlConnection::Postgres(connection) => {
                    sqlx::query_scalar::<_, String>(schema_query)
                        .bind(schema)
                        .fetch_optional(&mut **connection)
                        .await?
                }
                SqlConnection::Any(connection) => {
                    sqlx::query_scalar::<_, String>(schema_query)
                        .bind(schema)
                        .fetch_optional(&mut **connection)
                        .await?
                }
                SqlConnection::Mysql(_)
                | SqlConnection::SqlServer(_)
                | SqlConnection::Oracle(_) => None,
            };
            if selected.is_none() {
                return Err(AppError::validation(format!(
                    "PostgreSQL schema '{schema}' is unavailable"
                )));
            }
        }
    }
    let mut results = Vec::new();
    let started = Instant::now();
    let mut batch_error: Option<AppError> = None;
    for statement in &statements {
        let kind = statement.kind.clone();
        let execution =
            execute_statement(&mut connection, database_type, statement, request, readonly);
        let result = tokio::select! {
            biased;
            _ = async {
                match cancellation.as_ref() {
                    Some(token) => token.cancelled().await,
                    None => std::future::pending::<()>().await,
                }
            } => Err(AppError::validation(
                "Query cancelled. The server may still be executing the statement; check for side effects before retrying.",
            )),
            result = tokio::time::timeout(
                std::time::Duration::from_secs(request.timeout_secs.clamp(1, 3600)),
                execution,
            ) => result
                .map_err(|_| AppError::validation(
                    "Query timed out. The server may still be executing the statement; check for side effects before retrying.",
                ))?,
        };
        match result {
            Ok(result) => results.push((kind, result)),
            Err(error) => {
                batch_error = Some(error);
                break;
            }
        }
    }
    match &connection {
        SqlConnection::Oracle(pool) => {
            if batch_error.is_some() {
                let _ = pool.rollback().await;
            } else if let Err(error) = pool.commit().await {
                batch_error = Some(error);
            }
        }
        SqlConnection::SqlServer(pool) => {
            if batch_error.is_some() {
                pool.rollback_if_needed().await;
            }
        }
        _ => {}
    }
    if let Some(error) = batch_error {
        return Err(error);
    }
    if results.len() == 1 {
        return Ok(results.remove(0).1);
    }
    let mut columns = Vec::new();
    let mut rows = Vec::new();
    let mut have_result_set = false;
    let mut messages = Vec::new();
    let mut affected = 0u64;
    for (kind, result) in results {
        let statement_affected = result.affected_rows.unwrap_or(0);
        affected += statement_affected;
        if !have_result_set && !result.columns.is_empty() {
            columns = result.columns;
            rows = result.rows;
            have_result_set = true;
        }
        messages.push(format!(
            "{}: {} row(s), {}",
            kind_label(&kind),
            statement_affected,
            result.messages.join("; ")
        ));
    }
    Ok(SqlResult {
        columns,
        rows,
        affected_rows: Some(affected),
        duration_ms: started.elapsed().as_millis() as u64,
        statement_type: "MULTI".into(),
        truncated: false,
        messages,
    })
}

async fn execute_statement(
    connection: &mut SqlConnection,
    database_type: DatabaseType,
    statement: &ClassifiedStatement,
    request: &SqlRequest,
    readonly: bool,
) -> AppResult<SqlResult> {
    let started = Instant::now();
    if statement.returns_rows {
        let sql = if statement.limit_required {
            bounded_select_sql(&statement.sql, database_type, request.max_rows).ok_or_else(
                || AppError::validation("无法为查询添加行数限制，已停止执行以避免返回过多数据"),
            )?
        } else {
            statement.sql.clone()
        };
        match connection {
            SqlConnection::SqlServer(pool) => {
                let output = pool.query(&sql, &[]).await?;
                let truncated = output.rows.len() > request.max_rows;
                return Ok(SqlResult {
                    columns: output.columns,
                    rows: output.rows.into_iter().take(request.max_rows).collect(),
                    affected_rows: None,
                    duration_ms: started.elapsed().as_millis() as u64,
                    statement_type: statement.name.clone(),
                    truncated,
                    messages: vec![],
                });
            }
            SqlConnection::Oracle(pool) => {
                let output = pool.query(&sql, &[]).await?;
                let truncated = output.rows.len() > request.max_rows;
                return Ok(SqlResult {
                    columns: output.columns,
                    rows: output.rows.into_iter().take(request.max_rows).collect(),
                    affected_rows: None,
                    duration_ms: started.elapsed().as_millis() as u64,
                    statement_type: statement.name.clone(),
                    truncated,
                    messages: vec![],
                });
            }
            _ => {}
        }
        let result = match connection {
            SqlConnection::Mysql(connection) => {
                if readonly {
                    sqlx::query("START TRANSACTION READ ONLY")
                        .execute(&mut **connection)
                        .await?;
                }
                let rows = sqlx::query(&sql).fetch_all(&mut **connection).await?;
                if readonly {
                    sqlx::query("COMMIT").execute(&mut **connection).await?;
                }
                display_rows(&rows, request.max_rows, mysql_rows::decode)?
            }
            SqlConnection::Postgres(connection) => {
                let rows = if readonly {
                    let mut transaction = connection.begin().await?;
                    sqlx::query("SET TRANSACTION READ ONLY")
                        .execute(&mut *transaction)
                        .await?;
                    let rows = sqlx::query(&sql).fetch_all(&mut *transaction).await?;
                    transaction.commit().await?;
                    rows
                } else {
                    sqlx::query(&sql).fetch_all(&mut **connection).await?
                };
                display_rows(&rows, request.max_rows, postgres_rows::decode)?
            }
            SqlConnection::Any(connection) => {
                let rows = sqlx::query(&sql).fetch_all(&mut **connection).await?;
                display_rows(&rows, request.max_rows, |row, index| {
                    Ok(decode_dynamic(row, index))
                })?
            }
            SqlConnection::SqlServer(_) | SqlConnection::Oracle(_) => unreachable!(),
        };
        Ok(SqlResult {
            columns: result.columns,
            rows: result.rows,
            affected_rows: None,
            duration_ms: started.elapsed().as_millis() as u64,
            statement_type: statement.name.clone(),
            truncated: result.truncated,
            messages: vec![],
        })
    } else {
        let rows_affected = match connection {
            SqlConnection::Mysql(connection) => sqlx::query(&statement.sql)
                .execute(&mut **connection)
                .await?
                .rows_affected(),
            SqlConnection::Postgres(connection) => sqlx::query(&statement.sql)
                .execute(&mut **connection)
                .await?
                .rows_affected(),
            SqlConnection::Any(connection) => sqlx::query(&statement.sql)
                .execute(&mut **connection)
                .await?
                .rows_affected(),
            SqlConnection::SqlServer(pool) => pool.execute(&statement.sql, &[]).await?,
            SqlConnection::Oracle(pool) => pool.execute_in_batch(&statement.sql, &[]).await?,
        };
        let affected_rows = if statement.transaction_control {
            0
        } else {
            rows_affected
        };
        Ok(SqlResult {
            columns: vec![],
            rows: vec![],
            affected_rows: Some(affected_rows),
            duration_ms: started.elapsed().as_millis() as u64,
            statement_type: statement.name.clone(),
            truncated: false,
            messages: vec!["Statement executed successfully".into()],
        })
    }
}

fn kind_label(kind: &StatementKind) -> &'static str {
    match kind {
        StatementKind::Read => "READ",
        StatementKind::Write => "WRITE",
        StatementKind::Dangerous => "DANGEROUS",
        StatementKind::Unknown => "STATEMENT",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn postgres_writable_queries_are_not_reads() {
        for sql in [
            "WITH changed AS (DELETE FROM items RETURNING id) SELECT id FROM changed",
            "WITH changed AS (UPDATE items SET n=2 RETURNING id) SELECT * FROM changed",
            "WITH changed AS (INSERT INTO items VALUES (1) RETURNING id) SELECT * FROM changed",
            "WITH ids AS (SELECT 1) UPDATE items SET n=1",
            "SELECT id INTO archive FROM items",
            "EXPLAIN ANALYZE DELETE FROM items",
        ] {
            let parsed = parse_statements(sql, DatabaseType::Postgres).unwrap();
            assert_eq!(parsed[0].kind, StatementKind::Write, "{sql}");
        }
        assert_eq!(
            parse_statements(
                "WITH ids AS (SELECT 1) SELECT * FROM ids",
                DatabaseType::Postgres
            )
            .unwrap()[0]
                .kind,
            StatementKind::Read
        );
    }

    #[test]
    fn classifies_read_only_show_variants_as_reads() {
        let statements = parse_statements(
            "SHOW CREATE TABLE users; SHOW DATABASES; SHOW STATUS; SHOW VIEWS; \
             SHOW COLLATION; SHOW CHARSET utf8mb4; SHOW FUNCTIONS; SHOW SCHEMAS",
            DatabaseType::Mysql,
        )
        .unwrap();
        assert!(
            statements
                .iter()
                .all(|statement| statement.kind == StatementKind::Read),
            "{:?}",
            statements
                .iter()
                .map(|statement| (&statement.sql, &statement.kind))
                .collect::<Vec<_>>()
        );
    }

    #[test]
    fn parses_reads_and_writes() {
        let statements = parse_statements(
            "SELECT * FROM users; UPDATE users SET name='x' WHERE id=1;",
            DatabaseType::Sqlite,
        )
        .unwrap();
        assert_eq!(statements.len(), 2);
        assert_eq!(statements[0].kind, StatementKind::Read);
        assert_eq!(statements[1].kind, StatementKind::Write);
    }

    #[test]
    fn ignores_comments_for_classification() {
        let statements = parse_statements(
            "-- DROP TABLE users\nSELECT 1; /* safe */ SELECT 2;",
            DatabaseType::Postgres,
        )
        .unwrap();
        assert_eq!(statements.len(), 2);
        assert!(statements
            .iter()
            .all(|statement| statement.kind == StatementKind::Read));
    }

    #[test]
    fn distinguishes_postgres_explain_from_execution() {
        let statements = parse_statements(
            "EXPLAIN UPDATE items SET quantity = 0; EXPLAIN ANALYZE UPDATE items SET quantity = 0; \
             EXPLAIN (ANALYZE TRUE) UPDATE items SET quantity = 0; \
             EXPLAIN (ANALYZE FALSE) UPDATE items SET quantity = 0",
            DatabaseType::Postgres,
        )
        .unwrap();
        assert_eq!(statements[0].kind, StatementKind::Read);
        assert_eq!(statements[1].kind, StatementKind::Write);
        assert_eq!(statements[2].kind, StatementKind::Write);
        assert_eq!(statements[3].kind, StatementKind::Read);
        assert!(statements.iter().all(|statement| statement.returns_rows));
    }

    #[test]
    fn rejects_empty_and_oversized_statements() {
        assert!(parse_statements(" ", DatabaseType::Mysql).is_err());
        assert!(parse_statements(&" ".repeat(2_000_001), DatabaseType::Mysql).is_err());
    }

    #[test]
    fn bounds_dialect_queries_and_marks_unbounded_writes_for_limits() {
        let mysql =
            bounded_select_sql("SELECT `id` FROM `items`", DatabaseType::Mysql, 10).unwrap();
        assert!(mysql.to_ascii_uppercase().contains("LIMIT 11"), "{mysql}");
        let cte = "WITH changed AS (DELETE FROM items RETURNING id) SELECT * FROM changed";
        let bounded = bounded_select_sql(cte, DatabaseType::Postgres, 10).unwrap();
        assert!(
            bounded.to_ascii_uppercase().contains("LIMIT 11"),
            "{bounded}"
        );
        assert!(bounded_select_sql("not sql", DatabaseType::Sqlite, 10).is_none());
        let parsed = parse_statements(cte, DatabaseType::Postgres).unwrap();
        assert!(parsed[0].returns_rows && parsed[0].limit_required);
        let explain =
            parse_statements("EXPLAIN UPDATE items SET n = 1", DatabaseType::Postgres).unwrap();
        assert!(explain[0].returns_rows && !explain[0].limit_required);
    }

    #[tokio::test]
    async fn multi_statement_messages_report_per_statement_affected_rows() {
        sqlx::any::install_default_drivers();
        let pool = sqlx::any::AnyPoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::query("CREATE TABLE items (n INTEGER)")
            .execute(&pool)
            .await
            .unwrap();
        let database = DatabasePool::Any(pool);
        let request = SqlRequest {
            connection_id: "test".into(),
            database: "main".into(),
            schema: None,
            sql: "INSERT INTO items VALUES (1); INSERT INTO items VALUES (2)".into(),
            max_rows: 10,
            timeout_secs: 5,
            confirm_unsafe: Some(true),
            query_id: None,
        };
        let result =
            execute_sql_cancellable(&database, DatabaseType::Sqlite, &request, false, None)
                .await
                .unwrap();
        assert_eq!(result.statement_type, "MULTI");
        assert_eq!(result.affected_rows, Some(2));
        assert_eq!(result.messages.len(), 2);
        assert!(
            result
                .messages
                .iter()
                .all(|message| message.starts_with("WRITE: 1 row(s)")),
            "{:?}",
            result.messages
        );
    }

    #[tokio::test]
    async fn multi_statement_queries_keep_the_first_result_set() {
        sqlx::any::install_default_drivers();
        let pool = sqlx::any::AnyPoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        let database = DatabasePool::Any(pool);
        let request = SqlRequest {
            connection_id: "test".into(),
            database: "main".into(),
            schema: None,
            sql: "SELECT 1 AS first; SELECT 2 AS second".into(),
            max_rows: 10,
            timeout_secs: 5,
            confirm_unsafe: None,
            query_id: None,
        };
        let result =
            execute_sql_cancellable(&database, DatabaseType::Sqlite, &request, false, None)
                .await
                .unwrap();
        assert_eq!(result.statement_type, "MULTI");
        assert_eq!(result.columns, vec!["first"]);
        assert_eq!(result.rows.len(), 1);
        assert_eq!(result.rows[0]["first"], serde_json::json!(1));
        assert_eq!(result.messages.len(), 2);
    }

    #[tokio::test]
    async fn rejects_standalone_transaction_control() {
        sqlx::any::install_default_drivers();
        let pool = sqlx::any::AnyPoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        let database = DatabasePool::Any(pool);
        let request = SqlRequest {
            connection_id: "test".into(),
            database: "main".into(),
            schema: None,
            sql: "BEGIN".into(),
            max_rows: 10,
            timeout_secs: 5,
            confirm_unsafe: Some(true),
            query_id: None,
        };
        let error = execute_sql_cancellable(&database, DatabaseType::Sqlite, &request, false, None)
            .await
            .unwrap_err()
            .to_string();
        assert!(error.contains("显式事务"), "{error}");
    }

    #[tokio::test]
    async fn transaction_batches_require_commit_or_rollback() {
        sqlx::any::install_default_drivers();
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("transactions.db");
        std::fs::write(&path, b"").unwrap();
        let url = crate::db::sqlite_connection_url(&path.to_string_lossy(), false).unwrap();
        let pool = sqlx::any::AnyPoolOptions::new()
            .max_connections(1)
            .connect(&url)
            .await
            .unwrap();
        sqlx::query("CREATE TABLE items (n INTEGER)")
            .execute(&pool)
            .await
            .unwrap();
        let database = DatabasePool::Any(pool);
        let mut request = SqlRequest {
            connection_id: "test".into(),
            database: "main".into(),
            schema: None,
            sql: "BEGIN; INSERT INTO items VALUES (1); COMMIT".into(),
            max_rows: 10,
            timeout_secs: 5,
            confirm_unsafe: Some(true),
            query_id: None,
        };
        let result =
            execute_sql_cancellable(&database, DatabaseType::Sqlite, &request, false, None)
                .await
                .unwrap();
        assert_eq!(result.statement_type, "MULTI");
        assert_eq!(result.affected_rows, Some(1));
        assert_eq!(result.messages.len(), 3);
        assert!(
            result.messages[0].starts_with("STATEMENT: 0 row(s)")
                && result.messages[1].starts_with("WRITE: 1 row(s)"),
            "{:?}",
            result.messages
        );
        request.sql = "SELECT COUNT(*) AS count FROM items".into();
        let count = execute_sql_cancellable(&database, DatabaseType::Sqlite, &request, false, None)
            .await
            .unwrap();
        assert_eq!(count.rows[0]["count"], serde_json::json!(1));
        request.sql = "BEGIN; INSERT INTO items VALUES (2)".into();
        let error = execute_sql_cancellable(&database, DatabaseType::Sqlite, &request, false, None)
            .await
            .unwrap_err()
            .to_string();
        assert!(error.contains("未提交或回滚"), "{error}");
        request.sql = "SELECT COUNT(*) AS count FROM items".into();
        let count = execute_sql_cancellable(&database, DatabaseType::Sqlite, &request, false, None)
            .await
            .unwrap();
        assert_eq!(count.rows[0]["count"], serde_json::json!(1));
    }

    #[test]
    fn rejects_unbalanced_transaction_batches() {
        for (sql, database_type) in [
            ("BEGIN; UPDATE items SET n=1", DatabaseType::Sqlite),
            ("BEGIN; UPDATE items SET n=1", DatabaseType::Postgres),
            ("BEGIN; UPDATE items SET n=1", DatabaseType::Mysql),
            ("SELECT 1; COMMIT", DatabaseType::Sqlite),
            ("BEGIN; BEGIN; COMMIT; COMMIT", DatabaseType::Postgres),
        ] {
            assert!(parse_statements(sql, database_type).is_err(), "{sql}");
        }
        for sql in [
            "BEGIN; UPDATE items SET n=1; COMMIT",
            "START TRANSACTION; SELECT 1; ROLLBACK",
        ] {
            let parsed = parse_statements(sql, DatabaseType::Postgres);
            assert!(parsed.is_ok(), "{sql}: {:?}", parsed.err());
        }
    }

    #[test]
    fn bounds_sqlserver_and_oracle_queries_and_handles_implicit_oracle_transactions() {
        let sqlserver = bounded_select_sql(
            "SELECT [id] FROM [users]",
            DatabaseType::Sqlserver,
            10,
        )
        .unwrap();
        assert!(sqlserver.contains("ORDER BY (SELECT NULL)"), "{sqlserver}");
        assert!(
            sqlserver.contains("OFFSET 0 ROWS FETCH NEXT 11 ROWS ONLY"),
            "{sqlserver}"
        );
        let ordered = bounded_select_sql(
            "SELECT [id] FROM [users] ORDER BY [id]",
            DatabaseType::Sqlserver,
            10,
        )
        .unwrap();
        assert_eq!(ordered.matches("ORDER BY").count(), 1, "{ordered}");
        assert!(ordered.contains("OFFSET 0 ROWS FETCH NEXT 11 ROWS ONLY"));

        let oracle = bounded_select_sql("SELECT id FROM users", DatabaseType::Oracle, 10).unwrap();
        assert!(oracle.contains("FETCH FIRST 11 ROWS ONLY"), "{oracle}");
        assert_eq!(
            parse_statements("SELECT 1 FROM dual", DatabaseType::Oracle).unwrap()[0].kind,
            StatementKind::Read
        );
        assert!(parse_statements("UPDATE users SET name='x'; ROLLBACK", DatabaseType::Oracle).is_ok());
        assert_eq!(
            parse_statements("DELETE FROM users", DatabaseType::Sqlserver).unwrap()[0].kind,
            StatementKind::Write
        );
        assert!(parse_statements("SELECT 1", DatabaseType::Mongodb).is_err());
    }
}
