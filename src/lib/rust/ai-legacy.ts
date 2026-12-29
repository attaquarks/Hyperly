/**
 * One-time legacy AI provider import (AI03 slice 2).
 *
 * Reads the legacy localStorage values, calls `provider_import_legacy`, and
 * deletes each legacy key ONLY after the Rust command succeeded (verify before
 * delete). STT legacy keys are deliberately left untouched for STT02.
 */
import { STORAGE_KEYS } from "@/config";
import {
  providerImportLegacy,
  type LegacyAiImport,
  type LegacyAiReport,
  type ProviderInvoke,
} from "./providers";

export const LEGACY_AI_KEYS = {
  providers: STORAGE_KEYS.CUSTOM_AI_PROVIDERS,
  variables: "ai_provider_variables",
  selected: "curl_selected_ai_provider",
} as const;

export const importLegacyAiState = async (
  invokeImpl?: ProviderInvoke
): Promise<LegacyAiReport | null> => {
  let storage: Storage;
  try {
    storage = window.localStorage;
  } catch {
    return null;
  }
  const payload: LegacyAiImport = {
    customAiProviders: storage.getItem(LEGACY_AI_KEYS.providers),
    aiProviderVariables: storage.getItem(LEGACY_AI_KEYS.variables),
    selectedAiProvider: storage.getItem(LEGACY_AI_KEYS.selected),
  };
  const hasAnything = Object.values(payload).some(
    (value) => typeof value === "string" && value.trim() !== ""
  );
  if (!hasAnything) return null;
  const report = await providerImportLegacy(payload, invokeImpl);
  // Verify-before-delete: retain the legacy keys whenever any entry was
  // skipped or needs re-entry (its secret may be the only copy), and only
  // remove them after a verified complete import.
  const complete =
    report.alreadyImported ||
    (report.skipped.length === 0 && report.needsReentry.length === 0);
  if (complete) {
    storage.removeItem(LEGACY_AI_KEYS.providers);
    storage.removeItem(LEGACY_AI_KEYS.variables);
    storage.removeItem(LEGACY_AI_KEYS.selected);
  }
  return report;
};
