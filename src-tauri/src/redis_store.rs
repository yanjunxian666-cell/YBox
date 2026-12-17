use crate::storage::Storage;
use redis::{
    aio::MultiplexedConnection, ConnectionAddr, ConnectionInfo, RedisConnectionInfo, Value,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value as Json};
use std::time::Duration;
use tauri::State;
use tokio::sync::Mutex;
use uuid::Uuid;

pub(crate) const PROFILES: &str = "redis_connections_v1";
const LIMIT: usize = 1024 * 1024;
type Result<T> = std::result::Result<T, String>;
fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    id: String,
    name: String,
    host: String,
    port: u16,
    username: String,
    database: u16,
    readonly: bool,
    tls: bool,
    has_password: bool,
}

#[derive(Clone, Serialize)]
pub struct Session {
    token: String,
    profile: Profile,
}
struct Live {
    session: Session,
    conn: MultiplexedConnection,
}
#[derive(Default)]
pub struct RedisState(Mutex<Option<Live>>);

fn profiles(storage: &Storage) -> Result<Vec<Profile>> {
    storage
        .get_setting(PROFILES)
        .map_err(error)?
        .map(serde_json::from_value)
        .transpose()
        .map_err(error)
        .map(Option::unwrap_or_default)
}

#[tauri::command]
pub async fn redis_status(
    storage: State<'_, Storage>,
    state: State<'_, RedisState>,
) -> Result<Json> {
    let list = profiles(&storage)?;
    let lock = state.0.lock().await;
    Ok(json!({"profiles": list, "session": lock.as_ref().map(|l| &l.session)}))
}

fn entry(id: &str) -> Result<keyring::Entry> {
    keyring::Entry::new("com.ybox.redis", id).map_err(error)
}

fn set_secret(id: &str, password: Option<&str>) -> Result<()> {
    let credential = entry(id)?;
    match password {
        Some(value) => credential.set_password(value).map_err(error),
        None => match credential.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(error(e)),
        },
    }
}

fn save(
    storage: &Storage,
    list: &[Profile],
    id: &str,
    previous: Option<&str>,
    password: Option<&str>,
) -> Result<()> {
    let data = serde_json::to_value(list).map_err(error)?;
    if previous != password {
        set_secret(id, password)?;
    }
    if let Err(e) = storage.set_setting(PROFILES, &data) {
        if previous != password {
            set_secret(id, previous)?;
        }
        return Err(error(e));
    }
    Ok(())
}

