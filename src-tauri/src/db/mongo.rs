use super::encode_component;
use crate::error::{AppError, AppResult};
use crate::models::*;
use base64::Engine as _;
use futures_util::TryStreamExt;
use mongodb::bson::{doc, oid::ObjectId, Binary, Bson, Decimal128, Document, Regex};
use mongodb::options::FindOptions;
use mongodb::Client;
use serde_json::{Map, Value};
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub struct MongoPool {
    client: Client,
    database: String,
    fields: Arc<Mutex<HashMap<String, TableMetadata>>>,
}

impl Clone for MongoPool {
    fn clone(&self) -> Self {
        Self {
            client: self.client.clone(),
            database: self.database.clone(),
            fields: self.fields.clone(),
        }
    }
}

fn mongo_error(error: impl std::fmt::Display) -> AppError {
    AppError::validation(format!("MongoDB: {error}"))
}

fn mongo_uri(stored: &StoredConnection, password: Option<&str>, timeout_secs: u64) -> String {
    let host = stored
        .host
        .as_deref()
        .unwrap_or("127.0.0.1")
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']');
    let host = if host.contains(':') {
        format!("[{host}]")
    } else {
        host.to_string()
    };
    let port = stored.port.unwrap_or(27017);
    let username = stored.username.as_deref().unwrap_or("").trim();
    let database = stored.database.trim();
    let credentials = if username.is_empty() {
        String::new()
    } else {
        format!(
            "{}:{}@",
            encode_component(username),
            encode_component(password.unwrap_or(""))
        )
    };
    let path = if database.is_empty() {
        String::new()
    } else {
        format!("/{}", encode_component(database))
    };
    let timeout_ms = timeout_secs.clamp(1, 120) * 1000;
    let mut params = vec![
        format!("serverSelectionTimeoutMS={timeout_ms}"),
        format!("connectTimeoutMS={timeout_ms}"),
        "appName=YBox".to_string(),
    ];
    if !username.is_empty() && database.is_empty() {
        params.push("authSource=admin".to_string());
    }
    match stored.ssl_mode.as_deref().unwrap_or("prefer") {
        "disable" | "disabled" => params.push("tls=false".to_string()),
        "prefer" | "preferred" => {}
        "require" | "required" => {
            params.push("tls=true".to_string());
            params.push("tlsAllowInvalidCertificates=true".to_string());
        }
        "verify-ca" | "verify_ca" | "verify-full" | "verify_identity" | "verify-identity" => {
            params.push("tls=true".to_string());
        }
        other => params.push(format!("tls={}", matches!(other, "require"))),
    }
    format!("mongodb://{credentials}{host}:{port}{path}?{}", params.join("&"))
}

pub async fn connect(
    stored: &StoredConnection,
    password: Option<&str>,
    timeout_secs: u64,
) -> AppResult<MongoPool> {
    if stored
        .host
        .as_deref()
        .is_none_or(|host| host.trim().is_empty())
    {
        return Err(AppError::validation("MongoDB host is required"));
    }
    let uri = mongo_uri(stored, password, timeout_secs);
    let timeout = Duration::from_secs(timeout_secs.clamp(1, 120));
    let client = tokio::time::timeout(timeout, Client::with_uri_str(&uri))
        .await
        .map_err(|_| AppError::validation("连接 MongoDB 超时"))?
        .map_err(mongo_error)?;
    tokio::time::timeout(
        timeout,
        client
            .database("admin")
            .run_command(doc! { "ping": 1 }, None),
    )
    .await
    .map_err(|_| AppError::validation("连接 MongoDB 超时"))?
    .map_err(mongo_error)?;
    Ok(MongoPool {
        client,
        database: stored.database.trim().to_string(),
        fields: Arc::new(Mutex::new(HashMap::new())),
    })
}

fn database_name<'a>(pool: &'a MongoPool, requested: &'a str) -> AppResult<&'a str> {
    let name = if requested.trim().is_empty() {
        pool.database.as_str()
    } else {
        requested.trim()
    };
    if name.is_empty() {
        Err(AppError::validation("请选择 MongoDB 数据库"))
    } else {
        Ok(name)
    }
}

