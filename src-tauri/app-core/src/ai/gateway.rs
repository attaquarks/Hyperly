//! Tauri-free AI chat gateway: template rendering, HTTP/SSE streaming,
//! non-streaming JSON, cancellation, size caps and error redaction.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{AppError, ErrorCode};
use crate::json_path::get_path;
use crate::net::redact::Redactor;
use crate::net::url_policy::validate_url;
use crate::sse::SseParser;
use crate::template::{
    render_template, ChatMessage, ProviderTemplate, ProviderVariables, TemplateContent,
};
use std::collections::BTreeMap;

use super::http::{
    build_client, read_limited_bytes, IDLE_TIMEOUT_SECS, MAX_BODY_BYTES, MAX_ERROR_SNIPPET_BYTES,
    NON_STREAM_TIMEOUT_SECS,
};

/// Cooperative cancellation flag shared between the command registry and a
/// running gateway task.
#[derive(Debug, Clone, Default)]
pub struct CancelToken {
    cancelled: Arc<AtomicBool>,
}

impl CancelToken {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
    }
    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }
}

/// Events sent to the frontend over the chat channel.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum ChatEvent {
    Delta { text: String },
    Done { text: String },
    Error { code: ErrorCode, message: String },
}

fn cancelled_error() -> AppError {
    AppError::new(ErrorCode::Cancelled, "Request was cancelled")
}

/// Extract the streamed content delta from one SSE JSON payload, trying the
/// known provider shapes (OpenAI delta, Gemini candidates, Claude delta.text,
/// Cohere text, then the template's own content path).
pub fn extract_stream_delta(value: &Value, default_path: &str) -> Option<String> {
    if default_path.trim().is_empty() {
        return None;
    }
    let delta_path = default_path.replace(".message.", ".delta.");
    let candidates = [
        delta_path.as_str(),
        "choices[0].delta.content",
        "candidates[0].content.parts[0].text",
        "delta.text",
        "text",
        default_path,
    ];
    for path in candidates {
        if path.is_empty() {
            continue;
        }
        if let Ok(Some(found)) = get_path(value, path) {
            if let Some(text) = found.as_str() {
                if !text.is_empty() {
                    return Some(text.to_string());
                }
            }
        }
    }
    None
}

/// Extract the final response text from a non-streaming JSON body.
pub fn extract_content(value: &Value, default_path: &str) -> Option<String> {
    let fallback = "choices[0].message.content";
    for path in [default_path, fallback, "content[0].text", "text"] {
        if path.trim().is_empty() {
            continue;
        }
        if let Ok(Some(found)) = get_path(value, path) {
            if let Some(text) = found.as_str() {
                if !text.is_empty() {
                    return Some(text.to_string());
                }
            }
        }
    }
    None
}

fn transport_error(error: reqwest::Error, redactor: &Redactor) -> AppError {
    if error.is_timeout() {
        return AppError::new(ErrorCode::Timeout, "The provider request timed out");
    }
    if error.is_connect() {
        return AppError::new(
            ErrorCode::Network,
            redactor.redact(&format!("Could not connect to the provider: {error}")),
        );
    }
    AppError::new(
        ErrorCode::Network,
        redactor.redact(&format!("Provider request failed: {error}")),
    )
}

async fn error_snippet(response: reqwest::Response, redactor: &Redactor) -> String {
    match tokio::time::timeout(
        Duration::from_secs(5),
        read_limited_bytes(response, MAX_ERROR_SNIPPET_BYTES),
    )
    .await
    {
        Ok(Ok(bytes)) => {
            let text = String::from_utf8_lossy(&bytes);
            redactor.snippet(&text, 500)
        }
        _ => String::new(),
    }
}

async fn read_non_streaming<F>(
    mut response: reqwest::Response,
    default_path: &str,
    cancel: &CancelToken,
    on_delta: &mut F,
    redactor: &Redactor,
) -> Result<String, AppError>
where
    F: FnMut(String),
{
    let mut body: Vec<u8> = Vec::new();
    if let Some(length) = response.content_length() {
        if length > MAX_BODY_BYTES as u64 {
            return Err(AppError::new(
                ErrorCode::ResponseTooLarge,
                format!(
                    "Response is too large ({} bytes; limit {} bytes)",
                    length, MAX_BODY_BYTES
                ),
            ));
        }
    }
    loop {
        if cancel.is_cancelled() {
            return Err(cancelled_error());
        }
        match tokio::time::timeout(Duration::from_millis(100), response.chunk()).await {
            Err(_) => continue,
            Ok(Ok(Some(chunk))) => {
                if body.len() + chunk.len() > MAX_BODY_BYTES {
                    return Err(AppError::new(
                        ErrorCode::ResponseTooLarge,
                        format!("Response exceeded the {} byte limit", MAX_BODY_BYTES),
                    ));
                }
                body.extend_from_slice(&chunk);
            }
            Ok(Ok(None)) => break,
            Ok(Err(error)) => {
                return Err(transport_error(error, redactor));
            }
        }
    }
    let bytes = body;
    let text = String::from_utf8_lossy(&bytes);
    let value: Value = serde_json::from_str(&text).map_err(|error| {
        AppError::new(
            ErrorCode::ProviderError,
            format!(
                "Provider response was not valid JSON ({}): {}",
                error,
                redactor.snippet(&text, 300)
            ),
        )
    })?;
    let content = extract_content(&value, default_path).ok_or_else(|| {
        AppError::new(
            ErrorCode::ProviderError,
            format!("Provider response had no content at path '{default_path}'"),
        )
    })?;
    on_delta(content.clone());
    Ok(content)
}

