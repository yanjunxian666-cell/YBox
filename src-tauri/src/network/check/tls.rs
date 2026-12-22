use super::target::*;
use super::types::*;
use chrono::{DateTime, NaiveDate, TimeZone, Utc};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::client::WebPkiServerVerifier;
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{DigitallySignedStruct, ProtocolVersion, SignatureScheme};
use std::fmt;
use std::net::{IpAddr, Ipv4Addr};
use std::str::FromStr;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::time::timeout;

#[allow(deprecated)]
pub(super) fn ensure_crypto_provider() {
    static ONCE: OnceLock<()> = OnceLock::new();
    ONCE.get_or_init(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
}

pub(super) fn tls_verify_error(error: &rustls::Error) -> String {
    use rustls::CertificateError;
    match error {
        rustls::Error::InvalidCertificate(cert_error) => match cert_error {
            CertificateError::Expired | CertificateError::ExpiredContext { .. } => {
                "证书已过期".into()
            }
            CertificateError::NotValidYet | CertificateError::NotValidYetContext { .. } => {
                "证书尚未生效".into()
            }
            CertificateError::NotValidForName | CertificateError::NotValidForNameContext { .. } => {
                "证书域名不匹配".into()
            }
            CertificateError::UnknownIssuer => "证书颁发者不受信任".into(),
            CertificateError::Revoked => "证书已被吊销".into(),
            CertificateError::BadSignature => "证书签名无效".into(),
            CertificateError::BadEncoding => "证书编码无效".into(),
            _ => "证书无效".into(),
        },
        _ => "证书校验失败".into(),
    }
}

pub(super) struct RecordingVerifier {
    inner: Arc<WebPkiServerVerifier>,
    result: Arc<Mutex<Option<Result<(), String>>>>,
}

impl fmt::Debug for RecordingVerifier {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("RecordingVerifier")
    }
}

impl ServerCertVerifier for RecordingVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        intermediates: &[CertificateDer<'_>],
        server_name: &ServerName<'_>,
        ocsp_response: &[u8],
        now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        let outcome = self.inner.verify_server_cert(
            end_entity,
            intermediates,
            server_name,
            ocsp_response,
            now,
        );
        if let Ok(mut slot) = self.result.lock() {
            *slot = Some(match &outcome {
                Ok(_) => Ok(()),
                Err(error) => Err(tls_verify_error(error)),
            });
        }
        // 始终继续握手，以便读取证书、协议版本与加密套件；校验结果单独记录。
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        self.inner.verify_tls12_signature(message, cert, dss)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        self.inner.verify_tls13_signature(message, cert, dss)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.inner.supported_verify_schemes()
    }
}

pub(super) struct DerReader<'a> {
    data: &'a [u8],
    pos: usize,
}

impl<'a> DerReader<'a> {
    pub(super) fn new(data: &'a [u8]) -> Self {
        Self { data, pos: 0 }
    }

    pub(super) fn read_tlv(&mut self) -> Option<(u8, &'a [u8])> {
        let tag = *self.data.get(self.pos)?;
        self.pos += 1;
        let first = *self.data.get(self.pos)?;
        self.pos += 1;
        let len = if first & 0x80 == 0 {
            first as usize
        } else {
            let count = (first & 0x7F) as usize;
            if count == 0 || count > 4 {
                return None;
            }
            let mut value = 0usize;
            for _ in 0..count {
                value = (value << 8) | *self.data.get(self.pos)? as usize;
                self.pos += 1;
            }
            value
        };
        let end = self.pos.checked_add(len)?;
        let slice = self.data.get(self.pos..end)?;
        self.pos = end;
        Some((tag, slice))
    }

    pub(super) fn peek_tag(&self) -> Option<u8> {
        self.data.get(self.pos).copied()
    }
}

pub(super) struct X509Summary {
    pub(super) subject: Option<String>,
    pub(super) issuer: Option<String>,
    pub(super) valid_from: Option<String>,
    pub(super) valid_to: Option<String>,
    pub(super) not_after: Option<DateTime<Utc>>,
    pub(super) sans: Vec<String>,
}

pub(super) fn decode_asn1_string(tag: u8, bytes: &[u8]) -> Option<String> {
    match tag {
        0x0C | 0x13 | 0x16 | 0x1A => Some(String::from_utf8_lossy(bytes).into_owned()),
        0x14 => Some(bytes.iter().map(|byte| *byte as char).collect()),
        0x1E => {
            let units: Vec<u16> = bytes
                .as_chunks::<2>()
                .0
                .iter()
                .map(|pair| u16::from_be_bytes([pair[0], pair[1]]))
                .collect();
            Some(String::from_utf16_lossy(&units))
        }
        _ => Some(String::from_utf8_lossy(bytes).into_owned()),
    }
}

