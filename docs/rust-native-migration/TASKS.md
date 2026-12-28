# Task Board â€” Rust-Native Migration

Legend: `[ ]` planned, `[~]` in progress, `[x]` merged into `migration/rust-native`,
`[!]` blocked. Workers only work on their assigned active task; coordinator
updates this file after verification/merge.

Rules:
- Every task branch is cut from current `migration/rust-native` (or latest
  dependency branch if explicitly told) in the worker's own worktree.
- TDD: add failing test/guard/E2E assertion first where practical. Never weaken a
  guard; port the invariant and assert the old path is gone.
- Coordinator reviews the diff, pushes the task branch, dispatches the real-app
  E2E workflow on **GitHub CI only** (never runs the desktop E2E harness locally),
  then merges `--no-ff`. Keep local heavy builds to a minimum (low RAM); branch
  CI is the verification gate.
- Every task that changes persisted state, Rust commands/DTOs, secrets,
  AI/STT networking, or cross-window sync MUST update the E2E harness/specs
  (or land together with H01 coverage) so the real-app harness exercises the new
  path — unit guards alone are not sufficient.
- Core-area preservation rule (user clarification 2026-12-28): AEC/GTCRN echo
  cancellation, overlay/dashboard stealth + focus invariance, custom AI/STT
  provider configs (6 streaming providers + 1 batch Groq + Hinglish + tri-state
  listen modes), and near-real-time partial transcription with a single listener
  per channel are NOT a blanket code freeze. Migration may move them to Rust
  where feasible, but the exact intended workflow/outcome, latency, and accuracy
  must be preserved and verified by guards/E2E.
- No task touches `main`.

---

## Phase 0 â€” Safety net and quick fixes

### Q01 â€” E2E mock-provider harness and guard step in desktop E2E
- Status: `[x]` complete â€” merged at 44c85a5; desktop-e2e run 52135029843 both jobs green
- Owner: FE2 Â· Branch: `m/01-e2e-harness` Â· Depends: none
- Scope:
  - `e2e/helpers/mock-provider-server.ts`: Node `http` server on `127.0.0.1:0`
    with configurable routes and request recording:
    - `GET /v1/models` -> OpenAI-like `{data:[{id}]}`
    - `POST /v1/chat/completions` -> JSON response or SSE stream (configurable
      delay/chunks/error/status)
    - `POST /v1/audio/transcriptions` -> multipart capture; JSON or plain text
    - `GET /__requests` or exported recorded requests for assertions
  - `e2e/helpers/app.ts`: shared helpers for window focus, `invoke`, localStorage
    read/write/clear/reload, unique test provider ids, artifact screenshots.
  - `e2e/test/harness.spec.ts`: starts server, exercises routes from Node, and
    verifies the running app still answers (`get_app_version`). No app network
    call required yet.
  - `.github/workflows/desktop-e2e.yml`: add a `npm run guards` step before the
    frontend build so branch-dispatched E2E proves guards too. Keep both jobs.
- Tests: new spec runs in real app; existing smoke/providers remain green;
  `npm run guards`, `npx tsc --noEmit`, cargo tests.
- Exit: E2E workflow dispatched on branch passes both jobs and logs show guards
  step executed.

### G01 â€” Overlay ambient-glass material: visible in dark + light, transparency-wired, honest
- Priority: high (user-reported UI gap; currently the liquid-glass overlay
  design is not visibly rendered)
- Status: `[x]` complete â€” E2E run 52144227877 both jobs green; merged at 6793501 (2026-12-27)
- Owner: OC1 Â· Branch: `m/02-overlay-ambient-glass` Â· Depends: Q01 (E2E helpers optional; existing smoke spec can be extended independently)
- Scope:
  - Implement the overlay material properly using CSS only (no `window-vibrancy`,
    no OS blur; embedded-GPU friendly):
    - Add an overlay ambient layer (e.g. `.hyperly-ambient-layer` inside
      `OverlayChrome`, rendered only when ambient glass is enabled): soft aurora
      radial gradients + subtle tint, positioned behind the header/content and
      above the shell base, clipped by the shell radius, non-interactive.
    - Give the glass-on shell a genuinely translucent layered base and make
      `.hyperly-overlay-content` / key surfaces sample it (one scoped
      `backdrop-filter` layer or carefully chosen surfaces; no unfiltered
      desktop-dependent blur promise). Ensure header/content sit above the
      ambient layer (z-index) and that the existing grain/rim/sheen remain.
    - Dark theme: visible ambient tint/gradient + glass surfaces; keep text
      contrast readable over bright and dark desktops.
    - Light theme: remove the near-opaque `0.99`/`0.94` white overrides while
      glass is enabled; use a translucent white/glass base + pastel ambient
      layer with dark text/hairlines. Off state remains the clean solid fallback.
    - Both themes: multiply glass alpha by `--opacity` so the Theme Transparency
      slider actually changes the overlay and wings; remove the orphan
      `--backdrop-blur` variable or wire it deliberately. Verify the toggle
      switches visibly (glass on vs off) and live across windows.
    - Rename ambiguous `glassOS`/`glassActive`/`glass-os` terminology to
      `ambientGlass`/`glass-ambient` (or keep a compatibility class if a guard
      pins it, updating the guard deliberately). No Rust command is needed.
  - Fix all stale claims in `global.css`, `customizable.storage.ts`,
    `types/context.type.ts`, `OverlayChrome.tsx`, `pages/app/index.tsx`,
    `pages/settings/index.tsx` (no OS acrylic, `glass.rs`, `window-vibrancy`,
    `overlay-glass-status`, `set_overlay_glass`).
  - Update `GlassToggle` copy to describe the real visible ambient glass
    material (no GPU/OS-blur claim).
  - Add `scripts/overlay-glass-check.ts`:
    * CSS has distinct glass-on vs glass-off layers in both dark and light;
    * light theme no longer collapses glass to near-opaque white;
    * ambient layer exists and is wired in OverlayChrome/App;
    * both themes use `--opacity` for the glass shell;
    * no stale OS-acrylic/`glass.rs`/`overlay-glass-status` strings remain;
    * `GlassToggle` pref drives the overlay class live.
  - Add real-app E2E (`e2e/test/overlay-glass.spec.ts` or extend smoke):
    * default/glass-on overlay has the ambient layer visible (non-zero box) and
      computed shell background alpha < 1; glass-off removes/changes it and
      changes computed styles;
    * toggle Ambient Glass in dashboard Settings (and/or via storage), return to
      overlay, assert class/style changes live; save screenshots `glass-on-dark`,
      `glass-off-dark`, `glass-on-light`, `glass-off-light`;
    * set `theme=light` + glass on and assert computed background alpha/ambient
      layer still active (not the old opaque white override);
    * set transparency slider/value and assert computed alpha changes.
