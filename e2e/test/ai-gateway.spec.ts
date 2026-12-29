/**
 * AI03 slice 2 — Rust gateway service E2E against the deterministic mock
 * provider server.
 *
 * Covers model discovery, saved-provider connection + vision tests, streaming
 * deltas, non-streaming completion, provider error surfacing and cancellation
 * through the real Tauri commands. Secrets are asserted to be masked-only and
 * absent from settings/localStorage.
 */
import { focusDashboardWindow, focusMainWindow, uniqueId } from "../helpers/app.ts";
import {
  MockProviderServer,
  startMockProviderServer,
} from "../helpers/mock-provider-server.ts";
import {
  providerDelete,
  providerGet,
  providerList,
  providerSave,
  settingsGetAll,
} from "../helpers/rust.ts";

const KEY = "e2e-gateway-key";

const chatViaChannel = async (args: {
  request: Record<string, unknown>;
  cancelAfterMs?: number;
}) =>
  browser.execute(async (payload: {
    request: Record<string, unknown>;
    cancelAfterMs?: number;
  }) => {
    const internals = (window as unknown as {
      __TAURI_INTERNALS__: {
        invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
        transformCallback: (cb: (raw: any) => void, once?: boolean) => number;
      };
    }).__TAURI_INTERNALS__;
    return await new Promise<{
      events: Array<Record<string, unknown>>;
      error?: string;
    }>((resolve) => {
      const events: Array<Record<string, unknown>> = [];
      let finished = false;
      let requestId: string | null = null;
      const finish = (error?: string) => {
        if (finished) return;
        finished = true;
        resolve({ events, ...(error ? { error } : {}) });
      };
      const finishTimer = window.setTimeout(() => finish("timeout"), 20_000);
      const callbackId = internals.transformCallback((raw: any) => {
        const message = raw?.message ?? raw;
        events.push(message);
        if (message?.type === "done" || message?.type === "error") {
          window.clearTimeout(finishTimer);
          finish();
        }
      });
      internals
        .invoke("chat_start", {
          request: payload.request,
          onEvent: `__CHANNEL__:${callbackId}`,
        })
        .then((id) => {
          requestId = String(id);
          if (payload.cancelAfterMs !== undefined) {
            window.setTimeout(() => {
              if (requestId) {
                void internals.invoke("chat_cancel", { requestId });
              }
            }, payload.cancelAfterMs);
          }
        })
        .catch((error) => {
          window.clearTimeout(finishTimer);
          finish(String(error?.message ?? error));
        });
    });
  }, args);

