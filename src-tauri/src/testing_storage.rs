use serde_json::{Map, Value};
use tauri::State;

use crate::error::{AppError, AppResult};
use crate::storage::Storage;

const SECTIONS: [&str; 7] = [
    "cases",
    "reports",
    "benchmarks",
    "saved_requests",
    "request_history",
    "environments",
    "cookies",
];
const MAX_SECTION_BYTES: usize = 16 * 1024 * 1024;

fn section_key(section: &str) -> AppResult<String> {
    if !SECTIONS.contains(&section) {
        return Err(AppError::validation("未知的测试数据类型"));
    }
    Ok(format!("testing.{section}"))
}

pub(crate) fn read_testing_data(storage: &Storage) -> AppResult<Value> {
    let mut map = Map::new();
    for section in SECTIONS {
        // Skip a corrupted section instead of blocking hydration of the remaining data.
        match storage.get_setting(&format!("testing.{section}")) {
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
        return Err(AppError::validation("测试数据超过 16 MiB 存储上限"));
    }
    Ok(())
}

pub(crate) fn write_testing_section(
    storage: &Storage,
    section: &str,
    data: &Value,
) -> AppResult<()> {
    let key = section_key(section)?;
    let encoded = serde_json::to_string(data)?;
    ensure_section_size(encoded.len())?;
    storage.set_setting(&key, data)
}

#[tauri::command]
pub async fn get_testing_data(storage: State<'_, Storage>) -> AppResult<Value> {
    read_testing_data(&storage)
}

#[tauri::command]
pub async fn save_testing_section(
    storage: State<'_, Storage>,
    section: String,
    data: Value,
) -> AppResult<()> {
    write_testing_section(&storage, &section, &data)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn stores_and_reads_testing_sections() {
        let storage = Storage::open(":memory:").unwrap();
        write_testing_section(&storage, "cases", &json!([{"id": "c1"}])).unwrap();
        write_testing_section(&storage, "cookies", &json!([])).unwrap();
        let data = read_testing_data(&storage).unwrap();
        assert_eq!(data["cases"], json!([{"id": "c1"}]));
        assert_eq!(data["cookies"], json!([]));
        assert!(data.get("reports").is_none());
    }

    #[test]
    fn rejects_unknown_sections_and_oversized_payloads() {
        let storage = Storage::open(":memory:").unwrap();
        assert!(write_testing_section(&storage, "../other", &json!([])).is_err());
        assert!(ensure_section_size(MAX_SECTION_BYTES).is_ok());
        assert!(ensure_section_size(MAX_SECTION_BYTES + 1).is_err());
    }
}
