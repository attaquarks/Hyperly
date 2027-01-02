// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
mod overlay_backdrop;
mod capture;
mod command_auth;
mod db;
mod external_url;
mod mic_permission;
mod ocr_commands;
mod shortcuts;
mod startup;
mod window;
use std::sync::atomic::AtomicU64;
use std::sync::{Arc, Mutex};
#[cfg(target_os = "macos")]
use tauri::{AppHandle, WebviewWindow};
use tauri::{Emitter, Manager};
#[cfg(target_os = "macos")]
#[allow(deprecated)]
use tauri_nspanel::{cocoa::appkit::NSWindowCollectionBehavior, panel_delegate, WebviewWindowExt};
// PostHog analytics removed for the personal build.
use tokio::task::JoinHandle;
mod ai_commands;
mod byok;
mod custom_stt;
mod http_guard;
mod speaker;
mod stt_commands;
mod stt_stream;
#[cfg(test)]
mod test_support;
mod win_activation;
use capture::CaptureState;
use speaker::{ReferenceTap, VadConfig};

/// Streaming channels the frontend may address.
const STT_STREAM_CHANNELS: [&str; 2] = ["system", "microphone"];
/// Upper bound on one decoded PCM chunk accepted by `feed_stt_streaming_audio`
/// (1 MiB of PCM16 mono is ~32 s of 16 kHz audio; the UI sends ~100 ms chunks).
const MAX_STREAM_AUDIO_CHUNK_BYTES: usize = 1024 * 1024;

fn validate_stt_channel(channel: &str) -> Result<(), String> {
    if STT_STREAM_CHANNELS.contains(&channel) {
        Ok(())
    } else {
        Err(format!(
            "Invalid streaming channel '{}'; expected 'system' or 'microphone'",
            channel
        ))
    }
}

