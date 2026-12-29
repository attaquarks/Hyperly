//! STT Tauri command adapters (STT01).
//!
//! Thin command layer over `hyperly_core::stt`: resolves provider rows +
//! credential-store secrets, wires cancellation, maps core streaming configs
//! onto the existing `streaming-stt` engine config.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use hyperly_core::db::providers::{self, ProviderRow};
use hyperly_core::secrets::{
    delete_provider_secret, origin_binding, read_provider_secret, write_provider_secret,
    KeyringSecretStore, SecretState, SecretStore,
};
use hyperly_core::stt::batch::saved_provider_batch_config;
use hyperly_core::stt::stream::resolve_stream_config;
use hyperly_core::stt::{
    batch_profile_from_variables, builtin_batch_config, execute_batch, import_legacy_stt,
    profile_origin, stream_draft_from_variables, stt_profile_variables, LegacySttImport,
    LegacySttReport, SttBatchOutcome, SttBatchProfileInput, SttBatchRequest, SttResult,
    SttStreamDraft,
};
use hyperly_core::{AppError, ErrorCode, Registry};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State, WebviewWindow};

use crate::command_auth::require_command_window;
use crate::db::commands::app_pool;
use crate::stt_stream::SttStreamConfig;

static REQUEST_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Default)]
pub struct SttCancelState {
    cancels: Mutex<std::collections::HashMap<String, tokio::sync::watch::Sender<bool>>>,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn secret_store() -> KeyringSecretStore {
    KeyringSecretStore
}

fn next_request_id() -> String {
    let seq = REQUEST_SEQ.fetch_add(1, Ordering::SeqCst);
    format!("stt-{}-{seq}", now_ms())
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SttBatchTestDraft {
    pub profile: SttBatchProfileInput,
    pub audio_base64: String,
    #[serde(default)]
    pub file_name: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamTestOutcome {
    pub supported: bool,
    pub message: String,
}

fn decode_audio(audio_base64: &str) -> Result<Vec<u8>, AppError> {
    let trimmed = audio_base64.trim();
    if trimmed.is_empty() {
        return Err(AppError::new(ErrorCode::InvalidInput, "Audio is empty"));
    }
    base64::engine::general_purpose::STANDARD
        .decode(trimmed.as_bytes())
        .map_err(|_| AppError::new(ErrorCode::InvalidInput, "Audio is not valid base64"))
}

pub(crate) fn stored_secret_from(
    store: &dyn SecretStore,
    provider_id: &str,
    expected_origin: Option<&str>,
) -> Option<String> {
    let expected_origin = expected_origin?;
    match read_provider_secret(store, provider_id).ok()? {
        SecretState::Bound { secret, origin } => {
            if origin == origin_binding(expected_origin) {
                Some(secret)
            } else {
                None
            }
        }
        _ => None,
    }
}

fn stored_secret_for_origin(provider_id: &str, expected_origin: Option<&str>) -> Option<String> {
    stored_secret_from(&secret_store(), provider_id, expected_origin)
}

fn stored_secret(provider_id: &str, profile: Option<&SttBatchProfileInput>) -> Option<String> {
    let expected = profile.and_then(profile_origin);
    stored_secret_for_origin(provider_id, expected.as_deref())
}

fn builtin_batch_origin(provider_id: &str) -> Option<String> {
    let registry = Registry::load().ok()?;
    let provider = registry
        .stt
        .providers
        .iter()
        .find(|provider| provider.id == provider_id)?;
    let profile = hyperly_core::stt::parse_stt_curl(&provider.curl).ok()?;
    profile_origin(&profile)
}

async fn resolve_saved_batch_config(
    app: &AppHandle,
    provider_id: &str,
) -> Result<hyperly_core::stt::SttBatchConfig, AppError> {
    let pool = app_pool(app).await?;
    let row = providers::get_provider_row(&pool, provider_id)
        .await?
        .ok_or_else(|| {
            AppError::new(
                ErrorCode::NotFound,
                format!("STT provider '{provider_id}' not found"),
            )
        })?;
    if row.kind != "stt" {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            format!("Provider '{provider_id}' is not an STT provider"),
        ));
    }
    let profile = batch_profile_from_variables(&row.variables)?;
    let secret = stored_secret(provider_id, Some(&profile));
    saved_provider_batch_config(&profile, secret.as_deref())
}

async fn resolve_batch_request(
    app: &AppHandle,
    request: &SttBatchRequest,
) -> Result<(hyperly_core::stt::SttBatchConfig, Vec<u8>, String), AppError> {
    let audio = decode_audio(&request.audio_base64)?;
    let file_name = request
        .file_name
        .clone()
        .filter(|name| !name.trim().is_empty())
        .unwrap_or_else(|| "audio.wav".to_string());

    if let Some(custom) = request.custom.as_ref() {
        let mut profile = custom.clone();
        if profile.api_key.trim().is_empty() {
            if let Some(key) = request
                .api_key
                .as_deref()
                .filter(|key| !key.trim().is_empty())
            {
                profile.api_key = key.to_string();
            }
        }
        let config = hyperly_core::stt::SttBatchConfig::from_profile(&profile)?;
        return Ok((config, audio, file_name));
    }

    let provider_id = request
        .provider_id
        .clone()
        .filter(|id| !id.trim().is_empty())
        .ok_or_else(|| {
            AppError::new(
                ErrorCode::InvalidInput,
                "providerId or custom profile is required",
            )
        })?;
    let registry = Registry::load().map_err(|error| AppError::new(ErrorCode::Internal, error))?;
    let is_builtin = registry.stt.provider_definition(&provider_id).is_some();

    if is_builtin {
        let mut variables = request.variables.clone();
        let transient_key = request
            .api_key
            .as_deref()
            .map(str::trim)
            .filter(|key| !key.is_empty())
            .map(str::to_string)
            .or_else(|| {
                variables
                    .iter()
                    .find(|(key, value)| {
                        key.eq_ignore_ascii_case("api_key") && !value.trim().is_empty()
                    })
                    .map(|(_, value)| value.trim().to_string())
            });
        if let Some(key) = transient_key.as_deref() {
            variables.insert("api_key".to_string(), key.to_string());
        }
        // R7: validate the override BEFORE any stored-secret lookup; a stored
        // key can never be redirected through endpointUrl.
        let endpoint_override = hyperly_core::stt::validate_builtin_endpoint_override(
            request.endpoint_url.as_deref(),
            transient_key.is_some(),
        )
        .map_err(|error| AppError::new(ErrorCode::InvalidInput, error.message))?;
        if transient_key.is_none()
            && !variables
                .keys()
                .any(|key| key.eq_ignore_ascii_case("api_key"))
        {
            if let Some(secret) = stored_secret_for_origin(
                &provider_id,
                builtin_batch_origin(&provider_id).as_deref(),
            ) {
                variables.insert("api_key".to_string(), secret);
            }
        }
        let key = variables
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case("api_key"))
            .map(|(_, value)| value.clone());
        let mut config = builtin_batch_config(&provider_id, &variables, key.as_deref())?;
        if let Some(url) = endpoint_override {
            config.url = url.to_string();
        }
        return Ok((config, audio, file_name));
    }

