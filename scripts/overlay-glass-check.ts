// U03 overlay Liquid Glass integration guard.
//
// WHY THIS EXISTS
// ---------------
// U01 (scripts/liquid-glass-check.ts) owns the shared module/storage/CSS-var
// contract and the dashboard settings panel. This guard owns the OVERLAY
// integration and the low-end-PC performance envelope:
//   1. the overlay shell renders the single liquid-glass system: shell class +
//      data-liquid-glass shape, the aria-hidden painted scene layer, lg-surface
//      variants, and live useLiquidGlassSettings wiring;
//   2. shapes: Card is wide 760x560, Pill is vertical tall 520x760; the overlay
//      applies the saved shape with set_window_size on boot and live on storage
//      changes, shell radius follows the shape, and ListenFooter has no size or
//      shape control (shape is dashboard-Settings-only);
//   3. old .glass-ambient / .hyperly-ambient-layer / ambient-glass code and CSS
//      are gone from the overlay and global.css (the old duplicate guard
//      assertions are deliberately replaced by this system);
//   4. Tier-2 quickLiquid SVG refraction mounts only on hero surfaces, only
//      when enabled + trueRefraction, with at most four hero hosts and no
//      cursorTracking/parallax defaults; default Tier-1 CSS stays always-on,
//      with master-off and reduced-transparency fallbacks;
//   5. global.css consumes the --lg-* tokens for shell, scene, surfaces, shape
//      radius and fallbacks (module var names themselves are checked by U01).
//
// Run with:  node --experimental-strip-types scripts/overlay-glass-check.ts

import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

type Failure = { where: string; problem: string };
const failures: Failure[] = [];

const read = (relPath: string): string => {
  try {
    return readFileSync(join(ROOT, relPath), "utf8");
  } catch {
    return "";
  }
};

const expect = (cond: boolean, where: string, what: string): void => {
  if (!cond) failures.push({ where, problem: what });
};

const walkFiles = (relDir: string, pattern: RegExp): string[] => {
  const out: string[] = [];
  const visit = (rel: string): void => {
    let entries: string[] = [];
    try {
      entries = readdirSync(join(ROOT, rel));
    } catch {
      return;
    }
    for (const name of entries) {
      const child = `${rel}/${name}`;
      let isDir = false;
      try {
        isDir = statSync(join(ROOT, child)).isDirectory();
      } catch {
        continue;
      }
      if (isDir) visit(child);
      else if (pattern.test(name)) out.push(child);
    }
  };
  visit(relDir);
  return out;
};

