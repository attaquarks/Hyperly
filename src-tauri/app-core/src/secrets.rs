//! Secret storage abstraction: OS credential store + in-memory test store.
//!
//! Provider API keys live in the OS credential store (Windows Credential
//! Manager / macOS Keychain / Linux Secret Service) under the key
//! `hyperly:<provider-id>`. Values are stored as a JSON record carrying the
//! secret and its origin-binding hash (`origin` field) so a provider whose
//! scheme/host/port changes cannot silently harvest the old key.
//!
//! Fail-closed: if the OS credential store is unavailable every operation
//! returns `ErrorCode::SecretUnavailable`; there is no plaintext fallback.

use std::collections::HashMap;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::{AppError, ErrorCode};

/// Raw credential-store abstraction.
pub trait SecretStore: Send + Sync {
    fn get(&self, key: &str) -> Result<Option<String>, AppError>;
    fn set(&self, key: &str, value: &str) -> Result<(), AppError>;
    fn delete(&self, key: &str) -> Result<(), AppError>;
}

/// Service name used for OS credential-store entries.
pub const KEYRING_SERVICE: &str = "com.attaquarks.hyperly";

/// The credential-store account key for a provider profile.
pub fn provider_secret_key(provider_id: &str) -> String {
    format!("hyperly:{provider_id}")
}

/// Deterministic origin-binding hash (FNV-1a 64-bit, lowercase hex).
/// The origin is normalised (trimmed, no trailing slash, lowercase).
pub fn origin_binding(origin: &str) -> String {
    let normalized = origin.trim().trim_end_matches('/').to_ascii_lowercase();
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in normalized.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{hash:016x}")
}

/// Origin (`scheme://host[:port]`) of an absolute URL, lowercased, or `None`
/// when the URL cannot be parsed. Default ports are omitted by the URL parser.
pub fn origin_from_url(raw: &str) -> Option<String> {
    let url = url::Url::parse(raw.trim()).ok()?;
    let host = url.host_str()?;
    let mut origin = format!(
        "{}://{}",
        url.scheme().to_ascii_lowercase(),
        host.to_ascii_lowercase()
    );
    if let Some(port) = url.port() {
        origin.push(':');
        origin.push_str(&port.to_string());
    }
    Some(origin)
}

/// Credential-store payload: the secret plus the binding hash of the origin it
/// was entered for. `origin` is empty when the provider has no template URL.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StoredSecret {
    pub origin: String,
    pub secret: String,
}

impl StoredSecret {
    pub fn encode(&self) -> Result<String, AppError> {
        serde_json::to_string(self)
            .map_err(|error| AppError::new(ErrorCode::SecretUnavailable, error.to_string()))
    }

    /// Decode a stored payload. A non-JSON value is treated as corrupt
    /// (returns `None`) so a legacy/plain value never leaks through unbound.
    pub fn decode(raw: &str) -> Option<Self> {
        serde_json::from_str::<StoredSecret>(raw).ok()
    }
}

/// The state of one provider's stored secret after evaluating origin binding.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SecretState {
    /// No secret has been stored for this provider.
    Missing,
    /// Secret exists and is bound to the given origin hash.
    Bound { secret: String, origin: String },
    /// A stored value exists but is corrupt / unreadable as a record.
    Corrupt,
}

/// Read the stored secret record for a provider.
pub fn read_provider_secret(
    store: &dyn SecretStore,
    provider_id: &str,
) -> Result<SecretState, AppError> {
    let key = provider_secret_key(provider_id);
    match store.get(&key)? {
        None => Ok(SecretState::Missing),
        Some(raw) => match StoredSecret::decode(&raw) {
            Some(record) => Ok(SecretState::Bound {
                secret: record.secret,
                origin: record.origin,
            }),
            None => Ok(SecretState::Corrupt),
        },
    }
}

/// Write a provider secret with its origin-binding hash.
pub fn write_provider_secret(
    store: &dyn SecretStore,
    provider_id: &str,
    secret: &str,
    origin: &str,
) -> Result<(), AppError> {
    let record = StoredSecret {
        origin: origin.to_string(),
        secret: secret.to_string(),
    };
    store.set(&provider_secret_key(provider_id), &record.encode()?)
}

/// Remove a provider secret (idempotent).
pub fn delete_provider_secret(store: &dyn SecretStore, provider_id: &str) -> Result<(), AppError> {
    store.delete(&provider_secret_key(provider_id))
}

/// In-memory credential store for tests and non-OS environments.
#[derive(Debug, Default, Clone)]
pub struct MemorySecretStore {
    entries: std::sync::Arc<Mutex<HashMap<String, String>>>,
}

