//! Secret redaction helpers.
//!
//! Every error/status surface that can carry provider-supplied text passes
//! through these helpers: known secrets are replaced with `[redacted]`, URLs
//! have credentials and sensitive query values masked, and response bodies are
//! truncated to a bounded snippet on a character boundary.

/// Replacement text for redacted values.
pub const REDACTED: &str = "[redacted]";

/// Query-parameter names whose values are treated as credentials.
const SENSITIVE_PARAM_NAMES: [&str; 14] = [
    "key",
    "api_key",
    "apikey",
    "api-key",
    "token",
    "access_token",
    "auth",
    "authorization",
    "x-api-key",
    "x-goog-api-key",
    "subscription-key",
    "api-subscription-key",
    "password",
    "secret",
];

fn is_sensitive_param(name: &str) -> bool {
    let normalized = name.trim().to_ascii_lowercase();
    SENSITIVE_PARAM_NAMES
        .iter()
        .any(|candidate| *candidate == normalized)
        || normalized.ends_with("_key")
        || normalized.ends_with("-key")
        || normalized.ends_with("_token")
        || normalized.ends_with("-token")
}

/// Percent-encode a value the way it would appear in a URL query or path.
fn percent_encode(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.as_bytes() {
        let ch = *byte as char;
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | '~') {
            out.push(ch);
        } else {
            out.push_str(&format!("%{:02X}", byte));
        }
    }
    out
}

/// Replace every occurrence of every supplied secret in `text`.
///
/// Secrets are matched raw, trimmed, and percent-encoded, longest first so a
/// shorter secret cannot leave a fragment of a longer one behind. Empty
/// secrets are ignored.
pub fn redact_secrets(text: &str, secrets: &[String]) -> String {
    let mut candidates: Vec<String> = Vec::new();
    for secret in secrets {
        let trimmed = secret.trim();
        if trimmed.is_empty() {
            continue;
        }
        candidates.push(secret.clone());
        if trimmed != secret {
            candidates.push(trimmed.to_string());
        }
        let encoded = percent_encode(trimmed);
        if encoded != trimmed {
            candidates.push(encoded);
        }
    }
    candidates.sort_by(|a, b| b.len().cmp(&a.len()));
    candidates.dedup();
    if candidates.is_empty() {
        return text.to_string();
    }
    let mut out = text.to_string();
    for candidate in candidates {
        if candidate.is_empty() {
            continue;
        }
        out = out.replace(&candidate, REDACTED);
    }
    out
}

/// Redact credentials out of a URL string for error messages.
///
/// Removes userinfo and masks sensitive query parameters. If the string is not
/// a parseable absolute URL, a best-effort scan masks query values whose key
/// looks like a credential.
pub fn redact_url(raw: &str) -> String {
    let trimmed = raw.trim();
    match url::Url::parse(trimmed) {
        Ok(parsed) => rebuild_redacted_url(&parsed),
        Err(_) => redact_query_pairs_fallback(trimmed),
    }
}

fn percent_decode(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() + 1 && i + 2 < bytes.len() {
            let hex = &raw[i + 1..i + 3];
            if let Ok(value) = u8::from_str_radix(hex, 16) {
                out.push(value);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn rebuild_redacted_url(parsed: &url::Url) -> String {
    let mut out = String::new();
    out.push_str(parsed.scheme());
    out.push(':');
    if let Some(host) = parsed.host_str() {
        out.push_str("//");
        out.push_str(host);
        if let Some(port) = parsed.port() {
            out.push(':');
            out.push_str(&port.to_string());
        }
    }
    out.push_str(parsed.path());
    if let Some(query) = parsed.query() {
        out.push('?');
        let redacted: Vec<String> = query
            .split('&')
            .map(|pair| match pair.split_once('=') {
                Some((key, _value)) if is_sensitive_param(&percent_decode(key)) => {
                    format!("{key}={REDACTED}")
                }
                _ => pair.to_string(),
            })
            .collect();
        out.push_str(&redacted.join("&"));
    }
    if let Some(fragment) = parsed.fragment() {
        out.push('#');
        out.push_str(fragment);
    }
    out
}

fn redact_query_pairs_fallback(raw: &str) -> String {
    let (base, fragment) = match raw.split_once('#') {
        Some((head, fragment)) => (head, Some(fragment)),
        None => (raw, None),
    };
    let (path, query) = match base.split_once('?') {
        Some((path, query)) => (path, query),
        None => (base, ""),
    };
    if query.is_empty() {
        return raw.to_string();
    }
    let redacted: Vec<String> = query
        .split('&')
        .map(|pair| match pair.split_once('=') {
            Some((key, _value)) if is_sensitive_param(key) => format!("{key}={REDACTED}"),
            _ => pair.to_string(),
        })
        .collect();
    let mut out = format!("{}?{}", path, redacted.join("&"));
    if let Some(fragment) = fragment {
        out.push('#');
        out.push_str(fragment);
    }
    out
}

/// Truncate a body snippet to at most `max_chars` characters, appending an
/// ellipsis when truncated. Never splits a UTF-8 character.
pub fn body_snippet(text: &str, max_chars: usize) -> String {
    if max_chars == 0 {
        return String::new();
    }
    let mut chars = text.chars();
    let mut out = String::new();
    let mut count = 0usize;
    while count < max_chars {
        match chars.next() {
            Some(ch) => {
                out.push(ch);
                count += 1;
            }
            None => return out,
        }
    }
    if chars.next().is_some() {
        out.push('\u{2026}');
    }
    out
}

/// Mask a stored secret for display: only the last four characters of secrets
/// longer than eight characters are shown; everything shorter is fully masked.
pub fn mask_secret(secret: &str) -> String {
    let trimmed = secret.trim();
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 8 {
        return "****".to_string();
    }
    let tail: String = chars[chars.len() - 4..].iter().collect();
    format!("****{tail}")
}

/// A redactor primed with the secrets relevant to one request.
#[derive(Debug, Clone, Default)]
pub struct Redactor {
    secrets: Vec<String>,
}

impl Redactor {
    pub fn new<S: AsRef<str>>(secrets: &[S]) -> Self {
        let secrets: Vec<String> = secrets
            .iter()
            .map(|secret| secret.as_ref().to_string())
            .filter(|secret| !secret.trim().is_empty())
            .collect();
        Self { secrets }
    }

    pub fn empty() -> Self {
        Self::default()
    }

    pub fn is_empty(&self) -> bool {
        self.secrets.is_empty()
    }

    /// Redact known secrets from arbitrary text.
    pub fn redact(&self, text: &str) -> String {
        redact_secrets(text, &self.secrets)
    }

    /// Redact known secrets AND URL credentials/query values.
    pub fn redact_url(&self, raw_url: &str) -> String {
        self.redact(&redact_url(raw_url))
    }

    /// Redact, then bound to a snippet of at most `max_chars` characters.
    pub fn snippet(&self, text: &str, max_chars: usize) -> String {
        let secret_redacted = self.redact(text);
        let url_redacted = redact_url(&secret_redacted);
        body_snippet(&url_redacted, max_chars)
    }
}

#[cfg(test)]
mod tests;
