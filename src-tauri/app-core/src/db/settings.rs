//! Typed `app_settings` store (migration 5) + one-time legacy state import.
//!
//! Keys are canonical strings (see [`keys`]); every write is validated against
//! the key's schema before it reaches SQLite, and `settings_snapshot` fills in
//! defaults for keys that have never been written. Non-secret only: provider
//! API keys live in the OS credential store (AI01/STT01).
//!
//! `aec_enabled` decision (F06): moved into this store under the canonical key
//! `aec_enabled` (the legacy localStorage key `hyperly.aec.enabled` is mapped
//! by the importer). It is exposed in the snapshot, so the gateway/audio code
//! can read it from Rust without a bootstrap special case.
//!
//! Theme, transparency, overlay size and cursor appearance are deliberately
//! NOT migrated (cosmetic UI prefs stay local in the WebView).

use std::collections::BTreeMap;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{Row, SqlitePool};

use super::{invalid_input, map_storage_error};
use crate::AppError;

/// Canonical `app_settings.key` values.
pub mod keys {
    pub const SYSTEM_PROMPT: &str = "system_prompt";
    pub const SELECTED_SYSTEM_PROMPT_ID: &str = "selected_system_prompt_id";
    pub const PERSONAL_CONTEXT: &str = "personal_context";
    pub const INTERVIEW_CONTEXT_ENABLED: &str = "interview_context_enabled";
    pub const RESPONSE_SETTINGS: &str = "response_settings";
    pub const SCREENSHOT_CONFIG: &str = "screenshot_config";
    pub const SELECTED_AUDIO_DEVICES: &str = "selected_audio_devices";
    pub const VAD_CONFIG: &str = "vad_config";
    pub const LISTEN_MODE: &str = "system_audio_listen_mode";
    pub const CAPTURE_BEHAVIOR: &str = "system_audio_capture_behavior";
    pub const QUICK_ACTIONS: &str = "system_audio_quick_actions";
    pub const MIC_WITH_SYSTEM: &str = "listen_mic_with_system";
    pub const SHORTCUTS: &str = "shortcuts";
    pub const VISION_OVERRIDES: &str = "ai_provider_vision_overrides";
    pub const AI_PROVIDER_VARIABLES: &str = "ai_provider_variables";
    pub const STT_PROVIDER_VARIABLES: &str = "stt_provider_variables";
    pub const SELECTED_AI_PROVIDER: &str = "curl_selected_ai_provider";
    pub const SELECTED_STT_PROVIDER: &str = "curl_selected_stt_provider";
    pub const MIC_CONSENT: &str = "mic_consent";
    pub const AEC_ENABLED: &str = "aec_enabled";
    /// Internal marker: the legacy import has run (not part of the snapshot).
    pub const LEGACY_IMPORT_VERSION: &str = "legacy_import_version";
}

/// Every public setting key (used by the snapshot).
pub const SETTING_KEYS: [&str; 20] = [
    keys::SYSTEM_PROMPT,
    keys::SELECTED_SYSTEM_PROMPT_ID,
    keys::PERSONAL_CONTEXT,
    keys::INTERVIEW_CONTEXT_ENABLED,
    keys::RESPONSE_SETTINGS,
    keys::SCREENSHOT_CONFIG,
    keys::SELECTED_AUDIO_DEVICES,
    keys::VAD_CONFIG,
    keys::LISTEN_MODE,
    keys::CAPTURE_BEHAVIOR,
    keys::QUICK_ACTIONS,
    keys::MIC_WITH_SYSTEM,
    keys::SHORTCUTS,
    keys::VISION_OVERRIDES,
    keys::AI_PROVIDER_VARIABLES,
    keys::STT_PROVIDER_VARIABLES,
    keys::SELECTED_AI_PROVIDER,
    keys::SELECTED_STT_PROVIDER,
    keys::MIC_CONSENT,
    keys::AEC_ENABLED,
];

/// Current legacy-import version. Bump when the import contract changes.
pub const LEGACY_IMPORT_VERSION: i64 = 1;

const DEFAULT_SYSTEM_PROMPT: &str =
    "You are a helpful AI assistant. Be concise, accurate, and friendly in your responses";

const LISTEN_MODES: [&str; 6] = [
    "auto",
    "general",
    "interview",
    "coding",
    "translate",
    "meeting",
];
const CAPTURE_BEHAVIORS: [&str; 3] = ["auto", "manual", "questions"];
const RESPONSE_LENGTHS: [&str; 3] = ["short", "medium", "auto"];
const SCREENSHOT_MODES: [&str; 2] = ["auto", "manual"];

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Non-secret settings snapshot: canonical key -> JSON value (defaults filled).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsSnapshot {
    pub values: BTreeMap<String, Value>,
}

