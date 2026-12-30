use super::*;
use crate::db::providers::get_provider;
use crate::db::test_support::{cleanup, test_pool};
use crate::secrets::{read_provider_secret, MemorySecretStore, SecretState};
use serde_json::json;

async fn all_persisted_text(pool: &sqlx::SqlitePool) -> String {
    let mut out = String::new();
    for sql in [
        "SELECT id || ' ' || name || ' ' || COALESCE(template_json, '') || ' ' || COALESCE(variables_json, '') FROM providers",
        "SELECT key || '=' || value_json FROM app_settings",
    ] {
        let rows: Vec<String> = sqlx::query_scalar(sql).fetch_all(pool).await.unwrap();
        out.push_str(&rows.join("\n"));
    }
    out
}

fn import(providers: &str, variables: &str, selected: &str) -> LegacyAiImport {
    LegacyAiImport {
        custom_ai_providers: Some(providers.to_string()),
        ai_provider_variables: Some(variables.to_string()),
        selected_ai_provider: Some(selected.to_string()),
    }
}

#[test]
fn every_builtin_ai_template_parses_into_a_structured_template() {
    let raw = include_str!("../../../tests/fixtures/ai_providers.json");
    let fixtures: Vec<serde_json::Value> = serde_json::from_str(raw).expect("fixture json");
    assert_eq!(fixtures.len(), 10, "expected all built-in AI providers");
    for fixture in fixtures {
        let id = fixture["id"].as_str().unwrap();
        let curl = fixture["curl"].as_str().unwrap();
        let template = parse_curl(curl).unwrap_or_else(|e| panic!("{id}: {}", e.message));
        assert!(
            template.url.starts_with("https://") || template.url.starts_with("http://localhost"),
            "{id}: {}",
            template.url
        );
        assert_eq!(template.method, "POST", "{id}");
        assert!(
            template
                .headers
                .keys()
                .any(|name| name.eq_ignore_ascii_case("authorization")
                    || name.eq_ignore_ascii_case("x-api-key")),
            "{id}: no auth header in {:?}",
            template.headers.keys().collect::<Vec<_>>()
        );
        let body = template.body.expect("body");
        assert!(body.get("messages").is_some(), "{id}: no messages in body");
        assert!(template.response_content_path.is_none());
        assert!(fixture["responseContentPath"]
            .as_str()
            .is_some_and(|path| !path.is_empty()));
    }
}

#[test]
fn parse_curl_handles_headers_quotes_and_line_continuations() {
    let curl = r#"curl -X POST "https://api.example.com/v1/chat/completions" \
  -H "Content-Type: application/json" \
  -H 'x-api-key: test-key-1234' \
  -d '{"model": "m", "messages": [{"role": "user", "content": "hi"}]}'"#;
    let template = parse_curl(curl).unwrap();
    assert_eq!(template.url, "https://api.example.com/v1/chat/completions");
    assert_eq!(template.headers.get("x-api-key").unwrap(), "test-key-1234");
    assert_eq!(template.body.unwrap()["model"], "m");

    assert!(parse_curl("curl https://api.example.com -d '{not json'").is_err());
    assert!(parse_curl("curl \"https://example.com").is_err());
    assert!(parse_curl("curl -H \"NoColon\" https://api.example.com").is_err());
}

const BYOK_CURL_TEMPLATE: &str = r#"curl -X POST https://api.example.com/v1/chat/completions \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer LITERAL_KEY" \
  -d '{"model":"gpt-x","messages":[{"role":"system","content":"{{SYSTEM_PROMPT}}"},{"role":"user","content":"{{TEXT}}"}]}'"#;

