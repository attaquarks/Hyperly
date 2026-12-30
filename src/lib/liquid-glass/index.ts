/**
 * U01 Liquid Glass foundation.
 *
 * Tier-1 is a CSS-only liquid-glass look driven by the `--lg-*` custom props
 * written by `applyLiquidGlassVars`. Tier-2 (quickLiquid SVG refraction) is
 * opt-in via `trueRefraction` (default false) and resolved through
 * `resolveGlassConfig` for hero surfaces only.
 *
 * Settings are local UI preferences (like `customizable`) stored at
 * `hyperly.liquid-glass`; every window can subscribe and stays in sync through
 * the localStorage `storage` event. Legacy `customizable.glass.overlay` and
 * `overlay_size` values are migrated once when the new key is absent.
 */
import { useCallback, useEffect, useState } from "react";
import {
  MATERIAL_PRESETS,
  type GlassQuality,
  type LiquidGlassConfig,
} from "quick-liquid/core";

export { MATERIAL_PRESETS };
export type { GlassQuality, LiquidGlassConfig };

export const LIQUID_GLASS_STORAGE_KEY = "hyperly.liquid-glass";

export type LiquidGlassAppearance = "auto" | "light" | "dark";
export type LiquidGlassMaterial =
  | "clear"
  | "thin"
  | "regular"
  | "thick"
  | "ultra"
  | "adaptive";
export type LiquidGlassShape = "card" | "pill";
export type LiquidGlassQuality = GlassQuality;
export type LiquidGlassDispersionMode = "auto" | "exact";
export type LiquidGlassRefractionMode = "auto" | "svg" | "css";
export type LiquidGlassSurface = "shell" | "card" | "control";

export interface LiquidGlassSettings {
  enabled: boolean;
  appearance: LiquidGlassAppearance;
  material: LiquidGlassMaterial;
  shape: LiquidGlassShape;
  quality: LiquidGlassQuality;
  trueRefraction: boolean;
  respectPreferences: boolean;
  cursorTracking: boolean;
  hoverLighting: boolean;
  parallax: boolean;
  inertia: boolean;

  // quickLiquid optics overrides. Defaults mirror the `regular` material
  // preset for the material-specific values, then quickLiquid DEFAULT_CONFIG.
  blur: number;
  saturation: number;
  tint: string;
  tintOpacity: number;
  refractionStrength: number;
  bezelWidth: number;
  thickness: number;
  ior: number;
  chromaticAberration: number;
  dispersionMode: LiquidGlassDispersionMode;
  lightAngle: number;
  edgeHighlight: number;
  specularStrength: number;
  fresnelPower: number;
  elevation: number;
  noiseOpacity: number;
  noiseScale: number;
  borderRadius: number;
  radiusShell: number;
  radiusCard: number;
  radiusControl: number;
  magnification: number;
  refractionMode: LiquidGlassRefractionMode;
  backdropLuminance: number | null;
  adaptiveTint: boolean;
}

export const DEFAULT_LIQUID_GLASS_SETTINGS: LiquidGlassSettings = {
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

/** The only two overlay geometries. Shape is edited ONLY in dashboard Settings. */
export const SHAPES = {
  card: { width: 760, height: 560, label: "Card" },
  pill: { width: 520, height: 760, label: "Pill" },
} as const;

export type LiquidGlassShapeSpec = (typeof SHAPES)[LiquidGlassShape];

const APPEARANCES: readonly LiquidGlassAppearance[] = ["auto", "light", "dark"];
const MATERIALS: readonly LiquidGlassMaterial[] = [
  "clear",
  "thin",
  "regular",
  "thick",
  "ultra",
  "adaptive",
];
const SHAPE_KEYS: readonly LiquidGlassShape[] = ["card", "pill"];
const QUALITIES: readonly LiquidGlassQuality[] = [
  "low",
  "medium",
  "high",
  "ultra",
  "extreme",
];
const DISPERSION_MODES: readonly LiquidGlassDispersionMode[] = [
  "auto",
  "exact",
];
const REFRACTION_MODES: readonly LiquidGlassRefractionMode[] = [
  "auto",
  "svg",
  "css",
];

type Listener = (settings: LiquidGlassSettings) => void;
const listeners = new Set<Listener>();
let storageListenerBound = false;

const getStorage = (): Storage | null => {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Access can throw in restricted contexts; fall through to globalThis.
  }
  try {
    const candidate = (globalThis as { localStorage?: Storage }).localStorage;
    if (candidate) return candidate;
  } catch {
    // ignore
  }
  return null;
};