/// Legacy localStorage payload: raw key -> raw string exactly as stored.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LegacyStateImport {
    pub entries: BTreeMap<String, String>,
}

/// Result of [`import_legacy_state`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyImportReport {
    pub version: i64,
    pub already_imported: bool,
    /// Canonical settings keys imported by this call.
    pub imported: Vec<String>,
    /// Legacy keys whose value could not be parsed/validated (skipped).
    pub skipped: Vec<String>,
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

fn expect_string(key: &str, value: &Value) -> Result<(), AppError> {
    if value.is_string() {
        Ok(())
    } else {
        Err(invalid_input(format!("setting '{key}' must be a string")))
    }
}

fn expect_bool(key: &str, value: &Value) -> Result<(), AppError> {
    if value.is_boolean() {
        Ok(())
    } else {
        Err(invalid_input(format!("setting '{key}' must be a boolean")))
    }
}

fn expect_one_of(key: &str, value: &Value, allowed: &[&str]) -> Result<(), AppError> {
    match value.as_str() {
        Some(text) if allowed.contains(&text) => Ok(()),
        _ => Err(invalid_input(format!(
            "setting '{key}' must be one of: {}",
            allowed.join(", ")
        ))),
    }
}

fn validate_response_settings(value: &Value) -> Result<(), AppError> {
    let Some(object) = value.as_object() else {
        return Err(invalid_input(
            "setting 'response_settings' must be an object",
        ));
    };
    if let Some(length) = object.get("responseLength") {
        expect_one_of(
            "response_settings.responseLength",
            length,
            &RESPONSE_LENGTHS,
        )?;
    }
    if let Some(language) = object.get("language") {
        if !language.is_string() {
            return Err(invalid_input(
                "setting 'response_settings.language' must be a string",
            ));
        }
    }
    if let Some(auto_scroll) = object.get("autoScroll") {
        if !auto_scroll.is_boolean() {
            return Err(invalid_input(
                "setting 'response_settings.autoScroll' must be a boolean",
            ));
        }
    }
    Ok(())
}

fn validate_screenshot_config(value: &Value) -> Result<(), AppError> {
    let Some(object) = value.as_object() else {
        return Err(invalid_input(
            "setting 'screenshot_config' must be an object",
        ));
    };
    if let Some(mode) = object.get("mode") {
        expect_one_of("screenshot_config.mode", mode, &SCREENSHOT_MODES)?;
    }
    if let Some(auto_prompt) = object.get("autoPrompt") {
        if !auto_prompt.is_string() {
            return Err(invalid_input(
                "setting 'screenshot_config.autoPrompt' must be a string",
            ));
        }
    }
    if let Some(enabled) = object.get("enabled") {
        if !enabled.is_boolean() {
            return Err(invalid_input(
                "setting 'screenshot_config.enabled' must be a boolean",
            ));
        }
    }
    Ok(())
}

fn validate_audio_devices(value: &Value) -> Result<(), AppError> {
    let Some(object) = value.as_object() else {
        return Err(invalid_input(
            "setting 'selected_audio_devices' must be an object",
        ));
    };
    for field in ["input", "output"] {
        let Some(device) = object.get(field) else {
            return Err(invalid_input(format!(
                "setting 'selected_audio_devices.{field}' is required"
            )));
        };
        let Some(device_obj) = device.as_object() else {
            return Err(invalid_input(format!(
                "setting 'selected_audio_devices.{field}' must be an object"
            )));
        };
        for key in ["id", "name"] {
            match device_obj.get(key) {
                Some(value) if value.is_string() => {}
                _ => {
                    return Err(invalid_input(format!(
                        "setting 'selected_audio_devices.{field}.{key}' must be a string"
                    )))
                }
            }
        }
    }
    Ok(())
}

