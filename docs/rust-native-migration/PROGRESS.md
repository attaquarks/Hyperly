# Coordination Progress Log

## Fixed endpoints / commands
- Coordinator pane surface: `surf-c1c15be1-7954-4120-a269-a0b4ed335d3d` (coord worktree `Hyperly-wt\coord`, branch `migration/rust-native`)
- freepi worker 1 (RUST1): `surf-bc93c1dd-facd-4ffb-aede-2fc34a7c5f77` — worktree `Hyperly-wt\rust1`, branch `m/16-ai-gateway` (AI02)
- freepi worker 2 (FE2): `surf-ed4a7b1d-17e0-496e-89f8-1940af77a83d` — worktree `Hyperly-wt\fe2`, branch `m/19-stt-service` (STT01)
- oc worker 1 (OC1): `surf-c7bc3e6c-e3f1-42e6-859c-d30f7910388c` — worktree `Hyperly-wt\oc1` (H01 m/24 + SEC01 m/25; now SEC02 slice `m/23-retention-security`)
- oc worker 2 (OC2): `surf-ce4dc1ac-ab81-43a7-90d5-ac1ff4dfaf1d` — worktree `Hyperly-wt\oc2`, branch `m/13-switch-settings` (F07)
- oc worker 3 (OC3): `surf-007042c3-2d3a-47e9-8492-b6fd9d842846` — worktree `Hyperly-wt\oc3`, branch `m/26-window-authz` (SEC01 per-window authz)
- User renamed workers 2026-12-28: freepi worker 1/2, oc worker 1/2/3; always match the surface + worktree + branch above.
- Coordinator worktree: `C:\Users\Atta\Documents\Projects\Hyperly-wt\coord` (branch `migration/rust-native`)
- Integration remote: `origin/migration/rust-native`
- User's running checkout: `C:\Users\Atta\Documents\Projects\Hyperly` on `main` — NEVER switch branches or edit files there.
- `main` baseline kept at `3801edc`.
- Send to a worker: `wmux send --surface <id> "<text>"` + `wmux send-key enter --surface <id>`.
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

## In progress
### Current state 2026-12-28 (night)
- Integration tip 6465795 (pushed): H01 provider-secrets spec merged 6465795 (CI 52186414321 green). Active branches: RUST1 AI02 m/16 (fixes pending), FE2 STT01 m/19 pushed CI 52187846834, OC1 SEC02 m/23, OC2 F07 m/13 fixes+E2E, OC3 SEC01 window-authz m/26 pushed CI 52187623028; coordinator to review/push AI02 after fixes and F07 after fixes.
- OC1 m/25 merged; next H01 slices: provider-secrets after AI01, ai-gateway after AI02, stt-service after STT01, F07 cross-window sync after F07; OC1 prepared F07 follow-up plan (screenshot_config via AppProvider; flagged PersonalContext staleness + bootstrapSettings not awaited to OC2, OC2 adding fixes + boot-hydration-check guard).
- OC2 F07 (`m/13-switch-settings`): 5 commits through 5615c54 + fixes in progress (main.tsx await bootstrap, PersonalContext settings-changed subscription, boot-hydration-check).
- AI01 MERGED at ebd9997. Active: RUST1 starts AI02 (`m/16-ai-gateway`), FE2 starts STT01 (`m/19-stt-service`), OC1 adds H01 provider-secrets spec on `m/24` (merge integration first), OC2 merging integration into F07 (`m/13-switch-settings`) for final report, OC3 (5th worker, surface `surf-007042c3-2d3a-47e9-8492-b6fd9d842846`, worktree `Hyperly-wt\\oc3`) on SEC01 per-window command authorization slice `m/26-window-authz`.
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