const css = read("src/global.css");
const ruleBody = (selector: string): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matches = [
    ...css.matchAll(
      new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`, "g")
    ),
  ];
  return matches.length ? matches[matches.length - 1][1] : "";
};

// ---------------------------------------------------------------------------
// 1. Overlay DOM wiring.
// ---------------------------------------------------------------------------
const chrome = read("src/pages/app/components/OverlayChrome.tsx");

expect(
  /className="[^"]*hyperly-overlay-shell[^"]*liquid-glass-shell[^"]*"/.test(
    chrome
  ) || (/hyperly-overlay-shell/.test(chrome) && /liquid-glass-shell/.test(chrome)),
  "OverlayChrome.tsx",
  "overlay shell must carry hyperly-overlay-shell + liquid-glass-shell"
);
expect(
  /data-liquid-glass=\{shape\}/.test(chrome),
  "OverlayChrome.tsx",
  "shell must expose data-liquid-glass={shape} (card|pill)"
);
expect(
  /<div\s+className="hyperly-liquid-scene"\s+aria-hidden="true"\s*\/>/.test(
    chrome
  ),
  "OverlayChrome.tsx",
  "overlay must render the aria-hidden .hyperly-liquid-scene layer"
);
expect(
  /useLiquidGlassSettings\(\)/.test(chrome) &&
    /SHAPES\[shape\]/.test(chrome) &&
    /set_window_size/.test(chrome) &&
    /width:\s*shapeSpec\.width/.test(chrome) &&
    /height:\s*shapeSpec\.height/.test(chrome),
  "OverlayChrome.tsx",
  "overlay must apply the saved SHAPES[shape] size via set_window_size on boot and live settings changes"
);
expect(
  /lg-surface--bar/.test(chrome) &&
    /lg-surface--segmented/.test(chrome) &&
    /lg-surface--pill/.test(chrome),
  "OverlayChrome.tsx",
  "header/tab/status surfaces must opt into lg-surface variants"
);

const appIndex = read("src/pages/app/index.tsx");
expect(
  !/ambientGlass/.test(appIndex) && !/ambientGlass/.test(chrome),
  "pages/app/index.tsx / OverlayChrome.tsx",
  "old ambientGlass prop/plumbing must be gone"
);
expect(
  /hyperly-overlay-root/.test(appIndex),
  "pages/app/index.tsx",
  "overlay root must use the liquid-glass host wrapper"
);

const overlayFiles = walkFiles("src/pages/app", /\.(ts|tsx)$/);
const surfaceTags: Array<{ file: string; tag: string }> = [];
for (const file of overlayFiles) {
  const source = read(file);
  for (const match of source.matchAll(/<LiquidSurface\b[\s\S]*?>/g)) {
    surfaceTags.push({ file, tag: match[0] });
  }
}
const heroTags = surfaceTags.filter(({ tag }) => /lg-hero/.test(tag));
const tier2Tags = surfaceTags.filter(
  ({ tag }) => /\btier2\b/.test(tag) && !/tier2=\{false\}/.test(tag)
);
expect(
  heroTags.length > 0 && heroTags.length <= 4,
  "src/pages/app",
  `Tier-2 hero surfaces must be capped at 4 (found ${heroTags.length} lg-hero LiquidSurface hosts)`
);
expect(
  tier2Tags.length === heroTags.length &&
    tier2Tags.every(({ tag }) => /lg-hero/.test(tag)),
  "src/pages/app",
  "only .lg-hero surfaces may opt into Tier-2 (LiquidSurface tier2 prop must match hero hosts, <=4)"
);
const nonHeroTier2 = surfaceTags.filter(
  ({ tag }) =>
    /\btier2(?:=\{true\})?\b/.test(tag) &&
    !/tier2=\{false\}/.test(tag) &&
    !/lg-hero/.test(tag)
);
expect(
  nonHeroTier2.length === 0,
  "src/pages/app",
  "non-hero surfaces must not opt into Tier-2 quickLiquid engines"
);
const lgSurfaceClassCount = overlayFiles.reduce(
  (count, file) => count + (read(file).match(/\blg-surface\b/g) ?? []).length,
  0
);
expect(
  lgSurfaceClassCount >= 8,
  "src/pages/app",
  "overlay surfaces must use the lg-surface family classes"
);

const liquidSurface = read("src/pages/app/components/LiquidSurface.tsx");
expect(
  /const active = tier2 && settings\.enabled && settings\.trueRefraction/.test(
    liquidSurface
  ) &&
    /<LiquidGlass/.test(liquidSurface) &&
    /resolveGlassConfig\(surface\)/.test(liquidSurface) &&
    /data-lg-surface/.test(liquidSurface),
  "LiquidSurface.tsx",
  "LiquidSurface must gate quickLiquid on tier2 && enabled && trueRefraction, pass resolveGlassConfig(surface), and tag lg surfaces"
);
expect(
  /tier2\s*=\s*false/.test(liquidSurface),
  "LiquidSurface.tsx",
  "LiquidSurface tier2 must default OFF so only explicit hero hosts mount the engine"
);
expect(
  !/cursorTracking\s*:\s*true|parallax\s*:\s*true|hoverLighting\s*:\s*true/.test(
    liquidSurface + chrome
  ),
  "LiquidSurface.tsx / OverlayChrome.tsx",
  "overlay must not force cursorTracking/parallax/hoverLighting on"
);

// ---------------------------------------------------------------------------
// 2. Shapes: settings-only control, overlay application, radius switch.
// ---------------------------------------------------------------------------
const listenFooter = read("src/pages/app/components/speech/ListenFooter.tsx");
expect(
  !/SIZE_PRESETS|OVERLAY_SIZE|overlay_size|set_window_size|Overlay size|DropdownMenu|Maximize2Icon/.test(
    listenFooter
  ),
  "ListenFooter.tsx",
  "ListenFooter must not own any size/shape control or legacy overlay_size write path"
);
expect(
  /toggle_main_window/.test(listenFooter) && /Hide/.test(listenFooter),
  "ListenFooter.tsx",
  "ListenFooter must keep the Hide (toggle_main_window) button"
);
const settingsPanel = read(
  "src/pages/settings/components/LiquidGlassSettings.tsx"
);
expect(
  /data-testid="lg-shape"/.test(settingsPanel) &&
    /data-testid=\{`lg-shape-\$\{shape\}`\}/.test(settingsPanel) &&
    /Object\.keys\(SHAPES\)/.test(settingsPanel),
  "LiquidGlassSettings.tsx",
  "shape control (Card/Pill from SHAPES) must live in dashboard LiquidGlassSettings only"
);
expect(
  /<LiquidGlassSettings \/>/.test(read("src/pages/settings/index.tsx")),
  "pages/settings/index.tsx",
  "Settings page must render the LiquidGlassSettings panel"
);

const cardShapeCss = ruleBody(
  ".hyperly-overlay-shell[data-liquid-glass=\"card\"]"
);
const pillShapeCss = ruleBody(
  ".hyperly-overlay-shell[data-liquid-glass=\"pill\"]"
);
expect(
  /border-radius:\s*var\(--lg-radius-shell/.test(cardShapeCss),
  "global.css .hyperly-overlay-shell[data-liquid-glass=\"card\"]",
  "Card shell radius must follow --lg-radius-shell"
);
expect(
  /border-radius:\s*calc\(var\(--lg-radius-shell/.test(pillShapeCss) &&
    !pillShapeCss.includes(cardShapeCss),
  "global.css .hyperly-overlay-shell[data-liquid-glass=\"pill\"]",
  "Pill shell radius must switch away from the Card shell radius via a --lg-radius-shell calculation"
);
expect(
  /border-radius:\s*var\(--lg-radius-shell/.test(ruleBody(".hyperly-overlay-shell")),
  "global.css .hyperly-overlay-shell",
  "base shell radius must consume --lg-radius-shell"
);

// Legacy overlay_size constant should be gone; the settings module may still
// read the old key once for migration (owned by U01).
expect(
  !/OVERLAY_SIZE/.test(read("src/config/constants.ts")),
  "src/config/constants.ts",
  "legacy STORAGE_KEYS.OVERLAY_SIZE must be removed"
);

// ---------------------------------------------------------------------------
// 3. Old ambient-glass system removed from overlay code + global.css.
// ---------------------------------------------------------------------------
const staleAmbient =
  /glass-ambient|hyperly-ambient-layer|ambientGlass|ambient-glass|ambient aurora|ambient layer|ambient glass|GlassToggle|glass-os|overlay-glass-status|set_overlay_glass/i;
for (const file of [...overlayFiles, "src/global.css"]) {
  const source = read(file);
  const match = source.match(staleAmbient);
  expect(
    !match,
    file,
    `stale ambient-glass system string remains: "${match ? match[0] : ""}"`
  );
}
expect(
  !/\.glass-ambient\b/.test(css) && !/\.hyperly-ambient-layer\b/.test(css),
  "global.css",
  "old .glass-ambient / .hyperly-ambient-layer rules must be gone"
);

// ---------------------------------------------------------------------------
// 4. global.css: scene layer, token consumption, master-off + reduced-transparency fallback.
// ---------------------------------------------------------------------------
const scene = ruleBody(".hyperly-liquid-scene");
expect(
  /position:\s*absolute/.test(scene) &&
    /inset:\s*0/.test(scene) &&
    /z-index:\s*0/.test(scene) &&
    /pointer-events:\s*none/.test(scene) &&
    /overflow:\s*hidden/.test(scene) &&
    /border-radius:\s*inherit/.test(scene),
  "global.css .hyperly-liquid-scene",
  "scene layer must be absolute/inset:0/z-index:0/pointer-events:none/clipped by shell radius"
);
expect(
  /var\(--lg-enabled/.test(scene) &&
    /var\(--opacity/.test(scene) &&
    /radial-gradient/.test(scene),
  "global.css .hyperly-liquid-scene",
  "scene layer must paint the aurora/radial backdrop and scale opacity with --opacity and --lg-enabled"
);
expect(
  /@keyframes hyperly-liquid-drift/.test(css),
  "global.css",
  "scene drift keyframes missing"
);

const shell = ruleBody(".hyperly-overlay-shell");
expect(
  /var\(--lg-radius-shell/.test(shell) &&
    /var\(--lg-tint/.test(shell) &&
    /var\(--lg-tint-opacity/.test(shell) &&
    /var\(--lg-enabled/.test(shell) &&
    /var\(--lg-elevation/.test(shell) &&
    /var\(--opacity/.test(shell),
  "global.css .hyperly-overlay-shell",
  "shell must consume the --lg-* tokens and --opacity transparency"
);
expect(
  /\(1\s*-\s*var\(--lg-enabled/.test(shell),
  "global.css .hyperly-overlay-shell",
  "master-off (--lg-enabled: 0) must fall back to the solid shell background"
);

const surface = ruleBody(".lg-surface:not(.lg-shell)");
expect(
  /var\(--lg-tint/.test(surface) &&
    /var\(--lg-blur/.test(surface) &&
    /var\(--lg-saturation/.test(surface) &&
    /var\(--lg-radius-card/.test(surface) &&
    /backdrop-filter:\s*blur\(/.test(surface),
  "global.css .lg-surface",
  "glass surfaces must consume --lg-* tint/blur/saturation/radius tokens and standard backdrop-filter"
);
expect(
  !/-webkit-backdrop-filter\s*:/.test(css),
  "global.css",
  "no -webkit-backdrop-filter declarations may remain (Lightning CSS would drop standard backdrop-filter)"
);
expect(
  /--lg-radius-control/.test(css) && /--lg-radius-card/.test(css),
  "global.css",
  "surface variants must consume the control/card radius tokens"
);

expect(
  /@media\s*\(prefers-reduced-transparency:\s*reduce\)/.test(css) &&
    /\.hyperly-liquid-scene\s*\{[^}]*opacity:\s*0\s*!important/.test(css) &&
    /backdrop-filter:\s*none\s*!important/.test(css),
  "global.css",
  "reduced-transparency fallback must hide the scene and disable glass backdrop filters"
);
expect(
  /@media\s*\(prefers-reduced-motion:\s*reduce\)/.test(css) &&
    /\.hyperly-liquid-scene::before\s*\{[^}]*animation:\s*none\s*!important/.test(
      css
    ),
  "global.css",
  "reduced-motion fallback must stop the scene drift animation"
);

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------
if (failures.length > 0) {
  console.error(`overlay-glass-check: ${failures.length} failure(s):`);
  for (const failure of failures) {
    console.error(`  - [${failure.where}] ${failure.problem}`);
  }
  process.exit(1);
}
console.log(
  "overlay-glass-check: liquid-glass overlay integration, shapes, Tier-2 hero limits and fallbacks hold"
);
