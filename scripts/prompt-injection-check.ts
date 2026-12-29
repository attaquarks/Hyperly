// Personal context + system prompt must reach the model on EVERY LLM turn.
//
// WHY THIS EXISTS
// ---------------
// The two per-turn injections — the user's personal context (the interview
// context configured in the dashboard) and the system prompt — are composed
// by the Rust AI gateway: `fetchAIResponse` forwards the base prompt and
// `rawSystemPrompt` flag to `chat_start`, which reads a fresh settings snapshot
// and composes via hyperly_core::ai::prompt::PromptComposer. Every request
// path (Ask chat, Ask quick action, Ask screenshot, and all three Listen paths
// — room final, microphone, stop-and-send — plus Listen quick actions) funnels
// through fetchAIResponse -> chat_start. This script pins the chain.
//// THE COMPOSITION ORDER (what the model actually receives):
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
  const rustCommands = code(read("src-tauri/src/ai_commands.rs"));
  const rustPrompt = code(read("src-tauri/app-core/src/ai/prompt.rs"));

  // Rust chat_start owns the per-turn composition and reads settings fresh.
  assert(
    /pub async fn chat_start\([\s\S]*?settings::settings_snapshot\(&pool\)\.await\?/.test(
      rustCommands
    ) &&
      /PromptComposer::new\(/.test(rustCommands) &&
      /request\.raw_system_prompt/.test(rustCommands) &&
      /build_prompt\(&base_prompt, false\)/.test(rustCommands),
    "ai_commands.rs: chat_start must read settings per request and compose via Rust PromptComposer (honoring rawSystemPrompt)"
  );

  // Composition order in the Rust composer: personal context FIRST, then
  // length, then language, then markdown rules.
  const contextFirst = rustPrompt.indexOf("if !context.is_empty()");
  const lengthSecond = rustPrompt.indexOf("find_prompt(&input.length_prompts");
  const languageThird = rustPrompt.indexOf("find_prompt(&input.language_prompts");
  const markdownLast = rustPrompt.indexOf(
    "sections.push(input.markdown_instructions"
  );
  assert(
    contextFirst !== -1 &&
      lengthSecond !== -1 &&
      languageThird !== -1 &&
      markdownLast !== -1 &&
      contextFirst < lengthSecond &&
      lengthSecond < languageThird &&
      languageThird < markdownLast,
    "prompt.rs: composition order changed — personal context must be first, then length, language, markdown"
  );
  assert(
    /fn full_prompt_order_is_context_base_length_language_markdown/.test(
      rustPrompt
    ) &&
      /fn every_response_length_option_selects_its_own_prompt/.test(rustPrompt) &&
      /fn every_language_option_selects_its_own_prompt/.test(rustPrompt) &&
      /fn disabled_or_blank_context_is_omitted/.test(rustPrompt),
    "prompt.rs: Rust composer option/order tests are missing"
  );

  // The TS adapter forwards the base prompt and raw flag; Rust composes it.
  assert(
    /chatStart\(/.test(ai) &&
      /baseSystemPrompt: systemPrompt \?\? ""/.test(ai) &&
      /rawSystemPrompt: rawSystemPrompt === true/.test(ai) &&
      !/buildEnhancedSystemPrompt|system-prompt-builder|system-prompt-composer/.test(
        ai
      ),
    "ai-response.function.ts: fetchAIResponse must pass baseSystemPrompt + rawSystemPrompt to Rust chat_start (no TS composer)"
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
