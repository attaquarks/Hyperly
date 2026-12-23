import type { TYPE_PROVIDER } from "@/types";
import {
  STT_VARIABLE_KEYS,
  getDefaultSttModel,
  getSttModelDefinition,
  getSttProviderDefinition,
  modelSupportsHints,
  modelSupportsLanguage,
  modelSupportsMode,
  type SttLanguageMode,
  type SttModelDefinition,
} from "../config/stt.models.ts";

export interface ResolvedSttSelection {
  providerId: string;
  model: SttModelDefinition;
  languageMode: SttLanguageMode;
  /** Primary language for single mode (and for multilingual models that need one). */
  language?: string;
  languageHints: string[];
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
  STT_VARIABLE_KEYS.languageHints,
]);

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

export const parseSttLanguageHints = (raw: string | undefined): string[] => {
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,\n]/)) {
    const code = part.trim();
    if (!code || seen.has(code)) continue;
    seen.add(code);
    out.push(code);
  }
  return out;
};

export const serializeSttLanguageHints = (codes: string[]): string =>
  Array.from(new Set(codes.map((c) => c.trim()).filter(Boolean))).join(",");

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
  const needsLanguage =
    languageMode === "single" ||
    (languageMode === "multilingual" && model.multilingualRequiresPrimary === true);
  if (needsLanguage) {
    const candidate =
      getSttVariable(vars, STT_VARIABLE_KEYS.language) ||
      model.fixedLanguage ||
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

  const hints = parseSttLanguageHints(
    getSttVariable(vars, STT_VARIABLE_KEYS.languageHints)
  );
  if (hints.length > 0) {
    if (!modelSupportsHints(model, languageMode)) {
      return {
        ok: false,
        error: `Language hints are not supported by ${model.label} (${model.id}) in ${languageMode} mode.`,
      };
    }
    const allowed = model.languageHintCodes ?? model.languages;
    const invalid = hints.filter((code) => !allowed.includes(code));
    if (invalid.length > 0) {
      return {
        ok: false,
        error: `Unsupported language hint${
          invalid.length > 1 ? "s" : ""
        } for ${model.label} (${model.id}): ${invalid.join(", ")}.`,
      };
    }
  }
  if (model.multilingualRequiresHints && languageMode === "multilingual" && hints.length === 0) {
    return {
      ok: false,
      error: `Select at least one language hint for ${model.label} (${model.id}) multilingual mode.`,
    };
  }

  // Model-specific advanced parameters: only keys declared by this model are
  // accepted. A stale value for another model is an invalid parameter.
  const declared = new Set(model.advancedParams?.map((p) => p.key) ?? []);
  for (const [key, value] of Object.entries(vars)) {
    const k = key.toLowerCase();
    if (RESERVED_KEYS.has(k)) continue;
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
      languageHints: hints,
      advanced,
    },
  };
};

const curlFromLines = (lines: string[]): string =>
  lines.map((line, index) => (index === lines.length - 1 ? line : `${line} \\`)).join("\n");

const splitList = (value: string): string[] =>
  value
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);

