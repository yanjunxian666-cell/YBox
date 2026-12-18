use base64::{engine::general_purpose::STANDARD, Engine};
use chrono::{DateTime, NaiveDate, NaiveDateTime, NaiveTime, Utc};
use serde_json::{Number, Value};
use sqlx::postgres::{types::PgInterval, PgRow};
use sqlx::{Row, TypeInfo, ValueRef};

use super::integer_value;
use crate::error::{AppError, AppResult};

pub(super) fn decode(row: &PgRow, index: usize) -> AppResult<Value> {
    let raw = row.try_get_raw(index)?;
    if raw.is_null() {
        return Ok(Value::Null);
    }
    let name = raw.type_info().name().to_string();
    Ok(match name.as_str() {
        "BOOL" => Value::Bool(row.try_get::<bool, _>(index)?),
        "INT2" => integer_value(i128::from(row.try_get::<i16, _>(index)?)),
        "INT4" => integer_value(i128::from(row.try_get::<i32, _>(index)?)),
        "INT8" => integer_value(i128::from(row.try_get::<i64, _>(index)?)),
        "OID" => integer_value(i128::from(
            row.try_get::<sqlx::postgres::types::Oid, _>(index)?.0,
        )),
        "FLOAT4" => {
            let value = row.try_get::<f32, _>(index)?;
            Number::from_f64(f64::from(value))
                .map_or_else(|| Value::String(value.to_string()), Value::Number)
        }
        "FLOAT8" => {
            let value = row.try_get::<f64, _>(index)?;
            Number::from_f64(value).map_or_else(|| Value::String(value.to_string()), Value::Number)
        }
        "NUMERIC" => Value::String(decode_numeric(
            raw.as_bytes()
                .map_err(|error| AppError::Message(error.to_string()))?,
        )?),
        "TEXT" | "VARCHAR" | "BPCHAR" | "CHAR" | "NAME" | "UNKNOWN" | "CITEXT" => {
            Value::String(row.try_get::<String, _>(index)?)
        }
        "UUID" => Value::String(row.try_get::<uuid::Uuid, _>(index)?.to_string()),
        "DATE" => Value::String(row.try_get::<NaiveDate, _>(index)?.to_string()),
        "TIME" => Value::String(row.try_get::<NaiveTime, _>(index)?.to_string()),
        "TIMESTAMP" => Value::String(
            row.try_get::<NaiveDateTime, _>(index)?
                .format("%Y-%m-%d %H:%M:%S%.f")
                .to_string(),
        ),
        "TIMESTAMPTZ" => Value::String(row.try_get::<DateTime<Utc>, _>(index)?.to_rfc3339()),
        "JSON" | "JSONB" => row.try_get::<Value, _>(index)?,
        "BYTEA" => Value::String(STANDARD.encode(row.try_get::<Vec<u8>, _>(index)?)),
        "INTERVAL" => {
            let value = row.try_get::<PgInterval, _>(index)?;
            Value::String(format!(
                "{} mons {} days {} usecs",
                value.months, value.days, value.microseconds
            ))
        }
        _ if name.ends_with("[]") => decode_array(row, index, &name)?,
        _ => {
            // 自定义 enum/domain 等类型的二进制格式通常是文本标签，尽力按文本返回。
            match row.try_get_unchecked::<String, _>(index) {
                Ok(value) => Value::String(value),
                Err(_) => {
                    return Err(AppError::Message(format!(
                        "Unsupported PostgreSQL column type: {name}"
                    )))
                }
            }
        }
    })
}

fn decode_array(row: &PgRow, index: usize, name: &str) -> AppResult<Value> {
    let element = name.trim_end_matches("[]");
    let values: Vec<Value> = match element {
        "TEXT" | "VARCHAR" | "CHAR" | "BPCHAR" | "NAME" => row
            .try_get::<Vec<Option<String>>, _>(index)?
            .into_iter()
            .map(|value| value.map_or(Value::Null, Value::String))
            .collect(),
        "INT2" => row
            .try_get::<Vec<Option<i16>>, _>(index)?
            .into_iter()
            .map(|value| value.map_or(Value::Null, |value| integer_value(i128::from(value))))
            .collect(),
        "INT4" => row
            .try_get::<Vec<Option<i32>>, _>(index)?
            .into_iter()
            .map(|value| value.map_or(Value::Null, |value| integer_value(i128::from(value))))
            .collect(),
        "INT8" => row
            .try_get::<Vec<Option<i64>>, _>(index)?
            .into_iter()
            .map(|value| value.map_or(Value::Null, |value| integer_value(i128::from(value))))
            .collect(),
        "BOOL" => row
            .try_get::<Vec<Option<bool>>, _>(index)?
            .into_iter()
            .map(|value| value.map_or(Value::Null, Value::Bool))
            .collect(),
        "FLOAT4" => row
            .try_get::<Vec<Option<f32>>, _>(index)?
            .into_iter()
            .map(|value| {
                value.map_or(Value::Null, |value| {
                    Number::from_f64(f64::from(value))
                        .map_or_else(|| Value::String(value.to_string()), Value::Number)
                })
            })
            .collect(),
        "FLOAT8" => row
            .try_get::<Vec<Option<f64>>, _>(index)?
            .into_iter()
            .map(|value| {
                value.map_or(Value::Null, |value| {
                    Number::from_f64(value)
                        .map_or_else(|| Value::String(value.to_string()), Value::Number)
                })
            })
            .collect(),
        "UUID" => row
            .try_get::<Vec<Option<uuid::Uuid>>, _>(index)?
            .into_iter()
            .map(|value| value.map_or(Value::Null, |value| Value::String(value.to_string())))
            .collect(),
        "JSON" | "JSONB" => row
            .try_get::<Vec<Option<Value>>, _>(index)?
            .into_iter()
            .map(|value| value.unwrap_or(Value::Null))
            .collect(),
        _ => {
            return Err(AppError::Message(format!(
                "Unsupported PostgreSQL array type: {name}"
            )))
        }
    };
    Ok(Value::Array(values))
}

