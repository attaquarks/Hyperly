/**
 * H01 (AI01 slice) — provider store, OS keychain secrets, origin binding,
 * legacy AI import real-app E2E.
 *
 * Drives the REAL AI01 Tauri commands from `src-tauri/src/db/commands.rs`:
 * provider_list / provider_get / provider_save / provider_delete /
 * provider_copy_secret / provider_import_legacy. No external network; the
 * provider templates point at non-existent `.e2e.example` HTTPS hosts and are
 * never called.
 *
 * Secrets are asserted to be masked-only in every returned DTO/settings
 * snapshot. Created providers and settings are restored in after(), which also
 * leaves the dashboard on /chats.
 */
import {
  focusDashboardWindow,
  focusMainWindow,
  uniqueId,
} from "../helpers/app.ts";
import {
  providerCopySecret,
  providerDelete,
  providerGet,
  providerImportLegacy,
  providerList,
  providerSave,
  settingsGetAll,
  settingsSet,
  type ProviderTemplate,
} from "../helpers/rust.ts";

const makeTemplate = (host: string): ProviderTemplate => ({
  method: "POST",
  url: `https://${host}/v1/chat/completions`,
  headers: {
    "Content-Type": "application/json",
    Authorization: "Bearer {{API_KEY}}",
  },
  body: {
    model: "{{MODEL}}",
    messages: [{ role: "user", content: "{{TEXT}}" }],
  },
  responseContentPath: "choices[0].message.content",
  streaming: true,
});