fn secret(profile: Option<&Profile>) -> Result<Option<String>> {
    let Some(p) = profile.filter(|p| p.has_password) else {
        return Ok(None);
    };
    match entry(&p.id)?.get_password() {
        Ok(s) => Ok(Some(s)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(error(e)),
    }
}

async fn connect(p: &Profile, password: Option<String>) -> Result<MultiplexedConnection> {
    if p.host.is_empty()
        || p.host.chars().any(char::is_whitespace)
        || p.host.contains(['/', '\\', '@', '?', '#'])
        || p.port == 0
    {
        return Err("请输入有效的主机与端口".into());
    }
    let addr = if p.tls {
        ConnectionAddr::TcpTls {
            host: p.host.clone(),
            port: p.port,
            insecure: false,
            tls_params: None,
        }
    } else {
        ConnectionAddr::Tcp(p.host.clone(), p.port)
    };
    let client = redis::Client::open(ConnectionInfo {
        addr,
        redis: RedisConnectionInfo {
            username: (!p.username.is_empty()).then(|| p.username.clone()),
            password,
            db: p.database.into(),
            ..Default::default()
        },
    })
    .map_err(error)?;
    tokio::time::timeout(Duration::from_secs(8), async {
        let mut conn = client
            .get_multiplexed_async_connection()
            .await
            .map_err(error)?;
        conn.set_response_timeout(Duration::from_secs(6));
        redis::cmd("PING")
            .query_async::<String>(&mut conn)
            .await
            .map_err(error)?;
        Ok(conn)
    })
    .await
    .map_err(|_| "Redis 连接超时")?
}

fn clean_profile(profile: &mut Profile) -> Result<()> {
    profile.host = profile.host.trim().to_string();
    profile.name = profile.name.trim().to_string();
    profile.username = profile.username.trim().to_string();
    if profile.name.is_empty() {
        return Err("请输入连接名称".into());
    }
    if profile.name.chars().count() > 100 {
        return Err("连接名称不能超过 100 个字符".into());
    }
    if profile.host.is_empty() || profile.host.len() > 255 {
        return Err("请输入有效的主机".into());
    }
    if profile.username.len() > 255 {
        return Err("用户名不能超过 255 个字符".into());
    }
    if [&profile.name, &profile.host, &profile.username]
        .iter()
        .any(|value| value.chars().any(char::is_control))
    {
        return Err("连接名称、主机或用户名包含控制字符".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn redis_open(
    storage: State<'_, Storage>,
    state: State<'_, RedisState>,
    mut profile: Profile,
    password: Option<String>,
    clear: bool,
    test: bool,
) -> Result<Option<Session>> {
    clean_profile(&mut profile)?;
    let is_new = profile.id.is_empty();
    if is_new {
        profile.id = Uuid::new_v4().to_string();
    }
    // Resolve the stored password before connecting so the slow network step
    // does not keep the session lock (and other Redis commands) blocked.
    let (previous, password) = {
        let list = profiles(&storage)?;
        if !is_new && !list.iter().any(|p| p.id == profile.id) {
            return Err("Redis 连接已删除".into());
        }
        let old = list.iter().find(|p| p.id == profile.id);
        let previous = secret(old)?;
        let password = if clear {
            None
        } else if let Some(s) = password.filter(|s| !s.is_empty()) {
            Some(s)
        } else {
            if old.is_some_and(|p| {
                p.has_password
                    && (previous.is_none()
                        || p.host != profile.host
                        || p.port != profile.port
                        || p.tls != profile.tls
                        || p.username != profile.username)
            }) {
                return Err(
                    "连接地址、认证信息已变更或原密码不可用，请重新输入密码或清除密码".into(),
                );
            }
            previous.clone()
        };
        (previous, password)
    };
    profile.has_password = password.is_some();
    let conn = connect(&profile, password.clone()).await?;
    if test {
        return Ok(None);
    }
    let mut lock = state.0.lock().await;
    let mut list = profiles(&storage)?;
    if !is_new && !list.iter().any(|p| p.id == profile.id) {
        return Err("Redis 连接已删除".into());
    }
    if let Some(existing) = list.iter_mut().find(|p| p.id == profile.id) {
        *existing = profile.clone();
    } else {
        list.push(profile.clone());
    }
    save(
        &storage,
        &list,
        &profile.id,
        previous.as_deref(),
        password.as_deref(),
    )?;
    let session = Session {
        token: Uuid::new_v4().to_string(),
        profile,
    };
    *lock = Some(Live {
        session: session.clone(),
        conn,
    });
    Ok(Some(session))
}

#[tauri::command]
pub async fn redis_remove(
    storage: State<'_, Storage>,
    state: State<'_, RedisState>,
    id: String,
) -> Result<()> {
    let mut lock = state.0.lock().await;
    let mut list = profiles(&storage)?;
    let index = list.iter().position(|p| p.id == id).ok_or("连接不存在")?;
    let old = list.remove(index);
    let password = secret(Some(&old))?;
    save(&storage, &list, &id, password.as_deref(), None)?;
    if lock.as_ref().is_some_and(|l| l.session.profile.id == id) {
        *lock = None;
    }
    Ok(())
}

fn active<'a>(live: &'a mut Option<Live>, token: &str) -> Result<&'a mut Live> {
    live.as_mut()
        .filter(|l| l.session.token == token)
        .ok_or_else(|| "Redis 会话已切换或断开，请刷新".into())
}

#[tauri::command]
pub async fn redis_disconnect(state: State<'_, RedisState>, token: String) -> Result<()> {
    let mut lock = state.0.lock().await;
    active(&mut lock, &token)?;
    *lock = None;
    Ok(())
}

#[tauri::command]
pub async fn redis_select(
    state: State<'_, RedisState>,
    token: String,
    database: u16,
) -> Result<Session> {
    let mut lock = state.0.lock().await;
    let live = active(&mut lock, &token)?;
    // A timeout can leave SELECT's outcome ambiguous. Discard the connection in that case.
    if let Err(e) = redis::cmd("SELECT")
        .arg(database)
        .query_async::<()>(&mut live.conn)
        .await
    {
        if e.is_io_error() || e.is_timeout() {
            *lock = None;
        }
        return Err(error(e));
    }
    live.session.profile.database = database;
    live.session.token = Uuid::new_v4().to_string();
    Ok(live.session.clone())
}

fn validate(args: &[String], readonly: bool, agent: bool) -> Result<()> {
    if args.is_empty() || args.len() > 128 || args.iter().map(String::len).sum::<usize>() > LIMIT {
        return Err("参数为空或超出限制".into());
    }
    let cmd = args[0].to_ascii_uppercase();
    let read = match cmd.as_str() {
        "PING" | "DBSIZE" => args.len() == 1,
        "GET" | "TTL" | "PTTL" | "TYPE" | "EXISTS" | "STRLEN" | "HLEN" | "LLEN" | "SCARD"
        | "ZCARD" | "XLEN" => args.len() == 2,
        "HGET" | "HEXISTS" | "LINDEX" | "SISMEMBER" | "ZSCORE" => args.len() == 3,
        "INFO" => {
            args.len() == 1
                || (args.len() == 2
                    && matches!(
                        args[1].to_ascii_lowercase().as_str(),
                        "server"
                            | "clients"
                            | "memory"
                            | "keyspace"
                            | "stats"
                            | "replication"
                            | "cpu"
                            | "all"
                            | "default"
                    ))
        }
        _ => false,
    };
    if agent {
        if !read
            || args.iter().skip(1).any(|name| {
                [
                    "secret",
                    "passwd",
                    "password",
                    "token",
                    "api_key",
                    "api-key",
                    "authorization",
                    "private_key",
                    "apikey",
                    "session",
                    "cookie",
                    "credential",
                ]
                .iter()
                .any(|s| name.to_lowercase().contains(s))
            })
        {
            return Err("助手仅可执行指定的非敏感只读命令".into());
        }
        return Ok(());
    }
    if read {
        return Ok(());
    }
    let allowed = match cmd.as_str() {
        "SCAN" => {
            args.len() == 6
                && args[1].parse::<u64>().is_ok()
                && args[2] == "MATCH"
                && args[4] == "COUNT"
                && args[5] == "100"
        }
        "HSCAN" | "SSCAN" | "ZSCAN" => {
            args.len() == 5
                && args[2].parse::<u64>().is_ok()
                && args[3] == "COUNT"
                && args[4] == "100"
        }
        "LRANGE" | "ZRANGE" => {
            args.len() >= 4
                && (args.len() == 4
                    || (cmd == "ZRANGE" && args.len() == 5 && args[4] == "WITHSCORES"))
                && args[2]
                    .parse::<u32>()
                    .ok()
                    .zip(args[3].parse::<u32>().ok())
                    .is_some_and(|(a, b)| b >= a && b - a < 100)
        }
        "XRANGE" => args.len() == 6 && args[4] == "COUNT" && args[5] == "100",
        "SET" | "SETNX" | "INCR" | "DECR" | "INCRBY" | "DECRBY" | "HSET" | "HDEL" | "LPUSH"
        | "RPUSH" | "LSET" | "LREM" | "SADD" | "SREM" | "ZADD" | "ZREM" | "EXPIRE" | "PERSIST"
        | "DEL" | "XADD" | "XDEL" => {
            if readonly {
                return Err("只读连接不能修改数据".into());
            }
            args.len() >= 2 && (cmd != "DEL" || args.len() == 2)
        }
        "RENAME" => {
            if readonly {
                return Err("只读连接不能修改数据".into());
            }
            args.len() == 3
        }
        "FLUSHDB" => {
            if readonly {
                return Err("只读连接不能修改数据".into());
            }
            args.len() == 1
        }
        _ => false,
    };
    if allowed {
        Ok(())
    } else {
        Err("不支持此命令或参数，请检查命令和分页范围".into())
    }
}

fn render(value: Value) -> Result<Json> {
    Ok(match value {
        Value::Nil => Json::Null,
        Value::Int(n) => json!(n.to_string()),
        Value::BulkString(bytes) => {
            json!(String::from_utf8(bytes).map_err(|_| "包含二进制数据，暂不支持文本操作")?)
        }
        Value::SimpleString(s) => json!(s),
        Value::Okay => json!("OK"),
        Value::Array(values) => Json::Array(values.into_iter().map(render).collect::<Result<_>>()?),
        _ => return Err("不支持的 Redis 响应类型".into()),
    })
}

async fn execute(live: &mut Live, args: Vec<String>, agent: bool) -> Result<Json> {
    validate(&args, live.session.profile.readonly, agent)?;
    let mut cmd = redis::cmd(&args[0].to_ascii_uppercase());
    for arg in &args[1..] {
        cmd.arg(arg);
    }
    let mut value = cmd
        .query_async::<Value>(&mut live.conn)
        .await
        .map_err(error)?;
    // Non-UTF-8 key names must never be lossy-decoded to a different writable key.
    if args[0].eq_ignore_ascii_case("SCAN") {
        if let Value::Array(parts) = &mut value {
            if let Some(Value::Array(keys)) = parts.get_mut(1) {
                let count = keys.len();
                keys.retain(|v| matches!(v,Value::BulkString(b) if std::str::from_utf8(b).is_ok()));
                let skipped = count - keys.len();
                if skipped > 0 {
                    parts.push(Value::Int(skipped as i64));
                }
            }
        }
    }
    let output = render(value)?;
    if output.to_string().len() > if agent { 4096 } else { LIMIT } {
        return Err("结果超过显示限制，请缩小查询范围".into());
    }
    Ok(output)
}

#[tauri::command]
pub async fn redis_command(
    state: State<'_, RedisState>,
    token: String,
    args: Vec<String>,
) -> Result<Json> {
    let mut lock = state.0.lock().await;
    execute(active(&mut lock, &token)?, args, false).await
}

#[tauri::command]
pub async fn redis_agent_read(
    storage: State<'_, Storage>,
    state: State<'_, RedisState>,
    token: String,
    args: Vec<String>,
) -> Result<Json> {
    let mut lock = state.0.lock().await;
    if storage.get_setting("redis_agent_read").map_err(error)? != Some(Json::Bool(true)) {
        return Err("Redis 助手只读访问未开启".into());
    }
    execute(active(&mut lock, &token)?, args, true).await
}

// Only fixed operations are accepted. User text is sent as arguments, never Lua source.
const CREATE: &str = r#"
if redis.call('EXISTS',KEYS[1]) == 1 then return 0 end
local t=ARGV[1]
if t=='string' then redis.call('SET',KEYS[1],ARGV[3])
elseif t=='hash' then redis.call('HSET',KEYS[1],ARGV[2],ARGV[3])
elseif t=='list' then redis.call('RPUSH',KEYS[1],ARGV[3])
elseif t=='set' then redis.call('SADD',KEYS[1],ARGV[3])
elseif t=='zset' then redis.call('ZADD',KEYS[1],ARGV[2],ARGV[3])
elseif t=='stream' then redis.call('XADD',KEYS[1],'*',ARGV[2],ARGV[3])
else return redis.error_reply('Invalid data type') end
return 1"#;

#[tauri::command]
pub async fn redis_create(
    state: State<'_, RedisState>,
    token: String,
    name: String,
    kind: String,
    field: String,
    value: String,
) -> Result<()> {
    let mut lock = state.0.lock().await;
    let live = active(&mut lock, &token)?;
    if live.session.profile.readonly {
        return Err("只读连接不能新建键".into());
    }
    if name.is_empty() || name.len() + field.len() + value.len() > LIMIT {
        return Err("请填写键名，内容不得超过 1 MiB".into());
    }
    let created = redis::cmd("EVAL")
        .arg(CREATE)
        .arg(1)
        .arg(name)
        .arg(kind)
        .arg(field)
        .arg(value)
        .query_async::<i32>(&mut live.conn)
        .await
        .map_err(error)?;
    if created == 1 {
        Ok(())
    } else {
        Err("键已存在，未覆盖原值".into())
    }
}

// Compare and replace in one server-side operation; preserve expiry even on Redis 5.
const REPLACE: &str = r#"
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
local ttl=redis.call('PTTL', KEYS[1])
if ttl >= 0 then redis.call('PSETEX', KEYS[1], math.max(1,ttl), ARGV[2])
else redis.call('SET', KEYS[1], ARGV[2]) end
return 1"#;

#[tauri::command]
pub async fn redis_replace(
    state: State<'_, RedisState>,
    token: String,
    key: String,
    previous: String,
    value: String,
) -> Result<()> {
    let mut lock = state.0.lock().await;
    let live = active(&mut lock, &token)?;
    if live.session.profile.readonly || value.len() > LIMIT {
        return Err("只读连接或值超过 1 MiB".into());
    }
    let changed = redis::cmd("EVAL")
        .arg(REPLACE)
        .arg(1)
        .arg(key)
        .arg(previous)
        .arg(value)
        .query_async::<i32>(&mut live.conn)
        .await
        .map_err(error)?;
    if changed == 1 {
        Ok(())
    } else {
        Err("键已过期或内容已变化，请刷新后重试".into())
    }
}

// Refuse stale edits and never recreate a collection after expiry.
const MEMBER: &str = r#"
local k=KEYS[1]
local t,op,f,v,old=unpack(ARGV)
if redis.call('TYPE',k).ok ~= t then return 0 end
if t=='hash' or t=='zset' then
  local cur
  if t=='hash' then cur=redis.call('HGET',k,f)
  else cur=redis.call('ZSCORE',k,f) end
  if op=='add' then
    if cur then return -1 end
  elseif cur~=old then return 0 end
  if op=='remove' then
    if t=='hash' then return redis.call('HDEL',k,f) end
    return redis.call('ZREM',k,f)
  elseif op=='edit' or op=='add' then
    if t=='hash' then redis.call('HSET',k,f,v)
    else redis.call('ZADD',k,v,f) end
    return 1
  end
elseif t=='list' then
  if op=='add' then redis.call('RPUSH',k,v); return 1 end
  if op=='edit' and redis.call('LINDEX',k,f)==old then
    redis.call('LSET',k,f,v); return 1
  end
elseif t=='set' then
  if op=='add' then
    if redis.call('SADD',k,v)==0 then return -1 end
    return 1
  end
  if op=='remove' then return redis.call('SREM',k,f) end
elseif t=='stream' then
  if op=='add' then redis.call('XADD',k,'*',f,v); return 1 end
  if op=='remove' then return redis.call('XDEL',k,f) end
end
return 0"#;

#[derive(Deserialize)]
pub struct MemberChange {
    action: String,
    field: String,
    value: String,
    previous: String,
}

async fn update_member(live: &mut Live, key: &str, kind: &str, change: MemberChange) -> Result<()> {
    if live.session.profile.readonly {
        return Err("只读连接不能修改数据".into());
    }
    let MemberChange {
        action,
        field,
        value,
        previous,
    } = change;
    if key.len() + field.len() + value.len() > LIMIT
        || previous.len() > LIMIT
        || kind.len() > 8
        || action.len() > 8
    {
        return Err("参数超过限制".into());
    }
    let result = redis::cmd("EVAL")
        .arg(MEMBER)
        .arg(1)
        .arg(key)
        .arg(kind)
        .arg(action)
        .arg(field)
        .arg(value)
        .arg(previous)
        .query_async::<i32>(&mut live.conn)
        .await
        .map_err(error)?;
    match result {
        1 => Ok(()),
        -1 => Err("成员已存在，请使用编辑功能或更换名称".into()),
        _ => Err("键已失效或成员已变化，请关闭编辑窗口并刷新".into()),
    }
}

#[tauri::command]
pub async fn redis_member(
    state: State<'_, RedisState>,
    token: String,
    key: String,
    kind: String,
    change: MemberChange,
) -> Result<()> {
    let mut lock = state.0.lock().await;
    update_member(active(&mut lock, &token)?, &key, &kind, change).await
}

#[cfg(test)]
mod tests;
