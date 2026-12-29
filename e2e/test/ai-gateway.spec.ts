/**
 * H01 (AI02 slice) — Rust AI gateway real-app E2E.
 *
 * Drives the REAL AI02 Tauri commands through the app's IPC:
 *   models_list / models_list_draft, provider_test_draft / provider_test_saved,
 *   chat_start (non-streaming + SSE via Channel<ChatEvent>) and chat_cancel,
 *   provider_test_vision_draft / provider_test_vision_saved.
 *
 * All network traffic points at the local mock-provider-server on an ephemeral
 * loopback port — no external network. Created providers/settings are cleaned
 * up in after(), which also leaves the dashboard on /chats.
 */
import {
  focusDashboardWindow,
  focusMainWindow,
  uniqueId,
} from "../helpers/app.ts";
import {
  MockProviderServer,
  startMockProviderServer,
} from "../helpers/mock-provider-server.ts";
import {
  chatCancel,
  chatStart,
  modelsList,
  modelsListDraft,
  providerDelete,
  providerGet,
  providerList,
  providerSave,
  providerTestDraft,
  providerTestSaved,
  providerTestVisionDraft,
  providerTestVisionSaved,
  settingsGetAll,
  settingsSet,
  type ChatEvent,
  type ChatRequest,
  type ProviderTemplate,
} from "../helpers/rust.ts";

const MODEL = "mock-model-a";
const MODELS = ["mock-model-a", "mock-model-b"];

const makeTemplate = (
  baseUrl: string,
  options: { image?: boolean } = {}
): ProviderTemplate => {
  const messages: unknown[] = [
    { role: "system", content: "{{SYSTEM_PROMPT}}" },
    { role: "user", content: "{{TEXT}}" },
  ];
  if (options.image !== false) {
    messages.push({
      role: "user",
      content: [
        { type: "text", text: "Attached image:" },
        {
          type: "image_url",
          image_url: { url: "data:image/png;base64,{{IMAGE}}" },
        },
      ],
    });
  }
  return {
    method: "POST",
    url: `${baseUrl}/v1/chat/completions`,
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer {{API_KEY}}",
    },
    body: {
      model: "{{MODEL}}",
      messages,
    },
    responseContentPath: "choices[0].message.content",
    streaming: false,
  };
};

const chatDeltas = (events: ChatEvent[]) =>
  events.filter(
    (event): event is Extract<ChatEvent, { type: "delta" }> =>
      event.type === "delta"
  );

const chatDone = (events: ChatEvent[]) =>
  events.find(
    (event): event is Extract<ChatEvent, { type: "done" }> =>
      event.type === "done"
  );

const chatError = (events: ChatEvent[]) =>
  events.find(
    (event): event is Extract<ChatEvent, { type: "error" }> =>
      event.type === "error"
  );

