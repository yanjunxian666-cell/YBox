use super::*;
fn args(input: &[&str]) -> Vec<String> {
    input.iter().map(|s| s.to_string()).collect()
}

#[test]
fn profile_validation_trims_and_rejects_bad_input() {
    let mut profile = Profile {
        id: String::new(),
        name: "  cache  ".into(),
        host: " 127.0.0.1 ".into(),
        port: 6379,
        username: "  ".into(),
        database: 0,
        readonly: false,
        tls: false,
        has_password: false,
    };
    clean_profile(&mut profile).unwrap();
    assert_eq!(profile.name, "cache");
    assert_eq!(profile.host, "127.0.0.1");
    assert!(profile.username.is_empty());

    let mut blank = profile.clone();
    blank.name = "   ".into();
    assert!(clean_profile(&mut blank).is_err());

    let mut control = profile.clone();
    control.host = "bad\nhost".into();
    assert!(clean_profile(&mut control).is_err());

    let mut long = profile.clone();
    long.name = "a".repeat(101);
    assert!(clean_profile(&mut long).is_err());

    let mut no_host = profile.clone();
    no_host.host = " ".into();
    assert!(clean_profile(&mut no_host).is_err());
}

#[test]
fn policy_separates_agent_readonly_and_console() {
    for cmd in [
        "FLUSHALL", "EVAL", "CONFIG", "SELECT", "KEYS", "AUTH", "MULTI",
    ] {
        assert!(validate(&args(&[cmd, "x"]), false, false).is_err());
    }
    assert!(validate(&args(&["GET", "key"]), true, true).is_ok());
    assert!(validate(&args(&["HGET", "user", "password"]), false, true).is_err());
    assert!(validate(&args(&["sEt", "key", "value"]), false, true).is_err());
    assert!(validate(&args(&["sEt", "key", "value"]), true, false).is_err());
    assert!(validate(&args(&["LRANGE", "list", "0", "-1"]), false, false).is_err());
    assert!(validate(&args(&["DEL", "k1", "k2"]), false, false).is_err());
    assert!(validate(&args(&["sEt", "key", "value"]), false, false).is_ok());
    assert!(validate(&args(&["INFO"]), true, false).is_ok());
    assert!(validate(&args(&["INFO", "keyspace"]), false, true).is_ok());
    assert!(validate(&args(&["INFO", "config"]), false, false).is_err());
    assert!(validate(&args(&["RENAME", "old", "new"]), false, false).is_ok());
    assert!(validate(&args(&["RENAME", "old", "new"]), true, false).is_err());
    assert!(validate(&args(&["FLUSHDB"]), false, false).is_ok());
    assert!(validate(&args(&["FLUSHDB"]), true, false).is_err());
    assert!(validate(&args(&["FLUSHDB", "ASYNC"]), false, false).is_err());
    assert_eq!(
        render(Value::Int(i64::MAX)).unwrap(),
        json!(i64::MAX.to_string())
    );
    assert!(render(Value::BulkString(vec![0xff])).is_err());
}

