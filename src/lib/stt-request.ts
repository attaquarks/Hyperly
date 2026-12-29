import type { TYPE_PROVIDER } from "@/types";
import {
  LEGACY_IGNORED_KEYS,
  STT_VARIABLE_KEYS,
  getDefaultSttModel,
  getSttModelDefinition,
  getSttProviderDefinition,
  modelSupportsLanguage,
  modelSupportsMode,
  type SttLanguageMode,
  type SttModelDefinition,
} from "../config/stt.models.ts";

export interface ResolvedSttSelection {
  providerId: string;
  model: SttModelDefinition;
  languageMode: SttLanguageMode;
  /** The fixed language for `single` mode; undefined in `auto` (native detect). */
  language?: string;
  advanced: Record<string, string>;
}

export type SttSelectionResult =
  | { ok: true; selection: ResolvedSttSelection }
  | { ok: false; error: string };

const RESERVED_KEYS = new Set<string>([
  STT_VARIABLE_KEYS.model,
  STT_VARIABLE_KEYS.languageMode,
  STT_VARIABLE_KEYS.language,
]);

/** Keys that used to exist in the multilingual UI and are now ignored. */
const IGNORED_KEYS = new Set<string>(
  LEGACY_IGNORED_KEYS.map((key) => key.toLowerCase())
);

/**
 * Built-in providers that transcribe only over the realtime WebSocket
 * (`streaming-stt`). Batch transcription is disabled for them, so the batch
 * adapter refuses before calling Rust.
 */
export const STREAMING_ONLY_STT_PROVIDER_IDS = [
  "deepgram-stt",
  "elevenlabs-stt",
  "openai-whisper",
  "assemblyai-stt",
  "gemini-stt",
  "sarvam-stt",
] as const;

/** Case-insensitive variable lookup (stored keys are normally lowercase). */
export const getSttVariable = (
  variables: Record<string, string> | undefined,
  key: string
): string => {
  if (!variables) return "";
  const lower = key.toLowerCase();
  for (const [name, value] of Object.entries(variables)) {
    if (name.toLowerCase() === lower) return (value ?? "").trim();
  }
  return "";
};

/** Drop retired multilingual/hint variables before forwarding/saving them. */
export const stripLegacySttVariables = (
  variables: Record<string, string> | undefined
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(variables ?? {}).filter(
      ([key]) => !IGNORED_KEYS.has(key.toLowerCase())
    )
  );

/**
 * Resolve + validate the stored variables for a built-in provider. This is the
 * config-time validator shared by the STT forms and the Rust batch adapter;
 * custom/BYOK providers have no registry entry and return an error here.
 */
export const resolveSttSelection = (
  provider: TYPE_PROVIDER,
  variables: Record<string, string> | undefined
): SttSelectionResult => {
  const providerDef = getSttProviderDefinition(provider.id);
  if (!providerDef) {
    return { ok: false, error: "Not a built-in STT provider" };
  }

  const vars = variables ?? {};
  const storedModel = getSttVariable(vars, STT_VARIABLE_KEYS.model);
  const modelId = storedModel || providerDef.defaultModelId;
  const model = getSttModelDefinition(provider.id, modelId);
  if (!model) {
    const fallback = getDefaultSttModel(provider.id);
    return {
      ok: false,
      error: `Unsupported model "${modelId}" for ${providerDef.displayName}.${
        fallback ? ` Choose one of: ${providerDef.models.map((m) => m.id).join(", ")}.` : ""
      }`,
    };
  }

  const rawMode =
    getSttVariable(vars, STT_VARIABLE_KEYS.languageMode) || model.defaultMode;
  if (!modelSupportsMode(model, rawMode)) {
    return {
      ok: false,
      error: `Language mode "${rawMode}" is not supported by ${model.label} (${model.id}). Supported: ${model.languageModes.join(", ")}.`,
    };
  }
  const languageMode: SttLanguageMode = rawMode;

  let language: string | undefined;
  if (languageMode === "single") {
    const candidate =
      getSttVariable(vars, STT_VARIABLE_KEYS.language) ||
      model.defaultLanguage ||
      "";
    if (!candidate) {
      return {
        ok: false,
        error: `Select a language for ${model.label} (${model.id}).`,
      };
    }
    if (!modelSupportsLanguage(model, candidate)) {
      return {
        ok: false,
        error: `Language "${candidate}" is not supported by ${model.label} (${model.id}).`,
      };
    }
    language = candidate;
  }

  // Model-specific advanced parameters: only keys declared by this model are
  // accepted. A stale value for another model is an invalid parameter.
  const declared = new Set(model.advancedParams?.map((p) => p.key) ?? []);
  for (const [key, value] of Object.entries(vars)) {
    const k = key.toLowerCase();
    if (RESERVED_KEYS.has(k) || IGNORED_KEYS.has(k)) continue;
    if (k.startsWith("stt_") && !declared.has(k) && (value ?? "").trim() !== "") {
      return {
        ok: false,
        error: `Parameter "${key}" is not supported by ${model.label} (${model.id}).`,
      };
    }
  }
  const advanced: Record<string, string> = {};
  for (const param of model.advancedParams ?? []) {
    const value = getSttVariable(vars, param.key);
    if (!value) continue;
    if (param.kind === "select") {
      const valid = param.options?.some((option) => option.value === value);
      if (!valid) {
        return {
          ok: false,
          error: `Invalid value "${value}" for ${param.label} on ${model.label} (${model.id}).`,
        };
      }
    }
    advanced[param.key] = value;
  }

  return {
    ok: true,
    selection: {
      providerId: provider.id!,
      model,
      languageMode,
      language,
      advanced,
    },
  };
};

