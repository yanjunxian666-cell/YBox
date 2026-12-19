use super::{sftp_host, SshEndpoint};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{io, net::IpAddr, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    time::timeout,
};

async fn socks(
    stream: &mut TcpStream,
    host: &str,
    port: u16,
    user: &str,
    password: &str,
) -> io::Result<()> {
    let method = if user.is_empty() { 0 } else { 2 };
    stream.write_all(&[5, 1, method]).await?;
    let mut reply = [0; 2];
    stream.read_exact(&mut reply).await?;
    if reply != [5, method] {
        return Err(io::Error::other("SOCKS5 不支持此认证方式"));
    }
    if method == 2 {
        let mut auth = vec![1, user.len() as u8];
        auth.extend(user.as_bytes());
        auth.push(password.len() as u8);
        auth.extend(password.as_bytes());
        stream.write_all(&auth).await?;
        stream.read_exact(&mut reply).await?;
        if reply != [1, 0] {
            return Err(io::Error::other("SOCKS5 认证失败"));
        }
    }
    let mut req = vec![5, 1, 0];
    match host.parse::<IpAddr>() {
        Ok(IpAddr::V4(ip)) => {
            req.push(1);
            req.extend(ip.octets())
        }
        Ok(IpAddr::V6(ip)) => {
            req.push(4);
            req.extend(ip.octets())
        }
        Err(_) => {
            req.extend([3, host.len() as u8]);
            req.extend(host.as_bytes())
        }
    }
    req.extend(port.to_be_bytes());
    stream.write_all(&req).await?;
    let mut header = [0; 4];
    stream.read_exact(&mut header).await?;
    if header[..3] != [5, 0, 0] {
        return Err(io::Error::other("SOCKS5 无法连接目标"));
    }
    let len = match header[3] {
        1 => 4,
        4 => 16,
        3 => stream.read_u8().await? as usize,
        _ => return Err(io::Error::other("无效的 SOCKS5 地址")),
    };
    stream.read_exact(&mut vec![0; len + 2]).await?;
    Ok(())
}

async fn connect(server: &SshEndpoint, password: &str) -> io::Result<TcpStream> {
    let o = &server.options;
    let mut stream = TcpStream::connect((o.proxy_host.as_str(), o.proxy_port)).await?;
    if o.proxy == "socks5" {
        socks(
            &mut stream,
            &server.host,
            server.port,
            &o.proxy_user,
            password,
        )
        .await?;
    } else {
        let addr = format!("{}:{}", sftp_host(&server.host), server.port);
        let mut request = format!("CONNECT {addr} HTTP/1.1\r\nHost: {addr}\r\n");
        if !o.proxy_user.is_empty() {
            let auth = STANDARD.encode(format!("{}:{password}", o.proxy_user));
            request.push_str(&format!("Proxy-Authorization: Basic {auth}\r\n"));
        }
        stream
            .write_all(format!("{request}\r\n").as_bytes())
            .await?;
        let mut header = Vec::new();
        while !header.ends_with(b"\r\n\r\n") {
            if header.len() >= 16384 {
                return Err(io::Error::other("代理响应头过大"));
            }
            header.push(stream.read_u8().await?);
        }
        if header.split(|&b| b == b' ').nth(1) != Some(b"200".as_slice()) {
            return Err(io::Error::other("HTTP 代理拒绝连接，请检查账号和目标"));
        }
    }
    Ok(stream)
}

// OpenSSH connects once via loopback. HostKeyAlias retains the original known_hosts identity.
pub(super) async fn relay(server: &SshEndpoint, password: &str) -> Result<u16, String> {
    let mut remote = timeout(
        Duration::from_secs(server.options.proxy_timeout),
        connect(server, password),
    )
    .await
    .map_err(|_| "代理连接超时")?
    .map_err(|e| format!("代理连接失败：{e}"))?;
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    tokio::spawn(async move {
        if let Ok(Ok((mut local, _))) = timeout(Duration::from_secs(15), listener.accept()).await {
            drop(listener);
            let _ = tokio::io::copy_bidirectional(&mut local, &mut remote).await;
        }
    });
    Ok(port)
}
