# Hyperly Rust-Native Migration Plan

Status: planning / execution baseline
Integration branch: `migration/rust-native` (branched from `main` at `3801edc`)
Coordinator: OpenCoder surface `surf-c1c15be1-7954-4120-a269-a0b4ed335d3d`
Workers: RUST1 surface `surf-bc93c1dd-facd-4ffb-aede-2fc34a7c5f77`, FE2 surface `surf-4e3f8325-548e-4d0c-ac22-43c4b97951be`

> `main` is the user's running build. Nothing in this plan is merged to `main`
> until a milestone PR is explicitly approved. All work happens on task branches
> cut from `migration/rust-native` and is verified by local guards, Rust tests,
> and the real-app GitHub E2E workflow before it is merged into the integration
> branch.

---

## 1. Baseline (verified on `main` at `3801edc`)

| Check | Result |
|---|---|
| `npm run guards` | PASS — all 34 guards |
| `npx tsc --noEmit` | PASS |
| `cargo test --manifest-path src-tauri/Cargo.toml --locked` | PASS — 11 tests + doc-test |
| `streaming-stt` crate tests | Run in desktop E2E workflow (`cargo test -p streaming-stt --locked`) |
| Desktop E2E | Existing specs: `e2e/test/smoke.spec.ts`, `e2e/test/providers.spec.ts`; `workflow_dispatch` on `desktop-e2e.yml` can run any pushed branch |

The old graphify graph was built at `420bcf77`, while HEAD is `3801edc`. It was
used only as a map; every finding below was verified from source.

---

## 2. Goals, non-goals, and invariants

### Goals

1. Move the trusted domain core to Rust: secrets, provider configuration,
   outbound networking, prompt assembly, persistence, transcript retention,
   model discovery, and STT batch/stream session configuration.
2. Leave TypeScript as a thin presentation + real-time browser-audio client:
   React UI, Markdown, animations/themes, Web Audio/AEC/VAD/worklets, and file
   pickers.
3. Close proven logical gaps and security defects in small, independently
   green branches.
4. Make every migration slice test-driven and verified by the real Windows app
   E2E suite on GitHub Actions.
5. Keep all existing user-visible behavior unless a deliberate security/product
   change is recorded here (see "Product decisions").

### Non-goals

- Rewriting React/UI in Rust (a webview still needs HTML/CSS/JS).
- Replacing the bundled browser VAD/ONNX/LocalVQE runtime with native audio.
- Moving purely cosmetic presentation state (`theme`, `transparency`,
  `overlay_size`, cursor appearance) out of the WebView.
- Encrypting the entire SQLite history database (documented residual risk;
  secrets are protected in the OS credential store and SQLite is no longer
  exposed to the WebView).

### Invariants that must stay green after every task

- One capture owner at a time; no microphone without consent; no capture
  auto-start; Space scoping; `appliedProcessing` remains measured, never
  claimed.
- Honest transcript labels: channel is `User`/`System`; `speaker_label` remains
  `NULL` unless identity is known.
- Listen transcript display (confirmed by user 2026-12-28): the overlay shows
  **separate blocks** for User (microphone) and System (speaker) transcriptions;
  each block grows as a paragraph as partials arrive until it is finalized.
  Finalization modes: **AUTO** keeps growing until silence is detected (2 s);
  **MANUAL** keeps growing until Stop is pressed; **Auto - On questions** sends
  question-shaped utterances immediately and holds the rest. Preserve exactly
  one listener per channel and the real-time partial cadence (no duplicate
  listeners/duplicate text, no added latency). STT02/UI tasks and E2E coverage
  must protect this behavior.
- Core-area preservation (user clarification 2026-12-28): AEC/GTCRN echo
  cancellation, overlay/dashboard stealth + focus invariance, custom AI/STT
  provider configs (6 streaming providers + 1 batch Groq + Hinglish +
  tri-state listen modes), and near-real-time partial transcription with a
  single listener per channel are **not a blanket code freeze**. The migration
  may move them to Rust where feasible, but the exact intended
  workflow/outcome, latency, and accuracy must be preserved and verified by
  guards/E2E.
- One in-flight AI turn per session; Stop cancels and partial answers are never
  published.
- Speech blocks are durable before transcription, retried, and dead-lettered
  with audio intact; orphan retention is 90 days. Conversation-owned transcript
  events are kept forever; conversation-owned dead-letter audio is kept until
  its conversation is deleted. The dead-letter overflow cap (20) applies only
  to unsaved orphan rows (decision recorded 2026-12-28, R8); the explicit Audio
  Settings clear command removes all dead-letter audio.
- Prompt order: personal context -> base prompt (including Listen mode preset
  and knowledge) -> response length -> language -> markdown rules.
- Existing guards are never weakened or deleted. When ownership moves, the
  invariant is ported to tests of the new owner and the old guard is updated to
  assert the new boundary with a comment.

### Product decisions made by this plan