/// Decode a base64 PCM16 chunk into f32 samples, enforcing the chunk size cap
/// and the even-byte-length requirement.
fn decode_stream_pcm(audio_b64: &str) -> Result<Vec<f32>, String> {
    use base64::Engine;
    let max_encoded = MAX_STREAM_AUDIO_CHUNK_BYTES / 3 * 4 + 8;
    if audio_b64.len() > max_encoded {
        return Err(format!(
            "PCM chunk is too large (limit {} bytes decoded)",
            MAX_STREAM_AUDIO_CHUNK_BYTES
        ));
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(audio_b64.as_bytes())
        .map_err(|e| format!("Bad PCM chunk: {}", e))?;
    if bytes.len() > MAX_STREAM_AUDIO_CHUNK_BYTES {
        return Err(format!(
            "PCM chunk is too large (limit {} bytes)",
            MAX_STREAM_AUDIO_CHUNK_BYTES
        ));
    }
    if bytes.len() % 2 != 0 {
        return Err("PCM chunk has an odd byte length".to_string());
    }
    let samples: Vec<f32> = bytes
        .chunks_exact(2)
        .map(|pair| i16::from_le_bytes([pair[0], pair[1]]) as f32 / 32768.0)
        .collect();
    Ok(samples)
}

#[derive(Default)]
pub struct AudioState {
    stream_task: Arc<Mutex<Option<JoinHandle<()>>>>,
    vad_config: Arc<Mutex<VadConfig>>,
    is_capturing: Arc<Mutex<bool>>,
    reference_tap: Arc<Mutex<Option<ReferenceTap>>>,
    capture_sample_rate: Arc<Mutex<Option<u32>>>,
    /// Cooperative stop for the capture task: set by
    /// `stop_system_audio_capture` so the VAD loop can flush the in-flight
    /// utterance (emit it as a final) instead of being aborted mid-speech,
    /// which is what truncated the transcript the LLM received. Aborting
    /// remains the backstop for a stalled stream.
    stop_requested: Arc<std::sync::atomic::AtomicBool>,
    /// Serializes start/stop so a stop that is waiting for the old task can
    /// never let a new start slip in and then clear the new task's state.
    capture_lifecycle: Arc<tokio::sync::Mutex<()>>,
    /// Monotonic id for the active capture task; a stale task's cleanup only
    /// clears backend state when its generation still owns the capture.
    capture_generation: Arc<AtomicU64>,
    /// The live streaming-STT sessions (Tier 2), keyed by CHANNEL
    /// ("system" | "microphone"). Each channel owns an independent
    /// WebSocket/task/forwarder: starting, stopping or failing one must never
    /// touch the other. The system channel is fed inside the Rust capture
    /// loop; the microphone channel is fed by the frontend feeder with
    /// post-AEC 16 kHz PCM.
    stt_streaming: Arc<Mutex<std::collections::HashMap<String, SttStreamingSession>>>,
}

/// The app-side handle for one streaming-STT session: the Tauri-free engine
/// (streaming-stt crate) plus the task that forwards its transcript events
/// onto the window event bus.
struct SttStreamingSession {
    engine: stt_stream::SttStreamSession,
    forwarder: tauri::async_runtime::JoinHandle<()>,
}

#[tauri::command]
fn get_app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

/// Tear down the live Rust-owned STT streaming sessions (system + microphone)
/// and notify the frontend. Used by `provider_delete` (R9).
pub(crate) fn teardown_stt_streaming_sessions(app: &tauri::AppHandle) {
    let state = app.state::<AudioState>();
    let streaming = std::sync::Arc::clone(&state.stt_streaming);
    let Ok(mut sessions) = streaming.lock() else {
        return;
    };
    for channel in ["system", "microphone"] {
        if let Some(session) = sessions.remove(channel) {
            session.engine.task.abort();
            session.forwarder.abort();
            let _ = app.emit(
                "stt-stream-status",
                serde_json::json!({ "active": false, "channel": channel }),
            );
        }
    }
}

/// Turn ONE channel's streaming-STT session on/off. The frontend calls this
/// per channel at session start with the selected provider's config when
/// streaming was detected for it, and with `None` at stop. Channels are
/// INDEPENDENT: tearing down "system" never touches "microphone".
#[tauri::command]
async fn configure_stt_streaming(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    config: Option<stt_stream::SttStreamConfig>,
    channel: String,
    provider_id: Option<String>,
    variables: Option<std::collections::BTreeMap<String, String>>,
    draft: Option<hyperly_core::stt::SttStreamDraft>,
) -> Result<(), String> {
    crate::command_auth::require_command_window(&window, "configure_stt_streaming")
        .map_err(|error| error.message)?;
    validate_stt_channel(&channel)?;
    // STT02: the WebView passes the provider id and channel only. The session
    // config (profile/draft + origin-bound keychain secret) is resolved in Rust
    // from the saved provider row; a WebView-built config blob is rejected.
    if config.is_some() {
        return Err(
            "configure_stt_streaming accepts providerId and channel only; a WebView-built config is not allowed"
                .to_string(),
        );
    }
    let provider_id = provider_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty());
    let variables = variables.unwrap_or_default();
    let config = match (provider_id, draft.as_ref()) {
        (Some(provider_id), _) => Some(
            stt_commands::resolve_stream_config_for_command(
                &app,
                provider_id,
                &variables,
                draft.as_ref(),
            )
            .await
            .map_err(|error| error.message)?,
        ),
        (None, Some(_)) => Some(
            stt_commands::build_stream_config_for_command(
                None,
                &variables,
                None,
                draft.as_ref(),
            )
            .map_err(|error| error.message)?,
        ),
        (None, None) => None,
    };
    let state = app.state::<AudioState>();
    let mut sessions = state.stt_streaming.lock().map_err(|e| e.to_string())?;
    // Tear down THIS channel's previous session only.
    if let Some(old) = sessions.remove(&channel) {
        old.engine.task.abort();
        old.forwarder.abort();
        let _ = app.emit(
            "stt-stream-status",
            serde_json::json!({ "active": false, "channel": channel }),
        );
    }
    match config {
        Some(config) => {
            let (engine_session, mut event_rx) = stt_stream::spawn_session(config)
                .map_err(|e| format!("Streaming session failed to start: {}", e))?;
            // Forward the engine's transcript events onto the window events,
            // tagged with the channel so the two sessions can never be
            // mistaken for each other.
            let app_for_events = app.clone();
            let channel_for_events = channel.clone();
            let forwarder = tauri::async_runtime::spawn(async move {
                while let Some(event) = event_rx.recv().await {
                    // The engine reports lifecycle failures as __status__ text.
                    if event.text.starts_with("__status__:") {
                        let _ = app_for_events.emit(
                            "stt-stream-status",
                            serde_json::json!({
                                "active": false,
                                "channel": channel_for_events,
                                "reason": event
                                    .text
                                    .trim_start_matches("__status__:")
                            }),
                        );
                    } else {
                        let mut payload = serde_json::json!({
                            "text": event.text,
                            "is_final": event.is_final,
                            "channel": channel_for_events
                        });
                        if let Some(languages) = &event.languages {
                            payload["languages"] = serde_json::json!(languages);
                        }
                        if let Some(words) = &event.words {
                            payload["words"] = serde_json::json!(words);
                        }
                        let _ = app_for_events.emit(
                            if event.is_final {
                                "stt-stream-final"
                            } else {
                                "stt-stream-partial"
                            },
                            payload,
                        );
                    }
                }
            });
            let _ = app.emit(
                "stt-stream-status",
                serde_json::json!({ "active": true, "channel": channel }),
            );
            sessions.insert(
                channel,
                SttStreamingSession {
                    engine: engine_session,
                    forwarder,
                },
            );
        }
        None => {
            let _ = app.emit(
                "stt-stream-status",
                serde_json::json!({ "active": false, "channel": channel }),
            );
        }
    }
    Ok(())
}

