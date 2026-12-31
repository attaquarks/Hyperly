/**
 * OCR01 slice 2 — overlay screen OCR UI/wiring real-app E2E.
 *
 * Covers:
 *   - global Ctrl+Shift+O registration + the per-room OCR buttons
 *     (ask-ocr-button / listen-ocr-button), with the old header duplicate
 *     (screen-ocr-button) absent;
 *   - one shared handler invoking `ocr_scan_screen` once, with mocked OCR text
 *     for deterministic Ask/Listen request assertions;
 *   - real command call leaves overlay visibility/focus/window handles intact
 *     (or returns the clean Windows OCR unavailable error on the runner);
 *   - Ask appends OCR text to the system prompt with the exact fixed line
 *     `Analyze this from screen` and a clean failure message;
 *   - Listen attaches OCR text as a `screen_ocr.txt` text/plain attachment
 *     without replacing User/System transcript blocks.
 */
import {
  focusDashboardWindow,
  focusMainWindow,
  lsGet,
  lsRemove,
  lsSet,
  reloadApp,
  uniqueId,
} from "../helpers/app.ts";
import {
  MockProviderServer,
  startMockProviderServer,
} from "../helpers/mock-provider-server.ts";
import {
  getRegisteredShortcuts,
  ocrScanScreen,
  overlaySurfaceState,
  providerDelete,
  providerSave,
  settingsGetAll,
  settingsReset,
  settingsSet,
} from "../helpers/rust.ts";

const PROVIDER_KEY = "curl_custom_ai_providers";
const SELECTED_KEY = "curl_selected_ai_provider";
const VARIABLES_KEY = "ai_provider_variables";
const SCREENSHOT_CONFIG_KEY = "screenshot_config";

const installOcrMock = async (mock: Record<string, unknown>): Promise<void> => {
  await browser.execute((value) => {
    const w = window as unknown as {
      __HYPERLY_E2E_OCR_MOCK__?: () => Promise<unknown>;
      __hyperlyOcrCalls?: number;
    };
    const delay = Number(value.delayMs ?? 60);
    w.__hyperlyOcrCalls = 0;
    w.__HYPERLY_E2E_OCR_MOCK__ = () => {
      w.__hyperlyOcrCalls = (w.__hyperlyOcrCalls ?? 0) + 1;
      return new Promise((resolve, reject) => {
        setTimeout(() => {
          if (value.reject) reject(value.reject);
          else resolve(value.result);
        }, delay);
      });
    };
  }, mock);
};

const restoreOcrMock = async (): Promise<void> => {
  try {
    await browser.execute(() => {
      const w = window as unknown as {
        __HYPERLY_E2E_OCR_MOCK__?: () => Promise<unknown>;
        __hyperlyOcrCalls?: number;
      };
      delete w.__HYPERLY_E2E_OCR_MOCK__;
      delete w.__hyperlyOcrCalls;
    });
  } catch {
    // The window may have been reloaded while restoring.
  }
};

const systemAndUserText = (
  record: unknown
): { system: string; user: string; all: string } => {
  const messages = ((record as { json?: { messages?: unknown[] } })?.json
    ?.messages ?? []) as Array<{ role?: string; content?: unknown }>;
  const asText = (content: unknown): string =>
    typeof content === "string" ? content : JSON.stringify(content ?? "");
  return {
    system: messages
      .filter((message) => message.role === "system")
      .map((message) => asText(message.content))
      .join("\n"),
    user: messages
      .filter((message) => message.role === "user")
      .map((message) => asText(message.content))
      .join("\n"),
    all: JSON.stringify(messages),
  };
};

