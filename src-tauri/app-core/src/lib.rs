//! `hyperly-core` — Tauri-free domain primitives for Hyperly.
//!
//! This crate holds pure, unit-testable logic so it can be verified with
//! `cargo test -p hyperly-core` on machines/runners without WebView2. It has no
//! Tauri dependency and must not depend on `streaming-stt`.
//!
//! Primitives:
//! - [`ai::prompt`] — pure system-prompt composer (personal context → base
//!   prompt → response length → language → markdown rules)
//! - [`error`] — structured `AppError` / `ErrorCode`
//! - [`config`] — loopback / private / public host classification
//! - [`net::url_policy`] — scheme, plaintext-HTTP, userinfo and redirect rules
//! - [`net::redact`] — secret / URL / body-snippet redaction
//! - [`json_path`] — JS-style `a.b[0].c` / `a.0.c` JSON path lookup
//! - [`sse`] — buffered Server-Sent Events parser
//! - [`template`] — structured provider request templates with content isolation

pub mod ai;
pub mod command_auth;
pub mod config;
pub mod db;
pub mod error;
pub mod json_path;
pub mod net;
pub mod ocr;
pub mod providers;
pub mod registry;
pub mod secrets;
pub mod sse;
pub mod stt;
pub mod template;

pub use ai::prompt::{
    compose_enhanced_system_prompt, PromptComposer, PromptInputs, ResponseStyleSettings,
    StyleOption,
};
pub use command_auth::{
    allowed_windows_for_command, is_command_allowed_for_window, APP_WINDOW_LABELS,
    HISTORY_WING_LABEL, OPEN_EXTERNAL_URL_COMMAND,
};
pub use config::{classify_host, classify_ip, is_loopback_host, is_private_host, HostClass};
pub use error::{AppError, ErrorCode};
pub use json_path::{get_path, get_path_string, parse_path, Segment};
pub use net::external_url::{
    is_allowed_external_url_window, validate_external_url, ALLOWED_EXTERNAL_SCHEMES,
    ALLOWED_EXTERNAL_URL_WINDOWS,
};
pub use net::redact::{body_snippet, mask_secret, redact_secrets, redact_url, Redactor, REDACTED};
pub use net::url_policy::{
    check_redirect, is_allowed_scheme, is_same_origin, validate_url, UrlPolicy,
};
pub use registry::{
    AiProvider, ModelListFilter, ModelListOverride, ModelListResolution, Registry,
    ResolvedModelList, SttAdvancedParam, SttCapability, SttCapabilityStatus, SttModelCapabilities,
    SttModelDefinition, SttProvider, SttProviderDefinition, SttRegistry,
};
pub use sse::{SseEvent, SseParser};
pub use template::{
    render_string_with_vars, render_template, render_value_with_vars, validate_header, ChatMessage,
    ProviderTemplate, ProviderVariables, RenderedRequest, TemplateContent,
};
