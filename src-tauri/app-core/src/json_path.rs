//! JSON path lookup with JavaScript `getByPath` parity.
//!
//! Supported path syntax:
//! - dotted object keys: `choices[0].message.content`
//! - numeric segments as array indices or object keys: `results.0.transcript`
//! - bracket indices: `choices[0].message`, `m[0][1]`
//! - quoted bracket keys: `data["a.b"]`, `data['a.b']`
//! - leading dots and surrounding whitespace are ignored
//!
//! An empty path resolves to the root value. Missing keys, out-of-range
//! indices and scalar traversal return `None` (never panic).

use serde_json::Value;

use crate::error::{AppError, ErrorCode};

/// One step of a parsed JSON path.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Segment {
    Key(String),
    Index(usize),
}

/// Parse a path string into segments.
///
/// Returns `ErrorCode::InvalidInput` for malformed paths such as an unclosed
/// bracket, an empty bracket `[]`, or an unterminated quoted key.
pub fn parse_path(path: &str) -> Result<Vec<Segment>, AppError> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let chars: Vec<char> = trimmed.chars().collect();
    let mut segments = Vec::new();
    let mut i = 0usize;
    // Skip leading dots (".a.b" behaves like "a.b").
    while i < chars.len() && chars[i] == '.' {
        i += 1;
    }
    let mut current = String::new();
    let mut have_token = false;

    let flush_key = |current: &mut String, have_token: &mut bool, segments: &mut Vec<Segment>| {
        if *have_token {
            let token = std::mem::take(current);
            *have_token = false;
            // A bare all-digit token behaves as an index (array) but still
            // falls back to an object key lookup in `get_path`.
            if !token.is_empty() && token.chars().all(|c| c.is_ascii_digit()) {
                if let Ok(index) = token.parse::<usize>() {
                    segments.push(Segment::Index(index));
                    return;
                }
            }
            segments.push(Segment::Key(token));
        }
    };

    while i < chars.len() {
        let ch = chars[i];
        match ch {
            '.' => {
                flush_key(&mut current, &mut have_token, &mut segments);
                i += 1;
            }
            '[' => {
                flush_key(&mut current, &mut have_token, &mut segments);
                // Find the matching closing bracket, respecting quotes.
                let mut j = i + 1;
                let mut quote: Option<char> = None;
                let mut key = String::new();
                let mut closed = false;
                while j < chars.len() {
                    let c = chars[j];
                    if let Some(q) = quote {
                        if c == '\\' && j + 1 < chars.len() {
                            key.push(chars[j + 1]);
                            j += 2;
                            continue;
                        }
                        if c == q {
                            quote = None;
                            j += 1;
                            continue;
                        }
                        key.push(c);
                        j += 1;
                    } else if c == '"' || c == '\'' {
                        quote = Some(c);
                        j += 1;
                    } else if c == ']' {
                        closed = true;
                        break;
                    } else {
                        key.push(c);
                        j += 1;
                    }
                }
                if !closed || quote.is_some() {
                    return Err(AppError::invalid_input(format!(
                        "invalid JSON path '{trimmed}': unclosed bracket"
                    )));
                }
                let key = key.trim().to_string();
                if key.is_empty() {
                    return Err(AppError::invalid_input(format!(
                        "invalid JSON path '{trimmed}': empty bracket"
                    )));
                }
                if key.chars().all(|c| c.is_ascii_digit()) {
                    let index = key.parse::<usize>().map_err(|_| {
                        AppError::invalid_input(format!(
                            "invalid JSON path '{trimmed}': index out of range"
                        ))
                    })?;
                    segments.push(Segment::Index(index));
                } else {
                    segments.push(Segment::Key(key));
                }
                i = j + 1;
            }
            ']' => {
                return Err(AppError::invalid_input(format!(
                    "invalid JSON path '{trimmed}': unexpected ]"
                )));
            }
            _ => {
                current.push(ch);
                have_token = true;
                i += 1;
            }
        }
    }
    flush_key(&mut current, &mut have_token, &mut segments);
    Ok(segments)
}

/// Resolve `path` against `value`.
///
/// Returns `Ok(None)` when the path is valid but does not resolve to a value.
/// Returns `Err(InvalidInput)` for a malformed path.
pub fn get_path<'a>(value: &'a Value, path: &str) -> Result<Option<&'a Value>, AppError> {
    let segments = parse_path(path)?;
    let mut current = value;
    for segment in segments {
        match segment {
            Segment::Key(key) => match current.as_object().and_then(|map| map.get(&key)) {
                Some(next) => current = next,
                None => return Ok(None),
            },
            Segment::Index(index) => match current {
                Value::Array(items) => match items.get(index) {
                    Some(next) => current = next,
                    None => return Ok(None),
                },
                Value::Object(map) => match map.get(&index.to_string()) {
                    Some(next) => current = next,
                    None => return Ok(None),
                },
                _ => return Ok(None),
            },
        }
    }
    Ok(Some(current))
}

