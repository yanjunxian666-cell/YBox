use crate::db::{export_table_rows, DatabasePool, DatabaseType};
use crate::error::AppResult;
use crate::models::*;

pub async fn export_table(
    pool: &DatabasePool,
    database_type: DatabaseType,
    request: &ExportRequest,
    _readonly: bool,
) -> AppResult<ExportResult> {
    let (metadata_columns, collected) =
        export_table_rows(pool, database_type, &request.data).await?;
    let columns: Vec<String> = metadata_columns
        .iter()
        .map(|column| column.name.clone())
        .collect();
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
    let (filename, content, mime_type) = match request.format.as_str() {
        "json" => (
            format!("{safe_name}.json"),
            serde_json::to_string_pretty(&collected)?,
            "application/json",
        ),
        "csv" => (
            format!("{safe_name}.csv"),
            to_csv(&columns, &collected),
            "text/csv;charset=utf-8",
        ),
        _ => {
            return Err(crate::error::AppError::validation(
                "Unsupported export format",
            ))
        }
    };
    Ok(ExportResult {
        filename,
        content,
        mime_type: mime_type.to_string(),
    })
}

fn to_csv(columns: &[String], rows: &[serde_json::Map<String, serde_json::Value>]) -> String {
    let escape = |value: &serde_json::Value| {
        let text = match value {
            serde_json::Value::Null => String::new(),
            serde_json::Value::String(value) => value.clone(),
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
    };
    let mut output = columns
        .iter()
        .map(|name| escape(&serde_json::Value::String(name.clone())))
        .collect::<Vec<_>>()
        .join(",");
    for row in rows {
        output.push('\n');
        output.push_str(
            &columns
                .iter()
                .map(|column| escape(row.get(column).unwrap_or(&serde_json::Value::Null)))
                .collect::<Vec<_>>()
                .join(","),
        );
    }
    output
}

#[cfg(test)]
mod tests {
    use super::*;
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
