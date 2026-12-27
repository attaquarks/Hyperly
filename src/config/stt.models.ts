import sttRegistryData from "../../src-tauri/shared/stt-providers.json" with { type: "json" };

/** Exactly two product language modes: native auto-detect or one fixed language. */
export type SttLanguageMode = "auto" | "single";

/**
 * "tested" = a Hyperly guard/integration test exercises this path,
 * "documented" = stated in official provider docs,
 * "unsupported" = not documented or not implemented.
 */
export type SttCapabilityStatus = "tested" | "documented" | "unsupported";
export interface SttCapability {
  status: SttCapabilityStatus;
  note?: string;
}

export interface SttModelCapabilities {
  languageDetection: SttCapability;
  multilingualTranscription: SttCapability;
  codeSwitching: SttCapability;
  urdu: SttCapability;
  nativeScript: SttCapability;
  streaming: SttCapability;
  interimResults: SttCapability;
  diarization: SttCapability;
  wordTimestamps: SttCapability;
}

export interface SttAdvancedParam {
  key: string;
  label: string;
  description: string;
  kind: "text" | "select";
  placeholder?: string;
  options?: { label: string; value: string }[];
}

export interface SttModelDefinition {
  id: string;
  providerId: string;
  label: string;
  /** Legacy model: shown with "(legacy)" in its label, but the id stays exact. */
  legacy?: boolean;
  languages: readonly string[];
  languageModes: SttLanguageMode[];
  defaultMode: SttLanguageMode;
  defaultLanguage?: string;
  languageListVerified?: boolean;
  languageNote?: string;
  /** WebSocket protocol adapter implemented in `streaming-stt`. */
  streamingProtocol?: "deepgram" | "elevenlabs" | "openai" | "assemblyai" | "gemini" | "sarvam";
  capabilities: SttModelCapabilities;
  advancedParams?: SttAdvancedParam[];
  note?: string;
}

export interface SttProviderDefinition {
  providerId: string;
  displayName: string;
  defaultModelId: string;
  models: SttModelDefinition[];
  visibleCredentialVariables: string[];
}

export const STT_VARIABLE_KEYS = {
  model: "model",
  languageMode: "stt_language_mode",
  language: "stt_language",
} as const;

/** Variables from the removed multilingual/hint UI — ignored, never emitted. */
export const LEGACY_IGNORED_KEYS = [
  "stt_language_hints",
  "stt_multilingual_mode",
] as const;

type RawSttModel = Omit<SttModelDefinition, "languages"> & {
  languageTable: string;
};

interface RawSttRegistry {
  languages: Record<string, string[]>;
  providerDefinitions: Array<
    Omit<SttProviderDefinition, "models"> & { models: RawSttModel[] }
  >;
}

const registry = sttRegistryData as unknown as RawSttRegistry;

/**
 * STT provider/model/language capability registry, sourced from
 * `src-tauri/shared/stt-providers.json` (shared with Rust).
 */
export const STT_PROVIDER_DEFINITIONS: SttProviderDefinition[] =
  registry.providerDefinitions.map((definition) => ({
    providerId: definition.providerId,
    displayName: definition.displayName,
    defaultModelId: definition.defaultModelId,
    visibleCredentialVariables: definition.visibleCredentialVariables,
    models: definition.models.map((raw) => {
      const { languageTable, ...model } = raw;
      return {
        ...model,
        languages: registry.languages[languageTable] ?? [],
      };
    }),
  }));

export const getSttProviderDefinition = (
  providerId: string | undefined
): SttProviderDefinition | undefined =>
  providerId
    ? STT_PROVIDER_DEFINITIONS.find((p) => p.providerId === providerId)
    : undefined;

export const getSttModelDefinition = (
  providerId: string | undefined,
  modelId: string | undefined
): SttModelDefinition | undefined => {
  const provider = getSttProviderDefinition(providerId);
  if (!provider) return undefined;
  return provider.models.find((m) => m.id === modelId);
};

export const getDefaultSttModel = (
  providerId: string | undefined
): SttModelDefinition | undefined => {
  const provider = getSttProviderDefinition(providerId);
  return provider
    ? provider.models.find((m) => m.id === provider.defaultModelId) ?? provider.models[0]
    : undefined;
};

export const modelSupportsLanguage = (
  model: SttModelDefinition,
  code: string
): boolean => model.languages.includes(code);

export const modelSupportsMode = (
  model: SttModelDefinition,
  mode: string
): mode is SttLanguageMode =>
  (model.languageModes as string[]).includes(mode);

export const capabilitySupported = (capability: SttCapability): boolean =>
  capability.status !== "unsupported";
