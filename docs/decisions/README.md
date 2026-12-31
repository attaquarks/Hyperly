# Architecture decision records

Short, durable records of Hyperly's architecture and privacy boundaries.

## Convention

- One decision per file: `NNNN-kebab-case-title.md` (four-digit sequence,
  numbered from `0001`).
- Keep each record short: **Status**, **Date**, **Context**, **Decision**,
  **Consequences / status**, and **Verification / open items** where useful.
- Status values: `Accepted`, `Proposed`, `Superseded by NNNN`, `Deprecated`.
- Accepted records are historical decisions: do not rewrite their decision to
  match a later change — add a new record and supersede the old one.
- Reference concrete source paths, constants, commands and guard scripts so
  claims can be checked against the code. Mark anything not yet implemented as
  pending rather than describing it as current.

## Records

| ADR | Decision |
|---|---|
| [0001](./0001-hyperly-core-tauri-free-boundary.md) | Tauri-free `hyperly-core` crate boundary for domain logic |
| [0002](./0002-keychain-origin-binding-and-legacy-import.md) | OS-keychain secrets, origin binding, fail-closed and verify-before-delete legacy import ordering |
| [0003](./0003-transcript-retention-policy.md) | Orphan-only transcript retention and dead-letter cap; conversation-owned rows kept |
| [0004](./0004-turn-finalization-boundary.md) | Single resettable turn-finalization boundary (`TURN_HANGOVER_MS`, 2000 ms) |
| [0005](./0005-ocr01-screen-ocr-privacy-contract.md) | OCR01 screen-OCR privacy contract (memory-only capture, local OCR, Ask/Listen parity) |
| [0006](./0006-rust-only-egress-and-csp-lockdown.md) | Rust-only network egress, HTTP plugin/capability removal and locked-down CSP |
| [0007](./0007-window-command-authorization.md) | Window command authorization policy classes, public allowlist and drift guard |
| [0008](./0008-liquid-glass-overlay-architecture.md) | Overlay clear-glass architecture: vendored `@ybouane/liquidglass` shader over live memory-only Rust desktop backdrop capture, one shared glass layer for main + wings, opacity/blur/brightness + Card/Pill in `hyperly.overlay-glass` |
