// Settings-store seam guard — the localStorage -> Rust settings migration (F07).
//
// Proves the boot importer covers every legacy key Rust's importer maps, and
// that the migrated keys are no longer read/written directly through
// localStorage by the UI modules. Cosmetic prefs stay local by design.
//
// Run with:  node --experimental-strip-types scripts/settings-store-check.ts

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const failures: string[] = [];

const read = (rel: string): string => {
  try {
    return readFileSync(join(ROOT, rel), "utf8");
  } catch {
    return "";
  }
};

/** Compare code, not prose: comments legitimately describe old behavior. */
const stripComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

const expect = (cond: boolean, label: string): void => {
  if (!cond) failures.push(label);
};

// 1. The TS legacy-key list must match the Rust importer exactly.
const rustSettings = read("src-tauri/app-core/src/db/settings.rs");
const mapStart = rustSettings.indexOf("fn map_legacy_key");
const mapEnd = rustSettings.indexOf("fn parse_legacy_bool");
const rustKeys = [
  ...rustSettings.slice(mapStart, mapEnd).matchAll(/"([a-z_.]+)" => keys::/g),
].map((m) => m[1]);
const {
  LEGACY_KEYS,
  PROVIDER_LEGACY_KEYS,
  SETTINGS_KEYS,
} = await import("file://" + join(ROOT, "src/lib/rust/settings.ts"));
expect(rustKeys.length > 0, "Rust legacy key map found");
// F07 R4: provider-state keys stay in localStorage for AI03/STT02's
// verify-before-delete keychain import; every other mapped key is imported.
const providerLegacyKeys = [
  "ai_provider_variables",
  "stt_provider_variables",
  "curl_selected_ai_provider",
  "curl_selected_stt_provider",
];
expect(
  JSON.stringify([...PROVIDER_LEGACY_KEYS]) === JSON.stringify(providerLegacyKeys),
  "PROVIDER_LEGACY_KEYS lists exactly the secret-bearing provider keys"
);
for (const key of rustKeys) {
  if (providerLegacyKeys.includes(key)) {
    expect(
      !(LEGACY_KEYS as readonly string[]).includes(key),
      `boot importer leaves provider key '${key}' for AI03/STT02`
    );
  } else {
    expect(
      (LEGACY_KEYS as readonly string[]).includes(key),
      `boot importer includes legacy key '${key}'`
    );
  }
}
for (const key of LEGACY_KEYS) {
  expect(rustKeys.includes(key), `Rust maps legacy key '${key}'`);
  expect(
    !providerLegacyKeys.includes(key),
    `LEGACY_KEYS must not contain provider key '${key}'`
  );
}

// 2. Boot calls the importer and removes keys only after success.
const settingsModule = read("src/lib/rust/settings.ts");
expect(
  /await stateImportLegacy\(entries\);\s*for \(const key of Object\.keys\(entries\)\) safeRemove\(key\);/.test(
    settingsModule
  ),
  "legacy keys are deleted only after state_import_legacy succeeds"
);
expect(
  /await scrubSecretProviderVariables\(\)/.test(settingsModule) &&
    /hasSecretVariable\(record\)/.test(settingsModule) &&
    /filterSecretVariables\(record\)/.test(settingsModule),
  "boot scrubs any secret-named provider variables already in Rust settings (R4)"
);
expect(
  /settings-changed/.test(read("src-tauri/src/db/commands.rs")),
  "Rust emits settings-changed"
);

