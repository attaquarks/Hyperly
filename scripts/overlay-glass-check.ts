// Overlay ambient-glass guard.
//
// WHY THIS EXISTS
// ---------------
// The overlay's Ambient Glass toggle used to promise OS acrylic that no
// longer existed: the CSS had a `glass-os` class justified by a Rust
// `overlay-glass-status` event and a `glass.rs` module that were already
// removed. The light theme also collapsed glass to near-opaque white and
// ignored `--opacity`, so the toggle and transparency slider were invisible.
// This guard locks the honest CSS material contract:
//   1. dark + light have distinct glass-on vs glass-off shell layers, with
//      glass using --opacity in both themes (overlay shell and wings);
//   2. light glass stays genuinely translucent (no 0.99/0.94 white sheet);
//   3. the ambient aurora layer exists in CSS and renders only when enabled,
//      behind z-indexed header/content, with scoped backdrop-filter sampling;
//   4. no stale OS-acrylic / glass.rs / overlay-glass-status claims remain;
//   5. Settings renders the LiquidGlassSettings panel in place of the old
//      GlassToggle; the legacy overlay pref wiring stays intact until OC2.
//
// Run with:  node --experimental-strip-types scripts/overlay-glass-check.ts

import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

type Failure = { where: string; problem: string };
const failures: Failure[] = [];

const read = (relPath: string): string => readFileSync(join(ROOT, relPath), "utf8");

const expect = (cond: boolean, where: string, what: string): void => {
  if (!cond) failures.push({ where, problem: what });
};

const escapeRegExp = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Exact selector rule body (last match, matching cascade order) from global.css.
 *  Anchored to a line so `.foo` never matches the tail of `html:not(.dark) .foo`. */
const ruleFor = (css: string, selector: string): string => {
  const matches = [
    ...css.matchAll(
      new RegExp(`(?:^|\\n)\\s*${escapeRegExp(selector)}\\s*\\{([^}]*)\\}`, "g")
    ),
  ];
  return matches.length ? matches[matches.length - 1][1] : "";
};

const backgroundOf = (block: string): string => {
  const match = block.match(/background:\s*([^;]+);/);
  return match ? match[1].replace(/\s+/g, " ").trim() : "";
};

// ---------------------------------------------------------------------------
// 1. Distinct glass-on vs glass-off shell layers, both themes, opacity wired.
// ---------------------------------------------------------------------------
const css = read("src/global.css");

const darkOff = ruleFor(css, ".hyperly-overlay-shell");
const darkOn = ruleFor(css, ".hyperly-overlay-shell.glass-ambient");
const lightOff = ruleFor(css, "html:not(.dark) .hyperly-overlay-shell");
const lightOn = ruleFor(css, "html:not(.dark) .hyperly-overlay-shell.glass-ambient");

expect(!!darkOff, "global.css", "missing dark glass-off .hyperly-overlay-shell rule");
expect(!!darkOn, "global.css", "missing dark glass-on .hyperly-overlay-shell.glass-ambient rule");
expect(!!lightOff, "global.css", "missing light glass-off shell rule");
expect(!!lightOn, "global.css", "missing light glass-on .glass-ambient shell rule");

const darkOffBg = backgroundOf(darkOff);
const darkOnBg = backgroundOf(darkOn);
const lightOffBg = backgroundOf(lightOff);
const lightOnBg = backgroundOf(lightOn);

expect(
  !!darkOffBg && !!darkOnBg && darkOffBg !== darkOnBg,
  "global.css",
  "dark glass-on and glass-off shell backgrounds must be distinct"
);
expect(
  !!lightOffBg && !!lightOnBg && lightOffBg !== lightOnBg,
  "global.css",
  "light glass-on and glass-off shell backgrounds must be distinct"
);
expect(
  /linear-gradient/.test(darkOnBg),
  "global.css .hyperly-overlay-shell.glass-ambient",
  "dark glass-on shell needs a layered gradient/base background"
);
expect(
  /linear-gradient/.test(lightOnBg),
  "global.css light .glass-ambient",
  "light glass-on shell needs a layered gradient/base background"
);
expect(
  /var\(--opacity, 1\)/.test(darkOn),
  "global.css .hyperly-overlay-shell.glass-ambient",
  "dark glass-on shell alpha must be multiplied by --opacity"
);
expect(
  /var\(--opacity, 1\)/.test(lightOn),
  "global.css light .glass-ambient",
  "light glass-on shell alpha must be multiplied by --opacity"
);