#[tokio::test]
#[ignore = "requires isolated Redis fixture"]
async fn isolated_redis() -> Result<()> {
    let profile = Profile {
        id: Uuid::new_v4().to_string(),
        name: "fixture".into(),
        host: "127.0.0.1".into(),
        port: std::env::var("YBOX_REDIS_PORT")
            .map_err(error)?
            .parse()
            .map_err(error)?,
        username: String::new(),
        database: 1,
        readonly: false,
        tls: false,
        has_password: true,
    };
    let conn = connect(
        &profile,
        Some(std::env::var("YBOX_REDIS_PASSWORD").map_err(error)?),
    )
    .await?;
    let session = Session {
        profile,
        token: "fresh".into(),
    };
    let mut slot = Some(Live { conn, session });
    assert!(active(&mut slot, "old").is_err());
    let live = active(&mut slot, "fresh")?;
    let prefix = Uuid::new_v4().to_string();
    for (kind, read) in [
        ("string", vec!["GET"]),
        ("hash", vec!["HSCAN", "0", "COUNT", "100"]),
        ("list", vec!["LRANGE", "0", "99"]),
        ("set", vec!["SSCAN", "0", "COUNT", "100"]),
        ("zset", vec!["ZSCAN", "0", "COUNT", "100"]),
        ("stream", vec!["XRANGE", "-", "+", "COUNT", "100"]),
    ] {
        let key = format!("{prefix}:{kind}");
        for expected in [1, 0] {
            let result = redis::cmd("EVAL")
                .arg(CREATE)
                .arg(1)
                .arg(&key)
                .arg(kind)
                .arg("42")
                .arg("初始值")
                .query_async::<i32>(&mut live.conn)
                .await
                .map_err(error)?;
            assert_eq!(result, expected);
        }
        let mut cmd = args(&read);
        cmd.insert(1, key.clone());
        assert!(execute(live, cmd, false)
            .await?
            .to_string()
            .contains("初始值"));
        assert_eq!(execute(live, args(&["TYPE", &key]), true).await?, kind);
    }
    let change = |action: &str, field: &str, value: &str, previous: &str| MemberChange {
        action: action.into(),
        field: field.into(),
        value: value.into(),
        previous: previous.into(),
    };
    for (kind, field, old, new) in [
        ("hash", "42", "初始值", "新值"),
        ("list", "0", "初始值", "新值"),
        ("zset", "初始值", "42", "43.5"),
    ] {
        let k = format!("{prefix}:{kind}");
        execute(live, args(&["EXPIRE", &k, "120"]), false).await?;
        update_member(live, &k, kind, change("edit", field, new, old)).await?;
        assert!(
            update_member(live, &k, kind, change("edit", field, "9", old))
                .await
                .is_err()
        );
        assert_ne!(execute(live, args(&["TTL", &k]), false).await?, "-1");
        if kind != "list" {
            assert!(update_member(live, &k, kind, change("add", field, "8", ""))
                .await
                .is_err());
            assert!(
                update_member(live, &k, kind, change("remove", field, "", old))
                    .await
                    .is_err()
            );
        }
    }
    for kind in ["stream", "set", "list", "hash", "zset"] {
        let k = format!("{prefix}:{kind}");
        update_member(live, &k, kind, change("add", "new", "11", "")).await?;
        live.session.profile.readonly = true;
        assert!(
            update_member(live, &k, kind, change("add", "next", "12", ""))
                .await
                .is_err()
        );
        live.session.profile.readonly = false;
        let missing = format!("{k}:gone");
        assert!(
            update_member(live, &missing, kind, change("add", "new", "11", ""))
                .await
                .is_err()
        );
        assert_eq!(
            execute(live, args(&["EXISTS", &missing]), false).await?,
            "0"
        );
    }
    let scan = execute(
        live,
        args(&["SCAN", "0", "MATCH", &format!("{prefix}:*"), "COUNT", "100"]),
        false,
    )
    .await?;
    assert_eq!(scan[1].as_array().unwrap().len(), 6);
    let key = format!("{prefix}:string");
    execute(live, args(&["EXPIRE", &key, "120"]), false).await?;
    for expected in [1, 0] {
        let result = redis::cmd("EVAL")
            .arg(REPLACE)
            .arg(1)
            .arg(&key)
            .arg("初始值")
            .arg("更新")
            .query_async::<i32>(&mut live.conn)
            .await
            .map_err(error)?;
        assert_eq!(result, expected);
    }
    let ttl = execute(live, args(&["TTL", &key]), true).await?;
    assert!((1..=120).contains(&ttl.as_str().unwrap().parse::<i32>().unwrap()));
    execute(live, args(&["PERSIST", &key]), false).await?;
    live.session.profile.readonly = true;
    assert!(execute(live, args(&["DEL", &key]), false).await.is_err());
    assert_eq!(execute(live, args(&["GET", &key]), true).await?, "更新");
    redis::cmd("SELECT")
        .arg(2)
        .query_async::<()>(&mut live.conn)
        .await
        .map_err(error)?;
    assert!(execute(live, args(&["GET", &key]), false).await?.is_null());
    redis::cmd("SELECT")
        .arg(1)
        .query_async::<()>(&mut live.conn)
        .await
        .map_err(error)?;
    for kind in ["string", "hash", "list", "set", "zset", "stream"] {
        live.session.profile.readonly = false;
        assert_eq!(
            execute(live, args(&["DEL", &format!("{prefix}:{kind}")]), false).await?,
            "1"
        );
    }
    Ok(())
}
