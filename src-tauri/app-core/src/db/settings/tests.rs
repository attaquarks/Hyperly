use super::*;
use crate::db::test_support::{cleanup, test_pool};
use crate::ErrorCode;

fn legacy(entries: &[(&str, &str)]) -> LegacyStateImport {
    LegacyStateImport {
        entries: entries
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect(),
    }
}

#[test]
fn defaults_cover_every_public_key_and_validate() {
    for key in SETTING_KEYS {
        let value = default_value(key).unwrap_or_else(|| panic!("no default for {key}"));
        validate_setting(key, &value)
            .unwrap_or_else(|e| panic!("default for {key} is invalid: {}", e.message));
    }
    assert!(default_value(keys::LEGACY_IMPORT_VERSION).is_none());
    assert!(default_value("nope").is_none());
}

#[test]
fn schema_validation_accepts_good_and_rejects_bad_values() {
    let good = [
        (keys::SYSTEM_PROMPT, serde_json::json!("prompt")),
        (keys::SELECTED_SYSTEM_PROMPT_ID, serde_json::json!(3)),
        (keys::SELECTED_SYSTEM_PROMPT_ID, Value::Null),
        (keys::PERSONAL_CONTEXT, serde_json::json!("ctx")),
        (keys::INTERVIEW_CONTEXT_ENABLED, serde_json::json!(false)),
        (
            keys::RESPONSE_SETTINGS,
            serde_json::json!({"responseLength": "short", "language": "spanish", "autoScroll": false}),
        ),
        (
            keys::SCREENSHOT_CONFIG,
            serde_json::json!({"mode": "manual", "autoPrompt": "describe", "enabled": true}),
        ),
        (
            keys::SELECTED_AUDIO_DEVICES,
            serde_json::json!({"input": {"id": "1", "name": "Mic"}, "output": {"id": "", "name": ""}}),
        ),
        (
            keys::VAD_CONFIG,
            serde_json::json!({"enabled": true, "sensitivity_rms": 0.5, "voice_sensitivity": 0.2, "max_recording_duration_secs": 60}),
        ),
        (keys::LISTEN_MODE, serde_json::json!("interview")),
        (keys::CAPTURE_BEHAVIOR, serde_json::json!("questions")),
        (keys::QUICK_ACTIONS, serde_json::json!(["a", "b"])),
        (keys::MIC_WITH_SYSTEM, serde_json::json!(true)),
        (
            keys::SHORTCUTS,
            serde_json::json!({"bindings": {"toggle_window": {"action": "toggle_window", "key": "Ctrl+\\", "enabled": true}}}),
        ),
        (keys::VISION_OVERRIDES, serde_json::json!({"p::m": true})),
        (
            keys::AI_PROVIDER_VARIABLES,
            serde_json::json!({"p1": {"MODEL": "gpt", "LANGUAGE": "auto"}}),
        ),
        (keys::SELECTED_AI_PROVIDER, serde_json::json!("p1")),
        (keys::MIC_CONSENT, serde_json::json!(true)),
        (keys::AEC_ENABLED, serde_json::json!(false)),
    ];
    for (key, value) in good {
        assert!(
            validate_setting(key, &value).is_ok(),
            "{key} should accept {value}"
        );
    }

    let bad = [
        (keys::SYSTEM_PROMPT, serde_json::json!(1)),
        (keys::INTERVIEW_CONTEXT_ENABLED, serde_json::json!("yes")),
        (
            keys::RESPONSE_SETTINGS,
            serde_json::json!({"responseLength": "huge", "language": "english"}),
        ),
        (
            keys::RESPONSE_SETTINGS,
            serde_json::json!({"responseLength": "short", "autoScroll": "yes"}),
        ),
        (
            keys::SCREENSHOT_CONFIG,
            serde_json::json!({"mode": "video", "autoPrompt": "", "enabled": true}),
        ),
        (
            keys::SELECTED_AUDIO_DEVICES,
            serde_json::json!({"input": {"id": "1", "name": "Mic"}}),
        ),
        (
            keys::VAD_CONFIG,
            serde_json::json!({"sensitivity_rms": 5.0}),
        ),
        (
            keys::VAD_CONFIG,
            serde_json::json!({"max_recording_duration_secs": 9999}),
        ),
        (keys::LISTEN_MODE, serde_json::json!("dance")),
        (keys::CAPTURE_BEHAVIOR, serde_json::json!("loud")),
        (keys::QUICK_ACTIONS, serde_json::json!(["ok", 3])),
        (keys::MIC_WITH_SYSTEM, serde_json::json!(1)),
        (
            keys::SHORTCUTS,
            serde_json::json!({"bindings": {"a": {"key": "Ctrl+A", "enabled": "yes"}}}),
        ),
        (keys::VISION_OVERRIDES, serde_json::json!({"p::m": "true"})),
        (
            keys::AI_PROVIDER_VARIABLES,
            serde_json::json!({"p1": {"MODEL": 5}}),
        ),
        (keys::SELECTED_AI_PROVIDER, serde_json::json!(7)),
    ];
    for (key, value) in bad {
        let err = validate_setting(key, &value).expect_err(&format!("{key} should reject {value}"));
        assert_eq!(err.code, ErrorCode::InvalidInput);
    }
    assert_eq!(
        validate_setting("unknown_key", &serde_json::json!(1))
            .unwrap_err()
            .code,
        ErrorCode::InvalidInput
    );
}

