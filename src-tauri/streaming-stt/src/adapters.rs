//! Per-provider streaming WebSocket adapters.
//!
//! Wire schemas follow the providers' CURRENT official docs:
//! - Deepgram: binary s16le + `{channel.alternatives[0]}` JSON (parsed in
//!   lib.rs). Server drives interim/final boundaries.
//! - ElevenLabs: client frames use `message_type` + `audio_base_64`
//!   (underscores, NOT `type`/`audio_base64` — the mismatch that silently
//!   dropped every chunk); `commit_strategy=vad` is requested explicitly
//!   because the default is `manual`, which never commits on its own.
//! - OpenAI Realtime transcription: `session.update` with
//!   `session.type="transcription"`, `audio.input.format={type:"audio/pcm",
//!   rate:24000}` and `turn_detection:null` (server_vad is NOT supported for
//!   gpt-live-transcribe). Audio must be 24 kHz — resampled here from the
//!   engine's 16 kHz. Deltas are INCREMENTS per item_id, so they are
//!   accumulated and finals only arrive after `input_audio_buffer.commit`
//!   (sent on the VAD commit signal).
//! - AssemblyAI streaming: `Authorization: <api_key>` with NO `Bearer`
//!   prefix on the upgrade request, raw binary PCM s16le at 16 kHz, and no
//!   init frame. The server sends JSON: `Turn` (`transcript`, `end_of_turn`,
//!   `turn_order`, optional `language_code`), `Begin`, `SpeechStarted`,
//!   `Heartbeat`, `Termination` and `Error`. `{"type":"ForceEndpoint"}` asks
//!   the server to finalize the current turn.
//! - Gemini Live API (`BidiGenerateContent`): the API key travels as the
//!   `?key=` query param (no auth header). The client sends a `setup` JSON
//!   frame first and must wait for `setupComplete` before streaming audio.
//!   Audio goes up as JSON text frames
//!   `{"realtimeInput":{"audio":{"data":"<base64 PCM16 16k mono>","mimeType":"audio/pcm;rate=16000"}}}`.
//!   The server sends `serverContent.interimInputTranscription.text` (partial
//!   hypothesis) and `serverContent.inputTranscription.text` (finalized
//!   transcript per speech segment, verbatim mode by default; append across
//!   turns, may carry `languageCode`). Proto JSON is camelCase.
//! - Sarvam AI (saaras:v4, translit mode): `Api-Subscription-Key` header,
//!   `wss://api.sarvam.ai/speech-to-text-realtime/ws?language_code=...&
//!   model=saaras:v4&mode=translit&encoding=linear16&sample_rate=16000&
//!   endpointing=manual`. Binary PCM16 16k frames; client opens a turn with
//!   `{"event":"speech_start"}` and closes it with `{"event":"speech_end"}`
//!   (sent on the VAD commit signal); server replies with
//!   `transcript.partial` / `transcript.final` events.

use super::{encode_query_component, CustomStreamConfig, StreamEventPayload, SttStreamConfig};
use tokio_tungstenite::tungstenite::Message;

/// Accumulates OpenAI per-item transcript deltas into the full interim
/// text. Deltas arrive as INCREMENTS ("Hello," then " how are you?"), but the
/// pipeline treats interim events as the current full text, so the adapter
/// must join them.
#[derive(Default)]
pub struct TranscriptAccumulator {
    item_id: Option<String>,
    text: String,
}

/// Which wire protocol a session speaks. Defaults to Deepgram so existing
/// BYOK streaming configs keep working unchanged.
pub fn protocol_for(config: &SttStreamConfig) -> &'static str {
    match config.protocol.as_deref().map(str::trim) {
        Some("deepgram") => "deepgram",
        Some("elevenlabs") => "elevenlabs",
        Some("openai") => "openai",
        Some("assemblyai") => "assemblyai",
        Some("gemini") => "gemini",
        Some("sarvam") => "sarvam",
        Some("custom") => "custom",
        _ => {
            // No explicit protocol: keep the legacy endpoint-sniffing rule,
            // but match on the PARSED host (exact or subdomain suffix) rather
            // than a substring of the whole URL, which a path/query could spoof.
            let host = url::Url::parse(config.base_url.trim())
                .ok()
                .and_then(|parsed| parsed.host_str().map(|h| h.to_ascii_lowercase()))
                .unwrap_or_default();
            let host_is = |domain: &str| host == domain || host.ends_with(&format!(".{domain}"));
            if host_is("elevenlabs.io") {
                "elevenlabs"
            } else if host_is("openai.com") {
                "openai"
            } else if host_is("assemblyai.com") {
                "assemblyai"
            } else if host == "generativelanguage.googleapis.com" {
                "gemini"
            } else if host_is("sarvam.ai") {
                "sarvam"
            } else {
                "deepgram"
            }
        }
    }
}

fn ws_base(config: &SttStreamConfig) -> Option<String> {
    let base = config.base_url.trim().trim_end_matches('/');
    let base = base.strip_suffix("/v1").unwrap_or(base);
    Some(
        base.replacen("https://", "wss://", 1)
            .replacen("http://", "ws://", 1),
    )
}

