//! STT domain (STT01): provider profiles, batch HTTP transcription, streaming
//! config builder and legacy STT import.
//!
//! Tauri-free so every behaviour is unit-tested against local loopback mocks
//! (`cargo test -p hyperly-core`). The Tauri command layer only resolves
//! credentials/providers and delegates here.

pub mod batch;
pub mod legacy;
pub mod stream;

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

pub use batch::{
    builtin_batch_config, execute_batch, parse_stt_curl, SttBatchBody, SttBatchConfig,
    SttBatchProfileInput, SttResponseSpec, MAX_AUDIO_BYTES, MAX_RESPONSE_BYTES,
    REQUEST_TIMEOUT_SECS,
};
pub use legacy::{
    clear_legacy_import_marker, import_legacy_stt, LegacySttImport, LegacySttReport,
    LEGACY_STT_IMPORT_VERSION,
};
pub use stream::{
    build_builtin_stream_config, build_custom_stream_config, validate_stream_url,
    SttCustomStreamConfig, SttStreamDraft, SttStreamSessionConfig,
};

use crate::error::{AppError, ErrorCode};

/// Typed transcription outcome (wire shape matches the existing TS union:
/// `{status:"ok",text}` | `{status:"empty"}` | `{status:"error",message}`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum SttResult {
    Ok { text: String },
    Empty,
    Error { message: String },
}

impl SttResult {
    pub fn ok(text: impl Into<String>) -> Self {
        Self::Ok { text: text.into() }
    }

    pub fn error(message: impl Into<String>) -> Self {
        Self::Error {
            message: message.into(),
        }
    }
}

/// Non-secret keys reserved inside a provider row's `variables_json` to store
/// structured STT profiles (secrets always live in the OS credential store).
pub const STT_BATCH_VAR_KEY: &str = "__stt_batch";
pub const STT_STREAM_VAR_KEY: &str = "__stt_stream";
/// UI-only capability flag persisted alongside an STT provider row.
pub const STT_AUTO_DETECT_VAR_KEY: &str = "__stt_auto_detect_language";

/// One batch transcription request accepted by `stt_transcribe_batch`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SttBatchRequest {
    /// Caller-chosen id used by `stt_cancel_batch`.
    pub request_id: Option<String>,
    /// Built-in (`groq`) or saved STT provider id.
    pub provider_id: Option<String>,
    /// Variables for built-in providers (`model`, `stt_language_mode`,
    /// `stt_language`, `prompt`, `api_key`, ...).
    pub variables: BTreeMap<String, String>,
    /// Optional transient key for drafts (never persisted).
    pub api_key: Option<String>,
    /// Inline custom batch profile (draft form) instead of a saved provider.
    pub custom: Option<SttBatchProfileInput>,
    pub audio_base64: String,
    pub file_name: Option<String>,
    /// Optional full endpoint URL (e.g. a loopback mock in E2E); overrides the
    /// built-in provider endpoint after strict URL validation.
    #[serde(default)]
    pub endpoint_url: Option<String>,
}

/// Outcome of a draft/saved batch connection test (includes latency).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SttBatchOutcome {
    pub result: SttResult,
    pub latency_ms: u64,
}

/// Draft/saved streaming test request.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SttStreamTestRequest {
    pub provider_id: Option<String>,
    pub variables: BTreeMap<String, String>,
    pub api_key: Option<String>,
    pub draft: Option<SttStreamDraft>,
}

pub fn invalid_input(message: impl Into<String>) -> AppError {
    AppError::new(ErrorCode::InvalidInput, message)
}

pub fn missing_secret(message: impl Into<String>) -> AppError {
    AppError::new(ErrorCode::MissingSecret, message)
}

/// Extract a provider profile's API key for storage/credential operations.
pub fn profile_origin(profile: &SttBatchProfileInput) -> Option<String> {
    crate::secrets::origin_from_url(&profile.url)
}

/// Parse a stored STT batch profile from provider-row variables.
pub fn batch_profile_from_variables(
    variables: &BTreeMap<String, String>,
) -> Result<SttBatchProfileInput, AppError> {
    let raw = variables
        .get(STT_BATCH_VAR_KEY)
        .map(String::as_str)
        .filter(|raw| !raw.trim().is_empty())
        .ok_or_else(|| invalid_input("Provider has no saved STT batch profile"))?;
    serde_json::from_str::<SttBatchProfileInput>(raw)
        .map_err(|error| invalid_input(format!("Saved STT batch profile is invalid: {error}")))
}

/// Build the non-secret variables map for an STT provider row. The API key is
/// deliberately stripped before serialisation.
pub fn stt_profile_variables(
    profile: &SttBatchProfileInput,
    stream: Option<&SttStreamDraft>,
) -> BTreeMap<String, String> {
    let mut clean = profile.clone();
    clean.api_key = String::new();
    let mut vars = BTreeMap::new();
    if let Ok(raw) = serde_json::to_string(&clean) {
        vars.insert(STT_BATCH_VAR_KEY.to_string(), raw);
    }
    if let Some(stream) = stream {
        let mut stream_clean = stream.clone();
        stream_clean.api_key = None;
        if let Ok(raw) = serde_json::to_string(&stream_clean) {
            vars.insert(STT_STREAM_VAR_KEY.to_string(), raw);
        }
    }
    vars
}