1. **API keys become write-only from the WebView.** After the keychain
   migration, the UI shows a masked indicator and allows replacing the key and
   copying it to the OS clipboard through a Rust command. The old "Show API
   key" eye control is removed: returning a stored secret to JS recreates the
   vulnerability we are fixing. Copy remains (Rust writes clipboard directly).
2. **Secret is bound to the provider origin.** Changing a provider's scheme,
   host, or port invalidates the stored secret; the user must re-enter it.
   This prevents a compromised WebView from repointing an existing provider at
   an attacker URL and harvesting its key.
3. **Non-loopback plaintext HTTP is opt-in.** HTTPS and WebSocket-over-TLS are
   allowed anywhere; `http://` / `ws://` are allowed without a flag only for
   loopback (`localhost`, `127.0.0.1`, `[::1]`). Private/LAN HTTP requires an
   explicit per-provider "Allow insecure HTTP" flag; public plaintext HTTP is
   rejected. `wss://`/`https://` are always verified with OS TLS roots.
4. **Rust is the only networking + SQLite boundary.** Once migrated, remove
   `http:default`, `sql:default`/`sql:allow-execute`, `shell:allow-open`, and JS
   plugin HTTP/SQL/opener dependencies; production CSP `connect-src` is reduced
   to self + IPC.
5. **Overlay ambient glass is a real CSS material, not an OS feature.**
   Acrylic/`window-vibrancy` was removed in `1945870` because it never showed,
   and an embedded-GPU machine must not depend on OS blur. That left the overlay
   with only a tint and no visible glass design: the overlay has no aurora /
   ambient backdrop (the dashboard does), the light theme overrides the shell to
   a near-opaque white sheet that ignores transparency, and the CSS still claims
   `glass-os` is confirmed by Rust. G01 implements a visible, deterministic
   layered ambient-glass surface for the overlay in both themes, wired to the
   Ambient Glass toggle and Transparency slider, and removes every stale OS
   acrylic claim.

### Post-migration backlog (Windows-only v1)

- **OCR01 — Overlay screen OCR** (backlog, after core Rust migration): overlay
  shortcut `Ctrl+Shift+O` plus a small overlay button captures the monitor
  under the overlay in memory only (no screenshot file, clipboard, focus change
  or visible window; overlay stealth unchanged), runs local English OCR
  (prefer `Windows.Media.Ocr` via the `windows` crate, injectable engine for
  tests), and sends the text through the same lifecycle/path as screenshots.
  Ask mode appends it to the system prompt with the fixed instruction
  `Analyze this from screen`; Listen mode attaches it with each transcription
  like a txt attachment. Local-only privacy; guards for no temp file and no
  focus change. Full task scope/exit criteria are in `TASKS.md` OCR01.

---

## 3. Target architecture

### 3.1 Ownership split

| Domain | Rust (`hyperly-core` + Tauri command layer) | TypeScript (WebView) |
|---|---|---|
| Secrets | OS credential store; origin-bound secret refs; masked metadata; copy-to-clipboard | Key entry, masked indicator, call copy/save commands |
| Providers | Built-in + custom registry, structured request templates, validation, model discovery, connection/stream/vision probes | Forms, provider cards, selection UI |
| AI requests | Prompt composition, template rendering, HTTP/SSE/JSON, cancellation, timeouts, redirects, size caps, typed errors | Thin `chat_start` wrapper; render deltas; stop button |
| Persistence | SQLite repositories, transactions, legacy import, transcript events, dead-letter retention/pruning | Query commands; render results |
| Settings | Non-secret settings store (`app_settings`), schema validation, cross-window change events | UI state; bootstrap from Rust; cosmetic prefs stay local |
| STT | Registry, batch HTTP, streaming config builder, streaming session manager, Hinglish transliteration | Capture/VAD/AEC/audio worklets; call batch/stream commands; live UI |
| Prompt/domain policies | Prompt composer, URL policy, JSON path, SSE parser, transcript projection, retention | Real-time utterance policy, echo strip/dedup, capture ownership, UI state |
| OS/window/audio/capture/shortcuts | Existing modules hardened; typed errors; window authorization | UI calls existing commands |

### 3.2 Rust workspace layout