// Wings follow the same transparency contract in both themes.
const darkWing = ruleFor(css, ".hyperly-wing-bubble");
const lightWing = ruleFor(css, "html:not(.dark) .hyperly-wing-bubble");
expect(
  /var\(--opacity, 1\)/.test(darkWing),
  "global.css .hyperly-wing-bubble",
  "dark wing bubble alpha must honor --opacity"
);
expect(
  /var\(--opacity, 1\)/.test(lightWing),
  "global.css light .hyperly-wing-bubble",
  "light wing bubble alpha must honor --opacity"
);

// ---------------------------------------------------------------------------
// 2. Light glass is genuinely translucent, not the old opaque white sheet.
// ---------------------------------------------------------------------------
const lightGlassAlpha = (() => {
  const match = lightOnBg.match(
    /rgb\(255 255 255 \/ calc\(([\d.]+) \* var\(--opacity, 1\)\)\)/
  );
  return match ? Number(match[1]) : NaN;
})();
expect(
  Number.isFinite(lightGlassAlpha) && lightGlassAlpha < 0.75,
  "global.css light .glass-ambient",
  "light glass base alpha must stay translucent (< 0.75), not a near-opaque white sheet"
);
expect(
  !/\/\s*0\.(99|94)\b/.test(lightOn),
  "global.css light .glass-ambient",
  "light glass must not keep the old 0.99/0.94 near-opaque white override"
);

// ---------------------------------------------------------------------------
// 3. Ambient layer + scoped backdrop sampling + z-index layering.
// ---------------------------------------------------------------------------
const ambient = ruleFor(css, ".hyperly-ambient-layer");
const lightAmbient = ruleFor(css, "html:not(.dark) .hyperly-ambient-layer");
expect(!!ambient, "global.css", "missing .hyperly-ambient-layer rule");
expect(
  /position:\s*absolute/.test(ambient) &&
    /inset:\s*0/.test(ambient) &&
    /z-index:\s*0/.test(ambient) &&
    /pointer-events:\s*none/.test(ambient) &&
    /border-radius:\s*inherit/.test(ambient),
  "global.css .hyperly-ambient-layer",
  "ambient layer must be absolute/inset:0/z-index:0/pointer-events:none/clipped by shell radius"
);
expect(
  /radial-gradient/.test(ambient),
  "global.css .hyperly-ambient-layer",
  "dark ambient layer must paint aurora radial gradients"
);
expect(
  /radial-gradient/.test(lightAmbient),
  "global.css light .hyperly-ambient-layer",
  "light ambient layer must paint pastel aurora radial gradients"
);

for (const selector of [".hyperly-overlay-header", ".hyperly-overlay-content"]) {
  const block = ruleFor(css, selector);
  expect(
    /position:\s*relative/.test(block) && /z-index:\s*[1-9]/.test(block),
    `global.css ${selector}`,
    "header/content must stack above the ambient layer (position + z-index)"
  );
}

