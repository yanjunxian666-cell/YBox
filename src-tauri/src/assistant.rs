use crate::error::{AppError, AppResult};
use crate::http_tools::{http_client, MAX_HTTP_RESPONSE_BYTES};
use crate::storage::Storage;
use keyring::Entry;
use serde::{Deserialize, Serialize};
use std::time::Duration;
use tauri::State;
use url::Url;

const SETTING: &str = "assistant_config";
const CREDENTIAL_SERVICE: &str = "com.ybox.assistant";
const MAX_MESSAGE_COUNT: usize = 32;
const MAX_MESSAGE_BYTES: usize = 120_000;

#[derive(Clone, Copy, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Provider {
    Deepseek,
    Openai,
    Qwen,
    Custom,
}

impl Provider {
    fn credential_prefix(self) -> &'static str {
        match self {
            Self::Deepseek => "deepseek",
            Self::Openai => "openai",
            Self::Qwen => "qwen",
            Self::Custom => "custom",
        }
    }
}

#[derive(Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantConfig {
    provider: Provider,
    base_url: String,
    model: String,
}

impl AssistantConfig {
    fn validated(mut self) -> AppResult<Self> {
        let url = self.base_url.trim().parse::<Url>()?;
        let host = url.host_str();
        let loopback = matches!(host, Some("localhost" | "127.0.0.1" | "[::1]"));
        if host.is_none()
            || (url.scheme() != "https" && !(url.scheme() == "http" && loopback))
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || self.base_url.len() > 2_048
        {
            return Err(AppError::validation(
                "Base URL 必须是无凭据、查询参数或片段的 HTTPS 地址，本机地址也支持 HTTP",
            ));
        }
        self.base_url = url.as_str().trim_end_matches('/').to_owned();
        self.model = self.model.trim().to_owned();
        if self.model.is_empty()
            || self.model.len() > 200
            || self.model.chars().any(char::is_control)
        {
            return Err(AppError::validation("请输入有效的模型名称"));
        }
        Ok(self)
    }

    fn completion_url(&self) -> AppResult<Url> {
        let mut endpoint = self.base_url.parse::<Url>()?;
        if !endpoint.path().ends_with("/chat/completions") {
            endpoint
                .path_segments_mut()
                .map_err(|_| AppError::validation("无效的 AI 服务地址"))?
                .pop_if_empty()
                .extend(["chat", "completions"]);
        }
        Ok(endpoint)
    }

    fn credential_entry(&self) -> AppResult<Entry> {
        let account = format!(
            "{}:{}",
            self.provider.credential_prefix(),
            self.completion_url()?
        );
        Ok(Entry::new(CREDENTIAL_SERVICE, &account)?)
    }