/// Push one PCM chunk into a channel's streaming session. The frontend
/// microphone feeder sends post-AEC 16 kHz mono samples as base64 of
/// little-endian i16 bytes (~100 ms per chunk). The system channel is fed
/// inside the Rust capture loop and never comes through here.
#[tauri::command]
fn feed_stt_streaming_audio(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    channel: String,
    audio_b64: String,
) -> Result<(), String> {
    crate::command_auth::require_command_window(&window, "feed_stt_streaming_audio")
        .map_err(|e| e.message)?;
    validate_stt_channel(&channel)?;
    let samples = decode_stream_pcm(&audio_b64)?;
    let state = app.state::<AudioState>();
    let sessions = state.stt_streaming.lock().map_err(|e| e.to_string())?;
    let Some(session) = sessions.get(&channel) else {
        return Err(format!("No streaming session on channel {}", channel));
    };
    session
        .engine
        .audio_tx
        .send(samples)
        .map_err(|_| "Streaming session closed".to_string())?;
    Ok(())
}

/// Signal the end of the current utterance for a channel's streaming session.
/// OpenAI (manual commits), AssemblyAI (`ForceEndpoint`) and Gemini
/// (`audioStreamEnd`) finalize the utterance on this; Deepgram and ElevenLabs
/// drive their own boundaries and ignore it. Fire-and-forget from the
/// frontend VAD boundaries.
#[tauri::command]
fn commit_stt_streaming(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    channel: String,
) -> Result<(), String> {
    crate::command_auth::require_command_window(&window, "commit_stt_streaming")
        .map_err(|e| e.message)?;
    validate_stt_channel(&channel)?;
    let state = app.state::<AudioState>();
    let sessions = state.stt_streaming.lock().map_err(|e| e.to_string())?;
    if let Some(session) = sessions.get(&channel) {
        let _ = session.engine.commit_tx.send(());
    }
    Ok(())
}