```
src-tauri/
  Cargo.toml                     workspace = [".", "streaming-stt", "app-core"]
  app-core/                      crate `hyperly-core` (Tauri-free; fast cargo tests)
    src/lib.rs
    src/error.rs                 AppError { code, message }, ErrorCode enum
    src/net/url_policy.rs        scheme/host/private-http rules; same-origin redirect policy
    src/net/redact.rs            redact known secrets, body snippets, URLs
    src/template/                structured ProviderTemplate, literal renderer,
                                 content isolation, image/text insertion
    src/json_path.rs             JS getByPath parity: a.b[0].c / a.0.c
    src/sse.rs                   buffered SSE parser incl. trailing line, multiline data
    src/registry/                AI + STT registry data loaders (shared JSON source)
    src/db/                      sqlx repositories; migrations; legacy import
    src/secrets/                 SecretStore trait + OS keyring impl + test memory store
    src/providers/               provider config, validation, origin binding
    src/ai/                      prompt composer, chat gateway, models, probes
    src/stt/                     batch executors, streaming config builder (no dependency on streaming-stt) (streaming-stt may depend on hyperly-core)
    src/transcripts/             events, dead letters, retention
    src/settings/                app_settings validation + event keys
  src/
    lib.rs                       builder, plugin registration, generate_handler only
    commands/                    thin #[tauri::command] adapters per domain
    db/                          existing migration list + legacy copy path
    window.rs, capture.rs, shortcuts.rs, speaker/, mic_permission.rs, win_activation.rs
    byok.rs, custom_stt.rs, stt_stream.rs (retired or thin wrappers after migration)
  streaming-stt/                 existing Tauri-free WebSocket engine (kept; hardened)
  shared/
    ai-providers.json            single source for built-in AI provider metadata/templates
    stt-providers.json           single source for STT providers/models/languages
    model-list-overrides.json    data descriptors replacing TS function overrides
```

**Database access:** `tauri-plugin-sql` stays registered in Rust for DB preload
and the existing migration ledger. Its public managed state
`tauri_plugin_sql::DbInstances` exposes `DbPool::Sqlite(Pool<Sqlite>)`, so Rust
repositories borrow that pool directly instead of opening a second connection.
The JS `sql` capability is removed once all TS SQL callers are gone.

**Tests:** business logic lives in `hyperly-core` so `cargo test -p hyperly-core`
runs without WebView2 (same pattern as `streaming-stt`). Rust unit tests use
temp SQLite files and a local loopback HTTP/WS mock. Tauri command files stay
thin and are covered by real-app E2E.

### 3.3 Command / event boundary (target)

All Tauri-facing DTOs use `#[serde(rename_all = "camelCase")]`; the DB layer
keeps snake_case columns. Errors become structured `AppError` values.

**State / providers**
- `app_bootstrap() -> Bootstrap` — non-secret settings snapshot, custom provider
  summaries, selected ids, built-in registry revision.
- `state_import_legacy(payload: LegacyStateImport) -> ImportReport` — idempotent
  one-time import from the old localStorage shape (providers, non-secret
  variables, settings, secrets into keychain, legacy `chat_history`).
- `settings_get_all() -> SettingsSnapshot`
- `settings_set(key: String, value: serde_json::Value) -> SettingsSnapshot` —
  validates known keys; emits `settings-changed` `{ key }`.
- `settings_reset(key)`; `settings_clear_dead_letter_audio()`.

**Providers**
- `provider_list() -> Vec<ProviderSummary>` (built-ins + saved custom; includes
  `hasSecret`, `secretMask`, `needsReentry`, no raw secret/template secrets).
- `provider_get(id) -> ProviderDetail` (no secret).
- `provider_save(input: ProviderSaveInput) -> ProviderSummary` — transient
  optional `apiKey`; origin changes require re-entry.
- `provider_delete(id) -> ()` — clears row, secret, variable map, vision
  overrides, selected id, and tears down STT streaming sessions when relevant.
- `provider_copy_secret(id) -> bool` — Rust-only clipboard write.
- `provider_test_draft(input)` / `provider_test_saved(id)` — connection probe.
- `provider_test_streaming_draft(input)` / `provider_test_saved_streaming(id)`.
- `provider_test_vision_draft(input)` / `provider_test_vision_saved(id, variables)`.

**AI gateway**
- `chat_start(request: ChatRequest, on_event: Channel<ChatEvent>) -> String`
  (request id) — Rust composes system prompt (or skips for `rawSystemPrompt`),
  renders structured template, opens HTTP/SSE, sends `Delta` / `Done` / `Error`
  events; enforces connect/idle timeouts, same-origin redirects, max response
  size; cancellation map populated before spawn.
- `chat_cancel(request_id: String) -> bool`.
- `models_list(provider_id: String) -> ModelListResult` and
  `models_list_draft(input)` — no key in URL; auth in header.
- Vision probe uses `chat_start` internally with the fixed red PNG and
  `rawSystemPrompt: true`.

**STT**
- `stt_transcribe_batch(request: SttBatchRequest) -> SttResult` with
  `requestId`, cancel via `stt_cancel_batch(requestId)`.
- `stt_test_batch_draft(...)` / `stt_test_saved(...)`.
- `configure_stt_streaming(provider_id: Option<String>, channel: ChannelId,
  draft: Option<SttStreamDraft>, variables: Option<Map>)` — builds config in
  Rust; `channel` is enum-validated (`system` | `microphone`); input size cap.
- Keep `feed_stt_streaming_audio`, `commit_stt_streaming`,
  `custom_stt_stream_test`, `stt_test_sample_base64`,
  `transliterate_hinglish` (compat), with hardening.

