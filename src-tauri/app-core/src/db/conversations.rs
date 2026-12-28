//! Conversations + messages repository (migration 2 tables, migration 4
//! monotonic-timestamp triggers).
//!
//! Mirrors `src/lib/database/chat-history.action.ts`. Every multi-row write
//! (create / update / delete / deleteAll) runs inside a real SQLite transaction
//! instead of the TS layer's manual rollback loops, so a crash mid-write can
//! never leave a half-written conversation.

use super::{
    invalid_input, map_storage_error, not_found, ChatMessage, Conversation, LegacyImportReport,
};
use crate::AppError;
use sqlx::sqlite::SqliteRow;
use sqlx::{Row, SqlitePool};

const VALID_ROLES: [&str; 3] = ["user", "assistant", "system"];

fn map_message(row: &SqliteRow) -> Result<ChatMessage, AppError> {
    let attached_raw: Option<String> = row
        .try_get("attached_files")
        .map_err(|e| map_storage_error("message attached_files", e))?;
    let attached_files = match attached_raw {
        Some(raw) if !raw.trim().is_empty() => serde_json::from_str(&raw).ok(),
        _ => None,
    };
    Ok(ChatMessage {
        id: row
            .try_get("id")
            .map_err(|e| map_storage_error("message id", e))?,
        role: row
            .try_get("role")
            .map_err(|e| map_storage_error("message role", e))?,
        content: row
            .try_get("content")
            .map_err(|e| map_storage_error("message content", e))?,
        timestamp: row
            .try_get("timestamp")
            .map_err(|e| map_storage_error("message timestamp", e))?,
        attached_files,
    })
}

fn map_conversation_row(row: &SqliteRow) -> Result<Conversation, AppError> {
    Ok(Conversation {
        id: row
            .try_get("id")
            .map_err(|e| map_storage_error("conversation id", e))?,
        title: row
            .try_get("title")
            .map_err(|e| map_storage_error("conversation title", e))?,
        created_at: row
            .try_get("created_at")
            .map_err(|e| map_storage_error("conversation created_at", e))?,
        updated_at: row
            .try_get("updated_at")
            .map_err(|e| map_storage_error("conversation updated_at", e))?,
        messages: Vec::new(),
    })
}

fn validate_conversation(conversation: &Conversation) -> Result<(), AppError> {
    if conversation.id.trim().is_empty() {
        return Err(invalid_input("Invalid conversation: missing or invalid id"));
    }
    if conversation.title.trim().is_empty() {
        return Err(invalid_input(
            "Invalid conversation: missing or invalid title",
        ));
    }
    Ok(())
}

fn is_valid_message(message: &ChatMessage) -> bool {
    !message.id.trim().is_empty()
        && VALID_ROLES.contains(&message.role.as_str())
        && message.timestamp >= 0
}

async fn load_messages(
    pool: &SqlitePool,
    conversation_id: &str,
) -> Result<Vec<ChatMessage>, AppError> {
    let rows = sqlx::query(
        "SELECT id, role, content, timestamp, attached_files \
         FROM messages WHERE conversation_id = ? ORDER BY timestamp ASC",
    )
    .bind(conversation_id)
    .fetch_all(pool)
    .await
    .map_err(|e| map_storage_error("list messages", e))?;
    rows.iter().map(map_message).collect()
}

