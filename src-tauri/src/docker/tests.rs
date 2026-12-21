use super::*;

#[test]
fn parses_local_docker_endpoints_and_rejects_remote_tcp() {
    assert_eq!(
        parse_transport("npipe:////./pipe/docker_engine").unwrap(),
        DockerTransport::NamedPipe {
            path: r"\\.\pipe\docker_engine".into()
        }
    );
    assert_eq!(
        parse_transport(r"\\.\pipe\dockerDesktopLinuxEngine").unwrap(),
        DockerTransport::NamedPipe {
            path: r"\\.\pipe\dockerDesktopLinuxEngine".into()
        }
    );
    assert_eq!(
        parse_transport("unix:///var/run/docker.sock").unwrap(),
        DockerTransport::UnixSocket {
            path: "/var/run/docker.sock".into()
        }
    );
    assert_eq!(
        parse_transport("npipe:////./pipe/docker_engine")
            .unwrap()
            .label(),
        "npipe:////./pipe/docker_engine"
    );
    assert!(parse_transport("tcp://10.0.0.5:2375")
        .unwrap_err()
        .contains("TCP"));
    assert!(parse_transport("https://docker.example:2376").is_err());
    assert!(parse_transport("npipe:////./pipe/bad*name").is_err());
    assert!(parse_transport("unix://relative.sock").is_err());
    assert!(parse_transport("docker.sock").is_err());
}

#[test]
fn validates_container_ids_names_and_shells() {
    let id = "a1b2c3d4e5f6";
    assert!(validate_container_id(id).is_ok());
    assert!(validate_container_id("short").is_err());
    assert!(validate_container_id("a1b2c3d4e5f6; rm -rf /").is_err());
    assert!(validate_hex_id("0123456789abcdef", "网络").is_ok());
    assert!(validate_hex_id("../../etc", "网络").is_err());

    for action in ["start", "stop", "restart", "remove", "pause", "unpause"] {
        assert!(
            SUPPORTED_CONTAINER_ACTIONS.contains(&action),
            "{action} 应被支持"
        );
    }
    for action in ["kill", "exec", "pause-all", ""] {
        assert!(
            !SUPPORTED_CONTAINER_ACTIONS.contains(&action),
            "{action} 不应被支持"
        );
    }

    assert_eq!(validate_network_name("app_net-1").unwrap(), "app_net-1");
    assert!(validate_network_name("-bad").is_err());
    assert!(validate_network_name("bad name").is_err());
    assert!(validate_network_name("a/b").is_err());

    assert_eq!(validate_volume_name("pgdata").unwrap(), "pgdata");
    assert!(validate_volume_name("../escape").is_err());

    assert_eq!(validate_cidr("172.30.0.0/16").unwrap(), "172.30.0.0/16");
    assert!(validate_cidr("172.30.0.0/33").is_err());
    assert!(validate_cidr("not-a-cidr").is_err());

    assert_eq!(validate_shell(None).unwrap(), "/bin/sh");
    assert_eq!(validate_shell(Some(" /bin/bash ")).unwrap(), "/bin/bash");
    assert!(validate_shell(Some("/bin/sh -c")).is_err());
    assert!(validate_shell(Some("--rm")).is_err());

    assert!(validate_image_reference("nginx:latest").is_ok());
    assert!(validate_image_reference("ghcr.io/u/app:1.0").is_ok());
    assert!(validate_image_reference("sha256:0123abcd").is_ok());
    assert!(validate_image_reference("--flag").is_err());
    assert!(validate_image_reference("repo/../escape").is_err());
    assert_eq!(
        split_image_reference("localhost:5000/app:1.2"),
        ("localhost:5000/app".into(), Some("1.2".into()))
    );
    assert_eq!(split_image_reference("nginx"), ("nginx".into(), None));
    assert_eq!(
        split_image_reference("nginx@sha256:abc"),
        ("nginx".into(), Some("sha256:abc".into()))
    );
}

#[test]
fn validates_build_arguments_and_dockerfiles() {
    let args = validate_build_args(&["NODE_ENV=production".into(), "EMPTY=".into()]).unwrap();
    assert_eq!(args, vec!["NODE_ENV=production", "EMPTY="]);
    assert!(validate_build_args(&["NO_EQUALS".into()]).is_err());
    assert!(validate_build_args(&["1BAD=x".into()]).is_err());
    assert!(validate_build_args(&["A=line\nbreak".into()]).is_err());

    let dir = tempfile::tempdir().unwrap();
    let context = dir.path().to_string_lossy().into_owned();
    assert!(validate_build_context(&context).is_ok());
    assert!(validate_build_context("relative/path").is_err());
    assert!(validate_build_context(&format!("{context}/missing")).is_err());
    std::fs::write(dir.path().join("Dockerfile"), "FROM scratch\n").unwrap();
    assert!(validate_dockerfile(&context, "Dockerfile").is_ok());
    assert!(validate_dockerfile(&context, "../Dockerfile").is_err());
    assert!(validate_dockerfile(&context, "missing.Dockerfile").is_err());
    assert!(validate_stage_name("builder").is_ok());
    assert!(validate_stage_name("bad stage").is_err());
}

#[test]
fn maps_engine_container_payload() {
    let raw = RawContainer {
        id: "c26388064d09a850e6598bebf72e99320544267b721a9e0905d08c43d8004f5a".into(),
        names: vec!["/web".into()],
        image: "nginx".into(),
        image_id: "sha256:image".into(),
        command: "nginx -g 'daemon off;'".into(),
        created: 1_700_000_000,
        ports: vec![
            RawPort {
                ip: Some("0.0.0.0".into()),
                private_port: 80,
                public_port: Some(8080),
                kind: "tcp".into(),
            },
            RawPort {
                ip: None,
                private_port: 443,
                public_port: None,
                kind: "tcp".into(),
            },
        ],
        state: "running".into(),
        status: "Up 2 hours".into(),
        mounts: vec![RawMount {
            source: "/data".into(),
            destination: "/usr/share/nginx/html".into(),
            kind: "bind".into(),
            name: None,
        }],
        network_settings: Some(RawNetworkSettings {
            networks: Some(HashMap::from([("bridge".into(), json!({}))])),
        }),
        labels: HashMap::from([
            ("com.docker.compose.project".into(), "backend".into()),
            ("com.docker.compose.service".into(), "web".into()),
            (
                "com.docker.compose.project.working_dir".into(),
                r"C:\projects\backend".into(),
            ),
            (
                "com.docker.compose.project.config_files".into(),
                r"C:\projects\backend\docker-compose.yml".into(),
            ),
        ]),
    };
    let container = map_container(raw, 1_700_000_000 + 7_200);
    assert_eq!(container.names, "web");
    assert_eq!(container.image_id, "sha256:image");
    assert_eq!(container.ports, "0.0.0.0:8080->80/tcp, 443/tcp");
    assert_eq!(container.networks, "bridge");
    assert_eq!(container.mounts, "bind /data:/usr/share/nginx/html");
    assert_eq!(container.running_for, "2 小时前");
    assert_eq!(container.state, "running");
    assert_eq!(container.compose_project.as_deref(), Some("backend"));
    assert_eq!(container.compose_service.as_deref(), Some("web"));
    assert_eq!(
        container.compose_working_dir.as_deref(),
        Some(r"C:\projects\backend")
    );
    assert_eq!(
        container.compose_config_files.as_deref(),
        Some(r"C:\projects\backend\docker-compose.yml")
    );
}