- Exit: new guard + existing guards, tsc, cargo tests, both E2E jobs green;
  screenshots recorded as artifacts for user visual review.

### Q02 â€” Provider/state frontend bug fixes
- Status: `[x]` complete â€” E2E run 52143724050 both jobs green; merged at 8324d73 (2026-12-27)
- Owner: FE2 Â· Branch: `m/02-provider-state-fixes` Â· Depends: Q01
- Scope:
  - Fix `CustomProviderList.remove`: stop STT streaming sessions with explicit
    `channel: "system"` and `"microphone"` (never call for AI deletes); remove
    selected provider id, provider variable map entry, and vision overrides for
    the deleted provider.
  - Fix `app.context.loadData` stale `customSttProviders` when validating saved
    STT selection (use freshly loaded `sttList`; fix stale `loadData` closure in
    storage listener or remove listener once Rust sync exists).
  - Stop writing/preserving selected provider ids when provider is deleted;
    if saved selection no longer exists, clear it cleanly.
  - Fix `useSettings` variables refresh dependency (selected provider definition
    or loadData revision, not just id).
  - Fix `useWindow` focus listener async disposal guard.
  - Remove duplicate shortcut sync in `useApp` (keep single owner in
    `app.context`).
  - Keep `overlay_surface_state` untouched (E2E uses it).
- Tests: add `scripts/provider-state-check.ts` driving pure helpers with mocked
  localStorage/fetch or source assertions for deletion cleanup/selection
  resolution; add E2E in `providers.spec.ts` or new `provider-state.spec.ts`:
  save custom STT provider, select it, reload, selection survives; delete
  selected provider -> fallback + stored variables removed from localStorage.
- Exit: guards incl. new guard, tsc, cargo tests, both E2E jobs green.

### Q03 - Rust probe/URL/redaction/streaming-input hardening
- Status: `[x]` complete â€” E2E run 52146182741 both jobs green; merged at c49e9e0 (2026-12-27)
- Owner: RUST1 Â· Branch: `m/03-rust-transport-hardening` Â· Depends: F01
- Scope:
  - Move/reuse URL policy + redaction + JSON path from `hyperly-core` (F01) in
    `byok.rs`, `custom_stt.rs`, and `streaming-stt` where practical.
  - `byok.rs`: derive probe API root from the successful discovery URL (strip
    `/models`) so `/v1` and bare bases both work for AI and STT; lowercase `kind`;
    reject unsupported schemes; loopback HTTP allowed, non-loopback HTTP rejected
    or flagged (matching chosen policy); same-origin redirect policy; redact key
    in all error paths; add local mock tests for URL derivation/redirect/error.
  - `custom_stt.rs`: path parser supports `a.b[0].c` and `a.0.c`; redact JSON
    parse/no-text errors; validate URL userinfo rejected; validate header names
    (no CRLF/control chars); parse/validate JSON template safely (substitute
    strings as JSON values, reject invalid template); cap response sizes.
  - `streaming-stt`: apply `wss`/`ws` loopback policy to ALL protocols (not just
    custom); parse host instead of `contains("openai.com")` protocol sniff;
    redact `api_key` in connect/init/provider errors; do not echo key-bearing URL
    in status events; improve `detect_streaming_support` false-positive (require
    a valid init handshake or label message honestly if only transport works).
  - `lib.rs` commands: validate channel is `"system"`/`"microphone"`; cap
    `feed_stt_streaming_audio` decoded byte size (e.g. matching 25 MB audio cap or
    tighter chunk cap); typed errors stay `Result<_, String>` until F01 AppError
    adoption where clean.
  - Rust unit tests for all above; add/update guard `stt-typed-result` unaffected.
- Exit: cargo tests, guards, E2E green.

### Q04 - TypeScript transport correctness and immediate secret-expansion fix
- Status: `[x]` complete â€” E2E run 52144237619 both jobs green; merged at fe5b2dc (2026-12-27)
- Owner: OC1 Â· Branch: `m/04-ts-transport-correctness` Â· Depends: Q02 (soft; file sets disjoint)
- Scope:
  - Split template variable substitution from conversation content: ensure user
    text, history, and system prompt containing `{{API_KEY}}`/`{{MODEL}}` are
    never expanded; provider-variable replacement uses literal replacement (no
    `$` replacement semantics); preserve current provider templates.
  - Fix SSE parser in `fetchAIResponse` to process final buffered line/multiline
    data without trailing newline.
  - `fetch-models.ts`: Gemini/override API keys must not be interpolated into
    URL query; use `x-goog-api-key` header (or equivalent documented header),
    case-insensitive api key lookup; add AbortSignal timeout.
  - `vision-probe`/connection test stay functional.
  - Add `src/lib/open-external.ts` scheme allowlist helper and use it in
    `Markdown` and `Sidebar` `openUrl` calls; reject non-http/https/mailto/tel
    with clear error. (Final Rust command lands in SEC01.)
  - Add/extend guards: `placeholder-isolation-check.ts` (secret placeholders in
    user/history survive untouched; `$` values inserted literally);
    `transport-correctness-check.ts` (SSE trailing buffer, multiline data,
    model-list key not in URL, timeout abort); update `stt-typed-result-check`
    only if signatures change.
- Exit: all guards including new ones, tsc, cargo tests, E2E green.

### Q05 - Rust dead code, panic removal, log/capture/icon event fixes
- Status: `[x]` complete â€” E2E run 52151426867 both jobs green; merged at f3d457e (2026-12-27)
- Owner: RUST1 Â· Branch: `m/05-rust-cleanup` Â· Depends: Q03
- Scope:
  - Remove registered unused commands `manual_stop_continuous`,
    `get_vad_config`, `get_audio_sample_rate`, `get_input_devices`,
    `toggle_dashboard` (and their dead internal event/args) â€” keep
    `overlay_surface_state`, `get_registered_shortcuts`, etc.
  - Fix `dead-continuous-mode-check.ts` deliberately: replace "manual-stop
    exists" assertion with "manual-stop command/event are absent"; keep all
    capture start/stop and partial cadence checks.
  - `capture.rs`: replace `.lock().unwrap()` and `emit().unwrap()` with mapped
    `Result` errors; drop unused `reason` payload drift on TS side (Q06).
  - `shortcuts.rs`/`startup.rs`/audio backend: replace reachable panic paths
    with `Result`/fallback where practical; tests/guards still pass.
  - `window.rs::log_frontend`: cap message length, strip control chars, validate
    level allowlist; test.
  - Emit `handle-app-icon-on-hide/show` at the actual hide/show transitions (or
    if product wants icon always shown on show, match existing listener intent);
    add Rust/TS check.
  - Fix legacy DB copy safety as part of F03 if not already (coordinate; if F03
    not yet done, leave L14 to F03 and note).
