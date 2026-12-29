/**
 * Typed Tauri-command wrappers for the Rust provider store + keychain secrets
 * (AI03 slice 2). Secrets are never returned: callers see only `hasSecret` /
 * `secretMask`, and `providerCopySecret` copies the raw key in Rust.
 */
import { invoke } from "@tauri-apps/api/core";
import type { ProviderTemplate } from "./ai";

export interface ProviderSummary {
  id: string;
  kind: string;
  name: string;
  isCustom: boolean;
  supportsImages: boolean | null;
  streaming: boolean;
  needsReentry: boolean;
  hasSecret: boolean;
  secretMask: string | null;
}

export interface ProviderDetail extends ProviderSummary {
  template: ProviderTemplate | null;
  variables: Record<string, string>;
}

export interface ProviderSaveInput {
  id: string;
  kind: string;
  name: string;
  template?: ProviderTemplate | null;
  variables?: Record<string, string>;
  supportsImages?: boolean | null;
  streaming?: boolean;
  apiKey?: string | null;
}

export interface LegacyAiImport {
  customAiProviders?: string | null;
  aiProviderVariables?: string | null;
  selectedAiProvider?: string | null;
}

export interface LegacyAiReport {
  version: number;
  alreadyImported: boolean;
  imported: string[];
  skipped: string[];
  needsReentry: string[];
}

export type ProviderInvoke = (
  command: string,
  args?: Record<string, unknown>
) => Promise<unknown>;

export const providerList = async (
  invokeImpl: ProviderInvoke = invoke
): Promise<ProviderSummary[]> =>
  (await invokeImpl("provider_list")) as ProviderSummary[];

export const providerGet = async (
  id: string,
  invokeImpl: ProviderInvoke = invoke
): Promise<ProviderDetail | null> =>
  (await invokeImpl("provider_get", { id })) as ProviderDetail | null;

export const providerSave = async (
  input: ProviderSaveInput,
  invokeImpl: ProviderInvoke = invoke
): Promise<ProviderSummary> =>
  (await invokeImpl("provider_save", { input })) as ProviderSummary;

export const providerDelete = async (
  id: string,
  invokeImpl: ProviderInvoke = invoke
): Promise<void> => {
  await invokeImpl("provider_delete", { id });
};

export const providerCopySecret = async (
  id: string,
  invokeImpl: ProviderInvoke = invoke
): Promise<boolean> =>
  (await invokeImpl("provider_copy_secret", { id })) as boolean;

export const providerImportLegacy = async (
  payload: LegacyAiImport,
  invokeImpl: ProviderInvoke = invoke
): Promise<LegacyAiReport> =>
  (await invokeImpl("provider_import_legacy", { payload })) as LegacyAiReport;