#[test]
fn summarizes_inspect_with_masked_environment() {
    let sample = json!({
        "Id": "a1b2c3d4e5f6a1b2c3d4e5f6",
        "Name": "/web",
        "Image": "sha256:image",
        "Created": "2026-12-19T10:00:00Z",
        "Platform": "linux",
        "RestartCount": 2,
        "State": {
            "Status": "running",
            "Running": true,
            "StartedAt": "2026-12-19T10:00:01Z",
            "FinishedAt": "0001-01-01T00:00:00Z",
            "ExitCode": 0,
            "Health": { "Status": "healthy" }
        },
        "Config": {
            "Image": "nginx:latest",
            "Cmd": ["nginx", "-g", "daemon off;"],
            "Labels": {
                "com.docker.compose.project": "backend",
                "com.docker.compose.service": "web",
                "com.docker.compose.project.working_dir": "/srv/backend",
                "com.docker.compose.project.config_files": "/srv/backend/docker-compose.yml"
            },
            "Env": [
                "NODE_ENV=production",
                "SECRET_TOKEN=should-not-leak",
                "DB_PASSWORD=hunter2",
                "API_KEY=abc",
                "PLAIN=visible"
            ]
        },
        "HostConfig": {
            "RestartPolicy": { "Name": "always", "MaximumRetryCount": 3 },
            "CpuShares": 512,
            "CpuQuota": 150000,
            "CpuPeriod": 100000,
            "Memory": 536870912,
            "MemorySwap": 1073741824,
            "PidsLimit": 100
        },
        "NetworkSettings": {
            "Ports": {
                "80/tcp": [{ "HostIp": "0.0.0.0", "HostPort": "8080" }],
                "443/tcp": null
            },
            "Networks": {
                "bridge": {
                    "NetworkID": "bfc505b6d65aae2c2d5d2088433a5a4cb0eb1c14428fa8cf2a3aaa7e622eae6e",
                    "IPAddress": "172.17.0.2",
                    "Gateway": "172.17.0.1"
                }
            }
        },
        "Mounts": [{
            "Type": "bind",
            "Source": "/data",
            "Destination": "/usr/share/nginx/html",
            "RW": false
        }]
    });
    let summary = summarize_docker_inspect(&sample);
    assert_eq!(summary["id"], "a1b2c3d4e5f6a1b2c3d4e5f6");
    assert_eq!(summary["name"], "web");
    assert_eq!(summary["image"], "nginx:latest");
    assert_eq!(summary["imageId"], "sha256:image");
    assert_eq!(summary["composeProject"], "backend");
    assert_eq!(summary["composeService"], "web");
    assert_eq!(summary["composeWorkingDir"], "/srv/backend");
    assert_eq!(
        summary["composeConfigFiles"],
        "/srv/backend/docker-compose.yml"
    );
    assert_eq!(summary["status"], "running");
    assert_eq!(summary["health"], "healthy");
    assert_eq!(summary["running"], true);
    assert_eq!(summary["command"], "nginx -g daemon off;");
    assert_eq!(summary["restartCount"], 2);
    assert_eq!(summary["restartPolicy"], "always");
    assert_eq!(summary["restartMaxRetries"], 3);
    assert_eq!(summary["cpuShares"], 512);
    assert_eq!(summary["cpuQuota"], 150000);
    assert_eq!(summary["cpuPeriod"], 100000);
    assert_eq!(summary["memoryLimit"], 536870912);
    assert_eq!(summary["memorySwap"], 1073741824);
    assert_eq!(summary["pidsLimit"], 100);
    assert_eq!(summary["ports"].as_array().unwrap().len(), 2);
    assert_eq!(summary["ports"][0]["containerPort"], "443/tcp");
    assert_eq!(summary["ports"][1]["hostPort"], "8080");
    assert_eq!(summary["mounts"][0]["readOnly"], true);
    assert_eq!(summary["networks"][0]["name"], "bridge");
    assert_eq!(
        summary["networks"][0]["networkId"],
        "bfc505b6d65aae2c2d5d2088433a5a4cb0eb1c14428fa8cf2a3aaa7e622eae6e"
    );
    assert_eq!(summary["networks"][0]["ipAddress"], "172.17.0.2");
    let environment = summary["environment"].as_array().unwrap();
    assert_eq!(environment.len(), 5);
    assert_eq!(environment[0]["key"], "NODE_ENV");
    assert_eq!(environment[0]["value"], "production");
    assert_eq!(environment[0]["masked"], false);
    for index in [1, 2, 3] {
        assert_eq!(environment[index]["masked"], true);
        assert_eq!(environment[index]["value"], "••••••••");
    }
    assert_eq!(environment[4]["value"], "visible");
    let serialized = summary.to_string();
    assert!(!serialized.contains("should-not-leak"));
    assert!(!serialized.contains("hunter2"));
    assert!(!serialized.contains("\"abc\""));
}

#[test]
fn computes_container_stats() {
    let sample: RawStats = serde_json::from_value(json!({
        "cpu_stats": {
            "cpu_usage": { "total_usage": 2_000_000_000u64 },
            "system_cpu_usage": 20_000_000_000u64,
            "online_cpus": 4
        },
        "precpu_stats": {
            "cpu_usage": { "total_usage": 1_000_000_000u64 },
            "system_cpu_usage": 10_000_000_000u64,
            "online_cpus": 4
        },
        "memory_stats": {
            "usage": 220_000_000u64,
            "limit": 1_000_000_000u64,
            "stats": { "inactive_file": 20_000_000u64 }
        },
        "networks": {
            "eth0": { "rx_bytes": 1000u64, "tx_bytes": 2000u64 },
            "eth1": { "rx_bytes": 500u64, "tx_bytes": 250u64 }
        },
        "blkio_stats": {
            "io_service_bytes_recursive": [
                { "op": "read", "value": 4096u64 },
                { "op": "write", "value": 8192u64 },
                { "op": "Read", "value": 1024u64 }
            ]
        },
        "pids_stats": { "current": 12u64 }
    }))
    .unwrap();
    let stats = summarize_stats(&sample);
    assert!((stats.cpu_percent - 40.0).abs() < 0.001);
    assert_eq!(stats.memory_usage, 200_000_000);
    assert_eq!(stats.memory_limit, 1_000_000_000);
    assert!((stats.memory_percent - 20.0).abs() < 0.001);
    assert_eq!(stats.network_rx, 1500);
    assert_eq!(stats.network_tx, 2250);
    assert_eq!(stats.block_read, 5120);
    assert_eq!(stats.block_write, 8192);
    assert_eq!(stats.pids, 12);

    let empty = summarize_stats(&RawStats::default());
    assert_eq!(empty.cpu_percent, 0.0);
    assert_eq!(empty.memory_percent, 0.0);
}

