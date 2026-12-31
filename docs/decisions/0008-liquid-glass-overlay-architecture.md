# 0008 - Overlay clear-glass architecture

- **Status:** Accepted — clear-glass v2 landed on `migration/rust-native`
  (Task A `ddf5668` backdrop capture; Task B `092524a` settings module +
  minimal dashboard; Task C `a144379` shared `OverlayGlass`, overlay/wings CSS
  and vendored library; Task E tests/guards/docs)
- **Date:** 2026-12-31
- **Scope:** `src/vendor/liquidglass/`, `src/lib/overlay-glass.ts`,
  `src/pages/app/components/OverlayGlass.tsx`,
  `src/pages/app/components/OverlayChrome.tsx`, `src/pages/HistoryWing.tsx`,
  `src/pages/LibraryWing.tsx`, `src/global.css`,
  `src/pages/settings/components/{LiquidGlassSettings.tsx,Theme.tsx}`,
  `src/contexts/theme.context.tsx`, `src/config/constants.ts`, `src/main.tsx`,
  `src-tauri/src/backdrop.rs`, `src-tauri/src/lib.rs`,
  `src-tauri/app-core/src/command_auth.rs`, `package.json`,
  `package-lock.json`, `scripts/overlay-glass-check.ts`,
  `e2e/test/overlay-glass.spec.ts`
- **Reference:** `docs/rust-native-migration/TASKS.md` and
  `docs/rust-native-migration/PROGRESS.md` (the migration ledger owns task
  status; this ADR records the binding UI architecture decision).

## Context

The earlier overlay glass systems layered painted scenes, multiple sub-surface
glass blocks, CSS variables, preset optics and an opt-in refraction engine over
the window. That produced visual noise, per-theme variants and a heavy settings
surface. The product now wants one clear, minimal glass panel per overlay
window that looks like the live desktop behind it, with only opacity, blur,
brightness and Card/Pill geometry configurable.

## Decision

1. **One WebGL shader, vendored.** `@ybouane/liquidglass@1.0.3` (MIT) is
   vendored at `src/vendor/liquidglass/` (`index.js` exact build copy,
   `index.d.ts`, `README.md`, `LICENSE`). No npm dependency is added; the
   previous overlay shader dependency (`quick-liquid`) was removed from
   `package.json`/`package-lock.json`, and `src/lib/liquid-glass/` was deleted.
2. **Live desktop backdrop capture (Rust, memory-only).**
   `src-tauri/src/backdrop.rs` exposes `start_overlay_backdrop` and
   `stop_overlay_backdrop`. The first start spawns one background thread that
   captures each active glass window's screen region (Windows GDI BitBlt, ~10
   fps, JPEG quality 75), skips unchanged frames via a subsampled checksum and
   emits the base64 JPEG over `overlay-backdrop-frame` to that window only.
   Frames stay in memory — never written to disk, logs, DB or network. The
   thread exits when the active-window registry empties. Non-Windows builds
   compile to a stub that emits no frames, leaving a transparent text-only
   fallback. `OVERLAY_BACKDROP_COMMANDS` authorizes both commands for exactly
   `main`, `history-wing` and `library-wing` (not `dashboard`).
3. **One shared glass component for all overlay windows.**
   `src/pages/app/components/OverlayGlass.tsx` renders the library root
   (`.hyperly-glass-root[data-glass-ready]`), the hidden JPEG source canvas
   (`.hyperly-glass-source`) and the single glass layer
   (`.hyperly-glass-layer`). It listens for `overlay-backdrop-frame`, decodes
   with `createImageBitmap`, drops intermediate frames while a decode is in
   flight, draws the latest frame, lazily initialises `LiquidGlass` on the
   first frame, calls `markChanged(source)` after each frame and writes
   `toLiquidGlassConfig(settings, cornerRadius)` to `data-config` live.
   `OverlayChrome` (main overlay, radius 28/36) and `HistoryWing` /
   `LibraryWing` (radius 22) all mount this same component; there is no
   sub-surface glass component, painted scene, aurora, `lg-*` surface,
   `--lg-*` variable or `backdrop-filter` layer.
