//! Structured provider request templates with content isolation.
//!
//! A [`ProviderTemplate`] describes an outbound provider request (method, URL,
//! headers, JSON body, response content path, streaming flag). Rendering has
//! two distinct classes of placeholders:
//!
//! * **Provider variables** (`{{API_KEY}}`, `{{MODEL}}`, any custom key in the
//!   variables map) are substituted in the URL, header names/values and body
//!   template strings.
//! * **Content slots** (`{{SYSTEM_PROMPT}}`, `{{TEXT}}`, `{{HISTORY}}`,
//!   `{{IMAGE}}`) are inserted as *data* and are never re-scanned: a user
//!   message or system prompt containing `{{API_KEY}}` stays literal.
//!
//! Substitution is single-pass and literal — replacement values are never
//! rescanned for further placeholders, and no `$`-style replacement semantics
//! apply.
//!
//! Body rules:
//! * an array element that is exactly the string `"{{HISTORY}}"` expands into
//!   the serialised history messages (each inserted verbatim, un-scanned);
//! * an array element whose subtree contains `{{IMAGE}}` is cloned once per
//!   supplied image; with zero images the element is removed;
//! * `{{IMAGE}}` / `{{HISTORY}}` anywhere else is an `InvalidTemplate` error.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{AppError, ErrorCode};

/// Provider variables (on-secret/secret values referenced as `{{NAME}}`).
pub type ProviderVariables = BTreeMap<String, String>;

/// Placeholder names that are content slots rather than provider variables.
pub const CONTENT_SLOTS: [&str; 4] = ["TEXT", "SYSTEM_PROMPT", "HISTORY", "IMAGE"];

fn default_method() -> String {
    "POST".to_string()
}

/// Structured provider request template.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderTemplate {
    #[serde(default = "default_method")]
    pub method: String,
    pub url: String,
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    #[serde(default)]
    pub body: Option<Value>,
    #[serde(default)]
    pub response_content_path: Option<String>,
    #[serde(default)]
    pub streaming: bool,
}

/// One chat history message inserted at a `{{HISTORY}}` slot.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatMessage {
    pub role: String,
    pub content: Value,
}

/// Content inserted into a template after variable substitution.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TemplateContent {
    /// `{{TEXT}}` — the current user message.
    pub text: String,
    /// `{{SYSTEM_PROMPT}}` — the composed system prompt.
    pub system_prompt: String,
    /// `{{HISTORY}}` — prior conversation messages, newest last.
    pub history: Vec<ChatMessage>,
    /// `{{IMAGE}}` — one entry per image (usually a `data:` URL).
    pub images: Vec<String>,
}

/// A fully rendered request ready for the HTTP client.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RenderedRequest {
    pub method: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Option<Value>,
}

/// Render `template` with the supplied provider `vars` and `content`.
///
/// Returns `ErrorCode::MissingVariable` when a provider variable has no value,
/// `ErrorCode::InvalidScheme`-free (`InvalidUrl`/`InvalidTemplate`) when the
/// template is malformed, and `ErrorCode::InvalidHeader` for header names or
/// values containing control characters.
pub fn render_template(
    template: &ProviderTemplate,
    vars: &ProviderVariables,
    content: &TemplateContent,
) -> Result<RenderedRequest, AppError> {
    let method = template.method.trim().to_ascii_uppercase();
    if !matches!(
        method.as_str(),
        "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD"
    ) {
        return Err(AppError::new(
            ErrorCode::InvalidTemplate,
            format!("Unsupported HTTP method '{}'", template.method),
        ));
    }
    if template.url.trim().is_empty() {
        return Err(AppError::new(
            ErrorCode::InvalidTemplate,
            "Template URL is empty",
        ));
    }
    let url = substitute(&template.url, vars, None, None)?;
    let mut headers = Vec::with_capacity(template.headers.len());
    for (raw_name, raw_value) in &template.headers {
        let name = substitute(raw_name, vars, None, None)?;
        let value = substitute(raw_value, vars, None, None)?;
        validate_header(&name, &value)?;
        headers.push((name, value));
    }
    let body = match &template.body {
        Some(body) => Some(render_value(body.clone(), vars, content)?),
        None => None,
    };
    Ok(RenderedRequest {
        method,
        url,
        headers,
        body,
    })
}

