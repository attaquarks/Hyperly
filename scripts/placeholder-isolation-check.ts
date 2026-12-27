// Placeholder isolation guard — conversation content vs provider variables.
//
// WHY THIS EXISTS
// ---------------
// `fetchAIResponse` used to insert history, the user's message and image data
// into the body template and then run `deepVariableReplacer` over the WHOLE
// body. Two defects followed:
//   * a user typing or a stored history/system prompt containing `{{API_KEY}}`
//     or `{{MODEL}}` had those placeholders expanded to real provider secrets;
//   * JS `String.replace(pattern, value)` treats `$&`, `$'`, `` $` ``, `$$` and
//     `$1` in the value specially, corrupting keys/models that contain `$`.
//
// THIS SCRIPT drives the REAL request generator and the REAL replacer (with an
// injected fetch, no network) and asserts:
//   A. user text, history and system prompt containing secret/model/content
//      placeholders reach the provider byte-for-byte untouched;
//   B. user text containing `{{IMAGE}}`/`{{TEXT}}` survives image expansion;
//   C. provider variables substitute literally (no `$` semantics) and are not
//      re-scanned for another placeholder;
//   D. header/body/URL substitution still works for normal variables/templates.
//
// Run with:  node --experimental-strip-types scripts/placeholder-isolation-check.ts

