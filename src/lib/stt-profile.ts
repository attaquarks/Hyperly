/**
 * Mapping between the dashboard's STT provider view-model and the Rust STT
 * provider store (STT02 slice 2b). Pure (no Tauri import) so guards can drive
 * it under Node.
 *
 * Secrets are never part of a saved row: the key is sent once to
 * `stt_provider_save` (which writes it to the OS credential store) and the
 * detail view carries only `secretMask`. Only non-secret profile fields and
 * variables are persisted in `__stt_batch` / `__stt_stream` variables.
 */
import curl2Json from "@bany/curl-to-json";
import { SPEECH_TO_TEXT_PROVIDERS } from "../config/stt.constants.ts";
import {
  STT_VARIABLE_KEYS,
  getDefaultSttModel,
  getSttModelDefinition,
} from "../config/stt.models.ts";
import type { CustomSttBatchSettings, CustomSttStreamSettings, TYPE_PROVIDER } from "@/types";
import { filterSecretVariables, isSecretVariableKey } from "./secret-variables.ts";
import { getSttVariable, resolveSttSelection } from "./stt-request.ts";
import type {
  SttBatchProfileInput,
  SttProviderSaveInput,
  SttStreamDraft,
} from "./rust/stt.ts";
import type { ProviderDetail } from "./rust/providers.ts";

export const STT_BATCH_VAR_KEY = "__stt_batch";
export const STT_STREAM_VAR_KEY = "__stt_stream";
export const STT_AUTO_DETECT_VAR_KEY = "__stt_auto_detect_language";

const internalKeys = new Set([
  STT_BATCH_VAR_KEY,
  STT_STREAM_VAR_KEY,
  STT_AUTO_DETECT_VAR_KEY,
]);

export const DEFAULT_STT_STREAM_SETTINGS: CustomSttStreamSettings = {
  enabled: true,
  url: "",
  apiKey: "",
  model: "",
  authType: "header",
  authHeader: "Authorization",
  authPrefix: "Bearer",
  queryParams: "",
  extraHeaders: "",
  audioEncoding: "pcm_s16le",
  sampleRate: 16000,
  frameType: "binary",
  audioTemplate: '{"audio":"{{AUDIO_BASE64}}"}',
  initMessage: "",
  initAfterMarker: "",
  startMessage: "",
  commitMessage: "",
  waitForReady: false,
  readyMarker: "setupComplete",
  partialAccumulate: false,
  partialEventField: "event",
  partialEventValue: "",
  partialTextPath: "",
  finalEventField: "event",
  finalEventValue: "",
  finalTextPath: "text",
  errorTextPath: "",
};

export const DEFAULT_STT_BATCH_SETTINGS: CustomSttBatchSettings = {
  enabled: false,
  url: "",
  apiKey: "",
  model: "",
  authType: "header",
  authHeader: "Authorization",
  authPrefix: "Bearer",
  queryParams: "",
  extraHeaders: "",
  bodyType: "multipart",
  audioField: "file",
  extraFields: "",
  jsonTemplate: '{"model":"{{MODEL}}","audio":"{{AUDIO_BASE64}}"}',
  responseType: "text",
  responseTextPath: "text",
};

export interface ParsedSttRow {
  batch: SttBatchProfileInput | null;
  stream: SttStreamDraft | null;
  autoDetect: boolean | undefined;
  topLevel: Record<string, string>;
}

const parseJsonObject = <T>(raw: unknown): T | null => {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as T)
      : null;
  } catch {
    return null;
  }
};

export const parseSttRow = (
  variables: Record<string, string> | undefined
): ParsedSttRow => {
  const source = variables ?? {};
  const topLevel = filterSecretVariables(
    Object.fromEntries(
      Object.entries(source).filter(([key]) => !internalKeys.has(key))
    )
  );
  const autoRaw = source[STT_AUTO_DETECT_VAR_KEY];
  return {
    batch: parseJsonObject<SttBatchProfileInput>(source[STT_BATCH_VAR_KEY]),
    stream: parseJsonObject<SttStreamDraft>(source[STT_STREAM_VAR_KEY]),
    autoDetect:
      autoRaw === "true" ? true : autoRaw === "false" ? false : undefined,
    topLevel,
  };
};