const pickEnum = <T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T
): T =>
  typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;

const pickBoolean = (value: unknown, fallback: boolean): boolean =>
  typeof value === "boolean" ? value : fallback;

const clampNumber = (
  value: unknown,
  fallback: number,
  min: number,
  max: number
): number => {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
};

const normalizeTint = (value: unknown): string => {
  if (typeof value !== "string") return DEFAULT_LIQUID_GLASS_SETTINGS.tint;
  const channels = value.split(",").map((part) => Number(part.trim()));
  if (
    channels.length !== 3 ||
    channels.some((channel) => !Number.isFinite(channel))
  ) {
    return DEFAULT_LIQUID_GLASS_SETTINGS.tint;
  }
  return channels
    .map((channel) => Math.round(Math.min(255, Math.max(0, channel))))
    .join(", ");
};

const normalizeLuminance = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.min(1, Math.max(0, value));
};

/** Validate + merge arbitrary persisted input over defaults; never throws. */
export const normalizeLiquidGlassSettings = (
  input: unknown
): LiquidGlassSettings => {
  const raw =
    input && typeof input === "object" && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : {};
  const d = DEFAULT_LIQUID_GLASS_SETTINGS;
  return {
    enabled: pickBoolean(raw.enabled, d.enabled),
    appearance: pickEnum(raw.appearance, APPEARANCES, d.appearance),
    material: pickEnum(raw.material, MATERIALS, d.material),
    shape: pickEnum(raw.shape, SHAPE_KEYS, d.shape),
    quality: pickEnum(raw.quality, QUALITIES, d.quality),
    trueRefraction: pickBoolean(raw.trueRefraction, d.trueRefraction),
    respectPreferences: pickBoolean(
      raw.respectPreferences,
      d.respectPreferences
    ),
    cursorTracking: pickBoolean(raw.cursorTracking, d.cursorTracking),
    hoverLighting: pickBoolean(raw.hoverLighting, d.hoverLighting),
    parallax: pickBoolean(raw.parallax, d.parallax),
    inertia: pickBoolean(raw.inertia, d.inertia),

    blur: clampNumber(raw.blur, d.blur, 0, 80),
    saturation: clampNumber(raw.saturation, d.saturation, 0, 4),
    tint: normalizeTint(raw.tint),
    tintOpacity: clampNumber(raw.tintOpacity, d.tintOpacity, 0, 1),
    refractionStrength: clampNumber(
      raw.refractionStrength,
      d.refractionStrength,
      0,
      150
    ),
    bezelWidth: clampNumber(raw.bezelWidth, d.bezelWidth, 0.5, 256),
    thickness: clampNumber(raw.thickness, d.thickness, 0.1, 256),
    ior: clampNumber(raw.ior, d.ior, 1, 3),
    chromaticAberration: clampNumber(
      raw.chromaticAberration,
      d.chromaticAberration,
      0,
      1
    ),
    dispersionMode: pickEnum(
      raw.dispersionMode,
      DISPERSION_MODES,
      d.dispersionMode
    ),
    lightAngle: clampNumber(raw.lightAngle, d.lightAngle, -360, 360),
    edgeHighlight: clampNumber(raw.edgeHighlight, d.edgeHighlight, 0, 1),
    specularStrength: clampNumber(
      raw.specularStrength,
      d.specularStrength,
      0,
      1
    ),
    fresnelPower: clampNumber(raw.fresnelPower, d.fresnelPower, 1, 6),
    elevation: clampNumber(raw.elevation, d.elevation, 0, 5),
    noiseOpacity: clampNumber(raw.noiseOpacity, d.noiseOpacity, 0, 1),
    noiseScale: clampNumber(raw.noiseScale, d.noiseScale, 0.1, 10),
    borderRadius: clampNumber(raw.borderRadius, d.borderRadius, 0, 10000),
    radiusShell: clampNumber(raw.radiusShell, d.radiusShell, 0, 10000),
    radiusCard: clampNumber(raw.radiusCard, d.radiusCard, 0, 10000),
    radiusControl: clampNumber(raw.radiusControl, d.radiusControl, 0, 10000),
    magnification: clampNumber(raw.magnification, d.magnification, 1, 3),
    refractionMode: pickEnum(
      raw.refractionMode,
      REFRACTION_MODES,
      d.refractionMode
    ),
    backdropLuminance: normalizeLuminance(raw.backdropLuminance),
    adaptiveTint: pickBoolean(raw.adaptiveTint, d.adaptiveTint),
  };
};

