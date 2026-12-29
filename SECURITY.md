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
the controls present on the integration branch and explicitly marks work that
is still **pending for the V01 release pass**. Architecture decision records
for the boundaries below are in [`docs/decisions/`](./docs/decisions/).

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

**Pending for V01 final (not yet complete on integration):**

- Read-time origin verification for every AI and STT request path — including
  variable-substituted template URLs and streaming configs — is tracked as
  migration review findings R1/R2. The AI read path currently reads any bound
  secret without re-checking the rendered origin.
- The legacy AI/STT importers (AI01/STT01) extract secrets into the keychain and
  write versioned import markers, but full verification/scrub of every legacy
  URL/header/body/STT field (R3) is tracked for V01. The generic boot state
  importer must not import or delete secret-bearing provider variable maps or
  selected-provider ids; only the provider importers may delete legacy keys
  after a verified keychain write (AI03/STT02 boot ordering), with an
  integration test before deletion is enabled.
- The frontend cutover to the Rust AI/STT commands (AI03 slice 2, STT02 slice
  2b) is still pending. Until it lands, legacy TypeScript AI/STT request paths
  still read/write provider maps in localStorage and send provider requests
  through the Tauri HTTP plugin; those paths are **not** the final secret
  boundary. See [ADR-0002](./docs/decisions/0002-keychain-origin-binding-and-legacy-import.md).

### Window-scoped command authorization (SEC01)

- Authorization policy lives in `hyperly-core::command_auth` and is enforced at
  the command entry points by `require_command_window` in
  `src-tauri/src/command_auth.rs`. Matching is exact and case-sensitive; unknown
  window labels and unknown commands are denied.
- **Current coverage:** system-prompt CRUD, conversation CRUD/import, transcript
  and dead-letter commands, settings/legacy-state commands, provider commands,
  `open_external_url` and `ocr_scan_screen` are restricted to the full app
  windows `main` and `dashboard`. The `history-wing` may additionally call only
  `conversations_list`. `library-wing`, `capture-overlay-*` and unknown labels
  are denied every protected command. The external-URL opener re-validates both
  URL and caller window in Rust.

**Pending for V01 final (R6 remainder):**

- Legacy AI/STT/network/session commands (`feed_stt_streaming_audio`,
  `commit_stt_streaming`, BYOK/custom-STT probes and batch/stream tests),
  `set_mic_consent`, and audio/capture/window/shortcut commands are not yet
  covered by the window policy. A drift guard tying `generate_handler![]` to
  `allowed_windows_for_command` is also required before SEC01 can be called
  final.
- SEC01 final also removes the remaining `http:default` capability and narrows
  the CSP after AI03/STT02 finish moving provider requests into Rust.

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
- **Pending for V01 final:** legacy TypeScript AI/STT/model-fetch paths still
  import `@tauri-apps/plugin-http`; both capability files still grant
  `http:default` for wildcard `http`/`https` URLs; the CSP `connect-src` still
  allows `https:`, `http://localhost:*`, `ws:` and `wss:`. Removal of the
  plugin HTTP path and capability/CSP lockdown are tracked as R11/SEC01
  after AI03/STT02.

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
  from the Rust decision (F07 R5 fix, cleared pending merge). Denial clears the
  gate; capture starts only from an explicit gesture. Window-scoping of
  `set_mic_consent` remains part of the R6/SEC01 remainder.
- **Overlay stealth:** visible overlay windows use Windows capture protection
  (`WDA_EXCLUDEFROMCAPTURE`) and non-activating show/hide paths. This is
  best-effort OS behavior, not a DRM guarantee; it is not a substitute for the
  command/keychain boundaries above.
- **Screen OCR (OCR01):** the contract is memory-only capture of the monitor
  under the overlay followed by local English OCR; no screenshot file/temp
  file, clipboard write, focus change or visible window; Ask appends text with
  the fixed instruction `Analyze this from screen`; Listen attaches it like a
  `.txt` attachment with the same lifecycle as screenshots. Slice 1 currently
  provides the Tauri-free OCR core, injectable engine trait, memory-only
  `ocr_scan_screen` command restricted to `main`/`dashboard`, and a typed TS
  wrapper. Shortcut/overlay-button UI wiring, Ask/Listen prompt-attachment
  parity and the privacy E2E guards are pending slice 2. See
  [ADR-0005](./docs/decisions/0005-ocr01-screen-ocr-privacy-contract.md).

### CSP and Tauri capabilities (current vs pending)

| Surface | Current on integration | Pending before V01 final |
|---|---|---|
| Capabilities | `core:default`, macOS permissions (default capability), global-shortcut register/unregister/is-registered, basic window drag/minimize/unminimize/hide/show/set-focus; **no** `sql:*`, **no** `opener:*`/`shell:*`; **still** `http:default` wildcard http/https in both capability files | SEC01 final removes `http:default` and any remaining broad grants after AI03/STT02 cut over |
| CSP (`tauri.conf.json`) | `default-src 'self'`; `connect-src 'self' ipc: http://ipc.localhost https: http://localhost:* ws: wss:`; images allow `https:`; workers `'self' blob:`; `script-src 'self' 'wasm-unsafe-eval'` (dev adds `'unsafe-inline'`) | Narrow/remove network allowances once the WebView no longer makes provider HTTP/WebSocket requests; remove dev-only exceptions where possible |
| TS HTTP | `@tauri-apps/plugin-http` is still used by legacy AI/STT/model-fetch functions | Remove dependency and plugin path with AI03/STT02 |

CI additionally runs `npm audit --audit-level=high --omit=dev` for shipped
dependencies, the regression guard suite (`npm run guards`), and the desktop
E2E suite in both embedded and dev-server modes. These checks are the evidence
for the current claims in this file; claims tagged **Pending** are not yet
release-complete.
