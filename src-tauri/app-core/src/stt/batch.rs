//! Batch STT: structured profile builder, legacy curl parser, HTTP executor.

use std::collections::BTreeMap;
use std::time::Duration;

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::{invalid_input, missing_secret, SttResult};
use crate::error::{AppError, ErrorCode};
use crate::net::url_policy::{validate_url, UrlPolicy};
use crate::template::{render_value_with_vars, validate_header};
use crate::Registry;

pub const MAX_AUDIO_BYTES: usize = 25 * 1024 * 1024;
pub const MAX_RESPONSE_BYTES: usize = 4 * 1024 * 1024;
pub const REQUEST_TIMEOUT_SECS: u64 = 60;
const GROQ_BATCH_URL: &str = "https://api.groq.com/openai/v1/audio/transcriptions";

/// UI-shaped custom batch profile (same fields as TS `CustomSttBatchSettings`).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct SttBatchProfileInput {
    pub url: String,
    pub api_key: String,
    pub model: String,
    /// header | query | none | basic
    pub auth_type: String,
    pub auth_header: String,
    pub auth_prefix: String,
    pub query_params: String,
    pub extra_headers: String,
    /// multipart | binary | json
    pub body_type: String,
    pub audio_field: String,
    pub extra_fields: String,
    pub json_template: String,
    /// text | json
    pub response_type: String,
    pub response_text_path: String,
    pub language: String,
    pub prompt: String,
}

#[derive(Debug, Clone, PartialEq)]
pub enum SttBatchBody {
    Multipart {
        audio_field: String,
        fields: Vec<(String, String)>,
    },
    Json {
        template: Value,
    },
    Binary {
        content_type: String,
    },
}

#[derive(Debug, Clone, PartialEq)]
pub enum SttResponseSpec {
    Text,
    Json { text_path: String },
}

/// Fully resolved outbound batch request (secrets already substituted into
/// headers/query/body; `redact` holds values that must never appear in errors).
#[derive(Debug, Clone)]
pub struct SttBatchConfig {
    pub url: String,
    pub method: String,
    pub query: Vec<(String, String)>,
    pub headers: Vec<(String, String)>,
    pub body: SttBatchBody,
    pub response: SttResponseSpec,
    pub redact: Vec<String>,
}

fn parse_lines(raw: &str) -> Vec<&str> {
    raw.split(['\n', ';'])
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect()
}

fn parse_pairs(raw: &str, header: bool) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for line in parse_lines(raw) {
        let separator = if header { ':' } else { '=' };
        if let Some((key, value)) = line.split_once(separator) {
            let key = key.trim();
            if !key.is_empty() {
                out.push((key.to_string(), value.trim().to_string()));
            }
        }
    }
    out
}

/// Single-pass literal placeholder substitution: replacement values are never
/// rescanned for further placeholders.
pub fn substitute_vars(input: &str, vars: &BTreeMap<String, String>) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(start) = rest.find("{{") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        if let Some(end) = after.find("}}") {
            let name = &after[..end];
            if let Some(value) = vars.get(name) {
                out.push_str(value);
                rest = &after[end + 2..];
                continue;
            }
        }
        out.push_str("{{");
        rest = after;
    }
    out.push_str(rest);
    out
}

fn profile_vars(profile: &SttBatchProfileInput) -> BTreeMap<String, String> {
    let mut vars = BTreeMap::new();
    vars.insert("API_KEY".to_string(), profile.api_key.clone());
    vars.insert("MODEL".to_string(), profile.model.clone());
    vars.insert("LANGUAGE".to_string(), profile.language.clone());
    vars.insert("PROMPT".to_string(), profile.prompt.clone());
    vars.insert("AUDIO_BASE64".to_string(), "{{AUDIO_BASE64}}".to_string());
    vars
}

