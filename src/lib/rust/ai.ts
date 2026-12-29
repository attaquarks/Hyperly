/**
 * Typed Tauri-command wrappers for the Rust AI gateway (AI03 slice 1).
 *
 * Adapter only: existing fetchAIResponse/fetch-models call sites are not
 * switched yet. No UI/settings/provider storage is touched here.
 */
import { Channel, invoke } from "@tauri-apps/api/core";

export type ErrorCode =
  | "invalid_input"
  | "invalid_url"
  | "unsupported_scheme"
  | "user_info_not_allowed"
  | "host_not_allowed"
  | "insecure_http_not_allowed"
  | "redirect_rejected"
  | "invalid_template"
  | "missing_variable"
  | "invalid_header"
  | "json_invalid"
  | "json_path_not_found"
  | "response_too_large"
  | "missing_secret"
  | "secret_unavailable"
  | "network"
  | "timeout"
  | "provider_error"
  | "not_found"
  | "conflict"
  | "storage"
  | "cancelled"
  | "unauthorized"
  | "unavailable"
  | "internal";

export interface AiErrorPayload {
  code: ErrorCode;
  message: string;
}

/** Normalized error thrown by the AI gateway adapter. */
export class AiGatewayError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = "AiGatewayError";
    this.code = code;
  }
}

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue =
  | JsonPrimitive
  | JsonValue[]
  | { [key: string]: JsonValue };

/** Mirrors `hyperly_core::template::ChatMessage`. */
export interface ChatMessage {
  role: string;
  content: JsonValue;
}

/** Mirrors `hyperly_core::template::ProviderTemplate` (camelCase wire). */
export interface ProviderTemplate {
  method?: string;
  url: string;
  headers?: Record<string, string>;
  body?: JsonValue | null;
  responseContentPath?: string | null;
  streaming?: boolean;
}

/** Mirrors `ProviderTestInput` in `ai_commands.rs`. */
export interface ProviderTestInput {
  providerId?: string | null;
  template?: ProviderTemplate | null;
  variables?: Record<string, string>;
  apiKey?: string | null;
}

/** Mirrors `hyperly_core::ai::gateway::ChatRequest` (camelCase wire). */
export interface ChatRequest {
  providerId: string;
  variables?: Record<string, string>;
  baseSystemPrompt?: string;
  userText?: string;
  history?: ChatMessage[];
  images?: string[];
  rawSystemPrompt?: boolean;
  streaming?: boolean | null;
}

/** Mirrors `ChatEvent` (`#[serde(tag = "type", rename_all = "camelCase")]`). */
export type ChatEvent =
  | { type: "delta"; text: string }
  | { type: "done"; text: string }
  | { type: "error"; code: ErrorCode; message: string };

/** Minimal shape of Tauri's `Channel<ChatEvent>` (injectable for tests). */
export interface ChatChannelSink {
  onmessage: (event: ChatEvent) => void;
}

export interface ModelListResult {
  models: string[];
}

export interface ProviderTestResult {
  ok: boolean;
  models: string[];
  message: string;
}

export type VisionProbeStatus = "supported" | "unsupported" | "error";

export interface VisionProbeResult {
  status: VisionProbeStatus;
  ok: boolean;
  message: string;
}

/** Invokable seam (defaults to Tauri `invoke`). */
export type AiInvoke = (
  command: string,
  args?: Record<string, unknown>
) => Promise<unknown>;

export interface ChatStartOptions {
  invokeImpl?: AiInvoke;
  createChannel?: () => ChatChannelSink;
  onEvent?: (event: ChatEvent) => void;
}

export interface ChatStreamHandle {
  requestId: string;
  /** Raw typed events in index order (delta / done / error). */
  events: ChatEventStream;
  /** fetchAIResponse-compatible text generator: yields deltas, throws on error. */
  text: () => AsyncGenerator<string, void, void>;
}

export class ChatEventStream implements AsyncIterable<ChatEvent> {
  private readonly pending = new Map<number, ChatEvent>();
  private readonly ready: ChatEvent[] = [];
  private readonly waiters: Array<() => void> = [];
  private nextIndex = 0;
  private received = 0;
  private closed = false;

  /**
   * Push one event. `index` is optional; when supplied out-of-order events are
   * buffered and delivered strictly by ascending index (0,1,2,...).
   */
  push(event: ChatEvent, index?: number): void {
    const slot = index ?? this.received;
    this.received = Math.max(this.received, slot + 1);
    this.pending.set(slot, event);
    this.drain();
  }

  close(): void {
    this.closed = true;
    this.notify();
  }

  private drain(): void {
    while (this.pending.has(this.nextIndex)) {
      const event = this.pending.get(this.nextIndex) as ChatEvent;
      this.pending.delete(this.nextIndex);
      this.nextIndex += 1;
      this.ready.push(event);
      if (event.type === "done" || event.type === "error") {
        this.closed = true;
      }
    }
    this.notify();
  }

  private notify(): void {
    while (this.waiters.length > 0) {
      const resolve = this.waiters.shift();
      resolve?.();
    }
  }