describe("AI gateway service E2E (AI03 slice 2)", () => {
  const providerId = uniqueId("e2e-ai-gateway");
  let server: MockProviderServer;

  before(async () => {
    await focusMainWindow();
    server = await startMockProviderServer({
      models: ["mock-model-a", "mock-model-b"],
      requiredAuth: `Bearer ${KEY}`,
      chat: [
        { kind: "sse", chunks: ["Hel", "lo"] },
        { kind: "json", content: "non-stream answer" },
        { kind: "error", status: 500, content: "mock provider failure" },
        { kind: "sse", chunks: ["slow", "late"], delayMs: 500 },
        { kind: "json", content: "red" },
      ],
    });
  });

  after(async () => {
    try {
      await providerDelete(providerId);
    } catch {
      // Best-effort cleanup.
    }
    try {
      await server.stop();
    } catch {
      // Best-effort cleanup.
    }
  });

  it("scrubs literal secrets from a pasted curl before saving and authenticates via the keychain", async () => {
    await focusDashboardWindow();
    const dashboard = await $("//button[contains(normalize-space(.), 'AI Provider')]");
    await dashboard.waitForExist({ timeout: 30_000 });
    await dashboard.click();
    await $("#ai-providers").waitForExist({ timeout: 20_000 });
    const addCustom = await $(
      "//button[contains(normalize-space(.), 'Add Custom Provider')]"
    );
    await addCustom.waitForExist({ timeout: 20_000 });
    await addCustom.click();
    const advanced = await $(
      "//button[contains(normalize-space(.), 'Advanced (raw curl)')]"
    );
    await advanced.waitForExist({ timeout: 20_000 });
    await advanced.click();

    const querySecret = "e2e-query-secret-1";
    const headerSecret = "e2e-header-secret-2";
    const bodySecret = "e2e-body-secret-3";
    const curl = `curl "${server.url}/v1/chat/completions?key=${querySecret}&keep=1" \\\n  -H "Content-Type: application/json" \\\n  -H "Authorization: Bearer ${KEY}" \\\n  -H "X-Credential: ${headerSecret}" \\\n  -d '{"api_key":"${bodySecret}","model":"mock-model-a","messages":[{"role":"system","content":"{{SYSTEM_PROMPT}}"},{"role":"user","content":"{{TEXT}}"}]}'`;

    const textarea = await $("textarea");
    await textarea.waitForExist({ timeout: 10_000 });
    await textarea.setValue(curl);
    await $("input[placeholder='choices[0].message.content']").setValue(
      "choices[0].message.content"
    );
    const before = new Set((await providerList()).map((row) => row.id));
    await $("//button[contains(normalize-space(.), 'Save Provider')]").click();

    let createdId = "";
    await browser.waitUntil(
      async () => {
        const rows = await providerList();
        const created = rows.find(
          (row) => row.kind === "ai" && row.isCustom && !before.has(row.id)
        );
        if (created) createdId = created.id;
        return !!created;
      },
      { timeout: 15_000, timeoutMsg: "custom provider was not saved to Rust" }
    );
    try {
      const detail = await providerGet(createdId);
      const wire = JSON.stringify(detail);
      for (const secret of [querySecret, headerSecret, bodySecret]) {
        expect(wire).not.toContain(secret);
      }
      expect(detail?.hasSecret).toBe(true);
      expect(detail?.template?.url).toContain("key={{API_KEY}}");
      expect(JSON.stringify(detail?.template?.headers)).toContain("{{API_KEY}}");

      server.setChat({ kind: "json", content: "scrubbed ok" });
      const chat = await chatViaChannel({
        request: {
          providerId: createdId,
          userText: "hi",
          streaming: false,
        },
      });
      expect(chat.events.some((event) => event.type === "done")).toBe(true);
      const request = server.lastRequest();
      expect(request?.headers.authorization).toBe(`Bearer ${KEY}`);
      expect(request?.query.key).toBe(KEY);
      expect(request?.headers["x-credential"]).toBe(KEY);
    } finally {
      await providerDelete(createdId).catch(() => undefined);
      try {
        const chatsNav = await $("//button[contains(normalize-space(.), 'Chats')]");
        if (await chatsNav.isExisting()) {
          await chatsNav.click();
          await browser.pause(400);
        }
      } catch {
        // Best-effort cleanup.
      }
    }
  });

  it("discovers models, masks the key, streams, cancels, handles errors and runs the vision probe", async () => {
    server.reset();
    server.setChat([
      { kind: "sse", chunks: ["Hel", "lo"] },
      { kind: "json", content: "non-stream answer" },
      { kind: "error", status: 500, content: "mock provider failure" },
      { kind: "sse", chunks: ["slow", "late"], delayMs: 500 },
      { kind: "json", content: "red" },
    ]);
    const template = {
      method: "POST",
      url: `${server.url}/v1/chat/completions`,
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer {{API_KEY}}",
      },
      body: {
        model: "{{MODEL}}",
        messages: [
          { role: "system", content: "{{SYSTEM_PROMPT}}" },
          {
            role: "user",
            content: [
              { type: "text", text: "{{TEXT}}" },
              {
                type: "image_url",
                image_url: { url: "data:image/png;base64,{{IMAGE}}" },
              },
            ],
          },
        ],
      },
      responseContentPath: "choices[0].message.content",
      streaming: true,
    };
    const saved = await providerSave({
      id: providerId,
      kind: "ai",
      name: "E2E Mock AI",
      template,
      variables: { MODEL: "mock-model-a" },
      supportsImages: true,
      streaming: true,
      apiKey: KEY,
    });
    expect(saved.hasSecret).toBe(true);
    expect(saved.secretMask).toBeTruthy();
    expect(saved.secretMask).not.toContain(KEY);

    const detail = await providerGet(providerId);
    expect(detail?.variables.MODEL).toBe("mock-model-a");
    expect(detail?.template?.headers?.Authorization).toBe("Bearer {{API_KEY}}");
    expect(JSON.stringify(detail)).not.toContain(KEY);

    const models = await browser.execute(
      (id: string) =>
        (
          window as unknown as {
            __TAURI_INTERNALS__: {
              invoke: (c: string, a?: Record<string, unknown>) => Promise<unknown>;
            };
          }
        ).__TAURI_INTERNALS__.invoke("models_list", { providerId: id }),
      providerId
    ) as { models: string[] };
    expect(models.models).toEqual(["mock-model-a", "mock-model-b"]);

    const tested = await browser.execute(
      (id: string) =>
        (
          window as unknown as {
            __TAURI_INTERNALS__: {
              invoke: (c: string, a?: Record<string, unknown>) => Promise<unknown>;
            };
          }
        ).__TAURI_INTERNALS__.invoke("provider_test_saved", { providerId: id }),
      providerId
    ) as { ok: boolean; models: string[]; message: string };
    expect(tested.ok).toBe(true);
    expect(tested.models).toContain("mock-model-a");

    // Streaming deltas through the real Channel.
    const streaming = await chatViaChannel({
      request: {
        providerId,
        variables: { MODEL: "mock-model-a" },
        userText: "hello",
        streaming: true,
      },
    });
    const deltaText = streaming.events
      .filter((event) => event.type === "delta")
      .map((event) => String(event.text ?? ""))
      .join("");
    expect(deltaText).toBe("Hello");

    // Non-streaming completion.
    const nonStream = await chatViaChannel({
      request: {
        providerId,
        variables: { MODEL: "mock-model-a" },
        userText: "hello",
        streaming: false,
      },
    });
    expect(nonStream.events.some((event) => event.type === "done")).toBe(true);

    // Provider error surfaces as an error event (never content).
    const errored = await chatViaChannel({
      request: {
        providerId,
        variables: { MODEL: "mock-model-a" },
        userText: "fail",
        streaming: false,
      },
    });
    expect(errored.events.some((event) => event.type === "error")).toBe(true);

    // Streaming request cancelled while the mock delays its chunks.
    const cancelled = await chatViaChannel({
      request: {
        providerId,
        variables: { MODEL: "mock-model-a" },
        userText: "slow",
        streaming: true,
      },
      cancelAfterMs: 150,
    });
    expect(
      cancelled.events.some(
        (event) =>
          event.type === "error" && String(event.code).includes("cancel")
      )
    ).toBe(true);

    // Vision probe through the real Rust command.
    const vision = await browser.execute(
      (id: string) =>
        (
          window as unknown as {
            __TAURI_INTERNALS__: {
              invoke: (c: string, a?: Record<string, unknown>) => Promise<unknown>;
            };
          }
        ).__TAURI_INTERNALS__.invoke("provider_test_vision_saved", {
          providerId: id,
        }),
      providerId
    ) as { status: string; ok: boolean };
    expect(vision.status).toBe("supported");

    const snapshot = JSON.stringify(await settingsGetAll());
    expect(snapshot).not.toContain(KEY);
    const storage = await browser.execute(() => {
      const hits: string[] = [];
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const key = window.localStorage.key(i);
        if (key && (window.localStorage.getItem(key) ?? "").includes("e2e-gateway-key")) {
          hits.push(key);
        }
      }
      return hits;
    });
    expect(storage).toEqual([]);
  });
});
