/**
 * One-time legacy STT provider import (STT02 slice 2b).
 *
 * Reads the legacy localStorage values, calls `stt_import_legacy`, and deletes
 * the legacy keys ONLY after a verified complete import (verify-before-delete,
 * same ordering as AI03/F07). Incomplete imports (skipped/needs_reentry) retain
 * the legacy copy because it may hold the only remaining secret.
 */
import { STORAGE_KEYS } from "@/config";
import { sttImportLegacy, type LegacySttReport, type SttInvoke } from "./stt";

export const LEGACY_STT_KEYS = {
  providers: STORAGE_KEYS.CUSTOM_SPEECH_PROVIDERS,
  variables: "stt_provider_variables",
  selected: "curl_selected_stt_provider",
} as const;

export const isCompleteLegacySttImport = (report: LegacySttReport): boolean =>
  report.alreadyImported ||
  (report.skipped.length === 0 && report.needsReentry.length === 0);

export const importLegacySttState = async (
  invokeImpl?: SttInvoke
): Promise<LegacySttReport | null> => {
  let storage: Storage;
  try {
    storage = window.localStorage;
  } catch {
    return null;
  }
  const payload = {
    customSpeechProviders: storage.getItem(LEGACY_STT_KEYS.providers),
    sttProviderVariables: storage.getItem(LEGACY_STT_KEYS.variables),
    selectedSttProvider: storage.getItem(LEGACY_STT_KEYS.selected),
  };
  const hasAnything = Object.values(payload).some(
    (value) => typeof value === "string" && value.trim() !== ""
  );
  if (!hasAnything) return null;
  const report = await sttImportLegacy(payload, invokeImpl);
  if (isCompleteLegacySttImport(report)) {
    storage.removeItem(LEGACY_STT_KEYS.providers);
    storage.removeItem(LEGACY_STT_KEYS.variables);
    storage.removeItem(LEGACY_STT_KEYS.selected);
  }
  return report;
};
