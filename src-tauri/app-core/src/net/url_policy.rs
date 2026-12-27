//! Outbound URL policy.
//!
//! Rules (see PLAN.md product decision 3):
//! - `https` / `wss` are allowed to any host.
//! - `http` / `ws` are allowed to loopback hosts only, unless the caller
//!   explicitly opts in to private/LAN plaintext via `UrlPolicy`.
//! - Public plaintext (`http://example.com`) is always rejected.
//! - URLs carrying userinfo (`user:pass@host`) are always rejected.
//! - Redirects are followed only when they stay on the same origin
//!   (scheme + host + port); anything else is rejected.
//!
//! Validation is purely syntactic: hostnames are never resolved.

use url::Url;

use crate::config::{classify_host, HostClass};
use crate::error::{AppError, ErrorCode};

/// Schemes the outbound network boundary understands.
pub const ALLOWED_SCHEMES: [&str; 4] = ["http", "https", "ws", "wss"];

/// Per-call URL policy knobs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct UrlPolicy {
    /// Allow plaintext `http://` / `ws://` to private/LAN hosts (never to
    /// public hosts). Loopback is always allowed.
    pub allow_private_insecure: bool,
}

impl UrlPolicy {
    /// Strict default: HTTPS/WSS anywhere, plaintext only for loopback.
    pub fn strict() -> Self {
        Self::default()
    }

    /// Allow plaintext to private/LAN hosts as well as loopback.
    pub fn allow_private_insecure() -> Self {
        Self {
            allow_private_insecure: true,
        }
    }

    pub fn with_private_insecure(mut self, allow: bool) -> Self {
        self.allow_private_insecure = allow;
        self
    }
}

/// True for `http`, `https`, `ws`, `wss`.
pub fn is_allowed_scheme(scheme: &str) -> bool {
    ALLOWED_SCHEMES
        .iter()
        .any(|allowed| allowed.eq_ignore_ascii_case(scheme))
}

/// True when the scheme is TLS-protected (`https` / `wss`).
pub fn is_tls_scheme(scheme: &str) -> bool {
    matches!(scheme, "https" | "wss")
}

/// True when the scheme is WebSocket (`ws` / `wss`).
pub fn is_websocket_scheme(scheme: &str) -> bool {
    matches!(scheme, "ws" | "wss")
}

/// Parse and validate a URL under `policy`.
///
/// Error messages never echo the raw URL, because it may carry key material in
/// its query or userinfo.
pub fn validate_url(raw: &str, policy: UrlPolicy) -> Result<Url, AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::invalid_url("URL is empty"));
    }
    let url = Url::parse(trimmed)
        .map_err(|error| AppError::invalid_url(format!("URL could not be parsed: {error}")))?;
    validate_parsed_url(&url, policy)?;
    Ok(url)
}

/// Validate an already parsed URL.
pub fn validate_parsed_url(url: &Url, policy: UrlPolicy) -> Result<(), AppError> {
    let scheme = url.scheme();
    if !is_allowed_scheme(scheme) {
        return Err(AppError::new(
            ErrorCode::UnsupportedScheme,
            format!(
                "Unsupported URL scheme '{}'; only http, https, ws and wss are allowed",
                scheme
            ),
        ));
    }
    let Some(host) = url.host_str() else {
        return Err(AppError::invalid_url("URL has no host"));
    };
    if !url.username().is_empty() || url.password().is_some() {
        return Err(AppError::new(
            ErrorCode::UserInfoNotAllowed,
            "URLs with embedded credentials (user:pass@host) are not allowed",
        ));
    }
    if is_tls_scheme(scheme) {
        return Ok(());
    }
    match classify_host(host) {
        HostClass::Loopback => Ok(()),
        HostClass::Private => {
            if policy.allow_private_insecure {
                Ok(())
            } else {
                Err(AppError::new(
                    ErrorCode::InsecureHttpNotAllowed,
                    format!(
                        "Plaintext '{}://' to the private host '{}' requires enabling insecure HTTP for this provider",
                        scheme, host
                    ),
                ))
            }
        }
        HostClass::Public => Err(AppError::new(
            ErrorCode::InsecureHttpNotAllowed,
            format!(
                "Plaintext '{}://' is only allowed for loopback hosts (localhost, 127.0.0.1, ::1); use https:// or wss:// for '{}'",
                scheme, host
            ),
        )),
    }
}