4. **Hairline-only neutral UI.** The overlay UI sits above the glass in
   `.hyperly-overlay-ui` with white text, subtle text-shadow, transparent
   backgrounds and white hairline borders (`rgb(255 255 255 / 0.18)`, hover
   `0.42`, active `0.55`). The overlay has no dark/light theme variants and no
   theme toggle; theme is dashboard-only. Pill shape keeps compact rules via
   `.hyperly-overlay-root[data-liquid-glass="pill"]`. Wings use the same
   transparent bubble (`.hyperly-wing-shell` / `.hyperly-wing-bubble`,
   22 px radius).
5. **Minimal dashboard settings.** `src/lib/overlay-glass.ts` owns
   `hyperly.overlay-glass`: `{ opacity, blur, brightness, shape }` with
   defaults `{ opacity: 0.8, blur: 0.2, brightness: 0, shape: "card" }`.
   `normalizeOverlayGlassSettings` clamps opacity 0..1, blur 0..1 and
   brightness -0.5..0.5, validates the shape enum and never throws. Shapes are
   Card `760x560` (radius 28) and Pill `520x760` (radius 36). On first read
   with the new key absent, only a valid `shape` is carried over from the old
   `hyperly.liquid-glass` value; old keys are never written or deleted. The
   dashboard panel `#overlay-glass-settings` (`og-settings`) exposes only
   `og-opacity` (0..100 %, stored /100), `og-blur` (0..100 %, stored /100),
   `og-brightness` (-50..50 signed %, stored /100), `og-shape` with
   `og-shape-card`/`og-shape-pill`, and `og-reset`, and applies live across
   windows via the storage event.
6. **Neutral shader config, no optics controls.**
   `toLiquidGlassConfig(settings, cornerRadius)` emits the user's opacity,
   `blurAmount = blur`, brightness and corner radius with fixed neutral
   constants: refraction 0, chromAberration 0, distortion 0, specular 0,
   saturation 0, tintStrength 0, edgeHighlight 0.05, fresnel 1, shadowOpacity/
   Spread/OffsetY 0, zRadius 40, floating/button false. Refraction, chromatic
   aberration, enable/disable, appearance, material presets, quality and
   advanced controls are gone from the UI and config.
7. **Removed legacies.** The separate Window Transparency slider and its
   `TRANSPARENCY` storage key / `--opacity` CSS variable are removed; opacity
   is the only transparency control. The duplicate overlay header OCR button is
   removed; the per-room OCR buttons (`ask-ocr-button`, `listen-ocr-button`) and
   the shared Ctrl+Shift+O handler remain. The dashboard stays minimal shadcn UI
   with no glass reskin.

## Consequences / status

- Main overlay and history/library wings each render one shared
  `OverlayGlass` layer; settings changes update `.hyperly-glass-layer`
  `data-config` without reloading; `data-glass-ready="true"` once a backdrop
  frame is drawn and the shader instance exists.
- `opacity: 0` drives shader output alpha to 0, so the injected glass canvas is
  transparent while text/buttons remain; `opacity > 0` renders visible glass.
- `npx tsc --noEmit`, `npm run build`, `node --experimental-strip-types
  --check scripts/overlay-glass-check.ts`, `node scripts/run-guards.mjs` and the
  strict E2E TypeScript check are green on Task E.

## Verification / open items

- `scripts/overlay-glass-check.ts` is the single guard: it imports
  `src/lib/overlay-glass.ts` for real storage/migration/clamp/config
  assertions, checks the vendored library and absence of the old dependency, the
  three `OverlayGlass` hosts, single glass CSS contract, minimal `og-*`
  dashboard panel, removed transparency/header-OCR/old glass code, Rust
  backdrop commands + `command-authz-drift-check`, and the required E2E
  screenshots (`glass-card`, `glass-pill`, `glass-opacity-zero`, `glass-wing`).
- `e2e/test/overlay-glass.spec.ts` drives the real app: dashboard sliders
  persist to `hyperly.overlay-glass` and update live `data-config`, opacity 0
  clears injected canvas alpha while text remains, Card/Pill resize to
  `760x560`/`520x760` with cornerRadius 28/36, and both wings reach
  `data-glass-ready="true"` with radius 22.