const migrateLegacySettings = (
  store: Storage
): { settings: LiquidGlassSettings; migrated: boolean } => {
  const patch: Partial<LiquidGlassSettings> = {};
  let migrated = false;
  try {
    const customRaw = store.getItem("customizable");
    if (customRaw) {
      const custom = JSON.parse(customRaw) as {
        glass?: { overlay?: unknown };
      };
      if (typeof custom?.glass?.overlay === "boolean") {
        patch.enabled = custom.glass.overlay !== false;
        migrated = true;
      }
    }
  } catch {
    // ignore malformed legacy data
  }
  try {
    const oldSize = store.getItem("overlay_size");
    if (oldSize === "wide") {
      patch.shape = "card";
      migrated = true;
    } else if (oldSize === "tall") {
      patch.shape = "pill";
      migrated = true;
    }
  } catch {
    // ignore storage failures
  }
  return {
    settings: normalizeLiquidGlassSettings({
      ...DEFAULT_LIQUID_GLASS_SETTINGS,
      ...patch,
    }),
    migrated,
  };
};

export const getLiquidGlassSettings = (): LiquidGlassSettings => {
  const store = getStorage();
  if (!store) return { ...DEFAULT_LIQUID_GLASS_SETTINGS };
  try {
    const raw = store.getItem(LIQUID_GLASS_STORAGE_KEY);
    if (raw !== null) {
      try {
        return normalizeLiquidGlassSettings(JSON.parse(raw));
      } catch {
        return { ...DEFAULT_LIQUID_GLASS_SETTINGS };
      }
    }
    const legacy = migrateLegacySettings(store);
    if (legacy.migrated) {
      try {
        store.setItem(LIQUID_GLASS_STORAGE_KEY, JSON.stringify(legacy.settings));
      } catch {
        // Best effort; the returned settings still apply for this read.
      }
    }
    return legacy.settings;
  } catch {
    return { ...DEFAULT_LIQUID_GLASS_SETTINGS };
  }
};

const notify = (settings: LiquidGlassSettings): void => {
  listeners.forEach((listener) => {
    try {
      listener(settings);
    } catch {
      // A broken consumer must not block settings persistence or other windows.
    }
  });
};

const ensureStorageListener = (): void => {
  if (storageListenerBound || typeof window === "undefined") return;
  if (typeof window.addEventListener !== "function") return;
  window.addEventListener("storage", (event: StorageEvent) => {
    if (event.key === LIQUID_GLASS_STORAGE_KEY) {
      notify(getLiquidGlassSettings());
    }
  });
  storageListenerBound = true;
};

/** Subscribe to settings changes in this window and across windows. */
export const subscribeLiquidGlassSettings = (listener: Listener): (() => void) => {
  listeners.add(listener);
  ensureStorageListener();
  return () => listeners.delete(listener);
};

