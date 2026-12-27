//! Thin Tauri command adapters over `hyperly_core::db`.
//!
//! Every command borrows the pool tauri-plugin-sql already opened for
//! `sqlite:hyperly.db` (never a second connection), then delegates to the
//! Tauri-free repositories in `hyperly-core`.

use hyperly_core::db::{
    self, AddDeadLetterInput, AddTranscriptEventInput, Conversation, DeadLetterAudio,
    LegacyImportReport, PruneOrphansResult, SystemPrompt, SystemPromptInput, TranscriptEvent,
    UpdateSystemPromptInput,
};
use hyperly_core::{AppError, ErrorCode};
use sqlx::SqlitePool;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};
use tauri_plugin_sql::{DbInstances, DbPool};

const DB_URL: &str = "sqlite:hyperly.db";

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Borrow the preloaded `sqlite:hyperly.db` pool from the SQL plugin.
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

// ---------------------------------------------------------------------------
// System prompts
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn system_prompts_list(app: AppHandle) -> Result<Vec<SystemPrompt>, AppError> {
    let pool = app_pool(&app).await?;
    db::system_prompts::list_system_prompts(&pool).await
}

#[tauri::command]
pub async fn system_prompts_get(app: AppHandle, id: i64) -> Result<Option<SystemPrompt>, AppError> {
    let pool = app_pool(&app).await?;
    db::system_prompts::get_system_prompt(&pool, id).await
}

#[tauri::command]
pub async fn system_prompts_create(
    app: AppHandle,
    input: SystemPromptInput,
) -> Result<SystemPrompt, AppError> {
    let pool = app_pool(&app).await?;
    db::system_prompts::create_system_prompt(&pool, input).await
}

#[tauri::command]
pub async fn system_prompts_update(
    app: AppHandle,
    id: i64,
    input: UpdateSystemPromptInput,
) -> Result<SystemPrompt, AppError> {
    let pool = app_pool(&app).await?;
    db::system_prompts::update_system_prompt(&pool, id, input).await
}

#[tauri::command]
pub async fn system_prompts_delete(app: AppHandle, id: i64) -> Result<(), AppError> {
    let pool = app_pool(&app).await?;
    db::system_prompts::delete_system_prompt(&pool, id).await
}

// ---------------------------------------------------------------------------
// Conversations + messages
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn conversations_list(app: AppHandle) -> Result<Vec<Conversation>, AppError> {
    let pool = app_pool(&app).await?;
    db::conversations::list_conversations(&pool).await
}

#[tauri::command]
pub async fn conversations_get(
    app: AppHandle,
    id: String,
) -> Result<Option<Conversation>, AppError> {
    let pool = app_pool(&app).await?;
    db::conversations::get_conversation(&pool, &id).await
}

#[tauri::command]
pub async fn conversations_create(
    app: AppHandle,
    conversation: Conversation,
) -> Result<Conversation, AppError> {
    let pool = app_pool(&app).await?;
    db::conversations::create_conversation(&pool, conversation, now_ms()).await
}

#[tauri::command]
pub async fn conversations_update(
    app: AppHandle,
    conversation: Conversation,
) -> Result<Conversation, AppError> {
    let pool = app_pool(&app).await?;
    db::conversations::update_conversation(&pool, conversation, now_ms()).await
}

#[tauri::command]
pub async fn conversations_save(
    app: AppHandle,
    conversation: Conversation,
) -> Result<Conversation, AppError> {
    let pool = app_pool(&app).await?;
    db::conversations::save_conversation(&pool, conversation, now_ms()).await
}

#[tauri::command]
pub async fn conversations_delete(app: AppHandle, id: String) -> Result<bool, AppError> {
    let pool = app_pool(&app).await?;
    db::conversations::delete_conversation(&pool, &id).await
}

#[tauri::command]
pub async fn conversations_delete_all(app: AppHandle) -> Result<(), AppError> {
    let pool = app_pool(&app).await?;
    db::conversations::delete_all_conversations(&pool).await
}

/// One-time import of legacy `chat_history` conversations from the WebView.
/// Idempotent: ids already present are skipped, never overwritten.
#[tauri::command]
pub async fn conversations_import_legacy(
    app: AppHandle,
    conversations: Vec<Conversation>,
) -> Result<LegacyImportReport, AppError> {
    let pool = app_pool(&app).await?;
    db::conversations::import_legacy_conversations(&pool, conversations, now_ms()).await
}

// ---------------------------------------------------------------------------
// Transcript events + dead-letter audio
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn transcript_add_event(
    app: AppHandle,
    input: AddTranscriptEventInput,
) -> Result<TranscriptEvent, AppError> {
    let pool = app_pool(&app).await?;
    db::transcripts::add_transcript_event(&pool, input, now_ms()).await
}

#[tauri::command]
pub async fn transcript_list_events(
    app: AppHandle,
    conversation_id: String,
    limit: Option<i64>,
) -> Result<Vec<TranscriptEvent>, AppError> {
    let pool = app_pool(&app).await?;
    db::transcripts::list_transcript_events(&pool, &conversation_id, limit.unwrap_or(500)).await
}

#[tauri::command]
pub async fn transcript_list_recent_orphans(
    app: AppHandle,
    limit: Option<i64>,
) -> Result<Vec<TranscriptEvent>, AppError> {
    let pool = app_pool(&app).await?;
    db::transcripts::list_recent_orphan_events(&pool, limit.unwrap_or(200)).await
}

#[tauri::command]
pub async fn transcript_add_dead_letter(
    app: AppHandle,
    input: AddDeadLetterInput,
) -> Result<DeadLetterAudio, AppError> {
    let pool = app_pool(&app).await?;
    db::transcripts::add_dead_letter(&pool, input, now_ms(), db::transcripts::MAX_DEAD_LETTERS)
        .await
}

#[tauri::command]
pub async fn transcript_list_dead_letters(
    app: AppHandle,
    limit: Option<i64>,
) -> Result<Vec<DeadLetterAudio>, AppError> {
    let pool = app_pool(&app).await?;
    db::transcripts::list_dead_letters(&pool, limit.unwrap_or(50)).await
}

#[tauri::command]
pub async fn transcript_prune_orphans(app: AppHandle) -> Result<PruneOrphansResult, AppError> {
    let pool = app_pool(&app).await?;
    db::transcripts::prune_orphans(&pool, now_ms(), db::transcripts::ORPHAN_RETENTION_MS).await
}

#[tauri::command]
pub async fn transcript_count_events(app: AppHandle) -> Result<i64, AppError> {
    let pool = app_pool(&app).await?;
    db::transcripts::count_transcript_events(&pool).await
}
