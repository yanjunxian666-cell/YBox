use serde_json::{Map, Value};
use tauri::State;

use crate::error::{AppError, AppResult};
use crate::storage::Storage;

const SECTIONS: [&str; 5] = [
    "servers",
    "monitors",
    "speed_reports",
    "network_checks",
    "sql_drafts",
];
const MAX_SECTION_BYTES: usize = 16 * 1024 * 1024;

fn section_key(section: &str) -> AppResult<String> {
    if !SECTIONS.contains(&section) {
        return Err(AppError::validation("未知的应用数据类型"));
    }
    Ok(format!("app.{section}"))
}

pub(crate) fn read_app_data(storage: &Storage) -> AppResult<Value> {
    let mut map = Map::new();
    for section in SECTIONS {
        match storage.get_setting(&format!("app.{section}")) {
            Ok(Some(value)) => {
                map.insert(section.to_owned(), value);
            }
            Ok(None) => {}
            Err(_) => {}
        }
    }
    Ok(Value::Object(map))
}

fn ensure_section_size(size: usize) -> AppResult<()> {
    if size > MAX_SECTION_BYTES {
        return Err(AppError::validation("应用数据超过 16 MiB 存储上限"));
    }
    Ok(())
}

pub(crate) fn write_app_section(storage: &Storage, section: &str, data: &Value) -> AppResult<()> {
    let key = section_key(section)?;
    let encoded = serde_json::to_string(data)?;
    ensure_section_size(encoded.len())?;
    storage.set_setting(&key, data)
}

#[tauri::command]
pub async fn get_app_data(storage: State<'_, Storage>) -> AppResult<Value> {
    read_app_data(&storage)
}

#[tauri::command]
pub async fn save_app_section(
    storage: State<'_, Storage>,
    section: String,
    data: Value,
) -> AppResult<()> {
    write_app_section(&storage, &section, &data)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn stores_and_reads_app_sections() {
        let storage = Storage::open(":memory:").unwrap();
        write_app_section(&storage, "servers", &json!([{"id": "s1"}])).unwrap();
        write_app_section(
            &storage,
            "sql_drafts",
            &json!({"ybox.sql-draft.a": "SELECT 1"}),
        )
        .unwrap();
        let data = read_app_data(&storage).unwrap();
        assert_eq!(data["servers"], json!([{"id": "s1"}]));
        assert_eq!(data["sql_drafts"]["ybox.sql-draft.a"], json!("SELECT 1"));
        assert!(data.get("monitors").is_none());
    }

    #[test]
    fn rejects_unknown_sections_and_oversized_payloads() {
        let storage = Storage::open(":memory:").unwrap();
        assert!(write_app_section(&storage, "../other", &json!([])).is_err());
        assert!(ensure_section_size(MAX_SECTION_BYTES).is_ok());
        assert!(ensure_section_size(MAX_SECTION_BYTES + 1).is_err());
    }
}
