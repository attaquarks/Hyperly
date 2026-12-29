//! Sender-window authorization policy for Tauri commands (SEC01).
//!
//! Tauri commands that touch the database, settings, providers or the OS
//! opener are only available to the two full app windows (`main` overlay and
//! `dashboard`). The Listen history wing renders the read-only conversation
//! list, so it may only call `conversations_list`. The library wing and capture
//! overlays have no database/settings/provider/opener UI and are denied.
//!
//! Matching is exact and case-sensitive: unknown windows and unknown command
//! names are denied.

/// Full app windows (overlay + dashboard) allowed to invoke every protected
/// command group.
pub const APP_WINDOW_LABELS: [&str; 2] = ["main", "dashboard"];

/// The Listen history wing: conversation list only.
pub const HISTORY_WING_LABEL: &str = "history-wing";

const CONVERSATIONS_LIST_WINDOWS: [&str; 3] =
    ["main", "dashboard", HISTORY_WING_LABEL];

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
pub const STT_COMMANDS: [&str; 8] = [
    "stt_transcribe_batch",
    "stt_cancel_batch",
    "stt_test_batch_draft",
    "stt_test_batch_saved",
    "stt_test_stream_draft",
    "stt_test_stream_saved",
    "stt_import_legacy",
    "stt_provider_save",
];

/// Shared streaming session command (`lib.rs::configure_stt_streaming`).
pub const STREAM_SESSION_COMMANDS: [&str; 1] = ["configure_stt_streaming"];

/// Rust-owned external-link opener command.
pub const OPEN_EXTERNAL_URL_COMMAND: &str = "open_external_url";

/// Screen-OCR command (OCR01) — only the full app windows may invoke it.
pub const OCR_COMMANDS: [&str; 1] = ["ocr_scan_screen"];

/// Window labels allowed to invoke `command`, or `None` when `command` is not
/// covered by this policy (callers must treat `None` as denied).
pub fn allowed_windows_for_command(command: &str) -> Option<&'static [&'static str]> {
    if command == "conversations_list" {
        return Some(&CONVERSATIONS_LIST_WINDOWS);
    }
    if SYSTEM_PROMPT_COMMANDS.contains(&command)
        || CONVERSATION_COMMANDS.contains(&command)
        || TRANSCRIPT_COMMANDS.contains(&command)
        || SETTINGS_COMMANDS.contains(&command)
        || PROVIDER_COMMANDS.contains(&command)
        || OCR_COMMANDS.contains(&command)
        || AI_COMMANDS.contains(&command)
        || STT_COMMANDS.contains(&command)
        || STREAM_SESSION_COMMANDS.contains(&command)
        || command == OPEN_EXTERNAL_URL_COMMAND
    {
        return Some(&APP_WINDOW_LABELS);
    }
    None
}

/// Whether `window_label` may invoke `command`.
pub fn is_command_allowed_for_window(window_label: &str, command: &str) -> bool {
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
            .chain(AI_COMMANDS.iter())
            .chain(STT_COMMANDS.iter())
            .chain(STREAM_SESSION_COMMANDS.iter())
            .copied()
            .chain(std::iter::once(OPEN_EXTERNAL_URL_COMMAND))
            .collect()
    }

    #[test]
    fn main_and_dashboard_may_invoke_every_protected_command() {
        for command in all_protected_commands() {
            for label in APP_WINDOW_LABELS {
                assert!(
                    is_command_allowed_for_window(label, command),
                    "expected {label} -> {command} allowed"
                );
            }
        }
    }

    #[test]
    fn history_wing_may_only_list_conversations() {
        assert!(is_command_allowed_for_window(
            HISTORY_WING_LABEL,
            "conversations_list"
        ));
        for command in all_protected_commands() {
            if command == "conversations_list" {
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
        assert_eq!(STT_COMMANDS.len(), 8);
        assert_eq!(STREAM_SESSION_COMMANDS, ["configure_stt_streaming"]);
    }

    #[test]
    fn open_external_url_allows_exactly_main_and_dashboard() {
        let allowed = allowed_windows_for_command(OPEN_EXTERNAL_URL_COMMAND).unwrap();
        assert_eq!(allowed, &["main", "dashboard"][..]);
        assert_eq!(allowed, &APP_WINDOW_LABELS[..]);
        assert!(is_command_allowed_for_window("main", OPEN_EXTERNAL_URL_COMMAND));
        assert!(is_command_allowed_for_window("dashboard", OPEN_EXTERNAL_URL_COMMAND));
        for label in [HISTORY_WING_LABEL, "library-wing", "capture-overlay-0"] {
            assert!(
                !is_command_allowed_for_window(label, OPEN_EXTERNAL_URL_COMMAND),
                "expected {label} denied"
            );
        }
    }
}
