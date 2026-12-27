//! Model list resolution and fetch for AI providers.
//!
//! Mirrors the TypeScript `fetchProviderModels` logic in Rust: overrides from
//! the shared registry, an OpenAI-compatible URL derived from the chat
//! template by default, auth headers carried over from the template, and the
//! Gemini key sent in the `x-goog-api-key` header (never in the URL query).

use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{AppError, ErrorCode};
use crate::json_path::get_path;
use crate::net::redact::Redactor;
use crate::net::url_policy::{validate_url, UrlPolicy};
use crate::registry::{ModelListFilter, ModelListResolution, Registry};
use crate::template::{render_string_with_vars, ProviderTemplate, ProviderVariables};

use super::http::{build_client, read_limited_bytes, MAX_BODY_BYTES};

const MODELS_TIMEOUT_SECS: u64 = 15;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelListResult {
    pub models: Vec<String>,
}

/// A fully resolved models request.
#[derive(Debug, Clone)]
pub struct ModelListSpec {
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub list_path: String,
    pub id_path: String,
    pub strip_prefix: Option<String>,
    pub filter: Option<ModelListFilter>,
}

/// Derive an OpenAI-compatible models URL from a chat endpoint URL:
/// `…/chat/completions` → `…/models`, otherwise swap the last path segment
/// for `models`.
pub fn derive_models_url(chat_url: &str) -> Option<String> {
    let trimmed = chat_url.trim();
    if trimmed.is_empty() {
        return None;
    }
    let parsed = url::Url::parse(trimmed).ok()?;
    let path = parsed.path().to_string();
    let new_path = if let Some(prefix) = path.strip_suffix("/chat/completions") {
        format!("{prefix}/models")
    } else if let Some(index) = path.rfind('/') {
        format!("{}/models", &path[..index])
    } else {
        return None;
    };
    let mut out = parsed;
    out.set_path(&new_path);
    out.set_query(None);
    Some(out.to_string())
}

fn rendered_headers(
    template: &ProviderTemplate,
    variables: &ProviderVariables,
) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for (name, value) in &template.headers {
        let Ok(rendered_name) = render_string_with_vars(name, variables) else {
            continue;
        };
        let Ok(rendered_value) = render_string_with_vars(value, variables) else {
            continue;
        };
        if rendered_name.trim().is_empty() || rendered_value.contains("{{") {
            continue;
        }
        out.push((rendered_name, rendered_value));
    }
    out
}

fn is_auth_header(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "authorization" | "x-api-key" | "api-key" | "x-goog-api-key"
    )
}

/// Resolve the model-list request for a provider.
///
/// * `provider_id` is the registry id for built-ins (or a saved custom id);
/// * `template`/`variables` come from the saved provider row or the draft;
/// * `api_key` is the transient/saved secret (may be empty for keyless local servers).
///
/// Returns `Ok(None)` when the provider exposes no model-list endpoint.
pub fn resolve_model_list_spec(
    registry: &Registry,
    provider_id: &str,
    template: &ProviderTemplate,
    variables: &ProviderVariables,
    api_key: &str,
) -> Result<Option<ModelListSpec>, AppError> {
    let mut vars = variables.clone();
    vars.insert("API_KEY".to_string(), api_key.to_string());

    match registry.model_list_resolution(provider_id) {
        ModelListResolution::Unsupported => Ok(None),
        ModelListResolution::Override(descriptor) => {
            let resolved = descriptor.evaluate();
            let mut headers = rendered_headers(template, &vars);
            if let Some(header_name) = resolved.api_key_header.as_deref() {
                headers.retain(|(name, _)| !is_auth_header(name));
                if !api_key.is_empty() {
                    headers.push((header_name.to_string(), api_key.to_string()));
                }
            }
            Ok(Some(ModelListSpec {
                url: resolved.url,
                headers,
                list_path: resolved.list_path,
                id_path: resolved.id_path,
                strip_prefix: resolved.strip_prefix,
                filter: resolved.filter,
            }))
        }
        ModelListResolution::Default => {
            let Some(url) = derive_models_url(&template.url) else {
                return Ok(None);
            };
            Ok(Some(ModelListSpec {
                url,
                headers: rendered_headers(template, &vars),
                list_path: "data".to_string(),
                id_path: "id".to_string(),
                strip_prefix: None,
                filter: None,
            }))
        }
    }
}

