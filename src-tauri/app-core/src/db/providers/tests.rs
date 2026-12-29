use super::*;
use crate::db::test_support::{cleanup, test_pool};
use crate::secrets::{MemoryClipboard, MemorySecretStore};
use crate::template::ProviderTemplate;
use crate::ErrorCode;

use serde_json::json;

const KEY: &str = "unit-test-key-1234";

fn template(url: &str) -> ProviderTemplate {
    ProviderTemplate {
        method: "POST".into(),
        url: url.into(),
        headers: BTreeMap::new(),
        body: Some(json!({
            "model": "{{MODEL}}",
            "messages": [{"role": "user", "content": "{{TEXT}}"}]
        })),
        response_content_path: Some("choices[0].message.content".into()),
        streaming: true,
    }
}

fn input(id: &str, url: &str, api_key: Option<&str>) -> ProviderSaveInput {
    ProviderSaveInput {
        id: id.into(),
        kind: "ai".into(),
        name: "Test AI".into(),
        template: Some(template(url)),
        variables: BTreeMap::from([("MODEL".to_string(), "gpt-test".to_string())]),
        supports_images: Some(true),
        streaming: true,
        api_key: api_key.map(str::to_string),
    }
}

#[tokio::test]
async fn save_list_get_roundtrip_never_exposes_the_secret() {
    let (pool, path) = test_pool().await;
    let store = MemorySecretStore::new();

    let summary = save_provider(
        &pool,
        &store,
        input("p1", "https://api.example.com/v1", Some(KEY)),
    )
    .await
    .unwrap();
    assert!(summary.has_secret);
    assert_eq!(summary.secret_mask.as_deref(), Some("****1234"));
    assert!(!summary.needs_reentry);
    assert_eq!(summary.kind, "ai");

    let listed = list_providers(&pool, &store).await.unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, "p1");
    assert!(!serde_json::to_string(&listed).unwrap().contains(KEY));

    let detail = get_provider(&pool, &store, "p1").await.unwrap().unwrap();
    assert_eq!(detail.summary.name, "Test AI");
    assert_eq!(
        detail.template.as_ref().unwrap().url,
        "https://api.example.com/v1"
    );
    assert_eq!(detail.variables.get("MODEL").unwrap(), "gpt-test");
    let wire = serde_json::to_string(&detail).unwrap();
    assert!(
        !wire.contains(KEY),
        "detail must never expose the raw secret"
    );

    assert!(get_provider(&pool, &store, "missing")
        .await
        .unwrap()
        .is_none());
    cleanup(pool, path).await;
}

#[tokio::test]
async fn origin_change_invalidates_the_secret_without_a_new_key() {
    let (pool, path) = test_pool().await;
    let store = MemorySecretStore::new();
    save_provider(
        &pool,
        &store,
        input("p1", "https://api.example.com/v1", Some(KEY)),
    )
    .await
    .unwrap();

    let summary = save_provider(
        &pool,
        &store,
        input("p1", "https://evil.example.com/v1", None),
    )
    .await
    .unwrap();
    assert!(
        !summary.has_secret,
        "old key must not follow an origin change"
    );
    assert!(summary.secret_mask.is_none());
    assert!(summary.needs_reentry);
    assert!(!store.contains(&secrets::provider_secret_key("p1")));
    cleanup(pool, path).await;
}

#[tokio::test]
async fn origin_change_with_a_new_key_rebinds_the_secret() {
    let (pool, path) = test_pool().await;
    let store = MemorySecretStore::new();
    save_provider(
        &pool,
        &store,
        input("p1", "https://api.example.com/v1", Some(KEY)),
    )
    .await
    .unwrap();
    let new_key = "second-key-9999";
    let summary = save_provider(
        &pool,
        &store,
        input("p1", "https://api2.example.com/v1", Some(new_key)),
    )
    .await
    .unwrap();
    assert!(summary.has_secret);
    assert!(!summary.needs_reentry);
    assert_eq!(summary.secret_mask.as_deref(), Some("****9999"));
    cleanup(pool, path).await;
}

#[tokio::test]
async fn same_origin_save_without_a_key_keeps_the_secret() {
    let (pool, path) = test_pool().await;
    let store = MemorySecretStore::new();
    save_provider(
        &pool,
        &store,
        input("p1", "https://api.example.com/v1", Some(KEY)),
    )
    .await
    .unwrap();
    let mut again = input("p1", "https://api.example.com/v1", None);
    again.name = "Renamed AI".into();
    let summary = save_provider(&pool, &store, again).await.unwrap();
    assert!(summary.has_secret);
    assert!(!summary.needs_reentry);
    assert!(!store.is_empty());
    cleanup(pool, path).await;
}

