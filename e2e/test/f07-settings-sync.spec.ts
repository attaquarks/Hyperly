/**
 * H01 (F07 slice) — Rust settings cross-window sync + UI hydration E2E.
 *
 * F07 moved settings/context/provider state from localStorage to the Rust
 * settings store (`settings-get-all`/`settings-set`, `settings-changed`).
 * This spec drives the UI path end to end:
 *
 *   1. a `screenshot_config` written from the main overlay reaches the open
 *      dashboard `/screenshot` page through `settings-changed` WITHOUT a reload,
 *      and still renders after a reload (boot hydration reads Rust);
 *   2. selecting built-in AI/STT providers and editing their non-secret
 *      variables through the dashboard persists STRING provider ids +
 *      non-secret variable maps in Rust and survives a reload; raw provider
 *      API keys never reach settings_get_all() or localStorage (R4);
 *   3. persisted microphone consent rehydrates the backend + UI gate after a
 *      reload without prompting again (R5).
 *
 * No external network is touched (no API key is valid; model fetch stays idle).
 * Every mutated setting is captured first and restored in after(), which leaves
 * the dashboard on /chats for later specs.
 */
import {
  focusDashboardWindow,
  focusMainWindow,
  reloadApp,
  uniqueId,
} from "../helpers/app.ts";
import {
  conversationsCreate,
  conversationsDelete,
  providerGet,
  settingsGetAll,
  settingsSet,
  syncMicConsent,
} from "../helpers/rust.ts";

type ScreenshotConfig = {
  mode: "auto" | "manual";
  autoPrompt: string;
  enabled: boolean;
};

type ProviderVariables = Record<string, Record<string, string>>;

const MUTATED_KEYS = [
  "screenshot_config",
  "curl_selected_ai_provider",
  "curl_selected_stt_provider",
  "ai_provider_variables",
  "stt_provider_variables",
  "mic_consent",
] as const;

const goToChats = async (): Promise<void> => {
  const chatsNav = await $('//button[contains(normalize-space(.), "Chats")]');
  await chatsNav.waitForExist({ timeout: 30_000 });
  await chatsNav.click();
  await browser.waitUntil(
    async () => (await browser.getUrl()).includes("/chats"),
    { timeout: 10_000, timeoutMsg: "dashboard did not navigate to /chats" }
  );
};

const openDashboardPage = async (
  label: string,
  selector: string
): Promise<void> => {
  await focusDashboardWindow();
  const nav = await $(`//button[contains(normalize-space(.), "${label}")]`);
  await nav.waitForExist({ timeout: 30_000 });
  await nav.click();
  await $(selector).waitForExist({ timeout: 20_000 });
};

const selectedValue = async (key: string): Promise<unknown> => {
  const snapshot = await settingsGetAll();
  return snapshot.values[key];
};

