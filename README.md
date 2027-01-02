# Hyperly

_One overlay, no tab, no trace._

[![Built with Tauri](https://img.shields.io/badge/Built%20with-Tauri-orange)](https://tauri.app/)
[![Frontend](https://img.shields.io/badge/Frontend-React%20%2B%20TypeScript-blue)](https://react.dev/)
[![License](https://img.shields.io/badge/License-GPL--3.0-blue)](./LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Windows-0078D4)](https://www.microsoft.com/windows)

**Hyperly is a privacy-first AI overlay for the desktop.** It floats above whatever
you are doing — a video call, a terminal, a browser tab — and answers questions,
transcribes the conversation, and captures your screen without ever becoming another
window to manage. No account. No bot joining your calls. Nothing you do leaves your
machine except the API calls you configure yourself.

Built with **Tauri 2 + React + TypeScript**. The speech models ship inside the
installer, and Hyperly is free forever on your own provider keys.

---

## Two modes

### Ask — an answer to anything on screen

Type a question, dictate it with push-to-talk, or hand Hyperly your screen: full
screen capture, drag-select a region, attached files, or **Use image** so every
message carries a fresh screenshot. Text files and PDFs are parsed locally and stay
in context for follow-up questions. Answers stream in as Markdown with suggested
follow-up chips, and every conversation is saved to a local database you can
search, export, or delete.

### Listen — live transcription of both sides of a conversation

Press **Start** and Hyperly transcribes two channels at the same time:

- **User** — your microphone
- **System** — whatever the computer is playing (Zoom, Teams, a video in another tab)

The two stay separate end to end — in the transcript, and in what the model is
told — so it always knows what *you* said versus what the meeting said, even when
you talk over each other. Three capture behaviours: **Manual** (you send a clip
when you decide), **Auto** (responds when the conversation pauses or asks
something), and **Questions** (answers questions from the room, keeps the rest for
you). The microphone is never opened until you accept the in-app consent prompt,
and the capture engine never starts on its own.

---

## Highlights

- **Self-contained** — Silero VAD and the ONNX runtime are bundled
  (`public/vad/`); a first run needs no model downloads and works offline.
- **Invisible by design** — the overlay is built to stay out of screen shares,
  recordings and screenshots, never steals focus from the app you are in, and the
  taskbar icon can be hidden too.
- **Bring your own keys** — choose a built-in provider or add an
  OpenAI-compatible endpoint (base URL, key, model); model lists auto-detect on
  OpenAI-compatible endpoints, including local servers such as Ollama. Your
  account, your limits — none from us.
- **Live speech-to-text** — Deepgram, ElevenLabs, OpenAI, AssemblyAI and Gemini
  stream over WebSockets (shared by Ask and Listen), with auto or a specific
  language; Groq Whisper is the one explicit batch provider. No silent fallback.
- **Private by architecture** — chats, meetings, transcripts and files live in a
  local SQLite database on your machine, accessed only through the Rust backend.
  The Rust provider store keeps API keys in the OS credential store (Windows
  Credential Manager, macOS Keychain, Linux Secret Service) with origin binding
  and fail-closed behaviour when the store is unavailable. The AI UI/context/
  runtime use the Rust gateway and provider store (AI03 slice 2, AI04); the STT
  UI/context/runtime use the Rust STT provider store and batch/streaming
  commands (STT02 slice 2b, STT03), with legacy TS STT runtime removed. The
  WebView has no HTTP plugin or wildcard HTTP capability grants (SEC01 final);
  see [SECURITY.md](./SECURITY.md). There is no Hyperly cloud, and nothing you
  write trains anything.
- **Keyboard-first** — global hotkeys summon it from inside any app (table below),
  and single keys scroll the answer or transcript once the overlay has focus.
- **Everything else** — light and dark themes, a relay panel with searchable
  history, custom prompts with knowledge files, a document library, and a full
  dashboard in its own window.

---

## Run it on another machine

Nothing is baked in at build time — there is **no `.env` to copy**. Provider keys,
endpoints and prompts are entered in the app's own Settings on whichever machine
it runs on (the `.env.example` in this repo exists only to document that rule).

### 1. Prerequisites

| Requirement | Notes |
|---|---|
| **Node.js ≥ 22.6** and npm 10+ | Node 22 LTS or 24 recommended. The regression-guard suite needs 22.6+ (TypeScript type-stripping) and two guards import `node:sqlite` (22.5+). |
| **Rust stable** via [rustup](https://rustup.rs) | Windows: the MSVC toolchain with the C++ build tools, or MinGW64 — [BUILD.md](./BUILD.md) covers both and the PATH setup. |
| **WebView2 runtime** (Windows) | Preinstalled on Windows 11; on Windows 10 install the [Evergreen runtime](https://developer.microsoft.com/en-us/microsoft-edge/webview2/). |
| macOS / Linux | Buildable from the same commands (Xcode CLT on macOS, Tauri's system packages plus PulseAudio on Linux). Windows is the primary tested target. |

### 2. Get the code

```powershell
git clone https://github.com/attaquarks/Hyperly.git
cd Hyperly
npm install
```

### 3. Run in development

```powershell
npm run tauri dev
```

The first run compiles the Rust backend and takes a few minutes; after that the
overlay window opens. Port **1420** must be free — Vite runs in strict-port mode,
so stop any other dev instance first. (On Windows the `npm run tauri` wrapper
locates cargo and falls back to the GNU toolchain automatically; see BUILD.md.)

### 4. First-run setup, inside the app

1. **Microphone** — the first capture shows Hyperly's own consent prompt; nothing
   records until you accept. On Windows also allow *Settings → Privacy →
   Microphone* for desktop apps, or capture will be silent.
2. **Audio settings** — pick your input device. System-audio capture follows the
   default output device, so set that to the device the meeting plays through.
3. **Providers** — Settings → AI and Speech-to-text: paste an API key or point at
   a local endpoint. Nothing is needed just to build and launch.
4. **Then** — Listen → *Start*, or focus the Ask panel and press *Space*.

### 5. Verify the checkout

```powershell
npm run guards      # full regression-guard suite (needs Node >= 22.6)
npx tsc --noEmit    # type-check
```

CI runs `npm run build` (`tsc` + Vite), `npm run guards`, `cargo check` and
`cargo test -p hyperly-core`. The Desktop E2E workflow additionally runs the
`streaming-stt` crate tests, the Rust unit tests, and the WDIO suite against both
the embedded bundle and the Vite dev-server mode.

### 6. Build an installer

```powershell
npm run tauri build
```

The bundle lands in `src-tauri\target\release\bundle\` (`.msi` / `.exe`; `.app` /
`.dmg` on macOS). Toolchain deep-dives and Windows troubleshooting live in
[BUILD.md](./BUILD.md).

---

## Global shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl+Shift+D` | Open / close the dashboard |
| `Ctrl+\` | Show / hide the overlay |
| `Ctrl+Shift+I` | Bring the overlay forward and focus the composer |
| `Ctrl+Shift+A` | Voice input (Ask push-to-talk) |
| `Ctrl+Shift+M` | Toggle system-audio capture (Listen) |
| `Ctrl+Shift+S` | Screenshot, routed to the panel you were last on |

With a panel focused, **Space** starts/stops capture in Listen and pushes to talk
in Ask — except in a text field, where it types a space. Every binding is
rebindable under Settings → Shortcuts.

---

## Download

Pre-built installers are published on the
[Releases](https://github.com/attaquarks/Hyperly/releases) page (`.msi` / `.exe`).
No account is needed, and there is no auto-updater — new builds appear on Releases.

---

## Architecture

Hyperly is a React/TypeScript WebView over a Rust core with a thin Tauri command
layer. The boundary keeps SQLite, secrets, policy and long-lived state in Rust.

- **WebView UI (`src/`)** — React pages, hooks and contexts. Rust-backed state
  is reached through typed command wrappers under `src/lib/rust/` (SQLite
  repositories, settings, provider store/keychain, AI gateway, STT batch/stream
  adapters and OCR). Runtime TypeScript never opens SQLite and never imports an
  HTTP plugin: `@tauri-apps/plugin-sql` and `@tauri-apps/plugin-http` are removed
  from the JS dependencies, and neither capability file grants `sql:*` or
  `http:default` (`scripts/rust-boundary-check.ts`).
- **Tauri command layer (`src-tauri/src/`)** — window and capture lifecycle,
  shortcuts, command authorization (`command_auth.rs` +
  `hyperly_core::command_auth`), the Rust-owned external-link opener, AI/STT
  commands, the OCR command, and registration of `tauri-plugin-sql` that owns
  the SQLite preload and migrations. Rust repositories borrow the plugin's pool;
  all provider, STT and OCR network egress runs in Rust (reqwest/gateway), so
  the WebView only sees Rust commands. Rust opener/shell registrations remain;
  their JS plugins/capability grants are absent.
- **Tauri-free domain crate (`src-tauri/app-core/`, crate `hyperly-core`)** —
  errors, URL/redirect policy, redaction, SSE/JSON-path/template primitives,
  provider/STT registries, SQLite repositories (conversations, messages,
  prompts, settings, transcripts, providers), secret-store and origin-binding
  abstractions, and AI/STT/OCR core logic. It has no Tauri dependency, so
  `cargo test -p hyperly-core` runs without WebView2. `streaming-stt/` is a
  second Tauri-free workspace crate for the WebSocket STT engine.
- **Persistence, settings and legacy import** — local SQLite holds
  conversations, messages, prompts, provider metadata and durable transcript
  events/dead-letter audio. Non-secret settings live in the Rust settings store
  (`app_settings`) and migrate once through a versioned, transactional
  `state_import_legacy` import. The Rust provider store keeps provider secrets in
  the OS credential store, with origin binding and fail-closed behaviour; only
  non-secret provider variables and masked metadata leave Rust. The AI UI and
  runtime are cut over to that store, and the one-time AI legacy import is
  verify-before-delete (retaining legacy keys on skipped/needs-reentry data).
- **Window-scoped command authorization** — protected commands are allowlisted
  by exact window label: `main` and `dashboard` may invoke the full protected
  command set (database, settings, providers, AI/STT/streaming, network/consent,
  window/UI and external open); `history-wing` is limited to
  `conversations_list`, `close_history_wing` and the two overlay-backdrop
  commands (`set_overlay_backdrop`, `get_overlay_backdrop_capabilities`);
  `library-wing` to `close_library_wing` plus those backdrop commands
  (`dashboard` may query `get_overlay_backdrop_capabilities` only);
  `capture-overlay-*` to its capture/close lifecycle; and an explicit
  five-command pure/public allowlist is the only exemption. All 97 registered
  commands are policed or explicitly public (92 window-policied + 5 public),
  and `scripts/command-authz-drift-check.ts` fails CI on drift. See
  [ADR-0007](./docs/decisions/0007-window-command-authorization.md).
- **Overlay native glass + dashboard glass system (landed)** —
  the overlay windows (main, history wing, library wing) share one lightweight
  `OverlayGlass` CSS surface (tint driven by the Opacity setting, static rim,
  gradients and specular sheen). Real desktop blur is done by the operating
  system through the platform adapter `src-tauri/src/overlay_backdrop.rs`
  (`set_overlay_backdrop` / `get_overlay_backdrop_capabilities`, allowed for the
  overlay windows only; dashboard may query capabilities): Windows 10 uses
  native blur-behind, Windows 11 22H2+ uses DWM Acrylic, macOS uses
  `NSVisualEffectView` vibrancy, and unsupported platforms keep the transparent
  glass without blur. There is no desktop capture, JPEG pipeline, IPC frame
  stream or WebGL shader. The overlay UI stays transparent with white hairlines
  and white text. The dashboard has its own fixed glass design system (see
  `src/global.css`): atmospheric shell, layered glass cards/panels, smoked glass
  sidebar, accent palette and refined controls — no user-facing opacity/blur
  settings. The `#overlay-glass-settings` panel
  (`og-opacity`, `og-blur` switch, Card/Pill shape, `og-reset`) stores local
  preferences at `hyperly.overlay-glass` (`{ opacity, blur, shape }`; legacy
  numeric blur migrates to boolean; first read carries over only a valid shape
  from `hyperly.liquid-glass` without touching old keys). Refraction/optics
  presets, the Window Transparency slider, the vendored `@ybouane/liquidglass`
  library, the desktop capture pipeline, the duplicate header OCR button and
  `quick-liquid` are gone. See
  [ADR-0008](./docs/decisions/0008-liquid-glass-overlay-architecture.md).
- **Verification** — `npm run guards` auto-discovers every
  `scripts/*-check.ts` guard (source invariants plus real-module fixtures, e.g.
  settings/transcripts/provider state, retention, URL policy, redaction). The
  `e2e/` WDIO suite drives the real Tauri app against both the embedded bundle
  and the Vite dev server in CI. Decision records live in
  [`docs/decisions/`](./docs/decisions/).

> **V01 state (complete on integration):** AI03 slice 2, AI04, STT02 slice 2b,
> STT03, SEC01 part 1 (window command authorization + drift guard) and
> SEC01-final part 2 (HTTP plugin removal, capability lockdown, narrowed CSP
> and extended boundary guard), OCR01 and H01 are landed on integration. The
> milestone PR is gated on user approval. See [SECURITY.md](./SECURITY.md).

---

## Repository layout

| Path | What it holds |
|---|---|
| `src/` | React + TypeScript frontend (overlay, dashboard, settings) and `src/lib/rust/` command wrappers |
| `src-tauri/src/` | Tauri command layer — windows, capture, shortcuts, command authz, SQLite registration, AI/STT/OCR commands |
| `src-tauri/app-core/` | `hyperly-core` Tauri-free crate — domain primitives, repositories, secrets, AI/STT/OCR/retention core |
| `src-tauri/streaming-stt/` | Tauri-free WebSocket streaming-STT engine crate |
| `scripts/` | Regression guards behind `npm run guards` |
| `e2e/` | WDIO desktop end-to-end suite (embedded bundle + dev-server mode) |
| `public/vad/` | Bundled speech runtime (Silero VAD, ONNX runtime, worklet) |
| `docs/decisions/` | Short architecture decision records |
| `BUILD.md` | Toolchain setup and troubleshooting |

---

## Feedback & bug reports

Found a bug or have an idea? Open a
[GitHub issue](https://github.com/attaquarks/Hyperly/issues).

## License

Hyperly is released under the **GNU General Public License v3.0** — see
[LICENSE](./LICENSE). The code is open; the brand is `Hyperly`, owned by this
repository. Hyperly began as a fork of Pluely v0.x (GPL-3.0): the Pro, payment
and analytics layers were removed, the remainder rebranded and re-released as
Hyperly. If you fork it, pick your own name and identifiers (`productName` and
`identifier` in `src-tauri/tauri.conf.json`).

## Acknowledgments

- **[Tauri](https://tauri.app/)** — desktop framework
- **[tauri-nspanel](https://github.com/ahkohd/tauri-nspanel)** — macOS native panel integration for Tauri
- **[shadcn/ui](https://ui.shadcn.com/)** — UI components
- **[@ricky0123/vad-web](https://github.com/ricky0123/vad-web)** and **[Silero VAD](https://github.com/snakers4/silero-vad)** — the bundled voice activity detector
- **[Pluely](https://github.com/iamsrikanthnani/pluely)** — the GPL-3.0 codebase Hyperly was forked from

## Links

- **Repository:** [github.com/attaquarks/Hyperly](https://github.com/attaquarks/Hyperly)
- **Issues:** [GitHub Issues](https://github.com/attaquarks/Hyperly/issues)
- **Releases:** [GitHub Releases](https://github.com/attaquarks/Hyperly/releases)