fn bson_to_json(value: Bson) -> Value {
    match value {
        Bson::Double(value) => serde_json::Number::from_f64(value)
            .map(Value::Number)
            .unwrap_or(Value::Null),
        Bson::String(value) => Value::String(value),
        Bson::Document(document) => Value::Object(
            document
                .into_iter()
                .map(|(key, value)| (key, bson_to_json(value)))
                .collect(),
        ),
        Bson::Array(values) => Value::Array(values.into_iter().map(bson_to_json).collect()),
        Bson::Binary(binary) => Value::String(
            base64::engine::general_purpose::STANDARD.encode(binary.bytes.as_slice()),
        ),
        Bson::ObjectId(id) => Value::String(id.to_hex()),
        Bson::Boolean(value) => Value::Bool(value),
        Bson::DateTime(value) => {
            let millis = value.timestamp_millis();
            chrono::DateTime::from_timestamp_millis(millis)
                .map(|value| Value::String(value.to_rfc3339()))
                .unwrap_or_else(|| Value::Number(millis.into()))
        }
        Bson::Int32(value) => Value::Number(value.into()),
        Bson::Int64(value) => Value::Number(value.into()),
        Bson::Timestamp(value) => Value::String(value.to_string()),
        Bson::Decimal128(value) => Value::String(value.to_string()),
        Bson::RegularExpression(value) => Value::String(format!("/{}/{}", value.pattern, value.options)),
        Bson::JavaScriptCode(value) => Value::String(value),
        Bson::JavaScriptCodeWithScope(value) => Value::String(value.to_string()),
        Bson::Symbol(value) => Value::String(value),
        Bson::DbPointer(_) => Value::String("[DBPointer]".into()),
        Bson::Undefined | Bson::Null | Bson::MinKey | Bson::MaxKey => Value::Null,
    }
}

fn document_to_map(document: Document) -> Map<String, Value> {
    match bson_to_json(Bson::Document(document)) {
        Value::Object(map) => map,
        _ => Map::new(),
    }
}

fn bson_type_name(value: &Bson) -> &'static str {
    match value {
        Bson::Double(_) => "Double",
        Bson::String(_) => "String",
        Bson::Document(_) => "Object",
        Bson::Array(_) => "Array",
        Bson::Binary(_) => "Binary",
        Bson::Undefined | Bson::Null => "Null",
        Bson::ObjectId(_) => "ObjectId",
        Bson::Boolean(_) => "Boolean",
        Bson::DateTime(_) => "Date",
        Bson::RegularExpression(_) => "Regex",
        Bson::JavaScriptCode(_) | Bson::JavaScriptCodeWithScope(_) | Bson::Symbol(_) => "String",
        Bson::Int32(_) => "Int32",
        Bson::Timestamp(_) => "Timestamp",
        Bson::Int64(_) => "Int64",
        Bson::Decimal128(_) => "Decimal128",
        Bson::MinKey | Bson::MaxKey | Bson::DbPointer(_) => "Mixed",
    }
}

fn parse_boolean(raw: &str) -> Option<bool> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "true" | "1" | "yes" => Some(true),
        "false" | "0" | "no" => Some(false),
        _ => None,
    }
}