#[tokio::test]
async fn set_get_reset_and_snapshot_roundtrip() {
    let (pool, path) = test_pool().await;
    let snapshot = settings_snapshot(&pool).await.unwrap();
    assert_eq!(snapshot.values.len(), SETTING_KEYS.len());
    assert_eq!(
        snapshot.values[keys::LISTEN_MODE],
        serde_json::json!("auto")
    );
    assert_eq!(snapshot.values[keys::MIC_CONSENT], serde_json::json!(false));

    set_setting(&pool, keys::LISTEN_MODE, &serde_json::json!("interview"))
        .await
        .unwrap();
    assert_eq!(
        get_setting(&pool, keys::LISTEN_MODE).await.unwrap(),
        Some(serde_json::json!("interview"))
    );
    // Upsert overwrites.
    set_setting(&pool, keys::LISTEN_MODE, &serde_json::json!("coding"))
        .await
        .unwrap();
    let snapshot = settings_snapshot(&pool).await.unwrap();
    assert_eq!(
        snapshot.values[keys::LISTEN_MODE],
        serde_json::json!("coding")
    );
    assert!(!snapshot.values.contains_key(keys::LEGACY_IMPORT_VERSION));

    // A defaulted key is not stored until written.
    assert_eq!(get_setting(&pool, keys::QUICK_ACTIONS).await.unwrap(), None);
    set_setting(
        &pool,
        keys::QUICK_ACTIONS,
        &serde_json::json!(["one", "two"]),
    )
    .await
    .unwrap();
    assert_eq!(
        get_setting(&pool, keys::QUICK_ACTIONS).await.unwrap(),
        Some(serde_json::json!(["one", "two"]))
    );

    reset_setting(&pool, keys::QUICK_ACTIONS).await.unwrap();
    assert_eq!(get_setting(&pool, keys::QUICK_ACTIONS).await.unwrap(), None);
    assert_eq!(
        settings_snapshot(&pool).await.unwrap().values[keys::QUICK_ACTIONS],
        default_value(keys::QUICK_ACTIONS).unwrap()
    );

    // Invalid value and unknown key are rejected without touching the store.
    assert!(
        set_setting(&pool, keys::LISTEN_MODE, &serde_json::json!("nope"))
            .await
            .is_err()
    );
    assert!(set_setting(&pool, "nope", &serde_json::json!(1))
        .await
        .is_err());
    assert!(get_setting(&pool, "nope").await.is_err());

    cleanup(pool, path).await;
}

#[tokio::test]
async fn concurrent_sets_all_succeed_and_leave_a_valid_value() {
    let (pool, path) = test_pool().await;
    let mut handles = Vec::new();
    for i in 0..16 {
        let pool = pool.clone();
        handles.push(tokio::spawn(async move {
            set_setting(
                &pool,
                keys::RESPONSE_SETTINGS,
                &serde_json::json!({"responseLength": "short", "language": format!("lang-{i}"), "autoScroll": true}),
            )
            .await
        }));
    }
    for handle in handles {
        handle
            .await
            .expect("task joined")
            .expect("concurrent set ok");
    }
    let value = get_setting(&pool, keys::RESPONSE_SETTINGS)
        .await
        .unwrap()
        .expect("setting present");
    let language = value["language"].as_str().unwrap();
    assert!(language.starts_with("lang-"), "{language}");
    cleanup(pool, path).await;
}

