// Overlay Liquid Glass guard (U03).
//
// WHY THIS EXISTS
// ---------------
// U01 (scripts/liquid-glass-check.ts) owns the shared settings schema,
// migration, CSS-variable contract and dashboard panel test ids. This guard
// owns the OVERLAY integration, shapes and the low-end-PC performance
// envelope:
//   1. the old ambient-glass system is gone from overlay code + global.css
//      (no .glass-ambient/.hyperly-ambient-layer/ambientGlass remnants);
//   2. the painted .hyperly-liquid-scene + --lg-* driven shell/surfaces exist
//      in dark/light/appearance variants with reduced-motion and
//      reduced-transparency fallbacks;
//   3. shapes: Card 760x560 (wide) / Pill 520x760 (tall) are applied to the
//      native window from the saved liquid-glass shape on boot and live
//      changes, shell radius switches per shape, legacy overlay_size is never
//      read/written by overlay runtime, and ListenFooter keeps only Hide
//      (shape control lives only in dashboard Settings);
//   4. Tier-2 quickLiquid SVG refraction is opt-in via trueRefraction, only
//      hero surfaces may mount it (<= 4), no forced cursorTracking/parallax/
//      hoverLighting defaults, and quality/respectPreferences remain U01
//      defaults (medium/true);
//   5. the real-app E2E locks the required screenshots and perf assertions;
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

const walkFiles = (relDir: string, pattern: RegExp): string[] => {
  const out: string[] = [];
  const visit = (rel: string): void => {
    for (const name of readdirSync(join(ROOT, rel))) {
      const child = `${rel}/${name}`;
      if (statSync(join(ROOT, child)).isDirectory()) visit(child);
      else if (pattern.test(name)) out.push(child);
    }
  };
  visit(relDir);
  return out;
};
const overlayFiles = walkFiles("src/pages/app", /\.(ts|tsx)$/);

// 1. Old ambient system removed from overlay code + global.css.
expect(
  !/glass-ambient/.test(css) &&
    !/hyperly-ambient-layer/.test(css) &&
    !/ambientGlass/.test(chrome) &&
    !/ambientGlass/.test(appIndex) &&
    !/ambientGlass/.test(surface),
  "overlay",
  "old ambient-glass rules/props must be removed (single liquid-glass system)"
);
const staleAmbient =
  /glass-ambient|hyperly-ambient-layer|ambientGlass|ambient-glass|ambient aurora|ambient layer|ambient glass|GlassToggle|glass-os|overlay-glass-status|set_overlay_glass/i;
for (const file of [...overlayFiles, "src/global.css"]) {
  const match = code(read(file)).match(staleAmbient);
  expect(
    !match,
    file,
    `stale ambient-glass string remains: "${match ? match[0] : ""}"`
  );
}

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
  /@media \(prefers-reduced-transparency:\s*reduce\)[\s\S]*?\.hyperly-liquid-scene\s*\{[^}]*opacity:\s*0\s*!important/.test(
    css
  ) &&
    /backdrop-filter:\s*none\s*!important/.test(css) &&
    /background-color:\s*var\(--hyperly-solid\)\s*!important/.test(css),
  "global.css reduced transparency",
  "reduced-transparency fallback must hide the scene, disable glass backdrop filters and use the solid shell"
);
expect(
  /html \.hyperly-overlay-shell\[data-lg-enabled="false"\]\s*\{[^}]*background-color:\s*var\(--hyperly-solid\)\s*!important/.test(
    css
  ) &&
    /html \.hyperly-overlay-shell\[data-lg-enabled="false"\] \.lg-surface[\s\S]*?background-color:\s*var\(--hyperly-solid\)\s*!important/.test(
      css
    ) &&
    /html \.hyperly-overlay-shell\[data-lg-enabled="false"\] \.lg-surface[\s\S]*?backdrop-filter:\s*none\s*!important/.test(
      css
    ),
  "global.css master-off fallback",
  "master switch off must fall back to an opaque solid shell and solid, blur-free surfaces"
);
expect(
  /html \.hyperly-overlay-shell\[data-lg-enabled="false"\] \.hyperly-tab-active\s*\{[^}]*background-color:\s*[^;]+!important[^}]*background-image:\s*none\s*!important/.test(
    css
  ) &&
    /html:not\(\.dark\) \.hyperly-overlay-shell\[data-lg-enabled="false"\] \.hyperly-tab-active\s*\{[^}]*background-color:\s*[^;]+!important/.test(
      css
    ) &&
    /html \.hyperly-overlay-shell\[data-lg-enabled="false"\] \.hyperly-action[\s\S]*?backdrop-filter:\s*none\s*!important/.test(
      css
    ),
  "global.css master-off active tab",
  "master switch off must render a solid opaque active tab in dark and light and drop descendant blur"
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
const cardShapeCss = css.match(
  /\.hyperly-overlay-shell\[data-liquid-glass="card"\]\s*\{([^}]*)\}/
);
const pillShapeCss = css.match(
  /\.hyperly-overlay-shell\[data-liquid-glass="pill"\]\s*\{([^}]*)\}/
);
expect(
  !!cardShapeCss &&
    /border-radius:\s*calc\(var\(--lg-radius-shell, \d+\) \* 1px\)/.test(
      cardShapeCss[1]
    ),
  "global.css Card shape",
  "Card shell must follow --lg-radius-shell (number * 1px)"
);
expect(
  !!pillShapeCss &&
    /border-radius:\s*calc\(var\(--lg-radius-shell, \d+\) \* 1px \* [0-9.]+\)/.test(
      pillShapeCss[1]
    ) &&
    cardShapeCss !== null &&
    pillShapeCss[1] !== cardShapeCss[1],
  "global.css Pill shape",
  "Pill shell radius must switch away from the Card shell radius via --lg-radius-shell"
);
expect(
  !/var\(--lg-radius-(?:shell|card|control),\s*\d+px\)/.test(css),
  "global.css",
  "radius vars are unitless numbers; every usage must multiply by 1px"
);
expect(
  !/overlay_size|OVERLAY_SIZE|SIZE_PRESETS|Overlay size|DropdownMenu/.test(
    code(footer)
  ) &&
    /toggle_main_window/.test(footer) &&
    /Hide/.test(footer),
  "ListenFooter.tsx",
  "ListenFooter must keep only Hide; shape control lives in dashboard Settings"
);
for (const file of overlayFiles) {
  const source = code(read(file));
  expect(
    !/overlay_size|OVERLAY_SIZE|SIZE_PRESETS/.test(source),
    file,
    "overlay runtime must ignore legacy overlay_size (shape comes from liquid-glass settings)"
  );
}
expect(
  !/OVERLAY_SIZE/.test(read("src/config/constants.ts")),
  "src/config/constants.ts",
  "legacy STORAGE_KEYS.OVERLAY_SIZE must be removed"
);
const liquidGlassSettingsPath =
  "src/pages/settings/components/LiquidGlassSettings.tsx";
