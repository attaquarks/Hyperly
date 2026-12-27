/**
 * H01 (F06 slice) — Rust settings store + legacy import real-app E2E.
 *
 * Drives the REAL F06 Tauri commands from `src-tauri/src/db/commands.rs`:
 * settings_get_all / settings_set / settings_reset validation + persistence
 * across reload, idempotent state_import_legacy with malformed entries skipped,
 * settings_clear_dead_letter_audio, sync_mic_consent, and
 * open_conversation_in_overlay. No external network and no SQL plugin call.
 *
 * Settings/mic consent/marker state are captured first and restored in after().
 */
import {
  focusDashboardWindow,
  focusMainWindow,
  reloadApp,
  uniqueId,
} from "../helpers/app.ts";
import {
  openConversationInOverlay,
  settingsClearDeadLetterAudio,
  settingsGetAll,
  settingsReset,
  settingsSet,
  stateImportLegacy,
  syncMicConsent,
  transcriptAddDeadLetter,
  transcriptListDeadLetters,
} from "../helpers/rust.ts";

describe("Rust settings and legacy import (F06/H01)", () => {
  let originalAecEnabled: boolean | null = null;
  let originalMicConsent: boolean | null = null;
  let stateImportTouched = false;
  let stateImportInitiallyDone: boolean | null = null;
  let markerResetDuringTest = false;

  const expectRejected = async (
    action: () => Promise<unknown>
  ): Promise<void> => {
    let error: unknown = null;
    try {
      await action();
    } catch (caught) {
      error = caught;
    }
    expect(error).not.toBeNull();
  };

  before(async () => {
    await focusMainWindow();
    const snapshot = await settingsGetAll();
    const aec = snapshot.values.aec_enabled;
    const mic = snapshot.values.mic_consent;
    expect(typeof aec).toBe("boolean");
    expect(typeof mic).toBe("boolean");
    originalAecEnabled = aec as boolean;
    originalMicConsent = mic as boolean;
  });

  after(async () => {
    try {
      if (originalAecEnabled !== null) {
        await settingsSet("aec_enabled", originalAecEnabled);
      }
    } catch {
      // Best-effort cleanup.
    }
    try {
      if (originalMicConsent !== null) {
        await settingsSet("mic_consent", originalMicConsent);
      }
    } catch {
      // Best-effort cleanup.
    }
    try {
      if (stateImportInitiallyDone === true && markerResetDuringTest) {
        // Test failed after clearing the marker: restore it by running an
        // empty idempotent import (which writes the version marker).
        await stateImportLegacy({});
      } else if (stateImportInitiallyDone === false && stateImportTouched) {
        // The DB was clean before this spec; remove the marker our test wrote
        // so the real boot import path can still run later.
        await settingsReset("legacy_import_version");
      }
    } catch {
      // Best-effort cleanup.
    }
    // Leave the dashboard on /chats so later specs can identify the overlay.
    try {
      await focusDashboardWindow();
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

  it("persists a validated setting across reload and resets to its default", async () => {
    await focusMainWindow();

    const snapshot = await settingsGetAll();
    expect(snapshot.values && typeof snapshot.values).toBe("object");
    const original = snapshot.values.aec_enabled;
    expect(typeof original).toBe("boolean");
    originalAecEnabled = original as boolean;

    const toggled = !original;
    const setSnapshot = await settingsSet("aec_enabled", toggled);
    expect(setSnapshot.values.aec_enabled).toBe(toggled);

    await reloadApp();
    await focusMainWindow();

    const afterReload = await settingsGetAll();
    expect(afterReload.values.aec_enabled).toBe(toggled);

    // Deleting the row falls back to the documented boolean default (true).
    const resetSnapshot = await settingsReset("aec_enabled");
    expect(resetSnapshot.values.aec_enabled).toBe(true);
  });

  it("rejects an unknown key and a wrong-typed value without writing", async () => {
    await focusMainWindow();

    await expectRejected(() =>
      settingsSet(`__e2e_unknown_${uniqueId("key")}`, true)
    );
    await expectRejected(() => settingsSet("aec_enabled", "not-a-boolean"));

    const snapshot = await settingsGetAll();
    expect(typeof snapshot.values.aec_enabled).toBe("boolean");
  });

  it("imports legacy state once, reports malformed entries as skipped, and is idempotent", async () => {
    await focusMainWindow();

    const payload = { mic_consent: "definitely-not-a-boolean" };
    let first = await stateImportLegacy(payload);
    stateImportTouched = true;
    stateImportInitiallyDone = first.alreadyImported;

    if (first.alreadyImported) {
      // The DB was already imported (or a prior spec/boot wrote the marker).
      // Clear only the marker so the malformed-entry import path is exercised,
      // then restore the marker via the import itself.
      markerResetDuringTest = true;
      await settingsReset("legacy_import_version");
      first = await stateImportLegacy(payload);
      markerResetDuringTest = false;
    }

    expect(typeof first.version).toBe("number");
    expect(first.version).toBeGreaterThanOrEqual(1);
    expect(first.alreadyImported).toBe(false);
    expect(Array.isArray(first.imported)).toBe(true);
    expect(Array.isArray(first.skipped)).toBe(true);
    expect(first.skipped).toContain("mic_consent");
    expect(first.imported).not.toContain("mic_consent");

    const second = await stateImportLegacy(payload);
    expect(second.version).toBe(first.version);
    expect(second.alreadyImported).toBe(true);
    expect(Array.isArray(second.imported)).toBe(true);
    expect(Array.isArray(second.skipped)).toBe(true);
    expect(second.imported).toEqual([]);
    expect(second.skipped).toEqual([]);
  });

  it("clears dead-letter audio and reports the removed count", async () => {
    await focusMainWindow();

    const audioBase64 = Buffer.from(
      `e2e clear dead letter ${uniqueId("audio")}`
    ).toString("base64");
    const created = await transcriptAddDeadLetter({
      source: "microphone",
      audioBase64,
      attempts: 1,
      error: "e2e clear dead letter fixture",
      conversationId: null,
    });
    expect(created.id).toBeGreaterThan(0);

    const beforeClear = await transcriptListDeadLetters(50);
    expect(beforeClear.some((item) => item.id === created.id)).toBe(true);

    const cleared = await settingsClearDeadLetterAudio();
    expect(typeof cleared).toBe("number");
    expect(cleared).toBeGreaterThanOrEqual(1);

    const afterClear = await transcriptListDeadLetters(50);
    expect(afterClear.some((item) => item.id === created.id)).toBe(false);
  });

  it("syncs persisted mic consent and resolves open_conversation_in_overlay", async () => {
    await focusMainWindow();

    const snapshot = await settingsGetAll();
    const original = snapshot.values.mic_consent;
    expect(typeof original).toBe("boolean");
    originalMicConsent = original as boolean;

    const toggled = !original;
    await settingsSet("mic_consent", toggled);
    const synced = await syncMicConsent();
    expect(synced).toBe(toggled);

    // Restore immediately as well as in after() so no later test observes the
    // temporary consent change.
    await settingsSet("mic_consent", original);

    const conversationId = uniqueId("e2e-open-conversation");
    let resolved = false;
    try {
      await openConversationInOverlay(conversationId);
      resolved = true;
    } catch (error) {
      throw new Error(
        `open_conversation_in_overlay failed: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
    expect(resolved).toBe(true);
  });
});
