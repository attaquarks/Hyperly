/**
 * Dashboard provider configuration coverage:
 * - the two-block AI/STT layout and removed legacy rows
 * - built-in STT models/language modes, key visibility/copy + persistence
 * - built-in Test connection error path (no network needed)
 * - custom STT streaming/batch form fields, placeholders, advanced layers,
 *   save + delete
 * - Rust backend transliteration + bundled test sample commands
 *
 * No external STT/AI network calls are made: missing credentials exercise the
 * local validation paths so CI stays deterministic.
 */
import { focusDashboardWindow } from "../helpers/app.ts";

const artifactsDir = process.env.E2E_ARTIFACTS_DIR
  ? process.env.E2E_ARTIFACTS_DIR
  : "e2e/artifacts";

const invoke = <T = unknown>(command: string, args?: Record<string, unknown>) =>
  browser.execute(
    (cmd, payload) =>
      (
        window as unknown as {
          __TAURI_INTERNALS__: {
            invoke: (c: string, a?: Record<string, unknown>) => Promise<unknown>;
          };
        }
      ).__TAURI_INTERNALS__.invoke(cmd, payload),
    command,
    args
  ) as Promise<T>;

after(async () => {
  // Leave the dashboard on its default /chats route so later specs (smoke)
  // can still identify the main overlay window by URL.
  try {
    await focusDashboardWindow();
    const chatsNav = await $('//button[contains(normalize-space(.), "Chats")]');
    if (await chatsNav.isExisting()) {
      await chatsNav.click();
      await browser.pause(400);
    }
  } catch {
    // Best-effort cleanup; a failure here is reported by the failing test.
  }
});

const openAiProviderPage = async (): Promise<void> => {
  await focusDashboardWindow();
  const nav = await $('//button[contains(normalize-space(.), "AI Provider")]');
  await nav.waitForExist({ timeout: 30_000 });
  await nav.click();
  await $("#ai-providers").waitForExist({ timeout: 20_000 });
  await $("#stt-providers").waitForExist({ timeout: 20_000 });
};

const sttComboboxes = () =>
  $$("#stt-providers button[role='combobox']");

const chooseFromCombobox = async (index: number, text: string) => {
  const combos = await sttComboboxes();
  await combos[index].click();
  const option = $(
    `//*[@role="option" and contains(normalize-space(.), "${text}")]`
  );
  await option.waitForExist({ timeout: 10_000 });
  await option.click();
  await browser.pause(250);
};

const selectOptionByText = async (text: string) => {
  const option = $(
    `//*[@role="option" and contains(normalize-space(.), "${text}")]`
  );
  await option.waitForExist({ timeout: 10_000 });
  await option.click();
  await browser.pause(250);
};

