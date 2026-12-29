import type { Message, TYPE_PROVIDER } from "@/types";
import {
  AiGatewayError,
  chatCancel,
  chatStart,
  type AiInvoke,
  type ChatChannelSink,
  type ChatMessage,
} from "@/lib/rust/ai";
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
  /** Injectable Tauri invoke seam used by the guard scripts. */
  invokeImpl?: AiInvoke;
  /** Injectable Channel sink used by the guard scripts. */
  createChannel?: () => ChatChannelSink;
}): AsyncIterable<string> {
  const {
    provider,
    selectedProvider,
    systemPrompt,
    history = [],
    userMessage,
    imagesBase64 = [],
    signal,
    invokeImpl,
    createChannel,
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

  if (!userMessage) {
    throw new Error("User message is required");
  }
  if (
    imagesBase64.length > 0 &&
    (provider.supportsImages === false ||
      !(provider.curl ?? "").includes("{{IMAGE}}"))
  ) {
    throw new Error(
      `Provider ${provider?.id ?? "unknown"} does not support image input`
    );
  }

  const providerId = selectedProvider.provider || provider.id || "";
  if (!providerId) {
    throw new Error(`Provider not provided`);
  }

  // Provider variable names are case-insensitive in the template renderer;
  // normalize stored lowercase map keys to the uppercase placeholder names.
  const variables: Record<string, string> = {};
  for (const [key, value] of Object.entries(selectedProvider.variables ?? {})) {
    if (typeof value === "string") variables[key.toUpperCase()] = value;
  }

  const historyMessages: ChatMessage[] = history.map((message) => ({
    role: String(message.role ?? "user"),
    content:
      typeof message.content === "string"
        ? message.content
        : (message.content as ChatMessage["content"]),
  }));

  let handle;
  try {
    handle = await chatStart(
      {
        providerId,
        variables,
        // Composition already happened above (rawSystemPrompt respected);
        // keep the gateway from composing the settings prompt a second time.
        baseSystemPrompt: enhancedSystemPrompt,
        userText: userMessage,
        history: historyMessages,
        images: imagesBase64,
        rawSystemPrompt: true,
        streaming: provider.streaming,
      },
      { invokeImpl, createChannel }
    );
  } catch (error) {
    throw error instanceof Error ? error : new Error(String(error));
  }

  let cancelled = false;
  const cancel = () => {
    if (cancelled) return;
    cancelled = true;
    void chatCancel(handle.requestId, invokeImpl).catch(() => undefined);
  };
  if (signal) {
    if (signal.aborted) {
      cancel();
      return;
    }
    signal.addEventListener("abort", cancel, { once: true });
  }

  try {
    for await (const delta of handle.text()) {
      if (signal?.aborted || cancelled) {
        cancel();
        return;
      }
      yield delta;
    }
  } catch (error) {
    if (
      error instanceof AiGatewayError &&
      (error.code === "cancelled" || cancelled || signal?.aborted)
    ) {
      return;
    }
    throw error instanceof Error ? error : new Error(String(error));
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}