- Exit: guards, cargo tests, E2E green.

### Q06 â€” TypeScript stale docs/dead code cleanup
- Status: `[x]` complete â€” E2E run 52152934630 both jobs green; merged at 90608d4 (2026-12-27)
- Owner: FE2 Â· Branch: `m/06-fe-cleanup` Â· Depends: Q04
- Scope:
  - Verify no stale overlay-glass docs/types remain after G01 (OS acrylic /
    `set_overlay_glass` / `overlay-glass-status`); G01 owns the glass
    implementation and comment cleanup.
  - Remove `{ reason }` arg from `close_overlay_window` invoke.
  - Update `microphone.ts` docs to reflect WebView enumeration (no
    `get_input_devices` command).
  - Remove/retire dead `registerInputRef`/`globalInputRef` if no callers; remove
    unreachable code in `validateAndProcessCurlProviders`; remove no-op
    `.replace(/_/g, "_")`; unused `setByPath` if still unused.
  - Remove legacy unused `SYSTEM_AUDIO_CONTEXT` / `useSystemPrompt` /
    `contextContent` state and `SettingsPanel.tsx` if truly unused (verify no
    imports) while keeping VAD settings UI elsewhere.
  - Move bare `hyperly.aec.enabled` to a named storage key constant (update
    guards deliberately if source-string pinned).
- Exit: guards (updated deliberately where contract was superseded), tsc, E2E.

### H01 - E2E harness evolution for the Rust-owned migration
- Priority: high (keep the real-app harness able to exercise every Rust-owned
  change; a harness that does not know about a migration path silently tests
  nothing)
- Status: `[~]` merged slices: rust-transcripts + invoke fix 2d5cc2e (CI 52177181437 green), rust-settings 8dda384 (CI 52178185559 green), security-hygiene initial spec 90776b8 (CI 52181305640 green), provider-secrets 6465795 (CI 52186414321 green). Active on 2026-12-28 (round 2, oc workers paused): OC3 ai-gateway spec `m/28-ai-gateway-e2e` @ `d9a2c7d` (code review passed conditional on R9/M31-5 alignment + harness cleanup; CI pending); FE2 stt-service spec `m/29-stt-service-e2e` @ `0810548` (merged integration 3c1ce66 at 0a1983a; R7 fix CLEARED 2026-12-28; CI/merge awaits m/23 harness fix); OC1 harness fixes + R8 `m/23-retention-security` @ `afb901e` (R8 CLEARED pending push+CI; exact-label focus/dashboard-route harness; security-hygiene seeds+asserts dead-letter clear; paused); OC2 f07-settings-sync spec on `m/13-switch-settings` (see R4/R5; paused); RUST1 `m/31` app-crate CI pending. Final security-hygiene coverage still after SEC01/SEC02. No branch merged in round 2 yet.
- Owner: OC1 (harness) + OC3 (ai-gateway spec) + FE2 (stt-service spec) + OC2 (f07 spec) Â· Branches: `m/24-e2e-harness-rust-migration` (merged slices), `m/28-ai-gateway-e2e`, `m/29-stt-service-e2e`, `m/13-switch-settings`, `m/23-retention-security` Â· Depends: F01, F02
- Scope:
  - Extend `e2e/helpers/app.ts` with typed Rust-command helpers covering the new
    surfaces from PLAN Â§2: `settings_get_all`/`settings_set`/
    `state_import_legacy`, `system_prompts_*`, `conversation_*`/`messages_*`,
    `transcript_*`, `provider_list`/`provider_get`/`provider_save`/
    `provider_delete`/`provider_copy_secret`, `models_list`, `ai_chat*`,
    `stt_transcribe_batch`/`stt_test_*` (use names that actually ship; keep
    helpers small and typed).
  - Add real-app E2E specs that prove the new Rust paths end to end (run on
    GitHub CI in both desktop jobs; no external network):
    - `rust-persistence.spec.ts`: after F04/F05 â€” system prompts, conversations/
      messages, and transcript events persist across reload via Rust commands;
      legacy localStorage import (`state_import_legacy`) is idempotent; clearing
      legacy keys after import does not lose data; no SQL plugin call from JS.
    - `rust-settings.spec.ts`: after F06/F07 â€” `settings_get_all`/`settings_set`
      round-trip, schema validation, `settings-changed` cross-window sync, and
      UI reflects Rust-backed settings after reload; legacy settings import.
    - `ai-gateway.spec.ts`: after AI01-AI03 â€” configure a provider to point at
      `mock-provider-server` through Rust commands, assert `models_list`, JSON +
      SSE chat streaming, connection/vision probe outcomes, and that the API key
      never appears in localStorage/DOM/recorded requests other than the
      provider's auth header; secret write-only/replace/masked UI.
    - `stt-service.spec.ts`: after STT01-STT02 â€” batch transcription through the
      Rust STT service using `mock-provider-server` `/v1/audio/transcriptions`
      (multipart capture assert), streaming config builder/protocol checks, and
      no `http:default`/SQL JS path left for those flows; cover/guard the
      overlay display invariant (separate User/System blocks growing as
      paragraphs from partials until finalization; AUTO 2 s silence / MANUAL Stop
      / "Auto - On questions" immediate-question behavior; one listener per
      channel; real-time cadence; no duplicates/latency) where observable.
    - `security-hygiene.spec.ts`: after SEC01/SEC02 â€” verify capabilities/CSP
      lockdown and secret retention/clipboard invariants through the real app
      where observable.
  - Each spec must be self-contained (unique ids, resets mock server, restores
    settings/localStorage, leaves dashboard on /chats) so specs do not interfere
    when WDIO runs them sequentially. Keep the shared mock server + app helpers
    the single source for all specs.
  - Ensure `.github/workflows/desktop-e2e.yml` runs the new specs automatically
    (glob already picks up `e2e/test/**/*.spec.ts`); add any needed env/logging.
  - If a target task is still landing, land the harness helpers and the spec
    assertions in the same sync window as that task's branch (coordinate names
    with the task owner) so no Rust-owned behavior merges without E2E coverage.
- Exit: all existing + new E2E specs green in both desktop jobs on CI; no
  external network; guards/tsc/cargo tests green.

---

## Phase 1 â€” Core foundation