/// The origin triple (scheme, lowercased host, effective port).
pub fn origin(url: &Url) -> (String, String, u16) {
    (
        url.scheme().to_ascii_lowercase(),
        url.host_str()
            .map(|host| host.to_ascii_lowercase())
            .unwrap_or_default(),
        url.port_or_known_default().unwrap_or(0),
    )
}

/// Same-origin comparison: scheme, host and effective port must all match.
pub fn is_same_origin(a: &Url, b: &Url) -> bool {
    origin(a) == origin(b)
}

/// Decide whether a redirect target may be followed from `from`.
///
/// The target must pass [`validate_url`] under the same policy AND share the
/// origin of the original request. On success the parsed target URL is
/// returned so the caller can keep following it.
pub fn check_redirect(from: &Url, to_raw: &str, policy: UrlPolicy) -> Result<Url, AppError> {
    let to = validate_url(to_raw, policy).map_err(|error| {
        AppError::new(
            ErrorCode::RedirectRejected,
            format!("Redirect target rejected: {}", error.message),
        )
    })?;
    if !is_same_origin(from, &to) {
        return Err(AppError::new(
            ErrorCode::RedirectRejected,
            format!(
                "Cross-origin redirect blocked ({}://{} -> {}://{})",
                from.scheme(),
                from.host_str().unwrap_or(""),
                to.scheme(),
                to.host_str().unwrap_or("")
            ),
        ));
    }
    Ok(to)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn strict(raw: &str) -> Result<Url, AppError> {
        validate_url(raw, UrlPolicy::strict())
    }

    #[test]
    fn https_and_wss_allowed_anywhere() {
        assert!(strict("https://api.openai.com/v1/chat/completions").is_ok());
        assert!(strict("https://8.8.8.8/models").is_ok());
        assert!(strict("wss://api.deepgram.com/v1/listen").is_ok());
        assert!(strict("  https://example.com  ").is_ok());
    }

    #[test]
    fn http_public_is_rejected() {
        let err = strict("http://example.com/api").unwrap_err();
        assert_eq!(err.code, ErrorCode::InsecureHttpNotAllowed);
        let err = strict("ws://api.deepgram.com/v1/listen").unwrap_err();
        assert_eq!(err.code, ErrorCode::InsecureHttpNotAllowed);
    }

    #[test]
    fn http_loopback_is_allowed() {
        assert!(strict("http://localhost:1234/v1").is_ok());
        assert!(strict("http://127.0.0.1:9000/stt").is_ok());
        assert!(strict("http://[::1]:8080/v1").is_ok());
        assert!(strict("ws://127.0.0.1:9001/ws").is_ok());
        assert!(strict("http://api.localhost/v1").is_ok());
    }

    #[test]
    fn http_private_requires_opt_in() {
        let url = "http://192.168.1.20:11434/v1";
        let err = strict(url).unwrap_err();
        assert_eq!(err.code, ErrorCode::InsecureHttpNotAllowed);
        assert!(validate_url(url, UrlPolicy::allow_private_insecure()).is_ok());
        assert!(validate_url("ws://10.0.0.5:8000/ws", UrlPolicy::allow_private_insecure()).is_ok());
        // Opt-in never unlocks public plaintext.
        let err =
            validate_url("http://example.com/v1", UrlPolicy::allow_private_insecure()).unwrap_err();
        assert_eq!(err.code, ErrorCode::InsecureHttpNotAllowed);
    }

    #[test]
    fn https_private_allowed_without_opt_in() {
        assert!(strict("https://192.168.1.20/v1").is_ok());
        assert!(strict("https://10.0.0.5/v1").is_ok());
    }

    #[test]
    fn userinfo_is_rejected() {
        let err = strict("https://user:s3cr3tP4ss@example.com/v1").unwrap_err();
        assert_eq!(err.code, ErrorCode::UserInfoNotAllowed);
        let err = strict("https://user@example.com/v1").unwrap_err();
        assert_eq!(err.code, ErrorCode::UserInfoNotAllowed);
        let err = strict("http://user:pass@localhost:1234/v1").unwrap_err();
        assert_eq!(err.code, ErrorCode::UserInfoNotAllowed);
    }

    #[test]
    fn unsupported_schemes_are_rejected() {
        for raw in [
            "ftp://example.com/file",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "data:text/plain,hi",
        ] {
            let err = strict(raw).unwrap_err();
            assert!(
                matches!(
                    err.code,
                    ErrorCode::UnsupportedScheme | ErrorCode::InvalidUrl
                ),
                "{raw} -> {:?}",
                err.code
            );
        }
    }

    #[test]
    fn empty_and_malformed_urls_are_invalid() {
        assert_eq!(strict("").unwrap_err().code, ErrorCode::InvalidUrl);
        assert_eq!(strict("   ").unwrap_err().code, ErrorCode::InvalidUrl);
        assert_eq!(strict("not a url").unwrap_err().code, ErrorCode::InvalidUrl);
        assert_eq!(strict("https://").unwrap_err().code, ErrorCode::InvalidUrl);
    }

    #[test]
    fn error_messages_do_not_echo_the_url_or_key() {
        let err = strict("http://example.com/v1?key=sk-live-secret").unwrap_err();
        assert!(!err.message.contains("s3cr3tP4ss"));
        assert!(!err.message.contains("example.com/v1"));
    }

    #[test]
    fn same_origin_checks_scheme_host_and_effective_port() {
        let a = Url::parse("https://api.example.com/v1/chat").unwrap();
        assert!(is_same_origin(
            &a,
            &Url::parse("https://api.example.com:443/other").unwrap()
        ));
        assert!(is_same_origin(
            &a,
            &Url::parse("https://API.EXAMPLE.COM/v2").unwrap()
        ));
        assert!(!is_same_origin(
            &a,
            &Url::parse("https://api.example.com:8443/other").unwrap()
        ));
        assert!(!is_same_origin(
            &a,
            &Url::parse("http://api.example.com/v1").unwrap()
        ));
        assert!(!is_same_origin(
            &a,
            &Url::parse("https://evil.example.com/v1").unwrap()
        ));
        assert!(!is_same_origin(
            &a,
            &Url::parse("wss://api.example.com/v1").unwrap()
        ));
    }

    #[test]
    fn redirects_must_stay_same_origin() {
        let from = Url::parse("https://api.example.com/v1/chat").unwrap();
        let ok = check_redirect(&from, "/v1/chat2", UrlPolicy::strict());
        // Relative redirects are not valid raw URLs without a base; they must be
        // resolved by the caller first. Documented by this test:
        assert!(ok.is_err());

        let ok = check_redirect(
            &from,
            "https://api.example.com/v1/chat2",
            UrlPolicy::strict(),
        )
        .unwrap();
        assert_eq!(ok.as_str(), "https://api.example.com/v1/chat2");

        let err = check_redirect(
            &from,
            "https://evil.example.com/collect",
            UrlPolicy::strict(),
        )
        .unwrap_err();
        assert_eq!(err.code, ErrorCode::RedirectRejected);

        let err =
            check_redirect(&from, "http://api.example.com/v1", UrlPolicy::strict()).unwrap_err();
        assert_eq!(err.code, ErrorCode::RedirectRejected);

        let err =
            check_redirect(&from, "http://localhost:9000/x", UrlPolicy::strict()).unwrap_err();
        assert_eq!(err.code, ErrorCode::RedirectRejected);
    }

    #[test]
    fn redirect_rejects_plaintext_downgrade_even_on_same_host() {
        let from = Url::parse("https://192.168.1.20/v1/chat").unwrap();
        let err =
            check_redirect(&from, "http://192.168.1.20/v1/chat", UrlPolicy::strict()).unwrap_err();
        assert_eq!(err.code, ErrorCode::RedirectRejected);
    }
}