describe("Rust AI gateway through mock provider (AI02/H01)", () => {
  const providerId = uniqueId("e2e-ai");
  const providerName = `E2E AI Provider ${providerId}`;
  const missingModelProviderId = uniqueId("e2e-ai-missing-model");
  const missingKeyProviderId = uniqueId("e2e-ai-missing-key");
  const secretKey = `sk-e2e-ai-${uniqueId("key")}`;

  let server: MockProviderServer;
  let originalSelectedAi: unknown;
  let originalAiVariables: unknown;

  before(async () => {
    await focusMainWindow();
    const snapshot = await settingsGetAll();
    originalSelectedAi = snapshot.values.curl_selected_ai_provider;
    originalAiVariables = snapshot.values.ai_provider_variables;

    server = await startMockProviderServer();

    await providerSave({
      id: providerId,
      kind: "ai",
      name: providerName,
      template: makeTemplate(server.url),
      variables: { MODEL },
      supportsImages: true,
      streaming: false,
      apiKey: secretKey,
    });
    await providerSave({
      id: missingModelProviderId,
      kind: "ai",
      name: `E2E Missing Model ${missingModelProviderId}`,
      template: makeTemplate(server.url),
      variables: {},
      supportsImages: true,
      streaming: false,
      apiKey: secretKey,
    });
    await providerSave({
      id: missingKeyProviderId,
      kind: "ai",
      name: `E2E Missing Key ${missingKeyProviderId}`,
      template: makeTemplate(server.url),
      variables: { MODEL },
      supportsImages: true,
      streaming: false,
    });
  });

  beforeEach(() => {
    server.reset();
  });

  after(async () => {
    for (const id of [
      providerId,
      missingModelProviderId,
      missingKeyProviderId,
    ]) {
      try {
        await providerDelete(id);
      } catch {
        // Best-effort cleanup.
      }
    }
    try {
      if (originalSelectedAi !== undefined) {
        await settingsSet("curl_selected_ai_provider", originalSelectedAi);
      }
    } catch {
      // Best-effort cleanup.
    }
    try {
      if (originalAiVariables !== undefined) {
        await settingsSet("ai_provider_variables", originalAiVariables);
      }
    } catch {
      // Best-effort cleanup.
    }
    try {
      if (server) await server.stop();
    } catch {
      // Best-effort cleanup.
    }
    // Leave the dashboard on /chats so later specs can identify the overlay.
    await focusDashboardWindow();
    const chatsNav = await $(
      '//button[contains(normalize-space(.), "Chats")]'
    );
    await chatsNav.waitForExist({ timeout: 30_000 });
    await chatsNav.click();
    await browser.waitUntil(
      async () => String(await browser.getUrl()).includes("/chats"),
      {
        timeout: 15_000,
        timeoutMsg: "dashboard did not return to /chats after ai-gateway",
      }
    );
  });

  it("discovers models through draft and saved providers and runs both connection tests", async () => {
    server.setModels([MODELS[1], MODELS[0]]);
    const template = makeTemplate(server.url);
    const draftInput = {
      template,
      variables: { MODEL },
      apiKey: secretKey,
    };

    const draftModels = await modelsListDraft(draftInput);
    expect(draftModels.models).toEqual(MODELS);
    const draftModelsRequest = server.requestsFor("/v1/models")[0];
    expect(draftModelsRequest?.method).toBe("GET");
    expect(draftModelsRequest?.headers.authorization).toBe(
      `Bearer ${secretKey}`
    );
    expect(draftModelsRequest?.path).not.toContain(secretKey);
    expect(draftModelsRequest?.rawBody).not.toContain(secretKey);

    server.resetRequests();
    const savedModels = await modelsList(providerId);
    expect(savedModels.models).toEqual(MODELS);
    const savedModelsRequest = server.requestsFor("/v1/models")[0];
    expect(savedModelsRequest?.headers.authorization).toBe(
      `Bearer ${secretKey}`
    );

    server.resetRequests();
    const draftTest = await providerTestDraft(draftInput);
    expect(draftTest.ok).toBe(true);
    expect(draftTest.models).toEqual(MODELS);
    expect(draftTest.message).toContain(MODEL);
    expect(JSON.stringify(draftTest)).not.toContain(secretKey);
    expect(server.requests.map((request) => `${request.method} ${request.path}`)).toEqual([
      "GET /v1/models",
      "POST /v1/chat/completions",
    ]);
    for (const request of server.requests) {
      expect(request.headers.authorization).toBe(`Bearer ${secretKey}`);
      expect(request.rawBody).not.toContain(secretKey);
      for (const [name, value] of Object.entries(request.headers)) {
        if (name.toLowerCase() === "authorization") continue;
        expect(value).not.toContain(secretKey);
      }
    }
    const draftProbeBody = server.requestsFor("/v1/chat/completions")[0]?.json as
      | { model?: string }
      | null;
    expect(draftProbeBody?.model).toBe(MODEL);

    server.resetRequests();
    const savedTest = await providerTestSaved(providerId);
    expect(savedTest.ok).toBe(true);
    expect(savedTest.models).toEqual(MODELS);
    expect(savedTest.message).toContain(MODEL);
    expect(JSON.stringify(savedTest)).not.toContain(secretKey);
    expect(server.requestsFor("/v1/models")).toHaveLength(1);
    expect(server.requestsFor("/v1/chat/completions")).toHaveLength(1);
  });

  it("keeps the raw API key out of provider DTOs, DOM, localStorage and settings snapshot", async () => {
    const detail = await providerGet(providerId);
    expect(detail?.hasSecret).toBe(true);
    expect(detail?.secretMask).toBeTruthy();
    expect(detail?.secretMask).not.toBe(secretKey);
    expect(JSON.stringify(detail)).not.toContain(secretKey);
    expect(JSON.stringify(await providerList())).not.toContain(secretKey);
    expect(JSON.stringify(await settingsGetAll())).not.toContain(secretKey);

    const snapshot = (await browser.execute(() => {
      const storage: Record<string, string> = {};
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const key = window.localStorage.key(i);
        if (key) storage[key] = window.localStorage.getItem(key) ?? "";
      }
      return {
        html: document.documentElement.outerHTML,
        storage: JSON.stringify(storage),
      };
    })) as { html: string; storage: string };
    expect(snapshot.html).not.toContain(secretKey);
    expect(snapshot.storage).not.toContain(secretKey);
  });

  it("runs a non-streaming chat through the Channel and ends with a done event", async () => {
    const content = `mock non-stream answer ${uniqueId("reply")}`;
    server.setChat({ kind: "json", content });

    const session = await chatStart({
      providerId,
      variables: { MODEL },
      baseSystemPrompt: "base system prompt",
      userText: "hello non-stream",
      rawSystemPrompt: true,
      streaming: false,
    });
    try {
      const events = await session.waitForTerminal();
      expect(chatError(events)).toBeUndefined();
      expect(chatDeltas(events).map((event) => event.text)).toEqual([content]);
      expect(chatDone(events)?.text).toBe(content);
    } finally {
      await session.dispose();
    }

    const request = server.requestsFor("/v1/chat/completions")[0];
    expect(request?.method).toBe("POST");
    expect(request?.headers.authorization).toBe(`Bearer ${secretKey}`);
    expect(request?.rawBody).not.toContain(secretKey);
    const body = request?.json as
      | { model?: string; messages?: unknown }
      | null;
    expect(body?.model).toBe(MODEL);
    const messagesWire = JSON.stringify(body?.messages ?? []);
    expect(messagesWire).toContain("base system prompt");
    expect(messagesWire).toContain("hello non-stream");
  });

  it("streams SSE chunks through the Channel in order and finishes with done", async () => {
    server.setChat({
      kind: "sse",
      chunks: ["Hel", "lo ", "stream"],
      delayMs: 5,
    });

    const session = await chatStart({
      providerId,
      variables: { MODEL },
      userText: "hello streaming",
      rawSystemPrompt: true,
      streaming: true,
    });
    try {
      const events = await session.waitForTerminal();
      expect(chatError(events)).toBeUndefined();
      expect(chatDeltas(events).map((event) => event.text)).toEqual([
        "Hel",
        "lo ",
        "stream",
      ]);
      expect(chatDone(events)?.text).toBe("Hello stream");
    } finally {
      await session.dispose();
    }

    const request = server.requestsFor("/v1/chat/completions")[0];
    expect(request?.headers.authorization).toBe(`Bearer ${secretKey}`);
    expect(request?.rawBody).not.toContain(secretKey);
  });

  it("cancels an in-flight stream and reports a typed cancelled event", async () => {
    server.setChat({
      kind: "sse",
      chunks: ["one", "two", "three", "four"],
      delayMs: 200,
    });

    const session = await chatStart({
      providerId,
      variables: { MODEL },
      userText: "cancel me",
      rawSystemPrompt: true,
      streaming: true,
    });
    try {
      await session.waitFor(
        (events) => chatDeltas(events).length >= 1,
        15_000
      );
      expect(await chatCancel(session.requestId)).toBe(true);
      const events = await session.waitForTerminal(15_000);
      const error = chatError(events);
      expect(error).toBeDefined();
      expect(error?.code).toBe("cancelled");
      expect(error?.message).toBe("Request was cancelled");
      expect(chatDone(events)).toBeUndefined();
    } finally {
      await session.dispose();
    }

    expect(await chatCancel(uniqueId("missing-chat"))).toBe(false);
  });

  it("cancels an in-flight non-streaming request promptly and reports a typed cancelled event", async () => {
    // Slow non-streaming JSON: without cancellation the terminal event only
    // arrives after the full 6s delay (or the non-stream timeout). Cancelling
    // mid-flight must abort the pending send well before that.
    server.setChat({
      kind: "json",
      content: "late non-stream answer",
      delayMs: 6_000,
    });

    const session = await chatStart({
      providerId,
      variables: { MODEL },
      userText: "cancel non-stream",
      rawSystemPrompt: true,
      streaming: false,
    });
    try {
      const deadline = Date.now() + 10_000;
      while (server.requestsFor("/v1/chat/completions").length === 0) {
        if (Date.now() >= deadline) {
          throw new Error("mock provider did not receive the non-streaming chat request");
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      const request = server.requestsFor("/v1/chat/completions")[0];
      expect(request?.headers.authorization).toBe(`Bearer ${secretKey}`);
      expect(request?.rawBody).not.toContain(secretKey);

      const cancelStartedAt = Date.now();
      expect(await chatCancel(session.requestId)).toBe(true);
      const events = await session.waitForTerminal(4_000);
      const cancelElapsedMs = Date.now() - cancelStartedAt;
      expect(cancelElapsedMs).toBeLessThan(3_000);
      const error = chatError(events);
      expect(error).toBeDefined();
      expect(error?.code).toBe("cancelled");
      expect(error?.message).toBe("Request was cancelled");
      expect(chatDone(events)).toBeUndefined();
      expect(chatDeltas(events)).toHaveLength(0);
      expect(JSON.stringify(events)).not.toContain(secretKey);
    } finally {
      await session.dispose();
    }
  });

  it("reports typed redacted provider errors for 401 and 500 without leaking the API key", async () => {
    for (const status of [401, 500]) {
      server.reset();
      server.setChat({
        kind: "error",
        status,
        content: `provider failed ${secretKey}`,
      });

      const session = await chatStart({
        providerId,
        variables: { MODEL },
        userText: `trigger ${status}`,
        rawSystemPrompt: true,
        streaming: false,
      });
      try {
        const events = await session.waitForTerminal();
        const error = chatError(events);
        expect(error).toBeDefined();
        expect(error?.code).toBe("provider_error");
        expect(error?.message).toContain(String(status));
        expect(error?.message).not.toContain(secretKey);
        expect(error?.message).toContain("[redacted]");
        expect(chatDone(events)).toBeUndefined();
        expect(JSON.stringify(events)).not.toContain(secretKey);
      } finally {
        await session.dispose();
      }

      const request = server.requestsFor("/v1/chat/completions")[0];
      expect(request?.headers.authorization).toBe(`Bearer ${secretKey}`);
      expect(request?.rawBody).not.toContain(secretKey);
    }
  });

  it("rejects chat_start with typed missing-variable errors before any request", async () => {
    const expectMissing = async (
      request: ChatRequest,
      expectedVariable: string
    ) => {
      let caught: (Error & { code?: string }) | null = null;
      try {
        await chatStart(request);
      } catch (error) {
        caught = error as Error & { code?: string };
      }
      expect(caught).not.toBeNull();
      expect(caught?.code).toBe("missing_variable");
      expect(caught?.message ?? "").toContain(expectedVariable);
      expect(caught?.message ?? "").not.toContain(secretKey);
    };

    await expectMissing(
      {
        providerId: missingModelProviderId,
        variables: {},
        userText: "missing model variable",
        rawSystemPrompt: true,
        streaming: false,
      },
      "MODEL"
    );
    await expectMissing(
      {
        providerId: missingKeyProviderId,
        variables: { MODEL },
        userText: "missing api key",
        rawSystemPrompt: true,
        streaming: false,
      },
      "api_key"
    );

    expect(server.requestsFor("/v1/models")).toHaveLength(0);
    expect(server.requestsFor("/v1/chat/completions")).toHaveLength(0);
  });

  it("runs a vision probe that succeeds when the mock model answers red", async () => {
    server.setChat({ kind: "json", content: "Red" });

    const result = await providerTestVisionDraft({
      template: makeTemplate(server.url),
      variables: { MODEL },
      apiKey: secretKey,
    });
    expect(result.status).toBe("supported");
    expect(result.ok).toBe(true);
    expect(result.message).toContain("Vision supported");
    expect(result.message).toContain(MODEL);
    expect(JSON.stringify(result)).not.toContain(secretKey);

    const request = server.requestsFor("/v1/chat/completions")[0];
    expect(request?.headers.authorization).toBe(`Bearer ${secretKey}`);
    expect(request?.rawBody).not.toContain(secretKey);
    const bodyWire = JSON.stringify(request?.json ?? {});
    expect(bodyWire).toContain("data:image/png;base64,");
    expect(bodyWire).toContain("iVBORw0KGgo");
    expect(bodyWire).toContain("This image is one solid color");
  });

  it("reports vision unsupported for a template without an image slot and for a wrong answer", async () => {
    const noSlot = await providerTestVisionDraft({
      template: makeTemplate(server.url, { image: false }),
      variables: { MODEL },
      apiKey: secretKey,
    });
    expect(noSlot.status).toBe("unsupported");
    expect(noSlot.ok).toBe(false);
    expect(noSlot.message).toContain("no image input slot");
    expect(server.requestsFor("/v1/chat/completions")).toHaveLength(0);

    server.setChat({ kind: "json", content: `blue ${secretKey}` });
    const wrongColor = await providerTestVisionSaved(providerId);
    expect(wrongColor.status).toBe("unsupported");
    expect(wrongColor.ok).toBe(false);
    expect(wrongColor.message).toContain("Vision not verified");
    expect(wrongColor.message).toContain("[redacted]");
    expect(wrongColor.message).not.toContain(secretKey);
    expect(JSON.stringify(wrongColor)).not.toContain(secretKey);
    expect(server.requestsFor("/v1/chat/completions")).toHaveLength(1);
  });
});