/** Alias kept for callers that just need the public subscription hook. */
export const subscribe = subscribeLiquidGlassSettings;

const PRESET_OWNED_KEYS = [
  "blur",
  "saturation",
  "tintOpacity",
  "refractionStrength",
  "bezelWidth",
  "thickness",
] as const;

const applyMaterialPreset = (
  material: LiquidGlassMaterial,
  patch: Partial<LiquidGlassSettings>
): Partial<LiquidGlassSettings> => {
  const preset = MATERIAL_PRESETS[material];
  if (!preset) return patch;
  const next = { ...patch };
  for (const key of PRESET_OWNED_KEYS) {
    const value = preset[key];
    if (!(key in next) && typeof value === "number") next[key] = value;
  }
  if (!("adaptiveTint" in next)) {
    next.adaptiveTint = preset.adaptiveTint === true;
  }
  return next;
};

/** Resolve `appearance: "auto"` against the app theme, not only the OS. */
const resolveTier2Appearance = (
  appearance: LiquidGlassAppearance
): LiquidGlassConfig["appearance"] => {
  if (appearance !== "auto") return appearance;
  try {
    const stored = getStorage()?.getItem("theme");
    if (stored === "light" || stored === "dark") return stored;
    const root =
      typeof document !== "undefined" ? document.documentElement : null;
    if (root?.classList.contains("dark")) return "dark";
    if (root?.classList.contains("light")) return "light";
    if (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function"
    ) {
      return window.matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light";
    }
  } catch {
    // Fall through to quickLiquid's own prefers-color-scheme handling.
  }
  return "auto";
};

/**
 * Apply a partial (or full) settings patch. Values are validated/clamped,
 * persisted to `hyperly.liquid-glass`, and broadcast to subscribers.
 */