#[test]
fn decodes_multiplexed_and_tty_log_streams() {
    let mut decoder = DockerLogDecoder::new(false);
    let frame = |stream: u8, payload: &[u8]| {
        let mut bytes = vec![stream, 0, 0, 0];
        bytes.extend_from_slice(&(payload.len() as u32).to_be_bytes());
        bytes.extend_from_slice(payload);
        bytes
    };
    let mut data = frame(1, b"hello ");
    data.extend(frame(2, b"world\n"));
    let first = decoder.push(&data[..10]);
    let rest = decoder.push(&data[10..]);
    assert_eq!(format!("{first}{rest}"), "hello world\n");

    let mut tty = DockerLogDecoder::new(true);
    let text = "日志\n";
    let bytes = text.as_bytes();
    let partial = tty.push(&bytes[..4]);
    let remainder = tty.push(&bytes[4..]);
    assert_eq!(format!("{partial}{remainder}"), text);
}

#[test]
fn summarizes_network_volume_and_disk_payloads() {
    let network: RawNetwork = serde_json::from_value(json!({
        "Name": "app_net",
        "Id": "0123456789abcdef0123456789abcdef",
        "Driver": "bridge",
        "Scope": "local",
        "Internal": true,
        "Attachable": true,
        "EnableIPv6": false,
        "IPAM": { "Config": [{ "Subnet": "172.30.0.0/16", "Gateway": "172.30.0.1" }] },
        "Created": "2026-12-19T10:00:00Z",
        "Containers": { "abc": { "Name": "web", "IPv4Address": "172.30.0.2/16" } },
        "Labels": { "com.docker.compose.project": "backend" },
        "Options": { "com.docker.network.bridge.name": "docker1" }
    }))
    .unwrap();
    let mapped = map_network(network);
    assert_eq!(mapped.name, "app_net");
    assert_eq!(mapped.subnet, "172.30.0.0/16");
    assert_eq!(mapped.gateway, "172.30.0.1");
    assert_eq!(mapped.container_count, 1);
    assert_eq!(mapped.containers, vec!["web"]);
    assert_eq!(mapped.compose_project.as_deref(), Some("backend"));

    let detail: RawNetwork = serde_json::from_value(json!({
        "Name": "app_net",
        "Id": "0123456789abcdef0123456789abcdef",
        "Driver": "bridge",
        "Scope": "local",
        "IPAM": { "Config": [
            { "Subnet": "172.30.0.0/16", "Gateway": "172.30.0.1" },
            { "Subnet": "fd00::/64", "Gateway": "fd00::1" }
        ] },
        "Containers": {
            "bbb": { "Name": "/worker", "EndpointID": "ep2", "MacAddress": "02:42:ac:1e:00:03", "IPv4Address": "172.30.0.3/16" },
            "aaa": { "Name": "/api", "EndpointID": "ep1", "MacAddress": "02:42:ac:1e:00:02", "IPv4Address": "172.30.0.2/16", "IPv6Address": "fd00::2/64" }
        },
        "Labels": { "com.docker.compose.project": "backend" },
        "Options": { "com.docker.network.bridge.name": "docker1" }
    }))
    .unwrap();
    let detail = map_network_detail(detail);
    assert_eq!(detail.name, "app_net");
    assert_eq!(detail.compose_project.as_deref(), Some("backend"));
    assert_eq!(detail.ipam.len(), 2);
    assert_eq!(detail.ipam[0].subnet, "172.30.0.0/16");
    assert_eq!(detail.ipam[1].gateway, "fd00::1");
    assert_eq!(
        detail.labels,
        vec![("com.docker.compose.project".into(), "backend".into())]
    );
    assert_eq!(
        detail.options,
        vec![("com.docker.network.bridge.name".into(), "docker1".into())]
    );
    assert_eq!(detail.containers.len(), 2);
    assert_eq!(detail.containers[0].id, "aaa");
    assert_eq!(detail.containers[0].name, "api");
    assert_eq!(detail.containers[0].endpoint_id, "ep1");
    assert_eq!(detail.containers[0].ipv4_address, "172.30.0.2/16");
    assert_eq!(detail.containers[0].ipv6_address, "fd00::2/64");
    assert_eq!(detail.containers[1].name, "worker");
    assert_eq!(detail.containers[1].mac_address, "02:42:ac:1e:00:03");

    let list: RawVolumeList = serde_json::from_value(json!({
        "Volumes": [{
            "Name": "pgdata",
            "Driver": "local",
            "Mountpoint": "/var/lib/docker/volumes/pgdata/_data",
            "CreatedAt": "2026-12-19T10:00:00Z",
            "Scope": "local",
            "UsageData": { "Size": 1234, "RefCount": 2 },
            "Labels": { "com.docker.compose.project": "backend" }
        }],
        "Warnings": null
    }))
    .unwrap();
    let volumes: Vec<DockerVolume> = list.volumes.unwrap().into_iter().map(map_volume).collect();
    assert_eq!(volumes[0].name, "pgdata");
    assert_eq!(volumes[0].size, Some(1234));
    assert_eq!(volumes[0].ref_count, Some(2));
    assert!(volumes[0].in_use);
    assert_eq!(volumes[0].compose_project.as_deref(), Some("backend"));

    let disk: RawDiskUsage = serde_json::from_value(json!({
        "Images": [{ "Size": 100 }, { "Size": 50 }],
        "Containers": [{ "SizeRw": 30 }],
        "Volumes": [{ "UsageData": { "Size": 20 } }],
        "BuildCache": [{ "Size": 5 }]
    }))
    .unwrap();
    let summary = summarize_disk(&disk);
    assert_eq!(summary.images_size, 150);
    assert_eq!(summary.containers_size, 30);
    assert_eq!(summary.volumes_size, 20);
    assert_eq!(summary.build_cache_size, 5);
    assert_eq!(summary.total_size, 205);
}

