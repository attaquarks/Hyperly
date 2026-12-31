// Overlay clear-glass v2 guard.
//
// WHY THIS EXISTS
// ---------------
// The overlay is ONE clear-glass WebGL layer per window (`OverlayGlass`) fed
// by a live, memory-only Rust desktop backdrop capture and rendered by the
// vendored `@ybouane/liquidglass@1.0.3` shader. This guard pins the whole
// contract so the old ambient/quickLiquid/painted-scene/Tier-2 systems cannot
// creep back:
//   1. settings module (`src/lib/overlay-glass.ts`): storage key, defaults,
//      clamps, shapes, shape-only legacy migration (old keys untouched) and the
//      neutral glass config;
//   2. vendored library present, quickLiquid absent, old liquid-glass dir gone;
//   3. ONE shared `OverlayGlass` component used by OverlayChrome + HistoryWing
//      + LibraryWing, single hairline-only overlay CSS, no old glass tokens;
//   4. minimal dashboard panel (`og-*` ids only), Window Transparency gone;
//   5. header OCR duplicate gone, room OCR buttons + shared handler intact;
//   6. Rust backdrop capture commands + memory-only emit + command authz;
//   7. E2E locks the required clear-glass screenshots.
//
// Run with:  node --experimental-strip-types scripts/overlay-glass-check.ts

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (relPath: string): string => {
  try {
    return readFileSync(join(ROOT, relPath), "utf8");
  } catch {
    return "";
  }
};
const exists = (relPath: string): boolean => existsSync(join(ROOT, relPath));
const code = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

type Failure = { where: string; problem: string };
const failures: Failure[] = [];
const expect = (cond: boolean, where: string, what: string): void => {
  if (!cond) failures.push({ where, problem: what });
};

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

// ---------------------------------------------------------------------------
// 1. Settings module: real assertions against src/lib/overlay-glass.ts.
// ---------------------------------------------------------------------------
const memoryStore = new Map<string, string>();
const storageListeners: Array<(event: { key: string | null }) => void> = [];
const mockStorage = {
  getItem: (key: string) =>
    memoryStore.has(key) ? (memoryStore.get(key) as string) : null,
  setItem: (key: string, value: string) => {
    memoryStore.set(key, String(value));
  },
  removeItem: (key: string) => {
    memoryStore.delete(key);
  },
  clear: () => memoryStore.clear(),
};
(globalThis as { localStorage?: unknown }).localStorage = mockStorage;
(globalThis as { window?: unknown }).window = {
  localStorage: mockStorage,
  addEventListener: (type: string, listener: (event: unknown) => void) => {
    if (type === "storage") storageListeners.push(listener as never);
  },
};
const og = (await import(
  pathToFileURL(join(ROOT, "src/lib/overlay-glass.ts")).href
)) as typeof import("../src/lib/overlay-glass");