    let config = resolve_saved_batch_config(app, &provider_id).await?;
    Ok((config, audio, file_name))
}

async fn run_batch_with_cancel(
    state: &SttCancelState,
    request_id: String,
    config: &hyperly_core::stt::SttBatchConfig,
    audio: &[u8],
    file_name: &str,
) -> Result<SttResult, AppError> {
    let (tx, rx) = tokio::sync::watch::channel(false);
    state
        .cancels
        .lock()
        .map_err(|_| AppError::new(ErrorCode::Internal, "STT cancel registry poisoned"))?
        .insert(request_id.clone(), tx);
    let result = execute_batch(config, audio, file_name, Some(rx)).await;
    if let Ok(mut map) = state.cancels.lock() {
        map.remove(&request_id);
    }
    result
}

#[tauri::command]
pub async fn stt_transcribe_batch(
    window: WebviewWindow,
    app: AppHandle,
    request: SttBatchRequest,
    state: State<'_, SttCancelState>,
) -> Result<SttResult, AppError> {
    require_command_window(&window, "stt_transcribe_batch")?;
    let (config, audio, file_name) = resolve_batch_request(&app, &request).await?;
    let request_id = request
        .request_id
        .clone()
        .filter(|id| !id.trim().is_empty())
        .unwrap_or_else(next_request_id);
    run_batch_with_cancel(&state, request_id, &config, &audio, &file_name).await
}