### F01 - `hyperly-core` crate and pure primitives
- Status: `[x]` complete â€” E2E run 52138926729 both jobs green; merged at f08864c (2026-12-27)
- Owner: RUST1 Â· Branch: `m/07-core-primitives` Â· Depends: none
- Scope:
  - Add workspace member `src-tauri/app-core` (`hyperly-core`, Tauri-free).
  - Modules + tests: `error` (`AppError`/`ErrorCode`), `url_policy`
    (http/https/ws/wss, loopback vs private-opt-in HTTP, userinfo reject,
    same-origin redirect decision), `redact` (keys/URLs/body snippets),
    `json_path` (JS getByPath parity incl. brackets/numeric segments),
    `sse` (buffered, final line, multiline data, `[DONE]`, comments),
    `template` (structured `ProviderTemplate`, literal variable substitution,
    content isolation for user/history/system/image, missing-var errors),
    `config` helper for loopback/private host classification (IPv4/IPv6/CIDR).
  - Add `cargo test -p hyperly-core` to CI workflows (`ci.yml` and
    `desktop-e2e.yml`), update `Cargo.lock`.
- Tests: unit tests cover edge cases and parity fixtures; no behavior change yet.
- Exit: cargo tests all workspace members, guards, tsc green.

### F02 â€” Shared AI/STT registry single source of truth
- Status: `[x]` complete â€” E2E run 52162864332 both jobs green; merged at 1de3415 (2026-12-28)
- Owner: OC1 Â· Branch: `m/08-shared-registries` Â· Depends: F01
- Scope:
  - Move built-in AI provider metadata/templates (`ai-providers.constants.ts`)
    and STT provider/model/language capability data (`stt.models.ts`,
    `stt.languages.ts`, `stt.constants.ts`) plus model-list override descriptors
    into `src-tauri/shared/*.json` (or one JSON) consumed by Rust serde and TS
    imports/adapters.
  - Convert `MODEL_LIST_OVERRIDES` function URLs to data descriptors; TS and
    Rust both evaluate them.
  - Keep TS public APIs (`AI_PROVIDERS`, `getSttProviderDefinition`,
    `getDefaultSttModel`, etc.) stable so existing guards still drive the real
    data. Add parity guard `registry-parity-check.ts` verifying Rust and TS see
    identical provider/model/protocol ids.
  - Rust registry loader with unit tests; serde camelCase.
- Exit: all existing `stt-config-check`, `vision-support-check`, guards, cargo
  tests, tsc, E2E green.

### F03 â€” Rust SQLite repositories, migration 5, legacy DB copy safety
- Status: `[x]` complete â€” E2E run 52158936202 both jobs green (app crate compiled + Rust tests on CI); merged at 7e1785d (2026-12-28)
- Owner: FE2 Â· Branch: `m/09-rust-db-repos` Â· Depends: F01
- Scope:
  - Direct `sqlx` sqlite dependency matching `tauri-plugin-sql`; helper to
    borrow `Pool<Sqlite>` from `tauri_plugin_sql::DbInstances` for
    `sqlite:hyperly.db` (no second connection).
  - Migration 5: `app_settings(key TEXT PRIMARY KEY, value_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL)` and `providers(...)` with Up + Down.
    Never edit migrations 1â€“4. Existing migration ledger must stay compatible.
  - Repositories in `hyperly-core::db`: system prompts CRUD; conversations +
    messages list/get/create/update/save/delete/deleteAll using real
    transactions; transcript events/dead-letter/add/list/prune/count/cap.
    Preserve migration-4 timestamp trigger behavior and existing IDs.
  - Tauri command modules for these repos (typed camelCase DTOs; thin).
  - Fix `migrate_legacy_database`: consistent SQLite copy/backup, do not mark
    done if any required file fails, atomic marker write; test with temp fixture
    including WAL/SHM.
  - Rust tests against temp DB applying migrations 1â€“5; test real-copy guard
    compatibility add migration 5 SQL check.
- Exit: `cargo test -p hyperly-core` + app tests, guards (add migration 5
  expectations to new checks without weakening originals), E2E green.

### F04 â€” Switch system prompts and conversation persistence to Rust
- Status: `[x]` complete â€” E2E run 52163121672 both jobs green (includes rust-persistence.spec.ts); merged at 0212a4b (2026-12-28)
- Owner: FE2 Â· Branch: `m/10-switch-persistence-core` Â· Depends: F03
- Scope:
  - `src/lib/rust/db.ts` typed invoke wrappers. Replace TS SQL in
    `chat-history.action.ts` and `system-prompt.action.ts` with Rust commands.
    Keep returned shapes compatible or update callers cleanly.
  - Move legacy `chat_history` localStorage migration to Rust import command
    (reads payload from TS boot, idempotent; deletes after success).
  - Preserve undo/retry semantics on save; `PendingSave` remains UI-side.
  - Update `useSystemPrompts`/`useHistory`/hooks to new wrapper without changing
    UI behavior.
  - Guards: keep `persistence-integrity-check.ts` passing; add a Rust-owned
    check/guard or extend it to assert Rust repository parity and legacy
    migration; add E2E for prompt CRUD + conversation persist across restart.
- Exit: guards, tsc, Rust tests, E2E only green.

### F05 â€” Switch transcript store and remove SQL capability/plugin from JS
- Status: `[x]` merged at 873c58d after CI E2E run 52178367780 both jobs green (Rust transcript adapter over commands, plugin-sql JS dep + sql capability removed, rust-boundary-check + transcript-store parity; 44 guards)
- Owner: FE2 Â· Branch: `m/11-switch-transcript-store` Â· Depends: F04
- Scope:
  - Replace `transcript-adapter.ts`/`transcript-store.ts` runtime SQL with Rust
    commands (keep pure store maybe only for tests or delete after port; guard
    parity lives in Rust tests). Update `useSystemAudio`, `useVoiceInput` calls
    so event write still completes before handing text to AI.
  - Remove `@tauri-apps/plugin-sql` import and JS dependency; remove
    `sql:default` + `sql:allow-execute` from both capability files. Keep
    `tauri-plugin-sql` crate registered in Rust for preload/migrations.
  - Add `scripts/rust-boundary-check.ts` (can start narrow): asserts no
    `@tauri-apps/plugin-sql` imports and no SQL capability in capabilities.
  - Update `transcript-store-check.ts` contract: keep SQLite durability tests
    (they test schema/store semantics) and add Rust parity parity check; assert
    TS SQL path gone.
  - E2E: crash-recovery/orphan restore or transcript persistence smoke using
    invoke/list after saving; at minimum transcript event write/read round trip.
- Exit: guards, tsc, Rust tests, both E2E jobs.

