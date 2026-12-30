// U02b Liquid Glass Tier-2 resolver guard.
//
// WHY THIS EXISTS
// ---------------
// quickLiquid resolves config as defaults -> material preset -> explicit
// overrides. If resolveGlassConfig forwards every numeric setting, the selected
// material preset is silently overwritten (U05 audit gap 2). And quickLiquid's
// own appearance:"auto" follows the OS prefers-color-scheme, while the overlay
// Tier-1 scene follows the app theme (html.dark); Tier-2 must pass the resolved
// app appearance instead (U05 audit gap 3). Both bugs compile and ship quietly,
// so lock them here.
//
// Run with:  node --experimental-strip-types scripts/liquid-glass-tier2-check.ts

import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

type Failure = { where: string; problem: string };
const failures: Failure[] = [];
const expect = (cond: boolean, where: string, what: string): void => {
  if (!cond) failures.push({ where, problem: what });
};

const lg = await import(
  pathToFileURL(join(ROOT, "src/lib/liquid-glass/index.ts")).href
);
const D = lg.DEFAULT_LIQUID_GLASS_SETTINGS;
const TIER2 = { ...D, trueRefraction: true };
const PRESET_OWNED = [
  "blur",
  "saturation",
  "tintOpacity",
  "refractionStrength",
  "bezelWidth",
  "thickness",
  "adaptiveTint",
] as const;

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
const globalAny = globalThis as Record<string, unknown>;
globalAny.localStorage = storage;
delete globalAny.window;
delete globalAny.document;

// 1. Preset-owned defaults are not forwarded as overrides.
const regular = lg.resolveGlassConfig("card", TIER2);
expect(
  regular.material === "regular" &&
    PRESET_OWNED.every((key) => !(key in regular)),
  "resolveGlassConfig preset defaults",
  "default regular settings must let quickLiquid apply the regular material preset"
);

// A genuine user override is still forwarded, without dragging the other
// preset-owned defaults along.
const overridden = lg.resolveGlassConfig("card", { ...TIER2, blur: 21 });
expect(
  overridden.blur === 21 &&
    !("saturation" in overridden) &&
    !("thickness" in overridden),
  "resolveGlassConfig override",
  "a changed blur must be forwarded while matching preset fields stay implicit"
);

// 2. Direct setLiquidGlassSettings({ material }) syncs the preset-owned
// settings and the resolver keeps the material preset authoritative.
lg.setLiquidGlassSettings({ material: "thick" });
const thickSettings = lg.getLiquidGlassSettings();
expect(
  thickSettings.material === "thick" &&
    thickSettings.blur === 22 &&
    thickSettings.saturation === 1.8 &&
    thickSettings.tintOpacity === 0.13 &&
    thickSettings.refractionStrength === 12 &&
    thickSettings.bezelWidth === 28 &&
    thickSettings.thickness === 18 &&
    thickSettings.adaptiveTint === false,
  "setLiquidGlassSettings material sync",
  "setting material directly must populate the thick preset values"
);
const thickCfg = lg.resolveGlassConfig("card", {
  ...thickSettings,
  trueRefraction: true,
});
expect(
  thickCfg.material === "thick" &&
    PRESET_OWNED.every((key) => !(key in thickCfg)),
  "resolveGlassConfig thick preset",
  "synced material values must not be forwarded over the thick preset"
);

lg.setLiquidGlassSettings({ blur: 30 });
const thickOverride = lg.resolveGlassConfig("card", {
  ...lg.getLiquidGlassSettings(),
  trueRefraction: true,
});
expect(
  thickOverride.blur === 30 && !("saturation" in thickOverride),
  "resolveGlassConfig material override",
  "a slider override after choosing a material must still reach quickLiquid"
);

lg.setLiquidGlassSettings({ material: "adaptive" });
const adaptive = lg.getLiquidGlassSettings();
const adaptiveCfg = lg.resolveGlassConfig("card", {
  ...adaptive,
  trueRefraction: true,
});
expect(
  adaptive.adaptiveTint === true &&
    adaptiveCfg.material === "adaptive" &&
    !("adaptiveTint" in adaptiveCfg) &&
    !("blur" in adaptiveCfg),
  "resolveGlassConfig adaptive preset",
  "adaptive material must enable adaptiveTint and let the preset own the rest"
);

// 3. appearance:"auto" resolves from the app theme, not OS-only auto.
storage.setItem("theme", "dark");
const autoDark = lg.resolveGlassConfig("card", {
  ...TIER2,
  appearance: "auto",
});
storage.setItem("theme", "light");
const autoLight = lg.resolveGlassConfig("card", {
  ...TIER2,
  appearance: "auto",
});
expect(
  autoDark.appearance === "dark" && autoLight.appearance === "light",
  "resolveGlassConfig auto appearance",
  "appearance auto must follow the stored app theme (dark/light) for Tier-2"
);

storage.removeItem("theme");
globalAny.document = {
  documentElement: {
    classList: { contains: (name: string) => name === "dark" },
  },
};
const htmlDark = lg.resolveGlassConfig("card", {
  ...TIER2,
  appearance: "auto",
});
expect(
  htmlDark.appearance === "dark",
  "resolveGlassConfig html.dark appearance",
  "appearance auto must fall back to the app html.dark class"
);

const explicitLight = lg.resolveGlassConfig("card", {
  ...TIER2,
  appearance: "light",
});
expect(
  explicitLight.appearance === "light",
  "resolveGlassConfig explicit appearance",
  "an explicit light/dark appearance setting must win over the app theme"
);

delete globalAny.document;

if (failures.length > 0) {
  console.error(`liquid-glass-tier2-check: ${failures.length} failure(s):`);
  for (const failure of failures) {
    console.error(`  - [${failure.where}] ${failure.problem}`);
  }
  process.exit(1);
}
console.log(
  "liquid-glass-tier2-check: material presets stay authoritative and Tier-2 appearance follows the app theme"
);