fn validate_vad_config(value: &Value) -> Result<(), AppError> {
    let Some(object) = value.as_object() else {
        return Err(invalid_input("setting 'vad_config' must be an object"));
    };
    if let Some(enabled) = object.get("enabled") {
        if !enabled.is_boolean() {
            return Err(invalid_input(
                "setting 'vad_config.enabled' must be a boolean",
            ));
        }
    }
    for (key, max) in [
        ("hop_size", f64::INFINITY),
        ("sensitivity_rms", 1.0),
        ("voice_sensitivity", 1.0),
        ("silence_chunks", f64::INFINITY),
        ("min_speech_chunks", f64::INFINITY),
        ("pre_speech_chunks", f64::INFINITY),
        ("noise_gate_threshold", 1.0),
        ("max_recording_duration_secs", 3600.0),
    ] {
        let Some(field) = object.get(key) else {
            continue;
        };
        let Some(number) = field.as_f64() else {
            return Err(invalid_input(format!(
                "setting 'vad_config.{key}' must be a number"
            )));
        };
        if !number.is_finite() || number < 0.0 || number > max {
            return Err(invalid_input(format!(
                "setting 'vad_config.{key}' is out of range"
            )));
        }
    }
    Ok(())
}

fn validate_shortcuts(value: &Value) -> Result<(), AppError> {
    let Some(object) = value.as_object() else {
        return Err(invalid_input("setting 'shortcuts' must be an object"));
    };
    let Some(bindings) = object.get("bindings") else {
        return Ok(());
    };
    let Some(bindings) = bindings.as_object() else {
        return Err(invalid_input(
            "setting 'shortcuts.bindings' must be an object",
        ));
    };
    for (action, binding) in bindings {
        let Some(binding_obj) = binding.as_object() else {
            return Err(invalid_input(format!(
                "shortcut '{action}' must be an object"
            )));
        };
        match binding_obj.get("key") {
            Some(value) if value.is_string() => {}
            _ => {
                return Err(invalid_input(format!(
                    "shortcut '{action}.key' must be a string"
                )))
            }
        }
        match binding_obj.get("enabled") {
            Some(value) if value.is_boolean() => {}
            _ => {
                return Err(invalid_input(format!(
                    "shortcut '{action}.enabled' must be a boolean"
                )))
            }
        }
    }
    Ok(())
}

fn validate_string_map_of_bool(key: &str, value: &Value) -> Result<(), AppError> {
    let Some(object) = value.as_object() else {
        return Err(invalid_input(format!("setting '{key}' must be an object")));
    };
    for (entry, flag) in object {
        if !flag.is_boolean() {
            return Err(invalid_input(format!(
                "setting '{key}.{entry}' must be a boolean"
            )));
        }
    }
    Ok(())
}

fn validate_provider_variables(key: &str, value: &Value) -> Result<(), AppError> {
    let Some(object) = value.as_object() else {
        return Err(invalid_input(format!("setting '{key}' must be an object")));
    };
    for (provider_id, vars) in object {
        let Some(vars_obj) = vars.as_object() else {
            return Err(invalid_input(format!(
                "setting '{key}.{provider_id}' must be an object"
            )));
        };
        for (name, var) in vars_obj {
            if !var.is_string() {
                return Err(invalid_input(format!(
                    "setting '{key}.{provider_id}.{name}' must be a string"
                )));
            }
        }
    }
    Ok(())
}

/// Validate a value for a known setting key.
pub fn validate_setting(key: &str, value: &Value) -> Result<(), AppError> {
    match key {
        keys::SYSTEM_PROMPT | keys::PERSONAL_CONTEXT => expect_string(key, value),
        keys::SELECTED_SYSTEM_PROMPT_ID => {
            if value.is_string() || value.is_number() || value.is_null() {
                Ok(())
            } else {
                Err(invalid_input(
                    "setting 'selected_system_prompt_id' must be a string, number or null",
                ))
            }
        }
        keys::INTERVIEW_CONTEXT_ENABLED
        | keys::MIC_WITH_SYSTEM
        | keys::MIC_CONSENT
        | keys::AEC_ENABLED => expect_bool(key, value),
        keys::RESPONSE_SETTINGS => validate_response_settings(value),
        keys::SCREENSHOT_CONFIG => validate_screenshot_config(value),
        keys::SELECTED_AUDIO_DEVICES => validate_audio_devices(value),
        keys::VAD_CONFIG => validate_vad_config(value),
        keys::LISTEN_MODE => expect_one_of(key, value, &LISTEN_MODES),
        keys::CAPTURE_BEHAVIOR => expect_one_of(key, value, &CAPTURE_BEHAVIORS),
        keys::QUICK_ACTIONS => match value.as_array() {
            Some(items) if items.iter().all(Value::is_string) => Ok(()),
            _ => Err(invalid_input(
                "setting 'system_audio_quick_actions' must be an array of strings",
            )),
        },
        keys::SHORTCUTS => validate_shortcuts(value),
        keys::VISION_OVERRIDES => validate_string_map_of_bool(key, value),
        keys::AI_PROVIDER_VARIABLES | keys::STT_PROVIDER_VARIABLES => {
            validate_provider_variables(key, value)
        }
        keys::SELECTED_AI_PROVIDER | keys::SELECTED_STT_PROVIDER => expect_string(key, value),
        _ => Err(invalid_input(format!("Unknown setting key '{key}'"))),
    }
}

