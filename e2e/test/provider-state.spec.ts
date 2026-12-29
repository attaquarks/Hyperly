/**
 * Q02 — provider/state persistence E2E.
 *
 * The regression: a saved custom STT provider id was resolved against a stale
 * first-render provider list, so reloading dropped the selection; deleting a
 * provider left its variable map / selected id behind (and loadData resurrected
 * the dead selection).
 *
 * This spec seeds a real custom STT provider in the dashboard's localStorage,
 * reloads, selects it through the real STT dropdown, reloads again to prove the
 * selection survives (this is the stale-state fix), then deletes it and proves
 * the fallback + orphan cleanup. F07 migrated the selected STT id and its
 * variable map to the Rust settings store, so those assertions read Rust.
 *
 * No external network calls: the seeded provider points at a closed loopback
 * port and the test never triggers a transcription/connection request.
 */
import {
  focusDashboardWindow,
  focusMainWindow,
  lsGet,
  lsSet,
  reloadApp,
  saveArtifact,
  uniqueId,
} from "../helpers/app.ts";
import { settingsGetAll, settingsSet } from "../helpers/rust.ts";

const CUSTOM_STT_KEY = "curl_custom_speech_providers";
const SELECTED_STT_SETTING = "curl_selected_stt_provider";
const STT_VARIABLES_SETTING = "stt_provider_variables";

const safeParse = <T,>(raw: string | null, fallback: T): T => {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
};

const getSttSettings = async (): Promise<{
  selected: unknown;
  variables: Record<string, Record<string, string>>;
}> => {
  const snapshot = await settingsGetAll();
  return {
    selected: snapshot.values[SELECTED_STT_SETTING],
    variables:
      (snapshot.values[STT_VARIABLES_SETTING] as Record<
        string,
        Record<string, string>
      >) ?? {},
  };
};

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
  let originalSelectedStt: unknown;
  let originalSttVariables: unknown;

  before(async () => {
    await focusMainWindow();
    const snapshot = await settingsGetAll();
    originalSelectedStt = snapshot.values[SELECTED_STT_SETTING];
    originalSttVariables = snapshot.values[STT_VARIABLES_SETTING];
  });

  after(async () => {
    try {
      await focusDashboardWindow();
    } catch {
      // Best-effort: settings_set is also allowed from the main overlay.
    }
    try {
      if (originalSelectedStt !== undefined) {
        await settingsSet(SELECTED_STT_SETTING, originalSelectedStt);
      }
    } catch {
      // Best-effort cleanup.
    }
    try {
      if (originalSttVariables !== undefined) {
        await settingsSet(STT_VARIABLES_SETTING, originalSttVariables);
      }
    } catch {
      // Best-effort cleanup.
    }
    // Drop the seeded provider from localStorage if the test failed before the
    // UI deletion ran.
    try {
      const existing = safeParse<Array<{ id?: string }>>(
        await lsGet(CUSTOM_STT_KEY),
        []
      ).filter((provider) => provider.id !== providerId);
      await lsSet(CUSTOM_STT_KEY, JSON.stringify(existing));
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

  it("keeps a selected custom STT provider across reload, then cleans up on delete", async () => {
    await focusDashboardWindow();

    // Seed a realistic custom STT record + its saved variable map.
    const seededProvider = {
      id: providerId,
      isCustom: true,
      name: providerName,
      curl: `curl -X POST http://127.0.0.1:59999/transcribe -H "Authorization: Bearer {{API_KEY}}" -d "{{AUDIO}}"`,
      responseContentPath: "text",
      streaming: false,
    };
    const existingProviders = safeParse<Array<{ id?: string }>>(
      await lsGet(CUSTOM_STT_KEY),
      []
    ).filter((provider) => provider.id !== providerId);
    await lsSet(
      CUSTOM_STT_KEY,
      JSON.stringify([...existingProviders, seededProvider])
    );

    const existingSettings = await getSttSettings();
    await settingsSet(STT_VARIABLES_SETTING, {
      ...existingSettings.variables,
      [providerId]: {
        api_key: "e2e-state-key",
        model: "e2e-state-model",
      },
    });

    // Reload so the app loads the seeded provider through its real loadData.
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
      async () => (await getSttSettings()).selected === providerId,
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
      async () =>
        (await selectedSttTriggerText()).includes(providerName),
      {
        timeout: 15_000,
        timeoutMsg:
          "selected custom STT provider did not survive reload (stale-state regression)",
      }
    );
    const kept = await getSttSettings();
    expect(typeof kept.selected).toBe("string");
    expect(kept.selected).toBe(providerId);
    expect(kept.variables[providerId]?.model).toBe("e2e-state-model");
    // R4: boot strips raw secret-named entries from Rust provider maps.
    expect(JSON.stringify(kept.variables[providerId] ?? {})).not.toContain(
      "e2e-state-key"
    );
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
        const variables =
          (snapshot.values[STT_VARIABLES_SETTING] as Record<
            string,
            unknown
          >) ?? {};
        const providers = safeParse<Array<{ id?: string }>>(
          await lsGet(CUSTOM_STT_KEY),
          []
        );
        return (
          selected !== providerId &&
          typeof selected === "string" &&
          selected.length > 0 &&
          !(providerId in variables) &&
          !providers.some((provider) => provider.id === providerId)
        );
      },
      {
        timeout: 15_000,
        timeoutMsg:
          "deleting the selected provider did not fall back and clean stored state",
      }
    );

    // Fallback is a real built-in STT provider (Deepgram is first) and the
    // deleted provider's saved variables are gone.
    const afterDelete = await getSttSettings();
    expect(afterDelete.selected).toBe("deepgram-stt");
    expect(providerId in afterDelete.variables).toBe(false);
    expect(await selectedSttTriggerText()).toContain("Deepgram");

    await saveArtifact("q02-deleted-provider-fallback");
  });
});
