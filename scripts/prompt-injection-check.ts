// Personal context + system prompt must reach the model on EVERY LLM turn.
//
// WHY THIS EXISTS
// ---------------
// The two per-turn injections — the user's personal context (the interview
// context configured in the dashboard) and the system prompt — are composed
// at exactly one point: `fetchAIResponse` → `buildEnhancedSystemPrompt`.
// Every request path (Ask chat, Ask quick action, Ask screenshot, and all
// three Listen paths — room final, microphone, stop-and-send — plus Listen
// quick actions) funnels through it. Because the guarantee lives at the
// single choke point, a refactor that adds a request path bypassing it — or
// that reorders the composition so personal context stops being FIRST —
// would be invisible to the user and to every other guard. This script pins
// the chain.
//
// THE COMPOSITION ORDER (what the model actually receives):
//   1. personal context (getPersonalContext, when isInterviewContextEnabled
//      and non-empty) — prepended FIRST, highest priority;
//   2. the path's base system prompt (Ask: SYSTEM_PROMPT setting; Listen:
//      system prompt or the panel's context content, DEFAULT fallback);
//   3. Listen only: the channel legend + mode preset (composeListenPrompt)
//      and the knowledge file;
//   4. response length + language + markdown instructions.
//
// Run with:  node --experimental-strip-types scripts/prompt-injection-check.ts

