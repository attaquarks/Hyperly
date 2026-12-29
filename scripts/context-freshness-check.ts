// Context freshness guard — the system prompt / personal context / response
// style chain.
//
// WHY THIS EXISTS
// ---------------
// The reported defect: the user updated the system prompt for a NEW interview
// and the overlay kept answering from the PREVIOUS one — even after a full
// restart. Root cause (verified in source): the dashboard's prompt EDIT updated
// the SQLite row and React state, but never the stored copy
// (localStorage[SYSTEM_PROMPT]) that the overlay reads and a restart reloads —
// so edits were invisible to the model forever unless the prompt was re-SELECTED.
// A second, invisible source (the legacy SYSTEM_AUDIO_CONTEXT override, whose UI
// no longer exists) could silently replace the prompt with old text.
//
// THIS SCRIPT ENFORCES (Rust composer owns the AI request path after AI04)
//   1. the Rust prompt composer contract: personal context FIRST, then the
//      base prompt, then response length, language, markdown rules;
//   2. every response-length option contributes its prompt (Rust tests);
//   3. the dashboard edit PERSISTS the effective prompt to the Rust settings
//      store (both keys) so the overlay updates live and a restart reads it;
//   4. a sole prompt with no stored selection is auto-selected (edits apply);
//   5. the overlay reloads on Rust settings-changed events;
//   6. the legacy invisible override is gone from every Listen prompt site;
//   7. request-time reads: Rust chat_start reads a fresh settings snapshot per
//      request and composes via PromptComposer; fetchAIResponse forwards the
//      base prompt + rawSystemPrompt flag (no TS composer/stale localStorage);
//   8. the responses-page controls write the same Rust setting the request reads.
//// Run with:  node scripts/context-freshness-check.ts

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

type Failure = { where: string; problem: string };
const failures: Failure[] = [];

const read = (relPath: string): string => {
  try {
    return readFileSync(join(ROOT, relPath), "utf8");
  } catch {
    return "";
  }
};

const fail = (where: string, problem: string): void => {
  failures.push({ where, problem });
};

const expect = (cond: boolean, where: string, what: string): void => {
  if (!cond) fail(where, what);
};

// ---------------------------------------------------------------------------
// 1+2. The Rust prompt composer contract (F08/AI04 cutover).
// ---------------------------------------------------------------------------
const rustPrompt = read("src-tauri/app-core/src/ai/prompt.rs");
const rustPresets = read("src-tauri/app-core/src/ai/presets.rs");
const rustCommands = read("src-tauri/src/ai_commands.rs");