/**
 * Build the effective provider + variables for one request. Built-in
 * providers go through the registry (validated model + language + advanced
 * params); custom/BYOK providers keep their stored curl untouched.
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
            languageHints: { status: "unsupported" },
            diarization: { status: "unsupported" },
            wordTimestamps: { status: "unsupported" },
          },
        },
        languageMode: "auto",
        languageHints: [],
        advanced: {},
      },
    };
  }

  const resolved = resolveSttSelection(provider, selectedVariables);
  if (!resolved.ok) return resolved;
  const { selection } = resolved;
  const { model, languageMode, language, languageHints, advanced } = selection;
  const vars: Record<string, string> = { ...(selectedVariables ?? {}) };
  const setVar = (name: string, value: string) => {
    vars[name] = value;
    return `{{${name}}}`;
  };

  let curl = "";
  let responseContentPath = provider.responseContentPath || "text";

  switch (providerDef.providerId) {
    case "openai-whisper": {
      const lines = [
        `curl -X POST "https://api.openai.com/v1/audio/transcriptions"`,
        `-H "Authorization: Bearer {{API_KEY}}"`,
        `-F "file={{AUDIO}}"`,
        `-F "model=${model.id}"`,
      ];
      if (model.id === "gpt-transcribe") {
        if (languageMode === "single" && language) {
          lines.push(`-F "languages[]=${language}"`);
        } else if (languageMode === "multilingual") {
          for (const hint of languageHints) lines.push(`-F "languages[]=${hint}"`);
        }
        const prompt = advanced.stt_prompt ?? "";
        if (prompt) lines.push(`-F "prompt=${setVar("STT_PROMPT", prompt)}"`);
        for (const [index, keyword] of splitList(advanced.stt_keywords ?? "").entries()) {
          lines.push(`-F "keywords[]=${setVar(`STT_KEYWORD_${index}`, keyword)}"`);
        }
      } else {
        if (languageMode === "single" && language) lines.push(`-F "language=${language}"`);
        const prompt = advanced.stt_prompt ?? "";
        if (prompt) lines.push(`-F "prompt=${setVar("STT_PROMPT", prompt)}"`);
      }
      curl = curlFromLines(lines);
      responseContentPath = provider.responseContentPath || "text";
      break;
    }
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
    case "elevenlabs-stt": {
      const lines = [
        `curl -X POST "https://api.elevenlabs.io/v1/speech-to-text"`,
        `-H "xi-api-key: {{API_KEY}}"`,
        `-F "file={{AUDIO}}"`,
        `-F "model_id=${model.id}"`,
      ];
      if (languageMode === "single" && language) {
        lines.push(`-F "language_code=${language}"`);
      } else if (languageMode === "multilingual") {
        // Batch Scribe v3 needs secondary_language_codes; streaming works
        // hint-less via multilang_mode (see byok streaming config).
        if (languageHints.length === 0) {
          return {
            ok: false,
            error: `Select at least one secondary language for ${model.label} (${model.id}) batch multilingual mode.`,
          };
        }
        if (language) lines.push(`-F "language_code=${language}"`);
        for (const hint of languageHints) {
          lines.push(`-F "secondary_language_codes=${hint}"`);
        }
      }
      const numbersFormat = advanced.stt_numbers_format ?? "";
      // "model-chooses" is the UI sentinel for "omit the parameter" (Radix
      // Select cannot render an empty-string item value).
      if (numbersFormat && numbersFormat !== "model-chooses") {
        lines.push(`-F "numbers_format=${numbersFormat}"`);
      }
      curl = curlFromLines(lines);
      responseContentPath = provider.responseContentPath || "text";
      break;
    }
    case "google-stt": {
      const region = getSttVariable(vars, "region") || "us";
      vars.REGION = region;
      const languageCodes =
        languageMode === "single" && language
          ? [language]
          : languageHints.length > 0
          ? languageHints
          : ["auto"];
      const data = {
        config: {
          autoDecodingConfig: {},
          languageCodes,
          model: model.id,
        },
        content: "{{AUDIO}}",
      };
      curl = curlFromLines([
        `curl -X POST "https://{{REGION}}-speech.googleapis.com/v2/projects/{{PROJECT_ID}}/locations/{{REGION}}/recognizers/_:recognize"`,
        `-H "Authorization: Bearer {{API_KEY}}"`,
        `-H "Content-Type: application/json"`,
        `-d '${JSON.stringify(data)}'`,
      ]);
      responseContentPath =
        provider.responseContentPath || "results[0].alternatives[0].transcript";
      break;
    }
    case "deepgram-stt": {
      const query = [`model=${encodeURIComponent(model.id)}`];
      if (languageMode === "auto" || languageMode === "multilingual") {
        query.push("language=multi");
        if (modelSupportsHints(model, languageMode)) {
          for (const hint of languageHints) {
            query.push(`language_hint=${encodeURIComponent(hint)}`);
          }
        }
      } else if (language) {
        query.push(`language=${encodeURIComponent(language)}`);
      }
      curl = curlFromLines([
        `curl -X POST "https://api.deepgram.com/v1/listen?${query.join("&")}"`,
        `-H "Authorization: TOKEN {{API_KEY}}"`,
        `-H "Content-Type: audio/wav"`,
        `--data-binary {{AUDIO}}`,
      ]);
      responseContentPath =
        provider.responseContentPath || "results.channels[0].alternatives[0].transcript";
      break;
    }
    case "azure-stt": {
      const code = language || model.defaultLanguage || "en-US";
      curl = curlFromLines([
        `curl -X POST "https://{{REGION}}.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1?language=${encodeURIComponent(code)}"`,
        `-H "Ocp-Apim-Subscription-Key: {{API_KEY}}"`,
        `-H "Content-Type: audio/wav"`,
        `--data-binary {{AUDIO}}`,
      ]);
      responseContentPath = provider.responseContentPath || "DisplayText";
      break;
    }
    case "ibm-watson-stt": {
      curl = curlFromLines([
        `curl -X POST "https://api.us-south.speech-to-text.watson.cloud.ibm.com/v1/recognize?model=${encodeURIComponent(model.id)}"`,
        `-H "Authorization: Basic {{API_KEY}}"`,
        `-H "Content-Type: audio/wav"`,
        `--data-binary {{AUDIO}}`,
      ]);
      responseContentPath =
        provider.responseContentPath || "results[0].alternatives[0].transcript";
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

/**
 * Language parameter for a streaming provider (Deepgram only today). Returns
 * null for non-streaming models or invalid selections.
 */
export const resolveDeepgramStreamLanguage = (
  provider: TYPE_PROVIDER,
  variables: Record<string, string> | undefined
): { language?: string; languageHints: string[] } | null => {
  if (provider.id !== "deepgram-stt") return null;
  const resolved = resolveSttSelection(provider, variables);
  if (!resolved.ok) return null;
  const { languageMode, language, languageHints, model } = resolved.selection;
  if (languageMode === "single") {
    return { language, languageHints: [] };
  }
  if (languageMode === "auto" || languageMode === "multilingual") {
    return {
      language: "multi",
      languageHints: modelSupportsHints(model, languageMode)
        ? languageHints
        : [],
    };
  }
  return null;
};
