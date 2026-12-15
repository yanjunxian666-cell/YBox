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

/// Compensate a failed metadata write while the caller holds the connection lock.
pub fn with_password_change(id: &str, next: Option<&str>, persist: impl FnOnce() -> AppResult<()>) -> AppResult<()> {
    let previous = get_password(id)?;
    let apply = |value: Option<&str>| match value {
        Some(secret) => save_password(id, secret),
        None => delete_password(id),
    };
    apply(next)?;
    if let Err(error) = persist() {
        apply(previous.as_deref()).map_err(|_| crate::error::AppError::validation("Metadata update and credential recovery failed. Check saved credentials."))?;
        return Err(error);
    }
    Ok(())
}

pub fn credential_present(stored: &StoredConnection) -> bool {
    if stored.database_type == crate::models::DatabaseType::Sqlite {
        return false;
    }
    matches!(get_password(&stored.id), Ok(Some(_)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn credential_key_is_connection_scoped() {
        assert_eq!(credential_key("one"), "one");
        assert_ne!(credential_key("one"), credential_key("two"));
    }
}
