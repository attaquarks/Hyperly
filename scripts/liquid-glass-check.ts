// U01 Liquid Glass foundation guard.
//
// WHY THIS EXISTS
// ---------------
// U01 introduces the shared Liquid Glass contract that the overlay re-skin
// (U02) and shapes/e2e (U03) build on: a persisted settings schema, one-way
// migration from the old ambient-glass prefs, Tier-2 quickLiquid config
// resolution (opt-in SVG refraction only), the --lg-* CSS variable contract,
// and the dashboard settings panel that replaces GlassToggle. None of this is
// covered by tsc alone: a renamed CSS var, a flipped default (trueRefraction
// on by default, quality high), or the old GlassToggle returning would compile
// and ship silently. This guard locks the contract and the low-end-PC defaults.
//
// Run with:  node --experimental-strip-types scripts/liquid-glass-check.ts

import {
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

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

// ---------------------------------------------------------------------------
// 1. Module contract: exports, schema defaults, validation.
// ---------------------------------------------------------------------------
const lg = await import(
  pathToFileURL(join(ROOT, "src/lib/liquid-glass/index.ts")).href
);
const ql = await import("quick-liquid/core");

const D = lg.DEFAULT_LIQUID_GLASS_SETTINGS;

expect(
  lg.LIQUID_GLASS_STORAGE_KEY === "hyperly.liquid-glass",
  "liquid-glass",
  "storage key must be 'hyperly.liquid-glass'"
);

const expectedDefaults: Record<string, unknown> = {
  enabled: true,
  appearance: "auto",
  material: "regular",
  shape: "card",
  quality: "medium",
  trueRefraction: false,
  respectPreferences: true,
  cursorTracking: false,
  hoverLighting: false,
  parallax: false,
  inertia: true,
  blur: 14,
  saturation: 1.7,
  tint: "255, 255, 255",
  tintOpacity: 0.09,
  refractionStrength: 16,
  bezelWidth: 30,
  thickness: 20,
  ior: 1.5,
  chromaticAberration: 0.18,
  dispersionMode: "auto",
  lightAngle: -35,
  edgeHighlight: 0.9,
  specularStrength: 0.26,
  fresnelPower: 2.2,
  elevation: 1,
  noiseOpacity: 0,
  noiseScale: 1,
  borderRadius: 28,
  radiusShell: 28,
  radiusCard: 24,
  radiusControl: 14,
  magnification: 1,
  refractionMode: "auto",
  backdropLuminance: null,
  adaptiveTint: false,
};
for (const [key, value] of Object.entries(expectedDefaults)) {
  expect(
    Object.is(D[key as keyof typeof D], value),
    "DEFAULT_LIQUID_GLASS_SETTINGS",
    `default '${key}' must be ${JSON.stringify(value)} (got ${JSON.stringify(
      D[key as keyof typeof D]
    )})`
  );
}
expect(
  typeof lg.useLiquidGlassSettings === "function" &&
    typeof lg.getLiquidGlassSettings === "function" &&
    typeof lg.setLiquidGlassSettings === "function" &&
    typeof lg.resolveGlassConfig === "function" &&
    typeof lg.applyLiquidGlassVars === "function" &&
    typeof lg.subscribe === "function" &&
    typeof lg.subscribeLiquidGlassSettings === "function",
  "liquid-glass",
  "required functions/subscribe must be exported"
);

const bad = lg.normalizeLiquidGlassSettings({
  enabled: "yes",
  appearance: "neon",
  material: "glass",
  shape: "tall",
  quality: "mega",
  trueRefraction: 1,
  respectPreferences: "no",
  cursorTracking: "true",
  hoverLighting: null,
  parallax: 1,
  inertia: 0,
  blur: -5,
  saturation: 99,
  tint: "1, 2",
  tintOpacity: 2,
  refractionStrength: 999,
  bezelWidth: 0,
  thickness: 9999,
  ior: 9,
  chromaticAberration: -1,
  dispersionMode: "nope",
  lightAngle: "sideways",
  edgeHighlight: 5,
  specularStrength: -1,
  fresnelPower: 0,
  elevation: 99,
  noiseOpacity: 2,
  noiseScale: 0,
  borderRadius: -1,
  radiusShell: -2,
  radiusCard: 99999,
  radiusControl: "x",
  magnification: 9,
  refractionMode: "webgl",
  backdropLuminance: 5,
  adaptiveTint: "true",
});
const badChecks: Array<[string, unknown, unknown]> = [
  ["enabled", bad.enabled, true],
  ["appearance", bad.appearance, "auto"],
  ["material", bad.material, "regular"],
  ["shape", bad.shape, "card"],
  ["quality", bad.quality, "medium"],
  ["trueRefraction", bad.trueRefraction, false],
  ["respectPreferences", bad.respectPreferences, true],
  ["cursorTracking", bad.cursorTracking, false],
  ["hoverLighting", bad.hoverLighting, false],
  ["parallax", bad.parallax, false],
  ["inertia", bad.inertia, true],
  ["blur", bad.blur, 0],
  ["saturation", bad.saturation, 4],
  ["tint", bad.tint, "255, 255, 255"],
  ["tintOpacity", bad.tintOpacity, 1],
  ["refractionStrength", bad.refractionStrength, 150],
  ["bezelWidth", bad.bezelWidth, 0.5],
  ["thickness", bad.thickness, 256],
  ["ior", bad.ior, 3],
  ["chromaticAberration", bad.chromaticAberration, 0],
  ["dispersionMode", bad.dispersionMode, "auto"],
  ["lightAngle", bad.lightAngle, -35],
  ["edgeHighlight", bad.edgeHighlight, 1],
  ["specularStrength", bad.specularStrength, 0],
  ["fresnelPower", bad.fresnelPower, 1],
  ["elevation", bad.elevation, 5],
  ["noiseOpacity", bad.noiseOpacity, 1],
  ["noiseScale", bad.noiseScale, 0.1],
  ["borderRadius", bad.borderRadius, 0],
  ["radiusShell", bad.radiusShell, 0],
  ["radiusCard", bad.radiusCard, 10000],
  ["radiusControl", bad.radiusControl, 14],
  ["magnification", bad.magnification, 3],
  ["refractionMode", bad.refractionMode, "auto"],
  ["backdropLuminance", bad.backdropLuminance, 1],
  ["adaptiveTint", bad.adaptiveTint, false],
];
for (const [key, actual, expected] of badChecks) {
  expect(
    Object.is(actual, expected),
    "normalizeLiquidGlassSettings",
    `invalid '${key}' must fall back/clamp to ${JSON.stringify(
      expected
    )} (got ${JSON.stringify(actual)})`
  );
}
expect(
  lg.normalizeLiquidGlassSettings(null).enabled === true &&
    lg.normalizeLiquidGlassSettings("nope").material === "regular",
  "normalizeLiquidGlassSettings",
  "non-object input must fall back to defaults"
);
expect(
  lg.normalizeLiquidGlassSettings({ tint: " 10, 20 , 30 " }).tint ===
    "10, 20, 30" &&
    lg.normalizeLiquidGlassSettings({ tint: "300, -5, 20" }).tint ===
      "255, 0, 20",
  "normalizeLiquidGlassSettings",
  "tint RGB channels must normalize and clamp to 0-255"
);

// ---------------------------------------------------------------------------
// 2. Material presets mirror quickLiquid and shapes are the two bindings.
// ---------------------------------------------------------------------------
const materialKeys = ["clear", "thin", "regular", "thick", "ultra", "adaptive"];
expect(
  Object.keys(lg.MATERIAL_PRESETS).sort().join(",") ===
    [...materialKeys].sort().join(","),
  "MATERIAL_PRESETS",
  "must expose exactly the six quickLiquid material presets"
);
for (const key of materialKeys) {
  expect(
    JSON.stringify(lg.MATERIAL_PRESETS[key]) ===
      JSON.stringify(ql.MATERIAL_PRESETS[key]),
    "MATERIAL_PRESETS",
    `preset '${key}' must come from quick-liquid/core`
  );
}
expect(
  lg.SHAPES.card.width === 760 &&
    lg.SHAPES.card.height === 560 &&
    lg.SHAPES.card.label === "Card" &&
    lg.SHAPES.card.width > lg.SHAPES.card.height,
  "SHAPES.card",
  "Card must be wide horizontal 760x560 labelled Card"
);
expect(
  lg.SHAPES.pill.width === 520 &&
    lg.SHAPES.pill.height === 760 &&
    lg.SHAPES.pill.label === "Pill" &&
    lg.SHAPES.pill.height > lg.SHAPES.pill.width,
  "SHAPES.pill",
  "Pill must be vertical tall 520x760 labelled Pill"
);

const packageJson = JSON.parse(read("package.json"));
const lockJson = JSON.parse(read("package-lock.json"));
expect(
  packageJson.dependencies?.["quick-liquid"] === "0.2.0" &&
    lockJson.packages?.[""]?.dependencies?.["quick-liquid"] === "0.2.0" &&
    lockJson.packages?.["node_modules/quick-liquid"]?.version === "0.2.0",
  "package.json / package-lock.json",
  "quick-liquid must be pinned to 0.2.0 in dependency and lockfile"
);

// ---------------------------------------------------------------------------
// 3. Storage, validation persistence, subscription, legacy migration.
// ---------------------------------------------------------------------------
const makeStorage = () => {
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => (data.has(key) ? data.get(key)! : null),
    setItem: (key: string, value: string) => {
      data.set(key, String(value));
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
    clear: () => data.clear(),
    key: (index: number) => [...data.keys()][index] ?? null,
    get length() {
      return data.size;
    },
  };
  return { storage, data };
};

const mock = makeStorage();
const globalAny = globalThis as Record<string, unknown>;
globalAny.localStorage = mock.storage;
delete globalAny.window;
delete globalAny.document;

expect(
  lg.getLiquidGlassSettings().quality === "medium" &&
    lg.getLiquidGlassSettings().trueRefraction === false,
  "getLiquidGlassSettings",
  "empty storage must return defaults"
);

let notified = 0;
const unsubscribe = lg.subscribe(() => {
  notified += 1;
});
const saved = lg.setLiquidGlassSettings({
  material: "thick",
  shape: "pill",
  tint: "10, 20, 30",
  blur: 999,
});
expect(
  JSON.parse(mock.storage.getItem(lg.LIQUID_GLASS_STORAGE_KEY)!).material ===
    "thick",
  "setLiquidGlassSettings",
  "settings must persist under hyperly.liquid-glass"
);
expect(
  saved.blur === 80 &&
    lg.getLiquidGlassSettings().shape === "pill" &&
    lg.getLiquidGlassSettings().tint === "10, 20, 30",
  "setLiquidGlassSettings",
  "writes must validate/clamp and read back"
);
expect(notified === 1, "subscribe", "local writes must notify subscribers");
unsubscribe();
lg.setLiquidGlassSettings({ enabled: false });
expect(
  notified === 1,
  "subscribe",
  "unsubscribe must stop local notifications"
);

mock.storage.setItem(lg.LIQUID_GLASS_STORAGE_KEY, "{not json");
expect(
  lg.getLiquidGlassSettings().material === "regular",
  "getLiquidGlassSettings",
  "corrupt stored JSON must fall back to defaults"
);

// Legacy overlay_size wide -> card; old glass.overlay false -> enabled false.
const legacyA = makeStorage();
globalAny.localStorage = legacyA.storage;
legacyA.storage.setItem(
  "customizable",
  JSON.stringify({ glass: { overlay: false }, cursor: { type: "default" } })
);
legacyA.storage.setItem("overlay_size", "wide");
const migratedA = lg.getLiquidGlassSettings();
expect(
  migratedA.enabled === false && migratedA.shape === "card",
  "legacy migration",
  "customizable.glass.overlay === false -> enabled false; overlay_size wide -> card"
);
const writtenA = legacyA.storage.getItem(lg.LIQUID_GLASS_STORAGE_KEY);
expect(
  !!writtenA && JSON.parse(writtenA).enabled === false,
  "legacy migration",
  "migrated settings must be written once to the new key"
);

// overlay_size tall -> pill (and old overlay absent keeps enabled default).
const legacyB = makeStorage();
globalAny.localStorage = legacyB.storage;
legacyB.storage.setItem("overlay_size", "tall");
const migratedB = lg.getLiquidGlassSettings();
expect(
  migratedB.shape === "pill" && migratedB.enabled === true,
  "legacy migration",
  "overlay_size tall -> pill"
);

// Unknown overlay_size is ignored.
const legacyC = makeStorage();
globalAny.localStorage = legacyC.storage;
legacyC.storage.setItem("overlay_size", "ultra-wide");
const migratedC = lg.getLiquidGlassSettings();
expect(
  migratedC.shape === "card" &&
    legacyC.storage.getItem(lg.LIQUID_GLASS_STORAGE_KEY) === null,
  "legacy migration",
  "unknown overlay_size values must be ignored"
);

// Existing new key wins over legacy values.
const legacyD = makeStorage();
globalAny.localStorage = legacyD.storage;
legacyD.storage.setItem(
  lg.LIQUID_GLASS_STORAGE_KEY,
  JSON.stringify({ material: "thin", shape: "pill", enabled: true })
);
legacyD.storage.setItem(
  "customizable",
  JSON.stringify({ glass: { overlay: false } })
);
legacyD.storage.setItem("overlay_size", "wide");
const keptD = lg.getLiquidGlassSettings();
expect(
  keptD.material === "thin" &&
    keptD.shape === "pill" &&
    keptD.enabled === true,
  "legacy migration",
  "existing hyperly.liquid-glass settings must win over legacy values"
);

// Cross-window sync through the window storage event.
const syncMock = makeStorage();
let storageHandler: ((event: { key: string | null; newValue?: string | null }) => void) | null =
  null;
globalAny.localStorage = syncMock.storage;
globalAny.window = {
  localStorage: syncMock.storage,
  addEventListener: (
    type: string,
    handler: (event: { key: string | null; newValue?: string | null }) => void
  ) => {
    if (type === "storage") storageHandler = handler;
  },
};
let synced: typeof D | null = null;
const unsubSync = lg.subscribe((next: typeof D) => {
  synced = next;
});
expect(
  typeof storageHandler === "function",
  "cross-window sync",
  "subscribe must bind a window storage event listener"
);
syncMock.storage.setItem(
  lg.LIQUID_GLASS_STORAGE_KEY,
  JSON.stringify({ ...D, material: "clear" })
);
storageHandler?.({
  key: lg.LIQUID_GLASS_STORAGE_KEY,
  newValue: syncMock.storage.getItem(lg.LIQUID_GLASS_STORAGE_KEY),
});
expect(
  !!synced && (synced as typeof D).material === "clear",
  "cross-window sync",
  "storage event for hyperly.liquid-glass must notify subscribers with new settings"
);
synced = null;
storageHandler?.({ key: "unrelated", newValue: "1" });
expect(
  synced === null,
  "cross-window sync",
  "unrelated storage events must not notify liquid-glass subscribers"
);
unsubSync();

// ---------------------------------------------------------------------------
// 4. Tier-2 resolve: opt-in only, medium quality, auto refraction, 1x mag.
// ---------------------------------------------------------------------------
const resolveOff = lg.resolveGlassConfig("shell");
expect(
  Object.keys(resolveOff).length === 0,
  "resolveGlassConfig",
  "trueRefraction false (default) must resolve to no Tier-2 config"
);
const tier2Settings = { ...D, trueRefraction: true };
const shellCfg = lg.resolveGlassConfig("shell", tier2Settings);
expect(
  shellCfg.quality === "medium" &&
    shellCfg.refractionMode === "auto" &&
    shellCfg.magnification === 1 &&
    shellCfg.respectPreferences === true &&
    shellCfg.cursorTracking === false &&
    shellCfg.parallax === false,
  "resolveGlassConfig",
  "Tier-2 defaults must be quality medium, refractionMode auto, magnification 1, respectPreferences true, no cursor/parallax"
);
expect(
  shellCfg.borderRadius === D.radiusShell &&
    lg.resolveGlassConfig("card", tier2Settings).borderRadius ===
      D.radiusCard &&
    lg.resolveGlassConfig("control", tier2Settings).borderRadius ===
      D.radiusControl,
  "resolveGlassConfig",
  "Tier-2 config must use per-surface shell/card/control radii"
);
expect(
  lg.resolveGlassConfig("shell", { ...tier2Settings, quality: "low" })
    .quality === "low",
  "resolveGlassConfig",
  "Tier-2 config must respect the selected quality"
);
expect(
  Object.keys(
    lg.resolveGlassConfig("shell", { ...tier2Settings, enabled: false })
  ).length === 0,
  "resolveGlassConfig",
  "disabled Liquid Glass must resolve to no Tier-2 config"
);

// ---------------------------------------------------------------------------
// 5. CSS custom-property contract on document.documentElement.
// ---------------------------------------------------------------------------
const cssVars = [
  "--lg-enabled",
  "--lg-appearance",
  "--lg-material",
  "--lg-shape",
  "--lg-blur",
  "--lg-saturation",
  "--lg-tint",
  "--lg-tint-opacity",
  "--lg-refraction",
  "--lg-bezel",
  "--lg-thickness",
  "--lg-ior",
  "--lg-dispersion",
  "--lg-dispersion-mode",
  "--lg-light-angle",
  "--lg-edge-highlight",
  "--lg-specular",
  "--lg-fresnel",
  "--lg-elevation",
  "--lg-noise-opacity",
  "--lg-noise-scale",
  "--lg-radius-shell",
  "--lg-radius-card",
  "--lg-radius-control",
  "--lg-true-refraction",
];
const writtenVars = new Map<string, string>();
globalAny.document = {
  documentElement: {
    style: {
      setProperty: (name: string, value: string) => {
        writtenVars.set(name, value);
      },
    },
  },
};
lg.applyLiquidGlassVars({
  ...D,
  enabled: false,
  appearance: "dark",
  material: "thin",
  shape: "pill",
  trueRefraction: true,
  blur: 6,
  tintOpacity: 0.05,
  radiusShell: 30,
  radiusCard: 18,
  radiusControl: 10,
});
for (const name of cssVars) {
  expect(
    writtenVars.has(name),
    "applyLiquidGlassVars",
    `missing CSS variable ${name}`
  );
}
expect(
  writtenVars.size === cssVars.length,
  "applyLiquidGlassVars",
  `expected exactly ${cssVars.length} --lg-* vars (wrote ${writtenVars.size})`
);
expect(
  writtenVars.get("--lg-enabled") === "0" &&
    writtenVars.get("--lg-true-refraction") === "1" &&
    writtenVars.get("--lg-appearance") === "dark" &&
    writtenVars.get("--lg-material") === "thin" &&
    writtenVars.get("--lg-shape") === "pill" &&
    writtenVars.get("--lg-blur") === "6" &&
    writtenVars.get("--lg-tint-opacity") === "0.05" &&
    writtenVars.get("--lg-radius-shell") === "30" &&
    writtenVars.get("--lg-radius-card") === "18" &&
    writtenVars.get("--lg-radius-control") === "10",
  "applyLiquidGlassVars",
  "CSS variable values must reflect the supplied settings"
);

// Source-level checks for storage-event sync, hook, boot wiring.
const libSource = read("src/lib/liquid-glass/index.ts");
expect(
  /addEventListener\(\s*"storage"/.test(libSource) &&
    /event\.key === LIQUID_GLASS_STORAGE_KEY/.test(libSource),
  "src/lib/liquid-glass/index.ts",
  "must sync across windows via a window storage event"
);
expect(
  /export const useLiquidGlassSettings/.test(libSource) &&
    /export const subscribe\b/.test(libSource),
  "src/lib/liquid-glass/index.ts",
  "must export the hook and subscribe"
);
const mainSource = read("src/main.tsx");
expect(
  mainSource.includes("applyLiquidGlassVars()") &&
    mainSource.includes("subscribe(applyLiquidGlassVars)"),
  "src/main.tsx",
  "boot must apply the --lg-* vars and keep them synced in every window"
);

// ---------------------------------------------------------------------------
// 6. Settings UI: required controls/testids; old GlassToggle/ambient gone.
// ---------------------------------------------------------------------------
const uiPath = "src/pages/settings/components/LiquidGlassSettings.tsx";
const ui = read(uiPath);
expect(
  ui.includes('id="liquid-glass-settings"'),
  uiPath,
  "panel must carry #liquid-glass-settings"
);

const staticTestIds = [
  "lg-settings",
  "lg-enabled",
  "lg-appearance",
  "lg-material",
  "lg-shape",
  "lg-blur",
  "lg-refraction-strength",
  "lg-dispersion",
  "lg-tint-opacity",
  "lg-quality",
  "lg-true-refraction",
  "lg-cursor-lighting",
  "lg-respect-preferences",
  "lg-advanced-toggle",
  "lg-advanced",
  "lg-saturation",
  "lg-tint-r",
  "lg-tint-g",
  "lg-tint-b",
  "lg-bezel-width",
  "lg-thickness",
  "lg-ior",
  "lg-dispersion-mode",
  "lg-light-angle",
  "lg-edge-highlight",
  "lg-specular-strength",
  "lg-fresnel-power",
  "lg-elevation",
  "lg-noise-opacity",
  "lg-noise-scale",
  "lg-radius-shell",
  "lg-radius-card",
  "lg-radius-control",
  "lg-magnification",
  "lg-refraction-mode",
  "lg-backdrop-luminance",
  "lg-backdrop-luminance-auto",
  "lg-reset",
];
for (const id of staticTestIds) {
  const wired =
    ui.includes(`data-testid="${id}"`) ||
    ui.includes(`testId="${id}"`) ||
    ui.includes(`testId: "${id}"`);
  expect(wired, uiPath, `missing data-testid="${id}"`);
}
expect(
  ui.includes("data-testid={`lg-material-${material}`}") &&
    materialKeys.every((key) => ui.includes(`"${key}"`)),
  uiPath,
  "all six material preset buttons must carry lg-material-* test ids"
);
expect(
  ui.includes("data-testid={`lg-shape-${shape}`}") &&
    ui.includes("Object.keys(SHAPES)"),
  uiPath,
  "Card/Pill shape buttons must carry lg-shape-* test ids"
);

const uiCopy = [
  "material preset",
  "appearance",
  "shape",
  "frost (blur)",
  "refraction strength",
  "dispersion",
  "tint opacity",
  "quality",
  "true refraction (optics)",
  "low-end pcs",
  "cursor lighting",
  "respect system accessibility",
  "advanced",
  "saturation",
  "tint rgb",
  "bezel width",
  "thickness",
  "index of refraction",
  "dispersion mode",
  "light angle",
  "edge highlight",
  "specular strength",
  "fresnel power",
  "elevation",
  "noise opacity",
  "noise scale",
  "shell radius",
  "card radius",
  "control radius",
  "magnification",
  "refraction mode",
  "backdrop luminance",
  "reset liquid glass",
];
const uiLower = ui.toLowerCase();
for (const text of uiCopy) {
  expect(
    uiLower.includes(text),
    uiPath,
    `missing required settings UI text/label: "${text}"`
  );
}
const uiNoSpace = uiLower.replace(/\s+/g, "");
const uiCopyNoSpace = [
  "low frost, crisp bezel lensing",
  "light frost for compact surfaces",
  "balanced frost and refraction",
  "heavier frost, calmer lensing",
  "dense frost for text-heavy panels",
  "tint adapts to the backdrop",
];
for (const hint of uiCopyNoSpace) {
  expect(
    uiNoSpace.includes(hint.replace(/\s+/g, "")),
    uiPath,
    `missing material hint: "${hint}"`
  );
}
expect(
  ui.includes("MATERIAL_PRESETS[material]") &&
    ui.includes("useLiquidGlassSettings") &&
    ui.includes("resetSettings"),
  uiPath,
  "panel must apply material presets, read live settings, and reset"
);
expect(
  !ui.includes("toggleOverlayGlass") && !ui.includes("useApp"),
  uiPath,
  "master switch must drive Liquid Glass settings only; legacy ambient-glass bridge removed by U02"
);

const settingsIndex = read("src/pages/settings/index.tsx");
expect(
  settingsIndex.includes("<LiquidGlassSettings />") &&
    !settingsIndex.includes("GlassToggle"),
  "src/pages/settings/index.tsx",
  "Settings page must render LiquidGlassSettings instead of GlassToggle"
);
const order = [
  "PersonalContext",
  "Theme",
  "LiquidGlassSettings",
  "AppIconToggle",
  "AlwaysOnTopToggle",
].map((name) => settingsIndex.indexOf(`<${name} />`));
expect(
  order.every((index) => index >= 0) &&
    order.every((index, i) => i === 0 || index > order[i - 1]),
  "src/pages/settings/index.tsx",
  "Settings sections must render in the tidy PersonalContext/Theme/LiquidGlassSettings/AppIconToggle/AlwaysOnTopToggle order"
);
expect(
  !existsSync(join(ROOT, "src/pages/settings/components/GlassToggle.tsx")),
  "GlassToggle.tsx",
  "old GlassToggle component must be removed"
);
expect(
  !read("src/pages/settings/components/index.ts").includes("GlassToggle") &&
    read("src/pages/settings/components/index.ts").includes(
      '"./LiquidGlassSettings"'
    ),
  "src/pages/settings/components/index.ts",
  "settings components index must export LiquidGlassSettings and not GlassToggle"
);

const walkSettings = (dir: string): string[] => {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walkSettings(full));
    else if (/\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
};
const staleSettings = /GlassToggle|Ambient Glass|overlay-glass|customizable\.glass\.overlay/;
for (const file of walkSettings(join(ROOT, "src/pages/settings"))) {
  const source = readFileSync(file, "utf8");
  const match = source.match(staleSettings);
  expect(
    !match,
    file.slice(ROOT.length + 1),
    `old ambient-only settings remnant remains: "${match ? match[0] : ""}"`
  );
}

// Shape control must not be duplicated on the overlay ListenFooter.
const listenFooter = read(
  "src/pages/app/components/speech/ListenFooter.tsx"
);
expect(
  !/liquid-glass|useLiquidGlassSettings|LiquidGlassSettings|SHAPES\b|lg-shape/.test(
    listenFooter
  ),
  "ListenFooter.tsx",
  "shape control must live only in dashboard Settings, never overlay ListenFooter"
);

// Legacy overlay guard was updated for the new panel, not left referencing
// the removed GlassToggle component.
const overlayGuard = read("scripts/overlay-glass-check.ts");
expect(
  !overlayGuard.includes("GlassToggle.tsx") &&
    overlayGuard.includes("LiquidGlassSettings.tsx"),
  "scripts/overlay-glass-check.ts",
  "overlay guard must reference LiquidGlassSettings instead of the removed GlassToggle"
);

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------
if (failures.length > 0) {
  console.error(`liquid-glass-check: ${failures.length} failure(s):`);
  for (const failure of failures) {
    console.error(`  - [${failure.where}] ${failure.problem}`);
  }
  process.exit(1);
}
console.log(
  "liquid-glass-check: Liquid Glass foundation contract holds (schema, migration, Tier-2 defaults, CSS vars, settings UI)"
);
