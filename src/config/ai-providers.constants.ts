import aiProvidersData from "../../src-tauri/shared/ai-providers.json" with { type: "json" };
import modelListOverridesData from "../../src-tauri/shared/model-list-overrides.json" with { type: "json" };

export interface AiProviderDefinition {
  id: string;
  curl: string;
  responseContentPath: string;
  streaming: boolean;
}

/** Built-in AI provider templates, sourced from `src-tauri/shared/ai-providers.json`. */
export const AI_PROVIDERS: AiProviderDefinition[] =
  aiProvidersData.providers as AiProviderDefinition[];

export interface ModelListOverrideFilter {
  path: string;
  includes: string;
}

export interface ModelListOverrideDescriptor {
  /** Model-list endpoint URL (data only — never interpolate a key into it). */
  url: string;
  /** Header that carries the API key for overrides authenticated by header
   *  (never interpolate a key into the URL query). */
  apiKeyHeader?: string;
  listPath: string;
  idPath: string;
  stripPrefix?: string;
  filter?: ModelListOverrideFilter;
}

export type ResolvedModelListOverride = ModelListOverrideDescriptor;

/**
 * Overrides for `fetchProviderModels`. Providers not listed here are treated
 * as OpenAI-compatible: the models URL is derived from the chat curl
 * (`…/chat/completions` → `…/models`, or the last path segment swapped for
 * `models`) and ids are read from `data[].id`. A `null` entry means the
 * provider exposes no model-list endpoint, so the UI keeps the manual model
 * input.
 */
export const MODEL_LIST_OVERRIDES: Record<
  string,
  ModelListOverrideDescriptor | null
> = modelListOverridesData.overrides as Record<
  string,
  ModelListOverrideDescriptor | null
>;

/**
 * Evaluates a model-list override descriptor for a provider id.
 * `null` = explicitly unsupported, `undefined` = no override (derive from the
 * provider's chat endpoint), object = resolved descriptor with defaults.
 */
export const resolveModelListOverride = (
  providerId: string | undefined
): ResolvedModelListOverride | null | undefined => {
  if (!providerId) return undefined;
  const override = MODEL_LIST_OVERRIDES[providerId];
  if (override === null) return null;
  if (!override) return undefined;
  return {
    url: override.url,
    apiKeyHeader: override.apiKeyHeader,
    listPath: override.listPath ?? "data",
    idPath: override.idPath ?? "id",
    stripPrefix: override.stripPrefix,
    filter: override.filter,
  };
};