**Persistence**
- `system_prompts_list/create/update/delete`
- `conversations_list/get/create/update/save/delete/delete_all`
- `transcript_add_event/list_events/list_recent_orphans/add_dead_letter/list_dead_letters/prune_orphans/count_events`
- `open_external_url(url)` — scheme allowlist (`https`, `http`, `mailto`, `tel`),
  sender-window allowlist.

**Cross-window**
- `settings-changed` event with key only (windows refetch).
- `conversation-open` event to `main` (replaces `hyperly-conversation-selected`
  localStorage storage-event hack).
- Existing capture/audio/window events unchanged.

**Window authorization:** thin command layer checks the caller window label.
Main overlay + dashboard may call provider/chat/settings/db commands; capture
overlays may only call capture overlay commands; history/library wings only
their allowed read/close commands. Helper in `commands/auth.rs` with pure
tested policy.

### 3.4 Provider request template (structured, no runtime curl)

TS parses a user-pasted curl once, at configuration time, into:

```json
{
  "method": "POST",
  "url": "https://api.example.com/v1/chat/completions",
  "headers": { "Authorization": "Bearer {{API_KEY}}", "Content-Type": "application/json" },
  "body": { "model": "{{MODEL}}", "messages": [ ...template with {{SYSTEM_PROMPT}}, {{TEXT}}, {{IMAGE}}... ] },
  "responseContentPath": "choices[0].message.content",
  "streaming": true
}
```

Rust validates and stores it; runtime never sees a curl string. Rules:
- Provider variables substitute only in URL/headers/body template fields, using
  literal replacement. User text, history, system prompt and images are inserted
  as data **after** variable substitution and are never scanned for `{{...}}`.
- `{{IMAGE}}` parts are expanded per supplied image; zero images remove the
  image part; image capability resolution matches today's precedence (explicit
  `supportsImages` > per-model override > template image slot).
- Message key discovery keeps `messages`, `contents`, `conversation`, `history`;
  prefix/suffix template messages are preserved.
- Missing required variables fail before any network request.
- JSON path supports dotted keys, numeric segments and brackets (`a.b[0].c`).

For legacy stored custom providers (including literal keys in old curl
strings), the importer:
1. extracts keys from known `byok`/`customStt` secret fields and from common
   auth headers/query keys (`Authorization`, `x-api-key`, `api-key`, `key`)
   into the keychain;
2. rewrites the template to `{{API_KEY}}`;
3. if a secret cannot be safely identified (unknown body/header location),
   flags the provider `needsReentry` and stores it without the raw template
   until the user re-enters it. No legacy secret stays in SQLite or
   localStorage after migration.

---

## 4. Deep inspection findings

> Live branch-level review findings (R1-R12, 2026-12-28) and clearance state are tracked in [`PROGRESS.md`](./PROGRESS.md) and [`TASKS.md`](./TASKS.md). The findings below are the original planning baseline; R-items record gaps found during implementation review and must be closed or explicitly accepted before V01.

### 4.1 Feature and ownership map

| Feature | Current TS sources | Current Rust / native | Migration target |
|---|---|---|---|
| Ask overlay | `pages/app`, `useCompletion`, `useChatCompletion`, `useVoiceInput`, `useMicSttStream` | capture, mic permission, audio commands | TS UI + audio; Rust AI/DB/prompt |
| Listen | `pages/app/components/speech`, `useSystemAudio` (~2980 lines), `useKnowledge`, AEC/mic libs, transcript store, speech queue | system capture/VAD, streaming STT, AEC reference, windows, whisper | TS audio/UI/echo policy; Rust STT/DB/settings |
| Mic consent | `mic-consent.ts`, `MicConsentDialog` | `mic_permission.rs` process flag | Keep + persist consent decision in Rust settings, reassert at boot |
| Providers / BYOK / custom STT | `app.context`, `useSettings`, provider forms, storage helpers, `byok.ts`, `stt.models.ts`, `stt-request.ts`, `fetch-models`, `vision-probe` | `byok.rs`, `custom_stt.rs`, streaming STT | Rust registry/store/keychain/network; TS forms |
| Chats / history / wings | `pages/chats`, `useHistory`, `chat-history.action.ts`, `HistoryWing` | window management | Rust repositories + typed commands |
| System prompts | `pages/system-prompts`, `useSystemPrompts`, `system-prompt.action.ts` | DB migrations | Rust repository; effective prompt setting |
| Personal context / response style | `PersonalContext`, `pages/responses`, storage helpers, prompt builder/composer | — | Rust settings + prompt composer |
| Audio settings / VAD / AEC | `pages/audio`, `vad-config.ts`, `audio-context`, `aec/*` | `speaker/*`, `update_vad_config` | TS AEC/VAD/audio; Rust settings store for preferences |
| Shortcuts | `pages/shortcuts`, `useGlobalShortcuts`, shortcuts storage | `shortcuts.rs` | Rust settings store; existing registration/events |
| Screenshots | `pages/screenshot`, `Overlay.tsx`, capture hooks | `capture.rs` | Keep; harden capture unwraps/clipboard-safe |
| Settings / theme / glass | settings pages, theme context, `customizable.storage.ts`, `GlassBackdrop` | window icon/always-on-top commands | Rust settings for business prefs; CSS/local pref for theme/glass |
| Library / knowledge | `useKnowledge`, `LibraryWing`, `HistoryWing` | wing windows | Keep in-memory browser file reading; text sent in ChatRequest |
| Model discovery | `fetch-models.function.ts`, `useSettings`, overrides in `ai-providers.constants.ts` | discovery helper in `byok.rs` | Rust gateway + shared registry data |
| Vision probe | `vision-probe.ts`, provider vision UI | — | Rust probe command + settings override store |
| E2E / guards | `e2e/test/*`, `scripts/*` | CI workflows | Expand mock-server E2E harness; port guard invariants to Rust owners |

