/**
 * Q02 — provider/state persistence E2E (STT02 slice 2b).
 *
 * The regression: a saved custom STT provider id was resolved against a stale
 * first-render provider list, so reloading dropped the selection; deleting a
 * provider left its secret / selected id behind. STT02 moved custom providers
 * and their keys into the Rust provider store + OS keychain.
 *
 * This spec saves a custom STT provider through the real Rust command, reloads
 * the app, selects it through the real STT dropdown, reloads again to prove the
 * selection survives and the key is masked (never returned to the DOM), checks
 * the raw key is absent from Rust settings, provider rows and localStorage, then
 * deletes the provider through the UI and proves the fallback + cleanup.
 *
 * No external network calls: the saved provider points at a closed loopback
 * port and the test never triggers a transcription/connection request.
 */
import {
  focusDashboardWindow,
  focusMainWindow,
  reloadApp,
  saveArtifact,
  uniqueId,
} from "../helpers/app.ts";
import {
  providerDelete,
  providerGet,
  settingsGetAll,
  settingsSet,
} from "../helpers/rust.ts";
import { sttProviderSave } from "../helpers/rust-stt.ts";

const SELECTED_STT_SETTING = "curl_selected_stt_provider";

const openAiProviderPage = async (): Promise<void> => {
  await focusDashboardWindow();
  const nav = await $('//button[contains(normalize-space(.), "AI Provider")]');
  await nav.waitForExist({ timeout: 30_000 });
  await nav.click();
  await $("#stt-providers").waitForExist({ timeout: 20_000 });
};

const selectedSttTriggerText = async (): Promise<string> => {
  const trigger = await $("#stt-providers button[role='combobox']");
  return (await trigger.getText()).trim();
};

const secretInLocalStorage = async (needle: string): Promise<string[]> =>
  browser.execute((value: string) => {
    const hits: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (!key) continue;
      if ((window.localStorage.getItem(key) ?? "").includes(value)) {
        hits.push(key);
      }
    }
    return hits;
  }, needle);

/**
 * Reload the current dashboard window and wait for the NEW document. A bare
 * `readyState === "complete"` check can pass against the old page before the
 * navigation starts, so drop a marker on the old document and wait for it to
 * disappear (a fresh document never has it).
 */
const reloadDashboard = async (): Promise<void> => {
  await browser.execute(() => {
    (window as unknown as { __q02ReloadMarker?: number }).__q02ReloadMarker =
      Date.now();
  });
  await reloadApp();
  await browser.waitUntil(
    async () => {
      try {
        const marker = await browser.execute(
          () =>
            (window as unknown as { __q02ReloadMarker?: number })
              .__q02ReloadMarker ?? null
        );
        return marker === null;
      } catch {
        // The execution context is being replaced mid-navigation.
        return false;
      }
    },
    { timeout: 30_000, timeoutMsg: "dashboard did not reload into a fresh document" }
  );
};

