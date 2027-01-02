// Overlay native-glass + dashboard glass guard.
//
// WHY THIS EXISTS
// ---------------
// The overlay is a shared CSS glass surface over the transparent window; the
// OS blurs the real desktop through the Rust `overlay_backdrop` platform
// adapter (no desktop capture, JPEG, IPC frames or WebGL). This guard pins the
// contract so the removed capture/shader architecture and the old glass
// settings cannot creep back:
//   1. `src/lib/overlay-glass.ts`: storage key, defaults, clamps, shape-only
//      legacy migration, boolean blur migration, tint alpha mapping;
//   2. no vendored shader / quick-liquid / capture modules; background capture
//      commands and IPC events gone;
//   3. ONE shared CSS `OverlayGlass` used by OverlayChrome + HistoryWing +
//      LibraryWing; single rounded tint layer; no canvas; hairline-only UI;
//      no `backdrop-filter` claim on overlay/glass/wing selectors;
//   4. minimal dashboard panel (`og-opacity`, `og-blur` switch, shape, reset),
//      Brightness + Window Transparency gone;
//   5. header OCR duplicate gone, room OCR buttons + shared handler intact;
//   6. Rust `overlay_backdrop` platform adapter + commands + command authz;
//   7. dashboard glass design system tokens/materials wired into layout,
//      sidebar, primitives and pages;
//   8. E2E screenshot locks.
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
    JSON.stringify({ opacity: 0.5, blur: true, shape: "card" }),
  "src/lib/overlay-glass.ts",
  "defaults must be { opacity: 0.5, blur: true, shape: 'card' }"
);
expect(
  og.OVERLAY_TINT_MAX_ALPHA === 0.68 &&
    og.tintAlphaForOpacity(0) === 0 &&
    og.tintAlphaForOpacity(1) === 0.68 &&
    Math.abs(og.tintAlphaForOpacity(0.5) - 0.34) < 0.001,
  "src/lib/overlay-glass.ts",
  "opacity must map to tint alpha = opacity * 0.68 (0 => no tint)"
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
      blur: 0,
      brightness: 0.4,
      shape: "nope",
    })
  ) === JSON.stringify({ opacity: 1, blur: false, shape: "card" }) &&
    JSON.stringify(
      og.normalizeOverlayGlassSettings({
        opacity: -1,
        blur: 0.2,
        shape: "pill",
      })
    ) === JSON.stringify({ opacity: 0, blur: true, shape: "pill" }) &&
    JSON.stringify(
      og.normalizeOverlayGlassSettings({ blur: "yes", shape: "pill" })
    ) === JSON.stringify({ opacity: 0.5, blur: true, shape: "pill" }),
  "src/lib/overlay-glass.ts",
  "normalize must clamp opacity 0..1, convert legacy numeric blur to boolean, default blur and validate shape; brightness is dropped"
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
    JSON.stringify({ opacity: 0.5, blur: true, shape: "pill" }),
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
// Existing new key wins over the old shape; legacy numeric blur migrates.
memoryStore.set(
  "hyperly.overlay-glass",
  JSON.stringify({ opacity: 0.3, blur: 0.4, shape: "card" })
);
expect(
  JSON.stringify(og.getOverlayGlassSettings()) ===
    JSON.stringify({ opacity: 0.3, blur: true, shape: "card" }),
  "src/lib/overlay-glass.ts",
  "existing hyperly.overlay-glass settings must win and normalise old numeric blur"
);
// set clamps + persists, reset restores defaults, subscribers notify.
const seen: unknown[] = [];
const unsubscribe = og.subscribeOverlayGlassSettings((value) =>
  seen.push(value)
);
const setResult = og.setOverlayGlassSettings({
  opacity: 2,
  blur: false,
});
expect(
  JSON.stringify(setResult) ===
    JSON.stringify({ opacity: 1, blur: false, shape: "card" }) &&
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

// ---------------------------------------------------------------------------
// 2. Capture/WebGL architecture is gone; no new dependency snuck in.
// ---------------------------------------------------------------------------
expect(
  !exists("src-tauri/src/backdrop.rs") &&
    !exists("src/vendor/liquidglass/index.js") &&
    !exists("src/vendor/liquidglass") &&
    !exists("src/lib/liquid-glass") &&
    !exists("src/lib/liquid-glass.ts"),
  "src",
  "backdrop capture module and vendored liquidglass must be removed"
);
const packageJson = JSON.parse(read("package.json"));
const packageLock = read("package-lock.json");
expect(
  packageJson.dependencies?.["quick-liquid"] === undefined &&
    !packageLock.includes("quick-liquid") &&
    packageJson.dependencies?.["ybouane"] === undefined &&
    packageJson.dependencies?.["liquidglass"] === undefined &&
    packageJson.dependencies?.["window-vibrancy"] === undefined,
  "package.json / package-lock.json",
  "no quick-liquid / liquidglass npm dependency may return; native blur lives in Rust"
);
const srcFiles = walkFiles("src", /\.(ts|tsx|css)$/);
for (const file of srcFiles) {
  const source = read(file);
  expect(
    !/quick-liquid|quickLiquid|@ybouane\/liquidglass|src\/vendor\/liquidglass/.test(
      source
    ),
    file,
    "removed glass libraries must not remain in src"
  );
  expect(
    !/overlay-backdrop-frame|start_overlay_backdrop|stop_overlay_backdrop/.test(
      source
    ),
    file,
    "desktop capture IPC commands/events must not remain in src"
  );
}
const normalizedCss = read("src/global.css");
expect(
  !/hyperly-liquid-scene|lg-surface|lg-tier2|ql-content|hyperly-ambient-layer|ambientGlass|--lg-/.test(
    normalizedCss
  ),
  "src/global.css",
  "old glass system remnants must not return"
);

// ---------------------------------------------------------------------------
// 3. ONE shared CSS glass component + clean overlay CSS.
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
  /useOverlayGlassSettings\(\)/.test(overlayGlass) &&
    /tintAlphaForOpacity\(/.test(overlayGlass) &&
    /invoke<BackdropCapabilities>\(\s*"set_overlay_backdrop"/.test(overlayGlass) &&
    /invoke\("set_window_size"/.test(overlayGlass) &&
    /"set_overlay_backdrop",\s*\{ blur: settings\.blur, radius: cornerRadius \}/.test(
      overlayGlass
    ) &&
    /"--og-tint-alpha": String\(tintAlpha\)/.test(overlayGlass) &&
    /"--og-radius": `\$\{cornerRadius\}px`/.test(overlayGlass) &&
    !/LiquidGlass|createImageBitmap|\.getContext\(|markChanged|listen<|start_overlay_backdrop|stop_overlay_backdrop|canvas/.test(
      overlayGlass
    ),
  "OverlayGlass.tsx",
  "OverlayGlass must be a CSS tint layer driving set_overlay_backdrop + set_window_size, with no canvas, listener or shader"
);
expect(
  /className="hyperly-glass-root"/.test(overlayGlass) &&
    /data-glass-ready="true"/.test(overlayGlass) &&
    /data-blur=\{settings\.blur \? "on" : "off"\}/.test(overlayGlass) &&
    /className="hyperly-glass-layer"/.test(overlayGlass) &&
    !/hyperly-glass-source/.test(overlayGlass),
  "OverlayGlass.tsx",
  "OverlayGlass must render the shared glass root/layer DOM without a source canvas"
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
  /<OverlayGlass\s+cornerRadius=\{shapeSpec\.radius\}\s+size=\{\{ width: shapeSpec\.width, height: shapeSpec\.height \}\}\s+\/>/.test(
    chrome
  ) &&
    /data-liquid-glass=\{shape\}/.test(chrome) &&
    /className="hyperly-overlay-root"/.test(chrome) &&
    /className="hyperly-overlay-ui"/.test(chrome),
  "OverlayChrome.tsx",
  "OverlayChrome must render the shared glass with radius + size inside .hyperly-overlay-root"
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
  /--og-radius:\s*28px/.test(glassRule(".hyperly-glass-root")) &&
    /--og-tint-alpha:\s*0\.34/.test(glassRule(".hyperly-glass-root")) &&
    /position:\s*absolute/.test(glassRule(".hyperly-glass-root")) &&
    /inset:\s*0/.test(glassRule(".hyperly-glass-root")) &&
    /z-index:\s*0/.test(glassRule(".hyperly-glass-root")) &&
    /pointer-events:\s*none/.test(glassRule(".hyperly-glass-root")) &&
    /border-radius:\s*var\(--og-radius\)/.test(glassRule(".hyperly-glass-root")) &&
    /overflow:\s*hidden/.test(glassRule(".hyperly-glass-root")),
  "global.css .hyperly-glass-root",
  "glass root must be a non-interactive rounded absolute layer driven by --og-radius/--og-tint-alpha"
);
const layerRule = glassRule(".hyperly-glass-layer");
expect(
  /position:\s*absolute/.test(layerRule) &&
    /pointer-events:\s*none/.test(layerRule) &&
    /border-radius:\s*inherit/.test(layerRule) &&
    /var\(--og-tint-alpha\)/.test(layerRule) &&
    /linear-gradient/.test(layerRule) &&
    /box-shadow:/.test(layerRule) &&
    /border-radius:\s*inherit/.test(layerRule),
  "global.css .hyperly-glass-layer",
  "glass layer must be a rounded tint/gradient/rim surface driven by --og-tint-alpha"
);
const overlayCssSelectors = css.match(
  /\.hyperly-(?:overlay|glass|wing|wordmark|tab|status|header|listen|ask|answer|follow|transcript|composer|action|mode|zone|mic)[^{]*\{[^}]*\}/g
) ?? [];
expect(
  !overlayCssSelectors.some((rule) => /backdrop-filter/.test(rule)) &&
    !/html(?:\.dark|:not\(\.dark\))[^{]*\.hyperly-/.test(css),
  "global.css",
  "overlay/wings must not claim backdrop-filter desktop blur or have light/dark variants"
);
expect(
  /position:\s*relative/.test(glassRule(".hyperly-overlay-ui")) &&
    /z-index:\s*1/.test(glassRule(".hyperly-overlay-ui")) &&
    /color:\s*rgb\(255 255 255\)/.test(glassRule(".hyperly-overlay-ui")) &&
    /text-shadow:/.test(glassRule(".hyperly-overlay-ui")),
  "global.css .hyperly-overlay-ui",
  "overlay UI layer must sit above the glass with opaque white text + shadow"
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
  /\.hyperly-overlay-root\[data-liquid-glass="pill"\]/.test(css) &&
    /@media \(prefers-reduced-motion:\s*reduce\)/.test(css),
  "global.css",
  "Pill compact rules and reduced-motion media must exist"
);

// ---------------------------------------------------------------------------
// 4. Minimal dashboard panel: opacity + blur switch + shape + reset.
// ---------------------------------------------------------------------------
const settingsTsx = read("src/pages/settings/components/LiquidGlassSettings.tsx");
const settingsCode = code(settingsTsx);
for (const id of [
  'id="overlay-glass-settings"',
  'data-testid="og-settings"',
  '"og-opacity"',
  '"og-blur"',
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
  /get_overlay_backdrop_capabilities/.test(settingsCode) &&
    /<Switch/.test(settingsCode) &&
    /onCheckedChange=\{\(checked\) => updateSettings\(\{ blur: checked \}\)\}/.test(
      settingsCode
    ) &&
    /disabled=\{blurUnsupported\}/.test(settingsCode) &&
    /Native blur is unavailable on this platform/.test(settingsCode) &&
    !/og-brightness|Brightness/.test(settingsCode) &&
    !/Refraction|Material preset|Appearance|Advanced/i.test(settingsCode) &&
    /Overlay Glass/.test(settingsCode),
  "LiquidGlassSettings.tsx",
  "panel must be only Overlay Glass opacity + native blur switch (capability-aware) + shape + reset; no brightness/optics"
);
expect(
  !/toLiquidGlassConfig/.test(settingsCode) &&
    !/toLiquidGlassConfig/.test(code(read("src/lib/overlay-glass.ts"))),
  "overlay-glass",
  "the old WebGL shader config mapper must be gone"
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
  !/liquid-glass|applyLiquidGlassVars|subscribe\(/.test(code(mainTsx)),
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
// 6. Rust native backdrop adapter (no capture pipeline).
// ---------------------------------------------------------------------------
const backdropRs = read("src-tauri/src/overlay_backdrop.rs");
const commandAuth = read("src-tauri/app-core/src/command_auth.rs");
const libRs = read("src-tauri/src/lib.rs");
const cargoToml = read("src-tauri/Cargo.toml");
const backdropCode = code(backdropRs);
expect(
  /pub fn set_overlay_backdrop/.test(backdropRs) &&
    /pub fn get_overlay_backdrop_capabilities/.test(backdropRs) &&
    /require_command_window\(&window, "set_overlay_backdrop"\)/.test(backdropRs) &&
    /require_command_window\(&window, "get_overlay_backdrop_capabilities"\)/.test(
      backdropRs
    ),
  "src-tauri/src/overlay_backdrop.rs",
  "overlay_backdrop.rs must define both commands with require_command_window"
);
expect(
  !/BitBlt|CreateDIBSection|encode_jpeg|JpegEncoder|base64|app\.emit|overlay-backdrop-frame|std::thread|spawn\(/.test(
    backdropCode
  ) &&
    /windows_backdrop_material/.test(backdropRs) &&
    /Effect::Blur/.test(backdropRs) &&
    /Effect::Acrylic/.test(backdropRs) &&
    /apply_vibrancy/.test(backdropRs) &&
    /clear_vibrancy/.test(backdropRs) &&
    /CreateRoundRectRgn/.test(backdropRs) &&
    /SetWindowRgn/.test(backdropRs) &&
    /#\[cfg\(target_os = "windows"\)\]/.test(backdropRs) &&
    /#\[cfg\(target_os = "macos"\)\]/.test(backdropRs),
  "src-tauri/src/overlay_backdrop.rs",
  "adapter must use native OS blur (Windows blur/acrylic + rounded region, macOS vibrancy) with no capture/JPEG/IPC/thread"
);
expect(
  /"set_overlay_backdrop",\s*"get_overlay_backdrop_capabilities",/.test(
    commandAuth
  ) &&
    /OVERLAY_GLASS_WINDOWS: \[&str; 3\] = \["main", "history-wing", "library-wing"\]/.test(
      commandAuth
    ) &&
    /OVERLAY_BACKDROP_CAPABILITY_WINDOWS: \[&str; 4\] = \[[\s\S]*?"main",[\s\S]*?"dashboard",[\s\S]*?"history-wing",[\s\S]*?"library-wing"/.test(
      commandAuth
    ),
  "command_auth.rs",
  "backdrop commands must be allowed for main + wings (capabilities also dashboard) only"
);
expect(
  /mod overlay_backdrop;/.test(code(libRs)) &&
    /overlay_backdrop::get_overlay_backdrop_capabilities/.test(code(libRs)) &&
    /overlay_backdrop::set_overlay_backdrop/.test(code(libRs)) &&
    !/\bmod backdrop;|\bbackdrop::/.test(code(libRs)),
  "src-tauri/src/lib.rs",
  "overlay_backdrop module and both commands must be registered; backdrop capture gone"
);
expect(
  /window-vibrancy = "0\.6"/.test(cargoToml) &&
    /windows-version = "0\.1"/.test(cargoToml),
  "src-tauri/Cargo.toml",
  "Windows build detection + macOS vibrancy dependencies must be declared"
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
// 7. Dashboard glass design system.
// ---------------------------------------------------------------------------
expect(
  /--brand:\s*oklch/.test(css) &&
    /--brand-2:\s*oklch/.test(css) &&
    /--brand-3:\s*oklch/.test(css) &&
    /--color-brand:\s*var\(--brand\)/.test(css) &&
    /\.dashboard-shell\s*\{/.test(css) &&
    /\.glass-panel\s*\{/.test(css) &&
    /\.glass-card\s*\{/.test(css) &&
    /\.glass-elevated\s*\{/.test(css) &&
    /\.sidebar-glass\s*\{/.test(css) &&
    /\.metric-card\s*\{/.test(css),
  "global.css",
  "dashboard design tokens and layered glass material classes must exist"
);
expect(
  /dashboard-shell/.test(read("src/layouts/DashboardLayout.tsx")) &&
    /sidebar-glass/.test(read("src/components/Sidebar.tsx")) &&
    /sidebar-nav-item-active/.test(read("src/components/Sidebar.tsx")) &&
    /glass-card/.test(read("src/components/ui/card.tsx")) &&
    /btn-primary-glass/.test(read("src/components/ui/button.tsx")) &&
    /glass-input/.test(read("src/components/ui/input.tsx")) &&
    /glass-elevated/.test(read("src/components/ui/dialog.tsx")) &&
    /glass-elevated/.test(read("src/components/ui/popover.tsx")) &&
    /glass-elevated/.test(read("src/components/ui/select.tsx")) &&
    /glass-elevated/.test(read("src/components/ui/dropdown-menu.tsx")) &&
    /glass-control-soft/.test(read("src/components/ui/tabs.tsx")) &&
    /dashboard-title/.test(read("src/components/Header/index.tsx")),
  "src",
  "layout, sidebar, header and UI primitives must consume the dashboard glass system"
);
const chatsPage = read("src/pages/chats/index.tsx");
const dashboardPage = read("src/pages/dashboard/index.tsx");
expect(
  /metric-card/.test(dashboardPage) &&
    /activity-bar/.test(dashboardPage) &&
    /glass-card glass-card-interactive/.test(chatsPage) &&
    !/!bg-black\/5|!bg-white\/5/.test(chatsPage),
  "dashboard pages",
  "dashboard landing and chats must use the glass material system (no old black/white card fills)"
);
expect(
  !/transparency|blur|og-opacity|og-blur/i.test(
    code(read("src/pages/dashboard/index.tsx"))
  ),
  "src/pages/dashboard/index.tsx",
  "dashboard must not expose opacity/blur/transparency controls"
);
const dashboardCss = css.match(/@layer components \{([\s\S]*?)\n\}/);
const dashboardLayer = dashboardCss ? dashboardCss[1] : "";
expect(
  (dashboardLayer.match(/^\s*backdrop-filter:/gm) ?? []).length <= 3,
  "global.css dashboard layer",
  "backdrop-filter must stay limited (sidebar + floating surfaces), not used on cards"
);

// ---------------------------------------------------------------------------
// 8. E2E screenshot locks for the native-glass system.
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
expect(
  !/overlay-backdrop-frame|start_overlay_backdrop|stop_overlay_backdrop|getImageData|getContext\(/.test(
    overlaySpec
  ) &&
    /set_overlay_backdrop|data-blur|og-blur/.test(overlaySpec),
  "e2e/test/overlay-glass.spec.ts",
  "overlay E2E must test the native backdrop API + opacity/blur switch, not the removed capture/shader"
);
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
  "overlay-glass-check: native OS backdrop, CSS overlay glass, minimal settings, dashboard glass system and E2E locks hold"
);
