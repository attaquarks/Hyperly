/**
 * Local mock provider server for the desktop E2E suite.
 *
 * Why this exists
 * ---------------
 * Every real provider network call in CI is a flake waiting to happen (rate
 * limits, credentials, outages). This server is a deterministic, in-process
 * OpenAI-compatible target the app can talk to on `127.0.0.1:0` (an ephemeral
 * loopback port — no fixed-port collisions on a runner).
 *
 * Routes (per Q01 scope):
 *   GET  /v1/models                 -> OpenAI-like { object: "list", data: [{ id }] }
 *   POST /v1/chat/completions       -> JSON completion, SSE stream, or configured error
 *   POST /v1/audio/transcriptions   -> multipart capture; JSON { text } or plain text
 *   GET  /__requests                -> JSON { requests: [...] } of everything recorded
 *
 * Every request is recorded (method, path, query, headers, raw body, parsed
 * JSON, parsed multipart fields) so specs can assert exactly what the app sent
 * — headers/keys included — without a second observer. `reset()` clears the
 * recording and restores constructor-configured defaults between tests.
 *
 * No app dependencies and no third-party packages: plain `node:http`.
 */
import http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo, Socket } from "node:net";

export interface MultipartField {
  name: string;
  filename?: string;
  contentType?: string;
  size: number;
  /** Decoded text for form fields (and small file parts); binary is omitted. */
  text?: string;
}

export interface RecordedRequest {
  id: number;
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  rawBody: string;
  json: unknown | null;
  multipart: { fields: MultipartField[] } | null;
  timestamp: number;
}

export interface ModelsBehavior {
  models: string[];
  status?: number;
  delayMs?: number;
}

export interface ChatBehavior {
  kind: "json" | "sse" | "error";
  /** Assistant content (json), single SSE chunk fallback, or error message. */
  content?: string;
  /** SSE chunks, emitted in order. */
  chunks?: string[];
  /** Per-chunk delay for SSE; pre-response delay for JSON/error. */
  delayMs?: number;
  /** HTTP status; error defaults to 500, others to 200. */
  status?: number;
  /** Emit the terminal `data: [DONE]` SSE line (default true). */
  includeDone?: boolean;
}

export interface TranscribeBehavior {
  kind: "json" | "text" | "error";
  text?: string;
  status?: number;
  delayMs?: number;
}

export interface MockProviderOptions {
  models?: string[] | ModelsBehavior;
  /** A single behavior, or a queue consumed one per request (last repeats). */
  chat?: ChatBehavior | ChatBehavior[];
  transcribe?: TranscribeBehavior;
  /** When set, /v1/* requests must carry `Authorization: Bearer <requiredAuth>` or get 401. */
  requiredAuth?: string;
  /** Body cap in bytes; larger bodies are rejected with 413. */
  maxBodyBytes?: number;
}

const DEFAULT_MODELS = ["mock-model-a"];
const DEFAULT_CHAT: ChatBehavior = { kind: "json", content: "mock response" };
const DEFAULT_TRANSCRIBE: TranscribeBehavior = {
  kind: "json",
  text: "mock transcript",
};
const DEFAULT_MAX_BODY_BYTES = 8 * 1024 * 1024;

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

const normalizeModels = (
  value: string[] | ModelsBehavior | undefined
): ModelsBehavior => {
  if (Array.isArray(value)) return { models: [...value] };
  if (value && Array.isArray(value.models)) {
    return { ...value, models: [...value.models] };
  }
  return { models: [...DEFAULT_MODELS] };
};

const normalizeChatQueue = (
  value: ChatBehavior | ChatBehavior[] | undefined
): ChatBehavior[] => {
  if (Array.isArray(value)) {
    return value.length ? value.map((behavior) => ({ ...behavior })) : [{ ...DEFAULT_CHAT }];
  }
  return [{ ...(value ?? DEFAULT_CHAT) }];
};