fn bson_for_value(raw: &str, data_type: &str) -> Bson {
    match data_type {
        "ObjectId" => ObjectId::parse_str(raw)
            .map(Bson::ObjectId)
            .unwrap_or_else(|_| Bson::String(raw.to_string())),
        "Int32" => raw
            .trim()
            .parse::<i32>()
            .map(Bson::Int32)
            .unwrap_or_else(|_| Bson::String(raw.to_string())),
        "Int64" => raw
            .trim()
            .parse::<i64>()
            .map(Bson::Int64)
            .unwrap_or_else(|_| Bson::String(raw.to_string())),
        "Double" => raw
            .trim()
            .parse::<f64>()
            .map(Bson::Double)
            .unwrap_or_else(|_| Bson::String(raw.to_string())),
        "Decimal128" => raw
            .trim()
            .parse::<Decimal128>()
            .map(Bson::Decimal128)
            .unwrap_or_else(|_| Bson::String(raw.to_string())),
        "Boolean" => parse_boolean(raw)
            .map(Bson::Boolean)
            .unwrap_or_else(|| Bson::String(raw.to_string())),
        "Date" => chrono::DateTime::parse_from_rfc3339(raw.trim())
            .map(|value| Bson::DateTime(mongodb::bson::DateTime::from_millis(value.timestamp_millis())))
            .unwrap_or_else(|_| Bson::String(raw.to_string())),
        "Binary" => base64::engine::general_purpose::STANDARD
            .decode(raw.trim())
            .map(|bytes| Bson::Binary(Binary { subtype: mongodb::bson::spec::BinarySubtype::Generic, bytes }))
            .unwrap_or_else(|_| Bson::String(raw.to_string())),
        "Object" | "Array" | "Mixed" => serde_json::from_str::<Value>(raw)
            .ok()
            .and_then(|value| mongodb::bson::to_bson(&value).ok())
            .unwrap_or_else(|| Bson::String(raw.to_string())),
        "Null" => Bson::Null,
        _ => Bson::String(raw.to_string()),
    }
}

fn column_type<'a>(columns: &'a [ColumnInfo], name: &str) -> &'a str {
    columns
        .iter()
        .find(|column| column.name == name)
        .map(|column| column.data_type.as_str())
        .unwrap_or("String")
}

fn regex_contains(term: &str) -> Bson {
    let mut escaped = String::with_capacity(term.len());
    for character in term.chars() {
        if "\\.^$|?*+()[]{}".contains(character) {
            escaped.push('\\');
        }
        escaped.push(character);
    }
    Bson::RegularExpression(Regex {
        pattern: escaped,
        options: "i".into(),
    })
}

fn build_filter(request: &TableDataRequest, columns: &[ColumnInfo]) -> Document {
    let mut clauses: Vec<Document> = Vec::new();
    for filter in &request.filters {
        let data_type = column_type(columns, &filter.column);
        let raw = filter.value.as_deref().unwrap_or_default();
        let value = bson_for_value(raw, data_type);
        let mut condition = Document::new();
        match filter.operator {
            FilterOperator::Eq => {
                condition.insert(filter.column.clone(), value);
            }
            FilterOperator::Neq => {
                let mut operator = Document::new();
                operator.insert("$ne", value);
                condition.insert(filter.column.clone(), Bson::Document(operator));
            }
            FilterOperator::Gt | FilterOperator::Gte | FilterOperator::Lt | FilterOperator::Lte => {
                let operator_name = match filter.operator {
                    FilterOperator::Gt => "$gt",
                    FilterOperator::Gte => "$gte",
                    FilterOperator::Lt => "$lt",
                    _ => "$lte",
                };
                let mut operator = Document::new();
                operator.insert(operator_name, value);
                condition.insert(filter.column.clone(), Bson::Document(operator));
            }
            FilterOperator::Contains => {
                condition.insert(filter.column.clone(), regex_contains(raw));
            }
            FilterOperator::IsNull => {
                condition.insert(filter.column.clone(), Bson::Null);
            }
            FilterOperator::NotNull => {
                let mut operator = Document::new();
                operator.insert("$ne", Bson::Null);
                condition.insert(filter.column.clone(), Bson::Document(operator));
            }
        }
        clauses.push(condition);
    }
    if let Some(search) = request.search.as_deref().filter(|value| !value.is_empty()) {
        let mut options = Vec::new();
        for column in columns {
            if matches!(column.data_type.as_str(), "Object" | "Array" | "Binary") {
                continue;
            }
            let mut condition = Document::new();
            condition.insert(column.name.clone(), regex_contains(search));
            options.push(Bson::Document(condition));
        }
        if !options.is_empty() {
            let mut or = Document::new();
            or.insert("$or", Bson::Array(options));
            clauses.push(or);
        }
    }
    if clauses.is_empty() {
        Document::new()
    } else if clauses.len() == 1 {
        clauses.remove(0)
    } else {
        let mut and = Document::new();
        and.insert(
            "$and",
            Bson::Array(clauses.into_iter().map(Bson::Document).collect()),
        );
        and
    }
}

