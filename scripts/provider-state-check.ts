// Provider state frontend invariants (Q02).
//
// WHY THIS EXISTS
// ---------------
// Deleting or reloading a provider used to leave dead state behind:
//   * a saved custom STT id was resolved against a STALE React state array
//     (first-mount empty), so the selection was silently lost on load;
//   * deleting a provider called configure_stt_streaming WITHOUT the required
//     channel (and did so even for AI deletes), leaving live STT sessions up;
//   * the deleted provider's variable map / vision overrides / selected id
//     stayed in localStorage — and loadData resurrected the dead selection;
//   * the storage listener closed over the first-render loadData;
//   * useSettings only refreshed variable fields when the provider id changed;
//   * useWindow could leak its focus listener if it resolved after unmount;
//   * shortcut sync ran twice (useApp + app.context).
//
// THIS SCRIPT drives the REAL pure selection resolvers under Node's type
// stripping and asserts the ownership fixes on the real source files.
//
// Run with: node --experimental-strip-types scripts/provider-state-check.ts

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const read = (relPath: string): string => {
  try {
    return readFileSync(join(ROOT, relPath), "utf8");
  } catch {
    return "";
  }
};

/** Compare code, not prose: comments legitimately describe old behavior. */
const code = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

type Failure = { where: string; problem: string };
const failures: Failure[] = [];
const fail = (where: string, problem: string): void => {
  failures.push({ where, problem });
};
const expect = (cond: boolean, where: string, what: string): void => {
  if (!cond) fail(where, what);
};

console.log("=".repeat(72));
console.log("provider state - selection resolution + deletion cleanup (Q02)");
console.log("=".repeat(72));

// ---------------------------------------------------------------------------
// 1. Pure selection resolution (real module, mocked provider lists).
// ---------------------------------------------------------------------------
const { resolveSavedAiSelection, resolveSavedSttSelection, sttFallbackProviderId } =
  await import("file://" + join(ROOT, "src/lib/provider-state.ts"));

const knownAi = [
  { id: "openai", isCustom: false },
  { id: "custom-ai-1", isCustom: true },
];
const knownStt = [
  { id: "deepgram-stt", isCustom: false },
  { id: "custom-stt-1", isCustom: true },
];

{
  const kept = resolveSavedAiSelection(
    { provider: "custom-ai-1", variables: { api_key: "x" } },
    knownAi
  );
  expect(
    kept.changed === false &&
      kept.selection.provider === "custom-ai-1" &&
      kept.selection.variables.api_key === "x",
    "resolveSavedAiSelection",
    "a known AI id (including a custom provider) must survive with its variables"
  );

  const cleared = resolveSavedAiSelection(
    { provider: "deleted-ai", variables: { api_key: "x" } },
    knownAi
  );
  expect(
    cleared.changed === true &&
      cleared.selection.provider === "" &&
      Object.keys(cleared.selection.variables).length === 0,
    "resolveSavedAiSelection",
    "a deleted/unknown AI id must clear cleanly (no dead id preserved)"
  );

  const empty = resolveSavedAiSelection(null, knownAi);
  expect(
    empty.changed === false && empty.selection.provider === "",
    "resolveSavedAiSelection",
    "no saved AI selection resolves to an empty selection"
  );
}

{
  const kept = resolveSavedSttSelection(
    { provider: "custom-stt-1", variables: { model: "m" } },
    knownStt,
    "deepgram-stt"
  );
  expect(
    kept.changed === false &&
      kept.selection.provider === "custom-stt-1" &&
      kept.selection.variables.model === "m",
    "resolveSavedSttSelection",
    "a saved custom STT id present in the FRESHLY loaded list must survive"
  );

  const fallback = resolveSavedSttSelection(
    { provider: "deleted-stt", variables: { api_key: "x", model: "m" } },
    knownStt,
    "deepgram-stt"
  );
  expect(
    fallback.changed === true &&
      fallback.selection.provider === "deepgram-stt" &&
      Object.keys(fallback.selection.variables).length === 0,
    "resolveSavedSttSelection",
    "a deleted STT id falls back to the first built-in and drops dead variables"
  );

  const none = resolveSavedSttSelection(null, knownStt, "deepgram-stt");
  expect(
    none.changed === false && none.selection.provider === "deepgram-stt",
    "resolveSavedSttSelection",
    "no saved STT selection starts at the built-in fallback"
  );

  expect(
    sttFallbackProviderId(knownStt) === "deepgram-stt" &&
      sttFallbackProviderId([]) === "",
    "sttFallbackProviderId",
    "STT deletion fallback is the first built-in provider"
  );
}

