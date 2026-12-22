use serde_json::Value;
use tauri::State;

use crate::core::section_store::SectionStore;
use crate::error::AppResult;
use crate::storage::Storage;

const SECTIONS: &[&str] = &[
    "cases",
    "reports",
    "benchmarks",
    "saved_requests",
    "request_history",
    "environments",
    "cookies",
];

const STORE: SectionStore = SectionStore::new(
    "testing",
    SECTIONS,
    "未知的测试数据类型",
    "测试数据超过 16 MiB 存储上限",
);

pub(crate) fn read_testing_data(storage: &Storage) -> AppResult<Value> {
    STORE.read(storage)
}

pub(crate) fn write_testing_section(
    storage: &Storage,
    section: &str,
    data: &Value,
) -> AppResult<()> {
    STORE.write(storage, section, data)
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
    use crate::core::section_store::MAX_SECTION_BYTES;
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
        assert!(STORE.ensure_size(MAX_SECTION_BYTES).is_ok());
        assert!(STORE.ensure_size(MAX_SECTION_BYTES + 1).is_err());
    }
}