impl MemorySecretStore {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn contains(&self, key: &str) -> bool {
        self.entries
            .lock()
            .map(|map| map.contains_key(key))
            .unwrap_or(false)
    }

    pub fn len(&self) -> usize {
        self.entries.lock().map(|map| map.len()).unwrap_or(0)
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

impl SecretStore for MemorySecretStore {
    fn get(&self, key: &str) -> Result<Option<String>, AppError> {
        let map = self.entries.lock().map_err(|_| {
            AppError::new(ErrorCode::SecretUnavailable, "memory secret store poisoned")
        })?;
        Ok(map.get(key).cloned())
    }

    fn set(&self, key: &str, value: &str) -> Result<(), AppError> {
        let mut map = self.entries.lock().map_err(|_| {
            AppError::new(ErrorCode::SecretUnavailable, "memory secret store poisoned")
        })?;
        map.insert(key.to_string(), value.to_string());
        Ok(())
    }

    fn delete(&self, key: &str) -> Result<(), AppError> {
        let mut map = self.entries.lock().map_err(|_| {
            AppError::new(ErrorCode::SecretUnavailable, "memory secret store poisoned")
        })?;
        map.remove(key);
        Ok(())
    }
}

/// OS credential-store implementation (Windows Credential Manager, macOS
/// Keychain, Linux Secret Service via the `keyring` crate). Fail-closed: every
/// error maps to `SecretUnavailable`; there is no plaintext fallback.
#[derive(Debug, Default, Clone, Copy)]
pub struct KeyringSecretStore;

fn keyring_error(action: &str, error: keyring::Error) -> AppError {
    AppError::new(
        ErrorCode::SecretUnavailable,
        format!("OS credential store {action} failed: {error}"),
    )
}

impl SecretStore for KeyringSecretStore {
    fn get(&self, key: &str) -> Result<Option<String>, AppError> {
        let entry = keyring::Entry::new(KEYRING_SERVICE, key)
            .map_err(|error| keyring_error("open", error))?;
        match entry.get_password() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(keyring_error("read", error)),
        }
    }

    fn set(&self, key: &str, value: &str) -> Result<(), AppError> {
        let entry = keyring::Entry::new(KEYRING_SERVICE, key)
            .map_err(|error| keyring_error("open", error))?;
        entry
            .set_password(value)
            .map_err(|error| keyring_error("write", error))
    }

    fn delete(&self, key: &str) -> Result<(), AppError> {
        let entry = keyring::Entry::new(KEYRING_SERVICE, key)
            .map_err(|error| keyring_error("open", error))?;
        match entry.delete_credential() {
            Ok(()) => Ok(()),
            Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(keyring_error("delete", error)),
        }
    }
}

/// Clipboard abstraction (injected so `copy_secret` is testable headlessly).
pub trait Clipboard: Send + Sync {
    fn write_text(&self, text: &str) -> Result<(), AppError>;
}

/// In-memory clipboard for tests.
#[derive(Debug, Default)]
pub struct MemoryClipboard {
    last: Mutex<Option<String>>,
}

impl MemoryClipboard {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn last_text(&self) -> Option<String> {
        self.last.lock().ok().and_then(|value| value.clone())
    }
}

impl Clipboard for MemoryClipboard {
    fn write_text(&self, text: &str) -> Result<(), AppError> {
        let mut last = self
            .last
            .lock()
            .map_err(|_| AppError::new(ErrorCode::Internal, "memory clipboard poisoned"))?;
        *last = Some(text.to_string());
        Ok(())
    }
}

/// Decision for a provider save with respect to the stored secret.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SecretSaveDecision {
    /// A new key was supplied: store it bound to the new origin.
    WriteNewKey,
    /// No new key and the origin is unchanged: keep the existing secret.
    KeepExisting,
    /// No new key and the origin changed: delete the secret and require re-entry.
    DeleteAndRequireReentry,
}