describe("Rust settings cross-window sync and UI hydration (F07/H01)", () => {
  const originals: Record<string, unknown> = {};

  before(async () => {
    await focusMainWindow();
    const snapshot = await settingsGetAll();
    for (const key of MUTATED_KEYS) {
      originals[key] = snapshot.values[key];
    }
  });

  after(async () => {
    try {
      await focusDashboardWindow();
    } catch {
      // Best-effort: settings_set is also allowed from the main overlay.
    }
    for (const key of MUTATED_KEYS) {
      try {
        if (originals[key] !== undefined) {
          await settingsSet(key, originals[key]);
        }
      } catch {
        // Best-effort cleanup.
      }
    }
    // Leave the dashboard on /chats so later specs can identify the overlay.
    try {
      const chatsNav = await $(
        '//button[contains(normalize-space(.), "Chats")]'
      );
      if (await chatsNav.isExisting()) {
        await chatsNav.click();
        await browser.pause(400);
      }
    } catch {
      // Best-effort cleanup.
    }
  });

  it("updates the dashboard /screenshot UI from settings-changed without reload and rehydrates after reload", async () => {
    await focusMainWindow();
    const mainHandle = await browser.getWindowHandle();
    await focusDashboardWindow();
    const dashboardHandle = await browser.getWindowHandle();
    await openDashboardPage("Screenshot", "#screenshot");

    const uniquePrompt = uniqueId("e2e-screenshot-prompt");
    const nextConfig: ScreenshotConfig = {
      mode: "auto",
      autoPrompt: uniquePrompt,
      enabled: false,
    };

    // Mark the live document so we can prove the update below was not a reload.
    await browser.execute(() => {
      (window as unknown as { __f07NoReload?: boolean }).__f07NoReload = true;
    });

    await browser.switchToWindow(mainHandle);
    await settingsSet("screenshot_config", nextConfig);
    await browser.switchToWindow(dashboardHandle);

    await browser.waitUntil(
      async () => {
        const state = await browser.execute(() => {
          const root = document.querySelector("#screenshot");
          const input = root?.querySelector(
            'input[placeholder^="Enter prompt"]'
          ) as HTMLInputElement | null;
          return {
            text: root?.textContent ?? "",
            autoPrompt: input?.value ?? null,
            sameDocument:
              (
                window as unknown as { __f07NoReload?: boolean }
              ).__f07NoReload === true,
          };
        });
        return (
          state.text.includes("Selection Mode") &&
          state.autoPrompt === uniquePrompt &&
          state.sameDocument
        );
      },
      {
        timeout: 15_000,
        timeoutMsg:
          "dashboard /screenshot did not update from settings-changed without reload",
      }
    );

    // Reload from /chats (the known boot route) and confirm Rust hydration.
    await goToChats();
    await reloadApp();
    await openDashboardPage("Screenshot", "#screenshot");
    await browser.waitUntil(
      async () => {
        const state = await browser.execute(() => {
          const root = document.querySelector("#screenshot");
          const input = root?.querySelector(
            'input[placeholder^="Enter prompt"]'
          ) as HTMLInputElement | null;
          return {
            text: root?.textContent ?? "",
            autoPrompt: input?.value ?? null,
          };
        });
        return (
          state.text.includes("Selection Mode") &&
          state.autoPrompt === uniquePrompt
        );
      },
      {
        timeout: 20_000,
        timeoutMsg:
          "dashboard /screenshot UI did not reflect screenshot_config after reload",
      }
    );
  });

  it("persists selected AI/STT provider ids and non-secret variables across reload without persisting raw keys", async () => {
    await focusDashboardWindow();
    await openDashboardPage("AI Provider", "#ai-providers");
    await $("#stt-providers").waitForExist({ timeout: 20_000 });

    const snapshot = await settingsGetAll();
    const currentAi =
      typeof snapshot.values.curl_selected_ai_provider === "string"
        ? (snapshot.values.curl_selected_ai_provider as string)
        : "";
    const currentStt =
      typeof snapshot.values.curl_selected_stt_provider === "string"
        ? (snapshot.values.curl_selected_stt_provider as string)
        : "";
    // Pick a built-in AI provider with no stored API key so opening it cannot
    // trigger a model-list network fetch.
    const aiVarsBefore =
      (snapshot.values.ai_provider_variables as ProviderVariables) ?? {};
    const aiCandidates = ["openai", "mistral"];
    const targetAi =
      aiCandidates.find(
        (id) => id !== currentAi && !aiVarsBefore[id]?.api_key
      ) ?? aiCandidates.find((id) => id !== currentAi) ?? "openai";
    const targetStt =
      currentStt === "elevenlabs-stt" ? "deepgram-stt" : "elevenlabs-stt";
    const targetSttLabel =
      targetStt === "elevenlabs-stt" ? "ElevenLabs" : "Deepgram";
    // Each built-in STT provider has a default model plus a legacy alternate;
    // pick the alternate so the persisted non-secret model change is distinct.
    const targetSttModelId =
      targetStt === "elevenlabs-stt" ? "scribe_v2_realtime" : "nova-2";
    const targetSttAltModelLabel =
      targetStt === "elevenlabs-stt"
        ? "Scribe v2 Realtime (legacy)"
        : "Nova-2 (legacy)";
    const uniqueModel = uniqueId("e2e-model");
    const uniqueAiSecret = uniqueId("e2e-ai-secret");
    const uniqueSttSecret = uniqueId("e2e-stt-secret");
    const sttRowModel = async (id: string): Promise<string> => {
      const detail = await providerGet(id);
      const raw =
        detail?.variables?.__stt_stream ?? detail?.variables?.__stt_batch;
      if (typeof raw !== "string" || !raw.trim()) return "";
      try {
        return String((JSON.parse(raw) as { model?: unknown }).model ?? "");
      } catch {
        return "";
      }
    };

    const assertSecretNotPersisted = async (secret: string): Promise<void> => {
      await browser.pause(250);
      const persistedSnapshot = await settingsGetAll();
      expect(JSON.stringify(persistedSnapshot)).not.toContain(secret);
      const leakedInLocalStorage = await browser.execute((needle: string) => {
        const hits: string[] = [];
        for (let i = 0; i < window.localStorage.length; i += 1) {
          const key = window.localStorage.key(i);
          if (!key) continue;
          const value = window.localStorage.getItem(key) ?? "";
          if (value.includes(needle)) hits.push(key);
        }
        return hits;
      }, secret);
      expect(leakedInLocalStorage).toEqual([]);
    };

    // Select the AI provider through the real dropdown.
    const aiCombo = await $("#ai-providers button[role='combobox']");
    await aiCombo.waitForExist({ timeout: 10_000 });
    await aiCombo.click();
    const aiOption = await $(
      `//*[@role="option" and normalize-space(.)="${targetAi}"]`
    );
    await aiOption.waitForExist({ timeout: 10_000 });
    await aiOption.click();

    await browser.waitUntil(
      async () => (await selectedValue("curl_selected_ai_provider")) === targetAi,
      {
        timeout: 15_000,
        timeoutMsg: "selected AI provider id was not persisted as a string id",
      }
    );

    // Edit a non-secret AI variable (model) through the UI.
    const modelInput = await $("#ai-providers input[placeholder='Enter model']");
    await modelInput.waitForExist({ timeout: 15_000 });
    await modelInput.setValue(uniqueModel);
    await browser.waitUntil(
      async () => (await providerGet(targetAi))?.variables?.model === uniqueModel,
      {
        timeout: 15_000,
        timeoutMsg: "AI provider variables did not persist to the Rust provider row",
      }
    );

    // Type an API key through the UI: it must never land in Rust settings or
    // localStorage (R4 — secrets wait for AI03's keychain import).
    const aiKeyInput = await $("#ai-providers input[type='password']");
    await aiKeyInput.waitForExist({ timeout: 15_000 });
    await aiKeyInput.setValue(uniqueAiSecret);
    expect(await aiKeyInput.getValue()).toBe(uniqueAiSecret);
    await assertSecretNotPersisted(uniqueAiSecret);

    // Select the STT provider through the real dropdown.
    const sttCombo = await $("#stt-providers button[role='combobox']");
    await sttCombo.waitForExist({ timeout: 10_000 });
    await sttCombo.click();
    const sttOption = await $(
      `//*[@role="option" and contains(normalize-space(.), "${targetSttLabel}")]`
    );
    await sttOption.waitForExist({ timeout: 10_000 });
    await sttOption.click();

    await browser.waitUntil(
      async () =>
        (await selectedValue("curl_selected_stt_provider")) === targetStt,
      {
        timeout: 15_000,
        timeoutMsg: "selected STT provider id was not persisted as a string id",
      }
    );

    // Edit the non-secret STT model through the real model dropdown. The
    // combobox order is [provider, model, language mode].
    const sttModelCombo = (
      await $$("#stt-providers button[role='combobox']")
    )[1];
    await sttModelCombo.waitForExist({ timeout: 15_000 });
    await sttModelCombo.click();
    const sttModelOption = await $(
      `//*[@role="option" and contains(normalize-space(.), "${targetSttAltModelLabel}")]`
    );
    await sttModelOption.waitForExist({ timeout: 10_000 });
    await sttModelOption.click();
    await browser.waitUntil(
      async () => (await sttRowModel(targetStt)) === targetSttModelId,
      {
        timeout: 15_000,
        timeoutMsg:
          "non-secret STT provider profile did not persist to the Rust provider row",
      }
    );

    // Type an STT key through the UI: it must never be persisted in settings,
    // localStorage, or the provider row (only the OS keychain holds it).
    const sttKeyInput = await $("#stt-providers input[type='password']");
    await sttKeyInput.waitForExist({ timeout: 15_000 });
    await sttKeyInput.setValue(uniqueSttSecret);
    expect(await sttKeyInput.getValue()).toBe(uniqueSttSecret);
    await assertSecretNotPersisted(uniqueSttSecret);
    await browser.waitUntil(
      async () => {
        const detail = await providerGet(targetStt);
        return Boolean(
          detail?.hasSecret &&
            (detail.secretMask ?? "").includes("*") &&
            !JSON.stringify(detail).includes(uniqueSttSecret)
        );
      },
      {
        timeout: 15_000,
        timeoutMsg: "STT key did not move to the keychain as a masked secret",
      }
    );

    // Rust F06 validates these keys as STRING ids, never {provider, variables}.
    const persisted = await settingsGetAll();
    expect(typeof persisted.values.curl_selected_ai_provider).toBe("string");
    expect(persisted.values.curl_selected_ai_provider).toBe(targetAi);
    expect(typeof persisted.values.curl_selected_stt_provider).toBe("string");
    expect(persisted.values.curl_selected_stt_provider).toBe(targetStt);
    const persistedSttRow = await providerGet(targetStt);
    expect(persistedSttRow?.hasSecret).toBe(true);
    expect(persistedSttRow?.secretMask ?? "").toContain("*");
    expect(JSON.stringify(persistedSttRow)).not.toContain(uniqueSttSecret);
    expect(Object.keys(persistedSttRow?.variables ?? {})).not.toContain(
      "api_key"
    );
    expect(await sttRowModel(targetStt)).toBe(targetSttModelId);
    const persistedAiRow = await providerGet(targetAi);
    expect(persistedAiRow?.variables?.model).toBe(uniqueModel);
    expect(Object.keys(persistedAiRow?.variables ?? {})).not.toContain(
      "api_key"
    );

    // Reload from /chats and confirm the dashboard hydrates both providers and
    // their per-provider non-secret variables from the Rust settings store.
    await goToChats();
    await reloadApp();
    await openDashboardPage("AI Provider", "#ai-providers");
    await $("#stt-providers").waitForExist({ timeout: 20_000 });

    await browser.waitUntil(
      async () => {
        const dom = await browser.execute(
          (sttLabel: string) => {
            const trigger = (selector: string) =>
              document.querySelector(selector)?.textContent?.trim() ?? "";
            const aiModel = document.querySelector(
              "#ai-providers input[placeholder='Enter model']"
            ) as HTMLInputElement | null;
            const aiKey = document.querySelector(
              "#ai-providers input[type='password']"
            ) as HTMLInputElement | null;
            const sttCombos = Array.from(
              document.querySelectorAll("#stt-providers button[role='combobox']")
            );
            const sttKey = document.querySelector(
              "#stt-providers input[type='password']"
            ) as HTMLInputElement | null;
            return {
              aiTrigger: trigger("#ai-providers button[role='combobox']"),
              sttTrigger: sttCombos[0]?.textContent?.trim() ?? "",
              sttModelTrigger: sttCombos[1]?.textContent?.trim() ?? "",
              aiModel: aiModel?.value ?? null,
              aiKey: aiKey?.value ?? null,
              sttKey: sttKey?.value ?? null,
              sttKeyPlaceholder: sttKey?.placeholder ?? null,
              sttMaskedReveal: Boolean(
                document.querySelector(
                  "#stt-providers button[aria-label='Show API key']"
                )
              ),
              sttHasLabel: (
                document.querySelector("#stt-providers")?.textContent ?? ""
              ).includes(sttLabel),
            };
          },
          targetSttLabel
        );
        return (
          dom.aiTrigger.includes(targetAi) &&
          dom.sttTrigger.includes(targetSttLabel) &&
          dom.sttHasLabel &&
          dom.aiModel === uniqueModel &&
          dom.sttModelTrigger.includes(targetSttAltModelLabel) &&
          dom.aiKey !== uniqueAiSecret &&
          dom.sttKey !== uniqueSttSecret &&
          dom.sttKey === "" &&
          String(dom.sttKeyPlaceholder ?? "").includes("*") &&
          dom.sttMaskedReveal === false
        );
      },
      {
        timeout: 20_000,
        timeoutMsg:
          "selected AI/STT providers or non-secret provider variables did not survive reload",
      }
    );
    await assertSecretNotPersisted(uniqueSttSecret);
  });

  it("rehydrates persisted mic consent across reload without re-prompting (R5)", async () => {
    await focusMainWindow();
    const originalConsent = (await settingsGetAll()).values.mic_consent === true;
    const originalSelectedStt =
      (await settingsGetAll()).values.curl_selected_stt_provider;
    const originalLocal = await browser.execute(() =>
      window.localStorage.getItem("mic_consent")
    );
    const conversationId = uniqueId("e2e-f07-mic");
    const conversationTitle = `E2E F07 mic consent ${conversationId}`;
    let conversationCreated = false;
    try {
      const created = await conversationsCreate({
        id: conversationId,
        title: conversationTitle,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        messages: [],
      });
      conversationCreated = true;
      expect(created.id).toBe(conversationId);

      await settingsSet("mic_consent", true);
      // ChatAudio's voice button needs a configured STT provider so clicking
      // it mounts AudioRecorder -> getMicrophoneStream -> requestMicConsent().
      await settingsSet("curl_selected_stt_provider", "deepgram-stt");

      // Reload the dashboard /chats window so its boot hydration re-reads Rust.
      await focusDashboardWindow();
      await goToChats();
      await reloadApp();
      await browser.waitUntil(
        async () =>
          (await browser.execute(() => document.body.innerText)).includes(
            conversationTitle
          ),
        {
          timeout: 20_000,
          timeoutMsg: "dashboard /chats did not list the seeded conversation",
        }
      );

      // Backend gate is re-asserted from the stored Rust decision.
      expect(await syncMicConsent()).toBe(true);
      // The UI gate's transition copy is hydrated from that Rust bool, so
      // hasMicConsent() is true even though boot deleted the legacy key.
      await browser.waitUntil(
        async () =>
          (await browser.execute(() =>
            window.localStorage.getItem("mic_consent")
          )) === "granted",
        {
          timeout: 10_000,
          timeoutMsg:
            "boot did not hydrate localStorage mic_consent from Rust (R5)",
        }
      );

      // Open the conversation so the dashboard footer renders ChatAudio, then
      // click its voice button: AudioRecorder starts immediately and must pass
      // the UI gate without showing the consent dialog again.
      const conversationCard = await $(
        `//p[contains(normalize-space(.), "${conversationTitle}")]`
      );
      await conversationCard.waitForExist({ timeout: 10_000 });
      await conversationCard.click();
      const voiceButton = await $(
        'button[data-original-title="Voice input"], button[title="Voice input"]'
      );
      await voiceButton.waitForExist({ timeout: 20_000 });
      await voiceButton.click();
      await browser.pause(1200);

      const dialogText = await browser.execute(() => document.body.innerText);
      const prompted = dialogText.includes("Use your microphone?");
      // Clean up any recorder/dialog before asserting so a failure is tidy.
      const stopButton = await $(
        'button[data-original-title="Stop recording"], button[title="Stop recording"]'
      );
      if (await stopButton.isExisting()) {
        await stopButton.click();
      }
      if (prompted) {
        const notNow = await $('//button[normalize-space(.)="Not now"]');
        if (await notNow.isExisting()) await notNow.click();
      }
      expect(prompted).toBe(false);
    } finally {
      try {
        await settingsSet("mic_consent", originalConsent);
        if (originalSelectedStt !== undefined) {
          await settingsSet(
            "curl_selected_stt_provider",
            originalSelectedStt
          );
        }
      } catch {
        // Best-effort cleanup; after() also restores settings.
      }
      try {
        await browser.execute(
          (value: string | null) => {
            if (value === null) window.localStorage.removeItem("mic_consent");
            else window.localStorage.setItem("mic_consent", value);
          },
          originalLocal
        );
      } catch {
        // Best-effort cleanup.
      }
      if (conversationCreated) {
        try {
          await conversationsDelete(conversationId);
        } catch {
          // Best-effort cleanup.
        }
      }
    }
  });
});