    fn stored_key(&self) -> AppResult<Option<String>> {
        match self.credential_entry()?.get_password() {
            Ok(key) => Ok(Some(key)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(error.into()),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantSettings {
    #[serde(flatten)]
    config: AssistantConfig,
    has_api_key: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Role {
    User,
    Assistant,
}

#[derive(Deserialize, Serialize)]
pub struct ChatMessage {
    role: Role,
    content: String,
}

#[derive(Serialize)]
struct ChatRequest<'a> {
    model: &'a str,
    messages: &'a [ChatMessage],
    stream: bool,
}

#[derive(Deserialize)]
struct ChatResponse {
    choices: Vec<ChatChoice>,
}

#[derive(Deserialize)]
struct ChatChoice {
    message: ChatReply,
}

#[derive(Deserialize)]
struct ChatReply {
    content: Option<String>,
}

fn load_config(storage: &Storage) -> AppResult<Option<AssistantConfig>> {
    storage
        .get_setting(SETTING)?
        .map(|value| {
            let config: AssistantConfig = serde_json::from_value(value)?;
            config.validated()
        })
        .transpose()
}

fn validate_api_key(key: Option<String>) -> AppResult<Option<String>> {
    let key = key
        .map(|key| key.trim().to_owned())
        .filter(|key| !key.is_empty());
    if key
        .as_ref()
        .is_some_and(|key| key.len() > 4_096 || !key.bytes().all(|byte| byte.is_ascii_graphic()))
    {
        return Err(AppError::validation("API Key 的长度或字符无效"));
    }
    Ok(key)
}

fn required_key(config: &AssistantConfig, input: Option<String>) -> AppResult<String> {
    validate_api_key(input)?
        .map_or_else(|| config.stored_key(), |key| Ok(Some(key)))?
        .ok_or_else(|| AppError::validation("请先配置 API Key"))
}

fn network_error(error: reqwest::Error) -> AppError {
    let message = if error.is_timeout() {
        "请求 AI 服务超时"
    } else {
        "无法连接 AI 服务，请检查地址、网络和证书"
    };
    AppError::Message(message.into())
}

async fn complete(
    config: &AssistantConfig,
    key: &str,
    messages: &[ChatMessage],
    timeout: Duration,
) -> AppResult<String> {
    let client = http_client(timeout).map_err(network_error)?;
    let mut response = client
        .post(config.completion_url()?)
        .bearer_auth(key)
        .json(&ChatRequest {
            model: &config.model,
            messages,
            stream: false,
        })
        .send()
        .await
        .map_err(network_error)?;

    let status = response.status();
    if !status.is_success() {
        let detail = match status.as_u16() {
            401 | 403 => "请检查 API Key 及模型权限",
            404 => "请检查 Base URL 和模型名称",
            429 => "请检查服务限额或稍后再试",
            _ => "请检查服务设置",
        };
        return Err(AppError::Message(format!(
            "AI 服务返回 HTTP {}，{detail}",
            status.as_u16()
        )));
    }

    let mut payload = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(network_error)? {
        if chunk.len() > MAX_HTTP_RESPONSE_BYTES - payload.len() {
            return Err(AppError::Message("AI 响应超过大小限制".into()));
        }
        payload.extend_from_slice(&chunk);
    }
    let result: ChatResponse = serde_json::from_slice(&payload)
        .map_err(|_| AppError::Message("AI 服务返回了无法识别的对话响应".into()))?;
    result
        .choices
        .into_iter()
        .find_map(|choice| {
            choice
                .message
                .content
                .filter(|text| !text.trim().is_empty())
        })
        .ok_or_else(|| AppError::Message("AI 服务没有返回文本回复".into()))
}

#[tauri::command]
pub fn get_ai_config(storage: State<'_, Storage>) -> AppResult<Option<AssistantSettings>> {
    load_config(&storage)?
        .map(|config| {
            Ok(AssistantSettings {
                has_api_key: config.stored_key()?.is_some(),
                config,
            })
        })
        .transpose()
}

#[tauri::command]
pub fn save_ai_config(
    storage: State<'_, Storage>,
    config: AssistantConfig,
    api_key: Option<String>,
    clear_key: Option<bool>,
) -> AppResult<AssistantSettings> {
    let config = config.validated()?;
    let entry = config.credential_entry()?;
    if clear_key.unwrap_or(false) {
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => {}
            Err(error) => return Err(error.into()),
        }
    } else if let Some(key) = validate_api_key(api_key)? {
        entry.set_password(&key)?;
    }
    storage.set_setting(SETTING, &serde_json::to_value(&config)?)?;
    Ok(AssistantSettings {
        has_api_key: config.stored_key()?.is_some(),
        config,
    })
}

#[tauri::command]
pub async fn test_ai_connection(config: AssistantConfig, api_key: Option<String>) -> AppResult<()> {
    let config = config.validated()?;
    let key = required_key(&config, api_key)?;
    let messages = [ChatMessage {
        role: Role::User,
        content: "Reply OK.".into(),
    }];
    complete(&config, &key, &messages, Duration::from_secs(20)).await?;
    Ok(())
}

#[tauri::command]
pub async fn send_ai_chat(
    storage: State<'_, Storage>,
    config: AssistantConfig,
    messages: Vec<ChatMessage>,
) -> AppResult<String> {
    if messages.is_empty()
        || messages.len() > MAX_MESSAGE_COUNT
        || messages
            .iter()
            .map(|message| message.content.len())
            .sum::<usize>()
            > MAX_MESSAGE_BYTES
        || !messages
            .last()
            .is_some_and(|message| matches!(message.role, Role::User))
    {
        return Err(AppError::validation(
            "对话为空或超过长度限制，请尝试新建对话",
        ));
    }
    let config = config.validated()?;
    let saved = load_config(&storage)?.ok_or_else(|| AppError::validation("请先配置 AI 服务"))?;
    if config != saved {
        return Err(AppError::validation("AI 配置已变化，请重新打开对话"));
    }
    let key = required_key(&config, None)?;
    complete(&config, &key, &messages, Duration::from_secs(90)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
    use tokio::net::TcpListener;

    #[test]
    fn rejects_external_http_and_embedded_credentials() {
        for base_url in [
            "http://example.com/v1",
            "https://user:secret@example.com/v1",
        ] {
            assert!(AssistantConfig {
                provider: Provider::Custom,
                base_url: base_url.to_owned(),
                model: "test-model".to_owned(),
            }
            .validated()
            .is_err());
        }
    }

    #[tokio::test]
    async fn sends_a_chat_completion_to_a_configured_endpoint() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let config = AssistantConfig {
            provider: Provider::Custom,
            base_url: format!("http://{}/v1/", listener.local_addr().unwrap()),
            model: "example-model".into(),
        }
        .validated()
        .unwrap();
        let server = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let mut reader = BufReader::new(stream);
            let mut request_line = String::new();
            reader.read_line(&mut request_line).await.unwrap();
            assert_eq!(request_line, "POST /v1/chat/completions HTTP/1.1\r\n");
            let mut content_length = None;
            let mut authorized = false;
            loop {
                let mut header = String::new();
                assert!(reader.read_line(&mut header).await.unwrap() > 0);
                if header == "\r\n" {
                    break;
                }
                if let Some((name, value)) = header.split_once(':') {
                    if name.eq_ignore_ascii_case("authorization") {
                        authorized = value.trim() == "Bearer test-credential";
                    }
                    if name.eq_ignore_ascii_case("content-length") {
                        content_length = value.trim().parse::<usize>().ok();
                    }
                }
            }
            assert!(authorized);
            let mut body = vec![0; content_length.unwrap()];
            reader.read_exact(&mut body).await.unwrap();
            let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(json["model"], "example-model");
            assert_eq!(json["messages"][0]["content"], "Hello");
            let response = r#"{"choices":[{"message":{"content":"Hello from the test service"}}]}"#;
            let http = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{response}",
                response.len()
            );
            reader.get_mut().write_all(http.as_bytes()).await.unwrap();
        });
        let reply = complete(
            &config,
            "test-credential",
            &[ChatMessage {
                role: Role::User,
                content: "Hello".into(),
            }],
            Duration::from_secs(5),
        )
        .await
        .unwrap();
        assert_eq!(reply, "Hello from the test service");
        server.await.unwrap();
    }
}
