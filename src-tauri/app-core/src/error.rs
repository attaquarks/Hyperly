//! Structured, serialisable application errors.
//!
//! Every fallible primitive in `hyperly-core` returns `AppError` so the Tauri
//! command layer can map failures onto one shape instead of ad-hoc strings.
//! The `Serialize` representation is `{ "code": "snake_case", "message": "..." }`
//! with camelCase field names matching the rest of the Wire DTOs.

use std::fmt;

/// Machine-readable error category. Serialises as `snake_case`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    /// Caller supplied malformed input (bad path, bad argument).
    InvalidInput,
    /// A URL could not be parsed or carries no host.
    InvalidUrl,
    /// The URL scheme is outside `http`, `https`, `ws`, `wss`.
    UnsupportedScheme,
    /// URLs with embedded credentials (user:pass@host) are rejected.
    UserInfoNotAllowed,
    /// The host/protocol combination is not allowed by policy.
    HostNotAllowed,
    /// Plaintext `http://` / `ws://` is not allowed for this host.
    InsecureHttpNotAllowed,
    /// A redirect crossed the origin boundary and was refused.
    RedirectRejected,
    /// A provider request template is structurally invalid.
    InvalidTemplate,
    /// A `{{VARIABLE}}` referenced by a template has no value.
    MissingVariable,
    /// A header name or value is empty or contains forbidden characters.
    InvalidHeader,
    /// JSON could not be parsed or (de)serialised.
    JsonInvalid,
    /// A JSON path does not resolve to a value.
    JsonPathNotFound,
    /// A response exceeded the configured size limit.
    ResponseTooLarge,
    /// A required secret is missing.
    MissingSecret,
    /// The OS credential store is unavailable or refused the operation.
    SecretUnavailable,
    /// Network/transport failure.
    Network,
    /// An operation exceeded its time budget.
    Timeout,
    /// A provider answered with an application-level error.
    ProviderError,
    /// A requested record does not exist.
    NotFound,
    /// A write conflicts with existing state.
    Conflict,
    /// Local persistence failed.
    Storage,
    /// The operation was cancelled by the caller.
    Cancelled,
    /// The caller is not authorised for this command.
    Unauthorized,
    /// A local OS/service capability is unavailable on this machine.
    Unavailable,
    /// Unexpected internal failure.
    Internal,
}

impl ErrorCode {
    /// Stable `snake_case` name, matching the serde representation.
    pub fn as_str(self) -> &'static str {
        match self {
            ErrorCode::InvalidInput => "invalid_input",
            ErrorCode::InvalidUrl => "invalid_url",
            ErrorCode::UnsupportedScheme => "unsupported_scheme",
            ErrorCode::UserInfoNotAllowed => "user_info_not_allowed",
            ErrorCode::HostNotAllowed => "host_not_allowed",
            ErrorCode::InsecureHttpNotAllowed => "insecure_http_not_allowed",
            ErrorCode::RedirectRejected => "redirect_rejected",
            ErrorCode::InvalidTemplate => "invalid_template",
            ErrorCode::MissingVariable => "missing_variable",
            ErrorCode::InvalidHeader => "invalid_header",
            ErrorCode::JsonInvalid => "json_invalid",
            ErrorCode::JsonPathNotFound => "json_path_not_found",
            ErrorCode::ResponseTooLarge => "response_too_large",
            ErrorCode::MissingSecret => "missing_secret",
            ErrorCode::SecretUnavailable => "secret_unavailable",
            ErrorCode::Network => "network",
            ErrorCode::Timeout => "timeout",
            ErrorCode::ProviderError => "provider_error",
            ErrorCode::NotFound => "not_found",
            ErrorCode::Conflict => "conflict",
            ErrorCode::Storage => "storage",
            ErrorCode::Cancelled => "cancelled",
            ErrorCode::Unauthorized => "unauthorized",
            ErrorCode::Unavailable => "unavailable",
            ErrorCode::Internal => "internal",
        }
    }
}

impl fmt::Display for ErrorCode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// A structured error with a stable code and a user-facing message.
///
/// The message is expected to already be safe to show (secrets redacted by the
/// layer that constructs it).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppError {
    pub code: ErrorCode,
    pub message: String,
}

impl AppError {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    pub fn invalid_input(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::InvalidInput, message)
    }

    pub fn invalid_url(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::InvalidUrl, message)
    }

    /// Replace the message while keeping the code (used after redaction).
    pub fn with_message(mut self, message: impl Into<String>) -> Self {
        self.message = message.into();
        self
    }
}

impl fmt::Display for AppError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code.as_str(), self.message)
    }
}

impl std::error::Error for AppError {}

impl From<serde_json::Error> for AppError {
    fn from(error: serde_json::Error) -> Self {
        AppError::new(ErrorCode::JsonInvalid, error.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn error_serializes_with_code_and_message() {
        let err = AppError::invalid_url("bad url");
        let value = serde_json::to_value(&err).unwrap();
        assert_eq!(value["code"], "invalid_url");
        assert_eq!(value["message"], "bad url");
    }

    #[test]
    fn every_code_round_trips_through_json() {
        let codes = [
            ErrorCode::InvalidInput,
            ErrorCode::InvalidUrl,
            ErrorCode::UnsupportedScheme,
            ErrorCode::UserInfoNotAllowed,
            ErrorCode::HostNotAllowed,
            ErrorCode::InsecureHttpNotAllowed,
            ErrorCode::RedirectRejected,
            ErrorCode::InvalidTemplate,
            ErrorCode::MissingVariable,
            ErrorCode::InvalidHeader,
            ErrorCode::JsonInvalid,
            ErrorCode::JsonPathNotFound,
            ErrorCode::ResponseTooLarge,
            ErrorCode::MissingSecret,
            ErrorCode::SecretUnavailable,
            ErrorCode::Network,
            ErrorCode::Timeout,
            ErrorCode::ProviderError,
            ErrorCode::NotFound,
            ErrorCode::Conflict,
            ErrorCode::Storage,
            ErrorCode::Cancelled,
            ErrorCode::Unauthorized,
            ErrorCode::Unavailable,
            ErrorCode::Internal,
        ];
        for code in codes {
            let wire = serde_json::to_string(&code).unwrap();
            assert_eq!(wire, format!("\"{}\"", code.as_str()));
            let back: ErrorCode = serde_json::from_str(&wire).unwrap();
            assert_eq!(back, code);
        }
    }

    #[test]
    fn display_includes_code() {
        let err = AppError::new(ErrorCode::Timeout, "took too long");
        assert_eq!(err.to_string(), "timeout: took too long");
    }
}
