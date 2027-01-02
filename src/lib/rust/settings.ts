/**
 * Typed Tauri-command wrappers for the Rust settings store (F06/F07).
 *
 * All migrated non-secret settings live in `app_settings` on the Rust side;
 * cosmetic preferences (theme, cursor, overlay glass and overlay size) stay in
 * localStorage. `settings_set` returns the full snapshot and emits
 * `settings-changed { key }` to every window.
 */
import { invoke } from "@tauri-apps/api/core";
import { hydrateMicConsent } from "../mic-consent.ts";
import {
  filterSecretVariables,
  hasSecretVariable,
} from "../secret-variables.ts";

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

export const syncMicConsent = async (): Promise<boolean> => {
  const granted = await invoke<boolean>("sync_mic_consent");
  snapshot = {
    values: { ...snapshot.values, [SETTINGS_KEYS.MIC_CONSENT]: granted },
  };
  confirmedValues.set(SETTINGS_KEYS.MIC_CONSENT, granted);
  hydrateMicConsent(granted);
  return granted;
};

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
/** Last values Rust confirmed persisted (rollback target for failed writes). */
let confirmedValues = new Map<string, unknown>();

export const getSettingsSnapshot = (): SettingsSnapshot => snapshot;

export const getSetting = <T>(key: SettingsKey, fallback: T): T => {
  const value = snapshot.values[key];
  return (value === undefined ? fallback : value) as T;
};

/** Merge a Rust snapshot, keeping values that still have queued optimistic writes. */
const applySnapshot = (incoming: SettingsSnapshot): void => {
  confirmedValues = new Map(Object.entries(incoming.values));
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
        // Roll back to the last value Rust confirmed, not the previous
        // optimistic write (which may also have failed).
        if (confirmedValues.has(key)) values[key] = confirmedValues.get(key);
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
 * Strip any secret-named keys that an earlier F07 build may have written to
 * Rust `app_settings` provider-variable maps.
 */
const scrubSecretProviderVariables = async (): Promise<void> => {
  for (const key of [
    SETTINGS_KEYS.AI_PROVIDER_VARIABLES,
    SETTINGS_KEYS.STT_PROVIDER_VARIABLES,
  ] as const) {
    const raw = snapshot.values[key];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    let changed = false;
    const cleaned: Record<string, Record<string, string>> = {};
    for (const [id, vars] of Object.entries(raw as Record<string, unknown>)) {
      if (!vars || typeof vars !== "object" || Array.isArray(vars)) continue;
      const record = vars as Record<string, unknown>;
      if (hasSecretVariable(record)) changed = true;
      cleaned[id] = filterSecretVariables(record);
    }
    if (!changed) continue;
    try {
      await setSetting(key, cleaned);
    } catch (error) {
      console.error(`Failed to scrub secrets from '${key}':`, error);
    }
  }
};

/**
 * Boot legacy import: send every non-provider migrated localStorage key
 * verbatim to Rust, then delete those keys only after the import succeeds.
 * Rust's importer is idempotent and validates each entry, so corrupted values
 * are skipped rather than losing the rest of the state.
 *
 * Provider variable maps and selected provider ids are intentionally left in
 * localStorage for AI03/STT02's verify-before-delete keychain import (R4).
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
  if (Object.keys(entries).length > 0) {
    try {
      await stateImportLegacy(entries);
      for (const key of Object.keys(entries)) safeRemove(key);
      await refreshSettings();
    } catch (error) {
      console.error("Failed to import legacy settings:", error);
    }
  }
  await scrubSecretProviderVariables();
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

/**
 * Legacy localStorage keys mapped by `hyperly_core::db::settings::map_legacy_key`,
 * minus the provider-state keys (`ai_provider_variables`,
 * `stt_provider_variables`, `curl_selected_ai_provider`,
 * `curl_selected_stt_provider`) that AI03/STT02 must import and delete after
 * moving their secrets into the keychain (F07 R4).
 */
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
  "mic_consent",
  "hyperly.aec.enabled",
] as const;

/** Provider-state legacy keys reserved for AI03/STT02 (never boot-imported). */
export const PROVIDER_LEGACY_KEYS = [
  "ai_provider_variables",
  "stt_provider_variables",
  "curl_selected_ai_provider",
  "curl_selected_stt_provider",
] as const;
