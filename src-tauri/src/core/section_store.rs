use serde_json::{Map, Value};

use crate::error::{AppError, AppResult};
use crate::storage::Storage;

pub(crate) const MAX_SECTION_BYTES: usize = 16 * 1024 * 1024;

/// 带分区白名单和大小上限的 JSON 分区存储。
/// 调用方提供键前缀、允许的分区列表和错误文案。
pub(crate) struct SectionStore {
    prefix: &'static str,
    sections: &'static [&'static str],
    unknown_section_message: &'static str,
    oversized_message: &'static str,
}

impl SectionStore {
    pub(crate) const fn new(
        prefix: &'static str,
        sections: &'static [&'static str],
        unknown_section_message: &'static str,
        oversized_message: &'static str,
    ) -> Self {
        Self {
            prefix,
            sections,
            unknown_section_message,
            oversized_message,
        }
    }

    fn section_key(&self, section: &str) -> AppResult<String> {
        if !self.sections.contains(&section) {
            return Err(AppError::validation(self.unknown_section_message));
        }
        Ok(format!("{}.{section}", self.prefix))
    }

    pub(crate) fn read(&self, storage: &Storage) -> AppResult<Value> {
        let mut map = Map::new();
        for section in self.sections {
            // Skip a corrupted section instead of blocking hydration of the remaining data.
            match storage.get_setting(&format!("{}.{section}", self.prefix)) {
                Ok(Some(value)) => {
                    map.insert((*section).to_owned(), value);
                }
                Ok(None) => {}
                Err(_) => {}
            }
        }
        Ok(Value::Object(map))
    }

    pub(crate) fn ensure_size(&self, size: usize) -> AppResult<()> {
        if size > MAX_SECTION_BYTES {
            return Err(AppError::validation(self.oversized_message));
        }
        Ok(())
    }

    pub(crate) fn write(&self, storage: &Storage, section: &str, data: &Value) -> AppResult<()> {
        let key = self.section_key(section)?;
        let encoded = serde_json::to_string(data)?;
        self.ensure_size(encoded.len())?;
        storage.set_setting(&key, data)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const SPEC: SectionStore = SectionStore::new(
        "example",
        &["first", "second"],
        "未知数据类型",
        "数据超过 16 MiB 存储上限",
    );

    #[test]
    fn stores_reads_and_skips_corrupted_sections() {
        let storage = Storage::open(":memory:").unwrap();
        SPEC.write(&storage, "first", &json!([1, 2])).unwrap();
        storage
            .set_setting("example.second", &json!("not-a-list"))
            .unwrap();
        let data = SPEC.read(&storage).unwrap();
        assert_eq!(data["first"], json!([1, 2]));
        assert_eq!(data["second"], json!("not-a-list"));
    }

    #[test]
    fn rejects_unknown_sections_and_oversized_payloads() {
        let storage = Storage::open(":memory:").unwrap();
        assert!(SPEC.write(&storage, "../other", &json!([])).is_err());
        assert!(SPEC.ensure_size(MAX_SECTION_BYTES).is_ok());
        assert!(SPEC.ensure_size(MAX_SECTION_BYTES + 1).is_err());
    }
}