/// Substitute provider variables into a plain string (no content slots are
/// allowed; `{{TEXT}}` etc. are rejected as `InvalidTemplate`).
pub fn render_string_with_vars(input: &str, vars: &ProviderVariables) -> Result<String, AppError> {
    substitute(input, vars, None, None)
}

/// Render a JSON value tree by substituting provider variables in every string
/// leaf. Used by callers with a JSON body template (e.g. custom STT) that have
/// no content slots. Replacement values are inserted literally and are not
/// rescanned.
pub fn render_value_with_vars(value: &Value, vars: &ProviderVariables) -> Result<Value, AppError> {
    match value {
        Value::String(text) => Ok(Value::String(substitute(text, vars, None, None)?)),
        Value::Array(items) => {
            let mut out = Vec::with_capacity(items.len());
            for item in items {
                out.push(render_value_with_vars(item, vars)?);
            }
            Ok(Value::Array(out))
        }
        Value::Object(map) => {
            let mut out = serde_json::Map::new();
            for (key, field) in map {
                out.insert(key.clone(), render_value_with_vars(field, vars)?);
            }
            Ok(Value::Object(out))
        }
        other => Ok(other.clone()),
    }
}

/// Render one body/subtree value.
fn render_value(
    value: Value,
    vars: &ProviderVariables,
    content: &TemplateContent,
) -> Result<Value, AppError> {
    match value {
        Value::String(text) => {
            if text.trim() == "{{HISTORY}}" {
                return Err(AppError::new(
                    ErrorCode::InvalidTemplate,
                    "{{HISTORY}} must be a standalone element of an array",
                ));
            }
            Ok(Value::String(substitute(&text, vars, Some(content), None)?))
        }
        Value::Array(items) => {
            let mut out = Vec::new();
            for item in items {
                if let Value::String(text) = &item {
                    if text.trim() == "{{HISTORY}}" {
                        for message in &content.history {
                            out.push(serde_json::to_value(message)?);
                        }
                        continue;
                    }
                }
                if contains_image_slot(&item) {
                    if content.images.is_empty() {
                        continue;
                    }
                    for image in &content.images {
                        out.push(render_value_with_image(item.clone(), vars, content, image)?);
                    }
                    continue;
                }
                out.push(render_value(item, vars, content)?);
            }
            Ok(Value::Array(out))
        }
        Value::Object(map) => {
            let mut out = serde_json::Map::new();
            for (key, field) in map {
                out.insert(key, render_value(field, vars, content)?);
            }
            Ok(Value::Object(out))
        }
        other => Ok(other),
    }
}

/// Render a cloned image-part subtree seen for exactly one image.
fn render_value_with_image(
    value: Value,
    vars: &ProviderVariables,
    content: &TemplateContent,
    image: &str,
) -> Result<Value, AppError> {
    match value {
        Value::String(text) => Ok(Value::String(substitute(
            &text,
            vars,
            Some(content),
            Some(image),
        )?)),
        Value::Array(items) => {
            let mut out = Vec::with_capacity(items.len());
            for item in items {
                out.push(render_value_with_image(item, vars, content, image)?);
            }
            Ok(Value::Array(out))
        }
        Value::Object(map) => {
            let mut out = serde_json::Map::new();
            for (key, field) in map {
                out.insert(key, render_value_with_image(field, vars, content, image)?);
            }
            Ok(Value::Object(out))
        }
        other => Ok(other),
    }
}

fn contains_image_slot(value: &Value) -> bool {
    match value {
        Value::String(text) => find_slot(text, "IMAGE"),
        Value::Array(items) => items.iter().any(contains_image_slot),
        Value::Object(map) => map.values().any(contains_image_slot),
        _ => false,
    }
}

/// True when `input` contains the placeholder token `{{name}}` (ignoring
/// inner whitespace).
fn find_slot(input: &str, name: &str) -> bool {
    let mut rest = input;
    while let Some(start) = rest.find("{{") {
        let after = &rest[start + 2..];
        if let Some(end) = after.find("}}") {
            if after[..end].trim() == name {
                return true;
            }
            rest = &after[end + 2..];
        } else {
            return false;
        }
    }
    false
}