impl SttBatchConfig {
    /// Build a structured batch config from a UI-shaped custom profile.
    pub fn from_profile(input: &SttBatchProfileInput) -> Result<Self, AppError> {
        let vars = profile_vars(input);
        let url = substitute_vars(input.url.trim(), &vars);
        if url.is_empty() {
            return Err(invalid_input("Batch endpoint URL is required"));
        }
        validate_url(&url, UrlPolicy::strict()).map_err(|error| {
            invalid_input(format!("Batch endpoint URL is invalid: {}", error.message))
        })?;

        let mut query = Vec::new();
        for (key, value) in parse_pairs(&input.query_params, false) {
            let key = substitute_vars(&key, &vars);
            let value = substitute_vars(&value, &vars);
            if !key.is_empty() && !value.is_empty() {
                query.push((key, value));
            }
        }

        let mut headers = Vec::new();
        for (name, value) in parse_pairs(&input.extra_headers, true) {
            let name = substitute_vars(&name, &vars);
            let value = substitute_vars(&value, &vars);
            if !name.is_empty() {
                validate_header(&name, &value).map_err(|e| invalid_input(e.message))?;
                headers.push((name, value));
            }
        }

        let auth_type = input.auth_type.trim().to_ascii_lowercase();
        let key = input.api_key.trim();
        match auth_type.as_str() {
            "query" => {
                if !key.is_empty() {
                    let name = if input.auth_header.trim().is_empty() {
                        "key"
                    } else {
                        input.auth_header.trim()
                    };
                    validate_header(name, key).map_err(|e| invalid_input(e.message))?;
                    query.push((name.to_string(), key.to_string()));
                }
            }
            "basic" => {
                if !key.is_empty() {
                    let token = base64::engine::general_purpose::STANDARD.encode(format!(":{key}"));
                    headers.push(("Authorization".to_string(), format!("Basic {token}")));
                }
            }
            "none" => {}
            _ => {
                if !key.is_empty() {
                    let name = if input.auth_header.trim().is_empty() {
                        "Authorization"
                    } else {
                        input.auth_header.trim()
                    };
                    let prefix = input.auth_prefix.trim();
                    let value = if prefix.is_empty() {
                        key.to_string()
                    } else {
                        format!("{prefix} {key}")
                    };
                    validate_header(name, &value).map_err(|e| invalid_input(e.message))?;
                    headers.push((name.to_string(), value));
                }
            }
        }

        let body_type = if input.body_type.trim().is_empty() {
            "multipart".to_string()
        } else {
            input.body_type.trim().to_ascii_lowercase()
        };
        let body = match body_type.as_str() {
            "json" => {
                let template: Value = if input.json_template.trim().is_empty() {
                    json!({ "model": "{{MODEL}}", "audio": "{{AUDIO_BASE64}}" })
                } else {
                    serde_json::from_str(&input.json_template).map_err(|error| {
                        invalid_input(format!("Custom JSON template is invalid: {error}"))
                    })?
                };
                SttBatchBody::Json {
                    template: render_value_with_vars(&template, &vars)
                        .map_err(|e| invalid_input(e.message))?,
                }
            }
            "binary" => {
                let content_type = headers
                    .iter()
                    .find(|(name, _)| name.eq_ignore_ascii_case("content-type"))
                    .map(|(_, value)| value.clone())
                    .unwrap_or_else(|| "audio/wav".to_string());
                SttBatchBody::Binary { content_type }
            }
            _ => {
                let audio_field = if input.audio_field.trim().is_empty() {
                    "file".to_string()
                } else {
                    input.audio_field.trim().to_string()
                };
                let mut fields = Vec::new();
                for (name, value) in parse_pairs(&input.extra_fields, false) {
                    let name = substitute_vars(&name, &vars);
                    let value = substitute_vars(&value, &vars);
                    if !name.is_empty() {
                        fields.push((name, value));
                    }
                }
                SttBatchBody::Multipart {
                    audio_field,
                    fields,
                }
            }
        };

        let response = if input.response_type.trim().eq_ignore_ascii_case("json")
            || !input.response_text_path.trim().is_empty()
        {
            let path = input.response_text_path.trim();
            SttResponseSpec::Json {
                text_path: if path.is_empty() {
                    "text".to_string()
                } else {
                    substitute_vars(path, &vars)
                },
            }
        } else {
            SttResponseSpec::Text
        };

        let redact = if key.is_empty() {
            vec![]
        } else {
            vec![key.to_string()]
        };

        Ok(Self {
            url,
            method: "POST".to_string(),
            query,
            headers,
            body,
            response,
            redact,
        })
    }

    pub fn from_legacy_curl(curl: &str) -> Result<Self, AppError> {
        let profile = parse_stt_curl(curl)?;
        Self::from_profile(&profile)
    }
}

