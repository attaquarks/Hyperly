use super::*;

use crate::test_support::{MockResponse, MockServer};

const KEY: &str = "KEYVALUE-abc123";

fn models_json() -> String {
    r#"{"data":[{"id":"gpt-test"}]}"#.to_string()
}

#[test]
fn discovery_urls_and_api_root_derivation() {
    assert_eq!(
        discovery_urls("https://api.example.com"),
        vec![
            "https://api.example.com/v1/models".to_string(),
            "https://api.example.com/models".to_string()
        ]
    );
    assert_eq!(
        discovery_urls("https://api.example.com/v1/"),
        vec!["https://api.example.com/v1/models".to_string()]
    );
    assert_eq!(
        api_root_from_discovery("https://api.example.com/v1/models"),
        "https://api.example.com/v1"
    );
    assert_eq!(
        api_root_from_discovery("https://api.example.com/models"),
        "https://api.example.com"
    );
    assert_eq!(
        api_root_from_discovery("https://api.example.com/v1/models/"),
        "https://api.example.com/v1"
    );
}

#[test]
fn probe_url_uses_kind_case_insensitively() {
    assert_eq!(
        probe_url("https://api.example.com/v1", "ai"),
        "https://api.example.com/v1/chat/completions"
    );
    assert_eq!(
        probe_url("https://api.example.com/v1", "stt"),
        "https://api.example.com/v1/audio/transcriptions"
    );
    assert_eq!(
        probe_url("https://api.example.com/v1/", "STT"),
        "https://api.example.com/v1/audio/transcriptions"
    );
}