/// Extract model ids from a provider's JSON response according to the
/// registry descriptor (list path, id path, prefix strip, capability filter).
pub fn extract_models(
    json: &Value,
    list_path: &str,
    id_path: &str,
    strip_prefix: Option<&str>,
    filter: Option<&ModelListFilter>,
) -> Result<Vec<String>, AppError> {
    let list = match get_path(json, list_path) {
        Ok(Some(value)) => value,
        _ => {
            return Err(AppError::new(
                ErrorCode::ProviderError,
                "The model list response had an unexpected shape.",
            ))
        }
    };
    let Some(items) = list.as_array() else {
        return Err(AppError::new(
            ErrorCode::ProviderError,
            "The model list response had an unexpected shape.",
        ));
    };
    let mut models: Vec<String> = Vec::new();
    for item in items {
        if let Some(filter) = filter {
            let matches = get_path(item, &filter.path)
                .ok()
                .flatten()
                .and_then(|value| value.as_array())
                .map(|values| {
                    values
                        .iter()
                        .any(|value| value.as_str() == Some(filter.includes.as_str()))
                })
                .unwrap_or(false);
            if !matches {
                continue;
            }
        }
        let id = get_path(item, id_path)
            .ok()
            .flatten()
            .and_then(|value| value.as_str())
            .filter(|id| !id.is_empty());
        if let Some(id) = id {
            let stripped = match strip_prefix {
                Some(prefix) if id.starts_with(prefix) => &id[prefix.len()..],
                _ => id,
            };
            models.push(stripped.to_string());
        }
    }
    models.sort();
    if models.is_empty() {
        return Err(AppError::new(
            ErrorCode::ProviderError,
            "The provider returned no models.",
        ));
    }
    Ok(models)
}

/// Execute a resolved model-list request and return the sorted model ids.
pub async fn fetch_models(
    spec: &ModelListSpec,
    redactor: &Redactor,
) -> Result<ModelListResult, AppError> {
    // Draft model-list requests are caller-supplied URLs: enforce the shared
    // outbound policy (https anywhere, plaintext loopback only, no userinfo).
    let parsed_url = validate_url(&spec.url, UrlPolicy::strict())
        .map_err(|error| AppError::new(ErrorCode::InvalidUrl, redactor.redact(&error.message)))?;
    if !matches!(parsed_url.scheme(), "http" | "https") {
        return Err(AppError::new(
            ErrorCode::UnsupportedScheme,
            format!("Unsupported URL scheme '{}'", parsed_url.scheme()),
        ));
    }
    let client = build_client(Some(Duration::from_secs(MODELS_TIMEOUT_SECS)))?;
    let mut request = client.get(parsed_url);
    for (name, value) in &spec.headers {
        request = request.header(name.as_str(), value.as_str());
    }
    let response = request.send().await.map_err(|error| {
        if error.is_timeout() {
            AppError::new(
                ErrorCode::Timeout,
                format!("Model list request timed out after {MODELS_TIMEOUT_SECS} s."),
            )
        } else {
            AppError::new(
                ErrorCode::Network,
                redactor.redact(&format!("Model list request failed: {error}")),
            )
        }
    })?;
    let status = response.status();
    if !status.is_success() {
        let snippet = match read_limited_bytes(response, 4096).await {
            Ok(bytes) => redactor.snippet(&String::from_utf8_lossy(&bytes), 300),
            Err(_) => String::new(),
        };
        return Err(AppError::new(
            ErrorCode::ProviderError,
            if snippet.trim().is_empty() {
                format!("Model list request failed: HTTP {}", status.as_u16())
            } else {
                format!(
                    "Model list request failed: HTTP {}: {}",
                    status.as_u16(),
                    snippet
                )
            },
        ));
    }
    let bytes = read_limited_bytes(response, MAX_BODY_BYTES)
        .await
        .map_err(|error| AppError::new(error.code, redactor.redact(&error.message)))?;
    let json: Value = serde_json::from_slice(&bytes).map_err(|error| {
        AppError::new(
            ErrorCode::ProviderError,
            format!("Model list response was not valid JSON: {error}"),
        )
    })?;
    let models = extract_models(
        &json,
        &spec.list_path,
        &spec.id_path,
        spec.strip_prefix.as_deref(),
        spec.filter.as_ref(),
    )?;
    Ok(ModelListResult { models })
}

#[cfg(test)]
mod tests;
