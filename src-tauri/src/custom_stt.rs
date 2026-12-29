use crate::command_auth::require_command_window;
use std::io::Cursor;
use std::time::{Duration, Instant};

use base64::Engine as _;
use hyperly_core::json_path::get_path_string as core_get_path_string;
use hyperly_core::net::url_policy::{validate_url, UrlPolicy};
use hyperly_core::template::{render_value_with_vars, validate_header};
use hyperly_core::ProviderVariables;
use serde::{Deserialize, Serialize};
use streaming_stt::{spawn_session, to_hinglish, SttStreamConfig};

const TEST_SAMPLE_WAV: &[u8] = include_bytes!("../assets/stt-test-sample.wav");
const MAX_AUDIO_BYTES: usize = 25 * 1024 * 1024;
const REQUEST_TIMEOUT_SECS: u64 = 60;
/// Upper bound on a provider response body.
const MAX_RESPONSE_BYTES: usize = 4 * 1024 * 1024;

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct CustomBatchConfig {
    pub url: String,
    pub api_key: String,
    pub model: String,
    /// "header" | "query" | "none" | "basic"
    pub auth_type: String,
    pub auth_header: String,
    pub auth_prefix: String,
    pub query_params: String,
    pub extra_headers: String,
    /// "multipart" | "binary" | "json"
    pub body_type: String,
    pub audio_field: String,
    pub extra_fields: String,
    pub json_template: String,
    /// "text" | "json"
    pub response_type: String,
    pub response_text_path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchOutcome {
    pub text: String,
    pub latency_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamTestOutcome {
    pub text: String,
    pub latency_ms: u64,
    pub partials: usize,
}

fn parse_lines(raw: &str) -> Vec<String> {
    raw.split(['\n', ';'])
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(str::to_string)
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

fn apply_placeholders(
    input: &str,
    config: &CustomBatchConfig,
    language: &str,
    audio_b64: Option<&str>,
) -> String {
    let mut out = input
        .replace("{{API_KEY}}", &config.api_key)
        .replace("{{MODEL}}", &config.model)
        .replace("{{LANGUAGE}}", language);
    if let Some(audio) = audio_b64 {
        out = out.replace("{{AUDIO_BASE64}}", audio);
    }
    out
}

/// Validate a custom batch URL through the shared policy: https anywhere,
/// http only for loopback; URL userinfo is rejected.
fn parse_allowed_url(raw: &str, placeholder_error: &str) -> Result<reqwest::Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(placeholder_error.to_string());
    }
    validate_url(trimmed, UrlPolicy::strict()).map_err(|error| error.message)
}

fn redact(text: &str, api_key: &str) -> String {
    if api_key.trim().is_empty() {
        text.to_string()
    } else {
        text.replace(api_key, "[redacted]")
    }
}

fn get_path_string(value: &serde_json::Value, path: &str) -> Result<String, String> {
    core_get_path_string(value, path)
        .map(|found| found.unwrap_or_default().trim().to_string())
        .map_err(|error| error.message)
}

/// Read a response body with a byte cap.
async fn read_limited_text(
    mut response: reqwest::Response,
    limit: usize,
    api_key: &str,
) -> Result<String, String> {
    if let Some(length) = response.content_length() {
        if length > limit as u64 {
            return Err(format!(
                "Response is too large ({} bytes; limit {} bytes)",
                length, limit
            ));
        }
    }
    let mut body: Vec<u8> = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| {
        redact(
            &format!("Could not read custom STT response: {}", e),
            api_key,
        )
    })? {
        if body.len() + chunk.len() > limit {
            return Err(format!("Response exceeded the {} byte limit", limit));
        }
        body.extend_from_slice(&chunk);
    }
    String::from_utf8(body).map_err(|_| "Response is not valid UTF-8".to_string())
}