pub async fn version(pool: &MongoPool) -> AppResult<String> {
    let info = pool
        .client
        .database("admin")
        .run_command(doc! { "buildInfo": 1 }, None)
        .await
        .map_err(mongo_error)?;
    Ok(info
        .get("version")
        .and_then(|value| value.as_str())
        .unwrap_or("Unknown")
        .to_string())
}

pub async fn list_databases(pool: &MongoPool) -> AppResult<Vec<DatabaseInfo>> {
    let mut names = pool
        .client
        .list_database_names(None, None)
        .await
        .map_err(mongo_error)?;
    names.sort();
    Ok(names
        .into_iter()
        .map(|name| DatabaseInfo {
            name,
            size_bytes: None,
        })
        .collect())
}

pub async fn list_schemas() -> AppResult<Vec<SchemaInfo>> {
    Ok(Vec::new())
}

pub async fn list_tables(pool: &MongoPool, database: &str) -> AppResult<Vec<TableSummary>> {
    let database = database_name(pool, database)?;
    let mut names = pool
        .client
        .database(&database)
        .list_collection_names(None)
        .await
        .map_err(mongo_error)?;
    names.sort();
    Ok(names
        .into_iter()
        .filter(|name| !name.starts_with("system."))
        .map(|name| TableSummary {
            name,
            schema: None,
            kind: "COLLECTION".into(),
            comment: None,
            estimated_rows: None,
            size_bytes: None,
        })
        .collect())
}

pub async fn get_table_metadata(
    pool: &MongoPool,
    database: &str,
    table: &str,
) -> AppResult<TableMetadata> {
    let database = database_name(pool, database)?.to_string();
    let cache_key = format!("{database}\u{1}{table}");
    if let Ok(cache) = pool.fields.lock() {
        if let Some(metadata) = cache.get(&cache_key) {
            return Ok(metadata.clone());
        }
    }
    let collection = pool
        .client
        .database(&database)
        .collection::<Document>(table);
    let options = FindOptions::builder().limit(50).build();
    let mut cursor = collection
        .find(doc! {}, options)
        .await
        .map_err(mongo_error)?;
    let mut order: Vec<String> = Vec::new();
    let mut types: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut sample: Option<Document> = None;
    while let Some(document) = cursor.try_next().await.map_err(mongo_error)? {
        if sample.is_none() {
            sample = Some(document.clone());
        }
        for (key, value) in &document {
            if !types.contains_key(key) {
                order.push(key.clone());
                types.insert(key.clone(), Vec::new());
            }
            let type_name = bson_type_name(value);
            if type_name != "Null" {
                let entry = types.get_mut(key).expect("field was inserted above");
                if !entry.iter().any(|existing| existing == type_name) {
                    entry.push(type_name.to_string());
                }
            }
        }
    }
    if order.is_empty() {
        order.push("_id".into());
        types.insert("_id".into(), vec!["ObjectId".into()]);
    }
    order.sort_by_key(|name| if name == "_id" { 0 } else { 1 });
    let columns = order
        .into_iter()
        .map(|name| {
            let field_types = types.get(&name).cloned().unwrap_or_default();
            let data_type = match field_types.len() {
                0 => "Null".to_string(),
                1 => field_types[0].clone(),
                _ => "Mixed".to_string(),
            };
            ColumnInfo {
                name: name.clone(),
                data_type,
                postgres_bind_type: None,
                postgres_generated_expression: None,
                length: None,
                precision: None,
                scale: None,
                nullable: name != "_id",
                primary_key: name == "_id",
                auto_increment: false,
                default_value: None,
                comment: None,
            }
        })
        .collect::<Vec<_>>();
    let ddl = sample.map(|document| {
        format!(
            "// MongoDB collection {database}.{table}\n{}",
            serde_json::to_string_pretty(&document_to_map(document)).unwrap_or_default()
        )
    });
    let metadata = TableMetadata {
        name: table.into(),
        schema: None,
        database: database.clone(),
        kind: "COLLECTION".into(),
        comment: None,
        columns,
        indexes: Vec::new(),
        foreign_keys: Vec::new(),
        ddl,
        capabilities: TableCapabilities {
            insert: true,
            update: true,
            delete: true,
            create: false,
            alter: false,
            truncate: false,
        },
    };
    if let Ok(mut cache) = pool.fields.lock() {
        cache.insert(cache_key, metadata.clone());
    }
    Ok(metadata)
}

