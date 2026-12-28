# Coordination Progress Log

## Fixed endpoints / commands
- Orchestrator (formerly coordinator; OC OpenAgent main) pane surface: `surf-c1c15be1-7954-4120-a269-a0b4ed335d3d` (coord worktree `Hyperly-wt\coord`, branch `migration/rust-native`)
- freepi worker 1 (RUST1): `surf-bc93c1dd-facd-4ffb-aede-2fc34a7c5f77` — worktree `Hyperly-wt\rust1`, wave-1 branch `m/31-security-hardening` from `3c1ce66` (R1/R2/R3 + R9, in progress; prior `m/30-sec01-ai-stt-authz` @ `00f591e` had open R6)
- freepi worker 2 (FE2): `surf-ed4a7b1d-17e0-496e-89f8-1940af77a83d` — worktree `Hyperly-wt\fe2`; `m/29-stt-service-e2e` @ `0810548` CLEARED (R7; CI/merge awaits m/23 harness fix); now `m/32-ocr-screen-scan` @ `1d62c9f` from `0c41c21` (OCR01 slice 1 review findings sent; continues normally)
- oc worker 1 (OC1): `surf-c7bc3e6c-e3f1-42e6-859c-d30f7910388c` — worktree `Hyperly-wt\oc1`, branch `m/23-retention-security` @ `afb901e` local (R8 + R3 test alignment reviewed/cleared pending push+CI; **paused by user** until restarted)
- oc worker 2 (OC2): `surf-ce4dc1ac-ab81-43a7-90d5-ac1ff4dfaf1d` — worktree `Hyperly-wt\oc2`, branch `m/13-switch-settings` @ `013364f` local (R4/R5/R10; **paused by user** until restarted)
- oc worker 3 (OC3): `surf-007042c3-2d3a-47e9-8492-b6fd9d842846` — worktree `Hyperly-wt\oc3`, branch `m/28-ai-gateway-e2e` @ `d9a2c7d` local (AI02 spec reviewed; awaits R9/m/31 test_resolved alignment + CI; **paused by user** until restarted)
- Documentor/reviewer (Kilo): `surf-873756e0-0ab3-4767-a6e2-c44060a0bdb2` — worktree `Hyperly-wt\doc`, branch `m/docs-review` (parent `3c1ce66`; docs commits only; never assigns workers or edits coord/main); Documentor tracks all agent tabs via wmux CLI and never launches/creates agents.
- User renamed workers 2026-12-28: freepi worker 1/2, oc worker 1/2/3; always match the surface + worktree + branch above.
- Orchestrator/coordinator worktree: `C:\Users\Atta\Documents\Projects\Hyperly-wt\coord` (branch `migration/rust-native`)
- Integration remote: `origin/migration/rust-native`
- User's running checkout: `C:\Users\Atta\Documents\Projects\Hyperly` on `main` — NEVER switch branches or edit files there.
- `main` baseline kept at `3801edc`.
- Send to a worker: `wmux send --surface <id> "<text>"` + `wmux send-key --surface <id> enter`.
- Read worker: `wmux read-screen --surface <id> --lines 28`.
- E2E dispatch on a pushed task branch:
  `gh workflow run desktop-e2e.yml --ref <branch>` then `gh run list`/`gh run watch <id>`.

## Completed
- Inspected main; baseline green: 34 guards, tsc, cargo test 11.
- Wrote and committed plan docs on `migration/rust-native`:
  - `a28768b` docs: plan Rust-native migration and security remediation
  - `739feef` docs: mark Q01 and F01 in progress
- Created isolated worker worktrees + ran `npm ci --ignore-scripts` in coord/rust1/fe2.
- Warm cargo test target in coord worktree (compiled successfully, tests pass).

## User-reported gaps added to plan
- Overlay glass design never renders as glass (L26–L28, task G01, high priority):
  no overlay aurora/ambient layer, no backdrop sampling, light-theme opacity
  overrides hide glass/transparency, stale OS-acrylic claims. G01 assigned as
  FE2's next task after Q01.
- **OCR01 — Overlay screen OCR (backlog, after core migration, Windows-only v1)**:
  user-requested task recorded in `TASKS.md` and `PLAN.md`: overlay shortcut
  `Ctrl+Shift+O` + small overlay button; capture the monitor under the overlay
  in memory only (no screenshot file, clipboard, focus change, or visible
  window; overlay stealth unchanged); local English OCR (prefer
  `Windows.Media.Ocr` via `windows` crate, injectable engine for tests); Ask
  mode appends OCR text to the system prompt with the fixed instruction
  `Analyze this from screen`; Listen mode attaches OCR text with each
  transcription like a txt attachment; OCR text follows the same
  lifecycle/path as screenshots; local-only privacy; guards for no temp file
  and no focus change. Not scheduled while core migration is in progress.
- **Listen transcription display invariant (confirmed by user 2026-12-28)**:
  overlay shows separate blocks for User (microphone) and System (speaker)
  transcriptions, each growing as a paragraph as partials arrive until
  finalized. Finalize modes: **AUTO** = grows until silence is detected (2 s);
  **MANUAL** = grows until Stop is pressed; **Auto - On questions** =
  question-shaped utterances are sent immediately and the rest are held.
  Preserve exactly one listener per channel and real-time partial cadence (no
  duplicate listeners/text, no added latency). Recorded in `PLAN.md`
  invariants and `TASKS.md` STT02/H01 STT scope.
- **Core-area preservation rule (user clarification 2026-12-28)**: the four
  core areas — AEC/GTCRN echo cancellation; overlay/dashboard stealth + focus
  invariance; custom AI/STT provider configs (6 streaming providers + 1 batch
  Groq + Hinglish + tri-state listen modes); and near-real-time partial
  transcription with a single listener per channel — are **not a blanket code
  freeze**. The migration may move them to Rust where feasible, but the exact
  intended workflow/outcome, latency, and accuracy must be preserved and
  verified by guards/E2E.

