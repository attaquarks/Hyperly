//! Durable transcript events + dead-letter audio repository
//! (migration 3 tables).
//!
//! Mirrors `src/lib/transcript-store.ts`: events are written before the
//! caller can reach the AI, orphan-only retention is 90 days, and unsaved
//! orphan dead-letter audio is capped to the newest `MAX_DEAD_LETTERS` rows.
//! Conversation-owned audio is kept until its conversation is deleted. Writes
//! run inside transactions where more than one statement is involved.

use super::{
    invalid_input, map_storage_error, AddDeadLetterInput, AddTranscriptEventInput, DeadLetterAudio,
    PruneOrphansResult, StartupRetentionResult, TranscriptEvent,
};
use crate::AppError;
use base64::Engine;
use sqlx::sqlite::SqliteRow;
use sqlx::{Row, SqlitePool};

pub const ORPHAN_RETENTION_DAYS: i64 = 90;
pub const ORPHAN_RETENTION_MS: i64 = ORPHAN_RETENTION_DAYS * 24 * 60 * 60 * 1000;
/// Unsaved dead-letter audio is capped so a long provider outage cannot grow
/// unbounded. Conversation-owned rows are exempt and live until their
/// conversation is deleted.
pub const MAX_DEAD_LETTERS: i64 = 20;
const ORPHAN_CAP_DELETE_SQL: &str = "DELETE FROM transcript_dead_letter_audio \
    WHERE conversation_id IS NULL AND id NOT IN \
    (SELECT id FROM transcript_dead_letter_audio WHERE conversation_id IS NULL \
     ORDER BY id DESC LIMIT ?)";

const VALID_SOURCES: [&str; 2] = ["system", "microphone"];
const VALID_KINDS: [&str; 3] = ["partial", "final", "ai_response"];

fn validate_source(source: &str) -> Result<(), AppError> {
    if VALID_SOURCES.contains(&source) {
        Ok(())
    } else {
        Err(invalid_input(format!("Unknown speech source: {source}")))
    }
}

fn validate_kind(kind: &str) -> Result<(), AppError> {
    if VALID_KINDS.contains(&kind) {
        Ok(())
    } else {
        Err(invalid_input(format!("Unknown transcript kind: {kind}")))
    }
}

fn map_event_row(row: &SqliteRow) -> Result<TranscriptEvent, AppError> {
    Ok(TranscriptEvent {
        id: row
            .try_get("id")
            .map_err(|e| map_storage_error("transcript event id", e))?,
        conversation_id: row
            .try_get("conversation_id")
            .map_err(|e| map_storage_error("transcript conversation_id", e))?,
        source: row
            .try_get("source")
            .map_err(|e| map_storage_error("transcript source", e))?,
        kind: row
            .try_get("kind")
            .map_err(|e| map_storage_error("transcript kind", e))?,
        text: row
            .try_get("text")
            .map_err(|e| map_storage_error("transcript text", e))?,
        start_ms: row
            .try_get("start_ms")
            .map_err(|e| map_storage_error("transcript start_ms", e))?,
        end_ms: row
            .try_get("end_ms")
            .map_err(|e| map_storage_error("transcript end_ms", e))?,
        speaker_label: row
            .try_get("speaker_label")
            .map_err(|e| map_storage_error("transcript speaker_label", e))?,
        created_at: row
            .try_get("created_at")
            .map_err(|e| map_storage_error("transcript created_at", e))?,
    })
}

fn map_dead_letter_row(row: &SqliteRow) -> Result<DeadLetterAudio, AppError> {
    Ok(DeadLetterAudio {
        id: row
            .try_get("id")
            .map_err(|e| map_storage_error("dead letter id", e))?,
        conversation_id: row
            .try_get("conversation_id")
            .map_err(|e| map_storage_error("dead letter conversation_id", e))?,
        source: row
            .try_get("source")
            .map_err(|e| map_storage_error("dead letter source", e))?,
        audio_base64: row
            .try_get("audio_base64")
            .map_err(|e| map_storage_error("dead letter audio", e))?,
        byte_length: row
            .try_get("byte_length")
            .map_err(|e| map_storage_error("dead letter byte_length", e))?,
        attempts: row
            .try_get("attempts")
            .map_err(|e| map_storage_error("dead letter attempts", e))?,
        error: row
            .try_get("error")
            .map_err(|e| map_storage_error("dead letter error", e))?,
        created_at: row
            .try_get("created_at")
            .map_err(|e| map_storage_error("dead letter created_at", e))?,
    })
}

