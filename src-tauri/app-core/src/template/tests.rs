use super::*;
use serde_json::json;

fn vars(pairs: &[(&str, &str)]) -> ProviderVariables {
    pairs
        .iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect()
}

fn byok_template() -> ProviderTemplate {
    ProviderTemplate {
        method: "POST".into(),
        url: "https://api.example.com/v1/chat/completions".into(),
        headers: BTreeMap::from([(
            "Authorization".to_string(),
            "Bearer {{API_KEY}}".to_string(),
        )]),
        body: Some(json!({
            "model": "{{MODEL}}",
            "messages": [
                {"role": "system", "content": "{{SYSTEM_PROMPT}}"},
                {"role": "user", "content": "{{TEXT}}"}
            ],
            "stream": true
        })),
        response_content_path: Some("choices[0].message.content".into()),
        streaming: true,
    }
}

#[test]
fn renders_basic_template_with_variables_and_content() {
    let template = byok_template();
    let variables = vars(&[("API_KEY", "KEYVALUE-123"), ("MODEL", "gpt-test")]);
    let content = TemplateContent {
        text: "Hello there".into(),
        system_prompt: "You are helpful.".into(),
        ..Default::default()
    };
    let rendered = render_template(&template, &variables, &content).unwrap();
    assert_eq!(rendered.method, "POST");
    assert_eq!(
        rendered.headers,
        vec![(
            "Authorization".to_string(),
            "Bearer KEYVALUE-123".to_string()
        )]
    );
    let body = rendered.body.unwrap();
    assert_eq!(body["model"], "gpt-test");
    assert_eq!(body["messages"][0]["content"], "You are helpful.");
    assert_eq!(body["messages"][1]["content"], "Hello there");
    assert_eq!(body["stream"], true);
}

#[test]
fn content_is_isolated_from_variable_expansion() {
    let template = byok_template();
    let variables = vars(&[("API_KEY", "SECRET-XYZ"), ("MODEL", "m")]);
    let content = TemplateContent {
        text: "my text {{API_KEY}} and {{SYSTEM_PROMPT}}".into(),
        system_prompt: "system mentions {{API_KEY}}".into(),
        ..Default::default()
    };
    let rendered = render_template(&template, &variables, &content).unwrap();
    let body = rendered.body.unwrap();
    assert_eq!(
        body["messages"][0]["content"],
        "system mentions {{API_KEY}}"
    );
    assert_eq!(
        body["messages"][1]["content"],
        "my text {{API_KEY}} and {{SYSTEM_PROMPT}}"
    );
    let body_text = body.to_string();
    assert!(!body_text.contains("SECRET-XYZ"));
}

#[test]
fn no_secret_placeholders_expand_in_user_content() {
    let template = ProviderTemplate {
        method: "POST".into(),
        url: "https://api.example.com/v1/chat/completions".into(),
        headers: BTreeMap::from([(
            "Authorization".to_string(),
            "Bearer {{API_KEY}}".to_string(),
        )]),
        body: Some(json!({
            "model": "{{MODEL}}",
            "messages": [
                {"role": "system", "content": "{{SYSTEM_PROMPT}}"},
                "{{HISTORY}}",
                {"role": "user", "content": [
                    {"type": "text", "text": "{{TEXT}}"},
                    {"type": "image_url", "image_url": {"url": "{{IMAGE}}"}}
                ]}
            ]
        })),
        response_content_path: Some("choices[0].message.content".into()),
        streaming: true,
    };
    let secret = "SECRET-CONTENT-LEAK";
    let model_secret = "secret-model-leak";
    let variables = vars(&[("API_KEY", secret), ("MODEL", model_secret)]);
    let content = TemplateContent {
        text: "user content keeps {{API_KEY}} and {{MODEL}} literal".into(),
        system_prompt: "system keeps {{API_KEY}} literal".into(),
        history: vec![ChatMessage {
            role: "user".into(),
            content: json!("old turn {{API_KEY}} {{MODEL}}"),
        }],
        images: vec!["data:image/png;base64,{{MODEL}}".into()],
    };
    let rendered = render_template(&template, &variables, &content).unwrap();
    assert_eq!(
        rendered.headers,
        vec![(
            "Authorization".to_string(),
            format!("Bearer {secret}")
        )]
    );
    let body = rendered.body.unwrap();
    assert_eq!(body["model"], model_secret);
    let messages = &body["messages"];
    assert_eq!(messages[0]["content"], "system keeps {{API_KEY}} literal");
    assert_eq!(
        messages[1]["content"],
        "old turn {{API_KEY}} {{MODEL}}"
    );
    assert_eq!(
        messages[2]["content"][0]["text"],
        "user content keeps {{API_KEY}} and {{MODEL}} literal"
    );
    assert_eq!(
        messages[2]["content"][1]["image_url"]["url"],
        "data:image/png;base64,{{MODEL}}"
    );
    let messages_text = messages.to_string();
    assert!(!messages_text.contains(secret), "{messages_text}");
    assert!(!messages_text.contains(model_secret), "{messages_text}");
}