/// Streaming capability detection: a REAL WebSocket handshake against the
/// provider, surfaced as the dashboard's green/red light.
#[tauri::command]
async fn byok_test_streaming(
    window: tauri::WebviewWindow,
    base_url: String,
    api_key: String,
    model: String,
    protocol: Option<String>,
    language: Option<String>,
    language_hints: Option<Vec<String>>,
    multilingual_mode: Option<bool>,
    prompt: Option<String>,
    keywords: Option<Vec<String>>,
) -> Result<stt_stream::StreamingSupport, String> {
    crate::command_auth::require_command_window(&window, "byok_test_streaming")
        .map_err(|e| e.message)?;
    let config = stt_stream::SttStreamConfig {
        base_url,
        api_key,
        model,
        protocol,
        language,
        language_hints: language_hints.unwrap_or_default(),
        multilingual_mode: multilingual_mode.unwrap_or(false),
        prompt,
        keywords: keywords.unwrap_or_default(),
        custom: None,
    };
    Ok(stt_stream::detect_streaming_support(&config).await)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Migrate the legacy pluely database into the Hyperly app-data dir BEFORE
    // the SQL plugin preload opens (and, on Windows, locks) the database file.
    db::migrate_legacy_database();

    // PostHog analytics removed for the personal build.
    // `mut` is only exercised on macOS, where the NSPanel and permissions
    // plugins are registered after this shared chain.
    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default()
        .plugin(
            tauri_plugin_sql::Builder::default()
                .add_migrations("sqlite:hyperly.db", db::migrations())
                .build(),
        )
        .manage(AudioState::default())
        .manage(ai_commands::ChatCancels::default())
        .manage(CaptureState::default())
        .manage(stt_commands::SttCancelState::default())
        .manage(shortcuts::WindowVisibility {
            is_hidden: Mutex::new(false),
        })
        .manage(shortcuts::RegisteredShortcuts::default())
        .manage(shortcuts::MoveWindowState::default())
        .plugin(
            // Keep the opener plugin state for the Rust `open_external_url`
            // command, but do not inject its JS anchor-click shim: external
            // links go through the Rust allowlist command instead.
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        // tauri_plugin_updater removed for the personal build.
        .plugin(tauri_plugin_shell::init()) // Shell plugin
        .plugin(tauri_plugin_clipboard_manager::init()) // provider_copy_secret
        // Global shortcut plugin MUST be registered on the builder, BEFORE
        // .setup(): the dashboard webview invokes `update_shortcuts` as soon as
        // it loads, and any earlier global_shortcut() access panics with
        // "state() called before manage()" if the plugin isn't managed yet.
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, shortcut, event| {
                    use tauri_plugin_global_shortcut::{Shortcut, ShortcutState};

                    let action_id = {
                        let state = app.state::<shortcuts::RegisteredShortcuts>();
                        let registered = match state.shortcuts.lock() {
                            Ok(guard) => guard,
                            Err(poisoned) => {
                                eprintln!("Mutex poisoned in handler, recovering...");
                                poisoned.into_inner()
                            }
                        };

                        registered.iter().find_map(|(action_id, shortcut_str)| {
                            if let Ok(s) = shortcut_str.parse::<Shortcut>() {
                                if &s == shortcut {
                                    return Some(action_id.clone());
                                }
                            }
                            None
                        })
                    };

                    if let Some(action_id) = action_id {
                        match event.state() {
                            ShortcutState::Pressed => {
                                if let Some(direction) = action_id.strip_prefix("move_window_") {
                                    shortcuts::start_move_window(app, direction);
                                } else {
                                    eprintln!("Shortcut triggered: {}", action_id);
                                    shortcuts::handle_shortcut_action(app, &action_id);
                                }
                            }
                            ShortcutState::Released => {
                                if let Some(direction) = action_id.strip_prefix("move_window_") {
                                    shortcuts::stop_move_window(app, direction);
                                }
                            }
                        }
                    }
                })
                .build(),
        );
    // Test-only WDIO bridge, compiled in exclusively via the `wdio` cargo
    // feature (desktop E2E builds). See Cargo.toml [features].
    #[cfg(feature = "wdio")]
    let builder = builder
        .plugin(tauri_plugin_wdio_webdriver::init())
        .plugin(tauri_plugin_wdio::init());
    // `mut` is exercised on macOS below (NSPanel + permissions plugins).
    #[allow(unused_mut)]
    let mut builder = builder
        .invoke_handler(tauri::generate_handler![
            get_app_version,
            configure_stt_streaming,
            feed_stt_streaming_audio,
            commit_stt_streaming,
            byok_test_streaming,
            custom_stt::custom_stt_batch,
            custom_stt::custom_stt_batch_test,
            custom_stt::custom_stt_stream_test,
            custom_stt::stt_test_sample_base64,
            custom_stt::transliterate_hinglish,
            stt_commands::stt_transcribe_batch,
            stt_commands::stt_cancel_batch,
            stt_commands::stt_test_batch_draft,
            stt_commands::stt_test_batch_saved,
            stt_commands::stt_test_stream_draft,
            stt_commands::stt_test_stream_saved,
            stt_commands::stt_import_legacy,
            stt_commands::stt_clear_legacy_import_marker,
            stt_commands::stt_provider_save,
            window::set_window_size,
            window::open_dashboard,
            window::open_history_wing,
            window::close_history_wing,
            window::open_library_wing,
            window::close_library_wing,
            window::move_window,
            window::log_frontend,
            external_url::open_external_url,
            capture::capture_to_base64,
            ocr_commands::ocr_scan_screen,
            ocr_commands::ocr_scan_image,
            capture::start_screen_capture,
            capture::capture_selected_area,
            capture::close_overlay_window,
            overlay_backdrop::get_overlay_backdrop_capabilities,
            overlay_backdrop::set_overlay_backdrop,
            shortcuts::check_shortcuts_registered,
            shortcuts::get_registered_shortcuts,
            shortcuts::update_shortcuts,
            shortcuts::validate_shortcut_key,
            shortcuts::set_app_icon_visibility,
            shortcuts::set_always_on_top,
            shortcuts::exit_app,
            shortcuts::toggle_main_window,
            win_activation::overlay_surface_state,
            byok::byok_test_connection,
            speaker::start_system_audio_capture,
            speaker::stop_system_audio_capture,
            speaker::start_aec_reference,
            speaker::stop_aec_reference,
            speaker::check_system_audio_access,
            speaker::request_system_audio_access,
            speaker::update_vad_config,
            speaker::get_capture_status,
            speaker::get_output_devices,
            mic_permission::set_mic_consent,
            db::commands::system_prompts_list,
            db::commands::system_prompts_get,
            db::commands::system_prompts_create,
            db::commands::system_prompts_update,
            db::commands::system_prompts_delete,
            db::commands::conversations_list,
            db::commands::conversations_get,
            db::commands::conversations_create,
            db::commands::conversations_update,
            db::commands::conversations_save,
            db::commands::conversations_delete,
            db::commands::conversations_delete_all,
            db::commands::conversations_import_legacy,
            db::commands::transcript_add_event,
            db::commands::transcript_list_events,
            db::commands::transcript_list_recent_orphans,
            db::commands::transcript_add_dead_letter,
            db::commands::transcript_list_dead_letters,
            db::commands::transcript_prune_orphans,
            db::commands::transcript_count_events,
            db::commands::settings_get_all,
            db::commands::settings_set,
            db::commands::settings_reset,
            db::commands::settings_clear_dead_letter_audio,
            db::commands::state_import_legacy,
            db::commands::sync_mic_consent,
            db::commands::open_conversation_in_overlay,
            db::commands::provider_list,
            db::commands::provider_get,
            db::commands::provider_save,
            db::commands::provider_delete,
            db::commands::provider_copy_secret,
            db::commands::provider_import_legacy,
            ai_commands::chat_start,
            ai_commands::chat_cancel,
            ai_commands::models_list,
            ai_commands::models_list_draft,
            ai_commands::provider_test_draft,
            ai_commands::provider_test_saved,
            ai_commands::provider_test_vision_draft,
            ai_commands::provider_test_vision_saved,
        ])
        .setup(|app| {
            // Remove registrations left by releases that supported autostart.
            startup::remove_legacy_autostart();
            // Setup main window positioning
            window::setup_main_window(app).expect("Failed to setup main window");
            // Keep the history wing glued to the overlay while it is dragged.
            window::setup_history_wing_sync(app.handle());
            // The library wing (left-side twin) glues the same way.
            window::setup_library_wing_sync(app.handle());
            // Convert the overlay window into a floating NSPanel (macOS only).
            #[cfg(target_os = "macos")]
            init(app.app_handle());
            let app_handle = app.handle();
            if app_handle.get_webview_window("dashboard").is_none() {
                if let Err(e) = window::create_dashboard_window(&app_handle) {
                    eprintln!("Failed to pre-create dashboard window on startup: {}", e);
                }
            }

            // Global shortcut plugin is registered on the builder above (must
            // precede window creation). Only the initial registrations run here.
            if let Err(e) = shortcuts::setup_global_shortcuts(app.handle()) {
                eprintln!("Failed to setup global shortcuts: {}", e);
            }
            // SEC02: best-effort retention of expired orphan transcript data +
            // dead-letter audio cap. Non-blocking and safe if the pool is absent.
            db::commands::spawn_startup_retention(app.handle().clone());
            Ok(())
        });

    // macOS-only plugins: NSPanel turns the overlay into a floating,
    // non-activating panel; the permissions plugin brokers mic/screen access.
    #[cfg(target_os = "macos")]
    {
        builder = builder
            .plugin(tauri_nspanel::init())
            .plugin(tauri_plugin_macos_permissions::init());
    }

    builder
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

