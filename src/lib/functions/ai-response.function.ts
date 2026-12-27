import {
  buildDynamicMessages,
  deepVariableReplacer,
  extractVariables,
  getByPath,
  getStreamingContent,
} from "./common.function.ts";
import type { Message, TYPE_PROVIDER } from "@/types";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import curl2Json from "@bany/curl-to-json";
// The composition lives in its own module (pure composer + storage-reading
// wrapper) so the context-freshness guard drives the REAL function: personal
// context first, then the base prompt, then the response style (length +
// language), then markdown rules — all values read at REQUEST time.
import { buildEnhancedSystemPrompt } from "../system-prompt-builder.ts";

export async function* fetchAIResponse(params: {
  provider: TYPE_PROVIDER | undefined;
  selectedProvider: {
    provider: string;
    variables: Record<string, string>;
  };
  systemPrompt?: string;
  history?: Message[];
  userMessage: string;
  imagesBase64?: string[];
  signal?: AbortSignal;
  /** Skip personal context + response-style composition (used by the
   * dashboard's vision probe so a capability test sends no extra user context). */
  rawSystemPrompt?: boolean;
  /**
   * The HTTP client to use. Defaults to the Tauri client for http(s) URLs (see
   * the fetch-selection note below); injectable so the check script can drive
   * the real streaming and error handling with no network.
   */
  fetchImpl?: typeof globalThis.fetch;
}): AsyncIterable<string> {
  try {
    const {
      provider,
      selectedProvider,
      systemPrompt,
      history = [],
      userMessage,
      imagesBase64 = [],
      signal,
      fetchImpl,
      rawSystemPrompt,
    } = params;

    // Check if already aborted
    if (signal?.aborted) {
      return;
    }

    const enhancedSystemPrompt = rawSystemPrompt
      ? systemPrompt || ""
      : buildEnhancedSystemPrompt(systemPrompt);

    if (!provider) {
      throw new Error(`Provider not provided`);
    }
    if (!selectedProvider) {
      throw new Error(`Selected provider not provided`);
    }

    let curlJson;
    try {
      curlJson = curl2Json(provider.curl);
    } catch (error) {
      throw new Error(
        `Failed to parse curl: ${
          error instanceof Error ? error.message : "Unknown error"
        }`
      );
    }

    const extractedVariables = extractVariables(provider.curl);
    const requiredVars = extractedVariables.filter(
      ({ key }) => key !== "SYSTEM_PROMPT" && key !== "TEXT" && key !== "IMAGE"
    );
    for (const { key } of requiredVars) {
      if (
        !selectedProvider.variables?.[key] ||
        selectedProvider.variables[key].trim() === ""
      ) {
        throw new Error(
          `Missing required variable: ${key}. Please configure it in settings.`
        );
      }
    }

    if (!userMessage) {
      throw new Error("User message is required");
    }
    if (
      imagesBase64.length > 0 &&
      (provider.supportsImages === false || !provider.curl.includes("{{IMAGE}}"))
    ) {
      throw new Error(
        `Provider ${provider?.id ?? "unknown"} does not support image input`
      );
    }

    let bodyObj: any = curlJson.data
      ? JSON.parse(JSON.stringify(curlJson.data))
      : {};

    // Provider variables + the system prompt are substituted into the request
    // TEMPLATE first. Conversation content (history, user text, images) is
    // inserted AFTER substitution and is data: it is never scanned for
    // {{...}} placeholders. Content placeholders stay reserved for insertion.
    const contentPlaceholders = new Set(["TEXT", "IMAGE", "AUDIO"]);
    const allVariables: Record<string, string> = {
      ...Object.fromEntries(
        Object.entries(selectedProvider.variables)
          .filter(([key]) => !contentPlaceholders.has(key.toUpperCase()))
          .map(([key, value]) => [key.toUpperCase(), value])
      ),
      SYSTEM_PROMPT: enhancedSystemPrompt || "",
    };

    // Disambiguate BEFORE variable substitution: a system prompt that itself
    // contains `{{TEXT}}`/`{{IMAGE}}` must not turn the system message into the
    // user-content template slot.
    const messagesKey = Object.keys(bodyObj).find((key) =>
      ["messages", "contents", "conversation", "history"].includes(key)
    );
    const originalMessages =
      messagesKey && Array.isArray(bodyObj[messagesKey])
        ? bodyObj[messagesKey]
        : null;
    const userMessageTemplateIndex = originalMessages
      ? originalMessages.findIndex((m: any) =>
          JSON.stringify(m).includes("{{TEXT}}")
        )
      : -1;

    bodyObj = deepVariableReplacer(bodyObj, allVariables);
    const url = deepVariableReplacer(curlJson.url || "", allVariables);
    const headers: Record<string, string> = deepVariableReplacer(
      curlJson.header || {},
      allVariables
    );
    headers["Content-Type"] = "application/json";

    if (messagesKey && Array.isArray(bodyObj[messagesKey])) {
      const finalMessages = buildDynamicMessages(
        bodyObj[messagesKey],
        history,
        userMessage,
        imagesBase64,
        userMessageTemplateIndex
      );
      bodyObj[messagesKey] = finalMessages;
    }

    if (provider?.streaming) {
      if (typeof bodyObj === "object" && bodyObj !== null) {
        const streamKey = Object.keys(bodyObj).find(
          (k) => k.toLowerCase() === "stream"
        );
        if (streamKey) {
          bodyObj[streamKey] = true;
        } else {
          bodyObj.stream = true;
        }
      }
    }

    // The Tauri HTTP client runs the request in Rust, outside the WebView's CORS
    // enforcement. The old ternary (`url.includes("http") ? fetch : tauriFetch`)
    // sent every real provider URL (all https://) through the browser client
    // instead, so the granted `http:default` capability went unused and the
    // calls were subject to CORS (R4). Streaming is unaffected: the plugin
    // exposes the body as a `ReadableStream`.
    const fetchFunction =
      fetchImpl ?? (url?.includes("http") ? tauriFetch : fetch);

    let response;
    try {
      response = await fetchFunction(url, {
        method: curlJson.method || "POST",
        headers,
        body: curlJson.method === "GET" ? undefined : JSON.stringify(bodyObj),
        signal,
      });
    } catch (fetchError) {
      // Check if aborted
      if (
        signal?.aborted ||
        (fetchError instanceof Error && fetchError.name === "AbortError")
      ) {
        return; // Silently return on abort
      }
      // THROW, never yield. An error string in the content stream is
      // indistinguishable from a token, so every caller concatenated it into the
      // assistant's answer, persisted it, and re-sent it as history (R4).
      throw new Error(
        `Network error during API request: ${
          fetchError instanceof Error ? fetchError.message : "Unknown error"
        }`
      );
    }

    if (!response.ok) {
      let errorText = "";
      try {
        errorText = await response.text();
      } catch {}
      throw new Error(
        `API request failed: ${response.status} ${response.statusText}${
          errorText ? ` - ${errorText}` : ""
        }`
      );
    }

    if (!provider?.streaming) {
      let json;
      try {
        json = await response.json();
      } catch (parseError) {
        throw new Error(
          `Failed to parse non-streaming response: ${
            parseError instanceof Error ? parseError.message : "Unknown error"
          }`
        );
      }
      const content =
        getByPath(json, provider?.responseContentPath || "") || "";
      yield content;
      return;
    }

    if (!response.body) {
      throw new Error("Streaming not supported or response body missing");
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const contentPath = provider?.responseContentPath || "";
    let buffer = "";
    let pendingData: string[] = [];

    const tryParseData = (
      payload: string
    ): { valid: boolean; deltas: string[] } => {
      const trimmed = payload.trim();
      if (!trimmed) return { valid: false, deltas: [] };
      if (trimmed === "[DONE]") return { valid: true, deltas: [] };
      try {
        const parsed = JSON.parse(trimmed);
        const delta = getStreamingContent(parsed, contentPath);
        return { valid: true, deltas: delta ? [delta] : [] };
      } catch {
        return { valid: false, deltas: [] };
      }
    };

    const dispatchPending = (): string[] => {
      if (pendingData.length === 0) return [];
      const joined = pendingData.join("\n");
      pendingData = [];
      const whole = tryParseData(joined);
      if (whole.valid) return whole.deltas;
      // Some providers send one complete JSON object per data: line without
      // blank-line separators; keep those tokens instead of dropping them.
      const deltas: string[] = [];
      for (const line of joined.split("\n")) {
        const part = tryParseData(line);
        if (part.valid) deltas.push(...part.deltas);
      }
      return deltas;
    };

    const consumeLine = (rawLine: string): string[] => {
      const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
      if (line === "") return dispatchPending();
      if (line.startsWith("data:")) {
        let data = line.slice(5);
        if (data.startsWith(" ")) data = data.slice(1);
        pendingData.push(data);
        // Emit as soon as the accumulated data is valid JSON: single-line
        // events stream token-by-token without waiting for a blank line, and
        // multiline data fields accumulate until they form valid JSON.
        const attempt = tryParseData(pendingData.join("\n"));
        if (attempt.valid) {
          pendingData = [];
          return attempt.deltas;
        }
      }
      return [];
    };

    const consumeBuffer = (flush: boolean): string[] => {
      const deltas: string[] = [];
      let newlineIndex: number;
      while ((newlineIndex = buffer.indexOf("\n")) !== -1) {
        const rawLine = buffer.slice(0, newlineIndex);
        buffer = buffer.slice(newlineIndex + 1);
        deltas.push(...consumeLine(rawLine));
      }
      if (flush) {
        if (buffer.length > 0) {
          deltas.push(...consumeLine(buffer));
          buffer = "";
        }
        deltas.push(...dispatchPending());
      }
      return deltas;
    };

    while (true) {
      // Check if aborted
      if (signal?.aborted) {
        reader.cancel();
        return;
      }

      let readResult;
      try {
        readResult = await reader.read();
      } catch (readError) {
        // Check if aborted
        if (
          signal?.aborted ||
          (readError instanceof Error && readError.name === "AbortError")
        ) {
          return; // Silently return on abort
        }
        throw new Error(
          `Error reading stream: ${
            readError instanceof Error ? readError.message : "Unknown error"
          }`
        );
      }
      const { done, value } = readResult;
      if (done) {
        // Flush incomplete UTF-8, the final buffered line and any pending
        // multiline/event data that lacked a trailing newline/blank line.
        buffer += decoder.decode();
        for (const delta of consumeBuffer(true)) yield delta;
        break;
      }

      // Check if aborted before processing
      if (signal?.aborted) {
        reader.cancel();
        return;
      }

      buffer += decoder.decode(value, { stream: true });
      for (const delta of consumeBuffer(false)) yield delta;
    }
  } catch (error) {
    throw new Error(
      `Error in fetchAIResponse: ${
        error instanceof Error ? error.message : "Unknown error"
      }`
    );
  }
}
