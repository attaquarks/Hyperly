/**
 * Q01 — E2E mock-provider harness self-check.
 *
 * Two layers are exercised:
 *   1. The Node mock provider server itself: every route (models, chat JSON,
 *      SSE streaming, configurable errors, multipart STT upload with JSON and
 *      plain-text responses, and the /__requests inspection endpoint) is
 *      driven from the WDIO worker process with real `fetch` calls. This
 *      proves the harness before any spec depends on it.
 *   2. The shared app bridge helpers against the RUNNING Tauri app:
 *      `get_app_version` must answer, localStorage helpers must round-trip,
 *      and an artifact screenshot must save. No app network call is required
 *      yet (Q01 scope); later tasks point the app at `server.url`.
 */
import {
  MockProviderServer,
  startMockProviderServer,
} from "../helpers/mock-provider-server.ts";
import {
  focusMainWindow,
  getAppVersion,
  lsGet,
  lsRemove,
  lsSet,
  saveArtifact,
  uniqueId,
} from "../helpers/app.ts";

const MODELS = ["mock-model-a", "mock-model-b"];
const TEST_KEY = "test-key";
const AUTH_HEADER = "Bearer " + TEST_KEY;

const postJson = (
  url: string,
  body: unknown,
  headers: Record<string, string> = {}
): Promise<Response> =>
  fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

const chatPayload = (model = MODELS[0]) => ({
  model,
  messages: [{ role: "user", content: "hello mock" }],
  stream: false,
});

/** Extract assistant delta contents from an SSE response body. */
const sseContents = (raw: string): string[] =>
  raw
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .filter((data) => data.length > 0 && data !== "[DONE]")
    .map(
      (data) =>
        (JSON.parse(data) as {
          choices: Array<{ delta: { content: string } }>;
        }).choices[0].delta.content
    );