/// The single configured language (auto-detect is native per provider, so
/// there is no hint/multi-language list any more).
fn configured_language(config: &SttStreamConfig) -> Option<String> {
    config
        .language
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

/// Whether a `scheme://host/path` URL actually carries a path component.
fn has_path(ws_base: &str) -> bool {
    match ws_base.split_once("://") {
        Some((_, rest)) => rest.contains('/'),
        None => ws_base.contains('/'),
    }
}

fn parse_lines(raw: &str) -> Vec<String> {
    raw.split(['\n', ';'])
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(str::to_string)
        .collect()
}

/// Parse `key=value` lines (query/form params) or `Name: value` lines (headers).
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

fn apply_template(input: &str, config: &SttStreamConfig, extra: &[(&str, &str)]) -> String {
    let mut out = input.to_string();
    let language = configured_language(config).unwrap_or_default();
    let sample_rate = config
        .custom
        .as_ref()
        .map(|custom| {
            if custom.sample_rate == 0 {
                16000
            } else {
                custom.sample_rate
            }
        })
        .unwrap_or(16000)
        .to_string();
    let encoding = config
        .custom
        .as_ref()
        .map(|custom| custom.audio_encoding.as_str())
        .filter(|value| !value.trim().is_empty())
        .unwrap_or("pcm_s16le")
        .to_string();
    let replacements = [
        ("{{API_KEY}}", config.api_key.as_str()),
        ("{{MODEL}}", config.model.as_str()),
        ("{{LANGUAGE}}", language.as_str()),
        ("{{SAMPLE_RATE}}", sample_rate.as_str()),
        ("{{ENCODING}}", encoding.as_str()),
    ];
    for (token, value) in replacements {
        out = out.replace(token, value);
    }
    for (token, value) in extra {
        out = out.replace(token, value);
    }
    out
}

fn append_query(url: &mut String, key: &str, value: &str) {
    url.push(if url.contains('?') { '&' } else { '?' });
    url.push_str(&encode_query_component(key));
    url.push('=');
    url.push_str(&encode_query_component(value));
}

fn custom_profile(config: &SttStreamConfig) -> Option<&CustomStreamConfig> {
    config.custom.as_ref()
}

fn custom_url(config: &SttStreamConfig) -> Option<String> {
    let profile = custom_profile(config)?;
    let raw = if profile.url.trim().is_empty() {
        config.base_url.trim()
    } else {
        profile.url.trim()
    };
    if raw.is_empty() {
        return None;
    }
    let mut url = apply_template(raw, config, &[]);
    if url.starts_with("https://") {
        url = format!("wss://{}", &url["https://".len()..]);
    } else if url.starts_with("http://") {
        url = format!("ws://{}", &url["http://".len()..]);
    }
    for (key, value) in parse_pairs(&profile.query_params, false) {
        let value = apply_template(&value, config, &[]);
        if value.trim().is_empty() {
            continue;
        }
        append_query(&mut url, &apply_template(&key, config, &[]), &value);
    }
    if profile.auth_type.trim().eq_ignore_ascii_case("query") {
        let name = if profile.auth_header.trim().is_empty() {
            "api_key"
        } else {
            profile.auth_header.trim()
        };
        append_query(
            &mut url,
            &apply_template(name, config, &[]),
            &apply_template(&config.api_key, config, &[]),
        );
    }
    Some(url)
}

/// Build the realtime URL for the session's protocol.
pub fn build_url(config: &SttStreamConfig) -> Option<String> {
    let host = ws_base(config)?;
    let protocol = protocol_for(config);
    let language = configured_language(config);
    match protocol {
        "deepgram" => {
            let mut query = format!("model={}", encode_query_component(&config.model));
            if let Some(language) = language.as_deref() {
                query.push_str("&language=");
                query.push_str(&encode_query_component(language));
            }
            Some(format!(
                "{}/v1/listen?{}&encoding=linear16&sample_rate=16000&channels=1&interim_results=true&endpointing=300&utterance_end_ms=1000",
                host, query
            ))
        }
        "elevenlabs" => {
            let mut query = format!("model_id={}", encode_query_component(&config.model));
            query.push_str("&audio_format=pcm_16000");
            // Default is `manual`: without this the server NEVER commits, so
            // committed_transcript finals never arrive (the listen-mode outage).
            query.push_str("&commit_strategy=vad");
            if let Some(language) = language.as_deref() {
                query.push_str("&language_code=");
                query.push_str(&encode_query_component(language));
            }
            query.push_str("&include_language_detection=true");
            Some(format!("{}/v1/speech-to-text/realtime?{}", host, query))
        }
        "openai" => Some(format!("{}/v1/realtime?intent=transcription", host)),
        "assemblyai" => {
            // The streaming host is `streaming.assemblyai.com` and the
            // endpoint path is `/v3/ws`.
            let endpoint = if host.trim_end_matches('/').ends_with("/v3/ws") {
                host.trim_end_matches('/').to_string()
            } else if !has_path(&host) {
                format!("{}/v3/ws", host.trim_end_matches('/'))
            } else {
                host.trim_end_matches('/').to_string()
            };
            let mut query = format!(
                "speech_model={}&sample_rate=16000&encoding=pcm_s16le&language_detection=true",
                encode_query_component(&config.model)
            );
            // Single-language steering: only when a concrete language is set.
            if let Some(language) = language.as_deref() {
                query.push_str("&language_codes=");
                query.push_str(&encode_query_component(language));
            }
            Some(format!("{}?{}", endpoint, query))
        }
        "gemini" => Some(format!(
            "{}/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key={}",
            host,
            encode_query_component(&config.api_key)
        )),
        "sarvam" => {
            let endpoint = if host.trim_end_matches('/').ends_with("/speech-to-text-realtime/ws") {
                host.trim_end_matches('/').to_string()
            } else if !has_path(&host) {
                format!("{}/speech-to-text-realtime/ws", host.trim_end_matches('/'))
            } else {
                host.trim_end_matches('/').to_string()
            };
            let bare = language
                .as_deref()
                .map(|value| value.trim().to_string())
                .filter(|value| {
                    let lower = value.to_lowercase();
                    !lower.is_empty() && lower != "auto" && lower != "multi"
                });
            let code = match bare.as_deref() {
                None => "auto".to_string(),
                Some(value) if value.contains('-') => value.to_string(),
                Some(value) => match value.to_lowercase().as_str() {
                    "ur" => "ur-IN".to_string(),
                    "hi" => "hi-IN".to_string(),
                    "en" => "en-IN".to_string(),
                    "bn" => "bn-IN".to_string(),
                    "gu" => "gu-IN".to_string(),
                    "kn" => "kn-IN".to_string(),
                    "ml" => "ml-IN".to_string(),
                    "mr" => "mr-IN".to_string(),
                    "or" | "od" => "or-IN".to_string(),
                    "pa" => "pa-IN".to_string(),
                    "ta" => "ta-IN".to_string(),
                    "te" => "te-IN".to_string(),
                    "as" => "as-IN".to_string(),
                    "ne" => "ne-IN".to_string(),
                    "kok" => "kok-IN".to_string(),
                    "ks" => "ks-IN".to_string(),
                    "sd" => "sd-IN".to_string(),
                    "sa" => "sa-IN".to_string(),
                    "sat" => "sat-IN".to_string(),
                    "mni" => "mni-IN".to_string(),
                    "brx" => "brx-IN".to_string(),
                    "mai" => "mai-IN".to_string(),
                    "doi" => "doi-IN".to_string(),
                    other => format!("{}-IN", other),
                },
            };
            Some(format!(
                "{}?language_code={}&model={}&mode=translit&encoding=linear16&sample_rate=16000&endpointing=manual",
                endpoint,
                encode_query_component(&code),
                encode_query_component(&config.model),
            ))
        }
        "custom" => custom_url(config),
        _ => None,
    }
}

/// Auth headers for the WebSocket upgrade request.
pub fn auth_headers(config: &SttStreamConfig) -> Vec<(String, String)> {
    let protocol = protocol_for(config);
    match protocol {
        "elevenlabs" => vec![("xi-api-key".to_string(), config.api_key.clone())],
        "openai" => vec![
            (
                "Authorization".to_string(),
                format!("Bearer {}", config.api_key),
            ),
            ("OpenAI-Beta".to_string(), "realtime=v1".to_string()),
        ],
        "assemblyai" => vec![("Authorization".to_string(), config.api_key.clone())],
        "gemini" => Vec::new(),
        "sarvam" => vec![("Api-Subscription-Key".to_string(), config.api_key.clone())],
        "custom" => {
            let mut headers = Vec::new();
            if let Some(profile) = custom_profile(config) {
                for (name, value) in parse_pairs(&profile.extra_headers, true) {
                    headers.push((
                        apply_template(&name, config, &[]),
                        apply_template(&value, config, &[]),
                    ));
                }
                if profile.auth_type.trim().eq_ignore_ascii_case("header") {
                    let name = if profile.auth_header.trim().is_empty() {
                        "Authorization"
                    } else {
                        profile.auth_header.trim()
                    };
                    let key = apply_template(&config.api_key, config, &[]);
                    let prefix = profile.auth_prefix.trim();
                    let value = if prefix.is_empty() {
                        key
                    } else {
                        format!("{} {}", apply_template(prefix, config, &[]), key)
                    };
                    headers.push((apply_template(name, config, &[]), value));
                }
            }
            headers
        }
        _ => {
            if config.base_url.to_lowercase().contains("deepgram.com") {
                vec![(
                    "Authorization".to_string(),
                    format!("Token {}", config.api_key),
                )]
            } else {
                vec![(
                    "Authorization".to_string(),
                    format!("Bearer {}", config.api_key),
                )]
            }
        }
    }
}

/// Resample mono s16le audio from the engine's 16 kHz to the 24 kHz that the
/// OpenAI realtime sessions require (exact 3:2 ratio, linear interp).
fn resample_16k_to_24k(samples: &[i16]) -> Vec<i16> {
    if samples.len() < 2 {
        return samples.to_vec();
    }
    // 16k -> 24k is exactly 3:2; emit round(len * 1.5) samples so the final
    // input sample is always preserved (the test pins this).
    let out_len = ((samples.len() as f64) * 1.5).round() as usize;
    let mut out = Vec::with_capacity(out_len);
    let last_index = (samples.len() - 1) as f64;
    for j in 0..out_len {
        let position = (j as f64 * 2.0 / 3.0).min(last_index);
        let index = position.floor() as usize;
        let fraction = position - index as f64;
        let a = samples[index] as f64;
        let b = samples[(index + 1).min(samples.len() - 1)] as f64;
        out.push((a + (b - a) * fraction).round().clamp(-32768.0, 32767.0) as i16);
    }
    out
}

/// First text frame to send after connecting, if the protocol requires one.
pub fn init_message(config: &SttStreamConfig) -> Option<String> {
    let protocol = protocol_for(config);
    let language = configured_language(config);
    match protocol {
        "openai" => {
            // gpt-live-transcribe takes `languages` (plural, never singular
            // `language`) and does NOT support server_vad — turn_detection
            // must be null and the client commits at utterance boundaries.
            let mut transcription = serde_json::json!({ "model": config.model });
            if let Some(language) = language {
                transcription["languages"] =
                    serde_json::Value::Array(vec![serde_json::Value::String(language)]);
            }
            if let Some(prompt) = config.prompt.as_deref().filter(|p| !p.trim().is_empty()) {
                transcription["prompt"] = serde_json::Value::String(prompt.to_string());
            }
            if !config.keywords.is_empty() {
                transcription["keywords"] = serde_json::Value::Array(
                    config
                        .keywords
                        .iter()
                        .map(|keyword| serde_json::Value::String(keyword.clone()))
                        .collect(),
                );
            }
            Some(
                serde_json::json!({
                    "type": "session.update",
                    "session": {
                        "type": "transcription",
                        "audio": {
                            "input": {
                                "format": { "type": "audio/pcm", "rate": 24000 },
                                "transcription": transcription,
                                "turn_detection": null,
                            }
                        }
                    }
                })
                .to_string(),
            )
        }
        "gemini" => {
            // The Live API expects a `setup` frame before any audio; an empty
            // `languageCodes` list means native auto-detection.
            let model = config.model.trim();
            let model = if model.starts_with("models/") {
                model.to_string()
            } else {
                format!("models/{}", model)
            };
            let language_codes: Vec<serde_json::Value> = match language {
                Some(language) => vec![serde_json::Value::String(language)],
                None => Vec::new(),
            };
            Some(
                serde_json::json!({
                    "setup": {
                        "model": model,
                        "generationConfig": { "responseModalities": ["TEXT"] },
                        "inputAudioTranscription": { "languageCodes": language_codes },
                    }
                })
                .to_string(),
            )
        }
        // Deepgram, ElevenLabs, AssemblyAI and Sarvam need no init frame.
        "custom" => custom_profile(config)
            .map(|profile| profile.init_message.trim())
            .filter(|message| !message.is_empty())
            .map(|message| apply_template(message, config, &[])),
        _ => None,
    }
}

/// Wrap one hop of s16le mono audio for the wire.
pub fn audio_message(config: &SttStreamConfig, samples: &[i16]) -> Result<Message, String> {
    let bytes: Vec<u8> = samples
        .iter()
        .flat_map(|sample| sample.to_le_bytes())
        .collect();
    match protocol_for(config) {
        "deepgram" | "assemblyai" | "sarvam" => Ok(Message::Binary(bytes)),
        "elevenlabs" => {
            use base64::Engine as _;
            Ok(Message::Text(
                serde_json::json!({
                    "message_type": "input_audio_chunk",
                    "audio_base_64": base64::engine::general_purpose::STANDARD.encode(bytes),
                    "commit": false,
                    "sample_rate": 16000,
                })
                .to_string(),
            ))
        }
        "openai" => {
            use base64::Engine as _;
            let resampled = resample_16k_to_24k(samples);
            let bytes: Vec<u8> = resampled
                .iter()
                .flat_map(|sample| sample.to_le_bytes())
                .collect();
            Ok(Message::Text(
                serde_json::json!({
                    "type": "input_audio_buffer.append",
                    "audio": base64::engine::general_purpose::STANDARD.encode(bytes),
                })
                .to_string(),
            ))
        }
        "gemini" => {
            use base64::Engine as _;
            // Gemini takes PCM16 at 16 kHz base64-encoded inside a JSON text
            // frame — no resampling needed.
            Ok(Message::Text(
                serde_json::json!({
                    "realtimeInput": {
                        "audio": {
                            "data": base64::engine::general_purpose::STANDARD.encode(bytes),
                            "mimeType": "audio/pcm;rate=16000",
                        }
                    }
                })
                .to_string(),
            ))
        }
        "custom" => {
            let profile = custom_profile(config).ok_or("custom profile missing")?;
            let wants_24k = profile.sample_rate == 24000;
            let resampled;
            let pcm: &[i16] = if wants_24k {
                resampled = resample_16k_to_24k(samples);
                &resampled
            } else {
                samples
            };
            let bytes: Vec<u8> = pcm.iter().flat_map(|sample| sample.to_le_bytes()).collect();
            let frame_type = profile.frame_type.trim().to_lowercase();
            if frame_type == "json" || frame_type == "json_base64" {
                use base64::Engine as _;
                let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
                let template = if profile.audio_template.trim().is_empty() {
                    r#"{"audio":"{{AUDIO_BASE64}}"}"#
                } else {
                    profile.audio_template.trim()
                };
                let text = apply_template(template, config, &[("{{AUDIO_BASE64}}", b64.as_str())]);
                Ok(Message::Text(text))
            } else {
                Ok(Message::Binary(bytes))
            }
        }
        other => Err(format!("no audio transport for protocol {other}")),
    }
}

/// Message to open a manual turn, if the protocol needs one. Sarvam's realtime
/// WebSocket uses `endpointing=manual`, so each utterance starts with
/// `speech_start` before audio and ends with `speech_end` on commit.
pub fn start_message(config: &SttStreamConfig) -> Option<String> {
    match protocol_for(config) {
        "sarvam" => Some(serde_json::json!({ "event": "speech_start" }).to_string()),
        "custom" => custom_profile(config)
            .map(|profile| profile.start_message.trim())
            .filter(|message| !message.is_empty())
            .map(|message| apply_template(message, config, &[])),
        _ => None,
    }
}

/// Message to send on the VAD commit signal (utterance boundary), if the
/// protocol needs one. OpenAI (manual commit), AssemblyAI (`ForceEndpoint`),
/// Gemini (`audioStreamEnd`) and Sarvam (`speech_end`) act on it. Deepgram
/// drives its own endpointing and ElevenLabs commits itself via the
/// `commit_strategy=vad` session.
pub fn commit_message(config: &SttStreamConfig) -> Option<String> {
    match protocol_for(config) {
        "openai" => Some(serde_json::json!({ "type": "input_audio_buffer.commit" }).to_string()),
        "assemblyai" => Some(serde_json::json!({ "type": "ForceEndpoint" }).to_string()),
        "gemini" => {
            Some(serde_json::json!({ "realtimeInput": { "audioStreamEnd": true } }).to_string())
        }
        "sarvam" => Some(serde_json::json!({ "event": "speech_end" }).to_string()),
        "custom" => custom_profile(config)
            .map(|profile| profile.commit_message.trim())
            .filter(|message| !message.is_empty())
            .map(|message| apply_template(message, config, &[])),
        _ => None,
    }
}

fn push_language(languages: &mut Vec<String>, value: &str) {
    let trimmed = value.trim();
    if !trimmed.is_empty() && !languages.iter().any(|existing| existing == trimmed) {
        languages.push(trimmed.to_string());
    }
}

fn json_string(value: Option<&serde_json::Value>) -> String {
    value
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string()
}

fn get_path<'a>(value: &'a serde_json::Value, path: &str) -> Option<&'a serde_json::Value> {
    let mut current = value;
    for part in path.split('.').filter(|part| !part.trim().is_empty()) {
        let part = part.trim();
        current = if let Ok(index) = part.parse::<usize>() {
            current.get(index)?
        } else {
            current.get(part)?
        };
    }
    Some(current)
}