export const isMaskedSecretValue = (value: string | undefined): boolean =>
  typeof value === "string" && value.includes("*");

const normalizeKey = (name: string): string =>
  name.trim().toUpperCase().replace(/[-\s]+/g, "_");

const isApiKeyName = (name: string): boolean => {
  const key = normalizeKey(name);
  return key === "API_KEY" || key === "APIKEY" || key === "KEY";
};

export const splitSttVariables = (
  variables: Record<string, string>
): { variables: Record<string, string>; apiKey?: string } => {
  let apiKey: string | undefined;
  for (const [name, value] of Object.entries(variables ?? {})) {
    if (typeof value !== "string" || !isSecretVariableKey(name)) continue;
    if (!isApiKeyName(name)) continue;
    const trimmed = value.trim();
    if (trimmed && !isMaskedSecretValue(trimmed)) apiKey = trimmed;
  }
  return {
    variables: filterSecretVariables(variables ?? {}),
    apiKey,
  };
};

const builtinProviderIds = new Set(
  SPEECH_TO_TEXT_PROVIDERS.map((provider) => provider.id)
);

/** Variables shown/edited for the selected STT provider, derived from a row. */
export const sttVariablesFromDetail = (
  detail: ProviderDetail
): Record<string, string> => {
  const parsed = parseSttRow(detail.variables);
  const variables: Record<string, string> = { ...parsed.topLevel };
  const { batch, stream, autoDetect } = parsed;
  const isBuiltin = builtinProviderIds.has(detail.id);
  const modelId =
    stream?.model?.trim() ||
    batch?.model?.trim() ||
    getSttVariable(variables, STT_VARIABLE_KEYS.model) ||
    (isBuiltin ? getDefaultSttModel(detail.id)?.id ?? "" : "");
  if (modelId) variables[STT_VARIABLE_KEYS.model] = modelId;

  const modelDef = isBuiltin
    ? getSttModelDefinition(detail.id, modelId) ?? getDefaultSttModel(detail.id)
    : undefined;
  const protocol = stream?.protocol ?? "";

  if (stream) {
    const language = (stream.language ?? "").trim();
    if (protocol === "deepgram" || detail.id === "deepgram-stt") {
      const isAuto = !language || language === "multi";
      variables[STT_VARIABLE_KEYS.languageMode] = isAuto ? "auto" : "single";
      variables[STT_VARIABLE_KEYS.language] = isAuto ? "" : language;
    } else if (language) {
      variables[STT_VARIABLE_KEYS.languageMode] = "single";
      variables[STT_VARIABLE_KEYS.language] = language;
    } else if (
      parsed.autoDetect === false ||
      (modelDef && !modelDef.languageModes.includes("auto"))
    ) {
      variables[STT_VARIABLE_KEYS.languageMode] = "single";
      variables[STT_VARIABLE_KEYS.language] =
        modelDef?.defaultLanguage ?? modelDef?.languages[0] ?? "";
    } else {
      variables[STT_VARIABLE_KEYS.languageMode] = "auto";
      variables[STT_VARIABLE_KEYS.language] = "";
    }
    if (stream.prompt) variables.prompt = stream.prompt;
  } else if (batch) {
    const language = (batch.language ?? "").trim();
    const supportsAuto = autoDetect ?? true;
    if (language) {
      variables[STT_VARIABLE_KEYS.languageMode] = "single";
      variables[STT_VARIABLE_KEYS.language] = language;
    } else {
      const mode =
        !supportsAuto || (modelDef && !modelDef.languageModes.includes("auto"))
          ? "single"
          : (modelDef?.defaultMode ?? "auto");
      variables[STT_VARIABLE_KEYS.languageMode] = mode;
      variables[STT_VARIABLE_KEYS.language] =
        mode === "single"
          ? modelDef?.defaultLanguage ?? modelDef?.languages[0] ?? ""
          : "";
    }
    if (batch.prompt) variables.prompt = batch.prompt;
  } else if (isBuiltin && modelDef) {
    const storedMode = getSttVariable(
      variables,
      STT_VARIABLE_KEYS.languageMode
    );
    const mode =
      storedMode === "single" || storedMode === "auto"
        ? storedMode
        : modelDef.defaultMode;
    const storedLanguage = getSttVariable(variables, STT_VARIABLE_KEYS.language);
    variables[STT_VARIABLE_KEYS.languageMode] = mode;
    variables[STT_VARIABLE_KEYS.language] =
      mode === "single"
        ? storedLanguage ||
          modelDef.defaultLanguage ||
          modelDef.languages[0] ||
          ""
        : "";
  }

  if (detail.hasSecret && detail.secretMask) {
    variables.api_key = detail.secretMask;
  }
  return variables;
};