/// Single-pass placeholder substitution.
///
/// * `content` enables `{{TEXT}}`, `{{SYSTEM_PROMPT}}`; when `None` those
///   slots are rejected (URL/headers never accept content).
/// * `image` supplies the value for `{{IMAGE}}` inside one expanded part.
fn substitute(
    input: &str,
    vars: &ProviderVariables,
    content: Option<&TemplateContent>,
    image: Option<&str>,
) -> Result<String, AppError> {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(start) = rest.find("{{") {
        out.push_str(&rest[..start]);
        let after_open = &rest[start + 2..];
        let Some(end) = after_open.find("}}") else {
            return Err(AppError::new(
                ErrorCode::InvalidTemplate,
                "Unclosed '{{' placeholder in template",
            ));
        };
        let raw_name = &after_open[..end];
        let name = raw_name.trim();
        if name.is_empty()
            || !name
                .chars()
                .all(|ch| ch.is_ascii_alphanumeric() || ch == '_')
        {
            return Err(AppError::new(
                ErrorCode::InvalidTemplate,
                format!("Invalid placeholder '{{{{{}}}}}' in template", raw_name),
            ));
        }
        match name {
            "TEXT" => match content {
                Some(content) => out.push_str(&content.text),
                None => {
                    return Err(AppError::new(
                        ErrorCode::InvalidTemplate,
                        "{{TEXT}} is only allowed in the request body",
                    ))
                }
            },
            "SYSTEM_PROMPT" => match content {
                Some(content) => out.push_str(&content.system_prompt),
                None => {
                    return Err(AppError::new(
                        ErrorCode::InvalidTemplate,
                        "{{SYSTEM_PROMPT}} is only allowed in the request body",
                    ))
                }
            },
            "IMAGE" => match image {
                Some(image) => out.push_str(image),
                None => {
                    return Err(AppError::new(
                        ErrorCode::InvalidTemplate,
                        "{{IMAGE}} must appear inside an array element",
                    ))
                }
            },
            "HISTORY" => {
                return Err(AppError::new(
                    ErrorCode::InvalidTemplate,
                    "{{HISTORY}} must be a standalone element of an array",
                ))
            }
            variable => {
                if let Some(value) = lookup_variable(vars, variable) {
                    out.push_str(value);
                } else {
                    return Err(AppError::new(
                        ErrorCode::MissingVariable,
                        format!("Missing required provider variable '{{{{{variable}}}}}'"),
                    ));
                }
            }
        }
        rest = &after_open[end + 2..];
    }
    out.push_str(rest);
    Ok(out)
}

fn lookup_variable<'a>(vars: &'a ProviderVariables, name: &str) -> Option<&'a str> {
    if let Some(value) = vars.get(name) {
        return Some(value);
    }
    // Case-insensitive fallback for legacy templates.
    vars.iter()
        .find(|(key, _)| key.eq_ignore_ascii_case(name))
        .map(|(_, value)| value.as_str())
}

/// Validate an HTTP header name/value pair (token characters, no CR/LF or
/// control characters in the value).
pub fn validate_header(name: &str, value: &str) -> Result<(), AppError> {
    if name.is_empty() {
        return Err(AppError::new(
            ErrorCode::InvalidHeader,
            "Header name is empty",
        ));
    }
    let valid_name = name.bytes().all(|byte| {
        byte.is_ascii_alphanumeric()
            || matches!(
                byte,
                b'!' | b'#'
                    | b'$'
                    | b'%'
                    | b'&'
                    | b'\''
                    | b'*'
                    | b'+'
                    | b'-'
                    | b'.'
                    | b'^'
                    | b'_'
                    | b'`'
                    | b'|'
                    | b'~'
            )
    });
    if !valid_name {
        return Err(AppError::new(
            ErrorCode::InvalidHeader,
            format!("Invalid header name '{}'", name),
        ));
    }
    if value
        .bytes()
        .any(|byte| byte == b'\r' || byte == b'\n' || byte == 0 || (byte < 0x20 && byte != b'\t'))
    {
        return Err(AppError::new(
            ErrorCode::InvalidHeader,
            format!("Header '{}' contains a forbidden control character", name),
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests;
