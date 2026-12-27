use std::io::Cursor;
use std::time::{Duration, Instant};

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use streaming_stt::{spawn_session, to_hinglish, SttStreamConfig};

const TEST_SAMPLE_WAV: &[u8] = include_bytes!("../assets/stt-test-sample.wav");
const MAX_AUDIO_BYTES: usize = 25 * 1024 * 1024;
const REQUEST_TIMEOUT_SECS: u64 = 60;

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

fn is_local_host(host: Option<&str>) -> bool {
    matches!(
        host.map(str::to_lowercase).as_deref(),
        Some("localhost") | Some("127.0.0.1") | Some("::1") | Some("[::1]")
    )
}

/// Validate a custom batch URL: https anywhere, http only for localhost.
fn parse_allowed_url(raw: &str, placeholder_error: &str) -> Result<reqwest::Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(placeholder_error.to_string());
    }
    let url = reqwest::Url::parse(trimmed).map_err(|e| format!("Invalid URL: {}", e))?;
    match url.scheme() {
        "https" => Ok(url),
        "http" if is_local_host(url.host_str()) => Ok(url),
        "http" => Err("http:// is only allowed for localhost; use https://".to_string()),
        other => Err(format!("Unsupported URL scheme: {}", other)),
    }
}

fn redact(text: &str, api_key: &str) -> String {
    if api_key.trim().is_empty() {
        text.to_string()
    } else {
        text.replace(api_key, "[redacted]")
    }
}

fn get_path_string(value: &serde_json::Value, path: &str) -> String {
    let mut current = value;
    for part in path.split('.').filter(|part| !part.trim().is_empty()) {
        match current.get(part.trim()) {
            Some(next) => current = next,
            None => return String::new(),
        }
    }
    current.as_str().unwrap_or("").trim().to_string()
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
        .build()
        .map_err(|e| format!("HTTP client error: {}", e))?;
    let mut request = client.request(reqwest::Method::POST, url);
    for (name, value) in parse_pairs(&config.extra_headers, true) {
        let name = apply_placeholders(&name, config, language, None);
        let value = apply_placeholders(&value, config, language, None);
        if !name.is_empty() {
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
            request = request.header(name, value);
        }
        "basic" => {
            let token = base64::engine::general_purpose::STANDARD
                .encode(config.api_key.trim().as_bytes());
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
            let body = apply_placeholders(
                config.json_template.trim(),
                config,
                language,
                Some(audio_b64_cache.as_str()),
            );
            if !config
                .extra_headers
                .to_lowercase()
                .contains("content-type")
            {
                request = request.header("Content-Type", "application/json");
            }
            request = request.body(body);
        }
        "binary" => {
            if !config
                .extra_headers
                .to_lowercase()
                .contains("content-type")
            {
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
    let text = response.text().await.map_err(|e| {
        redact(
            &format!("Could not read custom STT response: {}", e),
            &config.api_key,
        )
    })?;
    if !status.is_success() {
        let snippet: String = text.chars().take(500).collect();
        return Err(redact(
            &format!("HTTP {}: {}", status.as_u16(), snippet.trim()),
            &config.api_key,
        ));
    }
    let transcript = if config.response_type.trim().eq_ignore_ascii_case("json") {
        let value: serde_json::Value = serde_json::from_str(&text).map_err(|e| {
            format!(
                "Response is not valid JSON ({}): {}",
                e,
                text.chars().take(200).collect::<String>()
            )
        })?;
        let path = if config.response_text_path.trim().is_empty() {
            "text"
        } else {
            config.response_text_path.trim()
        };
        let extracted = get_path_string(&value, path);
        if extracted.is_empty() {
            return Err(format!(
                "Response JSON has no text at path '{}': {}",
                path,
                text.chars().take(300).collect::<String>()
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
    config: CustomBatchConfig,
    language: Option<String>,
    audio_b64: String,
) -> Result<BatchOutcome, String> {
    let audio = base64::engine::general_purpose::STANDARD
        .decode(audio_b64.trim())
        .map_err(|e| format!("Invalid audio encoding: {}", e))?;
    run_batch(&config, language.as_deref().unwrap_or(""), audio).await
}

#[tauri::command]
pub async fn custom_stt_batch_test(
    config: CustomBatchConfig,
    language: Option<String>,
) -> Result<BatchOutcome, String> {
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
pub async fn custom_stt_stream_test(config: SttStreamConfig) -> Result<StreamTestOutcome, String> {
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
            get_path_string(&serde_json::json!({"data":{"text":" hi "}}), "data.text"),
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

}