#[tokio::test]
async fn bare_base_discovers_v1_and_probes_v1_chat() {
    let server = MockServer::start(|req| match req.path.as_str() {
        "/v1/models" => MockResponse::json(200, models_json()),
        "/v1/chat/completions" => MockResponse::json(200, r#"{"choices":[]}"#),
        _ => MockResponse::empty(404),
    })
    .await;
    let result = byok_test_connection_inner(
        format!("{}/", server.base_url()),
        KEY.to_string(),
        Some("ai".to_string()),
        Some("gpt-test".to_string()),
    )
    .await
    .unwrap();
    assert!(result.ok, "{}", result.message);
    assert_eq!(result.models, vec!["gpt-test".to_string()]);
    let paths: Vec<String> = server
        .requests()
        .into_iter()
        .map(|request| format!("{} {}", request.method, request.path))
        .collect();
    assert!(paths.contains(&"GET /v1/models".to_string()), "{paths:?}");
    assert!(
        paths.contains(&"POST /v1/chat/completions".to_string()),
        "{paths:?}"
    );
    let auth = server
        .requests()
        .into_iter()
        .find(|request| request.path == "/v1/chat/completions")
        .and_then(|request| request.header("Authorization").map(str::to_string));
    let expected = format!("Bearer {KEY}");
    assert_eq!(auth.as_deref(), Some(expected.as_str()));
}

#[tokio::test]
async fn base_ending_in_v1_does_not_duplicate_v1_on_probe() {
    let server = MockServer::start(|req| match req.path.as_str() {
        "/v1/models" => MockResponse::json(200, models_json()),
        "/v1/chat/completions" => MockResponse::json(200, r#"{"choices":[]}"#),
        _ => MockResponse::empty(404),
    })
    .await;
    let result = byok_test_connection_inner(
        format!("{}/v1", server.base_url()),
        KEY.to_string(),
        Some("ai".to_string()),
        Some("gpt-test".to_string()),
    )
    .await
    .unwrap();
    assert!(result.ok, "{}", result.message);
    let paths: Vec<String> = server
        .requests()
        .into_iter()
        .map(|request| request.path)
        .collect();
    assert!(
        paths.contains(&"/v1/chat/completions".to_string()),
        "{paths:?}"
    );
    assert!(
        !paths.iter().any(|path| path.contains("/v1/v1")),
        "{paths:?}"
    );
}

#[tokio::test]
async fn stt_probe_uses_v1_root_and_lowercases_kind() {
    let server = MockServer::start(|req| match req.path.as_str() {
        "/v1/models" => MockResponse::json(200, models_json()),
        "/v1/audio/transcriptions" => MockResponse::json(200, r#"{"text":"ok"}"#),
        _ => MockResponse::empty(404),
    })
    .await;
    let result = byok_test_connection_inner(
        format!("{}/v1", server.base_url()),
        KEY.to_string(),
        Some("STT".to_string()),
        Some("gpt-test".to_string()),
    )
    .await
    .unwrap();
    assert!(result.ok, "{}", result.message);
    let paths: Vec<String> = server
        .requests()
        .into_iter()
        .map(|request| request.path)
        .collect();
    assert!(
        paths.contains(&"/v1/audio/transcriptions".to_string()),
        "{paths:?}"
    );
    assert!(
        !paths.iter().any(|path| path.contains("/v1/v1")),
        "{paths:?}"
    );
}

#[tokio::test]
async fn bare_base_stt_falls_back_to_root_models_and_root_probe() {
    let server = MockServer::start(|req| match req.path.as_str() {
        "/v1/models" => MockResponse::empty(404),
        "/models" => MockResponse::json(200, models_json()),
        "/audio/transcriptions" => MockResponse::json(200, r#"{"text":"ok"}"#),
        _ => MockResponse::empty(404),
    })
    .await;
    let result = byok_test_connection_inner(
        server.base_url(),
        KEY.to_string(),
        Some("stt".to_string()),
        Some("whisper-1".to_string()),
    )
    .await
    .unwrap();
    assert!(result.ok, "{}", result.message);
    let paths: Vec<String> = server
        .requests()
        .into_iter()
        .map(|request| request.path)
        .collect();
    assert!(paths.contains(&"/models".to_string()), "{paths:?}");
    assert!(
        paths.contains(&"/audio/transcriptions".to_string()),
        "{paths:?}"
    );
}

#[tokio::test]
async fn same_origin_redirect_is_followed_and_root_derived_from_final_url() {
    let server = MockServer::start(|req| match req.path.as_str() {
        "/v1/models" => MockResponse::redirect(302, "/moved/models"),
        "/moved/models" => MockResponse::json(200, models_json()),
        "/moved/chat/completions" => MockResponse::json(200, r#"{"choices":[]}"#),
        _ => MockResponse::empty(404),
    })
    .await;
    let result = byok_test_connection_inner(
        server.base_url(),
        KEY.to_string(),
        Some("ai".to_string()),
        Some("gpt-test".to_string()),
    )
    .await
    .unwrap();
    assert!(result.ok, "{}", result.message);
    let paths: Vec<String> = server
        .requests()
        .into_iter()
        .map(|request| request.path)
        .collect();
    assert!(paths.contains(&"/moved/models".to_string()), "{paths:?}");
    assert!(
        paths.contains(&"/moved/chat/completions".to_string()),
        "{paths:?}"
    );
}

#[tokio::test]
async fn cross_origin_redirect_is_blocked() {
    let other = MockServer::start(|_| MockResponse::json(200, models_json())).await;
    let target = format!("{}/v1/models", other.base_url());
    let server = MockServer::start(move |_| MockResponse::redirect(302, &target)).await;
    let result = byok_test_connection_inner(
        server.base_url(),
        KEY.to_string(),
        Some("ai".to_string()),
        None,
    )
    .await
    .unwrap();
    assert!(!result.ok, "{}", result.message);
    assert!(
        other.requests().is_empty(),
        "cross-origin redirect must not reach the other server"
    );
    assert!(
        result.message.contains("redirect") || result.message.contains("Could not"),
        "{}",
        result.message
    );
}

#[tokio::test]
async fn api_key_is_redacted_from_discovery_error_body() {
    let server =
        MockServer::start(move |_| MockResponse::text(401, format!("invalid credential {KEY}")))
            .await;
    let result = byok_test_connection_inner(server.base_url(), KEY.to_string(), None, None)
        .await
        .unwrap();
    assert!(!result.ok);
    assert!(!result.message.contains(KEY), "{}", result.message);
    assert!(result.message.contains("[redacted]"), "{}", result.message);
}

#[tokio::test]
async fn api_key_is_redacted_from_probe_error_body() {
    let server = MockServer::start(move |req| match req.path.as_str() {
        "/v1/models" => MockResponse::json(200, models_json()),
        "/v1/chat/completions" => MockResponse::text(401, format!("credential {KEY} was rejected")),
        _ => MockResponse::empty(404),
    })
    .await;
    let result = byok_test_connection_inner(
        server.base_url(),
        KEY.to_string(),
        Some("ai".to_string()),
        Some("gpt-test".to_string()),
    )
    .await
    .unwrap();
    assert!(!result.ok);
    assert!(!result.message.contains(KEY), "{}", result.message);
}

#[tokio::test]
async fn non_loopback_http_is_rejected_before_any_request() {
    let result = byok_test_connection_inner(
        "http://example.com/v1".to_string(),
        KEY.to_string(),
        None,
        None,
    )
    .await
    .unwrap();
    assert!(!result.ok);
    assert!(result.message.contains("Plaintext"), "{}", result.message);
}

#[tokio::test]
async fn unsupported_scheme_and_userinfo_are_rejected() {
    let result = byok_test_connection_inner(
        "ftp://example.com/v1".to_string(),
        KEY.to_string(),
        None,
        None,
    )
    .await
    .unwrap();
    assert!(!result.ok);
    assert!(
        result.message.contains("Unsupported URL scheme"),
        "{}",
        result.message
    );

    let result = byok_test_connection_inner(
        "https://user:pw@example.com/v1".to_string(),
        KEY.to_string(),
        None,
        None,
    )
    .await
    .unwrap();
    assert!(!result.ok);
    assert!(
        result.message.contains("embedded credentials"),
        "{}",
        result.message
    );

    let result = byok_test_connection_inner(String::new(), KEY.to_string(), None, None)
        .await
        .unwrap();
    assert!(!result.ok);
    assert!(
        result.message.contains("Enter a base URL"),
        "{}",
        result.message
    );
}