pub fn stream_draft_from_variables(variables: &BTreeMap<String, String>) -> Option<SttStreamDraft> {
    let raw = variables.get(STT_STREAM_VAR_KEY)?;
    serde_json::from_str::<SttStreamDraft>(raw).ok()
}

/// Validate a built-in batch endpoint override (E2E/test seam).
///
/// SECURITY: a built-in provider resolves its stored keychain secret before
/// calling the endpoint, so this override MUST NOT let a WebView caller send
/// that secret to an arbitrary host. Only plaintext-on-loopback / HTTPS-loopback
/// mocks are allowed: scheme http|https, no userinfo, and the host must be
/// loopback (localhost / 127.0.0.0/8 / ::1). Non-loopback https/http is rejected.
pub fn validate_loopback_endpoint_override(raw: &str) -> Result<url::Url, AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(invalid_input("Endpoint override URL is empty"));
    }
    let url = url::Url::parse(trimmed)
        .map_err(|error| invalid_input(format!("Endpoint override URL is invalid: {error}")))?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err(invalid_input(
            "Endpoint override URL must not include userinfo",
        ));
    }
    match url.scheme() {
        "http" | "https" => {}
        other => {
            return Err(invalid_input(format!(
                "Endpoint override URL scheme '{other}' must be http or https"
            )));
        }
    }
    let host = url
        .host_str()
        .ok_or_else(|| invalid_input("Endpoint override URL has no host"))?;
    if !crate::config::is_loopback_host(host) {
        return Err(invalid_input(
            "Endpoint override is only allowed for loopback hosts (localhost, 127.0.0.1, ::1)",
        ));
    }
    Ok(url)
}

/// Built-in batch endpoint override policy (E2E/test seam).
///
/// SECURITY (R7): a built-in provider normally resolves its stored keychain
/// secret. The override may only be used when the caller supplies a TRANSIENT
/// key (request `apiKey` or variables `api_key`) — a stored credential must
/// never be redirected to another listener, even loopback.
pub fn validate_builtin_endpoint_override(
    raw: Option<&str>,
    has_transient_key: bool,
) -> Result<Option<url::Url>, AppError> {
    let Some(raw) = raw.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(None);
    };
    if !has_transient_key {
        return Err(invalid_input(
            "Endpoint override is not allowed with a stored credential; supply a transient API key",
        ));
    }
    Ok(Some(validate_loopback_endpoint_override(raw)?))
}

#[cfg(test)]
mod endpoint_override_tests {
    use super::validate_loopback_endpoint_override;

    #[test]
    fn endpoint_override_allows_only_loopback_http_or_https() {
        assert!(validate_loopback_endpoint_override(
            "http://127.0.0.1:4567/v1/audio/transcriptions"
        )
        .is_ok());
        assert!(validate_loopback_endpoint_override(
            "https://localhost:8443/v1/audio/transcriptions"
        )
        .is_ok());
        assert!(
            validate_loopback_endpoint_override("http://[::1]:4567/v1/audio/transcriptions")
                .is_ok()
        );

        // Arbitrary https hosts must be rejected (key exfiltration guard).
        assert!(
            validate_loopback_endpoint_override("https://example.com/v1/audio/transcriptions")
                .is_err()
        );
        assert!(validate_loopback_endpoint_override(
            "http://api.example.com/v1/audio/transcriptions"
        )
        .is_err());
        // Userinfo is rejected even on loopback.
        assert!(validate_loopback_endpoint_override(
            "https://user:pass@127.0.0.1/v1/audio/transcriptions"
        )
        .is_err());
        assert!(validate_loopback_endpoint_override(
            "https://user@localhost:8443/v1/audio/transcriptions"
        )
        .is_err());
        // Non-http(s) schemes and malformed URLs are rejected.
        assert!(validate_loopback_endpoint_override("ftp://127.0.0.1/audio").is_err());
        assert!(validate_loopback_endpoint_override("not a url").is_err());
    }

    #[test]
    fn stored_key_override_is_rejected_and_transient_key_loopback_allowed() {
        // Stored-key path: override rejected outright.
        assert!(super::validate_builtin_endpoint_override(
            Some("http://127.0.0.1:4321/v1/audio/transcriptions"),
            false
        )
        .is_err());
        // Transient-key path: loopback mock allowed, non-loopback still rejected.
        let ok = super::validate_builtin_endpoint_override(
            Some("http://127.0.0.1:4321/v1/audio/transcriptions"),
            true,
        )
        .unwrap();
        assert!(ok.is_some());
        assert!(super::validate_builtin_endpoint_override(
            Some("https://example.com/v1/audio/transcriptions"),
            true
        )
        .is_err());
        assert!(super::validate_builtin_endpoint_override(None, false)
            .unwrap()
            .is_none());
    }
}
