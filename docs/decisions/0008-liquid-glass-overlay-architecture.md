# 0008 - Liquid Glass overlay architecture

- **Status:** Accepted (U01 foundation merged at `73a816f`; overlay re-skin
  U02 and shape/E2E cutover U03 in progress)
- **Date:** 2026-12-30
- **Scope:** `package.json`, `package-lock.json`,
  `src/lib/liquid-glass/index.ts`,
  `src/pages/settings/components/LiquidGlassSettings.tsx`,
  `src/pages/settings/index.tsx`, `src/main.tsx`,
  `scripts/liquid-glass-check.ts`, `scripts/overlay-glass-check.ts`,
  `e2e/test/overlay-glass.spec.ts`, `src/global.css`,
  `src/pages/app/` overlay and `src/pages/app/components/speech/ListenFooter.tsx`
- **Reference:** `docs/rust-native-migration/TASKS.md` and
  `docs/rust-native-migration/PROGRESS.md` (the migration ledger owns task
  status; this ADR records the binding UI architecture decision).

## Context

The overlay used a hand-rolled "ambient glass" CSS system
(`.glass-ambient`, `.hyperly-ambient-layer`) with a dashboard
`GlassToggle` switch and an older `overlay_size` size picker inside the
overlay ListenFooter. The UI redesign replaces that with a single
liquid-glass system based on quickLiquid (`quick-liquid@0.2.0`, MIT), while
keeping the dashboard minimal and keeping the app fast on low-end PCs without
a discrete GPU.

## Decision

1. **One system, quickLiquid dependency.** `quick-liquid@0.2.0` is the only
   added dependency. Shared settings, presets, shapes, persistence and config
   resolution live in `src/lib/liquid-glass/index.ts`; the dashboard panel is
   `src/pages/settings/components/LiquidGlassSettings.tsx` replacing the old
   `GlassToggle` UI.
2. **Two rendering tiers.**
   - **Tier-1 (always on):** CSS liquid-glass look (frost, tint, rim, sheen,
     grain, scene backdrop) driven by the `--lg-*` custom properties.
   - **Tier-2 (opt-in only):** real quickLiquid SVG refraction on hero
     overlay surfaces. `trueRefraction` defaults to `false`, `quality`
     defaults to `medium`, `refractionMode` defaults to `auto`,
     `magnification` defaults to `1`, `respectPreferences` defaults to `true`,
     and `cursorTracking`, `hoverLighting` and `parallax` default to `false`.
     At most four hero surfaces may use Tier-2, and it is never enabled by
     default or on low-end machines without an explicit user opt-in.
3. **Resolver contract.** `resolveGlassConfig(surface)` returns an
   empty partial unless `enabled` and `trueRefraction` are both true; otherwise
   it returns the verified quickLiquid config with the selected quality,
   `refractionMode: "auto"`, `magnification: 1`, `respectPreferences` and the
   per-surface shell/card/control radius.
4. **Two shapes only.** Overlay geometry is `card` (wide horizontal
   760x560, label `Card`) or `pill` (vertical tall 520x760, label `Pill`),
   exported as `SHAPES`. The shape control lives ONLY in dashboard Settings
   (`#liquid-glass-settings`); the overlay ListenFooter size/shape dropdown is
   removed in U03 and must never return.
5. **Dashboard stays minimal.** Dashboard pages use plain minimal shadcn UI
   (flat/subtle surfaces, clean borders, no aurora or glass reskin); the
   dashboard hosts the Liquid Glass settings panel but is not itself
   reskinned. Phase 2 dashboard cleanup and removal of orphaned legacy glass
   classes/tokens follows after U02 lands.
6. **Single overlay system; legacy ambient-glass retired.** The old
   `.glass-ambient` / `.hyperly-ambient-layer` overlay layers, aurora overlay
   CSS and "Ambient Glass" settings UI are retired; there is no parallel
   ambient-glass system once U02 lands. U01 keeps a temporary
   `toggleOverlayGlass(checked)` bridge in `LiquidGlassSettings` solely so the
   existing overlay and E2E stay live until U02 removes it together with the
   old ambient system and spec.