fn get_path_string(value: &serde_json::Value, path: &str) -> String {
    match get_path(value, path) {
        Some(serde_json::Value::String(text)) => text.trim().to_string(),
        Some(serde_json::Value::Bool(flag)) => flag.to_string(),
        Some(serde_json::Value::Number(number)) => number.to_string(),
        _ => String::new(),
    }
}

fn event_matches(parsed: &serde_json::Value, field: &str, expected: &str) -> bool {
    let expected = expected.trim();
    if expected.is_empty() {
        return true;
    }
    if field.trim().is_empty() {
        ["type", "event", "message_type"]
            .iter()
            .any(|candidate| get_path_string(parsed, candidate) == expected)
    } else {
        get_path_string(parsed, field.trim()) == expected
    }
}

/// Parse one inbound text frame into a transcript event (protocol-aware).
/// `accumulator` is used by OpenAI to join incremental deltas.
pub fn parse_event(
    config: &SttStreamConfig,
    text: &str,
    accumulator: &mut TranscriptAccumulator,
) -> Option<StreamEventPayload> {
    let parsed: serde_json::Value = serde_json::from_str(text).ok()?;
    let protocol = protocol_for(config);
    let event_type = parsed
        .get("message_type")
        .or_else(|| parsed.get("type"))
        .or_else(|| parsed.get("event"))
        .and_then(|value| value.as_str())
        .unwrap_or("");
    match protocol {
        "elevenlabs" => {
            if event_type.to_lowercase().contains("error") {
                return Some(StreamEventPayload::simple(
                    format!("__status__:provider error: {}", parsed),
                    false,
                ));
            }
            match event_type {
                "partial_transcript" => {
                    let transcript = json_string(parsed.get("text"));
                    // Keepalives repeat the latest partial with empty text.
                    if transcript.is_empty() {
                        return None;
                    }
                    let mut languages = Vec::new();
                    if let Some(code) = parsed.get("language_code").and_then(|v| v.as_str()) {
                        push_language(&mut languages, code);
                    }
                    Some(StreamEventPayload {
                        text: transcript,
                        is_final: false,
                        languages: if languages.is_empty() {
                            None
                        } else {
                            Some(languages)
                        },
                        words: None,
                    })
                }
                "committed_transcript" => {
                    let transcript = json_string(parsed.get("text"));
                    if transcript.is_empty() {
                        return None;
                    }
                    Some(StreamEventPayload::simple(transcript, true))
                }
                _ => None,
            }
        }
        "openai" => match event_type {
            "conversation.item.input_audio_transcription.delta" => {
                let delta = parsed
                    .get("delta")
                    .and_then(|value| value.as_str())
                    .unwrap_or("");
                if delta.trim().is_empty() {
                    return None;
                }
                // Deltas are increments per item; join them into the full text.
                let item_id = parsed
                    .get("item_id")
                    .and_then(|value| value.as_str())
                    .unwrap_or("");
                if accumulator.item_id.as_deref() != Some(item_id) {
                    accumulator.item_id = Some(item_id.to_string());
                    accumulator.text.clear();
                }
                accumulator.text.push_str(delta);
                Some(StreamEventPayload::simple(accumulator.text.clone(), false))
            }
            "conversation.item.input_audio_transcription.completed" => {
                let transcript = json_string(parsed.get("transcript"));
                accumulator.item_id = None;
                accumulator.text.clear();
                if transcript.is_empty() {
                    return None;
                }
                let mut languages = Vec::new();
                // gpt-transcribe completed events carry detected languages.
                if let Some(items) = parsed.get("languages").and_then(|v| v.as_array()) {
                    for item in items {
                        if let Some(code) = item.get("code").and_then(|v| v.as_str()) {
                            push_language(&mut languages, code);
                        }
                    }
                }
                Some(StreamEventPayload {
                    text: transcript,
                    is_final: true,
                    languages: if languages.is_empty() {
                        None
                    } else {
                        Some(languages)
                    },
                    words: None,
                })
            }
            "conversation.item.input_audio_transcription.failed" => {
                Some(StreamEventPayload::simple(
                    format!("__status__:transcription failed: {}", parsed),
                    false,
                ))
            }
            "error" => Some(StreamEventPayload::simple(
                format!("__status__:provider error: {}", parsed),
                false,
            )),
            _ => None,
        },
        "assemblyai" => match event_type {
            "Turn" => {
                let transcript = json_string(parsed.get("transcript"));
                if transcript.is_empty() {
                    return None;
                }
                let is_final = parsed
                    .get("end_of_turn")
                    .and_then(|value| value.as_bool())
                    .unwrap_or(false);
                let mut languages = Vec::new();
                if let Some(code) = parsed.get("language_code").and_then(|v| v.as_str()) {
                    push_language(&mut languages, code);
                }
                Some(StreamEventPayload {
                    text: transcript,
                    is_final,
                    languages: if languages.is_empty() {
                        None
                    } else {
                        Some(languages)
                    },
                    words: None,
                })
            }
            "Error" => {
                let detail = parsed
                    .get("error")
                    .map(|value| value.to_string())
                    .unwrap_or_else(|| parsed.to_string());
                Some(StreamEventPayload::simple(
                    format!("__status__:provider error: {}", detail),
                    false,
                ))
            }
            // Begin / SpeechStarted / Heartbeat / Termination / KeepAlive.
            _ => None,
        },
        "gemini" => {
            if let Some(error) = parsed.get("error") {
                return Some(StreamEventPayload::simple(
                    format!("__status__:provider error: {}", error),
                    false,
                ));
            }
            let server_content = parsed.get("serverContent")?;
            // A finalized transcript is more valuable than a partial one; if
            // both arrive in the same frame the final wins.
            if let Some(transcription) = server_content.get("inputTranscription") {
                let transcript = json_string(transcription.get("text"));
                if !transcript.is_empty() {
                    let mut languages = Vec::new();
                    if let Some(code) = transcription.get("languageCode").and_then(|v| v.as_str()) {
                        push_language(&mut languages, code);
                    }
                    return Some(StreamEventPayload {
                        text: transcript,
                        is_final: true,
                        languages: if languages.is_empty() {
                            None
                        } else {
                            Some(languages)
                        },
                        words: None,
                    });
                }
            }
            if let Some(transcription) = server_content.get("interimInputTranscription") {
                let transcript = json_string(transcription.get("text"));
                if !transcript.is_empty() {
                    let mut languages = Vec::new();
                    if let Some(code) = transcription.get("languageCode").and_then(|v| v.as_str()) {
                        push_language(&mut languages, code);
                    }
                    return Some(StreamEventPayload {
                        text: transcript,
                        is_final: false,
                        languages: if languages.is_empty() {
                            None
                        } else {
                            Some(languages)
                        },
                        words: None,
                    });
                }
            }
            // setupComplete and any other server fields produce no transcript.
            None
        }
        "sarvam" => {
            if event_type == "error" {
                let detail = parsed
                    .get("message")
                    .and_then(|value| value.as_str())
                    .map(str::to_string)
                    .unwrap_or_else(|| parsed.to_string());
                return Some(StreamEventPayload::simple(
                    format!("__status__:provider error: {}", detail),
                    false,
                ));
            }
            match event_type {
                "transcript.partial" | "transcript.final" => {
                    let transcript = json_string(parsed.get("text"));
                    if transcript.is_empty() {
                        return None;
                    }
                    let mut languages = Vec::new();
                    if let Some(code) = parsed.get("language").and_then(|v| v.as_str()) {
                        push_language(&mut languages, code);
                    }
                    Some(StreamEventPayload {
                        text: transcript,
                        is_final: event_type == "transcript.final",
                        languages: if languages.is_empty() {
                            None
                        } else {
                            Some(languages)
                        },
                        words: None,
                    })
                }
                // session.begin / session.end / pong / vad signals.
                _ => None,
            }
        }
        "custom" => {
            let profile = custom_profile(config)?;
            if !profile.error_text_path.trim().is_empty() {
                let detail = get_path_string(&parsed, profile.error_text_path.trim());
                if !detail.is_empty() {
                    return Some(StreamEventPayload::simple(
                        format!("__status__:provider error: {}", detail),
                        false,
                    ));
                }
            } else if let Some(error) = parsed.get("error") {
                return Some(StreamEventPayload::simple(
                    format!("__status__:provider error: {}", error),
                    false,
                ));
            }
            if !profile.final_text_path.trim().is_empty()
                && event_matches(
                    &parsed,
                    &profile.final_event_field,
                    &profile.final_event_value,
                )
            {
                let transcript = get_path_string(&parsed, profile.final_text_path.trim());
                if !transcript.is_empty() {
                    if profile.partial_accumulate {
                        accumulator.text.clear();
                    }
                    return Some(StreamEventPayload {
                        text: transcript,
                        is_final: true,
                        languages: None,
                        words: None,
                    });
                }
            }
            if !profile.partial_text_path.trim().is_empty()
                && event_matches(
                    &parsed,
                    &profile.partial_event_field,
                    &profile.partial_event_value,
                )
            {
                let mut transcript = get_path_string(&parsed, profile.partial_text_path.trim());
                if !transcript.is_empty() && profile.partial_accumulate {
                    accumulator.text.push_str(&transcript);
                    transcript = accumulator.text.clone();
                }
                if !transcript.is_empty() {
                    return Some(StreamEventPayload {
                        text: transcript,
                        is_final: false,
                        languages: None,
                        words: None,
                    });
                }
            }
            None
        }
        _ => None, // Deepgram parsing stays in lib.rs (parse_results).
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(protocol: &str, base: &str) -> SttStreamConfig {
        SttStreamConfig {
            base_url: base.to_string(),
            api_key: "key".to_string(),
            model: "model-1".to_string(),
            language: Some("multi".to_string()),
            language_hints: Vec::new(),
            protocol: Some(protocol.to_string()),
            multilingual_mode: false,
            prompt: None,
            keywords: Vec::new(),
            custom: None,
        }
    }

    #[test]
    fn deepgram_url_includes_language_only_when_configured() {
        let url = build_url(&config("deepgram", "https://api.deepgram.com")).unwrap();
        assert!(url.contains("wss://api.deepgram.com/v1/listen?model=model-1&language=multi"));
        assert!(!url.contains("language_hint"));
        assert!(url.contains("encoding=linear16"));
        assert!(url.contains("sample_rate=16000"));
        assert!(url.contains("channels=1"));
        assert!(url.contains("interim_results=true"));
        assert!(url.contains("endpointing=300"));
        assert!(url.contains("utterance_end_ms=1000"));

        // No language configured: no `language` query param at all.
        let mut no_language = config("deepgram", "https://api.deepgram.com");
        no_language.language = None;
        no_language.language_hints = vec!["en".to_string()];
        let url = build_url(&no_language).unwrap();
        assert!(!url.contains("language="), "{}", url);
        assert!(!url.contains("language_hint"), "{}", url);
        assert!(url.contains("model=model-1"), "{}", url);
    }

    #[test]
    fn elevenlabs_url_declares_audio_format_and_vad_commits() {
        let config = config("elevenlabs", "https://api.elevenlabs.io");
        let url = build_url(&config).unwrap();
        assert!(url.contains("wss://api.elevenlabs.io/v1/speech-to-text/realtime?model_id=model-1"));
        assert!(url.contains("audio_format=pcm_16000"));
        assert!(url.contains("commit_strategy=vad"));
        assert!(url.contains("language_code=multi"));
        assert!(url.contains("include_language_detection=true"));
        // Language hints / multilingual mode are gone from the product.
        assert!(!url.contains("secondary_languages"));
        assert!(!url.contains("multilang_mode"));
    }

    #[test]
    fn elevenlabs_audio_and_events_use_message_type_names() {
        let config = config("elevenlabs", "https://api.elevenlabs.io");
        let message = audio_message(&config, &[1, -1]).unwrap();
        let Message::Text(text) = message else {
            panic!("expected text message");
        };
        assert!(text.contains("\"message_type\":\"input_audio_chunk\""));
        assert!(text.contains("\"audio_base_64\""));
        assert!(text.contains("\"sample_rate\":16000"));

        let mut accum = TranscriptAccumulator::default();
        let partial = parse_event(
            &config,
            r#"{"message_type":"partial_transcript","text":"hello","language_code":"en"}"#,
            &mut accum,
        )
        .unwrap();
        assert_eq!(partial.text, "hello");
        assert!(!partial.is_final);
        let committed = parse_event(
            &config,
            r#"{"message_type":"committed_transcript","text":"done"}"#,
            &mut accum,
        )
        .unwrap();
        assert_eq!(committed.text, "done");
        assert!(committed.is_final);
        // Empty-text keepalive must not become a transcript event.
        assert!(parse_event(
            &config,
            r#"{"message_type":"partial_transcript","text":""}"#,
            &mut accum
        )
        .is_none());
        // Provider errors surface as __status__ so the UI can fall back.
        let error = parse_event(
            &config,
            r#"{"message_type":"scribeError","message":"bad"}"#,
            &mut accum,
        )
        .unwrap();
        assert!(error.text.starts_with("__status__"));
        let commit = commit_message(&config);
        assert!(commit.is_none(), "elevenlabs self-commits via vad strategy");
    }

    #[test]
    fn openai_session_shape_audio_and_delta_accumulation() {
        let mut config = config("openai", "https://api.openai.com");
        config.language = Some("es".to_string());
        config.language_hints = vec!["en".to_string(), "ur".to_string()];
        config.multilingual_mode = true;
        assert_eq!(
            build_url(&config).unwrap(),
            "wss://api.openai.com/v1/realtime?intent=transcription"
        );
        let init = init_message(&config).unwrap();
        assert!(init.contains("\"type\":\"session.update\""));
        // serde_json orders object keys alphabetically — check the
        // transcription type marker without assuming key order.
        assert!(init.contains("\"type\":\"transcription\""));
        assert!(init.contains("\"rate\":24000"));
        assert!(init.contains("\"turn_detection\":null"));
        // Only the single configured language ships — never hints/multi.
        assert!(init.contains("\"languages\":[\"es\"]"), "{}", init);
        assert!(!init.contains("multi"), "{}", init);
        assert!(!init.contains("\"ur\""), "{}", init);

        // Audio is resampled 16k -> 24k and appended as base64 PCM16.
        let message = audio_message(&config, &[0, 3276, 6553]).unwrap();
        let Message::Text(text) = message else {
            panic!("expected text message");
        };
        assert!(text.contains("\"type\":\"input_audio_buffer.append\""));

        // Deltas accumulate per item; completed resets the accumulator.
        let mut accum = TranscriptAccumulator::default();
        let d1 = parse_event(
            &config,
            r#"{"type":"conversation.item.input_audio_transcription.delta","item_id":"i1","delta":"Hello,"}"#,
            &mut accum,
        )
        .unwrap();
        assert_eq!(d1.text, "Hello,");
        let d2 = parse_event(
            &config,
            r#"{"type":"conversation.item.input_audio_transcription.delta","item_id":"i1","delta":" how are you?"}"#,
            &mut accum,
        )
        .unwrap();
        assert_eq!(d2.text, "Hello, how are you?");
        let done = parse_event(
            &config,
            r#"{"type":"conversation.item.input_audio_transcription.completed","item_id":"i1","transcript":"Hello, how are you?","languages":[{"code":"en"}]}"#,
            &mut accum,
        )
        .unwrap();
        assert_eq!(done.text, "Hello, how are you?");
        assert!(done.is_final);
        assert_eq!(done.languages.as_deref(), Some(&["en".to_string()][..]));
        // A new item's delta restarts accumulation.
        let d3 = parse_event(
            &config,
            r#"{"type":"conversation.item.input_audio_transcription.delta","item_id":"i2","delta":"Next"}"#,
            &mut accum,
        )
        .unwrap();
        assert_eq!(d3.text, "Next");
        assert!(commit_message(&config)
            .unwrap()
            .contains("input_audio_buffer.commit"));
    }

    #[test]
    fn assemblyai_url_auth_and_audio() {
        let mut config = config("assemblyai", "https://streaming.assemblyai.com");
        config.language = Some("es".to_string());
        config.language_hints = vec!["en".to_string()];
        let url = build_url(&config).unwrap();
        assert!(
            url.starts_with("wss://streaming.assemblyai.com/v3/ws?"),
            "{}",
            url
        );
        assert!(url.contains("speech_model=model-1"), "{}", url);
        assert!(url.contains("sample_rate=16000"), "{}", url);
        assert!(url.contains("encoding=pcm_s16le"), "{}", url);
        assert!(url.contains("language_detection=true"), "{}", url);
        assert!(url.contains("language_codes=es"), "{}", url);
        // Only the single configured language is steered (hints are ignored).
        assert!(!url.contains("language_codes=en"), "{}", url);
        assert!(!url.contains("language_codes=es&"), "{}", url);

        // A base URL that already carries /v3/ws is kept as-is.
        let explicit = build_url(&config_with(
            "assemblyai",
            "https://streaming.assemblyai.com/v3/ws",
            None,
        ))
        .unwrap();
        assert!(
            explicit.starts_with("wss://streaming.assemblyai.com/v3/ws?"),
            "{}",
            explicit
        );
        assert!(!explicit.contains("/v3/ws/v3/ws"), "{}", explicit);

        // No language configured: no language_codes param.
        let auto = config_with("assemblyai", "https://streaming.assemblyai.com", None);
        let auto_url = build_url(&auto).unwrap();
        assert!(auto_url.starts_with("wss://streaming.assemblyai.com/v3/ws?"));
        assert!(!auto_url.contains("language_codes"), "{}", auto_url);
        assert!(auto_url.contains("language_detection=true"), "{}", auto_url);

        // Auth: raw API key, NO Bearer prefix.
        let headers = auth_headers(&config);
        assert_eq!(
            headers,
            vec![("Authorization".to_string(), "key".to_string())]
        );

        // No init frame; audio travels as raw binary PCM.
        assert!(init_message(&config).is_none());
        let message = audio_message(&config, &[1, -1]).unwrap();
        assert!(matches!(message, Message::Binary(_)));

        // VAD commit is a ForceEndpoint control message.
        let commit = commit_message(&config).unwrap();
        assert!(commit.contains("ForceEndpoint"), "{}", commit);

        let mut accum = TranscriptAccumulator::default();
        let interim = parse_event(
            &config,
            r#"{"type":"Turn","transcript":"hel","end_of_turn":false,"turn_order":1}"#,
            &mut accum,
        )
        .unwrap();
        assert_eq!(interim.text, "hel");
        assert!(!interim.is_final);

        let final_event = parse_event(
            &config,
            r#"{"type":"Turn","transcript":"hello","end_of_turn":true,"turn_order":1,"language_code":"es"}"#,
            &mut accum,
        )
        .unwrap();
        assert_eq!(final_event.text, "hello");
        assert!(final_event.is_final);
        assert_eq!(
            final_event.languages.as_deref(),
            Some(&["es".to_string()][..])
        );

        // Empty transcripts and control events are ignored.
        assert!(parse_event(
            &config,
            r#"{"type":"Turn","transcript":"","end_of_turn":true}"#,
            &mut accum
        )
        .is_none());
        for noise in [
            r#"{"type":"Begin","id":"s1"}"#,
            r#"{"type":"SpeechStarted","timestamp":0}"#,
            r#"{"type":"Heartbeat"}"#,
            r#"{"type":"Termination"}"#,
            r#"{"type":"KeepAlive"}"#,
        ] {
            assert!(
                parse_event(&config, noise, &mut accum).is_none(),
                "{}",
                noise
            );
        }

        let error = parse_event(
            &config,
            r#"{"type":"Error","error":"invalid api key"}"#,
            &mut accum,
        )
        .unwrap();
        assert!(
            error.text.starts_with("__status__:provider error:"),
            "{}",
            error.text
        );
    }

    fn config_with(protocol: &str, base: &str, language: Option<&str>) -> SttStreamConfig {
        let mut config = config(protocol, base);
        config.language = language.map(str::to_string);
        config.language_hints = Vec::new();
        config
    }

    #[test]
    fn gemini_url_setup_audio_and_events() {
        let mut config = config("gemini", "https://generativelanguage.googleapis.com");
        config.language = None;
        config.api_key = "key".to_string();

        let url = build_url(&config).unwrap();
        assert_eq!(
            url,
            "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=key"
        );
        // The key travels in the query string, so there are no auth headers.
        assert!(auth_headers(&config).is_empty());

        // Auto-detect: empty languageCodes list.
        let init = init_message(&config).unwrap();
        assert!(init.contains("\"model\":\"models/model-1\""), "{}", init);
        assert!(
            init.contains("\"responseModalities\":[\"TEXT\"]"),
            "{}",
            init
        );
        assert!(init.contains("\"languageCodes\":[]"), "{}", init);

        // Single-language steering.
        config.language = Some("es-ES".to_string());
        let init = init_message(&config).unwrap();
        assert!(init.contains("\"languageCodes\":[\"es-ES\"]"), "{}", init);

        // Audio is a JSON text frame carrying base64 PCM16 at 16 kHz.
        let message = audio_message(&config, &[1, -1]).unwrap();
        let Message::Text(text) = message else {
            panic!("expected text message");
        };
        assert!(text.contains("realtimeInput"), "{}", text);
        assert!(text.contains("audio/pcm;rate=16000"), "{}", text);
        use base64::Engine as _;
        let expected: Vec<u8> = [1i16, -1i16]
            .iter()
            .flat_map(|sample| sample.to_le_bytes())
            .collect();
        let encoded = base64::engine::general_purpose::STANDARD.encode(expected);
        assert!(text.contains(&encoded), "{}", text);

        // Gemini's hybrid-VAD signal: the client VAD's end-of-speech prompt
        // that asks the server to finalize the current turn immediately.
        let commit = commit_message(&config).unwrap();
        assert!(commit.contains("\"audioStreamEnd\":true"), "{}", commit);
        assert!(commit.contains("realtimeInput"), "{}", commit);

        let mut accum = TranscriptAccumulator::default();
        let interim = parse_event(
            &config,
            r#"{"serverContent":{"interimInputTranscription":{"text":"hel"}}}"#,
            &mut accum,
        )
        .unwrap();
        assert_eq!(interim.text, "hel");
        assert!(!interim.is_final);

        let final_event = parse_event(
            &config,
            r#"{"serverContent":{"inputTranscription":{"text":"hello","languageCode":"es-ES"}}}"#,
            &mut accum,
        )
        .unwrap();
        assert_eq!(final_event.text, "hello");
        assert!(final_event.is_final);
        assert_eq!(
            final_event.languages.as_deref(),
            Some(&["es-ES".to_string()][..])
        );

        // Empty final text and non-transcript frames are ignored.
        assert!(parse_event(
            &config,
            r#"{"serverContent":{"inputTranscription":{"text":""}}}"#,
            &mut accum
        )
        .is_none());
        assert!(parse_event(
            &config,
            r#"{"serverContent":{"interimInputTranscription":{"text":"   "}}}"#,
            &mut accum
        )
        .is_none());
        assert!(parse_event(&config, r#"{"setupComplete":{}}"#, &mut accum).is_none());
        assert!(parse_event(
            &config,
            r#"{"serverContent":{"turnComplete":true}}"#,
            &mut accum
        )
        .is_none());

        // Provider errors surface as __status__.
        let error = parse_event(
            &config,
            r#"{"error":{"code":400,"message":"bad key"}}"#,
            &mut accum,
        )
        .unwrap();
        assert!(
            error.text.starts_with("__status__:provider error:"),
            "{}",
            error.text
        );
    }

    #[test]
    fn custom_profile_url_auth_audio_and_events() {
        let mut cfg = config_with("custom", "https://stt.example.com", Some("ur-IN"));
        cfg.custom = Some(CustomStreamConfig {
            url: "https://stt.example.com/ws".to_string(),
            auth_type: "header".to_string(),
            auth_header: "X-Api-Key".to_string(),
            auth_prefix: "Token".to_string(),
            query_params: "language={{LANGUAGE}}; mode=translit".to_string(),
            extra_headers: "X-Model: {{MODEL}}".to_string(),
            audio_encoding: "pcm_s16le".to_string(),
            sample_rate: 16000,
            frame_type: "binary".to_string(),
            init_message: r#"{"type":"init","model":"{{MODEL}}"}"#.to_string(),
            start_message: r#"{"event":"start"}"#.to_string(),
            commit_message: r#"{"event":"stop"}"#.to_string(),
            partial_event_field: "event".to_string(),
            partial_event_value: "partial".to_string(),
            partial_text_path: "data.text".to_string(),
            final_event_field: "event".to_string(),
            final_event_value: "final".to_string(),
            final_text_path: "data.text".to_string(),
            ..Default::default()
        });
        let url = build_url(&cfg).unwrap();
        assert_eq!(url, "wss://stt.example.com/ws?language=ur-IN&mode=translit");
        let headers = auth_headers(&cfg);
        assert!(headers
            .iter()
            .any(|(k, v)| k == "X-Api-Key" && v == "Token key"));
        assert!(headers
            .iter()
            .any(|(k, v)| k == "X-Model" && v == "model-1"));
        assert_eq!(
            init_message(&cfg).unwrap(),
            r#"{"type":"init","model":"model-1"}"#
        );
        assert_eq!(start_message(&cfg).unwrap(), r#"{"event":"start"}"#);
        assert_eq!(commit_message(&cfg).unwrap(), r#"{"event":"stop"}"#);
        assert!(matches!(
            audio_message(&cfg, &[1, 2]).unwrap(),
            Message::Binary(_)
        ));
        let mut accum = TranscriptAccumulator::default();
        let partial = parse_event(
            &cfg,
            r#"{"event":"partial","data":{"text":"hello"}}"#,
            &mut accum,
        )
        .unwrap();
        assert_eq!(partial.text, "hello");
        assert!(!partial.is_final);
        let final_event = parse_event(
            &cfg,
            r#"{"event":"final","data":{"text":"hello world"}}"#,
            &mut accum,
        )
        .unwrap();
        assert_eq!(final_event.text, "hello world");
        assert!(final_event.is_final);
        // JSON base64 frame mode uses the template.
        if let Some(custom) = cfg.custom.as_mut() {
            custom.frame_type = "json".to_string();
            custom.audio_template = r#"{"audio":"{{AUDIO_BASE64}}"}"#.to_string();
        }
        match audio_message(&cfg, &[1, 0]).unwrap() {
            Message::Text(text) => assert!(text.contains("AQAA"), "{}", text),
            other => panic!("expected text frame, got {:?}", other),
        }
    }

    #[test]
    fn custom_profile_fits_openai_and_deepgram_shapes() {
        // OpenAI Realtime: init waits for session.created, JSON 24k audio,
        // delta accumulation for partials, completed event for finals.
        let mut openai = config_with("custom", "https://api.openai.com", None);
        openai.model = "gpt-live-transcribe".to_string();
        openai.custom = Some(CustomStreamConfig {
            url: "https://api.openai.com/v1/realtime?intent=transcription".to_string(),
            auth_type: "header".to_string(),
            auth_header: "Authorization".to_string(),
            auth_prefix: "Bearer".to_string(),
            extra_headers: "OpenAI-Beta: realtime=v1".to_string(),
            audio_encoding: "pcm_s16le".to_string(),
            sample_rate: 24000,
            frame_type: "json".to_string(),
            audio_template: r#"{"type":"input_audio_buffer.append","audio":"{{AUDIO_BASE64}}"}"#.to_string(),
            init_message: r#"{"type":"session.update","session":{"type":"transcription","audio":{"input":{"format":{"type":"audio/pcm","rate":24000},"transcription":{"model":"{{MODEL}}"}}}}}"#.to_string(),
            init_after_marker: "session.created".to_string(),
            commit_message: r#"{"type":"input_audio_buffer.commit"}"#.to_string(),
            partial_event_field: "type".to_string(),
            partial_event_value: "conversation.item.input_audio_transcription.delta".to_string(),
            partial_text_path: "delta".to_string(),
            partial_accumulate: true,
            final_event_field: "type".to_string(),
            final_event_value: "conversation.item.input_audio_transcription.completed".to_string(),
            final_text_path: "transcript".to_string(),
            ..Default::default()
        });
        assert_eq!(
            build_url(&openai).unwrap(),
            "wss://api.openai.com/v1/realtime?intent=transcription"
        );
        assert!(auth_headers(&openai)
            .iter()
            .any(|(k, v)| k == "Authorization" && v == "Bearer key"));
        assert!(auth_headers(&openai)
            .iter()
            .any(|(k, v)| k == "OpenAI-Beta" && v == "realtime=v1"));
        assert!(init_message(&openai)
            .unwrap()
            .contains("gpt-live-transcribe"));
        assert_eq!(
            openai.custom.as_ref().unwrap().init_after_marker,
            "session.created"
        );
        assert_eq!(
            commit_message(&openai).unwrap(),
            r#"{"type":"input_audio_buffer.commit"}"#
        );
        match audio_message(&openai, &[1000, -1000]).unwrap() {
            Message::Text(text) => {
                assert!(text.contains("input_audio_buffer.append"), "{}", text);
                assert!(text.contains("\"audio\":\""), "{}", text);
            }
            other => panic!("expected JSON text frame, got {:?}", other),
        }
        let mut accum = TranscriptAccumulator::default();
        let p1 = parse_event(
            &openai,
            r#"{"type":"conversation.item.input_audio_transcription.delta","delta":"hel"}"#,
            &mut accum,
        )
        .unwrap();
        assert_eq!(p1.text, "hel");
        let p2 = parse_event(
            &openai,
            r#"{"type":"conversation.item.input_audio_transcription.delta","delta":"lo"}"#,
            &mut accum,
        )
        .unwrap();
        assert_eq!(p2.text, "hello");
        let final_event = parse_event(
            &openai,
            r#"{"type":"conversation.item.input_audio_transcription.completed","transcript":"hello world"}"#,
            &mut accum,
        )
        .unwrap();
        assert_eq!(final_event.text, "hello world");
        assert!(final_event.is_final);

        // Deepgram: nested array path + boolean is_final discriminator.
        let mut deepgram = config_with("custom", "https://api.deepgram.com", Some("ur"));
        deepgram.custom = Some(CustomStreamConfig {
            url: "https://api.deepgram.com/v1/listen".to_string(),
            auth_type: "header".to_string(),
            auth_header: "Authorization".to_string(),
            auth_prefix: "Token".to_string(),
            query_params:
                "model={{MODEL}}; language={{LANGUAGE}}; encoding=linear16; sample_rate=16000"
                    .to_string(),
            audio_encoding: "pcm_s16le".to_string(),
            sample_rate: 16000,
            frame_type: "binary".to_string(),
            partial_event_field: "is_final".to_string(),
            partial_event_value: "false".to_string(),
            partial_text_path: "channel.alternatives.0.transcript".to_string(),
            final_event_field: "is_final".to_string(),
            final_event_value: "true".to_string(),
            final_text_path: "channel.alternatives.0.transcript".to_string(),
            ..Default::default()
        });
        assert_eq!(
            build_url(&deepgram).unwrap(),
            "wss://api.deepgram.com/v1/listen?model=model-1&language=ur&encoding=linear16&sample_rate=16000"
        );
        assert!(auth_headers(&deepgram)
            .iter()
            .any(|(k, v)| k == "Authorization" && v == "Token key"));
        let mut dg_accum = TranscriptAccumulator::default();
        let dg_final = parse_event(
            &deepgram,
            r#"{"is_final":true,"channel":{"alternatives":[{"transcript":"israel yani"}]}}"#,
            &mut dg_accum,
        )
        .unwrap();
        assert_eq!(dg_final.text, "israel yani");
        assert!(dg_final.is_final);
        let dg_partial = parse_event(
            &deepgram,
            r#"{"is_final":false,"channel":{"alternatives":[{"transcript":"is"}]}}"#,
            &mut dg_accum,
        )
        .unwrap();
        assert_eq!(dg_partial.text, "is");
        assert!(!dg_partial.is_final);
    }

    #[test]
    fn sarvam_url_auth_audio_and_events() {
        let cfg = config_with("sarvam", "https://api.sarvam.ai", Some("ur-IN"));
        let url = build_url(&cfg).unwrap();
        assert!(
            url.starts_with("wss://api.sarvam.ai/speech-to-text-realtime/ws?"),
            "{}",
            url
        );
        assert!(url.contains("language_code=ur-IN"), "{}", url);
        assert!(url.contains("model=model-1"), "{}", url);
        assert!(url.contains("mode=translit"), "{}", url);
        assert!(url.contains("encoding=linear16"), "{}", url);
        assert!(url.contains("endpointing=manual"), "{}", url);
        let auto = config_with("sarvam", "https://api.sarvam.ai", None);
        assert!(build_url(&auto).unwrap().contains("language_code=auto"));
        assert!(auth_headers(&cfg)
            .iter()
            .any(|(name, value)| name == "Api-Subscription-Key" && value == "key"));
        assert!(matches!(
            audio_message(&cfg, &[1, 2]).unwrap(),
            Message::Binary(_)
        ));
        assert_eq!(start_message(&cfg).unwrap(), r#"{"event":"speech_start"}"#);
        assert_eq!(commit_message(&cfg).unwrap(), r#"{"event":"speech_end"}"#);

        let mut accum = TranscriptAccumulator::default();
        let partial = parse_event(
            &cfg,
            r#"{"event":"transcript.partial","text":"israel yani"}"#,
            &mut accum,
        )
        .unwrap();
        assert_eq!(partial.text, "israel yani");
        assert!(!partial.is_final);
        let final_event = parse_event(
            &cfg,
            r#"{"event":"transcript.final","text":"israel yani ke pro india","language":"en-IN"}"#,
            &mut accum,
        )
        .unwrap();
        assert_eq!(final_event.text, "israel yani ke pro india");
        assert!(final_event.is_final);
        assert_eq!(
            final_event.languages.as_deref(),
            Some(&["en-IN".to_string()][..])
        );
        let error = parse_event(
            &cfg,
            r#"{"event":"error","message":"bad key","is_fatal":true}"#,
            &mut accum,
        )
        .unwrap();
        assert!(error.text.starts_with("__status__:provider error:"));
    }

    #[test]
    fn protocol_for_sniffs_known_hosts() {
        let sniff = |base: &str| {
            let mut config = config("deepgram", base);
            config.protocol = None;
            config.base_url = base.to_string();
            protocol_for(&config)
        };
        assert_eq!(sniff("https://api.elevenlabs.io"), "elevenlabs");
        assert_eq!(sniff("https://api.openai.com"), "openai");
        assert_eq!(sniff("https://streaming.assemblyai.com"), "assemblyai");
        assert_eq!(sniff("https://generativelanguage.googleapis.com"), "gemini");
        assert_eq!(sniff("https://api.sarvam.ai"), "sarvam");
        assert_eq!(sniff("https://api.deepgram.com"), "deepgram");
        assert_eq!(sniff("https://example.com"), "deepgram");
    }

    #[test]
    fn custom_host_builds_protocol_url() {
        let url = build_url(&config("deepgram", "https://stt.example.com")).unwrap();
        assert!(
            url.starts_with("wss://stt.example.com/v1/listen?"),
            "{}",
            url
        );
        let gemini = build_url(&config("gemini", "https://gemini.example.com")).unwrap();
        assert!(
            gemini.starts_with("wss://gemini.example.com/ws/google.ai.generativelanguage"),
            "{}",
            gemini
        );
    }

    #[test]
    fn resample_16k_to_24k_grows_by_half() {
        let samples: Vec<i16> = (0..1600).collect();
        let out = resample_16k_to_24k(&samples);
        assert_eq!(out.len(), 2400);
        // First and last samples preserved.
        assert_eq!(out[0], 0);
        assert_eq!(out[out.len() - 1], samples[samples.len() - 1]);
    }

    #[test]
    fn protocol_for_matches_parsed_host_not_url_substring() {
        let sniff = |base: &str| {
            let mut config = config("deepgram", base);
            config.protocol = None;
            config.base_url = base.to_string();
            protocol_for(&config)
        };
        assert_eq!(sniff("https://api.openai.com"), "openai");
        assert_eq!(sniff("https://evil.example/openai.com"), "deepgram");
        assert_eq!(sniff("https://openai.com.evil.example"), "deepgram");
        assert_eq!(
            sniff("https://evil.example/?next=api.elevenlabs.io"),
            "deepgram"
        );
        assert_eq!(sniff("https://api.elevenlabs.io"), "elevenlabs");
        assert_eq!(sniff("not a url api.openai.com"), "deepgram");
    }
}