expect(
  og.OVERLAY_GLASS_STORAGE_KEY === "hyperly.overlay-glass",
  "src/lib/overlay-glass.ts",
  "storage key must be 'hyperly.overlay-glass'"
);
expect(
  JSON.stringify(og.DEFAULT_OVERLAY_GLASS_SETTINGS) ===
    JSON.stringify({ opacity: 0.8, blur: 0.2, brightness: 0, shape: "card" }),
  "src/lib/overlay-glass.ts",
  "defaults must be { opacity: 0.8, blur: 0.2, brightness: 0, shape: 'card' }"
);
expect(
  og.SHAPES.card.width === 760 &&
    og.SHAPES.card.height === 560 &&
    og.SHAPES.card.radius === 28 &&
    og.SHAPES.pill.width === 520 &&
    og.SHAPES.pill.height === 760 &&
    og.SHAPES.pill.radius === 36,
  "src/lib/overlay-glass.ts",
  "SHAPES must be card 760x560 r28 and pill 520x760 r36"
);
expect(
  JSON.stringify(
    og.normalizeOverlayGlassSettings({
      opacity: 5,
      blur: -2,
      brightness: 9,
      shape: "nope",
    })
  ) === JSON.stringify({ opacity: 1, blur: 0, brightness: 0.5, shape: "card" }) &&
    JSON.stringify(
      og.normalizeOverlayGlassSettings({
        opacity: -1,
        blur: 7,
        brightness: -9,
        shape: "pill",
      })
    ) === JSON.stringify({ opacity: 0, blur: 1, brightness: -0.5, shape: "pill" }),
  "src/lib/overlay-glass.ts",
  "normalize must clamp opacity 0..1, blur 0..1, brightness -0.5..0.5, shape enum"
);
expect(
  JSON.stringify(og.normalizeOverlayGlassSettings(null)) ===
    JSON.stringify(og.DEFAULT_OVERLAY_GLASS_SETTINGS) &&
    JSON.stringify(og.normalizeOverlayGlassSettings("garbage")) ===
      JSON.stringify(og.DEFAULT_OVERLAY_GLASS_SETTINGS),
  "src/lib/overlay-glass.ts",
  "normalize must never throw and must fall back to defaults"
);
// Shape-only migration: old key + legacy keys stay untouched.
memoryStore.clear();
const oldGlassRaw = JSON.stringify({
  shape: "pill",
  opacity: 0.1,
  blur: 0.9,
  brightness: 0.3,
  enabled: false,
});
memoryStore.set("hyperly.liquid-glass", oldGlassRaw);
memoryStore.set("transparency", "42");
memoryStore.set(
  "customizable",
  JSON.stringify({ glass: { overlay: false } })
);
memoryStore.set("overlay_size", "wide");
const migrated = og.getOverlayGlassSettings();
expect(
  JSON.stringify(migrated) ===
    JSON.stringify({ opacity: 0.8, blur: 0.2, brightness: 0, shape: "pill" }),
  "src/lib/overlay-glass.ts",
  "migration must carry over ONLY a valid old shape and default the rest"
);
expect(
  memoryStore.get("hyperly.liquid-glass") === oldGlassRaw &&
    memoryStore.get("transparency") === "42" &&
    memoryStore.get("customizable") ===
      JSON.stringify({ glass: { overlay: false } }) &&
    memoryStore.get("overlay_size") === "wide",
  "src/lib/overlay-glass.ts",
  "migration must never modify or delete old keys"
);
expect(
  memoryStore.get("hyperly.overlay-glass") !== undefined,
  "src/lib/overlay-glass.ts",
  "migration should persist the migrated settings under the new key"
);
// Existing new key wins over the old shape.
memoryStore.set(
  "hyperly.overlay-glass",
  JSON.stringify({ opacity: 0.3, blur: 0.4, brightness: -0.2, shape: "card" })
);
expect(
  JSON.stringify(og.getOverlayGlassSettings()) ===
    JSON.stringify({ opacity: 0.3, blur: 0.4, brightness: -0.2, shape: "card" }),
  "src/lib/overlay-glass.ts",
  "existing hyperly.overlay-glass settings must win over legacy data"
);
// set clamps + persists, reset restores defaults, subscribers notify.
const seen: unknown[] = [];
const unsubscribe = og.subscribeOverlayGlassSettings((value) =>
  seen.push(value)
);
const setResult = og.setOverlayGlassSettings({
  opacity: 2,
  blur: -1,
  brightness: 1,
});
expect(
  JSON.stringify(setResult) ===
    JSON.stringify({ opacity: 1, blur: 0, brightness: 0.5, shape: "card" }) &&
    JSON.parse(memoryStore.get("hyperly.overlay-glass") as string).opacity === 1 &&
    seen.length === 1,
  "src/lib/overlay-glass.ts",
  "setOverlayGlassSettings must clamp, persist and notify same-window subscribers"
);
const storageCountBefore = seen.length;
storageListeners.forEach((listener) =>
  listener({ key: og.OVERLAY_GLASS_STORAGE_KEY })
);
expect(
  seen.length > storageCountBefore,
  "src/lib/overlay-glass.ts",
  "storage event for hyperly.overlay-glass must notify subscribers"
);
const unrelatedBefore = seen.length;
storageListeners.forEach((listener) => listener({ key: "unrelated" }));
expect(
  seen.length === unrelatedBefore,
  "src/lib/overlay-glass.ts",
  "unrelated storage events must not notify overlay-glass subscribers"
);
unsubscribe();
expect(
  JSON.stringify(og.resetOverlayGlassSettings()) ===
    JSON.stringify(og.DEFAULT_OVERLAY_GLASS_SETTINGS),
  "src/lib/overlay-glass.ts",
  "resetOverlayGlassSettings must restore defaults"
);
const config = og.toLiquidGlassConfig(
  { opacity: 0.4, blur: 0.1, brightness: -0.2, shape: "card" },
  28
);
expect(
  JSON.stringify(config) ===
    JSON.stringify({
      opacity: 0.4,
      blurAmount: 0.1,
      brightness: -0.2,
      refraction: 0,
      chromAberration: 0,
      distortion: 0,
      specular: 0,
      saturation: 0,
      tintStrength: 0,
      edgeHighlight: 0.05,
      fresnel: 1,
      shadowOpacity: 0,
      shadowSpread: 0,
      shadowOffsetY: 0,
      cornerRadius: 28,
      zRadius: 40,
      floating: false,
      button: false,
    }),
  "src/lib/overlay-glass.ts",
  "toLiquidGlassConfig must emit the exact neutral glass config"
);
expect(
  typeof og.useOverlayGlassSettings === "function" &&
    typeof og.getOverlayGlassSettings === "function",
  "src/lib/overlay-glass.ts",
  "hook and getter must be exported"
);