## In progress
### Current state 2026-12-28 (hold lifted, wave-1 fixes)
- Integration tip is `3c1ce66` (docs; includes `fe8c0f7` + OCR01/transcription invariant docs), pushed to `origin/migration/rust-native`. Code merges through AI02/STT01/SEC01 window authz remain as recorded in the earlier state below.
- Role change effective now: coordinator is **Orchestrator / OC OpenAgent (main)**; Kilo is **Documentor/reviewer**. Documentor reviews worker branches/slices, reports gaps to owning worker + Orchestrator, updates canonical docs on `Hyperly-wt/doc` branch `m/docs-review`, and CLEARs tasks only after fixes are verified. Documentor never assigns/orchestrates workers, never launches/creates agents, never pushes/merges, and never edits `coord` or the user's `main`.
- Hold is **LIFTED**. Wave-1 assignments (assigned by Orchestrator; tracked here, not by Documentor):
  - OC2 `m/13-switch-settings`: F07 fixes R4/R5/R10.
  - RUST1 new branch `m/31-security-hardening` from `3c1ce66`: R1/R2/R3 + R9.
  - OC1 `m/23-retention-security`: R8 (+ R3 test alignment, keep harness commits).
  - FE2 `m/29-stt-service-e2e`: R7 — reviewed and **CLEARED** on `0810548` (Documentor, 2026-12-28); not merged/CI yet (awaits m/23 harness fix).
  - OC3 `m/28-ai-gateway-e2e`: merge `fe8c0f7`/integration + review-ready.
- Flow per slice: Orchestrator assigns -> worker implements and sends Documentor a review request -> Documentor reviews and lists gaps -> worker fixes -> Documentor replies `CLEARED` and updates docs -> worker reports clearance to Orchestrator -> Orchestrator confirms clearance/docs, pushes branch, dispatches CI, merges to `migration/rust-native` (or bounces back on red CI) -> Orchestrator assigns next task. Workers do not push.
- R7 on `m/29-stt-service-e2e` @ `0810548` was **CLEARED** by Documentor on 2026-12-28 (code/tests reviewed; see R7). No branch has been merged yet; R1-R6 and R8-R12 remain open until fixes are reviewed with evidence. Documentor tracks each agent tab via `wmux list-panes`/`read-screen` and never spawns agents.

### Current state 2026-12-28 (review round 2; oc workers paused)
- Integration tip is `0c41c21` (docs). **User paused OC1/OC2/OC3** after their current turn for reconfiguration; Documentor must not send them new requests/notifications until the Orchestrator restarts them. RUST1 (`m/31-security-hardening`) and FE2 (`m/32-ocr-screen-scan`, `m/29`) continue normally.
- Review requests received this session: OC1 `m/23-retention-security` @ `afb901e`; OC3 `m/28-ai-gateway-e2e` @ `d9a2c7d`; RUST1 `m/31-security-hardening` @ `2ec0a21`; FE2 `m/32-ocr-screen-scan` @ `1d62c9f`.
- **FE2 assignment:** `m/32-ocr-screen-scan` (OCR01 slice 1: Rust screen-OCR core + `ocr_scan_screen` command + TS wrapper) cut from `0c41c21`. Review findings below sent to FE2.
- **OC1 `m/23-retention-security` @ `afb901e`** (merged integration `3c1ce66` at `49d864f`, local not pushed): R8 fix reviewed and satisfied — dead-letter overflow cap now applies only to unsaved orphan rows; `delete_conversation`/`delete_all_conversations` delete conversation-owned dead-letter audio in the same transaction (tests cover delete/delete-all/orphan preservation); E2E seeds a real dead-letter row and asserts list count 0 after clear; TS store check + UI copy updated; decision recorded in PLAN. R3 test alignment reviewed (adds redaction/persisted-DB invariant tests compatible with the m/31 source fix). **CLEARED by Documentor pending push + CI green**; OC1 paused before push. Non-blocking residual: startup retention has unit/guard coverage only (no real-app boot assertion).
- **OC3 `m/28-ai-gateway-e2e` @ `d9a2c7d`** (commits `6058940` + `a2350a5`): wrappers/spec review passed for current AI02 behavior (Channel protocol `__CHANNEL__:<id>`, index-sorted events, typed error envelope, cleanup, secret-leak assertions). Two issues recorded instead of CLEARED: (1) RUST1 m/31 R9 `test_resolved` now drops model discovery, so spec assertions (`models == MODELS`, `GET /v1/models` then `POST /v1/chat/completions`) will fail once m/31 lands — must align (prefer m/31 keeping discovery) or update spec; (2) after-hook still uses the old best-effort focus/pause; adopt the m/23 exact-label/waitFor harness pattern when restarted. R9 answer: no spec change needed now for vision redaction/non-stream cancel; add optional assertions after m/31 merges. OC3 paused; Orchestrator to relay.
- **RUST1 `m/31-security-hardening` @ `2ec0a21`**: review findings sent (blocking + notes below); core tests green locally, app crate uncompiled. Not cleared.
- **FE2 `m/32-ocr-screen-scan` @ `1d62c9f`**: review findings sent (blocking + slice-2 notes below); not cleared.
- **FE2 `m/32-ocr-screen-scan` @ `899ec01` (re-review): CLEARED (code) pending push + CI.** `899ec01` fixes M32-1 (CoInitializeEx MTA on the spawn_blocking OCR thread before WinRT calls; HRESULT failure maps to `Unavailable`; `Win32_System_Com` feature added; verified against windows 0.61.3 `CoInitializeEx -> HRESULT` + `.ok()?`) and M32-2 (core + Windows engine reject width/height > `i32::MAX` before buffer math/casts; test added). FE2 noted the overlay window's label is `main`, so `OCR_COMMANDS` main/dashboard policy already covers the overlay button/shortcut path; capture-vs-overlay pixels, en-US fallback, and command/capture E2E remain slice-2 items. Branch not pushed yet; CI compile of Windows OCR path still required.