/// Convert the main window into an NSPanel that floats above full-screen apps
/// and joins all Spaces without activating the app (macOS only).
#[cfg(target_os = "macos")]
#[allow(deprecated, unexpected_cfgs)]
fn init(app_handle: &AppHandle) {
    let window: WebviewWindow = app_handle.get_webview_window("main").unwrap();

    let panel = window.to_panel().unwrap();

    let delegate = panel_delegate!(MyPanelDelegate {
        window_did_become_key,
        window_did_resign_key
    });

    let handle = app_handle.to_owned();

    delegate.set_listener(Box::new(move |delegate_name: String| {
        match delegate_name.as_str() {
            "window_did_become_key" => {
                let app_name = handle.package_info().name.to_owned();

                println!("[info]: {:?} panel becomes key window!", app_name);
            }
            "window_did_resign_key" => {
                println!("[info]: panel resigned from key window!");
            }
            _ => (),
        }
    }));

    // Set the window to float level
    #[allow(non_upper_case_globals)]
    const NSFloatWindowLevel: i32 = 4;
    panel.set_level(NSFloatWindowLevel);

    #[allow(non_upper_case_globals)]
    const NSWindowStyleMaskNonActivatingPanel: i32 = 1 << 7;
    panel.set_style_mask(NSWindowStyleMaskNonActivatingPanel);

    #[allow(deprecated)]
    panel.set_collection_behaviour(
        NSWindowCollectionBehavior::NSWindowCollectionBehaviorFullScreenAuxiliary
            | NSWindowCollectionBehavior::NSWindowCollectionBehaviorCanJoinAllSpaces,
    );

    panel.set_delegate(delegate);
}

