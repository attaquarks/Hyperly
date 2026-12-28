use super::*;
use crate::ai::test_support::{start_mock, MockResponse};
use crate::net::redact::Redactor;
use crate::template::{ChatMessage, ProviderTemplate, TemplateContent};
use serde_json::json;
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

const KEY: &str = "secret-key-abcd1234";

fn template(url: &str) -> ProviderTemplate {
    ProviderTemplate {
        method: "POST".into(),
        url: url.into(),
        headers: BTreeMap::from([(
            "Authorization".to_string(),
            "Bearer {{API_KEY}}".to_string(),
        )]),
        body: Some(json!({
            "model": "{{MODEL}}",
            "messages": [
                {"role": "system", "content": "{{SYSTEM_PROMPT}}"},
                {"role": "user", "content": "{{TEXT}}"}
            ]
        })),
        response_content_path: Some("choices[0].message.content".into()),
        streaming: true,
    }
}

fn vars() -> ProviderVariables {
    BTreeMap::from([
        ("API_KEY".to_string(), KEY.to_string()),
        ("MODEL".to_string(), "test-model".to_string()),
    ])
}

fn content() -> TemplateContent {
    TemplateContent {
        text: "hello".into(),
        system_prompt: "sys".into(),
        history: vec![ChatMessage {
            role: "user".into(),
            content: json!("old"),
        }],
        images: vec![],
    }
}

#[tokio::test]
async fn non_streaming_json_returns_content() {
    let (base, requests) = start_mock(|_| {
        MockResponse::json(
            200,
            r#"{"choices":[{"message":{"content":"final answer"}}]}"#,
        )
    })
    .await;
    let deltas: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let sink = deltas.clone();
    let text = run_chat(
        &template(&format!("{base}/v1/chat/completions")),
        &vars(),
        &content(),
        &Redactor::new(&[KEY.to_string()]),
        false,
        CancelToken::new(),
        move |delta| sink.lock().unwrap().push(delta),
    )
    .await
    .unwrap();
    assert_eq!(text, "final answer");
    assert_eq!(deltas.lock().unwrap().as_slice(), ["final answer"]);
    let requests = requests.lock().unwrap().clone();
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0].method, "POST");
    assert_eq!(
        requests[0].header("Authorization"),
        Some(&format!("Bearer {KEY}")[..])
    );
    let body: serde_json::Value = serde_json::from_str(&requests[0].body).unwrap();
    assert_eq!(body["model"], "test-model");
    assert_eq!(body["messages"][1]["content"], "hello");
}

#[tokio::test]
async fn streaming_sse_emits_deltas_and_flushes_trailing_buffer() {
    let sse_body = concat!(
        "data: {\"choices\":[{\"delta\":{\"content\":\"Hel\"}}]}

",
        ": keep-alive
",
        "data: {\"choices\":[{\"delta\":{\"content\":\"lo\"}}]}

",
        "data: [DONE]"
    )
    .to_string();
    let (base, _) = start_mock(move |_| {
        MockResponse::sse(vec![
            (0, sse_body[..40].to_string()),
            (10, sse_body[40..].to_string()),
        ])
    })
    .await;
    let deltas: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let sink = deltas.clone();
    let text = run_chat(
        &template(&format!("{base}/v1/chat/completions")),
        &vars(),
        &content(),
        &Redactor::new(&[KEY.to_string()]),
        true,
        CancelToken::new(),
        move |delta| sink.lock().unwrap().push(delta),
    )
    .await
    .unwrap();
    assert_eq!(text, "Hello");
    assert_eq!(deltas.lock().unwrap().as_slice(), ["Hel", "lo"]);
}

