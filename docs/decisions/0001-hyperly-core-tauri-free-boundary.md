# 0001 — Tauri-free `hyperly-core` crate boundary

- **Status:** Accepted
- **Date:** 2026-12-29
- **Scope:** `src-tauri/Cargo.toml`, `src-tauri/app-core/`, `src-tauri/streaming-stt/`, `src-tauri/src/`

## Context

Hyperly's domain logic (prompt composition, registry/template parsing, URL and
redaction policy, provider/secret store, SQLite repositories, AI gateway, STT
service, OCR core) used to sit in the Tauri application crate. Tauri-linked
Windows test binaries can fail to load on CI runners without WebView2
(`STATUS_ENTRYPOINT_NOT_FOUND`), which made core behaviour hard to test without
the desktop shell. The Rust migration also needs clear ownership between
reusable domain code and Tauri-specific window/command plumbing.

## Decision

The Cargo workspace at `src-tauri/Cargo.toml` has three members:

- **`hyperly-core`** (`src-tauri/app-core/`) is a **Tauri-free** domain crate.
  It owns pure and testable building blocks and state:
  - `error`, `config`, `net::url_policy`, `net::redact`, `json_path`, `sse`,
    `template`, `registry`, `command_auth`;
  - `secrets` (credential-store trait, OS keyring implementation, origin
    binding), provider and STT stores/importers, settings and transcript
    repositories, migrations-facing SQL models;
  - `ai::prompt` and `ai::gateway`, `stt` batch/streaming-config builders,
    `ocr` core, and retention/pruning logic.
- **`streaming-stt`** (`src-tauri/streaming-stt/`) is a second Tauri-free
  workspace crate for the WebSocket STT engine. It may depend on
  `hyperly-core`; `hyperly-core` must **not** depend on `streaming-stt`.
- **`hyperly`** (`src-tauri/`, package `hyperly_lib`) is the thin Tauri
  application/command layer. It owns windows, global shortcuts, capture,
  WebView permissions, the SQL plugin registration/migrations (`tauri-plugin-sql`)
  and the `#[tauri::command]` entry points. Command handlers validate inputs,
  call `hyperly_core::command_auth::require_command_window` and then delegate to
  `hyperly-core`; they borrow the SQL plugin's SQLite pool rather than owning a
  second database connection.

Tests and business logic must live in `hyperly-core` or `streaming-stt` with
injectable seams (`SecretStore`/`MemorySecretStore`,
`Clipboard`/`MemoryClipboard`, `ScreenOcrEngine` fake, pure parsers) so they run
without a Tauri runtime.

## Consequences

- `cargo test -p hyperly-core` and `cargo test -p streaming-stt` run on Windows
  CI without loading WebView2; the desktop E2E workflow explicitly runs both.
- The Tauri layer stays small: window lifecycle and authorization, not domain
  behaviour. Domain fixes land once in `hyperly-core` rather than in commands.
- Core crates must keep their dependency surface free of `tauri` (and stay
  serializable at the command boundary via serde DTOs).
- This is an ownership/testability boundary, not an OS sandbox: `hyperly-core`
  and the Tauri crate still run in the same process.

## Verification / open items

- Workspace members in `src-tauri/Cargo.toml`; `hyperly-core` package
  `src-tauri/app-core/Cargo.toml` has no `tauri` dependency.
- CI (`.github/workflows/desktop-e2e.yml`, `ci.yml`) runs the WebView2-free
  crate tests, `cargo check`, and the desktop suites.
- Remaining V01 cutovers (AI/STT frontend wiring, SEC01 remainder) must keep
  policy and core logic on the `hyperly-core` side of the boundary.
