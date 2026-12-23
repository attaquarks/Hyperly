//! Per-provider streaming WebSocket adapters.
//!
//! Each adapter supplies: the realtime WebSocket URL, auth headers, an
//! optional session-init message, the audio frame message, and a parser that
//! turns provider text messages into [`StreamEventPayload`]s. Protocols with
//! server-side VAD (ElevenLabs, OpenAI Realtime, Azure Voice Live, IBM)
//! emit their own interim/final boundaries; no manual commit path is used.
//!
//! Protocol shapes follow the providers' current docs (retrieved 2026-12-23):
//! - Deepgram: binary s16le + `{channel.alternatives[0]}` JSON.
//! - ElevenLabs: `input_audio_chunk` JSON with base64 audio; `partial_transcript`
//!   / `committed_transcript` events.
//! - OpenAI Realtime (`intent=transcription`): `transcription_session.update`,
//!   `input_audio_buffer.append`, `input_audio_buffer.commit`,
//!   `conversation.item.input_audio_transcription.{delta,completed}`.
//! - Azure Voice Live (MAI): OpenAI-compatible messages behind
//!   `/voice-live/realtime` with `api-key` auth.
//! - IBM Watson: `{"action":"start"}` JSON, binary PCM, results JSON.

use super::{
    encode_query_component, SttStreamConfig, StreamEventPayload,
};
use tokio_tungstenite::tungstenite::Message;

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
            } else if host.contains("services.ai.azure.com") || host.contains(".stt.speech.microsoft.com") {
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
    Some(base.replacen("https://", "wss://", 1).replacen("http://", "ws://", 1))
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
            let deployment = encode_query_component(&config.model);
            Some(format!(
                "{}/voice-live/realtime?api-version=2025-05-01-preview&deployment={}",
                host, deployment
            ))
        }
        "ibm" => {
            let query = format!("model={}", encode_query_component(&config.model));
            if let Some(language) = language.as_deref() {
                // IBM models are locale-named; the model id already encodes the
                // language. An explicit language_code query is not documented.
                let _ = language;
            }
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
            ("Authorization".to_string(), format!("Bearer {}", config.api_key)),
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
                vec![("Authorization".to_string(), format!("Token {}", config.api_key))]
            } else {
                vec![("Authorization".to_string(), format!("Bearer {}", config.api_key))]
            }
        }
    }
}

/// First text frame to send after connecting, if the protocol requires one.
pub fn init_message(config: &SttStreamConfig) -> Option<String> {
    let protocol = protocol_for(config);
    let (language, hints) = language_query(config);
    match protocol {
        "openai" | "azure-mai" => {
            let mut transcription = serde_json::json!({ "model": config.model });
            if protocol == "openai" {
                // gpt-live-transcribe takes language hints as an array; a
                // single-language session is just a one-element list.
                let mut languages: Vec<String> = Vec::new();
                if let Some(language) = language {
                    languages.push(language);
                }
                languages.extend(hints);
                if !languages.is_empty() {
                    transcription["languages"] = serde_json::Value::Array(
                        languages.into_iter().map(serde_json::Value::String).collect(),
                    );
                }
            } else if let Some(language) = language {
                transcription["language"] = serde_json::Value::String(language);
            }
            let session = serde_json::json!({
                "input_audio_transcription": transcription,
                "input_audio_format": "pcm16",
                "turn_detection": { "type": "server_vad" },
            });
            Some(
                serde_json::json!({
                    "type": "transcription_session.update",
                    "session": session,
                })
                .to_string(),
            )
        }
        "ibm" => Some(
            serde_json::json!({
                "action": "start",
                "content-type": "audio/l16; rate=16000; channels=1",
                "interim_results": true,
            })
            .to_string(),
        ),
        _ => None,
    }
}

