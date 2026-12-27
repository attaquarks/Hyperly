//! Shared outbound HTTP redirect policy.

/// Follow redirects only when they stay on the same origin (scheme, host and
/// effective port) as the original request, with a small hop cap. A redirect
/// to another host is refused so credentials and request bodies can never be
/// steered to a different origin.
pub(crate) fn same_origin_redirect_policy() -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= 5 {
            return attempt.error("too many redirects");
        }
        let Some(origin) = attempt.previous().first() else {
            return attempt.follow();
        };
        if hyperly_core::is_same_origin(origin, attempt.url()) {
            attempt.follow()
        } else {
            attempt.error("cross-origin redirect blocked")
        }
    })
}
