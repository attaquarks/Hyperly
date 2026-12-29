//! AI gateway Tauri commands: chat_start/chat_cancel, model lists, provider
//! connection tests and vision probes. All networking/gateway logic lives in
//! `hyperly_core::ai`; this module only reads settings/providers/secrets and
//! bridges the `tauri::ipc::Channel<ChatEvent>`.

use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use hyperly_core::ai::gateway::{run_chat, CancelToken, ChatEvent, ChatRequest};
use hyperly_core::ai::models::{fetch_models, resolve_model_list_spec, ModelListResult};
use hyperly_core::ai::presets;
use hyperly_core::ai::prompt::{PromptComposer, ResponseStyleSettings};
use hyperly_core::db::providers as provider_repo;
use hyperly_core::db::settings;
use hyperly_core::providers::curl::parse_curl;
use hyperly_core::registry::Registry;
use hyperly_core::secrets::{self, read_provider_secret, KeyringSecretStore, SecretState};
use hyperly_core::template::{render_template, ProviderTemplate, TemplateContent};
use hyperly_core::{AppError, ErrorCode, Redactor};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_sql::{DbInstances, DbPool};

use crate::byok::{byok_test_connection, ByokTestResult};
use crate::command_auth::require_command_window;

const DB_URL: &str = "sqlite:hyperly.db";

/// In-flight chat requests, keyed by request id, for `chat_cancel`.
#[derive(Default)]
pub struct ChatCancels {
    next_id: AtomicU64,
    tokens: Mutex<HashMap<String, CancelToken>>,
}

/// Input for draft tests / model listing (the dashboard form before saving).
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProviderTestInput {
    pub provider_id: Option<String>,
    pub template: Option<ProviderTemplate>,
    pub variables: BTreeMap<String, String>,
    pub api_key: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VisionProbeResult {
    pub status: String,
    pub ok: bool,
    pub message: String,
}

const VISION_TEST_IMAGE_BASE64: &str = "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAAsSURBVFhH7c4hAQAADASh61/6F2MGgafVPgkICAgICAgICAgICAgICDwH2gFUDfhqkE3cCgAAAABJRU5ErkJggg==";
const VISION_SYSTEM_PROMPT: &str =
    "You are a vision capability check. Answer with only the color name.";
const VISION_USER_TEXT: &str = "This image is one solid color. Reply with only the color name.";

async fn app_pool(app: &AppHandle) -> Result<SqlitePool, AppError> {
    let instances = app.state::<DbInstances>();
    let guard = instances.0.read().await;
    match guard.get(DB_URL) {
        Some(DbPool::Sqlite(pool)) => Ok(pool.clone()),
        _ => Err(AppError::new(
            ErrorCode::Storage,
            format!("database {DB_URL} is not initialised"),
        )),
    }
}

struct ResolvedProvider {
    registry_id: String,
    template: ProviderTemplate,
    variables: BTreeMap<String, String>,
    api_key: String,
}

fn read_stored_secret(provider_id: &str) -> Result<String, AppError> {
    match secrets::read_provider_secret(&KeyringSecretStore, provider_id)? {
        SecretState::Bound { secret, .. } => Ok(secret),
        _ => Ok(String::new()),
    }
}

/// Read a saved secret only when its origin binding matches the binding
/// computed from the provider's rendered template URL + variables.
fn read_bound_secret(
    provider_id: &str,
    template: Option<&ProviderTemplate>,
    variables: &BTreeMap<String, String>,
) -> Result<String, AppError> {
    let expected = provider_repo::template_origin_binding(template, variables);
    if expected.is_empty() {
        return Ok(String::new());
    }
    let store = KeyringSecretStore;
    match read_provider_secret(&store, provider_id)? {
        SecretState::Bound { secret, origin } if origin == expected => Ok(secret),
        SecretState::Bound { .. } => Err(AppError::new(
            ErrorCode::MissingSecret,
            "Stored API key is bound to a different origin; re-enter the key in settings.",
        )),
        _ => Ok(String::new()),
    }
}

/// Move a legacy `API_KEY` variable into the secret slot when no stored
/// secret exists (built-in providers may keep it in the variable map).
fn with_key(mut resolved: ResolvedProvider) -> ResolvedProvider {
    if resolved.api_key.trim().is_empty() {
        if let Some(key) = resolved.variables.remove("API_KEY") {
            resolved.api_key = key;
        }
    } else {
        resolved.variables.remove("API_KEY");
    }
    resolved
}

fn builtin_template(provider_id: &str) -> Result<ProviderTemplate, AppError> {
    let registry = Registry::builtin();
    let builtin = registry.ai_provider(provider_id).ok_or_else(|| {
        AppError::new(
            ErrorCode::NotFound,
            format!("Unknown AI provider '{provider_id}'"),
        )
    })?;
    let mut template = parse_curl(&builtin.curl)?;
    template.response_content_path = Some(builtin.response_content_path.clone());
    template.streaming = builtin.streaming;
    Ok(template)
}

async fn resolve_saved(app: &AppHandle, provider_id: &str) -> Result<ResolvedProvider, AppError> {
    let pool = app_pool(app).await?;
    if let Some(row) = provider_repo::get_provider_row(&pool, provider_id).await? {
        if row.kind != "ai" {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                format!("Provider '{provider_id}' is not an AI provider"),
            ));
        }
        let template = row.template.ok_or_else(|| {
            AppError::new(
                ErrorCode::InvalidTemplate,
                format!("Provider '{provider_id}' has no request template"),
            )
        })?;
        let api_key = read_bound_secret(provider_id, Some(&template), &row.variables)?;
        return Ok(ResolvedProvider {
            registry_id: provider_id.to_string(),
            template,
            variables: row.variables,
            api_key,
        });
    }
    let template = builtin_template(provider_id)?;
    let mut variables = BTreeMap::new();
    if let Some(serde_json::Value::Object(map)) =
        settings::get_setting(&pool, settings::keys::AI_PROVIDER_VARIABLES).await?
    {
        if let Some(serde_json::Value::Object(vars)) = map.get(provider_id) {
            for (name, value) in vars {
                if let Some(text) = value.as_str() {
                    variables.insert(name.clone(), text.to_string());
                }
            }
        }
    }
    let api_key = read_bound_secret(provider_id, Some(&template), &variables)?;
    Ok(ResolvedProvider {
        registry_id: provider_id.to_string(),
        template,
        variables,
        api_key,
    })
}