async fn run_batch(
    config: &CustomBatchConfig,
    language: &str,
    audio: Vec<u8>,
) -> Result<BatchOutcome, String> {
    let started = Instant::now();
    if audio.is_empty() {
        return Err("Audio is empty".to_string());
    }
    if audio.len() > MAX_AUDIO_BYTES {
        return Err("Audio file is too large (limit 25 MB)".to_string());
    }
    let url_text = apply_placeholders(&config.url, config, language, None);
    let mut url = parse_allowed_url(&url_text, "Batch endpoint URL is required")?;
    for (key, value) in parse_pairs(&config.query_params, false) {
        let key = apply_placeholders(&key, config, language, None);
        let value = apply_placeholders(&value, config, language, None);
        if !key.is_empty() && !value.trim().is_empty() {
            url.query_pairs_mut().append_pair(&key, &value);
        }
    }
    match config.auth_type.trim().to_lowercase().as_str() {
        "query" => {
            let name = if config.auth_header.trim().is_empty() {
                "key"
            } else {
                config.auth_header.trim()
            };
            url.query_pairs_mut()
                .append_pair(name, config.api_key.trim());
        }
        _ => {}
    }

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(REQUEST_TIMEOUT_SECS))
        .redirect(crate::http_guard::same_origin_redirect_policy())
        .build()
        .map_err(|e| format!("HTTP client error: {}", e))?;
    let mut request = client.request(reqwest::Method::POST, url);
    for (name, value) in parse_pairs(&config.extra_headers, true) {
        let name = apply_placeholders(&name, config, language, None);
        let value = apply_placeholders(&value, config, language, None);
        if !name.is_empty() {
            validate_header(&name, &value).map_err(|error| error.message)?;
            request = request.header(name, value);
        }
    }
    match config.auth_type.trim().to_lowercase().as_str() {
        "header" => {
            let name = if config.auth_header.trim().is_empty() {
                "Authorization"
            } else {
                config.auth_header.trim()
            };
            let key = apply_placeholders(&config.api_key, config, language, None);
            let prefix = config.auth_prefix.trim();
            let value = if prefix.is_empty() {
                key
            } else {
                format!("{} {}", prefix, key)
            };
            validate_header(name, &value).map_err(|error| error.message)?;
            request = request.header(name, value);
        }
        "basic" => {
            let token =
                base64::engine::general_purpose::STANDARD.encode(config.api_key.trim().as_bytes());
            request = request.header("Authorization", format!("Basic {}", token));
        }
        _ => {}
    }

    let body_type = config.body_type.trim().to_lowercase();
    let audio_b64_cache;
    match body_type.as_str() {
        "json" => {
            audio_b64_cache = base64::engine::general_purpose::STANDARD.encode(&audio);
            if config.json_template.trim().is_empty() {
                return Err("JSON request body template is required".to_string());
            }
            let template: serde_json::Value = serde_json::from_str(config.json_template.trim())
                .map_err(|e| format!("JSON request body template is not valid JSON: {}", e))?;
            let mut vars = ProviderVariables::new();
            vars.insert("API_KEY".to_string(), config.api_key.clone());
            vars.insert("MODEL".to_string(), config.model.clone());
            vars.insert("LANGUAGE".to_string(), language.to_string());
            vars.insert("AUDIO_BASE64".to_string(), audio_b64_cache.clone());
            let rendered = render_value_with_vars(&template, &vars)
                .map_err(|error| format!("JSON request body template error: {}", error.message))?;
            let body = serde_json::to_string(&rendered)
                .map_err(|error| format!("JSON request body error: {}", error))?;
            if !config.extra_headers.to_lowercase().contains("content-type") {
                request = request.header("Content-Type", "application/json");
            }
            request = request.body(body);
        }
        "binary" => {
            if !config.extra_headers.to_lowercase().contains("content-type") {
                request = request.header("Content-Type", "audio/wav");
            }
            request = request.body(audio);
        }
        _ => {
            let field = if config.audio_field.trim().is_empty() {
                "file"
            } else {
                config.audio_field.trim()
            };
            let mut form = reqwest::multipart::Form::new().part(
                field.to_string(),
                reqwest::multipart::Part::bytes(audio)
                    .file_name("audio.wav")
                    .mime_str("audio/wav")
                    .map_err(|e| format!("Multipart error: {}", e))?,
            );
            for (key, value) in parse_pairs(&config.extra_fields, false) {
                let key = apply_placeholders(&key, config, language, None);
                let value = apply_placeholders(&value, config, language, None);
                if !key.is_empty() && !value.is_empty() {
                    form = form.text(key, value);
                }
            }
            request = request.multipart(form);
        }
    }

    let response = request.send().await.map_err(|e| {
        redact(
            &format!("Custom STT batch request failed: {}", e),
            &config.api_key,
        )
    })?;
    let status = response.status();
    let text = read_limited_text(response, MAX_RESPONSE_BYTES, &config.api_key).await?;
    if !status.is_success() {
        let snippet: String = text.chars().take(500).collect();
        return Err(redact(
            &format!("HTTP {}: {}", status.as_u16(), snippet.trim()),
            &config.api_key,
        ));
    }
    let transcript = if config.response_type.trim().eq_ignore_ascii_case("json") {
        let value: serde_json::Value = serde_json::from_str(&text).map_err(|e| {
            redact(
                &format!(
                    "Response is not valid JSON ({}): {}",
                    e,
                    text.chars().take(200).collect::<String>()
                ),
                &config.api_key,
            )
        })?;
        let path = if config.response_text_path.trim().is_empty() {
            "text"
        } else {
            config.response_text_path.trim()
        };
        let extracted = get_path_string(&value, path)?;
        if extracted.is_empty() {
            return Err(redact(
                &format!(
                    "Response JSON has no text at path '{}': {}",
                    path,
                    text.chars().take(300).collect::<String>()
                ),
                &config.api_key,
            ));
        }
        extracted
    } else {
        text.trim().to_string()
    };
    if transcript.is_empty() {
        return Err("Provider returned an empty transcript".to_string());
    }
    Ok(BatchOutcome {
        text: to_hinglish(&transcript),
        latency_ms: started.elapsed().as_millis() as u64,
    })
}