/// Default value for a known setting key.
pub fn default_value(key: &str) -> Option<Value> {
    let value = match key {
        keys::SYSTEM_PROMPT => serde_json::json!(DEFAULT_SYSTEM_PROMPT),
        keys::SELECTED_SYSTEM_PROMPT_ID => Value::Null,
        keys::PERSONAL_CONTEXT => serde_json::json!(""),
        keys::INTERVIEW_CONTEXT_ENABLED => serde_json::json!(true),
        keys::RESPONSE_SETTINGS => serde_json::json!({
            "responseLength": "auto",
            "language": "english",
            "autoScroll": true
        }),
        keys::SCREENSHOT_CONFIG => serde_json::json!({
            "mode": "auto",
            "autoPrompt": "",
            "enabled": true
        }),
        keys::SELECTED_AUDIO_DEVICES => serde_json::json!({
            "input": {"id": "", "name": ""},
            "output": {"id": "", "name": ""}
        }),
        keys::VAD_CONFIG => serde_json::json!({
            "enabled": true,
            "hop_size": 1024,
            "sensitivity_rms": 0.012,
            "voice_sensitivity": 0.5,
            "silence_chunks": 141,
            "min_speech_chunks": 7,
            "pre_speech_chunks": 12,
            "noise_gate_threshold": 0.003,
            "max_recording_duration_secs": 180
        }),
        keys::LISTEN_MODE => serde_json::json!("auto"),
        keys::CAPTURE_BEHAVIOR => serde_json::json!("auto"),
        keys::QUICK_ACTIONS => serde_json::json!([
            "What should I say?",
            "Follow-up questions",
            "Fact-check",
            "Recap"
        ]),
        keys::MIC_WITH_SYSTEM => serde_json::json!(false),
        keys::SHORTCUTS => serde_json::json!({}),
        keys::VISION_OVERRIDES => serde_json::json!({}),
        keys::AI_PROVIDER_VARIABLES => serde_json::json!({}),
        keys::STT_PROVIDER_VARIABLES => serde_json::json!({}),
        keys::SELECTED_AI_PROVIDER => serde_json::json!(""),
        keys::SELECTED_STT_PROVIDER => serde_json::json!(""),
        keys::MIC_CONSENT => serde_json::json!(false),
        keys::AEC_ENABLED => serde_json::json!(true),
        _ => return None,
    };
    Some(value)
}

// ---------------------------------------------------------------------------
// Store operations
// ---------------------------------------------------------------------------

fn ensure_known_key(key: &str) -> Result<(), AppError> {
    if key == keys::LEGACY_IMPORT_VERSION || SETTING_KEYS.contains(&key) {
        Ok(())
    } else {
        Err(invalid_input(format!("Unknown setting key '{key}'")))
    }
}

pub async fn get_setting(pool: &SqlitePool, key: &str) -> Result<Option<Value>, AppError> {
    ensure_known_key(key)?;
    let row = sqlx::query("SELECT value_json FROM app_settings WHERE key = ?")
        .bind(key)
        .fetch_optional(pool)
        .await
        .map_err(|e| map_storage_error("read setting", e))?;
    match row {
        None => Ok(None),
        Some(row) => {
            let raw: String = row
                .try_get("value_json")
                .map_err(|e| map_storage_error("read setting value", e))?;
            serde_json::from_str::<Value>(&raw).map(Some).map_err(|e| {
                AppError::new(
                    crate::ErrorCode::Storage,
                    format!("stored setting '{key}' is not valid JSON: {e}"),
                )
            })
        }
    }
}

async fn upsert_setting(
    executor: &mut sqlx::SqliteConnection,
    key: &str,
    value: &Value,
    updated_at: i64,
    overwrite: bool,
) -> Result<(), AppError> {
    let raw = serde_json::to_string(value)
        .map_err(|e| invalid_input(format!("setting '{key}' could not be serialised: {e}")))?;
    let sql = if overwrite {
        "INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?) \
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at"
    } else {
        "INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?) \
         ON CONFLICT(key) DO NOTHING"
    };
    sqlx::query(sql)
        .bind(key)
        .bind(raw)
        .bind(updated_at)
        .execute(executor)
        .await
        .map_err(|e| map_storage_error("write setting", e))?;
    Ok(())
}