fn resolve_draft(input: ProviderTestInput) -> Result<ResolvedProvider, AppError> {
    let provider_id = input.provider_id.unwrap_or_default();
    let template = match input.template {
        Some(template) => template,
        None => builtin_template(&provider_id)?,
    };
    Ok(ResolvedProvider {
        registry_id: provider_id,
        template,
        variables: input.variables,
        api_key: input.api_key.unwrap_or_default(),
    })
}

// ---------------------------------------------------------------------------
// Chat
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn chat_start(
    window: WebviewWindow,
    app: AppHandle,
    request: ChatRequest,
    on_event: tauri::ipc::Channel<ChatEvent>,
) -> Result<String, AppError> {
    require_command_window(&window, "chat_start")?;
    let resolved = with_key(resolve_saved(&app, &request.provider_id).await?);
    let pool = app_pool(&app).await?;
    let snapshot = settings::settings_snapshot(&pool).await?;
    let values = &snapshot.values;

    let base_from_settings = values
        .get(settings::keys::SYSTEM_PROMPT)
        .and_then(|value| value.as_str())
        .unwrap_or("")
        .to_string();
    let base_prompt = if request.base_system_prompt.trim().is_empty() {
        base_from_settings
    } else {
        request.base_system_prompt.clone()
    };

    let response_settings = values
        .get(settings::keys::RESPONSE_SETTINGS)
        .cloned()
        .unwrap_or(serde_json::Value::Null);
    let response_length = response_settings["responseLength"]
        .as_str()
        .unwrap_or("auto")
        .to_string();
    let language = response_settings["language"]
        .as_str()
        .unwrap_or("english")
        .to_string();
    let personal_context = values
        .get(settings::keys::PERSONAL_CONTEXT)
        .and_then(|value| value.as_str())
        .unwrap_or("")
        .to_string();
    let context_enabled = values
        .get(settings::keys::INTERVIEW_CONTEXT_ENABLED)
        .and_then(|value| value.as_bool())
        .unwrap_or(true);

    let composed = if request.raw_system_prompt {
        base_prompt
    } else {
        let composer = PromptComposer::new(
            personal_context,
            context_enabled,
            &ResponseStyleSettings {
                response_length,
                language,
            },
            presets::length_options(),
            presets::language_options(),
            presets::markdown_instructions(),
        );
        composer.build_prompt(&base_prompt, false)
    };

    let content = TemplateContent {
        text: request.user_text.clone(),
        system_prompt: composed,
        history: request.history.clone(),
        images: request.images.clone(),
    };
    let mut variables = resolved.variables.clone();
    for (key, value) in &request.variables {
        variables.insert(key.clone(), value.clone());
    }
    variables.insert("API_KEY".to_string(), resolved.api_key.clone());

    // Validate the template synchronously so missing variables / bad URLs are
    // reported as command errors before any task is spawned.
    hyperly_core::ai::gateway::ensure_required_api_key(&resolved.template, &variables)?;
    let _ = render_template(&resolved.template, &variables, &content)?;

    let streaming = request.streaming.unwrap_or(resolved.template.streaming);
    let redactor = Redactor::new(&[resolved.api_key.clone()]);

    let state = app.state::<ChatCancels>();
    let request_id = format!("chat-{}", state.next_id.fetch_add(1, Ordering::SeqCst) + 1);
    let token = CancelToken::new();
    state
        .tokens
        .lock()
        .map_err(|_| AppError::new(ErrorCode::Internal, "chat registry poisoned"))?
        .insert(request_id.clone(), token.clone());

    let app_handle = app.clone();
    let id_for_task = request_id.clone();
    tauri::async_runtime::spawn(async move {
        let result = run_chat(
            &resolved.template,
            &variables,
            &content,
            &redactor,
            streaming,
            token,
            |delta| {
                let _ = on_event.send(ChatEvent::Delta { text: delta });
            },
        )
        .await;
        match result {
            Ok(text) => {
                let _ = on_event.send(ChatEvent::Done { text });
            }
            Err(error) => {
                let _ = on_event.send(ChatEvent::Error {
                    code: error.code,
                    message: error.message,
                });
            }
        }
        if let Ok(mut map) = app_handle.state::<ChatCancels>().tokens.lock() {
            map.remove(&id_for_task);
        }
    });
    Ok(request_id)
}