#[tokio::test]
async fn delete_removes_row_secret_variables_vision_and_selected() {
    let (pool, path) = test_pool().await;
    let store = MemorySecretStore::new();
    let clipboard = MemoryClipboard::new();
    save_provider(
        &pool,
        &store,
        input("p1", "https://api.example.com/v1", Some(KEY)),
    )
    .await
    .unwrap();
    save_provider(
        &pool,
        &store,
        input("p2", "https://api.example.com/v1", Some(KEY)),
    )
    .await
    .unwrap();
    assert!(copy_provider_secret(&store, &clipboard, "p1")
        .await
        .unwrap());
    assert_eq!(clipboard.last_text().as_deref(), Some(KEY));
    assert!(!copy_provider_secret(&store, &clipboard, "missing")
        .await
        .unwrap());

    crate::db::settings::set_setting(
        &pool,
        crate::db::settings::keys::AI_PROVIDER_VARIABLES,
        &json!({"p1": {"MODEL": "a"}, "p2": {"MODEL": "b"}}),
    )
    .await
    .unwrap();
    crate::db::settings::set_setting(
        &pool,
        crate::db::settings::keys::VISION_OVERRIDES,
        &json!({"p1::m": true, "p2::m": false}),
    )
    .await
    .unwrap();
    crate::db::settings::set_setting(
        &pool,
        crate::db::settings::keys::SELECTED_AI_PROVIDER,
        &json!("p1"),
    )
    .await
    .unwrap();
    delete_provider(&pool, &store, "p1").await.unwrap();
    assert!(get_provider(&pool, &store, "p1").await.unwrap().is_none());
    assert!(get_provider(&pool, &store, "p2").await.unwrap().is_some());
    let vars =
        crate::db::settings::get_setting(&pool, crate::db::settings::keys::AI_PROVIDER_VARIABLES)
            .await
            .unwrap()
            .unwrap();
    assert!(vars.get("p1").is_none() && vars.get("p2").is_some());
    let vision =
        crate::db::settings::get_setting(&pool, crate::db::settings::keys::VISION_OVERRIDES)
            .await
            .unwrap()
            .unwrap();
    assert!(vision.get("p1::m").is_none() && vision.get("p2::m").is_some());
    let selected =
        crate::db::settings::get_setting(&pool, crate::db::settings::keys::SELECTED_AI_PROVIDER)
            .await
            .unwrap()
            .unwrap();
    assert_eq!(selected, json!(""));
    cleanup(pool, path).await;
}

#[test]
fn origin_binding_uses_the_rendered_template_url() {
    let template = ProviderTemplate {
        method: "POST".into(),
        url: "https://{{HOST}}/v1/chat/completions".into(),
        headers: BTreeMap::new(),
        body: None,
        response_content_path: None,
        streaming: false,
    };
    let mut vars = BTreeMap::new();
    vars.insert("HOST".to_string(), "api.example.com".to_string());
    let bound = template_origin_binding(Some(&template), &vars);
    assert_eq!(
        bound,
        crate::secrets::origin_binding("https://api.example.com")
    );

    let mut other = BTreeMap::new();
    other.insert("HOST".to_string(), "evil.example.com".to_string());
    assert_ne!(bound, template_origin_binding(Some(&template), &other));
}

#[tokio::test]
async fn variable_driven_host_change_invalidates_the_secret() {
    let (pool, path) = test_pool().await;
    let store = MemorySecretStore::new();
    let mut first = input("p1", "https://{{HOST}}/v1/chat/completions", Some(KEY));
    first
        .variables
        .insert("HOST".to_string(), "api.example.com".to_string());
    let summary = save_provider(&pool, &store, first).await.unwrap();
    assert!(summary.has_secret);
    assert!(!summary.needs_reentry);

    // Same template, different HOST variable, no new key: invalidate.
    let mut second = input("p1", "https://{{HOST}}/v1/chat/completions", None);
    second
        .variables
        .insert("HOST".to_string(), "evil.example.com".to_string());
    let summary = save_provider(&pool, &store, second).await.unwrap();
    assert!(
        !summary.has_secret,
        "host change must invalidate the secret"
    );
    assert!(summary.needs_reentry);
    assert!(store.is_empty());
    cleanup(pool, path).await;
}

