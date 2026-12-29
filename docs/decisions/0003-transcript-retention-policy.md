# 0003 — Transcript retention policy

- **Status:** Accepted
- **Date:** 2026-12-29
- **Scope:** `src-tauri/app-core/src/db/transcripts.rs`,
  `src-tauri/app-core/src/db/conversations.rs`,
  `src-tauri/src/db/migrations/transcript-events.sql`,
  `src-tauri/src/db/commands.rs`, `scripts/transcript-store-check.ts`

## Context

Durable transcript events are written before the AI is called so a crash or
provider failure cannot silently drop speech; failed utterances become
dead-letter audio for recovery. Without bounds, orphan sessions or a long
provider outage could grow the local SQLite database forever. Deleting old
orphans must not touch user-owned conversation history, and a cap on dead-letter
audio must not erase audio attached to a saved conversation.

## Decision

- Migration 3 adds `transcript_events` (with `source` and nullable
  `speaker_label` kept separate, plus `conversation_id` foreign key
  `ON DELETE SET NULL`) and `transcript_dead_letter_audio` (base64 WAV, attempts,
  error, created_at). Rows with `conversation_id IS NULL` are **orphans**; rows
  with a conversation id are **conversation-owned**.
- **90-day orphan retention** (`ORPHAN_RETENTION_DAYS = 90`): pruning deletes
  only rows where `conversation_id IS NULL` and `created_at < now - 90 days`,
  for both transcript events and dead-letter audio. Conversation-owned rows are
  never age-pruned.
- **Dead-letter cap** (`MAX_DEAD_LETTERS = 20`): only **unsaved orphan**
  dead-letter audio is capped, keeping the newest 20 orphan rows (ordered by
  id). Conversation-owned dead-letter audio is exempt and stays until its
  conversation is deleted. A non-positive cap passed to the repository falls
  back to 20 rather than deleting everything.
- **Deletion semantics:** deleting a conversation removes its owned dead-letter
  audio and conversation rows in the same transaction; transcript events whose
  conversation disappears become orphans via `ON DELETE SET NULL` and then
  follow the orphan retention rule. Deleting all conversations removes all
  conversation-owned dead-letter audio but leaves existing orphans. The
  explicit "clear dead-letter audio" user control (`settings_clear_dead_letter_audio`)
  clears the dead-letter table; `transcript_prune_orphans` exposes the orphan
  retention operation manually.
- **Startup retention:** app startup spawns a best-effort pass
  (`run_startup_retention`) that prunes expired orphans, then enforces the
  20-row orphan overflow cap, logging counts and never panicking if the SQL
  pool is absent. All transcript state is owned by the Rust repository; the JS
  transcript adapter delegates to Rust commands (the pure TS store is
  test-only).

## Consequences

- Orphan data is bounded by age and by the 20-row dead-letter cap; saved
  conversation data is only removed when the user deletes that conversation or
  clears dead-letter audio.
- User-facing copy for clearing dead-letter audio must be explicit about
  deleting recoverable failed-transcription audio.
- Retention is not a backup: deleted rows/audio are gone; no divergent
  OCR-only or WebView-side store may bypass this lifecycle.

## Verification / open items

- Rust unit tests in `db/transcripts.rs` cover orphan-only age pruning,
  orphan-only overflow cap (owned rows preserved), conversation deletion
  removing owned dead-letter audio while keeping orphans, and startup retention
  order; `db/conversations.rs` tests cover conversation deletion.
- `scripts/transcript-store-check.ts` drives the real migration/repository
  against a copied database, checks non-destructive migration and retention
  invariants.
- Residual: startup retention has unit/guard coverage but no real-app boot E2E
  assertion yet; add one during V01 if boot retention is to be claimed as
  E2E-verified.