describe("Provider secrets and origin binding (AI01/H01)", () => {
  const providerId = uniqueId("e2e-provider");
  const providerName = `E2E Provider ${providerId}`;
  const legacyId = uniqueId("e2e-legacy-ai");
  const secretKey = `sk-e2e-secret-${uniqueId("key")}`;
  const replacementKey = `sk-e2e-restored-${uniqueId("key")}`;
  const legacySecret = `sk-e2e-legacy-${uniqueId("key")}`;
  let originalSelectedAi: unknown;
  let originalAiVariables: unknown;

  before(async () => {
    await focusMainWindow();
    const snapshot = await settingsGetAll();
    originalSelectedAi = snapshot.values.curl_selected_ai_provider;
    originalAiVariables = snapshot.values.ai_provider_variables;
  });

  after(async () => {
    for (const id of [providerId, legacyId]) {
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

  it("masks secrets, invalidates on origin change, restores with a new key, copies without reveal, and cleans up on delete", async () => {
    await focusMainWindow();

    const templateA = makeTemplate("api-a.e2e.example");
    const templateB = makeTemplate("api-b.e2e.example");

    const saved = await providerSave({
      id: providerId,
      kind: "ai",
      name: providerName,
      template: templateA,
      variables: { MODEL: "e2e-model", region: "e2e-visible" },
      supportsImages: true,
      streaming: true,
      apiKey: secretKey,
    });
    expect(saved.id).toBe(providerId);
    expect(saved.hasSecret).toBe(true);
    expect(saved.needsReentry).toBe(false);
    expect(typeof saved.secretMask).toBe("string");
    expect(saved.secretMask).toBeTruthy();
    expect(saved.secretMask).toContain("*");
    expect(saved.secretMask).not.toBe(secretKey);
    expect(saved.secretMask?.includes(secretKey)).toBe(false);
    expect(JSON.stringify(saved)).not.toContain(secretKey);

    const listAfterSave = await providerList();
    const listed = listAfterSave.find((item) => item.id === providerId);
    expect(listed).toBeDefined();
    expect(listed?.hasSecret).toBe(true);
    expect(listed?.secretMask).toBe(saved.secretMask);
    expect(JSON.stringify(listAfterSave)).not.toContain(secretKey);

    const detail = await providerGet(providerId);
    expect(detail).not.toBeNull();
    expect(detail?.hasSecret).toBe(true);
    expect(detail?.needsReentry).toBe(false);
    expect(detail?.template?.url).toBe(templateA.url);
    expect(detail?.variables.MODEL).toBe("e2e-model");
    expect(detail?.variables.region).toBe("e2e-visible");
    expect(JSON.stringify(detail)).not.toContain(secretKey);
    expect(JSON.stringify(detail?.template)).toContain("{{API_KEY}}");
    expect(JSON.stringify(await settingsGetAll())).not.toContain(secretKey);

    // Origin change without a new key must delete the stored secret and flag
    // re-entry instead of binding the old key to the new host.
    const originChanged = await providerSave({
      id: providerId,
      kind: "ai",
      name: providerName,
      template: templateB,
      variables: { MODEL: "e2e-model", region: "e2e-visible" },
      supportsImages: true,
      streaming: true,
    });
    expect(originChanged.hasSecret).toBe(false);
    expect(originChanged.secretMask).toBeNull();
    expect(originChanged.needsReentry).toBe(true);
    expect(JSON.stringify(originChanged)).not.toContain(secretKey);

    const invalidatedDetail = await providerGet(providerId);
    expect(invalidatedDetail?.hasSecret).toBe(false);
    expect(invalidatedDetail?.secretMask).toBeNull();
    expect(invalidatedDetail?.needsReentry).toBe(true);
    expect(invalidatedDetail?.template?.url).toBe(templateB.url);
    expect(await providerCopySecret(providerId)).toBe(false);

    // Saving a new key on the new origin restores the secret and clears
    // needsReentry.
    const restored = await providerSave({
      id: providerId,
      kind: "ai",
      name: providerName,
      template: templateB,
      variables: { MODEL: "e2e-model", region: "e2e-visible" },
      supportsImages: true,
      streaming: true,
      apiKey: replacementKey,
    });
    expect(restored.hasSecret).toBe(true);
    expect(restored.needsReentry).toBe(false);
    expect(restored.secretMask).toBeTruthy();
    expect(restored.secretMask).not.toBe(replacementKey);
    expect(restored.secretMask?.includes(replacementKey)).toBe(false);
    expect(JSON.stringify(restored)).not.toContain(replacementKey);

    const restoredDetail = await providerGet(providerId);
    expect(restoredDetail?.hasSecret).toBe(true);
    expect(restoredDetail?.needsReentry).toBe(false);
    expect(JSON.stringify(restoredDetail)).not.toContain(replacementKey);
    expect(JSON.stringify(restoredDetail)).not.toContain(secretKey);

    const copied = await providerCopySecret(providerId);
    expect(copied).toBe(true);
    expect(typeof copied).toBe("boolean");

    // Selecting the provider then deleting it clears the stored selection.
    const selectedSnapshot = await settingsSet(
      "curl_selected_ai_provider",
      providerId
    );
    expect(selectedSnapshot.values.curl_selected_ai_provider).toBe(providerId);

    await providerDelete(providerId);
    expect(await providerGet(providerId)).toBeNull();
    expect(
      (await providerList()).some((item) => item.id === providerId)
    ).toBe(false);
    expect(await providerCopySecret(providerId)).toBe(false);
    const afterDelete = await settingsGetAll();
    expect(afterDelete.values.curl_selected_ai_provider).toBe("");
  });

  it("imports legacy providers idempotently, scrubs the template and leaves no raw key in settings", async () => {
    await focusMainWindow();

    const legacyCurl = `curl https://api.legacy.e2e.example/v1/chat/completions -H "Authorization: Bearer ${legacySecret}" -H "Content-Type: application/json" -d '{"model":"legacy-model","messages":[]}'`;
    const payload = {
      customAiProviders: JSON.stringify([
        {
          id: legacyId,
          name: `E2E Legacy ${legacyId}`,
          curl: legacyCurl,
          responseContentPath: "choices[0].message.content",
          streaming: false,
        },
      ]),
      aiProviderVariables: JSON.stringify({
        [legacyId]: { api_key: legacySecret, model: "legacy-model" },
      }),
      selectedAiProvider: legacyId,
    };

    const first = await providerImportLegacy(payload);
    expect(typeof first.version).toBe("number");
    expect(first.version).toBeGreaterThanOrEqual(1);
    expect(typeof first.alreadyImported).toBe("boolean");
    expect(Array.isArray(first.imported)).toBe(true);
    expect(Array.isArray(first.skipped)).toBe(true);
    expect(Array.isArray(first.needsReentry)).toBe(true);

    if (!first.alreadyImported) {
      expect(first.imported).toContain(legacyId);
      expect(first.skipped).not.toContain(legacyId);
      expect(first.needsReentry).not.toContain(legacyId);
      const detail = await providerGet(legacyId);
      expect(detail).not.toBeNull();
      expect(detail?.hasSecret).toBe(true);
      expect(detail?.needsReentry).toBe(false);
      expect(typeof detail?.secretMask).toBe("string");
      expect(detail?.secretMask).toContain("*");
      expect(detail?.secretMask?.includes(legacySecret)).toBe(false);
      expect(detail?.variables.model).toBe("legacy-model");
      expect(JSON.stringify(detail)).not.toContain(legacySecret);
      const templateWire = JSON.stringify(detail?.template);
      expect(templateWire).toContain("{{API_KEY}}");
      expect(templateWire).not.toContain(legacySecret);

      const snapshot = await settingsGetAll();
      const snapshotWire = JSON.stringify(snapshot);
      expect(snapshotWire).not.toContain(legacySecret);
      const variables = snapshot.values.ai_provider_variables as Record<
        string,
        Record<string, string>
      >;
      expect(variables?.[legacyId]?.model).toBe("legacy-model");
      expect(JSON.stringify(variables?.[legacyId] ?? {})).not.toContain(
        legacySecret
      );
      expect(snapshot.values.curl_selected_ai_provider).toBe(legacyId);
    } else {
      // Dirty DB: the one-time marker was already written, so assert the
      // idempotent shape and that no secret leaked into settings.
      expect(first.imported).toEqual([]);
      expect(first.skipped).toEqual([]);
      expect(first.needsReentry).toEqual([]);
      expect(JSON.stringify(await settingsGetAll())).not.toContain(
        legacySecret
      );
    }

    const second = await providerImportLegacy(payload);
    expect(second.alreadyImported).toBe(true);
    expect(second.version).toBe(first.version);
    expect(second.imported).toEqual([]);
    expect(second.skipped).toEqual([]);
    expect(second.needsReentry).toEqual([]);
    expect(JSON.stringify(await settingsGetAll())).not.toContain(legacySecret);

    // Remove the imported row (also clears the selected pointer when it was
    // set by this import); after() restores the original settings.
    await providerDelete(legacyId);
    expect(await providerGet(legacyId)).toBeNull();
    expect(await providerCopySecret(legacyId)).toBe(false);
  });
});