fn process_sse_event(
    data: &str,
    default_path: &str,
    accumulated: &mut String,
    on_delta: &mut impl FnMut(String),
    redactor: &Redactor,
) -> Result<(), AppError> {
    let trimmed = data.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
        return Ok(());
    };
    if let Some(error) = value.get("error") {
        return Err(AppError::new(
            ErrorCode::ProviderError,
            format!(
                "Provider error: {}",
                redactor.snippet(&error.to_string(), 300)
            ),
        ));
    }
    if let Some(delta) = extract_stream_delta(&value, default_path) {
        accumulated.push_str(&delta);
        on_delta(delta);
    }
    Ok(())
}

async fn read_stream<F>(
    mut response: reqwest::Response,
    default_path: &str,
    cancel: &CancelToken,
    on_delta: &mut F,
    redactor: &Redactor,
    idle: Duration,
) -> Result<String, AppError>
where
    F: FnMut(String),
{
    let mut parser = SseParser::new();
    let mut accumulated = String::new();
    let mut last_activity = Instant::now();
    let mut saw_done = false;

    loop {
        if cancel.is_cancelled() {
            return Err(cancelled_error());
        }
        if last_activity.elapsed() > idle {
            return Err(AppError::new(
                ErrorCode::Timeout,
                "The provider stream went idle",
            ));
        }
        let remaining = idle.saturating_sub(last_activity.elapsed());
        let wait = remaining.min(Duration::from_millis(100));
        match tokio::time::timeout(wait, response.chunk()).await {
            Err(_) => continue,
            Ok(Ok(None)) => break,
            Ok(Err(error)) => {
                if cancel.is_cancelled() {
                    return Err(cancelled_error());
                }
                return Err(transport_error(error, redactor));
            }
            Ok(Ok(Some(chunk))) => {
                last_activity = Instant::now();
                for event in parser.push(&chunk) {
                    if event.is_done() {
                        saw_done = true;
                        break;
                    }
                    process_sse_event(
                        &event.data,
                        default_path,
                        &mut accumulated,
                        on_delta,
                        redactor,
                    )?;
                }
                if saw_done {
                    break;
                }
            }
        }
    }
    if !saw_done {
        for event in parser.finish() {
            if event.is_done() {
                break;
            }
            process_sse_event(
                &event.data,
                default_path,
                &mut accumulated,
                on_delta,
                redactor,
            )?;
        }
    }
    Ok(accumulated)
}

/// Chat request sent by the frontend to `chat_start`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ChatRequest {
    /// Saved provider id or built-in registry id (e.g. "openai").
    pub provider_id: String,
    /// Caller variable overrides (merged over the saved provider variables).
    pub variables: BTreeMap<String, String>,
    /// Base system prompt supplied by the caller (Ask prompt / Listen preset+knowledge).
    pub base_system_prompt: String,
    /// The current user message (`{{TEXT}}`).
    pub user_text: String,
    /// Conversation history for `{{HISTORY}}`.
    pub history: Vec<ChatMessage>,
    /// Image data (base64) for `{{IMAGE}}`.
    pub images: Vec<String>,
    /// True = skip personal context / response style composition (vision probe).
    pub raw_system_prompt: bool,
    /// None = use the template's streaming flag.
    pub streaming: Option<bool>,
}

/// UX guard: a template that references `{{API_KEY}}` must have a non-empty
/// key, otherwise the request would go out with an empty credential and fail
/// at the provider with an opaque 401. Returns the same message the TS client
/// surfaced (`Missing required variable: api_key...`).
pub fn ensure_required_api_key(
    template: &ProviderTemplate,
    variables: &ProviderVariables,
) -> Result<(), AppError> {
    let referenced = template.url.contains("{{API_KEY}}")
        || template
            .headers
            .iter()
            .any(|(name, value)| name.contains("{{API_KEY}}") || value.contains("{{API_KEY}}"))
        || template
            .body
            .as_ref()
            .and_then(|body| serde_json::to_string(body).ok())
            .map(|serialized| serialized.contains("{{API_KEY}}"))
            .unwrap_or(false);
    if referenced {
        let key = variables
            .get("API_KEY")
            .map(|value| value.trim())
            .unwrap_or("");
        if key.is_empty() {
            return Err(AppError::new(
                ErrorCode::MissingVariable,
                "Missing required variable: api_key. Please configure it in settings.",
            ));
        }
    }
    Ok(())
}

