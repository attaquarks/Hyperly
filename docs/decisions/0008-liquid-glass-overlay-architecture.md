# 0008 - Overlay native glass and dashboard glass design system

- **Status:** Accepted — replaces the clear-glass v2 capture/WebGL stack on
  `migration/rust-native`.
- **Date:** 2027-01-02
- **Scope:** `src-tauri/src/overlay_backdrop.rs`,
  `src-tauri/app-core/src/command_auth.rs`, `src-tauri/src/lib.rs`,
  `src-tauri/Cargo.toml`, `src/lib/overlay-glass.ts`,
  `src/pages/app/components/{OverlayGlass.tsx,OverlayChrome.tsx}`,
  `src/pages/{HistoryWing.tsx,LibraryWing.tsx}`,
  `src/pages/settings/components/LiquidGlassSettings.tsx`,
  `src/global.css`, `src/components/**`, `src/layouts/**`,
  `src/pages/**` (dashboard), `scripts/overlay-glass-check.ts`,
  `scripts/fe-cleanup-check.ts`, `e2e/test/overlay-glass.spec.ts`.
- **Reference:** `docs/rust-native-migration/TASKS.md` and
  `docs/rust-native-migration/PROGRESS.md` (migration ledger owns task status;
  this ADR records the binding UI architecture decision).

## Context

The clear-glass v2 overlay captured the desktop with a Rust GDI BitBlt thread
(about 10 fps, JPEG over IPC) and rendered it through a vendored
`@ybouane/liquidglass` WebGL shader inside the transparent window. At opacity
100 / blur 0 the shader displayed an opaque, delayed copy of the desktop, so
dragging re-captured, re-encoded and re-rendered continuously — high CPU and
visible lag. The frontend libraries compared during the investigation are all
in-page only: they cannot blur the real OS desktop behind a transparent Tauri
window, so no JS/CSS/WebGL library can provide low-cost real desktop blur.

The product wants two settings that are cheap and honest: glass tint opacity
and native background blur, with the foreground UI always opaque. The dashboard
also needs a premium, cohesive glass appearance that does not depend on
user-adjustable transparency.

## Decision

1. **Native OS backdrop only; no desktop capture.** The Rust module
   `src-tauri/src/overlay_backdrop.rs` replaces `backdrop.rs`. It exposes
   `set_overlay_backdrop(blur, radius)` and
   `get_overlay_backdrop_capabilities()`. No thread, capture, JPEG, IPC frame
   or event remains. Platform adapters:
   - **Windows 10 (build >= 17763):** `Effect::Blur` (SWCA blur-behind) with a
     near-transparent tint; SWCA Acrylic is avoided on Windows 10 because it is
     documented to lag while dragging there.
   - **Windows 11 (build >= 22523):** `Effect::Acrylic` via DWM
     `DWMSBT_TRANSIENTWINDOW`, GPU-composited by DWM.
   - **macOS:** `window-vibrancy` `HudWindow` vibrancy (`NSVisualEffectView`),
     cleared when blur is turned off.
   - **Linux / unsupported:** capability returns `{ blur: false, material:
     "none" }`; the shared transparent CSS glass still renders without blur.
     Wayland compositor blur is not assumed.
   On Windows the window region is rounded (`CreateRoundRectRgn` /
   `SetWindowRgn`) to the CSS corner radius (card 28, pill 36, wings 22,
   scaled) while blur is on so DWM cannot paint into the transparent corners;
   the region is cleared when blur is off.
2. **Shared CSS glass surface.** `OverlayGlass.tsx` renders one
   `.hyperly-glass-root` / `.hyperly-glass-layer` per overlay window with no
   canvas and no shader. The inline CSS variables `--og-radius` and
   `--og-tint-alpha` carry the shape radius and the Opacity setting. CSS owns
   the tint, inner gradients, rim/border lighting and specular sheen; the
   foreground `.hyperly-overlay-ui` stays white, hairline-only and fully
   opaque. Opacity never changes window or foreground opacity. `OverlayGlass`
   is still shared by `OverlayChrome` (main overlay, radius 28/36 + shape size)
   and `HistoryWing` / `LibraryWing` (radius 22).
