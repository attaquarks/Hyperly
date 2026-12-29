//! BYOK (bring your own key) connection testing.
//!
//! The dashboard's simple provider form needs a Test button that answers in
//! plain language: is this OpenAI-compatible endpoint reachable, does the key
//! work, and — most importantly — DOES THE CONFIGURED MODEL RESPOND. The
//! request runs in Rust (the Tauri HTTP client) so CORS never touches it and
//! local servers (Ollama, LM Studio, freellmapi) just work.
//!
//! Hardening (Q03):
//! - URL policy from `hyperly-core`: https anywhere, plaintext http only for
//!   loopback; unsupported schemes and URLs with embedded credentials are
//!   rejected before any network call.
//! - Redirects are followed only when they stay on the same origin.
//! - The probe API root is derived from the discovery URL that actually worked
//!   (strip the trailing `/models`), so bases with or without `/v1` both work
//!   for AI and STT probes.
//! - The API key is redacted from every error/message path.

use crate::command_auth::require_command_window;
use std::time::Duration;

use hyperly_core::net::redact::Redactor;
use hyperly_core::net::url_policy::{validate_url, UrlPolicy};
use serde::Serialize;

const TIMEOUT_SECS: u64 = 10;
const MAX_BODY_SNIPPET: usize = 160;

#[derive(Serialize)]
pub struct ByokTestResult {
    pub ok: bool,
    /// Model ids from the endpoint's discovery (OpenAI `{ "data": [ {"id": ...} ] }`).
    pub models: Vec<String>,
    /// Plain-language outcome for the dashboard's test panel.
    pub message: String,
}

#[derive(serde::Deserialize)]
struct ModelsResponse {
    #[serde(default)]
    data: Vec<ModelEntry>,
    // Some compatible servers (older vLLM, text-generation-webui) return a
    // `models` array instead of OpenAI's `data`.
    #[serde(default)]
    models: Vec<serde_json::Value>,
}

#[derive(serde::Deserialize)]
struct ModelEntry {
    id: String,
}

fn failed(message: impl Into<String>) -> ByokTestResult {
    ByokTestResult {
        ok: false,
        models: vec![],
        message: message.into(),
    }
}

/// Candidate discovery URLs, in try order: the base as pasted (already ending
/// in /v1 or a server that serves /models), then the OpenAI-conventional
/// /v1/models.
fn discovery_urls(base: &str) -> Vec<String> {
    let trimmed = base.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Vec::new();
    }
    if trimmed.ends_with("/v1") {
        vec![format!("{}/models", trimmed)]
    } else {
        vec![
            format!("{}/v1/models", trimmed),
            format!("{}/models", trimmed),
        ]
    }
}

/// Derive the API root from the discovery URL that actually answered: strip the
/// trailing `/models`. `https://host/v1/models` -> `https://host/v1`;
/// `https://host/models` -> `https://host`.
pub(crate) fn api_root_from_discovery(discovery_url: &str) -> String {
    let trimmed = discovery_url.trim().trim_end_matches('/');
    trimmed
        .strip_suffix("/models")
        .unwrap_or(trimmed)
        .trim_end_matches('/')
        .to_string()
}

/// Build the model-probe URL for `kind` ("stt" or anything else = AI chat) from
/// a derived API root.
pub(crate) fn probe_url(api_root: &str, kind: &str) -> String {
    let root = api_root.trim_end_matches('/');
    if kind.eq_ignore_ascii_case("stt") {
        format!("{}/audio/transcriptions", root)
    } else {
        format!("{}/chat/completions", root)
    }
}

fn extract_model_ids(body: &str) -> Option<Vec<String>> {
    if let Ok(parsed) = serde_json::from_str::<ModelsResponse>(body) {
        let mut ids: Vec<String> = parsed
            .data
            .into_iter()
            .map(|m| m.id)
            .chain(parsed.models.into_iter().filter_map(|m| {
                m.get("id")
                    .or_else(|| m.get("name"))
                    .and_then(|v| v.as_str().map(|s| s.to_string()))
            }))
            .collect();
        if !ids.is_empty() {
            ids.sort();
            ids.dedup();
            return Some(ids);
        }
    }
    // Bare-array shape.
    if let Ok(entries) = serde_json::from_str::<Vec<serde_json::Value>>(body) {
        let mut ids: Vec<String> = entries
            .into_iter()
            .filter_map(|m| {
                m.get("id")
                    .or_else(|| m.get("name"))
                    .and_then(|v| v.as_str().map(|s| s.to_string()))
            })
            .collect();
        if !ids.is_empty() {
            ids.sort();
            ids.dedup();
            return Some(ids);
        }
    }
    None
}

fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(TIMEOUT_SECS))
        .redirect(crate::http_guard::same_origin_redirect_policy())
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

