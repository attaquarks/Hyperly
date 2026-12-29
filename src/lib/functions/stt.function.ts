import { blobToBase64 } from "./common.function.ts";
import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import type { TYPE_PROVIDER } from "@/types";
import curl2Json from "@bany/curl-to-json";
import { buildSttRequest, getSttVariable } from "../stt-request";
import { getSttProviderDefinition } from "../../config/stt.models";
import {
  sttTranscribeBatch,
  sttCancelBatch,
  type SttBatchProfileInput,
  type SttBatchRequest,
  type SttInvoke,
  type SttResult as RustSttResult,
} from "@/lib/rust/stt";

export type SttResult =
  | { status: "ok"; text: string }
  | { status: "empty" }
  | { status: "error"; message: string }
  | { status: "cancelled" };

export interface STTParams {
  provider: TYPE_PROVIDER | undefined;
  selectedProvider: {
    provider: string;
    variables: Record<string, string>;
  };
  audio: File | Blob;
  signal?: AbortSignal;
  invokeImpl?: SttInvoke;
}

const ok = (text: string): SttResult => ({ status: "ok", text });
const empty = (): SttResult => ({ status: "empty" });
const cancelled = (): SttResult => ({ status: "cancelled" });
const failed = (message: string): SttResult => ({ status: "error", message });
const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const substitutePlaceholders = (
  input: string,
  vars: Record<string, string>
): string =>
  input.replace(/\{\{([A-Za-z0-9_]+)\}\}/g, (match, name: string) => {
    const value = vars[name] ?? vars[name.toUpperCase()] ?? vars[name.toLowerCase()];
    return value === undefined ? match : value;
  });

const substituteJson = (value: unknown, vars: Record<string, string>): unknown => {
  if (typeof value === "string") {
    return substitutePlaceholders(value, vars).replace(/\{\{AUDIO\}\}/g, "{{AUDIO_BASE64}}");
  }
  if (Array.isArray(value)) return value.map((item) => substituteJson(item, vars));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, substituteJson(v, vars)])
    );
  }
  return value;
};

const buildCustomProfile = (
  provider: TYPE_PROVIDER,
  variables: Record<string, string>
): SttBatchProfileInput | null => {
  const batch = provider.customStt?.batch;
  if (!batch?.enabled) return null;
  return {
    url: batch.url,
    apiKey: batch.apiKey || getSttVariable(variables, "api_key"),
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
    language:
      getSttVariable(variables, "stt_language_mode") === "single"
        ? getSttVariable(variables, "stt_language")
        : "",
    prompt: getSttVariable(variables, "prompt"),
  };
};

const buildByokProfile = (
  provider: TYPE_PROVIDER,
  variables: Record<string, string>
): SttBatchProfileInput => {
  const byok = provider.byok!;
  const base = (byok.baseUrl || "").trim().replace(/\/+$/, "");
  const mode = getSttVariable(variables, "stt_language_mode");
  const language = mode === "single" ? getSttVariable(variables, "stt_language") : "";
  const fields = ["model={{MODEL}}"];
  if (language) fields.push(`language=${language}`);
  return {
    url: `${base}/audio/transcriptions`,
    apiKey: byok.apiKey || getSttVariable(variables, "api_key"),
    model: byok.model || getSttVariable(variables, "model"),
    authType: "header",
    authHeader: "Authorization",
    authPrefix: "Bearer",
    bodyType: "multipart",
    audioField: "file",
    extraFields: fields.join("; "),
    responseType: "json",
    responseTextPath: provider.responseContentPath || "text",
  };
};

