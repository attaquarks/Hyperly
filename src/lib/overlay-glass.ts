import { useCallback, useEffect, useState } from "react";

export const OVERLAY_GLASS_STORAGE_KEY = "hyperly.overlay-glass";

const LEGACY_STORAGE_KEY = "hyperly.liquid-glass";

export type OverlayGlassShape = "card" | "pill";

export interface OverlayGlassSettings {
  /** Strength of the glass tint: 0 = no tint (clear), 1 = maximum tint. */
  opacity: number;
  /** Native OS backdrop blur (fixed platform strength). */
  blur: boolean;
  shape: OverlayGlassShape;
}

/** Tint alpha at opacity 1. Kept below 1 so the glass stays see-through. */
export const OVERLAY_TINT_MAX_ALPHA = 0.68;

export const DEFAULT_OVERLAY_GLASS_SETTINGS: OverlayGlassSettings = {
  opacity: 0.5,
  blur: true,
  shape: "card",
};

export const SHAPES = {
  card: { width: 760, height: 560, label: "Card", radius: 28 },
  pill: { width: 520, height: 760, label: "Pill", radius: 36 },
} as const;

export type OverlayGlassShapeSpec = (typeof SHAPES)[OverlayGlassShape];

const SHAPE_KEYS: readonly OverlayGlassShape[] = ["card", "pill"];

type Listener = (settings: OverlayGlassSettings) => void;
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

const clamp = (
  value: unknown,
  fallback: number,
  min: number,
  max: number
): number => {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
};

export const normalizeOverlayGlassSettings = (
  input: unknown
): OverlayGlassSettings => {
  const raw =
    input && typeof input === "object" && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : {};
  const d = DEFAULT_OVERLAY_GLASS_SETTINGS;
  // Legacy stored blur was a 0..1 intensity; keep it as a boolean toggle.
  const blur =
    typeof raw.blur === "boolean"
      ? raw.blur
      : typeof raw.blur === "number" && Number.isFinite(raw.blur)
        ? raw.blur > 0
        : d.blur;
  return {
    opacity: clamp(raw.opacity, d.opacity, 0, 1),
    blur,
    shape:
      typeof raw.shape === "string" &&
      (SHAPE_KEYS as readonly string[]).includes(raw.shape)
        ? (raw.shape as OverlayGlassShape)
        : d.shape,
  };
};

const migrateLegacyShape = (store: Storage): OverlayGlassShape | null => {
  try {
    const raw = store.getItem(LEGACY_STORAGE_KEY);
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as { shape?: unknown };
    return typeof parsed?.shape === "string" &&
      (SHAPE_KEYS as readonly string[]).includes(parsed.shape)
      ? (parsed.shape as OverlayGlassShape)
      : null;
  } catch {
    return null;
  }
};

export const getOverlayGlassSettings = (): OverlayGlassSettings => {
  const store = getStorage();
  if (!store) return { ...DEFAULT_OVERLAY_GLASS_SETTINGS };
  try {
    const raw = store.getItem(OVERLAY_GLASS_STORAGE_KEY);
    if (raw !== null) {
      try {
        return normalizeOverlayGlassSettings(JSON.parse(raw));
      } catch {
        return { ...DEFAULT_OVERLAY_GLASS_SETTINGS };
      }
    }
    const shape = migrateLegacyShape(store);
    if (shape !== null) {
      const settings = normalizeOverlayGlassSettings({
        ...DEFAULT_OVERLAY_GLASS_SETTINGS,
        shape,
      });
      try {
        store.setItem(OVERLAY_GLASS_STORAGE_KEY, JSON.stringify(settings));
      } catch {
        // Best effort; the returned settings still apply for this read.
      }
      return settings;
    }
    return { ...DEFAULT_OVERLAY_GLASS_SETTINGS };
  } catch {
    return { ...DEFAULT_OVERLAY_GLASS_SETTINGS };
  }
};

const notify = (settings: OverlayGlassSettings): void => {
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
    if (event.key === OVERLAY_GLASS_STORAGE_KEY) {
      notify(getOverlayGlassSettings());
    }
  });
  storageListenerBound = true;
};

export const subscribeOverlayGlassSettings = (
  listener: Listener
): (() => void) => {
  listeners.add(listener);
  ensureStorageListener();
  return () => listeners.delete(listener);
};

export const setOverlayGlassSettings = (
  patch: Partial<OverlayGlassSettings>
): OverlayGlassSettings => {
  const next = normalizeOverlayGlassSettings({
    ...getOverlayGlassSettings(),
    ...patch,
  });
  const store = getStorage();
  if (store) {
    try {
      store.setItem(OVERLAY_GLASS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Persistence can fail in private/restricted storage; subscribers still update.
    }
  }
  notify(next);
  return next;
};

export const resetOverlayGlassSettings = (): OverlayGlassSettings =>
  setOverlayGlassSettings({ ...DEFAULT_OVERLAY_GLASS_SETTINGS });

export const useOverlayGlassSettings = () => {
  const [settings, setSettingsState] = useState<OverlayGlassSettings>(() =>
    getOverlayGlassSettings()
  );

  useEffect(() => {
    const unsubscribe = subscribeOverlayGlassSettings(setSettingsState);
    setSettingsState(getOverlayGlassSettings());
    return unsubscribe;
  }, []);

  const updateSettings = useCallback(
    (patch: Partial<OverlayGlassSettings>): OverlayGlassSettings =>
      setOverlayGlassSettings(patch),
    []
  );

  const setSettings = useCallback(
    (next: OverlayGlassSettings): OverlayGlassSettings =>
      setOverlayGlassSettings(next),
    []
  );

  const resetSettings = useCallback(
    (): OverlayGlassSettings => resetOverlayGlassSettings(),
    []
  );

  return { settings, updateSettings, setSettings, resetSettings };
};

export const tintAlphaForOpacity = (opacity: number): number =>
  Math.round(
    clamp(opacity, DEFAULT_OVERLAY_GLASS_SETTINGS.opacity, 0, 1) *
      OVERLAY_TINT_MAX_ALPHA *
      1000
  ) / 1000;
