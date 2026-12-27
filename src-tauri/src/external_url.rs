//! Rust-owned external-link opening (SEC01).
//!
//! Re-validates the URL allowlist and the caller window label in Rust before
//! handing the link to the opener plugin. The WebView never invokes
//! `plugin:opener|open_url` directly (the capability grant is gone).

use hyperly_core::net::external_url::{is_allowed_external_url_window, validate_external_url};
use hyperly_core::{AppError, ErrorCode};
use tauri::{AppHandle, WebviewWindow};
use tauri_plugin_opener::OpenerExt;

#[tauri::command]
pub fn open_external_url(
    app: AppHandle,
    window: WebviewWindow,
    url: String,
) -> Result<(), AppError> {
    let label = window.label();
    if !is_allowed_external_url_window(label) {
        return Err(AppError::new(
            ErrorCode::Unauthorized,
            format!("Window '{label}' is not allowed to open external links"),
        ));
    }

    let parsed = validate_external_url(&url)?;
    app.opener()
        .open_url(parsed.as_str(), None::<&str>)
        .map_err(|error| {
            // Never log the raw opener error: it may echo the URL/query.
            eprintln!(
                "open_external_url failed for {}: {}",
                parsed.scheme(),
                hyperly_core::redact_url(&error.to_string())
            );
            AppError::new(ErrorCode::Internal, "Failed to open external link")
        })
}