const profileEnabled = (profile: SttBatchProfileInput | null): boolean =>
  Boolean(
    profile &&
      (profile.url?.trim() ||
        profile.jsonTemplate?.trim() ||
        profile.model?.trim())
  );

/** Convert a Rust provider detail into the dashboard's STT record shape. */
export const detailToSttProvider = (detail: ProviderDetail): TYPE_PROVIDER => {
  const parsed = parseSttRow(detail.variables);
  const builtin = SPEECH_TO_TEXT_PROVIDERS.find((p) => p.id === detail.id);
  if (builtin) {
    return {
      ...builtin,
      isCustom: false,
      hasSecret: detail.hasSecret,
      secretMask: detail.secretMask,
      needsReentry: detail.needsReentry,
      sttVariables: sttVariablesFromDetail(detail),
    };
  }

  const record: TYPE_PROVIDER = {
    id: detail.id,
    name: detail.name || detail.id,
    isCustom: true,
    curl: "",
    responseContentPath: parsed.batch?.responseTextPath || "text",
    streaming: detail.streaming,
    hasSecret: detail.hasSecret,
    secretMask: detail.secretMask,
    needsReentry: detail.needsReentry,
    sttVariables: sttVariablesFromDetail(detail),
    customStt: undefined,
  };

  if (parsed.stream) {
    const protocol = parsed.stream.protocol ?? "custom";
    if (protocol === "custom") {
      const custom = parsed.stream.custom;
      record.customStt = {
        ...record.customStt,
        autoDetectLanguage: parsed.autoDetect ?? false,
        streaming: {
          ...DEFAULT_STT_STREAM_SETTINGS,
          enabled: true,
          url: parsed.stream.baseUrl ?? "",
          apiKey: "",
          model: parsed.stream.model ?? "",
          authType: (custom?.authType as CustomSttStreamSettings["authType"]) ??
            DEFAULT_STT_STREAM_SETTINGS.authType,
          authHeader: custom?.authHeader ?? DEFAULT_STT_STREAM_SETTINGS.authHeader,
          authPrefix: custom?.authPrefix ?? DEFAULT_STT_STREAM_SETTINGS.authPrefix,
          queryParams: custom?.queryParams ?? "",
          extraHeaders: custom?.extraHeaders ?? "",
          audioEncoding: (custom?.audioEncoding as CustomSttStreamSettings["audioEncoding"]) ??
            DEFAULT_STT_STREAM_SETTINGS.audioEncoding,
          sampleRate: (custom?.sampleRate as CustomSttStreamSettings["sampleRate"]) ??
            DEFAULT_STT_STREAM_SETTINGS.sampleRate,
          frameType: (custom?.frameType as CustomSttStreamSettings["frameType"]) ??
            DEFAULT_STT_STREAM_SETTINGS.frameType,
          audioTemplate: custom?.audioTemplate ?? DEFAULT_STT_STREAM_SETTINGS.audioTemplate,
          initMessage: custom?.initMessage ?? "",
          initAfterMarker: custom?.initAfterMarker ?? "",
          startMessage: custom?.startMessage ?? "",
          commitMessage: custom?.commitMessage ?? "",
          waitForReady: custom?.waitForReady ?? false,
          readyMarker: custom?.readyMarker ?? DEFAULT_STT_STREAM_SETTINGS.readyMarker,
          partialAccumulate: custom?.partialAccumulate ?? false,
          partialEventField: custom?.partialEventField ?? DEFAULT_STT_STREAM_SETTINGS.partialEventField,
          partialEventValue: custom?.partialEventValue ?? "",
          partialTextPath: custom?.partialTextPath ?? "",
          finalEventField: custom?.finalEventField ?? DEFAULT_STT_STREAM_SETTINGS.finalEventField,
          finalEventValue: custom?.finalEventValue ?? "",
          finalTextPath: custom?.finalTextPath ?? DEFAULT_STT_STREAM_SETTINGS.finalTextPath,
          errorTextPath: custom?.errorTextPath ?? "",
        },
      };
    } else {
      record.byok = {
        baseUrl: parsed.stream.baseUrl ?? "",
        apiKey: "",
        model: parsed.stream.model ?? "",
        protocol: protocol as NonNullable<TYPE_PROVIDER["byok"]>["protocol"],
        autoDetectLanguage: parsed.autoDetect ?? false,
      };
      record.streaming = true;
    }
  }

  if (parsed.batch && profileEnabled(parsed.batch)) {
    const batch = parsed.batch;
    record.responseContentPath = batch.responseTextPath || "text";
    record.customStt = {
      ...(record.customStt ?? {}),
      autoDetectLanguage:
        record.customStt?.autoDetectLanguage ?? parsed.autoDetect ?? false,
      batch: {
        ...DEFAULT_STT_BATCH_SETTINGS,
        enabled: true,
        url: batch.url ?? "",
        apiKey: "",
        model: batch.model ?? "",
        authType: (batch.authType as CustomSttBatchSettings["authType"]) ??
          DEFAULT_STT_BATCH_SETTINGS.authType,
        authHeader: batch.authHeader ?? DEFAULT_STT_BATCH_SETTINGS.authHeader,
        authPrefix: batch.authPrefix ?? DEFAULT_STT_BATCH_SETTINGS.authPrefix,
        queryParams: batch.queryParams ?? "",
        extraHeaders: batch.extraHeaders ?? "",
        bodyType: (batch.bodyType as CustomSttBatchSettings["bodyType"]) ??
          DEFAULT_STT_BATCH_SETTINGS.bodyType,
        audioField: batch.audioField ?? DEFAULT_STT_BATCH_SETTINGS.audioField,
        extraFields: batch.extraFields ?? "",
        jsonTemplate: batch.jsonTemplate ?? "",
        responseType: (batch.responseType as CustomSttBatchSettings["responseType"]) ??
          DEFAULT_STT_BATCH_SETTINGS.responseType,
        responseTextPath: batch.responseTextPath ?? "text",
      },
    };
  }
  return record;
};