#[tauri::command]
pub async fn stt_cancel_batch(
    window: WebviewWindow,
    state: State<'_, SttCancelState>,
    request_id: String,
) -> Result<bool, AppError> {
    require_command_window(&window, "stt_cancel_batch")?;
    let map = state
        .cancels
        .lock()
        .map_err(|_| AppError::new(ErrorCode::Internal, "STT cancel registry poisoned"))?;
    if let Some(sender) = map.get(&request_id) {
        let _ = sender.send(true);
        return Ok(true);
    }
    Ok(false)
}

#[tauri::command]
pub async fn stt_test_batch_draft(
    window: WebviewWindow,
    input: SttBatchTestDraft,
) -> Result<SttBatchOutcome, AppError> {
    require_command_window(&window, "stt_test_batch_draft")?;
    let audio = decode_audio(&input.audio_base64)?;
    let config = hyperly_core::stt::SttBatchConfig::from_profile(&input.profile)?;
    let file_name = input
        .file_name
        .filter(|name| !name.trim().is_empty())
        .unwrap_or_else(|| "audio.wav".to_string());
    let started = Instant::now();
    let result = execute_batch(&config, &audio, &file_name, None).await?;
    Ok(SttBatchOutcome {
        result,
        latency_ms: started.elapsed().as_millis() as u64,
    })
}

#[tauri::command]
pub async fn stt_test_batch_saved(
    window: WebviewWindow,
    app: AppHandle,
    provider_id: String,
    audio_base64: String,
    file_name: Option<String>,
) -> Result<SttBatchOutcome, AppError> {
    require_command_window(&window, "stt_test_batch_saved")?;
    let config = resolve_saved_batch_config(&app, &provider_id).await?;
    let audio = decode_audio(&audio_base64)?;
    let file_name = file_name
        .filter(|name| !name.trim().is_empty())
        .unwrap_or_else(|| "audio.wav".to_string());
    let started = Instant::now();
    let result = execute_batch(&config, &audio, &file_name, None).await?;
    Ok(SttBatchOutcome {
        result,
        latency_ms: started.elapsed().as_millis() as u64,
    })
}

fn map_stream_config(config: hyperly_core::stt::SttStreamSessionConfig) -> SttStreamConfig {
    let custom = config
        .custom
        .map(|custom| streaming_stt::CustomStreamConfig {
            url: String::new(),
            auth_type: custom.auth_type,
            auth_header: custom.auth_header,
            auth_prefix: custom.auth_prefix,
            query_params: custom.query_params,
            extra_headers: custom.extra_headers,
            audio_encoding: custom.audio_encoding,
            sample_rate: custom.sample_rate,
            frame_type: custom.frame_type,
            audio_template: custom.audio_template,
            init_message: custom.init_message,
            init_after_marker: custom.init_after_marker,
            start_message: custom.start_message,
            commit_message: custom.commit_message,
            wait_for_ready: custom.wait_for_ready,
            ready_marker: custom.ready_marker,
            partial_accumulate: custom.partial_accumulate,
            partial_event_field: custom.partial_event_field,
            partial_event_value: custom.partial_event_value,
            partial_text_path: custom.partial_text_path,
            final_event_field: custom.final_event_field,
            final_event_value: custom.final_event_value,
            final_text_path: custom.final_text_path,
            error_text_path: custom.error_text_path,
        });
    SttStreamConfig {
        base_url: config.base_url,
        api_key: config.api_key,
        model: config.model,
        protocol: config.protocol,
        language: config.language,
        language_hints: vec![],
        multilingual_mode: false,
        prompt: config.prompt,
        keywords: config.keywords,
        custom,
    }
}

