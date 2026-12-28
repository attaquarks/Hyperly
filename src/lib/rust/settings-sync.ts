/**
 * Cross-window sync for Rust-owned settings.
 *
 * Rust emits `settings-changed { key }` from every `settings_set` /
 * `settings_reset` / `state_import_legacy` call to every window. Each window
 * refetches the snapshot and dispatches `rust-settings-changed` so UI hooks
 * can refresh their state without the old storage-event hack.
 * `conversation-open` replaces the `hyperly-conversation-selected` localStorage
 * storage event between dashboard and overlay.
 */
import { listen } from "@tauri-apps/api/event";
import {
  getSetting,
  refreshSettings,
  SETTINGS_KEYS,
} from "@/lib/rust/settings";
import {
  knownProviderIdsFromList,
  setKnownProviderIds,
} from "@/lib/rust/provider-ids";
import { safeLocalStorage } from "@/lib/storage/helper";

const RUST_SETTINGS_CHANGED = "rust-settings-changed";

export type SettingsChangedListener = (key: string) => void;

const listeners = new Set<SettingsChangedListener>();
let subscribePromise: Promise<() => void> | null = null;

/** Subscribe to any Rust settings change in this window. */
export const subscribeSettingsChanged = (
  listener: SettingsChangedListener
): (() => void) => {
  listeners.add(listener);
  void ensureSettingsListener();
  return () => listeners.delete(listener);
};

const emitChanged = (key: string): void => {
  for (const listener of listeners) {
    try {
      listener(key);
    } catch {
      // One broken subscriber must not break the event bus.
    }
  }
};

/** Refresh the Rust provider-id cache before subscribers read the snapshot. */
export const refreshKnownProviderIds = async (): Promise<void> => {
  const { providerList } = await import("./settings.ts");
  try {
    setKnownProviderIds(knownProviderIdsFromList(await providerList()));
  } catch (error) {
    console.error("Failed to read Rust provider ids:", error);
  }
};

const ensureSettingsListener = (): Promise<() => void> => {
  if (subscribePromise) return subscribePromise;
  subscribePromise = listen<{ key?: string }>(
    "settings-changed",
    async (event) => {
      const key = event.payload?.key ?? "*";
      await refreshSettings();
      await refreshKnownProviderIds();
      // Keep the transition-only localStorage consent copy in step with Rust.
      if (key === "*" || key === SETTINGS_KEYS.MIC_CONSENT) {
        const granted = getSetting<boolean>(SETTINGS_KEYS.MIC_CONSENT, false);
        if (granted) safeLocalStorage.setItem("mic_consent", "granted");
        else safeLocalStorage.removeItem("mic_consent");
      }
      emitChanged(key);
      window.dispatchEvent(
        new CustomEvent(RUST_SETTINGS_CHANGED, { detail: { key } })
      );
    }
  );
  return subscribePromise;
};

/** localStorage storage-event bridge for cosmetic prefs left local by F06. */
export const watchCosmeticStorageEvents = (
  onCustomizableChange: () => void,
  onSupportsImagesChange: (value: boolean) => void
): (() => void) => {
  // Exposed so guards can verify the cosmetic storage-event seam without
  // reintroducing a storage listener for migrated Rust keys.
  const handleStorageChange = (event: StorageEvent) => {
    if (event.key === "customizable") onCustomizableChange();
    if (event.key === "supports_images" && event.newValue !== null) {
      onSupportsImagesChange(event.newValue === "true");
    }
  };
  window.addEventListener("storage", handleStorageChange);
  return () => window.removeEventListener("storage", handleStorageChange);
};