const buildCurlProfile = (
  provider: TYPE_PROVIDER,
  variables: Record<string, string>
): SttBatchProfileInput => {
  const curl = provider.curl || "";
  const curlJson: any = curl2Json(curl);
  const allVars: Record<string, string> = Object.fromEntries(
    Object.entries(variables).map(([k, v]) => [k.toUpperCase(), v])
  );
  allVars.AUDIO_BASE64 = "{{AUDIO_BASE64}}";
  const rawUrlMatch = curl.match(/https?:\/\/[^\s"']+/);
  let url = substitutePlaceholders(curlJson.url || "", allVars);
  if (rawUrlMatch) url = substitutePlaceholders(rawUrlMatch[0], allVars);

  let authType = "none";
  let authHeader = "";
  let authPrefix = "";
  let apiKey = "";
  const extraHeaders: string[] = [];
  for (const [name, rawValue] of Object.entries(curlJson.header || {})) {
    const value = substitutePlaceholders(String(rawValue), allVars);
    if (/^(authorization|x-api-key|api-key)$/i.test(name)) {
      authType = "header";
      authHeader = name;
      const parts = value.split(/\s+/);
      if (parts.length > 1 && /^(bearer|token|basic|key)$/i.test(parts[0])) {
        authPrefix = parts[0];
        apiKey = parts.slice(1).join(" ");
      } else {
        apiKey = value;
      }
    } else if (!/^content-type$/i.test(name)) {
      extraHeaders.push(`${name}: ${value}`);
    }
  }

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
          const idx = text.indexOf("=");
          return idx >= 0 ? [text.slice(0, idx), text.slice(idx + 1)] : [text, ""];
        })
      : form && typeof form === "object"
        ? Object.entries(form as Record<string, unknown>).map(([k, v]) => [k, String(v ?? "")])
        : [];
    for (const [key, raw] of entries) {
      if (raw.includes("{{AUDIO}}") || key === "file") {
        profile.audioField = key;
      } else {
        fields.push(`${key}=${substitutePlaceholders(raw, allVars)}`);
      }
    }
    if (!fields.some((f) => f.startsWith("model=")) && profile.model) {
      fields.push("model={{MODEL}}");
    }
    profile.extraFields = fields.join("; ");
  } else if (curl.includes("--data-binary")) {
    profile.bodyType = "binary";
  } else {
    profile.bodyType = "json";
    profile.jsonTemplate = JSON.stringify(
      substituteJson(curlJson.data && typeof curlJson.data === "object" ? curlJson.data : {}, allVars)
    );
  }
  return profile;
};

export async function fetchSTT(params: STTParams): Promise<SttResult> {
  const { provider, selectedProvider, audio, signal, invokeImpl = tauriInvoke } = params;
  try {
    if (!provider) return failed("Provider not provided");
    if (!selectedProvider) return failed("Selected provider not provided");
    if (!audio) return failed("Audio file is required");
    if (signal?.aborted) return cancelled();

    const file = audio as File;
    if (typeof file.size === "number" && file.size === 0) {
      return failed("Audio file is empty");
    }

    const transliterate = async (text: string): Promise<string> => {
      try {
        const out = await invokeImpl("transliterate_hinglish", { text });
        return typeof out === "string" ? out : text;
      } catch {
        return text;
      }
    };

    const requestId = `stt-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const audioBase64 = await blobToBase64(audio);
    const customProfile = buildCustomProfile(provider, selectedProvider.variables);
    let request: SttBatchRequest;
    let transliterateOutput = true;

    if (customProfile) {
      request = { requestId, custom: customProfile, audioBase64, fileName: "audio.wav" };
      transliterateOutput = false;
    } else {
      const built = buildSttRequest(provider, selectedProvider.variables);
      if (!built.ok) return failed(built.error);
      if (getSttProviderDefinition(provider.id)) {
        const rustVariables: Record<string, string> = {
          ...selectedProvider.variables,
        };
        const prompt = getSttVariable(selectedProvider.variables, "stt_prompt");
        if (prompt) rustVariables.prompt = prompt;
        request = {
          requestId,
          providerId: provider.id,
          variables: rustVariables,
          audioBase64,
          fileName: "audio.wav",
        };
      } else {
        const profile = provider.byok
          ? buildByokProfile(provider, selectedProvider.variables)
          : buildCurlProfile(provider, selectedProvider.variables);
        request = { requestId, custom: profile, audioBase64, fileName: "audio.wav" };
      }
    }

    let aborted = false;
    const onAbort = () => {
      aborted = true;
      void sttCancelBatch(request.requestId || "", invokeImpl).catch(() => {});
    };
    if (signal) {
      if (signal.aborted) return cancelled();
      signal.addEventListener("abort", onAbort, { once: true });
    }

    let result: RustSttResult;
    try {
      result = await sttTranscribeBatch(request, invokeImpl);
    } catch (error) {
      if (aborted || signal?.aborted) return cancelled();
      return failed(messageOf(error));
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }

    if (aborted || signal?.aborted) return cancelled();
    if (result.status === "ok") {
      const text = result.text.trim();
      if (!text) return empty();
      return ok(transliterateOutput ? await transliterate(text) : text);
    }
    if (result.status === "empty") return empty();
    const message = result.message || "Transcription failed";
    if (/cancel/i.test(message)) return cancelled();
    return failed(message);
  } catch (error) {
    return failed(messageOf(error));
  }
}