#[test]
fn wsl_preferences_paths_and_distro_validation() {
    let mut preferences = DockerPreferences::default();
    assert_eq!(
        preferences.effective_mode(),
        if cfg!(windows) { "wsl" } else { "auto" }
    );
    preferences.endpoint = Some("npipe:////./pipe/docker_engine".into());
    assert_eq!(preferences.effective_mode(), "custom");
    preferences.mode = Some("auto".into());
    assert_eq!(preferences.effective_mode(), "auto");
    assert!(validate_distro_name("Ubuntu-22.04").is_ok());
    assert!(validate_distro_name("Ubuntu_22.04").is_ok());
    assert!(validate_distro_name("Ubuntu 22.04").is_err());
    assert!(validate_distro_name("bad\nname").is_err());
    assert!(validate_distro_name("-bad").is_err());
    assert_eq!(
        windows_path_to_wsl(r"C:\Users\demo\app").unwrap(),
        "/mnt/c/Users/demo/app"
    );
    assert_eq!(
        windows_path_to_wsl("D:/data/shop").unwrap(),
        "/mnt/d/data/shop"
    );
    assert!(windows_path_to_wsl("relative/path").is_err());
    assert!(windows_path_to_wsl(r"\\server\share").is_err());
}

#[test]
fn decodes_wsl_distro_list_encodings() {
    let utf16: Vec<u8> = "Ubuntu-22.04\r\ndocker-desktop\r\n"
        .encode_utf16()
        .flat_map(|unit| unit.to_le_bytes())
        .collect();
    assert_eq!(
        decode_wsl_list(&utf16),
        vec!["Ubuntu-22.04", "docker-desktop"]
    );
    assert_eq!(
        decode_wsl_list(b"Ubuntu-22.04\ndocker-desktop\n"),
        vec!["Ubuntu-22.04", "docker-desktop"]
    );
    assert_eq!(decode_wsl_list(b""), Vec::<String>::new());
}

#[test]
fn validates_compose_projects_and_builds_arguments() {
    assert!(validate_compose_project("backend").is_ok());
    assert!(validate_compose_project("my-project_2").is_ok());
    assert!(validate_compose_project("").is_err());
    assert!(validate_compose_project("Backend").is_err());
    assert!(validate_compose_project("-backend").is_err());
    assert!(validate_compose_project("back end").is_err());
    assert!(validate_compose_project("back;end").is_err());
    assert!(validate_compose_file("C:\\project\\docker-compose.yml").is_ok());
    assert!(validate_compose_file("").is_err());
    assert!(validate_compose_file("bad\npath").is_err());

    let request = DockerComposeRequest {
        project: "backend".into(),
        working_dir: Some(r"C:\project".into()),
        file: Some(r"C:\project\docker-compose.yml".into()),
    };
    let local = DockerCli::Local(std::path::PathBuf::from("docker.exe"));
    let args = compose_cli_args(&request, &local, &["up", "--detach"]).unwrap();
    assert_eq!(
        args,
        vec![
            "compose".to_owned(),
            "--project-name".to_owned(),
            "backend".to_owned(),
            "--file".to_owned(),
            r"C:\project\docker-compose.yml".to_owned(),
            "up".to_owned(),
            "--detach".to_owned(),
        ]
    );
    let wsl = DockerCli::Wsl {
        distro: "Ubuntu-22.04".into(),
    };
    let wsl_args = compose_cli_args(&request, &wsl, &["down"]).unwrap();
    assert_eq!(wsl_args[0], "compose");
    assert_eq!(wsl_args[2], "backend");
    assert_eq!(wsl_args[4], "/mnt/c/project/docker-compose.yml");
    assert_eq!(wsl_args[5], "down");

    let prepared = prepare_compose_command(
        DockerComposeRequest {
            project: "backend".into(),
            working_dir: Some(r"C:\project".into()),
            file: None,
        },
        &wsl,
        &["up", "--detach"],
    )
    .unwrap();
    let script = prepared.stdin_data.unwrap();
    assert!(script.contains("cd '/mnt/c/project'"));
    assert!(script
        .contains("exec /usr/bin/docker 'compose' '--project-name' 'backend' 'up' '--detach'"));
}

#[test]
fn validates_container_creation_inputs() {
    assert!(validate_port_mapping("8080:80").is_ok());
    assert!(validate_port_mapping("127.0.0.1:8080:80/tcp").is_ok());
    assert!(validate_port_mapping("80").is_ok());
    assert!(validate_port_mapping("0:80").is_err());
    assert!(validate_port_mapping("70000:80").is_err());
    assert!(validate_port_mapping("abc:80").is_err());
    assert!(validate_port_mapping("8080:80/icmp").is_err());
    assert!(validate_port_mapping("").is_err());

    assert!(validate_volume_mount("/data:/var/lib/data").is_ok());
    assert!(validate_volume_mount("/data:/var/lib/data:ro").is_ok());
    assert!(validate_volume_mount("/data:/var/lib/data:rw").is_ok());
    assert!(validate_volume_mount("/data").is_err());
    assert!(validate_volume_mount("/data:/var/lib/data:xx").is_err());
    assert!(validate_volume_mount("/data:/var/lib/data:ro:extra").is_err());
    assert!(validate_volume_mount("").is_err());

    assert!(validate_environment_entry("NODE_ENV=production").is_ok());
    assert!(validate_environment_entry("PORT=8080").is_ok());
    assert!(validate_environment_entry("NO_EQUALS").is_err());
    assert!(validate_environment_entry("1PORT=8080").is_err());
    assert!(validate_environment_entry("BAD-KEY=1").is_err());
    assert!(validate_environment_entry("").is_err());

    assert!(validate_command_argument("nginx").is_ok());
    assert!(validate_command_argument("").is_err());
    assert!(validate_command_argument("bad\narg").is_err());
}

#[tokio::test]
async fn opens_wsl_tcp_socket_and_wraps_connect_errors() {
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let port = listener.local_addr().unwrap().port();
    let accept = tokio::spawn(async move {
        let _ = listener.accept().await;
    });
    let socket = open_socket(
        &DockerTransport::Wsl {
            distro: "Ubuntu-22.04".into(),
            port,
        },
        Duration::from_secs(1),
    )
    .await
    .unwrap();
    drop(socket);
    let _ = accept.await;

    let probe = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let closed_port = probe.local_addr().unwrap().port();
    drop(probe);
    let error = open_socket(
        &DockerTransport::Wsl {
            distro: "Ubuntu-22.04".into(),
            port: closed_port,
        },
        Duration::from_secs(1),
    )
    .await
    .err()
    .unwrap();
    assert!(error.contains(&format!("端口 {closed_port}")));
}

#[test]
fn validates_container_names() {
    assert!(validate_container_name("web").is_ok());
    assert!(validate_container_name("backend_web-1").is_ok());
    assert!(validate_container_name("web.1").is_ok());
    assert!(validate_container_name("").is_err());
    assert!(validate_container_name(" ").is_err());
    assert!(validate_container_name("-web").is_err());
    assert!(validate_container_name("_web").is_err());
    assert!(validate_container_name("web name").is_err());
    assert!(validate_container_name("web/name").is_err());
    assert!(validate_container_name("web;rm").is_err());
    assert!(validate_container_name(&"a".repeat(129)).is_err());
}