fn forget_fields(pool: &MongoPool, database: &str, table: &str) {
    if let Ok(mut cache) = pool.fields.lock() {
        cache.remove(&format!("{database}\u{1}{table}"));
    }
}

pub async fn get_object_counts(pool: &MongoPool, database: &str) -> AppResult<DatabaseObjectCounts> {
    let tables = list_tables(pool, database).await?;
    Ok(DatabaseObjectCounts {
        tables: tables.len() as i64,
        views: 0,
        procedures: None,
        functions: None,
        triggers: None,
        events: None,
    })
}

pub async fn overview_metrics(pool: &MongoPool, database: &str) -> (Option<i64>, Option<i64>, Option<String>) {
    let database = database_name(pool, database).ok();
    let size_bytes = match database {
        Some(database) => pool
            .client
            .database(&database)
            .run_command(doc! { "dbStats": 1 }, None)
            .await
            .ok()
            .and_then(|stats| stats.get("dataSize").and_then(bson_as_i64)),
        None => None,
    };
    let active_connections = pool
        .client
        .database("admin")
        .run_command(doc! { "serverStatus": 1 }, None)
        .await
        .ok()
        .and_then(|status| {
            status
                .get("connections")
                .and_then(|value| value.as_document())
                .and_then(|connections| connections.get("current"))
                .and_then(bson_as_i64)
        });
    (size_bytes, active_connections, None)
}

fn bson_as_i64(value: &Bson) -> Option<i64> {
    match value {
        Bson::Int32(value) => Some(i64::from(*value)),
        Bson::Int64(value) => Some(*value),
        Bson::Double(value) => Some(*value as i64),
        Bson::Decimal128(value) => value.to_string().parse::<f64>().ok().map(|value| value as i64),
        _ => None,
    }
}

async fn fetch_rows(
    pool: &MongoPool,
    database: &str,
    request: &TableDataRequest,
    limit: usize,
    offset: u64,
) -> AppResult<(Vec<ColumnInfo>, Vec<Map<String, Value>>, Option<u64>)> {
    let database = database_name(pool, database)?;
    let metadata = get_table_metadata(pool, &database, &request.table).await?;
    let filter = build_filter(request, &metadata.columns);
    let collection = pool
        .client
        .database(&database)
        .collection::<Document>(&request.table);
    let mut sort = Document::new();
    if let Some(sort_spec) = &request.sort {
        sort.insert(
            sort_spec.column.clone(),
            match sort_spec.direction {
                SortDirection::Asc => 1,
                SortDirection::Desc => -1,
            },
        );
    } else {
        sort.insert("_id", 1);
    }
    let options = FindOptions::builder()
        .sort(sort)
        .skip(offset)
        .limit(limit as i64)
        .build();
    let total = collection
        .count_documents(filter.clone(), None)
        .await
        .ok();
    let mut cursor = collection
        .find(filter, options)
        .await
        .map_err(mongo_error)?;
    let mut rows = Vec::new();
    while let Some(document) = cursor.try_next().await.map_err(mongo_error)? {
        rows.push(document_to_map(document));
        if rows.len() >= limit {
            break;
        }
    }
    Ok((metadata.columns, rows, total))
}

pub async fn get_table_data(
    pool: &MongoPool,
    request: &TableDataRequest,
) -> AppResult<TableDataResult> {
    let started = std::time::Instant::now();
    let page_size = request.page_size.clamp(1, 1000) as usize;
    let page = request.page.max(1);
    let offset = u64::from(page - 1).saturating_mul(page_size as u64);
    let (columns, rows, total) = fetch_rows(pool, &request.database, request, page_size, offset).await?;
    Ok(TableDataResult {
        columns,
        rows: rows.into_iter().map(|values| DataRow { values }).collect(),
        total,
        page,
        page_size: page_size as u64,
        duration_ms: started.elapsed().as_millis() as u64,
    })
}