/// Parse the legacy STT curl shape (JSON `-d` or `-F` multipart fields).
pub fn parse_stt_curl(curl: &str) -> Result<SttBatchProfileInput, AppError> {
    let tokens = tokenize_curl(curl)?;
    let mut profile = SttBatchProfileInput::default();
    let mut header_lines = Vec::new();
    let mut field_pairs: Vec<(String, String)> = Vec::new();
    let mut json_body: Option<String> = None;
    let mut format: Option<String> = None;
    let mut has_audio_field = false;

    let mut iter = tokens.into_iter().peekable();
    while let Some(token) = iter.next() {
        match token.as_str() {
            "curl" => {}
            "-X" | "--request" => {
                if let Some(value) = iter.next() {
                    let _ = value;
                }
            }
            "-H" | "--header" => {
                if let Some(value) = iter.next() {
                    header_lines.push(value);
                }
            }
            "--url" => {
                if let Some(value) = iter.next() {
                    profile.url = value;
                }
            }
            "-F" | "--form" => {
                if let Some(value) = iter.next() {
                    if let Some((name, raw)) = value.split_once('=') {
                        if name.eq_ignore_ascii_case("file") || raw.contains("AUDIO") {
                            profile.audio_field = name.to_string();
                            has_audio_field = true;
                        } else if name.eq_ignore_ascii_case("response_format") {
                            format = Some(raw.to_string());
                        } else {
                            field_pairs.push((name.to_string(), raw.to_string()));
                        }
                    }
                }
            }
            "-d" | "--data" | "--data-raw" | "--data-binary" => {
                if let Some(value) = iter.next() {
                    json_body = Some(value);
                }
            }
            other => {
                if other.starts_with("http://") || other.starts_with("https://") {
                    profile.url = other.to_string();
                } else if other.starts_with("--header=") {
                    if let Some(value) = other.strip_prefix("--header=") {
                        header_lines.push(value.to_string());
                    }
                }
            }
        }
    }

    if profile.url.trim().is_empty() {
        return Err(invalid_input("STT curl has no URL"));
    }

    // Headers + auth extraction.
    let mut extra_headers = Vec::new();
    for line in header_lines {
        let Some((name, value)) = line.split_once(':') else {
            continue;
        };
        let name = name.trim();
        let value = value.trim();
        if name.eq_ignore_ascii_case("authorization")
            || name.eq_ignore_ascii_case("x-api-key")
            || name.eq_ignore_ascii_case("api-key")
        {
            profile.auth_type = "header".to_string();
            profile.auth_header = name.to_string();
            let mut parts = value.splitn(2, char::is_whitespace);
            let first = parts.next().unwrap_or("");
            let rest = parts.next().unwrap_or("");
            if !rest.is_empty()
                && matches!(
                    first.to_ascii_lowercase().as_str(),
                    "bearer" | "token" | "basic" | "key"
                )
            {
                profile.auth_prefix = first.to_string();
                profile.api_key = rest.trim().to_string();
            } else {
                profile.api_key = value.to_string();
            }
        } else if name.eq_ignore_ascii_case("content-type") && json_body.is_some() {
            // implicit JSON body header; nothing extra to keep
        } else {
            extra_headers.push(format!("{name}: {value}"));
        }
    }
    profile.extra_headers = extra_headers.join("; ");

    if let Some(body) = json_body {
        profile.body_type = "json".to_string();
        profile.json_template = body;
        profile.response_type = "json".to_string();
        if profile.response_text_path.is_empty() {
            profile.response_text_path = "text".to_string();
        }
    } else {
        profile.body_type = "multipart".to_string();
        if profile.audio_field.is_empty() {
            profile.audio_field = "file".to_string();
        }
        profile.extra_fields = field_pairs
            .into_iter()
            .map(|(name, value)| format!("{name}={value}"))
            .collect::<Vec<_>>()
            .join("; ");
        if format.is_some() {
            profile.response_type = "text".to_string();
        } else {
            profile.response_type = "json".to_string();
            profile.response_text_path = "text".to_string();
        }
    }
    let _ = has_audio_field;
    Ok(profile)
}

fn tokenize_curl(input: &str) -> Result<Vec<String>, AppError> {
    let mut tokens: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut in_token = false;
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        match ch {
            '\\' => match chars.peek() {
                Some('\n') => {
                    chars.next();
                }
                Some('\r') => {
                    chars.next();
                    if chars.peek() == Some(&'\n') {
                        chars.next();
                    }
                }
                _ => {
                    in_token = true;
                    current.push(ch);
                }
            },
            '\'' | '"' => {
                in_token = true;
                let quote = ch;
                let mut closed = false;
                while let Some(c) = chars.next() {
                    if c == quote {
                        closed = true;
                        break;
                    }
                    current.push(c);
                }
                if !closed {
                    return Err(invalid_input("STT curl has an unterminated quote"));
                }
            }
            c if c.is_whitespace() => {
                if in_token {
                    tokens.push(std::mem::take(&mut current));
                    in_token = false;
                }
            }
            c => {
                in_token = true;
                current.push(c);
            }
        }
    }
    if in_token {
        tokens.push(current);
    }
    Ok(tokens)
}