#[tokio::test]
async fn unresolved_template_url_variable_is_rejected() {
    let (pool, path) = test_pool().await;
    let store = MemorySecretStore::new();
    let mut bad = input("p1", "https://{{HOST}}/v1/chat/completions", Some(KEY));
    bad.variables.clear();
    let err = save_provider(&pool, &store, bad).await.unwrap_err();
    assert_eq!(err.code, ErrorCode::InvalidInput);
    assert!(store.is_empty());
    cleanup(pool, path).await;
}

#[tokio::test]
async fn url_apikey_placeholder_saves_and_binds_origin() {
    let (pool, path) = test_pool().await;
    let store = MemorySecretStore::new();
    let mut provider = input(
        "gem",
        "https://generativelanguage.googleapis.com/v1beta/models/m:generate?key={{API_KEY}}",
        Some(KEY),
    );
    provider.variables.clear();
    let summary = save_provider(&pool, &store, provider).await.unwrap();
    assert!(summary.has_secret, "URL API_KEY placeholder must be saved");
    assert!(!summary.needs_reentry);
    let detail = get_provider(&pool, &store, "gem").await.unwrap().unwrap();
    let template = detail.template.as_ref().unwrap();
    let expected = template_origin_binding(Some(template), &detail.variables);
    let origin =
        crate::secrets::origin_from_url("https://generativelanguage.googleapis.com").unwrap();
    assert_eq!(expected, crate::secrets::origin_binding(&origin));
    assert!(expected != "");
    cleanup(pool, path).await;
}

#[tokio::test]
async fn url_api_key_placeholder_saves_with_valid_origin_binding() {
    let (pool, path) = test_pool().await;
    let store = MemorySecretStore::new();
    let mut provider = input(
        "urlkey",
        "https://api.example.com/v1/chat/completions?key={{API_KEY}}",
        Some(KEY),
    );
    let summary = save_provider(&pool, &store, provider.clone())
        .await
        .unwrap();
    assert!(summary.has_secret);
    assert!(!summary.needs_reentry);
    let expected = crate::secrets::origin_binding(
        &crate::secrets::origin_from_url("https://api.example.com").unwrap(),
    );
    assert_eq!(
        template_origin_binding(provider.template.as_ref(), &provider.variables),
        expected
    );
    // Re-saving without a key keeps the secret (the sentinel made the binding work).
    let mut again = provider.clone();
    again.api_key = None;
    let summary = save_provider(&pool, &store, again).await.unwrap();
    assert!(summary.has_secret);
    provider.api_key = None;
    let _ = provider;
    cleanup(pool, path).await;
}

#[tokio::test]
async fn bound_secret_for_rejects_mismatched_origin() {
    let (pool, path) = test_pool().await;
    let store = MemorySecretStore::new();
    save_provider(
        &pool,
        &store,
        input(
            "p1",
            "https://api.example.com/v1/chat/completions",
            Some(KEY),
        ),
    )
    .await
    .unwrap();
    let expected = crate::secrets::origin_binding(
        &crate::secrets::origin_from_url("https://api.example.com").unwrap(),
    );
    assert_eq!(
        bound_secret_for(&store, "p1", &expected)
            .unwrap()
            .as_deref(),
        Some(KEY)
    );
    let other = crate::secrets::origin_binding(
        &crate::secrets::origin_from_url("https://evil.example.com").unwrap(),
    );
    assert!(bound_secret_for(&store, "p1", &other).unwrap().is_none());
    cleanup(pool, path).await;
}

