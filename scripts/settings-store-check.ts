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
const { LEGACY_KEYS, SETTINGS_KEYS } = await import(
  "file://" + join(ROOT, "src/lib/rust/settings.ts")
);
expect(rustKeys.length > 0, "Rust legacy key map found");
for (const key of rustKeys) {
  expect(
    (LEGACY_KEYS as readonly string[]).includes(key),
    `boot importer includes legacy key '${key}'`
  );
}
for (const key of LEGACY_KEYS) {
  expect(rustKeys.includes(key), `Rust maps legacy key '${key}'`);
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

if (failures.length > 0) {
  console.error(`settings-store-check: ${failures.length} failure(s):`);
  for (const f of failures) console.error(`  ✗ ${f}`);
  process.exit(1);
}
console.log("settings-store-check: Rust settings seam and legacy import invariants hold");