const substitutePlaceholders = (
  input: string,
  vars: Record<string, string>
): string =>
  input.replace(/\{\{([A-Za-z0-9_]+)\}\}/g, (match, name: string) => {
    const value =
      vars[name] ?? vars[name.toUpperCase()] ?? vars[name.toLowerCase()];
    return value === undefined ? match : value;
  });

const substituteJson = (
  value: unknown,
  vars: Record<string, string>
): unknown => {
  if (typeof value === "string") {
    return substitutePlaceholders(value, vars).replace(
      /\{\{AUDIO\}\}/g,
      "{{AUDIO_BASE64}}"
    );
  }
  if (Array.isArray(value)) return value.map((item) => substituteJson(item, vars));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, val]) => [
        key,
        substituteJson(val, vars),
      ])
    );
  }
  return value;
};

const isCredentialParam = (name: string): boolean => {
  const lower = name.trim().toLowerCase();
  return (
    lower === "key" ||
    lower === "api_key" ||
    lower === "apikey" ||
    lower === "api-key" ||
    lower === "auth" ||
    lower === "authorization" ||
    lower === "token" ||
    lower === "access_token" ||
    lower === "password" ||
    lower === "secret" ||
    lower.endsWith("_key") ||
    lower.endsWith("-key") ||
    lower.endsWith("_token") ||
    lower.endsWith("-token") ||
    lower.includes("subscription")
  );
};

