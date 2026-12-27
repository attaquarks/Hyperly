import curl2Json from "@bany/curl-to-json";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { MODEL_LIST_OVERRIDES } from "@/config";
import type { TYPE_PROVIDER } from "@/types";
import { deepVariableReplacer, getByPath } from "./common.function";

export type FetchModelsResult =
  | { status: "ok"; models: string[] }
  | { status: "unsupported" }
  | { status: "error"; message: string };

/**
 * Derives the model-list URL from a chat endpoint: `…/chat/completions` →
 * `…/models` (OpenAI-compatible), otherwise the last path segment is swapped
 * for `models` (e.g. Claude's `/v1/messages` → `/v1/models`).
 */
const deriveModelsUrl = (chatUrl: string): string | null => {
  if (!chatUrl) return null;
  if (chatUrl.includes("/chat/completions")) {
    return chatUrl.replace(/\/chat\/completions.*$/, "/models");
  }
  return chatUrl.replace(/\/[^/?]*(\?.*)?$/, "/models");
};

/**
 * Fetches the model list a provider exposes so the MODEL variable can be
 * picked from a dropdown instead of typed by hand. OpenAI-compatible
 * providers (built-in or custom) are covered by the default rule; providers
 * with a different shape carry an entry in MODEL_LIST_OVERRIDES, and a `null`
 * override means the provider has no list endpoint (`unsupported`).
 */
export type FetchModelsOptions = {
  /** Abort the request after this many ms (default 15 s). */
  timeoutMs?: number;
  /** Caller cancellation signal (e.g. component unmount). */
  signal?: AbortSignal;
  /** Injectable fetch for guards (defaults to Tauri fetch for http(s)). */
  fetchImpl?: typeof globalThis.fetch;
};

const DEFAULT_MODELS_TIMEOUT_MS = 15_000;

export const fetchProviderModels = async (
  provider: TYPE_PROVIDER,
  variables: Record<string, string>,
  options: FetchModelsOptions = {}
): Promise<FetchModelsResult> => {
  const override = provider.id ? MODEL_LIST_OVERRIDES[provider.id] : undefined;
  if (override === null) {
    return { status: "unsupported" };
  }

  let curlJson;
  try {
    curlJson = curl2Json(provider.curl);
  } catch {
    return {
      status: "error",
      message: "Could not parse the provider's curl command.",
    };
  }

  // Stored variables are keyed lowercase while placeholders are uppercase —
  // the same re-keying fetchAIResponse applies before substitution.
  const allVariables = Object.fromEntries(
    Object.entries(variables || {}).map(([key, value]) => [
      key.toUpperCase(),
      value,
    ])
  );
  const apiKeyEntry = Object.entries(variables || {}).find(
    ([key]) => key.toLowerCase() === "api_key"
  );
  const apiKey = (apiKeyEntry?.[1] ?? "").trim();

  // Reuse the provider curl's own headers so its auth scheme (Bearer,
  // x-api-key, …) carries over. Headers whose variables were never filled
  // are dropped, so a keyless local server sends no dangling
  // `Authorization: Bearer {{API_KEY}}`.
  const headers: Record<string, string> = deepVariableReplacer(
    curlJson.header || {},
    allVariables
  );
  for (const key of Object.keys(headers)) {
    if (typeof headers[key] === "string" && headers[key].includes("{{")) {
      delete headers[key];
    }
  }
  if (override?.apiKeyHeader) {
    // The override defines the auth header itself (e.g. Gemini's native
    // model list): drop the chat template's auth header so the key is sent
    // once, in the documented header, never in the URL query.
    for (const key of Object.keys(headers)) {
      if (
        ["authorization", "x-api-key", "api-key", "x-goog-api-key"].includes(
          key.toLowerCase()
        )
      ) {
        delete headers[key];
      }
    }
    if (apiKey) {
      headers[override.apiKeyHeader] = apiKey;
    }
  }

  const url = override
    ? override.url()
    : deriveModelsUrl(curlJson.url || "");
  if (!url) {
    return { status: "unsupported" };
  }

  const listPath = override?.listPath ?? "data";
  const idPath = override?.idPath ?? "id";

  const timeoutMs = options.timeoutMs ?? DEFAULT_MODELS_TIMEOUT_MS;
  const controller = new AbortController();
  let didTimeout = false;
  const timeoutId = setTimeout(() => {
    didTimeout = true;
    controller.abort();
  }, timeoutMs);
  const callerSignal = options.signal;
  const onCallerAbort = () => controller.abort();
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort();
    else callerSignal.addEventListener("abort", onCallerAbort, { once: true });
  }

  try {
    // Same fetch split as fetchAIResponse: the Tauri client for http(s) URLs, so
    // the request is issued from Rust and is not subject to the WebView's CORS
    // enforcement (R4).
    const fetchFunction =
      options.fetchImpl ?? (url.includes("http") ? tauriFetch : fetch);
    const response = await fetchFunction(url, {
      method: "GET",
      headers,
      signal: controller.signal,
    });
    if (!response.ok) {
      return {
        status: "error",
        message: `Model list request failed: ${response.status} ${response.statusText}`,
      };
    }

    const json = await response.json();
    const list = getByPath(json, listPath);
    if (!Array.isArray(list)) {
      return {
        status: "error",
        message: "The model list response had an unexpected shape.",
      };
    }

    let items = list;
    if (override?.filter) {
      const { path, includes } = override.filter;
      items = items.filter((item) => {
        const value = getByPath(item, path);
        return Array.isArray(value) && value.includes(includes);
      });
    }

    const models = items
      .map((item) => getByPath(item, idPath))
      .filter((id): id is string => typeof id === "string" && !!id)
      .map((id) =>
        override?.stripPrefix && id.startsWith(override.stripPrefix)
          ? id.slice(override.stripPrefix.length)
          : id
      );
    models.sort((a, b) => a.localeCompare(b));

    if (models.length === 0) {
      return { status: "error", message: "The provider returned no models." };
    }
    return { status: "ok", models };
  } catch (error) {
    if (didTimeout) {
      return {
        status: "error",
        message: `Model list request timed out after ${timeoutMs} ms.`,
      };
    }
    if (callerSignal?.aborted) {
      return {
        status: "error",
        message: "Model list request was cancelled.",
      };
    }
    return {
      status: "error",
      message: error instanceof Error ? error.message : "Unknown network error",
    };
  } finally {
    clearTimeout(timeoutId);
    callerSignal?.removeEventListener("abort", onCallerAbort);
  }
};
