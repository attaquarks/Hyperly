-- Migration 5 (F03): Rust-owned app settings + custom provider metadata.
--
-- NON-DESTRUCTIVE: only CREATEs two new tables and their index. It never
-- touches conversations, messages, system_prompts, transcript_events or
-- transcript_dead_letter_audio, so existing history survives untouched.
--
-- Secrets are NOT stored here: provider API keys live in the OS credential
-- store (AI01/STT01). `providers.variables_json` holds non-secret variables
-- only; `template_json` holds the structured request template.
CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS providers (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK(kind IN ('ai', 'stt')),
    name TEXT NOT NULL,
    is_custom INTEGER NOT NULL DEFAULT 1,
    template_json TEXT,
    variables_json TEXT NOT NULL DEFAULT '{}',
    supports_images INTEGER,
    streaming INTEGER NOT NULL DEFAULT 0,
    needs_reentry INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_providers_kind ON providers(kind);
