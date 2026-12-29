//! Legacy STT provider import (STT01). Secrets move to the OS credential store;
//! provider rows keep only non-secret profile JSON. Idempotent via app_settings.

use std::collections::BTreeMap;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{Row, SqlitePool};

use super::batch::{parse_stt_curl, SttBatchProfileInput};
use super::stream::{SttCustomStreamConfig, SttStreamDraft};
use super::{
    profile_origin, stt_profile_variables, STT_AUTO_DETECT_VAR_KEY,
};
use crate::db::providers::{self, ProviderRow};
use crate::error::AppError;
use crate::secrets::{self, SecretStore};

pub const LEGACY_STT_IMPORT_VERSION: i64 = 1;
const IMPORT_VERSION_KEY: &str = "legacy_stt_import_version";

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LegacySttImport {
    pub custom_speech_providers: Option<String>,
    pub stt_provider_variables: Option<String>,
    pub selected_stt_provider: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacySttReport {
    pub version: i64,
    pub already_imported: bool,
    pub imported: Vec<String>,
    pub skipped: Vec<String>,
    pub needs_reentry: Vec<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct LegacySttProvider {
    id: Option<String>,
    name: Option<String>,
    curl: String,
    response_content_path: Option<String>,
    byok: Option<LegacySttByok>,
    custom_stt: Option<LegacyCustomStt>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct LegacySttByok {
    base_url: Option<String>,
    api_key: Option<String>,
    model: Option<String>,
    protocol: Option<String>,
    auto_detect_language: Option<bool>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct LegacyCustomStt {
    auto_detect_language: Option<bool>,
    streaming: Option<LegacyStreamSettings>,
    batch: Option<LegacyBatchSettings>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct LegacyBatchSettings {
    enabled: bool,
    url: String,
    api_key: String,
    model: String,
    auth_type: String,
    auth_header: String,
    auth_prefix: String,
    query_params: String,
    extra_headers: String,
    body_type: String,
    audio_field: String,
    extra_fields: String,
    json_template: String,
    response_type: String,
    response_text_path: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct LegacyStreamSettings {
    enabled: bool,
    url: String,
    api_key: String,
    model: String,
    auth_type: String,
    auth_header: String,
    auth_prefix: String,
    query_params: String,
    extra_headers: String,
    audio_encoding: String,
    sample_rate: u32,
    frame_type: String,
    audio_template: String,
    init_message: String,
    init_after_marker: String,
    start_message: String,
    commit_message: String,
    wait_for_ready: bool,
    ready_marker: String,
    partial_accumulate: bool,
    partial_event_field: String,
    partial_event_value: String,
    partial_text_path: String,
    final_event_field: String,
    final_event_value: String,
    final_text_path: String,
    error_text_path: String,
}

impl LegacyStreamSettings {
    fn into_draft(self, id: &str, key: Option<String>) -> SttStreamDraft {
        SttStreamDraft {
            provider_id: Some(id.to_string()),
            protocol: Some("custom".to_string()),
            base_url: self.url,
            api_key: key,
            model: self.model,
            custom: Some(SttCustomStreamConfig {
                auth_type: self.auth_type,
                auth_header: self.auth_header,
                auth_prefix: self.auth_prefix,
                query_params: self.query_params,
                extra_headers: self.extra_headers,
                audio_encoding: self.audio_encoding,
                sample_rate: self.sample_rate,
                frame_type: self.frame_type,
                audio_template: self.audio_template,
                init_message: self.init_message,
                init_after_marker: self.init_after_marker,
                start_message: self.start_message,
                commit_message: self.commit_message,
                wait_for_ready: self.wait_for_ready,
                ready_marker: self.ready_marker,
                partial_accumulate: self.partial_accumulate,
                partial_event_field: self.partial_event_field,
                partial_event_value: self.partial_event_value,
                partial_text_path: self.partial_text_path,
                final_event_field: self.final_event_field,
                final_event_value: self.final_event_value,
                final_text_path: self.final_text_path,
                error_text_path: self.error_text_path,
            }),
            ..Default::default()
        }
    }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

async fn read_import_version(pool: &SqlitePool) -> Result<i64, AppError> {
    let row = sqlx::query("SELECT value_json FROM app_settings WHERE key = ?")
        .bind(IMPORT_VERSION_KEY)
        .fetch_optional(pool)
        .await
        .map_err(|e| crate::db::map_storage_error("read STT import version", e))?;
    let Some(row) = row else {
        return Ok(0);
    };
    let raw: String = row
        .try_get("value_json")
        .map_err(|e| crate::db::map_storage_error("read STT import version", e))?;
    Ok(serde_json::from_str::<i64>(&raw).unwrap_or(0))
}

async fn write_import_version(pool: &SqlitePool, version: i64) -> Result<(), AppError> {
    let value = serde_json::to_string(&version).unwrap_or_else(|_| version.to_string());
    sqlx::query(
        "INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?) \
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
    )
    .bind(IMPORT_VERSION_KEY)
    .bind(value)
    .bind(now_ms())
    .execute(pool)
    .await
    .map_err(|e| crate::db::map_storage_error("write STT import version", e))?;
    Ok(())
}

fn parse_variables(raw: Option<&str>) -> BTreeMap<String, BTreeMap<String, String>> {
    let Some(raw) = raw.map(str::trim).filter(|raw| !raw.is_empty()) else {
        return BTreeMap::new();
    };
    serde_json::from_str::<BTreeMap<String, BTreeMap<String, String>>>(raw).unwrap_or_default()
}

fn var_for(map: &BTreeMap<String, String>, keys: &[&str]) -> Option<String> {
    for key in keys {
        if let Some(value) = map
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case(key))
            .map(|(_, value)| value.trim())
            .filter(|value| !value.is_empty())
        {
            return Some(value.to_string());
        }
    }
    None
}

fn clean_secret_candidate(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains("{{") || trimmed.contains('*') {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn legacy_language(vars: &BTreeMap<String, String>) -> String {
    if var_for(vars, &["stt_language_mode"]).as_deref() == Some("auto") {
        return String::new();
    }
    var_for(vars, &["stt_language", "language"]).unwrap_or_default()
}

fn batch_profile_from_draft(
    legacy: &LegacySttProvider,
    vars: &BTreeMap<String, String>,
) -> Result<Option<SttBatchProfileInput>, AppError> {
    if let Some(batch) = legacy.custom_stt.as_ref().and_then(|c| c.batch.as_ref()) {
        if batch.enabled || !batch.url.trim().is_empty() || !batch.json_template.trim().is_empty() {
            let mut profile = SttBatchProfileInput {
                url: batch.url.clone(),
                api_key: batch.api_key.clone(),
                model: batch.model.clone(),
                auth_type: batch.auth_type.clone(),
                auth_header: batch.auth_header.clone(),
                auth_prefix: batch.auth_prefix.clone(),
                query_params: batch.query_params.clone(),
                extra_headers: batch.extra_headers.clone(),
                body_type: batch.body_type.clone(),
                audio_field: batch.audio_field.clone(),
                extra_fields: batch.extra_fields.clone(),
                json_template: batch.json_template.clone(),
                response_type: batch.response_type.clone(),
                response_text_path: batch.response_text_path.clone(),
                language: legacy_language(vars),
                prompt: var_for(vars, &["prompt"]).unwrap_or_default(),
            };
            if profile.model.is_empty() {
                profile.model = var_for(vars, &["model"]).unwrap_or_default();
            }
            if profile.api_key.is_empty() {
                profile.api_key = var_for(vars, &["api_key", "apikey", "key"]).unwrap_or_default();
            }
            return Ok(Some(profile));
        }
    }

    if !legacy.curl.trim().is_empty() {
        let mut profile = parse_stt_curl(&legacy.curl)?;
        if profile.model.is_empty() {
            profile.model = var_for(vars, &["model"]).unwrap_or_default();
        }
        if profile.language.is_empty() {
            profile.language = legacy_language(vars);
        }
        if profile.api_key.is_empty() || profile.api_key.contains("{{") {
            profile.api_key = var_for(vars, &["api_key", "apikey", "key"]).unwrap_or_default();
        }
        if profile.response_text_path.is_empty() {
            if let Some(path) = legacy.response_content_path.as_deref() {
                profile.response_text_path = path.to_string();
            }
        }
        return Ok(Some(profile));
    }

    if let Some(byok) = legacy.byok.as_ref() {
        if let Some(base) = byok
            .base_url
            .as_deref()
            .map(str::trim)
            .filter(|base| !base.is_empty())
        {
            let trimmed_base = base.trim_end_matches('/');
            let url = if trimmed_base.ends_with("/audio/transcriptions") {
                trimmed_base.to_string()
            } else {
                format!("{trimmed_base}/audio/transcriptions")
            };
            let profile = SttBatchProfileInput {
                url,
                api_key: byok
                    .api_key
                    .clone()
                    .or_else(|| var_for(vars, &["api_key"]))
                    .unwrap_or_default(),
                model: byok
                    .model
                    .clone()
                    .or_else(|| var_for(vars, &["model"]))
                    .unwrap_or_default(),
                auth_type: "header".to_string(),
                auth_header: "Authorization".to_string(),
                auth_prefix: "Bearer".to_string(),
                body_type: "multipart".to_string(),
                audio_field: "file".to_string(),
                extra_fields: "model={{MODEL}}".to_string(),
                response_type: "json".to_string(),
                response_text_path: legacy
                    .response_content_path
                    .clone()
                    .unwrap_or_else(|| "text".to_string()),
                ..Default::default()
            };
            return Ok(Some(profile));
        }
    }

    Ok(None)
}

/// Clear the one-shot STT legacy import marker (test/E2E cleanup only; the
/// import itself stays idempotent and will not rewrite existing providers).
pub async fn clear_legacy_import_marker(pool: &SqlitePool) -> Result<(), AppError> {
    sqlx::query("DELETE FROM app_settings WHERE key = ?")
        .bind(IMPORT_VERSION_KEY)
        .execute(pool)
        .await
        .map_err(|e| crate::db::map_storage_error("clear STT import version", e))?;
    Ok(())
}
fn is_secret_var_name(name: &str) -> bool {
    let upper = name.to_ascii_uppercase();
    upper.contains("API_KEY")
        || upper.contains("APIKEY")
        || upper.ends_with("_KEY")
        || upper.contains("TOKEN")
        || upper.contains("SECRET")
        || upper.contains("PASSWORD")
}

fn is_credential_param(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    lower == "key"
        || lower == "api_key"
        || lower == "apikey"
        || lower == "api-key"
        || lower == "auth"
        || lower == "authorization"
        || lower.contains("token")
        || lower.contains("secret")
        || lower.contains("password")
        || lower.contains("subscription")
}

fn replace_known_key(raw: &str, known_key: Option<&str>) -> String {
    match known_key.map(str::trim).filter(|key| !key.is_empty()) {
        Some(key) if raw.contains(key) => raw.replace(key, "{{API_KEY}}"),
        _ => raw.to_string(),
    }
}

/// Scrub `key=value` query/form pairs preserving separators and structure.
fn scrub_query_params(raw: &str, known_key: Option<&str>, found: &mut Vec<String>) -> String {
    if raw.trim().is_empty() {
        return raw.to_string();
    }
    let mut out = String::new();
    for chunk in raw.split_inclusive(|c| c == '&' || c == '\n' || c == ';') {
        let line = chunk.trim_end_matches(['\n', '&', ';']);
        let suffix = &chunk[line.len()..];
        let mut scrubbed = replace_known_key(line, known_key);
        if let Some((name, value)) = scrubbed.split_once('=') {
            if is_credential_param(name) && !value.contains("{{") && !value.trim().is_empty() {
                let raw_value = line
                    .split_once('=')
                    .map(|(_, v)| v.to_string())
                    .unwrap_or_default();
                if !raw_value.trim().is_empty() && !raw_value.contains("{{") {
                    found.push(raw_value.trim().to_string());
                }
                scrubbed = format!("{}={{{{API_KEY}}}}", name.trim());
            }
        }
        out.push_str(&scrubbed);
        out.push_str(suffix);
    }
    out
}

/// Scrub header lines preserving `Name: prefix {{API_KEY}}` structure.
fn scrub_header_lines(raw: &str, known_key: Option<&str>, found: &mut Vec<String>) -> String {
    if raw.trim().is_empty() {
        return raw.to_string();
    }
    let mut out = String::new();
    for chunk in raw.split_inclusive(|c| c == '\n' || c == ';') {
        let line = chunk.trim_end_matches(['\n', ';']);
        let suffix = &chunk[line.len()..];
        let mut scrubbed = replace_known_key(line, known_key);
        if let Some((name, value)) = scrubbed.split_once(':') {
            if is_credential_param(name) && !value.contains("{{") && !value.trim().is_empty() {
                let raw_value = line
                    .split_once(':')
                    .map(|(_, v)| v.trim().to_string())
                    .unwrap_or_default();
                let trimmed = value.trim();
                let prefix = trimmed
                    .split_once(' ')
                    .map(|(p, _)| p.to_string())
                    .unwrap_or_default();
                if let Some((_, rest)) = raw_value.split_once(' ') {
                    if !rest.trim().is_empty() {
                        found.push(rest.trim().to_string());
                    }
                } else if !trimmed.is_empty() {
                    found.push(trimmed.to_string());
                }
                scrubbed = if prefix.is_empty() {
                    format!("{}: {{{{API_KEY}}}}", name.trim())
                } else {
                    format!("{}: {} {{{{API_KEY}}}}", name.trim(), prefix)
                };
            }
        }
        out.push_str(&scrubbed);
        out.push_str(suffix);
    }
    out
}

fn scrub_json_value(
    value: &mut serde_json::Value,
    known_key: Option<&str>,
    found: &mut Vec<String>,
) {
    match value {
        serde_json::Value::String(text) => {
            *text = replace_known_key(text, known_key);
        }
        serde_json::Value::Array(items) => {
            for item in items {
                scrub_json_value(item, known_key, found);
            }
        }
        serde_json::Value::Object(map) => {
            for (key, val) in map.iter_mut() {
                if is_credential_param(key) {
                    if let Some(text) = val.as_str() {
                        if !text.contains("{{") && !text.trim().is_empty() {
                            let trimmed = text.trim();
                            found.push(trimmed.to_string());
                            let scrubbed = match trimmed.split_once(' ') {
                                Some((prefix, rest))
                                    if !rest.trim().is_empty() && !rest.contains(' ') =>
                                {
                                    format!("{prefix} {{{{API_KEY}}}}")
                                }
                                _ => "{{API_KEY}}".to_string(),
                            };
                            *val = serde_json::Value::String(scrubbed);
                            continue;
                        }
                    }
                }
                scrub_json_value(val, known_key, found);
            }
        }
        _ => {}
    }
}

/// JSON-aware scrub; falls back to known-key replacement for plain text.
fn scrub_json_like(raw: &str, known_key: Option<&str>, found: &mut Vec<String>) -> String {
    if raw.trim().is_empty() {
        return raw.to_string();
    }
    match serde_json::from_str::<serde_json::Value>(raw) {
        Ok(mut value) => {
            scrub_json_value(&mut value, known_key, found);
            serde_json::to_string(&value).unwrap_or_else(|_| replace_known_key(raw, known_key))
        }
        Err(_) => replace_known_key(raw, known_key),
    }
}

pub async fn import_legacy_stt(
    pool: &SqlitePool,
    store: &dyn SecretStore,
    payload: &LegacySttImport,
) -> Result<LegacySttReport, AppError> {
    let current = read_import_version(pool).await?;
    if current >= LEGACY_STT_IMPORT_VERSION {
        return Ok(LegacySttReport {
            version: current,
            already_imported: true,
            imported: vec![],
            skipped: vec![],
            needs_reentry: vec![],
        });
    }

    let raw_providers: Vec<Value> = payload
        .custom_speech_providers
        .as_deref()
        .map(str::trim)
        .filter(|raw| !raw.is_empty())
        .and_then(|raw| serde_json::from_str::<Vec<Value>>(raw).ok())
        .unwrap_or_default();
    let legacy_vars = parse_variables(payload.stt_provider_variables.as_deref());

    let mut imported = Vec::new();
    let mut skipped = Vec::new();
    let mut needs_reentry = Vec::new();

    for (index, value) in raw_providers.iter().enumerate() {
        let legacy: LegacySttProvider = match serde_json::from_value(value.clone()) {
            Ok(parsed) => parsed,
            Err(_) => {
                skipped.push(format!("legacy-stt-{index}"));
                continue;
            }
        };
        let raw_id = legacy
            .id
            .clone()
            .filter(|id| !id.trim().is_empty())
            .unwrap_or_else(|| format!("legacy-stt-{index}"));
        let existing = providers::get_provider_row(pool, &raw_id).await?;
        if existing.as_ref().is_some_and(|row| !row.needs_reentry) {
            // Already resolved on an earlier (possibly partial) run: keep it and
            // do not block the marker/legacy cleanup for the remaining rows.
            continue;
        }
        let vars = legacy_vars.get(&raw_id).cloned().unwrap_or_default();
        let mut profile = batch_profile_from_draft(&legacy, &vars)?;

        let stream_settings = legacy
            .custom_stt
            .as_ref()
            .and_then(|c| c.streaming.as_ref())
            .filter(|s| s.enabled && !s.url.trim().is_empty())
            .cloned();

        if profile.is_none() && stream_settings.is_none() {
            skipped.push(raw_id);
            continue;
        }

        let mut key: Option<String> = None;
        if let Some(profile) = profile.as_ref() {
            key = clean_secret_candidate(&profile.api_key);
        }
        if key.is_none() {
            if let Some(stream) = stream_settings.as_ref() {
                key = clean_secret_candidate(&stream.api_key);
            }
        }
        if key.is_none() {
            key = var_for(&vars, &["api_key", "apikey", "key"]);
        }

        let stream_draft = stream_settings.map(|stream| {
            let stream_key = if key.is_some() {
                None
            } else {
                clean_secret_candidate(&stream.api_key)
            };
            let mut draft = stream.into_draft(&raw_id, stream_key);
            let language = legacy_language(&vars);
            if !language.is_empty() {
                draft.language = Some(language);
            }
            draft.prompt = var_for(&vars, &["prompt"]);
            draft
        });

        let origin = profile.as_ref().and_then(profile_origin).or_else(|| {
            stream_draft
                .as_ref()
                .and_then(|draft| crate::secrets::origin_from_url(&draft.base_url))
        });
        if let Some(origin) = origin {
            let binding = secrets::origin_binding(&origin);
            if let Some(secret) = key.as_deref() {
                secrets::write_provider_secret(store, &raw_id, secret, &binding)?;
            }
        } else if key.is_some() {
            needs_reentry.push(raw_id.clone());
        }

        let mut clean_profile = profile.take().unwrap_or_default();
        clean_profile.api_key.clear();
        // R3: scrub literal credentials from every batch/stream string field.
        let mut scrub_found: Vec<String> = Vec::new();
        let known_key = key.as_deref();
        clean_profile.query_params =
            scrub_query_params(&clean_profile.query_params, known_key, &mut scrub_found);
        clean_profile.extra_headers =
            scrub_header_lines(&clean_profile.extra_headers, known_key, &mut scrub_found);
        clean_profile.extra_fields =
            scrub_query_params(&clean_profile.extra_fields, known_key, &mut scrub_found);
        clean_profile.json_template =
            scrub_json_like(&clean_profile.json_template, known_key, &mut scrub_found);
        let mut stream_draft = stream_draft;
        if let Some(draft) = stream_draft.as_mut() {
            draft.api_key = None;
            if let Some(custom) = draft.custom.as_mut() {
                custom.query_params =
                    scrub_query_params(&custom.query_params, known_key, &mut scrub_found);
                custom.extra_headers =
                    scrub_header_lines(&custom.extra_headers, known_key, &mut scrub_found);
                custom.audio_template =
                    scrub_json_like(&custom.audio_template, known_key, &mut scrub_found);
                custom.init_message =
                    scrub_json_like(&custom.init_message, known_key, &mut scrub_found);
                custom.start_message =
                    scrub_json_like(&custom.start_message, known_key, &mut scrub_found);
                custom.commit_message =
                    scrub_json_like(&custom.commit_message, known_key, &mut scrub_found);
            }
        }
        for extra in scrub_found {
            let known = known_key.unwrap_or("");
            let same_as_known =
                !known.is_empty() && (extra.as_str() == known || extra.ends_with(known));
            if !same_as_known && !extra.contains("{{API_KEY}}") {
                // Additional literal credentials discovered: force re-entry.
                if !needs_reentry.contains(&raw_id) {
                    needs_reentry.push(raw_id.clone());
                }
            }
        }
        let mut variables = stt_profile_variables(&clean_profile, stream_draft.as_ref());
        if let Some(auto_detect) = legacy
            .custom_stt
            .as_ref()
            .and_then(|custom| custom.auto_detect_language)
            .or_else(|| legacy.byok.as_ref().and_then(|byok| byok.auto_detect_language))
        {
            variables.insert(
                STT_AUTO_DETECT_VAR_KEY.to_string(),
                auto_detect.to_string(),
            );
        }
        let row_needs_reentry = key.is_none() || needs_reentry.contains(&raw_id);
        let row = ProviderRow {
            id: raw_id.clone(),
            kind: "stt".to_string(),
            name: legacy
                .name
                .clone()
                .filter(|name| !name.trim().is_empty())
                .unwrap_or_else(|| raw_id.clone()),
            is_custom: true,
            template: None,
            variables,
            supports_images: None,
            streaming: stream_draft.is_some(),
            needs_reentry: row_needs_reentry,
            created_at: now_ms(),
            updated_at: now_ms(),
        };
        let overwrite = existing.is_some();
        providers::upsert_provider_row(pool, &row, overwrite).await?;
        imported.push(raw_id);
    }

    // Legacy built-in providers (e.g. deepgram-stt/groq) only appeared in the
    // old variable map, not in the custom provider list. Migrate their
    // non-secret variables and origin-bound key so removing localStorage cannot
    // lose them, and so the new Rust provider store can serve them.
    let registry = crate::registry::Registry::builtin();
    let builtin_ids: Vec<String> = legacy_vars
        .keys()
        .filter(|id| registry.stt.provider_definition(id).is_some())
        .filter(|id| {
            !raw_providers.iter().any(|value| {
                value
                    .get("id")
                    .and_then(Value::as_str)
                    .is_some_and(|raw_id| raw_id == id.as_str())
            })
        })
        .cloned()
        .collect();
    for provider_id in builtin_ids {
        let builtin = registry
            .stt
            .providers
            .iter()
            .find(|provider| provider.id == provider_id)
            .cloned();
        let Some(builtin) = builtin else {
            skipped.push(provider_id);
            continue;
        };
        let existing = providers::get_provider_row(pool, &provider_id).await?;
        if existing.as_ref().is_some_and(|row| !row.needs_reentry) {
            continue;
        }
        let vars = &legacy_vars[&provider_id];
        let mut cleaned_vars = BTreeMap::new();
        let mut secrets_found: Vec<String> = Vec::new();
        for (name, value) in vars {
            if is_secret_var_name(name) {
                if let Some(secret) = clean_secret_candidate(value) {
                    if !secrets_found.iter().any(|existing| existing == &secret) {
                        secrets_found.push(secret);
                    }
                }
            } else if !name.trim().is_empty() {
                cleaned_vars.insert(name.clone(), value.clone());
            }
        }
        let origin = builtin
            .streaming_base_url
            .as_deref()
            .and_then(crate::secrets::origin_from_url)
            .or_else(|| {
                parse_stt_curl(&builtin.curl)
                    .ok()
                    .and_then(|profile| profile_origin(&profile))
            });
        let needs_entry = secrets_found.len() > 1 || (secrets_found.len() == 1 && origin.is_none());
        if secrets_found.len() == 1 {
            if let Some(origin) = origin.as_deref() {
                secrets::write_provider_secret(
                    store,
                    &provider_id,
                    &secrets_found[0],
                    &secrets::origin_binding(origin),
                )?;
            }
        }
        if needs_entry {
            needs_reentry.push(provider_id.clone());
        }
        let row = ProviderRow {
            id: provider_id.clone(),
            kind: "stt".to_string(),
            name: builtin.name.clone(),
            is_custom: false,
            template: None,
            variables: cleaned_vars,
            supports_images: None,
            streaming: builtin.streaming_base_url.is_some(),
            needs_reentry: needs_entry,
            created_at: now_ms(),
            updated_at: now_ms(),
        };
        let overwrite = existing.is_some();
        providers::upsert_provider_row(pool, &row, overwrite).await?;
        if !imported.contains(&provider_id) {
            imported.push(provider_id);
        }
    }

    if !legacy_vars.is_empty() {
        let mut cleaned_map = serde_json::Map::new();
        for (provider_id, vars) in &legacy_vars {
            let mut obj = serde_json::Map::new();
            for (name, value) in vars {
                if !is_secret_var_name(name) {
                    obj.insert(name.clone(), serde_json::Value::String(value.clone()));
                }
            }
            cleaned_map.insert(provider_id.clone(), serde_json::Value::Object(obj));
        }
        let _ = crate::db::settings::set_setting(
            pool,
            crate::db::settings::keys::STT_PROVIDER_VARIABLES,
            &serde_json::Value::Object(cleaned_map),
        )
        .await;
    }
    if let Some(selected) = parse_selected_provider_id(payload.selected_stt_provider.as_deref()) {
        let _ = crate::db::settings::set_setting(
            pool,
            crate::db::settings::keys::SELECTED_STT_PROVIDER,
            &Value::String(selected),
        )
        .await;
    }
    // Verify-before-delete: only mark the one-time import complete when every
    // row was handled and no ambiguous/missing secret needs re-entry. Otherwise
    // the legacy localStorage copy remains the only copy and must be retained.
    let complete = skipped.is_empty() && needs_reentry.is_empty();
    if complete {
        write_import_version(pool, LEGACY_STT_IMPORT_VERSION).await?;
    }
    Ok(LegacySttReport {
        version: if complete {
            LEGACY_STT_IMPORT_VERSION
        } else {
            current
        },
        already_imported: false,
        imported,
        skipped,
        needs_reentry,
    })
}

fn parse_selected_provider_id(raw: Option<&str>) -> Option<String> {
    let trimmed = raw?.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.starts_with('{') {
        if let Ok(Value::Object(map)) = serde_json::from_str::<Value>(trimmed) {
            if let Some(Value::String(id)) = map.get("provider") {
                let id = id.trim();
                if !id.is_empty() {
                    return Some(id.to_string());
                }
            }
        }
    }
    Some(trimmed.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::test_support::{cleanup, test_pool};
    use crate::secrets::{read_provider_secret, MemorySecretStore, SecretState};

    #[tokio::test]
    async fn legacy_stt_import_moves_secret_and_is_idempotent() {
        let (pool, path) = test_pool().await;
        let store = MemorySecretStore::new();
        let providers_json = serde_json::json!([
            {
                "id": "legacy-stt-1",
                "name": "Legacy STT",
                "curl": "",
                "customStt": {
                    "batch": {
                        "enabled": true,
                        "url": "https://api.example.com/audio/transcriptions",
                        "apiKey": "legacy-batch-key",
                        "model": "legacy-model",
                        "authType": "header",
                        "authHeader": "Authorization",
                        "authPrefix": "Bearer",
                        "bodyType": "multipart",
                        "audioField": "file",
                        "extraFields": "model={{MODEL}}",
                        "responseType": "text",
                        "responseTextPath": ""
                    }
                }
            },
            {
                "id": "legacy-stt-2",
                "name": "Legacy BYOK",
                "curl": "",
                "byok": {
                    "baseUrl": "https://api.example.com/v1",
                    "apiKey": "legacy-byok-key",
                    "model": "byok-model"
                }
            }
        ]);
        let payload = LegacySttImport {
            custom_speech_providers: Some(providers_json.to_string()),
            stt_provider_variables: None,
            selected_stt_provider: None,
        };

        let report = import_legacy_stt(&pool, &store, &payload).await.unwrap();
        assert!(!report.already_imported);
        assert_eq!(report.imported, vec!["legacy-stt-1", "legacy-stt-2"]);

        let row1 = providers::get_provider_row(&pool, "legacy-stt-1")
            .await
            .unwrap()
            .unwrap();
        assert_eq!(row1.kind, "stt");
        let serialized = serde_json::to_string(&row1.variables).unwrap();
        assert!(!serialized.contains("legacy-batch-key"));
        let profile = super::super::batch_profile_from_variables(&row1.variables).unwrap();
        assert_eq!(profile.model, "legacy-model");
        assert_eq!(profile.api_key, "");
        match read_provider_secret(&store, "legacy-stt-1").unwrap() {
            SecretState::Bound { secret, .. } => assert_eq!(secret, "legacy-batch-key"),
            other => panic!("expected bound secret, got {other:?}"),
        }

        let row2 = providers::get_provider_row(&pool, "legacy-stt-2")
            .await
            .unwrap()
            .unwrap();
        assert_eq!(row2.kind, "stt");
        let serialized2 = serde_json::to_string(&row2.variables).unwrap();
        assert!(!serialized2.contains("legacy-byok-key"));
        let profile2 = super::super::batch_profile_from_variables(&row2.variables).unwrap();
        assert!(profile2.url.ends_with("/audio/transcriptions"));
        assert_eq!(profile2.api_key, "");

        let rerun = import_legacy_stt(&pool, &store, &payload).await.unwrap();
        assert!(rerun.already_imported);
        assert!(rerun.imported.is_empty());

        // No raw STT secret appears in the report, provider rows, or Rust
        // settings snapshot (R3 invariant).
        let report_wire = serde_json::to_string(&report).unwrap();
        assert!(!report_wire.contains("legacy-batch-key"));
        assert!(!report_wire.contains("legacy-byok-key"));
        let mut persisted = String::new();
        for sql in [
            "SELECT id || ' ' || name || ' ' || COALESCE(template_json, '') || ' ' || COALESCE(variables_json, '') FROM providers",
            "SELECT key || '=' || value_json FROM app_settings",
        ] {
            let rows: Vec<String> = sqlx::query_scalar(sql).fetch_all(&pool).await.unwrap();
            persisted.push_str(&rows.join("\n"));
        }
        assert!(!persisted.contains("legacy-batch-key"), "{persisted}");
        assert!(!persisted.contains("legacy-byok-key"), "{persisted}");
        let snapshot = crate::db::settings::settings_snapshot(&pool).await.unwrap();
        let snapshot_wire = serde_json::to_string(&snapshot).unwrap();
        assert!(!snapshot_wire.contains("legacy-batch-key"));
        assert!(!snapshot_wire.contains("legacy-byok-key"));

        cleanup(pool, path).await;
    }
}

#[cfg(test)]
mod scrub_tests {
    use super::*;
    use crate::db::test_support::{cleanup, test_pool};
    use crate::secrets::MemorySecretStore;

    #[tokio::test]
    async fn legacy_stt_scrub_keeps_json_valid_and_removes_secrets() {
        let (pool, path) = test_pool().await;
        let store = MemorySecretStore::new();
        let key = "sk-legacy-stt-key-1234";
        let payload = LegacySttImport {
            custom_speech_providers: Some(
                serde_json::json!([{
                    "id": "stt-sec", "name": "STT Sec",
                    "customStt": {"batch": {
                        "enabled": true,
                        "url": "https://api.example.com/v1/audio/transcriptions",
                        "apiKey": key, "model": "whisper",
                        "queryParams": format!("model=whisper&api_key={key}"),
                        "extraHeaders": format!("Authorization: Bearer {key}"),
                        "bodyType": "json",
                        "jsonTemplate": format!("{{\"Authorization\":\"Bearer {key}\",\"token\":\"{key}\",\"model\":\"whisper\"}}")
                    }}
                }])
                .to_string(),
            ),
            stt_provider_variables: Some(
                serde_json::json!({"stt-sec": {"api_key": key, "model": "whisper"}}).to_string(),
            ),
            selected_stt_provider: None,
        };
        import_legacy_stt(&pool, &store, &payload).await.unwrap();
        let row = crate::db::providers::get_provider_row(&pool, "stt-sec")
            .await
            .unwrap()
            .expect("row imported");
        assert!(!row.needs_reentry);
        let profile = crate::stt::batch_profile_from_variables(&row.variables).unwrap();
        assert!(
            profile.query_params.contains("{{API_KEY}}"),
            "{}",
            profile.query_params
        );
        assert!(!profile.query_params.contains(key));
        assert!(
            profile.extra_headers.contains("Bearer {{API_KEY}}"),
            "{}",
            profile.extra_headers
        );
        assert!(!profile.extra_headers.contains(key));
        let json: serde_json::Value =
            serde_json::from_str(&profile.json_template).expect("valid json template");
        assert_eq!(json["token"], "{{API_KEY}}");
        assert_eq!(json["Authorization"], "Bearer {{API_KEY}}");
        assert_eq!(json["model"], "whisper");
        let snapshot = crate::db::settings::settings_snapshot(&pool).await.unwrap();
        let stt_vars = snapshot
            .values
            .get(crate::db::settings::keys::STT_PROVIDER_VARIABLES)
            .cloned()
            .unwrap_or(serde_json::Value::Null);
        assert!(!stt_vars.to_string().contains(key));
        cleanup(pool, path).await;
    }
}

#[cfg(test)]
mod query_scrub_tests {
    use super::*;

    #[test]
    fn scrub_query_params_handles_non_first_pairs_and_preserves_structure() {
        let mut found = Vec::new();
        let out = scrub_query_params("foo=1&token=EXTRA&model=whisper", None, &mut found);
        assert!(out.contains("foo=1"), "{out}");
        assert!(out.contains("token={{API_KEY}}"), "{out}");
        assert!(out.contains("model=whisper"), "{out}");
        assert!(!out.contains("EXTRA"), "{out}");
        assert!(found.contains(&"EXTRA".to_string()), "{found:?}");
    }

    #[test]
    fn scrub_json_like_preserves_bearer_prefix_in_credential_fields() {
        let mut found = Vec::new();
        let out = scrub_json_like(
            "{\"Authorization\":\"Bearer RAWKEY\",\"api_key\":\"RAWKEY\",\"model\":\"m\"}",
            Some("RAWKEY"),
            &mut found,
        );
        let json: serde_json::Value = serde_json::from_str(&out).unwrap();
        assert_eq!(json["Authorization"], "Bearer {{API_KEY}}");
        assert_eq!(json["api_key"], "{{API_KEY}}");
        assert!(!out.contains("RAWKEY"), "{out}");
    }
}