#[tokio::test]
async fn legacy_import_byok_extracts_literal_key_and_cleans_variables() {
    let (pool, path) = test_pool().await;
    let store = MemorySecretStore::new();
    let key = "byok-secret-abcd1234";
    let curl = BYOK_CURL_TEMPLATE.replace("LITERAL_KEY", key);
    let providers = serde_json::json!([{
        "id": "byok1",
        "name": "My BYOK",
        "curl": curl,
        "responseContentPath": "choices[0].message.content",
        "streaming": true,
        "byok": {"baseUrl": "https://api.example.com/v1", "apiKey": key, "model": "gpt-x"}
    }])
    .to_string();
    let variables = serde_json::json!({
        "byok1": {"API_KEY": key, "MODEL": "gpt-x"}
    })
    .to_string();

    let report = import_legacy_ai(&pool, &store, &import(&providers, &variables, "byok1"))
        .await
        .unwrap();
    assert!(!report.already_imported);
    assert!(report.imported.contains(&"byok1".to_string()));
    assert!(
        report.needs_reentry.is_empty(),
        "{:?}",
        report.needs_reentry
    );

    let detail = get_provider(&pool, &store, "byok1")
        .await
        .unwrap()
        .expect("provider stored");
    assert!(detail.summary.has_secret);
    assert_eq!(detail.summary.secret_mask.as_deref(), Some("****1234"));
    assert_eq!(
        detail
            .template
            .as_ref()
            .unwrap()
            .response_content_path
            .as_deref(),
        Some("choices[0].message.content")
    );
    assert_eq!(detail.variables.get("MODEL").unwrap(), "gpt-x");
    assert!(!detail.variables.contains_key("API_KEY"));

    let detail_wire = serde_json::to_string(&detail).unwrap();
    assert!(!detail_wire.contains(key), "detail leaked the key");
    let template_wire = serde_json::to_string(&detail.template).unwrap();
    assert!(
        !template_wire.contains(key),
        "stored template leaked the key"
    );
    assert!(template_wire.contains("{{API_KEY}}"));

    match read_provider_secret(&store, "byok1").unwrap() {
        SecretState::Bound { secret, origin } => {
            assert_eq!(secret, key);
            assert!(!origin.is_empty(), "secret must be origin-bound");
        }
        other => panic!("unexpected secret state: {other:?}"),
    }

    // The legacy variables setting no longer contains the secret value.
    let snapshot = crate::db::settings::settings_snapshot(&pool).await.unwrap();
    let vars_setting = snapshot.values[settings::keys::AI_PROVIDER_VARIABLES].to_string();
    assert!(
        !vars_setting.contains(key),
        "settings leaked the key: {vars_setting}"
    );
    assert_eq!(
        snapshot.values[settings::keys::SELECTED_AI_PROVIDER],
        "byok1"
    );

    // No raw secret in any export or persisted database row/settings value.
    let persisted = all_persisted_text(&pool).await;
    assert!(
        !persisted.contains(key),
        "persisted DB/settings leaked the key"
    );
    assert!(!serde_json::to_string(&report).unwrap().contains(key));

    // Second run is a no-op.
    let again = import_legacy_ai(&pool, &store, &import(&providers, &variables, "other"))
        .await
        .unwrap();
    assert!(again.already_imported);
    assert!(again.imported.is_empty());
    cleanup(pool, path).await;
}