#[test]
fn replacement_values_are_not_rescanned_and_dollar_is_literal() {
    let template = ProviderTemplate {
        method: "POST".into(),
        url: "https://api.example.com/v1/{{MODEL}}:generate".into(),
        headers: BTreeMap::new(),
        body: Some(json!({
            "a": "{{API_KEY}}",
            "b": "{{TEXT}}"
        })),
        response_content_path: None,
        streaming: false,
    };
    let variables = vars(&[("API_KEY", "$1 {{TEXT}} {{API_KEY}}"), ("MODEL", "m$2")]);
    let content = TemplateContent {
        text: "USER {{API_KEY}} TEXT".into(),
        ..Default::default()
    };
    let rendered = render_template(&template, &variables, &content).unwrap();
    assert_eq!(rendered.url, "https://api.example.com/v1/m$2:generate");
    let body = rendered.body.unwrap();
    assert_eq!(body["a"], "$1 {{TEXT}} {{API_KEY}}");
    assert_eq!(body["b"], "USER {{API_KEY}} TEXT");
}

#[test]
fn missing_variable_is_reported_by_name() {
    let template = byok_template();
    let variables = vars(&[("API_KEY", "k")]);
    let content = TemplateContent::default();
    let err = render_template(&template, &variables, &content).unwrap_err();
    assert_eq!(err.code, ErrorCode::MissingVariable);
    assert!(err.message.contains("MODEL"), "{}", err.message);
}

#[test]
fn variable_names_are_matched_case_insensitively() {
    let template = ProviderTemplate {
        method: "POST".into(),
        url: "https://api.example.com/v1".into(),
        headers: BTreeMap::new(),
        body: Some(json!({"model": "{{model}}"})),
        response_content_path: None,
        streaming: false,
    };
    let rendered = render_template(
        &template,
        &vars(&[("MODEL", "gpt")]),
        &TemplateContent::default(),
    )
    .unwrap();
    assert_eq!(rendered.body.unwrap()["model"], "gpt");
}

#[test]
fn content_slots_are_rejected_outside_the_body() {
    let template = ProviderTemplate {
        method: "POST".into(),
        url: "https://api.example.com/{{TEXT}}".into(),
        headers: BTreeMap::new(),
        body: None,
        response_content_path: None,
        streaming: false,
    };
    let err = render_template(&template, &vars(&[]), &TemplateContent::default()).unwrap_err();
    assert_eq!(err.code, ErrorCode::InvalidTemplate);

    let template = ProviderTemplate {
        method: "POST".into(),
        url: "https://api.example.com/v1".into(),
        headers: BTreeMap::from([("X-System".to_string(), "{{SYSTEM_PROMPT}}".to_string())]),
        body: None,
        response_content_path: None,
        streaming: false,
    };
    let err = render_template(&template, &vars(&[]), &TemplateContent::default()).unwrap_err();
    assert_eq!(err.code, ErrorCode::InvalidTemplate);
}

#[test]
fn unclosed_and_invalid_placeholders_are_template_errors() {
    let template = ProviderTemplate {
        method: "POST".into(),
        url: "https://api.example.com/v1".into(),
        headers: BTreeMap::new(),
        body: Some(json!({"text": "hello {{MODEL"})),
        response_content_path: None,
        streaming: false,
    };
    let err = render_template(&template, &vars(&[]), &TemplateContent::default()).unwrap_err();
    assert_eq!(err.code, ErrorCode::InvalidTemplate);

    let template = ProviderTemplate {
        body: Some(json!({"text": "hello {{bad name}}"})),
        ..template
    };
    let err = render_template(&template, &vars(&[]), &TemplateContent::default()).unwrap_err();
    assert_eq!(err.code, ErrorCode::InvalidTemplate);
}

