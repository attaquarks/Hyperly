//! Legacy AI provider import: parse `curl_custom_ai_providers` +
//! `ai_provider_variables` + `curl_selected_ai_provider` into provider rows
//! and credential-store secrets (no secret remains in Rust settings).

use std::collections::BTreeMap;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{Row, SqlitePool};

use crate::db::providers::{self, ProviderRow};
use crate::db::settings;
use crate::error::AppError;
use crate::providers::curl::parse_curl;
use crate::registry::Registry;
use crate::secrets::SecretStore;
use crate::template::ProviderTemplate;

pub const LEGACY_AI_IMPORT_VERSION: i64 = 1;
const IMPORT_VERSION_KEY: &str = "legacy_ai_import_version";

/// Raw legacy localStorage strings for the AI providers.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LegacyAiImport {
    pub custom_ai_providers: Option<String>,
    pub ai_provider_variables: Option<String>,
    pub selected_ai_provider: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyAiReport {
    pub version: i64,
    pub already_imported: bool,
    pub imported: Vec<String>,
    pub skipped: Vec<String>,
    pub needs_reentry: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyProvider {
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    curl: String,
    #[serde(default)]
    response_content_path: Option<String>,
    #[serde(default)]
    streaming: Option<bool>,
    #[serde(default)]
    supports_images: Option<bool>,
    #[serde(default)]
    byok: Option<LegacyByok>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyByok {
    #[serde(default)]
    base_url: Option<String>,
    #[serde(default)]
    api_key: Option<String>,
    #[serde(default)]
    model: Option<String>,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn push_unique(list: &mut Vec<String>, value: &str) {
    let trimmed = value.trim();
    if !trimmed.is_empty() && !list.iter().any(|existing| existing == trimmed) {
        list.push(trimmed.to_string());
    }
}

fn is_secret_header(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "authorization" | "x-api-key" | "api-key" | "x-goog-api-key" | "proxy-authorization"
    ) || lower.ends_with("-key")
        || lower.ends_with("_key")
        || lower.ends_with("-token")
        || lower.ends_with("_token")
        || lower.ends_with("-secret")
        || lower.ends_with("_secret")
        || lower.contains("auth")
        || lower.contains("credential")
        || lower.contains("apikey")
}

fn is_secret_field(key: &str) -> bool {
    let lower = key.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "api_key"
            | "apikey"
            | "api-key"
            | "key"
            | "token"
            | "access_token"
            | "refresh_token"
            | "id_token"
            | "authorization"
            | "auth"
            | "secret"
            | "password"
            | "credential"
    ) || lower.ends_with("_key")
        || lower.ends_with("_token")
        || lower.ends_with("_secret")
        || lower.ends_with("_password")
        || lower.ends_with("-key")
        || lower.ends_with("-token")
        || lower.ends_with("-secret")
}

fn is_secret_variable(name: &str) -> bool {
    let upper = name.to_ascii_uppercase();
    upper == "API_KEY"
        || upper.ends_with("_KEY")
        || upper.contains("TOKEN")
        || upper.contains("SECRET")
        || upper.contains("PASSWORD")
}

/// Replace a literal credential in a secret header with `{{API_KEY}}`,
/// preserving a scheme prefix such as `Bearer `.
fn scrub_header_secret(name: &str, value: &str, found: &mut Vec<String>) -> String {
    if !is_secret_header(name) || value.contains("{{") {
        return value.to_string();
    }
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return value.to_string();
    }
    if let Some((prefix, rest)) = trimmed.split_once(' ') {
        let rest = rest.trim();
        if !rest.is_empty() && !rest.contains(' ') {
            push_unique(found, rest);
            return format!("{prefix} {{{{API_KEY}}}}");
        }
    }
    push_unique(found, trimmed);
    "{{API_KEY}}".to_string()
}

/// Walk a JSON body and replace literal secret values with `{{API_KEY}}`.
fn scrub_body_secrets(value: &mut Value, found: &mut Vec<String>) {
    match value {
        Value::Object(map) => {
            for (key, val) in map.iter_mut() {
                if is_secret_field(key) {
                    if let Some(text) = val.as_str() {
                        if !text.trim().is_empty() && !text.contains("{{") {
                            push_unique(found, text);
                            *val = Value::String("{{API_KEY}}".to_string());
                        }
                    }
                }
                scrub_body_secrets(val, found);
            }
        }
        Value::Array(items) => {
            for item in items {
                scrub_body_secrets(item, found);
            }
        }
        _ => {}
    }
}

