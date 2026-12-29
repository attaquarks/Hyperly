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
// THIS SCRIPT ENFORCES
//   1. the composition contract, driven through the REAL pure composer:
//      personal context FIRST, then the base prompt, then the response-style
//      length prompt, then language, then markdown rules;
//   2. every response-length option actually contributes its prompt;
//   3. the dashboard edit PERSISTS the effective prompt to the Rust settings
//      store (both keys) so the overlay updates live and a restart reads it;
//   4. a sole prompt with no stored selection is auto-selected (edits apply);
//   5. the overlay reloads on Rust settings-changed events;
//   6. the legacy invisible override is gone from every Listen prompt site;
//   7. request-time reads: the builder reads the Rust settings cache at CALL
//      time (refreshed on every settings-changed event), and fetchAIResponse
//      builds the prompt inside the request;
//   8. the responses-page controls write the same Rust setting the request reads.
//
// Run with:  node scripts/context-freshness-check.ts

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
// 1+2. The composition, through the real pure composer and the real options.
// ---------------------------------------------------------------------------
const { composeEnhancedSystemPrompt } = await import(
  "file://" + join(ROOT, "src/lib/system-prompt-composer.ts")
);
const { RESPONSE_LENGTHS, LANGUAGES } = await import(
  "file://" + join(ROOT, "src/lib/response-settings.constants.ts")
);

const MARKDOWN = "MARKDOWN-RULES";
const compose = (overrides: Record<string, unknown> = {}) =>
  composeEnhancedSystemPrompt({
    baseSystemPrompt: "BASE-PROMPT",
    personalContext: "PERSONAL-CONTEXT",
    contextEnabled: true,
    settings: { responseLength: "medium", language: "english" },
    lengthPrompts: RESPONSE_LENGTHS,
    languagePrompts: LANGUAGES,
    markdownInstructions: MARKDOWN,
    ...overrides,
  } as never);

{
  const text = compose();
  expect(
    text.indexOf("PERSONAL-CONTEXT") === 0 &&
      text.indexOf("PERSONAL-CONTEXT") < text.indexOf("BASE-PROMPT") &&
      text.indexOf("BASE-PROMPT") < text.indexOf("MARKDOWN-RULES"),
    "composer order",
    "personal context first, then the base prompt, then the style rules"
  );
  const mediumPrompt = (
    RESPONSE_LENGTHS as Array<{ id: string; prompt: string }>
  ).find((option) => option.id === "medium")!.prompt;
  expect(
    text.includes(mediumPrompt),
    "composer response length",
    "the selected response-length prompt must be in the composed system prompt"
  );
  expect(
    text.trim().endsWith(MARKDOWN),
    "composer markdown last",
    "formatting rules render last"
  );
  expect(
    text.includes("Respond in English."),
    "composer language",
    "the selected language prompt must be included"
  );
}

{
  // EVERY response-length option contributes its own prompt (the settings the
  // user configures must actually reach the model).
  for (const option of RESPONSE_LENGTHS as Array<{
    id: string;
    prompt: string;
  }>) {
    const text = compose({
      settings: { responseLength: option.id, language: "english" },
    });
    expect(
      text.includes(option.prompt),
      `composer length:${option.id}`,
      `responseLength "${option.id}" must inject its prompt`
    );
  }
}

{
  const text = compose({ contextEnabled: false });
  expect(
    !text.includes("PERSONAL-CONTEXT") && text.includes("BASE-PROMPT"),
    "composer context disabled",
    "disabling the personal context must exclude it"
  );
  const emptyBase = compose({ baseSystemPrompt: "" });
  expect(
    emptyBase.startsWith("PERSONAL-CONTEXT"),
    "composer empty base",
    "with no base prompt the personal context stands alone (then style rules)"
  );
}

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
const builder = read("src/lib/system-prompt-builder.ts");
expect(
  /export async function\* fetchAIResponse[\s\S]*?buildEnhancedSystemPrompt\(systemPrompt\)/.test(
    requestModule
  ),
  "ai-response.function",
  "the system prompt must be composed INSIDE the request (fresh per turn)"
);
expect(
  /getResponseSettings\(\)/.test(builder) &&
    /getPersonalContext\(\)/.test(builder) &&
    /isInterviewContextEnabled\(\)/.test(builder) &&
    /MARKDOWN_FORMATTING_INSTRUCTIONS/.test(builder) &&
    /RESPONSE_LENGTHS/.test(builder) &&
    /LANGUAGES/.test(builder),
  "system-prompt-builder",
  "every input must be read at call time from storage/config"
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
