//! Provider repository (migration 5 `providers` table) + secret/origin binding.
//!
//! Secrets are never stored in SQLite: the row keeps only the non-secret
//! template/variables and flags, while the API key lives in the OS credential
//! store ([`crate::secrets`]) with an origin-binding hash. Changing a
//! provider's origin (scheme/host/port of the template URL) invalidates the
//! stored secret unless a new key is supplied in the same save.

use std::collections::BTreeMap;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{Row, SqlitePool};

use super::{invalid_input, map_storage_error, settings};
use crate::error::AppError;
use crate::secrets::{self, Clipboard, SecretState, SecretStore};
use crate::template::ProviderTemplate;

/// Allowed provider kinds.
pub const PROVIDER_KINDS: [&str; 2] = ["ai", "stt"];

/// Public, secret-free provider summary returned by list/get.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderSummary {
    pub id: String,
    pub kind: String,
    pub name: String,
    pub is_custom: bool,
    pub supports_images: Option<bool>,
    pub streaming: bool,
    pub needs_reentry: bool,
    pub has_secret: bool,
    /// Masked secret (e.g. `****abcd`), or `None` when no secret is stored.
    pub secret_mask: Option<String>,
}

/// Full provider detail (still secret-free; never includes the raw key).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderDetail {
    #[serde(flatten)]
    pub summary: ProviderSummary,
    pub template: Option<ProviderTemplate>,
    pub variables: BTreeMap<String, String>,
}

/// Save input. `api_key` is transient: present only when the user typed or
/// replaced a key; `None` keeps the existing key when the origin is unchanged.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProviderSaveInput {
    pub id: String,
    pub kind: String,
    pub name: String,
    pub template: Option<ProviderTemplate>,
    pub variables: BTreeMap<String, String>,
    pub supports_images: Option<bool>,
    pub streaming: bool,
    pub api_key: Option<String>,
}