/**
 * Parse a multipart/form-data body. Uses latin1 so a character maps 1:1 to a
 * byte and offsets stay valid; text values are then decoded as UTF-8.
 */
export const parseMultipart = (
  raw: Buffer,
  contentType: string
): { fields: MultipartField[] } | null => {
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  const boundary = (match?.[1] ?? match?.[2] ?? "").trim();
  if (!boundary) return null;

  const text = raw.toString("latin1");
  const segments = text.split(`--${boundary}`);
  const fields: MultipartField[] = [];

  for (const segment of segments) {
    // Preamble is empty; the closing marker starts with "--".
    if (!segment || segment.startsWith("--")) continue;
    const part = segment.replace(/^\r\n/, "");
    const headerEnd = part.indexOf("\r\n\r\n");
    if (headerEnd === -1) continue;

    const headerLines = part.slice(0, headerEnd).split("\r\n");
    let content = part.slice(headerEnd + 4);
    if (content.endsWith("\r\n")) content = content.slice(0, -2);

    const disposition =
      headerLines.find((line) => /^content-disposition:/i.test(line)) ?? "";
    const nameMatch = /name="([^"]*)"/i.exec(disposition);
    const filenameMatch = /filename="([^"]*)"/i.exec(disposition);
    const typeLine = headerLines.find((line) => /^content-type:/i.test(line));

    const bytes = Buffer.from(content, "latin1");
    const field: MultipartField = {
      name: nameMatch?.[1] ?? "",
      size: bytes.length,
    };
    if (filenameMatch) field.filename = filenameMatch[1];
    if (typeLine) {
      field.contentType = typeLine.slice(typeLine.indexOf(":") + 1).trim();
    }
    // Keep text for form fields and small files; skip large binary payloads.
    if (!filenameMatch || bytes.length <= 8192) {
      field.text = bytes.toString("utf8");
    }
    fields.push(field);
  }

  return { fields };
};

const completionJson = (content: string, model: string) => ({
  id: "chatcmpl-mock",
  object: "chat.completion",
  created: 0,
  model,
  choices: [
    {
      index: 0,
      message: { role: "assistant", content },
      finish_reason: "stop",
    },
  ],
});

const streamChunkJson = (content: string, model: string) => ({
  id: "chatcmpl-mock",
  object: "chat.completion.chunk",
  created: 0,
  model,
  choices: [{ index: 0, delta: { content }, finish_reason: null }],
});

const readBody = (
  req: IncomingMessage,
  maxBytes: number
): Promise<{ raw: Buffer; truncated: boolean }> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let truncated = false;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total <= maxBytes) chunks.push(chunk);
      else truncated = true;
    });
    req.on("end", () => resolve({ raw: Buffer.concat(chunks), truncated }));
    req.on("error", reject);
  });

export class MockProviderServer {
  private readonly options: MockProviderOptions;
  private server: http.Server | null = null;
  private listenPort = 0;
  private nextId = 1;
  private readonly recorded: RecordedRequest[] = [];
  private readonly sockets = new Set<Socket>();

  private modelsBehavior: ModelsBehavior = { models: [...DEFAULT_MODELS] };
  private chatQueue: ChatBehavior[] = [{ ...DEFAULT_CHAT }];
  private transcribeBehavior: TranscribeBehavior = { ...DEFAULT_TRANSCRIBE };
  private requiredAuth: string | undefined;
  private readonly maxBodyBytes: number;

  constructor(options: MockProviderOptions = {}) {
    this.options = options;
    this.maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
    this.applyDefaults();
  }

  /** Every request observed since the last `reset()`. */
  get requests(): readonly RecordedRequest[] {
    return this.recorded;
  }

  get port(): number {
    return this.listenPort;
  }

  get url(): string {
    if (!this.listenPort) throw new Error("Mock provider server is not started");
    return `http://127.0.0.1:${this.listenPort}`;
  }