#### M31 findings — RUST1 `m/31-security-hardening` @ `2ec0a21` (R1/R2/R3/R9)
- **M31-1 (R2/R3, blocking) — URL `{{API_KEY}}` breaks save/binding/key use:** `render_template_url` renders with variables that lack `API_KEY`. `validate_save_input` therefore rejects saving any provider whose URL references `{{API_KEY}}` (Gemini-style `?key={{API_KEY}}`, legacy query secrets scrubbed to `{{API_KEY}}` in `providers/legacy.rs`/`stt/legacy.rs`). At import/save, `template_origin_binding(...)` returns `""` (unresolved placeholder), the secret is stored with an empty binding, and `ai_commands::read_bound_secret` returns `Ok("")` early — imported URL-query providers are unusable. Fix: substitute a non-origin sentinel (or the actual key) for `API_KEY` when rendering/binding template URLs, allow `{{API_KEY}}` in URL validation, and add an end-to-end test that imports/saves a URL-key provider and executes chat.
- **M31-2 (R3, blocking) — AI legacy import over-scrubs benign headers:** unknown headers with any literal value are rewritten to `{{API_KEY}}` and their values added to `found`. Normal non-secret headers (`HTTP-Referer`, `X-Title`, `OpenAI-Organization`, `Origin`, etc.) become bogus secrets, making `needs_reentry` true (`distinct.len() != 1`) with `template=None` and no stored key — valid providers (e.g. OpenRouter-style curls) are rejected. Restrict unknown-header scrubbing to credential-looking values/replacements of the extracted key (allowlist benign headers); test a curl with non-secret extra headers migrates cleanly.
- **M31-3 (R3, blocking) — AI legacy under-scrub remains:** `scrub_url_secrets` only handles a fixed query-name list, so `?foo=sk-...`/`?client_secret=...`/other non-listed query literals persist in the stored template and are returned by `provider_get`; `scrub_body_patterns` does not replace occurrences of secrets already found in headers/query inside non-secret-named body strings; URL userinfo handling pushes the username into `found`. Scrub credential-pattern query values and all found literal occurrences across template/body/URL strings; add tests.
- **M31-4 (R3, blocking) — STT legacy scrub corrupts JSON/headers:** `scrub_stt_field` splits on `:`/`=` line-wise, so `json_template`/`init_message` containing `"key": "..."` becomes unquoted `{{API_KEY}}` (invalid JSON), while JSON `{"Authorization": ...}` is not matched; header prefix is dropped (`Authorization: Bearer key` → `Authorization: {{API_KEY}}`); a Bearer-same-key literal is pushed with prefix and forces `needs_reentry` even when the known key resolves it. Use JSON-aware scrubbing for JSON templates, preserve auth prefixes, and do not force reentry when the scrubbed value is the same known key; add round-trip tests.
- **M31-5 (R9, blocking/compat) — `test_resolved` regression:** `provider_test_draft/saved` no longer discovers models (`models: vec![]`) and performs only the rendered chat POST. This drops the AI02 connection-test contract (models list expected by UI) and breaks OC3 `m/28` assertions (`models` + `GET /v1/models` then `POST /v1/chat/completions`). Keep model discovery (use rendered-template URL/auth or `models_from_resolved`) and probe the chat through the rendered template; return both.
- **M31-6 (R1, test gap):** no app-crate/E2E coverage for stored-secret origin binding accept/reject or `stt_provider_save` origin-change invalidation/`needs_reentry`; core only covers custom-key injection. Add unit tests (or CI E2E) for: cross-origin draft gets no stored key, matching-origin draft gets it, save with changed origin/no key deletes secret + sets `needs_reentry`, valid key clears it.
- **M31 notes (non-blocking):** `origin_binding_uses_the_rendered_template_url` ends with a vacuous `assert!(... || true)` — remove; `read_bound_secret` silently returns empty on unresolved binding — consider typed failure; R9 vision-capability precedence (`supportsImages`/per-model) is not required for R9 clearance, track as follow-up; builtin fallback unbounded secret read accepted (registry origin trusted).

#### M32 findings — FE2 `m/32-ocr-screen-scan` @ `1d62c9f` (OCR01 slice 1)
- **M32-1 (blocking runtime risk):** Windows OCR calls WinRT (`Language::CreateLanguage`, `OcrEngine`, `SoftwareBitmap`, `RecognizeAsync`) inside `spawn_blocking` without COM/WinRT apartment initialization. Initialize an MTA apartment (`windows::core::initialize_mta()`/`CoInitializeEx`) on the blocking thread before WinRT calls and map init failure to `ErrorCode::Unavailable`; CI compile alone will not catch this.
- **M32-2 (blocking validation):** `image.width as i32`/`height as i32` are unchecked casts; core validates the buffer product but not the `i32` range required by `SoftwareBitmap::CreateCopyFromBuffer`. Reject dimensions > `i32::MAX` in core/command before capture/OCR.
- **M32-3 (slice-2 design gap, non-blocking now):** `OCR_COMMANDS` allows only main/dashboard, but OCR01 requires capturing the monitor under the overlay via the overlay button/shortcut. When UI wiring lands, either allow the overlay window(s) (still denying wings/unknown) or have the Rust shortcut/overlay path capture directly; invoking from main/dashboard uses the wrong monitor. Document/align policy in slice 2.
- **M32 notes (non-blocking):** the temp-file unit test creates a temp dir but never exercises the command/capture path (vacuous privacy evidence — E2E must verify no file/clipboard/focus change); `xcap` monitor capture may include the overlay window's own pixels unless existing stealth exclusion applies — verify in E2E; consider English profile fallback (`TryCreateFromUserProfileLanguages`) if en-US pack missing; core `Unavailable` error code addition and auth policy tests look correct.

#### M23 / M28 review verdicts (OC workers paused; Orchestrator to relay)
- **m/23 @ `afb901e`: CLEARED (code) pending push + CI green**; R8 satisfied as above; R3 test alignment accepted; keep harness commits. Push/CI deferred until OC1 restarts.
- **m/28 @ `d9a2c7d`: code review passed conditional on M31-5 alignment + R9 harness cleanup; not merged/CI.** E2E assumptions match current AI02 only; do not merge m/28 after m/31 unless M31-5 is fixed or m/28 is updated accordingly.

### Earlier state 2026-12-28 (review hold)
- Integration tip is `1cec0dd` (docs) / code tip `bc652b0` (AI02), pushed; recent merges: F03 `7e1785d`, F08 `ca279a2`, F02 `1de3415`, F04 `0212a4b`, F06 `3a0337c`, F05 `873c58d`, H01 slices `2d5cc2e`/`8dda384`/`90776b8`/`6465795`, AI01 `ebd9997`, SEC01 window authz `6fd0690`, STT01 `096a368`, AI02 `bc652b0` (merge history in `git log --first-parent main..origin/migration/rust-native`).
- Active branches (no branch is cleared for merge yet; workers are on hold per user while Documentor completes deep inspection):
  - RUST1 `m/30-sec01-ai-stt-authz` @ `00f591e` (pushed, CI 52191889990 both jobs green per coordinator); awaiting review; see R6.
  - FE2 `m/29-stt-service-e2e` @ `aa3b0d2` (pushed, CI 52190556493 failed in `stt-service.spec.ts` before() because pre-existing `focusMainWindow` picked the history-wing handle after `smoke.spec`; harness fix is on m/23); needs rebase/re-run and fixes for R1/R7.
  - OC1 `m/23-retention-security` @ `67b4843` local (origin @ `70c031d`); CI 52192913362 failed on harness focus issues; local commits `b6e065f` + `67b4843` add exact-label dashboard/history-wing selection and smoke route reset; needs push/rebase/re-run and fixes for R8/R3.
  - OC2 `m/13-switch-settings` @ `013364f` local (origin @ `781bf8b`); CI 52191964010 failed on `f07-settings-sync` focusDashboardWindow on `/screenshot` and provider-secrets wiped by `loadData`; local commit adds the Rust-known-provider selection bridge; not mergeable until R4/R5/R10 are fixed and re-verified.
  - OC3 `m/28-ai-gateway-e2e` @ `a2350a5` local (origin @ `6058940`); CI 52192928497 was running last reported; local commit fixes typed `chat_start` error envelope and template message ordering; needs push/CI/rebuild after harness fix; review notes R9.
