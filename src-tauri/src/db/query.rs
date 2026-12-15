use super::{decode_dynamic, display_rows, mysql_rows, DatabasePool};
use crate::error::{AppError, AppResult};
use crate::models::*;
use sqlparser::ast::{Expr, LimitClause, Query, SetExpr, Value};
use sqlparser::{
    ast::Statement,
    dialect::{GenericDialect, MySqlDialect, PostgreSqlDialect},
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
}

fn query_writes(query: &Query) -> bool {
    query.with.as_ref().is_some_and(|with| with.cte_tables.iter().any(|cte| query_writes(&cte.query)))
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
        | Statement::ShowVariable { .. }
        | Statement::ShowVariables { .. }
        | Statement::ShowTables { .. }
        | Statement::ShowColumns { .. }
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
        | Statement::AlterTable { .. } => StatementKind::Write,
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

fn literal_number(expression: &Expr) -> Option<u64> {
    match expression {
        Expr::Value(value) => match &value.value {
            Value::Number(number, _) => number.parse().ok(),
            _ => None,
        },
        _ => None,
    }
}

fn bounded_select_sql(sql: &str, max_rows: usize) -> Option<String> {
    let dialect = GenericDialect {};
    let mut statements = Parser::new(&dialect)
        .try_with_sql(sql)
        .ok()?
        .parse_statements()
        .ok()?;
    let Statement::Query(query) = statements.first_mut()? else {
        return None;
    };
    let row_cap = max_rows.clamp(1, 100_000) as u64 + 1;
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
    Some(statements[0].to_string())
}

pub fn parse_statements(
    sql: &str,
    database_type: DatabaseType,
) -> AppResult<Vec<ClassifiedStatement>> {
    if sql.trim().is_empty() {
        return Err(AppError::validation("SQL is empty"));
    }
    if sql.len() > 2_000_000 {
        return Err(AppError::validation("SQL exceeds the 2 MB limit"));
    }
    let dialect: Box<dyn sqlparser::dialect::Dialect> = match database_type {
        DatabaseType::Mysql => Box::new(MySqlDialect {}),
        DatabaseType::Postgres => Box::new(PostgreSqlDialect {}),
        DatabaseType::Sqlite => Box::new(GenericDialect {}),
    };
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
    statements
        .into_iter()
        .map(|statement| {
            let kind = classify_statement(&statement);
            let returns_rows =
                kind == StatementKind::Read || matches!(&statement, Statement::Explain { .. }) || matches!(&statement, Statement::Query(q) if matches!(&*q.body, SetExpr::Select(select) if select.into.is_none()));
            Ok(ClassifiedStatement {
                sql: statement.to_string(),
                kind,
                transaction_control: is_transaction_control(&statement),
                returns_rows,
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
    if database_type == DatabaseType::Postgres
        && request
            .schema
            .as_ref()
            .is_some_and(|schema| !schema.is_empty())
        && statements
            .iter()
            .any(|statement| statement.transaction_control)
    {
        return Err(AppError::validation(
            "Explicit transactions require a PostgreSQL SQL tab without a fixed schema.",
        ));
    }
    if request.confirm_unsafe != Some(true) && statements.iter().any(|s| s.kind != StatementKind::Read) {
        return Err(AppError::validation("This SQL modifies the database. Confirm the risk to continue."));
    }
    let mut results = Vec::new();
    let started = Instant::now();
    for statement in &statements {
        let kind = statement.kind.clone();
        let execution = execute_statement(pool, database_type, statement, request, readonly);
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
            ) => Ok(result
                .map_err(|_| AppError::validation(
                    "Query timed out. The server may still be executing the statement; check for side effects before retrying.",
                ))??),
        };
        results.push((kind, result));
    }
    if results.len() == 1 {
        let (_, result) = results.remove(0);
        let result = result?;
        return Ok(result);
    }
    let mut rows = Vec::new();
    let mut messages = Vec::new();
    let mut affected = 0u64;
    for (kind, result) in results {
        let result = result?;
        affected += result.affected_rows.unwrap_or(0);
        rows.extend(result.rows);
        messages.push(format!(
            "{}: {} row(s), {}",
            kind_label(&kind),
            affected,
            result.messages.join("; ")
        ));
    }
    Ok(SqlResult {
        columns: vec![],
        rows: vec![],
        affected_rows: Some(affected),
        duration_ms: started.elapsed().as_millis() as u64,
        statement_type: "MULTI".into(),
        truncated: false,
        messages,
    })
}

async fn execute_statement(
    pool: &DatabasePool,
    database_type: DatabaseType,
    statement: &ClassifiedStatement,
    request: &SqlRequest,
    readonly: bool,
) -> AppResult<SqlResult> {
    let started = Instant::now();
    let mut mysql = match pool {
        DatabasePool::Mysql(pool) => {
            let connection = pool.acquire().await?;
            if pool.connect_options().get_database().unwrap_or_default() != request.database {
                return Err(AppError::validation(
                    "当前会话的数据库已改变。请重新选择查询所在的数据库。",
                ));
            }
            Some(connection)
        }
        DatabasePool::Any(_) => None,
    };
    let mut postgres = if database_type == DatabaseType::Postgres {
        let mut connection = pool.any()?.acquire().await?;
        if let Some(schema) = request
            .schema
            .as_deref()
            .filter(|schema| !schema.is_empty())
        {
            // The selected search path belongs to this execution, including on cancellation.
            connection.close_on_drop();
            let selected = sqlx::query_scalar::<_, String>(
                "SELECT pg_catalog.set_config('search_path', pg_catalog.quote_ident(nspname::text) || ', pg_catalog, pg_temp', false)
                 FROM pg_catalog.pg_namespace
                 WHERE nspname::text = $1 AND pg_catalog.has_schema_privilege(oid, 'USAGE')",
            ).bind(schema).fetch_optional(&mut *connection).await?;
            if selected.is_none() {
                return Err(AppError::validation(format!(
                    "PostgreSQL schema '{schema}' is unavailable"
                )));
            }
        }
        Some(connection)
    } else {
        None
    };
    if statement.returns_rows {
        let sql = if statement.kind == StatementKind::Read { bounded_select_sql(&statement.sql, request.max_rows) } else { None }.unwrap_or_else(|| statement.sql.clone());
        let result = if let Some(connection) = mysql.as_deref_mut() {
            let rows = sqlx::query(&sql).fetch_all(connection).await?;
            display_rows(&rows, request.max_rows, mysql_rows::decode)?
        } else if let Some(connection) = postgres.as_deref_mut() {
            let rows = if readonly {
                let mut transaction = connection.begin().await?;
                sqlx::query("SET TRANSACTION READ ONLY")
                    .execute(&mut *transaction)
                    .await?;
                let rows = sqlx::query(&sql).fetch_all(&mut *transaction).await?;
                transaction.commit().await?;
                rows
            } else {
                sqlx::query(&sql).fetch_all(connection).await?
            };
            display_rows(&rows, request.max_rows, |row, index| {
                Ok(decode_dynamic(row, index))
            })?
        } else {
            pool.fetch_rows(&sql, &[], None, request.max_rows).await?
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
        let affected_rows = if let Some(connection) = mysql.as_deref_mut() {
            sqlx::query(&statement.sql)
                .execute(connection)
                .await?
                .rows_affected()
        } else if let Some(connection) = postgres.as_deref_mut() {
            sqlx::query(&statement.sql)
                .execute(connection)
                .await?
                .rows_affected()
        } else {
            pool.execute(&statement.sql, &[]).await?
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
        assert_eq!(parse_statements("WITH ids AS (SELECT 1) SELECT * FROM ids", DatabaseType::Postgres).unwrap()[0].kind, StatementKind::Read);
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
}