#[test]
fn invalid_method_is_rejected() {
    let template = ProviderTemplate {
        method: "TRACE".into(),
        url: "https://api.example.com/v1".into(),
        headers: BTreeMap::new(),
        body: None,
        response_content_path: None,
        streaming: false,
    };
    let err = render_template(&template, &vars(&[]), &TemplateContent::default()).unwrap_err();
    assert_eq!(err.code, ErrorCode::InvalidTemplate);
}

#[test]
fn header_injection_is_rejected_after_substitution() {
    let template = ProviderTemplate {
        method: "POST".into(),
        url: "https://api.example.com/v1".into(),
        headers: BTreeMap::from([("X-Key".to_string(), "{{API_KEY}}".to_string())]),
        body: None,
        response_content_path: None,
        streaming: false,
    };
    let err = render_template(
        &template,
        &vars(&[("API_KEY", "abc\r\nX-Evil: 1")]),
        &TemplateContent::default(),
    )
    .unwrap_err();
    assert_eq!(err.code, ErrorCode::InvalidHeader);

    let ok = render_template(
        &template,
        &vars(&[("API_KEY", "ok-value")]),
        &TemplateContent::default(),
    );
    assert!(ok.is_ok());
}

#[test]
fn history_slot_expands_in_order_and_is_not_rescanned() {
    let template = ProviderTemplate {
        method: "POST".into(),
        url: "https://api.example.com/v1".into(),
        headers: BTreeMap::new(),
        body: Some(json!({
            "messages": [
                {"role": "system", "content": "{{SYSTEM_PROMPT}}"},
                "{{HISTORY}}",
                {"role": "user", "content": "{{TEXT}}"}
            ]
        })),
        response_content_path: None,
        streaming: false,
    };
    let content = TemplateContent {
        text: "now".into(),
        system_prompt: "sys".into(),
        history: vec![
            ChatMessage {
                role: "user".into(),
                content: json!("old {{API_KEY}} question"),
            },
            ChatMessage {
                role: "assistant".into(),
                content: json!("old answer"),
            },
        ],
        images: Vec::new(),
    };
    let rendered = render_template(
        &template,
        &vars(&[("API_KEY", "SHOULD-NOT-APPEAR")]),
        &content,
    )
    .unwrap();
    let body = rendered.body.unwrap();
    let messages = body["messages"].as_array().unwrap();
    assert_eq!(messages.len(), 4);
    assert_eq!(messages[0]["role"], "system");
    assert_eq!(messages[1]["content"], "old {{API_KEY}} question");
    assert_eq!(messages[2]["content"], "old answer");
    assert_eq!(messages[3]["content"], "now");
    assert!(!body.to_string().contains("SHOULD-NOT-APPEAR"));
}

#[test]
fn image_parts_expand_per_image_and_disappear_without_images() {
    let template = ProviderTemplate {
        method: "POST".into(),
        url: "https://api.example.com/v1".into(),
        headers: BTreeMap::new(),
        body: Some(json!({
            "content": [
                {"type": "text", "text": "{{TEXT}}"},
                {"type": "image_url", "image_url": {"url": "{{IMAGE}}"}}
            ]
        })),
        response_content_path: None,
        streaming: false,
    };
    let content_no_images = TemplateContent {
        text: "describe".into(),
        ..Default::default()
    };
    let rendered = render_template(&template, &vars(&[]), &content_no_images).unwrap();
    let parts = rendered.body.unwrap()["content"].clone();
    let parts = parts.as_array().unwrap();
    assert_eq!(parts.len(), 1);
    assert_eq!(parts[0]["text"], "describe");

    let content_two_images = TemplateContent {
        text: "compare".into(),
        images: vec![
            "data:image/png;base64,AAA".into(),
            "data:image/png;base64,BBB".into(),
        ],
        ..Default::default()
    };
    let rendered = render_template(&template, &vars(&[]), &content_two_images).unwrap();
    let parts = rendered.body.unwrap()["content"].clone();
    let parts = parts.as_array().unwrap();
    assert_eq!(parts.len(), 3);
    assert_eq!(parts[0]["text"], "compare");
    assert_eq!(parts[1]["image_url"]["url"], "data:image/png;base64,AAA");
    assert_eq!(parts[2]["image_url"]["url"], "data:image/png;base64,BBB");
}