pub(super) fn parse_x509_name(raw: &[u8]) -> Option<String> {
    let mut reader = DerReader::new(raw);
    let mut parts = Vec::new();
    while let Some((tag, set_raw)) = reader.read_tlv() {
        if tag != 0x31 {
            continue;
        }
        let mut set = DerReader::new(set_raw);
        while let Some((seq_tag, seq_raw)) = set.read_tlv() {
            if seq_tag != 0x30 {
                continue;
            }
            let mut attr = DerReader::new(seq_raw);
            let Some((oid_tag, oid)) = attr.read_tlv() else {
                continue;
            };
            if oid_tag != 0x06 {
                continue;
            }
            let Some((value_tag, value_raw)) = attr.read_tlv() else {
                continue;
            };
            let label = match oid {
                [0x55, 0x04, 0x03] => "CN",
                [0x55, 0x04, 0x06] => "C",
                [0x55, 0x04, 0x07] => "L",
                [0x55, 0x04, 0x08] => "ST",
                [0x55, 0x04, 0x0A] => "O",
                [0x55, 0x04, 0x0B] => "OU",
                _ => continue,
            };
            let Some(value) = decode_asn1_string(value_tag, value_raw) else {
                continue;
            };
            let value = value.trim();
            if !value.is_empty() {
                parts.push(format!("{label}={value}"));
            }
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join(", "))
    }
}

pub(super) fn parse_asn1_time(tag: u8, bytes: &[u8]) -> Option<DateTime<Utc>> {
    let text = std::str::from_utf8(bytes).ok()?.trim_end_matches('Z');
    let (year, rest) = match tag {
        0x17 => {
            if text.len() < 12 {
                return None;
            }
            let yy: i32 = text[0..2].parse().ok()?;
            let year = if yy >= 50 { 1900 + yy } else { 2000 + yy };
            (year, &text[2..])
        }
        0x18 => {
            if text.len() < 14 {
                return None;
            }
            let year: i32 = text[0..4].parse().ok()?;
            (year, &text[4..])
        }
        _ => return None,
    };
    if rest.len() < 10 {
        return None;
    }
    let month: u32 = rest[0..2].parse().ok()?;
    let day: u32 = rest[2..4].parse().ok()?;
    let hour: u32 = rest[4..6].parse().ok()?;
    let minute: u32 = rest[6..8].parse().ok()?;
    let second: u32 = rest[8..10].parse().ok()?;
    let naive = NaiveDate::from_ymd_opt(year, month, day)?.and_hms_opt(hour, minute, second)?;
    Some(Utc.from_utc_datetime(&naive))
}

pub(super) fn format_cert_date(value: &DateTime<Utc>) -> String {
    format!("{} GMT", value.format("%Y-%m-%d %H:%M:%S"))
}

pub(super) fn parse_x509_validity(raw: &[u8]) -> (Option<DateTime<Utc>>, Option<DateTime<Utc>>) {
    let mut reader = DerReader::new(raw);
    let not_before = reader
        .read_tlv()
        .and_then(|(tag, value)| parse_asn1_time(tag, value));
    let not_after = reader
        .read_tlv()
        .and_then(|(tag, value)| parse_asn1_time(tag, value));
    (not_before, not_after)
}

pub(super) fn parse_san_extension(value: &[u8], out: &mut Vec<String>) {
    let mut seq = DerReader::new(value);
    let Some((0x30, names_raw)) = seq.read_tlv() else {
        return;
    };
    let mut names = DerReader::new(names_raw);
    while let Some((tag, data)) = names.read_tlv() {
        match tag {
            0x82 => {
                let name = String::from_utf8_lossy(data).trim().to_owned();
                if !name.is_empty() && !out.contains(&name) {
                    out.push(name);
                }
            }
            0x87 => {
                let ip = match data.len() {
                    4 => Some(IpAddr::from(Ipv4Addr::new(
                        data[0], data[1], data[2], data[3],
                    ))),
                    16 => {
                        let mut bytes = [0u8; 16];
                        bytes.copy_from_slice(data);
                        Some(IpAddr::from(bytes))
                    }
                    _ => None,
                };
                if let Some(ip) = ip {
                    let text = ip.to_string();
                    if !out.contains(&text) {
                        out.push(text);
                    }
                }
            }
            _ => {}
        }
    }
}