/// Streaming (`wss://`/`ws://`) and batch (`https://`/`http://`) endpoints of
/// one saved custom provider commonly share a host with different schemes.
fn origins_related(a: &str, b: &str) -> bool {
    fn normalize(origin: &str) -> String {
        let lower = origin.trim().trim_end_matches('/').to_ascii_lowercase();
        if let Some(rest) = lower.strip_prefix("wss://") {
            format!("https://{rest}")
        } else if let Some(rest) = lower.strip_prefix("ws://") {
            format!("http://{rest}")
        } else {
            lower
        }
    }
    normalize(a) == normalize(b)
}

/// Convert a saved built-in streaming draft (stored by `stt_provider_save`)
/// into the registry builder's top-level variables. Built-in endpoints are
/// HTTPS registry URLs that the streaming engine upgrades to wss; they must
/// never go through the ws/wss-only custom draft validator.
fn builtin_stream_variables(
    variables: &BTreeMap<String, String>,
    draft: Option<&SttStreamDraft>,
) -> BTreeMap<String, String> {
    let mut out = variables.clone();
    let Some(draft) = draft else {
        return out;
    };
    if !draft.model.trim().is_empty() {
        out.insert("model".to_string(), draft.model.trim().to_string());
    }
    let protocol = draft.protocol.as_deref();
    match draft
        .language
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        Some("multi") if protocol == Some("deepgram") => {
            out.insert("stt_language_mode".to_string(), "auto".to_string());
        }
        Some(language) => {
            out.insert("stt_language_mode".to_string(), "single".to_string());
            out.insert("stt_language".to_string(), language.to_string());
        }
        None if protocol == Some("deepgram") => {
            out.insert("stt_language_mode".to_string(), "auto".to_string());
        }
        None => {}
    }
    if let Some(prompt) = draft
        .prompt
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        out.insert("prompt".to_string(), prompt.to_string());
    }
    out
}

pub(crate) async fn resolve_saved_stream_config(
    app: &AppHandle,
    provider_id: &str,
) -> Result<hyperly_core::stt::SttStreamSessionConfig, AppError> {
    let pool = app_pool(app).await?;
    let row = providers::get_provider_row(&pool, provider_id)
        .await?
        .ok_or_else(|| {
            AppError::new(
                ErrorCode::NotFound,
                format!("STT provider '{provider_id}' not found"),
            )
        })?;
    let draft = stream_draft_from_variables(&row.variables);
    let is_builtin = hyperly_core::Registry::load()
        .map(|registry| registry.stt.provider_definition(provider_id).is_some())
        .unwrap_or(false);
    let expected_origin = draft
        .as_ref()
        .and_then(|draft| hyperly_core::stt::stream::stream_endpoint_origin(&draft.base_url))
        .or_else(|| hyperly_core::stt::stream::builtin_stream_origin(provider_id));
    let mut secret = stored_secret_for_origin(provider_id, expected_origin.as_deref());
    if secret.is_none() {
        // A provider saved with both batch + streaming has one keychain secret
        // bound to its batch origin. Allow it for the streaming endpoint only
        // when both origins are the same host/protocol family (https<->wss,
        // http<->ws), never for an unrelated host.
        if let (Some(expected), Ok(profile)) = (
            expected_origin.as_deref(),
            batch_profile_from_variables(&row.variables),
        ) {
            if let Some(profile_origin) = profile_origin(&profile) {
                if origins_related(expected, &profile_origin) {
                    secret = stored_secret_for_origin(provider_id, Some(&profile_origin));
                }
            }
        }
    }
    if is_builtin {
        // Built-in streaming rows resolve through the registry builder (HTTPS
        // registry endpoints are upgraded to wss by the engine), never through
        // the custom/ws-only draft validator.
        let variables = builtin_stream_variables(&row.variables, draft.as_ref());
        return resolve_stream_config(Some(provider_id), &variables, secret.as_deref(), None);
    }
    if draft.is_some() || row.is_custom {
        let mut variables = row.variables.clone();
        if let Some(key) = secret.as_deref() {
            variables.insert("api_key".to_string(), key.to_string());
        }
        resolve_stream_config(
            Some(provider_id),
            &variables,
            secret.as_deref(),
            draft.as_ref(),
        )
    } else {
        resolve_stream_config(Some(provider_id), &row.variables, secret.as_deref(), None)
    }
}

