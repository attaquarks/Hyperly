//! Parse a legacy `curl` command string into a structured [`ProviderTemplate`].
//!
//! Supports the shapes Hyperly stores in `curl_custom_ai_providers` and the
//! built-in registry: `curl [flags] <url>` with `-X/--request`, `-H/--header`,
//! `-d/--data/--data-raw/--data-binary`, `--url`, shell-style single/double
//! quotes and backslash line continuations. The body must be inline JSON.

use std::collections::BTreeMap;

use serde_json::Value;

use crate::error::{AppError, ErrorCode};
use crate::template::ProviderTemplate;

fn invalid(message: impl Into<String>) -> AppError {
    AppError::new(ErrorCode::InvalidTemplate, message)
}

fn parse_header(raw: &str, headers: &mut BTreeMap<String, String>) -> Result<(), AppError> {
    let Some((name, value)) = raw.split_once(':') else {
        return Err(invalid(format!("curl header has no ':': {raw}")));
    };
    let name = name.trim();
    if name.is_empty() {
        return Err(invalid("curl header name is empty"));
    }
    if name.contains(['\r', '\n']) || value.contains(['\r', '\n']) {
        return Err(invalid("curl header contains a forbidden newline"));
    }
    headers.insert(name.to_string(), value.trim().to_string());
    Ok(())
}

/// Shell-like tokenizer: whitespace-separated tokens, single/double quotes,
/// backslash-newline continuations. A malformed (unterminated) quote is an
/// error so a broken hand-written template is reported rather than guessed.
fn tokenize(input: &str) -> Result<Vec<String>, AppError> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut in_token = false;
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        match ch {
            '\\' => match chars.peek() {
                Some('\n') => {
                    chars.next();
                }
                Some('\r') => {
                    chars.next();
                    if chars.peek() == Some(&'\n') {
                        chars.next();
                    }
                }
                _ => {
                    in_token = true;
                    current.push(ch);
                }
            },
            '\'' => {
                in_token = true;
                let mut closed = false;
                while let Some(c) = chars.next() {
                    if c == '\'' {
                        closed = true;
                        break;
                    }
                    current.push(c);
                }
                if !closed {
                    return Err(invalid("curl template has an unterminated single quote"));
                }
            }
            '"' => {
                in_token = true;
                let mut closed = false;
                while let Some(c) = chars.next() {
                    match c {
                        '"' => {
                            closed = true;
                            break;
                        }
                        '\\' => {
                            if let Some(next) = chars.next() {
                                match next {
                                    'n' => current.push('\n'),
                                    'r' => current.push('\r'),
                                    't' => current.push('\t'),
                                    other => current.push(other),
                                }
                            }
                        }
                        other => current.push(other),
                    }
                }
                if !closed {
                    return Err(invalid("curl template has an unterminated double quote"));
                }
            }
            c if c.is_whitespace() => {
                if in_token {
                    tokens.push(std::mem::take(&mut current));
                    in_token = false;
                }
            }
            c => {
                in_token = true;
                current.push(c);
            }
        }
    }
    if in_token {
        tokens.push(current);
    }
    Ok(tokens)
}

/// Parse a curl JSON body. A legacy template can carry a stray trailing `}`
/// (e.g. the stored Gemini template ends with `}'}`); accept the longest valid
/// JSON prefix by trimming trailing closing braces when the strict parse fails.
fn parse_json_body(raw: &str) -> Result<Value, AppError> {
    let mut candidate = raw;
    loop {
        if let Ok(value) = serde_json::from_str::<Value>(candidate) {
            return Ok(value);
        }
        if let Some(stripped) = candidate.strip_suffix('}') {
            candidate = stripped;
        } else {
            break;
        }
    }
    Err(invalid(format!(
        "curl body is not valid JSON: {}",
        serde_json::from_str::<Value>(raw).unwrap_err()
    )))
}

/// Parse a curl command into a structured template.
pub fn parse_curl(input: &str) -> Result<ProviderTemplate, AppError> {
    let tokens = tokenize(input.trim())?;
    if tokens.is_empty() {
        return Err(invalid("curl template is empty"));
    }
    let mut iter = tokens.into_iter().peekable();
    let mut url: Option<String> = None;
    let mut method: Option<String> = None;
    let mut headers: BTreeMap<String, String> = BTreeMap::new();
    let mut body: Option<String> = None;

    while let Some(token) = iter.next() {
        match token.as_str() {
            "curl" => continue,
            "-X" | "--request" => {
                if let Some(value) = iter.next() {
                    method = Some(value.trim().to_ascii_uppercase());
                }
            }
            "-H" | "--header" => {
                if let Some(value) = iter.next() {
                    parse_header(&value, &mut headers)?;
                }
            }
            "-d" | "--data" | "--data-raw" | "--data-binary" | "--data-ascii" => {
                if let Some(value) = iter.next() {
                    body = Some(value);
                }
            }
            "--url" => {
                if let Some(value) = iter.next() {
                    url = Some(value);
                }
            }
            "-A" | "--user-agent" => {
                if let Some(value) = iter.next() {
                    headers.insert("User-Agent".to_string(), value);
                }
            }
            "-u" | "--user" | "-e" | "--referer" | "-b" | "--cookie" | "-m" | "--max-time" => {
                let _ = iter.next();
            }
            other
                if other.starts_with("--header=")
                    || other.starts_with("--data-raw=")
                    || other.starts_with("--data=")
                    || other.starts_with("--url=")
                    || other.starts_with("--request=") =>
            {
                let (flag, value) = other.split_once('=').unwrap_or((other, ""));
                match flag {
                    "--header" => parse_header(value, &mut headers)?,
                    "--data-raw" | "--data" => body = Some(value.to_string()),
                    "--url" => url = Some(value.to_string()),
                    "--request" => method = Some(value.trim().to_ascii_uppercase()),
                    _ => {}
                }
            }
            other if other.starts_with('-') => {
                // Combined short flags like -XPOST / -H'X: y' / -d'...'.
                if let Some(rest) = other.strip_prefix("-X") {
                    if !rest.is_empty() {
                        method = Some(rest.trim().to_ascii_uppercase());
                    }
                } else if let Some(rest) = other.strip_prefix("-H") {
                    if !rest.is_empty() {
                        parse_header(rest, &mut headers)?;
                    }
                } else if let Some(rest) = other.strip_prefix("-d") {
                    if !rest.is_empty() {
                        body = Some(rest.to_string());
                    }
                }
                // Unknown no-value flags (-s, -L, ...) are ignored.
            }
            _ => {
                if url.is_none() {
                    url = Some(token);
                }
            }
        }
    }

    let url = url.ok_or_else(|| invalid("curl template has no URL"))?;
    let method = method.unwrap_or_else(|| {
        if body.is_some() {
            "POST".to_string()
        } else {
            "GET".to_string()
        }
    });
    if !matches!(
        method.as_str(),
        "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD"
    ) {
        return Err(invalid(format!("unsupported curl HTTP method '{method}'")));
    }
    let body = match body {
        Some(raw) if !raw.trim().is_empty() => Some(parse_json_body(raw.trim())?),
        _ => None,
    };
    Ok(ProviderTemplate {
        method,
        url,
        headers,
        body,
        response_content_path: None,
        streaming: false,
    })
}
