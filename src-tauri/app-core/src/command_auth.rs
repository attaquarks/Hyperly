//! Sender-window authorization policy for Tauri commands (SEC01 / R6).
//!
//! Policy classes:
//!   * `APP_WINDOW_LABELS` (`main` overlay + `dashboard`): every protected
//!     command group â€” DB, settings, providers, AI/STT, streaming session,
//!     network/consent, window/UI, shortcuts, audio capture and the OS opener.
//!   * `history-wing`: read-only conversation list (`conversations_list`), its
//!     own lifecycle command (`close_history_wing`), and the two native
//!     overlay-backdrop commands (`set_overlay_backdrop`,
//!     `get_overlay_backdrop_capabilities`).
//!   * `library-wing`: its own lifecycle command (`close_library_wing`) and the
//!     same two overlay-backdrop commands; `dashboard` may call only
//!     `get_overlay_backdrop_capabilities` for its settings toggle.
//!   * `capture-overlay-*`: capture selection/closing lifecycle
//!     (`capture_selected_area`, `close_overlay_window`) only, via the
//!     `CAPTURE_OVERLAY_PREFIX` label prefix.
//!   * `PUBLIC_COMMANDS`: explicit allowlist of pure/utility/logging commands
//!     that touch no secrets, DB, files or network; any window may call them.
//!
//! Everything else is denied. Matching is exact and case-sensitive: unknown
//! windows and unknown command names are denied. `scripts/command-authz-drift-
//! check.ts` fails CI when a registered `generate_handler![]` command has no
//! policy entry + `require_command_window` call and is not on the public list.

/// Full app windows (overlay + dashboard) allowed to invoke every protected
/// command group.
pub const APP_WINDOW_LABELS: [&str; 2] = ["main", "dashboard"];

/// The Listen history wing: conversation list only.
pub const HISTORY_WING_LABEL: &str = "history-wing";

const CONVERSATIONS_LIST_WINDOWS: [&str; 3] = ["main", "dashboard", HISTORY_WING_LABEL];

/// System-prompt CRUD commands (`db/commands.rs`).
pub const SYSTEM_PROMPT_COMMANDS: [&str; 5] = [
    "system_prompts_list",
    "system_prompts_get",
    "system_prompts_create",
    "system_prompts_update",
    "system_prompts_delete",
];

/// Conversation CRUD + legacy import commands (`db/commands.rs`).
pub const CONVERSATION_COMMANDS: [&str; 8] = [
    "conversations_list",
    "conversations_get",
    "conversations_create",
    "conversations_update",
    "conversations_save",
    "conversations_delete",
    "conversations_delete_all",
    "conversations_import_legacy",
];

/// Transcript + dead-letter audio commands (`db/commands.rs`).
pub const TRANSCRIPT_COMMANDS: [&str; 7] = [
    "transcript_add_event",
    "transcript_list_events",
    "transcript_list_recent_orphans",
    "transcript_add_dead_letter",
    "transcript_list_dead_letters",
    "transcript_prune_orphans",
    "transcript_count_events",
];

/// Settings store + legacy import commands (`db/commands.rs`).
pub const SETTINGS_COMMANDS: [&str; 7] = [
    "settings_get_all",
    "settings_set",
    "settings_reset",
    "settings_clear_dead_letter_audio",
    "state_import_legacy",
    "sync_mic_consent",
    "open_conversation_in_overlay",
];

/// Provider + secret commands (`db/commands.rs`).
pub const PROVIDER_COMMANDS: [&str; 6] = [
    "provider_list",
    "provider_get",
    "provider_save",
    "provider_delete",
    "provider_copy_secret",
    "provider_import_legacy",
];

/// AI gateway commands (`ai_commands.rs`).
pub const AI_COMMANDS: [&str; 8] = [
    "chat_start",
    "chat_cancel",
    "models_list",
    "models_list_draft",
    "provider_test_draft",
    "provider_test_saved",
    "provider_test_vision_draft",
    "provider_test_vision_saved",
];