fn var_ci(vars: &BTreeMap<String, String>, key: &str) -> Option<String> {
    vars.iter()
        .find(|(name, _)| name.eq_ignore_ascii_case(key))
        .map(|(_, value)| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

const STREAMING_ONLY_IDS: [&str; 6] = [
    "deepgram-stt",
    "elevenlabs-stt",
    "openai-whisper",
    "assemblyai-stt",
    "gemini-stt",
    "sarvam-stt",
];

/// Build the batch config for the single batch-capable built-in provider (Groq).
pub fn builtin_batch_config(
    provider_id: &str,
    variables: &BTreeMap<String, String>,
    api_key_override: Option<&str>,
) -> Result<SttBatchConfig, AppError> {
    if STREAMING_ONLY_IDS.contains(&provider_id) {
        return Err(invalid_input(format!(
            "Batch transcription is not supported for {provider_id}; it runs over streaming"
        )));
    }
    if provider_id != "groq" {
        return Err(invalid_input(format!(
            "Unknown built-in STT provider '{provider_id}'"
        )));
    }
    let registry = Registry::load().map_err(|error| AppError::new(ErrorCode::Internal, error))?;
    let model_id = var_ci(variables, "model").unwrap_or_else(|| {
        registry
            .stt
            .default_model("groq")
            .map(|model| model.id.clone())
            .unwrap_or_else(|| "whisper-large-v3-turbo".to_string())
    });
    if registry.stt.model("groq", &model_id).is_none() {
        return Err(invalid_input(format!(
            "Unsupported Groq STT model '{model_id}'"
        )));
    }
    let api_key = api_key_override
        .map(str::trim)
        .filter(|key| !key.is_empty())
        .map(str::to_string)
        .or_else(|| var_ci(variables, "api_key"))
        .unwrap_or_default();
    if api_key.is_empty() {
        return Err(missing_secret("Groq API key is required"));
    }
    let language_mode =
        var_ci(variables, "stt_language_mode").unwrap_or_else(|| "auto".to_string());
    let language = if language_mode == "single" {
        var_ci(variables, "stt_language").unwrap_or_default()
    } else {
        var_ci(variables, "language").unwrap_or_default()
    };
    let prompt = var_ci(variables, "prompt").unwrap_or_default();

    let mut fields = vec![
        ("model".to_string(), model_id),
        ("response_format".to_string(), "text".to_string()),
        ("temperature".to_string(), "0".to_string()),
    ];
    if !language.is_empty() {
        fields.push(("language".to_string(), language));
    }
    if !prompt.is_empty() {
        fields.push(("prompt".to_string(), prompt));
    }

    Ok(SttBatchConfig {
        url: GROQ_BATCH_URL.to_string(),
        method: "POST".to_string(),
        query: vec![],
        headers: vec![("Authorization".to_string(), format!("Bearer {api_key}"))],
        body: SttBatchBody::Multipart {
            audio_field: "file".to_string(),
            fields,
        },
        response: SttResponseSpec::Text,
        redact: vec![api_key],
    })
}

fn redact_values(text: &str, secrets: &[String]) -> String {
    let mut out = text.to_string();
    for secret in secrets {
        if !secret.trim().is_empty() {
            out = out.replace(secret, "[redacted]");
        }
    }
    out
}

async fn read_limited(
    mut response: reqwest::Response,
    secrets: &[String],
) -> Result<String, String> {
    if let Some(length) = response.content_length() {
        if length > MAX_RESPONSE_BYTES as u64 {
            return Err(format!(
                "STT response is too large ({length} bytes; limit {MAX_RESPONSE_BYTES} bytes)"
            ));
        }
    }
    let mut body: Vec<u8> = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| redact_values(&format!("Could not read STT response: {error}"), secrets))?
    {
        if body.len() + chunk.len() > MAX_RESPONSE_BYTES {
            return Err(format!(
                "STT response exceeded the {MAX_RESPONSE_BYTES} byte limit"
            ));
        }
        body.extend_from_slice(&chunk);
    }
    String::from_utf8(body).map_err(|_| "STT response is not valid UTF-8".to_string())
}

fn inject_audio(value: &Value, audio_b64: &str) -> Value {
    match value {
        Value::String(text) => Value::String(text.replace("{{AUDIO_BASE64}}", audio_b64)),
        Value::Array(items) => {
            Value::Array(items.iter().map(|v| inject_audio(v, audio_b64)).collect())
        }
        Value::Object(map) => {
            let mut out = serde_json::Map::new();
            for (key, item) in map {
                out.insert(key.clone(), inject_audio(item, audio_b64));
            }
            Value::Object(out)
        }
        other => other.clone(),
    }
}

async fn wait_cancelled(receiver: &mut tokio::sync::watch::Receiver<bool>) {
    if *receiver.borrow() {
        return;
    }
    loop {
        if receiver.changed().await.is_err() {
            std::future::pending::<()>().await;
        }
        if *receiver.borrow() {
            return;
        }
    }
}

/// Execute one batch transcription request. Provider/network failures are
/// returned as `SttResult::Error` (redacted); invalid caller config is `Err`.
pub async fn execute_batch(
    config: &SttBatchConfig,
    audio: &[u8],
    file_name: &str,
    mut cancel: Option<tokio::sync::watch::Receiver<bool>>,
) -> Result<SttResult, AppError> {
    if audio.is_empty() {
        return Err(invalid_input("Audio is empty"));
    }
    if audio.len() > MAX_AUDIO_BYTES {
        return Err(invalid_input("Audio file is too large (limit 25 MB)"));
    }
    if let Some(receiver) = cancel.as_ref() {
        if *receiver.borrow() {
            return Ok(SttResult::error("Transcription cancelled"));
        }
    }

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(REQUEST_TIMEOUT_SECS))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|error| {
            AppError::new(ErrorCode::Network, format!("HTTP client error: {error}"))
        })?;

    let mut url = reqwest::Url::parse(&config.url)
        .map_err(|error| invalid_input(format!("Invalid STT URL: {error}")))?;
    for (key, value) in &config.query {
        url.query_pairs_mut().append_pair(key, value);
    }
    let method =
        reqwest::Method::from_bytes(config.method.as_bytes()).unwrap_or(reqwest::Method::POST);
    let mut request = client.request(method, url);
    for (name, value) in &config.headers {
        request = request.header(name, value);
    }

    match &config.body {
        SttBatchBody::Multipart {
            audio_field,
            fields,
        } => {
            let mut form = reqwest::multipart::Form::new();
            for (name, value) in fields {
                form = form.text(name.clone(), value.clone());
            }
            let mime = "application/octet-stream";
            let part = reqwest::multipart::Part::bytes(audio.to_vec())
                .file_name(if file_name.trim().is_empty() {
                    "audio.wav".to_string()
                } else {
                    file_name.to_string()
                })
                .mime_str(mime)
                .map_err(|error| invalid_input(format!("Invalid multipart part: {error}")))?;
            form = form.part(audio_field.clone(), part);
            request = request.multipart(form);
        }
        SttBatchBody::Json { template } => {
            let audio_b64 = base64::engine::general_purpose::STANDARD.encode(audio);
            request = request.json(&inject_audio(template, &audio_b64));
        }
        SttBatchBody::Binary { content_type } => {
            let has_content_type = config
                .headers
                .iter()
                .any(|(name, _)| name.eq_ignore_ascii_case("content-type"));
            if !has_content_type {
                request = request.header("Content-Type", content_type);
            }
            request = request.body(audio.to_vec());
        }
    }

    let send = request.send();
    let response = match cancel.as_mut() {
        Some(receiver) => {
            tokio::select! {
                result = send => result,
                _ = wait_cancelled(receiver) => {
                    return Ok(SttResult::error("Transcription cancelled"));
                }
            }
        }
        None => send.await,
    };

    let response = match response {
        Ok(response) => response,
        Err(error) => {
            return Ok(SttResult::error(redact_values(
                &format!("STT request failed: {error}"),
                &config.redact,
            )));
        }
    };

    let status = response.status();
    if !status.is_success() {
        let body = read_limited(response, &config.redact)
            .await
            .unwrap_or_default();
        let snippet = body.trim();
        let message = if snippet.is_empty() {
            format!("STT request failed: {}", status.as_u16())
        } else {
            format!(
                "STT request failed: {} - {}",
                status.as_u16(),
                snippet.chars().take(300).collect::<String>()
            )
        };
        return Ok(SttResult::error(redact_values(&message, &config.redact)));
    }

    let body = match read_limited(response, &config.redact).await {
        Ok(body) => body,
        Err(message) => return Ok(SttResult::error(redact_values(&message, &config.redact))),
    };

    match &config.response {
        SttResponseSpec::Text => {
            let text = body.trim();
            if text.is_empty() {
                Ok(SttResult::Empty)
            } else {
                Ok(SttResult::ok(text))
            }
        }
        SttResponseSpec::Json { text_path } => {
            let parsed: Value = match serde_json::from_str(&body) {
                Ok(value) => value,
                Err(_) => {
                    return Ok(SttResult::error(redact_values(
                        "STT provider returned invalid JSON",
                        &config.redact,
                    )));
                }
            };
            let found = crate::json_path::get_path_string(&parsed, text_path)
                .map(|value| value.unwrap_or_default())
                .unwrap_or_default();
            let text = found.trim();
            if text.is_empty() {
                Ok(SttResult::Empty)
            } else {
                Ok(SttResult::ok(text))
            }
        }
    }
}