#[tauri::command]
pub async fn custom_stt_batch(
    window: tauri::WebviewWindow,
    config: CustomBatchConfig,
    language: Option<String>,
    audio_b64: String,
) -> Result<BatchOutcome, String> {
    require_command_window(&window, "custom_stt_batch").map_err(|e| e.message)?;
    let audio = base64::engine::general_purpose::STANDARD
        .decode(audio_b64.trim())
        .map_err(|e| format!("Invalid audio encoding: {}", e))?;
    run_batch(&config, language.as_deref().unwrap_or(""), audio).await
}

#[tauri::command]
pub async fn custom_stt_batch_test(
    window: tauri::WebviewWindow,
    config: CustomBatchConfig,
    language: Option<String>,
) -> Result<BatchOutcome, String> {
    require_command_window(&window, "custom_stt_batch_test").map_err(|e| e.message)?;
    run_batch(
        &config,
        language.as_deref().unwrap_or(""),
        TEST_SAMPLE_WAV.to_vec(),
    )
    .await
}

fn sample_pcm16() -> Result<Vec<f32>, String> {
    let cursor = Cursor::new(TEST_SAMPLE_WAV);
    let mut reader =
        hound::WavReader::new(cursor).map_err(|e| format!("Sample WAV read error: {}", e))?;
    let spec = reader.spec();
    if spec.channels != 1 || spec.sample_rate != 16000 || spec.bits_per_sample != 16 {
        return Err("Bundled test sample must be 16 kHz mono PCM16".to_string());
    }
    let samples: Vec<f32> = reader
        .samples::<i16>()
        .filter_map(Result::ok)
        .map(|sample| sample as f32 / 32768.0)
        .collect();
    Ok(samples)
}