describe("Dashboard provider configuration", () => {
  it("renders the two provider blocks without legacy METHOD rows", async () => {
    await openAiProviderPage();

    const aiText = await (await $("#ai-providers")).getText();
    const sttText = await (await $("#stt-providers")).getText();

    expect(aiText).toContain("Choose your AI provider");
    expect(aiText).toContain("Select AI Provider");
    expect(sttText).toContain("Choose your STT Provider");
    expect(sttText).toContain("Select STT Provider");

    for (const legacy of ["METHOD:", "Method:", "Streaming verification", "Check streaming"]) {
      expect(aiText).not.toContain(legacy);
      expect(sttText).not.toContain(legacy);
    }

    await browser.saveScreenshot(`${artifactsDir}/08-provider-blocks.png`);

    // Evidence-only dark capture of the cleaned minimal dashboard. Restore the
    // prior stored theme even if the screenshot step fails.
    const storedTheme = (await browser.execute(() =>
      window.localStorage.getItem("theme")
    )) as string | null;
    const originalTheme =
      storedTheme === "light" || storedTheme === "dark" || storedTheme === "system"
        ? storedTheme
        : null;
    const expectedDark = (await browser.execute((theme: string | null) => {
      if (theme === "dark") return true;
      if (theme === "light") return false;
      return window.matchMedia("(prefers-color-scheme: dark)").matches;
    }, originalTheme)) as boolean;
    const applyTheme = async (theme: string | null): Promise<void> => {
      await browser.execute((value: string | null) => {
        if (value === null) window.localStorage.removeItem("theme");
        else window.localStorage.setItem("theme", value);
        window.dispatchEvent(
          new StorageEvent("storage", {
            key: "theme",
            newValue: value ?? "system",
          })
        );
      }, theme);
    };
    try {
      await applyTheme("dark");
      await browser.waitUntil(
        async () =>
          (await browser.execute(() =>
            document.documentElement.classList.contains("dark")
          )) === true,
        {
          timeout: 10_000,
          timeoutMsg: "dashboard did not enter dark theme for evidence capture",
        }
      );
      await browser.pause(250);
      await browser.saveScreenshot(
        `${artifactsDir}/dashboard-dark-minimal.png`
      );
    } finally {
      await applyTheme(originalTheme);
      await browser.waitUntil(
        async () =>
          (await browser.execute(() =>
            document.documentElement.classList.contains("dark")
          )) === expectedDark,
        {
          timeout: 10_000,
          timeoutMsg: "dashboard did not restore the prior theme after capture",
        }
      );
    }
  });

  it("configures built-in STT models/language modes, persists masked keys, and shows Test connection", async () => {
    await openAiProviderPage();
    const provider = await $("#stt-providers");

    // Provider dropdown lists every built-in provider.
    await chooseFromCombobox(0, "Deepgram");
    await browser.pause(300);

    const apiKey = await $("#stt-providers input[type='password']");
    await apiKey.waitForExist({ timeout: 10_000 });
    await apiKey.setValue("e2e-deepgram-key");
    expect(await apiKey.getValue()).toBe("e2e-deepgram-key");

    // Eye + copy controls exist on a freshly typed (not yet masked) input.
    expect(await $("#stt-providers button[aria-label='Show API key']").isExisting()).toBe(true);
    expect(await $("#stt-providers button[aria-label='Copy API key']").isExisting()).toBe(true);
    await browser.waitUntil(
      async () => {
        const detail = await invoke<{ hasSecret?: boolean }>(
          "provider_get",
          { id: "deepgram-stt" }
        );
        return detail?.hasSecret === true;
      },
      {
        timeout: 10_000,
        timeoutMsg: "typed Deepgram key was not stored in the Rust keychain",
      }
    );

    // Switch away and back: the key comes back MASKED from the Rust provider
    // store/keychain (never revealed into the DOM), with copy through Rust.
    await chooseFromCombobox(0, "ElevenLabs");
    await browser.pause(300);
    await chooseFromCombobox(0, "Deepgram");
    await browser.pause(300);
    const restoredKey = await $("#stt-providers input[type='password']");
    expect(await restoredKey.getValue()).toBe("");
    expect(await restoredKey.getAttribute("placeholder")).toContain("*");
    expect(await $("#stt-providers button[aria-label='Show API key']").isExisting()).toBe(false);
    expect(await $("#stt-providers button[aria-label='Copy API key']").isExisting()).toBe(true);
    const savedDeepgram = await invoke<{
      hasSecret?: boolean;
      secretMask?: string | null;
    }>("provider_get", { id: "deepgram-stt" });
    expect(savedDeepgram?.hasSecret).toBe(true);
    expect(savedDeepgram?.secretMask ?? "").toContain("*");
    expect(JSON.stringify(savedDeepgram)).not.toContain("e2e-deepgram-key");

    // Model dropdown has only the exact main + legacy ids; Nova-2 disables auto.
    await chooseFromCombobox(1, "Nova-2 (legacy)");
    const combos = await sttComboboxes();
    await combos[2].click();
    const optionTexts = await $$('//*[@role="option"]').map((el) => el.getText());
    expect(optionTexts.some((t) => t.includes("Auto-detect language"))).toBe(false);
    expect(optionTexts.some((t) => t.includes("Specific language"))).toBe(true);
    await selectOptionByText("Specific language");

    // Nova-3 has both modes again.
    await chooseFromCombobox(1, "Nova-3");
    const combosAgain = await sttComboboxes();
    await combosAgain[2].click();
    const nova3Options = await $$('//*[@role="option"]').map((el) => el.getText());
    expect(nova3Options.some((t) => t.includes("Auto-detect language"))).toBe(true);
    await selectOptionByText("Auto-detect language");

    // Test connection exists and reports a local validation error without a
    // key. Pick a built-in provider that has no saved key in this run.
    await chooseFromCombobox(0, "Sarvam AI");
    await browser.pause(300);
    const sttBlock = await $("#stt-providers");
    const testButton = await sttBlock.$(
      './/button[normalize-space(.)="Test connection"]'
    );
    await testButton.waitForExist({ timeout: 10_000 });
    await testButton.click();
    const error = await sttBlock.$("p.text-red-500");
    await error.waitForExist({ timeout: 10_000 });
    expect(await error.getText()).toContain("API key");

    await browser.saveScreenshot(`${artifactsDir}/09-stt-builtin-config.png`);
  });

  it("opens the custom STT form with streaming/batch layers and saves/removes a provider", async () => {
    await openAiProviderPage();
    const add = await $('//button[contains(normalize-space(.), "Add custom STT provider")]');
    await add.waitForExist({ timeout: 10_000 });
    await add.click();

    // Streaming basic fields + in-field placeholder hints (vanish on input).
    const wsUrl = await $("input[placeholder*='wss://api.example.com']");
    await wsUrl.waitForExist({ timeout: 10_000 });
    expect(await $("input[placeholder*='API key (optional for localhost']").isExisting()).toBe(true);
    expect(await $("input[placeholder='Model id, e.g. saaras:v4']").isExisting()).toBe(true);

    // Advanced streaming settings contain templates, event paths and delta toggle.
    const advancedStreaming = await $('//button[contains(., "Advanced streaming settings")]');
    await advancedStreaming.click();
    await $("input[placeholder*='key=value; key2=value2']").waitForExist({ timeout: 10_000 });
    const bodyText = await browser.execute(() => document.body.innerText);
    expect(bodyText).toContain("Init after marker");
    expect(bodyText).toContain("Accumulate partial deltas");

    // Batch toggle reveals batch fields + advanced batch settings.
    const batchCheckbox = await $('//label[contains(., "Batch (HTTP)")]/input');
    await batchCheckbox.click();
    await $("input[placeholder*='audio/transcriptions']").waitForExist({ timeout: 10_000 });
    const advancedBatch = await $('//button[contains(., "Advanced batch settings")]');
    await advancedBatch.click();
    await $("input[placeholder*='model={{MODEL}}']").waitForExist({ timeout: 10_000 });

    // Both path sections expose a Test connection button.
    const testButtons = await $$('//button[normalize-space(.)="Test connection"]');
    expect(testButtons.length).toBeGreaterThanOrEqual(2);

    // Fill and save a localhost-only custom provider (no network calls).
    const customSecret = "e2e-custom-stt-secret";
    await $("input[placeholder='My STT provider']").setValue("E2E Custom STT");
    await $("input[placeholder*='wss://api.example.com']").setValue(
      "ws://localhost:59999/ws"
    );
    await $("input[placeholder*='API key (optional for localhost']").setValue(
      customSecret
    );
    await $("input[placeholder='Model id, e.g. saaras:v4']").setValue("e2e-model");
    // Batch was enabled for field checks; turn it off so only streaming validates.
    const batchCheckboxAgain = await $('//label[contains(., "Batch (HTTP)")]/input');
    await batchCheckboxAgain.click();

    const save = await $('//button[normalize-space(.)="Save provider"]');
    await save.click();
    await browser.waitUntil(
      async () =>
        (await browser.execute(() => document.body.innerText)).includes(
          "E2E Custom STT"
        ),
      { timeout: 10_000, timeoutMsg: "saved custom STT provider did not appear" }
    );
    const listText = await browser.execute(() => document.body.innerText);
    expect(listText).toContain("E2E Custom STT");
    expect(listText).toContain("streaming");
    const leaked = await browser.execute((secret: string) => {
      const hits: string[] = [];
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const key = window.localStorage.key(i);
        if (!key) continue;
        if ((window.localStorage.getItem(key) ?? "").includes(secret)) {
          hits.push(key);
        }
      }
      return hits;
    }, customSecret);
    expect(leaked).toEqual([]);

    await browser.saveScreenshot(`${artifactsDir}/10-custom-stt-form.png`);

    const deleteBtn = await $('button[aria-label="Delete E2E Custom STT"]');
    await deleteBtn.waitForExist({ timeout: 10_000 });
    await deleteBtn.click();
    await browser.waitUntil(
      async () =>
        !(await browser.execute(() =>
          document.body.innerText.includes("E2E Custom STT")
        )),
      { timeout: 10_000, timeoutMsg: "saved test provider was not removed" }
    );
  });

  it("built-in AI provider shows Test connection and validates missing key locally", async () => {
    await openAiProviderPage();
    const ai = await $("#ai-providers");
    const combos = await ai.$$("button[role='combobox']");
    await combos[0].click();
    await selectOptionByText("mistral");

    // Provide the non-secret model so the only missing required variable is
    // the API key (the openai row may carry state left by earlier specs).
    const modelInput = await ai.$("input[placeholder='Enter model']");
    if (await modelInput.isExisting()) {
      await modelInput.setValue("mistral-small");
    }

    const testButton = await ai.$(
      './/button[normalize-space(.)="Test connection"]'
    );
    await testButton.waitForExist({ timeout: 10_000 });
    await testButton.click();
    const error = await ai.$("p.text-red-500");
    await error.waitForExist({ timeout: 15_000 });
    expect(await error.getText()).toMatch(/Missing required variable|API key|api_key/i);
  });

  it("Rust backend exposes Hinglish transliteration and the bundled test sample", async () => {
    await focusDashboardWindow();

    const devanagari = await invoke<string>("transliterate_hinglish", {
      text: "इसराइल यानी कि pro India आदमी",
    });
    expect(devanagari.toLowerCase()).toContain("isarail");
    expect(devanagari.toLowerCase()).toContain("yani");
    expect(devanagari.toLowerCase()).toContain("india");
    expect(/[\u0900-\u097F]/.test(devanagari)).toBe(false);

    const latin = "Israel yani ke pro India aadmi";
    expect(await invoke<string>("transliterate_hinglish", { text: latin })).toBe(latin);

    const sample = await invoke<string>("stt_test_sample_base64");
    expect(typeof sample).toBe("string");
    expect(sample.length).toBeGreaterThan(10_000);
  });
});