// ---------------------------------------------------------------------------
// 2. Vendored library present; quickLiquid + old liquid-glass dir gone.
// ---------------------------------------------------------------------------
for (const file of [
  "src/vendor/liquidglass/index.js",
  "src/vendor/liquidglass/index.d.ts",
  "src/vendor/liquidglass/README.md",
  "src/vendor/liquidglass/LICENSE",
]) {
  expect(exists(file), file, "vendored @ybouane/liquidglass file missing");
}
expect(
  /@ybouane\/liquidglass@1\.0\.3/.test(read("src/vendor/liquidglass/README.md")) &&
    /MIT/i.test(read("src/vendor/liquidglass/LICENSE")),
  "src/vendor/liquidglass",
  "vendor README must pin @ybouane/liquidglass@1.0.3 MIT"
);
const packageJson = JSON.parse(read("package.json"));
const packageLock = read("package-lock.json");
expect(
  packageJson.dependencies?.["quick-liquid"] === undefined &&
    !packageLock.includes("quick-liquid"),
  "package.json / package-lock.json",
  "quick-liquid must be removed from dependencies and lockfile"
);
expect(
  !exists("src/lib/liquid-glass") &&
    !exists("src/lib/liquid-glass/index.ts") &&
    exists("src/lib/overlay-glass.ts"),
  "src/lib",
  "old src/lib/liquid-glass must be gone; src/lib/overlay-glass.ts must exist"
);
const srcFiles = walkFiles("src", /\.(ts|tsx|css)$/).filter(
  (file) => !file.startsWith("src/vendor/")
);
for (const file of srcFiles) {
  const source = read(file);
  expect(
    !/quick-liquid|quickLiquid/.test(source),
    file,
    "quickLiquid must not remain in src"
  );
}

// ---------------------------------------------------------------------------
// 3. ONE shared glass component + clean single overlay CSS system.
// ---------------------------------------------------------------------------
const chrome = code(read("src/pages/app/components/OverlayChrome.tsx"));
const overlayGlass = code(
  read("src/pages/app/components/OverlayGlass.tsx")
);
const historyWing = read("src/pages/HistoryWing.tsx");
const libraryWing = read("src/pages/LibraryWing.tsx");
const css = read("src/global.css");
const appIndex = code(read("src/pages/app/index.tsx"));