fn is_secret_query_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "key" | "api_key" | "apikey" | "api-key" | "token" | "access_token" | "auth"
            | "authorization" | "secret" | "password" | "x-api-key" | "x-goog-api-key"
    )
}

fn looks_like_secret_literal(text: &str) -> bool {
    let trimmed = text.trim();
    if trimmed.is_empty() || trimmed.contains(' ') || trimmed.contains("{{") {
        return false;
    }
    const PREFIXES: [&str; 6] = ["sk-", "sk_", "gsk_", "xai-", "AIza", "pplx-"];
    if PREFIXES.iter().any(|prefix| trimmed.starts_with(prefix)) {
        return true;
    }
    trimmed.len() >= 32
        && trimmed
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '=' | '+'))
}

fn is_credential_like_header(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.contains("key")
        || lower.contains("token")
        || lower.contains("secret")
        || lower.contains("auth")
        || lower.contains("credential")
        || lower.contains("signature")
}

/// Strip userinfo and scrub sensitive URL query values into `{{API_KEY}}`.
fn scrub_url_secrets(url: &mut String, found: &mut Vec<String>) {
    let mut out = url.clone();
    if let Some(scheme_end) = out.find("://") {
        let rest = &out[scheme_end + 3..];
        let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
        if let Some(at) = rest[..authority_end].find('@') {
            let creds = &rest[..at];
            if let Some((username, password)) = creds.split_once(':') {
                if !password.is_empty() {
                    push_unique(found, password);
                }
                if looks_like_secret_literal(username) {
                    push_unique(found, username);
                }
            } else if looks_like_secret_literal(creds) {
                push_unique(found, creds);
            }
            out = format!("{}{}", &out[..scheme_end + 3], &rest[at + 1..]);
        }
    }
    if let Some(qpos) = out.find('?') {
        let (base, query_frag) = out.split_at(qpos + 1);
        let (query, frag) = match query_frag.split_once('#') {
            Some((q, f)) => (q, Some(f)),
            None => (query_frag, None),
        };
        let mut pairs = Vec::new();
        for pair in query.split('&') {
            if let Some((k, v)) = pair.split_once('=') {
                if (is_secret_query_name(k) || looks_like_secret_literal(v))
                    && !v.contains("{{")
                    && !v.is_empty()
                {
                    push_unique(found, v);
                    pairs.push(format!("{k}={{{{API_KEY}}}}"));
                    continue;
                }
            }
            pairs.push(pair.to_string());
        }
        let mut rebuilt = format!("{}{}", base, pairs.join("&"));
        if let Some(frag) = frag {
            rebuilt.push('#');
            rebuilt.push_str(frag);
        }
        out = rebuilt;
    }
    *url = out;
}

/// Replace every already-discovered literal secret in a JSON string tree.
fn replace_found_literals(value: &mut Value, found: &[String]) {
    match value {
        Value::String(text) => {
            for secret in found {
                if !secret.is_empty() && text.contains(secret.as_str()) {
                    *text = text.replace(secret.as_str(), "{{API_KEY}}");
                }
            }
        }
        Value::Array(items) => {
            for item in items {
                replace_found_literals(item, found);
            }
        }
        Value::Object(map) => {
            for val in map.values_mut() {
                replace_found_literals(val, found);
            }
        }
        _ => {}
    }
}

fn scrub_body_patterns(value: &mut Value, found: &mut Vec<String>) {
    match value {
        Value::String(text) => {
            if looks_like_secret_literal(text) {
                push_unique(found, text);
                *text = "{{API_KEY}}".to_string();
            }
        }
        Value::Array(items) => {
            for item in items {
                scrub_body_patterns(item, found);
            }
        }
        Value::Object(map) => {
            for val in map.values_mut() {
                scrub_body_patterns(val, found);
            }
        }
        _ => {}
    }
}