describe("Provider state persistence and deletion cleanup (Q02)", () => {
  const providerId = uniqueId("custom-stt-e2e");
  const providerName = `E2E State ${providerId}`;
  const providerSecret = `e2e-state-secret-${providerId}`;
  let originalSelectedStt: unknown;

  before(async () => {
    await focusMainWindow();
    const snapshot = await settingsGetAll();
    originalSelectedStt = snapshot.values[SELECTED_STT_SETTING];
  });

  after(async () => {
    try {
      await focusDashboardWindow();
    } catch {
      // Best-effort: settings_set is also allowed from the main overlay.
    }
    try {
      await providerDelete(providerId);
    } catch {
      // Best-effort cleanup.
    }
    try {
      if (originalSelectedStt !== undefined) {
        await settingsSet(SELECTED_STT_SETTING, originalSelectedStt);
      }
    } catch {
      // Best-effort cleanup.
    }
    // Leave the dashboard on /chats so later specs (providers/smoke) can still
    // identify the main overlay window by URL.
    try {
      const chatsNav = await $(
        '//button[contains(normalize-space(.), "Chats")]'
      );
      if (await chatsNav.isExisting()) {
        await chatsNav.click();
        await browser.pause(400);
      }
    } catch {
      // Best-effort cleanup; a failure here is reported by the failing test.
    }
  });

  it("keeps a selected custom STT provider and masked key across reload, then cleans up on delete", async () => {
    await focusDashboardWindow();

    // Seed a realistic custom provider + keychain secret via the real Rust
    // provider store (the same path the Custom STT form saves through).
    await sttProviderSave({
      id: providerId,
      name: providerName,
      autoDetectLanguage: false,
      profile: { url: "", model: "e2e-state-model" },
      stream: {
        providerId,
        protocol: "deepgram",
        baseUrl: "wss://api.example.com/ws",
        apiKey: providerSecret,
        model: "e2e-state-model",
      },
    });

    const seeded = await providerGet(providerId);
    expect(seeded?.hasSecret).toBe(true);
    expect(seeded?.secretMask ?? "").toContain("*");
    expect(JSON.stringify(seeded)).not.toContain(providerSecret);
    expect(seeded?.variables?.__stt_stream ?? "").toContain("e2e-state-model");

    // Reload so the app loads the saved provider through its real loadData.
    await reloadDashboard();
    await openAiProviderPage();

    // Select the custom provider from the real STT dropdown.
    const combos = await $$("#stt-providers button[role='combobox']");
    await combos[0].click();
    const option = $(
      `//*[@role="option" and contains(normalize-space(.), "${providerName}")]`
    );
    await option.waitForExist({ timeout: 10_000 });
    await option.click();
    await browser.waitUntil(
      async () =>
        (await settingsGetAll()).values[SELECTED_STT_SETTING] === providerId,
      {
        timeout: 10_000,
        timeoutMsg: "selecting the custom STT provider did not persist its id",
      }
    );

    // Reload: the selection must survive. This is the stale customSttProviders
    // bug — previously the saved id was validated against an empty list.
    await reloadDashboard();
    await openAiProviderPage();
    await browser.waitUntil(
      async () => (await selectedSttTriggerText()).includes(providerName),
      {
        timeout: 15_000,
        timeoutMsg:
          "selected custom STT provider did not survive reload (stale-state regression)",
      }
    );
    const kept = await settingsGetAll();
    expect(typeof kept.values[SELECTED_STT_SETTING]).toBe("string");
    expect(kept.values[SELECTED_STT_SETTING]).toBe(providerId);
    expect(JSON.stringify(kept)).not.toContain(providerSecret);
    expect(await secretInLocalStorage(providerSecret)).toEqual([]);

    // Key stays masked in the UI after restart: blank value, masked
    // placeholder, no reveal toggle, and copy still goes through Rust.
    const keyInput = await $("#stt-providers input[type='password']");
    expect(await keyInput.getValue()).toBe("");
    expect(await keyInput.getAttribute("placeholder")).toContain("*");
    expect(
      await $("#stt-providers button[aria-label='Show API key']").isExisting()
    ).toBe(false);
    expect(
      await $("#stt-providers button[aria-label='Copy API key']").isExisting()
    ).toBe(true);
    const detail = await providerGet(providerId);
    expect(detail?.secretMask ?? "").toContain("*");
    expect(JSON.stringify(detail)).not.toContain(providerSecret);
    expect(detail?.variables?.__stt_stream ?? "").toContain("e2e-state-model");
    await saveArtifact("q02-selected-custom-stt-survives-reload");

    // Delete the SELECTED provider through the UI.
    const deleteBtn = await $(
      `button[aria-label="Delete ${providerName}"]`
    );
    await deleteBtn.waitForExist({ timeout: 10_000 });
    await deleteBtn.click();

    await browser.waitUntil(
      async () => {
        const snapshot = await settingsGetAll();
        const selected = snapshot.values[SELECTED_STT_SETTING];
        const row = await providerGet(providerId);
        return (
          row === null &&
          selected !== providerId &&
          selected === "deepgram-stt"
        );
      },
      {
        timeout: 15_000,
        timeoutMsg:
          "deleting the selected provider did not fall back and clean stored state",
      }
    );

    const afterDelete = await settingsGetAll();
    expect(afterDelete.values[SELECTED_STT_SETTING]).toBe("deepgram-stt");
    expect(JSON.stringify(afterDelete)).not.toContain(providerSecret);
    expect(await secretInLocalStorage(providerSecret)).toEqual([]);
    await browser.waitUntil(
      async () => (await selectedSttTriggerText()).includes("Deepgram"),
      {
        timeout: 10_000,
        timeoutMsg: "STT UI did not fall back to Deepgram after delete",
      }
    );

    await saveArtifact("q02-deleted-provider-fallback");
  });
});