### F06 â€” Rust settings store and legacy state import
- Status: `[x]` merged at 3a0337c after CI E2E run 52164407309 both jobs green (settings store + versioned import + commands; 86 core tests, 41 guards)
- Owner: RUST1 Â· Branch: `m/12-settings-store` Â· Depends: F03
- Scope:
  - `app_settings` typed API in `hyperly-core`: known keys + schema validation,
    defaults, get/set/reset, snapshot, `settings_get_all`, `settings_set`,
    `settings_clear_dead_letter_audio`, `state_import_legacy` idempotent
    versioned import.
  - Settings keys migrated: system prompt + selected prompt id, personal context
    + enabled, response settings, screenshot config, selected audio devices, VAD
    config, listen mode, capture behavior, quick actions, listen mic-with-system,
    shortcuts, vision overrides, `provider variables` (non-secret), selected
    provider ids. Keep theme/transparency/overlay size/cursor local for now;
    document `aec_enabled` decision (move or leave; if leave, expose in bootstrap).
  - Emit `settings-changed { key }`; add Rust `open_conversation_in_overlay`
    targeted event to replace localStorage hack.
  - Persist mic consent decision in Rust settings (key `mic_consent`) and
    `sync_mic_consent` on boot; keep localStorage copy only during transition.
  - Tests: schema validation, defaults, concurrent set, import idempotency,
    corrupted localStorage payload handling.
- Exit: Rust tests, guards, E2E green.

### F07 â€” Switch settings/prompts/context UI and cross-window sync to Rust
- Status: `[!]` blocked in review (OC2, `m/13-switch-settings` local `013364f`; origin `781bf8b`; CI 52191964010 failed focusDashboardWindow + provider-secrets loadData wipe; local commit adds Rust-known provider selection bridge). Documentor review findings R4 (raw AI/STT provider variables migrated to app_settings and deleted from localStorage before any production legacy provider import; f07 spec asserts raw STT key persists), R5 (mic consent localStorage deleted at boot while hasMicConsent reads only localStorage -> re-prompt every launch), R10 (side effects inside React updaters/duplicate prompt writes). Not mergeable until R4/R5/R10 are fixed, tests updated, and CI green on a rebased head. See PROGRESS.md review ledger.
- Owner: OC2 (new opencode worker 2) - Branch: `m/13-switch-settings` - Depends: F06 (reassigned from FE2)
- Scope:
  - `src/lib/rust/settings.ts` + bootstrap hook; replace direct localStorage
    reads/writes for migrated keys in `app.context`, `useSystemPrompts`,
    `useSettings`, `useSystemAudio`, `vad-config`, `shortcuts.storage`,
    personal-context/response-settings/screenshot storage, audio devices.
  - Boot legacy import reads old localStorage keys, calls Rust
    `state_import_legacy`, deletes keys only after success, sets marker. Tests
    cover every legacy key shape.
  - Cross-window sync via `settings-changed` events (no storage-event hack for
    migrated keys); dashboard opens selected conversation via Rust event.
  - Keep theme/transparency/overlay size/cursor in localStorage.
  - Update `context-freshness-check`, `mic-consent-check`, `mic-resolver-check`
    to new storage seams; add E2E: edit prompt/context, overlay next AI request
    reflects it after reload; mic consent persists across relaunch; settings
    survive restart.
- Exit: guards incl. updated, tsc, Rust tests, E2E both jobs.

### F08 â€” Rust prompt composer
- Status: `[x]` first slice complete â€” E2E run 52158946001 both jobs green; merged at ca279a2 (2026-12-28). Remaining: wire PromptComposer to the Rust settings store/gateway after F06/AI02
- Owner: RUST1 Â· Branch: `m/14-rust-prompt-composer` Â· Depends: F06
- Scope:
  - Move `composeEnhancedSystemPrompt` order into `hyperly-core::ai::prompt`:
    personal context (if enabled) -> base prompt (caller-supplied including
    Listen preset/knowledge) -> response length -> language -> markdown rules.
  - Rust reads settings at request time (freshness preserved). Expose
    `build_prompt(base, raw)` for gateway; unit tests for every length/language
    option and order.
  - Update `context-freshness-check`/`prompt-injection-check` at AI cutover
    (AI04); for now add Rust tests and keep TS composer for existing path.
- Exit: Rust tests, guards, E2E green.

---

## Phase 2 â€” AI provider and gateway cutover

### AI01 â€” AI provider store, keychain, origin binding, legacy AI import
- Status: `[x]` merged at ebd9997 after CI E2E run 52182800703 both jobs green (secret store OS keychain fail-closed, provider repo with origin binding, provider_list/get/save/delete/copy_secret/import_legacy, legacy AI import scrub; 121 core tests, 44 guards)
- Owner: RUST1 Â· Branch: `m/15-ai-provider-secrets` Â· Depends: F01, F02, F03, F06
- Scope:
  - `hyperly-core::secrets`: `SecretStore` trait; OS keyring implementation
    (Windows Credential Manager / macOS Keychain / Linux Secret Service via
    pinned `keyring` version; memory store for tests); fail-closed error if
    unavailable, never fallback to plaintext. Design key `hyperly:<profile>` +
    origin binding hash.
  - Provider repository: custom provider rows, kind ai/stt, structured
    templates, non-secret variables, hasSecret/secretMask/needsReentry; origin
    change invalidates secret unless new key supplied.
  - Commands: `provider_list/get/save/delete/copy_secret`; AI draft/saved save
    logic; no reveal command.
  - Legacy AI import: parse old `CUSTOM_AI_PROVIDERS` + `AI_PROVIDER_VARIABLES`
    + selected AI + BYOK; extract keys to keychain; classify curl templates via
    TS-normalized structured templates or Rust importer; idempotent; test all
    built-in AI templates, BYOK AI, literal/placeholder custom curl.
  - Tests: origin change clears secret; delete removes secret/row/vars/vision
    override/selected; copy uses injected clipboard trait in tests; legacy
    import no secret remains in exported state.
- Exit: Rust tests incl. keychain adapter unit/mock; guards, E2E green.

### AI02 â€” Rust AI gateway (chat stream, models, connection/vision probes)
- Status: `[x]` merged at `bc652b0` after CI 52189311294 both jobs green (gateway/template/models/probes; H01 ai-gateway spec active on OC3 `m/28-ai-gateway-e2e`). Review follow-ups open in PROGRESS R2/R9: cancellation does not abort non-streaming reads; vision wrong-answer message is unredacted; legacy connection probe ignores rendered template auth/URL variables; provider deletion does not tear down streaming sessions. Follow-ups must land before AI03/SEC01 final.
- Owner: RUST1 Â· Branch: `m/16-ai-gateway` (merged) Â· Depends: AI01, F01, F02, F08
- Scope:
  - `chat_start` with `tauri::ipc::Channel<ChatEvent>`; `chat_cancel` registry;
    compose system prompt from settings (F08); render structured template with
    content isolation; HTTP client factory with TLS verification, connect/idle
    timeouts, same-origin redirect policy, response-size caps, secret redaction.
  - SSE parser from core; non-streaming JSON path; error events typed; abort
    cancels body read. Preserve current behavior: `rawSystemPrompt`, images,
    missing variable errors, history ordering.
  - `models_list` (saved/draft) with shared registry descriptors; Gemini key in
    header not URL; timeout.
  - `provider_test_draft/saved` connection & streaming detection (reuse core
    policy); `provider_test_vision_draft/saved` using fixed red PNG and
    `rawSystemPrompt: true`.
  - Local loopback mock HTTP tests in Rust: streaming/chunks, trailing buffer,
    cancel, 401/500, timeout, redirect cross-origin rejection, key not in error,
    model list, vision red/unsupported.