expect(
  /pub fn compose_enhanced_system_prompt/.test(rustPrompt) &&
    /find_prompt\(&input\.length_prompts/.test(rustPrompt) &&
    /find_prompt\(&input\.language_prompts/.test(rustPrompt) &&
    /sections\.push\(input\.markdown_instructions/.test(rustPrompt),
  "Rust prompt composer",
  "the Rust composer must implement context + base + length + language + markdown"
);

const rustPromptOrder = [
  "if !context.is_empty()",
  "find_prompt(&input.length_prompts",
  "find_prompt(&input.language_prompts",
  "sections.push(input.markdown_instructions",
].map((needle) => rustPrompt.indexOf(needle));
expect(
  rustPromptOrder.every((position) => position !== -1) &&
    rustPromptOrder.every(
      (position, index) => index === 0 || position > rustPromptOrder[index - 1]
    ),
  "Rust prompt composer order",
  "personal context must be first, then response length, language, markdown"
);

expect(
  rustPrompt.includes("fn full_prompt_order_is_context_base_length_language_markdown") &&
    rustPrompt.includes("fn every_response_length_option_selects_its_own_prompt") &&
    rustPrompt.includes("fn every_language_option_selects_its_own_prompt") &&
    rustPrompt.includes("fn disabled_or_blank_context_is_omitted") &&
    rustPrompt.includes("fn composer_build_prompt_raw_bypasses_composition"),
  "Rust prompt composer tests",
  "Rust tests must cover ordering, every response length/language, disabled context and raw bypass"
);

expect(
  /include_str!\([^)]*prompt-presets\.json/.test(rustPresets) &&
    /pub fn length_options/.test(rustPresets) &&
    /pub fn language_options/.test(rustPresets) &&
    /pub fn markdown_instructions/.test(rustPresets),
  "Rust prompt presets",
  "Rust must use the shared prompt-presets JSON for length/language/markdown"
);

expect(
  /pub async fn chat_start\([\s\S]*?settings::settings_snapshot\(&pool\)\.await\?/.test(
    rustCommands
  ) &&
    /PromptComposer::new\(/.test(rustCommands) &&
    /presets::length_options\(\)/.test(rustCommands) &&
    /presets::language_options\(\)/.test(rustCommands) &&
    /presets::markdown_instructions\(\)/.test(rustCommands) &&
    /request\.raw_system_prompt/.test(rustCommands) &&
    /build_prompt\(&base_prompt, false\)/.test(rustCommands),
  "ai_commands chat_start",
  "chat_start must read settings fresh per request and compose via the Rust PromptComposer (honoring rawSystemPrompt)"
);

// ---------------------------------------------------------------------------
// 3+4+5. Effective-prompt persistence and cross-window freshness.
// ---------------------------------------------------------------------------
const promptsHook = read("src/hooks/useSystemPrompts.ts");
const appContext = read("src/contexts/app.context.tsx");

expect(
  /const applyEffectivePrompt = useCallback\(/.test(promptsHook) &&
    /setSystemPrompt\(prompt\.prompt\);/.test(promptsHook) &&
    /void setSetting\(\s*\n?\s*SETTINGS_KEYS\.SELECTED_SYSTEM_PROMPT_ID, prompt\.id\)/.test(
      promptsHook
    ) &&
    /void setSetting\(SETTINGS_KEYS\.SYSTEM_PROMPT, next\)/.test(appContext),
  "useSystemPrompts",
  "making a prompt effective must persist BOTH Rust settings keys (SYSTEM_PROMPT " +
    "through the app-context setter; the edit-invisibility bug)"
);
expect(
  !/setSetting\(\s*SETTINGS_KEYS\.SYSTEM_PROMPT/.test(promptsHook),
  "useSystemPrompts",
  "applyEffectivePrompt must not duplicate the SYSTEM_PROMPT write (R10: " +
    "setSystemPrompt already persists it)"
);
expect(
  /applyEffectivePrompt\(selectedPrompt\);/.test(promptsHook),
  "useSystemPrompts",
  "the load/refresh effect must apply the selected prompt through the " +
    "persisting path (edits reach the model)"
);
expect(
  /if \(prompts\.length === 1\) \{\s*\n\s*applyEffectivePrompt\(prompts\[0\]\);/.test(
    promptsHook
  ),
  "useSystemPrompts",
  "a sole prompt with no stored selection must become effective (otherwise " +
    "editing it changes a row nothing reads)"
);
expect(
  /subscribeSettingsChanged\(/.test(appContext) &&
    /SETTINGS_KEYS\.SYSTEM_PROMPT/.test(appContext),
  "app.context",
  "the overlay must reload on Rust settings-changed events (live cross-window)"
);

// ---------------------------------------------------------------------------
// 6. The legacy invisible override is gone from every Listen prompt site.
// ---------------------------------------------------------------------------
const systemAudio = read("src/hooks/useSystemAudio.ts");
const legacySites = systemAudio.match(/: contextContent \|\| DEFAULT_SYSTEM_PROMPT/g);
expect(
  !legacySites || legacySites.length === 0,
  "useSystemAudio",
  "no Listen prompt site may fall back to the invisible SYSTEM_AUDIO_CONTEXT " +
    "override (its UI is gone; stale text would silently replace prompt edits)"
);
expect(
  (systemAudio.match(/const baseSystemPrompt = systemPrompt \|\| DEFAULT_SYSTEM_PROMPT;/g) ??
    []).length === 4,
  "useSystemAudio",
  "all four Listen prompt sites resolve the dashboard system prompt"
);

// ---------------------------------------------------------------------------
// 7. Request-time reads.
// ---------------------------------------------------------------------------
const requestModule = read("src/lib/functions/ai-response.function.ts");
expect(
  /chatStart\(/.test(requestModule) &&
    /baseSystemPrompt: systemPrompt \?\? ""/.test(requestModule) &&
    /rawSystemPrompt: rawSystemPrompt === true/.test(requestModule) &&
    !/buildEnhancedSystemPrompt|system-prompt-builder|system-prompt-composer|getResponseSettings|getPersonalContext|safeLocalStorage|localStorage/.test(
      requestModule
    ) &&
    !read("src/lib/system-prompt-builder.ts") &&
    !read("src/lib/system-prompt-composer.ts"),
  "ai-response.function",
  "fetchAIResponse must pass the base prompt + raw flag to Rust chat_start; no stale TS composer/localStorage prompt source"
);

// ---------------------------------------------------------------------------
// 8. The responses-page controls write what the request reads.
// ---------------------------------------------------------------------------
const responseStorage = read("src/lib/storage/response-settings.storage.ts");
expect(
  /export const updateResponseLength = \([\s\S]*?setResponseSettings\(/.test(
    responseStorage
  ) &&
    /export const updateLanguage = \([\s\S]*?setResponseSettings\(/.test(
      responseStorage
    ) &&
    /getSetting<Partial<ResponseSettings>>\(\s*\n?\s*SETTINGS_KEYS\.RESPONSE_SETTINGS/.test(
      responseStorage
    ) &&
    /void setSetting\(SETTINGS_KEYS\.RESPONSE_SETTINGS, settings\)/.test(
      responseStorage
    ),
  "response-settings.storage",
  "the page writers and the request reader must use the same Rust setting"
);
expect(
  /updateResponseLength\(lengthId\)/.test(
    read("src/pages/responses/components/ResponseLength.tsx")
  ) &&
    /updateLanguage\(languageId\)/.test(
      read("src/pages/responses/components/LanguageSelector.tsx")
    ),
  "responses page",
  "the length and language selectors must persist their choices"
);
expect(
  /setPersonalContext\(text\);/.test(
    read("src/pages/settings/components/PersonalContext.tsx")
  ) &&
    /setInterviewContextEnabled\(enabled\);/.test(
      read("src/pages/settings/components/PersonalContext.tsx")
    ),
  "PersonalContext",
  "saving the personal context must persist text AND the enabled flag"
);

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------
if (failures.length > 0) {
  console.error(`context-freshness-check: ${failures.length} failure(s):`);
  for (const f of failures) {
    console.error(`  ✗ [${f.where}] ${f.problem}`);
  }
  process.exit(1);
}
console.log("context-freshness-check: prompt, context and style invariants hold");