/// Resolve a path to a string value.
///
/// Returns `Ok(None)` when the path is missing or the value is not a JSON
/// string. No trimming is performed (callers decide).
pub fn get_path_string(value: &Value, path: &str) -> Result<Option<String>, AppError> {
    Ok(get_path(value, path)?.and_then(|found| found.as_str().map(str::to_string)))
}

/// Resolve a path that must exist, returning a `JsonPathNotFound` error
/// otherwise.
pub fn require_path<'a>(value: &'a Value, path: &str) -> Result<&'a Value, AppError> {
    get_path(value, path)?.ok_or_else(|| {
        AppError::new(
            ErrorCode::JsonPathNotFound,
            format!("response JSON has no value at path '{path}'"),
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn dotted_and_bracket_paths() {
        let value = json!({
            "choices": [{"message": {"content": "hello"}}],
            "data": {"text": "hi"}
        });
        assert_eq!(
            get_path_string(&value, "choices[0].message.content")
                .unwrap()
                .as_deref(),
            Some("hello")
        );
        assert_eq!(
            get_path_string(&value, "choices.0.message.content")
                .unwrap()
                .as_deref(),
            Some("hello")
        );
        assert_eq!(
            get_path_string(&value, "data.text").unwrap().as_deref(),
            Some("hi")
        );
    }

    #[test]
    fn nested_arrays_and_quoted_keys() {
        let value = json!({
            "m": [[1, 2], [3, 4]],
            "data": {"a.b": {"x": "y"}, "q\"k": 1},
            "list": [{"v": "first"}, {"v": "second"}]
        });
        assert_eq!(get_path(&value, "m[1][0]").unwrap(), Some(&json!(3)));
        assert_eq!(
            get_path(&value, "data[\"a.b\"].x").unwrap(),
            Some(&json!("y"))
        );
        assert_eq!(
            get_path(&value, "data['a.b'].x").unwrap(),
            Some(&json!("y"))
        );
        assert_eq!(
            get_path(&value, "data[\"q\\\"k\"]").unwrap(),
            Some(&json!(1))
        );
        assert_eq!(
            get_path_string(&value, "list[1].v").unwrap().as_deref(),
            Some("second")
        );
    }

    #[test]
    fn numeric_object_keys_and_leading_dots() {
        let value = json!({"0": {"name": "zero"}, "a": {"1": "one"}});
        assert_eq!(get_path(&value, "[0].name").unwrap(), Some(&json!("zero")));
        assert_eq!(get_path(&value, "a.1").unwrap(), Some(&json!("one")));
        assert_eq!(get_path(&value, ".a.1").unwrap(), Some(&json!("one")));
        assert_eq!(get_path(&value, "  a.1  ").unwrap(), Some(&json!("one")));
    }

    #[test]
    fn missing_paths_and_wrong_types_return_none() {
        let value = json!({"a": {"b": 1}, "list": [1]});
        assert_eq!(get_path(&value, "a.missing").unwrap(), None);
        assert_eq!(get_path(&value, "list[5]").unwrap(), None);
        assert_eq!(get_path(&value, "a.b.c").unwrap(), None);
        assert_eq!(get_path_string(&value, "a.b").unwrap(), None);
        assert_eq!(get_path(&value, "list[0][0]").unwrap(), None);
    }

    #[test]
    fn empty_path_returns_root() {
        let value = json!({"a": 1});
        assert_eq!(get_path(&value, "").unwrap(), Some(&value));
        assert_eq!(get_path(&value, "   ").unwrap(), Some(&value));
    }

    #[test]
    fn require_path_errors_with_json_path_not_found() {
        let value = json!({"a": 1});
        assert_eq!(require_path(&value, "a").unwrap(), &json!(1));
        let err = require_path(&value, "missing").unwrap_err();
        assert_eq!(err.code, ErrorCode::JsonPathNotFound);
    }

    #[test]
    fn malformed_paths_are_invalid_input() {
        let value = json!({"a": 1});
        for bad in ["a[", "a[]", "a[0", "a]", "a[\"unterminated]", "a['x'"] {
            let err = get_path(&value, bad).unwrap_err();
            assert_eq!(err.code, ErrorCode::InvalidInput, "{bad}");
        }
    }

    #[test]
    fn parse_path_segments() {
        assert_eq!(
            parse_path("a.b[0][2].c").unwrap(),
            vec![
                Segment::Key("a".into()),
                Segment::Key("b".into()),
                Segment::Index(0),
                Segment::Index(2),
                Segment::Key("c".into()),
            ]
        );
        assert_eq!(parse_path("").unwrap(), Vec::<Segment>::new());
    }
}