const normalizeHeader = (name: string): string =>
  name.trim().toUpperCase().replace(/[-_]/g, "");

/**
 * Convert a legacy curl-template custom STT provider into the structured Rust
 * batch profile. Fixes deferred m/33 notes: skips empty/header form fields,
 * falls back to curl params when no raw http(s) URL is present, and strips a
 * query-auth key out of the stored URL into the structured auth fields.
 */
export const buildCurlBatchProfile = (
  provider: TYPE_PROVIDER,
  variables: Record<string, string>
): SttBatchProfileInput => {
  const curl = provider.curl || "";
  let curlJson: any = {};
  try {
    curlJson = curl2Json(curl);
  } catch {
    curlJson = {};
  }
  const allVars: Record<string, string> = Object.fromEntries(
    Object.entries(variables).map(([key, value]) => [key.toUpperCase(), value])
  );
  allVars.AUDIO_BASE64 = "{{AUDIO_BASE64}}";
  const rawUrlMatch = curl.match(/https?:\/\/[^\s"'\\]+/);
  let url = substitutePlaceholders(curlJson.url || "", allVars);
  if (rawUrlMatch) url = substitutePlaceholders(rawUrlMatch[0], allVars);

  let authType = "none";
  let authHeader = "";
  let authPrefix = "";
  let apiKey = "";

  // Query-auth keys stay out of the stored URL; keep them in the structured
  // auth fields so the key can move to the keychain and be redacted in errors.
  if (/^https?:\/\//i.test(url)) {
    try {
      const parsed = new URL(url);
      const credentialNames = Array.from(
        new Set(parsed.searchParams.keys())
      ).filter(isCredentialParam);
      for (const name of credentialNames) {
        const value = parsed.searchParams.get(name) ?? "";
        if (!apiKey && !isMaskedSecretValue(value) && value.trim()) {
          authType = "query";
          authHeader = name;
          apiKey = value.trim();
        }
        parsed.searchParams.delete(name);
      }
      url = parsed.toString();
    } catch {
      // Keep the substituted string; Rust URL validation will report it.
    }
  }

  if (!rawUrlMatch && curlJson.params && typeof curlJson.params === "object") {
    const params: Record<string, string> = {};
    for (const [key, value] of Object.entries(curlJson.params)) {
      let decoded = typeof value === "string" ? value : "";
      try {
        decoded = decodeURIComponent(decoded);
      } catch {
        // keep raw
      }
      const substituted = substitutePlaceholders(decoded, allVars);
      if (!isCredentialParam(key) && substituted.trim()) {
        params[key] = substituted;
      }
    }
    const queryString = new URLSearchParams(params).toString();
    if (queryString) {
      url += (url.includes("?") ? "&" : "?") + queryString;
    }
  }

  const extraHeaders: string[] = [];
  const headerKeys = new Set<string>();
  for (const [name, rawValue] of Object.entries(curlJson.header || {})) {
    const value = substitutePlaceholders(String(rawValue), allVars);
    headerKeys.add(normalizeHeader(name));
    const lower = name.toLowerCase();
    const credentialHeader =
      lower === "authorization" ||
      lower === "proxy-authorization" ||
      lower === "x-api-key" ||
      lower === "api-key" ||
      lower === "xi-api-key" ||
      lower === "api-subscription-key" ||
      lower === "x-goog-api-key" ||
      isCredentialParam(name);
    if (credentialHeader) {
      if (authType !== "query") {
        authType = "header";
        authHeader = name;
        const parts = value.split(/\s+/);
        if (parts.length > 1 && /^(bearer|token|basic|key)$/i.test(parts[0])) {
          authPrefix = parts[0];
          const rest = parts.slice(1).join(" ");
          apiKey = rest.includes("{{") ? "" : rest;
        } else {
          apiKey = value.includes("{{") ? "" : value;
        }
      }
    } else if (lower !== "content-type") {
      extraHeaders.push(`${name}: ${value}`);
    }
  }

  const language =
    getSttVariable(variables, STT_VARIABLE_KEYS.languageMode) === "single"
      ? getSttVariable(variables, STT_VARIABLE_KEYS.language)
      : "";
  const prompt =
    getSttVariable(variables, "prompt") || getSttVariable(variables, "stt_prompt");
  const profile: SttBatchProfileInput = {
    url,
    apiKey,
    model: getSttVariable(variables, "model"),
    authType,
    authHeader,
    authPrefix,
    extraHeaders: extraHeaders.join("; "),
    responseType: provider.responseContentPath ? "json" : "text",
    responseTextPath: provider.responseContentPath || "text",
    ...(language ? { language } : {}),
    ...(prompt ? { prompt } : {}),
  };

  const isForm = curl.includes("-F ") || curl.includes("--form");
  if (isForm) {
    profile.bodyType = "multipart";
    profile.audioField = "file";
    const fields: string[] = [];
    const form = curlJson.form;
    const entries: Array<[string, string]> = Array.isArray(form)
      ? form.map((item): [string, string] => {
          const text = String(item);
          const index = text.indexOf("=");
          return index >= 0
            ? [text.slice(0, index), text.slice(index + 1)]
            : [text, ""];
        })
      : form && typeof form === "object"
        ? Object.entries(form as Record<string, unknown>).map(([key, value]) => [
            key,
            String(value ?? ""),
          ])
        : [];
    for (const [key, raw] of entries) {
      const substituted = substitutePlaceholders(raw, allVars);
      if (raw.includes("{{AUDIO}}") || key === "file") {
        profile.audioField = key;
        continue;
      }
      if (!substituted.trim()) continue;
      if (headerKeys.has(normalizeHeader(key))) continue;
      fields.push(`${key}=${substituted}`);
    }
    if (!fields.some((field) => field.startsWith("model=")) && profile.model) {
      fields.push("model={{MODEL}}");
    }
    profile.extraFields = fields.join("; ");
  } else if (curl.includes("--data-binary")) {
    profile.bodyType = "binary";
  } else {
    profile.bodyType = "json";
    const bodyObj =
      curlJson.data && typeof curlJson.data === "object" ? curlJson.data : {};
    profile.jsonTemplate = JSON.stringify(
      substituteJson(bodyObj, allVars)
    ).replace(/"\{\{AUDIO_BASE64\}\}"/g, '"{{AUDIO_BASE64}}"');
  }
  return profile;
};

const buildByokBatchProfile = (
  provider: TYPE_PROVIDER,
  variables: Record<string, string>
): SttBatchProfileInput => {
  const byok = provider.byok!;
  const base = (byok.baseUrl || "").trim().replace(/\/+$/, "");
  const language =
    getSttVariable(variables, "stt_language_mode") === "single"
      ? getSttVariable(variables, "stt_language")
      : "";
  const fields = ["model={{MODEL}}"];
  if (language) fields.push(`language=${language}`);
  const prompt =
    getSttVariable(variables, "prompt") || getSttVariable(variables, "stt_prompt");
  return {
    url: `${base}/audio/transcriptions`,
    model: byok.model || getSttVariable(variables, "model"),
    authType: "header",
    authHeader: "Authorization",
    authPrefix: "Bearer",
    bodyType: "multipart",
    audioField: "file",
    extraFields: fields.join("; "),
    responseType: "json",
    responseTextPath: provider.responseContentPath || "text",
    ...(prompt ? { prompt } : {}),
  };
};

const buildCustomBatchProfile = (
  provider: TYPE_PROVIDER,
  variables: Record<string, string>
): SttBatchProfileInput => {
  const batch = provider.customStt?.batch;
  if (!batch?.enabled) return { url: "" };
  const language =
    getSttVariable(variables, "stt_language_mode") === "single"
      ? getSttVariable(variables, "stt_language")
      : "";
  return {
    url: batch.url,
    model: batch.model || getSttVariable(variables, "model"),
    authType: batch.authType,
    authHeader: batch.authHeader,
    authPrefix: batch.authPrefix,
    queryParams: batch.queryParams,
    extraHeaders: batch.extraHeaders,
    bodyType: batch.bodyType,
    audioField: batch.audioField,
    extraFields: batch.extraFields,
    jsonTemplate: batch.jsonTemplate,
    responseType: batch.responseType,
    responseTextPath: batch.responseTextPath,
    language,
    prompt: getSttVariable(variables, "prompt"),
  };
};

const buildCustomStreamDraft = (
  provider: TYPE_PROVIDER,
  variables: Record<string, string>,
  apiKey?: string
): SttStreamDraft | null => {
  const streaming = provider.customStt?.streaming;
  if (!streaming?.enabled) return null;
  const language =
    getSttVariable(variables, "stt_language_mode") === "single"
      ? getSttVariable(variables, "stt_language")
      : undefined;
  const customConfig = {
    authType: streaming.authType,
    authHeader: streaming.authHeader,
    authPrefix: streaming.authPrefix,
    queryParams: streaming.queryParams,
    extraHeaders: streaming.extraHeaders,
    audioEncoding: streaming.audioEncoding,
    sampleRate: streaming.sampleRate,
    frameType: streaming.frameType,
    audioTemplate: streaming.audioTemplate,
    initMessage: streaming.initMessage,
    initAfterMarker: streaming.initAfterMarker,
    startMessage: streaming.startMessage,
    commitMessage: streaming.commitMessage,
    waitForReady: streaming.waitForReady,
    readyMarker: streaming.readyMarker,
    partialAccumulate: streaming.partialAccumulate,
    partialEventField: streaming.partialEventField,
    partialEventValue: streaming.partialEventValue,
    partialTextPath: streaming.partialTextPath,
    finalEventField: streaming.finalEventField,
    finalEventValue: streaming.finalEventValue,
    finalTextPath: streaming.finalTextPath,
    errorTextPath: streaming.errorTextPath,
  };
  return {
    providerId: provider.id,
    protocol: "custom",
    baseUrl: streaming.url.trim(),
    ...(apiKey ? { apiKey } : {}),
    model: streaming.model.trim(),
    ...(language ? { language } : {}),
    ...(getSttVariable(variables, "prompt")
      ? { prompt: getSttVariable(variables, "prompt") }
      : {}),
    keywords: [],
    custom: customConfig,
  };
};

const buildBuiltinStreamDraft = (
  provider: TYPE_PROVIDER,
  variables: Record<string, string>,
  apiKey?: string
): SttStreamDraft | null => {
  const selection = resolveSttSelection(provider, variables);
  if (!selection.ok) return null;
  const model = selection.selection.model;
  const protocol = model.streamingProtocol;
  if (!protocol) return null;
  const baseUrl = provider.streamingBaseUrl;
  if (!baseUrl) return null;
  const language =
    selection.selection.languageMode === "single"
      ? selection.selection.language
      : protocol === "deepgram"
        ? "multi"
        : undefined;
  const prompt =
    getSttVariable(variables, "prompt") ||
    getSttVariable(variables, "stt_prompt");
  return {
    providerId: provider.id,
    protocol,
    baseUrl,
    ...(apiKey ? { apiKey } : {}),
    model: model.id,
    ...(language ? { language } : {}),
    ...(prompt ? { prompt } : {}),
    keywords: [],
    custom: null,
  };
};

const buildByokStreamDraft = (
  provider: TYPE_PROVIDER,
  variables: Record<string, string>,
  apiKey?: string
): SttStreamDraft | null => {
  const byok = provider.byok;
  if (!byok || provider.streaming !== true) return null;
  const language =
    getSttVariable(variables, "stt_language_mode") === "single"
      ? getSttVariable(variables, "stt_language")
      : undefined;
  return {
    providerId: provider.id,
    protocol: byok.protocol ?? "deepgram",
    baseUrl: byok.baseUrl,
    ...(apiKey ? { apiKey } : {}),
    model: byok.model || getSttVariable(variables, "model"),
    ...(language ? { language } : {}),
    keywords: [],
    custom: null,
  };
};

const originOf = (raw: string): string | null => {
  try {
    const url = new URL(raw.trim());
    return url.hostname ? url.origin : null;
  } catch {
    return null;
  }
};

/** Build the `stt_provider_save` payload from the dashboard record + vars. */
export const buildSttProviderSaveInput = (
  provider: TYPE_PROVIDER,
  variables: Record<string, string> = {}
): SttProviderSaveInput => {
  if (!provider.id || !provider.id.trim()) {
    throw new Error("STT provider id is required");
  }
  const split = splitSttVariables(variables);
  const nonSecret = split.variables;
  const apiKey =
    split.apiKey ||
    ([
      provider.customStt?.streaming?.apiKey,
      provider.customStt?.batch?.apiKey,
      provider.byok?.apiKey,
    ]
      .map((value) => (typeof value === "string" ? value.trim() : ""))
      .find((value) => value && !isMaskedSecretValue(value)) ??
      undefined);
  const isBuiltin = builtinProviderIds.has(provider.id);
  const builtinSelection = isBuiltin
    ? resolveSttSelection(provider, nonSecret)
    : null;
  const autoDetectLanguage = isBuiltin
    ? builtinSelection?.ok
      ? builtinSelection.selection.languageMode === "auto"
      : getSttVariable(nonSecret, STT_VARIABLE_KEYS.languageMode) === "auto"
    : provider.customStt?.autoDetectLanguage ??
      provider.byok?.autoDetectLanguage ??
      false;

  let profile: SttBatchProfileInput;
  let stream: SttStreamDraft | null = null;

  if (isBuiltin) {
    profile = provider.curl?.trim()
      ? buildCurlBatchProfile(provider, nonSecret)
      : { url: "", model: getSttVariable(nonSecret, "model") };
    stream = buildBuiltinStreamDraft(provider, nonSecret);
  } else if (provider.customStt) {
    profile = buildCustomBatchProfile(provider, nonSecret);
    stream = buildCustomStreamDraft(provider, nonSecret);
    if (!stream && provider.byok) {
      stream = buildByokStreamDraft(provider, nonSecret);
    }
  } else if (provider.byok) {
    profile = buildByokBatchProfile(provider, nonSecret);
    stream = buildByokStreamDraft(provider, nonSecret);
  } else {
    profile = buildCurlBatchProfile(provider, nonSecret);
  }

  if (profile.apiKey) profile.apiKey = "";
  if (stream?.apiKey) stream.apiKey = undefined;

  const profileUrl = profile.url?.trim() ?? "";
  const streamUrl = stream?.baseUrl?.trim() ?? "";
  if (profileUrl && streamUrl) {
    const a = originOf(profileUrl);
    const b = originOf(streamUrl);
    const normalized = (origin: string) =>
      origin.replace(/^wss:/, "https:").replace(/^ws:/, "http:");
    if (a && b && normalized(a) !== normalized(b)) {
      throw new Error(
        "Streaming and batch endpoints must share the same host/origin so one keychain secret can be bound safely."
      );
    }
  }
  if (apiKey) {
    if (profileUrl) profile.apiKey = apiKey;
    else if (stream) stream.apiKey = apiKey;
  }

  return {
    id: provider.id.trim(),
    name: (provider.name || provider.id).trim(),
    profile,
    stream,
    autoDetectLanguage,
  };
};

export const isBuiltinSttProviderId = (id: string | undefined): boolean =>
  Boolean(id && builtinProviderIds.has(id));
