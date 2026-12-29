# 0006 — Rust-only network egress and capability/CSP lockdown

- **Status:** Accepted (landed on integration)
- **Date:** 2026-12-29
- **Scope:** `package.json`, `package-lock.json`, `src-tauri/Cargo.toml`,
  `src-tauri/Cargo.lock`, `src-tauri/src/lib.rs`,
  `src-tauri/capabilities/default.json`,
  `src-tauri/capabilities/cross-platform.json`, `src-tauri/tauri.conf.json`,
  `scripts/rust-boundary-check.ts`, `src/lib/rust/*`
- **Reference:** `docs/rust-native-migration/TASKS.md` SEC01 and
  `docs/rust-native-migration/PROGRESS.md` (the migration ledger owns task
  status; this ADR records the boundary decision).

## Context

The legacy WebView made provider requests through `@tauri-apps/plugin-http`, and
both capability files granted `http:default` for wildcard `http://**` and
`https://**` URLs (including arbitrary ports). The CSP `connect-src` also
allowed `https:`, `http://localhost:*`, `ws:` and `wss:`. That left a
WebView-originated network path outside the Rust URL policy, redaction, origin
binding and command authorization, even after provider secrets moved to the OS
keychain.

## Decision

1. **All network egress is Rust-owned.** Provider, STT and OCR networking runs
   in `hyperly-core` / the Tauri command layer through Rust HTTP/WebSocket
   clients under `hyperly-core::net::url_policy`. The WebView only calls Tauri
   commands.
2. **Remove the JS/Cargo HTTP plugin path.** `@tauri-apps/plugin-http`,
   `tauri-plugin-http`, its `Cargo.lock` package entries and the
   `tauri_plugin_http::init()` registration are removed. Runtime TypeScript
   imports no `@tauri-apps/plugin-http` (or JS opener/shell plugins).
3. **Lock down capabilities.** Both capability files drop `http:default` and
   all wildcard URL grants. Core window/shortcut grants remain. The JS
   opener/shell plugins have no dependency or capability grant; the Rust
   `open_external_url` command (and the Rust opener/shell registrations) stay.
4. **Narrow CSP.**
   - Production `connect-src` is exactly `'self' ipc: http://ipc.localhost`.
   - Development `devCsp` `connect-src` allows only `'self' ipc:
     http://ipc.localhost http://localhost:* ws://localhost:*` for local Vite
     HMR.
   - `img-src` keeps `https:` so remote Markdown images still render.
5. **Guard the boundary.** `scripts/rust-boundary-check.ts` asserts there are
   no JS HTTP/opener/shell dependencies/imports, no Cargo/lock/registration for
   the HTTP plugin, no wildcard http(s) capability grants, the Rust
   opener/shell registrations remain, and the production/dev CSP tokens are the
   locked-down sets.

## Consequences / status

- The WebView cannot issue arbitrary network requests; CSP changes and new
  capabilities must update `rust-boundary-check.ts` deliberately.
- Rust requests are not bound by the WebView CSP; they remain governed by the
  outbound URL policy, redirect policy, redaction and origin-binding checks.
- STT02 slice 2b and STT03 still remove the remaining legacy STT TS
  runtime/guard path; they must not reintroduce WebView networking or widen
  these grants.

## Verification / open items

- `scripts/rust-boundary-check.ts` (dependency, capability, registration and
  CSP-token checks), `npx tsc --noEmit`, `npm run guards`, and `cargo check
  --locked`.
- Desktop E2E suite (embedded + dev-server modes) exercises provider/STT flows
  after the plugin removal.
- No open boundary items for AI/STT/OCR network egress; STT02 slice 2b/STT03
  runtime cutover is tracked separately.

## Addendum — 2026-12-29 (V01 docs final B)

STT02 slice 2b (`m/43-stt-ui-wiring`, merged `6936970`) and STT03
(`m/49-stt-legacy-removal`, merged `349ee43`) landed and removed the remaining
legacy STT TS runtime/guard path. No STT cutover or WebView networking item
remains; the capability/CSP boundary is final.