describe("E2E mock provider harness (Q01)", () => {
  let server: MockProviderServer;

  before(async () => {
    server = new MockProviderServer({
      models: MODELS,
      chat: { kind: "json", content: "constructor default" },
      transcribe: { kind: "json", text: "constructor transcript" },
    });
    await server.start();
    console.log(`mock provider listening at ${server.url}`);
  });

  beforeEach(() => {
    // Each test starts from the constructor defaults and an empty recording.
    server.reset();
  });

  after(async () => {
    await server.stop();
  });

  it("serves GET /v1/models as an OpenAI-like list and records the request", async () => {
    const response = await fetch(`${server.url}/v1/models`, {
      headers: { Authorization: AUTH_HEADER },
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      object: string;
      data: Array<{ id: string }>;
    };
    expect(body.object).toBe("list");
    expect(body.data.map((model) => model.id)).toEqual(MODELS);

    const [record] = server.requestsFor("/v1/models");
    expect(record.method).toBe("GET");
    expect(record.headers.authorization).toBe(AUTH_HEADER);
  });

  it("returns a configurable JSON chat completion and records body + headers", async () => {
    server.setChat({ kind: "json", content: "Hello from the mock provider" });
    const response = await postJson(
      `${server.url}/v1/chat/completions`,
      chatPayload(),
      { Authorization: AUTH_HEADER }
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      choices: Array<{ message: { content: string } }>;
    };
    expect(body.choices[0].message.content).toBe(
      "Hello from the mock provider"
    );

    const record = server.lastRequest();
    expect(record?.path).toBe("/v1/chat/completions");
    expect(record?.method).toBe("POST");
    expect(record?.headers.authorization).toBe(AUTH_HEADER);
    expect((record?.json as { model?: string } | null)?.model).toBe(MODELS[0]);
    expect((record?.json as { messages?: unknown[] } | null)?.messages).toHaveLength(1);
  });

  it("streams SSE chunks in order with a configurable delay", async () => {
    server.setChat({
      kind: "sse",
      chunks: ["Hel", "lo ", "stream"],
      delayMs: 5,
    });
    const response = await postJson(`${server.url}/v1/chat/completions`, {
      ...chatPayload(),
      stream: true,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type") ?? "").toContain(
      "text/event-stream"
    );
    const raw = await response.text();
    expect(raw.trimEnd().endsWith("data: [DONE]")).toBe(true);
    expect(sseContents(raw)).toEqual(["Hel", "lo ", "stream"]);
  });

  it("returns the configured error status and error message", async () => {
    server.setChat({ kind: "error", status: 429, content: "mock rate limit" });
    const response = await postJson(
      `${server.url}/v1/chat/completions`,
      chatPayload()
    );
    expect(response.status).toBe(429);
    const body = (await response.json()) as {
      error: { message: string };
    };
    expect(body.error.message).toBe("mock rate limit");
  });

  it("captures multipart STT uploads and returns JSON text", async () => {
    server.setTranscribe({ kind: "json", text: "hello transcribed" });
    const audio = "fake audio bytes";
    const form = new FormData();
    form.append("model", "mock-whisper");
    form.append(
      "file",
      new Blob([audio], { type: "audio/wav" }),
      "sample.wav"
    );
    const response = await fetch(`${server.url}/v1/audio/transcriptions`, {
      method: "POST",
      body: form,
      headers: { Authorization: AUTH_HEADER },
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { text: string };
    expect(body.text).toBe("hello transcribed");

    const fields = server.lastRequest()?.multipart?.fields ?? [];
    const file = fields.find((field) => field.name === "file");
    const model = fields.find((field) => field.name === "model");
    expect(file?.filename).toBe("sample.wav");
    expect(file?.size).toBe(audio.length);
    expect(model?.text).toBe("mock-whisper");
  });

  it("can return a plain-text transcription", async () => {
    server.setTranscribe({ kind: "text", text: "plain transcript" });
    const response = await fetch(`${server.url}/v1/audio/transcriptions`, {
      method: "POST",
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type") ?? "").toContain("text/plain");
    expect(await response.text()).toBe("plain transcript");
  });

  it("rejects an unauthorized /v1 call when auth is required", async () => {
    server.setRequiredAuth(AUTH_HEADER);
    const response = await fetch(`${server.url}/v1/models`);
    expect(response.status).toBe(401);
    const body = (await response.json()) as { error: { message: string } };
    expect(body.error.message).toBe("invalid api key");
  });

  it("exposes recorded requests over GET /__requests", async () => {
    server.setChat({ kind: "json", content: "recorded" });
    await postJson(`${server.url}/v1/chat/completions`, chatPayload());
    const dump = (await fetch(`${server.url}/__requests`).then((response) =>
      response.json()
    )) as { requests: Array<{ path: string }> };
    expect(Array.isArray(dump.requests)).toBe(true);
    expect(dump.requests).toHaveLength(server.requests.length);
    expect(dump.requests[0].path).toBe("/v1/chat/completions");
    // The inspection endpoint itself must never be recorded.
    expect(server.requestsFor("/__requests")).toHaveLength(0);
  });

  it("starts a server through the convenience factory on an ephemeral port", async () => {
    const extra = await startMockProviderServer({ models: ["factory-model"] });
    try {
      expect(extra.port).toBeGreaterThan(0);
      const body = (await fetch(`${extra.url}/v1/models`).then((response) =>
        response.json()
      )) as { data: Array<{ id: string }> };
      expect(body.data.map((model) => model.id)).toEqual(["factory-model"]);
    } finally {
      await extra.stop();
    }
  });
});

describe("app bridge helpers (Q01)", () => {
  it("the running app still answers get_app_version", async () => {
    await focusMainWindow();
    const version = await getAppVersion();
    expect(typeof version).toBe("string");
    expect(version.length).toBeGreaterThan(0);
    await saveArtifact("harness-app-version");
  });

  it("reads, writes, and removes localStorage through the webview", async () => {
    const key = uniqueId("e2e-harness");
    await lsSet(key, "hello");
    expect(await lsGet(key)).toBe("hello");
    await lsRemove(key);
    expect(await lsGet(key)).toBeNull();
  });
});
