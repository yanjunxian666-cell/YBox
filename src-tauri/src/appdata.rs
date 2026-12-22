use serde_json::Value;
use tauri::State;

use crate::core::section_store::SectionStore;
use crate::error::AppResult;
use crate::storage::Storage;

const SECTIONS: &[&str] = &[
    "servers",
    "monitors",
    "speed_reports",
    "network_checks",
    "sql_drafts",
    "recent_probes",
    "last_probes",
    "agent_mode",
];

const STORE: SectionStore = SectionStore::new(
    "app",
    SECTIONS,
    "未知的应用数据类型",
    "应用数据超过 16 MiB 存储上限",
);

pub(crate) fn read_app_data(storage: &Storage) -> AppResult<Value> {
    STORE.read(storage)
}

pub(crate) fn write_app_section(storage: &Storage, section: &str, data: &Value) -> AppResult<()> {
    STORE.write(storage, section, data)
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
    use crate::core::section_store::MAX_SECTION_BYTES;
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
        assert!(STORE.ensure_size(MAX_SECTION_BYTES).is_ok());
        assert!(STORE.ensure_size(MAX_SECTION_BYTES + 1).is_err());
    }
}
