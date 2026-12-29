import { getSetting, setSetting, SETTINGS_KEYS } from "@/lib/rust/settings";
import { visionOverrideKey, type VisionOverrides } from "../provider-vision";

export function getVisionOverrides(): VisionOverrides {
  const saved = getSetting<unknown>(SETTINGS_KEYS.VISION_OVERRIDES, {});
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) {
    return {};
  }
  const overrides: VisionOverrides = {};
  for (const [key, value] of Object.entries(saved)) {
    if (typeof value === "boolean") overrides[key] = value;
  }
  return overrides;
}

export function setVisionOverride(
  providerId: string,
  model: string,
  supported: boolean
): VisionOverrides {
  const overrides = getVisionOverrides();
  const next = {
    ...overrides,
    [visionOverrideKey(providerId, model)]: supported,
  };
  void setSetting(SETTINGS_KEYS.VISION_OVERRIDES, next);
  return next;
}

/**
 * Remove every per-model vision override belonging to a provider
 * (`providerId::model` keys). Called when the provider is deleted so its
 * overrides do not linger as orphan settings.
 */
export function removeVisionOverridesForProvider(
  providerId: string
): VisionOverrides {
  const overrides = getVisionOverrides();
  if (!providerId) return overrides;
  const prefix = `${providerId}::`;
  let changed = false;
  const next: VisionOverrides = {};
  for (const [key, value] of Object.entries(overrides)) {
    if (key.startsWith(prefix)) {
      changed = true;
      continue;
    }
    next[key] = value;
  }
  if (changed) void setSetting(SETTINGS_KEYS.VISION_OVERRIDES, next);
  return next;
}