- Exit: Rust tests, guards, E2E green.

### AI03 â€” Switch AI UI/context/hooks to Rust gateway + secrets
- Owner: FE2 Â· Branch: `m/17-switch-ai-gateway` Â· Depends: AI02, F07
- Scope:
  - `src/lib/rust/ai.ts` wrappers for `chat_start`/`chat_cancel`/models/probes;
    preserve `fetchAIResponse` async-iterable interface initially over Channel;
    `fetchProviderModels`, `testProviderVision`, connection tests use Rust.
  - Provider UI: BYOK and custom curl forms build structured templates (TS
    importer at config time), call `provider_save`; masked key input, replace
    key, copy via Rust, no reveal; selected AI provider/variables from Rust
    snapshot; remove AI keys from localStorage after import.
  - Remove/retire AI calls through `plugin-http`; keep STT until STT02.
  - E2E: mock server provider flow (discover models, Test connection, send Ask
    streaming + cancel, non-streaming, error), vision probe, key masked after
    restart, localStorage contains no key, cross-window prompt update reaches
    model request body.
- Exit: guards (some updated in AI04), tsc, Rust tests, both E2E jobs green;
  no AI localStorage secrets remain.

### AI04 â€” Remove legacy TS AI networking and port guards
- Owner: FE2 Â· Branch: `m/18-ai-legacy-removal` Â· Depends: AI03
- Scope:
  - Delete/replace legacy AI curl runtime pieces (`curl2Json` use in
    `ai-response`, `fetch-models` etc.); keep only config-time importer if
    needed by forms.
  - Update `byom-scope-check` (AI part; STT still until STT03),
    `stt-typed-result-check` (AI assertions now verify Rust gateway + TS
    adapter typed errors), `context-freshness-check` (now Rust composer),
    `vision-support-check`, `prompt-injection-check`; add `ai-gateway-check.ts`
    asserting no secret placeholders expand in user content via Rust tests and
    TS adapter.
  - Update README architecture notes if needed.
- Exit: guards, tsc, Rust, E2E green.

---

## Phase 3 â€” STT cutover

### STT01 â€” Rust STT service: provider store, batch HTTP, streaming config builder
- Status: `[x]` merged at `096a368` after CI 52187846834 both jobs green (STT batch/stream commands, registry builder, keychain origin binding, legacy STT import; 45 guards per worker report). Review blockers/follow-ups open in PROGRESS R1/R3: streaming origin-binding bypass and custom-draft secret loss; legacy STT import leaves secrets in query/header/json/stream fields and `stt_provider_variables`, with `needs_reentry` row hard-coded false; saved custom streaming cannot resolve its key. Must be fixed before STT02 wires the new streaming path and before SEC01 final.
- Owner: FE2 (freepi worker 2) - Branch: `m/19-stt-service` (merged) - Depends: F02, AI01, F08
- Scope:
  - Extend provider repository for STT custom profiles/BYOK/legacy curl â†’ structured
    batch template; STT secrets keychain + legacy STT import.
  - `stt_transcribe_batch` typed `SttResult`: built-in Groq, custom profile
    (existing `CustomBatchConfig`), legacy curl templates (form multipart field
    selection, JSON base64, binary); size cap; timeout; cancellation registry;
    Hinglish transliteration preserved; redaction everywhere.
  - `configure_stt_streaming` builds `SttStreamConfig` in Rust from shared
    registry + provider + non-secret variables (or draft for tests); channel
    enum; pass custom wire config safely; reuse existing streaming-stt engine
    with Q03 hardening.
  - `stt_test_batch_draft/saved`, `stt_test_stream_draft/saved`; keep
    `stt_test_sample_base64` and `transliterate_hinglish` compatibility commands.
  - Rust mock tests for multipart/JSON/binary, path arrays, errors, cancel;
    streaming config parity tests for six built-ins + custom.
- Exit: Rust tests, guards, E2E green.

### STT02 â€” Switch STT UI/audio hooks to Rust + remove HTTP plugin/capability
- Status: `[~]` slice 1 (typed `src/lib/rust/stt.ts` adapter only) **code review passed — NOT final CLEARED until Reviewer runs CI/E2E green on pushed head** on FE2 `m/20-switch-stt` @ `48d1621` (commits `27ccf33`, `48d1621`); slice 2a (batch runtime → Rust wrappers) on `m/33-stt-runtime-batch` @ `31a1608` **NOT CLEARED** (round-1 findings M33-1 prompt-drop regression, M33-2 custom language mode, M33-3 abort race; see PROGRESS); slice 2b (provider UI/plugin-http removal/guards/E2E) remains.
- Owner: FE2 Â· Branch: `m/20-switch-stt` Â· Depends: STT01, AI03
- Scope:
  - `src/lib/rust/stt.ts`; `fetchSTT` adapter invokes Rust batch command and
    returns existing `SttResult` union; custom batch test uses Rust;
    `useVoiceInput`/`useSystemAudio` queue behavior unchanged (durable, retries).
  - STT provider UI/forms/context switch to Rust provider summaries and
    variables; masked keys/copy/replace; migrate legacy STT secrets; remove
    STT localStorage secret maps/selected provider; `configure_stt_streaming`
    calls pass provider id/channel (no TS-built secret config); capability
    checks use Rust/shared registry metadata.
  - Remove `@tauri-apps/plugin-http` from TS imports/package and remove
    `http:default` from both capability files; update CSP? (SEC01 does final CSP
    but no HTTP left in TS; can tighten now or SEC01).
  - Update `byom-scope-check`, `stt-config-check`, `stt-typed-result-check`
    (typed result boundary), add E2E batch mock via command + provider restart;
    verify no STT key in localStorage.
  - Preserve the user-confirmed overlay transcription display invariant: separate
    blocks for User (microphone) and System (speaker), each growing as a
    paragraph as partials arrive until finalized. Finalization modes: AUTO mode
    grows until silence is detected (2 s); MANUAL mode grows until Stop is
    pressed; "Auto - On questions" mode sends question-shaped utterances
    immediately and holds the rest. Exactly one listener per channel; real-time
    partial cadence with no duplicates and no extra latency. Add/extend
    real-app E2E and guards so streaming/UI changes cannot regress it.