/// Resolve a saved provider's batch profile + inject the credential-store key.
pub fn saved_provider_batch_config(
    profile: &SttBatchProfileInput,
    secret: Option<&str>,
) -> Result<SttBatchConfig, AppError> {
    let mut resolved = profile.clone();
    if let Some(secret) = secret.filter(|value| !value.trim().is_empty()) {
        resolved.api_key = secret.trim().to_string();
    }
    SttBatchConfig::from_profile(&resolved)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    fn vars(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    async fn spawn_mock(
        status: u16,
        body: &'static str,
        content_type: &'static str,
        delay_ms: u64,
    ) -> (String, Arc<Mutex<Vec<u8>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let captured = Arc::new(Mutex::new(Vec::new()));
        let captured_clone = captured.clone();
        tokio::spawn(async move {
            if let Ok((mut socket, _)) = listener.accept().await {
                let mut buf = Vec::new();
                let mut tmp = [0u8; 4096];
                let mut header_end: Option<usize> = None;
                let mut expected_len: Option<usize> = None;
                loop {
                    let n = match socket.read(&mut tmp).await {
                        Ok(0) | Err(_) => break,
                        Ok(n) => n,
                    };
                    buf.extend_from_slice(&tmp[..n]);
                    if header_end.is_none() {
                        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                            header_end = Some(pos + 4);
                            let head = String::from_utf8_lossy(&buf[..pos]).to_ascii_lowercase();
                            for line in head.lines() {
                                if let Some(value) = line.strip_prefix("content-length:") {
                                    expected_len = value.trim().parse().ok();
                                }
                            }
                        }
                    }
                    if let (Some(end), Some(len)) = (header_end, expected_len) {
                        if buf.len() >= end + len {
                            break;
                        }
                    }
                }
                *captured_clone.lock().unwrap() = buf;
                if delay_ms > 0 {
                    tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                }
                let response = format!(
                    "HTTP/1.1 {status} OK\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = socket.write_all(response.as_bytes()).await;
                let _ = socket.shutdown().await;
            }
        });
        (format!("http://{addr}/transcribe"), captured)
    }

    #[test]
    fn multipart_profile_builds_headers_fields_and_response_spec() {
        let profile = SttBatchProfileInput {
            url: "https://api.example.com/audio/transcriptions".into(),
            api_key: "secret-key".into(),
            model: "whisper-1".into(),
            auth_type: "header".into(),
            auth_header: "Authorization".into(),
            auth_prefix: "Bearer".into(),
            query_params: "region=us; tag={{MODEL}}".into(),
            extra_headers: "X-Custom: {{MODEL}}".into(),
            body_type: "multipart".into(),
            audio_field: "audio".into(),
            extra_fields: "model={{MODEL}}; language={{LANGUAGE}}; temperature=0".into(),
            language: "en".into(),
            ..Default::default()
        };
        let config = SttBatchConfig::from_profile(&profile).unwrap();
        assert_eq!(config.url, "https://api.example.com/audio/transcriptions");
        assert!(config
            .headers
            .iter()
            .any(|(name, value)| name == "Authorization" && value == "Bearer secret-key"));
        assert!(config
            .headers
            .iter()
            .any(|(name, value)| name == "X-Custom" && value == "whisper-1"));
        assert_eq!(
            config.query,
            vec![
                ("region".to_string(), "us".to_string()),
                ("tag".to_string(), "whisper-1".to_string())
            ]
        );
        match &config.body {
            SttBatchBody::Multipart {
                audio_field,
                fields,
            } => {
                assert_eq!(audio_field, "audio");
                assert!(fields.contains(&("model".into(), "whisper-1".into())));
                assert!(fields.contains(&("language".into(), "en".into())));
            }
            other => panic!("unexpected body {other:?}"),
        }
        assert_eq!(config.response, SttResponseSpec::Text);
        assert_eq!(config.redact, vec!["secret-key".to_string()]);
    }

    #[test]
    fn json_profile_renders_template_and_path_and_rejects_bad_urls() {
        let profile = SttBatchProfileInput {
            url: "https://api.example.com/stt".into(),
            api_key: "k".into(),
            model: "m1".into(),
            body_type: "json".into(),
            json_template: r#"{"model":"{{MODEL}}","data":"{{AUDIO_BASE64}}"}"#.into(),
            response_type: "json".into(),
            response_text_path: "results[0].transcript".into(),
            ..Default::default()
        };
        let config = SttBatchConfig::from_profile(&profile).unwrap();
        match &config.body {
            SttBatchBody::Json { template } => {
                assert_eq!(template["model"], "m1");
                assert_eq!(template["data"], "{{AUDIO_BASE64}}");
            }
            other => panic!("unexpected body {other:?}"),
        }
        assert_eq!(
            config.response,
            SttResponseSpec::Json {
                text_path: "results[0].transcript".into()
            }
        );

        let mut bad = profile.clone();
        bad.url = "http://api.example.com/stt".into();
        assert!(SttBatchConfig::from_profile(&bad).is_err());
        let mut loopback = profile.clone();
        loopback.url = "http://127.0.0.1:9000/stt".into();
        assert!(SttBatchConfig::from_profile(&loopback).is_ok());
    }

    #[test]
    fn binary_profile_and_legacy_curl_parse() {
        let profile = SttBatchProfileInput {
            url: "https://api.example.com/stt".into(),
            api_key: "k".into(),
            model: "m".into(),
            body_type: "binary".into(),
            extra_headers: "Content-Type: audio/wav".into(),
            ..Default::default()
        };
        let config = SttBatchConfig::from_profile(&profile).unwrap();
        assert!(matches!(
            config.body,
            SttBatchBody::Binary { content_type } if content_type == "audio/wav"
        ));

        let curl = r#"curl -X POST https://api.example.com/v1/audio -H "Authorization: Bearer {{API_KEY}}" -F "file=@{{AUDIO}}" -F model={{MODEL}} -F response_format=text"#;
        let parsed = parse_stt_curl(curl).unwrap();
        assert_eq!(parsed.url, "https://api.example.com/v1/audio");
        assert_eq!(parsed.auth_type, "header");
        assert_eq!(parsed.auth_header, "Authorization");
        assert_eq!(parsed.auth_prefix, "Bearer");
        assert_eq!(parsed.api_key, "{{API_KEY}}");
        assert_eq!(parsed.body_type, "multipart");
        assert_eq!(parsed.audio_field, "file");
        assert!(parsed.extra_fields.contains("model={{MODEL}}"));
        assert_eq!(parsed.response_type, "text");
    }

    #[test]
    fn builtin_groq_parity_and_streaming_only_refusal() {
        let config = builtin_batch_config(
            "groq",
            &vars(&[
                ("model", "whisper-large-v3"),
                ("stt_language_mode", "single"),
                ("stt_language", "en"),
            ]),
            Some("gsk-test"),
        )
        .unwrap();
        assert_eq!(config.url, GROQ_BATCH_URL);
        assert!(config
            .headers
            .iter()
            .any(|(name, value)| name == "Authorization" && value == "Bearer gsk-test"));
        match config.body {
            SttBatchBody::Multipart {
                audio_field,
                fields,
            } => {
                assert_eq!(audio_field, "file");
                assert!(fields.contains(&("model".into(), "whisper-large-v3".into())));
                assert!(fields.contains(&("language".into(), "en".into())));
                assert!(fields.contains(&("response_format".into(), "text".into())));
            }
            other => panic!("unexpected body {other:?}"),
        }
        for streaming in STREAMING_ONLY_IDS {
            assert!(builtin_batch_config(streaming, &vars(&[("api_key", "k")]), None).is_err());
        }
        assert!(builtin_batch_config("groq", &vars(&[]), None).is_err());
    }

    #[tokio::test]
    async fn executes_multipart_json_and_binary_against_loopback_mock() {
        // Multipart
        let profile = SttBatchProfileInput {
            api_key: "".into(),
            model: "mock-model".into(),
            body_type: "multipart".into(),
            audio_field: "file".into(),
            extra_fields: "model={{MODEL}}".into(),
            response_type: "text".into(),
            ..Default::default()
        };
        let (url, captured) = spawn_mock(200, "hello multipart", "text/plain", 0).await;
        let mut p = profile.clone();
        p.url = url;
        let cfg = SttBatchConfig::from_profile(&p).unwrap();
        let result = execute_batch(&cfg, b"audio-bytes", "sample.wav", None)
            .await
            .unwrap();
        assert_eq!(result, SttResult::ok("hello multipart"));
        let raw = captured.lock().unwrap().clone();
        let text = String::from_utf8_lossy(&raw);
        assert!(text.contains("name=\"model\""));
        assert!(text.contains("mock-model"));
        assert!(text.contains("filename=\"sample.wav\""));
        assert!(String::from_utf8_lossy(&raw).contains("audio-bytes"));

        // JSON + path array
        let (url, captured) = spawn_mock(
            200,
            r#"{"results":[{"transcript":"hello json"}]}"#,
            "application/json",
            0,
        )
        .await;
        let cfg = SttBatchConfig::from_profile(&SttBatchProfileInput {
            url,
            model: "m".into(),
            body_type: "json".into(),
            json_template: r#"{"audio":"{{AUDIO_BASE64}}"}"#.into(),
            response_type: "json".into(),
            response_text_path: "results[0].transcript".into(),
            ..Default::default()
        })
        .unwrap();
        let result = execute_batch(&cfg, b"json bytes", "a.wav", None)
            .await
            .unwrap();
        assert_eq!(result, SttResult::ok("hello json"));
        let raw = captured.lock().unwrap().clone();
        let body_start = raw.windows(4).position(|w| w == b"\r\n\r\n").unwrap() + 4;
        let json_body: Value = serde_json::from_slice(&raw[body_start..]).unwrap();
        let expected = base64::engine::general_purpose::STANDARD.encode(b"json bytes");
        assert_eq!(json_body["audio"], expected);

        // Binary
        let (url, captured) = spawn_mock(200, "ok binary", "text/plain", 0).await;
        let cfg = SttBatchConfig::from_profile(&SttBatchProfileInput {
            url,
            body_type: "binary".into(),
            ..Default::default()
        })
        .unwrap();
        let result = execute_batch(&cfg, b"raw-binary", "a.raw", None)
            .await
            .unwrap();
        assert_eq!(result, SttResult::ok("ok binary"));
        let raw = captured.lock().unwrap().clone();
        let body_start = raw.windows(4).position(|w| w == b"\r\n\r\n").unwrap() + 4;
        assert_eq!(&raw[body_start..], b"raw-binary");
    }

    #[tokio::test]
    async fn errors_are_typed_redacted_and_cancel_short_circuits() {
        let (url, _) = spawn_mock(401, "bad key super-secret-key", "text/plain", 0).await;
        let cfg = SttBatchConfig::from_profile(&SttBatchProfileInput {
            url,
            api_key: "super-secret-key".into(),
            auth_type: "header".into(),
            ..Default::default()
        })
        .unwrap();
        let result = execute_batch(&cfg, b"a", "a.wav", None).await.unwrap();
        match result {
            SttResult::Error { message } => {
                assert!(message.contains("401"));
                assert!(!message.contains("super-secret-key"));
                assert!(message.contains("[redacted]"));
            }
            other => panic!("expected typed error got {other:?}"),
        }

        // Pre-cancelled request returns immediately.
        let (tx, rx) = tokio::sync::watch::channel(false);
        tx.send(true).unwrap();
        let cfg = SttBatchConfig::from_profile(&SttBatchProfileInput {
            url: "http://127.0.0.1:1/never-called".into(),
            ..Default::default()
        })
        .unwrap();
        let result = execute_batch(&cfg, b"a", "a.wav", Some(rx)).await.unwrap();
        assert!(matches!(result, SttResult::Error { message } if message.contains("cancelled")));

        // Slow mock cancelled mid-flight.
        let (url, _) = spawn_mock(200, "late", "text/plain", 3000).await;
        let (tx, rx) = tokio::sync::watch::channel(false);
        let cfg = SttBatchConfig::from_profile(&SttBatchProfileInput {
            url,
            ..Default::default()
        })
        .unwrap();
        let handle =
            tokio::spawn(async move { execute_batch(&cfg, b"a", "a.wav", Some(rx)).await });
        tokio::time::sleep(Duration::from_millis(80)).await;
        let _ = tx.send(true);
        let result = handle.await.unwrap().unwrap();
        assert!(matches!(result, SttResult::Error { message } if message.contains("cancelled")));

        // Bad JSON response -> typed error, not content.
        let (url, _) = spawn_mock(200, "not-json", "application/json", 0).await;
        let cfg = SttBatchConfig::from_profile(&SttBatchProfileInput {
            url,
            response_type: "json".into(),
            response_text_path: "text".into(),
            ..Default::default()
        })
        .unwrap();
        assert!(matches!(
            execute_batch(&cfg, b"a", "a.wav", None).await.unwrap(),
            SttResult::Error { .. }
        ));

        // Empty body -> Empty.
        let (url, _) = spawn_mock(200, "   ", "text/plain", 0).await;
        let cfg = SttBatchConfig::from_profile(&SttBatchProfileInput {
            url,
            ..Default::default()
        })
        .unwrap();
        assert_eq!(
            execute_batch(&cfg, b"a", "a.wav", None).await.unwrap(),
            SttResult::Empty
        );
    }

    #[tokio::test]
    async fn config_validation_errors_and_echoed_request_errors_redact_stt_secrets() {
        let secret = "stt-fake-secret-1234";

        // Invalid URL/userinfo and unsupported scheme errors must not echo the
        // secret embedded in the URL/query.
        let mut bad = SttBatchProfileInput {
            url: format!("https://user:{secret}@api.example.com/audio"),
            api_key: secret.into(),
            ..Default::default()
        };
        let err = SttBatchConfig::from_profile(&bad).unwrap_err();
        assert!(!err.message.contains(secret), "{}", err.message);
        bad.url = format!("ftp://api.example.com/audio?key={secret}");
        let err = SttBatchConfig::from_profile(&bad).unwrap_err();
        assert!(!err.message.contains(secret), "{}", err.message);

        // A query-auth key in the URL and a 401 body echoing the key are both
        // redacted in the typed error.
        let (base, _) = spawn_mock(
            401,
            "echo key stt-query-secret-1234 in body",
            "text/plain",
            0,
        )
        .await;
        let cfg = SttBatchConfig::from_profile(&SttBatchProfileInput {
            url: format!("{base}?key=stt-query-secret-1234"),
            api_key: "stt-query-secret-1234".into(),
            auth_type: "query".into(),
            auth_header: "key".into(),
            ..Default::default()
        })
        .unwrap();
        let result = execute_batch(&cfg, b"a", "a.wav", None).await.unwrap();
        match result {
            SttResult::Error { message } => {
                assert!(!message.contains("stt-query-secret-1234"), "{message}");
                assert!(message.contains("[redacted]"), "{message}");
            }
            other => panic!("expected typed error got {other:?}"),
        }
    }
}
