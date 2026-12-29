import type {
  CustomSttStreamSettings,
  TYPE_PROVIDER,
} from "@/types";
import {
  getDefaultSttModel,
  getSttModelDefinition,
} from "../config/stt.models.ts";
import {
  getSttVariable,
  resolveSttSelection,
} from "./stt-request.ts";

/**
 * Bring-your-own-key (BYOK) provider generation.
 *
 * The dashboard's simple form — base URL + API key + model — must never show
 * the curl-template machinery. This module converts that form into a real
 * `TYPE_PROVIDER` record whose curl template is generated HERE; the record is
 * persisted through the Rust provider save commands (`provider_save` /
 * `stt_provider_save`), which parse the template and move the key into the
 * origin-bound OS keychain. AI requests then run through the Rust gateway
 * (`chat_start`) and STT through the Rust STT commands; the removed
 * TypeScript request path is not involved.
 *
 * The key and model are baked into the template literally for that Rust parse,
 * and the selection flow stays free of any "required variables" step — the
 * only placeholders left are the request-content ones
 * ({{SYSTEM_PROMPT}}/{{TEXT}}/{{AUDIO}}), which are never surfaced to the
 * user.
 */

export interface ByokForm {
  /** Display name, e.g. "Ollama (local)" or "freellmapi". */
  name: string;
  /** OpenAI-compatible base, e.g. http://localhost:1234 or https://api.openai.com/v1 */
  baseUrl: string;
  apiKey: string;
  /** Model id as served by the endpoint (discovered or typed). */
  model: string;
  /** AI only: stream the response token by token. */
  streaming: boolean;
  /** AI only: include an image slot in the request template. */
  supportsImages?: boolean;
  /** STT only: Wire protocol the custom streaming endpoint speaks. */
  protocol?: SttStreamProtocol;
  /** STT only: the endpoint natively auto-detects language/code-switches. */
  autoDetectLanguage?: boolean;
}

/** Trim trailing slashes and a lone /v1 duplication guard for URL building. */
export const normalizeByokBase = (baseUrl: string): string =>
  baseUrl.trim().replace(/\/+$/, "");

const buildAiCurl = (form: ByokForm): string => {
  const base = normalizeByokBase(form.baseUrl);
  const content = form.supportsImages
    ? `[{"type": "text", "text": "{{TEXT}}"}, {"type": "image_url", "image_url": {"url": "data:image/png;base64,{{IMAGE}}"}}]`
    : `"{{TEXT}}"`;
  return [
    `curl -X POST ${base}/chat/completions \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -H "Authorization: Bearer ${form.apiKey}" \\`,
    `  -d '{`,
    `    "model": "${form.model}",`,
    `    "messages": [{"role": "system", "content": "{{SYSTEM_PROMPT}}"}, {"role": "user", "content": ${content}}],`,
    `    "stream": ${form.streaming ? "true" : "false"}`,
    `  }'`,
  ].join("\n");
};

const buildSttCurl = (form: ByokForm): string => {
  const base = normalizeByokBase(form.baseUrl);
  return [
    `curl -X POST ${base}/audio/transcriptions \\`,
    `  -H "Authorization: Bearer ${form.apiKey}" \\`,
    `  -F "file=@{{AUDIO}}" \\`,
    `  -F "model=${form.model}"`,
  ].join("\n");
};

/** Generate the provider record the storage hooks persist. */
export const buildByokProvider = (
  form: ByokForm,
  kind: "ai" | "stt"
): Omit<TYPE_PROVIDER, "id" | "isCustom"> => {
  const byok = {
    baseUrl: normalizeByokBase(form.baseUrl),
    apiKey: form.apiKey.trim(),
    model: form.model.trim(),
  };
  if (kind === "stt") {
    return {
      name: form.name,
      curl: buildSttCurl(form),
      responseContentPath: "text",
      streaming: form.streaming,
      byok: {
        ...byok,
        protocol: form.protocol ?? "deepgram",
        autoDetectLanguage: form.autoDetectLanguage === true,
      },
    };
  }
  return {
    name: form.name,
    curl: buildAiCurl(form),
    responseContentPath: "choices[0].message.content",
    streaming: form.streaming,
    byok,
    supportsImages: form.supportsImages === true,
  };
};

/**
 * Built-in STT providers whose endpoints speak a streaming protocol Hyperly
 * implements (Deepgram, ElevenLabs, OpenAI Realtime, AssemblyAI v3, Gemini
 * Live and Sarvam saaras:v4 over WebSocket). Selecting one of these from the
 * list means streaming is available WITHOUT the BYOK form — the session is
 * built from the provider's streamingBaseUrl and the configured variables.
 * These are also the providers whose BATCH path is disabled (streaming-only).
 */
export const STREAMING_STT_PROVIDER_IDS = [
  "deepgram-stt",
  "elevenlabs-stt",
  "openai-whisper",
  "assemblyai-stt",
  "gemini-stt",
  "sarvam-stt",
];

export type SttStreamProtocol =
  | "deepgram"
  | "elevenlabs"
  | "openai"
  | "assemblyai"
  | "gemini"
  | "sarvam"
  | "custom";

export interface SttStreamSessionConfig {
  base_url: string;
  api_key: string;
  model: string;
  protocol?: SttStreamProtocol;
  language?: string;
  prompt?: string;
  keywords?: string[];
  custom?: Omit<CustomSttStreamSettings, "enabled" | "apiKey" | "model">;
}

/**
 * Build the streaming-session config for the selected STT provider:
 * BYOK providers carry it on the record; built-in streaming providers derive
 * it from the curl URL (origin only) and the configured variables. Returns
 * null when streaming does not apply or the key is missing.
 */