/// STT batch/streaming/import/save commands (`stt_commands.rs`).
pub const STT_COMMANDS: [&str; 9] = [
    "stt_transcribe_batch",
    "stt_cancel_batch",
    "stt_test_batch_draft",
    "stt_test_batch_saved",
    "stt_test_stream_draft",
    "stt_test_stream_saved",
    "stt_import_legacy",
    "stt_provider_save",
    "stt_clear_legacy_import_marker",
];

/// Shared streaming session command (`lib.rs::configure_stt_streaming`).
pub const STREAM_SESSION_COMMANDS: [&str; 3] = [
    "configure_stt_streaming",
    "feed_stt_streaming_audio",
    "commit_stt_streaming",
];

/// Remaining network/consent commands: main and dashboard only.
pub const NET_COMMANDS: [&str; 6] = [
    "byok_test_connection",
    "byok_test_streaming",
    "custom_stt_batch",
    "custom_stt_batch_test",
    "custom_stt_stream_test",
    "set_mic_consent",
];

/// Window, shortcut and audio control commands: main and dashboard only.
pub const UI_COMMANDS: [&str; 24] = [
    "set_window_size",
    "open_dashboard",
    "open_history_wing",
    "open_library_wing",
    "move_window",
    "capture_to_base64",
    "start_screen_capture",
    "check_shortcuts_registered",
    "get_registered_shortcuts",
    "update_shortcuts",
    "validate_shortcut_key",
    "set_app_icon_visibility",
    "set_always_on_top",
    "exit_app",
    "toggle_main_window",
    "start_system_audio_capture",
    "stop_system_audio_capture",
    "start_aec_reference",
    "stop_aec_reference",
    "check_system_audio_access",
    "request_system_audio_access",
    "update_vad_config",
    "get_capture_status",
    "get_output_devices",
];

/// The library wing label.
pub const LIBRARY_WING_LABEL: &str = "library-wing";
const HISTORY_WING_COMMANDS: [&str; 1] = ["close_history_wing"];
const LIBRARY_WING_COMMANDS: [&str; 1] = ["close_library_wing"];
const HISTORY_WING_WINDOWS: [&str; 3] = ["main", "dashboard", "history-wing"];
const LIBRARY_WING_WINDOWS: [&str; 3] = ["main", "dashboard", "library-wing"];

/// Capture overlay window label prefix.
pub const CAPTURE_OVERLAY_PREFIX: &str = "capture-overlay-";
/// Capture lifecycle commands: main/dashboard and any capture-overlay window.
pub const CAPTURE_OVERLAY_COMMANDS: [&str; 2] = ["capture_selected_area", "close_overlay_window"];

/// Native overlay backdrop commands. Blur on/off is applied by the three glass
/// windows; the dashboard may query capabilities to label its settings toggle.
pub const OVERLAY_BACKDROP_COMMANDS: [&str; 2] = [
    "set_overlay_backdrop",
    "get_overlay_backdrop_capabilities",
];
const OVERLAY_GLASS_WINDOWS: [&str; 3] = ["main", "history-wing", "library-wing"];
const OVERLAY_BACKDROP_CAPABILITY_WINDOWS: [&str; 4] = [
    "main",
    "dashboard",
    "history-wing",
    "library-wing",
];

/// Commands explicitly exempt from sender-window policy (pure/utility/logging
/// only â€” they touch no secrets, DB, files or network).
pub const PUBLIC_COMMANDS: [&str; 5] = [
    "get_app_version",
    "log_frontend",
    "stt_test_sample_base64",
    "transliterate_hinglish",
    "overlay_surface_state",
];

/// Whether a command is on the explicit public allowlist.
pub fn is_public_command(command: &str) -> bool {
    PUBLIC_COMMANDS.contains(&command)
}

/// Rust-owned external-link opener command.
pub const OPEN_EXTERNAL_URL_COMMAND: &str = "open_external_url";

