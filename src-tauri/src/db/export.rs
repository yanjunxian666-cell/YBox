use std::path::Path;

use serde_json::{Map, Value};
use tokio::fs::File;
use tokio::io::{AsyncWriteExt, BufWriter};

use crate::db::{build_table_query, export_table_rows, table_select_sql, DatabasePool, DatabaseType};
use crate::error::{AppError, AppResult};
use crate::models::*;

const EXPORT_ROW_LIMIT: usize = 100_000;
const EXPORT_CHUNK_ROWS: usize = 5_000;

pub async fn export_table(
    pool: &DatabasePool,
    database_type: DatabaseType,
    request: &ExportRequest,
    _readonly: bool,
) -> AppResult<ExportResult> {
    let safe_name: String = request
        .data
        .table
        .chars()
        .map(|character| {
            if character.is_alphanumeric() || character == '_' || character == '-' {
                character
            } else {
                '_'
            }
        })
        .collect();
    let (filename, mime_type) = match request.format.as_str() {
        "json" => (format!("{safe_name}.json"), "application/json"),
        "csv" => (format!("{safe_name}.csv"), "text/csv;charset=utf-8"),
        _ => {
            return Err(AppError::validation("Unsupported export format"));
        }
    };
    if let Some(path) = request
        .path
        .as_deref()
        .map(str::trim)
        .filter(|path| !path.is_empty())
    {
        let rows =
            write_export_file(pool, database_type, &request.data, &request.format, path).await?;
        return Ok(ExportResult {
            filename,
            content: String::new(),
            mime_type: mime_type.to_string(),
            path: Some(path.to_owned()),
            rows: Some(rows),
        });
    }
    let (metadata_columns, collected) =
        export_table_rows(pool, database_type, &request.data).await?;
    let columns: Vec<String> = metadata_columns
        .iter()
        .map(|column| column.name.clone())
        .collect();
    let content = match request.format.as_str() {
        "json" => serde_json::to_string_pretty(&collected)?,
        _ => to_csv(&columns, &collected),
    };
    Ok(ExportResult {
        filename,
        content,
        mime_type: mime_type.to_string(),
        path: None,
        rows: Some(collected.len()),
    })
}

/// 分块读取并直接写入目标路径，避免把全部行拼成一个超大字符串后经 IPC 返回。
async fn write_export_file(
    pool: &DatabasePool,
    database_type: DatabaseType,
    request: &TableDataRequest,
    format: &str,
    destination: &str,
) -> AppResult<usize> {
    if destination.chars().any(char::is_control) {
        return Err(AppError::validation("导出路径无效"));
    }
    if database_type == DatabaseType::Mongodb {
        let (metadata_columns, rows) = export_table_rows(pool, database_type, request).await?;
        let columns: Vec<String> = metadata_columns
            .iter()
            .map(|column| column.name.clone())
            .collect();
        let content = match format {
            "json" => serde_json::to_string_pretty(&rows)?,
            _ => to_csv(&columns, &rows),
        };
        tokio::fs::write(destination, content.as_bytes())
            .await
            .map_err(|error| AppError::validation(format!("无法保存导出文件：{error}")))?;
        return Ok(rows.len());
    }
    let path = Path::new(destination);
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| AppError::validation("导出路径无效"))?;
    let parent = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty());
    let temp_name = format!(".{file_name}.{}.part", uuid::Uuid::new_v4());
    let temp_path = match parent {
        Some(parent) => parent.join(temp_name),
        None => std::path::PathBuf::from(temp_name),
    };
    let file = File::create(&temp_path)
        .await
        .map_err(|error| AppError::validation(format!("无法创建导出文件：{error}")))?;
    let mut writer = BufWriter::new(file);
    let rows = match write_export_stream(pool, database_type, request, format, &mut writer).await {
        Ok(rows) => rows,
        Err(error) => {
            let _ = writer.shutdown().await;
            let _ = tokio::fs::remove_file(&temp_path).await;
            return Err(error);
        }
    };
    if let Err(error) = writer.flush().await {
        let _ = tokio::fs::remove_file(&temp_path).await;
        return Err(AppError::validation(format!("写入导出文件失败：{error}")));
    }
    drop(writer);
    if tokio::fs::rename(&temp_path, path).await.is_err() {
        let _ = tokio::fs::remove_file(path).await;
        if let Err(error) = tokio::fs::rename(&temp_path, path).await {
            let _ = tokio::fs::remove_file(&temp_path).await;
            return Err(AppError::validation(format!("无法保存导出文件：{error}")));
        }
    }
    Ok(rows)
}

