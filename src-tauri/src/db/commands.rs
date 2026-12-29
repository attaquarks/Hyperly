//! Thin Tauri command adapters over `hyperly_core::db`.
//!
//! Every command borrows the pool tauri-plugin-sql already opened for
//! `sqlite:hyperly.db` (never a second connection), then delegates to the
//! Tauri-free repositories in `hyperly-core`.

use hyperly_core::db::providers::{self, ProviderDetail, ProviderSaveInput, ProviderSummary};
use hyperly_core::db::settings::{
    self, LegacyImportReport as SettingsLegacyImportReport, LegacyStateImport, SettingsSnapshot,
};
use hyperly_core::providers::legacy::{self, LegacyAiImport, LegacyAiReport};
use hyperly_core::secrets::{Clipboard, KeyringSecretStore};

use hyperly_core::db::{
    self, AddDeadLetterInput, AddTranscriptEventInput, Conversation, DeadLetterAudio,
    LegacyImportReport, PruneOrphansResult, StartupRetentionResult, SystemPrompt,
    SystemPromptInput, TranscriptEvent, UpdateSystemPromptInput,
};
use hyperly_core::{AppError, ErrorCode};
use sqlx::SqlitePool;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tauri_plugin_sql::{DbInstances, DbPool};

const DB_URL: &str = "sqlite:hyperly.db";

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Borrow the preloaded `sqlite:hyperly.db` pool from the SQL plugin.
pub(crate) async fn app_pool(app: &AppHandle) -> Result<SqlitePool, AppError> {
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

/// Best-effort startup retention (SEC02): prune expired orphan transcript
/// events/dead-letter audio (90-day rule) and enforce the newest-MAX_DEAD_LETTERS
/// dead-letter cap. Never panics when the SQL plugin pool is unavailable.
pub async fn run_startup_retention(app: &AppHandle) -> Option<StartupRetentionResult> {
    let instances = app.try_state::<DbInstances>()?;
    let pool = {
        let guard = instances.0.read().await;
        match guard.get(DB_URL) {
            Some(DbPool::Sqlite(pool)) => pool.clone(),
            _ => return None,
        }
    };
    match db::transcripts::run_startup_retention(&pool, now_ms()).await {
        Ok(result) => {
            if result.events_pruned > 0
                || result.orphan_dead_letters_pruned > 0
                || result.overflow_dead_letters_pruned > 0
            {
                eprintln!(
                    "[retention] pruned {} expired orphan event(s), {} expired orphan dead-letter row(s), {} overflow dead-letter row(s)",
                    result.events_pruned,
                    result.orphan_dead_letters_pruned,
                    result.overflow_dead_letters_pruned
                );
            }
            Some(result)
        }
        Err(error) => {
            eprintln!("[retention] startup retention skipped: {}", error.message);
            None
        }
    }
}

/// Spawn the startup retention pass without blocking app setup.
pub fn spawn_startup_retention(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let _ = run_startup_retention(&app).await;
    });
}