7. **Persistence and legacy migration.** Settings are stored locally at
   `hyperly.liquid-glass` and synced across windows through the `storage`
   event (`getLiquidGlassSettings`, `setLiquidGlassSettings`,
   `useLiquidGlassSettings`, `subscribe`). When the new key is absent, one-time
   migration maps old `customizable.glass.overlay === false` to
   `enabled: false`, old `overlay_size: "wide"` to `shape: "card"` and
   `"tall"` to `shape: "pill"`; other `overlay_size` values are ignored and an
   existing new key always wins.
8. **CSS variable and DOM contract (U01 merged).** `applyLiquidGlassVars`
   writes 25 custom properties on `document.documentElement`:
   `--lg-enabled`, `--lg-appearance`, `--lg-material`, `--lg-shape`,
   `--lg-blur`, `--lg-saturation`, `--lg-tint`, `--lg-tint-opacity`,
   `--lg-refraction`, `--lg-bezel`, `--lg-thickness`, `--lg-ior`,
   `--lg-dispersion`, `--lg-dispersion-mode`, `--lg-light-angle`,
   `--lg-edge-highlight`, `--lg-specular`, `--lg-fresnel`, `--lg-elevation`,
   `--lg-noise-opacity`, `--lg-noise-scale`, `--lg-radius-shell`,
   `--lg-radius-card`, `--lg-radius-control`, `--lg-true-refraction`.
   Boot applies these before first paint in every window and subscribes for
   cross-window changes (`src/main.tsx`). The settings panel is
   `#liquid-glass-settings` with `data-testid="lg-*"` controls. The overlay DOM
   contract pending U02 is the shell classes
   `hyperly-overlay-shell liquid-glass-shell` with
   `data-liquid-glass="card|pill"`, the `.hyperly-liquid-scene` backdrop layer
   and `.lg-surface*` surface classes.

## Consequences / status

- **Landed (U01, `73a816f`):** dependency pin; `src/lib/liquid-glass` schema,
  defaults, `MATERIAL_PRESETS`, `SHAPES`, migration, validation, hook,
  subscription, `resolveGlassConfig`, `applyLiquidGlassVars`; dashboard
  `LiquidGlassSettings` panel (simple + advanced + reset); `GlassToggle`
  removed; boot variable sync; `scripts/liquid-glass-check.ts`; minimal
  `scripts/overlay-glass-check.ts` / `e2e/test/overlay-glass.spec.ts` updates
  for the new panel and temporary bridge.
- **In progress / pending (U02):** delete the old ambient-glass overlay system
  and CSS, add the painted liquid scene and full overlay re-skin, apply
  `--lg-*` tokens and shape radius, add Tier-2 hero wrappers only when
  `trueRefraction` is on, remove the temporary bridge, and rewrite/extend the
  overlay guard/spec. Until U02 lands the old ambient CSS still exists.
- **In progress / pending (U03):** remove the ListenFooter size dropdown, apply
  `SHAPES` window resizing and shape DOM/CSS live from settings, rewrite
  overlay-glass guard/E2E for the single system and perf caps, and remove
  legacy ambient strings.
- **Pending (U04 Phase 2, after U02):** minimal dashboard restyle and removal
  of orphaned legacy `--glass-*`/`glass-card`/aurora/GlassBackdrop code once no
  overlay consumer remains.

## Verification / open items

- `scripts/liquid-glass-check.ts` pins schema/defaults/validation, presets,
  shapes, Tier-2 defaults and opt-in behavior, storage key + legacy migration,
  cross-window storage sync, the 25 CSS variable names, settings UI ids/copy
  and removal of the old `GlassToggle`/ambient-only settings remnants.
- `npx tsc --noEmit` and `npm run guards` are green on the merged U01 branch
  (CI run `52803488444`); desktop E2E passes on the U01 branch.
- Open: U02 overlay re-skin, U03 shape/E2E/guard rewrite, and U04 Phase 2
  dashboard cleanup/restyle must keep this contract and the guard suite green.