#[tokio::test]
async fn legacy_import_handles_literal_and_placeholder_custom_curls_and_skips_corrupt() {
    let (pool, path) = test_pool().await;
    let store = MemorySecretStore::new();
    let literal_key = "literal-key-abcd1234";
    let literal_curl = format!(
        r#"curl https://api.custom.example/v1/chat/completions -H "Authorization: Bearer {literal_key}" -d '{{"model":"m","messages":[]}}'"#
    );
    let placeholder_curl = r#"curl https://api.other.example/v1/chat/completions -H "Authorization: Bearer {{API_KEY}}" -d '{"model":"m","messages":[]}'"#;
    let providers = serde_json::json!([
        {"id": "c1", "curl": literal_curl, "responseContentPath": "choices[0].message.content", "streaming": false},
        {"id": "c2", "curl": placeholder_curl, "streaming": false},
        {"id": "c3", "curl": "curl -d '{broken json'", "streaming": false}
    ])
    .to_string();
    let variables = serde_json::json!({
        "c1": {"MODEL": "m"},
        "c2": {"API_KEY": "placeholder-key-abcd1234", "MODEL": "m"}
    })
    .to_string();

    let report = import_legacy_ai(&pool, &store, &import(&providers, &variables, ""))
        .await
        .unwrap();
    assert_eq!(report.skipped, vec!["c3".to_string()]);
    assert!(report.imported.contains(&"c1".to_string()));
    assert!(report.imported.contains(&"c2".to_string()));
    assert!(
        report.needs_reentry.is_empty(),
        "{:?}",
        report.needs_reentry
    );

    let c1 = get_provider(&pool, &store, "c1").await.unwrap().unwrap();
    assert!(c1.summary.has_secret);
    let c1_template = serde_json::to_string(&c1.template).unwrap();
    assert!(!c1_template.contains(literal_key), "c1 template leaked key");
    assert!(c1_template.contains("Bearer {{API_KEY}}"));

    let c2 = get_provider(&pool, &store, "c2").await.unwrap().unwrap();
    assert!(c2.summary.has_secret);
    let c2_template = serde_json::to_string(&c2.template).unwrap();
    assert!(c2_template.contains("Bearer {{API_KEY}}"));
    assert_eq!(c2.variables.get("MODEL").map(String::as_str), Some("m"));
    assert!(!c2.variables.contains_key("API_KEY"));

    assert!(get_provider(&pool, &store, "c3").await.unwrap().is_none());
    cleanup(pool, path).await;
}

#[tokio::test]
async fn legacy_import_flags_needs_reentry_when_the_secret_is_missing_or_ambiguous() {
    let (pool, path) = test_pool().await;
    let store = MemorySecretStore::new();
    let missing_key_curl = r#"curl https://api.missing.example/v1/chat/completions -H "Authorization: Bearer {{API_KEY}}" -d '{"model":"m"}'"#;
    let ambiguous_curl = r#"curl https://api.two.example/v1 -H "Authorization: Bearer first-secret-abcd" -H "x-api-key: second-secret-wxyz" -d '{"model":"m"}'"#;
    let providers = serde_json::json!([
        {"id": "p-missing", "curl": missing_key_curl},
        {"id": "p-ambiguous", "curl": ambiguous_curl}
    ])
    .to_string();
    let report = import_legacy_ai(&pool, &store, &import(&providers, "{}", ""))
        .await
        .unwrap();
    assert!(report.imported.contains(&"p-missing".to_string()));
    assert!(report.imported.contains(&"p-ambiguous".to_string()));
    assert!(report.needs_reentry.contains(&"p-missing".to_string()));
    assert!(report.needs_reentry.contains(&"p-ambiguous".to_string()));

    let missing = get_provider(&pool, &store, "p-missing")
        .await
        .unwrap()
        .unwrap();
    assert!(!missing.summary.has_secret);
    assert!(missing.summary.needs_reentry);
    let ambiguous = get_provider(&pool, &store, "p-ambiguous")
        .await
        .unwrap()
        .unwrap();
    assert!(!ambiguous.summary.has_secret);
    assert!(ambiguous.summary.needs_reentry);
    // Even ambiguous literal secrets must not remain in the stored template,
    // database rows, or exported report.
    let ambiguous_template = serde_json::to_string(&ambiguous.template).unwrap();
    assert!(!ambiguous_template.contains("first-secret-abcd"));
    assert!(!ambiguous_template.contains("second-secret-wxyz"));
    let persisted = all_persisted_text(&pool).await;
    assert!(!persisted.contains("first-secret-abcd"));
    assert!(!persisted.contains("second-secret-wxyz"));
    let report_wire = serde_json::to_string(&report).unwrap();
    assert!(!report_wire.contains("first-secret-abcd"));
    assert!(!report_wire.contains("second-secret-wxyz"));
    cleanup(pool, path).await;
}