#[test]
fn image_slot_outside_an_array_is_a_template_error() {
    let template = ProviderTemplate {
        method: "POST".into(),
        url: "https://api.example.com/v1".into(),
        headers: BTreeMap::new(),
        body: Some(json!({"image": "{{IMAGE}}"})),
        response_content_path: None,
        streaming: false,
    };
    let err = render_template(&template, &vars(&[]), &TemplateContent::default()).unwrap_err();
    assert_eq!(err.code, ErrorCode::InvalidTemplate);
}

#[test]
fn history_slot_as_a_plain_string_is_a_template_error() {
    let template = ProviderTemplate {
        method: "POST".into(),
        url: "https://api.example.com/v1".into(),
        headers: BTreeMap::new(),
        body: Some(json!({"messages": "{{HISTORY}}"})),
        response_content_path: None,
        streaming: false,
    };
    let err = render_template(&template, &vars(&[]), &TemplateContent::default()).unwrap_err();
    assert_eq!(err.code, ErrorCode::InvalidTemplate);
}

#[test]
fn template_serde_round_trips_camel_case() {
    let template = byok_template();
    let wire = serde_json::to_value(&template).unwrap();
    assert_eq!(wire["responseContentPath"], "choices[0].message.content");
    assert_eq!(wire["streaming"], true);
    let back: ProviderTemplate = serde_json::from_value(wire).unwrap();
    assert_eq!(back, template);
}

#[test]
fn scalar_body_values_pass_through_unchanged() {
    let template = ProviderTemplate {
        method: "post".into(),
        url: "https://api.example.com/v1".into(),
        headers: BTreeMap::new(),
        body: Some(json!({"temperature": 0.2, "stream": false, "n": 1, "stop": null})),
        response_content_path: None,
        streaming: false,
    };
    let rendered = render_template(&template, &vars(&[]), &TemplateContent::default()).unwrap();
    assert_eq!(rendered.method, "POST");
    assert_eq!(
        rendered.body.unwrap(),
        json!({"temperature": 0.2, "stream": false, "n": 1, "stop": null})
    );
}

#[test]
fn url_variables_are_substituted() {
    let template = ProviderTemplate {
        method: "POST".into(),
        url: "https://{{HOST}}/v1/models?region={{REGION}}".into(),
        headers: BTreeMap::new(),
        body: None,
        response_content_path: None,
        streaming: false,
    };
    let rendered = render_template(
        &template,
        &vars(&[("HOST", "api.example.com"), ("REGION", "eu")]),
        &TemplateContent::default(),
    )
    .unwrap();
    assert_eq!(rendered.url, "https://api.example.com/v1/models?region=eu");
}

#[test]
fn render_value_with_vars_substitutes_literal_values_in_json_tree() {
    let mut variables = ProviderVariables::new();
    variables.insert("MODEL".to_string(), "m\"quoted".to_string());
    variables.insert("AUDIO_BASE64".to_string(), "abc+/=".to_string());
    let template = serde_json::json!({
        "model": "{{MODEL}}",
        "audio": "{{audio_base64}}",
        "nested": [{"k": "{{MODEL}}-x"}],
        "count": 2
    });
    let rendered = render_value_with_vars(&template, &variables).unwrap();
    assert_eq!(rendered["model"], "m\"quoted");
    assert_eq!(rendered["audio"], "abc+/=");
    assert_eq!(rendered["nested"][0]["k"], "m\"quoted-x");
    assert_eq!(rendered["count"], 2);
}

#[test]
fn render_value_with_vars_rejects_content_slots_and_missing_vars() {
    let variables = ProviderVariables::new();
    let err =
        render_value_with_vars(&serde_json::json!({"t": "{{TEXT}}"}), &variables).unwrap_err();
    assert_eq!(err.code, ErrorCode::InvalidTemplate);
    let err =
        render_value_with_vars(&serde_json::json!({"t": "{{MISSING}}"}), &variables).unwrap_err();
    assert_eq!(err.code, ErrorCode::MissingVariable);
}

#[test]
fn render_string_with_vars_is_literal() {
    let mut variables = ProviderVariables::new();
    variables.insert("A".to_string(), "$1 {{B}}".to_string());
    variables.insert("B".to_string(), "other".to_string());
    assert_eq!(
        render_string_with_vars("x-{{A}}-{{B}}", &variables).unwrap(),
        "x-$1 {{B}}-other"
    );
}