const glassContent = ruleFor(css, ".glass-ambient .hyperly-overlay-content");
expect(
  /backdrop-filter:\s*blur\(/.test(glassContent),
  "global.css .glass-ambient .hyperly-overlay-content",
  "glass-on content needs a standard backdrop-filter sampling the ambient layer"
);
// Lightning CSS (Tailwind v4/Vite) drops the standard declaration when a
// prefixed duplicate follows it, leaving only `-webkit-backdrop-filter`, which
// WebView2/Chromium ignores. Write the standard property only.
expect(
  !/-webkit-backdrop-filter\s*:/.test(css),
  "global.css",
  "no -webkit-backdrop-filter declarations may remain (Lightning CSS would drop the standard backdrop-filter)"
);
for (const selector of [".glass-card", ".glass-popover"]) {
  const block = ruleFor(css, selector);
  expect(
    /backdrop-filter:\s*blur\(/.test(block),
    `global.css ${selector}`,
    "standard backdrop-filter declaration is required (no prefixed duplicate)"
  );
}

// ---------------------------------------------------------------------------
// 4. Wiring: OverlayChrome renders the layer only when ambientGlass is on,
//    App maps the stored glass pref, Settings drives it live.
// ---------------------------------------------------------------------------
const chrome = read("src/pages/app/components/OverlayChrome.tsx");
expect(
  /ambientGlass\?: boolean/.test(chrome),
  "OverlayChrome.tsx",
  "prop must be named ambientGlass"
);
expect(
  /ambientGlass\s*&&\s*"glass-ambient"/.test(chrome),
  "OverlayChrome.tsx",
  "shell class must toggle glass-ambient from ambientGlass"
);
expect(
  /ambientGlass\s*&&\s*\(\s*<div[\s\S]{0,220}className="hyperly-ambient-layer"[\s\S]{0,120}aria-hidden="true"/.test(
    chrome
  ),
  "OverlayChrome.tsx",
  "ambient layer must render only when ambientGlass is enabled, aria-hidden"
);

const appIndex = read("src/pages/app/index.tsx");
expect(
  /const ambientGlass = customizable\?\.glass\?\.overlay !== false;/.test(appIndex),
  "pages/app/index.tsx",
  "App must derive ambientGlass from the stored glass pref"
);
expect(
  /ambientGlass=\{ambientGlass\}/.test(appIndex),
  "pages/app/index.tsx",
  "App must pass ambientGlass to OverlayChrome"
);

const liquidGlassSettings = read(
  "src/pages/settings/components/LiquidGlassSettings.tsx"
);
expect(
  liquidGlassSettings.includes('id="liquid-glass-settings"') &&
    liquidGlassSettings.includes("lg-enabled"),
  "LiquidGlassSettings.tsx",
  "Settings panel must expose #liquid-glass-settings and the master switch"
);
expect(
  !/no GPU needed|OS blur|acrylic/i.test(liquidGlassSettings),
  "LiquidGlassSettings.tsx",
  "copy must describe the visible glass material, with no GPU/OS-blur claim"
);
expect(
  read("src/pages/settings/index.tsx").includes("<LiquidGlassSettings />"),
  "pages/settings/index.tsx",
  "Settings page must render LiquidGlassSettings"
);

const appContext = read("src/contexts/app.context.tsx");
expect(
  /STORAGE_KEYS\.CUSTOMIZABLE/.test(appContext) &&
    /watchCosmeticStorageEvents\([\s\S]*?=> loadDataRef\.current\(\)/.test(
      appContext
    ) &&
    /handleStorageChange[\s\S]*?event\.key === "customizable"[\s\S]*?onCustomizableChange\(\)/.test(
      read("src/lib/rust/settings-sync.ts")
    ),
  "app.context.tsx",
  "cross-window CUSTOMIZABLE storage changes must reload the glass pref live"
);
const toggleGlassFn = appContext.match(/const toggleOverlayGlass = async[\s\S]*?\n  \};/);
expect(
  !!toggleGlassFn &&
    toggleGlassFn[0].includes("updateOverlayGlass(overlay)") &&
    toggleGlassFn[0].includes("setCustomizable(newState)"),
  "app.context.tsx",
  "toggleOverlayGlass must persist and update context state"
);

const storage = read("src/lib/storage/customizable.storage.ts");
expect(
  /export const updateOverlayGlass[\s\S]*?setCustomizableState\(newState\)/.test(storage),
  "customizable.storage.ts",
  "updateOverlayGlass must persist the pref to localStorage"
);

const themeContext = read("src/contexts/theme.context.tsx");
expect(
  themeContext.includes('root.style.setProperty("--opacity", opacity.toString())'),
  "theme.context.tsx",
  "ThemeProvider must publish --opacity from the transparency slider"
);
expect(
  !themeContext.includes("--backdrop-blur"),
  "theme.context.tsx",
  "orphan --backdrop-blur variable must be removed"
);

// ---------------------------------------------------------------------------
// 5. No stale OS-acrylic / removed-Rust-command claims anywhere in src.
// ---------------------------------------------------------------------------
const stalePattern =
  /OS acrylic|acrylic|glass\.rs|overlay-glass-status|set_overlay_glass|window-vibrancy|glass-os|glassOS|glassActive|--backdrop-blur/i;

const walk = (dir: string): string[] => {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (/\.(ts|tsx|css)$/.test(name)) out.push(full);
  }
  return out;
};

for (const file of walk(join(ROOT, "src"))) {
  const source = readFileSync(file, "utf8");
  const match = source.match(stalePattern);
  expect(
    !match,
    file.slice(ROOT.length + 1),
    `stale overlay-glass claim remains: "${match ? match[0] : ""}"`
  );
}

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
console.log("overlay-glass-check: ambient glass material invariants hold");