fn scrub_template_secrets(template: &mut ProviderTemplate) -> Vec<String> {
    let mut found = Vec::new();
    scrub_url_secrets(&mut template.url, &mut found);
    const SAFE_HEADERS: [&str; 14] = [
        "content-type",
        "accept",
        "accept-language",
        "user-agent",
        "anthropic-version",
        "anthropic-dangerous-direct-browser-access",
        "openai-beta",
        "openai-organization",
        "openai-project",
        "api-version",
        "http-referer",
        "x-title",
        "origin",
        "referer",
    ];
    let mut new_headers = BTreeMap::new();
    for (name, value) in std::mem::take(&mut template.headers) {
        let lower = name.to_ascii_lowercase();
        let mut scrubbed = value.clone();
        if !SAFE_HEADERS.contains(&lower.as_str())
            && !value.contains("{{")
            && !value.trim().is_empty()
        {
            let is_auth_header = is_secret_header(&name) || is_credential_like_header(&name);
            let trimmed = value.trim();
            let prefixed = trimmed
                .split_once(' ')
                .map(|(_prefix, rest)| {
                    let rest = rest.trim();
                    !rest.is_empty()
                        && !rest.contains(' ')
                        && (is_auth_header || looks_like_secret_literal(rest))
                })
                .unwrap_or(false);
            if prefixed {
                let (prefix, rest) = trimmed.split_once(' ').unwrap();
                push_unique(&mut found, rest.trim());
                scrubbed = format!("{prefix} {{{{API_KEY}}}}");
            } else if is_auth_header || looks_like_secret_literal(trimmed) {
                push_unique(&mut found, trimmed);
                scrubbed = "{{API_KEY}}".to_string();
            }
        }
        new_headers.insert(name, scrubbed);
    }
    template.headers = new_headers;
    if let Some(body) = template.body.as_mut() {
        scrub_body_secrets(body, &mut found);
        scrub_body_patterns(body, &mut found);
        let found_snapshot = found.clone();
        replace_found_literals(body, &found_snapshot);
    }
    found
}

fn parse_legacy_variables(raw: Option<&str>) -> BTreeMap<String, BTreeMap<String, String>> {
    let Some(raw) = raw.map(str::trim).filter(|text| !text.is_empty()) else {
        return BTreeMap::new();
    };
    let Ok(Value::Object(map)) = serde_json::from_str::<Value>(raw) else {
        return BTreeMap::new();
    };
    let mut out = BTreeMap::new();
    for (provider_id, vars) in map {
        let Some(vars) = vars.as_object() else {
            continue;
        };
        let mut cleaned = BTreeMap::new();
        for (name, value) in vars {
            if let Some(text) = value.as_str() {
                cleaned.insert(name.clone(), text.to_string());
            }
        }
        out.insert(provider_id, cleaned);
    }
    out
}

async fn read_import_version(pool: &SqlitePool) -> Result<i64, AppError> {
    let row = sqlx::query("SELECT value_json FROM app_settings WHERE key = ?")
        .bind(IMPORT_VERSION_KEY)
        .fetch_optional(pool)
        .await
        .map_err(|e| crate::db::map_storage_error("read AI import version", e))?;
    let Some(row) = row else {
        return Ok(0);
    };
    let raw: String = row
        .try_get("value_json")
        .map_err(|e| crate::db::map_storage_error("read AI import version", e))?;
    Ok(serde_json::from_str::<i64>(&raw).unwrap_or(0))
}

async fn write_import_version(pool: &SqlitePool, version: i64) -> Result<(), AppError> {
    let value = serde_json::to_string(&json!(version)).unwrap_or_else(|_| version.to_string());
    sqlx::query(
        "INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?) \
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
    )
    .bind(IMPORT_VERSION_KEY)
    .bind(value)
    .bind(now_ms())
    .execute(pool)
    .await
    .map_err(|e| crate::db::map_storage_error("write AI import version", e))?;
    Ok(())
}

fn builtin_template(provider_id: &str) -> Option<ProviderTemplate> {
    let registry = Registry::builtin();
    let builtin = registry.ai_provider(provider_id)?;
    let mut template = parse_curl(&builtin.curl).ok()?;
    template.response_content_path = Some(builtin.response_content_path.clone());
    template.streaming = builtin.streaming;
    Some(template)
}

fn provider_display_name(provider: &LegacyProvider, index: usize) -> String {
    if let Some(name) = provider
        .name
        .as_deref()
        .map(str::trim)
        .filter(|n| !n.is_empty())
    {
        return name.to_string();
    }
    if let Some(base_url) = provider
        .byok
        .as_ref()
        .and_then(|byok| byok.base_url.as_deref())
    {
        if let Some(origin) = crate::secrets::origin_from_url(base_url) {
            return origin;
        }
    }
    format!("Custom AI {}", index + 1)
}