// 3. Migrated UI seams read the Rust settings cache, not localStorage.
const seams = [
  ["src/contexts/app.context.tsx", /getSetting\(|refreshSettings\(|subscribeSettingsChanged/],
  ["src/hooks/useSystemPrompts.ts", /setSetting\(|getSetting\(/],
  ["src/hooks/useSettings.ts", /setScreenshotConfiguration\(/],
  ["src/hooks/useSystemAudio.ts", /getSetting\(|setSetting\(/],
  ["src/lib/vad-config.ts", /getSetting\(|setSetting\(/],
  ["src/lib/storage/shortcuts.storage.ts", /getSetting\(|setSetting\(/],
  ["src/lib/storage/response-settings.storage.ts", /getSetting\(|setSetting\(/],
  ["src/lib/storage/personal-context.storage.ts", /getSetting\(|setSetting\(/],
  ["src/lib/mic-consent.ts", /syncMicConsent|settings_set/],
  ["src/lib/storage/provider-variables.ts", /getSetting\(|setSetting\(/],
  ["src/hooks/useHistory.ts", /openConversationInOverlay/],
  ["src/hooks/useCompletion.ts", /conversation-open/],
];
for (const [path, pattern] of seams as Array<[string, RegExp]>) {
  expect(pattern.test(read(path)), `${path} uses the Rust settings seam`);
}

// 4. No direct localStorage access for migrated keys in the UI modules.
const migratedStorageKeys = [
  "SYSTEM_PROMPT",
  "SELECTED_SYSTEM_PROMPT_ID",
  "PERSONAL_CONTEXT",
  "INTERVIEW_CONTEXT_ENABLED",
  "RESPONSE_SETTINGS",
  "SCREENSHOT_CONFIG",
  "SELECTED_AUDIO_DEVICES",
  "SYSTEM_AUDIO_LISTEN_MODE",
  "SYSTEM_AUDIO_CAPTURE_BEHAVIOR",
  "SYSTEM_AUDIO_QUICK_ACTIONS",
  "SHORTCUTS",
  "AI_PROVIDER_VISION_OVERRIDES",
  "AI_PROVIDER_VARIABLES",
  "STT_PROVIDER_VARIABLES",
  "listen_mic_with_system",
  "vad_config",
];
const uiFiles = [
  "src/contexts/app.context.tsx",
  "src/hooks/useSystemPrompts.ts",
  "src/hooks/useSettings.ts",
  "src/hooks/useSystemAudio.ts",
  "src/lib/vad-config.ts",
  "src/lib/aec/index.ts",
  "src/lib/storage/shortcuts.storage.ts",
  "src/lib/storage/response-settings.storage.ts",
  "src/lib/storage/personal-context.storage.ts",
  "src/lib/storage/ai-providers.ts",
  "src/lib/storage/provider-variables.ts",
  "src/pages/audio/components/AudioSelection.tsx",
];
for (const file of uiFiles) {
  const src = read(file);
  for (const key of migratedStorageKeys) {
    expect(
      !new RegExp(
        `(?:localStorage|safeLocalStorage)\\.(?:getItem|setItem|removeItem)\\(\\s*(?:STORAGE_KEYS\\.${key}|["']${key}["'])`
      ).test(src),
      `${file} does not access localStorage[${key}]`
    );
  }
}

// 5. Cosmetic preferences stay local.
expect(
  /storageKey = STORAGE_KEYS\.THEME/.test(
    read("src/contexts/theme.context.tsx")
  ) && !Object.values(SETTINGS_KEYS as Record<string, unknown>).includes("theme"),
  "theme stays in localStorage"
);
expect(
  /CURSOR_VISIBLE_DEFAULT_MIGRATION_KEY/.test(
    read("src/lib/storage/customizable.storage.ts")
  ),
  "customizable (transparency/overlay size/cursor) stays local"
);

// 6. Provider variables live in the Rust settings store, never localStorage,
// and only non-secret variable entries may be persisted (F07 R4).
const providerVariables = stripComments(
  read("src/lib/storage/provider-variables.ts")
);
expect(
  !/(?:localStorage|safeLocalStorage)/.test(providerVariables),
  "provider-variables.ts does not touch localStorage"
);
expect(
  /getSetting<unknown>\(\s*settingsKey\(kind\)/.test(providerVariables) &&
    /void setSetting\(settingsKey\(kind\), map\)/.test(providerVariables),
  "provider-variables.ts reads/writes ai_provider_variables and stt_provider_variables through Rust settings"
);
const { isSecretVariableKey, filterSecretVariables } = await import(
  "file://" + join(ROOT, "src/lib/secret-variables.ts")
);
expect(
  isSecretVariableKey("api_key") &&
    isSecretVariableKey("API_KEY") &&
    isSecretVariableKey("apiKey") &&
    isSecretVariableKey("X_API_KEY") &&
    isSecretVariableKey("access_token") &&
    isSecretVariableKey("client_secret") &&
    isSecretVariableKey("password") &&
    !isSecretVariableKey("model") &&
    !isSecretVariableKey("language") &&
    !isSecretVariableKey("stt_language"),
  "secret-variable classifier catches secret names without hiding non-secrets"
);
expect(
  JSON.stringify(
    filterSecretVariables({
      model: "m",
      api_key: "sk-secret",
      API_KEY: "sk-secret",
      auth_token: "tok",
      language: "en",
    })
  ) === JSON.stringify({ model: "m", language: "en" }),
  "filterSecretVariables strips secret entries from Rust provider maps"
);
expect(
  /isSecretVariableKey\(name\)/.test(providerVariables) &&
    /filterSecretVariables\(/.test(providerVariables) &&
    /sessionSecrets/.test(providerVariables),
  "provider-variables.ts keeps secrets in session memory only, never in Rust settings"
);

// 7. Selected AI/STT provider settings persist string ids only (F06 expects
// a string), and the sync effects cannot loop on settings-changed reloads.
const appContextCode = stripComments(read("src/contexts/app.context.tsx"));
expect(
  /setSetting\(\s*SETTINGS_KEYS\.SELECTED_AI_PROVIDER,\s*selectedAIProvider\.provider\s*\)/.test(
    appContextCode
  ) &&
    /setSetting\(\s*SETTINGS_KEYS\.SELECTED_STT_PROVIDER,\s*selectedSttProvider\.provider\s*\)/.test(
      appContextCode
    ),
  "selected-provider sync effects write string ids"
);
expect(
  !/setSetting\(\s*SETTINGS_KEYS\.SELECTED_(?:AI|STT)_PROVIDER,\s*(?:selectedAIProvider|selectedSttProvider|resolved\w*\.selection|saved\w*Selection)\s*[,)]/.test(
    appContextCode
  ),
  "selected-provider settings never persist provider/selection objects"
);
expect(
  /getSetting<string>\(\s*SETTINGS_KEYS\.SELECTED_AI_PROVIDER,\s*""\s*\)\s*!==\s*selectedAIProvider\.provider/.test(
    appContextCode
  ) &&
    /getSetting<string>\(\s*SETTINGS_KEYS\.SELECTED_STT_PROVIDER,\s*""\s*\)\s*!==\s*selectedSttProvider\.provider/.test(
      appContextCode
    ) &&
    /\},\s*\[selectedAIProvider\.provider\]\s*\);/.test(appContextCode) &&
    /\},\s*\[selectedSttProvider\.provider\]\s*\);/.test(appContextCode),
  "selected-provider sync effects depend on .provider and only write when the cache differs"
);
const { parseSelectedProviderId } = await import(
  "file://" + join(ROOT, "src/lib/provider-state.ts")
);
expect(
  parseSelectedProviderId("groq") === "groq" &&
    parseSelectedProviderId(
      '{"provider":"groq","variables":{"api_key":"x"}}'
    ) === "groq" &&
    parseSelectedProviderId("") === "" &&
    parseSelectedProviderId(null) === "" &&
    parseSelectedProviderId("{bad json") === "",
  "parseSelectedProviderId accepts a string id or a legacy JSON-object string"
);

// 8. Rust provider-id bridge: a provider imported via provider_import_legacy
// exists in Rust before localStorage sees it, so selection resolution must
// treat known Rust ids as valid and keep their variables (provider-secrets.spec
// CI failure: loadData wiped the freshly imported selection/variables).
const {
  knownProviderIdsFromList,
  rustKnownProviders,
  emptyKnownProviderIds,
} = await import("file://" + join(ROOT, "src/lib/rust/provider-ids.ts"));
const { resolveSavedAiSelection, resolveSavedSttSelection } = await import(
  "file://" + join(ROOT, "src/lib/provider-state.ts")
);
const ids = knownProviderIdsFromList([
  { id: "e2e-legacy-ai", kind: "ai" },
  { id: "e2e-legacy-stt", kind: "stt" },
]);
expect(
  ids.ai.has("e2e-legacy-ai") &&
    ids.stt.has("e2e-legacy-stt") &&
    emptyKnownProviderIds().ai.size === 0,
  "knownProviderIdsFromList partitions Rust provider ids by kind"
);
{
  const knownAi = rustKnownProviders([{ id: "openai" } as never], ids.ai);
  const resolved = resolveSavedAiSelection(
    { provider: "e2e-legacy-ai", variables: { model: "legacy-model" } },
    knownAi
  );
  expect(
    resolved.changed === false &&
      resolved.selection.provider === "e2e-legacy-ai" &&
      resolved.selection.variables.model === "legacy-model",
    "Rust-known AI provider id survives loadData with its variables"
  );
  const deleted = resolveSavedAiSelection(
    { provider: "deleted-provider", variables: { model: "stale" } },
    knownAi
  );
  expect(
    deleted.changed === true && deleted.selection.provider === "",
    "unknown AI provider id is still cleared (Q02 delete fallback)"
  );
  const knownStt = rustKnownProviders(
    [{ id: "deepgram-stt" } as never],
    ids.stt
  );
  const sttResolved = resolveSavedSttSelection(
    { provider: "e2e-legacy-stt", variables: { language: "en" } },
    knownStt,
    "deepgram-stt"
  );
  expect(
    sttResolved.changed === false &&
      sttResolved.selection.provider === "e2e-legacy-stt",
    "Rust-known STT provider id survives loadData"
  );
  const sttDeleted = resolveSavedSttSelection(
    { provider: "deleted-stt", variables: {} },
    knownStt,
    "deepgram-stt"
  );
  expect(
    sttDeleted.changed === true &&
      sttDeleted.selection.provider === "deepgram-stt",
    "unknown STT provider id still falls back to built-in (Q02)"
  );
}
const syncBridge = read("src/lib/rust/settings-sync.ts");
expect(
  /await refreshKnownProviderIds\(\);[\s\S]*?emitChanged\(key\)/.test(syncBridge),
  "settings-changed refreshes Rust provider ids before loadData subscribers run"
);
expect(
  /\.then\(refreshKnownProviderIds\)[\s\S]*?\.then\(loadData\)/.test(appContextCode) &&
    /rustKnownProviders\(/.test(appContextCode),
  "app.context hydrates Rust provider ids on boot and uses them in selection resolution"
);

// 9. F07 R10: no side effects inside React state updaters; prompt selection
// persists through the wrapper exactly once.
expect(
  !/set(?:SystemPromptState|SelectedAudioDevicesState|ScreenshotConfigurationState)\(\s*\(prev\)\s*=>\s*\{[^}]*setSetting/.test(
    appContextCode
  ) &&
    /const setSystemPrompt:[\s\S]{0,400}?const next =[\s\S]{0,120}?setSystemPromptState\(next\);[\s\S]{0,120}?void setSetting\(SETTINGS_KEYS\.SYSTEM_PROMPT, next\)/.test(
      appContextCode
    ) &&
    /const setSelectedAudioDevices:[\s\S]{0,400}?const next =[\s\S]{0,120}?setSelectedAudioDevicesState\(next\);[\s\S]{0,120}?void setSetting\(SETTINGS_KEYS\.SELECTED_AUDIO_DEVICES, next\)/.test(
      appContextCode
    ) &&
    /const setScreenshotConfiguration:[\s\S]{0,400}?const next =[\s\S]{0,120}?setScreenshotConfigurationState\(next\);[\s\S]{0,120}?void setSetting\(SETTINGS_KEYS\.SCREENSHOT_CONFIG, next\)/.test(
      appContextCode
    ),
  "app.context persists settings outside React state updaters (R10)"
);
const promptsCode = stripComments(read("src/hooks/useSystemPrompts.ts"));
expect(
  !/setSetting\(\s*SETTINGS_KEYS\.SYSTEM_PROMPT/.test(promptsCode) &&
    (promptsCode.match(/setSystemPrompt\(DEFAULT_SYSTEM_PROMPT\);\s*void setSetting/g) ??
      []).length === 0,
  "useSystemPrompts has no duplicate SYSTEM_PROMPT writes (R10)"
);
const syncConsent = stripComments(read("src/lib/rust/settings-sync.ts"));
const consentModule = stripComments(read("src/lib/mic-consent.ts"));
expect(
  /hydrateMicConsent\(granted\)/.test(syncConsent) &&
    /export const hydrateMicConsent/.test(consentModule) &&
    /hydratedConsent !== null\s*\?\s*hydratedConsent/.test(consentModule) &&
    /hydrateMicConsent\(granted\)/.test(
      stripComments(read("src/lib/rust/settings.ts"))
    ),
  "mic consent gate is hydrated from Rust after sync/reload (R5)"
);

if (failures.length > 0) {
  console.error(`settings-store-check: ${failures.length} failure(s):`);
  for (const f of failures) console.error(`  ✗ ${f}`);
  process.exit(1);
}
console.log("settings-store-check: Rust settings seam and legacy import invariants hold");
