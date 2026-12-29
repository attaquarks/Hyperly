// AI04 guard: Rust AI gateway boundary + secret-placeholder isolation.
//
// The AI runtime moved to the Rust gateway. This guard pins:
//   1. the WebView adapter never performs AI HTTP / legacy curl runtime
//      interpolation and never imports `@tauri-apps/plugin-http`;
//   2. the Rust gateway renders requests through hyperly_core::template, whose
//      tests prove user/system/history/image content never expands provider
//      secrets (`{{API_KEY}}` etc. stay literal inside conversation content);
//   3. `fetchAIResponse` forwards raw base prompt, user text, history and
//      images separately to `chat_start`, with provider variables isolated.
//
// Run with: node --experimental-strip-types scripts/ai-gateway-check.ts

import { register } from "node:module";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolvePath(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string): string => {
  try {
    return readFileSync(resolvePath(ROOT, rel), "utf8");
  } catch {
    return "";
  }
};
const code = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

const HOOK = `
import { statSync } from "node:fs";
import { pathToFileURL, fileURLToPath } from "node:url";
import { dirname, resolve as resolvePath, sep } from "node:path";
const ROOT = ${JSON.stringify(ROOT)};
const SRC = resolvePath(ROOT, "src") + sep;
const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };
export async function resolve(specifier, context, nextResolve) {
  let base = null;
  if (specifier.startsWith("@/")) {
    base = resolvePath(SRC, specifier.slice(2));
  } else if (
    (specifier.startsWith("./") || specifier.startsWith("../")) &&
    context.parentURL &&
    context.parentURL.startsWith("file:")
  ) {
    const parent = fileURLToPath(context.parentURL);
    if (parent.startsWith(SRC)) base = resolvePath(dirname(parent), specifier);
  }
  if (base) {
    const candidates = [base, base + ".ts", base + ".tsx", base + sep + "index.ts", base + sep + "index.tsx"];
    for (const candidate of candidates) {
      if (isFile(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true };
    }
  }
  return nextResolve(specifier, context);
}
`;
register(`data:text/javascript,${encodeURIComponent(HOOK)}`, import.meta.url);

const failures: string[] = [];
const check = (name: string, ok: boolean, detail: string) => {
  if (ok) console.log(`  ok    ${name}`);
  else {
    failures.push(`${name}: ${detail}`);
    console.log(`  FAIL  ${name}`);
    console.log(`        ${detail}`);
  }
};

console.log("=".repeat(72));
console.log("AI gateway: Rust renderer owns secret-placeholder isolation");
console.log("=".repeat(72));

// ---- 1. No legacy AI networking / curl runtime in the WebView --------------
console.log("\nA. WebView AI path has no plugin-http / legacy curl runtime");

const aiRuntimeFiles = [
  "src/lib/functions/ai-response.function.ts",
  "src/lib/functions/fetch-models.function.ts",
  "src/lib/functions/common.function.ts",
  "src/lib/vision-probe.ts",
];
for (const file of aiRuntimeFiles) {
  const source = code(read(file));
  check(
    `${file} has no plugin-http / curl runtime`,
    !/@tauri-apps\/plugin-http|tauriFetch|curl2Json|curl-to-json/.test(source),
    "WebView AI path must not perform HTTP or curl runtime parsing"
  );
}
const common = code(read("src/lib/functions/common.function.ts"));
check(
  "common.function.ts drops legacy AI template pipeline",
  !/processUserMessageTemplate|buildDynamicMessages|deepVariableReplacer|getStreamingContent|getByPath/.test(
    common
  ) &&
    /export async function blobToBase64/.test(common) &&
    /export function extractVariables/.test(common),
  "legacy AI template helpers must be removed; STT helpers stay"
);