- User placed workers on hold until Documentor finishes inspecting the integration tip, all active branches, plan, and documentation; no new work is assigned while reviews are pending.
- Documentor setup: isolated worktree `Hyperly-wt\doc` on branch `m/docs-review` cut from `origin/migration/rust-native`; `fe8c0f7` (first review/docs update) was merged fast-forward into `migration/rust-native` and pushed. Canonical docs remain in `coord/docs/rust-native-migration`; Documentor commits docs on `m/docs-review` and coordinator merges. `main` is never modified.
- Workers remain **ON HOLD** per user until coordinator lifts the hold; do not expect worker pings in the meantime.
- Do not run local heavy builds/E2E (CI only).

### Earlier state 2026-12-28 (night)
- Integration tip bc652b0 (pushed): merges 6465795 H01 provider-secrets -> 6fd0690 SEC01 window-authz (CI 52187623028 green) -> 096a368 STT01 (CI 52187846834 green) -> bc652b0 AI02 (CI 52189311294 green). Fresh integration CI 52190930837 dispatched at bc652b0.
- Active branches: FE2 H01 STT E2E m/29-stt-service-e2e (aa3b0d2, pushed, CI 52190556493 running); OC1 SEC02 m/23-retention-security (6d1167f, pushed, CI 52190358237 running); OC2 F07 m/13-switch-settings (a4d685f fixes committed + f07-settings-sync spec in progress); OC3 H01 ai-gateway spec m/28-ai-gateway-e2e (based 6fd0690, merging bc652b0 now); RUST1 SEC01 AI/STT window authz m/30-sec01-ai-stt-authz (starting from bc652b0).
- Worker map after user renames: freepi woker 1=RUST1 surf-bc93 (AI02/SEC01), freepi worker 2=FE2 surf-ed4a (STT E2E), oc worker 1=OC1 surf-c7bc (SEC02/H01), oc worker 2=OC2 surf-ce4d (F07->AI03), oc worker 3=OC3 surf-0070 (H01 ai-gateway). Never launch/new sessions; use existing panes only; workers must report at each turn.
- Do not run local heavy builds/E2E (CI only).

### Earlier state 2026-12-28 (evening)
- F02 shared registry MERGED at 1de3415 (E2E run 52162864332 both jobs green).
- F04 prompts/conversations to Rust MERGED at 0212a4b (E2E run 52163121672 both jobs green, includes rust-persistence.spec.ts).
- H01 first slice (OC1): e2e/helpers/rust.ts (20 typed wrappers) + e2e/test/rust-transcripts.spec.ts; pushed `m/24-e2e-harness-rust-migration` @ f427d26; E2E run 52164131018 in progress.
- RUST1 on F06 (`m/12-settings-store`, switched to DeepSeek route after Freepi 502); FE2 idle after F04 (next: F05 once F06/F04 chain ready or help H01/F07); OC1 resumes H01 after this slice.
- Integration tip 0212a4b; rebuild/CI E2E on integration pending after H01/F06 merges.

### Earlier state 2026-12-28
- F03 MERGED at 7e1785d after CI E2E run 52158936202 both jobs green (app crate compiled + Rust tests on CI). F04 in progress on `m/10-switch-persistence-core` (FE2, from F03 tip); F06 in progress on `m/12-settings-store` (RUST1, from F03 tip).
- F08 first slice MERGED at ca279a2 after CI E2E run 52158946001 both jobs green (pure `hyperly-core::ai::prompt` composer, 85 core tests; settings wiring pending F06/AI02). F06 in progress on `m/12-settings-store` (RUST1, from F03 tip). Integration E2E dispatched after F03+F08 merges.
- OC1: previous OpenCode TUI had crashed to a plain PowerShell prompt (idle); coordinator relaunched `opencode --auto` in `oc1` worktree, opened a new session, and sent F02 (`m/08-shared-registries`). It is processing (minimal local builds). After F02 → H01 (`m/24-e2e-harness-rust-migration`).
- User directive: E2E harness runs on GitHub CI only, never locally; local heavy builds minimized; every state/command/secret/AI/STT/sync migration task must update E2E harness/specs (or coordinate with H01) so the harness actually exercises the new path; coordinator reviews every branch before push/E2E/merge; keep all workers busy.
- H01 E2E harness evolution added to TASKS (OC1): rust-persistence, rust-settings, ai-gateway, stt-service, security-hygiene specs using mock provider server + typed Rust command helpers; CI glob already runs all specs.
- Note: git push from worker worktrees intermittently fails with credential prompt; coordinator pushes branches from coord worktree after review.