  private applyDefaults(): void {
    this.modelsBehavior = normalizeModels(this.options.models);
    this.chatQueue = normalizeChatQueue(this.options.chat);
    this.transcribeBehavior = {
      ...(this.options.transcribe ?? DEFAULT_TRANSCRIBE),
    };
    this.requiredAuth = this.options.requiredAuth;
    this.recorded.length = 0;
  }

  /** Clear recorded requests and restore constructor-configured defaults. */
  reset(): void {
    this.applyDefaults();
  }

  resetRequests(): void {
    this.recorded.length = 0;
  }

  setModels(value: string[] | ModelsBehavior): void {
    this.modelsBehavior = normalizeModels(value);
  }

  setChat(behavior: ChatBehavior | ChatBehavior[]): void {
    this.chatQueue = normalizeChatQueue(behavior);
  }

  setTranscribe(behavior: TranscribeBehavior): void {
    this.transcribeBehavior = { ...behavior };
  }

  setRequiredAuth(value: string | undefined): void {
    this.requiredAuth = value;
  }

  requestsFor(path: string): RecordedRequest[] {
    return this.recorded.filter((record) => record.path === path);
  }

  lastRequest(): RecordedRequest | undefined {
    return this.recorded[this.recorded.length - 1];
  }

  async start(): Promise<this> {
    if (this.server) return this;
    const server = http.createServer((req, res) => {
      void this.handle(req, res).catch((error) => {
        if (!res.headersSent) {
          res.writeHead(500, { "Content-Type": "application/json" });
        }
        res.end(
          JSON.stringify({
            error: { message: `Mock provider error: ${String(error)}` },
          })
        );
      });
    });
    server.on("connection", (socket) => {
      this.sockets.add(socket);
      socket.on("close", () => this.sockets.delete(socket));
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
    this.server = server;
    this.listenPort = (server.address() as AddressInfo).port;
    return this;
  }

  async stop(): Promise<void> {
    const server = this.server;
    if (!server) return;
    this.server = null;
    this.listenPort = 0;
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  }

  private async handle(
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<void> {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const path = url.pathname;
    const method = (req.method ?? "GET").toUpperCase();

    // The inspection endpoint reads the recording and is not itself recorded.
    if (path === "/__requests" && method === "GET") {
      await this.sendJson(res, 200, { requests: this.recorded });
      return;
    }

    const { raw, truncated } = await readBody(req, this.maxBodyBytes).catch(
      () => ({ raw: Buffer.alloc(0), truncated: false })
    );
    if (truncated) {
      await this.sendJson(res, 413, {
        error: { message: "request body exceeded the mock provider limit" },
      });
      return;
    }

    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(req.headers)) {
      headers[key.toLowerCase()] = Array.isArray(value)
        ? value.join(", ")
        : value ?? "";
    }
    const contentType = headers["content-type"] ?? "";
    let json: unknown | null = null;
    if (contentType.includes("application/json") && raw.length > 0) {
      try {
        json = JSON.parse(raw.toString("utf8"));
      } catch {
        json = null;
      }
    }
    const multipart = contentType.startsWith("multipart/form-data")
      ? parseMultipart(raw, contentType)
      : null;

    const record: RecordedRequest = {
      id: this.nextId++,
      method,
      path,
      query: Object.fromEntries(url.searchParams.entries()),
      headers,
      rawBody: raw.toString("utf8"),
      json,
      multipart,
      timestamp: Date.now(),
    };
    this.recorded.push(record);

    if (
      this.requiredAuth &&
      path.startsWith("/v1/") &&
      headers.authorization !== this.requiredAuth
    ) {
      await this.sendJson(res, 401, {
        error: { message: "invalid api key", type: "mock_auth_error" },
      });
      return;
    }

    if (path === "/v1/models" && method === "GET") {
      const behavior = this.modelsBehavior;
      if (behavior.status && behavior.status >= 400) {
        await this.sendJson(
          res,
          behavior.status,
          { error: { message: "mock models error" } },
          behavior.delayMs
        );
        return;
      }
      await this.sendJson(
        res,
        200,
        {
          object: "list",
          data: behavior.models.map((id) => ({
            id,
            object: "model",
            created: 0,
            owned_by: "mock",
          })),
        },
        behavior.delayMs
      );
      return;
    }

    if (path === "/v1/chat/completions" && method === "POST") {
      const behavior =
        this.chatQueue.length > 1
          ? (this.chatQueue.shift() as ChatBehavior)
          : this.chatQueue[0];
      const modelId = String(
        (json as { model?: unknown } | null)?.model ?? "mock-model"
      );
      if (behavior.kind === "error") {
        const status = behavior.status ?? 500;
        await this.sendJson(
          res,
          status >= 400 ? status : 500,
          {
            error: {
              message: behavior.content ?? "mock chat error",
              type: "mock_error",
            },
          },
          behavior.delayMs
        );
        return;
      }
      if (behavior.kind === "sse") {
        await this.streamSse(res, behavior, modelId);
        return;
      }
      await this.sendJson(
        res,
        behavior.status && behavior.status < 400 ? behavior.status : 200,
        completionJson(behavior.content ?? "mock response", modelId),
        behavior.delayMs
      );
      return;
    }

    if (path === "/v1/audio/transcriptions" && method === "POST") {
      const behavior = this.transcribeBehavior;
      if (behavior.kind === "error") {
        const status = behavior.status ?? 500;
        await this.sendJson(
          res,
          status >= 400 ? status : 500,
          {
            error: {
              message: behavior.text ?? "mock transcription error",
              type: "mock_error",
            },
          },
          behavior.delayMs
        );
        return;
      }
      if (behavior.kind === "text") {
        await this.sendText(
          res,
          behavior.text ?? "mock transcript",
          behavior.delayMs
        );
        return;
      }
      await this.sendJson(
        res,
        behavior.status && behavior.status < 400 ? behavior.status : 200,
        { text: behavior.text ?? "mock transcript" },
        behavior.delayMs
      );
      return;
    }

    await this.sendJson(res, 404, {
      error: { message: `Mock provider: no route for ${method} ${path}` },
    });
  }

  private async streamSse(
    res: ServerResponse,
    behavior: ChatBehavior,
    modelId: string
  ): Promise<void> {
    res.writeHead(behavior.status && behavior.status >= 400 ? behavior.status : 200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    res.flushHeaders?.();

    const chunks = behavior.chunks ?? [behavior.content ?? "mock stream"];
    for (const chunk of chunks) {
      if (behavior.delayMs && behavior.delayMs > 0) {
        await sleep(behavior.delayMs);
      }
      if (res.destroyed || res.writableEnded) return;
      res.write(`data: ${JSON.stringify(streamChunkJson(chunk, modelId))}\n\n`);
    }
    if (behavior.includeDone !== false) {
      res.write("data: [DONE]\n\n");
    }
    res.end();
  }

  private async sendJson(
    res: ServerResponse,
    status: number,
    value: unknown,
    delayMs = 0
  ): Promise<void> {
    if (delayMs > 0) await sleep(delayMs);
    if (res.destroyed || res.writableEnded) return;
    const payload = JSON.stringify(value);
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": Buffer.byteLength(payload),
    });
    res.end(payload);
  }

  private async sendText(
    res: ServerResponse,
    text: string,
    delayMs = 0
  ): Promise<void> {
    if (delayMs > 0) await sleep(delayMs);
    if (res.destroyed || res.writableEnded) return;
    res.writeHead(200, {
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Length": Buffer.byteLength(text),
    });
    res.end(text);
  }
}

/** Start a mock provider server on an ephemeral loopback port. */
export const startMockProviderServer = async (
  options: MockProviderOptions = {}
): Promise<MockProviderServer> => {
  const server = new MockProviderServer(options);
  await server.start();
  return server;
};