#[tauri::command]
pub fn chat_cancel(
    window: WebviewWindow,
    app: AppHandle,
    request_id: String,
) -> Result<bool, AppError> {
    require_command_window(&window, "chat_cancel")?;
    let state = app.state::<ChatCancels>();
    let map = state
        .tokens
        .lock()
        .map_err(|_| AppError::new(ErrorCode::Internal, "chat registry poisoned"))?;
    match map.get(&request_id) {
        Some(token) => {
            token.cancel();
            Ok(true)
        }
        None => Ok(false),
    }
}

// ---------------------------------------------------------------------------
// Model lists
// ---------------------------------------------------------------------------

async fn models_from_resolved(resolved: &ResolvedProvider) -> Result<ModelListResult, AppError> {
    let registry = Registry::builtin();
    let mut variables = resolved.variables.clone();
    variables.insert("API_KEY".to_string(), resolved.api_key.clone());
    let rendered_url = provider_repo::render_template_url(&resolved.template, &variables)?;
    let mut template_for_models = resolved.template.clone();
    template_for_models.url = rendered_url;
    let spec = resolve_model_list_spec(
        &registry,
        &resolved.registry_id,
        &template_for_models,
        &variables,
        &resolved.api_key,
    )?
    .ok_or_else(|| {
        AppError::new(
            ErrorCode::InvalidInput,
            "This provider does not expose a model list",
        )
    })?;
    let redactor = Redactor::new(&[resolved.api_key.clone()]);
    fetch_models(&spec, &redactor).await
}

#[tauri::command]
pub async fn models_list(
    window: WebviewWindow,
    app: AppHandle,
    provider_id: String,
) -> Result<ModelListResult, AppError> {
    require_command_window(&window, "models_list")?;
    let resolved = with_key(resolve_saved(&app, &provider_id).await?);
    models_from_resolved(&resolved).await
}

#[tauri::command]
pub async fn models_list_draft(
    window: WebviewWindow,
    input: ProviderTestInput,
) -> Result<ModelListResult, AppError> {
    require_command_window(&window, "models_list_draft")?;
    let resolved = with_key(resolve_draft(input)?);
    models_from_resolved(&resolved).await
}

// ---------------------------------------------------------------------------
// Connection tests (BYOK-style discovery + model probe)
// ---------------------------------------------------------------------------

async fn test_resolved(resolved: &ResolvedProvider) -> Result<ByokTestResult, AppError> {
    let redactor = Redactor::new(&[resolved.api_key.clone()]);
    // Model discovery is best-effort here: providers with no list endpoint
    // (Perplexity) or a failing models call still get their chat probe.
    let models = match models_from_resolved(resolved).await {
        Ok(result) => result.models,
        Err(_) => Vec::new(),
    };
    // Chat probe through the rendered template (variable URL + provider auth).
    let mut variables = resolved.variables.clone();
    variables.insert("API_KEY".to_string(), resolved.api_key.clone());
    let content = TemplateContent {
        text: "ping".to_string(),
        system_prompt: String::new(),
        history: Vec::new(),
        images: Vec::new(),
    };
    let model = variables.get("MODEL").cloned().unwrap_or_default();
    let token = CancelToken::new();
    match run_chat(
        &resolved.template,
        &variables,
        &content,
        &redactor,
        false,
        token,
        |_delta| {},
    )
    .await
    {
        Ok(_) => Ok(ByokTestResult {
            ok: true,
            models,
            message: if model.is_empty() {
                "Connected. The model is responding.".to_string()
            } else {
                format!("Connected. Model '{model}' is responding.")
            },
        }),
        Err(error) => Ok(ByokTestResult {
            ok: false,
            models,
            message: error.message,
        }),
    }
}