const liquidGlassSettings = read(liquidGlassSettingsPath);
// U01 owns the detailed settings schema/test ids; this guard only pins the
// U03 boundary: the shape control exists in the dashboard panel only.
expect(
  liquidGlassSettings.includes("lg-shape") &&
    liquidGlassSettings.includes("Object.keys(SHAPES)"),
  liquidGlassSettingsPath,
  "Shape control must live in dashboard LiquidGlassSettings"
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
const liquidSurfaceTags = overlayFiles.flatMap((file) =>
  [...code(read(file)).matchAll(/<LiquidSurface\b[\s\S]*?>/g)].map(
    (match) => match[0]
  )
);
const heroSurfaceTags = liquidSurfaceTags.filter((tag) => /lg-hero/.test(tag));
const tier2SurfaceTags = liquidSurfaceTags.filter(
  (tag) => !/tier2=\{false\}/.test(tag)
);
expect(
  heroSurfaceTags.length > 0 && heroSurfaceTags.length <= 4,
  "overlay <LiquidSurface> hosts",
  `Tier-2 hero <LiquidSurface> hosts must be capped at 4 (found ${heroSurfaceTags.length})`
);
expect(
  tier2SurfaceTags.every((tag) => /lg-hero/.test(tag)),
  "overlay <LiquidSurface> hosts",
  "only lg-hero <LiquidSurface> hosts may opt into Tier-2 quickLiquid engines"
);
expect(
  !/(?:cursorTracking|hoverLighting|parallax|trueRefraction)\s*:\s*true/.test(
    surface + chrome
  ),
  "LiquidSurface.tsx / OverlayChrome.tsx",
  "overlay must not force cursorTracking/parallax/hoverLighting/trueRefraction on"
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

// 7. Legacy glass tokens are gone from overlay CSS/code (U04 phase 2b).
expect(
  !/--glass-[a-z-]+/.test(css) &&
    overlayFiles.every((file) => !/--glass-[a-z-]+/.test(code(read(file)))),
  "global.css / overlay code",
  "overlay CSS must not reference legacy --glass-* variables (e.g. --glass-ease-spring)"
);

// 8. Real-app E2E keeps the required screenshots + perf/default assertions.
const overlaySpec = read("e2e/test/overlay-glass.spec.ts");
for (const shotName of [
  "liquid-card-dark",
  "liquid-card-light",
  "liquid-pill-dark",
  "liquid-pill-light",
  "liquid-optics-on-card-dark",
  "liquid-off-dark",
  "liquid-off-light",
]) {
  expect(
    overlaySpec.includes(`shot("${shotName}")`),
    "e2e/test/overlay-glass.spec.ts",
    `missing required screenshot ${shotName}`
  );
}
for (const perfId of [
  "lg-quality",
  "lg-true-refraction",
  "lg-cursor-lighting",
  "lg-respect-preferences",
]) {
  expect(
    overlaySpec.includes(perfId),
    "e2e/test/overlay-glass.spec.ts",
    `E2E must assert perf/default control ${perfId}`
  );
}
expect(
  /activeTabBgColor/.test(overlaySpec) &&
    /activeTabBgImage/.test(overlaySpec) &&
    /const offLight = await waitForOverlayState/.test(overlaySpec),
  "e2e/test/overlay-glass.spec.ts",
  "master-off E2E must assert opaque active-tab background and contrast in dark and light"
);
const providersSpec = read("e2e/test/providers.spec.ts");
expect(
  providersSpec.includes("dashboard-dark-minimal.png") &&
    providersSpec.includes("originalTheme") &&
    providersSpec.includes('newValue: value ?? "system"'),
  "e2e/test/providers.spec.ts",
  "provider E2E must capture dashboard-dark-minimal.png and restore the prior stored theme"
);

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