/// Timeouts for one gateway call (overridable in tests).
#[derive(Debug, Clone, Copy)]
pub struct GatewayTimeouts {
    pub idle: Duration,
    pub non_stream_total: Duration,
}

impl Default for GatewayTimeouts {
    fn default() -> Self {
        Self {
            idle: Duration::from_secs(IDLE_TIMEOUT_SECS),
            non_stream_total: Duration::from_secs(NON_STREAM_TIMEOUT_SECS),
        }
    }
}

/// Execute one chat request against a rendered provider template.
///
/// `on_delta` receives each text increment (one delta per SSE content event,
/// or the full content once for non-streaming responses); the returned value
/// is the complete accumulated text. Errors are redacted with `redactor`.
pub async fn run_chat<F>(
    template: &ProviderTemplate,
    variables: &ProviderVariables,
    content: &TemplateContent,
    redactor: &Redactor,
    streaming: bool,
    cancel: CancelToken,
    on_delta: F,
) -> Result<String, AppError>
where
    F: FnMut(String),
{
    run_chat_with_timeouts(
        template,
        variables,
        content,
        redactor,
        streaming,
        cancel,
        on_delta,
        GatewayTimeouts::default(),
    )
    .await
}

pub async fn run_chat_with_timeouts<F>(
    template: &ProviderTemplate,
    variables: &ProviderVariables,
    content: &TemplateContent,
    redactor: &Redactor,
    streaming: bool,
    cancel: CancelToken,
    mut on_delta: F,
    timeouts: GatewayTimeouts,
) -> Result<String, AppError>
where
    F: FnMut(String),
{
    if cancel.is_cancelled() {
        return Err(cancelled_error());
    }
    ensure_required_api_key(template, variables)?;
    let request = render_template(template, variables, content)?;
    let parsed_url = validate_url(&request.url, crate::net::url_policy::UrlPolicy::strict())
        .map_err(|error| AppError::new(ErrorCode::InvalidUrl, redactor.redact(&error.message)))?;
    if !matches!(parsed_url.scheme(), "http" | "https") {
        return Err(AppError::new(
            ErrorCode::UnsupportedScheme,
            format!("Unsupported URL scheme '{}'", parsed_url.scheme()),
        ));
    }
    let total_timeout = if streaming {
        None
    } else {
        Some(timeouts.non_stream_total)
    };
    let client = build_client(total_timeout)?;
    let method = reqwest::Method::from_bytes(request.method.as_bytes()).map_err(|_| {
        AppError::new(
            ErrorCode::InvalidTemplate,
            format!("Unsupported HTTP method '{}'", request.method),
        )
    })?;
    let mut req = client.request(method, parsed_url);
    let mut has_content_type = false;
    for (name, value) in &request.headers {
        if name.eq_ignore_ascii_case("content-type") {
            has_content_type = true;
        }
        req = req.header(name.as_str(), value.as_str());
    }
    if let Some(body) = &request.body {
        if !has_content_type {
            req = req.header("Content-Type", "application/json");
        }
        let serialized = serde_json::to_string(body)
            .map_err(|error| AppError::new(ErrorCode::InvalidTemplate, error.to_string()))?;
        req = req.body(serialized);
    }
    if cancel.is_cancelled() {
        return Err(cancelled_error());
    }
    // Race the request against cancellation so chat_cancel aborts an
    // in-flight non-streaming connect/read too, not only SSE streams.
    let response = {
        let send = req.send();
        tokio::pin!(send);
        loop {
            tokio::select! {
                result = &mut send => {
                    break result.map_err(|error| transport_error(error, redactor))?;
                }
                _ = tokio::time::sleep(Duration::from_millis(50)) => {
                    if cancel.is_cancelled() {
                        return Err(cancelled_error());
                    }
                }
            }
        }
    };
    let status = response.status();
    if !status.is_success() {
        let snippet = error_snippet(response, redactor).await;
        return Err(AppError::new(
            ErrorCode::ProviderError,
            if snippet.trim().is_empty() {
                format!("Provider returned HTTP {}", status.as_u16())
            } else {
                format!("Provider returned HTTP {}: {}", status.as_u16(), snippet)
            },
        ));
    }
    let default_path = template.response_content_path.as_deref().unwrap_or("");
    if streaming {
        read_stream(
            response,
            default_path,
            &cancel,
            &mut on_delta,
            redactor,
            timeouts.idle,
        )
        .await
    } else {
        read_non_streaming(response, default_path, &cancel, &mut on_delta, redactor).await
    }
}

#[cfg(test)]
mod tests;
