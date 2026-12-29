use super::*;
use crate::ai::test_support::{start_mock, MockResponse};
use crate::registry::Registry;
use serde_json::json;
use std::collections::BTreeMap;

fn template(url: &str, headers: &[(&str, &str)]) -> ProviderTemplate {
    let mut map = BTreeMap::new();
    for (name, value) in headers {
        map.insert(name.to_string(), value.to_string());
    }
    ProviderTemplate {
        method: "POST".into(),
        url: url.into(),
        headers: map,
        body: None,
        response_content_path: None,
        streaming: false,
    }
}

#[test]
fn derive_models_url_handles_openai_and_other_paths() {
    assert_eq!(
        derive_models_url("https://api.openai.com/v1/chat/completions").as_deref(),
        Some("https://api.openai.com/v1/models")
    );
    assert_eq!(
        derive_models_url("https://api.anthropic.com/v1/messages").as_deref(),
        Some("https://api.anthropic.com/v1/models")
    );
    assert!(derive_models_url("").is_none());
}

#[test]
fn extract_models_applies_filter_and_strip_prefix() {
    let gemini = json!({
        "models": [
            {"name": "models/gemini-2.0", "supportedGenerationMethods": ["generateContent"]},
            {"name": "models/embedding-1", "supportedGenerationMethods": ["embedContent"]}
        ]
    });
    let filter = ModelListFilter {
        path: "supportedGenerationMethods".into(),
        includes: "generateContent".into(),
    };
    let models = extract_models(&gemini, "models", "name", Some("models/"), Some(&filter)).unwrap();
    assert_eq!(models, vec!["gemini-2.0"]);

    let openai = json!({"data": [{"id": "b"}, {"id": "a"}, {"id": ""}]});
    assert_eq!(
        extract_models(&openai, "data", "id", None, None).unwrap(),
        vec!["a", "b"]
    );
    assert!(extract_models(&json!({"data": []}), "data", "id", None, None).is_err());
    assert!(extract_models(&json!({"nope": []}), "data", "id", None, None).is_err());
}

#[test]
fn registry_overrides_resolve_gemini_key_in_header_and_perplexity_unsupported() {
    let registry = Registry::builtin();
    let variables = BTreeMap::from([("MODEL".to_string(), "gemini-2.0".to_string())]);
    let gemini_template = template(
        "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
        &[("Authorization", "Bearer {{API_KEY}}")],
    );
    let spec = resolve_model_list_spec(&registry, "gemini", &gemini_template, &variables, "KEY")
        .unwrap()
        .expect("gemini has a model list");
    assert_eq!(
        spec.url,
        "https://generativelanguage.googleapis.com/v1beta/models"
    );
    assert!(!spec.url.contains("KEY"));
    assert_eq!(
        spec.headers
            .iter()
            .find(|(n, _)| n == "x-goog-api-key")
            .map(|(_, v)| v.as_str()),
        Some("KEY")
    );
    assert!(!spec
        .headers
        .iter()
        .any(|(n, _)| n.eq_ignore_ascii_case("authorization")));
    assert_eq!(spec.list_path, "models");
    assert_eq!(spec.id_path, "name");
    assert_eq!(spec.strip_prefix.as_deref(), Some("models/"));

    let perplexity = resolve_model_list_spec(
        &registry,
        "perplexity",
        &template("https://api.perplexity.ai/chat/completions", &[]),
        &variables,
        "KEY",
    )
    .unwrap();
    assert!(perplexity.is_none());

    let openai = resolve_model_list_spec(
        &registry,
        "openai",
        &template(
            "https://api.openai.com/v1/chat/completions",
            &[("Authorization", "Bearer {{API_KEY}}")],
        ),
        &variables,
        "KEY",
    )
    .unwrap()
    .unwrap();
    assert_eq!(openai.url, "https://api.openai.com/v1/models");
    assert!(openai
        .headers
        .iter()
        .any(|(n, v)| n == "Authorization" && v == "Bearer KEY"));
}

#[tokio::test]
async fn fetch_models_reads_and_sorts_the_list() {
    let (base, requests) =
        start_mock(|_| MockResponse::json(200, r#"{"data":[{"id":"b"},{"id":"a"}]}"#)).await;
    let spec = ModelListSpec {
        url: format!("{base}/v1/models"),
        headers: vec![("Authorization".into(), "Bearer KEY".into())],
        list_path: "data".into(),
        id_path: "id".into(),
        strip_prefix: None,
        filter: None,
    };
    let result = fetch_models(&spec, &Redactor::new(&["KEY".to_string()]))
        .await
        .unwrap();
    assert_eq!(result.models, vec!["a", "b"]);
    let requests = requests.lock().unwrap().clone();
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0].method, "GET");
}

#[tokio::test]
async fn fetch_models_error_body_is_redacted() {
    let (base, _) = start_mock(|_| MockResponse::text(401, "bad key KEY")).await;
    let spec = ModelListSpec {
        url: format!("{base}/v1/models"),
        headers: vec![],
        list_path: "data".into(),
        id_path: "id".into(),
        strip_prefix: None,
        filter: None,
    };
    let err = fetch_models(&spec, &Redactor::new(&["KEY".to_string()]))
        .await
        .unwrap_err();
    assert_eq!(err.code, ErrorCode::ProviderError);
    assert!(!err.message.contains("KEY"), "{}", err.message);
}

#[tokio::test]
async fn fetch_models_rejects_plaintext_public_and_userinfo_urls() {
    let redactor = Redactor::new(&["KEY".to_string()]);
    let base_spec = |url: &str| ModelListSpec {
        url: url.to_string(),
        headers: vec![],
        list_path: "data".into(),
        id_path: "id".into(),
        strip_prefix: None,
        filter: None,
    };
    let err = fetch_models(&base_spec("http://example.com/v1/models"), &redactor)
        .await
        .unwrap_err();
    assert_eq!(err.code, ErrorCode::InvalidUrl);
    assert!(err.message.contains("Plaintext"), "{}", err.message);

    let err = fetch_models(
        &base_spec("https://user:pw@example.com/v1/models"),
        &redactor,
    )
    .await
    .unwrap_err();
    assert_eq!(err.code, ErrorCode::InvalidUrl);
    assert!(err.message.contains("credentials"), "{}", err.message);

    // https (even private) and loopback http pass validation (they fail later
    // only on connection in this test, not on policy).
    assert!(validate_url("https://192.168.1.20/v1/models", UrlPolicy::strict()).is_ok());
    assert!(validate_url("http://127.0.0.1:1234/v1/models", UrlPolicy::strict()).is_ok());
}

#[test]
fn derive_models_url_preserves_query_for_query_auth_providers() {
    let derived = derive_models_url("https://api.example.com/v1/chat/completions?key=ABCD").unwrap();
    assert_eq!(derived, "https://api.example.com/v1/models?key=ABCD");
}