#[tokio::test]
async fn malformed_legacy_import_never_leaks_a_fake_secret_or_fails() {
    let (pool, path) = test_pool().await;
    let store = MemorySecretStore::new();
    let fake_secret = "legacy-fake-secret-9876";
    let broken_curl = format!(
        r#"curl https://api.legacy.example/v1/chat/completions -H "Authorization: Bearer {fake_secret}" -d '{{not json with {fake_secret}'"#
    );
    let providers = json!([
        {"id": "bad-legacy", "name": "Bad", "curl": broken_curl, "streaming": false}
    ])
    .to_string();
    let variables = json!({"bad-legacy": {"API_KEY": fake_secret, "MODEL": "m"}}).to_string();

    let report = import_legacy_ai(&pool, &store, &import(&providers, &variables, ""))
        .await
        .unwrap();
    assert!(report.skipped.contains(&"bad-legacy".to_string()));
    assert!(!report.imported.contains(&"bad-legacy".to_string()));
    assert!(!serde_json::to_string(&report).unwrap().contains(fake_secret));

    // Malformed provider never creates a row or credential, and no raw key
    // lands in the settings snapshot.
    assert!(get_provider(&pool, &store, "bad-legacy")
        .await
        .unwrap()
        .is_none());
    let snapshot = crate::db::settings::settings_snapshot(&pool).await.unwrap();
    assert!(!serde_json::to_string(&snapshot)
        .unwrap()
        .contains(fake_secret));
    assert!(!all_persisted_text(&pool).await.contains(fake_secret));

    cleanup(pool, path).await;
}

