# Coordination Progress Log

## Fixed endpoints / commands
- Coordinator pane surface: `surf-c1c15be1-7954-4120-a269-a0b4ed335d3d`
- RUST1 pane surface: `surf-bc93c1dd-facd-4ffb-aede-2fc34a7c5f77` (freepi, worktree `C:\Users\Atta\Documents\Projects\Hyperly-wt\rust1`)
- FE2 pane surface: `surf-4e3f8325-548e-4d0c-ac22-43c4b97951be` (freepi, worktree `C:\Users\Atta\Documents\Projects\Hyperly-wt\fe2`)
- OC1 pane surface: `surf-c7bc3e6c-e3f1-42e6-859c-d30f7910388c` (opencode worker, worktree `C:\Users\Atta\Documents\Projects\Hyperly-wt\oc1`; `npm ci` in progress there)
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
- FE2: Q01 COMPLETE — `m/01-e2e-harness` @ 7718471 reviewed, pushed, desktop-e2e run 52135029843 both jobs green, merged at 44c85a5 (2026-12-27). Local review: diff clean (only e2e helpers/spec/README/package + workflow guards step), tsc exit 0; local `aec-asset-provenance-check` throughput 1.84x vs 2x is a machine timing flake (branch doesn't touch scripts).
- RUST1: F01 MERGED at f08864c (2026-12-27) after E2E run 52138926729 both jobs green; local cargo test 68/68. RUST1 now on Q03 (`m/03-rust-transport-hardening`).
- FE2: Q02 E2E run 52138684439 FAILED both jobs: provider-state.spec timed out 120s because Q01 helper `reloadApp` hung on `browser.execute(() => window.location.reload())` (WebDriver script timeout). FE2 fixing reloadApp (token + setTimeout reload + wait fresh doc) and adding after hook to reset dashboard to /chats on `m/02-provider-state-fixes`.
- OC1: Q04 implemented and committed (179aabd, e367b36, a99a5ac) on `m/04-ts-transport-correctness`; review pending. G01 E2E run 52137809672 FAILED both jobs: (1) Lightning CSS drops standard `backdrop-filter` in built CSS when std+webkit both declared → only `-webkit-backdrop-filter` emitted, computed backdropFilter "none" in embedded build; (2) E2E read computed styles before they updated (shellAlpha/backdrop lag); (3) after hook left dashboard on /settings, breaking providers/smoke window heuristics. OC1 switched back to `m/02-overlay-ambient-glass` to fix all three (plus same `.glass-card`/`.glass-popover` declaration fix). New finding L29: dashboard `.glass-card`/`.glass-popover` also build to only -webkit for the same reason.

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