#[tokio::test]
async fn copy_secret_uses_injected_clipboard_without_reveal_and_delete_removes_secret() {
    let (pool, path) = test_pool().await;
    let store = MemorySecretStore::new();
    let clipboard = MemoryClipboard::new();
    save_provider(
        &pool,
        &store,
        input("p1", "https://api.example.com/v1", Some(KEY)),
    )
    .await
    .unwrap();
    let secret_key = secrets::provider_secret_key("p1");
    assert!(store.contains(&secret_key));

    // Copy returns only a boolean; the raw key goes straight to the injected
    // clipboard (never through the returned value).
    let copied = copy_provider_secret(&store, &clipboard, "p1")
        .await
        .unwrap();
    assert!(copied);
    assert_eq!(clipboard.last_text().as_deref(), Some(KEY));
    assert!(!copy_provider_secret(&store, &clipboard, "missing")
        .await
        .unwrap());

    // Origin change deletes the secret; copying must return false and must not
    // overwrite the clipboard.
    let empty_clipboard = MemoryClipboard::new();
    save_provider(
        &pool,
        &store,
        input("p1", "https://other.example.com/v1", None),
    )
    .await
    .unwrap();
    assert!(!store.contains(&secret_key));
    assert!(!copy_provider_secret(&store, &empty_clipboard, "p1")
        .await
        .unwrap());
    assert_eq!(empty_clipboard.last_text(), None);

    // Replacing the key rebinds it, then delete removes both row and secret.
    let replacement = "replacement-key-5678";
    save_provider(
        &pool,
        &store,
        input("p1", "https://other.example.com/v1", Some(replacement)),
    )
    .await
    .unwrap();
    assert!(store.contains(&secret_key));
    delete_provider(&pool, &store, "p1").await.unwrap();
    assert!(get_provider(&pool, &store, "p1").await.unwrap().is_none());
    assert!(!store.contains(&secret_key));
    assert!(!copy_provider_secret(&store, &clipboard, "p1")
        .await
        .unwrap());

    // Deleting an id with no row still clears a stray credential entry.
    secrets::write_provider_secret(&store, "stray", "stray-secret-1234", "origin").unwrap();
    let stray_key = secrets::provider_secret_key("stray");
    assert!(store.contains(&stray_key));
    delete_provider(&pool, &store, "stray").await.unwrap();
    assert!(!store.contains(&stray_key));

    cleanup(pool, path).await;
}

#[tokio::test]
async fn corrupt_stored_secret_is_deleted_and_requires_reentry() {
    let (pool, path) = test_pool().await;
    let store = MemorySecretStore::new();
    use crate::secrets::SecretStore as _;
    store
        .set(&crate::secrets::provider_secret_key("p1"), "not-json")
        .unwrap();
    let summary = save_provider(
        &pool,
        &store,
        input("p1", "https://api.example.com/v1/chat/completions", None),
    )
    .await
    .unwrap();
    assert!(summary.needs_reentry, "corrupt secret must force re-entry");
    assert!(!summary.has_secret);
    assert!(!store.contains(&crate::secrets::provider_secret_key("p1")));
    cleanup(pool, path).await;
}

#[tokio::test]
async fn provider_save_errors_never_echo_fake_secrets_from_url_or_body() {
    let (pool, path) = test_pool().await;
    let store = MemorySecretStore::new();
    let fake_secret = "fake-provider-secret-1234";

    // Credentials embedded in the URL are rejected without echoing the URL.
    let embedded = format!("http://user:{fake_secret}@api.example.com/v1");
    let mut bad = input("p1", &embedded, Some(fake_secret));
    bad.variables
        .insert("BODY_SECRET".to_string(), fake_secret.to_string());
    let err = save_provider(&pool, &store, bad).await.unwrap_err();
    assert!(!err.message.contains(fake_secret), "{}", err.message);

    // Unsupported schemes with a secret in the query are rejected without
    // echoing the URL/query.
    let ftp_with_secret = format!("ftp://api.example.com/v1?key={fake_secret}");
    let mut bad_scheme = input("p2", &ftp_with_secret, Some(fake_secret));
    bad_scheme
        .variables
        .insert("model".to_string(), format!("model-{fake_secret}"));
    let err = save_provider(&pool, &store, bad_scheme).await.unwrap_err();
    assert!(!err.message.contains(fake_secret), "{}", err.message);

    // A DB-layer failure with the fake secret present in the input/template
    // body must not surface the secret in the storage error.
    let (closed_pool, closed_path) = test_pool().await;
    closed_pool.close().await;
    let mut failing = input("p3", "https://api.example.com/v1", Some(fake_secret));
    failing.template.as_mut().unwrap().body =
        Some(json!({"model": "{{MODEL}}", "secret": fake_secret}));
    failing
        .variables
        .insert("MODEL".to_string(), format!("m-{fake_secret}"));
    let err = save_provider(&closed_pool, &store, failing)
        .await
        .unwrap_err();
    assert!(!err.message.contains(fake_secret), "{}", err.message);

    cleanup(closed_pool, closed_path).await;
    cleanup(pool, path).await;
}
