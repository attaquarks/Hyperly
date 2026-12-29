// Placeholder isolation guard — conversation content vs provider variables.
//
// The template renderer moved to Rust (`hyperly_core::template`), where
// conversation content is inserted as data and never re-scanned. This guard
// proves the WebView side keeps content separate: `fetchAIResponse` sends the
// raw system prompt, history, user text and images in their own ChatRequest
// fields (never pre-interpolated), while provider variables stay in their own
// uppercase map for the gateway to substitute.
//
// Run with:  node --experimental-strip-types scripts/placeholder-isolation-check.ts

import { register } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolvePath(dirname(fileURLToPath(import.meta.url)), "..");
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

const storage = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
  },
  configurable: true,
  writable: true,
});

type Failure = { name: string; problem: string };
const failures: Failure[] = [];
const ok = (line: string) => console.log(`  ok    ${line}`);
const check = (name: string, condition: boolean, detail: () => string) => {
  if (condition) ok(name);
  else {
    failures.push({ name, problem: detail() });
    console.log(`  FAIL  ${name}`);
    console.log(`        ${detail()}`);
  }
};

console.log("=".repeat(72));
console.log("placeholder isolation: conversation content vs provider variables");
console.log("=".repeat(72));

let fetchAIResponse: (params: any) => AsyncIterable<string>;
try {
  fetchAIResponse = (
    await import("../src/lib/functions/ai-response.function.ts")
  ).fetchAIResponse;
} catch (error) {
  console.log("  FAIL  could not load the modules under test");
  console.log(`        ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

const provider = {
  id: "test-ai",
  curl: `curl "https://api.example.com/v1/chat/completions" -H "Authorization: Bearer {{API_KEY}}" -d '{"messages":[{"role":"user","content":[{"type":"text","text":"{{TEXT}}"},{"type":"image_url","image_url":{"url":"data:image/png;base64,{{IMAGE}}"}}]}]}'`,
  responseContentPath: "choices[0].message.content",
  streaming: false,
  supportsImages: true,
};

const captureRequest = async (overrides: Record<string, unknown> = {}) => {
  let captured: any = null;
  const invokeImpl = async (command: string, args?: Record<string, unknown>) => {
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
      selectedProvider: {
        provider: "test-ai",
        variables: { api_key: "secret-123", model: "model-$&-$1" },
      },
      systemPrompt: "SYS {{API_KEY}} {{MODEL}}",
      userMessage: "hello",
      rawSystemPrompt: true,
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

console.log("\nA. conversation content is never pre-interpolated in the WebView");

const secretVars = { api_key: "secret-123", model: "model-$&-$1" };
const userText =
  "user {{API_KEY}} {{MODEL}} {{SYSTEM_PROMPT}} {{TEXT}} {{IMAGE}} $& $' $1";
const systemText = "system {{API_KEY}} {{MODEL}} {{TEXT}} {{IMAGE}}";
const history = [
  { role: "user", content: "history user {{API_KEY}} {{MODEL}} {{IMAGE}}" },
  { role: "assistant", content: "history assistant {{SYSTEM_PROMPT}} {{TEXT}}" },
];

{
  const { request, thrown } = await captureRequest({
    selectedProvider: { provider: "test-ai", variables: secretVars },
    systemPrompt: systemText,
    history,
    userMessage: userText,
    imagesBase64: ["AAAA"],
  });
  check(
    "request completes through the Rust chat_start seam",
    thrown === null && !!request && request.providerId === "test-ai",
    () => `thrown=${thrown?.message ?? "none"} request=${JSON.stringify(request)}`
  );
  check(
    "system prompt containing placeholders is sent verbatim",
    request?.baseSystemPrompt === systemText,
    () => `got=${JSON.stringify(request?.baseSystemPrompt)}`
  );
  check(
    "history messages containing placeholders are sent verbatim",
    request?.history?.[0]?.content === history[0].content &&
      request?.history?.[1]?.content === history[1].content,
    () => `got=${JSON.stringify(request?.history)}`
  );
  check(
    "user text containing placeholders and $ is sent verbatim",
    request?.userText === userText,
    () => `got=${JSON.stringify(request?.userText)}`
  );
  check(
    "images are carried in their own content slot",
    Array.isArray(request?.images) && request.images[0] === "AAAA",
    () => `got=${JSON.stringify(request?.images)}`
  );
  check(
    "provider variables are sent uppercase and literal",
    request?.variables?.API_KEY === "secret-123" &&
      request?.variables?.MODEL === "model-$&-$1",
    () => `got=${JSON.stringify(request?.variables)}`
  );
}

{
  const noImageUser = "no image here {{IMAGE}} {{TEXT}} {{API_KEY}}";
  const { request, thrown } = await captureRequest({
    selectedProvider: { provider: "test-ai", variables: { api_key: "k", model: "m" } },
    systemPrompt: "sys",
    userMessage: noImageUser,
    imagesBase64: [],
  });
  check(
    "user {{IMAGE}} survives with zero images",
    thrown === null &&
      request?.userText === noImageUser &&
      Array.isArray(request?.images) &&
      request.images.length === 0,
    () => `thrown=${thrown?.message ?? "none"} request=${JSON.stringify(request)}`
  );
}

console.log("\nB. Rust template renderer owns literal, single-pass substitution");

{
  const rustTemplateTests = readFileSync(
    resolvePath(ROOT, "src-tauri/app-core/src/template/tests.rs"),
    "utf8"
  );
  const rustTemplateSource = readFileSync(
    resolvePath(ROOT, "src-tauri/app-core/src/template/mod.rs"),
    "utf8"
  );
  check(
    "Rust template tests cover content isolation, literal single-pass replacement and history isolation",
    rustTemplateTests.includes("fn content_is_isolated_from_variable_expansion") &&
      rustTemplateTests.includes(
        "fn no_secret_placeholders_expand_in_user_content"
      ) &&
      rustTemplateTests.includes(
        "fn replacement_values_are_not_rescanned_and_dollar_is_literal"
      ) &&
      rustTemplateTests.includes(
        "fn history_slot_expands_in_order_and_is_not_rescanned"
      ) &&
      rustTemplateSource.includes("fn substitute(") &&
      rustTemplateSource.includes("lookup_variable(vars, variable)"),
    () => "Rust template isolation/single-pass coverage is missing"
  );
}

if (failures.length > 0) {
  console.log(
    `\n${"=".repeat(72)}\nFAIL - ${failures.length} placeholder-isolation check(s) failed.`
  );
  process.exit(1);
}
console.log(
  `\n${"=".repeat(72)}\nPASS - conversation content is sent verbatim and provider variables stay isolated.`
);