pub(super) fn parse_x509_summary(der: &[u8]) -> Option<X509Summary> {
    let mut outer = DerReader::new(der);
    let (tag, cert_body) = outer.read_tlv()?;
    if tag != 0x30 {
        return None;
    }
    let mut cert = DerReader::new(cert_body);
    let (tag, tbs) = cert.read_tlv()?;
    if tag != 0x30 {
        return None;
    }
    let mut reader = DerReader::new(tbs);
    let (mut tag, mut value) = reader.read_tlv()?;
    if tag == 0xA0 {
        let next = reader.read_tlv()?;
        tag = next.0;
        value = next.1;
    }
    if tag != 0x02 {
        return None;
    }
    let _ = value;
    let _signature_algorithm = reader.read_tlv()?;
    let (issuer_tag, issuer_raw) = reader.read_tlv()?;
    if issuer_tag != 0x30 {
        return None;
    }
    let issuer = parse_x509_name(issuer_raw);
    let (validity_tag, validity_raw) = reader.read_tlv()?;
    if validity_tag != 0x30 {
        return None;
    }
    let (not_before, not_after) = parse_x509_validity(validity_raw);
    let (subject_tag, subject_raw) = reader.read_tlv()?;
    if subject_tag != 0x30 {
        return None;
    }
    let subject = parse_x509_name(subject_raw);
    let _subject_public_key = reader.read_tlv()?;
    let mut sans = Vec::new();
    while let Some((field_tag, field_value)) = reader.read_tlv() {
        if field_tag != 0xA3 {
            continue;
        }
        let mut wrapper = DerReader::new(field_value);
        let Some((0x30, extensions_raw)) = wrapper.read_tlv() else {
            continue;
        };
        let mut extensions = DerReader::new(extensions_raw);
        while let Some((0x30, extension_raw)) = extensions.read_tlv() {
            let mut fields = DerReader::new(extension_raw);
            let Some((0x06, oid)) = fields.read_tlv() else {
                continue;
            };
            if fields.peek_tag() == Some(0x01) {
                let _ = fields.read_tlv();
            }
            let Some((0x04, extension_value)) = fields.read_tlv() else {
                continue;
            };
            if oid == [0x55, 0x1D, 0x11] {
                parse_san_extension(extension_value, &mut sans);
            }
        }
    }
    Some(X509Summary {
        subject,
        issuer,
        valid_from: not_before.as_ref().map(format_cert_date),
        valid_to: not_after.as_ref().map(format_cert_date),
        not_after,
        sans,
    })
}

pub(super) fn san_matches(server_name: &str, sans: &[String]) -> bool {
    let target = server_name
        .trim()
        .trim_end_matches('.')
        .to_ascii_lowercase();
    if let Ok(ip) = IpAddr::from_str(&target) {
        return sans.iter().any(|san| {
            IpAddr::from_str(san.trim())
                .map(|value| value == ip)
                .unwrap_or(false)
        });
    }
    sans.iter().any(|san| {
        let pattern = san.trim().trim_end_matches('.').to_ascii_lowercase();
        if pattern == target {
            return true;
        }
        if let Some(suffix) = pattern.strip_prefix("*.") {
            if let Some((label, rest)) = target.split_once('.') {
                return !label.is_empty() && rest == suffix;
            }
        }
        false
    })
}

pub(super) fn cipher_label(suite: rustls::CipherSuite) -> String {
    let raw = format!("{suite:?}");
    if let Some(rest) = raw.strip_prefix("TLS13_") {
        format!("TLS_{rest}")
    } else {
        raw
    }
}

pub(super) fn protocol_label(version: ProtocolVersion) -> String {
    match version {
        ProtocolVersion::TLSv1_3 => "TLS 1.3",
        ProtocolVersion::TLSv1_2 => "TLS 1.2",
        ProtocolVersion::TLSv1_1 => "TLS 1.1",
        ProtocolVersion::TLSv1_0 => "TLS 1.0",
        _ => "TLS",
    }
    .to_owned()
}

pub(super) fn tls_handshake_error(error: &std::io::Error) -> String {
    use std::io::ErrorKind;
    match error.kind() {
        ErrorKind::ConnectionRefused => "连接被拒绝".into(),
        ErrorKind::TimedOut | ErrorKind::WouldBlock => "TLS 握手超时".into(),
        ErrorKind::UnexpectedEof | ErrorKind::ConnectionReset | ErrorKind::ConnectionAborted => {
            "连接被对方关闭".into()
        }
        _ => {
            let raw = error.to_string();
            if raw.contains("timed out") {
                "TLS 握手超时".into()
            } else {
                format!("TLS 握手失败：{raw}")
            }
        }
    }
}

