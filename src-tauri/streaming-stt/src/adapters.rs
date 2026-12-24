//! Per-provider streaming WebSocket adapters.
//!
//! Wire schemas follow the providers' CURRENT official docs (re-verified
//! 2026-12-23 after the ElevenLabs listen-mode outage):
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
//! - Azure Voice Live: same event names/payloads as OpenAI (verified on the
//!   2026-06-01-preview reference), `model=` query param, `api-key` header,
//!   24 kHz input, manual commit.
//! - IBM Watson: `{"action":"start"}` with `content-type audio/l16;rate=16000`
//!   and `inactivity_timeout:-1` (the 30 s default would kill listen-mode
//!   sessions during silence), binary PCM frames, results JSON. IBM drives
//!   its own final boundaries.

use super::{encode_query_component, SttStreamConfig, StreamEventPayload, StreamWordLanguage};
use tokio_tungstenite::tungstenite::Message;

/// Accumulates OpenAI/Azure per-item transcript deltas into the full interim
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
        Some("elevenlabs") => "elevenlabs",
        Some("openai") => "openai",
        Some("azure-mai") => "azure-mai",
        Some("ibm") => "ibm",
        _ => {
            // No explicit protocol: keep the legacy endpoint-sniffing rule.
            let host = config.base_url.to_lowercase();
            if host.contains("elevenlabs.io") {
                "elevenlabs"
            } else if host.contains("openai.com") {
                "openai"
            } else if host.contains("services.ai.azure.com")
                || host.contains(".stt.speech.microsoft.com")
            {
                "azure-mai"
            } else if host.contains("watson.cloud.ibm.com") || host.contains("ibm.com") {
                "ibm"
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

fn language_query(config: &SttStreamConfig) -> (Option<String>, Vec<String>) {
    let language = config
        .language
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    let hints: Vec<String> = config
        .language_hints
        .iter()
        .map(|hint| hint.trim().to_string())
        .filter(|hint| !hint.is_empty())
        .collect();
    (language, hints)
}

/// Build the realtime URL for the session's protocol.
pub fn build_url(config: &SttStreamConfig) -> Option<String> {
    let host = ws_base(config)?;
    let protocol = protocol_for(config);
    let (language, hints) = language_query(config);
    match protocol {
        "deepgram" => {
            if !host.to_lowercase().contains("deepgram.com")
                && !host.to_lowercase().contains("127.0.0.1")
                && !host.to_lowercase().contains("localhost")
            {
                return None;
            }
            let mut query = format!("model={}", encode_query_component(&config.model));
            if let Some(language) = language.as_deref() {
                query.push_str("&language=");
                query.push_str(&encode_query_component(language));
                if language.eq_ignore_ascii_case("multi") {
                    for hint in &hints {
                        query.push_str("&language_hint=");
                        query.push_str(&encode_query_component(hint));
                    }
                }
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
            for hint in &hints {
                query.push_str("&secondary_languages=");
                query.push_str(&encode_query_component(hint));
            }
            if config.multilingual_mode {
                query.push_str("&multilang_mode=true");
            }
            query.push_str("&include_language_detection=true");
            Some(format!("{}/v1/speech-to-text/realtime?{}", host, query))
        }
        "openai" => Some(format!("{}/v1/realtime?intent=transcription", host)),
        "azure-mai" => {
            // Voice Live takes a `model` query param (no `deployment` param in
            // the 2026-06-01-preview reference).
            let model = encode_query_component(&config.model);
            Some(format!(
                "{}/voice-live/realtime?api-version=2026-06-01-preview&model={}",
                host, model
            ))
        }
        "ibm" => {
            // IBM models are locale-named; the model id encodes the language.
            let query = format!("model={}", encode_query_component(&config.model));
            Some(format!("{}/v1/recognize?{}", host, query))
        }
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
        "azure-mai" => vec![("api-key".to_string(), config.api_key.clone())],
        "ibm" => {
            // IBM accepts the instance API key via Basic auth with the literal
            // username "apikey" (documented).
            use base64::Engine as _;
            let token = base64::engine::general_purpose::STANDARD
                .encode(format!("apikey:{}", config.api_key));
            vec![("Authorization".to_string(), format!("Basic {}", token))]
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
/// OpenAI/Azure realtime sessions require (exact 3:2 ratio, linear interp).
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
    let (language, hints) = language_query(config);
    match protocol {
        "openai" => {
            // gpt-live-transcribe takes `languages` (plural, never singular
            // `language`) and does NOT support server_vad — turn_detection
            // must be null and the client commits at utterance boundaries.
            let mut languages: Vec<String> = Vec::new();
            if let Some(language) = language {
                languages.push(language);
            }
            languages.extend(hints);
            let mut transcription = serde_json::json!({ "model": config.model });
            if !languages.is_empty() {
                transcription["languages"] = serde_json::Value::Array(
                    languages.into_iter().map(serde_json::Value::String).collect(),
                );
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
        "azure-mai" => {
            // Voice Live generic session (2026-06-01-preview reference): text
            // modality + input transcription settings; manual commit.
            let mut transcription = serde_json::json!({ "model": config.model });
            if let Some(language) = language {
                // Azure accepts a comma-joined multi-language value.
                let mut joined = vec![language];
                joined.extend(hints);
                transcription["language"] = serde_json::Value::String(joined.join(","));
            }
            Some(
                serde_json::json!({
                    "type": "session.update",
                    "session": {
                        "modalities": ["text"],
                        "input_audio_format": "pcm16",
                        "input_audio_sampling_rate": 24000,
                        "input_audio_transcription": transcription,
                        "turn_detection": null,
                    }
                })
                .to_string(),
            )
        }
        "ibm" => Some(
            serde_json::json!({
                "action": "start",
                "content-type": "audio/l16;rate=16000",
                "interim_results": true,
                // Listen mode has long silences; the 30 s default would close
                // the session mid-listen.
                "inactivity_timeout": -1,
            })
            .to_string(),
        ),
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
        "deepgram" | "ibm" => Ok(Message::Binary(bytes)),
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
        "openai" | "azure-mai" => {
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
        other => Err(format!("no audio transport for protocol {other}")),
    }
}

/// Message to send on the VAD commit signal (utterance boundary), if the
/// protocol needs one. Only OpenAI/Azure manual-commit sessions do:
/// Deepgram/IBM drive their own boundaries, and ElevenLabs commits itself via
/// the `commit_strategy=vad` session (a stray client commit risks an error).
pub fn commit_message(config: &SttStreamConfig) -> Option<String> {
    match protocol_for(config) {
        "openai" | "azure-mai" => {
            Some(serde_json::json!({ "type": "input_audio_buffer.commit" }).to_string())
        }
        _ => None,
    }
}

fn push_language(languages: &mut Vec<String>, value: &str) {
    let trimmed = value.trim();
    if !trimmed.is_empty() && !languages.iter().any(|existing| existing == trimmed) {
        languages.push(trimmed.to_string());
    }
}

/// Parse one inbound text frame into a transcript event (protocol-aware).
/// `accumulator` is used by OpenAI/Azure to join incremental deltas.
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
                    let transcript = parsed
                        .get("text")
                        .and_then(|value| value.as_str())
                        .unwrap_or("")
                        .trim()
                        .to_string();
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
                        languages: if languages.is_empty() { None } else { Some(languages) },
                        words: None,
                    })
                }
                "committed_transcript" => {
                    let transcript = parsed
                        .get("text")
                        .and_then(|value| value.as_str())
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    if transcript.is_empty() {
                        return None;
                    }
                    Some(StreamEventPayload::simple(transcript, true))
                }
                _ => None,
            }
        }
        "openai" | "azure-mai" => match event_type {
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
                Some(StreamEventPayload::simple(
                    accumulator.text.clone(),
                    false,
                ))
            }
            "conversation.item.input_audio_transcription.completed" => {
                let transcript = parsed
                    .get("transcript")
                    .and_then(|value| value.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string();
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
                    languages: if languages.is_empty() { None } else { Some(languages) },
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
        "ibm" => {
            if let Some(error) = parsed.get("error").and_then(|value| value.as_str()) {
                return Some(StreamEventPayload::simple(
                    format!("__status__:provider error: {}", error),
                    false,
                ));
            }
            let results = parsed.get("results")?.as_array()?;
            let first = results.first()?;
            let transcript = first
                .get("alternatives")
                .and_then(|alternatives| alternatives.get(0))
                .and_then(|alternative| alternative.get("transcript"))
                .and_then(|value| value.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            if transcript.is_empty() {
                return None;
            }
            let is_final = first
                .get("final")
                .and_then(|value| value.as_bool())
                .unwrap_or(false);
            Some(StreamEventPayload::simple(transcript, is_final))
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
            language_hints: vec!["en".to_string(), "ur".to_string()],
            protocol: Some(protocol.to_string()),
            multilingual_mode: false,
            prompt: None,
            keywords: Vec::new(),
        }
    }

    #[test]
    fn deepgram_url_includes_language_and_hints() {
        let url = build_url(&config("deepgram", "https://api.deepgram.com")).unwrap();
        assert!(url.contains("wss://api.deepgram.com/v1/listen?model=model-1&language=multi"));
        assert!(url.contains("language_hint=en"));
        assert!(url.contains("language_hint=ur"));
        assert!(url.contains("encoding=linear16"));
    }

    #[test]
    fn elevenlabs_url_declares_audio_format_and_vad_commits() {
        let config = config("elevenlabs", "https://api.elevenlabs.io");
        let url = build_url(&config).unwrap();
        assert!(url.contains("wss://api.elevenlabs.io/v1/speech-to-text/realtime?model_id=model-1"));
        assert!(url.contains("audio_format=pcm_16000"));
        assert!(url.contains("commit_strategy=vad"));
        assert!(url.contains("language_code=multi"));
        assert!(url.contains("secondary_languages=en"));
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
        let config = config("openai", "https://api.openai.com");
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
        assert!(init.contains("\"languages\":[\"multi\",\"en\",\"ur\"]"));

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
    fn azure_mai_url_model_param_and_session() {
        let config = config("azure-mai", "https://res.services.ai.azure.com");
        let url = build_url(&config).unwrap();
        assert!(url.contains("/voice-live/realtime?api-version=2026-06-01-preview&model=model-1"));
        assert_eq!(auth_headers(&config)[0].0, "api-key");
        let init = init_message(&config).unwrap();
        assert!(init.contains("\"input_audio_sampling_rate\":24000"));
        assert!(init.contains("\"input_audio_transcription\""));
        assert!(init.contains("\"turn_detection\":null"));
    }

    #[test]
    fn ibm_start_message_and_results() {
        let config = config("ibm", "https://api.us-south.speech-to-text.watson.cloud.ibm.com");
        let url = build_url(&config).unwrap();
        assert!(url.contains("/v1/recognize?model=model-1"));
        let headers = auth_headers(&config);
        assert!(headers[0].1.starts_with("Basic "));
        let init = init_message(&config).unwrap();
        assert!(init.contains("\"action\":\"start\""));
        assert!(init.contains("audio/l16;rate=16000"));
        assert!(init.contains("\"inactivity_timeout\":-1"));
        let message = audio_message(&config, &[9]).unwrap();
        assert!(matches!(message, Message::Binary(_)));
        let mut accum = TranscriptAccumulator::default();
        let event = parse_event(
            &config,
            r#"{"results":[{"alternatives":[{"transcript":"salaam"}],"final":true}]}"#,
            &mut accum,
        )
        .unwrap();
        assert_eq!(event.text, "salaam");
        assert!(event.is_final);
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
}