- Exit: guards, tsc, Rust, both E2E jobs green; no TS network plugin; overlay
  separate User/System blocks + single-listener/partial-cadence invariant
  covered.

### STT03 â€” Remove legacy STT TS runtime and finalize STT guards
- Owner: FE2 Â· Branch: `m/21-stt-legacy-removal` Â· Depends: STT02
- Scope:
  - Remove `stt-request.ts` runtime curl building / legacy `stt.function.ts`
    fetch path; keep registry adapters/tests as needed.
  - Finalize guard ports: `stt-config-check` drives shared registry +
    Rust `stt` module tests; `stt-typed-result-check` proves no error becomes
    content through Rust command/adapter; `byom-scope-check` fully asserts
    Rust-only egress + loopback BYOM policy.
  - E2E: custom STT batch test via mock server; streaming capability metadata
    UI path still renders.
- Exit: guards, tsc, Rust, both E2E green.

---

## Phase 4 â€” Security lockdown and cleanup

### SEC01 â€” Final capabilities/CSP/window authorization/dependency cleanup
- Status: `[~]` opener slice merged at 90776b8 (CI 52181305640 green); db/settings/provider/open-url window authorization merged at 6fd0690 (CI 52187623028 green); RUST1 AI/STT window-authz slice `m/30-sec01-ai-stt-authz` @ 00f591e (local; CI 52191889990 both jobs green per coordinator) awaiting review. Review finding R6: 17 commands covered but `feed_stt_streaming_audio`, `commit_stt_streaming`, `byok_test_connection`, `byok_test_streaming`, `custom_stt_batch`, `custom_stt_batch_test`, `custom_stt_stream_test`, `set_mic_consent`, and audio/capture/window/shortcut commands remain unguarded; no drift guard ties `generate_handler![]` to policy. Final capability/CSP/http removal remains after AI03/STT02 (R11).
- Owner: RUST1 (+ FE2 for opener callers) Â· Branch: `m/22-security-lockdown` (+ active `m/30-sec01-ai-stt-authz`)
  Â· Depends: F05, AI03, STT02
- Scope:
  - Confirm both capability files no longer grant `http:default`, `sql:*`,
    `shell:allow-open`, `opener:default`, and no JS plugin imports remain.
  - Replace remaining `openUrl` TS calls with Rust `open_external_url` command
    (scheme allowlist + sender-window check); remove `@tauri-apps/plugin-opener`
    JS dep; keep Cargo plugins only where Rust uses them (shell for OS settings,
    opener optional).
  - Add per-window command authorization helper in Tauri command layer; tests
    for pure policy; apply to provider/chat/db/settings/open-url commands.
  - CSP production: `connect-src 'self' ipc: http://ipc.localhost` (no https/
    localhost/ws); keep devCsp for Vite HMR; evaluate `img-src https:` remote
    Markdown images and mitigate/document.
  - Extend `rust-boundary-check.ts`: no TS imports of plugin-http/sql/opener;
    no forbidden capability grants; CSP connect-src restricted; no raw SQL
    strings in TS for app DB; no secret localStorage keys.
  - Remove unused JS deps from `package.json`; update lockfile.
- Exit: guards, tsc, Rust, both E2E jobs; manual capability audit recorded.

### SEC02 â€” Data retention and clipboard/secret hygiene controls
- Status: `[~]` R8 fix reviewed and **CLEARED (Documentor, 2026-12-28)** on `m/23-retention-security` @ `afb901e` (merged integration `3c1ce66` at `49d864f`; local, not pushed; OC1 paused by user). Dead-letter overflow cap is orphan-only; `delete_conversation`/`delete_all_conversations` remove conversation-owned dead-letter audio in-transaction; tests + E2E seed/count + UI copy + PLAN decision updated; R3 test alignment accepted. Remaining before merge: push + CI green on the branch (and harness fix re-verified in CI). Residual note: startup retention covered by unit/guard tests only, no real-app boot assertion.
- Owner: OC1 (oc worker 1, after SEC01 opener slice; RUST1 keeps AI02/SEC01) - Branch: `m/23-retention-security` - Depends: F05, AI01, STT01 (non-STT slice can land now)
- Scope:
  - Rust startup retention task + explicit `settings_clear_dead_letter_audio`
    command; UI control in Settings/Audio for clearing dead-letter audio.
  - Verify dead-letter audio cap/retention in Rust; tests.
  - Clipboard copy command uses injected trait; e2e/unit checks deletion on
    provider removal and copy without reveal.
  - Review log redaction across all commands; add tests with fake secrets in
    error bodies/URLs.
- Exit: Rust tests, guards, E2E.

### V01 â€” Final verification and milestone PR
- Owner: Coordinator Â· Branch: `migration/rust-native` Â· Depends: all above
- Scope:
  - Full `npm run guards`, `npx tsc --noEmit`, `cargo test` all workspace
    members, `npm audit --omit=dev`, build frontend, build Tauri debug, E2E both
    jobs on GitHub integration branch; check artifacts.
  - Update README / SECURITY / architecture docs; update `graphify update .` if
    graph file is tracked/appropriate.
  - Open milestone PR `migration/rust-native` -> `main` for user approval. Do
    not merge without user confirmation.
- Exit: all checks green and milestone PR prepared.
---

## Post-migration backlog (Windows-only v1)