#[tauri::command]
pub async fn stt_test_stream_draft(
    window: WebviewWindow,
    draft: SttStreamDraft,
) -> Result<StreamTestOutcome, AppError> {
    require_command_window(&window, "stt_test_stream_draft")?;
    let config = hyperly_core::stt::stream::build_custom_stream_config(&draft)?;
    let mapped = map_stream_config(config);
    let support = streaming_stt::detect_streaming_support(&mapped).await;
    Ok(StreamTestOutcome {
        supported: support.supported,
        message: support.message,
    })
}

#[tauri::command]
pub async fn stt_test_stream_saved(
    window: WebviewWindow,
    app: AppHandle,
    provider_id: String,
) -> Result<StreamTestOutcome, AppError> {
    require_command_window(&window, "stt_test_stream_saved")?;
    let config = resolve_saved_stream_config(&app, &provider_id).await?;
    let mapped = map_stream_config(config);
    let support = streaming_stt::detect_streaming_support(&mapped).await;
    Ok(StreamTestOutcome {
        supported: support.supported,
        message: support.message,
    })
}

/// Clear the one-shot STT legacy import marker (E2E cleanup support).
#[tauri::command]
pub async fn stt_clear_legacy_import_marker(
    window: WebviewWindow,
    app: AppHandle,
) -> Result<(), AppError> {
    require_command_window(&window, "stt_clear_legacy_import_marker")?;
    let pool = app_pool(&app).await?;
    hyperly_core::stt::clear_legacy_import_marker(&pool).await
}

#[tauri::command]
pub async fn stt_import_legacy(
    window: WebviewWindow,
    app: AppHandle,
    payload: LegacySttImport,
) -> Result<LegacySttReport, AppError> {
    require_command_window(&window, "stt_import_legacy")?;
    let pool = app_pool(&app).await?;
    let report = import_legacy_stt(&pool, &secret_store(), &payload).await?;
    if !report.already_imported {
        let _ = app.emit("settings-changed", serde_json::json!({ "key": "*" }));
    }
    Ok(report)
}

/// Resolve a streaming session config for the legacy `configure_stt_streaming`
/// command from provider id/variables/draft.
pub(crate) fn build_stream_config_for_command_with(
    store: &dyn SecretStore,
    provider_id: Option<&str>,
    variables: &BTreeMap<String, String>,
    api_key_override: Option<&str>,
    draft: Option<&SttStreamDraft>,
) -> Result<SttStreamConfig, AppError> {
    let mut vars = variables.clone();
    let mut key = api_key_override
        .map(str::trim)
        .filter(|key| !key.is_empty())
        .map(str::to_string);
    if key.is_none() {
        if let Some(provider_id) = provider_id {
            let expected_origin = draft
                .and_then(|draft| {
                    if draft.base_url.trim().is_empty() {
                        None
                    } else {
                        hyperly_core::stt::stream::stream_endpoint_origin(&draft.base_url)
                    }
                })
                .or_else(|| hyperly_core::stt::stream::builtin_stream_origin(provider_id));
            key = stored_secret_from(store, provider_id, expected_origin.as_deref());
        }
    }
    if let Some(key) = key.as_deref() {
        vars.insert("api_key".to_string(), key.to_string());
    }
    let config = resolve_stream_config(provider_id, &vars, None, draft)?;
    Ok(map_stream_config(config))
}