expect(
  /import \{ LiquidGlass \} from "@\/vendor\/liquidglass"/.test(overlayGlass) &&
    /useOverlayGlassSettings\(\)/.test(overlayGlass) &&
    /toLiquidGlassConfig\(/.test(overlayGlass) &&
    /listen<string>\("overlay-backdrop-frame"/.test(overlayGlass) &&
    /invoke\("start_overlay_backdrop"\)/.test(overlayGlass) &&
    /invoke\("stop_overlay_backdrop"\)/.test(overlayGlass) &&
    /LiquidGlass\.init\(/.test(overlayGlass) &&
    /instance\.markChanged\(/.test(overlayGlass) &&
    /dataset\.config = JSON\.stringify\(/.test(overlayGlass) &&
    /dataset\.glassReady = "true"/.test(overlayGlass),
  "OverlayGlass.tsx",
  "OverlayGlass must run the vendored shader over live backdrop frames and sync data-config"
);
expect(
  /className="hyperly-glass-root"/.test(overlayGlass) &&
    /data-glass-ready="false"/.test(overlayGlass) &&
    /className="hyperly-glass-source"/.test(overlayGlass) &&
    /className="hyperly-glass-layer"/.test(overlayGlass),
  "OverlayGlass.tsx",
  "OverlayGlass must render the shared glass root/source/layer DOM"
);
const glassHosts = srcFiles.filter((file) =>
  /from ["'][^"']*OverlayGlass["']/.test(read(file))
);
expect(
  glassHosts.length === 3 &&
    glassHosts.includes("src/pages/app/components/OverlayChrome.tsx") &&
    glassHosts.includes("src/pages/HistoryWing.tsx") &&
    glassHosts.includes("src/pages/LibraryWing.tsx"),
  "src/pages",
  `OverlayGlass must be imported by exactly OverlayChrome + HistoryWing + LibraryWing (found ${glassHosts.join(", ")})`
);
expect(
  /<OverlayGlass cornerRadius=\{shapeSpec\.radius\} \/>/.test(chrome) &&
    /data-liquid-glass=\{shape\}/.test(chrome) &&
    /className="hyperly-overlay-root"/.test(chrome) &&
    /className="hyperly-overlay-ui"/.test(chrome),
  "OverlayChrome.tsx",
  "OverlayChrome must render the shared glass inside .hyperly-overlay-root"
);
expect(
  /<OverlayGlass cornerRadius=\{22\} \/>/.test(historyWing) &&
    /<OverlayGlass cornerRadius=\{22\} \/>/.test(libraryWing) &&
    /className="hyperly-wing-shell"/.test(historyWing) &&
    /className="hyperly-wing-bubble"/.test(historyWing) &&
    /className="hyperly-wing-shell"/.test(libraryWing) &&
    /className="hyperly-wing-bubble"/.test(libraryWing),
  "HistoryWing.tsx / LibraryWing.tsx",
  "both wings must use the same shared OverlayGlass (cornerRadius 22)"
);
expect(
  !exists("src/pages/app/components/LiquidSurface.tsx") &&
    !/LiquidSurface/.test(srcFiles.map(read).join("\n")),
  "src",
  "old LiquidSurface component must stay deleted"
);
const oldGlassPattern =
  /hyperly-liquid-scene|hyperly-overlay-shell|lg-surface|lg-tier2|lg-hero|lg-overlay-popover|ql-content|glass-ambient|hyperly-ambient-layer|ambientGlass|--lg-|--opacity/;
for (const file of [...srcFiles, "src/global.css"]) {
  const source = code(read(file));
  const match = source.match(oldGlassPattern);
  expect(
    !match,
    file,
    `old glass system remnant remains: "${match ? match[0] : ""}"`
  );
}
const glassRule = (selector: string): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  return match ? match[1] : "";
};
expect(
  /position:\s*relative/.test(glassRule(".hyperly-overlay-root")) &&
    /width:\s*100%/.test(glassRule(".hyperly-overlay-root")) &&
    /height:\s*100%/.test(glassRule(".hyperly-overlay-root")) &&
    /min-height:\s*0/.test(glassRule(".hyperly-overlay-root")),
  "global.css .hyperly-overlay-root",
  "overlay root must be the full-window relative container"
);
expect(
  /position:\s*absolute/.test(glassRule(".hyperly-glass-root")) &&
    /inset:\s*0/.test(glassRule(".hyperly-glass-root")) &&
    /z-index:\s*0/.test(glassRule(".hyperly-glass-root")) &&
    /pointer-events:\s*none/.test(glassRule(".hyperly-glass-root")) &&
    /overflow:\s*visible/.test(glassRule(".hyperly-glass-root")),
  "global.css .hyperly-glass-root",
  "glass root must be a non-interactive absolute layer"
);
expect(
  /position:\s*absolute/.test(glassRule(".hyperly-glass-source")) &&
    /visibility:\s*hidden/.test(glassRule(".hyperly-glass-source")) &&
    /position:\s*absolute/.test(glassRule(".hyperly-glass-layer")) &&
    /pointer-events:\s*none/.test(glassRule(".hyperly-glass-layer")) &&
    /visibility:\s*hidden/.test(
      glassRule('.hyperly-glass-root[data-glass-ready="false"] .hyperly-glass-layer')
    ),
  "global.css .hyperly-glass-source / .hyperly-glass-layer",
  "source canvas hidden; glass layer hidden until data-glass-ready is true"
);
expect(
  /position:\s*relative/.test(glassRule(".hyperly-overlay-ui")) &&
    /z-index:\s*1/.test(glassRule(".hyperly-overlay-ui")) &&
    /color:\s*rgb\(255 255 255\)/.test(glassRule(".hyperly-overlay-ui")) &&
    /text-shadow:/.test(glassRule(".hyperly-overlay-ui")),
  "global.css .hyperly-overlay-ui",
  "overlay UI layer must sit above the glass with white text + shadow"
);
expect(
  /position:\s*relative/.test(glassRule(".hyperly-wing-shell")) &&
    /background:\s*transparent/.test(glassRule(".hyperly-wing-shell")) &&
    /position:\s*relative/.test(glassRule(".hyperly-wing-bubble")) &&
    /z-index:\s*1/.test(glassRule(".hyperly-wing-bubble")) &&
    /background:\s*transparent/.test(glassRule(".hyperly-wing-bubble")) &&
    /border:\s*1px solid rgb\(255 255 255 \/ 0\.2\)/.test(
      glassRule(".hyperly-wing-bubble")
    ) &&
    /border-radius:\s*22px/.test(glassRule(".hyperly-wing-bubble")),
  "global.css .hyperly-wing-shell / .hyperly-wing-bubble",
  "wings must use the shared transparent bubble over the glass"
);
expect(
  /background:\s*transparent/.test(glassRule(".hyperly-overlay-header")) &&
    /border-bottom:\s*1px solid rgb\(255 255 255 \/ 0\.18\)/.test(
      glassRule(".hyperly-overlay-header")
    ) &&
    /background:\s*transparent/.test(glassRule(".hyperly-tab-active")),
  "global.css overlay chrome",
  "header/tabs must be transparent with hairline borders only"
);
expect(
  !/backdrop-filter/.test(css) &&
    !/-webkit-backdrop-filter/.test(css) &&
    !/radial-gradient|conic-gradient/.test(css) &&
    !/html(?:\.dark|:not\(\.dark\))[^{]*\.hyperly-(?:overlay|wing|glass)/.test(
      css
    ),
  "global.css",
  "overlay CSS must have no backdrop-filter, aurora gradients or dark/light variants"
);
expect(
  /\.hyperly-overlay-root\[data-liquid-glass="pill"\]/.test(css) &&
    /@media \(prefers-reduced-motion:\s*reduce\)/.test(css),
  "global.css",
  "Pill compact rules and reduced-motion media must exist"
);

// ---------------------------------------------------------------------------
// 4. Minimal dashboard panel + transparency removal.
// ---------------------------------------------------------------------------
const settingsTsx = read("src/pages/settings/components/LiquidGlassSettings.tsx");
for (const id of [
  'id="overlay-glass-settings"',
  'data-testid="og-settings"',
  '"og-opacity"',
  '"og-blur"',
  '"og-brightness"',
  '"og-shape"',
  '`og-shape-${shape}`',
  '"og-reset"',
]) {
  expect(
    settingsTsx.includes(id),
    "LiquidGlassSettings.tsx",
    `minimal panel missing ${id}`
  );
}
expect(
  !/\blg-[a-z]/.test(settingsTsx) &&
    !/Enable Liquid Glass|Appearance|Material preset|Advanced|Refraction|True refraction/i.test(
      code(settingsTsx)
    ) &&
    /Overlay Glass/.test(settingsTsx),
  "LiquidGlassSettings.tsx",
  "panel must contain only Overlay Glass opacity/blur/brightness/shape/reset controls"
);
const themeTsx = read("src/pages/settings/components/Theme.tsx");
const themeContext = code(read("src/contexts/theme.context.tsx"));
const constants = code(read("src/config/constants.ts"));
const mainTsx = read("src/main.tsx");
expect(
  !/Window Transparency|transparency|onSetTransparency/.test(code(themeTsx)),
  "Theme.tsx",
  "Window Transparency section and transparency usage must be removed"
);
expect(
  !/transparency|onSetTransparency|--opacity|STORAGE_KEYS\.TRANSPARENCY/.test(
    themeContext
  ),
  "theme.context.tsx",
  "theme provider must be theme-only (no transparency/--opacity)"
);
expect(
  !/TRANSPARENCY/.test(constants),
  "src/config/constants.ts",
  "STORAGE_KEYS.TRANSPARENCY must be removed"
);
expect(
  !/liquid-glass|applyLiquidGlassVars|subscribe\(/.test(mainTsx),
  "src/main.tsx",
  "boot must not import or apply old liquid-glass CSS vars"
);

// ---------------------------------------------------------------------------
// 5. Duplicate header OCR removed; room OCR buttons + shared handler remain.
// ---------------------------------------------------------------------------
const actionRow = code(read("src/pages/app/components/completion/ActionRow.tsx"));
const listeningBar = code(
  read("src/pages/app/components/speech/ListeningBar.tsx")
);
expect(
  !/screen-ocr-button|showScreenOcr|onScreenOcr|ScanTextIcon/.test(chrome) &&
    !/showScreenOcr|isScreenOcrBusy|onScreenOcr/.test(appIndex),
  "OverlayChrome.tsx / app/index.tsx",
  "duplicate header OCR button and its props must stay removed"
);
expect(
  /data-testid="ask-ocr-button"/.test(actionRow) &&
    /data-testid="listen-ocr-button"/.test(listeningBar),
  "ActionRow.tsx / ListeningBar.tsx",
  "the per-room OCR buttons ask-ocr-button and listen-ocr-button must exist"
);
expect(
  /const handleScreenOcr = useCallback/.test(appIndex) &&
    /registerScreenOcrCallback\(handleScreenOcr\)/.test(appIndex) &&
    (appIndex.match(/\bocrScanScreen\(\)/g) ?? []).length === 1 &&
    /const isWindows = platform === "windows"/.test(appIndex),
  "app/index.tsx",
  "shared handleScreenOcr + global Ctrl+Shift+O shortcut registration must stay wired"
);

// ---------------------------------------------------------------------------
// 6. Rust live desktop backdrop capture.
// ---------------------------------------------------------------------------
const backdrop = read("src-tauri/src/backdrop.rs");
const commandAuth = read("src-tauri/app-core/src/command_auth.rs");
const libRs = read("src-tauri/src/lib.rs");
expect(
  /pub fn start_overlay_backdrop/.test(backdrop) &&
    /pub fn stop_overlay_backdrop/.test(backdrop) &&
    /require_command_window\(&window, "start_overlay_backdrop"\)/.test(backdrop) &&
    /require_command_window\(&window, "stop_overlay_backdrop"\)/.test(backdrop) &&
    /app\.emit_to\(/.test(backdrop) &&
    backdrop.includes('"overlay-backdrop-frame"'),
  "src-tauri/src/backdrop.rs",
  "backdrop.rs must define start/stop_overlay_backdrop and emit overlay-backdrop-frame"
);
expect(
  !/std::fs|File::|OpenOptions|reqwest/.test(code(backdrop)) &&
    /JPEG_QUALITY: u8 = 75/.test(backdrop) &&
    /should_emit\(/.test(backdrop) &&
    /#\[cfg\(not\(target_os = "windows"\)\)\]/.test(backdrop),
  "src-tauri/src/backdrop.rs",
  "backdrop capture must be memory-only JPEG with change-skip and a non-Windows stub"
);
expect(
  /OVERLAY_BACKDROP_COMMANDS: \[&str; 2\] = \[\s*"start_overlay_backdrop",\s*"stop_overlay_backdrop",?\s*\]/.test(
    commandAuth
  ) &&
    /OVERLAY_GLASS_WINDOWS: \[&str; 3\] = \["main", "history-wing", "library-wing"\]/.test(
      commandAuth
    ),
  "command_auth.rs",
  "backdrop commands must be allowed for main + history-wing + library-wing only"
);
expect(
  /mod backdrop;/.test(libRs) &&
    /backdrop::start_overlay_backdrop/.test(libRs) &&
    /backdrop::stop_overlay_backdrop/.test(libRs),
  "src-tauri/src/lib.rs",
  "backdrop module and both commands must be registered"
);
const drift = spawnSync(
  process.execPath,
  [
    "--experimental-strip-types",
    join(ROOT, "scripts/command-authz-drift-check.ts"),
  ],
  { cwd: ROOT, encoding: "utf8" }
);
expect(
  drift.status === 0,
  "scripts/command-authz-drift-check.ts",
  `command-authz drift guard must pass (exit ${drift.status})`
);

// ---------------------------------------------------------------------------
// 7. E2E screenshot locks for the new clear-glass system.
// ---------------------------------------------------------------------------
const overlaySpec = read("e2e/test/overlay-glass.spec.ts");
for (const shotName of [
  "glass-card",
  "glass-pill",
  "glass-opacity-zero",
  "glass-wing",
  "glass-wing-library",
  "dashboard-overlay-glass-settings",
]) {
  expect(
    overlaySpec.includes(`shot("${shotName}")`),
    "e2e/test/overlay-glass.spec.ts",
    `missing required screenshot ${shotName}`
  );
}
const providersSpec = read("e2e/test/providers.spec.ts");
expect(
  providersSpec.includes("dashboard-dark-minimal.png") &&
    providersSpec.includes("originalTheme"),
  "e2e/test/providers.spec.ts",
  "provider E2E must keep dashboard-dark-minimal.png and restore the prior theme"
);

if (failures.length > 0) {
  console.error(`overlay-glass-check: ${failures.length} failure(s):`);
  for (const failure of failures) {
    console.error(`  - [${failure.where}] ${failure.problem}`);
  }
  process.exit(1);
}
console.log(
  "overlay-glass-check: clear-glass settings, vendored shader, shared OverlayGlass, minimal panel, backdrop capture and E2E locks hold"
);
