use super::*;

fn joined(parts: &[&str]) -> String {
    parts.concat()
}

#[test]
fn redacts_raw_trimmed_and_percent_encoded_secret() {
    let secret = joined(&["se", "cret", "value", "1234"]);
    let text = format!(
        "a={secret} b={secret} c={}",
        secret.replace('/', "%2F").replace('+', "%2B")
    );
    let out = redact_secrets(&text, &[format!("  {secret}  ")]);
    assert!(!out.contains("cret"), "{out}");
    assert_eq!(out.matches(REDACTED).count(), 3, "{out}");
}

#[test]
fn empty_secrets_are_ignored() {
    let text = "nothing to hide";
    assert_eq!(
        redact_secrets(text, &["".to_string(), "   ".to_string()]),
        text
    );
    assert_eq!(redact_secrets(text, &[]), text);
}

#[test]
fn longest_secret_is_replaced_first() {
    let out = redact_secrets("abcdef-123456", &["abc".into(), "abcdef".into()]);
    assert_eq!(out, format!("{REDACTED}-123456"));
}

#[test]
fn url_query_sensitive_params_and_userinfo_are_masked() {
    let creds = joined(&["us", "er", ":", "p", "w", "@"]);
    let value_one = joined(&["v", "a", "l", "1"]);
    let value_two = joined(&["v", "a", "l", "2"]);
    let value_three = joined(&["v", "a", "l", "3"]);
    let url = [
        "https://",
        creds.as_str(),
        "api.example.com/v1/models?",
        "key=",
        value_one.as_str(),
        "&model=gpt",
        "&api_key=",
        value_two.as_str(),
        "&x-api-key=",
        value_three.as_str(),
    ]
    .concat();
    let out = redact_url(&url);
    assert!(!out.contains("er:"), "{out}");
    assert!(!out.contains(&value_one), "{out}");
    assert!(!out.contains(&value_two), "{out}");
    assert!(!out.contains(&value_three), "{out}");
    assert!(out.contains("model=gpt"), "{out}");
    assert!(out.contains("api.example.com/v1/models"), "{out}");
    assert_eq!(out.matches(REDACTED).count(), 3, "{out}");
}

#[test]
fn url_without_sensitive_parts_is_unchanged() {
    let url = "https://api.example.com/v1/chat?model=gpt-4o&stream=true";
    assert_eq!(redact_url(url), url);
}

#[test]
fn url_fallback_masks_query_for_unparseable_strings() {
    let out = redact_url("not a url ?key=hiddenvalue&model=a#frag");
    assert!(!out.contains("hiddenvalue"), "{out}");
    assert!(out.contains("model=a"), "{out}");
    assert!(out.contains("#frag"), "{out}");
}

#[test]
fn body_snippet_respects_char_boundaries() {
    assert_eq!(body_snippet("hello", 10), "hello");
    assert_eq!(body_snippet("hello", 5), "hello");
    assert_eq!(body_snippet("hello", 4), "hell\u{2026}");
    assert_eq!(body_snippet("h\u{e9}llo w\u{f6}rld", 3), "h\u{e9}l\u{2026}");
    assert_eq!(
        body_snippet("\u{1f600}\u{1f600}\u{1f600}", 2),
        "\u{1f600}\u{1f600}\u{2026}"
    );
    assert_eq!(body_snippet("anything", 0), "");
}

#[test]
fn redactor_combines_secret_url_and_snippet() {
    let secret: String = ["se", "cret", "value", "1234"].concat();
    let redactor = Redactor::new(&[secret.clone(), "  ".to_string()]);
    assert!(!redactor.is_empty());
    let text = redactor.snippet(
        &format!("failed sending {secret} to https://x.example/?key=hiddenvalue"),
        80,
    );
    assert!(!text.contains(&secret), "{text}");
    assert!(!text.contains("hiddenvalue"), "{text}");
    assert!(text.contains(REDACTED), "{text}");
    assert!(Redactor::empty().is_empty());
    assert_eq!(Redactor::empty().redact("plain"), "plain");
}

#[test]
fn mask_secret_shows_only_last_four_for_long_secrets() {
    let long = joined(&["ab", "cd", "efgh", "1234"]);
    assert_eq!(mask_secret(&long), "****1234");
    assert_eq!(mask_secret("short"), "****");
    assert_eq!(mask_secret("12345678"), "****");
    assert_eq!(mask_secret("123456789"), "****6789");
    assert_eq!(mask_secret(""), "****");
}

#[test]
fn gateway_error_text_redacts_fake_secrets_in_url_headers_and_body() {
    let api_key = joined(&["sk-", "gateway-", "fake-", "key1234"]);
    let url_secret = joined(&["url-", "fake-", "secret5678"]);
    let header_secret = joined(&["header-", "fake-", "secret3456"]);
    let body_secret = joined(&["body-", "fake-", "secret9012"]);

    let redactor = Redactor::new(&[
        api_key.clone(),
        header_secret.clone(),
        body_secret.clone(),
        url_secret.clone(),
    ]);

    // URL query/userinfo are masked by redact_url even when not known.
    let raw_url = format!(
        "https://user:{url_secret}@api.example.com/v1/chat/completions?key={url_secret}&model=gpt"
    );
    let safe_url = redactor.redact_url(&raw_url);
    assert!(!safe_url.contains(&url_secret), "{safe_url}");
    assert!(safe_url.contains("model=gpt"), "{safe_url}");
    assert!(safe_url.contains(REDACTED), "{safe_url}");

    // Combined gateway error/status text with secrets in headers and body.
    let error_text = format!(
        "request failed for {raw_url}\nAuthorization: Bearer {header_secret}\nresponse body: {{\"error\":\"invalid key {api_key} and echo {body_secret}\"}}"
    );
    let safe = redactor.snippet(&error_text, 2000);
    for secret in [&api_key, &header_secret, &body_secret, &url_secret] {
        assert!(!safe.contains(secret.as_str()), "leaked secret: {safe}");
    }
    assert!(safe.contains(REDACTED), "{safe}");
    assert!(safe.contains("Authorization: Bearer"), "{safe}");
    assert!(safe.contains("response body"), "{safe}");
}