#[tokio::test]
async fn snapshot_falls_back_to_default_for_a_corrupt_stored_row() {
    let (pool, path) = test_pool().await;
    sqlx::query("INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?)")
        .bind(keys::LISTEN_MODE)
        .bind("{not json")
        .bind(1i64)
        .execute(&pool)
        .await
        .unwrap();
    let snapshot = settings_snapshot(&pool).await.unwrap();
    assert_eq!(
        snapshot.values[keys::LISTEN_MODE],
        serde_json::json!("auto")
    );
    assert!(get_setting(&pool, keys::LISTEN_MODE).await.is_err());
    cleanup(pool, path).await;
}

#[tokio::test]
async fn clear_dead_letter_audio_removes_rows() {
    let (pool, path) = test_pool().await;
    sqlx::query(
        "INSERT INTO transcript_dead_letter_audio (conversation_id, source, audio_base64, byte_length, attempts, error, created_at) VALUES (NULL, 'system', 'AAAA', 3, 3, 'boom', 1)",
    )
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(clear_dead_letter_audio(&pool).await.unwrap(), 1);
    assert_eq!(clear_dead_letter_audio(&pool).await.unwrap(), 0);
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM transcript_dead_letter_audio")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 0);
    cleanup(pool, path).await;
}

#[tokio::test]
async fn legacy_import_maps_values_and_is_idempotent() {
    let (pool, path) = test_pool().await;
    let payload = legacy(&[
        ("system_prompt", "Be terse."),
        ("selected_system_prompt_id", "7"),
        ("personal_context", "My context"),
        ("interview_context_enabled", "false"),
        (
            "response_settings",
            r#"{"responseLength":"short","language":"spanish","autoScroll":false}"#,
        ),
        (
            "screenshot_config",
            r#"{"mode":"manual","autoPrompt":"what","enabled":true}"#,
        ),
        (
            "selected_audio_devices",
            r#"{"input":{"id":"i1","name":"Mic"},"output":{"id":"o1","name":"Speakers"}}"#,
        ),
        ("system_audio_listen_mode", "interview"),
        ("system_audio_capture_behavior", "questions"),
        ("system_audio_quick_actions", r#"["a","b"]"#),
        ("listen_mic_with_system", "true"),
        ("ai_provider_vision_overrides", r#"{"p::m":true}"#),
        ("ai_provider_variables", r#"{"p1":{"MODEL":"gpt"}}"#),
        ("curl_selected_ai_provider", "p1"),
        ("mic_consent", "granted"),
        ("hyperly.aec.enabled", "false"),
        // Not migrated: cosmetic keys stay local.
        ("theme", "dark"),
        ("overlay_size", "wide"),
    ]);

    let report = import_legacy_state(&pool, &payload).await.unwrap();
    assert!(!report.already_imported);
    assert_eq!(report.version, LEGACY_IMPORT_VERSION);
    assert!(report.skipped.is_empty(), "{:?}", report.skipped);
    for key in [
        keys::SYSTEM_PROMPT,
        keys::SELECTED_SYSTEM_PROMPT_ID,
        keys::PERSONAL_CONTEXT,
        keys::INTERVIEW_CONTEXT_ENABLED,
        keys::RESPONSE_SETTINGS,
        keys::SCREENSHOT_CONFIG,
        keys::SELECTED_AUDIO_DEVICES,
        keys::LISTEN_MODE,
        keys::CAPTURE_BEHAVIOR,
        keys::QUICK_ACTIONS,
        keys::MIC_WITH_SYSTEM,
        keys::VISION_OVERRIDES,
        keys::AI_PROVIDER_VARIABLES,
        keys::SELECTED_AI_PROVIDER,
        keys::MIC_CONSENT,
        keys::AEC_ENABLED,
    ] {
        assert!(report.imported.contains(&key.to_string()), "missing {key}");
    }
    assert!(!report.imported.contains(&"theme".to_string()));

    let snapshot = settings_snapshot(&pool).await.unwrap();
    assert_eq!(snapshot.values[keys::SYSTEM_PROMPT], "Be terse.");
    assert_eq!(snapshot.values[keys::SELECTED_SYSTEM_PROMPT_ID], 7);
    assert_eq!(snapshot.values[keys::INTERVIEW_CONTEXT_ENABLED], false);
    assert_eq!(
        snapshot.values[keys::RESPONSE_SETTINGS]["language"],
        "spanish"
    );
    assert_eq!(snapshot.values[keys::LISTEN_MODE], "interview");
    assert_eq!(snapshot.values[keys::MIC_WITH_SYSTEM], true);
    assert_eq!(snapshot.values[keys::MIC_CONSENT], true);
    assert_eq!(snapshot.values[keys::AEC_ENABLED], false);
    assert_eq!(snapshot.values[keys::SELECTED_AI_PROVIDER], "p1");

    // Second call is a no-op, even with different data.
    let again = import_legacy_state(&pool, &legacy(&[("system_audio_listen_mode", "meeting")]))
        .await
        .unwrap();
    assert!(again.already_imported);
    assert!(again.imported.is_empty());
    let snapshot = settings_snapshot(&pool).await.unwrap();
    assert_eq!(snapshot.values[keys::LISTEN_MODE], "interview");

    cleanup(pool, path).await;
}

#[tokio::test]
async fn legacy_import_skips_corrupted_entries_without_failing() {
    let (pool, path) = test_pool().await;
    let payload = legacy(&[
        ("response_settings", "{not json"),
        ("interview_context_enabled", "maybe"),
        ("system_audio_listen_mode", "not-a-mode"),
        ("system_audio_capture_behavior", "manual"),
        ("mic_consent", "whatever"),
        ("unknown_legacy_key", "ignored"),
    ]);
    let report = import_legacy_state(&pool, &payload).await.unwrap();
    assert!(!report.already_imported);
    assert_eq!(report.imported, vec![keys::CAPTURE_BEHAVIOR.to_string()]);
    assert!(report.skipped.contains(&"response_settings".to_string()));
    assert!(report
        .skipped
        .contains(&"interview_context_enabled".to_string()));
    assert!(report
        .skipped
        .contains(&"system_audio_listen_mode".to_string()));
    assert!(report.skipped.contains(&"mic_consent".to_string()));
    assert!(!report.skipped.contains(&"unknown_legacy_key".to_string()));

    let snapshot = settings_snapshot(&pool).await.unwrap();
    assert_eq!(snapshot.values[keys::CAPTURE_BEHAVIOR], "manual");
    assert_eq!(snapshot.values[keys::LISTEN_MODE], "auto");
    assert_eq!(
        snapshot.values[keys::RESPONSE_SETTINGS],
        default_value(keys::RESPONSE_SETTINGS).unwrap()
    );
    cleanup(pool, path).await;
}

#[tokio::test]
async fn legacy_import_never_overwrites_an_existing_rust_setting() {
    let (pool, path) = test_pool().await;
    set_setting(&pool, keys::LISTEN_MODE, &serde_json::json!("coding"))
        .await
        .unwrap();
    let payload = legacy(&[
        ("system_audio_listen_mode", "general"),
        ("system_audio_capture_behavior", "manual"),
    ]);
    let report = import_legacy_state(&pool, &payload).await.unwrap();
    assert!(!report.imported.contains(&keys::LISTEN_MODE.to_string()));
    assert!(report
        .imported
        .contains(&keys::CAPTURE_BEHAVIOR.to_string()));
    let snapshot = settings_snapshot(&pool).await.unwrap();
    assert_eq!(snapshot.values[keys::LISTEN_MODE], "coding");
    assert_eq!(snapshot.values[keys::CAPTURE_BEHAVIOR], "manual");
    cleanup(pool, path).await;
}

#[tokio::test]
async fn legacy_import_version_is_stored_and_blocks_reruns() {
    let (pool, path) = test_pool().await;
    import_legacy_state(&pool, &legacy(&[("system_prompt", "one")]))
        .await
        .unwrap();
    assert_eq!(
        get_setting(&pool, keys::LEGACY_IMPORT_VERSION)
            .await
            .unwrap(),
        Some(serde_json::json!(LEGACY_IMPORT_VERSION))
    );
    let report = import_legacy_state(&pool, &legacy(&[("system_prompt", "two")]))
        .await
        .unwrap();
    assert!(report.already_imported);
    assert_eq!(
        get_setting(&pool, keys::SYSTEM_PROMPT).await.unwrap(),
        Some(serde_json::json!("one"))
    );
    cleanup(pool, path).await;
}