#[tauri::command]
pub async fn custom_stt_stream_test(
    window: tauri::WebviewWindow,
    config: SttStreamConfig,
) -> Result<StreamTestOutcome, String> {
    require_command_window(&window, "custom_stt_stream_test").map_err(|e| e.message)?;
    let started = Instant::now();
    let samples = sample_pcm16()?;
    let (session, mut events) = spawn_session(config)?;
    let sender = tauri::async_runtime::spawn(async move {
        for chunk in samples.chunks(1600) {
            if session.audio_tx.send(chunk.to_vec()).is_err() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
        // Trailing silence lets server-VAD profiles finalize too.
        for _ in 0..30 {
            if session.audio_tx.send(vec![0.0f32; 1600]).is_err() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
        let _ = session.commit_tx.send(());
        tokio::time::sleep(Duration::from_secs(8)).await;
        drop(session);
    });
    let mut finals = Vec::new();
    let mut partials = 0usize;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(18);
    loop {
        let now = tokio::time::Instant::now();
        if now >= deadline {
            break;
        }
        match tokio::time::timeout(deadline - now, events.recv()).await {
            Ok(Some(event)) => {
                if event.text.starts_with("__status__:") {
                    sender.abort();
                    return Err(event
                        .text
                        .trim_start_matches("__status__:")
                        .trim()
                        .to_string());
                }
                if event.is_final {
                    if !event.text.trim().is_empty() {
                        finals.push(event.text);
                    }
                    break;
                } else {
                    partials += 1;
                }
            }
            Ok(None) => break,
            Err(_) => break,
        }
    }
    sender.abort();
    let text = finals.join(" ").trim().to_string();
    if text.is_empty() {
        return Err(
            "Connected, but no final transcript returned for the test sample. Check the event JSON paths and commit/start messages."
                .to_string(),
        );
    }
    Ok(StreamTestOutcome {
        text,
        latency_ms: started.elapsed().as_millis() as u64,
        partials,
    })
}

#[tauri::command]
pub fn stt_test_sample_base64() -> String {
    base64::engine::general_purpose::STANDARD.encode(TEST_SAMPLE_WAV)
}

#[tauri::command]
pub fn transliterate_hinglish(text: String) -> String {
    to_hinglish(&text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn template_and_path_helpers() {
        let config = CustomBatchConfig {
            model: "saaras:v4".to_string(),
            api_key: "secret".to_string(),
            ..Default::default()
        };
        assert_eq!(
            apply_placeholders("model={{MODEL}}&lang={{LANGUAGE}}", &config, "ur-IN", None),
            "model=saaras:v4&lang=ur-IN"
        );
        assert_eq!(
            get_path_string(&serde_json::json!({"data":{"text":" hi "}}), "data.text").unwrap(),
            "hi"
        );
        assert!(parse_allowed_url("http://localhost:9000/stt", "x").is_ok());
        assert!(parse_allowed_url("http://127.0.0.1:9000/stt", "x").is_ok());
        assert!(parse_allowed_url("http://example.com/stt", "x").is_err());
        assert!(parse_allowed_url("https://example.com/stt", "x").is_ok());
    }

    #[test]
    fn bundled_sample_is_valid_pcm16_16k_mono() {
        let cursor = Cursor::new(TEST_SAMPLE_WAV);
        let mut reader = hound::WavReader::new(cursor).expect("valid wav");
        let spec = reader.spec();
        assert_eq!(spec.sample_rate, 16000);
        assert_eq!(spec.channels, 1);
        assert_eq!(spec.bits_per_sample, 16);
        let sample_count = reader.samples::<i16>().count();
        assert!(sample_count > 8000, "sample too short: {}", sample_count);
    }

    #[test]
    fn path_parser_supports_brackets_and_numeric_segments() {
        let value = serde_json::json!({
            "results": [{"transcript": "hello world"}],
            "data": {"segments": [{"text": "a"}, {"text": "b"}]}
        });
        assert_eq!(
            get_path_string(&value, "results[0].transcript").unwrap(),
            "hello world"
        );
        assert_eq!(
            get_path_string(&value, "results.0.transcript").unwrap(),
            "hello world"
        );
        assert_eq!(
            get_path_string(&value, "data.segments.1.text").unwrap(),
            "b"
        );
        assert_eq!(get_path_string(&value, "missing[0]").unwrap(), "");
    }

    #[test]
    fn url_policy_rejects_userinfo_and_non_loopback_http() {
        assert!(parse_allowed_url("https://example.com/stt", "x").is_ok());
        assert!(parse_allowed_url("http://localhost:9000/stt", "x").is_ok());
        assert!(parse_allowed_url("http://[::1]:9000/stt", "x").is_ok());
        assert!(parse_allowed_url("http://example.com/stt", "x").is_err());
        assert!(parse_allowed_url("ftp://example.com/stt", "x").is_err());
        let err = parse_allowed_url("https://user:pw@example.com/stt", "x").unwrap_err();
        assert!(err.contains("credentials"), "{}", err);
    }

    #[tokio::test]
    async fn json_template_substitutes_values_as_json_strings() {
        use crate::test_support::{MockResponse, MockServer};
        let server = MockServer::start(|_| MockResponse::text(200, "hi")).await;
        let config = CustomBatchConfig {
            url: format!("{}/stt", server.base_url()),
            api_key: "KEY-QUOTE-\"-VALUE".to_string(),
            model: "evil\"model".to_string(),
            body_type: "json".to_string(),
            json_template: r#"{"model":"{{MODEL}}","key":"{{API_KEY}}","audio":"{{AUDIO_BASE64}}","lang":"{{LANGUAGE}}"}"#.to_string(),
            response_type: "text".to_string(),
            ..Default::default()
        };
        let outcome = run_batch(&config, "en", b"RIFF-test-audio".to_vec())
            .await
            .expect("batch ok");
        assert_eq!(outcome.text, "hi");
        let requests = server.requests();
        assert_eq!(requests.len(), 1);
        let sent: serde_json::Value =
            serde_json::from_str(&requests[0].body_text()).expect("valid JSON body");
        assert_eq!(sent["model"], "evil\"model");
        assert_eq!(sent["key"], "KEY-QUOTE-\"-VALUE");
        assert_eq!(sent["lang"], "en");
        let expected_audio = base64::engine::general_purpose::STANDARD.encode(b"RIFF-test-audio");
        assert_eq!(sent["audio"], expected_audio);
    }

    #[tokio::test]
    async fn invalid_json_template_is_rejected_before_any_request() {
        use crate::test_support::{MockResponse, MockServer};
        let server = MockServer::start(|_| MockResponse::text(200, "hi")).await;
        let config = CustomBatchConfig {
            url: format!("{}/stt", server.base_url()),
            body_type: "json".to_string(),
            json_template: "{not valid json".to_string(),
            response_type: "text".to_string(),
            ..Default::default()
        };
        let err = run_batch(&config, "en", b"audio".to_vec())
            .await
            .unwrap_err();
        assert!(err.contains("not valid JSON"), "{}", err);
        assert!(server.requests().is_empty());
    }

    #[tokio::test]
    async fn header_injection_via_placeholder_is_rejected() {
        use crate::test_support::{MockResponse, MockServer};
        let server = MockServer::start(|_| MockResponse::text(200, "hi")).await;
        let config = CustomBatchConfig {
            url: format!("{}/stt", server.base_url()),
            api_key: "abc\r\nX-Evil: 1".to_string(),
            auth_type: "header".to_string(),
            auth_header: "Authorization".to_string(),
            auth_prefix: "Bearer".to_string(),
            body_type: "binary".to_string(),
            response_type: "text".to_string(),
            ..Default::default()
        };
        let err = run_batch(&config, "en", b"audio".to_vec())
            .await
            .unwrap_err();
        assert!(err.contains("control character"), "{}", err);
        assert!(server.requests().is_empty());
    }

    #[tokio::test]
    async fn array_response_path_extracts_transcript() {
        use crate::test_support::{MockResponse, MockServer};
        let server = MockServer::start(|_| {
            MockResponse::json(200, r#"{"results":[{"transcript":"hello world"}]}"#)
        })
        .await;
        let config = CustomBatchConfig {
            url: format!("{}/stt", server.base_url()),
            body_type: "binary".to_string(),
            response_type: "json".to_string(),
            response_text_path: "results[0].transcript".to_string(),
            ..Default::default()
        };
        let outcome = run_batch(&config, "en", b"audio".to_vec())
            .await
            .expect("batch ok");
        assert_eq!(outcome.text, "hello world");
    }

    #[tokio::test]
    async fn json_response_errors_are_redacted() {
        use crate::test_support::{MockResponse, MockServer};
        let key = "SECRETVALUE-999";
        let body = format!("this is not json at all and echoes {key}");
        let server = MockServer::start(move |_| MockResponse::text(200, body.clone())).await;
        let config = CustomBatchConfig {
            url: format!("{}/stt", server.base_url()),
            api_key: key.to_string(),
            body_type: "binary".to_string(),
            response_type: "json".to_string(),
            ..Default::default()
        };
        let err = run_batch(&config, "en", b"audio".to_vec())
            .await
            .unwrap_err();
        assert!(!err.contains(key), "{}", err);
        assert!(err.contains("[redacted]"), "{}", err);
    }

    #[tokio::test]
    async fn response_size_cap_is_enforced() {
        use crate::test_support::{MockResponse, MockServer};
        let server = MockServer::start(|_| MockResponse::text(200, "0123456789ABCDEF")).await;
        let response = reqwest::get(format!("{}/big", server.base_url()))
            .await
            .unwrap();
        let err = read_limited_text(response, 8, "key").await.unwrap_err();
        assert!(err.contains("too large"), "{}", err);
        let response = reqwest::get(format!("{}/big", server.base_url()))
            .await
            .unwrap();
        let ok = read_limited_text(response, 100, "key").await.unwrap();
        assert_eq!(ok, "0123456789ABCDEF");
    }
}