### Earlier log
- FE2: Q01 COMPLETE — `m/01-e2e-harness` @ 7718471 reviewed, pushed, desktop-e2e run 52135029843 both jobs green, merged at 44c85a5 (2026-12-27). Local review: diff clean (only e2e helpers/spec/README/package + workflow guards step), tsc exit 0; local `aec-asset-provenance-check` throughput 1.84x vs 2x is a machine timing flake (branch doesn't touch scripts).
- RUST1: F01 MERGED at f08864c (2026-12-27) after E2E run 52138926729 both jobs green; local cargo test 68/68. RUST1 now on Q03 (`m/03-rust-transport-hardening`).
- Q02 MERGED at 8324d73 (E2E run 52143724050 green); G01 MERGED at 6793501 (E2E run 52144227877 green); Q04 MERGED at fe5b2dc (E2E run 52144237619 green). Integration local checks after merges: build OK, 38/38 guards PASS, tsc PASS, cargo workspace tests PASS. Integration E2E run 52145722344 dispatched on migration/rust-native.
- Q06 MERGED at 90608d4 (E2E run 52152934630 both jobs green; 40/40 guards + tsc + build pass locally after merge). Q05 MERGED at f3d457e (run 52151426867 green). Integration E2E run 52154186284 on migration/rust-native (post Q05+Q06) both jobs green.
- DIRECTION 2026-12-28: real-app E2E harness runs on GitHub CI only (never locally); keep local heavy builds minimal (machine paging-file OOM at os error 1455 under parallel Rust compiles). Every migration task that changes state/commands/secrets/AI/STT/sync must update the E2E harness; new H01 task (OC1, after F02) owns the harness evolution across F04/F05/F06/F07/AI/STT. Coordinator reviews every branch before push/E2E/merge.
- FE2 on F03 (`m/09-rust-db-repos`) handling low RAM with reduced-debug/limited jobs and rebasing onto integration; RUST1 on F08 pure composer (`m/14-rust-prompt-composer`); OC1 assigned F02 (`m/08-shared-registries`) then H01 (`m/24-e2e-harness-rust-migration`).
- Q03 MERGED at c49e9e0 (E2E run 52146182741 both jobs green; local cargo tests 71/30/34); integration E2E run 52145722344 (Q01-Q04+F01+G01) both jobs green. Q03 note: non-loopback plaintext BYOK now rejected (opt-in lands AI01/STT01); custom STT JSON templates require quoted placeholders; detect_streaming_support may add up to 4s for silent providers.
- RUST1 Q05 reported (fae2663/4792216), reviewed locally (cargo 37/30/71; guards 34/35 with only local aec-asset-provenance CPU timing flake; guard changes deliberate: dead-continuous absence, overlay-focus drops removed toggle_dashboard, capture-sync boundary, new app-icon-event-check), pushed `m/05-rust-cleanup`, E2E run 52151426867 in progress. RUST1 started F08 pure `hyperly-core::ai::prompt` composer (`m/14-rust-prompt-composer`, from integration) while F03/F06 are in flight; settings wiring deferred to F06/AI02. OC1 on F02, FE2 on F03.
## Review protocol (Documentor)
- **Owner**: Kilo Documentor/reviewer owns this ledger, `TASKS.md` status/blockers, and branch clearance recommendations. Coordinator (OpenCoder) owns pushes, E2E dispatch, and merges; Documentor never edits the user's `main` checkout and never merges to `main`.
- **Worker report**: each completed slice/branch reports via wmux with branch, worktree, commits, files changed, local checks, CI run/result, known risks, and remaining work. Reports without a pushed/identifiable commit or with failing checks stay on hold.
- **Review order**: inspect `git -C <worktree> status`, commits not in `origin/migration/rust-native`, diff versus integration, tests/guards/E2E changes, and relevant docs. Read the real code, not only the worker summary; check S1-S14, feature parity, auth/window boundaries, secret/origin binding, destructive/retention behavior, cancellation/error typing, and test quality (no false positives, no order dependence, no raw secrets in assertions).
- **Outcome**: reply to the worker and copy coordinator with exactly one of: `CLEARED` (with evidence and any non-blocking notes), `REQUIRED FIXES` (file:line, impact, required fix/tests), or `HOLD` (missing evidence/questions). A branch with any open R finding that it owns is not cleared. After worker fixes, re-review the new commits; coordinator double-checks clearance before push/merge.
- **Tracking**: update this ledger and `TASKS.md` in the same docs commit; coordinator merges docs from `m/docs-review` into `migration/rust-native`. Record branch/commit/CI/merge state accurately; stale summaries are a documentation defect.
- **Definition of done for a slice**: code + unit/guard/E2E coverage for the changed surface, both CI desktop jobs green on the branch head, no open review findings in its scope, and docs/status updated. Final release still requires V01 and all R findings below closed or explicitly accepted by the user.

## Review findings ledger (Documentor, 2026-12-28)
Scope: deep inspection of integration `1cec0dd` (code tip `bc652b0`), its merged slices (Q01-Q06, G01, F01-F06, F08, AI01, AI02, STT01, SEC01 window authz/opener, H01 slices), all active branch diffs (`m/13`, `m/23`, `m/28`, `m/29`, `m/30`), `PLAN.md`/`TASKS.md`/`PROGRESS.md`, and E2E/guards. All findings below are **open** unless marked resolved; none of the active branches is cleared yet.

### R1 — Critical: STT streaming origin-binding bypass and saved-key repoint (STT01/STT02)
- Evidence:
  - `src-tauri/src/stt_commands.rs:323-345` `resolve_saved_stream_config` calls `stored_secret(provider_id, None)`, so the stored secret's origin binding is ignored for streaming; it then feeds the secret into `resolve_stream_config` with whatever draft is stored/incoming.
  - `src-tauri/src/stt_commands.rs:394-427` `build_stream_config_for_command` injects a stored secret into `vars` before resolving a WebView-supplied draft; a draft with a built-in protocol (e.g. `deepgram`) and an attacker `wss://` `baseUrl` sends the stored key there (`src-tauri/app-core/src/stt/stream.rs:206-248` uses `vars["api_key"]` for non-custom drafts).
  - `src-tauri/app-core/src/stt/stream.rs:178-212`: when the draft protocol is `custom`, `build_custom_stream_config` ignores `variables`/the keychain secret (`resolve_saved_stream_config`'s injected key is not used), so a saved custom streaming provider gets an empty key.
  - `src-tauri/src/stt_commands.rs:430-481` `stt_provider_save` writes a key only when supplied, never compares/invalidates the stored binding when the URL/stream origin changes without a new key, always stores `needs_reentry: false`, and writes the secret before the row upsert. Batch and stream origins can differ while only one origin binding is stored.
  - `src-tauri/src/lib.rs:116-135`: the live `configure_stt_streaming` command still accepts a fully built WebView config (`config: Some`) until STT02; the new Rust builder path must not be wired unsafely.
- Impact: a compromised/injected main/dashboard WebView can move a saved streaming key to another host via a draft; changing a saved streaming URL silently keeps using an old key for streaming; saved custom streaming providers lose their key. Violates S4 and breaks STT feature parity.
- Required fix/tests: load the saved row in `configure_stt_streaming`, verify the concrete rendered origin against the stored binding (per-endpoint binding or reject batch/stream origin mismatch), reject combining a saved key with a WebView draft whose origin differs, inject the keychain key into custom drafts, invalidate/clear secret + set `needs_reentry` on origin change without a new key, validate profile/stream before saving, and add Rust tests plus a real-app E2E for saved custom streaming + origin change. Check `stt_test_stream_saved` supports built-in ids or document/cover the intended path.

### R2 — Critical: AI origin binding bypass via variable-substituted URL and unchecked secret reads (AI01/AI03)
- Evidence:
  - `src-tauri/app-core/src/db/providers.rs:89-96` `template_origin_binding` hashes raw `template.url`; `:121-140` `validate_save_input` explicitly accepts placeholder URLs (`!template.url.contains("{{")` guard), while `src-tauri/app-core/src/template/mod.rs` substitutes provider variables into the URL at request time. Changing a variable that controls scheme/host/port therefore changes the real destination without invalidating the saved key.
  - `src-tauri/app-core/src/db/providers.rs:343-405` invalidates on raw binding change only; legacy AI import (`src-tauri/app-core/src/providers/legacy.rs:364-376`) uses the same raw binding.
  - `src-tauri/src/ai_commands.rs:79-84,113-135`: `read_stored_secret` ignores the stored origin and returns any `Bound` secret; `resolve_saved` does not verify the secret binding against the provider's resolved origin (and does not check `row.kind == "ai"`).
  - `src-tauri/src/ai_commands.rs:339-352` `test_resolved` derives the probe base from raw `template.url` (not rendered variables) and calls the legacy Bearer-only probe; `vision_probe` (`:372-447`) checks only raw `{{IMAGE}}` and ignores explicit `supportsImages`/per-model vision overrides.
- Impact: S4 origin binding can be bypassed by a provider template whose URL uses variables; stored secrets can be sent to a repointed host; cross-kind provider rows can be used through AI commands; custom auth/template providers fail connection tests.
- Required fix/tests: reject dynamic scheme/host/port or bind to a concrete rendered origin and re-check the binding on every read/resolve; check provider `kind`; remove/verify legacy probe assumptions (use actual template auth/rendered URL, or explicitly limit/handle custom headers) and honor vision capability precedence; add tests for variable-driven host change, origin mismatch read, cross-kind use, custom auth header, and echoed-secret vision responses.

### R3 — Critical: Legacy AI/STT imports leave raw secrets in SQLite/WebView (AI01/STT01/SEC02)
- Evidence:
  - AI: `src-tauri/app-core/src/providers/legacy.rs:85-180` scrubs only a fixed header/body field set; URL query/userinfo, unknown headers, and unknown body/non-secret-named variables can retain literals. `:364-376` stores `template: Some(template)` even when `needs_reentry` is true (e.g. secret in URL query/unknown location produces `distinct.len()==0`), and `provider_get`/`settings_get_all` can return that template. The test suite only covers recognized headers/body (`providers/legacy/tests.rs`).
  - STT: `src-tauri/app-core/src/stt/legacy.rs:383-435` clears only `profile.api_key` and builds provider variables from the remaining profile/stream; `queryParams`, `extraHeaders`, `jsonTemplate`, `extraFields`, stream `queryParams`/`extraHeaders`/`initMessage` etc. are not scrubbed. `import_legacy_stt` never rewrites `stt_provider_variables` (unlike AI's rewrite at `providers/legacy.rs:398-416`), so if F07 imported that setting its raw API key stays in Rust `app_settings`; row `needs_reentry` is hard-coded `false` at `stt/legacy.rs:435` even when a key cannot be resolved (report list only covers missing origin with a key).
  - `src-tauri/app-core/src/db/settings.rs:334-388` validates provider variable maps only as string maps; no secret filtering.
- Impact: one-time migration can persist API keys in plaintext SQLite and expose them through provider/read commands, and missing keys are not surfaced as re-entry; violates S1/F06/AI01/STT01 acceptance.
- Required fix/tests: scrub URL query/userinfo, all headers/body strings and STT batch/stream fields; rewrite both AI/STT legacy setting maps to remove secret material; flag `needs_reentry` whenever a required credential cannot be resolved; add tests for URL query, unknown headers/body names, STT query/header/json/stream literals, and settings snapshot verification.

### R4 — Critical: F07 (`m/13-switch-settings`) writes secret-bearing provider variables to app_settings and deletes localStorage before provider import
- Evidence:
  - `src/lib/rust/settings.ts:160-173,196-217`: `LEGACY_KEYS` includes `ai_provider_variables`, `stt_provider_variables`, `curl_selected_ai_provider`, `curl_selected_stt_provider`; `bootstrapSettings` sends them to `state_import_legacy` and then `safeRemove`s them after success. Rust validates only string maps (`settings.rs:334-388`).
  - `e2e/test/f07-settings-sync.spec.ts:279-335` explicitly writes `uniqueSttKey` into the STT key field, asserts `stt_provider_variables[targetStt].api_key === uniqueSttKey` is persisted in Rust, and asserts the password input is rehydrated after reload. This conflicts with PLAN F06/F07 ("provider variables (non-secret)") and S1.
  - No production `src/` caller of `provider_import_legacy` or `stt_import_legacy` exists on F07 or integration (only E2E helpers); yet F07 removes their input localStorage keys at boot. AI01's legacy importer expects raw `ai_provider_variables` in its payload; STT01 likewise reads `stt_provider_variables`.
  - F07's known-provider bridge (`src/lib/rust/provider-ids.ts`, `provider-state.ts`) adds synthetic `{id, isCustom:true}` providers only to preserve selection; imported custom provider definitions remain localStorage-only/not rendered until AI03/STT02.
- Impact: existing users' provider API keys are copied into plaintext `app_settings` and removed from localStorage before any keychain import runs; keys can be lost or remain exposed. Blocks F07 merge.
- Required fix/tests: F07 must not import/delete secret-bearing provider variable maps/selected IDs; leave them for AI03/STT02's verify-before-delete import (or coordinate a boot-order change where import consumes raw legacy inputs first), filter secret keys from any Rust migration, and change the F07 E2E to use non-secret variables and assert no raw secret in `settings_get_all`/localStorage. Add an integration test for F07+AI03/STT02 boot ordering before enabling deletion.

### R5 — High: F07 microphone consent does not survive relaunch in the UI gate
- Evidence: `bootstrapSettings` imports `mic_consent` and deletes the localStorage key (`src/lib/rust/settings.ts:170-173,215`); `hasMicConsent()` reads only `localStorage` (`src/lib/mic-consent.ts:59-60`); `syncMicConsent()` invokes Rust and ignores the returned boolean (`settings.ts:64-65`, `src/main.tsx:79`). `settings-sync.ts:68-74` only copies Rust consent back to localStorage when a `settings-changed` event arrives, and `sync_mic_consent` emits none. `answerMicConsent` writes localStorage immediately, which the next boot deletes again.
- Impact: after every relaunch the backend is re-asserted granted but the UI gate (`hasMicConsent`, `requestMicConsent`, `primeMicrophoneLabels`) sees false and prompts again; F06/F07 "mic consent persists" exit criterion is not met. Existing `rust-settings.spec.ts` only exercises the command, not `hasMicConsent()`/dialog after reload.
- Required fix/tests: rehydrate the transition localStorage copy from the `syncMicConsent()` result (or make `hasMicConsent` read the Rust cache with hydration/fallback), keep denial clearing intact, and add an E2E that grants consent, reloads, and verifies backend + UI gate without a new prompt; keep `mic-consent-check.ts`/`mic-resolver-check.ts` green.

### R6 — High: m/30 SEC01 authorization coverage is incomplete and drift-prone
  - Evidence: `m/30-sec01-ai-stt-authz` (`src-tauri/app-core/src/command_auth.rs`) adds 8 AI + 8 STT + `configure_stt_streaming` (17 commands) and guards them in `ai_commands.rs`/`stt_commands.rs`/`lib.rs:135`. The registered command list still contains unguarded AI/STT/network surfaces: `feed_stt_streaming_audio`, `commit_stt_streaming`, `byok_test_streaming`, `byok_test_connection`, `custom_stt_batch`, `custom_stt_batch_test`, `custom_stt_stream_test` (`src-tauri/src/lib.rs:397-405,439`), plus `set_mic_consent` (`src-tauri/src/mic_permission.rs:53-54`, required by S12), and all audio/capture/window/shortcut commands. `m/29` @ `0810548` also adds `stt_clear_legacy_import_marker` (`src-tauri/src/lib.rs` registration; `src-tauri/src/stt_commands.rs`), which must join the STT policy in `m/31`/final SEC01. There is no guard comparing `generate_handler![]` with `allowed_windows_for_command` or asserting every protected command calls `require_command_window`.
- Impact: history/library/capture windows can still reach legacy network/streaming/consent endpoints; future commands can silently bypass policy. Note for final SEC01: `close_history_wing`/`close_library_wing` are invoked by their own wings, and capture commands by capture overlays — policy must allow each window's own lifecycle commands, not blanket-deny them.
- Required for clearance/follow-up: cover or explicitly hand off all remaining AI/STT/network/session commands (prefer adding `feed`/`commit`, BYOK/legacy custom STT, `set_mic_consent` in this branch or an immediately tracked SEC01 remainder with tests), add a policy drift guard/test, and document the remaining window-command policy before SEC01 final.

### R7 — Medium: H01 STT E2E (`m/29`) adds a production endpoint override for built-in keys and has marker cleanup flakiness
- Status: **CLEARED (Documentor, 2026-12-28)** on `m/29-stt-service-e2e` @ `0810548` (parent `0a1983a` merges integration `3c1ce66`). Review verified:
  - `validate_builtin_endpoint_override(raw, has_transient_key)` (`src-tauri/app-core/src/stt/mod.rs`) rejects `endpointUrl` whenever no transient `request.apiKey`/variables `api_key` is supplied, and only then allows loopback http/https via `validate_loopback_endpoint_override`.
  - `resolve_batch_request` (`src-tauri/src/stt_commands.rs`) validates the override before any `stored_secret` lookup; stored secret is loaded only when no override; E2E uses transient `"groq-test-key"`; Rust tests cover stored-key reject, transient loopback allow, non-loopback reject, no-override none.
  - `stt_clear_legacy_import_marker` + core `clear_legacy_import_marker` delete only `legacy_stt_import_version`; spec `before()`/`after()` use it (try/catch) so reruns start clean; E2E spec `after()` deletes providers and leaves dashboard `/chats`.
  - Residual/non-blocking follow-ups: new `stt_clear_legacy_import_marker` command is not yet in the AI/STT window-auth policy (track under R6 when m/31/final SEC01 lands); branch CI/merge waits for OC1 m/23 harness fix to land or be merged/rebased into m/29; no desktop E2E was run locally per policy.
- Original evidence (pre-fix): `m/29` added `SttBatchRequest.endpoint_url` and applied it to built-in batch configs after resolving the provider key; loopback-only still allowed a stored built-in Groq key to be sent to a loopback listener. The E2E used `settingsReset("legacy_stt_import_version")`, which was not a known setting key so marker cleanup was a no-op.
- Required (satisfied by `0810548`): reject `endpoint_url` on the stored-key path; keep loopback validation for transient-key E2E; add a marker reset command/tests; CI gate remains coordinator-owned.

### R8 — Medium: m/23 SEC02 retention leaves deleted-conversation audio forever; overflow semantics conflict with the kept-forever invariant
- Evidence: `src-tauri/src/db/migrations/transcript-events.sql:52-68` creates `transcript_dead_letter_audio` with `conversation_id TEXT` but no `FOREIGN KEY ... ON DELETE SET NULL` (unlike `transcript_events` at line 33); `src-tauri/app-core/src/db/conversations.rs:279-294` deletes messages then the conversation only. Retention prunes only `conversation_id IS NULL` or overflow (`m/23`: `src-tauri/app-core/src/db/transcripts.rs:320-351`), so dead-letter audio tied to a deleted conversation is never orphan-pruned. `prune_dead_letter_overflow` caps all rows (including conversation-owned) to the newest 20, which deletes conversation-owned audio and conflicts with PLAN's "conversation-owned rows are kept forever" unless that invariant is explicitly scoped to transcript events. m/23's `security-hygiene` clear test only checks regex/UI status and never seeds rows or verifies the removed count/actual DB state (unlike `rust-settings.spec.ts`).
- Required: add FK `ON DELETE SET NULL` via a new migration or update/delete dead-letter rows in `delete_conversation`, with a test; get an explicit decision/ADR on whether the cap applies to conversation-owned dead-letter rows (and align UI copy/tests); strengthen the E2E to seed dead-letter audio and assert list/count after clear; note startup retention has unit tests but no real-app boot assertion. m/23 local commits also need push/rebase/CI after the harness fix.

### R9 — Medium: AI02/AI03 cancellation, probe redaction, and provider-delete gaps
- Evidence:
  - `src-tauri/app-core/src/ai/gateway.rs:138-165,432-463`: `read_non_streaming` never polls `CancelToken`, and `req.send()` is not raced against cancellation; `chat_cancel` while a non-streaming request is connecting/reading only takes effect after the request finishes (up to connect/total timeout). The AI02 E2E only cancels an SSE stream after a delta.
  - `src-tauri/src/ai_commands.rs:447`: the vision wrong-answer message embeds up to 120 chars of model output without applying `Redactor`; a model/provider that echoes the API key in its reply leaks it into `VisionProbeResult.message` (existing E2E uses "blue", not an echoed key).
  - `src-tauri/src/ai_commands.rs:339-352`: connection tests ignore rendered template variables/custom auth headers and use a Bearer-only legacy probe; custom providers that use `x-api-key` or variable-driven URLs can fail falsely. `provider_delete` in Rust (`src-tauri/app-core/src/db/providers.rs:413-...`, `src-tauri/src/db/commands.rs:407-412`) does not tear down active STT streaming sessions; only TS `CustomProviderList.tsx:59` currently does.
- Required: make non-streaming requests/body reads cancellation-aware and add a Rust/E2E cancel test; redact vision messages and add an echoed-secret test; verify/adjust connection probe for custom templates; ensure provider deletion tears down streaming sessions from Rust once streaming is Rust-owned; validate provider kind on AI/STT read paths.

### R10 — Medium: F07 state-updater side effects and duplicate writes
- Evidence: `src/contexts/app.context.tsx:108-111,125-130,165-170` performs `setSetting` inside React state updater functions; `useSystemPrompts.ts` `applyEffectivePrompt` calls wrapped `setSystemPrompt` (which also persists) and then calls `setSetting(SYSTEM_PROMPT, ...)` again. Under React StrictMode/dev this can double-invoke updaters and emit duplicate IPC writes/events; `setSetting`'s rollback captures `previous` at call time and can restore a value that never persisted when multiple writes to the same key fail.
- Required: move persistence outside state updaters (compute next value, update state and queue the write without side effects inside the updater), remove duplicate prompt writes, and test rapid same-key writes/rollback.

### R11 — Planned cutovers still live in integration (release blockers, not new regressions)
- Evidence: `src-tauri/capabilities/*.json` still grant `http:default` to all windows; `src/lib/functions/ai-response.function.ts`, `fetch-models.function.ts`, and `stt.function.ts` still import `@tauri-apps/plugin-http`; CSP `connect-src` still allows `https:`, `http://localhost:*`, `ws:`, `wss:`; AI/STT legacy paths still carry keys in localStorage/variable maps until AI03/STT02/F07 fixes. README line 63 says provider keys stay in local settings (stale once keychain cutover lands).
- Required: AI03/STT02 must remove plugin-http/localStorage secrets and pass only provider id/config references to Rust; SEC01 final must remove capabilities/CSP exceptions and extend `rust-boundary-check.ts`; V01 must update README/SECURITY/architecture docs and consider adding a decision record (no ADR convention exists yet; `docs/rust-native-migration` is currently the only decision log).

### R12 — Documentation/tracking gaps observed
- `TASKS.md` still listed AI02/STT01 as in-progress branches (`m/16`/`m/19`), F07 at old `a8abacb`, H01/ SEC rows stale, and no review findings; `PROGRESS.md` was last updated at bc652b0 and its worker map still showed old branches. Updated by this docs commit; maintain on every merge/CI/review. README architecture/security claims and missing API/cancellation gotchas need V01 pass; no `docs/decisions` ADR convention exists.

## Verification checklist after each worker report
1. Inspect worker worktree branch: `git -C <worktree> status`, `git log --oneline origin/migration/rust-native..HEAD`, `git -C <worktree> diff --stat origin/migration/rust-native...HEAD`.
2. Review actual diff (not just report) for guard weakening, scope creep, secrets, unwrap, Windows/CI issues.
3. Coordinator local checks on branch:
   - In coord worktree: `git fetch origin && git checkout -B verify/<task> <worker-branch>` (or merge in coord).
   - `npm run guards`, `npx tsc --noEmit`, `cargo test --manifest-path src-tauri/Cargo.toml --locked`, `cargo test -p streaming-stt --manifest-path src-tauri/Cargo.toml --locked`, `cargo test -p hyperly-core --locked` (once exists).
4. Push branch: `git push -u origin <branch>`.
5. Dispatch E2E: `gh workflow run desktop-e2e.yml --ref <branch>`; monitor both jobs; fix/reject on failure.
6. Merge into integration with `--no-ff` in coord worktree; push `migration/rust-native`; update TASKS/PROGRESS statuses.
7. Assign next task to free worker via wmux with explicit worktree/branch/TDD/report instructions.

## Known risks / notes
- Freepi free model routes can return HTTP 502 and drop the prompt; if a worker pane shows error, re-send task and ask worker to use `/model` if needed.
- Both Q01 and F01 add steps to `.github/workflows/desktop-e2e.yml`; expect a simple merge conflict in coordinator merge; resolve keeping both Q01 guards step + F01 core test step.
- `overlay_surface_state` is used by e2e smoke; keep it despite no src caller.
- `dead-continuous-mode-check.ts` deliberately pins `manual-stop-continuous` currently; Q05 updates it to assert absence (never delete guard).
- `byom-scope-check.ts` currently asserts `http:default` capability + tauriFetch; update only at AI/STT cutover (AI04/STT03/SEC01), not earlier.
- `npm ci` reports 3 dev vulnerabilities (1 moderate/1 high/1 critical); CI's `npm audit --level=high --omit=dev` passes baseline; recheck at V01.
- `main` repo has untracked agent directories and graphify-out; leave alone.
- 5th worker OC3 launched by user 2026-12-28: surface `surf-007042c3-2d3a-47e9-8492-b6fd9d842846`, worktree `Hyperly-wt\oc3`, branch `m/26-window-authz` (SEC01 per-window command authz slice). User directive: continue autonomously through the night; at end merge all task branches into `migration/rust-native`; DO NOT touch `main` until explicit user approval; every feature must remain intact (V01 verifies full workflow).- F07 review found blockers: selected AI/STT provider keys must be string ids (Rust F06 expect_string) not {provider,variables} objects; provider-variables.ts still localStorage while boot import imports and deletes those keys; OC2 fixing + guards. H01 provider-secrets spec (OC1 @ 25d62b3) pushed, CI 52186414321 running. RUST1 on AI02 m/16 (gateway/http/models WIP), FE2 on STT01 m/19 (stt/ WIP), OC3 on m/26 command_auth WIP.- Worker assignments updated: freepi worker 1=RUST1 (AI02 m/16), freepi worker 2=FE2 (STT01 m/19), oc worker 1=OC1 (SEC02 m/23), oc worker 2=OC2 (F07 m/13 -> AI03 next), oc worker 3=OC3 (SEC01 window authz m/26 -> H01 ai-gateway E2E spec m/28 next). User reminder: instruct all oc workers to report at each turn and never sit idle after completing.