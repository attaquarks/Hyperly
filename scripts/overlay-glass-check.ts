// Overlay Liquid Glass guard (U02).
//
// WHY THIS EXISTS
// ---------------
// U02 replaced the old ambient-glass overlay (aurora layer + glass-ambient
// class) with the shared U01 Liquid Glass system: a painted optical scene
// behind `--lg-*` driven glass surfaces, optional Tier-2 quickLiquid
// refraction on hero surfaces only, and the shape chosen in dashboard
// Settings. This guard locks the contract:
//   1. the old ambient-glass system is gone (no parallel systems);
//   2. the painted scene exists in dark/light/appearance variants with
//      compositor-only drift and reduced-motion handling;
//   3. `.lg-surface` variants consume the `--lg-*` tokens and honour
//      --opacity (Theme transparency) on shell, scene and surfaces;
//   4. Tier-2 is opt-in (`trueRefraction`) and limited to hero surfaces
//      (max 4) through <LiquidSurface> -> quickLiquid/react;
//   5. ListenFooter has no size/shape dropdown (shape lives in Settings);
//   6. no stale removed-glass claims remain in src.
//
// Run with:  node --experimental-strip-types scripts/overlay-glass-check.ts

import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (relPath: string): string => {
  try {
    return readFileSync(join(ROOT, relPath), "utf8");
  } catch {
    return "";
  }
};
const code = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

type Failure = { where: string; problem: string };
const failures: Failure[] = [];
const expect = (cond: boolean, where: string, what: string): void => {
  if (!cond) failures.push({ where, problem: what });
};

const css = read("src/global.css");
const chrome = read("src/pages/app/components/OverlayChrome.tsx");
const appIndex = read("src/pages/app/index.tsx");
const surface = read("src/pages/app/components/LiquidSurface.tsx");
const footer = read("src/pages/app/components/speech/ListenFooter.tsx");

// 1. Old ambient system removed.
expect(
  !/glass-ambient/.test(css) &&
    !/hyperly-ambient-layer/.test(css) &&
    !/ambientGlass/.test(chrome) &&
    !/ambientGlass/.test(appIndex) &&
    !/ambientGlass/.test(surface),
  "overlay",
  "old ambient-glass rules/props must be removed (single liquid-glass system)"
);