import { register } from "node:module";
import { dirname, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolvePath(dirname(fileURLToPath(import.meta.url)), "..");

// The app source uses the bundler alias `@/…` and extensionless imports.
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
    const candidates = [
      base,
      base + ".ts",
      base + ".tsx",
      base + sep + "index.ts",
      base + sep + "index.tsx",
    ];
    for (const candidate of candidates) {
      if (isFile(candidate)) {
        return { url: pathToFileURL(candidate).href, shortCircuit: true };
      }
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
let deepVariableReplacer: (node: any, variables: Record<string, string>) => any;
try {
  fetchAIResponse = (
    await import("../src/lib/functions/ai-response.function.ts")
  ).fetchAIResponse;
  deepVariableReplacer = (
    await import("../src/lib/functions/common.function.ts")
  ).deepVariableReplacer;
} catch (error) {
  console.log("  FAIL  could not load the modules under test");
  console.log(
    `        ${error instanceof Error ? error.message : String(error)}`
  );
  process.exit(1);
}

const provider = {
  id: "test-ai",
  curl: `curl "https://api.example.com/v1/chat/completions" \\
  -H "Content-Type: application/json" \\
  -H "Authorization: Bearer {{API_KEY}}" \\
  -d '{
    "model": "{{MODEL}}",
    "messages": [
      {"role": "system", "content": "{{SYSTEM_PROMPT}}"},
      {"role": "user", "content": [{"type": "text", "text": "{{TEXT}}"}, {"type": "image_url", "image_url": {"url": "data:image/png;base64,{{IMAGE}}"}}]}
    ]
  }'`,
  responseContentPath: "choices[0].message.content",
  streaming: false,
  supportsImages: true,
};

const captureRequest = async (overrides: Record<string, unknown> = {}) => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = (async (input: any, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return new Response(
      JSON.stringify({ choices: [{ message: { content: "ok" } }] }),
      { status: 200 }
    );
  }) as unknown as typeof globalThis.fetch;
  const chunks: string[] = [];
  let thrown: Error | null = null;
  try {
    for await (const chunk of fetchAIResponse({
      provider,
      selectedProvider: {
        provider: "test-ai",
        variables: {
          api_key: "sk-literal-$&-$`-$'-$$-$1",
          model: "model-$&-$1",
        },
      },
      systemPrompt: "SYS {{API_KEY}} {{MODEL}}",
      userMessage: "hello",
      rawSystemPrompt: true,
      fetchImpl,
      ...overrides,
    })) {
      chunks.push(chunk);
    }
  } catch (error) {
    thrown = error as Error;
  }
  const call = calls[0];
  return {
    call,
    chunks,
    thrown,
    body: call?.init?.body ? JSON.parse(String(call.init.body)) : null,
    headers: (call?.init?.headers ?? {}) as Record<string, string>,
  };
};

const headerValue = (headers: Record<string, string>, name: string) => {
  const key = Object.keys(headers).find(
    (candidate) => candidate.toLowerCase() === name.toLowerCase()
  );
  return key ? headers[key] : undefined;
};

// ---------------------------------------------------------------------------
// A/B. User text, history and system prompt placeholders survive untouched.
// ---------------------------------------------------------------------------
console.log("\nA. conversation content is never scanned for placeholders");

const secretVars = {
  api_key: "sk-literal-$&-$`-$'-$$-$1",
  model: "model-$&-$1",
};
const userText =
  "user {{API_KEY}} {{MODEL}} {{SYSTEM_PROMPT}} {{TEXT}} {{IMAGE}} $& $' $1";
const systemText = "system {{API_KEY}} {{MODEL}} {{TEXT}} {{IMAGE}}";
const history = [
  { role: "user", content: "history user {{API_KEY}} {{MODEL}} {{IMAGE}}" },
  { role: "assistant", content: "history assistant {{SYSTEM_PROMPT}} {{TEXT}}" },
];

{
  const { call, body, headers, thrown } = await captureRequest({
    selectedProvider: { provider: "test-ai", variables: secretVars },
    systemPrompt: systemText,
    history,
    userMessage: userText,
    imagesBase64: ["AAAA"],
  });
  check(
    "request completes with normal provider/template wiring",
    thrown === null && !!call && !!body && Array.isArray(body.messages),
    () => `thrown=${thrown?.message ?? "none"} body=${JSON.stringify(body)}`
  );

  const messages = body?.messages ?? [];
  check(
    "system prompt containing {{API_KEY}}/{{MODEL}} is inserted literally",
    messages[0]?.role === "system" && messages[0]?.content === systemText,
    () =>
      `expected=${JSON.stringify(systemText)} got=${JSON.stringify(
        messages[0]?.content
      )}`
  );
  check(
    "history messages containing secret placeholders survive untouched",
    messages[1]?.role === "user" &&
      messages[1]?.content === history[0].content &&
      messages[2]?.role === "assistant" &&
      messages[2]?.content === history[1].content,
    () =>
      `got=${JSON.stringify(messages.slice(1, 3).map((m: any) => m.content))}`
  );
  const sentUser = messages[3];
  const sentText = Array.isArray(sentUser?.content)
    ? sentUser.content[0]?.text
    : sentUser?.content;
  check(
    "user text containing secret/content placeholders and $ survives untouched",
    sentText === userText,
    () =>
      `expected=${JSON.stringify(userText)} got=${JSON.stringify(
        sentText
      )}`
  );
  const sentImage = Array.isArray(sentUser?.content)
    ? sentUser.content[1]?.image_url?.url
    : undefined;
  check(
    "the template's real {{IMAGE}} slot still receives the image data",
    sentImage === "data:image/png;base64,AAAA",
    () => `got=${JSON.stringify(sentImage)} content=${JSON.stringify(sentUser?.content)}`
  );
  check(
    "provider variables in headers substitute literally (no $ replacement semantics)",
    headerValue(headers, "authorization") ===
      `Bearer ${secretVars.api_key}`,
    () => `got=${JSON.stringify(headerValue(headers, "authorization"))}`
  );
  check(
    "provider variables in the body substitute literally",
    body?.model === secretVars.model,
    () => `got=${JSON.stringify(body?.model)}`
  );
  check(
    "the provider endpoint is preserved without key interpolation",
    call?.url === "https://api.example.com/v1/chat/completions",
    () => `url=${JSON.stringify(call?.url)}`
  );
}

{
  const noImageUser = "no image here {{IMAGE}} {{TEXT}} {{API_KEY}}";
  const { body, thrown } = await captureRequest({
    selectedProvider: {
      provider: "test-ai",
      variables: { api_key: "k", model: "m" },
    },
    systemPrompt: "sys",
    userMessage: noImageUser,
    imagesBase64: [],
  });
  const sentUser = body?.messages?.find?.(
    (m: any) => Array.isArray(m.content) && m.content.length > 0
  );
  const sentText = Array.isArray(sentUser?.content)
    ? sentUser.content[0]?.text
    : sentUser?.content;
  const sentParts = Array.isArray(sentUser?.content)
    ? sentUser.content.length
    : -1;
  check(
    "user {{IMAGE}} survives with zero images and the real image slot is removed",
    thrown === null && sentText === noImageUser && sentParts === 1,
    () =>
      `thrown=${thrown?.message ?? "none"} text=${JSON.stringify(
        sentText
      )} parts=${sentParts} content=${JSON.stringify(sentUser?.content)}`
  );
}

// ---------------------------------------------------------------------------
// C. No re-scanning of inserted values; direct replacer contract.
// ---------------------------------------------------------------------------
console.log("\nB. literal, single-pass variable substitution");

{
  // Insertion order puts MODEL before API_KEY: a recursive/sequential replacer
  // would expand the inserted {{API_KEY}} into the secret.
  const { body, headers, thrown } = await captureRequest({
    selectedProvider: {
      provider: "test-ai",
      variables: { model: "{{API_KEY}}", api_key: "secret-123" },
    },
    systemPrompt: "sys",
    userMessage: "hi",
  });
  check(
    "an inserted variable value is not re-scanned for another placeholder",
    thrown === null &&
      body?.model === "{{API_KEY}}" &&
      headerValue(headers, "authorization") === "Bearer secret-123",
    () =>
      `model=${JSON.stringify(body?.model)} auth=${JSON.stringify(
        headerValue(headers, "authorization")
      )}`
  );
}

{
  const variables = {
    A: "$& $$ $' $` $1 $<x>",
    B: "{{A}}",
  };
  const out = deepVariableReplacer("A={{A}} B={{B}}", variables);
  check(
    "deepVariableReplacer inserts $ sequences literally and never recurses",
    out === "A=$& $$ $' $` $1 $<x> B={{A}}",
    () => `got=${JSON.stringify(out)}`
  );
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------
console.log("\n" + "=".repeat(72));
if (failures.length === 0) {
  console.log(
    "PASS - conversation content is isolated from provider-variable substitution."
  );
  process.exit(0);
}
console.log(`FAIL - ${failures.length} placeholder-isolation check(s) failed.`);
process.exit(1);