async fn write_export_stream(
    pool: &DatabasePool,
    database_type: DatabaseType,
    request: &TableDataRequest,
    format: &str,
    writer: &mut BufWriter<File>,
) -> AppResult<usize> {
    let plan = build_table_query(pool, database_type, request).await?;
    let columns: Vec<String> = plan
        .metadata
        .columns
        .iter()
        .map(|column| column.name.clone())
        .collect();
    let binds: Vec<Option<&str>> = plan
        .binds
        .iter()
        .map(|value| Some(value.as_str()))
        .collect();
    let csv = format == "csv";
    let write_failed =
        |error: std::io::Error| AppError::validation(format!("写入导出文件失败：{error}"));
    if csv {
        writer
            .write_all(csv_header(&columns).as_bytes())
            .await
            .map_err(write_failed)?;
    } else {
        writer.write_all(b"[").await.map_err(write_failed)?;
    }
    let mut fetched = 0usize;
    let mut json_rows = 0usize;
    loop {
        let remaining = (EXPORT_ROW_LIMIT + 1 - fetched).min(EXPORT_CHUNK_ROWS);
        if remaining == 0 {
            break;
        }
        let offset = i64::try_from(fetched)
            .map_err(|_| AppError::validation("Export offset is too large"))?;
        let data_sql = table_select_sql(database_type, &plan, remaining, offset);
        let result = pool
            .fetch_rows(&data_sql, &binds, None, remaining)
            .await?;
        if result.rows.is_empty() {
            break;
        }
        if fetched + result.rows.len() > EXPORT_ROW_LIMIT {
            return Err(AppError::validation(
                "Export exceeds 100,000 rows. Add a filter to reduce the result.",
            ));
        }
        if csv {
            for row in &result.rows {
                writer.write_all(b"\n").await.map_err(write_failed)?;
                writer
                    .write_all(csv_row(&columns, row).as_bytes())
                    .await
                    .map_err(write_failed)?;
            }
        } else {
            for row in &result.rows {
                let pretty = serde_json::to_string_pretty(row)?;
                let indented = pretty.replace('\n', "\n  ");
                if json_rows == 0 {
                    writer.write_all(b"\n  ").await.map_err(write_failed)?;
                } else {
                    writer.write_all(b",\n  ").await.map_err(write_failed)?;
                }
                writer
                    .write_all(indented.as_bytes())
                    .await
                    .map_err(write_failed)?;
                json_rows += 1;
            }
        }
        fetched += result.rows.len();
        if result.rows.len() < remaining {
            break;
        }
    }
    if !csv {
        if json_rows > 0 {
            writer.write_all(b"\n").await.map_err(write_failed)?;
        }
        writer.write_all(b"]").await.map_err(write_failed)?;
    }
    Ok(fetched)
}

fn csv_escape(value: &Value) -> String {
    let text = match value {
        Value::Null => String::new(),
        Value::String(value) => value.clone(),
        _ => value.to_string(),
    };
    let text = if value.is_string()
        && (text.trim_start().starts_with(['=', '+', '-', '@'])
            || text.starts_with(['\t', '\r', '\n']))
    {
        format!("'{text}")
    } else {
        text
    };
    if text.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", text.replace('"', "\"\""))
    } else {
        text
    }
}

fn csv_header(columns: &[String]) -> String {
    columns
        .iter()
        .map(|name| csv_escape(&Value::String(name.clone())))
        .collect::<Vec<_>>()
        .join(",")
}

fn csv_row(columns: &[String], row: &Map<String, Value>) -> String {
    columns
        .iter()
        .map(|column| csv_escape(row.get(column).unwrap_or(&Value::Null)))
        .collect::<Vec<_>>()
        .join(",")
}

fn to_csv(columns: &[String], rows: &[Map<String, Value>]) -> String {
    let mut output = csv_header(columns);
    for row in rows {
        output.push('\n');
        output.push_str(&csv_row(columns, row));
    }
    output
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn deserializes_export_request_with_and_without_path() {
        let request: ExportRequest = serde_json::from_value(serde_json::json!({
            "connection_id": "c1",
            "database": "shop",
            "schema": null,
            "table": "users",
            "page": 1,
            "page_size": 25,
            "filters": [],
            "format": "csv",
            "path": "C:/tmp/users.csv"
        }))
        .unwrap();
        assert_eq!(request.data.table, "users");
        assert_eq!(request.format, "csv");
        assert_eq!(request.path.as_deref(), Some("C:/tmp/users.csv"));

        let legacy: ExportRequest = serde_json::from_value(serde_json::json!({
            "connection_id": "c1",
            "database": "shop",
            "table": "users",
            "page": 1,
            "page_size": 25,
            "filters": [],
            "format": "json"
        }))
        .unwrap();
        assert_eq!(legacy.path, None);
    }

    #[test]
    fn csv_protects_headers_and_strings_but_not_numbers() {
        let row = serde_json::json!({"@name": " =1", "a,b": -2});
        assert_eq!(
            to_csv(
                &["@name".into(), "a,b".into()],
                &[row.as_object().unwrap().clone()]
            ),
            "'@name,\"a,b\"\n' =1,-2"
        );
    }
}