pub(super) async fn tls_connect(
    connect_ip: Option<IpAddr>,
    connect_host: &str,
    port: u16,
    server_name: &str,
) -> TlsInfo {
    ensure_crypto_provider();
    let server_name_owned = match ServerName::try_from(server_name.to_owned()) {
        Ok(name) => name,
        Err(_) => {
            return TlsInfo {
                message: Some("SNI 或目标主机名无效".into()),
                ..Default::default()
            };
        }
    };
    let stream = match match connect_ip {
        Some(ip) => tokio::net::TcpStream::connect((ip, port)).await,
        None => tokio::net::TcpStream::connect((connect_host, port)).await,
    } {
        Ok(stream) => stream,
        Err(error) => {
            return TlsInfo {
                message: Some(tcp_message(&error)),
                ..Default::default()
            }
        }
    };
    let mut roots = rustls::RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let verify_result: Arc<Mutex<Option<Result<(), String>>>> = Arc::new(Mutex::new(None));
    let inner = match WebPkiServerVerifier::builder(Arc::new(roots)).build() {
        Ok(verifier) => verifier,
        Err(error) => {
            return TlsInfo {
                message: Some(format!("初始化 TLS 校验器失败：{error}")),
                ..Default::default()
            };
        }
    };
    let verifier = Arc::new(RecordingVerifier {
        inner,
        result: verify_result.clone(),
    });
    let config = rustls::ClientConfig::builder()
        .dangerous()
        .with_custom_certificate_verifier(verifier)
        .with_no_client_auth();
    let handshake_started = Instant::now();
    let socket = match tokio_rustls::TlsConnector::from(Arc::new(config))
        .connect(server_name_owned, stream)
        .await
    {
        Ok(socket) => socket,
        Err(error) => {
            return TlsInfo {
                message: Some(tls_handshake_error(&error)),
                verify_ok: Some(false),
                ..Default::default()
            }
        }
    };
    let connection = socket.get_ref().1;
    let handshake_ms = Some(round_ms(handshake_started.elapsed()));
    let protocol = connection.protocol_version().map(protocol_label);
    let cipher = connection
        .negotiated_cipher_suite()
        .map(|suite| cipher_label(suite.suite()));
    let peer_certs: Vec<CertificateDer<'static>> = connection
        .peer_certificates()
        .map(|certs| certs.to_vec())
        .unwrap_or_default();
    let recorded = verify_result.lock().ok().and_then(|guard| guard.clone());
    let verify_ok = recorded.as_ref().map(|result| result.is_ok());
    let verify_message = match &recorded {
        Some(Err(message)) => Some(format!("TLS 证书校验失败：{message}")),
        _ => None,
    };

    let parsed_certs: Vec<X509Summary> = peer_certs
        .iter()
        .filter_map(|der| parse_x509_summary(der.as_ref()))
        .collect();
    let leaf = parsed_certs.first();
    let subject = leaf.and_then(|item| item.subject.clone());
    let issuer = leaf.and_then(|item| item.issuer.clone());
    let valid_from = leaf.and_then(|item| item.valid_from.clone());
    let valid_to = leaf.and_then(|item| item.valid_to.clone());
    let days_remaining = leaf
        .and_then(|item| item.not_after)
        .map(|expiry| (expiry - Utc::now()).num_days());
    let sans = leaf.map(|item| item.sans.clone()).unwrap_or_default();
    let san_match = leaf.map(|item| san_matches(server_name, &item.sans));
    let chain: Vec<CertSummary> = parsed_certs
        .iter()
        .map(|item| CertSummary {
            subject: item.subject.clone(),
            issuer: item.issuer.clone(),
            valid_to: item.valid_to.clone(),
        })
        .collect();

    TlsInfo {
        subject,
        issuer,
        valid_from,
        valid_to,
        days_remaining,
        verify_ok,
        message: verify_message,
        protocol,
        cipher,
        sans,
        san_match,
        chain,
        handshake_ms,
        skipped: false,
    }
}

pub(super) async fn tls_probe(
    connect_ip: Option<IpAddr>,
    connect_host: String,
    port: u16,
    server_name: String,
    timeout_duration: Duration,
) -> TlsInfo {
    timeout(
        timeout_duration,
        tls_connect(connect_ip, &connect_host, port, &server_name),
    )
    .await
    .unwrap_or_else(|_| TlsInfo {
        message: Some("TLS 检测超时".into()),
        ..Default::default()
    })
}

// ---------------------------------------------------------------------------
// ICMP
// ---------------------------------------------------------------------------