// 2. Painted optical scene: layer, dark/light/appearance variants, drift.
const sceneRule = css.match(/\.hyperly-liquid-scene\s*\{([^}]*)\}/);
expect(
  !!sceneRule &&
    /position:\s*absolute/.test(sceneRule[1]) &&
    /width:\s*100%/.test(sceneRule[1]) &&
    /height:\s*100%/.test(sceneRule[1]) &&
    /z-index:\s*0/.test(sceneRule[1]) &&
    /pointer-events:\s*none/.test(sceneRule[1]) &&
    /border-radius:\s*inherit/.test(sceneRule[1]) &&
    /var\(--opacity, 1\)/.test(sceneRule[1]) &&
    /var\(--lg-enabled, 1\)/.test(sceneRule[1]) &&
    /radial-gradient/.test(sceneRule[1]) &&
    /conic-gradient/.test(sceneRule[1]),
  "global.css .hyperly-liquid-scene",
  "scene must be a non-interactive full-shell painted gradient layer gated by --opacity/--lg-enabled"
);
expect(
  /html\.dark \.hyperly-overlay-shell \.hyperly-liquid-scene\s*\{[\s\S]*?radial-gradient/.test(
    css
  ) &&
    /html \.hyperly-overlay-shell\[data-lg-appearance="light"\] \.hyperly-liquid-scene\s*\{[\s\S]*?radial-gradient/.test(
      css
    ) &&
    /html \.hyperly-overlay-shell\[data-lg-appearance="dark"\] \.hyperly-liquid-scene\s*\{[\s\S]*?radial-gradient/.test(
      css
    ),
  "global.css .hyperly-liquid-scene",
  "scene must follow dark/light theme and explicit Appearance setting"
);
expect(
  /\.hyperly-liquid-scene::before\s*\{[\s\S]*?animation:\s*hyperly-liquid-drift/.test(
    css
  ) && /@keyframes hyperly-liquid-drift/.test(css),
  "global.css .hyperly-liquid-scene::before",
  "scene drift must be a slow compositor transform animation"
);
expect(
  /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.hyperly-liquid-scene::before\s*\{[\s\S]*?animation:\s*none/.test(
    css
  ),
  "global.css reduced motion",
  "scene drift must stop under prefers-reduced-motion"
);
expect(
  /<div className="hyperly-liquid-scene" aria-hidden="true"/.test(chrome),
  "OverlayChrome.tsx",
  "OverlayChrome must render the aria-hidden painted scene inside the shell"
);

// 3. Shell + surfaces consume --lg-* tokens, honour --opacity, shape attr.
expect(
  /hyperly-overlay-shell liquid-glass-shell lg-surface lg-shell/.test(
    chrome
  ) &&
    /data-liquid-glass=\{shape\}/.test(chrome) &&
    /data-lg-enabled=/.test(chrome) &&
    /data-lg-appearance=/.test(chrome) &&
    /data-lg-material=/.test(chrome),
  "OverlayChrome.tsx",
  "shell must expose liquid-glass-shell + lg-* data attributes for shape/appearance"
);
expect(
  /\.hyperly-overlay-shell\s*\{[\s\S]*?var\(--lg-radius-shell/.test(css) &&
    /var\(--lg-tint/.test(css) &&
    /var\(--lg-edge-highlight/.test(css) &&
    /var\(--lg-elevation/.test(css) &&
    /var\(--opacity, 1\)/.test(css),
  "global.css .hyperly-overlay-shell",
  "shell must use --lg shell radius/tint/rim/elevation and --opacity"
);
expect(
  /\.lg-surface:not\(\.lg-shell\)\s*\{[\s\S]*?backdrop-filter:\s*blur\([\s\S]*?var\(--lg-blur, 14\)[\s\S]*?saturate\(var\(--lg-saturation, 1\.7\)\)/.test(
    css
  ) &&
    /var\(--lg-radius-card/.test(css) &&
    /var\(--lg-radius-control/.test(css) &&
    /var\(--lg-surface-alpha-base\)/.test(css),
  "global.css .lg-surface",
  "lg-surface must derive frost/tint/radius from --lg-* tokens"
);
for (const variant of [
  "bar",
  "segmented",
  "pill",
  "input",
  "answer",
  "card",
  "soft",
  "inset",
  "notice",
  "footer",
  "popover",
]) {
  expect(
    new RegExp(`\\.lg-surface\\.lg-surface--${variant}\\b`).test(css),
    "global.css",
    `missing .lg-surface--${variant} variant`
  );
}
expect(
  /\.lg-surface\.lg-surface--popover,\s*\.lg-overlay-popover\s*\{/.test(css),
  "global.css",
  "overlay popovers/dropdowns must use the lg popover surface variant"
);
expect(
  /\.hyperly-composer\.lg-surface/.test(css) &&
    /\.hyperly-overlay-shell \.hyperly-action\s*\{/.test(css) &&
    /\.hyperly-overlay-shell \.hyperly-error\s*\{/.test(css) &&
    /\.hyperly-overlay-shell \.hyperly-section\s*\{/.test(css) &&
    /\.hyperly-overlay-shell \.hyperly-transcript-block\s*\{/.test(css) &&
    /\.hyperly-overlay-shell \.hyperly-listening-bar\.lg-surface/.test(css),
  "global.css overlay surfaces",
  "composer/actions/errors/sections/transcript/listening bar must be re-skinned with glass tokens"
);

// Shape mirror to the native window from dashboard Settings.
expect(
  /const \{ settings \} = useLiquidGlassSettings\(\)/.test(chrome) &&
    /SHAPES\[shape\]/.test(chrome) &&
    /invoke\("set_window_size",\s*\{\s*width:\s*shapeSpec\.width,\s*height:\s*shapeSpec\.height,?\s*\}\)/.test(
      chrome
    ),
  "OverlayChrome.tsx",
  "shape selection must mirror to native window size on mount/change"
);
expect(
  !/overlay_size|SIZE_PRESETS|Overlay size|DropdownMenu/.test(code(footer)) &&
    /toggle_main_window/.test(footer) &&
    /Hide/.test(footer),
  "ListenFooter.tsx",
  "ListenFooter must keep only Hide; shape control lives in dashboard Settings"
);
const liquidGlassSettingsPath =
  "src/pages/settings/components/LiquidGlassSettings.tsx";
const liquidGlassSettings = read(liquidGlassSettingsPath);
expect(
  liquidGlassSettings.includes('id="liquid-glass-settings"') &&
    liquidGlassSettings.includes("lg-shape") &&
    read("src/pages/settings/index.tsx").includes("<LiquidGlassSettings />"),
  liquidGlassSettingsPath,
  "Dashboard Settings must render LiquidGlassSettings with the shape control"
);

// 4. Tier-2 opt-in hero surfaces only (max 4) through quickLiquid/react.
expect(
  /import \{ LiquidGlass \} from "quick-liquid\/react"/.test(surface) &&
    /resolveGlassConfig\(surface\)/.test(surface) &&
    /useLiquidGlassSettings\(\)/.test(surface) &&
    /const active = tier2 && settings\.enabled && settings\.trueRefraction;/.test(
      surface
    ) &&
    /if \(!active\)/.test(surface) &&
    /<LiquidGlass[\s\S]*?active[\s\S]*?config=\{resolveGlassConfig\(surface\)\}/.test(
      surface
    ),
  "LiquidSurface.tsx",
  "Tier-2 must be opt-in via settings.trueRefraction + resolveGlassConfig(surface)"
);
const heroCount = [
  "src/pages/app/index.tsx",
  "src/pages/app/components/OverlayChrome.tsx",
  "src/pages/app/components/completion/index.tsx",
  "src/pages/app/components/completion/Answer.tsx",
  "src/pages/app/components/speech/index.tsx",
  "src/pages/app/components/speech/ResultsSection.tsx",
  "src/pages/app/components/speech/TranscriptThread.tsx",
  "src/pages/app/components/speech/ListeningBar.tsx",
  "src/pages/app/components/completion/MessageHistory.tsx",
].reduce((count, file) => {
  const hits = read(file).match(/lg-hero/g);
  return count + (hits ? hits.length : 0);
}, 0);
expect(
  heroCount > 0 && heroCount <= 4,
  "overlay hero surfaces",
  `Tier-2 hero surfaces must be capped at 4 (found ${heroCount})`
);
expect(
  /LiquidGlass/.test(surface) &&
    /\.lg-tier2-host\.lg-surface\s*\{[\s\S]*?background:\s*transparent\s*!important[\s\S]*?backdrop-filter:\s*none\s*!important/.test(
      css
    ),
  "global.css .lg-tier2-host",
  "Tier-2 hosts must drop the CSS lens so quickLiquid owns refraction"
);

// 5. Transparency slider still publishes --opacity and surfaces honor it.
const themeContext = read("src/contexts/theme.context.tsx");
expect(
  /root\.style\.setProperty\("--opacity",\s*opacity\.toString\(\)\)/.test(
    themeContext
  ) && !/--backdrop-blur/.test(themeContext),
  "theme.context.tsx",
  "ThemeProvider must publish --opacity from the transparency slider"
);
expect(
  /\.hyperly-overlay-shell\s*\{[\s\S]*?var\(--opacity, 1\)/.test(css) &&
    /\.lg-surface:not\(\.lg-shell\)\s*\{[\s\S]*?var\(--opacity, 1\)/.test(
      css
    ) &&
    /\.hyperly-overlay-shell \.hyperly-action\s*\{[\s\S]*?var\(--opacity, 1\)/.test(
      css
    ),
  "global.css",
  "shell, surfaces and controls must honor --opacity"
);

// 6. No stale removed-glass / WebView prefix pitfalls.
expect(
  !/-webkit-backdrop-filter\s*:/.test(css),
  "global.css",
  "no -webkit-backdrop-filter declarations may remain (Lightning CSS drops the standard property)"
);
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
    `stale removed-glass claim remains: "${match ? match[0] : ""}"`
  );
}

if (failures.length > 0) {
  console.error(`overlay-glass-check: ${failures.length} failure(s):`);
  for (const failure of failures) {
    console.error(`  - [${failure.where}] ${failure.problem}`);
  }
  process.exit(1);
}
console.log(
  "overlay-glass-check: liquid-glass overlay scene, surfaces, shapes and opt-in Tier-2 hold"
);