### OCR01 — Overlay screen OCR (backlog, after core Rust migration)
- Status: `[~]` OCR01 slice 1 on FE2 `m/32-ocr-screen-scan` @ `899ec01` from `0c41c21` (Rust screen-OCR core, `ocr_scan_screen` command, TS wrapper) — **code review passed — NOT final CLEARED until Reviewer runs CI/E2E green on pushed head**; M32-1 (WinRT MTA init) and M32-2 (i32 dimension bounds) fixed in `899ec01`. No UI/shortcut wiring yet. Remaining slices (shortcut/overlay button, Ask/Listen prompt/attachment parity, E2E/guards, docs) are backlog after core migration; Windows-only v1.
- Owner: FE2 (slice 1) · Branch: `m/32-ocr-screen-scan` · Depends: core migration complete (F/AI/STT/SEC/V01); existing screenshot lifecycle/attachment path, shortcut registration, and overlay UI.
- Scope:
  - Add the overlay-screen-OCR action in two places: global overlay shortcut `Ctrl+Shift+O` (via existing shortcut registration; no conflict with configured shortcuts; default binding documented in shortcuts UI/config) and a small overlay button that triggers the same action. Both paths use one shared Rust/TS handler.
  - Capture the screen on the monitor under the overlay in memory only:
    - no screenshot file written to disk, no clipboard write, no focus change, no visible window/flash; overlay stealth/always-on-top behavior unchanged.
    - Capture the monitor containing/under the overlay window (same monitor-selection logic as screenshots); keep pixels in an in-memory buffer for OCR only.
  - Run local English OCR:
    - prefer `Windows.Media.Ocr` through the `windows` crate (WinRT) on Windows; no network/cloud OCR; local-only privacy.
    - injectable OCR engine/trait so unit tests and E2E can use a deterministic mock; Windows CI exercises real OCR availability/errors (missing language pack/engine unavailable) with a clear non-crashing error.
    - Windows-only v1: non-Windows builds hide/disable the action or compile-gate it; document limitation.
  - Text lifecycle/path parity with screenshots: OCR text follows the SAME lifecycle/path as screenshots — wherever screenshots live (attachment/store/retention/cleanup/context plumbing), OCR text lives there too; do not create a divergent OCR-only store. Audit the current screenshot path first and record it in the task notes.
  - Ask mode: append OCR text to the system prompt with the fixed instruction exactly `Analyze this from screen` (no additional wording/format changes unless the existing screenshot path requires it).
  - Listen mode: attach OCR text to each transcription like a `.txt` attachment, using the same attachment semantics/lifecycle as txt attachments; do not replace or merge User/System transcript blocks.
  - Add guards/tests for privacy and non-interference: no temp file creation, no clipboard write, no foreground/focus change, no visible window, local-only OCR; plus tests for shortcut and overlay button parity, mock OCR output, Ask prompt exact instruction, Listen txt-attachment behavior, screenshot-path parity, and failure handling.
- Exit: Windows CI/E2E verifies shortcut + overlay button, memory-only capture (no temp file/clipboard/focus change/visible window), injectable/local OCR, exact Ask instruction, Listen txt attachment, screenshot lifecycle parity, privacy/local-only guard; unit tests/guards/tsc/Rust/E2E green; docs updated. No core migration branch waits on OCR01.

---

## Review follow-up ledger (Documentor, 2026-12-28)

All open unless marked CLEARED; routed by coordinator/Orchestrator after worker hold lifted. Evidence and required tests are in PROGRESS.md §Review findings ledger. Do not clear/merge a branch that owns an open item below.

**Wave-1 assignments (2026-12-28, Orchestrator; tracked, not assigned by Documentor):**
- OC2 `m/13-switch-settings`: R4/R5/R10 (paused by user).
- RUST1 `m/31-security-hardening` from `3c1ce66`: R1/R2/R3 + R9 — review round 2 findings M31-1..M31-6 in PROGRESS; not cleared.
- OC1 `m/23-retention-security`: R8 (+ R3 test alignment, keep harness commits) — **CLEARED** at `afb901e` pending push+CI; paused by user.
- FE2 `m/29-stt-service-e2e`: R7 — reviewed and CLEARED on `0810548`; CI/merge awaits m/23 harness fix.
- FE2 `m/32-ocr-screen-scan` @ `899ec01`: OCR01 slice 1 — code review passed, NOT final CLEARED until Reviewer runs CI/E2E green on pushed head (M32-1/M32-2 fixed in `899ec01`; slice-2 items: capture-vs-overlay pixels, en-US fallback, command/capture E2E).
- OC3 `m/28-ai-gateway-e2e`: merge integration + review-ready — code review passed conditional on M31-5 alignment + harness cleanup; paused by user.

| ID | Severity | Blocking owner(s) / branch(es) | Required follow-up |
|---|---|---|---|
| R1 | Critical | STT01 (merged) / STT02, FE2 H01 | Fix STT streaming saved-secret origin verification, draft/baseUrl repoint, custom-draft key injection, origin-change invalidation/needs_reentry, per-endpoint binding; tests + E2E. |
| R2 | Critical | AI01 (merged) / AI03 | Bind AI secret to rendered concrete origin; reject variable-controlled origin or verify binding on read; check provider kind; fix connection/vision probe assumptions; tests. |
| R3 | Critical | AI01/STT01 merged; SEC02 OC1 `m/23` | Scrub legacy URL/header/body/STT query/header/json/stream secrets; rewrite `stt_provider_variables`; flag needs_reentry on unresolved/missing key; tests. |
| R4 | Critical | F07 OC2 `m/13` | Stop migrating/deleting raw AI/STT provider variables/selected IDs before legacy import; filter secrets; wire verify-before-delete provider import order; fix f07 spec assertion. |
| R5 | High | F07 OC2 `m/13` | Rehydrate mic consent UI gate after boot/reload from Rust; add reload E2E; keep denial/clear behavior. |
| R6 | High | SEC01 RUST1 `m/30` / `m/31` / final SEC01 | Cover or explicitly hand off remaining AI/STT/network/session commands + `set_mic_consent`; add new `stt_clear_legacy_import_marker` to STT policy; add `generate_handler![]` vs policy drift guard; define per-window lifecycle command policy (wings/capture overlays). |
| R7 | Medium | H01 FE2 `m/29` | **CLEARED (2026-12-28)** on `0810548`: stored-key endpoint override rejected before keychain lookup; transient loopback E2E; marker reset command/tests; R7 code review passed. Not merged/CI yet: awaits m/23 harness fix; new clear-marker command must join R6 policy before SEC01 final. |
| R8 | Medium | SEC02 OC1 `m/23` | **code review passed** on `afb901e` (NOT final CLEARED until Reviewer runs CI/E2E green on pushed head; OC1 paused): orphan-only dead-letter cap; conversation/delete-all remove owned dead-letter audio in-transaction with tests; E2E seeds + asserts cleared DB; UI copy/decision recorded in PLAN. Residual: startup retention has unit/guard coverage only. |
| R9 | Medium | AI02 merged / AI03, RUST1 `m/31` | Cancellation-aware non-stream requests/read; redact vision wrong-answer message; fix custom-template connection probe; tear down streaming sessions on provider delete; kind checks; tests. **m/31 round-2:** M31-5 blocks (test_resolved drops model discovery, breaking AI02 contract + m/28 spec); keep discovery + rendered-template probe. Vision-capability precedence is follow-up, not required for R9 closure. |
| R10 | Medium | F07 OC2 `m/13` | Remove side effects from React state updaters/duplicate prompt writes; verify rapid same-key write rollback; complete provider definition parity before relying on synthetic ids. |
| R11 | Release blocker | AI03, STT02, SEC01 final, V01 | Remove `http:default`/plugin-http TS paths/localStorage secrets/CSP exceptions; update rust-boundary-check; update README/SECURITY/architecture docs. |
| R12 | Tracking | Documentor/Orchestrator | Keep TASKS/PROGRESS ledger current (this commit); add ADR convention/decision record and V01 docs pass; no new documentation gaps left unobserved. |