  private async nextEvent(): Promise<ChatEvent | null> {
    while (true) {
      const queued = this.ready.shift();
      if (queued) return queued;
      if (this.closed) return null;
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
      });
    }
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<ChatEvent, void, void> {
    while (true) {
      const event = await this.nextEvent();
      if (!event) return;
      yield event;
      if (event.type === "done" || event.type === "error") return;
    }
  }

  /**
   * Async-iterable adapter compatible with `fetchAIResponse`: yields text
   * deltas, ends on `done`, and THROWS `AiGatewayError` on an `error` event
   * (errors are never yielded as content).
   */
  async *textStream(): AsyncGenerator<string, void, void> {
    for await (const event of this) {
      if (event.type === "delta") {
        if (event.text.length > 0) yield event.text;
      } else if (event.type === "done") {
        return;
      } else {
        throw new AiGatewayError(event.code, event.message);
      }
    }
  }
}

const ERROR_CODES: readonly ErrorCode[] = [
  "invalid_input",
  "invalid_url",
  "unsupported_scheme",
  "user_info_not_allowed",
  "host_not_allowed",
  "insecure_http_not_allowed",
  "redirect_rejected",
  "invalid_template",
  "missing_variable",
  "invalid_header",
  "json_invalid",
  "json_path_not_found",
  "response_too_large",
  "missing_secret",
  "secret_unavailable",
  "network",
  "timeout",
  "provider_error",
  "not_found",
  "conflict",
  "storage",
  "cancelled",
  "unauthorized",
  "unavailable",
  "internal",
];

const isErrorCode = (value: string): value is ErrorCode =>
  (ERROR_CODES as readonly string[]).includes(value);

const normalizeError = (error: object | string | null): Error => {
  if (error instanceof AiGatewayError) return error;
  if (error instanceof Error) return error;
  if (error && typeof error === "object") {
    const payload = error as Partial<AiErrorPayload>;
    if (typeof payload.message === "string") {
      const code =
        typeof payload.code === "string" && isErrorCode(payload.code)
          ? payload.code
          : "internal";
      return new AiGatewayError(code, payload.message);
    }
  }
  return new Error(String(error));
};

const call = async <T>(
  command: string,
  args?: Record<string, unknown>,
  invokeImpl?: AiInvoke
): Promise<T> => {
  try {
    const fn = invokeImpl ?? invoke;
    return (await fn(command, args)) as T;
  } catch (error) {
    if (typeof error === "object" && error !== null) throw normalizeError(error);
    throw normalizeError(String(error));
  }
};

// ---------------------------------------------------------------------------
// Chat streaming (Channel<ChatEvent>)
// ---------------------------------------------------------------------------

const defaultCreateChannel = (): ChatChannelSink => new Channel<ChatEvent>();

/**
 * Start one Rust chat request. Returns the request id plus a typed event
 * stream and a fetchAIResponse-compatible text generator over that channel.
 */
export const chatStart = async (
  request: ChatRequest,
  options: ChatStartOptions = {}
): Promise<ChatStreamHandle> => {
  const stream = new ChatEventStream();
  // Guard scripts inject invokeImpl; they do not have a WebView to create a
  // real Tauri Channel. Production always uses the real Channel.
  const channel = options.createChannel
    ? options.createChannel()
    : options.invokeImpl
      ? { onmessage: () => {} }
      : defaultCreateChannel();
  channel.onmessage = (event: ChatEvent) => {
    stream.push(event);
    options.onEvent?.(event);
  };
  const requestId = await call<string>(
    "chat_start",
    { request, onEvent: channel },
    options.invokeImpl
  );
  return {
    requestId,
    events: stream,
    text: () => stream.textStream(),
  };
};

/** Convenience async generator matching `fetchAIResponse`'s yielded strings. */
export const chatStartText = async (
  request: ChatRequest,
  options: ChatStartOptions = {}
): Promise<AsyncGenerator<string, void, void>> => {
  const handle = await chatStart(request, options);
  return handle.text();
};

export const chatCancel = (
  requestId: string,
  invokeImpl?: AiInvoke
): Promise<boolean> => call("chat_cancel", { requestId }, invokeImpl);

// ---------------------------------------------------------------------------
// Model discovery + provider tests + vision probes
// ---------------------------------------------------------------------------

export const modelsList = (
  providerId: string,
  invokeImpl?: AiInvoke
): Promise<ModelListResult> =>
  call("models_list", { providerId }, invokeImpl);

export const modelsListDraft = (
  input: ProviderTestInput,
  invokeImpl?: AiInvoke
): Promise<ModelListResult> =>
  call("models_list_draft", { input }, invokeImpl);

export const providerTestDraft = (
  input: ProviderTestInput,
  invokeImpl?: AiInvoke
): Promise<ProviderTestResult> =>
  call("provider_test_draft", { input }, invokeImpl);

export const providerTestSaved = (
  providerId: string,
  invokeImpl?: AiInvoke
): Promise<ProviderTestResult> =>
  call("provider_test_saved", { providerId }, invokeImpl);

export const providerTestVisionDraft = (
  input: ProviderTestInput,
  invokeImpl?: AiInvoke
): Promise<VisionProbeResult> =>
  call("provider_test_vision_draft", { input }, invokeImpl);

export const providerTestVisionSaved = (
  providerId: string,
  invokeImpl?: AiInvoke
): Promise<VisionProbeResult> =>
  call("provider_test_vision_saved", { providerId }, invokeImpl);