const walk = (relDir: string): string[] => {
  const out: string[] = [];
  const visit = (rel: string) => {
    let entries: string[] = [];
    try {
      entries = readdirSync(resolvePath(ROOT, rel));
    } catch {
      return;
    }
    for (const entry of entries) {
      const child = `${rel}/${entry}`;
      let isDir = false;
      try {
        isDir = statSync(resolvePath(ROOT, child)).isDirectory();
      } catch {
        continue;
      }
      if (isDir) visit(child);
      else if (/\.(ts|tsx)$/.test(child)) out.push(child);
    }
  };
  visit(relDir);
  return out;
};
const pluginHttpImporters = walk("src").filter((file) =>
  /from\s+["']@tauri-apps\/plugin-http["']/.test(read(file))
);
check(
  "no runtime TS file imports @tauri-apps/plugin-http",
  pluginHttpImporters.length === 0,
  `still importing: ${pluginHttpImporters.join(", ")}`
);

// ---- 2. Rust template/gateway tests prove content isolation ----------------
console.log("\nB. Rust template/gateway secret-placeholder isolation");

const templateTests = read("src-tauri/app-core/src/template/tests.rs");
const templateSource = read("src-tauri/app-core/src/template/mod.rs");
const gatewaySource = read("src-tauri/app-core/src/ai/gateway.rs");
const aiCommands = read("src-tauri/src/ai_commands.rs");

check(
  "Rust template tests include explicit secret-in-content test",
  templateTests.includes("fn no_secret_placeholders_expand_in_user_content") &&
    templateTests.includes("SECRET-CONTENT-LEAK") &&
    templateTests.includes("user content keeps {{API_KEY}} and {{MODEL}} literal") &&
    templateTests.includes("assert!(!messages_text.contains(secret)"),
  "no_secret_placeholders_expand_in_user_content test missing"
);
check(
  "Rust template tests cover isolation, literal single-pass and history content",
  templateTests.includes("fn content_is_isolated_from_variable_expansion") &&
    templateTests.includes(
      "fn replacement_values_are_not_rescanned_and_dollar_is_literal"
    ) &&
    templateTests.includes(
      "fn history_slot_expands_in_order_and_is_not_rescanned"
    ),
  "template content-isolation test coverage missing"
);
check(
  "Rust renderer inserts content slots literally, never re-scanned",
  templateSource.includes("pub fn render_template(") &&
    templateSource.includes("fn substitute(") &&
    templateSource.includes("out.push_str(&content.text)") &&
    templateSource.includes("out.push_str(&content.system_prompt)") &&
    templateSource.includes("lookup_variable(vars, variable)"),
  "template renderer no longer inserts content slots as literal data"
);
check(
  "Rust gateway and chat_start route through render_template/TemplateContent",
  gatewaySource.includes("render_template(template, variables, content)") &&
    aiCommands.includes("TemplateContent") &&
    aiCommands.includes("text: request.user_text.clone()") &&
    aiCommands.includes("system_prompt: composed") &&
    aiCommands.includes("history: request.history.clone()") &&
    aiCommands.includes("images: request.images.clone()"),
  "gateway/chat_start must pass request content separately into the template renderer"
);

// ---- 3. TS adapter forwards raw content separately -------------------------
console.log("\nC. TS adapter forwards raw content separately to Rust");

type AiModule = typeof import("../src/lib/functions/ai-response.function.ts");
let fetchAIResponse: AiModule["fetchAIResponse"];
try {
  fetchAIResponse = (
    await import("../src/lib/functions/ai-response.function.ts")
  ).fetchAIResponse;
} catch (error) {
  console.log("  FAIL  could not load ai-response.function.ts");
  console.log(`        ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

const provider = {
  id: "test-ai",
  curl: `curl "https://api.example.com/v1/chat/completions" -H "Authorization: Bearer {{API_KEY}}" -d '{"messages":[{"role":"user","content":[{"type":"text","text":"{{TEXT}}"},{"type":"image_url","image_url":{"url":"{{IMAGE}}"}}]}]}'`,
  responseContentPath: "choices[0].message.content",
  streaming: false,
  supportsImages: true,
};

const secretVars = {
  api_key: "secret-xyz-123",
  model: "model-$&-$1",
};
const systemText = "system {{API_KEY}} {{MODEL}} {{TEXT}} {{IMAGE}}";
const userText =
  "user {{API_KEY}} {{MODEL}} {{SYSTEM_PROMPT}} {{TEXT}} {{IMAGE}} $& $1";
const history = [
  { role: "user", content: "history user {{API_KEY}} {{MODEL}}" },
  { role: "assistant", content: "history assistant {{SYSTEM_PROMPT}} {{TEXT}}" },
];
const images = ["data:image/png;base64,{{API_KEY}}"];

const captureRequest = async (overrides: Record<string, unknown> = {}) => {
  let captured: Record<string, any> | null = null;
  const invokeImpl = async (command: string, args?: Record<string, any>) => {
    if (command === "chat_start") {
      captured = args?.request;
      const channel = args?.onEvent as { onmessage: (event: any) => void };
      channel.onmessage({ type: "delta", text: "ok" });
      channel.onmessage({ type: "done", text: "ok" });
      return "req-1";
    }
    return true;
  };
  const chunks: string[] = [];
  let thrown: Error | null = null;
  try {
    for await (const chunk of fetchAIResponse({
      provider,
      selectedProvider: { provider: "test-ai", variables: secretVars },
      systemPrompt: systemText,
      history,
      userMessage: userText,
      imagesBase64: images,
      invokeImpl,
      ...overrides,
    })) {
      chunks.push(chunk);
    }
  } catch (error) {
    thrown = error as Error;
  }
  return { request: captured, chunks, thrown };
};

const captured = await captureRequest();
check(
  "request reaches chat_start",
  captured.thrown === null &&
    !!captured.request &&
    captured.request.providerId === "test-ai",
  `thrown=${captured.thrown?.message ?? "none"} request=${JSON.stringify(captured.request)}`
);
check(
  "system prompt with placeholders is sent verbatim as baseSystemPrompt",
  captured.request?.baseSystemPrompt === systemText &&
    captured.request?.rawSystemPrompt === false,
  `request=${JSON.stringify(captured.request)}`
);
check(
  "user text with placeholders and $ is sent verbatim",
  captured.request?.userText === userText,
  `got=${JSON.stringify(captured.request?.userText)}`
);
check(
  "history messages with placeholders are sent verbatim",
  captured.request?.history?.[0]?.content === history[0].content &&
    captured.request?.history?.[1]?.content === history[1].content,
  `got=${JSON.stringify(captured.request?.history)}`
);
check(
  "images are carried in their own content slot verbatim",
  Array.isArray(captured.request?.images) &&
    captured.request.images[0] === images[0],
  `got=${JSON.stringify(captured.request?.images)}`
);
check(
  "provider variables stay uppercase and literal",
  captured.request?.variables?.API_KEY === secretVars.api_key &&
    captured.request?.variables?.MODEL === secretVars.model,
  `got=${JSON.stringify(captured.request?.variables)}`
);
check(
  "secret values never appear inside conversation content fields",
  !JSON.stringify({
    baseSystemPrompt: captured.request?.baseSystemPrompt,
    userText: captured.request?.userText,
    history: captured.request?.history,
    images: captured.request?.images,
  }).includes(secretVars.api_key),
  "provider secret leaked into content field"
);

const raw = await captureRequest({ rawSystemPrompt: true });
check(
  "rawSystemPrompt flag is forwarded to the Rust gateway",
  raw.request?.rawSystemPrompt === true &&
    raw.request?.baseSystemPrompt === systemText,
  `request=${JSON.stringify(raw.request)}`
);

console.log("\n" + "=".repeat(72));
if (failures.length > 0) {
  console.error(`FAIL - AI gateway invariants broken (${failures.length}):`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(
  "PASS - Rust template/gateway tests isolate secret placeholders from user content; TS adapter forwards raw content fields separately."
);