/// A 0.2 s silent 16 kHz mono WAV, for the STT model probe. The provider must
/// accept the audio and answer with a transcript payload — a real end-to-end
/// test of the configured model.
fn silence_wav() -> Vec<u8> {
    let mut cursor = std::io::Cursor::new(Vec::new());
    let spec = hound::WavSpec {
        channels: 1,
        sample_rate: 16000,
        bits_per_sample: 16,
        sample_format: hound::SampleFormat::Int,
    };
    let mut writer = hound::WavWriter::new(&mut cursor, spec).expect("wav writer");
    for _ in 0..3200 {
        writer.write_sample(0i16).expect("wav sample");
    }
    writer.finalize().expect("wav finalize");
    cursor.into_inner()
}

/// Run the model-aware probe: an AI provider gets a one-token chat call, an
/// STT provider gets the silence-WAV transcription. Returns (ok, message).
/// Every failure message is redacted and bounded.
async fn probe_model(
    client: &reqwest::Client,
    url: &str,
    api_key: &str,
    kind: &str,
    model: &str,
    redactor: &Redactor,
) -> (bool, String) {
    let model_trimmed = model.trim();
    let safe_url = redactor.redact_url(url);
    if kind.eq_ignore_ascii_case("stt") {
        let wav = silence_wav();
        let file_part = match reqwest::multipart::Part::bytes(wav)
            .file_name("probe.wav")
            .mime_str("audio/wav")
        {
            Ok(part) => part,
            Err(error) => return (false, format!("Could not build the model probe: {}", error)),
        };
        let form = reqwest::multipart::Form::new()
            .part("file", file_part)
            .text("model", model_trimmed.to_string());
        let mut request = client.post(url).multipart(form);
        if !api_key.trim().is_empty() {
            request = request.bearer_auth(api_key.trim());
        }
        return match request.send().await {
            Ok(response) => {
                let status = response.status().as_u16();
                let body = response.text().await.unwrap_or_default();
                if (200..300).contains(&status) {
                    (
                        true,
                        format!(
                            "Model '{}' responded to a test transcription.",
                            model_trimmed
                        ),
                    )
                } else {
                    let snippet = redactor.snippet(&body, MAX_BODY_SNIPPET);
                    (
                        false,
                        format!(
                            "The model probe failed: HTTP {} against {}{}",
                            status,
                            safe_url,
                            if snippet.trim().is_empty() {
                                String::new()
                            } else {
                                format!(" — server said: {}", snippet)
                            }
                        ),
                    )
                }
            }
            Err(error) => (
                false,
                format!(
                    "The model probe could not reach {}: {}",
                    safe_url,
                    redactor.redact(&error.to_string())
                ),
            ),
        };
    }

    // AI probe: a one-token chat completion against the configured model.
    let payload = serde_json::json!({
        "model": model_trimmed,
        "messages": [{"role": "user", "content": "ping"}],
        "max_tokens": 1,
        "stream": false
    });
    let mut request = client.post(url).json(&payload);
    if !api_key.trim().is_empty() {
        request = request.bearer_auth(api_key.trim());
    }
    match request.send().await {
        Ok(response) => {
            let status = response.status().as_u16();
            let body = response.text().await.unwrap_or_default();
            if (200..300).contains(&status) {
                (
                    true,
                    format!("Model '{}' responded to a test chat call.", model_trimmed),
                )
            } else {
                let snippet = redactor.snippet(&body, MAX_BODY_SNIPPET);
                (
                    false,
                    format!(
                        "The model probe failed: HTTP {} against {}{}",
                        status,
                        safe_url,
                        if snippet.trim().is_empty() {
                            String::new()
                        } else {
                            format!(" — server said: {}", snippet)
                        }
                    ),
                )
            }
        }
        Err(error) => (
            false,
            format!(
                "The model probe could not reach {}: {}",
                safe_url,
                redactor.redact(&error.to_string())
            ),
        ),
    }
}

/// Test one OpenAI-compatible base URL + key: discover the model list, and —
/// when a model is configured — run the real model probe (chat for AI,
/// transcription for STT). Never panics, never hangs past the timeout; every
/// failure is a structured `ok: false` with an explanation in user language.
#[tauri::command]
pub async fn byok_test_connection(
    window: tauri::WebviewWindow,
    base_url: String,
    api_key: String,
    kind: Option<String>,
    model: Option<String>,
) -> Result<ByokTestResult, String> {
    require_command_window(&window, "byok_test_connection").map_err(|e| e.message)?;
    byok_test_connection_inner(base_url, api_key, kind, model).await
}

/// Policy-free body of `byok_test_connection` (unit tests call this directly).
pub(crate) async fn byok_test_connection_inner(
    base_url: String,
    api_key: String,
    kind: Option<String>,
    model: Option<String>,
) -> Result<ByokTestResult, String> {
    let redactor = Redactor::new(&[api_key.clone()]);
    let mut result = test_connection_inner(
        &redactor,
        &base_url,
        &api_key,
        kind.as_deref(),
        model.as_deref(),
    )
    .await;
    result.message = redactor.redact(&result.message);
    Ok(result)
}

