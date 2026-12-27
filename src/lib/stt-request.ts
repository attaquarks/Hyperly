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

export type SttRequestResult =
  | {
      ok: true;
      provider: TYPE_PROVIDER;
      variables: Record<string, string>;
      selection: ResolvedSttSelection;
    }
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
 * Built-in providers that only transcribe over the realtime WebSocket
 * (`streaming-stt`). A batch (single-request) transcription is disabled for
 * them, so `buildSttRequest` refuses instead of producing a curl.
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

/**
 * Resolve + validate the stored variables for a built-in provider.
 * Custom/BYOK providers have no registry entry and are returned untouched by
 * `buildSttRequest`; this function returns an error for them.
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

const curlFromLines = (lines: string[]): string =>
  lines.map((line, index) => (index === lines.length - 1 ? line : `${line} \\`)).join("\n");

/**
 * Build the effective provider + variables for one request. Built-in
 * providers go through the registry (validated model + language + advanced
 * params); custom/BYOK providers keep their stored curl untouched.
 *
 * Built-in providers that only transcribe over a realtime WebSocket return an
 * explicit error: their batch path is disabled, so no curl is ever produced.
 */
export const buildSttRequest = (
  provider: TYPE_PROVIDER,
  selectedVariables: Record<string, string> | undefined
): SttRequestResult => {
  const providerDef = getSttProviderDefinition(provider.id);
  if (!providerDef) {
    return {
      ok: true,
      provider,
      variables: { ...(selectedVariables ?? {}) },
      selection: {
        providerId: provider.id ?? "custom",
        model: {
          id: getSttVariable(selectedVariables, STT_VARIABLE_KEYS.model) || "custom",
          providerId: provider.id ?? "custom",
          label: "Custom",
          languages: [],
          languageModes: [],
          defaultMode: "auto",
          languageListVerified: false,
          capabilities: {
            languageDetection: { status: "unsupported" },
            multilingualTranscription: { status: "unsupported" },
            codeSwitching: { status: "unsupported" },
            urdu: { status: "unsupported" },
            nativeScript: { status: "unsupported" },
            streaming: { status: "unsupported" },
            interimResults: { status: "unsupported" },
            diarization: { status: "unsupported" },
            wordTimestamps: { status: "unsupported" },
          },
        },
        languageMode: "auto",
        advanced: {},
      },
    };
  }

  const resolved = resolveSttSelection(provider, selectedVariables);
  if (!resolved.ok) return resolved;
  const { selection } = resolved;
  const { model, languageMode, language, advanced } = selection;
  // Legacy hint/multilingual variables are never emitted: they are dropped
  // here so no request can carry them again.
  const vars: Record<string, string> = Object.fromEntries(
    Object.entries(selectedVariables ?? {}).filter(
      ([key]) => !IGNORED_KEYS.has(key.toLowerCase())
    )
  );
  const setVar = (name: string, value: string) => {
    vars[name] = value;
    return `{{${name}}}`;
  };

  if (
    (STREAMING_ONLY_STT_PROVIDER_IDS as readonly string[]).includes(
      providerDef.providerId
    )
  ) {
    return {
      ok: false,
      error: `${providerDef.displayName} uses streaming transcription only; batch requests are disabled.`,
    };
  }

  let curl = "";
  let responseContentPath = provider.responseContentPath || "text";

  switch (providerDef.providerId) {
    case "groq": {
      const lines = [
        `curl -X POST https://api.groq.com/openai/v1/audio/transcriptions`,
        `-H "Authorization: bearer {{API_KEY}}"`,
        `-F "file={{AUDIO}}"`,
        `-F "model=${model.id}"`,
        `-F "temperature=0"`,
        `-F "response_format=text"`,
      ];
      if (languageMode === "single" && language) lines.push(`-F "language=${language}"`);
      const prompt = advanced.stt_prompt ?? "";
      if (prompt) lines.push(`-F "prompt=${setVar("STT_PROMPT", prompt)}"`);
      curl = curlFromLines(lines);
      responseContentPath = provider.responseContentPath || "text";
      break;
    }
    default:
      return {
        ok: false,
        error: `No request builder for provider "${providerDef.providerId}".`,
      };
  }

  return {
    ok: true,
    provider: { ...provider, curl, responseContentPath },
    variables: vars,
    selection,
  };
};