/// Raw provider row (used by save/delete and the legacy importer).
#[derive(Debug, Clone)]
pub struct ProviderRow {
    pub id: String,
    pub kind: String,
    pub name: String,
    pub is_custom: bool,
    pub template: Option<ProviderTemplate>,
    pub variables: BTreeMap<String, String>,
    pub supports_images: Option<bool>,
    pub streaming: bool,
    pub needs_reentry: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Render a template URL with the provider's non-secret variables. An
/// unresolved placeholder is rejected: a variable controlling scheme/host/port
/// would otherwise change the real destination without changing the binding.
pub fn render_template_url(
    template: &ProviderTemplate,
    variables: &BTreeMap<String, String>,
) -> Result<String, AppError> {
    // `{{API_KEY}}` in a URL (e.g. Gemini's `?key={{API_KEY}}`) is a credential
    // slot, not a host control: render it with a fixed sentinel so validation
    // and origin binding work without the secret. The sentinel is host-neutral.
    const API_KEY_SENTINEL: &str = "API_KEY_SENTINEL";
    let mut vars = variables.clone();
    vars.entry("API_KEY".to_string())
        .or_insert_with(|| API_KEY_SENTINEL.to_string());
    let rendered =
        crate::template::render_string_with_vars(&template.url, &vars).map_err(|error| {
            invalid_input(format!(
                "Provider template URL is invalid: {}",
                error.message
            ))
        })?;
    if rendered.contains("{{") {
        return Err(invalid_input(
            "Provider template URL contains an unresolved variable",
        ));
    }
    Ok(rendered)
}

/// Concrete origin of a template rendered with the provider's variables.
pub fn template_origin(
    template: Option<&ProviderTemplate>,
    variables: &BTreeMap<String, String>,
) -> Option<String> {
    let template = template?;
    let rendered = render_template_url(template, variables).ok()?;
    crate::secrets::origin_from_url(&rendered)
}

/// Origin-binding hash for a template's resolved URL (`""` when there is no URL).
pub fn template_origin_binding(
    template: Option<&ProviderTemplate>,
    variables: &BTreeMap<String, String>,
) -> String {
    match template_origin(template, variables) {
        Some(origin) => crate::secrets::origin_binding(&origin),
        None => String::new(),
    }
}

/// Return the stored secret only when its origin binding matches the
/// expected binding (computed from the rendered template URL).
pub fn bound_secret_for(
    store: &dyn SecretStore,
    provider_id: &str,
    expected_binding: &str,
) -> Result<Option<String>, AppError> {
    match crate::secrets::read_provider_secret(store, provider_id)? {
        SecretState::Bound { secret, origin } if origin == expected_binding => Ok(Some(secret)),
        _ => Ok(None),
    }
}

fn validate_save_input(input: &ProviderSaveInput) -> Result<(), AppError> {
    if input.id.trim().is_empty() {
        return Err(invalid_input("Provider id is required"));
    }
    if !PROVIDER_KINDS.contains(&input.kind.as_str()) {
        return Err(invalid_input(format!(
            "Provider kind '{}' must be one of: {}",
            input.kind,
            PROVIDER_KINDS.join(", ")
        )));
    }
    if input.name.trim().is_empty() {
        return Err(invalid_input("Provider name is required"));
    }
    if let Some(template) = &input.template {
        if template.url.trim().is_empty() {
            return Err(invalid_input("Provider template URL is required"));
        }
        let method = template.method.trim().to_ascii_uppercase();
        if !matches!(
            method.as_str(),
            "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD"
        ) {
            return Err(invalid_input(format!(
                "Unsupported provider template method '{}'",
                template.method
            )));
        }
        // The URL is rendered with the provider's non-secret variables (so a
        // variable-controlled scheme/host/port is resolved now and originates
        // the secret binding); the resolved URL must pass the shared outbound
        // URL policy and carry no credentials.
        let rendered_url = render_template_url(template, &input.variables)?;
        crate::net::url_policy::validate_url(
            &rendered_url,
            crate::net::url_policy::UrlPolicy::strict(),
        )
        .map_err(|error| {
            invalid_input(format!(
                "Provider template URL is invalid: {}",
                error.message
            ))
        })?;
    }
    Ok(())
}

fn parse_variables(raw: &str) -> BTreeMap<String, String> {
    serde_json::from_str::<BTreeMap<String, String>>(raw).unwrap_or_default()
}

fn map_row(row: &sqlx::sqlite::SqliteRow) -> Result<ProviderRow, AppError> {
    let template_json: Option<String> = row
        .try_get("template_json")
        .map_err(|e| map_storage_error("provider template", e))?;
    let variables_json: String = row
        .try_get("variables_json")
        .map_err(|e| map_storage_error("provider variables", e))?;
    let supports_images: Option<i64> = row
        .try_get("supports_images")
        .map_err(|e| map_storage_error("provider supports_images", e))?;
    let streaming: i64 = row
        .try_get("streaming")
        .map_err(|e| map_storage_error("provider streaming", e))?;
    let needs_reentry: i64 = row
        .try_get("needs_reentry")
        .map_err(|e| map_storage_error("provider needs_reentry", e))?;
    let is_custom: i64 = row
        .try_get("is_custom")
        .map_err(|e| map_storage_error("provider is_custom", e))?;
    Ok(ProviderRow {
        id: row
            .try_get("id")
            .map_err(|e| map_storage_error("provider id", e))?,
        kind: row
            .try_get("kind")
            .map_err(|e| map_storage_error("provider kind", e))?,
        name: row
            .try_get("name")
            .map_err(|e| map_storage_error("provider name", e))?,
        is_custom: is_custom != 0,
        template: template_json.and_then(|raw| serde_json::from_str(&raw).ok()),
        variables: parse_variables(&variables_json),
        supports_images: supports_images.map(|value| value != 0),
        streaming: streaming != 0,
        needs_reentry: needs_reentry != 0,
        created_at: row
            .try_get("created_at")
            .map_err(|e| map_storage_error("provider created_at", e))?,
        updated_at: row
            .try_get("updated_at")
            .map_err(|e| map_storage_error("provider updated_at", e))?,
    })
}

const SELECT_COLUMNS: &str = "id, kind, name, is_custom, template_json, variables_json, supports_images, streaming, needs_reentry, created_at, updated_at";

/// Read the raw provider row (or `None`).
pub async fn get_provider_row(
    pool: &SqlitePool,
    id: &str,
) -> Result<Option<ProviderRow>, AppError> {
    let row = sqlx::query(&format!(
        "SELECT {SELECT_COLUMNS} FROM providers WHERE id = ?"
    ))
    .bind(id)
    .fetch_optional(pool)
    .await
    .map_err(|e| map_storage_error("read provider", e))?;
    match row {
        Some(row) => Ok(Some(map_row(&row)?)),
        None => Ok(None),
    }
}

/// All provider rows ordered by creation (oldest first).
pub async fn list_provider_rows(pool: &SqlitePool) -> Result<Vec<ProviderRow>, AppError> {
    let rows = sqlx::query(&format!(
        "SELECT {SELECT_COLUMNS} FROM providers ORDER BY created_at ASC"
    ))
    .fetch_all(pool)
    .await
    .map_err(|e| map_storage_error("list providers", e))?;
    let mut out = Vec::new();
    for row in rows {
        out.push(map_row(&row)?);
    }
    Ok(out)
}

fn summarize(row: ProviderRow, store: &dyn SecretStore) -> Result<ProviderSummary, AppError> {
    let (has_secret, secret_mask) = match secrets::read_provider_secret(store, &row.id)? {
        SecretState::Bound { secret, .. } => (true, Some(crate::mask_secret(&secret))),
        SecretState::Missing | SecretState::Corrupt => (false, None),
    };
    Ok(ProviderSummary {
        id: row.id,
        kind: row.kind,
        name: row.name,
        is_custom: row.is_custom,
        supports_images: row.supports_images,
        streaming: row.streaming,
        needs_reentry: row.needs_reentry,
        has_secret,
        secret_mask,
    })
}

/// List provider summaries (never includes secrets).
pub async fn list_providers(
    pool: &SqlitePool,
    store: &dyn SecretStore,
) -> Result<Vec<ProviderSummary>, AppError> {
    let mut out = Vec::new();
    for row in list_provider_rows(pool).await? {
        out.push(summarize(row, store)?);
    }
    Ok(out)
}

/// Get one provider with template + variables (never includes the secret).
pub async fn get_provider(
    pool: &SqlitePool,
    store: &dyn SecretStore,
    id: &str,
) -> Result<Option<ProviderDetail>, AppError> {
    let Some(row) = get_provider_row(pool, id).await? else {
        return Ok(None);
    };
    let summary = summarize(
        ProviderRow {
            id: row.id.clone(),
            kind: row.kind.clone(),
            name: row.name.clone(),
            is_custom: row.is_custom,
            template: None,
            variables: BTreeMap::new(),
            supports_images: row.supports_images,
            streaming: row.streaming,
            needs_reentry: row.needs_reentry,
            created_at: row.created_at,
            updated_at: row.updated_at,
        },
        store,
    )?;
    Ok(Some(ProviderDetail {
        summary,
        template: row.template,
        variables: row.variables,
    }))
}

/// Insert or update a provider row. `overwrite = false` leaves an existing
/// row untouched (`ON CONFLICT DO NOTHING`), used by the legacy importer.
pub async fn upsert_provider_row(
    pool: &SqlitePool,
    row: &ProviderRow,
    overwrite: bool,
) -> Result<(), AppError> {
    let template_json = match &row.template {
        Some(template) => Some(
            serde_json::to_string(template)
                .map_err(|e| invalid_input(format!("provider template: {e}")))?,
        ),
        None => None,
    };
    let variables_json = serde_json::to_string(&row.variables)
        .map_err(|e| invalid_input(format!("provider variables: {e}")))?;
    let supports_images = row.supports_images.map(i64::from);
    let sql = if overwrite {
        "INSERT INTO providers (id, kind, name, is_custom, template_json, variables_json, supports_images, streaming, needs_reentry, created_at, updated_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) \
         ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, name = excluded.name, template_json = excluded.template_json, \
         variables_json = excluded.variables_json, supports_images = excluded.supports_images, streaming = excluded.streaming, \
         needs_reentry = excluded.needs_reentry, updated_at = excluded.updated_at"
    } else {
        "INSERT INTO providers (id, kind, name, is_custom, template_json, variables_json, supports_images, streaming, needs_reentry, created_at, updated_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) \
         ON CONFLICT(id) DO NOTHING"
    };
    sqlx::query(sql)
        .bind(&row.id)
        .bind(&row.kind)
        .bind(&row.name)
        .bind(i64::from(row.is_custom))
        .bind(template_json)
        .bind(variables_json)
        .bind(supports_images)
        .bind(i64::from(row.streaming))
        .bind(i64::from(row.needs_reentry))
        .bind(row.created_at)
        .bind(row.updated_at)
        .execute(pool)
        .await
        .map_err(|e| map_storage_error("write provider", e))?;
    Ok(())
}

/// Validate and save one provider (upsert), applying the secret/origin rules.
///
/// * a non-empty `api_key` is stored in the credential store bound to the
///   template origin (and clears `needs_reentry`);
/// * without a new key the stored key is kept only when the origin binding is
///   unchanged — an origin change deletes the secret and sets `needs_reentry`.
pub async fn save_provider(
    pool: &SqlitePool,
    store: &dyn SecretStore,
    input: ProviderSaveInput,
) -> Result<ProviderSummary, AppError> {
    validate_save_input(&input)?;
    let id = input.id.trim().to_string();
    let existing = get_provider_row(pool, &id).await?;
    let new_binding = template_origin_binding(input.template.as_ref(), &input.variables);
    let incoming_key = input
        .api_key
        .as_deref()
        .map(str::trim)
        .filter(|key| !key.is_empty());

    let existing_state = crate::secrets::read_provider_secret(store, &id)?;
    let existing_corrupt = matches!(existing_state, SecretState::Corrupt);
    let existing_bound_origin = match &existing_state {
        SecretState::Bound { origin, .. } => Some(origin.clone()),
        _ => None,
    };
    let mut decision = crate::secrets::decide_secret_save(
        existing_bound_origin.as_deref(),
        &new_binding,
        incoming_key.is_some(),
    );
    if existing_corrupt && incoming_key.is_none() {
        // A corrupt stored secret is unusable: drop it and ask for re-entry.
        decision = crate::secrets::SecretSaveDecision::DeleteAndRequireReentry;
    }
    match decision {
        crate::secrets::SecretSaveDecision::WriteNewKey => {
            let key = incoming_key.unwrap_or_default();
            crate::secrets::write_provider_secret(store, &id, key, &new_binding)?;
        }
        crate::secrets::SecretSaveDecision::KeepExisting => {}
        crate::secrets::SecretSaveDecision::DeleteAndRequireReentry => {
            crate::secrets::delete_provider_secret(store, &id)?;
        }
    }
    let final_state = crate::secrets::read_provider_secret(store, &id)?;
    let has_valid_secret = matches!(
        &final_state,
        SecretState::Bound { origin, .. } if origin == &new_binding
    );
    let invalidated = matches!(
        decision,
        crate::secrets::SecretSaveDecision::DeleteAndRequireReentry
    );
    let existing_needs_reentry = existing
        .as_ref()
        .map(|row| row.needs_reentry)
        .unwrap_or(false);
    let needs_reentry = if has_valid_secret {
        false
    } else {
        existing_needs_reentry || invalidated
    };

    let now = now_ms();
    let row = ProviderRow {
        id: id.clone(),
        kind: input.kind.trim().to_string(),
        name: input.name.trim().to_string(),
        is_custom: true,
        template: input.template,
        variables: input.variables,
        supports_images: input.supports_images,
        streaming: input.streaming,
        needs_reentry,
        created_at: existing.as_ref().map(|row| row.created_at).unwrap_or(now),
        updated_at: now,
    };
    upsert_provider_row(pool, &row, true).await?;
    summarize(row, store)
}

/// Delete a provider row, its credential-store secret, its variable-map entry,
/// its vision overrides and (when selected) the selected-provider pointer.
pub async fn delete_provider(
    pool: &SqlitePool,
    store: &dyn SecretStore,
    id: &str,
) -> Result<(), AppError> {
    let Some(row) = get_provider_row(pool, id).await? else {
        // Idempotent: still clear any stray secret for that id.
        let _ = secrets::delete_provider_secret(store, id);
        return Ok(());
    };

    sqlx::query("DELETE FROM providers WHERE id = ?")
        .bind(id)
        .execute(pool)
        .await
        .map_err(|e| map_storage_error("delete provider", e))?;
    secrets::delete_provider_secret(store, id)?;

    let variables_key = if row.kind == "stt" {
        settings::keys::STT_PROVIDER_VARIABLES
    } else {
        settings::keys::AI_PROVIDER_VARIABLES
    };
    if let Some(Value::Object(map)) = settings::get_setting(pool, variables_key).await? {
        if map.contains_key(id) {
            let mut next = map;
            next.remove(id);
            settings::set_setting(pool, variables_key, &Value::Object(next)).await?;
        }
    }

    if let Some(Value::Object(map)) =
        settings::get_setting(pool, settings::keys::VISION_OVERRIDES).await?
    {
        let prefix = format!("{id}::");
        let before = map.len();
        let mut next = map;
        next.retain(|key, _| !key.starts_with(&prefix));
        if next.len() != before {
            settings::set_setting(pool, settings::keys::VISION_OVERRIDES, &Value::Object(next))
                .await?;
        }
    }

    let selected_key = if row.kind == "stt" {
        settings::keys::SELECTED_STT_PROVIDER
    } else {
        settings::keys::SELECTED_AI_PROVIDER
    };
    if let Some(Value::String(selected)) = settings::get_setting(pool, selected_key).await? {
        if selected == id {
            settings::set_setting(pool, selected_key, &Value::String(String::new())).await?;
        }
    }
    Ok(())
}

/// Copy a provider's stored secret to the clipboard (the UI never gets the raw
/// value back). Returns `false` when no secret is stored.
pub async fn copy_provider_secret(
    store: &dyn SecretStore,
    clipboard: &dyn Clipboard,
    id: &str,
) -> Result<bool, AppError> {
    match secrets::read_provider_secret(store, id)? {
        SecretState::Bound { secret, .. } => {
            clipboard.write_text(&secret)?;
            Ok(true)
        }
        _ => Ok(false),
    }
}

#[cfg(test)]
mod tests;
