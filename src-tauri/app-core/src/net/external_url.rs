//! External-link allowlist policy for the `open_external_url` command.
//!
//! This is deliberately narrower than the outbound HTTP policy: handing a URL
//! to the OS opener can launch arbitrary handlers, so only absolute
//! `http`, `https`, `mailto` and `tel` URLs are accepted. Empty, malformed,
//! `javascript:`, `file:`, `data:` and every other scheme are rejected.

use url::Url;

use crate::command_auth::{
    is_command_allowed_for_window, APP_WINDOW_LABELS, OPEN_EXTERNAL_URL_COMMAND,
};
use crate::error::{AppError, ErrorCode};

/// Schemes the app is willing to hand to the OS opener.
pub const ALLOWED_EXTERNAL_SCHEMES: [&str; 4] = ["http", "https", "mailto", "tel"];

/// Windows allowed to ask the Rust layer to open an external link. Only the
/// overlay (`main`) and dashboard render Markdown/Sidebar links; the history
/// and library wings are read-only bubbles and capture overlays are selection
/// surfaces, so they must never trigger the OS opener.
pub const ALLOWED_EXTERNAL_URL_WINDOWS: [&str; 2] = APP_WINDOW_LABELS;

const ALLOWED_TEXT: &str = "Only http, https, mailto and tel links are allowed.";

fn invalid(message: impl AsRef<str>) -> AppError {
    AppError::invalid_url(format!("{} {}", message.as_ref(), ALLOWED_TEXT))
}

/// Validate an external URL against the opener scheme allowlist.
///
/// Error messages never echo the raw URL (it may be attacker-influenced or
/// contain query data); unsupported schemes report only the scheme name.
pub fn validate_external_url(raw: &str) -> Result<Url, AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(invalid("Refusing to open an empty link."));
    }
    // Reject embedded control characters/whitespace instead of letting the URL
    // parser silently strip them, which could smuggle a different target.
    if trimmed
        .chars()
        .any(|ch| ch.is_control() || ch.is_whitespace())
    {
        return Err(invalid("Refusing to open an invalid URL."));
    }
    let url = Url::parse(trimmed).map_err(|_| invalid("Refusing to open an invalid URL."))?;
    let scheme = url.scheme();
    if !ALLOWED_EXTERNAL_SCHEMES.contains(&scheme) {
        return Err(AppError::new(
            ErrorCode::UnsupportedScheme,
            format!("Refusing to open unsupported scheme \"{scheme}\". {ALLOWED_TEXT}"),
        ));
    }
    match scheme {
        "http" | "https" => {
            if url.host_str().is_none() {
                return Err(invalid("Refusing to open a URL without a host."));
            }
        }
        "mailto" | "tel" => {
            if url.path().is_empty() {
                return Err(invalid("Refusing to open an empty link."));
            }
        }
        _ => unreachable!("scheme checked against ALLOWED_EXTERNAL_SCHEMES"),
    }
    Ok(url)
}

/// Sender-window allowlist for `open_external_url`.
pub fn is_allowed_external_url_window(label: &str) -> bool {
    is_command_allowed_for_window(label, OPEN_EXTERNAL_URL_COMMAND)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_absolute_http_https_mailto_tel() {
        for raw in [
            "https://example.com/path?x=1#frag",
            "http://localhost:3000/a",
            "mailto:user@example.com",
            "tel:+15551234567",
            "  https://example.com/trimmed  ",
            "HTTPS://Example.COM/Upper",
        ] {
            assert!(
                validate_external_url(raw).is_ok(),
                "expected allowed: {raw:?}"
            );
        }
    }

    #[test]
    fn rejects_empty_invalid_and_unsafe_schemes() {
        for (raw, expected_code) in [
            ("", ErrorCode::InvalidUrl),
            ("   ", ErrorCode::InvalidUrl),
            ("not a url", ErrorCode::InvalidUrl),
            ("/relative/path", ErrorCode::InvalidUrl),
            ("https://exa mple.com", ErrorCode::InvalidUrl),
            ("https://example.com/\nnext", ErrorCode::InvalidUrl),
            ("https://", ErrorCode::InvalidUrl),
            ("mailto:", ErrorCode::InvalidUrl),
            ("tel:", ErrorCode::InvalidUrl),
            ("javascript:alert(1)", ErrorCode::UnsupportedScheme),
            ("file:///C:/Windows/win.ini", ErrorCode::UnsupportedScheme),
            ("data:text/html,<script>alert(1)</script>", ErrorCode::UnsupportedScheme),
            ("vbscript:msgbox(1)", ErrorCode::UnsupportedScheme),
            ("ftp://example.com/file", ErrorCode::UnsupportedScheme),
        ] {
            let error = validate_external_url(raw).expect_err(raw);
            assert_eq!(error.code, expected_code, "raw={raw:?}");
            assert!(
                error.message.contains("Only http, https, mailto and tel"),
                "raw={raw:?} message={}",
                error.message
            );
            if !raw.trim().is_empty() {
                assert!(
                    !error.message.contains(raw.trim()),
                    "must not echo raw URL"
                );
            }
        }
    }

    #[test]
    fn only_main_and_dashboard_windows_may_open_links() {
        assert!(is_allowed_external_url_window("main"));
        assert!(is_allowed_external_url_window("dashboard"));
        for label in [
            "",
            "Main",
            "unknown",
            "history-wing",
            "library-wing",
            "capture-overlay-0",
            "capture-overlay-1",
        ] {
            assert!(
                !is_allowed_external_url_window(label),
                "expected rejected window: {label:?}"
            );
        }
    }
}