/// Screen-OCR command (OCR01) â€” only the full app windows may invoke it.
pub const OCR_COMMANDS: [&str; 1] = ["ocr_scan_screen"];

/// Region-OCR command (OCR02) - OCR on a captured selection; same full-app
/// windows policy as the screen OCR command.
pub const OCR_IMAGE_COMMANDS: [&str; 1] = ["ocr_scan_image"];

/// Window labels allowed to invoke `command`, or `None` when `command` is not
/// covered by this policy (callers must treat `None` as denied).
pub fn allowed_windows_for_command(command: &str) -> Option<&'static [&'static str]> {
    if command == "conversations_list" {
        return Some(&CONVERSATIONS_LIST_WINDOWS);
    }
    if HISTORY_WING_COMMANDS.contains(&command) {
        return Some(&HISTORY_WING_WINDOWS);
    }
    if LIBRARY_WING_COMMANDS.contains(&command) {
        return Some(&LIBRARY_WING_WINDOWS);
    }
    if command == "set_overlay_backdrop" {
        return Some(&OVERLAY_GLASS_WINDOWS);
    }
    if command == "get_overlay_backdrop_capabilities" {
        return Some(&OVERLAY_BACKDROP_CAPABILITY_WINDOWS);
    }
    if SYSTEM_PROMPT_COMMANDS.contains(&command)
        || CONVERSATION_COMMANDS.contains(&command)
        || TRANSCRIPT_COMMANDS.contains(&command)
        || SETTINGS_COMMANDS.contains(&command)
        || PROVIDER_COMMANDS.contains(&command)
        || OCR_COMMANDS.contains(&command)
        || OCR_IMAGE_COMMANDS.contains(&command)
        || AI_COMMANDS.contains(&command)
        || STT_COMMANDS.contains(&command)
        || STREAM_SESSION_COMMANDS.contains(&command)
        || NET_COMMANDS.contains(&command)
        || UI_COMMANDS.contains(&command)
        || CAPTURE_OVERLAY_COMMANDS.contains(&command)
        || command == OPEN_EXTERNAL_URL_COMMAND
    {
        return Some(&APP_WINDOW_LABELS);
    }
    None
}