#[tokio::test]
async fn legacy_import_does_not_mark_complete_on_skips_or_needs_reentry() {
    let (pool, path) = test_pool().await;
    let store = MemorySecretStore::new();
    let bad_providers = serde_json::json!([
        {"id": "bad", "curl": "curl -d '{broken json'", "streaming": false}
    ])
    .to_string();
    let report = import_legacy_ai(&pool, &store, &import(&bad_providers, "{}", ""))
        .await
        .unwrap();
    assert!(!report.already_imported);
    assert_eq!(report.skipped, vec!["bad".to_string()]);
    assert_eq!(read_import_version(&pool).await.unwrap(), 0);

    let good_providers = serde_json::json!([
        {"id": "good", "curl": r#"curl https://api.example.com/v1/chat/completions -H "Authorization: Bearer {{API_KEY}}" -d '{"model":"m"}'"#, "streaming": false}
    ])
    .to_string();
    let good_variables = serde_json::json!({
        "good": {"API_KEY": "good-key-abcd"}
    })
    .to_string();
    let retry = import_legacy_ai(
        &pool,
        &store,
        &import(&good_providers, &good_variables, ""),
    )
    .await
    .unwrap();
    assert!(retry.skipped.is_empty());
    assert!(retry.imported.contains(&"good".to_string()));
    assert_eq!(read_import_version(&pool).await.unwrap(), 1);
    cleanup(pool, path).await;

    let (pool, path) = test_pool().await;
    let store = MemorySecretStore::new();
    let ambiguous = serde_json::json!([
        {"id": "p-ambiguous", "curl": r#"curl https://api.two.example/v1 -H "Authorization: Bearer first-secret-abcd" -H "x-api-key: second-secret-wxyz" -d '{"model":"m"}'"#}
    ])
    .to_string();
    let ambiguous_report =
        import_legacy_ai(&pool, &store, &import(&ambiguous, "{}", ""))
            .await
            .unwrap();
    assert!(ambiguous_report
        .needs_reentry
        .contains(&"p-ambiguous".to_string()));
    assert_eq!(read_import_version(&pool).await.unwrap(), 0);
    cleanup(pool, path).await;
}

#[tokio::test]
async fn legacy_import_migrates_builtin_variables_and_secret_to_keychain() {
    let (pool, path) = test_pool().await;
    let store = MemorySecretStore::new();
    let key = "builtin-legacy-key-1234";
    let variables = serde_json::json!({
        "openai": {"api_key": key, "model": "gpt-4o-legacy"}
    })
    .to_string();
    let report = import_legacy_ai(&pool, &store, &import("[]", &variables, "openai"))
        .await
        .unwrap();
    assert!(report.imported.contains(&"openai".to_string()));
    assert!(report.skipped.is_empty());
    assert!(report.needs_reentry.is_empty());

    let detail = get_provider(&pool, &store, "openai")
        .await
        .unwrap()
        .expect("built-in provider row imported");
    assert!(detail.summary.has_secret);
    assert!(!detail.summary.needs_reentry);
    assert_eq!(
        detail.variables.get("model").map(String::as_str),
        Some("gpt-4o-legacy")
    );
    assert!(!detail.variables.contains_key("api_key"));
    let template_wire = serde_json::to_string(&detail.template).unwrap();
    assert!(template_wire.contains("{{API_KEY}}"));
    assert!(!template_wire.contains(key));
    assert!(!all_persisted_text(&pool).await.contains(key));
    let snapshot = crate::db::settings::settings_snapshot(&pool).await.unwrap();
    assert!(!serde_json::to_string(&snapshot).unwrap().contains(key));
    cleanup(pool, path).await;
}

#[test]
fn scrub_template_secrets_covers_url_userinfo_query_headers_and_body() {
    let curl = r#"curl "https://user:userinfo-secret@api.example.com/v1/chat/completions?key=query-secret&x=1" -H "Content-Type: application/json" -H "X-Credential: header-secret" -d '{"api_key":"body-secret","model":"m","messages":[]}'"#;
    let mut template = parse_curl(curl).unwrap();
    let found = scrub_template_secrets(&mut template);
    let wire = serde_json::to_string(&template).unwrap();
    for secret in [
        "userinfo-secret",
        "query-secret",
        "header-secret",
        "body-secret",
    ] {
        assert!(!wire.contains(secret), "template leaked {secret}: {wire}");
    }
    assert!(found.iter().any(|value| value == "query-secret"));
    assert!(found.iter().any(|value| value == "header-secret"));
    assert!(found.iter().any(|value| value == "body-secret"));
    assert!(template.url.contains("key={{API_KEY}}"));
    assert!(!template.url.contains("userinfo-secret@"));
    assert_eq!(
        template.headers.get("X-Credential").map(String::as_str),
        Some("{{API_KEY}}")
    );
    assert_eq!(
        template.body.as_ref().unwrap()["api_key"].as_str(),
        Some("{{API_KEY}}")
    );
}

#[tokio::test]
async fn legacy_retry_preserves_user_replaced_keys_and_converges() {
    let (pool, path) = test_pool().await;
    let store = MemorySecretStore::new();
    let legacy_key = "legacy-old-key";
    let user_fixed_key = "user-new-key";
    let needs_fixed_key = "needs-fixed-key";
    let final_key = "final-new-provider-key";

    let providers = serde_json::json!([
        {"id": "p-fixed", "curl": format!("curl https://api.fixed.example/v1/chat/completions -H \"Authorization: Bearer {legacy_key}\" -d '{{\"model\":\"m\"}}'")},
        {"id": "p-needs", "curl": "curl https://api.needs.example/v1/chat/completions -H \"Authorization: Bearer {{API_KEY}}\" -d '{\"model\":\"m\"}'"},
        {"id": "p-bad", "curl": "curl -d '{broken json'"}
    ])
    .to_string();
    let variables = serde_json::json!({
        "p-bad": {"API_KEY": final_key}
    })
    .to_string();

    let first = import_legacy_ai(&pool, &store, &import(&providers, &variables, ""))
        .await
        .unwrap();
    assert!(first.skipped.contains(&"p-bad".to_string()));
    assert!(first.needs_reentry.contains(&"p-needs".to_string()));
    assert_eq!(read_import_version(&pool).await.unwrap(), 0);

    // Simulate the user fixing both imported providers through provider_save.
    for (id, key) in [
        ("p-fixed", user_fixed_key),
        ("p-needs", needs_fixed_key),
    ] {
        let template = parse_curl(&format!(
            "curl https://api.fixed.example/v1/chat/completions -H \"Authorization: Bearer {{{{API_KEY}}}}\" -d '{{\"model\":\"m\"}}'"
        ))
        .unwrap();
        let input = providers::ProviderSaveInput {
            id: id.to_string(),
            kind: "ai".to_string(),
            name: id.to_string(),
            template: Some(template),
            variables: BTreeMap::new(),
            supports_images: None,
            streaming: false,
            api_key: Some(key.to_string()),
        };
        providers::save_provider(&pool, &store, input)
            .await
            .unwrap();
    }

    // Retry while p-bad is still corrupt: fixed rows are skipped (keys kept),
    // no needs-reentry is reported for them, and the marker stays incomplete.
    let retry = import_legacy_ai(&pool, &store, &import(&providers, &variables, ""))
        .await
        .unwrap();
    assert_eq!(retry.skipped, vec!["p-bad".to_string()]);
    assert!(retry.needs_reentry.is_empty(), "{:?}", retry.needs_reentry);
    let fixed_raw = store.get(&crate::secrets::provider_secret_key("p-fixed")).unwrap().unwrap();
    assert!(fixed_raw.contains(user_fixed_key) && !fixed_raw.contains(legacy_key));
    let needs_raw = store.get(&crate::secrets::provider_secret_key("p-needs")).unwrap().unwrap();
    assert!(needs_raw.contains(needs_fixed_key));
    assert_eq!(read_import_version(&pool).await.unwrap(), 0);

    // Repair the corrupt entry: the retry now converges and marks complete
    // without overwriting either user-replaced key.
    let repaired = serde_json::json!([
        {"id": "p-fixed", "curl": format!("curl https://api.fixed.example/v1/chat/completions -H \"Authorization: Bearer {legacy_key}\" -d '{{\"model\":\"m\"}}'")},
        {"id": "p-needs", "curl": "curl https://api.needs.example/v1/chat/completions -H \"Authorization: Bearer {{API_KEY}}\" -d '{\"model\":\"m\"}'"},
        {"id": "p-bad", "curl": "curl https://api.fixed.example/v1/chat/completions -H \"Authorization: Bearer {{API_KEY}}\" -d '{\"model\":\"m\"}'"}
    ])
    .to_string();
    let done = import_legacy_ai(&pool, &store, &import(&repaired, &variables, ""))
        .await
        .unwrap();
    assert!(done.skipped.is_empty());
    assert!(done.needs_reentry.is_empty());
    assert_eq!(read_import_version(&pool).await.unwrap(), 1);
    let fixed_raw2 = store.get(&crate::secrets::provider_secret_key("p-fixed")).unwrap().unwrap();
    assert!(fixed_raw2.contains(user_fixed_key) && !fixed_raw2.contains(legacy_key));
    let needs_raw2 = store.get(&crate::secrets::provider_secret_key("p-needs")).unwrap().unwrap();
    assert!(needs_raw2.contains(needs_fixed_key));
    let bad_raw = store.get(&crate::secrets::provider_secret_key("p-bad")).unwrap().unwrap();
    assert!(bad_raw.contains(final_key));
    cleanup(pool, path).await;
}

#[tokio::test]
async fn legacy_import_scrubs_url_query_and_unknown_header_secrets() {
    let (pool, path) = test_pool().await;
    let store = MemorySecretStore::new();
    let url_secret = "sk-urlquery-abcd1234567890";
    let header_secret = "customsecretvalue1234567890";
    let providers = serde_json::json!([{
        "id": "q1",
        "name": "Query Key",
        "curl": format!(
            "curl -X POST \"https://api.example.com/v1/chat/completions?api_key={url_secret}\" -H \"X-Custom-Credential: {header_secret}\" -d '{{\"model\":\"m\",\"messages\":[{{\"role\":\"user\",\"content\":\"{{{{TEXT}}}}\"}}]}}'"
        ),
        "responseContentPath": "choices[0].message.content",
        "streaming": false
    }])
    .to_string();
    let report = import_legacy_ai(&pool, &store, &import(&providers, "{}", ""))
        .await
        .unwrap();
    assert!(report.needs_reentry.contains(&"q1".to_string()));
    let detail = get_provider(&pool, &store, "q1").await.unwrap().unwrap();
    assert!(detail.template.is_none(), "unsafe import must not keep the template");
    let wire = serde_json::to_string(&detail).unwrap();
    assert!(!wire.contains(url_secret), "{wire}");
    assert!(!wire.contains(header_secret), "{wire}");

    // Single secret found in the URL query: stored key + scrubbed template.
    let single = format!("curl -X POST https://api.example.com/v1/chat/completions?api_key={url_secret} -H \"Content-Type: application/json\" -d '{{\"model\":\"m\"}}'");
    // Re-arm the one-time import marker for this second fixture.
    sqlx::query("DELETE FROM app_settings WHERE key = 'legacy_ai_import_version'")
        .execute(&pool)
        .await
        .unwrap();
    let providers2 = serde_json::json!([{
        "id": "q2", "name": "Only Query", "curl": single,
        "responseContentPath": "choices[0].message.content", "streaming": false
    }])
    .to_string();
    import_legacy_ai(&pool, &store, &LegacyAiImport {
        custom_ai_providers: Some(providers2),
        ..Default::default()
    })
    .await
    .unwrap();
    let detail2 = get_provider(&pool, &store, "q2").await.unwrap().unwrap();
    assert!(detail2.summary.has_secret);
    assert!(!detail2.summary.needs_reentry);
    let wire2 = serde_json::to_string(&detail2).unwrap();
    assert!(!wire2.contains(url_secret), "{wire2}");
    assert!(wire2.contains("{{API_KEY}}"), "{wire2}");
    cleanup(pool, path).await;
}

#[tokio::test]
async fn legacy_import_keeps_benign_unknown_headers_and_key() {
    let (pool, path) = test_pool().await;
    let store = MemorySecretStore::new();
    let providers = serde_json::json!([{
        "id": "or1", "name": "OpenRouter style",
        "curl": "curl -X POST https://openrouter.ai/api/v1/chat/completions -H \"Authorization: Bearer {{API_KEY}}\" -H \"HTTP-Referer: https://example.com\" -H \"X-Title: Hyperly\" -H \"Content-Type: application/json\" -d '{\"model\":\"{{MODEL}}\",\"messages\":[{\"role\":\"user\",\"content\":\"{{TEXT}}\"}]}'",
        "responseContentPath": "choices[0].message.content", "streaming": true
    }]).to_string();
    let variables = serde_json::json!({"or1": {"API_KEY": "sk-or-secret-1234567890", "MODEL": "openai/gpt"}}).to_string();
    let report = import_legacy_ai(&pool, &store, &import(&providers, &variables, ""))
        .await
        .unwrap();
    assert!(report.needs_reentry.is_empty(), "{:?}", report.needs_reentry);
    let detail = get_provider(&pool, &store, "or1").await.unwrap().unwrap();
    assert!(detail.summary.has_secret);
    assert!(!detail.summary.needs_reentry);
    let template = detail.template.clone().expect("benign headers keep template");
    assert_eq!(template.headers.get("HTTP-Referer").map(String::as_str), Some("https://example.com"));
    assert_eq!(template.headers.get("X-Title").map(String::as_str), Some("Hyperly"));
    let wire = serde_json::to_string(&detail).unwrap();
    assert!(!wire.contains("sk-or-secret-1234567890"), "{wire}");
    cleanup(pool, path).await;
}

#[tokio::test]
async fn legacy_import_scrubs_credential_pattern_query_value() {
    let (pool, path) = test_pool().await;
    let store = MemorySecretStore::new();
    let raw_key = "sk-test-queryvalue-1234";
    let providers = serde_json::json!([{
        "id": "q3", "name": "Nonstandard query",
        "curl": format!("curl -X POST \"https://api.example.com/v1/chat/completions?nonce=abc&foo={raw_key}\" -H \"Content-Type: application/json\" -d '{{\"model\":\"m\"}}'"),
        "responseContentPath": "choices[0].message.content", "streaming": false
    }]).to_string();
    let report = import_legacy_ai(&pool, &store, &import(&providers, "{}", "")).await.unwrap();
    assert!(report.needs_reentry.is_empty(), "{:?}", report.needs_reentry);
    let detail = get_provider(&pool, &store, "q3").await.unwrap().unwrap();
    assert!(detail.summary.has_secret);
    let wire = serde_json::to_string(&detail).unwrap();
    assert!(!wire.contains(raw_key), "{wire}");
    assert!(wire.contains("{{API_KEY}}"), "{wire}");
    cleanup(pool, path).await;
}

#[tokio::test]
async fn legacy_import_keeps_openrouter_style_benign_headers() {
    let (pool, path) = test_pool().await;
    let store = MemorySecretStore::new();
    let key = "sk-or-v1-abcdef0123456789abcdef0123456789";
    let curl = "curl -X POST https://openrouter.ai/api/v1/chat/completions -H \"HTTP-Referer: https://myapp.example\" -H \"X-Title: My App\" -H \"OpenAI-Organization: org-123\" -H \"Authorization: Bearer {{API_KEY}}\" -d '{\"model\":\"{{MODEL}}\",\"messages\":[]}'";
    let providers = serde_json::json!([{
        "id": "or1", "name": "OpenRouter", "curl": curl,
        "responseContentPath": "choices[0].message.content", "streaming": true
    }])
    .to_string();
    let vars = serde_json::json!({"or1": {"API_KEY": key}}).to_string();
    import_legacy_ai(&pool, &store, &import(&providers, &vars, "")).await.unwrap();
    let detail = get_provider(&pool, &store, "or1").await.unwrap().unwrap();
    assert!(detail.summary.has_secret);
    assert!(!detail.summary.needs_reentry);
    let template = detail.template.clone().expect("template kept");
    assert_eq!(template.headers.get("HTTP-Referer").unwrap(), "https://myapp.example");
    assert_eq!(template.headers.get("X-Title").unwrap(), "My App");
    assert_eq!(template.headers.get("OpenAI-Organization").unwrap(), "org-123");
    let wire = serde_json::to_string(&detail).unwrap();
    assert!(!wire.contains(key));
    cleanup(pool, path).await;
}

#[tokio::test]
async fn legacy_import_scrubs_nonstandard_query_secret() {
    let (pool, path) = test_pool().await;
    let store = MemorySecretStore::new();
    let key = "sk-nonstandardquerysecret0123456789";
    let curl = format!("curl -X POST https://api.example.com/v1/chat/completions?foo={key}&model=m -d '{{\"messages\":[]}}'");
    let providers = serde_json::json!([{
        "id": "q3", "name": "Query Only", "curl": curl,
        "responseContentPath": "choices[0].message.content", "streaming": false
    }])
    .to_string();
    import_legacy_ai(&pool, &store, &import(&providers, "{}", "")).await.unwrap();
    let detail = get_provider(&pool, &store, "q3").await.unwrap().unwrap();
    assert!(detail.summary.has_secret);
    assert!(!detail.summary.needs_reentry);
    let wire = serde_json::to_string(&detail).unwrap();
    assert!(!wire.contains(key), "{wire}");
    assert!(wire.contains("{{API_KEY}}"), "{wire}");
    cleanup(pool, path).await;
}

#[test]
fn legacy_freellmapi_curl_keeps_body_messages() {
    // Exact shape of the legacy custom provider curl stored on main for the
    // local freellmapi provider (body with system+user messages and {{IMAGE}}).
    let curl = r#"curl -X POST http://127.0.0.1:31415/v1/chat/completions \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer sk-test-key-1234" \
  -d '{
  "model": "deepseek-v4.1-flashfree",
  "messages": [{"role": "system", "content": "{{SYSTEM_PROMPT}}"}, {"role": "user", "content": [{"type": "text", "text": "{{TEXT}}"}, {"type": "image_url", "image_url": {"url": "data:image/png;base64,{{IMAGE}}"}}]}],
  "stream": true
}'"#;
    let template = parse_curl(curl).unwrap_or_else(|e| panic!("parse failed: {}", e.message));
    let body = template.body.expect("body");
    assert!(body.get("messages").is_some(), "body missing messages: {body}");
    assert!(body.get("model").is_some(), "body missing model: {body}");
}