/// Validate and write one setting (upsert).
pub async fn set_setting(pool: &SqlitePool, key: &str, value: &Value) -> Result<(), AppError> {
    ensure_known_key(key)?;
    validate_setting(key, value)?;
    let mut connection = pool
        .acquire()
        .await
        .map_err(|e| map_storage_error("acquire connection", e))?;
    upsert_setting(&mut connection, key, value, now_ms(), true).await
}

/// Delete a setting row so the key falls back to its default.
pub async fn reset_setting(pool: &SqlitePool, key: &str) -> Result<(), AppError> {
    ensure_known_key(key)?;
    sqlx::query("DELETE FROM app_settings WHERE key = ?")
        .bind(key)
        .execute(pool)
        .await
        .map_err(|e| map_storage_error("reset setting", e))?;
    Ok(())
}

/// The full non-secret settings snapshot (defaults filled in).
pub async fn settings_snapshot(pool: &SqlitePool) -> Result<SettingsSnapshot, AppError> {
    let rows = sqlx::query("SELECT key, value_json FROM app_settings")
        .fetch_all(pool)
        .await
        .map_err(|e| map_storage_error("read settings", e))?;

    let mut stored: BTreeMap<String, Value> = BTreeMap::new();
    for row in rows {
        let key: String = row
            .try_get("key")
            .map_err(|e| map_storage_error("read setting key", e))?;
        let raw: String = row
            .try_get("value_json")
            .map_err(|e| map_storage_error("read setting value", e))?;
        match serde_json::from_str::<Value>(&raw) {
            Ok(value) => {
                stored.insert(key, value);
            }
            Err(error) => {
                eprintln!("[settings] stored setting '{key}' is corrupt; using default ({error})");
            }
        }
    }

    let mut values = BTreeMap::new();
    for key in SETTING_KEYS {
        let value = stored
            .get(key)
            .cloned()
            .or_else(|| default_value(key))
            .unwrap_or(Value::Null);
        values.insert(key.to_string(), value);
    }
    Ok(SettingsSnapshot { values })
}

/// Delete all dead-letter audio rows (explicit user control).
pub async fn clear_dead_letter_audio(pool: &SqlitePool) -> Result<u64, AppError> {
    let result = sqlx::query("DELETE FROM transcript_dead_letter_audio")
        .execute(pool)
        .await
        .map_err(|e| map_storage_error("clear dead-letter audio", e))?;
    Ok(result.rows_affected())
}

// ---------------------------------------------------------------------------
// Legacy state import
// ---------------------------------------------------------------------------

/// Map a legacy localStorage key to its canonical settings key.
fn map_legacy_key(legacy_key: &str) -> Option<&'static str> {
    let canonical = match legacy_key {
        "system_prompt" => keys::SYSTEM_PROMPT,
        "selected_system_prompt_id" => keys::SELECTED_SYSTEM_PROMPT_ID,
        "personal_context" => keys::PERSONAL_CONTEXT,
        "interview_context_enabled" => keys::INTERVIEW_CONTEXT_ENABLED,
        "response_settings" => keys::RESPONSE_SETTINGS,
        "screenshot_config" => keys::SCREENSHOT_CONFIG,
        "selected_audio_devices" => keys::SELECTED_AUDIO_DEVICES,
        "vad_config" => keys::VAD_CONFIG,
        "system_audio_listen_mode" => keys::LISTEN_MODE,
        "system_audio_capture_behavior" => keys::CAPTURE_BEHAVIOR,
        "system_audio_quick_actions" => keys::QUICK_ACTIONS,
        "listen_mic_with_system" => keys::MIC_WITH_SYSTEM,
        "shortcuts" => keys::SHORTCUTS,
        "ai_provider_vision_overrides" => keys::VISION_OVERRIDES,
        "ai_provider_variables" => keys::AI_PROVIDER_VARIABLES,
        "stt_provider_variables" => keys::STT_PROVIDER_VARIABLES,
        "curl_selected_ai_provider" => keys::SELECTED_AI_PROVIDER,
        "curl_selected_stt_provider" => keys::SELECTED_STT_PROVIDER,
        "mic_consent" => keys::MIC_CONSENT,
        "hyperly.aec.enabled" => keys::AEC_ENABLED,
        _ => return None,
    };
    Some(canonical)
}

