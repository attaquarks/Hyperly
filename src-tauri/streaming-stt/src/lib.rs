//! Streaming STT engine — THE WebSocket path for streaming-capable providers.
//!
//! Deliberately Tauri-free: this crate is a pure tokio/tungstenite engine so
//! it can be integration-tested on any runner without the WebView2 DLL
//! loading trap that plagues tauri-linked test binaries on Windows. The app
//! lib (hyperly) spawns the session, forwards the transcript events to the
//! window event bus, and tears it down with the capture.
//!
//! THE FIVE SUPPORTED PROTOCOLS (per-provider wire details live in
//! `adapters.rs`): Deepgram, ElevenLabs, OpenAI Realtime, AssemblyAI and
//! Gemini Live API. Each one has its own URL shape, auth scheme, init frame,
//! audio framing and event vocabulary; this module owns the shared session
//! loop and the Deepgram-specific results parser.
//!
//! Deepgram (verified against the official reference,
//! developers.deepgram.com/reference/speech-to-text/listen-streaming):
//!   connect  wss://api.deepgram.com/v1/listen?model=<m>&encoding=linear16
//!            &sample_rate=16000&channels=1&interim_results=true
//!            &endpointing=300&utterance_end_ms=1000
//!   auth     `Authorization: Token <key>` on the upgrade request
//!   audio    raw binary s16le little-endian frames
//!   server   `{"type":"Results","channel":{"alternatives":[{"transcript":
//!            ...}]},"is_final":bool}` — interim (is_final=false) and final
//!            (is_final=true). NOTE: encoding is `linear16` on the streaming
//!            endpoint — `pcm_s16le` is the BATCH API's name and gets
//!            rejected/misread here (the bug that silently disabled the
//!            first streaming attempt).
//!
//! Auto-detect language is native to every provider, so no language hint or
//! multilingual-mode parameters are sent any more.

use futures_util::{SinkExt, StreamExt};
use serde::Serialize;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::{HeaderName, HeaderValue};
use tokio_tungstenite::tungstenite::Message;

pub mod adapters;
pub mod hinglish;

pub use hinglish::to_hinglish;

const CONNECT_TIMEOUT_SECS: u8 = 8;

/// Declarative wire profile for user-defined custom streaming STT providers.
/// Unknown fields are ignored so saved profiles can grow compatibly.
#[derive(Clone, Debug, serde::Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct CustomStreamConfig {
    /// wss:// URL (ws:// allowed for localhost).
    pub url: String,
    /// "header" | "query" | "none".
    pub auth_type: String,
    pub auth_header: String,
    pub auth_prefix: String,
    /// Query params, newline/semicolon separated `key=value`.
    pub query_params: String,
    /// Extra headers, newline/semicolon separated `Name: value`.
    pub extra_headers: String,
    /// "pcm_s16le" (currently the only supported input encoding).
    pub audio_encoding: String,
    /// 16000 or 24000.
    pub sample_rate: u32,
    /// "binary" | "json".
    pub frame_type: String,
    /// JSON audio frame template with `{{AUDIO_BASE64}}` (frame_type=json).
    pub audio_template: String,
    pub init_message: String,
    /// Wait for this marker in a server frame before sending init_message.
    pub init_after_marker: String,
    pub start_message: String,
    pub commit_message: String,
    pub wait_for_ready: bool,
    pub ready_marker: String,
    pub partial_accumulate: bool,
    pub partial_event_field: String,
    pub partial_event_value: String,
    pub partial_text_path: String,
    pub final_event_field: String,
    pub final_event_value: String,
    pub final_text_path: String,
    pub error_text_path: String,
}

#[derive(Clone, Debug, serde::Deserialize)]
pub struct SttStreamConfig {
    pub base_url: String,
    pub api_key: String,
    pub model: String,
    /// Provider streaming protocol: deepgram | elevenlabs | openai | assemblyai | gemini | sarvam | custom.
    #[serde(default)]
    pub protocol: Option<String>,
    /// Optional explicit language for the session (Deepgram `language`,
    /// ElevenLabs `language_code`, OpenAI `languages`, AssemblyAI
    /// `language_codes`, Gemini `languageCodes`). `None` means native
    /// auto-detection.
    #[serde(default)]
    pub language: Option<String>,
    /// Deprecated: kept so the Tauri invoke payload shape stays compatible.
    /// Language hints were removed from the product — auto-detect is native
    /// per provider, so this field is ignored.
    #[serde(default)]
    pub language_hints: Vec<String>,
    /// Deprecated: kept so the Tauri invoke payload shape stays compatible.
    /// Multilingual mode was removed from the product (auto-detect is native
    /// per provider), so this field is ignored.
    #[serde(default)]
    pub multilingual_mode: bool,
    /// OpenAI Realtime prompt.
    #[serde(default)]
    pub prompt: Option<String>,
    /// OpenAI Realtime keywords.
    #[serde(default)]
    pub keywords: Vec<String>,
    /// Custom protocol wire profile (protocol == "custom").
    #[serde(default)]
    pub custom: Option<CustomStreamConfig>,
}

impl Default for SttStreamConfig {
    fn default() -> Self {
        Self {
            base_url: String::new(),
            api_key: String::new(),
            model: String::new(),
            protocol: None,
            language: None,
            language_hints: Vec::new(),
            multilingual_mode: false,
            prompt: None,
            keywords: Vec::new(),
            custom: None,
        }
    }
}

#[derive(Serialize)]
pub struct StreamingSupport {
    pub supported: bool,
    pub message: String,
}

#[derive(Serialize, Clone, Debug)]
pub struct StreamWordLanguage {
    pub word: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
pub struct StreamEventPayload {
    pub text: String,
    pub is_final: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub languages: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub words: Option<Vec<StreamWordLanguage>>,
}

impl StreamEventPayload {
    fn simple(text: impl Into<String>, is_final: bool) -> Self {
        Self {
            text: text.into(),
            is_final,
            languages: None,
            words: None,
        }
    }
}

fn encode_query_component(value: &str) -> String {
    let mut out = String::new();
    for byte in value.bytes() {
        let ch = byte as char;
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | '~') {
            out.push(ch);
        } else {
            out.push_str(&format!("%{:02X}", byte));
        }
    }
    out
}