#[cfg(test)]
mod stt_stream_command_tests {
    use super::*;

    #[test]
    fn channel_validation_accepts_only_system_and_microphone() {
        assert!(validate_stt_channel("system").is_ok());
        assert!(validate_stt_channel("microphone").is_ok());
        for bad in [
            "",
            "System",
            "mic",
            "system ",
            "microphone
",
            "other",
        ] {
            assert!(validate_stt_channel(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn decode_stream_pcm_round_trips_samples() {
        use base64::Engine;
        let raw: Vec<i16> = vec![0, 16384, -16384, 32767, -32768];
        let mut bytes = Vec::new();
        for sample in &raw {
            bytes.extend_from_slice(&sample.to_le_bytes());
        }
        let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
        let samples = decode_stream_pcm(&encoded).unwrap();
        assert_eq!(samples.len(), raw.len());
        assert!((samples[0] - 0.0).abs() < 1e-6);
        assert!((samples[1] - 0.5).abs() < 1e-4);
        assert!((samples[2] + 0.5).abs() < 1e-4);
    }

    #[test]
    fn decode_stream_pcm_rejects_odd_length_and_oversized_chunks() {
        use base64::Engine;
        let odd = base64::engine::general_purpose::STANDARD.encode([1u8, 2, 3]);
        assert!(decode_stream_pcm(&odd)
            .unwrap_err()
            .contains("odd byte length"));

        let huge = "A".repeat(MAX_STREAM_AUDIO_CHUNK_BYTES / 3 * 4 + 9);
        assert!(decode_stream_pcm(&huge).unwrap_err().contains("too large"));

        let just_over = vec![0u8; MAX_STREAM_AUDIO_CHUNK_BYTES + 3];
        let encoded = base64::engine::general_purpose::STANDARD.encode(&just_over);
        assert!(decode_stream_pcm(&encoded)
            .unwrap_err()
            .contains("too large"));
    }
}