pub fn build_stream_config_for_command(
    provider_id: Option<&str>,
    variables: &BTreeMap<String, String>,
    api_key_override: Option<&str>,
    draft: Option<&SttStreamDraft>,
) -> Result<SttStreamConfig, AppError> {
    build_stream_config_for_command_with(
        &secret_store(),
        provider_id,
        variables,
        api_key_override,
        draft,
    )
}

/// Resolve a streaming session for `configure_stt_streaming` from a saved
/// provider row (STT02): the key and profile/stored draft stay in Rust. If no
/// saved row exists yet (fresh/fallback draft), use the registry/draft builder.
pub(crate) async fn resolve_stream_config_for_command(
    app: &AppHandle,
    provider_id: &str,
    variables: &BTreeMap<String, String>,
    draft: Option<&SttStreamDraft>,
) -> Result<SttStreamConfig, AppError> {
    let pool = app_pool(app).await?;
    if let Some(row) = providers::get_provider_row(&pool, provider_id).await? {
        if row.kind != "stt" {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                format!("Provider '{provider_id}' is not an STT provider"),
            ));
        }
        let config = resolve_saved_stream_config(app, provider_id).await?;
        return Ok(map_stream_config(config));
    }
    build_stream_config_for_command(Some(provider_id), variables, None, draft)
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SttProviderSaveInput {
    pub id: String,
    pub name: String,
    pub profile: SttBatchProfileInput,
    #[serde(default)]
    pub stream: Option<SttStreamDraft>,
    /// UI-only capability metadata persisted alongside the non-secret profile.
    #[serde(default)]
    pub auto_detect_language: Option<bool>,
}

/// Save a custom/BYOK STT provider profile (non-secret profile snapshot in the
/// provider row; API key origin-bound in the OS credential store).
pub(crate) fn apply_stt_provider_secret(
    store: &dyn SecretStore,
    id: &str,
    origin: Option<&str>,
    key: Option<&str>,
    existing_needs_reentry: bool,
) -> Result<bool, AppError> {
    use hyperly_core::secrets::decide_secret_save;
    use hyperly_core::secrets::SecretSaveDecision;
    let new_binding = origin.map(origin_binding).unwrap_or_default();
    let existing_state = read_provider_secret(store, id)?;
    let existing_corrupt = matches!(existing_state, SecretState::Corrupt);
    let existing_origin = match &existing_state {
        SecretState::Bound { origin, .. } => Some(origin.clone()),
        _ => None,
    };
    let mut decision = decide_secret_save(existing_origin.as_deref(), &new_binding, key.is_some());
    if existing_corrupt && key.is_none() {
        decision = SecretSaveDecision::DeleteAndRequireReentry;
    }
    match decision {
        SecretSaveDecision::WriteNewKey => {
            let Some(origin) = origin else {
                return Err(AppError::new(
                    ErrorCode::InvalidInput,
                    "STT endpoint URL is required to bind the API key",
                ));
            };
            write_provider_secret(store, id, key.unwrap_or_default(), &origin_binding(origin))?;
        }
        SecretSaveDecision::KeepExisting => {}
        SecretSaveDecision::DeleteAndRequireReentry => {
            let _ = delete_provider_secret(store, id);
        }
    }
    let valid_secret = matches!(
        read_provider_secret(store, id)?,
        SecretState::Bound { origin, .. } if origin == new_binding
    );
    let invalidated = matches!(decision, SecretSaveDecision::DeleteAndRequireReentry);
    Ok(if valid_secret {
        false
    } else {
        existing_needs_reentry || invalidated
    })
}

