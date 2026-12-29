# 0007 — Window command authorization: policy classes, own-wing lifecycle, public allowlist and drift guard

- **Status:** Accepted (landed on integration)
- **Date:** 2026-12-29
- **Scope:** `src-tauri/app-core/src/command_auth.rs`,
  `src-tauri/src/command_auth.rs`, `src-tauri/src/lib.rs`, command modules
  under `src-tauri/src/`, `scripts/command-authz-drift-check.ts`
- **Reference:** `docs/rust-native-migration/TASKS.md` SEC01 and
  `docs/rust-native-migration/PROGRESS.md` (the migration ledger owns task
  status; this ADR records the authorization policy).

## Context

Early SEC01 work restricted database, settings, provider and external-open
commands to full app windows, but many AI/STT/network/session commands, mic
consent, audio/capture/window/shortcut commands and the history/library wing
lifecycle commands were unguarded. Without a drift check, a newly registered
command could silently bypass sender-window policy.

## Decision

1. **Exact, default-deny policy.** `hyperly-core::command_auth` defines
   path/source-independent policy classes, checked at every protected command
   entry point by `require_command_window` (exact, case-sensitive window label
   match). Unknown labels and unknown commands are denied.
2. **Policy classes.**
   - `APP_WINDOW_LABELS` (`main` overlay, `dashboard`): every protected group —
     system prompt/conversation/transcript/settings/provider, AI gateway
     (`AI_COMMANDS`), STT batch/streaming/import (`STT_COMMANDS`), shared
     streaming session (`STREAM_SESSION_COMMANDS`), network/consent
     (`NET_COMMANDS`, including `set_mic_consent`), window/shortcut/audio/UI
     (`UI_COMMANDS`), OCR, and `open_external_url`.
   - `history-wing`: `conversations_list` plus its own lifecycle
     `close_history_wing`.
   - `library-wing`: its own lifecycle `close_library_wing`.
   - `capture-overlay-*`: only `capture_selected_area` and
     `close_overlay_window` through the `CAPTURE_OVERLAY_PREFIX` label family.
   - `PUBLIC_COMMANDS`: explicit five-command allowlist for pure/utility/logging
     commands that touch no secrets, database, files or network:
     `get_app_version`, `log_frontend`, `stt_test_sample_base64`,
     `transliterate_hinglish`, `overlay_surface_state`.
3. **Per-window lifecycle is explicit.** Own-wing close/lifecycle commands are
   allowed for their own wing (and the full app windows) instead of being
   blanket-denied or blanket-allowed.
4. **Drift guard.** `scripts/command-authz-drift-check.ts` ties
   `generate_handler![]` to the policy: every registered command must have a
   policy entry and `require_command_window` call or be on the explicit public
   list. All 94 registered commands are accounted for (89 window-policied + 5
   public).

## Consequences / status

- Adding or registering a Tauri command requires updating policy + guard +
  drift check; the default is denial.
- The UI, history/library wings and capture overlays can only reach the
  lifecycle commands they need; AI/STT/network/consent commands are limited to
  `main`/`dashboard`.
- The external-link opener re-validates URL scheme and caller window in Rust.
- No open R6/SEC01 authorization items remain; STT02 slice 2b/STT03 are
  runtime/UI cutover items and must keep the registered command policy in sync.

## Verification / open items

- `scripts/command-authz-drift-check.ts` (registered command ↔ policy ↔ guard
  coverage), policy unit tests in `hyperly-core::command_auth` and
  `src-tauri` command layer.
- `npm run guards` and the desktop E2E suite exercise allowed/denied paths
  (including wing/capture lifecycle and public commands).
- Non-blocking note from review: the drift guard scans source files for policy
  names; strengthening to per-handler attachment can be done later without
  changing the policy.

## Addendum — 2026-12-29 (V01 docs final B)

STT02 slice 2b (`m/43-stt-ui-wiring`, merged `6936970`) and STT03
(`m/49-stt-legacy-removal`, merged `349ee43`) landed with the STT UI/runtime
cutover and guard finalization; command policy and the drift guard remain in
sync with no open authorization item.