async fn insert_message<'e, E>(
    executor: E,
    conversation_id: &str,
    message: &ChatMessage,
) -> Result<(), AppError>
where
    E: sqlx::Executor<'e, Database = sqlx::Sqlite>,
{
    let attached_json = message
        .attached_files
        .as_ref()
        .map(|value| value.to_string());
    sqlx::query(
        "INSERT INTO messages (id, conversation_id, role, content, timestamp, attached_files) \
         VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(&message.id)
    .bind(conversation_id)
    .bind(&message.role)
    .bind(&message.content)
    .bind(message.timestamp)
    .bind(attached_json)
    .execute(executor)
    .await
    .map_err(|e| map_storage_error("insert message", e))?;
    Ok(())
}

/// All conversations, newest activity first, each with its messages.
pub async fn list_conversations(pool: &SqlitePool) -> Result<Vec<Conversation>, AppError> {
    let rows = sqlx::query(
        "SELECT id, title, created_at, updated_at FROM conversations ORDER BY updated_at DESC",
    )
    .fetch_all(pool)
    .await
    .map_err(|e| map_storage_error("list conversations", e))?;

    let mut conversations = Vec::with_capacity(rows.len());
    for row in &rows {
        let mut conversation = map_conversation_row(row)?;
        conversation.messages = load_messages(pool, &conversation.id).await?;
        conversations.push(conversation);
    }
    Ok(conversations)
}

pub async fn get_conversation(
    pool: &SqlitePool,
    id: &str,
) -> Result<Option<Conversation>, AppError> {
    if id.trim().is_empty() {
        return Err(invalid_input("Invalid conversation id"));
    }
    let row =
        sqlx::query("SELECT id, title, created_at, updated_at FROM conversations WHERE id = ?")
            .bind(id)
            .fetch_optional(pool)
            .await
            .map_err(|e| map_storage_error("get conversation", e))?;

    let Some(row) = row else {
        return Ok(None);
    };
    let mut conversation = map_conversation_row(&row)?;
    conversation.messages = load_messages(pool, id).await?;
    Ok(Some(conversation))
}

/// Create a conversation and all of its messages atomically.
pub async fn create_conversation(
    pool: &SqlitePool,
    conversation: Conversation,
    now_ms: i64,
) -> Result<Conversation, AppError> {
    validate_conversation(&conversation)?;
    let created_at = if conversation.created_at > 0 {
        conversation.created_at
    } else {
        now_ms
    };
    let updated_at = if conversation.updated_at > 0 {
        conversation.updated_at
    } else {
        now_ms
    };

    let mut tx = pool
        .begin()
        .await
        .map_err(|e| map_storage_error("begin create conversation", e))?;

    sqlx::query(
        "INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)",
    )
    .bind(&conversation.id)
    .bind(&conversation.title)
    .bind(created_at)
    .bind(updated_at)
    .execute(&mut *tx)
    .await
    .map_err(|e| map_storage_error("create conversation", e))?;

    for message in &conversation.messages {
        if !is_valid_message(message) {
            continue;
        }
        insert_message(&mut *tx, &conversation.id, message).await?;
    }

    tx.commit()
        .await
        .map_err(|e| map_storage_error("commit create conversation", e))?;

    get_conversation(pool, &conversation.id)
        .await?
        .ok_or_else(|| not_found("Conversation not found after create"))
}

/// Replace a conversation's title, timestamp and full message set atomically.
pub async fn update_conversation(
    pool: &SqlitePool,
    conversation: Conversation,
    now_ms: i64,
) -> Result<Conversation, AppError> {
    validate_conversation(&conversation)?;
    let updated_at = if conversation.updated_at > 0 {
        conversation.updated_at
    } else {
        now_ms
    };

    let mut tx = pool
        .begin()
        .await
        .map_err(|e| map_storage_error("begin update conversation", e))?;

    let update_result =
        sqlx::query("UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?")
            .bind(&conversation.title)
            .bind(updated_at)
            .bind(&conversation.id)
            .execute(&mut *tx)
            .await
            .map_err(|e| map_storage_error("update conversation", e))?;
    if update_result.rows_affected() == 0 {
        return Err(not_found("Conversation not found"));
    }

    sqlx::query("DELETE FROM messages WHERE conversation_id = ?")
        .bind(&conversation.id)
        .execute(&mut *tx)
        .await
        .map_err(|e| map_storage_error("clear conversation messages", e))?;

    for message in &conversation.messages {
        if !is_valid_message(message) {
            continue;
        }
        insert_message(&mut *tx, &conversation.id, message).await?;
    }

    tx.commit()
        .await
        .map_err(|e| map_storage_error("commit update conversation", e))?;

    get_conversation(pool, &conversation.id)
        .await?
        .ok_or_else(|| not_found("Conversation not found after update"))
}

/// Insert-or-update, matching the TS `saveConversation` helper.
pub async fn save_conversation(
    pool: &SqlitePool,
    conversation: Conversation,
    now_ms: i64,
) -> Result<Conversation, AppError> {
    validate_conversation(&conversation)?;
    if get_conversation(pool, &conversation.id).await?.is_some() {
        update_conversation(pool, conversation, now_ms).await
    } else {
        create_conversation(pool, conversation, now_ms).await
    }
}

/// Delete a conversation, its messages, and any dead-letter audio tied to it.
/// Returns whether a conversation row was removed.
pub async fn delete_conversation(pool: &SqlitePool, id: &str) -> Result<bool, AppError> {
    if id.trim().is_empty() {
        return Ok(false);
    }
    let mut tx = pool
        .begin()
        .await
        .map_err(|e| map_storage_error("begin delete conversation", e))?;
    sqlx::query("DELETE FROM messages WHERE conversation_id = ?")
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(|e| map_storage_error("delete conversation messages", e))?;
    // Dead-letter audio has no FK to conversations (migration 3), so clean it
    // explicitly in the same transaction; it must not outlive its owner.
    sqlx::query("DELETE FROM transcript_dead_letter_audio WHERE conversation_id = ?")
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(|e| map_storage_error("delete conversation dead-letter audio", e))?;
    let result = sqlx::query("DELETE FROM conversations WHERE id = ?")
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(|e| map_storage_error("delete conversation", e))?;
    tx.commit()
        .await
        .map_err(|e| map_storage_error("commit delete conversation", e))?;
    Ok(result.rows_affected() > 0)
}

/// Delete every conversation and message atomically.
/// Import legacy localStorage conversations (F04).
///
/// Idempotent: an id that already exists is counted as skipped and never
/// overwritten. An invalid conversation (empty id/title) or a write failure is
/// counted as failed instead of aborting the whole import. Each conversation
/// is created in its own transaction, so a failed one leaves nothing behind.
pub async fn import_legacy_conversations(
    pool: &SqlitePool,
    conversations: Vec<Conversation>,
    now_ms: i64,
) -> Result<LegacyImportReport, AppError> {
    let mut report = LegacyImportReport {
        imported: 0,
        skipped: 0,
        failed: 0,
    };

    for conversation in conversations {
        if conversation.id.trim().is_empty() || conversation.title.trim().is_empty() {
            report.failed += 1;
            continue;
        }
        match get_conversation(pool, &conversation.id).await {
            Ok(Some(_)) => {
                report.skipped += 1;
                continue;
            }
            Ok(None) => {}
            Err(_) => {
                report.failed += 1;
                continue;
            }
        }
        match create_conversation(pool, conversation, now_ms).await {
            Ok(_) => report.imported += 1,
            Err(_) => report.failed += 1,
        }
    }

    Ok(report)
}

pub async fn delete_all_conversations(pool: &SqlitePool) -> Result<(), AppError> {
    let mut tx = pool
        .begin()
        .await
        .map_err(|e| map_storage_error("begin delete all conversations", e))?;
    sqlx::query("DELETE FROM messages")
        .execute(&mut *tx)
        .await
        .map_err(|e| map_storage_error("delete all messages", e))?;
    // Conversation-owned dead-letter audio goes with its conversations; orphan
    // rows (never owned) stay for the separate retention/clear controls.
    sqlx::query("DELETE FROM transcript_dead_letter_audio WHERE conversation_id IS NOT NULL")
        .execute(&mut *tx)
        .await
        .map_err(|e| map_storage_error("delete all conversation dead-letter audio", e))?;
    sqlx::query("DELETE FROM conversations")
        .execute(&mut *tx)
        .await
        .map_err(|e| map_storage_error("delete all conversations", e))?;
    tx.commit()
        .await
        .map_err(|e| map_storage_error("commit delete all conversations", e))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::test_support::{cleanup, test_pool};
    use serde_json::json;

    fn msg(id: &str, role: &str, content: &str, timestamp: i64) -> ChatMessage {
        ChatMessage {
            id: id.into(),
            role: role.into(),
            content: content.into(),
            timestamp,
            attached_files: None,
        }
    }

    fn conversation(id: &str, title: &str, messages: Vec<ChatMessage>) -> Conversation {
        Conversation {
            id: id.into(),
            title: title.into(),
            created_at: 1000,
            updated_at: 1000,
            messages,
        }
    }

    #[tokio::test]
    async fn create_list_get_update_save_delete_round_trip() {
        let (pool, path) = test_pool().await;

        // Listen-style NEWEST-FIRST insertion: migration 4 must still keep
        // updated_at at the newest message timestamp.
        let mut first = conversation(
            "conv-1",
            "First",
            vec![
                msg("m-new", "assistant", "newest", 5000),
                msg("m-old", "user", "oldest", 1500),
            ],
        );
        first.messages[0].attached_files = Some(json!([{ "id": "f1", "name": "a.txt" }]));
        let stored = create_conversation(&pool, first.clone(), 42).await.unwrap();
        assert_eq!(stored.updated_at, 5000, "monotonic timestamp trigger");
        assert_eq!(stored.messages.len(), 2);
        // Messages are returned oldest-first.
        assert_eq!(stored.messages[0].id, "m-old");
        assert_eq!(stored.messages[0].content, "oldest");
        assert_eq!(
            stored.messages[1].attached_files,
            Some(json!([{ "id": "f1", "name": "a.txt" }]))
        );

        let second = conversation("conv-2", "Second", vec![msg("m-2", "user", "hello", 2000)]);
        create_conversation(&pool, second, 42).await.unwrap();

        let listed = list_conversations(&pool).await.unwrap();
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].id, "conv-1", "newest activity sorts first");

        let fetched = get_conversation(&pool, "conv-1").await.unwrap().unwrap();
        assert_eq!(fetched.title, "First");
        assert!(get_conversation(&pool, "nope").await.unwrap().is_none());

        // Update replaces the full message set atomically.
        let mut updated = fetched.clone();
        updated.title = "First (edited)".into();
        updated.messages = vec![
            msg("m-3", "user", "edited", 6000),
            msg("m-4", "assistant", "reply", 7000),
        ];
        let after_update = update_conversation(&pool, updated, 42).await.unwrap();
        assert_eq!(after_update.title, "First (edited)");
        assert_eq!(after_update.messages.len(), 2);
        assert_eq!(after_update.messages[0].id, "m-3");
        assert_eq!(after_update.updated_at, 7000);

        // save_conversation upserts: new id creates, existing id updates.
        let saved_new = save_conversation(
            &pool,
            conversation("conv-3", "Saved", vec![msg("m-5", "user", "x", 50)]),
            42,
        )
        .await
        .unwrap();
        assert_eq!(saved_new.id, "conv-3");
        let mut existing = after_update.clone();
        existing.title = "Saved again".into();
        let saved_existing = save_conversation(&pool, existing, 42).await.unwrap();
        assert_eq!(saved_existing.title, "Saved again");

        // Invalid messages are skipped, not fatal; empty id/title rejected.
        let mut mixed = conversation(
            "conv-4",
            "Mixed",
            vec![
                msg("ok", "user", "fine", 10),
                msg("bad-role", "tool", "nope", 10),
                msg("bad-time", "user", "negative", -1),
            ],
        );
        mixed.messages.push(msg("   ", "user", "blank id", 10));
        let stored_mixed = create_conversation(&pool, mixed, 42).await.unwrap();
        assert_eq!(stored_mixed.messages.len(), 1);
        assert!(
            create_conversation(&pool, conversation("  ", "T", vec![]), 42)
                .await
                .is_err()
        );
        assert!(
            create_conversation(&pool, conversation("id", " ", vec![]), 42)
                .await
                .is_err()
        );

        // Delete removes the conversation and its messages.
        assert!(delete_conversation(&pool, "conv-1").await.unwrap());
        assert!(!delete_conversation(&pool, "conv-1").await.unwrap());
        let orphan_messages: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM messages WHERE conversation_id = ?")
                .bind("conv-1")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(orphan_messages, 0);

        // update on a missing conversation is NotFound.
        let missing = update_conversation(&pool, conversation("ghost", "x", vec![]), 42).await;
        assert!(missing.is_err());

        // Legacy import is idempotent and per-conversation fault tolerant.
        let imported = import_legacy_conversations(
            &pool,
            vec![
                conversation(
                    "legacy-1",
                    "Legacy one",
                    vec![msg("lm-1", "user", "old", 5)],
                ),
                conversation("legacy-1", "Duplicate", vec![]),
                conversation("", "Invalid", vec![]),
            ],
            42,
        )
        .await
        .unwrap();
        assert_eq!(imported.imported, 1);
        assert_eq!(imported.failed, 1);
        // Second run: the already-imported id is skipped, never overwritten.
        let rerun = import_legacy_conversations(
            &pool,
            vec![conversation("legacy-1", "Changed title", vec![])],
            42,
        )
        .await
        .unwrap();
        assert_eq!(rerun.imported, 0);
        assert_eq!(rerun.skipped, 1);
        assert_eq!(
            get_conversation(&pool, "legacy-1")
                .await
                .unwrap()
                .unwrap()
                .title,
            "Legacy one"
        );

        delete_all_conversations(&pool).await.unwrap();
        assert!(list_conversations(&pool).await.unwrap().is_empty());
        let total_messages: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM messages")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(total_messages, 0);

        cleanup(pool, path).await;
    }
}