fn decode_numeric(bytes: &[u8]) -> AppResult<String> {
    if bytes.len() < 8 {
        return Err(AppError::Message("Invalid PostgreSQL NUMERIC value".into()));
    }
    let ndigits = usize::from(u16::from_be_bytes([bytes[0], bytes[1]]));
    let weight = i32::from(i16::from_be_bytes([bytes[2], bytes[3]]));
    let sign = u16::from_be_bytes([bytes[4], bytes[5]]);
    let dscale = usize::from(u16::from_be_bytes([bytes[6], bytes[7]]));
    if bytes.len() < 8 + ndigits * 2 {
        return Err(AppError::Message("Invalid PostgreSQL NUMERIC value".into()));
    }
    match sign {
        0xC000 => return Ok("NaN".into()),
        0xD000 => return Ok("Infinity".into()),
        0xF000 => return Ok("-Infinity".into()),
        0x0000 | 0x4000 => {}
        _ => return Err(AppError::Message("Invalid PostgreSQL NUMERIC sign".into())),
    }
    let digits: Vec<u16> = (0..ndigits)
        .map(|index| {
            let offset = 8 + index * 2;
            u16::from_be_bytes([bytes[offset], bytes[offset + 1]])
        })
        .collect();
    let mut integer = String::new();
    if weight >= 0 {
        for index in 0..=weight {
            let digit = digits.get(index as usize).copied().unwrap_or(0);
            if index == 0 {
                integer.push_str(&digit.to_string());
            } else {
                integer.push_str(&format!("{digit:04}"));
            }
        }
    } else {
        integer.push('0');
    }
    let mut fraction = String::new();
    if dscale > 0 {
        let mut group = weight + 1;
        while fraction.len() < dscale {
            let digit = if group >= 0 {
                digits.get(group as usize).copied().unwrap_or(0)
            } else {
                0
            };
            fraction.push_str(&format!("{digit:04}"));
            group += 1;
        }
        fraction.truncate(dscale);
    }
    let negative = sign == 0x4000
        && (integer.chars().any(|character| character != '0')
            || fraction.chars().any(|character| character != '0'));
    let mut result = if negative {
        format!("-{integer}")
    } else {
        integer
    };
    if dscale > 0 {
        result.push('.');
        result.push_str(&fraction);
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn numeric_bytes(weight: i16, sign: u16, dscale: u16, digits: &[u16]) -> Vec<u8> {
        let mut bytes = Vec::new();
        bytes.extend_from_slice(&(digits.len() as u16).to_be_bytes());
        bytes.extend_from_slice(&weight.to_be_bytes());
        bytes.extend_from_slice(&sign.to_be_bytes());
        bytes.extend_from_slice(&dscale.to_be_bytes());
        for digit in digits {
            bytes.extend_from_slice(&digit.to_be_bytes());
        }
        bytes
    }

    #[test]
    fn decodes_postgres_numeric_binary_values() {
        assert_eq!(
            decode_numeric(&numeric_bytes(1, 0x0000, 4, &[1, 2345, 6789])).unwrap(),
            "12345.6789"
        );
        assert_eq!(
            decode_numeric(&numeric_bytes(-1, 0x4000, 1, &[5000])).unwrap(),
            "-0.5"
        );
        assert_eq!(
            decode_numeric(&numeric_bytes(0, 0x0000, 2, &[])).unwrap(),
            "0.00"
        );
        assert_eq!(
            decode_numeric(&numeric_bytes(0, 0xC000, 0, &[])).unwrap(),
            "NaN"
        );
        assert!(decode_numeric(&[0, 0]).is_err());
    }
}