#[tokio::test]
async fn provider_error_body_is_redacted_and_never_contains_the_key() {
    let (base, _) =
        start_mock(move |_| MockResponse::text(401, format!("invalid credential {KEY}"))).await;
    let err = run_chat(
        &template(&format!("{base}/v1/chat/completions")),
        &vars(),
        &content(),
        &Redactor::new(&[KEY.to_string()]),
        false,
        CancelToken::new(),
        |_| {},
    )
    .await
    .unwrap_err();
    assert_eq!(err.code, ErrorCode::ProviderError);
    assert!(!err.message.contains(KEY), "{}", err.message);
    assert!(err.message.contains("[redacted]"), "{}", err.message);

    let (base, _) = start_mock(move |_| MockResponse::text(500, format!("boom {KEY}"))).await;
    let err = run_chat(
        &template(&format!("{base}/v1/chat/completions")),
        &vars(),
        &content(),
        &Redactor::new(&[KEY.to_string()]),
        false,
        CancelToken::new(),
        |_| {},
    )
    .await
    .unwrap_err();
    assert_eq!(err.code, ErrorCode::ProviderError);
    assert!(!err.message.contains(KEY), "{}", err.message);
}

#[tokio::test]
async fn cross_origin_redirect_is_rejected_and_never_reaches_the_other_server() {
    let (other_base, other_requests) =
        start_mock(|_| MockResponse::json(200, r#"{"choices":[{"message":{"content":"x"}}]}"#))
            .await;
    let target = format!("{other_base}/v1/chat/completions");
    let (base, _) = start_mock(move |_| MockResponse::redirect(302, &target)).await;
    let err = run_chat(
        &template(&format!("{base}/v1/chat/completions")),
        &vars(),
        &content(),
        &Redactor::new(&[KEY.to_string()]),
        false,
        CancelToken::new(),
        |_| {},
    )
    .await
    .unwrap_err();
    assert!(other_requests.lock().unwrap().is_empty());
    assert!(!err.message.contains(KEY), "{}", err.message);
}

#[tokio::test]
async fn timeout_is_reported_for_a_slow_provider() {
    let (base, _) = start_mock(|_| MockResponse {
        status: 200,
        content_type: "application/json".into(),
        parts: vec![(
            600,
            r#"{"choices":[{"message":{"content":"late"}}]}"#.to_string(),
        )],
        extra_headers: Vec::new(),
    })
    .await;
    let err = run_chat_with_timeouts(
        &template(&format!("{base}/v1/chat/completions")),
        &vars(),
        &content(),
        &Redactor::new(&[KEY.to_string()]),
        false,
        CancelToken::new(),
        |_| {},
        GatewayTimeouts {
            idle: Duration::from_millis(150),
            non_stream_total: Duration::from_millis(150),
        },
    )
    .await
    .unwrap_err();
    assert_eq!(err.code, ErrorCode::Timeout);
}

#[tokio::test]
async fn cancel_aborts_a_running_stream() {
    let (base, _) = start_mock(|_| {
        MockResponse::sse(vec![
            (
                0,
                "data: {\"choices\":[{\"delta\":{\"content\":\"first\"}}]}

"
                .to_string(),
            ),
            (
                2000,
                "data: [DONE]

"
                .to_string(),
            ),
        ])
    })
    .await;
    let tpl = template(&format!("{base}/v1/chat/completions"));
    let variables = vars();
    let content_value = content();
    let redactor = Redactor::new(&[KEY.to_string()]);
    let token = CancelToken::new();
    let cancel_handle = token.clone();
    let started = Instant::now();
    let handle = tokio::spawn(async move {
        run_chat_with_timeouts(
            &tpl,
            &variables,
            &content_value,
            &redactor,
            true,
            token,
            |_delta| {},
            GatewayTimeouts {
                idle: Duration::from_secs(10),
                non_stream_total: Duration::from_secs(10),
            },
        )
        .await
    });
    tokio::time::sleep(Duration::from_millis(150)).await;
    cancel_handle.cancel();
    let error = handle.await.expect("task joined").unwrap_err();
    assert_eq!(error.code, ErrorCode::Cancelled);
    assert!(started.elapsed() < Duration::from_secs(1));
}

#[tokio::test]
async fn missing_template_variable_fails_before_any_request() {
    let err = run_chat(
        &template("https://api.example.com/v1/chat/completions"),
        &BTreeMap::new(),
        &content(),
        &Redactor::empty(),
        false,
        CancelToken::new(),
        |_| {},
    )
    .await
    .unwrap_err();
    assert_eq!(err.code, ErrorCode::MissingVariable);
}

#[test]
fn stream_and_content_extractors_cover_provider_shapes() {
    let openai = json!({"choices":[{"delta":{"content":"hi"}}]});
    assert_eq!(
        extract_stream_delta(&openai, "choices[0].message.content").as_deref(),
        Some("hi")
    );
    let gemini = json!({"candidates":[{"content":{"parts":[{"text":"yo"}]}}]});
    assert_eq!(extract_stream_delta(&gemini, "").as_deref(), None);
    assert_eq!(
        extract_stream_delta(&gemini, "candidates[0].content.parts[0].text").as_deref(),
        Some("yo")
    );
    let claude = json!({"delta":{"text":"cl"}});
    assert_eq!(
        extract_stream_delta(&claude, "content[0].text").as_deref(),
        Some("cl")
    );
    let non_stream = json!({"choices":[{"message":{"content":"done"}}]});
    assert_eq!(
        extract_content(&non_stream, "choices[0].message.content").as_deref(),
        Some("done")
    );
}

#[tokio::test]
async fn missing_api_key_reports_the_settings_ux_error() {
    let mut empty = vars();
    empty.insert("API_KEY".into(), "".into());
    let err = run_chat(
        &template("https://api.example.com/v1/chat/completions"),
        &empty,
        &content(),
        &Redactor::empty(),
        false,
        CancelToken::new(),
        |_| {},
    )
    .await
    .unwrap_err();
    assert_eq!(err.code, ErrorCode::MissingVariable);
    assert_eq!(
        err.message,
        "Missing required variable: api_key. Please configure it in settings."
    );
}

#[tokio::test]
async fn keyless_template_does_not_require_an_api_key() {
    let (base, _) =
        start_mock(|_| MockResponse::json(200, r#"{"choices":[{"message":{"content":"ok"}}]}"#))
            .await;
    let mut keyless = template(&format!("{base}/v1/chat/completions"));
    keyless.headers.clear();
    let mut empty = vars();
    empty.insert("API_KEY".into(), "".into());
    let text = run_chat(
        &keyless,
        &empty,
        &content(),
        &Redactor::empty(),
        false,
        CancelToken::new(),
        |_| {},
    )
    .await
    .unwrap();
    assert_eq!(text, "ok");
}

#[tokio::test]
async fn cancel_aborts_a_non_streaming_request() {
    let (base, _) = start_mock(|_| MockResponse {
        status: 200,
        content_type: "application/json".into(),
        parts: vec![(
            1500,
            r#"{"choices":[{"message":{"content":"late"}}]}"#.to_string(),
        )],
        extra_headers: Vec::new(),
    })
    .await;
    let tpl = template(&format!("{base}/v1/chat/completions"));
    let variables = vars();
    let content_value = content();
    let redactor = Redactor::new(&[KEY.to_string()]);
    let token = CancelToken::new();
    let cancel_handle = token.clone();
    let started = Instant::now();
    let handle = tokio::spawn(async move {
        run_chat(
            &tpl,
            &variables,
            &content_value,
            &redactor,
            false,
            token,
            |_delta| {},
        )
        .await
    });
    tokio::time::sleep(Duration::from_millis(150)).await;
    cancel_handle.cancel();
    let error = handle.await.expect("task joined").unwrap_err();
    assert_eq!(error.code, ErrorCode::Cancelled);
    assert!(started.elapsed() < Duration::from_secs(1));
}
