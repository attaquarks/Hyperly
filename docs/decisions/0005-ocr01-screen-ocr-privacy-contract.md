# 0005 — OCR01 screen-OCR privacy contract

- **Status:** Accepted contract; slice 1 core/command + slice 2 UI wiring,
  parity and verification landed (historical pending wording below)
- **Date:** 2026-12-29
- **Scope:** `src-tauri/app-core/src/ocr/mod.rs`,
  `src-tauri/src/ocr_commands.rs`, `src/lib/rust/ocr.ts`,
  `src-tauri/app-core/src/command_auth.rs`, `src-tauri/src/lib.rs`
- **Reference:** `docs/rust-native-migration/TASKS.md` OCR01 and `PROGRESS.md`
  (the migration task ledger owns task status; this ADR records the binding
  decision).

## Context

Screen OCR lets the user pull text from whatever is on screen into Ask or
Listen without leaving the overlay. Screen content is sensitive, and the
overlay's stealth/always-on-top behaviour must not be disturbed by an OCR
action. The user-requested contract is Windows-only v1 with local OCR only and
strictly memory-only capture.

## Decision

**User action and capture (privacy/stealth invariants)**

- One shared action is exposed in two places: global overlay shortcut
  `Ctrl+Shift+O` and a small overlay button, both calling the same handler.
- Capture the monitor **under the overlay** in memory only, using the same
  monitor-selection logic as screenshots. Pixels stay in an in-memory buffer for
  OCR only: **no** screenshot/temp file on disk, **no** clipboard write, **no**
  focus change, **no** visible window/flash, and no change to overlay
  stealth/always-on-top/capture-protection behaviour.
- Run local English OCR: prefer `Windows.Media.Ocr` via the `windows` crate;
  **no network/cloud OCR**. The OCR engine is injectable (`ScreenOcrEngine`) so
  tests/E2E can use a deterministic fake. Non-Windows builds report
  `Unavailable` or hide/disable the action; v1 is Windows-only. Engine/language
  pack failures return a typed, non-crashing error with a clear message.

**Text lifecycle and mode parity**

- OCR text follows the **same lifecycle/path as screenshots** (attachment/store/
  retention/cleanup/context plumbing); no divergent OCR-only store.
- **Ask:** append OCR text to the system prompt with the fixed instruction
  exactly `Analyze this from screen` (no extra wording/format changes unless
  the existing screenshot path requires it).
- **Listen:** attach OCR text to each transcription like a `.txt` attachment,
  using the same attachment semantics/lifecycle; never replace or merge the
  separate User/System transcript blocks.

## Consequences / current implementation status

**Slice 1 present at integration:**

- `hyperly-core::ocr` validates dimensions/buffer length (rejects zero,
  overflow and > `i32::MAX`), trims engine text, treats a blank result as valid
  (`lineCount: 0`), returns engine metadata, and includes a test that the core
  leaves no temp files in a working directory.
- `ocr_scan_screen` (async Tauri command) captures the monitor under the
  invoking window via `xcap` in a blocking task, runs local OCR in a second
  blocking task, and maps failures to typed errors. On Windows the engine
  initializes COM MTA on the OCR thread, picks `en-US`, converts RGBA → BGRA in
  memory, and calls `Windows.Media.Ocr`; non-Windows uses
  `UnavailableOcrEngine`. Defender/auth: the command is in `OCR_COMMANDS`
  (`main`/`dashboard` allowed) and calls `require_command_window`.
- Typed TS wrapper `src/lib/rust/ocr.ts` exists with no UI wiring yet.

**Pending for later OCR01 slices (do not claim done):**

- Shortcut `Ctrl+Shift+O`, overlay button, one shared handler.
- Ask exact-instruction prompt integration and Listen `.txt`-attachment parity;
  audit/record screenshot lifecycle and route OCR through it.
- Slice-2 review notes already tracked: capture-vs-overlay pixels, `en-US`
  fallback behaviour, overlay-monitor capture path/authorization alignment
  (the overlay label is `main`; invoking from the dashboard must not capture the
  wrong monitor), command/capture E2E.
- Guards/E2E for no temp file, no clipboard write, no focus change, no visible
  window, local-only OCR, shortcut/button parity, mock OCR output, exact Ask
  instruction, Listen txt attachment, screenshot-path parity and failure
  handling.

## Verification state

- Rust unit tests in `src-tauri/app-core/src/ocr/mod.rs` exercise the injected
  fake engine, blank results, typed unavailability, dimension/buffer validation
  and no temp files.
- `src-tauri/app-core/src/command_auth.rs` includes `OCR_COMMANDS` in policy
  tests; `src-tauri/src/lib.rs` registers the command.
- Full privacy/UI E2E verification remains part of the pending OCR01 slices;
  this ADR's contract is binding for them.

## Addendum — 2026-12-29 (V01 residual cleanup)

This addendum records the landed state; the decision text above is unchanged.

- **Landed — slice 2 UI/wiring** (`m/34`, merged into integration; review
  finding R-OCR-1 fixed in `11cae1b`): the overlay global shortcut
  `Ctrl+Shift+O` (`src/config/shortcuts.ts`) and the overlay header button
  (`src/pages/app/components/OverlayChrome.tsx`) share one handler in
  `src/pages/app/index.tsx` that invokes `ocr_scan_screen` once. Ask appends the
  OCR text to the system prompt with the exact instruction
  `Analyze this from screen`; Listen attaches it as `screen_ocr.txt`
  (`text/plain`) through the screenshot attachment lifecycle without touching
  transcript blocks. Windows OCR recognizer fallback is restricted to English
  (`11cae1b`).
- **Landed — verification:** `scripts/screen-ocr-check.ts` pins the two triggers
  sharing one handler, memory-only capture (no temp file, clipboard, focus or
  window change), exact Ask instruction, Listen `.txt` attachment parity,
  Windows-only gating and English-only fallback; `e2e/test/screen-ocr.spec.ts`
  exercises the real overlay shortcut/button, Ask prompt (including OCR failure)
  and Listen attachment. An explicit E2E OCR mock seam replaced invoke patching
  (`3e28d3d`).
- **Still open:** the OCR contract has no further pending slice; later OCR
  changes must keep this contract and the guard/E2E coverage green.

## Addendum — 2026-12-29 (V01 docs final B)

OCR01 slice 2 landed (`m/34-ocr-ui-wiring`, final `3e28d3d`, merged `296839d`)
and the privacy guard/E2E verification is in place; the earlier "pending for
later OCR01 slices" section is historical. No open OCR01 slice remains.
