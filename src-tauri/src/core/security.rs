use crate::error::AppResult;
use crate::models::StoredConnection;
use keyring::Entry;

const SERVICE: &str = "com.ybox.desktop";

pub fn credential_key(connection_id: &str) -> String {
    connection_id.to_string()
}

pub fn save_password(connection_id: &str, password: &str) -> AppResult<()> {
    Entry::new(SERVICE, &credential_key(connection_id))?.set_password(password)?;
    Ok(())
}

pub fn get_password(connection_id: &str) -> AppResult<Option<String>> {
    match Entry::new(SERVICE, &credential_key(connection_id))?.get_password() {
        Ok(password) => Ok(Some(password)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(error.into()),
    }
}

pub fn delete_password(connection_id: &str) -> AppResult<()> {
    match Entry::new(SERVICE, &credential_key(connection_id))?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(error.into()),
    }
}

fn ssh_credential_key(connection_id: &str) -> String {
    format!("{connection_id}:ssh")
}

pub fn save_ssh_password(connection_id: &str, password: &str) -> AppResult<()> {
    Entry::new(SERVICE, &ssh_credential_key(connection_id))?
        .set_password(password)?;
    Ok(())
}

pub fn get_ssh_password(connection_id: &str) -> AppResult<Option<String>> {
    match Entry::new(SERVICE, &ssh_credential_key(connection_id))?.get_password() {
        Ok(password) => Ok(Some(password)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(error.into()),
    }
}

pub fn delete_ssh_password(connection_id: &str) -> AppResult<()> {
    match Entry::new(SERVICE, &ssh_credential_key(connection_id))?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(error.into()),
    }
}

pub fn ssh_credential_present(stored: &StoredConnection) -> bool {
    if stored.ssh.is_none() {
        return false;
    }
    matches!(get_ssh_password(&stored.id), Ok(Some(_)))
}

pub fn with_ssh_password_change(
    id: &str,
    next: Option<&str>,
    persist: impl FnOnce() -> AppResult<()>,
) -> AppResult<()> {
    let previous = get_ssh_password(id)?;
    let apply = |value: Option<&str>| match value {
        Some(secret) => save_ssh_password(id, secret),
        None => delete_ssh_password(id),
    };
    persist_with_rollback(previous.as_deref(), next, apply, persist)
}

/// Compensate a failed metadata write while the caller holds the connection lock.
pub fn with_password_change(
    id: &str,
    next: Option<&str>,
    persist: impl FnOnce() -> AppResult<()>,
) -> AppResult<()> {
    let previous = get_password(id)?;
    let apply = |value: Option<&str>| match value {
        Some(secret) => save_password(id, secret),
        None => delete_password(id),
    };
    persist_with_rollback(previous.as_deref(), next, apply, persist)
}

fn persist_with_rollback(
    previous: Option<&str>,
    next: Option<&str>,
    mut apply: impl FnMut(Option<&str>) -> AppResult<()>,
    persist: impl FnOnce() -> AppResult<()>,
) -> AppResult<()> {
    apply(next)?;
    if let Err(error) = persist() {
        apply(previous).map_err(|_| {
            crate::error::AppError::validation(
                "Metadata update and credential recovery failed. Check saved credentials.",
            )
        })?;
        return Err(error);
    }
    Ok(())
}

pub fn credential_present(stored: &StoredConnection) -> bool {
    if stored.database_type == crate::models::DatabaseType::Sqlite {
        return false;
    }
    if stored.database_type == crate::models::DatabaseType::Mongodb
        && stored
            .username
            .as_deref()
            .is_none_or(|user| user.trim().is_empty())
    {
        return false;
    }
    matches!(get_password(&stored.id), Ok(Some(_)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rolls_back_credentials_if_metadata_fails() {
        for next in [Some("new"), None] {
            let mut saved = Some("old".to_owned());
            let result = persist_with_rollback(
                Some("old"),
                next,
                |value| {
                    saved = value.map(str::to_owned);
                    Ok(())
                },
                || Err(crate::error::AppError::validation("write failed")),
            );
            assert!(result.is_err());
            assert_eq!(saved.as_deref(), Some("old"));
        }
    }

    #[test]
    fn credential_key_is_connection_scoped() {
        assert_eq!(credential_key("one"), "one");
        assert_ne!(credential_key("one"), credential_key("two"));
    }
}