/// Append one transcript event and return the stored row.
pub async fn add_transcript_event(
    pool: &SqlitePool,
    input: AddTranscriptEventInput,
    now_ms: i64,
) -> Result<TranscriptEvent, AppError> {
    validate_source(&input.source)?;
    validate_kind(&input.kind)?;

    let result = sqlx::query(
        "INSERT INTO transcript_events \
         (conversation_id, source, kind, text, start_ms, end_ms, speaker_label, created_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&input.conversation_id)
    .bind(&input.source)
    .bind(&input.kind)
    .bind(&input.text)
    .bind(input.start_ms)
    .bind(input.end_ms)
    .bind(&input.speaker_label)
    .bind(now_ms)
    .execute(pool)
    .await
    .map_err(|e| map_storage_error("insert transcript event", e))?;

    let id = result.last_insert_rowid();
    Ok(TranscriptEvent {
        id,
        conversation_id: input.conversation_id,
        source: input.source,
        kind: input.kind,
        text: input.text,
        start_ms: input.start_ms,
        end_ms: input.end_ms,
        speaker_label: input.speaker_label,
        created_at: now_ms,
    })
}

/// A conversation's events in insertion order.
pub async fn list_transcript_events(
    pool: &SqlitePool,
    conversation_id: &str,
    limit: i64,
) -> Result<Vec<TranscriptEvent>, AppError> {
    let limit = if limit <= 0 { 500 } else { limit };
    let rows = sqlx::query(
        "SELECT * FROM transcript_events WHERE conversation_id = ? \
         ORDER BY id ASC LIMIT ?",
    )
    .bind(conversation_id)
    .bind(limit)
    .fetch_all(pool)
    .await
    .map_err(|e| map_storage_error("list transcript events", e))?;
    rows.iter().map(map_event_row).collect()
}

/// The newest unsaved (orphan) events, returned oldest-first.
pub async fn list_recent_orphan_events(
    pool: &SqlitePool,
    limit: i64,
) -> Result<Vec<TranscriptEvent>, AppError> {
    let limit = if limit <= 0 { 200 } else { limit };
    let rows = sqlx::query(
        "SELECT * FROM transcript_events WHERE conversation_id IS NULL \
         ORDER BY id DESC LIMIT ?",
    )
    .bind(limit)
    .fetch_all(pool)
    .await
    .map_err(|e| map_storage_error("list orphan transcript events", e))?;

    let mut events: Vec<TranscriptEvent> = rows
        .iter()
        .map(map_event_row)
        .collect::<Result<Vec<_>, _>>()?;
    events.reverse();
    Ok(events)
}

/// Insert dead-letter audio (base64 WAV) and cap the table to the newest rows.
pub async fn add_dead_letter(
    pool: &SqlitePool,
    input: AddDeadLetterInput,
    now_ms: i64,
    max_dead_letters: i64,
) -> Result<DeadLetterAudio, AppError> {
    validate_source(&input.source)?;
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(input.audio_base64.as_bytes())
        .map_err(|_| invalid_input("Dead-letter audio is not valid base64"))?;
    let byte_length = decoded.len() as i64;
    let cap = if max_dead_letters <= 0 {
        MAX_DEAD_LETTERS
    } else {
        max_dead_letters
    };

    let mut tx = pool
        .begin()
        .await
        .map_err(|e| map_storage_error("begin add dead letter", e))?;

    let result = sqlx::query(
        "INSERT INTO transcript_dead_letter_audio \
         (conversation_id, source, audio_base64, byte_length, attempts, error, created_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&input.conversation_id)
    .bind(&input.source)
    .bind(&input.audio_base64)
    .bind(byte_length)
    .bind(input.attempts)
    .bind(&input.error)
    .bind(now_ms)
    .execute(&mut *tx)
    .await
    .map_err(|e| map_storage_error("insert dead letter audio", e))?;

    // Cap only the unsaved orphan rows: conversation-owned audio is kept
    // forever until its conversation is deleted.
    sqlx::query(ORPHAN_CAP_DELETE_SQL)
        .bind(cap)
        .execute(&mut *tx)
        .await
        .map_err(|e| map_storage_error("prune dead letter cap", e))?;

    tx.commit()
        .await
        .map_err(|e| map_storage_error("commit add dead letter", e))?;

    Ok(DeadLetterAudio {
        id: result.last_insert_rowid(),
        conversation_id: input.conversation_id,
        source: input.source,
        audio_base64: input.audio_base64,
        byte_length,
        attempts: input.attempts,
        error: input.error,
        created_at: now_ms,
    })
}

/// Newest dead-letter rows first.
pub async fn list_dead_letters(
    pool: &SqlitePool,
    limit: i64,
) -> Result<Vec<DeadLetterAudio>, AppError> {
    let limit = if limit <= 0 { 50 } else { limit };
    let rows = sqlx::query("SELECT * FROM transcript_dead_letter_audio ORDER BY id DESC LIMIT ?")
        .bind(limit)
        .fetch_all(pool)
        .await
        .map_err(|e| map_storage_error("list dead letter audio", e))?;
    rows.iter().map(map_dead_letter_row).collect()
}

/// Retention: delete only orphans older than the retention window. Rows that
/// belong to a conversation are kept forever.
pub async fn prune_orphans(
    pool: &SqlitePool,
    now_ms: i64,
    retention_ms: i64,
) -> Result<PruneOrphansResult, AppError> {
    let retention = if retention_ms <= 0 {
        ORPHAN_RETENTION_MS
    } else {
        retention_ms
    };
    let cutoff = now_ms - retention;

    let mut tx = pool
        .begin()
        .await
        .map_err(|e| map_storage_error("begin prune orphans", e))?;

    let events = sqlx::query(
        "DELETE FROM transcript_events WHERE conversation_id IS NULL AND created_at < ?",
    )
    .bind(cutoff)
    .execute(&mut *tx)
    .await
    .map_err(|e| map_storage_error("prune orphan events", e))?;

    let dead_letters = sqlx::query(
        "DELETE FROM transcript_dead_letter_audio WHERE conversation_id IS NULL AND created_at < ?",
    )
    .bind(cutoff)
    .execute(&mut *tx)
    .await
    .map_err(|e| map_storage_error("prune orphan dead letters", e))?;

    tx.commit()
        .await
        .map_err(|e| map_storage_error("commit prune orphans", e))?;

    Ok(PruneOrphansResult {
        events: events.rows_affected(),
        dead_letters: dead_letters.rows_affected(),
    })
}

pub async fn count_transcript_events(pool: &SqlitePool) -> Result<i64, AppError> {
    sqlx::query_scalar("SELECT COUNT(*) FROM transcript_events")
        .fetch_one(pool)
        .await
        .map_err(|e| map_storage_error("count transcript events", e))
}

/// Enforce the newest-`max_dead_letters` cap on unsaved orphan dead-letter
/// audio. Conversation-owned rows are never touched.
///
/// A non-positive cap falls back to [`MAX_DEAD_LETTERS`] (never deletes all
/// rows), matching the cap applied on insert.
pub async fn prune_dead_letter_overflow(
    pool: &SqlitePool,
    max_dead_letters: i64,
) -> Result<u64, AppError> {
    let cap = if max_dead_letters <= 0 {
        MAX_DEAD_LETTERS
    } else {
        max_dead_letters
    };
    let result = sqlx::query(ORPHAN_CAP_DELETE_SQL)
        .bind(cap)
        .execute(pool)
        .await
        .map_err(|e| map_storage_error("prune dead letter overflow", e))?;
    Ok(result.rows_affected())
}

/// App-startup retention pass (SEC02):
/// 1. prune expired orphan transcript events + dead-letter audio using the
///    90-day orphan retention window (`prune_orphans`), keeping conversation-
///    owned rows;
/// 2. enforce the [`MAX_DEAD_LETTERS`] overflow cap on orphan rows so a
///    provider outage can never grow the audio table without bound; rows owned
///    by a conversation are kept until that conversation is deleted.
pub async fn run_startup_retention(
    pool: &SqlitePool,
    now_ms: i64,
) -> Result<StartupRetentionResult, AppError> {
    let pruned = prune_orphans(pool, now_ms, ORPHAN_RETENTION_MS).await?;
    let overflow = prune_dead_letter_overflow(pool, MAX_DEAD_LETTERS).await?;
    Ok(StartupRetentionResult {
        events_pruned: pruned.events,
        orphan_dead_letters_pruned: pruned.dead_letters,
        overflow_dead_letters_pruned: overflow,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::test_support::{cleanup, test_pool};

    async fn seed_conversation(pool: &SqlitePool, id: &str) {
        sqlx::query(
            "INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, 'Seed', 1, 1)",
        )
        .bind(id)
        .execute(pool)
        .await
        .unwrap();
    }

    fn event(
        conversation_id: Option<&str>,
        source: &str,
        kind: &str,
        text: &str,
    ) -> AddTranscriptEventInput {
        AddTranscriptEventInput {
            source: source.into(),
            kind: kind.into(),
            text: text.into(),
            conversation_id: conversation_id.map(|id| id.into()),
            start_ms: Some(10),
            end_ms: Some(20),
            speaker_label: None,
        }
    }

    #[tokio::test]
    async fn events_round_trip_orphan_order_and_validation() {
        let (pool, path) = test_pool().await;

        let stored = add_transcript_event(&pool, event(None, "system", "partial", "hel"), 100)
            .await
            .unwrap();
        assert!(stored.id > 0);
        assert_eq!(stored.text, "hel");
        assert_eq!(stored.created_at, 100);
        assert_eq!(stored.speaker_label, None);

        let mut orphan2 = event(None, "microphone", "final", "hello");
        orphan2.speaker_label = Some("User".into());
        add_transcript_event(&pool, orphan2, 200).await.unwrap();

        // Conversation-bound event must never be listed as an orphan.
        seed_conversation(&pool, "conv-1").await;
        add_transcript_event(
            &pool,
            event(Some("conv-1"), "system", "final", "bound"),
            300,
        )
        .await
        .unwrap();

        let recent = list_recent_orphan_events(&pool, 10).await.unwrap();
        assert_eq!(recent.len(), 2);
        assert_eq!(recent[0].text, "hel", "oldest-first");
        assert_eq!(recent[1].text, "hello");
        assert_eq!(recent[1].speaker_label.as_deref(), Some("User"));

        let bound = list_transcript_events(&pool, "conv-1", 500).await.unwrap();
        assert_eq!(bound.len(), 1);
        assert_eq!(bound[0].text, "bound");

        let limited = list_transcript_events(&pool, "conv-1", 1).await.unwrap();
        assert_eq!(limited.len(), 1);

        assert_eq!(count_transcript_events(&pool).await.unwrap(), 3);

        assert!(
            add_transcript_event(&pool, event(None, "camera", "final", "x"), 1)
                .await
                .is_err()
        );
        assert!(
            add_transcript_event(&pool, event(None, "system", "guess", "x"), 1)
                .await
                .is_err()
        );

        cleanup(pool, path).await;
    }

    #[tokio::test]
    async fn dead_letter_audio_cap_and_retention() {
        let (pool, path) = test_pool().await;
        let b64 = base64::engine::general_purpose::STANDARD.encode(b"fake wav bytes");

        let first = add_dead_letter(
            &pool,
            AddDeadLetterInput {
                source: "microphone".into(),
                audio_base64: b64.clone(),
                attempts: 3,
                error: Some("timeout".into()),
                conversation_id: None,
            },
            100,
            2,
        )
        .await
        .unwrap();
        assert_eq!(first.byte_length, 14);
        assert_eq!(first.attempts, 3);

        // Cap = 2: older rows are dropped, newest kept.
        for (i, ts) in [200i64, 300].into_iter().enumerate() {
            add_dead_letter(
                &pool,
                AddDeadLetterInput {
                    source: "system".into(),
                    audio_base64: b64.clone(),
                    attempts: i as i64 + 1,
                    error: None,
                    conversation_id: None,
                },
                ts,
                2,
            )
            .await
            .unwrap();
        }
        let all = list_dead_letters(&pool, 50).await.unwrap();
        assert_eq!(all.len(), 2);
        assert_eq!(all[0].created_at, 300, "newest first");
        assert_eq!(all[1].created_at, 200);

        // Conversation-bound old row survives prune; old orphans do not.
        add_dead_letter(
            &pool,
            AddDeadLetterInput {
                source: "system".into(),
                audio_base64: b64.clone(),
                attempts: 1,
                error: None,
                conversation_id: Some("conv-bound".into()),
            },
            10,
            50,
        )
        .await
        .unwrap();

        let pruned = prune_orphans(&pool, 400, 150).await.unwrap();
        assert_eq!(pruned.dead_letters, 1, "created_at 200 < cutoff 250");
        let remaining = list_dead_letters(&pool, 50).await.unwrap();
        assert_eq!(remaining.len(), 2);
        assert!(remaining.iter().any(|row| row.created_at == 10));

        assert!(add_dead_letter(
            &pool,
            AddDeadLetterInput {
                source: "system".into(),
                audio_base64: "not-base64!!!".into(),
                attempts: 1,
                error: None,
                conversation_id: None,
            },
            1,
            50,
        )
        .await
        .is_err());
        assert!(add_dead_letter(
            &pool,
            AddDeadLetterInput {
                source: "bad".into(),
                audio_base64: b64,
                attempts: 1,
                error: None,
                conversation_id: None,
            },
            1,
            50,
        )
        .await
        .is_err());

        cleanup(pool, path).await;
    }

    #[tokio::test]
    async fn prune_removes_only_old_orphan_events() {
        let (pool, path) = test_pool().await;

        add_transcript_event(&pool, event(None, "system", "final", "old orphan"), 100)
            .await
            .unwrap();
        add_transcript_event(&pool, event(None, "system", "final", "recent orphan"), 900)
            .await
            .unwrap();
        seed_conversation(&pool, "conv-1").await;
        add_transcript_event(
            &pool,
            event(Some("conv-1"), "system", "final", "bound old"),
            100,
        )
        .await
        .unwrap();

        let pruned = prune_orphans(&pool, 1000, 500).await.unwrap();
        assert_eq!(pruned.events, 1);

        let remaining = list_recent_orphan_events(&pool, 10).await.unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].text, "recent orphan");
        assert_eq!(count_transcript_events(&pool).await.unwrap(), 2);

        cleanup(pool, path).await;
    }

    #[tokio::test]
    async fn add_dead_letter_cap_only_prunes_orphans() {
        let (pool, path) = test_pool().await;
        let b64 = base64::engine::general_purpose::STANDARD.encode(b"cap-bytes");
        seed_conversation(&pool, "conv-owned").await;

        add_dead_letter(
            &pool,
            AddDeadLetterInput {
                source: "system".into(),
                audio_base64: b64.clone(),
                attempts: 1,
                error: None,
                conversation_id: Some("conv-owned".into()),
            },
            1,
            2,
        )
        .await
        .unwrap();
        for ts in 2..=4i64 {
            add_dead_letter(
                &pool,
                AddDeadLetterInput {
                    source: "system".into(),
                    audio_base64: b64.clone(),
                    attempts: 1,
                    error: None,
                    conversation_id: None,
                },
                ts,
                2,
            )
            .await
            .unwrap();
        }

        let remaining = list_dead_letters(&pool, 50).await.unwrap();
        assert_eq!(remaining.len(), 3, "owned row plus newest two orphans");
        assert!(remaining
            .iter()
            .any(|row| row.conversation_id.as_deref() == Some("conv-owned")));
        let mut orphan_times: Vec<i64> = remaining
            .iter()
            .filter(|row| row.conversation_id.is_none())
            .map(|row| row.created_at)
            .collect();
        orphan_times.sort_unstable();
        assert_eq!(orphan_times, vec![3, 4]);
        cleanup(pool, path).await;
    }

    #[tokio::test]
    async fn dead_letter_overflow_cap_keeps_newest_orphans_and_preserves_owned_rows() {
        let (pool, path) = test_pool().await;
        let b64 = base64::engine::general_purpose::STANDARD.encode(b"cap-bytes");
        seed_conversation(&pool, "conv-owned").await;

        // One conversation-owned row plus five orphans, inserted with a large
        // per-insert cap so startup overflow pruning can be observed separately.
        add_dead_letter(
            &pool,
            AddDeadLetterInput {
                source: "system".into(),
                audio_base64: b64.clone(),
                attempts: 1,
                error: None,
                conversation_id: Some("conv-owned".into()),
            },
            0,
            100,
        )
        .await
        .unwrap();
        for ts in 1..=5i64 {
            add_dead_letter(
                &pool,
                AddDeadLetterInput {
                    source: "system".into(),
                    audio_base64: b64.clone(),
                    attempts: 1,
                    error: None,
                    conversation_id: None,
                },
                ts,
                100,
            )
            .await
            .unwrap();
        }
        assert_eq!(list_dead_letters(&pool, 50).await.unwrap().len(), 6);

        // Non-positive cap falls back to MAX_DEAD_LETTERS (20), never deletes all.
        assert_eq!(prune_dead_letter_overflow(&pool, 0).await.unwrap(), 0);
        assert_eq!(prune_dead_letter_overflow(&pool, -1).await.unwrap(), 0);
        assert_eq!(list_dead_letters(&pool, 50).await.unwrap().len(), 6);

        // Cap = 2 applies to orphans only: three oldest orphans go, the bound
        // conversation-owned row and newest two orphans stay.
        assert_eq!(prune_dead_letter_overflow(&pool, 2).await.unwrap(), 3);
        let remaining = list_dead_letters(&pool, 50).await.unwrap();
        assert_eq!(remaining.len(), 3);
        assert!(
            remaining
                .iter()
                .any(|row| row.conversation_id.as_deref() == Some("conv-owned")
                    && row.created_at == 0)
        );
        let mut orphan_times: Vec<i64> = remaining
            .iter()
            .filter(|row| row.conversation_id.is_none())
            .map(|row| row.created_at)
            .collect();
        orphan_times.sort_unstable();
        assert_eq!(orphan_times, vec![4, 5]);
        cleanup(pool, path).await;
    }

    #[tokio::test]
    async fn deleting_conversation_removes_its_dead_letter_audio_but_keeps_orphans() {
        let (pool, path) = test_pool().await;
        let b64 = base64::engine::general_purpose::STANDARD.encode(b"owner-bytes");
        seed_conversation(&pool, "conv-delete").await;
        seed_conversation(&pool, "conv-keep").await;

        for (conversation_id, ts) in [
            (Some("conv-delete"), 1i64),
            (Some("conv-keep"), 2),
            (None, 3),
        ] {
            add_dead_letter(
                &pool,
                AddDeadLetterInput {
                    source: "microphone".into(),
                    audio_base64: b64.clone(),
                    attempts: 3,
                    error: Some("timeout".into()),
                    conversation_id: conversation_id.map(str::to_string),
                },
                ts,
                100,
            )
            .await
            .unwrap();
        }

        assert!(
            crate::db::conversations::delete_conversation(&pool, "conv-delete")
                .await
                .unwrap()
        );
        let remaining = list_dead_letters(&pool, 50).await.unwrap();
        assert_eq!(remaining.len(), 2);
        assert!(remaining
            .iter()
            .any(|row| row.conversation_id.as_deref() == Some("conv-keep")));
        assert!(remaining.iter().any(|row| row.conversation_id.is_none()));
        assert!(!remaining
            .iter()
            .any(|row| row.conversation_id.as_deref() == Some("conv-delete")));

        crate::db::conversations::delete_all_conversations(&pool)
            .await
            .unwrap();
        let after_delete_all = list_dead_letters(&pool, 50).await.unwrap();
        assert_eq!(after_delete_all.len(), 1, "only the orphan row remains");
        assert_eq!(after_delete_all[0].conversation_id, None);
        cleanup(pool, path).await;
    }

    #[tokio::test]
    async fn startup_retention_prunes_expired_orphans_then_overflow() {
        let (pool, path) = test_pool().await;
        let now = 1_000_000_000_000i64;
        let old = now - ORPHAN_RETENTION_MS - 1_000;
        let recent = now - 1_000;
        let b64 = base64::engine::general_purpose::STANDARD.encode(b"retention-bytes");

        add_transcript_event(&pool, event(None, "system", "final", "old orphan"), old)
            .await
            .unwrap();
        add_transcript_event(&pool, event(None, "system", "final", "recent orphan"), recent)
            .await
            .unwrap();
        seed_conversation(&pool, "conv-old").await;
        add_transcript_event(
            &pool,
            event(Some("conv-old"), "system", "final", "bound old"),
            old,
        )
        .await
        .unwrap();

        let b64_clone = b64.clone();
        add_dead_letter(
            &pool,
            AddDeadLetterInput {
                source: "system".into(),
                audio_base64: b64_clone.clone(),
                attempts: 1,
                error: None,
                conversation_id: None,
            },
            old,
            100,
        )
        .await
        .unwrap();
        add_dead_letter(
            &pool,
            AddDeadLetterInput {
                source: "system".into(),
                audio_base64: b64_clone.clone(),
                attempts: 1,
                error: None,
                conversation_id: Some("conv-old".into()),
            },
            old,
            100,
        )
        .await
        .unwrap();
        add_dead_letter(
            &pool,
            AddDeadLetterInput {
                source: "microphone".into(),
                audio_base64: b64_clone,
                attempts: 1,
                error: None,
                conversation_id: None,
            },
            recent,
            100,
        )
        .await
        .unwrap();

        let result = run_startup_retention(&pool, now).await.unwrap();
        assert_eq!(result.events_pruned, 1, "old orphan event only");
        assert_eq!(result.orphan_dead_letters_pruned, 1, "old orphan audio only");
        assert_eq!(result.overflow_dead_letters_pruned, 0);

        // Conversation-owned old rows survive the age policy; recent rows stay.
        let orphans = list_recent_orphan_events(&pool, 10).await.unwrap();
        assert_eq!(orphans.len(), 1);
        assert_eq!(orphans[0].text, "recent orphan");
        assert_eq!(count_transcript_events(&pool).await.unwrap(), 2);
        let bound = list_transcript_events(&pool, "conv-old", 50).await.unwrap();
        assert_eq!(bound.len(), 1);
        assert_eq!(bound[0].text, "bound old");

        let dead_letters = list_dead_letters(&pool, 50).await.unwrap();
        assert_eq!(dead_letters.len(), 2);
        assert!(dead_letters
            .iter()
            .any(|row| row.conversation_id.as_deref() == Some("conv-old")));
        assert!(dead_letters.iter().any(|row| row.created_at == recent));

        // Empty database is a clean no-op.
        let (empty_pool, empty_path) = test_pool().await;
        let empty = run_startup_retention(&empty_pool, now).await.unwrap();
        assert_eq!(empty, StartupRetentionResult::default());
        cleanup(empty_pool, empty_path).await;
        cleanup(pool, path).await;
    }
}