/// Extract the transcript + is_final flag (and any language metadata) from one
/// Deepgram server message.
fn parse_results(text: &str) -> Option<StreamEventPayload> {
    let parsed = serde_json::from_str::<serde_json::Value>(text).ok()?;
    let alternative = parsed
        .get("channel")
        .and_then(|channel| channel.get("alternatives"))
        .and_then(|alternatives| alternatives.get(0));
    let transcript = alternative
        .and_then(|alt| alt.get("transcript"))
        .and_then(|t| t.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if transcript.is_empty() {
        return None;
    }
    let is_final = parsed
        .get("is_final")
        .and_then(|f| f.as_bool())
        .unwrap_or(false);

    let mut languages: Vec<String> = Vec::new();
    let mut push_language = |value: &str| {
        let trimmed = value.trim();
        if !trimmed.is_empty() && !languages.iter().any(|existing| existing == trimmed) {
            languages.push(trimmed.to_string());
        }
    };
    let mut collect_language_value = |value: &serde_json::Value| match value {
        serde_json::Value::String(code) => push_language(code),
        serde_json::Value::Object(object) => {
            for key in ["language", "code", "language_code"] {
                if let Some(code) = object.get(key).and_then(|v| v.as_str()) {
                    push_language(code);
                }
            }
        }
        serde_json::Value::Array(items) => {
            for item in items {
                match item {
                    serde_json::Value::String(code) => push_language(code),
                    serde_json::Value::Object(object) => {
                        for key in ["language", "code", "language_code"] {
                            if let Some(code) = object.get(key).and_then(|v| v.as_str()) {
                                push_language(code);
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
        _ => {}
    };

    for container in [alternative, parsed.get("channel"), Some(&parsed)]
        .into_iter()
        .flatten()
    {
        for key in ["languages", "language", "detected_language"] {
            if let Some(value) = container.get(key) {
                collect_language_value(value);
            }
        }
    }

    let mut word_entries: Vec<StreamWordLanguage> = Vec::new();
    if let Some(words) = alternative
        .and_then(|alt| alt.get("words"))
        .and_then(|words| words.as_array())
    {
        for word in words {
            let text = word
                .get("punctuated_word")
                .or_else(|| word.get("word"))
                .and_then(|value| value.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let language = word
                .get("language")
                .and_then(|value| value.as_str())
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty());
            if let Some(code) = language.as_deref() {
                push_language(code);
            }
            if !text.is_empty() {
                word_entries.push(StreamWordLanguage {
                    word: text,
                    language,
                });
            }
        }
    }
    let has_word_languages = word_entries.iter().any(|word| word.language.is_some());

    Some(StreamEventPayload {
        text: transcript,
        is_final,
        languages: if languages.is_empty() {
            None
        } else {
            Some(languages)
        },
        words: if has_word_languages {
            Some(word_entries)
        } else {
            None
        },
    })
}

fn validate_stream_url(raw: &str) -> Result<(), String> {
    hyperly_core::validate_url(raw, hyperly_core::UrlPolicy::strict())
        .map(|_| ())
        .map_err(|error| error.message)
}

/// Seconds to wait for the provider's first server frame during detection.
const HANDSHAKE_WAIT_SECS: u64 = 4;

/// Heuristic: does a server frame look like a provider-level error?
fn text_looks_like_provider_error(text: &str) -> bool {
    match serde_json::from_str::<serde_json::Value>(text) {
        Ok(parsed) => {
            if parsed.get("error").is_some() {
                return true;
            }
            let kind = parsed
                .get("type")
                .or_else(|| parsed.get("message_type"))
                .or_else(|| parsed.get("event"))
                .and_then(|value| value.as_str())
                .unwrap_or("");
            kind.to_ascii_lowercase().contains("error")
        }
        Err(_) => {
            let lower = text.to_ascii_lowercase();
            lower.contains("\"error\"") || lower.contains("error:")
        }
    }
}

/// A `__status__` event whose text has every known secret redacted.
fn status_payload(
    redactor: &hyperly_core::Redactor,
    text: impl Into<String>,
    _is_final: bool,
) -> StreamEventPayload {
    let text: String = text.into();
    StreamEventPayload::simple(redactor.redact(&text), false)
}

/// Perform a REAL WebSocket handshake to detect streaming support. Called at
/// configuration-test time; the dashboard shows the green/red light from this.
///
/// A bare TCP/TLS connect is not enough: a provider that rejects the session
/// init (bad key, unsupported model) must report as unsupported. The detection
/// sends the provider's init frame (when it has one) and waits briefly for the
/// first server frame: an error frame or an early close is a failure, a normal
/// frame is a confirmed handshake, and a silent timeout is reported honestly as
/// "assumed, not confirmed".
pub async fn detect_streaming_support(config: &SttStreamConfig) -> StreamingSupport {
    let Some(url) = adapters::build_url(config) else {
        return StreamingSupport {
            supported: false,
            message: "This provider does not publish a streaming endpoint Hyperly knows. It will be used in one-shot mode (upload per utterance).".to_string(),
        };
    };
    if let Err(message) = validate_stream_url(&url) {
        return StreamingSupport {
            supported: false,
            message,
        };
    }
    let redactor = hyperly_core::Redactor::new(&[config.api_key.clone()]);
    let mut request = match url.as_str().into_client_request() {
        Ok(request) => request,
        Err(error) => {
            return StreamingSupport {
                supported: false,
                message: redactor.redact(&format!(
                    "Invalid streaming URL built from the base URL: {}",
                    error
                )),
            }
        }
    };
    for (name, value) in adapters::auth_headers(config) {
        if let (Ok(header_name), Ok(header_value)) =
            (name.parse::<HeaderName>(), value.parse::<HeaderValue>())
        {
            request.headers_mut().insert(header_name, header_value);
        }
    }
    let connect = tokio::time::timeout(
        std::time::Duration::from_secs(CONNECT_TIMEOUT_SECS as u64),
        tokio_tungstenite::connect_async(request),
    )
    .await;
    let (ws_stream, _response) = match connect {
        Err(_) => {
            return StreamingSupport {
                supported: false,
                message: "Streaming not available: the connection attempt timed out. It will be used in one-shot mode.".to_string(),
            }
        }
        Ok(Err(error)) => {
            return StreamingSupport {
                supported: false,
                message: redactor.redact(&format!(
                    "Streaming not available for this provider ({}). It will be used in one-shot mode.",
                    error
                )),
            }
        }
        Ok(Ok(pair)) => pair,
    };
    let (mut sink, mut stream) = ws_stream.split();
    if let Some(init) = adapters::init_message(config) {
        if sink
            .send(tokio_tungstenite::tungstenite::Message::Text(init))
            .await
            .is_err()
        {
            return StreamingSupport {
                supported: false,
                message: "Streaming not available: the provider closed the connection before the session could be initialised.".to_string(),
            };
        }
    }
    let deadline =
        tokio::time::Instant::now() + std::time::Duration::from_secs(HANDSHAKE_WAIT_SECS);
    loop {
        let now = tokio::time::Instant::now();
        if now >= deadline {
            let _ = sink.close().await;
            return StreamingSupport {
                supported: true,
                message: "WebSocket connection and session init succeeded, but the provider sent no confirmation frame within 4 s; streaming is assumed, not confirmed.".to_string(),
            };
        }
        match tokio::time::timeout(deadline - now, stream.next()).await {
            Ok(Some(Ok(message))) => {
                let text = match message {
                    tokio_tungstenite::tungstenite::Message::Text(text) => Some(text),
                    tokio_tungstenite::tungstenite::Message::Binary(bytes) => {
                        String::from_utf8(bytes.to_vec()).ok()
                    }
                    tokio_tungstenite::tungstenite::Message::Close(_) => None,
                    _ => continue,
                };
                match text {
                    Some(text) => {
                        let _ = sink.close().await;
                        if text_looks_like_provider_error(&text) {
                            let snippet =
                                hyperly_core::body_snippet(&redactor.redact(&text), 200);
                            return StreamingSupport {
                                supported: false,
                                message: format!(
                                    "Streaming not available: the provider rejected the session ({}). It will be used in one-shot mode.",
                                    snippet
                                ),
                            };
                        }
                        return StreamingSupport {
                            supported: true,
                            message: "Streaming supported — live words will arrive while someone is still talking.".to_string(),
                        };
                    }
                    None => {
                        let _ = sink.close().await;
                        return StreamingSupport {
                            supported: false,
                            message: "Streaming not available: the provider closed the connection during the session handshake.".to_string(),
                        };
                    }
                }
            }
            Ok(Some(Err(error))) => {
                return StreamingSupport {
                    supported: false,
                    message: redactor.redact(&format!(
                        "Streaming not available for this provider ({}). It will be used in one-shot mode.",
                        error
                    )),
                }
            }
            Ok(None) => {
                return StreamingSupport {
                    supported: false,
                    message: "Streaming not available: the provider closed the connection before any session confirmation.".to_string(),
                }
            }
            Err(_) => continue,
        }
    }
}

/// The live session: the capture loop pushes f32 hops through `audio_tx`; the
/// task below converts, streams, and translates server messages into events.
pub struct SttStreamSession {
    pub audio_tx: tokio::sync::mpsc::UnboundedSender<Vec<f32>>,
    /// Signal the end of the current utterance (providers with manual commit).
    pub commit_tx: tokio::sync::mpsc::UnboundedSender<()>,
    pub task: tokio::task::JoinHandle<()>,
}

/// Spawn the streaming session. Transcript events arrive on the returned
/// channel — the app lib forwards them to the window event bus, the test
/// harness reads them directly.
pub fn spawn_session(
    config: SttStreamConfig,
) -> Result<
    (
        SttStreamSession,
        tokio::sync::mpsc::UnboundedReceiver<StreamEventPayload>,
    ),
    String,
> {
    let Some(url) = adapters::build_url(&config) else {
        return Err(
            "This provider has no known streaming endpoint; it runs in one-shot mode.".to_string(),
        );
    };
    validate_stream_url(&url)?;
    let mut request = url
        .as_str()
        .into_client_request()
        .map_err(|e| format!("Invalid streaming URL: {}", e))?;
    for (name, value) in adapters::auth_headers(&config) {
        if let (Ok(header_name), Ok(header_value)) =
            (name.parse::<HeaderName>(), value.parse::<HeaderValue>())
        {
            request.headers_mut().insert(header_name, header_value);
        }
    }

    let (audio_tx, mut audio_rx) = tokio::sync::mpsc::unbounded_channel::<Vec<f32>>();
    let (event_tx, event_rx) = tokio::sync::mpsc::unbounded_channel::<StreamEventPayload>();
    // VAD utterance boundaries arrive here; OpenAI, AssemblyAI and Gemini need
    // an explicit commit message so their server finalizes the current
    // segment (Deepgram/ElevenLabs drive their own boundaries).
    let (commit_tx, mut commit_rx) = tokio::sync::mpsc::unbounded_channel::<()>();
    let protocol = adapters::protocol_for(&config).to_string();
    let init = adapters::init_message(&config);
    let is_deepgram = protocol == "deepgram";
    // OpenAI Realtime requires receiving `session.created` BEFORE the
    // session.update init can be sent; custom profiles can name their own
    // marker (e.g. a greeting frame).
    let init_await_marker: Option<String> = if protocol == "openai" {
        Some("session.created".to_string())
    } else if protocol == "custom" {
        config
            .custom
            .as_ref()
            .map(|custom| custom.init_after_marker.trim().to_string())
            .filter(|marker| !marker.is_empty())
    } else {
        None
    };
    let init_awaits_marker = init_await_marker.is_some();
    // Gemini Live sends its `setup` frame immediately after connect but the
    // server only accepts audio once it answers `setupComplete`; audio hops
    // that arrive before then are buffered and flushed in order.
    let audio_awaits_setup_complete = protocol == "gemini"
        || config
            .custom
            .as_ref()
            .map(|custom| custom.wait_for_ready)
            .unwrap_or(false);
    let ready_marker = config
        .custom
        .as_ref()
        .map(|custom| custom.ready_marker.trim())
        .filter(|marker| !marker.is_empty())
        .unwrap_or("setupComplete")
        .to_string();
    let task_config = config.clone();
    let redactor = hyperly_core::Redactor::new(&[config.api_key.clone()]);
    let task = tokio::spawn(async move {
        let connect = tokio::time::timeout(
            std::time::Duration::from_secs(CONNECT_TIMEOUT_SECS as u64),
            tokio_tungstenite::connect_async(request),
        )
        .await;
        let ws_stream = match connect {
            Ok(Ok((ws_stream, _))) => ws_stream,
            Ok(Err(error)) => {
                let _ = event_tx.send(status_payload(
                    &redactor,
                    format!("__status__:connect failed: {}", error),
                    false,
                ));
                return;
            }
            Err(_) => {
                let _ = event_tx.send(status_payload(
                    &redactor,
                    "__status__:connect timed out",
                    false,
                ));
                return;
            }
        };
        let (mut sink, mut stream) = ws_stream.split();
        let mut init = init;
        // Gemini's setup, and any provider without an init gate, goes out
        // immediately; OpenAI holds its session.update until the server's
        // session.created arrives (receive arm below).
        if !init_awaits_marker {
            if let Some(init) = init.take() {
                if sink.send(Message::Text(init)).await.is_err() {
                    let _ = event_tx.send(status_payload(
                        &redactor,
                        "__status__:failed to send session init",
                        false,
                    ));
                    return;
                }
            }
        }
        let mut accumulator = adapters::TranscriptAccumulator::default();
        let mut init_await_marker = init_await_marker;
        let mut audio_ready = !audio_awaits_setup_complete;
        let mut pending_audio: Vec<Message> = Vec::new();
        // Commit coalescing: a commit is only meaningful once new audio has
        // been sent since the previous one. Without this, a duplicate commit
        // signal (e.g. Ask's release racing Listen's flush boundary) would
        // send OpenAI `input_audio_buffer.commit` on an empty buffer — an
        // error — or ask AssemblyAI/Gemini to finalize an already-final turn,
        // producing duplicate finals. `pending_commit` holds a commit that
        // arrives while Gemini audio is still gated on `setupComplete`, so
        // `audioStreamEnd` can never overtake the audio it ends.
        let mut audio_since_commit = false;
        let mut pending_commit = false;
        // Manual-turn protocols (Sarvam) open each utterance with a start frame
        // before the first audio hop and reopen it after a commit.
        let mut turn_started = false;

        loop {
            tokio::select! {
                audio = audio_rx.recv() => {
                    match audio {
                        Some(hop) => {
                            let mut samples = Vec::with_capacity(hop.len());
                            for sample in hop {
                                let clamped = sample.clamp(-1.0, 1.0);
                                samples.push((clamped * 32767.0) as i16);
                            }
                            match adapters::audio_message(&task_config, &samples) {
                                Ok(message) => {
                                    audio_since_commit = true;
                                    if !turn_started {
                                        if let Some(start) = adapters::start_message(&task_config) {
                                            if sink.send(Message::Text(start)).await.is_err() {
                                                let _ = event_tx.send(status_payload(&redactor,
                                                    "__status__:stream closed while opening turn",
                                                    false,
                                                ));
                                                return;
                                            }
                                        }
                                        turn_started = true;
                                    }
                                    if !audio_ready {
                                        // Gemini: hold audio until setupComplete.
                                        pending_audio.push(message);
                                        continue;
                                    }
                                    if sink.send(message).await.is_err() {
                                        let _ = event_tx.send(status_payload(&redactor,
                                            "__status__:stream closed while sending audio",
                                            false,
                                        ));
                                        return;
                                    }
                                }
                                Err(error) => {
                                    let _ = event_tx.send(status_payload(&redactor,
                                        format!("__status__:audio send error: {}", error),
                                        false,
                                    ));
                                    return;
                                }
                            }
                        }
                        None => {
                            let _ = sink.close().await;
                            return;
                        }
                    }
                }
                incoming = stream.next() => {
                    match incoming {
                        Some(Ok(message)) => {
                            // Gemini Live sends JSON in BINARY WebSocket frames;
                            // Deepgram/ElevenLabs/AssemblyAI send TEXT. Decode
                            // both so the parser sees the same JSON either way.
                            let text = match message {
                                Message::Text(text) => text,
                                Message::Binary(bytes) => match String::from_utf8(bytes.to_vec()) {
                                    Ok(text) => text,
                                    Err(_) => continue,
                                },
                                Message::Close(_) => return,
                                _ => continue,
                            };
                            // OpenAI / custom: the deferred init goes out only
                            // after the server's ready marker arrives.
                            let init_marker_hit = init_await_marker
                                .as_ref()
                                .map(|marker| text.contains(marker.as_str()))
                                .unwrap_or(false);
                            if init_marker_hit {
                                init_await_marker = None;
                                if let Some(init) = init.take() {
                                    if sink.send(Message::Text(init)).await.is_err() {
                                        let _ = event_tx.send(status_payload(&redactor,
                                            "__status__:failed to send session init",
                                            false,
                                        ));
                                        return;
                                    }
                                }
                                continue;
                            }
                            // Gemini: audio may only flow after setupComplete;
                            // flush every buffered hop in arrival order first.
                            if audio_awaits_setup_complete
                                && !audio_ready
                                && text.contains(&ready_marker)
                            {
                                audio_ready = true;
                                for message in std::mem::take(&mut pending_audio) {
                                    if sink.send(message).await.is_err() {
                                        let _ = event_tx.send(status_payload(&redactor,
                                            "__status__:stream closed while flushing buffered audio",
                                            false,
                                        ));
                                        return;
                                    }
                                }
                                // A commit that arrived while gated goes out
                                // AFTER the flushed audio it finalizes.
                                if pending_commit {
                                    pending_commit = false;
                                    if audio_since_commit {
                                        if let Some(commit) = adapters::commit_message(&task_config) {
                                            if sink.send(Message::Text(commit)).await.is_err() {
                                                let _ = event_tx.send(status_payload(&redactor,
                                                    "__status__:stream closed while sending commit",
                                                    false,
                                                ));
                                                return;
                                            }
                                            audio_since_commit = false;
                                        }
                                    }
                                }
                                continue;
                            }
                            let event = if is_deepgram {
                                parse_results(&text)
                            } else {
                                adapters::parse_event(&task_config, &text, &mut accumulator)
                            };
                            if let Some(mut event) = event {
                                event.text = redactor.redact(&event.text);
                                if !event.text.starts_with("__status__:") {
                                    event.text = hinglish::to_hinglish(&event.text);
                                }
                                let _ = event_tx.send(event);
                            }
                        }
                        Some(Err(error)) => {
                            let _ = event_tx.send(status_payload(&redactor,
                                format!("__status__:stream error: {}", error),
                                false,
                            ));
                            return;
                        }
                        None => return,
                    }
                }
                _ = commit_rx.recv() => {
                    // Utterance boundary: OpenAI commits its input buffer,
                    // AssemblyAI sends ForceEndpoint and Gemini sends
                    // audioStreamEnd; Deepgram/ElevenLabs drive their own
                    // boundaries and ignore the signal.
                    if !audio_ready {
                        // Gemini: audio is still buffered behind setupComplete;
                        // finalize after the flush, never before it.
                        pending_commit = true;
                        continue;
                    }
                    if !audio_since_commit {
                        // Duplicate commit with no new audio: sending it would
                        // commit an empty buffer / finalize an already-final
                        // turn and duplicate the transcript. Drop it.
                        continue;
                    }
                    if let Some(commit) = adapters::commit_message(&task_config) {
                        if sink.send(Message::Text(commit)).await.is_err() {
                            let _ = event_tx.send(status_payload(&redactor,
                                "__status__:stream closed while sending commit",
                                false,
                            ));
                            return;
                        }
                        audio_since_commit = false;
                        turn_started = false;
                    }
                }
            }
        }
    });

    Ok((
        SttStreamSession {
            audio_tx,
            commit_tx,
            task,
        },
        event_rx,
    ))
}

#[cfg(test)]
mod streaming_integration_tests {
    use super::*;
    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::tungstenite::Message;

    /// A local WebSocket server speaking the Deepgram SERVER side of the
    /// protocol: it accepts, counts the binary audio frames it receives, and
    /// answers with an interim Results message and then a final one. This
    /// exercises the REAL session path — connect, handshake, audio streaming
    /// up, transcripts parsing down — with no external service.
    async fn spawn_mock_deepgram() -> (u16, tokio::sync::oneshot::Receiver<usize>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let (frames_tx, frames_rx) = tokio::sync::oneshot::channel::<usize>();
        tokio::spawn(async move {
            let (tcp, _addr) = listener.accept().await.expect("accept");
            let mut ws = tokio_tungstenite::accept_async(tcp)
                .await
                .expect("ws handshake");
            let mut audio_frames = 0usize;
            let mut interim_sent = false;
            loop {
                match tokio::time::timeout(std::time::Duration::from_secs(10), ws.next()).await {
                    Ok(Some(Ok(Message::Binary(_bytes)))) => {
                        audio_frames += 1;
                        if audio_frames >= 2 && !interim_sent {
                            interim_sent = true;
                            let msg = serde_json::json!({
                                "type": "Results",
                                "channel": {"alternatives": [{"transcript": "hello", "confidence": 0.9}]},
                                "is_final": false
                            });
                            let _ = ws.send(Message::Text(msg.to_string())).await;
                        }
                        // This arm returns, so `final_sent` guard is unnecessary unlike
                        // interim_sent which must gate frames 2..4.
                        if audio_frames >= 4 {
                            let msg = serde_json::json!({
                                "type": "Results",
                                "channel": {"alternatives": [{"transcript": "hello world", "confidence": 0.95}]},
                                "is_final": true
                            });
                            let _ = ws.send(Message::Text(msg.to_string())).await;
                            // Give the session a beat to pump both events,
                            // then end the server side.
                            tokio::time::sleep(std::time::Duration::from_millis(150)).await;
                            let _ = frames_tx.send(audio_frames);
                            return;
                        }
                    }
                    Ok(Some(Ok(_))) => continue,
                    _ => {
                        let _ = frames_tx.send(audio_frames);
                        return;
                    }
                }
            }
        });
        (port, frames_rx)
    }

    #[tokio::test]
    async fn streaming_session_streams_audio_and_emits_interim_then_final_events() {
        let (port, frames_rx) = spawn_mock_deepgram().await;

        let (session, mut events) = spawn_session(SttStreamConfig {
            base_url: format!("http://127.0.0.1:{}", port),
            api_key: "test-key".to_string(),
            model: "nova-3".to_string(),
            protocol: Some("deepgram".to_string()),
            language: Some("multi".to_string()),
            language_hints: vec!["en".to_string(), "hi".to_string()],
            multilingual_mode: false,
            prompt: None,
            keywords: Vec::new(),
            custom: None,
        })
        .expect("session spawns");

        // Feed audio hops: f32 in, the session converts to s16le and streams.
        let hop: Vec<f32> = vec![0.25; 16000]; // 1 s of audio
        for _ in 0..4 {
            session
                .audio_tx
                .send(hop.clone())
                .expect("audio hop accepted");
        }

        // The transcript events must arrive in order: interim then final.
        let interim = tokio::time::timeout(std::time::Duration::from_secs(10), events.recv())
            .await
            .expect("interim event within 10s")
            .expect("event channel alive");
        assert!(!interim.is_final, "first event must be interim");
        assert_eq!(interim.text, "hello");

        let final_event = tokio::time::timeout(std::time::Duration::from_secs(10), events.recv())
            .await
            .expect("final event within 10s")
            .expect("event channel alive");
        assert!(final_event.is_final, "second event must be final");
        assert_eq!(final_event.text, "hello world");

        // The mock actually received our audio frames (the s16le conversion
        // and the WebSocket send really happened).
        let frames = tokio::time::timeout(std::time::Duration::from_secs(10), frames_rx)
            .await
            .expect("mock finished")
            .expect("frames count");
        assert!(
            frames >= 4,
            "the mock server must receive the streamed audio frames (got {})",
            frames
        );

        // Dropping the sender ends the session politely.
        drop(session);
    }

    /// Mock Gemini Live server: asserts the `setup` frame arrives first, that
    /// NO audio frame arrives before `setupComplete` is sent, and that the
    /// buffered audio hops are then flushed in order.
    async fn spawn_mock_gemini() -> (u16, tokio::sync::oneshot::Receiver<(String, usize, usize)>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let (report_tx, report_rx) = tokio::sync::oneshot::channel();
        tokio::spawn(async move {
            let (tcp, _addr) = listener.accept().await.expect("accept");
            let mut ws = tokio_tungstenite::accept_async(tcp)
                .await
                .expect("ws handshake");
            // 1) The setup frame must be the very first client message.
            let setup =
                match tokio::time::timeout(std::time::Duration::from_secs(10), ws.next()).await {
                    Ok(Some(Ok(Message::Text(text)))) => text,
                    other => panic!("expected setup text frame, got {:?}", other),
                };
            // 2) No audio may arrive before setupComplete. The client sends
            // its hops immediately, so they are buffered client-side; reading
            // here must time out.
            let early =
                tokio::time::timeout(std::time::Duration::from_millis(300), ws.next()).await;
            let early_audio = early.is_ok();
            // 3) Answer setupComplete, then the buffered hops must flush.
            // Gemini Live delivers JSON in BINARY frames in production, so
            // the mock uses binary here on purpose.
            let _ = ws
                .send(Message::Binary(
                    r#"{"setupComplete":{}}"#.as_bytes().to_vec().into(),
                ))
                .await;
            let mut audio_frames = 0usize;
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
            while audio_frames < 3 && std::time::Instant::now() < deadline {
                match tokio::time::timeout(std::time::Duration::from_secs(5), ws.next()).await {
                    Ok(Some(Ok(Message::Text(text)))) if text.contains("realtimeInput") => {
                        audio_frames += 1;
                    }
                    Ok(Some(Ok(_))) => continue,
                    _ => break,
                }
            }
            // Send a final transcript so the client path is exercised too.
            let _ = ws
                .send(Message::Binary(
                    serde_json::json!({
                        "serverContent": {
                            "inputTranscription": {"text": "hello", "languageCode": "en-US"}
                        }
                    })
                    .to_string()
                    .into_bytes()
                    .into(),
                ))
                .await;
            tokio::time::sleep(std::time::Duration::from_millis(150)).await;
            let _ = report_tx.send((setup, audio_frames, if early_audio { 1 } else { 0 }));
            let _ = ws.close(None).await;
        });
        (port, report_rx)
    }

    #[tokio::test]
    async fn gemini_session_gates_audio_on_setup_complete() {
        let (port, report_rx) = spawn_mock_gemini().await;
        let (session, mut events) = spawn_session(SttStreamConfig {
            base_url: format!("http://127.0.0.1:{}", port),
            api_key: "gem-key".to_string(),
            model: "gemini-2.0-flash-live".to_string(),
            protocol: Some("gemini".to_string()),
            language: None,
            language_hints: vec![],
            multilingual_mode: false,
            prompt: None,
            keywords: vec![],
            custom: None,
        })
        .expect("gemini session spawns");

        // Feed three hops before any server message arrives; they must be
        // buffered client-side until setupComplete.
        let hop: Vec<f32> = vec![0.1; 1600];
        for _ in 0..3 {
            session.audio_tx.send(hop.clone()).expect("hop accepted");
        }

        let (setup, audio_frames, early_audio) =
            tokio::time::timeout(std::time::Duration::from_secs(15), report_rx)
                .await
                .expect("mock finished")
                .expect("report");
        assert!(setup.contains("\"setup\""), "{}", setup);
        assert!(
            setup.contains("\"model\":\"models/gemini-2.0-flash-live\""),
            "{}",
            setup
        );
        assert_eq!(early_audio, 0, "no audio may be sent before setupComplete");
        assert_eq!(audio_frames, 3, "all buffered hops must flush in order");

        let final_event = tokio::time::timeout(std::time::Duration::from_secs(10), events.recv())
            .await
            .expect("final event within 10s")
            .expect("event channel alive");
        assert!(final_event.is_final);
        assert_eq!(final_event.text, "hello");
        drop(session);
    }

    /// Mock AssemblyAI server: counts the binary PCM frames, records the
    /// commit control frame, and answers with an interim then a final Turn.
    async fn spawn_mock_assemblyai() -> (u16, tokio::sync::oneshot::Receiver<(usize, bool)>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let (report_tx, report_rx) = tokio::sync::oneshot::channel();
        tokio::spawn(async move {
            let (tcp, _addr) = listener.accept().await.expect("accept");
            let mut ws = tokio_tungstenite::accept_async(tcp)
                .await
                .expect("ws handshake");
            let mut binary_frames = 0usize;
            let mut saw_force_endpoint = false;
            let mut interim_sent = false;
            loop {
                match tokio::time::timeout(std::time::Duration::from_secs(10), ws.next()).await {
                    Ok(Some(Ok(Message::Binary(bytes)))) => {
                        assert!(!bytes.is_empty(), "binary audio frame must carry PCM");
                        binary_frames += 1;
                        if binary_frames >= 2 && !interim_sent {
                            interim_sent = true;
                            let msg = serde_json::json!({
                                "type": "Turn",
                                "transcript": "hel",
                                "end_of_turn": false,
                                "turn_order": 1
                            });
                            let _ = ws.send(Message::Text(msg.to_string())).await;
                        }
                    }
                    Ok(Some(Ok(Message::Text(text)))) => {
                        if text.contains("ForceEndpoint") {
                            saw_force_endpoint = true;
                            let msg = serde_json::json!({
                                "type": "Turn",
                                "transcript": "hello",
                                "end_of_turn": true,
                                "turn_order": 1,
                                "language_code": "en"
                            });
                            let _ = ws.send(Message::Text(msg.to_string())).await;
                            tokio::time::sleep(std::time::Duration::from_millis(150)).await;
                            let _ = report_tx.send((binary_frames, saw_force_endpoint));
                            return;
                        }
                    }
                    Ok(Some(Ok(_))) => continue,
                    _ => {
                        let _ = report_tx.send((binary_frames, saw_force_endpoint));
                        return;
                    }
                }
            }
        });
        (port, report_rx)
    }

    #[tokio::test]
    async fn assemblyai_session_streams_binary_audio_and_commits() {
        let (port, report_rx) = spawn_mock_assemblyai().await;
        let (session, mut events) = spawn_session(SttStreamConfig {
            base_url: format!("http://127.0.0.1:{}", port),
            api_key: "aai-key".to_string(),
            model: "universal-streaming".to_string(),
            protocol: Some("assemblyai".to_string()),
            language: None,
            language_hints: vec![],
            multilingual_mode: false,
            prompt: None,
            keywords: vec![],
            custom: None,
        })
        .expect("assemblyai session spawns");

        let hop: Vec<f32> = vec![0.2; 1600];
        for _ in 0..2 {
            session.audio_tx.send(hop.clone()).expect("hop accepted");
        }

        let interim = tokio::time::timeout(std::time::Duration::from_secs(10), events.recv())
            .await
            .expect("interim within 10s")
            .expect("event channel alive");
        assert!(!interim.is_final);
        assert_eq!(interim.text, "hel");

        // The VAD commit signal asks AssemblyAI to finalize the turn.
        session.commit_tx.send(()).expect("commit accepted");

        let final_event = tokio::time::timeout(std::time::Duration::from_secs(10), events.recv())
            .await
            .expect("final within 10s")
            .expect("event channel alive");
        assert!(final_event.is_final);
        assert_eq!(final_event.text, "hello");
        assert_eq!(final_event.languages, Some(vec!["en".to_string()]));

        let (binary_frames, saw_force_endpoint) =
            tokio::time::timeout(std::time::Duration::from_secs(10), report_rx)
                .await
                .expect("mock finished")
                .expect("report");
        assert!(binary_frames >= 2, "mock must receive binary PCM frames");
        assert!(
            saw_force_endpoint,
            "client must send ForceEndpoint on commit"
        );
        drop(session);
    }

    /// Mock server that counts ForceEndpoint commits: the first one draws a
    /// final Turn, and any duplicate (sent with no new audio in between) is
    /// recorded but must never arrive.
    async fn spawn_mock_assemblyai_commit_counter(
    ) -> (u16, tokio::sync::oneshot::Receiver<(usize, usize)>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let (report_tx, report_rx) = tokio::sync::oneshot::channel();
        tokio::spawn(async move {
            let (tcp, _addr) = listener.accept().await.expect("accept");
            let mut ws = tokio_tungstenite::accept_async(tcp)
                .await
                .expect("ws handshake");
            let mut binary_frames = 0usize;
            let mut commits = 0usize;
            loop {
                match tokio::time::timeout(std::time::Duration::from_millis(800), ws.next()).await {
                    Ok(Some(Ok(Message::Binary(_)))) => {
                        binary_frames += 1;
                    }
                    Ok(Some(Ok(Message::Text(text)))) => {
                        if text.contains("ForceEndpoint") {
                            commits += 1;
                            let msg = serde_json::json!({
                                "type": "Turn",
                                "transcript": "hello",
                                "end_of_turn": true,
                                "turn_order": 1
                            });
                            let _ = ws.send(Message::Text(msg.to_string())).await;
                        }
                    }
                    Ok(Some(Ok(_))) => continue,
                    _ => {
                        let _ = report_tx.send((binary_frames, commits));
                        return;
                    }
                }
            }
        });
        (port, report_rx)
    }

    #[tokio::test]
    async fn duplicate_commit_without_new_audio_is_dropped() {
        let (port, report_rx) = spawn_mock_assemblyai_commit_counter().await;
        let (session, mut events) = spawn_session(SttStreamConfig {
            base_url: format!("http://127.0.0.1:{}", port),
            api_key: "aai-key".to_string(),
            model: "universal-streaming".to_string(),
            protocol: Some("assemblyai".to_string()),
            language: None,
            language_hints: vec![],
            multilingual_mode: false,
            prompt: None,
            keywords: vec![],
            custom: None,
        })
        .expect("assemblyai session spawns");

        // One hop without enough PCM for a full frame is still one audio hop;
        // the commit is now armed.
        session.audio_tx.send(vec![0.2; 160]).expect("hop accepted");
        // Wait a beat so the audio send lands before the commit.
        tokio::time::sleep(std::time::Duration::from_millis(80)).await;
        session.commit_tx.send(()).expect("first commit accepted");

        let final_event = tokio::time::timeout(std::time::Duration::from_secs(10), events.recv())
            .await
            .expect("final within 10s")
            .expect("event channel alive");
        assert!(final_event.is_final);
        assert_eq!(final_event.text, "hello");

        // Two more commits with NO audio in between: both must be dropped by
        // the coalescing guard (a duplicate would finalize an already-final
        // turn / commit an empty OpenAI buffer).
        session.commit_tx.send(()).expect("second commit accepted");
        session.commit_tx.send(()).expect("third commit accepted");

        let (binary_frames, commits) =
            tokio::time::timeout(std::time::Duration::from_secs(10), report_rx)
                .await
                .expect("mock finished")
                .expect("report");
        assert!(binary_frames >= 1, "mock must receive the audio hop");
        assert_eq!(
            commits, 1,
            "exactly ONE ForceEndpoint may be sent for one audio segment (got {})",
            commits
        );
        drop(session);
    }

    #[tokio::test]
    async fn deepgram_url_uses_linear16_and_profiles_local_hosts() {
        // THE regression: the first streaming attempt used the BATCH API's
        // `pcm_s16le`, which the streaming endpoint does not accept.
        let config = SttStreamConfig {
            base_url: "https://api.deepgram.com".to_string(),
            api_key: "k".to_string(),
            model: "nova-3".to_string(),
            protocol: Some("deepgram".to_string()),
            language: Some("multi".to_string()),
            language_hints: vec!["en".to_string(), "hi".to_string()],
            multilingual_mode: false,
            prompt: None,
            keywords: vec![],
            custom: None,
        };
        let url = crate::adapters::build_url(&config).expect("deepgram profile");
        assert!(
            url.starts_with("wss://api.deepgram.com/v1/listen?"),
            "{}",
            url
        );
        assert!(url.contains("encoding=linear16"), "{}", url);
        assert!(url.contains("sample_rate=16000"), "{}", url);
        assert!(url.contains("interim_results=true"), "{}", url);
        assert!(url.contains("language=multi"), "{}", url);
        // Language hints were removed from the product: no language_hint even
        // for language=multi, and the deprecated field is ignored.
        assert!(!url.contains("language_hint"), "{}", url);
        assert!(!url.contains("pcm_s16le"), "{}", url);

        // Single-language mode: the concrete language, still no hints.
        let single = crate::adapters::build_url(&SttStreamConfig {
            base_url: "https://api.deepgram.com".to_string(),
            api_key: "k".to_string(),
            model: "nova-3".to_string(),
            protocol: Some("deepgram".to_string()),
            language: Some("ur".to_string()),
            language_hints: vec!["en".to_string()],
            multilingual_mode: false,
            prompt: None,
            keywords: vec![],
            custom: None,
        })
        .expect("deepgram profile");
        assert!(single.contains("language=ur"), "{}", single);
        assert!(!single.contains("language_hint"), "{}", single);

        // Auto-detect (no language): no language query param at all.
        let auto = crate::adapters::build_url(&SttStreamConfig {
            base_url: "https://api.deepgram.com".to_string(),
            api_key: "k".to_string(),
            model: "nova-3".to_string(),
            protocol: Some("deepgram".to_string()),
            language: None,
            language_hints: vec!["en".to_string()],
            multilingual_mode: true,
            prompt: None,
            keywords: vec![],
            custom: None,
        })
        .expect("deepgram profile");
        assert!(!auto.contains("language="), "{}", auto);
        assert!(!auto.contains("language_hint"), "{}", auto);

        // Local hosts speak the same protocol (mock-server testing).
        let local = crate::adapters::build_url(&SttStreamConfig {
            base_url: "http://127.0.0.1:1234".to_string(),
            api_key: "k".to_string(),
            model: "m".to_string(),
            protocol: Some("deepgram".to_string()),
            language: Some("en".to_string()),
            language_hints: vec![],
            multilingual_mode: false,
            prompt: None,
            keywords: vec![],
            custom: None,
        })
        .expect("local profile");
        assert!(
            local.starts_with("ws://127.0.0.1:1234/v1/listen?"),
            "{}",
            local
        );

        // Custom hosts are allowed for BYOK streaming detection: the selected
        // protocol (deepgram here) defines the path, the base URL the host.
        let custom = crate::adapters::build_url(&SttStreamConfig {
            base_url: "https://stt.example.com".to_string(),
            api_key: "k".to_string(),
            model: "m".to_string(),
            protocol: Some("deepgram".to_string()),
            language: None,
            language_hints: vec![],
            multilingual_mode: false,
            prompt: None,
            keywords: vec![],
            custom: None,
        })
        .expect("custom deepgram profile");
        assert!(
            custom.starts_with("wss://stt.example.com/v1/listen?"),
            "{}",
            custom
        );
    }

    #[test]
    fn parse_results_reads_language_and_word_language_metadata() {
        let msg = serde_json::json!({
            "type": "Results",
            "channel": {
                "alternatives": [{
                    "transcript": "Hello کیا حال ہے",
                    "languages": ["en", "ur"],
                    "words": [
                        {"punctuated_word": "Hello", "language": "en"},
                        {"word": "کیا", "language": "ur"},
                        {"word": "حال"}
                    ]
                }]
            },
            "is_final": true
        });
        let event = parse_results(&msg.to_string()).expect("parsed Results event");
        assert!(event.is_final);
        assert_eq!(event.text, "Hello کیا حال ہے");
        assert_eq!(
            event.languages,
            Some(vec!["en".to_string(), "ur".to_string()])
        );
        let words = event.words.expect("word metadata");
        assert_eq!(words.len(), 3);
        assert_eq!(words[0].language.as_deref(), Some("en"));
        assert_eq!(words[1].language.as_deref(), Some("ur"));
        assert_eq!(words[2].language, None);
    }

    #[test]
    fn parse_results_collects_languages_from_detected_language_and_words() {
        let msg = serde_json::json!({
            "type": "Results",
            "channel": {
                "alternatives": [{
                    "transcript": "hello",
                    "detected_language": "en",
                    "words": [{"word": "hello", "language": "hi"}]
                }]
            },
            "is_final": false
        });
        let event = parse_results(&msg.to_string()).expect("parsed");
        assert_eq!(
            event.languages,
            Some(vec!["en".to_string(), "hi".to_string()])
        );
        assert_eq!(event.words.map(|w| w.len()), Some(1));
    }

    fn local_config(port: u16, protocol: &str) -> SttStreamConfig {
        SttStreamConfig {
            base_url: format!("http://127.0.0.1:{}", port),
            api_key: "KEYVALUE-123".to_string(),
            model: "m".to_string(),
            protocol: Some(protocol.to_string()),
            language: None,
            language_hints: vec![],
            multilingual_mode: false,
            prompt: None,
            keywords: vec![],
            custom: None,
        }
    }

    #[test]
    fn stream_url_policy_applies_to_all_protocols() {
        assert!(validate_stream_url("wss://api.deepgram.com/v1/listen").is_ok());
        assert!(validate_stream_url("ws://127.0.0.1:1234/v1/listen").is_ok());
        assert!(validate_stream_url("ws://localhost:1234/v1/listen").is_ok());
        assert!(validate_stream_url("ws://example.com/v1/listen").is_err());
        assert!(validate_stream_url("ws://192.168.1.5:1234/v1/listen").is_err());
        assert!(validate_stream_url("https://user:pw@example.com").is_err());
    }

    #[test]
    fn spawn_session_rejects_remote_plaintext_for_every_builtin_protocol() {
        for protocol in [
            "deepgram",
            "elevenlabs",
            "openai",
            "assemblyai",
            "gemini",
            "sarvam",
        ] {
            let mut config = local_config(1, protocol);
            config.base_url = "http://example.com".to_string();
            assert!(spawn_session(config).is_err(), "{protocol}");
        }
    }

    #[tokio::test]
    async fn provider_errors_redact_the_api_key() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind");
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let (tcp, _) = listener.accept().await.expect("accept");
            let mut ws = tokio_tungstenite::accept_async(tcp).await.expect("ws");
            let frame = serde_json::json!({
                "type": "error",
                "message": "bad credential KEYVALUE-123"
            });
            let _ = ws.send(Message::Text(frame.to_string())).await;
            tokio::time::sleep(std::time::Duration::from_millis(400)).await;
        });
        let (session, mut events) = spawn_session(local_config(port, "elevenlabs")).expect("spawn");
        let event = tokio::time::timeout(std::time::Duration::from_secs(5), events.recv())
            .await
            .expect("event in time")
            .expect("event");
        assert!(!event.text.contains("KEYVALUE-123"), "{}", event.text);
        assert!(event.text.contains("[redacted]"), "{}", event.text);
        drop(session);
    }

    async fn spawn_mock_ws(frame: Option<serde_json::Value>) -> u16 {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind");
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let (tcp, _) = listener.accept().await.expect("accept");
            let mut ws = tokio_tungstenite::accept_async(tcp).await.expect("ws");
            if let Some(frame) = frame {
                let _ = ws.send(Message::Text(frame.to_string())).await;
            }
            while let Some(Ok(_)) = ws.next().await {}
        });
        port
    }

    #[tokio::test]
    async fn detect_streaming_support_confirms_when_provider_answers() {
        let port = spawn_mock_ws(Some(serde_json::json!({"type": "Metadata"}))).await;
        let support = detect_streaming_support(&local_config(port, "deepgram")).await;
        assert!(support.supported, "{}", support.message);
    }

    #[tokio::test]
    async fn detect_streaming_support_rejects_provider_error_frame() {
        let port = spawn_mock_ws(Some(serde_json::json!({
            "type": "error",
            "message": "rejected KEYVALUE-123"
        })))
        .await;
        let support = detect_streaming_support(&local_config(port, "deepgram")).await;
        assert!(!support.supported, "{}", support.message);
        assert!(support.message.contains("rejected"), "{}", support.message);
        assert!(
            !support.message.contains("KEYVALUE-123"),
            "{}",
            support.message
        );
    }

    #[tokio::test]
    async fn detect_streaming_support_labels_silent_provider_honestly() {
        let port = spawn_mock_ws(None).await;
        let support = detect_streaming_support(&local_config(port, "elevenlabs")).await;
        assert!(support.supported, "{}", support.message);
        assert!(
            support.message.contains("not confirmed"),
            "{}",
            support.message
        );
    }

    #[tokio::test]
    async fn detect_streaming_support_rejects_remote_plaintext_before_connecting() {
        let mut config = local_config(1, "deepgram");
        config.base_url = "http://example.com".to_string();
        let support = detect_streaming_support(&config).await;
        assert!(!support.supported);
        assert!(
            support.message.contains("Plaintext") || support.message.contains("loopback"),
            "{}",
            support.message
        );
    }
}
