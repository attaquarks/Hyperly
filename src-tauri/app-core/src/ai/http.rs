//! Shared outbound HTTP client factory for the AI gateway.
//!
//! TLS verification stays at reqwest's default (OS/system roots, verify on).
//! Redirects are followed only when they stay on the same origin. Bodies are
//! read with a hard byte cap so a hostile/broken provider cannot exhaust
//! memory.

use std::time::Duration;

use crate::error::{AppError, ErrorCode};

pub(crate) const CONNECT_TIMEOUT_SECS: u64 = 15;
pub(crate) const IDLE_TIMEOUT_SECS: u64 = 60;
pub(crate) const NON_STREAM_TIMEOUT_SECS: u64 = 120;
pub(crate) const MAX_BODY_BYTES: usize = 16 * 1024 * 1024;
pub(crate) const MAX_ERROR_SNIPPET_BYTES: usize = 4096;

fn same_origin_redirect_policy() -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= 5 {
            return attempt.error("too many redirects");
        }
        let Some(origin) = attempt.previous().first() else {
            return attempt.follow();
        };
        if crate::is_same_origin(origin, attempt.url()) {
            attempt.follow()
        } else {
            attempt.error("cross-origin redirect blocked")
        }
    })
}

/// Build the shared HTTP client. `total_timeout` bounds the complete request
/// (non-streaming calls); streaming calls pass `None` and rely on the
/// connect + idle timeouts enforced by the caller.
pub(crate) fn build_client(total_timeout: Option<Duration>) -> Result<reqwest::Client, AppError> {
    let mut builder = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(CONNECT_TIMEOUT_SECS))
        .redirect(same_origin_redirect_policy());
    if let Some(timeout) = total_timeout {
        builder = builder.timeout(timeout);
    }
    builder.build().map_err(|error| {
        AppError::new(
            ErrorCode::Internal,
            format!("HTTP client setup failed: {error}"),
        )
    })
}

/// Read a response body with a hard byte cap, returning the bytes.
pub(crate) async fn read_limited_bytes(
    mut response: reqwest::Response,
    limit: usize,
) -> Result<Vec<u8>, AppError> {
    if let Some(length) = response.content_length() {
        if length > limit as u64 {
            return Err(AppError::new(
                ErrorCode::ResponseTooLarge,
                format!(
                    "Response is too large ({} bytes; limit {} bytes)",
                    length, limit
                ),
            ));
        }
    }
    let mut body: Vec<u8> = Vec::new();
    loop {
        let chunk = match response.chunk().await {
            Ok(Some(chunk)) => chunk,
            Ok(None) => break,
            Err(error) => {
                if error.is_timeout() {
                    return Err(AppError::new(ErrorCode::Timeout, "Request timed out"));
                }
                return Err(AppError::new(
                    ErrorCode::Network,
                    format!("Response read failed: {error}"),
                ));
            }
        };
        if body.len() + chunk.len() > limit {
            return Err(AppError::new(
                ErrorCode::ResponseTooLarge,
                format!("Response exceeded the {} byte limit", limit),
            ));
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}