pub async fn export_rows(
    pool: &MongoPool,
    request: &TableDataRequest,
) -> AppResult<(Vec<ColumnInfo>, Vec<Map<String, Value>>)> {
    let (columns, rows, _) = fetch_rows(pool, &request.database, request, 100_001, 0).await?;
    if rows.len() > 100_000 {
        return Err(AppError::validation(
            "Export exceeds 100,000 rows. Add a filter to reduce the result.",
        ));
    }
    Ok((columns, rows))
}

fn id_filter(columns: &[ColumnInfo], keys: &BTreeMap<String, Option<String>>) -> AppResult<Document> {
    let value = keys
        .get("_id")
        .and_then(|value| value.as_deref())
        .ok_or_else(|| AppError::validation("MongoDB documents require an _id to modify a row"))?;
    let data_type = column_type(columns, "_id");
    let mut filter = Document::new();
    filter.insert("_id", bson_for_value(value, data_type));
    Ok(filter)
}

pub async fn insert_row(
    pool: &MongoPool,
    request: &RowMutationRequest,
    readonly: bool,
) -> AppResult<u64> {
    if readonly {
        return Err(AppError::validation("Connection is read-only; insert is not allowed"));
    }
    let database = database_name(pool, &request.database)?.to_string();
    forget_fields(pool, &database, &request.table);
    let metadata = get_table_metadata(pool, &database, &request.table).await?;
    let mut document = Document::new();
    for (name, value) in &request.values {
        if name == "_id" && value.as_deref().is_none_or(|value| value.trim().is_empty()) {
            continue;
        }
        let Some(value) = value.as_deref() else {
            document.insert(name.clone(), Bson::Null);
            continue;
        };
        document.insert(name.clone(), bson_for_value(value, column_type(&metadata.columns, name)));
    }
    let collection = pool
        .client
        .database(&database)
        .collection::<Document>(&request.table);
    collection.insert_one(document, None).await.map_err(mongo_error)?;
    Ok(1)
}

pub async fn update_row(
    pool: &MongoPool,
    request: &UpdateRowRequest,
    readonly: bool,
) -> AppResult<u64> {
    if readonly {
        return Err(AppError::validation("Connection is read-only; update is not allowed"));
    }
    if request.values.is_empty() || request.key_values.is_empty() {
        return Err(AppError::validation(
            "Values and row identity keys are required",
        ));
    }
    let database = database_name(pool, &request.database)?.to_string();
    forget_fields(pool, &database, &request.table);
    let metadata = get_table_metadata(pool, &database, &request.table).await?;
    let filter = id_filter(&metadata.columns, &request.key_values)?;
    let mut set = Document::new();
    for (name, value) in &request.values {
        if name == "_id" {
            continue;
        }
        let bson = match value.as_deref() {
            Some(value) => bson_for_value(value, column_type(&metadata.columns, name)),
            None => Bson::Null,
        };
        set.insert(name.clone(), bson);
    }
    if set.is_empty() {
        return Err(AppError::validation("At least one non-_id value is required"));
    }
    let mut update = Document::new();
    update.insert("$set", Bson::Document(set));
    let collection = pool
        .client
        .database(&database)
        .collection::<Document>(&request.table);
    let result = collection
        .update_one(filter, update, None)
        .await
        .map_err(mongo_error)?;
    Ok(result.matched_count)
}