export const resolveSttStreamConfig = (
  provider: TYPE_PROVIDER | undefined,
  variables: Record<string, string> | undefined
): SttStreamSessionConfig | null => {
  if (!provider) return null;

  const customStreaming = provider.customStt?.streaming;
  if (customStreaming?.enabled) {
    const languageMode = getSttVariable(variables, "stt_language_mode");
    const language =
      languageMode === "single" ? getSttVariable(variables, "stt_language") : "";
    const {
      enabled: _enabled,
      apiKey,
      model,
      ...wire
    } = customStreaming;
    return {
      base_url: customStreaming.url.trim(),
      api_key: apiKey.trim(),
      model: model.trim(),
      protocol: "custom",
      language: language || undefined,
      custom: wire,
    };
  }

  if (provider.streaming && provider.byok) {
    const languageMode = getSttVariable(variables, "stt_language_mode");
    const language =
      languageMode === "single" ? getSttVariable(variables, "stt_language") : "";
    return {
      base_url: provider.byok.baseUrl,
      api_key: provider.byok.apiKey,
      model: provider.byok.model,
      protocol: provider.byok.protocol ?? "deepgram",
      language: language || undefined,
    };
  }

  if (provider.id && STREAMING_STT_PROVIDER_IDS.includes(provider.id)) {
    const apiKey =
      variables?.api_key || variables?.API_KEY || variables?.APIKEY || "";
    if (!apiKey.trim()) return null;
    const resolved = resolveSttSelection(provider, variables);
    if (!resolved.ok) return null;
    const { model, languageMode, language } = resolved.selection;
    if (!model.streamingProtocol) return null;

    const originFromCurl = (): string | null => {
      const match = provider.curl.match(/https?:\/\/[^"'\s\\]+/);
      if (!match) return null;
      try {
        return new URL(match[0]).origin;
      } catch {
        return null;
      }
    };

    const baseUrl = provider.streamingBaseUrl ?? originFromCurl();
    if (!baseUrl) return null;

    const streamingModel = model.id;
    const singleLanguage = languageMode === "single" ? language : undefined;

    switch (model.streamingProtocol) {
      case "deepgram":
        // Auto mode asks Deepgram for its multilingual detector.
        return {
          base_url: baseUrl,
          api_key: apiKey.trim(),
          protocol: "deepgram",
          model: streamingModel,
          language: singleLanguage ?? "multi",
        };
      case "elevenlabs":
        return {
          base_url: baseUrl,
          api_key: apiKey.trim(),
          protocol: "elevenlabs",
          model: streamingModel,
          language: singleLanguage,
        };
      case "openai":
        return {
          base_url: baseUrl,
          api_key: apiKey.trim(),
          protocol: "openai",
          model: streamingModel,
          language: singleLanguage,
        };
      case "assemblyai":
        return {
          base_url: baseUrl,
          api_key: apiKey.trim(),
          protocol: "assemblyai",
          model: streamingModel,
          language: singleLanguage,
        };
      case "gemini":
        return {
          base_url: baseUrl,
          api_key: apiKey.trim(),
          protocol: "gemini",
          model: streamingModel,
          language: singleLanguage,
        };
      case "sarvam":
        return {
          base_url: baseUrl,
          api_key: apiKey.trim(),
          protocol: "sarvam",
          model: streamingModel,
          language: singleLanguage,
        };
      default:
        return null;
    }
  }

  return null;
};

/**
 * Whether a streaming session can be opened for the provider, without
 * building or exposing a WebView-side session config/secret. Rust resolves the
 * saved profile and origin-bound keychain secret from the provider id.
 */
export const isSttStreamingReady = (
  provider: TYPE_PROVIDER | undefined,
  variables: Record<string, string> | undefined
): boolean => {
  if (!provider) return false;
  const customStreaming = provider.customStt?.streaming;
  if (customStreaming?.enabled) {
    return Boolean(
      customStreaming.url.trim() && customStreaming.model.trim()
    );
  }
  if (provider.streaming && provider.byok) {
    return Boolean(provider.byok.baseUrl.trim() && provider.byok.model.trim());
  }
  if (!provider.id || !STREAMING_STT_PROVIDER_IDS.includes(provider.id)) {
    return false;
  }
  const apiKey = getSttVariable(variables, "api_key");
  if (!apiKey.trim() && provider.hasSecret !== true) return false;
  const resolved = resolveSttSelection(provider, variables);
  if (!resolved.ok) return false;
  if (!resolved.selection.model.streamingProtocol) return false;
  if (provider.streamingBaseUrl) return true;
  const curl = provider.curl ?? "";
  return /https?:\/\/[^"'\s\\]+/.test(curl);
};

/**
 * Whether the provider's endpoint family has a streaming profile at all.
 *
 * - BYOK providers marked streaming always have one (hardcoded Deepgram).
 * - Built-in providers need to be in STREAMING_STT_PROVIDER_IDS AND the
 *   resolved model (stored or default) must declare a streaming protocol, so a
 *   legacy batch-only model (whisper-1, scribe_v2) reports false.
 */
export const isStreamingCapableStt = (
  provider: TYPE_PROVIDER | undefined,
  variables?: Record<string, string>
): boolean => {
  if (!provider) return false;
  if (provider.customStt?.streaming?.enabled === true) return true;
  if (!!provider.byok && provider.streaming === true) return true;
  if (!provider.id || !STREAMING_STT_PROVIDER_IDS.includes(provider.id)) {
    return false;
  }
  const storedModel = getSttVariable(variables, "model");
  const model = storedModel
    ? getSttModelDefinition(provider.id, storedModel)
    : getDefaultSttModel(provider.id);
  if (!model) return false;
  return !!model.streamingProtocol;
};
