//! Sender-window authorization helper for Tauri commands (SEC01).
//!
//! Command bodies call [`require_command_window`] with the invoking webview
//! window and their command name before touching state. The allowlist itself
//! is the pure policy in `hyperly_core::command_auth`.

use hyperly_core::command_auth::is_command_allowed_for_window;
use hyperly_core::{AppError, ErrorCode};
use tauri::{Runtime, WebviewWindow};

/// Reject callers from a window that is not allowed to invoke `command`.
pub fn require_command_window<R: Runtime>(
    window: &WebviewWindow<R>,
    command: &str,
) -> Result<(), AppError> {
    let label = window.label();
    if is_command_allowed_for_window(label, command) {
        Ok(())
    } else {
        Err(AppError::new(
            ErrorCode::Unauthorized,
            format!("Window '{label}' is not allowed to invoke command '{command}'"),
        ))
    }
}