/// Whether `window_label` may invoke `command`.
pub fn is_command_allowed_for_window(window_label: &str, command: &str) -> bool {
    if is_public_command(command) {
        return true;
    }
    if CAPTURE_OVERLAY_COMMANDS.contains(&command)
        && window_label.starts_with(CAPTURE_OVERLAY_PREFIX)
    {
        return true;
    }
    match allowed_windows_for_command(command) {
        Some(windows) => windows.contains(&window_label),
        None => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn all_protected_commands() -> Vec<&'static str> {
        SYSTEM_PROMPT_COMMANDS
            .iter()
            .chain(CONVERSATION_COMMANDS.iter())
            .chain(TRANSCRIPT_COMMANDS.iter())
            .chain(SETTINGS_COMMANDS.iter())
            .chain(PROVIDER_COMMANDS.iter())
            .chain(OCR_COMMANDS.iter())
            .chain(OCR_IMAGE_COMMANDS.iter())
            .chain(AI_COMMANDS.iter())
            .chain(STT_COMMANDS.iter())
            .chain(STREAM_SESSION_COMMANDS.iter())
            .chain(NET_COMMANDS.iter())
            .chain(UI_COMMANDS.iter())
            .chain(CAPTURE_OVERLAY_COMMANDS.iter())
            .chain(OVERLAY_BACKDROP_COMMANDS.iter())
            .copied()
            .chain(std::iter::once(OPEN_EXTERNAL_URL_COMMAND))
            .collect()
    }

    #[test]
    fn main_and_dashboard_may_invoke_every_protected_command() {
        for command in all_protected_commands() {
            for label in APP_WINDOW_LABELS {
                if label == "dashboard" && command == "set_overlay_backdrop" {
                    assert!(
                        !is_command_allowed_for_window(label, command),
                        "expected dashboard -> {command} denied"
                    );
                    continue;
                }
                assert!(
                    is_command_allowed_for_window(label, command),
                    "expected {label} -> {command} allowed"
                );
            }
        }
    }

    #[test]
    fn overlay_backdrop_commands_allow_main_and_both_wings_only() {
        for command in OVERLAY_BACKDROP_COMMANDS {
            for label in ["main", "history-wing", "library-wing"] {
                assert!(is_command_allowed_for_window(label, command));
            }
            for label in ["capture-overlay-0", "unknown-window", ""] {
                assert!(!is_command_allowed_for_window(label, command));
            }
        }
        assert_eq!(
            allowed_windows_for_command("set_overlay_backdrop"),
            Some(&["main", "history-wing", "library-wing"][..])
        );
        assert!(!is_command_allowed_for_window(
            "dashboard",
            "set_overlay_backdrop"
        ));
        assert!(is_command_allowed_for_window(
            "dashboard",
            "get_overlay_backdrop_capabilities"
        ));
    }

    #[test]
    fn history_wing_may_only_list_conversations() {
        assert!(is_command_allowed_for_window(
            HISTORY_WING_LABEL,
            "conversations_list"
        ));
        for command in all_protected_commands() {
            if command == "conversations_list" || OVERLAY_BACKDROP_COMMANDS.contains(&command) {
                continue;
            }
            assert!(
                !is_command_allowed_for_window(HISTORY_WING_LABEL, command),
                "expected history-wing -> {command} denied"
            );
        }
    }

    #[test]
    fn wing_and_overlay_and_unknown_windows_are_denied() {
        for label in [
            "library-wing",
            "capture-overlay-0",
            "capture-overlay-1",
            "",
            "unknown-window",
            "settings",
        ] {
            for command in all_protected_commands() {
                let own_overlay = label.starts_with(CAPTURE_OVERLAY_PREFIX)
                    && CAPTURE_OVERLAY_COMMANDS.contains(&command);
                let own_backdrop =
                    label == LIBRARY_WING_LABEL && OVERLAY_BACKDROP_COMMANDS.contains(&command);
                if own_overlay || own_backdrop {
                    assert!(
                        is_command_allowed_for_window(label, command),
                        "expected {label} -> {command} allowed"
                    );
                    continue;
                }
                assert!(
                    !is_command_allowed_for_window(label, command),
                    "expected {label} -> {command} denied"
                );
            }
        }
    }

    #[test]
    fn unknown_commands_are_denied() {
        for command in ["", "unknown", "settings_get_all_v2", "Settings_Get_All"] {
            assert!(
                allowed_windows_for_command(command).is_none(),
                "expected {command:?} to be outside the policy"
            );
            for label in APP_WINDOW_LABELS {
                assert!(
                    !is_command_allowed_for_window(label, command),
                    "expected {label} -> {command} denied"
                );
            }
        }
    }

    #[test]
    fn window_labels_are_case_sensitive() {
        for label in ["Main", "MAIN", "Dashboard", "DASHBOARD", "History-Wing"] {
            assert!(
                !is_command_allowed_for_window(label, "settings_get_all"),
                "expected {label} denied"
            );
            assert!(
                !is_command_allowed_for_window(label, "conversations_list"),
                "expected {label} denied"
            );
        }
    }

    #[test]
    fn ai_and_stt_commands_allow_only_main_and_dashboard() {
        for command in AI_COMMANDS
            .iter()
            .chain(STT_COMMANDS.iter())
            .chain(STREAM_SESSION_COMMANDS.iter())
        {
            let allowed = allowed_windows_for_command(command)
                .unwrap_or_else(|| panic!("{command} must be part of the policy"));
            assert_eq!(allowed, &APP_WINDOW_LABELS[..], "{command}");
            for label in ["history-wing", "library-wing", "capture-overlay-0", ""] {
                assert!(
                    !is_command_allowed_for_window(label, command),
                    "expected {label} -> {command} denied"
                );
            }
        }
        assert_eq!(AI_COMMANDS.len(), 8);
        assert_eq!(STT_COMMANDS.len(), 9);
        assert_eq!(
            STREAM_SESSION_COMMANDS,
            [
                "configure_stt_streaming",
                "feed_stt_streaming_audio",
                "commit_stt_streaming"
            ]
        );
    }

    #[test]
    fn ui_and_network_commands_are_main_and_dashboard_only() {
        for command in UI_COMMANDS.iter().chain(NET_COMMANDS.iter()) {
            assert_eq!(
                allowed_windows_for_command(command),
                Some(&APP_WINDOW_LABELS[..]),
                "{command}"
            );
            for label in ["history-wing", "library-wing", "capture-overlay-0", ""] {
                assert!(
                    !is_command_allowed_for_window(label, command),
                    "expected {label} -> {command} denied"
                );
            }
            assert!(is_command_allowed_for_window("main", command));
            assert!(is_command_allowed_for_window("dashboard", command));
        }
    }

    #[test]
    fn wing_lifecycle_commands_are_allowed_only_for_their_own_wing() {
        assert!(is_command_allowed_for_window(
            "history-wing",
            "close_history_wing"
        ));
        assert!(!is_command_allowed_for_window(
            "library-wing",
            "close_history_wing"
        ));
        assert!(!is_command_allowed_for_window(
            "capture-overlay-0",
            "close_history_wing"
        ));
        assert!(is_command_allowed_for_window("main", "close_history_wing"));

        assert!(is_command_allowed_for_window(
            "library-wing",
            "close_library_wing"
        ));
        assert!(!is_command_allowed_for_window(
            "history-wing",
            "close_library_wing"
        ));
        assert!(!is_command_allowed_for_window(
            "capture-overlay-0",
            "close_library_wing"
        ));
        assert!(is_command_allowed_for_window(
            "dashboard",
            "close_library_wing"
        ));
    }

    #[test]
    fn capture_overlay_commands_allow_overlay_windows_and_app_windows() {
        for command in CAPTURE_OVERLAY_COMMANDS {
            assert!(is_command_allowed_for_window("capture-overlay-0", command));
            assert!(is_command_allowed_for_window("capture-overlay-3", command));
            assert!(is_command_allowed_for_window("main", command));
            assert!(is_command_allowed_for_window("dashboard", command));
            assert!(!is_command_allowed_for_window("history-wing", command));
            assert!(!is_command_allowed_for_window("library-wing", command));
            assert!(!is_command_allowed_for_window("evil-overlay", command));
        }
    }

    #[test]
    fn public_commands_are_allowed_for_any_window() {
        for command in PUBLIC_COMMANDS {
            for label in [
                "main",
                "dashboard",
                "history-wing",
                "library-wing",
                "capture-overlay-7",
            ] {
                assert!(
                    is_command_allowed_for_window(label, command),
                    "expected {label} -> {command} allowed"
                );
            }
            assert!(is_public_command(command));
            assert!(allowed_windows_for_command(command).is_none());
        }
    }

    #[test]
    fn open_external_url_allows_exactly_main_and_dashboard() {
        let allowed = allowed_windows_for_command(OPEN_EXTERNAL_URL_COMMAND).unwrap();
        assert_eq!(allowed, &["main", "dashboard"][..]);
        assert_eq!(allowed, &APP_WINDOW_LABELS[..]);
        assert!(is_command_allowed_for_window(
            "main",
            OPEN_EXTERNAL_URL_COMMAND
        ));
        assert!(is_command_allowed_for_window(
            "dashboard",
            OPEN_EXTERNAL_URL_COMMAND
        ));
        for label in [HISTORY_WING_LABEL, "library-wing", "capture-overlay-0"] {
            assert!(
                !is_command_allowed_for_window(label, OPEN_EXTERNAL_URL_COMMAND),
                "expected {label} denied"
            );
        }
    }
}