/// Wrap one hop of s16le mono audio for the wire.
pub fn audio_message(config: &SttStreamConfig, samples: &[i16]) -> Result<Message, String> {
    let bytes: Vec<u8> = samples.iter().flat_map(|sample| sample.to_le_bytes()).collect();
    match protocol_for(config) {
        "deepgram" | "ibm" => Ok(Message::Binary(bytes)),
        "elevenlabs" => {
            use base64::Engine as _;
            Ok(Message::Text(
                serde_json::json!({
                    "type": "input_audio_chunk",
                    "audio_base64": base64::engine::general_purpose::STANDARD.encode(bytes),
                    "sample_rate": 16000,
                })
                .to_string(),
            ))
        }
        "openai" | "azure-mai" => {
            use base64::Engine as _;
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

fn push_language(languages: &mut Vec<String>, value: &str) {
    let trimmed = value.trim();
    if !trimmed.is_empty() && !languages.iter().any(|existing| existing == trimmed) {
        languages.push(trimmed.to_string());
    }
}

/// Parse one inbound text frame into a transcript event (protocol-aware).
pub fn parse_event(config: &SttStreamConfig, text: &str) -> Option<StreamEventPayload> {
    let parsed: serde_json::Value = serde_json::from_str(text).ok()?;
    let protocol = protocol_for(config);
    let event_type = parsed.get("type").and_then(|value| value.as_str()).unwrap_or("");
    match protocol {
        "elevenlabs" => match event_type {
            "partial_transcript" => {
                let transcript = parsed.get("text").and_then(|value| value.as_str()).unwrap_or("").trim().to_string();
                let mut languages = Vec::new();
                if let Some(code) = parsed.get("language_code").and_then(|value| value.as_str()) {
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
                let transcript = parsed.get("text").and_then(|value| value.as_str()).unwrap_or("").trim().to_string();
                if transcript.is_empty() {
                    return None;
                }
                Some(StreamEventPayload::simple(transcript, true))
            }
            _ => None,
        },
        "openai" | "azure-mai" => match event_type {
            "conversation.item.input_audio_transcription.delta" => {
                let delta = parsed.get("delta").and_then(|value| value.as_str()).unwrap_or("");
                if delta.trim().is_empty() {
                    return None;
                }
                Some(StreamEventPayload::simple(delta, false))
            }
            "conversation.item.input_audio_transcription.completed" => {
                let transcript = parsed
                    .get("transcript")
                    .and_then(|value| value.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if transcript.is_empty() {
                    return None;
                }
                Some(StreamEventPayload::simple(transcript, true))
            }
            "error" => Some(StreamEventPayload::simple(
                format!("__status__:error: {}", parsed),
                false,
            )),
            _ => None,
        },
        "ibm" => {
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
            let is_final = first.get("final").and_then(|value| value.as_bool()).unwrap_or(false);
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
    fn elevenlabs_url_and_audio_shape() {
        let config = config("elevenlabs", "https://api.elevenlabs.io");
        let url = build_url(&config).unwrap();
        assert!(url.contains("wss://api.elevenlabs.io/v1/speech-to-text/realtime?model_id=model-1"));
        assert!(url.contains("language_code=multi"));
        assert!(url.contains("secondary_languages=en"));
        assert!(url.contains("multilang_mode=true") == false);
        let message = audio_message(&config, &[1, -1]).unwrap();
        if let crate::Message::Text(text) = message {
            assert!(text.contains("\"type\":\"input_audio_chunk\""));
            assert!(text.contains("sample_rate"));
        } else {
            panic!("expected text message");
        }
        let partial = parse_event(&config, r#"{"type":"partial_transcript","text":"hello","language_code":"en"}"#).unwrap();
        assert_eq!(partial.text, "hello");
        assert!(!partial.is_final);
        let committed = parse_event(&config, r#"{"type":"committed_transcript","text":"done"}"#).unwrap();
        assert_eq!(committed.text, "done");
        assert!(committed.is_final);
    }

    #[test]
    fn openai_session_audio_and_parse() {
        let config = config("openai", "https://api.openai.com");
        assert_eq!(build_url(&config).unwrap(), "wss://api.openai.com/v1/realtime?intent=transcription");
        let init = init_message(&config).unwrap();
        assert!(init.contains("transcription_session.update"));
        assert!(init.contains("server_vad"));
        assert!(init.contains("\"languages\":[\"multi\",\"en\",\"ur\"]"));
        let message = audio_message(&config, &[5]).unwrap();
        if let crate::Message::Text(text) = message {
            assert!(text.contains("input_audio_buffer.append"));
        } else {
            panic!("expected text message");
        }
        let delta = parse_event(&config, r#"{"type":"conversation.item.input_audio_transcription.delta","delta":"par"}"#).unwrap();
        assert_eq!(delta.text, "par");
        let done = parse_event(&config, r#"{"type":"conversation.item.input_audio_transcription.completed","transcript":"party"}"#).unwrap();
        assert_eq!(done.text, "party");
        assert!(done.is_final);
    }

    #[test]
    fn azure_mai_url_uses_deployment_and_api_key() {
        let config = config("azure-mai", "https://res.services.ai.azure.com");
        let url = build_url(&config).unwrap();
        assert!(url.contains("/voice-live/realtime?api-version=2025-05-01-preview&deployment=model-1"));
        assert_eq!(auth_headers(&config)[0].0, "api-key");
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
        assert!(init.contains("audio/l16"));
        let message = audio_message(&config, &[9]).unwrap();
        assert!(matches!(message, crate::Message::Binary(_)));
        let event = parse_event(
            &config,
            r#"{"results":[{"alternatives":[{"transcript":"salaam"}],"final":true}]}"#,
        )
        .unwrap();
        assert_eq!(event.text, "salaam");
        assert!(event.is_final);
    }
}