3. **Opacity + Blur + Shape settings.** `src/lib/overlay-glass.ts` owns
   `hyperly.overlay-glass`: `{ opacity, blur, shape }` with defaults
   `{ opacity: 0.5, blur: true, shape: "card" }`. Opacity is 0..1 and maps to
   tint alpha `opacity * 0.68` (0 = no tint, 1 = maximum tint). Blur is boolean;
   stored legacy numeric blur is normalised to `blur > 0`. On first read with
   the new key absent, only a valid `shape` is carried over from the old
   `hyperly.liquid-glass` value; old keys are never modified or deleted. The
   dashboard panel `#overlay-glass-settings` exposes only `og-opacity` (0..100),
   `og-blur` switch (disabled with a note when native blur is unsupported),
   `og-shape-card` / `og-shape-pill` and `og-reset`. Changes propagate to all
   overlay windows through the storage event.
4. **Command authorization.** `set_overlay_backdrop` is allowed only for
   `main`, `history-wing` and `library-wing`; `get_overlay_backdrop_capabilities`
   additionally allows `dashboard` for the settings toggle. Both call
   `require_command_window` and are covered by
   `scripts/command-authz-drift-check.ts`.
5. **Dashboard glass design system (fixed, no user controls).** The dashboard
   uses one CSS-first material system in `src/global.css`: semantic palette
   tokens for light/dark (`brand` blue, teal, violet, warm amber, coral),
   atmospheric gradient shell with a subtle dot grid (`.dashboard-shell`),
   layered materials (`.glass-panel`, `.glass-card`, `.glass-elevated`,
   `.glass-control`, `.glass-input`, `.metric-card`, `.sidebar-glass`) built
   from static gradients, borders, inset highlights and soft shadows. Expensive
   `backdrop-filter` is limited to the sidebar and floating dialogs/popovers.
   The sidebar is a smoked dark glass panel with gradient active navigation
   indicators; dashboard cards, buttons, inputs, dialogs, popovers, selects,
   dropdowns, tabs, switches, sliders, badges, empty states and chart colours
   consume the same tokens. The dashboard landing page uses real conversation
   data for metric cards and a CSS activity strip (no new dependency, no
   WebGL, no recharts bundle). There are no opacity/blur/transparency settings
   for the dashboard; light/dark theme support and all routes/features remain.
6. **Removed architecture.** `src-tauri/src/backdrop.rs`,
   `src/vendor/liquidglass/`, the GDI/JPEG capture thread, IPC frame listener,
   hidden canvas, WebGL shader wiring, `toLiquidGlassConfig`, brightness
   control and the old `quick-liquid` dependency are removed. No fake claims
   that CSS/SVG refract the desktop are made.

## Consequences / status

- Desktop drag no longer runs capture, JPEG or WebGL work; moving the window
  costs the same as moving a native transparent window. Opacity updates only a
  CSS variable; blur toggles one native OS effect.
- Windows 10 uses blur-behind (fixed OS radius); Windows 11 22H2+ uses DWM
  Acrylic. Native blur radius is fixed by the OS — there is intentionally no
  continuous blur slider.
- Dashboard appearance is fixed and shared across light/dark themes; all
  existing routes, data, and command flows are preserved.

## Verification / open items

- Verified locally on Windows 10 22H2 (build 19045): `cargo check -p hyperly`,
  `cargo test -p hyperly overlay_backdrop` (4 tests), `cargo test -p hyperly-core
  command_auth` (12 tests), `npx tsc --noEmit`, `npm run build`, guard suite and
  a real app screenshot of the overlay over the desktop.
- macOS vibrancy (`window-vibrancy`) and Linux fallback compile via isolated
  cfg adapters but are not runtime-tested on this Windows machine; macOS needs
  a smoke test of `apply_vibrancy` / `clear_vibrancy` on a Mac, and Linux must
  show the transparent CSS glass with blur disabled (`material: "none"`).
- Windows 11 DWM Acrylic (`Effect::Acrylic` on build 22523+) is selected by
  build number but was not run on a Windows 11 host here; test drag/resize
  there before release.