#[tauri::command]
pub async fn provider_test_draft(
    window: WebviewWindow,
    input: ProviderTestInput,
) -> Result<ByokTestResult, AppError> {
    require_command_window(&window, "provider_test_draft")?;
    let resolved = with_key(resolve_draft(input)?);
    test_resolved(&resolved).await
}

#[tauri::command]
pub async fn provider_test_saved(
    window: WebviewWindow,
    app: AppHandle,
    provider_id: String,
) -> Result<ByokTestResult, AppError> {
    require_command_window(&window, "provider_test_saved")?;
    let resolved = with_key(resolve_saved(&app, &provider_id).await?);
    test_resolved(&resolved).await
}

// ---------------------------------------------------------------------------
// Vision probes (fixed red PNG, rawSystemPrompt)
// ---------------------------------------------------------------------------

async fn vision_probe(resolved: &ResolvedProvider) -> Result<VisionProbeResult, AppError> {
    let has_image_slot = resolved
        .template
        .body
        .as_ref()
        .and_then(|body| serde_json::to_string(body).ok())
        .map(|serialized| serialized.contains("{{IMAGE}}"))
        .unwrap_or(false);
    if !has_image_slot {
        return Ok(VisionProbeResult {
            status: "unsupported".into(),
            ok: false,
            message: "This provider's request template has no image input slot, so vision cannot be tested. Enable vision support or add {{IMAGE}} to the template first.".into(),
        });
    }

    let mut variables = resolved.variables.clone();
    variables.insert("API_KEY".to_string(), resolved.api_key.clone());
    let content = TemplateContent {
        text: VISION_USER_TEXT.to_string(),
        system_prompt: VISION_SYSTEM_PROMPT.to_string(),
        history: Vec::new(),
        images: vec![VISION_TEST_IMAGE_BASE64.to_string()],
    };
    let redactor = Redactor::new(&[resolved.api_key.clone()]);
    let reply = match run_chat(
        &resolved.template,
        &variables,
        &content,
        &redactor,
        false,
        CancelToken::new(),
        |_delta| {},
    )
    .await
    {
        Ok(reply) => reply,
        Err(error) => {
            return Ok(VisionProbeResult {
                status: "error".into(),
                ok: false,
                message: format!("Vision check failed: {}", error.message),
            })
        }
    };

    let trimmed = reply.trim();
    let model = variables.get("MODEL").cloned().unwrap_or_default();
    let is_red = trimmed
        .to_ascii_lowercase()
        .split(|c: char| !c.is_ascii_alphabetic())
        .any(|word| word == "red");
    if is_red {
        let who = if model.is_empty() {
            "the model".to_string()
        } else {
            format!("'{model}'")
        };
        return Ok(VisionProbeResult {
            status: "supported".into(),
            ok: true,
            message: format!("Vision supported — {who} read the red test image correctly."),
        });
    }
    if trimmed.is_empty() {
        return Ok(VisionProbeResult {
            status: "unsupported".into(),
            ok: false,
            message: "The model returned no answer to the image test, so vision could not be verified. The model may not accept images.".into(),
        });
    }
    Ok(VisionProbeResult {
        status: "unsupported".into(),
        ok: false,
        message: format!(
            "Vision not verified — the model answered \"{}\" instead of naming the color red.",
            redactor.snippet(trimmed, 120)
        ),
    })
}

#[tauri::command]
pub async fn provider_test_vision_draft(
    window: WebviewWindow,
    input: ProviderTestInput,
) -> Result<VisionProbeResult, AppError> {
    require_command_window(&window, "provider_test_vision_draft")?;
    let resolved = with_key(resolve_draft(input)?);
    vision_probe(&resolved).await
}

#[tauri::command]
pub async fn provider_test_vision_saved(
    window: WebviewWindow,
    app: AppHandle,
    provider_id: String,
) -> Result<VisionProbeResult, AppError> {
    require_command_window(&window, "provider_test_vision_saved")?;
    let resolved = with_key(resolve_saved(&app, &provider_id).await?);
    vision_probe(&resolved).await
}