#[test]
fn summarizes_inspect_resource_limit_normalization() {
    let sample = json!({
        "Id": "a1b2c3d4e5f6",
        "HostConfig": {
            "NanoCpus": 1_500_000_000i64,
            "CpuQuota": 0,
            "CpuPeriod": 0,
            "CpuShares": -1,
            "Memory": 9_223_372_036_854_771_712i64,
            "MemorySwap": 9_223_372_036_854_771_712i64,
            "PidsLimit": -1
        }
    });
    let summary = summarize_docker_inspect(&sample);
    assert_eq!(summary["nanoCpus"], 1_500_000_000i64);
    assert_eq!(summary["cpuQuota"], 0);
    assert_eq!(summary["cpuShares"], 0);
    assert_eq!(summary["memoryLimit"], 0);
    assert_eq!(summary["memorySwap"], 0);
    assert_eq!(summary["pidsLimit"], 0);

    let cleared = json!({
        "Id": "a1b2c3d4e5f6",
        "HostConfig": {
            "NanoCpus": 1_500_000_000i64,
            "CpuQuota": -1,
            "CpuPeriod": 0,
            "Memory": 0,
            "MemorySwap": -1
        }
    });
    let summary = summarize_docker_inspect(&cleared);
    assert_eq!(summary["nanoCpus"], 0);
    assert_eq!(summary["cpuQuota"], 0);
    assert_eq!(summary["memorySwap"], 0);
}

#[test]
fn validates_container_resource_limits() {
    let limits = validate_container_resources(
        Some(1_500_000_000),
        Some(512),
        Some(536_870_912),
        Some(-1),
        Some(100),
    )
    .unwrap();
    assert_eq!(limits.nano_cpus, Some(1_500_000_000));
    assert_eq!(limits.cpu_shares, Some(512));
    assert_eq!(limits.memory, Some(536_870_912));
    assert_eq!(limits.memory_swap, Some(-1));
    assert_eq!(limits.pids_limit, Some(100));
    assert_eq!(
        validate_container_resources(Some(0), Some(0), Some(0), Some(0), Some(0)).unwrap(),
        ContainerResourceLimits {
            nano_cpus: None,
            cpu_shares: None,
            memory: None,
            memory_swap: None,
            pids_limit: None,
        }
    );

    assert!(validate_container_resources(Some(9_999_999), None, None, None, None).is_err());
    assert!(validate_container_resources(Some(-1), None, None, None, None).is_err());
    assert!(validate_container_resources(None, Some(262_145), None, None, None).is_err());
    assert!(validate_container_resources(None, None, Some(6_291_455), None, None).is_err());
    assert!(validate_container_resources(None, None, Some(6_291_456), None, None).is_ok());
    assert!(validate_container_resources(None, None, None, Some(1_048_576), None).is_err());
    assert!(validate_container_resources(None, None, None, Some(-1), None).is_err());
    assert!(
        validate_container_resources(None, None, Some(100_000_000), Some(50_000_000), None)
            .is_err()
    );
    assert!(
        validate_container_resources(None, None, Some(100_000_000), Some(100_000_000), None)
            .is_ok()
    );
    assert!(validate_container_resources(None, None, None, None, Some(-1)).is_err());
}

#[test]
fn validates_container_update_requests() {
    assert!(validate_update_request(&update_request(json!({}))).is_ok());
    assert!(validate_update_request(&update_request(json!({ "nanoCpus": 1_000_000_000 }))).is_ok());
    assert!(validate_update_request(&update_request(json!({ "nanoCpus": 0 }))).is_ok());
    assert!(validate_update_request(&update_request(json!({ "nanoCpus": 9_999_999 }))).is_err());
    assert!(validate_update_request(&update_request(json!({ "cpuShares": 262_145 }))).is_err());
    assert!(validate_update_request(&update_request(json!({ "cpuShares": 0 }))).is_err());
    assert!(validate_update_request(&update_request(json!({ "cpuShares": 1024 }))).is_ok());
    assert!(validate_update_request(&update_request(json!({ "memory": 1_048_576 }))).is_err());
    assert!(validate_update_request(&update_request(json!({ "memory": -1 }))).is_err());
    assert!(validate_update_request(&update_request(json!({
        "memory": 100_000_000,
        "memorySwap": 50_000_000
    })))
    .is_err());
    assert!(validate_update_request(&update_request(json!({ "memorySwap": 0 }))).is_err());
    assert!(validate_update_request(&update_request(json!({ "memorySwap": -1 }))).is_ok());
    assert!(validate_update_request(&update_request(json!({ "pidsLimit": -1 }))).is_err());
}

fn update_request(value: serde_json::Value) -> DockerUpdateRequest {
    serde_json::from_value(value).unwrap()
}

fn inspect_with_host_config(host_config: serde_json::Value) -> serde_json::Value {
    json!({ "HostConfig": host_config })
}