/// Pure origin-binding policy used by provider saves (AI and STT): a stored
/// secret survives only while the rendered origin is unchanged; a new key
/// always rebinds and clears the re-entry flag.
pub fn decide_secret_save(
    existing_origin: Option<&str>,
    new_binding: &str,
    has_new_key: bool,
) -> SecretSaveDecision {
    if has_new_key {
        return SecretSaveDecision::WriteNewKey;
    }
    match existing_origin {
        Some(origin) if origin == new_binding => SecretSaveDecision::KeepExisting,
        Some(_) => SecretSaveDecision::DeleteAndRequireReentry,
        None => SecretSaveDecision::KeepExisting,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provider_key_is_hyperly_prefixed() {
        assert_eq!(
            provider_secret_key("openai-custom-1"),
            "hyperly:openai-custom-1"
        );
    }

    #[test]
    fn origin_binding_is_deterministic_and_normalizes() {
        assert_eq!(
            origin_binding("https://api.example.com"),
            origin_binding("HTTPS://API.EXAMPLE.COM/")
        );
        assert_ne!(
            origin_binding("https://api.example.com"),
            origin_binding("https://api.example.com:8443")
        );
        assert_ne!(
            origin_binding("https://api.example.com"),
            origin_binding("http://api.example.com")
        );
        assert_eq!(origin_binding("https://api.example.com").len(), 16);
    }

    #[test]
    fn origin_from_url_keeps_scheme_host_and_explicit_port() {
        assert_eq!(
            origin_from_url("https://api.example.com/v1/chat/completions?x=1").as_deref(),
            Some("https://api.example.com")
        );
        assert_eq!(
            origin_from_url("https://api.example.com:443/v1").as_deref(),
            Some("https://api.example.com")
        );
        assert_eq!(
            origin_from_url("HTTP://127.0.0.1:11434/v1").as_deref(),
            Some("http://127.0.0.1:11434")
        );
        assert_eq!(origin_from_url("not a url"), None);
    }

    #[test]
    fn memory_store_round_trips_set_get_delete() {
        let store = MemorySecretStore::new();
        assert_eq!(store.get("k").unwrap(), None);
        store.set("k", "v").unwrap();
        assert_eq!(store.get("k").unwrap().as_deref(), Some("v"));
        assert_eq!(store.len(), 1);
        store.delete("k").unwrap();
        assert_eq!(store.get("k").unwrap(), None);
        assert!(store.is_empty());
    }

    #[test]
    fn stored_secret_round_trips_and_rejects_corrupt_payload() {
        let record = StoredSecret {
            origin: origin_binding("https://api.example.com"),
            secret: "secret-value".into(),
        };
        let encoded = record.encode().unwrap();
        assert_eq!(StoredSecret::decode(&encoded), Some(record));
        assert_eq!(StoredSecret::decode("plain-text-not-json"), None);
    }

    #[test]
    fn provider_secret_helpers_handle_missing_bound_and_corrupt_states() {
        let store = MemorySecretStore::new();
        assert_eq!(
            read_provider_secret(&store, "p").unwrap(),
            SecretState::Missing
        );
        let origin = origin_binding("https://api.example.com");
        write_provider_secret(&store, "p", "abc123", &origin).unwrap();
        assert_eq!(
            read_provider_secret(&store, "p").unwrap(),
            SecretState::Bound {
                secret: "abc123".into(),
                origin
            }
        );
        store.set(&provider_secret_key("p"), "garbage").unwrap();
        assert_eq!(
            read_provider_secret(&store, "p").unwrap(),
            SecretState::Corrupt
        );
        delete_provider_secret(&store, "p").unwrap();
        assert_eq!(
            read_provider_secret(&store, "p").unwrap(),
            SecretState::Missing
        );
    }

    #[test]
    fn memory_clipboard_records_last_written_text() {
        let clipboard = MemoryClipboard::new();
        assert_eq!(clipboard.last_text(), None);
        clipboard.write_text("copied-secret").unwrap();
        assert_eq!(clipboard.last_text().as_deref(), Some("copied-secret"));
    }
}

#[cfg(test)]
mod binding_decision_tests {
    use super::*;

    #[test]
    fn same_origin_draft_keeps_stored_secret_cross_origin_requires_reentry() {
        let stored = origin_binding("wss://stt.example.com/ws");
        let same = origin_binding("wss://stt.example.com/ws");
        let cross = origin_binding("wss://evil.example.com/ws");
        assert_eq!(
            decide_secret_save(Some(&stored), &same, false),
            SecretSaveDecision::KeepExisting
        );
        assert_eq!(
            decide_secret_save(Some(&stored), &cross, false),
            SecretSaveDecision::DeleteAndRequireReentry
        );
        // Same-origin stored secret is usable, a cross-origin draft is not.
        assert_eq!(stored, same);
        assert_ne!(stored, cross);
    }

    #[test]
    fn a_new_key_rebinds_and_clears_needs_reentry() {
        let stored = origin_binding("https://old.example.com");
        let next = origin_binding("https://new.example.com");
        assert_eq!(
            decide_secret_save(Some(&stored), &next, true),
            SecretSaveDecision::WriteNewKey
        );
    }
}