#[tauri::command]
pub async fn stt_provider_save(
    window: WebviewWindow,
    app: AppHandle,
    input: SttProviderSaveInput,
) -> Result<(), AppError> {
    require_command_window(&window, "stt_provider_save")?;
    let id = input.id.trim().to_string();
    if id.is_empty() || input.name.trim().is_empty() {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "STT provider id and name are required",
        ));
    }
    let pool = app_pool(&app).await?;
    let existing = providers::get_provider_row(&pool, &id).await?;
    let registry = hyperly_core::Registry::load().ok();
    let is_builtin = registry
        .as_ref()
        .map(|registry| registry.stt.provider_definition(&id).is_some())
        .unwrap_or(false);
    let builtin_stream_url = registry.as_ref().and_then(|registry| {
        registry
            .stt
            .providers
            .iter()
            .find(|provider| provider.id == id)
            .and_then(|provider| provider.streaming_base_url.clone())
    });
    let mut profile = input.profile;
    let mut stream = input.stream;
    let key = if !profile.api_key.trim().is_empty() {
        Some(profile.api_key.trim().to_string())
    } else {
        stream
            .as_ref()
            .and_then(|draft| draft.api_key.as_deref())
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
    };
    if !profile.url.trim().is_empty() {
        let _ = hyperly_core::stt::SttBatchConfig::from_profile(&profile)?;
    }
    if let Some(draft) = stream.as_ref() {
        let url = draft.base_url.trim();
        if is_builtin {
            // Built-in streaming endpoints are HTTPS registry URLs (the engine
            // upgrades them); the WebView must not redirect a stored key.
            if builtin_stream_url.as_deref() != Some(url) {
                return Err(AppError::new(
                    ErrorCode::InvalidInput,
                    "Built-in STT streaming URL must match the registry endpoint",
                ));
            }
        } else if !url.is_empty() {
            hyperly_core::stt::stream::validate_stream_url(url)?;
        }
    }
    let origin = profile_origin(&profile).or_else(|| {
        stream
            .as_ref()
            .and_then(|draft| hyperly_core::stt::stream::stream_endpoint_origin(&draft.base_url))
    });
    let needs_reentry = apply_stt_provider_secret(
        &secret_store(),
        &id,
        origin.as_deref(),
        key.as_deref(),
        existing
            .as_ref()
            .map(|row| row.needs_reentry)
            .unwrap_or(false),
    )?;

    profile.api_key.clear();
    if let Some(draft) = stream.as_mut() {
        draft.api_key = None;
    }
    let mut variables = stt_profile_variables(&profile, stream.as_ref());
    if let Some(auto_detect) = input.auto_detect_language {
        variables.insert(
            hyperly_core::stt::STT_AUTO_DETECT_VAR_KEY.to_string(),
            auto_detect.to_string(),
        );
    }
    let now = now_ms();
    let row = ProviderRow {
        id: id.clone(),
        kind: "stt".to_string(),
        name: input.name.trim().to_string(),
        is_custom: !is_builtin,
        template: None,
        variables,
        supports_images: None,
        streaming: stream.is_some(),
        needs_reentry,
        created_at: existing.as_ref().map(|r| r.created_at).unwrap_or(now),
        updated_at: now,
    };
    providers::upsert_provider_row(&pool, &row, true).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use hyperly_core::secrets::{MemorySecretStore, SecretState};
    fn draft(base_url: &str) -> SttStreamDraft {
        SttStreamDraft {
            protocol: Some("custom".to_string()),
            base_url: base_url.to_string(),
            model: "m".to_string(),
            ..Default::default()
        }
    }

    #[test]
    fn cross_origin_draft_gets_no_stored_key_and_same_origin_gets_it() {
        let store = MemorySecretStore::new();
        write_provider_secret(
            &store,
            "p1",
            "STOREDKEY",
            &origin_binding("wss://api.example.com"),
        )
        .unwrap();
        let cross = build_stream_config_for_command_with(
            &store,
            Some("p1"),
            &BTreeMap::new(),
            None,
            Some(&draft("wss://evil.example.com/ws")),
        );
        let cross_config = cross.expect("cross-origin custom draft still resolves without a key");
        assert!(
            cross_config.api_key.is_empty(),
            "cross-origin draft must not receive the stored key, got {:?}",
            cross_config.api_key
        );
        assert_ne!(cross_config.api_key, "STOREDKEY");

        let same = build_stream_config_for_command_with(
            &store,
            Some("p1"),
            &BTreeMap::new(),
            None,
            Some(&draft("wss://api.example.com/ws")),
        )
        .unwrap();
        assert_eq!(same.api_key, "STOREDKEY");
    }

    #[test]
    fn builtin_saved_stream_draft_maps_to_registry_https_config() {
        let draft = SttStreamDraft {
            protocol: Some("sarvam".to_string()),
            base_url: "https://api.sarvam.ai".to_string(),
            model: "saaras:v4".to_string(),
            language: Some("ur".to_string()),
            prompt: Some("hinglish".to_string()),
            ..Default::default()
        };
        let vars = builtin_stream_variables(&BTreeMap::new(), Some(&draft));
        assert_eq!(vars.get("model").map(String::as_str), Some("saaras:v4"));
        assert_eq!(
            vars.get("stt_language_mode").map(String::as_str),
            Some("single")
        );
        assert_eq!(vars.get("stt_language").map(String::as_str), Some("ur"));
        assert_eq!(vars.get("prompt").map(String::as_str), Some("hinglish"));
        let config = resolve_stream_config(Some("sarvam-stt"), &vars, Some("KEY"), None)
            .expect("registry HTTPS stream config resolves without ws-only validation");
        assert_eq!(config.base_url, "https://api.sarvam.ai");
        assert_eq!(config.api_key, "KEY");
        assert_eq!(config.model, "saaras:v4");
        assert_eq!(config.language.as_deref(), Some("ur"));

        let deepgram_auto = SttStreamDraft {
            protocol: Some("deepgram".to_string()),
            base_url: "https://api.deepgram.com".to_string(),
            model: "nova-3".to_string(),
            language: Some("multi".to_string()),
            ..Default::default()
        };
        let auto = builtin_stream_variables(&BTreeMap::new(), Some(&deepgram_auto));
        assert_eq!(
            auto.get("stt_language_mode").map(String::as_str),
            Some("auto")
        );
        let auto_config = resolve_stream_config(Some("deepgram-stt"), &auto, Some("KEY"), None)
            .expect("deepgram auto config");
        assert_eq!(auto_config.language.as_deref(), Some("multi"));
    }

    #[test]
    fn origin_change_deletes_secret_and_sets_needs_reentry_and_new_key_clears_it() {
        let store = MemorySecretStore::new();
        let needs = apply_stt_provider_secret(
            &store,
            "p1",
            Some("https://a.example.com/stt"),
            Some("KEY1"),
            false,
        )
        .unwrap();
        assert!(!needs);
        assert!(matches!(
            read_provider_secret(&store, "p1").unwrap(),
            SecretState::Bound { .. }
        ));

        // Origin change without a new key: delete + needs_reentry.
        let needs =
            apply_stt_provider_secret(&store, "p1", Some("https://b.example.com/stt"), None, false)
                .unwrap();
        assert!(needs);
        assert!(matches!(
            read_provider_secret(&store, "p1").unwrap(),
            SecretState::Missing
        ));

        // Supplying a valid key rebinds and clears needs_reentry.
        let needs = apply_stt_provider_secret(
            &store,
            "p1",
            Some("https://b.example.com/stt"),
            Some("KEY2"),
            true,
        )
        .unwrap();
        assert!(!needs);
        match read_provider_secret(&store, "p1").unwrap() {
            SecretState::Bound { secret, .. } => assert_eq!(secret, "KEY2"),
            other => panic!("expected bound secret, got {other:?}"),
        }
    }
}