#[test]
fn builds_container_update_payloads_by_engine_mode() {
    let quota = inspect_with_host_config(json!({
        "CpuQuota": 150_000,
        "CpuPeriod": 100_000,
        "NanoCpus": 0,
        "CpuShares": 0,
        "Memory": 0,
        "MemorySwap": 0,
        "PidsLimit": 0
    }));
    let payload =
        build_container_update_payload(&update_request(json!({ "nanoCpus": 500_000_000 })), &quota)
            .unwrap()
            .unwrap();
    assert_eq!(payload["CpuQuota"], 50_000);
    assert_eq!(payload["CpuPeriod"], 100_000);
    assert!(payload.get("NanoCpus").is_none());

    let cleared_quota = inspect_with_host_config(json!({
        "CpuQuota": -1,
        "CpuPeriod": 100_000,
        "NanoCpus": 0
    }));
    let payload = build_container_update_payload(
        &update_request(json!({ "nanoCpus": 2_000_000_000i64 })),
        &cleared_quota,
    )
    .unwrap()
    .unwrap();
    assert_eq!(payload["CpuQuota"], 200_000);
    assert_eq!(payload["CpuPeriod"], 100_000);
    assert!(build_container_update_payload(
        &update_request(json!({ "nanoCpus": 0 })),
        &cleared_quota
    )
    .unwrap()
    .is_none());

    let nano = inspect_with_host_config(json!({
        "CpuQuota": 0,
        "CpuPeriod": 0,
        "NanoCpus": 1_000_000_000i64
    }));
    let payload = build_container_update_payload(
        &update_request(json!({ "nanoCpus": 1_500_000_000i64 })),
        &nano,
    )
    .unwrap()
    .unwrap();
    assert_eq!(payload["NanoCpus"], 1_500_000_000i64);
    let payload = build_container_update_payload(&update_request(json!({ "nanoCpus": 0 })), &nano)
        .unwrap()
        .unwrap();
    assert_eq!(payload["CpuQuota"], -1);

    let cleared_nano = inspect_with_host_config(json!({
        "CpuQuota": -1,
        "CpuPeriod": 0,
        "NanoCpus": 1_000_000_000i64
    }));
    assert!(build_container_update_payload(
        &update_request(json!({ "nanoCpus": 1_500_000_000i64 })),
        &cleared_nano
    )
    .is_err());
    assert!(build_container_update_payload(
        &update_request(json!({ "nanoCpus": 0 })),
        &cleared_nano
    )
    .unwrap()
    .is_none());

    let unlimited = inspect_with_host_config(json!({
        "CpuQuota": 0,
        "CpuPeriod": 0,
        "NanoCpus": 0,
        "CpuShares": 0,
        "Memory": 0,
        "MemorySwap": 0,
        "PidsLimit": 0
    }));
    let payload = build_container_update_payload(
        &update_request(json!({ "nanoCpus": 2_000_000_000i64 })),
        &unlimited,
    )
    .unwrap()
    .unwrap();
    assert_eq!(payload["NanoCpus"], 2_000_000_000i64);
    assert!(
        build_container_update_payload(&update_request(json!({ "nanoCpus": 0 })), &unlimited)
            .unwrap()
            .is_none()
    );

    let memory = inspect_with_host_config(json!({
        "Memory": 536_870_912,
        "MemorySwap": 1_073_741_824
    }));
    let payload = build_container_update_payload(
        &update_request(json!({ "memory": 268_435_456, "memorySwap": -1 })),
        &memory,
    )
    .unwrap()
    .unwrap();
    assert_eq!(payload["Memory"], 268_435_456);
    assert_eq!(payload["MemorySwap"], -1);
    let payload =
        build_container_update_payload(&update_request(json!({ "memory": 268_435_456 })), &memory)
            .unwrap()
            .unwrap();
    assert_eq!(payload["Memory"], 268_435_456);
    assert_eq!(payload["MemorySwap"], 1_073_741_824);
    let payload = build_container_update_payload(&update_request(json!({ "memory": 0 })), &memory)
        .unwrap()
        .unwrap();
    assert_eq!(payload["Memory"], 9_223_372_036_854_771_712i64);
    assert_eq!(payload["MemorySwap"], 9_223_372_036_854_771_712i64);
    assert!(build_container_update_payload(
        &update_request(json!({ "memorySwap": 268_435_456 })),
        &memory,
    )
    .is_err());
    let payload = build_container_update_payload(
        &update_request(json!({ "memorySwap": 1_610_612_736 })),
        &memory,
    )
    .unwrap()
    .unwrap();
    assert_eq!(payload["MemorySwap"], 1_610_612_736);
    assert!(payload.get("Memory").is_none());

    let cleared_memory = inspect_with_host_config(json!({
        "Memory": 9_223_372_036_854_771_712i64,
        "MemorySwap": 9_223_372_036_854_771_712i64
    }));
    assert!(build_container_update_payload(
        &update_request(json!({ "memory": 0 })),
        &cleared_memory
    )
    .unwrap()
    .is_none());
    assert!(build_container_update_payload(
        &update_request(json!({ "memorySwap": 268_435_456 })),
        &cleared_memory
    )
    .is_err());
    assert!(build_container_update_payload(
        &update_request(json!({ "memory": 0, "memorySwap": 1_048_576 })),
        &memory
    )
    .is_err());

    let payload = build_container_update_payload(
        &update_request(json!({ "cpuShares": 1024, "pidsLimit": 0 })),
        &unlimited,
    )
    .unwrap()
    .unwrap();
    assert_eq!(payload["CpuShares"], 1024);
    assert_eq!(payload["PidsLimit"], -1);
    assert!(
        build_container_update_payload(&update_request(json!({})), &unlimited)
            .unwrap()
            .is_none()
    );
}

#[test]
fn wsl_prepare_script_targets_loopback_only() {
    let script = wsl_prepare_script(false);
    assert!(script.contains("tcp://127.0.0.1:23750"));
    assert!(script.contains("apt-get install -y -qq docker.io"));
    assert!(script.contains("apt-get install -y -qq docker-compose-v2"));
    assert!(script.contains("/usr/bin/docker compose version"));
    assert!(!script.contains("0.0.0.0:23750"));
    assert!(!script.contains("__PORT__"));
    assert!(!script.contains("__FORCE__"));
    assert!(wsl_prepare_script(true).contains("need_restart=1"));
}

#[test]
fn wsl_build_script_quotes_paths_and_arguments() {
    let directory = tempfile::tempdir().unwrap();
    std::fs::write(directory.path().join("Dockerfile"), "FROM scratch\n").unwrap();
    let prepared = prepare_build_command(
        DockerBuildRequest {
            context: directory.path().to_string_lossy().into_owned(),
            dockerfile: Some("Dockerfile".into()),
            tag: Some("demo:1".into()),
            build_args: Some(vec!["A=1".into()]),
            no_cache: Some(true),
            target: None,
        },
        &DockerCli::Wsl {
            distro: "Ubuntu-22.04".into(),
        },
    )
    .unwrap();
    let script = prepared
        .stdin_data
        .expect("wsl build should feed script via stdin");
    assert!(script.starts_with("exec /usr/bin/docker 'build' "));
    assert!(script.contains("'--tag' 'demo:1'"));
    assert!(script.contains("'--build-arg' 'A=1'"));
    assert!(script.contains("'--no-cache'"));
    assert!(script.contains("'/mnt/"));
    assert_eq!(shell_quote("a'b c"), "'a'\\''b c'");
}

#[test]
fn filters_wsl_localhost_proxy_warning() {
    let warning = "wsl: 检测到 localhost 代理配置，但未镜像到 WSL。\nreal output";
    let decoded = decode_wsl_bytes(warning.as_bytes());
    assert_eq!(decoded, "real output");
    let utf16: Vec<u8> = "wsl: localhost proxy warning for WSL\r\nready\r\n"
        .encode_utf16()
        .flat_map(|unit| unit.to_le_bytes())
        .collect();
    assert_eq!(decode_wsl_bytes(&utf16), "ready");
    assert!(is_wsl_proxy_warning(
        "wsl: 检测到 localhost 代理配置，但未镜像到 WSL。"
    ));
    assert!(!is_wsl_proxy_warning("docker build output"));
    assert!(!is_wsl_proxy_warning("wsl: other warning"));
}

#[tokio::test]
#[cfg(feature = "live-tests")]
async fn smoke_wsl_engine_ping() {
    let state = DockerState::default();
    let connection = wsl_connection(&state, None).await.unwrap();
    println!(
        "wsl engine {} api {:?} transport {}",
        connection.server_version, connection.api_version, connection.endpoint
    );
    assert!(matches!(connection.transport, DockerTransport::Wsl { .. }));
    let info: Value = connection.get_json("/info", &[]).await.unwrap();
    assert_eq!(info["OSType"], "linux");
    let containers: Vec<RawContainer> = connection
        .get_json("/containers/json", &[("all", "true"), ("limit", "10")])
        .await
        .unwrap();
    println!("wsl containers {}", containers.len());
}

