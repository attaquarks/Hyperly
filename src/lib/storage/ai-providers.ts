import { STORAGE_KEYS } from "@/config";
import { TYPE_PROVIDER } from "@/types";
import { visionOverrideKey, type VisionOverrides } from "../provider-vision";

export function getCustomAiProviders(): TYPE_PROVIDER[] {
  try {
    if (typeof window === "undefined") return [];
    const saved = localStorage.getItem(STORAGE_KEYS.CUSTOM_AI_PROVIDERS);
    if (!saved) return [];
    const parsed = JSON.parse(saved);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (p: any) => p.id && p.isCustom && typeof p.curl === "string"
    );
  } catch (error) {
    console.error("Error retrieving custom AI providers:", error);
    return [];
  }
}

export function setCustomAiProviders(providers: TYPE_PROVIDER[]): void {
  try {
    if (typeof window === "undefined") return;
    localStorage.setItem(
      STORAGE_KEYS.CUSTOM_AI_PROVIDERS,
      JSON.stringify(providers)
    );
  } catch (error) {
    console.error("Error setting custom AI providers:", error);
  }
}

export function addCustomAiProvider(
  newProvider: Omit<TYPE_PROVIDER, "id" | "isCustom">
): TYPE_PROVIDER | null {
  try {
    const providers = getCustomAiProviders();
    const id = `custom-${Date.now()}-${Math.random()
      .toString(36)
      .substr(2, 9)}`;
    const provider: TYPE_PROVIDER = {
      ...newProvider,
      id,
      isCustom: true,
    };
    providers.push(provider);
    setCustomAiProviders(providers);
    return provider;
  } catch (error) {
    console.error("Error adding custom AI provider:", error);
    return null;
  }
}

export function updateCustomAiProvider(
  id: string,
  updates: Partial<TYPE_PROVIDER>
): boolean {
  try {
    const providers = getCustomAiProviders();
    const index = providers.findIndex((p) => p.id === id && p.isCustom);
    if (index === -1) return false;
    providers[index] = { ...providers[index], ...updates };
    setCustomAiProviders(providers);
    return true;
  } catch (error) {
    console.error("Error updating custom AI provider:", error);
    return false;
  }
}

export function getVisionOverrides(): VisionOverrides {
  try {
    if (typeof window === "undefined") return {};
    const saved = localStorage.getItem(
      STORAGE_KEYS.AI_PROVIDER_VISION_OVERRIDES
    );
    if (!saved) return {};
    const parsed = JSON.parse(saved);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const overrides: VisionOverrides = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "boolean") overrides[key] = value;
    }
    return overrides;
  } catch (error) {
    console.error("Error retrieving vision overrides:", error);
    return {};
  }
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
  try {
    if (typeof window !== "undefined") {
      localStorage.setItem(
        STORAGE_KEYS.AI_PROVIDER_VISION_OVERRIDES,
        JSON.stringify(next)
      );
    }
  } catch (error) {
    console.error("Error saving vision override:", error);
  }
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
  if (changed) {
    try {
      if (typeof window !== "undefined") {
        localStorage.setItem(
          STORAGE_KEYS.AI_PROVIDER_VISION_OVERRIDES,
          JSON.stringify(next)
        );
      }
    } catch (error) {
      console.error("Error removing vision overrides:", error);
    }
  }
  return next;
}

export function removeCustomAiProvider(id: string): boolean {
  try {
    const providers = getCustomAiProviders();
    const filtered = providers.filter((p) => p.id !== id);
    if (filtered.length === providers.length) return false; // No removal happened
    setCustomAiProviders(filtered);
    return true;
  } catch (error) {
    console.error("Error removing custom AI provider:", error);
    return false;
  }
}
