# Security Policy

If you believe you have found a security vulnerability, we encourage you to let
us know right away.

We will investigate all legitimate reports and do our best to quickly fix the
problem.

Our preference is that you make use of GitHub's private vulnerability reporting
feature to disclose potential security vulnerabilities in our Open Source
Software.

To do this, please visit the
[Security tab](https://github.com/attaquarks/hyperly/security) of the repository
and click the **"Report a vulnerability"** button.

For urgent matters, you can also contact us at
[support@hyperly.com](mailto:support@hyperly.com).

---

## Security model

Hyperly is local-first: conversations, messages, prompts and transcripts live
in a local SQLite database, and the Rust backend owns persistence, secrets,
network policy, command authorization and retention. This document describes
the controls present on the integration branch; all V01 migration slices,
including the final STT02 slice 2b and STT03 cutovers, are landed. Architecture
decision records for the boundaries below are in
[`docs/decisions/`](./docs/decisions/).

### Provider secrets and origin binding

- The Rust provider store keeps provider API keys in the **OS credential store**
  (Windows Credential Manager, macOS Keychain, Linux Secret Service via the
  `keyring` crate) under service `com.attaquarks.hyperly` and account
  `hyperly:<provider-id>`. They are not stored in SQLite or returned in the
  settings snapshot.
- Each stored value is a JSON record containing the secret and an **origin
  binding** hash of the provider origin (`scheme://host[:port]`, normalized;
  default ports omitted). Saving a provider with a changed origin without a new
  key deletes the old secret and marks the provider `needs_reentry`, so a key
  cannot silently follow a repointed endpoint.
- **Fail-closed:** if the OS credential store is unavailable, secret operations
  return `SecretUnavailable`; there is no plaintext fallback. Unreadable or
  corrupt secret records are treated as unusable and deleted on save rather than
  being returned.
- Provider APIs expose only `hasSecret` / masked `secretMask`; copying a secret
  (`provider_copy_secret`) writes it directly to the clipboard without returning
  the raw value to the WebView. Provider deletion removes the keychain record,
  provider row, variable-map entry, vision overrides and selected-provider
  pointer.
- The STT saved-batch path re-checks the requested profile origin against the
  stored binding before using the secret.

**Hardening landed for V01:** read-time origin verification checks the stored
origin binding against the rendered template URL and provider variables on the
AI chat/models/connection/vision paths, and the saved-batch STT path re-checks
its profile origin. The legacy AI importer extracts literal secrets from URL
userinfo, sensitive query parameters, credential-like headers and JSON body
fields into the keychain, marks ambiguous keys `needs_reentry`, and retains
legacy localStorage keys unless the import completed with no skipped or
needs-reentry entries (verify-before-delete). The generic boot state importer
filters secret provider maps; AI03 slice 2 and AI04 moved the AI UI/runtime to
the Rust gateway/keychain store and removed legacy TS AI networking and prompt
composition.

**STT cutover landed:** STT02 slice 2b (`m/43-stt-ui-wiring`) moved the STT
provider forms/context/runtime and saved-profile streaming onto the Rust STT
provider store and batch/streaming commands; STT03 (`m/49-stt-legacy-removal`)
removed the legacy TS STT runtime and finalized the STT guards/E2E. No legacy
WebView STT path or plugin-HTTP STT request remains; legacy STT import is
verify-before-delete on the same keychain contract as AI. See
[ADR-0002](./docs/decisions/0002-keychain-origin-binding-and-legacy-import.md).

### Window-scoped command authorization (SEC01)

- Authorization policy lives in `hyperly-core::command_auth` and is enforced at
  the command entry points by `require_command_window` in
  `src-tauri/src/command_auth.rs`. Matching is exact and case-sensitive; unknown
  window labels and unknown commands are denied by default.
- **Policy classes:** `main` and `dashboard` may invoke the full protected
  command set (database/settings/providers, AI gateway, STT batch/streaming/
  import, network/consent, window/UI/shortcut/audio, OCR and external open).
  `history-wing` is limited to `conversations_list`, `close_history_wing` and
  the two overlay-backdrop commands (`set_overlay_backdrop` and
  `get_overlay_backdrop_capabilities`); `library-wing` to `close_library_wing`
  plus those backdrop commands (`dashboard` may call
  `get_overlay_backdrop_capabilities` only); `capture-overlay-*` to its own
  capture/close lifecycle commands. `PUBLIC_COMMANDS` is an explicit five-command
  pure/public allowlist (`get_app_version`, `log_frontend`,
  `stt_test_sample_base64`, `transliterate_hinglish`, `overlay_surface_state`).
  `set_mic_consent` is in `NET_COMMANDS` and restricted to `main`/`dashboard`.
- **Coverage and drift guard:** all 97 registered `generate_handler![]`
  commands are accounted for (92 window-policied + 5 public).
  `scripts/command-authz-drift-check.ts` fails CI if a registered command has no
  policy/guard entry and is not public. See
  [ADR-0007](./docs/decisions/0007-window-command-authorization.md).

### Outbound network, redaction and external links

- **Outbound URL policy** (`hyperly-core::net::url_policy`): `https`/`wss` are
  allowed to any host; `http`/`ws` are allowed only to loopback hosts (private
  LAN plaintext requires an explicit opt-in); public plaintext HTTP and URLs
  carrying `user:pass@` credentials are rejected; redirects are followed only
  when scheme, host and effective port stay on the same origin. Validation is
  syntactic; hostnames are not resolved. Error messages never echo a full raw
  URL.
- **Redaction** (`hyperly-core::net::redact`): known secrets are replaced with
  `[redacted]` (raw, trimmed and percent-encoded forms, longest first); URL
  userinfo and sensitive query values are masked; provider response bodies are
  truncated to bounded snippets. The AI gateway, connection/vision probes, BYOK
  probes, custom STT paths and STT batch service redact errors; secret masks
  reveal at most the last four characters for secrets longer than eight.
- **External links:** the WebView no longer has the JS opener plugin
  dependency/capability. Links go through the Rust `open_external_url` command,
  which enforces an allowlist of absolute `http`, `https`, `mailto` and `tel`
  URLs (rejecting control characters, whitespace, empty/malformed URLs and all
  other schemes such as `javascript:`, `file:` and `data:`), checks the sender
  window, reports only the scheme on errors, and redacts any opener error text.
  This is verified by `scripts/open-url-security-check.ts`.
- **Egress lockdown (SEC01 final):** `@tauri-apps/plugin-http` is removed from
  JS dependencies/lockfiles, `tauri-plugin-http` is removed from Cargo and the
  plugin registration, and both capability files grant neither `http:default`
  nor wildcard `http`/`https` URLs. Runtime TypeScript imports no HTTP plugin;
  all provider/STT/OCR network egress runs in Rust through the gateway/STT
  services under the outbound URL policy. Production CSP `connect-src` is
  `'self' ipc: http://ipc.localhost`; `devCsp` allows only `'self' ipc:
  http://ipc.localhost http://localhost:* ws://localhost:*` for local Vite HMR;
  `img-src https:` remains for remote Markdown images. Verified by
  `scripts/rust-boundary-check.ts` and see
  [ADR-0006](./docs/decisions/0006-rust-only-egress-and-csp-lockdown.md).

### Data retention, transcripts and redaction (SEC02)

- SQLite persistence is owned by Rust repositories in `hyperly-core::db`; the
  JS SQL plugin is removed and no capability grants `sql:*`. Schema migrations
  run through the Rust registration of `tauri-plugin-sql`.
- Transcript events and dead-letter audio have a dedicated migration with
  durable rows written before AI processing. **Orphan-only retention** is 90
  days for transcript events and dead-letter audio; unsaved orphan dead-letter
  audio is capped to the newest 20 rows. **Conversation-owned rows are kept**
  until their conversation is deleted; deleting a conversation (or all
  conversations) removes its owned dead-letter audio and clears transcript-event
  ownership via the foreign key, while orphan rows follow the orphan policy.
  Startup retention runs best-effort and does not panic if the pool is absent;
  `transcript_prune_orphans` and `settings_clear_dead_letter_audio` are explicit
  user/library controls. See
  [ADR-0003](./docs/decisions/0003-transcript-retention-policy.md) and
  `scripts/transcript-store-check.ts`.
- Dead-letter/error messages reaching storage/UI are produced through redacted
  provider error paths. Residual note: startup retention has unit/guard
  coverage but no real-app boot E2E assertion yet.

### Microphone, overlay and screen OCR

- **Microphone consent:** the WebView2 permission handler denies microphone
  requests until the in-app consent setting is granted; the boot path
  re-asserts the stored decision (`sync_mic_consent`) and the UI gate hydrates
  from the Rust decision (F07 R5). Denial clears the gate; capture starts only
  from an explicit gesture. `set_mic_consent` is restricted to `main`/`dashboard`.
- **Overlay stealth:** visible overlay windows use Windows capture protection
  (`WDA_EXCLUDEFROMCAPTURE`) and non-activating show/hide paths. This is
  best-effort OS behavior, not a DRM guarantee; it is not a substitute for the
  command/keychain boundaries above.
- **Screen OCR (OCR01):** the contract is memory-only capture of the monitor
  under the overlay followed by local English OCR; no screenshot file/temp
  file, clipboard write, focus change or visible window; Ask appends text with
  the fixed instruction `Analyze this from screen`; Listen attaches it like a
  `.txt` attachment with the same lifecycle as screenshots. The Tauri-free OCR
  core, memory-only `ocr_scan_screen` command restricted to `main`/`dashboard`,
  typed TS wrapper, shortcut/overlay wiring and Ask/Listen parity are present
  (`src/lib/screen-ocr.ts`, `e2e/test/screen-ocr.spec.ts`); the binding contract
  is [ADR-0005](./docs/decisions/0005-ocr01-screen-ocr-privacy-contract.md).
- **Overlay native glass:** overlay preferences are local UI settings stored at
  `hyperly.overlay-glass` (`{ opacity, blur, shape }`; numeric legacy blur is
  normalised to boolean; first read carries over only a valid `shape` from the
  old `hyperly.liquid-glass` key, and old keys are never written or deleted).
  They are not secrets or network state. The overlay uses OS-level backdrop
  blur only — no desktop screenshots are captured, encoded, transferred over
  IPC or rendered in WebGL. Rust's `overlay_backdrop` module exposes
  `set_overlay_backdrop` (restricted to `main`, `history-wing`, `library-wing`)
  and `get_overlay_backdrop_capabilities` (those windows plus `dashboard`), and
  only toggles the native OS effect (Windows blur-behind on Windows 10, DWM
  Acrylic on Windows 11 22H2+, macOS vibrancy; unsupported platforms no-op).
  Opacity only adjusts the CSS tint alpha of the glass background; the
  foreground UI and window opacity are untouched. No capture pipeline, vendored
  shader, `quick-liquid` dependency, refraction/aurora/optics presets, Window
  Transparency slider or duplicate header OCR button remain. The dashboard's
  glass design system is a fixed theme (no opacity/blur controls) built from
  static CSS gradients, borders and shadows.
  See [ADR-0008](./docs/decisions/0008-liquid-glass-overlay-architecture.md).

### CSP and Tauri capabilities (locked-down state)

| Surface | Current on integration | Remaining before V01 |
|---|---|---|
| Capabilities | `core:default`, macOS permissions (default capability), global-shortcut register/unregister/is-registered, basic window drag/minimize/unminimize/hide/show/set-focus; **no** `sql:*`, **no** `http:default` or wildcard http(s) URL grants, **no** `opener:*`/`shell:*` capability grants | None — locked down |
| CSP (`tauri.conf.json`) | production `connect-src 'self' ipc: http://ipc.localhost`; dev `connect-src 'self' ipc: http://ipc.localhost http://localhost:* ws://localhost:*`; images allow `https:` for remote Markdown images; workers `'self' blob:`; `script-src 'self' 'wasm-unsafe-eval'` (dev adds `'unsafe-inline'`) | None — locked down |
| TS HTTP / Rust egress | `@tauri-apps/plugin-http` removed from package/lockfiles/Cargo/registration; runtime TS imports no HTTP plugin; provider/STT/OCR network requests run in Rust (STT02 slice 2b/STT03 removed the last legacy STT TS path); Rust opener/shell registrations stay with no JS plugin deps | None — locked down |

CI additionally runs `npm audit --audit-level=high --omit=dev` for shipped
dependencies, the regression guard suite (`npm run guards`), and the desktop
E2E suite in both embedded and dev-server modes. These checks are the evidence
for the current claims in this file; all V01 cutover items are landed.