#[test]
fn resolves_executable_docker_cli_for_pty() {
    let program = docker_cli();
    if cfg!(windows) {
        assert_eq!(
            program.file_name().and_then(|name| name.to_str()),
            Some("docker.exe")
        );
    } else {
        assert_eq!(
            program.file_name().and_then(|name| name.to_str()),
            Some("docker")
        );
    }
}

#[test]
fn event_task_spawns_from_sync_command_context() {
    // start_docker_events is a sync command running on the main thread without a Tokio reactor.
    let (sender, receiver) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        tauri::async_runtime::spawn(async move {
            let _ = sender.send(());
        });
    })
    .join()
    .unwrap();
    receiver
        .recv_timeout(Duration::from_secs(2))
        .expect("event task should spawn without an existing Tokio context");
}

#[test]
fn summarizes_docker_events_and_skips_terminal_noise() {
    let event = json!({
        "Type": "container",
        "Action": "start",
        "time": 1_700_000_000,
        "Actor": {
            "ID": "abc123",
            "Attributes": {
                "name": "web",
                "image": "nginx:latest",
                "com.docker.compose.project": "backend"
            }
        }
    });
    assert_eq!(
        summarize_docker_event(&event).unwrap(),
        json!({
            "type": "container",
            "action": "start",
            "id": "abc123",
            "name": "web",
            "image": "nginx:latest",
            "project": "backend",
            "time": 1_700_000_000,
        })
    );
    assert!(summarize_docker_event(&json!({
        "Type": "container",
        "Action": "exec_start",
        "Actor": { "ID": "abc123" }
    }))
    .is_none());
    assert!(summarize_docker_event(&json!({ "Type": "container", "Action": "resize" })).is_none());
    assert!(summarize_docker_event(&json!({ "Action": "" })).is_none());
}

#[tokio::test]
async fn log_chunks_wait_for_notification_and_cancellation() {
    let session = Arc::new(LogSession {
        buffer: StdMutex::new(LogSessionBuffer {
            text: String::new(),
            truncated: false,
            finished: false,
            error: None,
        }),
        notify: Notify::new(),
        cancelled: CancellationToken::new(),
    });
    let reader = session.clone();
    let pending =
        tokio::spawn(async move { read_log_chunk(&reader, Duration::from_secs(2)).await });
    tokio::time::sleep(Duration::from_millis(30)).await;
    update_log_session(&session, |buffer| append_log_text(buffer, "line\n"));
    let chunk = pending.await.unwrap();
    assert_eq!(chunk.text, "line\n");
    assert!(!chunk.finished);

    let heartbeat = read_log_chunk(&session, Duration::from_millis(20)).await;
    assert!(heartbeat.text.is_empty());
    assert!(!heartbeat.finished);

    update_log_session(&session, |buffer| buffer.finished = true);
    let finished = read_log_chunk(&session, Duration::from_millis(20)).await;
    assert!(finished.finished);

    let waiting = Arc::new(LogSession {
        buffer: StdMutex::new(LogSessionBuffer {
            text: String::new(),
            truncated: false,
            finished: false,
            error: None,
        }),
        notify: Notify::new(),
        cancelled: CancellationToken::new(),
    });
    let waiting_reader = waiting.clone();
    let pending =
        tokio::spawn(async move { read_log_chunk(&waiting_reader, Duration::from_secs(5)).await });
    tokio::time::sleep(Duration::from_millis(20)).await;
    waiting.cancelled.cancel();
    let cancelled = pending.await.unwrap();
    assert!(cancelled.finished);
    assert!(cancelled.text.is_empty());
}

#[test]
fn rejects_trailing_separators_in_image_reference() {
    assert!(validate_image_reference("nginx:").is_err());
    assert!(validate_image_reference("nginx@").is_err());
    assert!(validate_image_reference("nginx:latest").is_ok());
}

/// The image tag endpoint only honours `repo` and `tag` when they are query parameters.
#[test]
fn summarizes_prune_with_readable_space() {
    let images = json!({ "ImagesDeleted": [{ "Deleted": "sha256:a" }, { "Deleted": "sha256:b" }], "SpaceReclaimed": 1048576 });
    assert_eq!(
        summarize_prune(&images, "镜像"),
        "已清理 2 个镜像，释放 1.0 MB。"
    );
    let containers = json!({ "ContainersDeleted": ["c1"], "SpaceReclaimed": 0 });
    assert_eq!(
        summarize_prune(&containers, "容器"),
        "已清理 1 个容器，释放 0 B。"
    );
    let volumes = json!({ "VolumesDeleted": ["v1", "v2"], "SpaceReclaimed": 2048 });
    assert_eq!(
        summarize_prune(&volumes, "数据卷"),
        "已清理 2 个数据卷，释放 2.0 KB。"
    );
    let networks = json!({ "NetworksDeleted": ["n1"] });
    assert_eq!(
        summarize_prune(&networks, "网络"),
        "已清理 1 个网络，释放 0 B。"
    );
    let build_cache = json!({ "CachesDeleted": ["c1", "c2", "c3"], "SpaceReclaimed": 4096 });
    assert_eq!(
        summarize_prune(&build_cache, "构建缓存"),
        "已清理 3 个构建缓存，释放 4.0 KB。"
    );
    let empty = json!({});
    assert_eq!(
        summarize_prune(&empty, "镜像"),
        "已清理 0 个镜像，释放 0 B。"
    );
    assert_eq!(format_bytes(512), "512 B");
    assert_eq!(format_bytes(1536), "1.5 KB");
    assert_eq!(format_bytes(1073741824), "1.0 GB");
}

#[test]
fn builds_image_tag_query_parameters() {
    assert_eq!(
        image_tag_query("my-registry/app", Some("v2")),
        vec![("repo", "my-registry/app"), ("tag", "v2")]
    );
    assert_eq!(
        image_tag_query("my-registry/app", None),
        vec![("repo", "my-registry/app")]
    );
}

#[cfg(windows)]
#[tokio::test]
async fn collects_build_output_and_supports_cancellation() {
    let mut command = Command::new("powershell.exe");
    command.args([
        "-NoProfile",
        "-Command",
        "Write-Output 'build-out'; [Console]::Error.WriteLine('build-err')",
    ]);
    let result = run_build_command(
        command,
        None,
        Duration::from_secs(20),
        None,
        &CancellationToken::new(),
    )
    .await
    .unwrap();
    assert!(result.success);
    assert!(result.output.contains("build-out"));
    assert!(result.output.contains("build-err"));

    let mut slow = Command::new("powershell.exe");
    slow.args(["-NoProfile", "-Command", "Start-Sleep -Seconds 30"]);
    let token = CancellationToken::new();
    let cancel = token.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(200)).await;
        cancel.cancel();
    });
    let error = run_build_command(slow, None, Duration::from_secs(20), None, &token)
        .await
        .unwrap_err();
    assert_eq!(error, "已取消构建镜像");
}