async fn test_connection_inner(
    redactor: &Redactor,
    base_url: &str,
    api_key: &str,
    kind: Option<&str>,
    model: Option<&str>,
) -> ByokTestResult {
    let trimmed_base = base_url.trim();
    if trimmed_base.is_empty() {
        return failed(
            "Enter a base URL first (for example http://localhost:1234 or https://api.openai.com/v1).",
        );
    }
    // Validate the base URL before any network call: only http/https, no
    // userinfo, plaintext only for loopback unless opted in.
    let parsed_base = match validate_url(trimmed_base, UrlPolicy::strict()) {
        Ok(url) => url,
        Err(error) => return failed(format!("That base URL cannot be used: {}", error.message)),
    };
    if !matches!(parsed_base.scheme(), "http" | "https") {
        return failed(format!(
            "Unsupported URL scheme '{}' — use https:// (or http:// for localhost).",
            parsed_base.scheme()
        ));
    }
    let kind = kind.unwrap_or("ai").trim().to_ascii_lowercase();
    let urls = discovery_urls(trimmed_base);
    if urls.is_empty() {
        return failed("Enter a base URL first.");
    }

    let client = client();
    let mut last_status: Option<u16> = None;
    let mut last_body = String::new();

    for url in &urls {
        let mut request = client.get(url);
        // Empty keys are legitimate for local servers with no auth.
        if !api_key.trim().is_empty() {
            request = request.bearer_auth(api_key.trim());
        }
        let response = match request.send().await {
            Ok(response) => response,
            Err(error) => {
                if error.is_timeout() {
                    return failed(format!(
                        "Timed out after {} s reaching {}. Is the server running on that address and port?",
                        TIMEOUT_SECS,
                        redactor.redact_url(url)
                    ));
                }
                if error.is_connect() {
                    return failed(format!(
                        "Could not connect to {}. Nothing answered there — check the server is running and the port is right.",
                        redactor.redact_url(url)
                    ));
                }
                return failed(format!(
                    "Could not reach {}: {}",
                    redactor.redact_url(url),
                    redactor.redact(&error.to_string())
                ));
            }
        };

        let status = response.status().as_u16();
        let final_url = response.url().to_string();
        let body = response.text().await.unwrap_or_default();

        if status == 200 {
            if let Some(models) = extract_model_ids(&body) {
                let count = models.len();
                // With a model configured, prove THE MODEL responds — the
                // discovery list alone proves nothing about the model.
                let mut final_message = format!(
                    "Connected. {} model(s) available via {}.",
                    count,
                    redactor.redact_url(url)
                );
                let mut ok = true;
                if let Some(model) = model.map(str::trim).filter(|m| !m.is_empty()) {
                    // The probe root comes from the URL that actually listed
                    // models, so /v1 and bare bases both resolve correctly.
                    let api_root = api_root_from_discovery(&final_url);
                    let probe = probe_url(&api_root, &kind);
                    let (probe_ok, probe_message) =
                        probe_model(&client, &probe, api_key, &kind, model, redactor).await;
                    if probe_ok {
                        final_message = format!(
                            "Connected. {} model(s) listed, and '{}' is responding.",
                            count, model
                        );
                    } else {
                        ok = false;
                        final_message = format!(
                            "{} models listed, but the model test failed. {}",
                            count, probe_message
                        );
                    }
                }
                return ByokTestResult {
                    ok,
                    models,
                    message: final_message,
                };
            }
            // 200 but not a model list: the URL answered, but it is not an
            // OpenAI-compatible API (a web page, a different protocol).
            last_status = Some(status);
            last_body = body.chars().take(MAX_BODY_SNIPPET).collect();
            continue;
        }

        last_status = Some(status);
        last_body = body.chars().take(MAX_BODY_SNIPPET).collect();
    }

    let snippet = redactor.snippet(&last_body, MAX_BODY_SNIPPET);
    let detail = if snippet.trim().is_empty() {
        String::new()
    } else {
        format!(" Server said: {}", snippet)
    };
    let message = match last_status {
        Some(401) | Some(403) => format!(
            "The API key was rejected (HTTP {}{}).",
            last_status.unwrap(),
            detail
        ),
        Some(404) => format!(
            "No OpenAI-compatible model list at that URL (HTTP 404).{} Is it really an OpenAI-compatible API?",
            detail
        ),
        Some(status) if (500..600).contains(&status) => {
            format!("The server returned an error (HTTP {}{}).", status, detail)
        }
        Some(status) => format!("The server answered HTTP {}{}.", status, detail),
        None => "No model list found at that URL.".to_string(),
    };

    failed(message)
}

#[cfg(test)]
mod tests;
