/**
 * Typed Tauri-command wrappers for the Rust settings store (F06/F07).
 *
 * All migrated non-secret settings live in `app_settings` on the Rust side;
 * cosmetic preferences (theme, transparency, overlay size, cursor) stay in
 * localStorage. `settings_set` returns the full snapshot and emits
 * `settings-changed { key }` to every window.
 */
import { invoke } from "@tauri-apps/api/core";

export const SETTINGS_KEYS = {
  SYSTEM_PROMPT: "system_prompt",
  SELECTED_SYSTEM_PROMPT_ID: "selected_system_prompt_id",
  PERSONAL_CONTEXT: "personal_context",
  INTERVIEW_CONTEXT_ENABLED: "interview_context_enabled",
  RESPONSE_SETTINGS: "response_settings",
  SCREENSHOT_CONFIG: "screenshot_config",
  SELECTED_AUDIO_DEVICES: "selected_audio_devices",
  VAD_CONFIG: "vad_config",
  LISTEN_MODE: "system_audio_listen_mode",
  CAPTURE_BEHAVIOR: "system_audio_capture_behavior",
  QUICK_ACTIONS: "system_audio_quick_actions",
  MIC_WITH_SYSTEM: "listen_mic_with_system",
  SHORTCUTS: "shortcuts",
  VISION_OVERRIDES: "ai_provider_vision_overrides",
  AI_PROVIDER_VARIABLES: "ai_provider_variables",
  STT_PROVIDER_VARIABLES: "stt_provider_variables",
  SELECTED_AI_PROVIDER: "curl_selected_ai_provider",
  SELECTED_STT_PROVIDER: "curl_selected_stt_provider",
  MIC_CONSENT: "mic_consent",
  AEC_ENABLED: "aec_enabled",
} as const;

export type SettingsKey = (typeof SETTINGS_KEYS)[keyof typeof SETTINGS_KEYS];

export interface SettingsSnapshot {
  values: Record<string, unknown>;
}

export interface LegacyImportReport {
  version: number;
  alreadyImported: boolean;
  imported: string[];
  skipped: string[];
}

export const settingsGetAll = (): Promise<SettingsSnapshot> =>
  invoke<SettingsSnapshot>("settings_get_all");

export const settingsSet = (
  key: SettingsKey,
  value: unknown
): Promise<SettingsSnapshot> =>
  invoke<SettingsSnapshot>("settings_set", { key, value });

export const settingsReset = (key: SettingsKey): Promise<SettingsSnapshot> =>
  invoke<SettingsSnapshot>("settings_reset", { key });

export const stateImportLegacy = (
  entries: Record<string, string>
): Promise<LegacyImportReport> =>
  invoke<LegacyImportReport>("state_import_legacy", { payload: { entries } });

export const syncMicConsent = (): Promise<boolean> =>
  invoke<boolean>("sync_mic_consent");

export const openConversationInOverlay = (
  conversationId: string
): Promise<void> =>
  invoke<void>("open_conversation_in_overlay", { conversationId });

export interface ProviderSummaryLike {
  id: string;
  kind: string;
  name: string;
}

/** Non-secret provider ids from the Rust provider store (AI01). */
export const providerList = (): Promise<ProviderSummaryLike[]> =>
  invoke<ProviderSummaryLike[]>("provider_list");

/** Local cache of the last Rust snapshot (defaults filled in). */
let snapshot: SettingsSnapshot = { values: {} };

/**
 * Sync callers read-modify-write the cache (e.g. provider-variables), so a
 * write updates the cache immediately and invokes are serialized. A queued
 * write's returned snapshot must not clobber a newer optimistic value.
 */
let writeQueue: Promise<void> = Promise.resolve();
const pendingWrites = new Map<string, number>();

export const getSettingsSnapshot = (): SettingsSnapshot => snapshot;

export const getSetting = <T>(key: SettingsKey, fallback: T): T => {
  const value = snapshot.values[key];
  return (value === undefined ? fallback : value) as T;
};

/** Merge a Rust snapshot, keeping values that still have queued optimistic writes. */
const applySnapshot = (incoming: SettingsSnapshot): void => {
  const values = { ...incoming.values };
  for (const [key, count] of pendingWrites) {
    if (count > 0) values[key] = snapshot.values[key];
  }
  snapshot = { values };
};

/** Refresh the cache; no-op on failure so the UI keeps its last known values. */
export const refreshSettings = async (): Promise<SettingsSnapshot> => {
  try {
    applySnapshot(await settingsGetAll());
  } catch (error) {
    console.error("Failed to read Rust settings:", error);
  }
  return snapshot;
};

/** Optimistically write one setting, serialized through the write queue. */
export const setSetting = (
  key: SettingsKey,
  value: unknown
): Promise<void> => {
  const hadPrevious = key in snapshot.values;
  const previous = snapshot.values[key];
  pendingWrites.set(key, (pendingWrites.get(key) ?? 0) + 1);
  snapshot = { values: { ...snapshot.values, [key]: value } };

  const run = writeQueue.then(async () => {
    try {
      const incoming = await settingsSet(key, value);
      const remaining = (pendingWrites.get(key) ?? 1) - 1;
      if (remaining > 0) pendingWrites.set(key, remaining);
      else pendingWrites.delete(key);
      applySnapshot(incoming);
    } catch (error) {
      const remaining = (pendingWrites.get(key) ?? 1) - 1;
      if (remaining > 0) {
        pendingWrites.set(key, remaining);
      } else {
        pendingWrites.delete(key);
        const values = { ...snapshot.values };
        if (hadPrevious) values[key] = previous;
        else delete values[key];
        snapshot = { values };
      }
      console.error(`Failed to persist setting '${key}':`, error);
    }
  });
  writeQueue = run;
  return run;
};

/**
 * Boot legacy import: send every migrated localStorage key verbatim to Rust,
 * then delete those keys only after the import succeeds. Rust's importer is
 * idempotent and validates each entry, so corrupted values are skipped rather
 * than losing the rest of the state.
 */
export const bootstrapSettings = async (): Promise<void> => {
  await refreshSettings();
  const { refreshKnownProviderIds } = await import("./settings-sync.ts");
  await refreshKnownProviderIds();
  const entries: Record<string, string> = {};
  for (const key of LEGACY_KEYS) {
    const raw = safeItem(key);
    if (raw !== null) entries[key] = raw;
  }
  if (Object.keys(entries).length === 0) return;
  try {
    await stateImportLegacy(entries);
    for (const key of Object.keys(entries)) safeRemove(key);
    await refreshSettings();
  } catch (error) {
    console.error("Failed to import legacy settings:", error);
  }
};

const safeItem = (key: string): string | null => {
  if (typeof localStorage === "undefined") return null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

const safeRemove = (key: string): void => {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.removeItem(key);
  } catch {}
};

/** Legacy localStorage keys mapped by `hyperly_core::db::settings::map_legacy_key`. */
export const LEGACY_KEYS = [
  "system_prompt",
  "selected_system_prompt_id",
  "personal_context",
  "interview_context_enabled",
  "response_settings",
  "screenshot_config",
  "selected_audio_devices",
  "vad_config",
  "system_audio_listen_mode",
  "system_audio_capture_behavior",
  "system_audio_quick_actions",
  "listen_mic_with_system",
  "shortcuts",
  "ai_provider_vision_overrides",
  "ai_provider_variables",
  "stt_provider_variables",
  "curl_selected_ai_provider",
  "curl_selected_stt_provider",
  "mic_consent",
  "hyperly.aec.enabled",
] as const;