#[test]
fn normalizes_log_tails_and_relative_times() {
    assert_eq!(normalize_log_tail(None), 200);
    assert_eq!(normalize_log_tail(Some(5)), 10);
    assert_eq!(normalize_log_tail(Some(9999)), 2000);
    assert_eq!(relative_time(100, 130), "30 秒前");
    assert_eq!(relative_time(100, 100 + 7200), "2 小时前");
    assert_eq!(relative_time(100, 100 + 3 * 86_400), "3 天前");
}

#[cfg(feature = "live-tests")]
async fn local_connection() -> DockerConnection {
    for (raw, source) in endpoint_candidates(None) {
        if let Ok(transport) = parse_transport(&raw) {
            if let Ok(mut connection) = negotiate(&transport).await {
                connection.source = source;
                return connection;
            }
        }
    }
    panic!("未找到可用的本地 Docker 引擎");
}

#[tokio::test]
#[cfg(feature = "live-tests")]
async fn smoke_local_engine_read_only() {
    let connection = local_connection().await;
    let containers: Vec<RawContainer> = connection
        .get_json("/containers/json", &[("all", "true"), ("limit", "5")])
        .await
        .unwrap();
    let images: Vec<RawImage> = connection.get_json("/images/json", &[]).await.unwrap();
    let networks: Vec<RawNetwork> = connection.get_json("/networks", &[]).await.unwrap();
    let volumes: RawVolumeList = connection.get_json("/volumes", &[]).await.unwrap();
    let info: Value = connection.get_json("/info", &[]).await.unwrap();
    assert!(!info.is_null());
    let _ = volumes;
    println!(
        "engine {} api {:?} containers {} images {} networks {}",
        connection.server_version,
        connection.api_version,
        containers.len(),
        images.len(),
        networks.len()
    );
    if let Some(container) = containers.iter().find(|item| item.state == "running") {
        validate_container_id(&container.id).unwrap();
        let inspect: Value = connection
            .get_json(&format!("/containers/{}/json", container.id), &[])
            .await
            .unwrap();
        assert_eq!(summarize_docker_inspect(&inspect)["id"], container.id);
        let stats: RawStats = connection
            .get_json(
                &format!("/containers/{}/stats", container.id),
                &[("stream", "false")],
            )
            .await
            .unwrap();
        println!("cpu {}%", summarize_stats(&stats).cpu_percent);
        let body = connection
            .open_stream(
                Method::GET,
                &format!("/containers/{}/logs", container.id),
                &[
                    ("follow", "false"),
                    ("stdout", "true"),
                    ("stderr", "true"),
                    ("timestamps", "true"),
                    ("tail", "5"),
                ],
                STREAM_OPEN_TIMEOUT,
            )
            .await
            .unwrap();
        let bytes = collect_body(body, REQUEST_TIMEOUT).await.unwrap();
        println!("logs {} bytes", bytes.len());
        let mut stream = connection
            .open_stream(
                Method::GET,
                &format!("/containers/{}/logs", container.id),
                &[
                    ("follow", "false"),
                    ("stdout", "true"),
                    ("stderr", "true"),
                    ("timestamps", "true"),
                    ("tail", "5"),
                ],
                STREAM_OPEN_TIMEOUT,
            )
            .await
            .unwrap();
        let mut streamed = 0usize;
        let mut frames = 0usize;
        while let Some(frame) = stream.frame().await {
            let frame = frame.unwrap();
            if let Some(data) = frame.data_ref() {
                streamed += data.len();
                frames += 1;
            }
        }
        assert_eq!(streamed, bytes.len());
        println!("stream frames {frames} / {streamed} bytes");
    }
    let _ = connection
        .get_json_timeout::<RawDiskUsage>("/system/df", &[], Duration::from_secs(30))
        .await;
}

#[tokio::test]
#[cfg(feature = "live-tests")]
async fn smoke_local_engine_build_image() {
    let directory = tempfile::tempdir().unwrap();
    std::fs::write(
        directory.path().join("Dockerfile"),
        "FROM scratch\nLABEL ybox.smoke=true\n",
    )
    .unwrap();
    let suffix = Uuid::new_v4().simple().to_string();
    let tag = format!("ybox-smoke-build:{suffix}");
    let prepared = prepare_build_command(
        DockerBuildRequest {
            context: directory.path().to_string_lossy().into_owned(),
            dockerfile: Some("Dockerfile".into()),
            tag: Some(tag.clone()),
            build_args: Some(vec!["SMOKE=1".into()]),
            no_cache: Some(true),
            target: None,
        },
        &DockerCli::Local(docker_cli()),
    )
    .unwrap();
    let result = run_build_command(
        prepared.command,
        prepared.stdin_data,
        Duration::from_secs(600),
        None,
        &CancellationToken::new(),
    )
    .await
    .unwrap();
    assert!(result.success, "{}", result.output);
    println!("build output: {}", result.output);
    let connection = local_connection().await;
    connection
        .delete(&format!("/images/{tag}"), &[])
        .await
        .unwrap();
}

#[tokio::test]
#[cfg(feature = "live-tests")]
async fn smoke_local_engine_temp_volume_and_network() {
    let connection = local_connection().await;
    let suffix = Uuid::new_v4().simple().to_string();
    let volume = format!("ybox-smoke-{suffix}");
    let network = format!("ybox-smoke-{suffix}");
    let volume_name = validate_volume_name(&volume).unwrap();
    let response = connection
        .post_json(
            "/volumes/create",
            json!({ "Name": volume_name, "Driver": "local" }),
        )
        .await
        .unwrap();
    assert_eq!(response["Name"], volume);
    let volume_list: RawVolumeList = connection.get_json("/volumes", &[]).await.unwrap();
    assert!(volume_list
        .volumes
        .unwrap_or_default()
        .iter()
        .any(|item| item.name == volume));
    connection
        .delete(&format!("/volumes/{volume}"), &[])
        .await
        .unwrap();

    let network_name = validate_network_name(&network).unwrap();
    let response = connection
        .post_json(
            "/networks/create",
            json!({
                "Name": network_name,
                "Driver": "bridge",
                "Internal": false,
                "CheckDuplicate": true
            }),
        )
        .await
        .unwrap();
    let id = response["Id"].as_str().unwrap().to_owned();
    validate_hex_id(&id, "网络").unwrap();
    connection
        .delete(&format!("/networks/{id}"), &[])
        .await
        .unwrap();
}