// ---------------------------------------------------------------------------
// 2. Deletion cleanup in CustomProviderList.
// ---------------------------------------------------------------------------
const providerList = code(
  read("src/pages/dev/components/byok/CustomProviderList.tsx")
);
expect(
  /if \(kind === "stt"\) \{[\s\S]*?for \(const channel of \["system", "microphone"\] as const\)[\s\S]*?invoke\("configure_stt_streaming", \{ config: null, channel \}\)/.test(
    providerList
  ),
  "CustomProviderList",
  "STT deletes must stop BOTH streaming channels with explicit channel values"
);
expect(
  /if \(kind === "stt"\) \{[\s\S]*?configure_stt_streaming/.test(providerList),
  "CustomProviderList",
  "configure_stt_streaming teardown must be gated to STT deletes only (never AI)"
);
expect(
  /removeProviderVariables\(kind, id\)/.test(providerList) &&
    /removeVisionOverridesForProvider\(id\)/.test(providerList),
  "CustomProviderList",
  "deleting a provider must remove its variable map entry and vision overrides"
);
expect(
  /sttFallbackProviderId\(SPEECH_TO_TEXT_PROVIDERS\)/.test(providerList) &&
    /onSetSelectedAIProvider\(\{ provider: "", variables: \{\} \}\)/.test(
      providerList
    ),
  "CustomProviderList",
  "deleting the selected provider resets STT to the built-in fallback and AI to empty"
);

// ---------------------------------------------------------------------------
// 3. Storage cleanup helpers.
// ---------------------------------------------------------------------------
const variables = code(read("src/lib/storage/provider-variables.ts"));
expect(
  /export const removeProviderVariables/.test(variables) &&
    /delete map\[providerId\]/.test(variables),
  "provider-variables",
  "removeProviderVariables must drop the provider's entry from the map"
);

const aiStorage = code(read("src/lib/storage/ai-providers.ts"));
expect(
  /export function removeVisionOverridesForProvider/.test(aiStorage) &&
    /key\.startsWith\(prefix\)/.test(aiStorage),
  "ai-providers",
  "removeVisionOverridesForProvider must drop every providerId::model override"
);

// ---------------------------------------------------------------------------
// 4. app.context: fresh list, stale-closure fix, selected-id cleanup.
// ---------------------------------------------------------------------------
const appContext = code(read("src/contexts/app.context.tsx"));
expect(
  /const knownStt = \[\.\.\.SPEECH_TO_TEXT_PROVIDERS, \.\.\.sttList\]/.test(
    appContext
  ) &&
    !/resolveSavedSttSelection\([\s\S]{0,200}customSttProviders/.test(
      appContext
    ),
  "app.context",
  "saved STT selection must resolve against the freshly loaded sttList, not stale customSttProviders state"
);
expect(
  /resolveSavedAiSelection\(/.test(appContext) &&
    /safeLocalStorage\.removeItem\(STORAGE_KEYS\.SELECTED_AI_PROVIDER\)/.test(
      appContext
    ) &&
    /safeLocalStorage\.removeItem\(STORAGE_KEYS\.SELECTED_STT_PROVIDER\)/.test(
      appContext
    ),
  "app.context",
  "loadData/handlers must clear stored selected ids when the provider is gone"
);
expect(
  /const loadDataRef = useRef\(loadData\)/.test(appContext) &&
    /loadDataRef\.current = loadData/.test(appContext) &&
    /loadDataRef\.current\(\)/.test(appContext),
  "app.context",
  "the storage listener must call the latest loadData via ref (no first-render closure leak)"
);
expect(
  !/const resolveSttSelection = \(/.test(appContext),
  "app.context",
  "the duplicate local resolveSttSelection helper must be gone"
);

// ---------------------------------------------------------------------------
// 5. useSettings variable refresh depends on the provider definition.
// ---------------------------------------------------------------------------
const useSettings = code(read("src/hooks/useSettings.ts"));
expect(
  /\[selectedAIProvider\.provider, selectedAiCurl\]/.test(useSettings) &&
    /\[selectedSttProvider\.provider, selectedSttCurl\]/.test(useSettings),
  "useSettings",
  "variable extraction effects must depend on the provider definition/curl, not only the id"
);

// ---------------------------------------------------------------------------
// 6. useWindow focus-listener async disposal guard.
// ---------------------------------------------------------------------------
const useWindow = code(read("src/hooks/useWindow.ts"));
expect(
  /let disposed = false;/.test(useWindow) &&
    /if \(disposed\) \{[\s\S]*?cleanup\(\);/.test(useWindow),
  "useWindow",
  "a focus listener resolving after unmount must dispose itself instead of leaking"
);

// ---------------------------------------------------------------------------
// 7. Single shortcut-sync owner.
// ---------------------------------------------------------------------------
const useApp = code(read("src/hooks/useApp.ts"));
expect(
  !/update_shortcuts/.test(useApp) && !/initializeShortcuts/.test(useApp),
  "useApp",
  "duplicate shortcut sync must be removed from useApp"
);
expect(
  /invoke\("update_shortcuts", \{ config \}\)/.test(appContext),
  "app.context",
  "app.context must remain the single shortcut-sync owner"
);

// ---------------------------------------------------------------------------
// 8. E2E hook must keep the Rust overlay_surface_state command intact.
// ---------------------------------------------------------------------------
const rustLib = code(read("src-tauri/src/lib.rs"));
const rustWinActivation = code(read("src-tauri/src/win_activation.rs"));
expect(
  /overlay_surface_state/.test(rustLib) &&
    /pub fn overlay_surface_state/.test(rustWinActivation),
  "src-tauri/src",
  "overlay_surface_state must remain registered/implemented (E2E depends on it)"
);

if (failures.length > 0) {
  console.error(`FAIL - provider state invariants broken (${failures.length}):`);
  for (const failure of failures) {
    console.error(`  - [${failure.where}] ${failure.problem}`);
  }
  process.exit(1);
}

console.log(
  "PASS - provider state: selection resolution, deletion cleanup, stale-closure and hook fixes hold."
);
