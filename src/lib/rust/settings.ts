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

/** Local cache of the last Rust snapshot (defaults filled in). */
let snapshot: SettingsSnapshot = { values: {} };

export const getSettingsSnapshot = (): SettingsSnapshot => snapshot;

export const getSetting = <T>(key: SettingsKey, fallback: T): T => {
  const value = snapshot.values[key];
  return (value === undefined ? fallback : value) as T;
};

/** Refresh the cache; no-op on failure so the UI keeps its last known values. */
export const refreshSettings = async (): Promise<SettingsSnapshot> => {
  try {
    snapshot = await settingsGetAll();
  } catch (error) {
    console.error("Failed to read Rust settings:", error);
  }
  return snapshot;
};

/** Write one setting and update the cache from the returned snapshot. */
export const setSetting = async (
  key: SettingsKey,
  value: unknown
): Promise<void> => {
  try {
    snapshot = await settingsSet(key, value);
  } catch (error) {
    console.error(`Failed to persist setting '${key}':`, error);
  }
};

/**
 * Boot legacy import: send every migrated localStorage key verbatim to Rust,
 * then delete those keys only after the import succeeds. Rust's importer is
 * idempotent and validates each entry, so corrupted values are skipped rather
 * than losing the rest of the state.
 */
export const bootstrapSettings = async (): Promise<void> => {
  await refreshSettings();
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