### 4.2 Proven logical gaps and fixes

| ID | Where | Defect / gap | Fix task |
|---|---|---|---|
| L1 | `byok.rs::discovery_urls` vs `probe_model`; `byok.ts` | Probe URLs mis-join `/v1`: base without `/v1` fails AI probe; base ending `/v1` duplicates `/v1` for STT probe; `kind` compared case-sensitively | Q03 / AI02 |
| L2 | `CustomProviderList.tsx:51` + `lib.rs:73` | `configure_stt_streaming` called without required `channel`; error swallowed; live STT session survives provider delete; AI delete also triggers it | Q02 |
| L3 | `app.context.tsx:254-260,383-404` | Saved custom STT selection resolved against stale `customSttProviders` state (first-mount empty) -> lost; storage listener closes over first render `loadData` | Q02 / F07 |
| L4 | Provider storage helpers | Deleting provider leaves selected id, variable maps, vision overrides, and (for BYOK) duplicate key copies behind; loadData resurrects deleted selection | Q02 |
| L5 | `ai-response.function.ts:132` + `common.function.ts` | `deepVariableReplacer` runs over full body after user/history insertion -> `{{API_KEY}}` typed or stored expands to secret; JS `String.replace` treats `$` in values specially | Q04 / AI02 |
| L6 | `ai-response.function.ts` SSE loop | Final buffered `data:` line without trailing newline is dropped; last token can be lost | Q04 / AI02 |
| L7 | `ai-providers.constants.ts` Gemini override / `fetch-models` | API key embedded in query URL (`?key=`); only lowercase `api_key` read; no timeout; no same-origin redirect policy | Q04 / AI02 |
| L8 | `byok.rs::probe_model` / custom STT | STT `http://` policy stricter than BYOK; redirects followed; no redaction in BYOK errors; custom STT JSON parse/body errors not redacted; typed error gap | Q03 / F01 / AI02 |
| L9 | `custom_stt.rs::get_path_string` | Path parser does not support array indices/brackets (`results[0].transcript`) | Q03 / F01 |
| L10 | `custom_stt.rs` template substitution | Placeholder values inserted raw into JSON/headers; model/language with quotes can break/inject JSON body; header names/values unchecked; URL userinfo accepted | Q03 / STT01 |
| L11 | streaming-stt `lib.rs` / `adapters.rs` | `ws://` restriction only applied for `custom`; built-ins accept remote plaintext `http://`; protocol sniff uses `base_url.contains("openai.com")` (spoofable); connect errors can expose URL/key; `detect_streaming_support` may report supported on immediate init rejection | Q03 / F01 / STT01 |
| L12 | `lib.rs` streaming commands | `channel` accepts any string key; `feed_stt_streaming_audio` bytes unbounded | Q03 / STT01 |
| L13 | `ai-response.function.ts` / `fetch-models.function.ts` | `fetchAIResponse`/`fetch-models` have no explicit timeouts; Listen request can hang until socket timeout; probe/vision rely on UI timers | AI02 |
| L14 | `db/main.rs::migrate_legacy_database` | Raw `fs::copy` while legacy app may run (torn DB); writes one-shot marker even if WAL/SHM copy fails; marker write non-atomic | F03 |
| L15 | `createConversation` / `updateConversation` / `deleteAllConversations` | Manual rollback/restore instead of real SQLite transactions; partial writes possible on crash | F03 |
| L16 | `handle-app-icon-on-hide/show` | TS listens, Rust never emits; icon visibility follow-up on toggle is dead | Q03 / F06 |
| L17 | `Overlay.tsx` vs `capture.rs::close_overlay_window` | FE sends `{ reason }`; Rust command takes no arg | Q03 |
| L18 | Cross-window state | `hyperly-conversation-selected` localStorage storage-event hack; storage sync covers only 10 keys; duplicate shortcut sync in `useApp` and `app.context` | F06 / F07 / Q02 |
| L19 | Dead / stale surfaces | Uncalled commands (`manual_stop_continuous`, `get_vad_config`, `get_audio_sample_rate`, `get_input_devices`, `toggle_dashboard`; `overlay_surface_state` is KEPT for E2E); `SYSTEM_AUDIO_CONTEXT` / `SettingsPanel` unused legacy context; doc drift on overlay glass and `microphone.ts`; dead `registerInputRef`; empty `colorable` return; `useWindow` missing disposal; `manual-stop-continuous` guard pins a dead path | Q05 / Q06 |
| L20 | `common.function.ts::extractVariables` | returns keys lowercased but `replace(/_/g,"_")` no-op; callers assume uppercase conversions in places; variable casing conventions are implicit | F01 / AI03 |
| L21 | `mic-consent.ts` | Consent flag is process state and any WebView can invoke `set_mic_consent`; storage stays localStorage, so clearing profile or a second window resets UX incorrectly | F06 / SEC01 |
| L22 | Vision/system prompt/Listen prompt sites | Prompt composition and retrieval happen in TS at request time, spread across `fetchAIResponse` callers; Listen mode preset/knowledge concatenation duplicated at 4 call sites | F08 |
| L23 | `useSettings` variables effect | Depends only on selected provider id, not definition/variables; stale variable list after provider reload/model change | Q02 / AI03 |
| L24 | `useWindow.ts` | Focus listener async setup has no cancellation; can leak listener if unmounted before promise resolves | Q02 |
| L25 | `common.function.ts::setByPath` | Unused but prototype-unsafe setter; delete or guard if not needed | Q05 |
| L26 | `OverlayChrome.tsx`, `pages/app/index.tsx`, `global.css:208-340`, `global.css:1233-1250`, `theme.context.tsx` | **Overlay glass design never actually renders as glass.** The overlay renders no `GlassBackdrop`/aurora layer and has no CSS backdrop sampling, so there is no visible frost/refraction. Light theme hard-overrides the shell to `rgb(255 255 255 / 0.99)` and `.glass-os` to `0.94`, ignoring `--opacity`; the ambient-glass toggle is near-invisible. Dark `.glass-os` is only a gradient+alpha with no backdrop. Comments/types still claim `window-vibrancy`, `src-tauri/src/glass.rs`, Rust `overlay-glass-status`, and optimistic `glass-os` confirmation | G01 |
| L27 | `theme.context.tsx:100-105`, `global.css` | `--backdrop-blur` is written by the Theme provider but never consumed; the transparency slider therefore has no glass effect. `html:not(.dark)` shell/wing rules drop `--opacity` entirely | G01 |
| L28 | `app.context.tsx` + `pages/settings/index.tsx` + `GlassToggle.tsx` | Glass preference is called "ambient glass" in Settings but semantic/copy/comments still imply OS acrylic; overlay `glassActive` prop is named/documented as Rust-confirmed OS state. `Ambient Glass` should be a visible on/off material with no misleading claim | G01 / Q06 |
| L29 | `src/global.css` backdrop-filter declarations + Vite/Lightning CSS build | Writing `backdrop-filter` followed by `-webkit-backdrop-filter` makes Lightning CSS emit only the prefixed declaration in the production bundle; Chromium/WebView2 does not support `-webkit-backdrop-filter` alone, so the blur silently does not render (affected `.glass-card`, `.glass-popover`, and G01's overlay content in the embedded build). Write only the standard `backdrop-filter` declaration and let Lightning CSS add prefixes from targets | G01 (overlay + dashboard rules) |

### 4.3 Security findings and resolution

| ID | Severity | Finding | Resolution |
|---|---|---|---|
| S1 | High | API keys are plaintext in WebView `localStorage`, duplicated across generated curl, `byok.apiKey`, `customStt.apiKey`, provider variable maps, and selected provider JSON | AI01 + AI03 (AI), STT01 + STT02 (STT), F06/F07 (settings), one-time legacy import with verify-before-delete; no secret in DB/localStorage |
| S2 | High | All app windows receive `http:default` for all hosts/ports, CSP `connect-src https: http://localhost:* ws: wss:`, allowing any injected script to exfiltrate secrets/data | Remove TS network path; Rust egress policy; final capability/CSP removal in SEC01; add `rust-boundary-check` guard |
| S3 | High | All app windows have `sql:allow-execute` + `sql:default`, exposing all conversations, prompts, transcript events, and base64 dead-letter audio | F03-F05 move CRUD to Rust repos; F05 removes SQL capability and JS plugin; final SEC01 verifies |
| S4 | High | WebView XSS could repoint a provider and have Rust send the stored key to an attacker host | Origin-bound secret storage; changing scheme/host/port invalidates the key; drafts carry transient key only for tests; no reveal command |
| S5 | Medium | `openUrl` on model-generated Markdown links and Sidebar links; `shell:allow-open` + `opener:default` granted to all windows; opener default allows `http/https/mailto/tel` but no app-level validation | SEC01 replaces with Rust `open_external_url` allowlist + sender check; remove plugin-opener/shell capability from JS |
| S6 | Medium | Outbound URL policy inconsistent: custom STT allows only HTTPS or loopback HTTP; BYOK accepts arbitrary URL/HTTP and follows redirects; built-in streaming accepts remote `http://` → `ws://`; API key can travel in URL (Gemini models, streaming query auth) | F01 `url_policy` + same-origin redirects + loopback/opt-in HTTP; redact URLs/errors; Gemini key in header; streaming auth headers/redacted errors |
| S7 | Medium | Placeholder expansion into user/history content can inject secrets into prompts (`{{API_KEY}}` etc.) | F01/AI02 template renderer content isolation; Q04 temporary TS fix + new guard |
| S8 | Medium | Legacy DB migration copies live SQLite files with raw `fs::copy`, can capture torn DB; marker written even if sidecars fail | F03 use SQLite backup API / consistent copy, verify before marker, atomic marker write; tests with fixture |
| S9 | Medium | Unencrypted dead-letter audio retained up to 90 days and exposed via SQL to WebView | F05 moves retention/pruning to Rust; add explicit clear command; document at-rest risk; SEC01 removes SQL capability |
| S10 | Low/Medium | Panic-prone `.unwrap()` / `.expect()` in capture, shortcuts, audio backends can crash backend on poisoned mutex/device failure; unbounded `log_frontend` allows log injection/flood | Q03/Q05 replace reachable unwraps with `Result`; cap/sanitize logs; modal error instead of panic |
| S11 | Low/Medium | Unused registered commands enlarge surface; `manual-stop-continuous` dead event persists | Q05 remove unused commands, update `dead-continuous-mode-check.ts` deliberately (assert absence) |
| S12 | Low | `set_mic_consent` callable from any window; consent stored in localStorage; process flag reset each launch | F06 persist consent in Rust settings + boot sync; SEC01 window authorization (`set_mic_consent` only from main/dashboard or consolidate into Rust audio command) |
| S13 | Low | Strict CSP still keeps `style-src 'unsafe-inline'` and `img-src https:`; model Markdown can trigger remote image fetches | SEC01 evaluate remote image need; at least add Markdown `img` referrer policy/no remote if feasible; note residual |
| S14 | Low | Stream errors/diagnostics expose raw provider responses (may echo keys/prompts) to UI | F01 redaction applied to every error path; cap snippets; tests for redaction |

Verified non-findings: no disabled TLS verification; no SQL injection sink
(dynamic fragments are fixed or `?` placeholders); no dynamic shell command
construction (OS settings commands are fixed; shell plugin used only for open);
Markdown uses Streamdown with `rehype-harden`/`rehype-sanitize` and no raw HTML
configured; no confirmed XSS today.

---

## 5. Full migration plan and task board

The exact branch/owner/status/exit-criteria tracker lives in
[`TASKS.md`](./TASKS.md). Summary of phases:

1. **Phase 0 — Safety net and quick fixes** (E2E harness, proven bug fixes,
   Rust hardening, TS transport correctness).
2. **Phase 1 — Core foundation** (`hyperly-core` primitives, shared registry single
   source, Rust DB repositories, prompt composer).
3. **Phase 2 — Persistence and settings cutover** (system prompts, conversations,
   transcripts, settings store, cross-window sync; remove SQL capability).
4. **Phase 3 — AI gateway cutover** (AI provider store + keychain, chat streaming,
   models, probes, prompt composition, TS adapters; AI secrets leave localStorage).
5. **Phase 4 — STT cutover** (STT store/keychain, batch HTTP, streaming config
   builder, TS adapters; all HTTP plugin usage leaves TS).
6. **Phase 5 — Security lockdown and cleanup** (capabilities/CSP/opener/window
   authorization, dependency removal, dead code/docs, retention controls).
7. **Phase 6 — Milestone verification** (full guards + Rust + embedded and dev-mode
   E2E on GitHub; milestone PR to `main`).

### Guard migration policy

Every guard is a contract. When the owner of an invariant changes, the guard is
updated in the same task to test the new owner **and** assert the old path is
gone, rather than being deleted or weakened. Specifically:

| Guard | Migration action |
|---|---|
| `byom-scope-check.ts` | During TS→Rust switch, replace assertions about `http:default` capability and `tauriFetch` in `ai-response`/`stt.function` with assertions: no TS network imports/capability; Rust `url_policy` allows loopback private BYOM servers; loopback tests in `hyperly-core` cover `localhost:PORT`/private HTTP opt-in |
| `context-freshness-check.ts` | Port request-time freshness test to Rust prompt composer + settings store; keep TS check that no stale localStorage prompt source is used by request paths |
| `prompt-injection-check.ts` | Update call-site checks to assert every AI turn passes through Rust `chat_start` (or preserves order until cutover) |
| `stt-config-check.ts` | Drive shared registry JSON/Rust registry; keep every model/language/streaming honesty assertion; update source text checks to new ownership |
| `stt-typed-result-check.ts` | Keep typed-result behavioral tests for Rust `stt_transcribe_batch` and TS adapter; add tests that no error becomes content across IPC; update fetch-client source checks at cutover |
| `vision-support-check.ts` | Keep BYOK image template/capability assertions; move probe test seam to Rust `provider_test_vision`; update UI/source checks |
| `persistence-integrity-check.ts` / `transcript-store-check.ts` | Keep SQLite migration/ordering/durability tests; add Rust repository parity tests; at cutover assert TS `plugin-sql` import and raw SQL capability are gone |
| `dead-continuous-mode-check.ts` | Deliberately update manual-stop assertion to require absence when command is removed; keep capture start/stop and partial cadence assertions |
| `mic-consent-check.ts` / `mic-resolver-check.ts` | Update consent storage seam from localStorage to Rust-settings/imported decision; keep no-mic-without-consent and stale-token tests |
| `secret-embedding-check.ts` | Keep; add no-secret-in-localStorage/source guard |
| `ai-turn-check.ts` | Keep gate tests; add Rust cancellation parity tests; update structural checks at hook cutover |
| `persistence`/`capture`/overlay focus/layout guards | Keep unchanged unless a command signature changes; never weaken |

### CI / E2E verification on every task

- Local (worker branch): `npm run guards`, `npx tsc --noEmit`,
  `cargo test --manifest-path src-tauri/Cargo.toml --locked`,
  `cargo test -p hyperly-core --locked` (once crate exists), plus any new guard.
- Coordinator pushes task branch to `origin` and dispatches
  `gh workflow run desktop-e2e.yml --ref <task-branch>`, waits for both jobs
  (`Windows app build + launch + UI smoke` and `Windows dev-server mode`) to pass,
  and uploads/checks artifacts on failure.
- Only then merge `--no-ff` into `migration/rust-native`.
- `desktop-e2e.yml` will be extended in Q01 to run `npm run guards` before the app
  build so branch-dispatched E2E also proves the regression net.
- E2E harness adds a local mock provider server (Node HTTP, random localhost
  port) with tests for chat streaming/cancel/error, model discovery, batch STT,
  connection/vision probes, secret persistence/restart, and no request-key leak.
  No real provider network calls are made in CI.

### Branch / worktree / worker protocol

- Coordinator worktree: `C:\Users\Atta\Documents\Projects\Hyperly-wt\coord`
  (branch `migration/rust-native`).
- Worker worktrees: `...\Hyperly-wt\rust1` (RUST1) and `...\Hyperly-wt\fe2` (FE2).
  Workers never edit or switch branches in the main checkout.
- Every task gets a fresh branch `m/NN-slug` cut from the current
  `migration/rust-native`; one worker owns one active task at a time.
- Worker protocol: read `PLAN.md` + `TASKS.md` + assigned task; write failing
  test/guard/e2e first where practical; implement minimal change; run checks;
  commit in small steps; report to coordinator via wmux:
  `wmux send --surface surf-c1c15be1-7954-4120-a269-a0b4ed335d3d "<report>"`
  then `wmux send-key enter --surface ...`. Report includes branch, commits,
  test commands/results, files changed, guard impact, and remaining risks.
- Coordinator reviews diff, runs verification, pushes branch, dispatches E2E,
  merges into integration, and sends the next task. Blockers are reported with
  exact failing output; never auto-fix silently or bypass a guard.

---

## 6. Rollback and rollout

- `main` is untouched during Phases 0–5. The app the user is running stays on
  `main`.
- `migration/rust-native` is the only integration branch; if a task breaks the
  integration branch, revert that merge commit (task branches are small).
- Legacy localStorage data is imported idempotently and deleted only after Rust
  confirms persistence; a migration marker plus Rust state version prevent
  repeat imports. Before deleting any old key, tests cover each legacy shape.
- Database changes are additive migrations with a registered Down migration;
  existing DBs are tested via copies in guards/Rust tests.
- At Phase 6 the coordinator opens a milestone PR from `migration/rust-native`
  to `main` for user review/merge.

---

## 7. Residual risks to communicate

- OS keychain availability on Linux varies (Secret Service may be missing);
  design must fail closed for secret entry with a clear message rather than
  falling back to localStorage/plaintext.
- Moving custom provider curl import to a one-time TS parser preserves current
  providers, but exotic curl syntax may need manual re-entry; importer tests
  cover all provider templates in `ai-providers.constants.ts`, STT built-ins,
  BYOK AI/STT, and custom profiles.
- Chat streaming behavior (SSE edge cases, provider-specific payloads) must be
  parity-tested against the TS implementation; mock provider tests cover common
  JSON paths and trailing-buffer cases.
- SQLite history remains unencrypted at rest (local OS account protection);
  moving SQL away from the WebView and clearing dead-letter audio gives users an
  explicit control, but full-disk encryption is an OS responsibility.
- Removing "Show API key" is a deliberate security/product change; copy-to-
  clipboard and replace-key remain.
