use crate::error::{AppError, AppResult};
use crate::models::*;
use rusqlite::{params, Connection, OptionalExtension, Row};
use std::path::Path;
use std::sync::Mutex;

pub struct Storage {
    connection: Mutex<Connection>,
}

impl Storage {
    pub fn open(path: impl AsRef<Path>) -> AppResult<Self> {
        let path = path.as_ref();
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let connection = Connection::open(path)?;
        connection.execute_batch(
            "PRAGMA journal_mode=WAL;
             PRAGMA foreign_keys=ON;
             CREATE TABLE IF NOT EXISTS connections (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                group_name TEXT,
                database_type TEXT NOT NULL,
                host TEXT,
                port INTEGER,
                database TEXT NOT NULL,
                username TEXT,
                ssl_mode TEXT,
                connect_timeout_secs INTEGER,
                readonly INTEGER NOT NULL DEFAULT 0,
                ssh_config TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS sql_history (
                id TEXT PRIMARY KEY,
                connection_id TEXT NOT NULL,
                connection_name TEXT,
                database TEXT NOT NULL,
                sql TEXT NOT NULL,
                status TEXT NOT NULL,
                duration_ms INTEGER NOT NULL,
                error TEXT,
                favorite INTEGER NOT NULL DEFAULT 0,
                executed_at TEXT NOT NULL
             );
             CREATE INDEX IF NOT EXISTS idx_history_time ON sql_history(executed_at DESC);
             CREATE TABLE IF NOT EXISTS recent_tables (
                connection_id TEXT NOT NULL,
                connection_name TEXT NOT NULL,
                database TEXT NOT NULL,
                schema_name TEXT,
                table_name TEXT NOT NULL,
                visited_at TEXT NOT NULL,
                PRIMARY KEY(connection_id, database, schema_name, table_name)
             );
             CREATE TABLE IF NOT EXISTS er_layouts (
                id TEXT PRIMARY KEY,
                connection_id TEXT NOT NULL,
                database TEXT NOT NULL,
                schema_name TEXT,
                name TEXT NOT NULL,
                positions_json TEXT NOT NULL,
                viewport_json TEXT,
                show_fields INTEGER NOT NULL DEFAULT 1,
                updated_at TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value_json TEXT NOT NULL,
                updated_at TEXT NOT NULL
             );",
        )?;
        // Existing databases created before the SSH tunnel column was added.
        let has_ssh_config = connection
            .prepare("PRAGMA table_info(connections)")?
            .query_map([], |row| row.get::<_, String>(1))?
            .filter_map(Result::ok)
            .any(|name| name == "ssh_config");
        if !has_ssh_config {
            connection.execute_batch("ALTER TABLE connections ADD COLUMN ssh_config TEXT")?;
        }
        // SQLite treats NULL keys as distinct. Keep the newest visit before normalizing old rows.
        connection.execute_batch("BEGIN IMMEDIATE;
            DELETE FROM recent_tables WHERE COALESCE(schema_name, '') = '' AND rowid IN (
                SELECT rowid FROM (
                    SELECT rowid, ROW_NUMBER() OVER (
                      PARTITION BY connection_id, database, table_name ORDER BY visited_at DESC, rowid DESC
                    ) AS ordinal FROM recent_tables WHERE COALESCE(schema_name, '') = ''
                ) WHERE ordinal > 1
            );
            UPDATE recent_tables SET schema_name='' WHERE schema_name IS NULL;
            COMMIT;")?;
        Ok(Self {
            connection: Mutex::new(connection),
        })
    }

    fn lock(&self) -> AppResult<std::sync::MutexGuard<'_, Connection>> {
        self.connection
            .lock()
            .map_err(|_| AppError::validation("Storage unavailable after an internal failure"))
    }

    fn map_connection(row: &Row<'_>) -> rusqlite::Result<StoredConnection> {
        let raw_type: String = row.get(3)?;
        let database_type = DatabaseType::from_str(&raw_type).ok_or_else(|| {
            rusqlite::Error::FromSqlConversionFailure(
                3,
                rusqlite::types::Type::Text,
                format!("Unknown database type: {raw_type}").into(),
            )
        })?;
        let ssh_json: Option<String> = row.get(13)?;
        let ssh = ssh_json
            .filter(|value| !value.trim().is_empty())
            .map(|value| serde_json::from_str(&value))
            .transpose()
            .map_err(|error| {
                rusqlite::Error::FromSqlConversionFailure(
                    13,
                    rusqlite::types::Type::Text,
                    Box::new(error),
                )
            })?;
        Ok(StoredConnection {
            id: row.get(0)?,
            name: row.get(1)?,
            group_name: row.get(2)?,
            database_type,
            host: row.get(4)?,
            port: row.get(5)?,
            database: row.get(6)?,
            username: row.get(7)?,
            ssl_mode: row.get(8)?,
            connect_timeout_secs: row.get(9)?,
            readonly: row.get::<_, i64>(10)? != 0,
            ssh,
            created_at: row.get(11)?,
            updated_at: row.get(12)?,
        })
    }

    pub fn list_connections(&self) -> AppResult<Vec<StoredConnection>> {
        let connection = self.lock()?;
        let mut statement = connection.prepare(
            "SELECT id,name,group_name,database_type,host,port,database,username,ssl_mode,connect_timeout_secs,readonly,created_at,updated_at,ssh_config FROM connections ORDER BY name COLLATE NOCASE",
        )?;
        let rows = statement.query_map([], Self::map_connection)?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    pub fn get_connection(&self, id: &str) -> AppResult<Option<StoredConnection>> {
        let connection = self.lock()?;
        let result = connection
            .query_row(
                "SELECT id,name,group_name,database_type,host,port,database,username,ssl_mode,connect_timeout_secs,readonly,created_at,updated_at,ssh_config FROM connections WHERE id=?1",
                [id],
                Self::map_connection,
            )
            .optional()?;
        Ok(result)
    }

    pub fn save_connection(&self, input: &ConnectionInput, id: &str, now: &str) -> AppResult<()> {
        let port = input.port.or_else(|| input.database_type.default_port());
        let ssh_config = input
            .ssh
            .as_ref()
            .filter(|ssh| !ssh.host.trim().is_empty())
            .map(|ssh| SshTunnelConfig {
                host: ssh.host.trim().to_string(),
                port: ssh.port,
                username: ssh.username.trim().to_string(),
                auth_method: if ssh.auth_method.is_empty() {
                    default_ssh_auth()
                } else {
                    ssh.auth_method.clone()
                },
                identity: ssh
                    .identity
                    .as_deref()
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(str::to_string),
                timeout_secs: input.connect_timeout_secs,
            });
        let ssh_json = ssh_config
            .as_ref()
            .map(serde_json::to_string)
            .transpose()?;
        let connection = self.lock()?;
        connection.execute(
            "INSERT INTO connections(id,name,group_name,database_type,host,port,database,username,ssl_mode,connect_timeout_secs,readonly,ssh_config,created_at,updated_at)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?13)
             ON CONFLICT(id) DO UPDATE SET name=excluded.name,group_name=excluded.group_name,database_type=excluded.database_type,host=excluded.host,port=excluded.port,database=excluded.database,username=excluded.username,ssl_mode=excluded.ssl_mode,connect_timeout_secs=excluded.connect_timeout_secs,readonly=excluded.readonly,ssh_config=excluded.ssh_config,updated_at=excluded.updated_at",
            params![
                id,
                input.name,
                input.group_name,
                input.database_type.as_str(),
                input.host,
                port,
                input.database,
                input.username,
                input.ssl_mode,
                input.connect_timeout_secs,
                input.readonly.unwrap_or(false) as i64,
                ssh_json,
                now,
            ],
        )?;
        Ok(())
    }

    pub fn delete_connection(&self, id: &str) -> AppResult<()> {
        let connection = self.lock()?;
        connection.execute("DELETE FROM connections WHERE id=?1", [id])?;
        Ok(())
    }

    pub fn add_sql_history(&self, entry: &SqlHistoryEntry) -> AppResult<()> {
        self.lock()?.execute(
            "INSERT OR REPLACE INTO sql_history(id,connection_id,connection_name,database,sql,status,duration_ms,error,favorite,executed_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
            params![entry.id, entry.connection_id, entry.connection_name, entry.database, entry.sql, entry.status, entry.duration_ms, entry.error, entry.favorite as i64, entry.executed_at],
        )?;
        Ok(())
    }

    pub fn list_sql_history(&self, limit: u64) -> AppResult<Vec<SqlHistoryEntry>> {
        let connection = self.lock()?;
        let mut statement = connection.prepare(
            "SELECT id,connection_id,connection_name,database,sql,status,duration_ms,error,favorite,executed_at FROM sql_history ORDER BY executed_at DESC LIMIT ?1",
        )?;
        let rows = statement.query_map([limit], |row| {
            Ok(SqlHistoryEntry {
                id: row.get(0)?,
                connection_id: row.get(1)?,
                connection_name: row.get(2)?,
                database: row.get(3)?,
                sql: row.get(4)?,
                status: row.get(5)?,
                duration_ms: row.get(6)?,
                error: row.get(7)?,
                favorite: row.get::<_, i64>(8)? != 0,
                executed_at: row.get(9)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    pub fn set_favorite(&self, id: &str, favorite: bool) -> AppResult<()> {
        self.lock()?.execute(
            "UPDATE sql_history SET favorite=?1 WHERE id=?2",
            params![favorite as i64, id],
        )?;
        Ok(())
    }

    pub fn delete_sql_history(&self, id: &str) -> AppResult<()> {
        self.lock()?
            .execute("DELETE FROM sql_history WHERE id=?1", [id])?;
        Ok(())
    }

    pub fn add_recent_table(&self, recent: &RecentTable) -> AppResult<()> {
        self.lock()?.execute(
            "INSERT INTO recent_tables(connection_id,connection_name,database,schema_name,table_name,visited_at) VALUES(?1,?2,?3,?4,?5,?6)
             ON CONFLICT(connection_id,database,schema_name,table_name) DO UPDATE SET connection_name=excluded.connection_name,visited_at=excluded.visited_at",
            params![recent.connection_id, recent.connection_name, recent.database, recent.schema.as_deref().unwrap_or_default(), recent.table, recent.visited_at],
        )?;
        Ok(())
    }

    pub fn list_recent_tables(&self, limit: u64) -> AppResult<Vec<RecentTable>> {
        let connection = self.lock()?;
        let mut statement = connection.prepare(
            "SELECT connection_id,connection_name,database,NULLIF(schema_name,''),table_name,visited_at FROM recent_tables ORDER BY visited_at DESC LIMIT ?1",
        )?;
        let rows = statement.query_map([limit], |row| {
            Ok(RecentTable {
                connection_id: row.get(0)?,
                connection_name: row.get(1)?,
                database: row.get(2)?,
                schema: row.get(3)?,
                table: row.get(4)?,
                visited_at: row.get(5)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    pub fn list_er_layouts(&self, connection_id: &str, database: &str) -> AppResult<Vec<ErLayout>> {
        let connection = self.lock()?;
        let mut statement = connection.prepare(
            "SELECT id,connection_id,database,schema_name,name,positions_json,viewport_json,show_fields,updated_at FROM er_layouts WHERE connection_id=?1 AND database=?2 ORDER BY updated_at DESC",
        )?;
        let rows = statement.query_map(params![connection_id, database], |row| {
            let positions_json: String = row.get(5)?;
            let viewport_json: Option<String> = row.get(6)?;
            Ok(ErLayout {
                id: row.get(0)?,
                connection_id: row.get(1)?,
                database: row.get(2)?,
                schema: row.get(3)?,
                name: row.get(4)?,
                positions: serde_json::from_str(&positions_json).map_err(|error| {
                    rusqlite::Error::FromSqlConversionFailure(
                        5,
                        rusqlite::types::Type::Text,
                        Box::new(error),
                    )
                })?,
                viewport: viewport_json
                    .map(|value| serde_json::from_str(&value))
                    .transpose()
                    .map_err(|error| {
                        rusqlite::Error::FromSqlConversionFailure(
                            6,
                            rusqlite::types::Type::Text,
                            Box::new(error),
                        )
                    })?,
                show_fields: row.get::<_, i64>(7)? != 0,
                updated_at: row.get(8)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    pub fn save_er_layout(&self, layout: &ErLayout) -> AppResult<()> {
        self.lock()?.execute(
            "INSERT INTO er_layouts(id,connection_id,database,schema_name,name,positions_json,viewport_json,show_fields,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)
             ON CONFLICT(id) DO UPDATE SET name=excluded.name,positions_json=excluded.positions_json,viewport_json=excluded.viewport_json,show_fields=excluded.show_fields,updated_at=excluded.updated_at",
            params![
                layout.id,
                layout.connection_id,
                layout.database,
                layout.schema,
                layout.name,
                serde_json::to_string(&layout.positions)?,
                layout.viewport.as_ref().map(serde_json::to_string).transpose()?,
                layout.show_fields as i64,
                layout.updated_at,
            ],
        )?;
        Ok(())
    }

    pub fn delete_er_layout(&self, id: &str) -> AppResult<()> {
        self.lock()?
            .execute("DELETE FROM er_layouts WHERE id=?1", [id])?;
        Ok(())
    }

    pub fn get_setting(&self, key: &str) -> AppResult<Option<serde_json::Value>> {
        let connection = self.lock()?;
        let value: Option<String> = connection
            .query_row(
                "SELECT value_json FROM settings WHERE key=?1",
                [key],
                |row| row.get(0),
            )
            .optional()?;
        value
            .map(|value| serde_json::from_str(&value).map_err(Into::into))
            .transpose()
    }

    pub fn set_setting(&self, key: &str, value: &serde_json::Value) -> AppResult<()> {
        let now = chrono::Utc::now().to_rfc3339();
        self.lock()?.execute(
            "INSERT INTO settings(key,value_json,updated_at) VALUES(?1,?2,?3) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at",
            params![key, serde_json::to_string(value)?, now],
        )?;
        Ok(())
    }

    pub fn get_workspace(&self) -> AppResult<WorkspaceSnapshot> {
        Ok(self
            .get_setting("workspace")?
            .and_then(|value| serde_json::from_value(value).ok())
            .unwrap_or_default())
    }

    pub fn save_workspace(&self, workspace: &WorkspaceSnapshot) -> AppResult<()> {
        self.set_setting("workspace", &serde_json::to_value(workspace)?)
    }
}

impl std::fmt::Debug for Storage {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("Storage").finish_non_exhaustive()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn poisoned_storage_returns_an_error() {
        let storage = Storage::open(":memory:").unwrap();
        let _ = std::panic::catch_unwind(|| {
            let _guard = storage.connection.lock().unwrap();
            panic!("simulated storage failure");
        });
        assert!(storage.list_connections().is_err());
    }

    #[test]
    fn deduplicates_visits_without_schema() {
        let storage = Storage::open(":memory:").unwrap();
        for schema in [None, Some(String::new()), None] {
            storage
                .add_recent_table(&RecentTable {
                    connection_id: "c".into(),
                    database: "main".into(),
                    table: "items".into(),
                    connection_name: "conn".into(),
                    schema,
                    visited_at: "now".into(),
                })
                .unwrap();
        }
        assert_eq!(storage.list_recent_tables(10).unwrap().len(), 1);
    }

    #[test]
    fn persists_workspace_and_history() {
        let directory = tempfile::tempdir().unwrap();
        let storage = Storage::open(directory.path().join("ybox.db")).unwrap();
        let workspace = WorkspaceSnapshot {
            active_connection_id: Some("one".into()),
            ..Default::default()
        };
        storage.save_workspace(&workspace).unwrap();
        assert_eq!(
            storage
                .get_workspace()
                .unwrap()
                .active_connection_id
                .as_deref(),
            Some("one")
        );
        storage
            .add_sql_history(&SqlHistoryEntry {
                id: "history-one".into(),
                connection_id: "one".into(),
                connection_name: None,
                database: "main".into(),
                sql: "SELECT 1".into(),
                status: "success".into(),
                duration_ms: 1,
                error: None,
                favorite: true,
                executed_at: chrono::Utc::now().to_rfc3339(),
            })
            .unwrap();
        storage.set_favorite("history-one", false).unwrap();
        assert!(!storage.list_sql_history(10).unwrap()[0].favorite);
    }
}