import { readFileSync } from "node:fs";
import { join, dirname, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolvePath(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string): string => {
  try {
    return readFileSync(join(ROOT, rel), "utf8");
  } catch {
    return "";
  }
};
/** Compare code, not prose: comments legitimately quote identifiers. */
const code = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

const failures: string[] = [];
const assert = (condition: boolean, message: string): void => {
  if (!condition) failures.push(message);
};

// --- A. the single composition point -----------------------------------------
{
  const ai = code(read("src/lib/functions/ai-response.function.ts"));
  const builder = code(read("src/lib/system-prompt-builder.ts"));
  const composer = code(read("src/lib/system-prompt-composer.ts"));

  // The builder owns the composition and reads EVERY input at call time.
  assert(
    /function buildEnhancedSystemPrompt/.test(builder),
    "system-prompt-builder.ts: buildEnhancedSystemPrompt missing"
  );
  assert(
    /getPersonalContext\(\)/.test(builder) && /isInterviewContextEnabled\(\)/.test(builder),
    "system-prompt-builder.ts: the personal context inputs are not read"
  );
  assert(
    /RESPONSE_LENGTHS/.test(builder) &&
      /LANGUAGES/.test(builder) &&
      /MARKDOWN_FORMATTING_INSTRUCTIONS/.test(builder),
    "system-prompt-builder.ts: response length / language / markdown instructions missing"
  );
  assert(
    /composeEnhancedSystemPrompt\(/.test(builder),
    "system-prompt-builder.ts: the builder must delegate to the pure composer"
  );

  // The ORDER is the contract, and it lives in the pure composer:
  // personal context FIRST, then the base prompt, then length, then language,
  // then markdown rules.
  const contextFirst = composer.indexOf("if (context) {");
  const lengthSecond = composer.indexOf("input.lengthPrompts.find");
  const languageThird = composer.indexOf("input.languagePrompts.find");
  const markdownLast = composer.indexOf("sections.push(input.markdownInstructions)");
  assert(
    contextFirst !== -1,
    "system-prompt-composer.ts: the personal context is not handled first"
  );
  assert(
    lengthSecond !== -1 && languageThird !== -1 && markdownLast !== -1,
    "system-prompt-composer.ts: response length / language / markdown sections missing"
  );
  assert(
    contextFirst !== -1 &&
      contextFirst < lengthSecond &&
      lengthSecond < languageThird &&
      languageThird < markdownLast,
    "system-prompt-composer.ts: composition order changed — personal context must be first (highest priority), then length, language, markdown"
  );

  // The composition is actually invoked on the request path, per turn.
  assert(
    /buildEnhancedSystemPrompt\(/.test(ai.slice(ai.indexOf("export async function* fetchAIResponse"))),
    "ai-response.function.ts: fetchAIResponse no longer applies buildEnhancedSystemPrompt to the outgoing system prompt"
  );

  // The legacy composer stays gated + sourcing + prepending (the Personal
  // Context page's preview uses it).
  const storage = code(read("src/lib/storage/personal-context.storage.ts"));
  const composerAnchor = storage.indexOf("composeSystemPromptWithContext");
  const composerBody =
    composerAnchor === -1 ? "" : storage.slice(composerAnchor, storage.indexOf("};", composerAnchor) + 2);
  assert(
    /isInterviewContextEnabled\(\)/.test(composerBody),
    "personal-context.storage.ts: composeSystemPromptWithContext lost its isInterviewContextEnabled gate"
  );
  assert(
    /getPersonalContext\(\)/.test(composerBody),
    "personal-context.storage.ts: composeSystemPromptWithContext no longer reads getPersonalContext"
  );
  // Prepend check without regex (template-literal patterns broke across
  // lines): the context interpolation must come BEFORE the base prompt.
  assert(
    composerBody.indexOf("${context}") !== -1 &&
      composerBody.indexOf("${basePrompt}") !== -1 &&
      composerBody.indexOf("${context}") < composerBody.indexOf("${basePrompt}"),
    "personal-context.storage.ts: the context must be PREPENDED before the base prompt, not appended"
  );
}

// --- B. every request path passes a system prompt -----------------------------
{
  const chat = code(read("src/hooks/useChatCompletion.ts"));
  assert(
    /systemPrompt: systemPrompt \|\| undefined/.test(chat),
    "useChatCompletion.ts: the Ask chat request no longer passes systemPrompt to fetchAIResponse"
  );

  const completion = code(read("src/hooks/useCompletion.ts"));
  assert(
    (completion.match(/systemPrompt: promptWithKnowledge/g) ?? []).length >= 1 &&
      /systemPrompt: systemPromptWithOcr/.test(completion) &&
      /appendSystemPromptSection\(promptWithKnowledge, systemPromptAppend\)/.test(
        completion
      ),
    "useCompletion.ts: the Ask text, screenshot and OCR request paths must all pass the system prompt (base + knowledge, plus the OCR append when present)"
  );

  const listen = code(read("src/hooks/useSystemAudio.ts"));
  assert(
    /systemPrompt: promptWithKnowledge/.test(listen),
    "useSystemAudio.ts: the Listen request path no longer passes promptWithKnowledge to fetchAIResponse"
  );
}

// --- C. the Listen base prompt always has a fallback ---------------------------
{
  const listen = code(read("src/hooks/useSystemAudio.ts"));
  // Every Listen prompt builder resolves the dashboard system prompt with a
  // DEFAULT fallback and routes through composeListenPrompt (the channel
  // legend). The legacy SYSTEM_AUDIO_CONTEXT override is RETIRED: its UI no
  // longer exists, and a stale stored value could silently replace prompt
  // edits with old, invisible text (the stale-interview report).
  const selections = listen.match(
    /const baseSystemPrompt = systemPrompt \|\| DEFAULT_SYSTEM_PROMPT;/g
  );
  assert(
    selections !== null && selections.length >= 4,
    `useSystemAudio.ts: expected >= 4 Listen base-prompt sites resolving systemPrompt with the DEFAULT fallback, found ${selections ? selections.length : 0}`
  );
  assert(
    !/: contextContent \|\| DEFAULT_SYSTEM_PROMPT/.test(listen),
    "useSystemAudio.ts: the invisible SYSTEM_AUDIO_CONTEXT override must not return"
  );
  assert(
    (listen.match(/composeListenPrompt\(/g) ?? []).length >= 4,
    "useSystemAudio.ts: every Listen path must compose through composeListenPrompt (channel legend + mode preset)"
  );
  const hook = code(read("src/hooks/useSystemAudio.ts")).slice(
    listen.indexOf("const composeListenPrompt"),
    listen.indexOf("const composeListenPrompt") + 1400
  );
  assert(
    hook.includes("User:") && hook.includes("System:"),
    "useSystemAudio.ts: composeListenPrompt lost the channel legend (D1 Gap 1) — the model can no longer tell the user's words from the room's"
  );
}

if (failures.length > 0) {
  console.error(`FAIL - prompt injection invariants broken (${failures.length}):`);
  for (const message of failures) console.error(`  - ${message}`);
  process.exit(1);
}

console.log(
  "PASS - every LLM turn receives: personal context FIRST (gated by\n" +
    "       isInterviewContextEnabled), then the path's base system prompt,\n" +
    "       then Listen's channel legend/mode preset/knowledge, then the\n" +
    "       response length, language and markdown instructions. All six\n" +
    "       request sites route through the single composition point."
);