pub async fn delete_rows(
    pool: &MongoPool,
    request: &DeleteRowsRequest,
    readonly: bool,
) -> AppResult<u64> {
    if readonly {
        return Err(AppError::validation("Connection is read-only; delete is not allowed"));
    }
    if request.key_values.is_empty() {
        return Err(AppError::validation(
            "At least one row identity is required",
        ));
    }
    let database = database_name(pool, &request.database)?.to_string();
    forget_fields(pool, &database, &request.table);
    let metadata = get_table_metadata(pool, &database, &request.table).await?;
    let collection = pool
        .client
        .database(&database)
        .collection::<Document>(&request.table);
    let mut deleted = 0;
    for keys in &request.key_values {
        let filter = id_filter(&metadata.columns, keys)?;
        let result = collection
            .delete_one(filter, None)
            .await
            .map_err(mongo_error)?;
        deleted += result.deleted_count;
    }
    Ok(deleted)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn columns() -> Vec<ColumnInfo> {
        vec![
            ColumnInfo {
                name: "_id".into(),
                data_type: "ObjectId".into(),
                postgres_bind_type: None,
                postgres_generated_expression: None,
                length: None,
                precision: None,
                scale: None,
                nullable: false,
                primary_key: true,
                auto_increment: false,
                default_value: None,
                comment: None,
            },
            ColumnInfo {
                name: "age".into(),
                data_type: "Int32".into(),
                postgres_bind_type: None,
                postgres_generated_expression: None,
                length: None,
                precision: None,
                scale: None,
                nullable: true,
                primary_key: false,
                auto_increment: false,
                default_value: None,
                comment: None,
            },
            ColumnInfo {
                name: "name".into(),
                data_type: "String".into(),
                postgres_bind_type: None,
                postgres_generated_expression: None,
                length: None,
                precision: None,
                scale: None,
                nullable: true,
                primary_key: false,
                auto_increment: false,
                default_value: None,
                comment: None,
            },
        ]
    }

    #[test]
    fn builds_typed_filters_and_search() {
        let request = TableDataRequest {
            connection_id: "c".into(),
            database: "app".into(),
            schema: None,
            table: "users".into(),
            page: 1,
            page_size: 20,
            filters: vec![
                DataFilter {
                    column: "age".into(),
                    operator: FilterOperator::Gte,
                    value: Some("18".into()),
                },
                DataFilter {
                    column: "name".into(),
                    operator: FilterOperator::Contains,
                    value: Some("a.b".into()),
                },
            ],
            search: Some("ali".into()),
            sort: None,
        };
        let filter = build_filter(&request, &columns());
        let json = bson_to_json(Bson::Document(filter));
        assert_eq!(json["$and"][0]["age"]["$gte"], serde_json::json!(18));
        assert_eq!(
            json["$and"][1]["name"],
            serde_json::json!("/a\\.b/i")
        );
        assert!(json["$and"][2]["$or"].is_array());
    }

    #[test]
    fn converts_bson_values_without_panicking() {
        assert_eq!(
            bson_to_json(Bson::ObjectId(ObjectId::parse_str("64b7f0f0f0f0f0f0f0f0f0f0").unwrap())),
            serde_json::json!("64b7f0f0f0f0f0f0f0f0f0f0")
        );
        assert_eq!(
            bson_to_json(Bson::Decimal128("12.50".parse::<Decimal128>().unwrap())),
            serde_json::json!("12.50")
        );
        assert_eq!(bson_to_json(Bson::Null), Value::Null);
        assert_eq!(bson_type_name(&Bson::Int64(1)), "Int64");
    }

    #[test]
    fn uri_encodes_credentials_and_options() {
        let stored = StoredConnection {
            id: "m".into(),
            name: "Mongo".into(),
            group_name: None,
            database_type: DatabaseType::Mongodb,
            host: Some("127.0.0.1".into()),
            port: Some(27017),
            database: "app".into(),
            username: Some("user@example".into()),
            ssl_mode: Some("disable".into()),
            connect_timeout_secs: Some(5),
            readonly: false,
            ssh: None,
            created_at: String::new(),
            updated_at: String::new(),
        };
        let uri = mongo_uri(&stored, Some("p@ss"), 5);
        assert!(uri.starts_with("mongodb://user%40example:p%40ss@127.0.0.1:27017/app?"), "{uri}");
        assert!(uri.contains("tls=false"), "{uri}");
        assert!(uri.contains("serverSelectionTimeoutMS=5000"), "{uri}");
    }
}