/// Idempotent, versioned import of the legacy AI provider state.
///
/// * runs at most once per database (`legacy_ai_import_version` marker);
/// * literal keys in headers/body/byok/variables move into the credential
///   store and are replaced by `{{API_KEY}}` in the stored template;
/// * `ai_provider_variables` is rewritten without secret values so no secret
///   remains in Rust settings;
/// * corrupt provider entries are skipped and reported.
pub async fn import_legacy_ai(
    pool: &SqlitePool,
    store: &dyn SecretStore,
    payload: &LegacyAiImport,
) -> Result<LegacyAiReport, AppError> {
    let current = read_import_version(pool).await?;
    if current >= LEGACY_AI_IMPORT_VERSION {
        return Ok(LegacyAiReport {
            version: current,
            already_imported: true,
            imported: vec![],
            skipped: vec![],
            needs_reentry: vec![],
        });
    }

    let mut imported = Vec::new();
    let mut skipped = Vec::new();
    let mut needs_reentry_ids = Vec::new();

    let legacy_providers: Vec<LegacyProvider> = match payload
        .custom_ai_providers
        .as_deref()
        .map(str::trim)
        .filter(|raw| !raw.is_empty())
    {
        None => Vec::new(),
        Some(raw) => match serde_json::from_str::<Vec<LegacyProvider>>(raw) {
            Ok(list) => list,
            Err(_) => {
                skipped.push("custom_ai_providers".to_string());
                Vec::new()
            }
        },
    };
    let legacy_variables = parse_legacy_variables(payload.ai_provider_variables.as_deref());
    let mut used_ids = std::collections::BTreeSet::new();

    for (index, legacy) in legacy_providers.iter().enumerate() {
        let raw_id = legacy
            .id
            .clone()
            .filter(|id| !id.trim().is_empty())
            .unwrap_or_else(|| format!("legacy-ai-{index}"));
        if legacy.curl.trim().is_empty() {
            skipped.push(raw_id);
            continue;
        }
        let mut template = match parse_curl(&legacy.curl) {
            Ok(template) => template,
            Err(_) => {
                skipped.push(raw_id);
                continue;
            }
        };
        template.response_content_path = legacy.response_content_path.clone();
        template.streaming = legacy.streaming.unwrap_or(false);

        let mut found: Vec<String> = Vec::new();
        let mut cleaned_vars: BTreeMap<String, String> = BTreeMap::new();
        if let Some(vars) = legacy_variables.get(&raw_id) {
            for (name, value) in vars {
                if is_secret_variable(name) {
                    if !value.contains("{{") {
                        push_unique(&mut found, value);
                    }
                } else if !name.trim().is_empty() {
                    cleaned_vars.insert(name.clone(), value.clone());
                }
            }
        }
        if let Some(byok) = &legacy.byok {
            if let Some(model) = byok
                .model
                .as_deref()
                .map(str::trim)
                .filter(|model| !model.is_empty())
            {
                cleaned_vars
                    .entry("MODEL".to_string())
                    .or_insert_with(|| model.to_string());
            }
            if let Some(key) = byok.api_key.as_deref() {
                if !key.contains("{{") {
                    push_unique(&mut found, key);
                }
            }
        }
        found.extend(scrub_template_secrets(&mut template));
        let mut distinct: Vec<String> = Vec::new();
        for secret in found {
            push_unique(&mut distinct, &secret);
        }

        let mut id = raw_id.clone();
        if used_ids.contains(&id) {
            id = format!("{raw_id}-{index}");
            while used_ids.contains(&id) {
                id.push_str("-x");
            }
        }
        used_ids.insert(id.clone());

        let existing = providers::get_provider_row(pool, &id).await?;
        if existing
            .as_ref()
            .is_some_and(|row| !row.needs_reentry)
        {
            // Already resolved (possibly re-keyed by the user since the first
            // import pass): never overwrite its secret or template.
            continue;
        }

        let needs_reentry = distinct.len() != 1;
        let binding = providers::template_origin_binding(Some(&template), &cleaned_vars);
        if distinct.len() == 1 {
            crate::secrets::write_provider_secret(store, &id, &distinct[0], &binding)?;
        }
        let now = now_ms();
        let streaming = template.streaming;
        let stored_template = if needs_reentry { None } else { Some(template) };
        let row = ProviderRow {
            id: id.clone(),
            kind: "ai".to_string(),
            name: provider_display_name(legacy, index),
            is_custom: true,
            template: stored_template,
            variables: cleaned_vars,
            supports_images: legacy.supports_images,
            streaming,
            needs_reentry,
            created_at: now,
            updated_at: now,
        };
        let overwrite = existing
            .as_ref()
            .is_some_and(|row| row.needs_reentry);
        providers::upsert_provider_row(pool, &row, overwrite).await?;
        imported.push(id.clone());
        if needs_reentry {
            needs_reentry_ids.push(id);
        }
    }

    // Built-in provider ids present only in `ai_provider_variables` (not in
    // the custom provider list) still carry a user's key/model. Migrate them
    // into provider rows + the keychain bound to the built-in template origin
    // so the legacy key is never lost when localStorage is cleaned up.
    let builtin_ids: Vec<String> = legacy_variables
        .keys()
        .filter(|id| !used_ids.contains(*id) && Registry::builtin().ai_provider(id).is_some())
        .cloned()
        .collect();
    for provider_id in builtin_ids {
        let Some(mut template) = builtin_template(&provider_id) else {
            skipped.push(provider_id);
            continue;
        };
        if providers::get_provider_row(pool, &provider_id)
            .await?
            .is_some_and(|row| !row.needs_reentry)
        {
            used_ids.insert(provider_id);
            continue;
        }
        let existing = providers::get_provider_row(pool, &provider_id).await?;
        let vars = &legacy_variables[&provider_id];
        let mut found: Vec<String> = Vec::new();
        let mut cleaned_vars: BTreeMap<String, String> = BTreeMap::new();
        for (name, value) in vars {
            if is_secret_variable(name) {
                if !value.contains("{{") && !value.trim().is_empty() {
                    push_unique(&mut found, value);
                }
            } else if !name.trim().is_empty() {
                cleaned_vars.insert(name.clone(), value.clone());
            }
        }
        found.extend(scrub_template_secrets(&mut template));
        let mut distinct: Vec<String> = Vec::new();
        for secret in found {
            push_unique(&mut distinct, &secret);
        }
        let needs_reentry = distinct.len() > 1;
        let binding = providers::template_origin_binding(Some(&template), &cleaned_vars);
        if distinct.len() == 1 {
            crate::secrets::write_provider_secret(store, &provider_id, &distinct[0], &binding)?;
        }
        let now = now_ms();
        let streaming = template.streaming;
        let row = ProviderRow {
            id: provider_id.clone(),
            kind: "ai".to_string(),
            name: provider_id.clone(),
            is_custom: false,
            template: Some(template),
            variables: cleaned_vars,
            supports_images: None,
            streaming,
            needs_reentry,
            created_at: now,
            updated_at: now,
        };
        let overwrite = existing
            .as_ref()
            .is_some_and(|row| row.needs_reentry);
        providers::upsert_provider_row(pool, &row, overwrite).await?;
        used_ids.insert(provider_id.clone());
        imported.push(provider_id.clone());
        if needs_reentry {
            needs_reentry_ids.push(provider_id);
        }
    }

    // Rewrite the legacy AI variables setting without secret values so no
    // secret remains in Rust-exported/imported state.
    if !legacy_variables.is_empty() {
        let mut cleaned_map = serde_json::Map::new();
        for (provider_id, vars) in &legacy_variables {
            let mut obj = serde_json::Map::new();
            for (name, value) in vars {
                if !is_secret_variable(name) {
                    obj.insert(name.clone(), Value::String(value.clone()));
                }
            }
            cleaned_map.insert(provider_id.clone(), Value::Object(obj));
        }
        let _ = settings::set_setting(
            pool,
            settings::keys::AI_PROVIDER_VARIABLES,
            &Value::Object(cleaned_map),
        )
        .await;
    }

    if let Some(selected) = payload
        .selected_ai_provider
        .as_deref()
        .map(str::trim)
        .filter(|selected| !selected.is_empty())
    {
        let _ = settings::set_setting(
            pool,
            settings::keys::SELECTED_AI_PROVIDER,
            &Value::String(selected.to_string()),
        )
        .await;
    }

    // Only mark the one-time import complete when nothing was skipped and no
    // ambiguous secret needs re-entry. Otherwise the legacy localStorage copy
    // remains the only copy of that data and must be retained/retried.
    let complete = skipped.is_empty() && needs_reentry_ids.is_empty();
    if complete {
        write_import_version(pool, LEGACY_AI_IMPORT_VERSION).await?;
    }
    Ok(LegacyAiReport {
        version: if complete {
            LEGACY_AI_IMPORT_VERSION
        } else {
            current
        },
        already_imported: false,
        imported,
        skipped,
        needs_reentry: needs_reentry_ids,
    })
}
#[cfg(test)]
mod tests;