// ---------------------------------------------------------------------------
// System prompts
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn system_prompts_list(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<Vec<SystemPrompt>, AppError> {
    crate::command_auth::require_command_window(&window, "system_prompts_list")?;
    let pool = app_pool(&app).await?;
    db::system_prompts::list_system_prompts(&pool).await
}

#[tauri::command]
pub async fn system_prompts_get(
    app: AppHandle,
    window: WebviewWindow,
    id: i64,
) -> Result<Option<SystemPrompt>, AppError> {
    crate::command_auth::require_command_window(&window, "system_prompts_get")?;
    let pool = app_pool(&app).await?;
    db::system_prompts::get_system_prompt(&pool, id).await
}

#[tauri::command]
pub async fn system_prompts_create(
    app: AppHandle,
    window: WebviewWindow,
    input: SystemPromptInput,
) -> Result<SystemPrompt, AppError> {
    crate::command_auth::require_command_window(&window, "system_prompts_create")?;
    let pool = app_pool(&app).await?;
    db::system_prompts::create_system_prompt(&pool, input).await
}

#[tauri::command]
pub async fn system_prompts_update(
    app: AppHandle,
    window: WebviewWindow,
    id: i64,
    input: UpdateSystemPromptInput,
) -> Result<SystemPrompt, AppError> {
    crate::command_auth::require_command_window(&window, "system_prompts_update")?;
    let pool = app_pool(&app).await?;
    db::system_prompts::update_system_prompt(&pool, id, input).await
}

#[tauri::command]
pub async fn system_prompts_delete(
    app: AppHandle,
    window: WebviewWindow,
    id: i64,
) -> Result<(), AppError> {
    crate::command_auth::require_command_window(&window, "system_prompts_delete")?;
    let pool = app_pool(&app).await?;
    db::system_prompts::delete_system_prompt(&pool, id).await
}

// ---------------------------------------------------------------------------
// Conversations + messages
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn conversations_list(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<Vec<Conversation>, AppError> {
    crate::command_auth::require_command_window(&window, "conversations_list")?;
    let pool = app_pool(&app).await?;
    db::conversations::list_conversations(&pool).await
}

#[tauri::command]
pub async fn conversations_get(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
) -> Result<Option<Conversation>, AppError> {
    crate::command_auth::require_command_window(&window, "conversations_get")?;
    let pool = app_pool(&app).await?;
    db::conversations::get_conversation(&pool, &id).await
}

#[tauri::command]
pub async fn conversations_create(
    app: AppHandle,
    window: WebviewWindow,
    conversation: Conversation,
) -> Result<Conversation, AppError> {
    crate::command_auth::require_command_window(&window, "conversations_create")?;
    let pool = app_pool(&app).await?;
    db::conversations::create_conversation(&pool, conversation, now_ms()).await
}

#[tauri::command]
pub async fn conversations_update(
    app: AppHandle,
    window: WebviewWindow,
    conversation: Conversation,
) -> Result<Conversation, AppError> {
    crate::command_auth::require_command_window(&window, "conversations_update")?;
    let pool = app_pool(&app).await?;
    db::conversations::update_conversation(&pool, conversation, now_ms()).await
}

#[tauri::command]
pub async fn conversations_save(
    app: AppHandle,
    window: WebviewWindow,
    conversation: Conversation,
) -> Result<Conversation, AppError> {
    crate::command_auth::require_command_window(&window, "conversations_save")?;
    let pool = app_pool(&app).await?;
    db::conversations::save_conversation(&pool, conversation, now_ms()).await
}

#[tauri::command]
pub async fn conversations_delete(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
) -> Result<bool, AppError> {
    crate::command_auth::require_command_window(&window, "conversations_delete")?;
    let pool = app_pool(&app).await?;
    db::conversations::delete_conversation(&pool, &id).await
}

#[tauri::command]
pub async fn conversations_delete_all(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<(), AppError> {
    crate::command_auth::require_command_window(&window, "conversations_delete_all")?;
    let pool = app_pool(&app).await?;
    db::conversations::delete_all_conversations(&pool).await
}

/// One-time import of legacy `chat_history` conversations from the WebView.
/// Idempotent: ids already present are skipped, never overwritten.
#[tauri::command]
pub async fn conversations_import_legacy(
    app: AppHandle,
    window: WebviewWindow,
    conversations: Vec<Conversation>,
) -> Result<LegacyImportReport, AppError> {
    crate::command_auth::require_command_window(&window, "conversations_import_legacy")?;
    let pool = app_pool(&app).await?;
    db::conversations::import_legacy_conversations(&pool, conversations, now_ms()).await
}

// ---------------------------------------------------------------------------
// Transcript events + dead-letter audio
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn transcript_add_event(
    app: AppHandle,
    window: WebviewWindow,
    input: AddTranscriptEventInput,
) -> Result<TranscriptEvent, AppError> {
    crate::command_auth::require_command_window(&window, "transcript_add_event")?;
    let pool = app_pool(&app).await?;
    db::transcripts::add_transcript_event(&pool, input, now_ms()).await
}

#[tauri::command]
pub async fn transcript_list_events(
    app: AppHandle,
    window: WebviewWindow,
    conversation_id: String,
    limit: Option<i64>,
) -> Result<Vec<TranscriptEvent>, AppError> {
    crate::command_auth::require_command_window(&window, "transcript_list_events")?;
    let pool = app_pool(&app).await?;
    db::transcripts::list_transcript_events(&pool, &conversation_id, limit.unwrap_or(500)).await
}

#[tauri::command]
pub async fn transcript_list_recent_orphans(
    app: AppHandle,
    window: WebviewWindow,
    limit: Option<i64>,
) -> Result<Vec<TranscriptEvent>, AppError> {
    crate::command_auth::require_command_window(&window, "transcript_list_recent_orphans")?;
    let pool = app_pool(&app).await?;
    db::transcripts::list_recent_orphan_events(&pool, limit.unwrap_or(200)).await
}

#[tauri::command]
pub async fn transcript_add_dead_letter(
    app: AppHandle,
    window: WebviewWindow,
    input: AddDeadLetterInput,
) -> Result<DeadLetterAudio, AppError> {
    crate::command_auth::require_command_window(&window, "transcript_add_dead_letter")?;
    let pool = app_pool(&app).await?;
    db::transcripts::add_dead_letter(&pool, input, now_ms(), db::transcripts::MAX_DEAD_LETTERS)
        .await
}

#[tauri::command]
pub async fn transcript_list_dead_letters(
    app: AppHandle,
    window: WebviewWindow,
    limit: Option<i64>,
) -> Result<Vec<DeadLetterAudio>, AppError> {
    crate::command_auth::require_command_window(&window, "transcript_list_dead_letters")?;
    let pool = app_pool(&app).await?;
    db::transcripts::list_dead_letters(&pool, limit.unwrap_or(50)).await
}

#[tauri::command]
pub async fn transcript_prune_orphans(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<PruneOrphansResult, AppError> {
    crate::command_auth::require_command_window(&window, "transcript_prune_orphans")?;
    let pool = app_pool(&app).await?;
    db::transcripts::prune_orphans(&pool, now_ms(), db::transcripts::ORPHAN_RETENTION_MS).await
}

#[tauri::command]
pub async fn transcript_count_events(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<i64, AppError> {
    crate::command_auth::require_command_window(&window, "transcript_count_events")?;
    let pool = app_pool(&app).await?;
    db::transcripts::count_transcript_events(&pool).await
}

// ---------------------------------------------------------------------------
// Settings store (F06)
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn settings_get_all(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<SettingsSnapshot, AppError> {
    crate::command_auth::require_command_window(&window, "settings_get_all")?;
    let pool = app_pool(&app).await?;
    settings::settings_snapshot(&pool).await
}

/// Validate and store one setting. Emits `settings-changed` `{ key }` so other
/// windows refetch; the `mic_consent` key also updates the in-process gate.
#[tauri::command]
pub async fn settings_set(
    app: AppHandle,
    window: WebviewWindow,
    key: String,
    value: serde_json::Value,
) -> Result<SettingsSnapshot, AppError> {
    crate::command_auth::require_command_window(&window, "settings_set")?;
    let pool = app_pool(&app).await?;
    settings::set_setting(&pool, &key, &value).await?;
    if key == settings::keys::MIC_CONSENT {
        if let Some(granted) = value.as_bool() {
            crate::mic_permission::apply_mic_consent(granted);
        }
    }
    let snapshot = settings::settings_snapshot(&pool).await?;
    let _ = app.emit("settings-changed", serde_json::json!({ "key": key }));
    Ok(snapshot)
}

#[tauri::command]
pub async fn settings_reset(
    app: AppHandle,
    window: WebviewWindow,
    key: String,
) -> Result<SettingsSnapshot, AppError> {
    crate::command_auth::require_command_window(&window, "settings_reset")?;
    let pool = app_pool(&app).await?;
    settings::reset_setting(&pool, &key).await?;
    let snapshot = settings::settings_snapshot(&pool).await?;
    let _ = app.emit("settings-changed", serde_json::json!({ "key": key }));
    Ok(snapshot)
}

#[tauri::command]
pub async fn settings_clear_dead_letter_audio(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<u64, AppError> {
    crate::command_auth::require_command_window(&window, "settings_clear_dead_letter_audio")?;
    let pool = app_pool(&app).await?;
    settings::clear_dead_letter_audio(&pool).await
}

/// One-time, versioned import of the legacy localStorage state.
#[tauri::command]
pub async fn state_import_legacy(
    app: AppHandle,
    window: WebviewWindow,
    payload: LegacyStateImport,
) -> Result<SettingsLegacyImportReport, AppError> {
    crate::command_auth::require_command_window(&window, "state_import_legacy")?;
    let pool = app_pool(&app).await?;
    let report = settings::import_legacy_state(&pool, &payload).await?;
    if !report.already_imported {
        let _ = app.emit("settings-changed", serde_json::json!({ "key": "*" }));
    }
    Ok(report)
}

/// Boot sync: read the persisted mic consent decision and apply it to the
/// in-process permission gate. Returns the stored decision.
#[tauri::command]
pub async fn sync_mic_consent(app: AppHandle, window: WebviewWindow) -> Result<bool, AppError> {
    crate::command_auth::require_command_window(&window, "sync_mic_consent")?;
    let pool = app_pool(&app).await?;
    let granted = settings::get_setting(&pool, settings::keys::MIC_CONSENT)
        .await?
        .and_then(|value| value.as_bool())
        .unwrap_or(false);
    crate::mic_permission::apply_mic_consent(granted);
    Ok(granted)
}

/// Open a saved conversation in the overlay (targeted event to the main
/// window; replaces the localStorage storage-event hack).
#[tauri::command]
pub async fn open_conversation_in_overlay(
    app: AppHandle,
    window: WebviewWindow,
    conversation_id: String,
) -> Result<(), AppError> {
    crate::command_auth::require_command_window(&window, "open_conversation_in_overlay")?;
    let Some(window) = app.get_webview_window("main") else {
        return Err(AppError::new(
            ErrorCode::NotFound,
            "the main overlay window is not available",
        ));
    };
    window
        .emit(
            "conversation-open",
            serde_json::json!({ "conversationId": conversation_id }),
        )
        .map_err(|e| {
            AppError::new(
                ErrorCode::Internal,
                format!("conversation-open emit failed: {e}"),
            )
        })?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Providers + secrets (AI01)
// ---------------------------------------------------------------------------

/// Adapter that writes a provider secret to the OS clipboard without the
/// WebView ever receiving the raw key.
struct AppClipboard<'a>(&'a AppHandle);

impl hyperly_core::secrets::Clipboard for AppClipboard<'_> {
    fn write_text(&self, text: &str) -> Result<(), AppError> {
        use tauri_plugin_clipboard_manager::ClipboardExt;
        self.0
            .clipboard()
            .write_text(text.to_string())
            .map_err(|e| AppError::new(ErrorCode::Internal, format!("clipboard write failed: {e}")))
    }
}

fn secret_store() -> hyperly_core::secrets::KeyringSecretStore {
    hyperly_core::secrets::KeyringSecretStore
}

#[tauri::command]
pub async fn provider_list(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<Vec<ProviderSummary>, AppError> {
    crate::command_auth::require_command_window(&window, "provider_list")?;
    let pool = app_pool(&app).await?;
    providers::list_providers(&pool, &secret_store()).await
}

#[tauri::command]
pub async fn provider_get(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
) -> Result<Option<ProviderDetail>, AppError> {
    crate::command_auth::require_command_window(&window, "provider_get")?;
    let pool = app_pool(&app).await?;
    providers::get_provider(&pool, &secret_store(), &id).await
}

#[tauri::command]
pub async fn provider_save(
    app: AppHandle,
    window: WebviewWindow,
    input: ProviderSaveInput,
) -> Result<ProviderSummary, AppError> {
    crate::command_auth::require_command_window(&window, "provider_save")?;
    let pool = app_pool(&app).await?;
    providers::save_provider(&pool, &secret_store(), input).await
}

#[tauri::command]
pub async fn provider_delete(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
) -> Result<(), AppError> {
    crate::command_auth::require_command_window(&window, "provider_delete")?;
    let pool = app_pool(&app).await?;
    providers::delete_provider(&pool, &secret_store(), &id).await?;
    // R9: deleting a provider must tear down any live Rust-owned STT streaming
    // sessions (system + microphone) for that provider, not only clear its row.
    crate::teardown_stt_streaming_sessions(&app);
    Ok(())
}

/// Copy a provider's secret to the OS clipboard. Returns false when no secret
/// is stored. The raw key is never returned to the WebView.
#[tauri::command]
pub async fn provider_copy_secret(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
) -> Result<bool, AppError> {
    crate::command_auth::require_command_window(&window, "provider_copy_secret")?;
    let clipboard = AppClipboard(&app);
    providers::copy_provider_secret(&secret_store(), &clipboard, &id).await
}

/// One-time legacy AI provider import (curl_custom_ai_providers +
/// ai_provider_variables + curl_selected_ai_provider from localStorage).
#[tauri::command]
pub async fn provider_import_legacy(
    app: AppHandle,
    window: WebviewWindow,
    payload: LegacyAiImport,
) -> Result<LegacyAiReport, AppError> {
    crate::command_auth::require_command_window(&window, "provider_import_legacy")?;
    let pool = app_pool(&app).await?;
    let report = legacy::import_legacy_ai(&pool, &secret_store(), &payload).await?;
    if !report.already_imported {
        let _ = app.emit("settings-changed", serde_json::json!({ "key": "*" }));
    }
    Ok(report)
}