fn parse_legacy_bool(raw: &str) -> Result<bool, ()> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "true" | "granted" | "1" => Ok(true),
        "false" | "denied" | "0" => Ok(false),
        _ => Err(()),
    }
}

/// Parse a raw legacy localStorage string into a typed JSON value.
fn parse_legacy_value(canonical: &str, raw: &str) -> Result<Value, ()> {
    match canonical {
        keys::INTERVIEW_CONTEXT_ENABLED
        | keys::MIC_WITH_SYSTEM
        | keys::MIC_CONSENT
        | keys::AEC_ENABLED => parse_legacy_bool(raw).map(Value::Bool),
        keys::RESPONSE_SETTINGS
        | keys::SCREENSHOT_CONFIG
        | keys::SELECTED_AUDIO_DEVICES
        | keys::SHORTCUTS
        | keys::VISION_OVERRIDES
        | keys::AI_PROVIDER_VARIABLES
        | keys::STT_PROVIDER_VARIABLES
        | keys::QUICK_ACTIONS
        | keys::VAD_CONFIG => serde_json::from_str::<Value>(raw).map_err(|_| ()),
        keys::SELECTED_SYSTEM_PROMPT_ID => {
            // Legacy stores the id as a string; a numeric string is a number.
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                Ok(Value::Null)
            } else if let Ok(number) = trimmed.parse::<i64>() {
                Ok(Value::Number(number.into()))
            } else {
                Ok(Value::String(trimmed.to_string()))
            }
        }
        _ => Ok(Value::String(raw.to_string())),
    }
}

async fn read_import_version(connection: &mut sqlx::SqliteConnection) -> Result<i64, AppError> {
    let row = sqlx::query("SELECT value_json FROM app_settings WHERE key = ?")
        .bind(keys::LEGACY_IMPORT_VERSION)
        .fetch_optional(&mut *connection)
        .await
        .map_err(|e| map_storage_error("read import version", e))?;
    let Some(row) = row else {
        return Ok(0);
    };
    let raw: String = row
        .try_get("value_json")
        .map_err(|e| map_storage_error("read import version", e))?;
    Ok(serde_json::from_str::<i64>(&raw).unwrap_or(0))
}

/// Idempotent, versioned one-time import of the legacy localStorage state.
///
/// * Runs at most once per database: after a successful run the internal
///   `legacy_import_version` marker is written in the same transaction.
/// * Corrupted entries are skipped and reported, never fatal.
/// * Existing Rust settings are never overwritten (`ON CONFLICT DO NOTHING`).
pub async fn import_legacy_state(
    pool: &SqlitePool,
    payload: &LegacyStateImport,
) -> Result<LegacyImportReport, AppError> {
    let mut tx = pool
        .begin()
        .await
        .map_err(|e| map_storage_error("start import transaction", e))?;

    let current_version = read_import_version(&mut tx).await?;
    if current_version >= LEGACY_IMPORT_VERSION {
        tx.rollback()
            .await
            .map_err(|e| map_storage_error("close import transaction", e))?;
        return Ok(LegacyImportReport {
            version: current_version,
            already_imported: true,
            imported: vec![],
            skipped: vec![],
        });
    }

    let mut imported = Vec::new();
    let mut skipped = Vec::new();
    for (legacy_key, raw) in &payload.entries {
        let Some(canonical) = map_legacy_key(legacy_key) else {
            continue;
        };
        let value = match parse_legacy_value(canonical, raw) {
            Ok(value) => value,
            Err(()) => {
                skipped.push(legacy_key.clone());
                continue;
            }
        };
        if validate_setting(canonical, &value).is_err() {
            skipped.push(legacy_key.clone());
            continue;
        }
        let before = sqlx::query("SELECT 1 FROM app_settings WHERE key = ?")
            .bind(canonical)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| map_storage_error("check setting", e))?;
        if before.is_some() {
            continue;
        }
        upsert_setting(&mut tx, canonical, &value, now_ms(), false).await?;
        imported.push(canonical.to_string());
    }

    let version_value = Value::from(LEGACY_IMPORT_VERSION);
    upsert_setting(
        &mut tx,
        keys::LEGACY_IMPORT_VERSION,
        &version_value,
        now_ms(),
        true,
    )
    .await?;

    tx.commit()
        .await
        .map_err(|e| map_storage_error("commit import", e))?;

    Ok(LegacyImportReport {
        version: LEGACY_IMPORT_VERSION,
        already_imported: false,
        imported,
        skipped,
    })
}

#[cfg(test)]
mod tests;