describe("Overlay screen OCR UI/wiring (OCR01 slice 2)", () => {
  let server: MockProviderServer;
  const originals: Record<string, string | null> = {};
  const originalSettings: Record<string, unknown> = {};
  let providerId = "";

  before(async () => {
    server = await startMockProviderServer({
      models: ["mock-model"],
      chat: { kind: "json", content: "MOCK OCR ANSWER" },
    });
    await focusMainWindow();
    for (const key of [PROVIDER_KEY, SELECTED_KEY, VARIABLES_KEY]) {
      originals[key] = await lsGet(key);
    }
    // Provider definitions now live in the Rust provider store; only the
    // selected id remains in settings (seeded below).
    // F07 moved selected AI provider + non-secret variables to the Rust settings
    // store; localStorage seeding for these two keys is no longer read.
    const snapshot = await settingsGetAll();
    for (const key of [SELECTED_KEY, VARIABLES_KEY, SCREENSHOT_CONFIG_KEY]) {
      originalSettings[key] = snapshot.values[key];
    }

    providerId = uniqueId("e2e-ocr-provider");
    await providerSave({
      id: providerId,
      kind: "ai",
      name: "E2E OCR Mock",
      template: {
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
            { role: "user", content: "{{TEXT}}" },
          ],
        },
        responseContentPath: "choices[0].message.content",
        streaming: false,
      },
      variables: { MODEL: "mock-model" },
      supportsImages: false,
      streaming: false,
      apiKey: "e2e-ocr-key",
    });
    await settingsSet(SELECTED_KEY, providerId);
    await reloadApp();
  });

  after(async () => {
    await restoreOcrMock();
    try {
      await focusMainWindow();
      if (providerId) await providerDelete(providerId);
      for (const key of [PROVIDER_KEY, SELECTED_KEY, VARIABLES_KEY]) {
        if (originals[key] === null) await lsRemove(key);
        else await lsSet(key, originals[key] as string);
      }
      for (const key of [SELECTED_KEY, VARIABLES_KEY, SCREENSHOT_CONFIG_KEY]) {
        const value = originalSettings[key];
        if (value === undefined) {
          if (key === SELECTED_KEY) await settingsSet(key, "");
          else if (key === VARIABLES_KEY) await settingsSet(key, {});
          else await settingsReset(key);
        } else {
          await settingsSet(key, value);
        }
      }
      await reloadApp();
    } catch {
      // Best-effort restore.
    }
    try {
      await server.stop();
    } catch {
      // Best-effort stop.
    }
    try {
      await focusDashboardWindow();
      const chatsNav = await $(
        '//button[contains(normalize-space(.), "Chats")]'
      );
      await chatsNav.waitForExist({ timeout: 30_000 });
      await chatsNav.click();
      await browser.waitUntil(
        async () => String(await browser.getUrl()).includes("/chats"),
        { timeout: 15_000 }
      );
    } catch {
      // Best-effort cleanup.
    }
  });

  it("registers Ctrl+Shift+O, shows the room OCR buttons, and keeps overlay focus/visibility/windows unchanged on a real OCR call", async () => {
    await focusMainWindow();

    const headerButton = await $('[data-testid="screen-ocr-button"]');
    expect(await headerButton.isExisting()).toBe(false);
    const askButton = await $('[data-testid="ask-ocr-button"]');
    await askButton.waitForExist({ timeout: 30_000 });

    await browser.waitUntil(
      async () => {
        const registered = await getRegisteredShortcuts();
        return registered.screen_ocr?.toLowerCase() === "ctrl+shift+o";
      },
      {
        timeout: 20_000,
        timeoutMsg: "screen_ocr was not registered as Ctrl+Shift+O",
      }
    );

    const beforeSurface = await overlaySurfaceState();
    const beforeHandles = (await browser.getWindowHandles()).length;

    try {
      const result = await ocrScanScreen();
      expect(result.width).toBeGreaterThan(0);
      expect(result.height).toBeGreaterThan(0);
      expect(typeof result.text).toBe("string");
    } catch (error) {
      const wire = JSON.stringify(error);
      expect(wire).toMatch(/unavailable|OCR|monitor|capture/i);
    }

    await browser.pause(100);
    const afterSurface = await overlaySurfaceState();
    expect(afterSurface.visible).toBe(beforeSurface.visible);
    expect(afterSurface.focused).toBe(beforeSurface.focused);
    expect((await browser.getWindowHandles()).length).toBe(beforeHandles);

    // Listen room carries its own OCR button; header duplicate stays gone.
    await $(".hyperly-tab:nth-child(2)").click();
    await $(".hyperly-listen-body").waitForExist({ timeout: 20_000 });
    const listenButton = await $('[data-testid="listen-ocr-button"]');
    await listenButton.waitForExist({ timeout: 20_000 });
    expect(await headerButton.isExisting()).toBe(false);
    await $(".hyperly-tab:first-child").click();
    await $(".hyperly-overlay-content").waitForExist({ timeout: 10_000 });
  });

  it("Ask sends OCR text in the system prompt with the exact instruction and handles OCR failure cleanly", async () => {
    await focusMainWindow();
    const ocrText = "OCR_LINE_ALPHA_7319\nOCR_LINE_BETA_8420";
    await installOcrMock({
      result: {
        text: `  ${ocrText}  `,
        width: 1920,
        height: 1080,
        lineCount: 2,
        engine: "mock-ocr",
      },
    });
    // The Ask room OCR button follows screenshot_config.ocr; default is
    // manual (attach only), so set auto mode and wait for main to apply the
    // settings-changed refresh before clicking.
    const currentConfig = (
      (await settingsGetAll()).values[SCREENSHOT_CONFIG_KEY] ?? {}
    ) as Record<string, unknown>;
    await focusMainWindow();
    await browser.execute((configKey: string) => {
      const w = window as unknown as {
        __ocrSettingsSynced?: string | null;
        __ocrSettingsListener?: (event: Event) => void;
      };
      w.__ocrSettingsSynced = null;
      if (!w.__ocrSettingsListener) {
        const listener = (event: Event) => {
          const detail = (event as CustomEvent<{ key?: string }>).detail;
          if (detail?.key === configKey || detail?.key === "*") {
            w.__ocrSettingsSynced = detail.key;
          }
        };
        window.addEventListener("rust-settings-changed", listener);
        w.__ocrSettingsListener = listener;
      }
    }, SCREENSHOT_CONFIG_KEY);
    await settingsSet(SCREENSHOT_CONFIG_KEY, {
      ...currentConfig,
      ocr: {
        captureMode: "full",
        mode: "auto",
        autoPrompt: "Analyze this from screen",
      },
    });
    await browser.waitUntil(
      async () =>
        (await browser.execute(
          () =>
            (window as unknown as { __ocrSettingsSynced?: string | null })
              .__ocrSettingsSynced
        )) === SCREENSHOT_CONFIG_KEY,
      {
        timeout: 10_000,
        timeoutMsg: "main window did not apply screenshot_config settings-changed",
      }
    );
    await browser.pause(150);
    server.reset();

    const button = await $('[data-testid="ask-ocr-button"]');
    await button.waitForExist({ timeout: 20_000 });
    await button.click();

    await browser.waitUntil(
      async () => server.requestsFor("/v1/chat/completions").length >= 1,
      {
        timeout: 20_000,
        timeoutMsg: "Ask OCR did not reach the mock provider",
      }
    );
    const first = systemAndUserText(
      server.requestsFor("/v1/chat/completions")[0]
    );
    expect(first.system).toContain("Analyze this from screen");
    expect(first.system).toContain("OCR_LINE_ALPHA_7319");
    expect(first.system).toContain("OCR_LINE_BETA_8420");
    expect(first.user).toBe("Analyze this from screen");
    expect(first.user).not.toContain("OCR_LINE_ALPHA_7319");

    await browser.waitUntil(
      async () =>
        (await browser.execute(() => document.body.innerText)).includes(
          "MOCK OCR ANSWER"
        ),
      { timeout: 20_000, timeoutMsg: "Ask OCR answer did not render" }
    );

    // Failure path: clean error UI, no provider request, no crash.
    await installOcrMock({
      reject: {
        code: "unavailable",
        message: "Windows OCR is unavailable: no language pack",
      },
    });
    server.reset();
    await button.click();
    const error = await $(".hyperly-error");
    await error.waitForExist({ timeout: 10_000 });
    expect(await error.getText()).toContain(
      "Windows OCR is unavailable: no language pack"
    );
    expect(server.requestsFor("/v1/chat/completions")).toHaveLength(0);
    await restoreOcrMock();
  });

  it("Listen attaches OCR text as a .txt attachment without replacing transcript blocks", async () => {
    await focusMainWindow();
    await $(".hyperly-tab:nth-child(2)").click();
    await $(".hyperly-listen-body").waitForExist({ timeout: 20_000 });

    const quickAction = await $(
      '//section[@aria-label="Follow-ups"]//button[normalize-space(.)="What should I say?"]'
    );
    await quickAction.waitForExist({ timeout: 20_000 });

    const ocrText = "LISTEN_OCR_SCREEN_TEXT_42";
    await installOcrMock({
      result: {
        text: ocrText,
        width: 1280,
        height: 720,
        lineCount: 1,
        engine: "mock-ocr",
      },
    });
    server.reset();

    const button = await $('[data-testid="listen-ocr-button"]');
    await button.waitForExist({ timeout: 20_000 });
    const callsBefore = await browser.execute(
      () =>
        (window as unknown as { __hyperlyOcrCalls?: number })
          .__hyperlyOcrCalls ?? 0
    );
    await button.click();
    await browser.waitUntil(
      async () =>
        (await browser.execute(
          () =>
            (window as unknown as { __hyperlyOcrCalls?: number })
              .__hyperlyOcrCalls ?? 0
        )) > callsBefore,
      { timeout: 10_000, timeoutMsg: "mock OCR command was not invoked" }
    );
    await browser.waitUntil(async () => button.isEnabled(), {
      timeout: 10_000,
      timeoutMsg: "Listen OCR button stayed busy after mock result",
    });

    await quickAction.click();
    await browser.waitUntil(
      async () => server.requestsFor("/v1/chat/completions").length >= 1,
      {
        timeout: 20_000,
        timeoutMsg: "Listen transcription call did not reach the mock provider",
      }
    );
    const request = systemAndUserText(
      server.requestsFor("/v1/chat/completions")[0]
    );
    expect(request.system).toContain(
      'Attachment "screen_ocr.txt" (text/plain):'
    );
    expect(request.system).toContain(ocrText);
    expect(request.user).toContain("What should I say?");
    expect(request.user).not.toContain(ocrText);

    const transcript = await $(".hyperly-transcript-section");
    await transcript.waitForExist({ timeout: 10_000 });
    const transcriptText = await transcript.getText();
    expect(transcriptText).toContain("What should I say?");
    expect(transcriptText).not.toContain(ocrText);

    await restoreOcrMock();
    await $(".hyperly-tab:first-child").click();
    await $(".hyperly-overlay-content").waitForExist({ timeout: 10_000 });
  });
});