export const setLiquidGlassSettings = (
  patch: Partial<LiquidGlassSettings>
): LiquidGlassSettings => {
  const current = getLiquidGlassSettings();
  const presetPatch =
    patch.material && MATERIALS.includes(patch.material)
      ? applyMaterialPreset(patch.material, patch)
      : patch;
  const next = normalizeLiquidGlassSettings({ ...current, ...presetPatch });
  const store = getStorage();
  if (store) {
    try {
      store.setItem(LIQUID_GLASS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Persistence can fail in private/restricted storage; subscribers still update.
    }
  }
  notify(next);
  return next;
};

export const resetLiquidGlassSettings = (): LiquidGlassSettings =>
  setLiquidGlassSettings({ ...DEFAULT_LIQUID_GLASS_SETTINGS });

/** React binding. Updates apply to CSS vars on mount/change and stay live. */
export const useLiquidGlassSettings = () => {
  const [settings, setSettingsState] = useState<LiquidGlassSettings>(() =>
    getLiquidGlassSettings()
  );

  useEffect(() => {
    const unsubscribe = subscribeLiquidGlassSettings(setSettingsState);
    const current = getLiquidGlassSettings();
    setSettingsState(current);
    applyLiquidGlassVars(current);
    return unsubscribe;
  }, []);

  useEffect(() => {
    applyLiquidGlassVars(settings);
  }, [settings]);

  const updateSettings = useCallback(
    (patch: Partial<LiquidGlassSettings>): LiquidGlassSettings =>
      setLiquidGlassSettings(patch),
    []
  );

  const setSettings = useCallback(
    (next: LiquidGlassSettings): LiquidGlassSettings =>
      setLiquidGlassSettings(next),
    []
  );

  const resetSettings = useCallback(
    (): LiquidGlassSettings => resetLiquidGlassSettings(),
    []
  );

  return { settings, updateSettings, setSettings, resetSettings };
};

/**
 * Tier-2 quickLiquid config resolver.
 *
 * Returns an empty config unless Liquid Glass is enabled AND `trueRefraction`
 * is explicitly on (default false). The returned partial uses the selected
 * quality, the `auto` CSS/SVG probe mode, `magnification` 1 by default, the
 * respect-preferences flag, and the radius for the requested surface.
 */
export const resolveGlassConfig = (
  surface: LiquidGlassSurface = "shell",
  settings: LiquidGlassSettings = getLiquidGlassSettings()
): Partial<LiquidGlassConfig> => {
  if (!settings.enabled || !settings.trueRefraction) return {};
  const radius =
    surface === "card"
      ? settings.radiusCard
      : surface === "control"
        ? settings.radiusControl
        : settings.radiusShell;
  const config: Partial<LiquidGlassConfig> = {
    appearance: resolveTier2Appearance(settings.appearance),
    material: settings.material,
    quality: settings.quality,
    respectPreferences: settings.respectPreferences,
    cursorTracking: settings.cursorTracking,
    hoverLighting: settings.hoverLighting,
    parallax: settings.parallax,
    inertia: settings.inertia,
    tint: settings.tint,
    ior: settings.ior,
    chromaticAberration: settings.chromaticAberration,
    dispersionMode: settings.dispersionMode,
    lightAngle: settings.lightAngle,
    edgeHighlight: settings.edgeHighlight,
    specularStrength: settings.specularStrength,
    fresnelPower: settings.fresnelPower,
    elevation: settings.elevation,
    noiseOpacity: settings.noiseOpacity,
    noiseScale: settings.noiseScale,
    borderRadius: radius,
    magnification: settings.magnification,
    refractionMode: settings.refractionMode,
    ...(settings.backdropLuminance !== null
      ? { backdropLuminance: settings.backdropLuminance }
      : {}),
  };

  // Preset-owned values are only overrides when they differ from the chosen
  // material preset; otherwise let quickLiquid apply the preset itself.
  const preset = MATERIAL_PRESETS[settings.material] ?? {};
  for (const key of PRESET_OWNED_KEYS) {
    if (preset[key] !== settings[key]) {
      (config as Record<string, unknown>)[key] = settings[key];
    }
  }
  if ((preset.adaptiveTint === true) !== settings.adaptiveTint) {
    config.adaptiveTint = settings.adaptiveTint;
  }
  return config;
};

/** Write the Tier-1 CSS custom-property contract on `<html>`. */
export const applyLiquidGlassVars = (
  settings: LiquidGlassSettings = getLiquidGlassSettings()
): void => {
  if (typeof document === "undefined" || !document.documentElement?.style) {
    return;
  }
  const style = document.documentElement.style;
  const vars: Array<[string, string | number]> = [
    ["--lg-enabled", settings.enabled ? "1" : "0"],
    ["--lg-appearance", settings.appearance],
    ["--lg-material", settings.material],
    ["--lg-shape", settings.shape],
    ["--lg-blur", settings.blur],
    ["--lg-saturation", settings.saturation],
    ["--lg-tint", settings.tint],
    ["--lg-tint-opacity", settings.tintOpacity],
    ["--lg-refraction", settings.refractionStrength],
    ["--lg-bezel", settings.bezelWidth],
    ["--lg-thickness", settings.thickness],
    ["--lg-ior", settings.ior],
    ["--lg-dispersion", settings.chromaticAberration],
    ["--lg-dispersion-mode", settings.dispersionMode],
    ["--lg-light-angle", settings.lightAngle],
    ["--lg-edge-highlight", settings.edgeHighlight],
    ["--lg-specular", settings.specularStrength],
    ["--lg-fresnel", settings.fresnelPower],
    ["--lg-elevation", settings.elevation],
    ["--lg-noise-opacity", settings.noiseOpacity],
    ["--lg-noise-scale", settings.noiseScale],
    ["--lg-radius-shell", settings.radiusShell],
    ["--lg-radius-card", settings.radiusCard],
    ["--lg-radius-control", settings.radiusControl],
    ["--lg-true-refraction", settings.trueRefraction ? "1" : "0"],
  ];
  for (const [name, value] of vars) {
    style.setProperty(name, String(value));
  }
};
