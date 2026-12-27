// TypeScript transport correctness guard (Q04).
//
// WHY THIS EXISTS
// ---------------
// Verified defects in the pre-Rust TS transport:
//   * `fetchAIResponse` dropped the final buffered `data:` line when the
//     stream ended without a trailing newline, and could not assemble a
//     multiline SSE event (last token lost);
//   * `fetchProviderModels` interpolated the Gemini key into the URL query
//     (`?key=`), only read lowercase `api_key`, and had no timeout;
//   * external links were opened without an app-level scheme allowlist.
//
// THIS SCRIPT drives the REAL modules with injected fetch streams (no
// network, no Tauri, no browser) and asserts:
//   A. SSE: trailing buffered line without newline, chunk-split lines,
//      multiline data fields, CRLF, consecutive events without blank lines;
//   B. model discovery: Gemini key travels in `x-goog-api-key`, never the URL
//      query; api_key lookup is case-insensitive; a never-resolving request is
//      aborted by the timeout; normal provider templates still work;
//   C. open-external: only http/https/mailto/tel pass; Markdown and Sidebar
//      route through the helper.
//
// Run with:  node --experimental-strip-types scripts/transport-correctness-check.ts

import { register } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolvePath(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string): string => readFileSync(join(ROOT, rel), "utf8");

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
console.log("TS transport correctness: SSE, model discovery, external links");
console.log("=".repeat(72));

type AnyMod = any;
let fetchAIResponse: (params: any) => AsyncIterable<string>;
let fetchProviderModels: (
  provider: any,
  variables: Record<string, string>,
  options?: any
) => Promise<any>;
let AI_PROVIDERS: any[];
let MODEL_LIST_OVERRIDES: any;
let resolveModelListOverride: ((providerId: string | undefined) => any) | undefined;
let validateExternalUrl: ((raw: string) => URL) | undefined;
let openExternalUrl: ((raw: string) => Promise<void>) | undefined;

try {
  fetchAIResponse = (
    await import("../src/lib/functions/ai-response.function.ts")
  ).fetchAIResponse;
  fetchProviderModels = (
    await import("../src/lib/functions/fetch-models.function.ts")
  ).fetchProviderModels;
  const constants = await import("../src/config/ai-providers.constants.ts");
  AI_PROVIDERS = constants.AI_PROVIDERS;
  MODEL_LIST_OVERRIDES = constants.MODEL_LIST_OVERRIDES;
  resolveModelListOverride = constants.resolveModelListOverride;
} catch (error) {
  console.log("  FAIL  could not load the transport modules under test");
  console.log(
    `        ${error instanceof Error ? error.message : String(error)}`
  );
  process.exit(1);
}

const aiProvider = {
  id: "test-ai",
  curl: `curl https://api.example.com/v1/chat/completions \\
  -H "Content-Type: application/json" \\
  -H "Authorization: Bearer {{API_KEY}}" \\
  -d '{
    "model": "{{MODEL}}",
    "messages": [{"role": "system", "content": "{{SYSTEM_PROMPT}}"}, {"role": "user", "content": "{{TEXT}}"}]
  }'`,
  responseContentPath: "choices[0].message.content",
  streaming: true,
};

const drainSse = async (chunks: Array<string | Uint8Array>) => {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(
          typeof chunk === "string" ? encoder.encode(chunk) : chunk
        );
      }
      controller.close();
    },
  });
  const fetchImpl = (async () =>
    new Response(stream, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    })) as unknown as typeof globalThis.fetch;
  const collected: string[] = [];
  let thrown: Error | null = null;
  try {
    for await (const delta of fetchAIResponse({
      provider: aiProvider,
      selectedProvider: {
        provider: "test-ai",
        variables: { api_key: "k", model: "m" },
      },
      userMessage: "hi",
      rawSystemPrompt: true,
      fetchImpl,
    })) {
      collected.push(delta);
    }
  } catch (error) {
    thrown = error as Error;
  }
  return { text: collected.join(""), collected, thrown };
};

const sseChunk = (content: string) =>
  `data: ${JSON.stringify({
    choices: [{ delta: { content } }],
  })}\n\n`;

// ---------------------------------------------------------------------------
// A. SSE parser edge cases
// ---------------------------------------------------------------------------
console.log("\nA. SSE parser");

{
  const body = `data: ${JSON.stringify({
    choices: [{ delta: { content: "tail" } }],
  })}`; // no trailing newline
  const { text, thrown } = await drainSse([body]);
  check(
    "final buffered data line without trailing newline is processed",
    thrown === null && text === "tail",
    () => `thrown=${thrown?.message ?? "none"} text=${JSON.stringify(text)}`
  );
}

{
  const first = sseChunk("first");
  const last = `data: ${JSON.stringify({
    choices: [{ delta: { content: "last" } }],
  })}`;
  const { text, thrown } = await drainSse([first, last]);
  check(
    "a trailing data line after normal events is not dropped",
    thrown === null && text === "firstlast",
    () => `thrown=${thrown?.message ?? "none"} text=${JSON.stringify(text)}`
  );
}

{
  // The line and JSON payload are split across arbitrary transport chunks.
  const body = sseChunk("split") + sseChunk("chunks");
  const encoder = new TextEncoder();
  const bytes = encoder.encode(body);
  const pieces: Uint8Array[] = [];
  for (let offset = 0; offset < bytes.length; offset += 7) {
    pieces.push(bytes.subarray(offset, offset + 7));
  }
  const { text, thrown } = await drainSse(pieces);
  check(
    "lines split across network chunks are reassembled",
    thrown === null && text === "splitchunks",
    () => `thrown=${thrown?.message ?? "none"} text=${JSON.stringify(text)}`
  );
}

{
  const body =
    'data: {"choices":[{"delta":\n' +
    'data: {"content":"multi"}}]}\n\n';
  const { text, thrown } = await drainSse([body]);
  check(
    "multiline SSE data fields are joined and parsed as one event",
    thrown === null && text === "multi",
    () => `thrown=${thrown?.message ?? "none"} text=${JSON.stringify(text)}`
  );
}

{
  const body =
    'data: {"choices":[{"delta":{"content":"crlf"}}]}\r\n\r\n' +
    'data: {"choices":[{"delta":{"content":"tail"}}]}';
  const { text, thrown } = await drainSse([body]);
  check(
    "CRLF events and a final unterminated line both parse",
    thrown === null && text === "crlftail",
    () => `thrown=${thrown?.message ?? "none"} text=${JSON.stringify(text)}`
  );
}

{
  // Some providers emit consecutive complete data lines without blank lines.
  const body =
    'data: {"choices":[{"delta":{"content":"one"}}]}\n' +
    'data: {"choices":[{"delta":{"content":"two"}}]}\n' +
    "data: [DONE]\n";
  const { text, thrown } = await drainSse([body]);
  check(
    "consecutive complete data lines without blank separators still stream",
    thrown === null && text === "onetwo",
    () => `thrown=${thrown?.message ?? "none"} text=${JSON.stringify(text)}`
  );
}

// ---------------------------------------------------------------------------
// B. Model discovery: key header, case-insensitive lookup, timeout, templates
// ---------------------------------------------------------------------------
console.log("\nB. model discovery");

const headerValue = (headers: Record<string, string>, name: string) => {
  const key = Object.keys(headers).find(
    (candidate) => candidate.toLowerCase() === name.toLowerCase()
  );
  return key ? headers[key] : undefined;
};

{
  const geminiOverride = MODEL_LIST_OVERRIDES?.gemini;
  const evaluated = resolveModelListOverride?.("gemini");
  const overrideUrl =
    typeof geminiOverride?.url === "string" ? geminiOverride.url : "";
  check(
    "the Gemini override descriptor is data and does not interpolate a key into its URL",
    typeof geminiOverride?.url === "string" &&
      evaluated?.url === geminiOverride.url &&
      geminiOverride.url ===
        "https://generativelanguage.googleapis.com/v1beta/models" &&
      geminiOverride.apiKeyHeader === "x-goog-api-key" &&
      !/[?&]key=/.test(overrideUrl),
    () =>
      `descriptor=${JSON.stringify(geminiOverride)} evaluated=${JSON.stringify(
        evaluated
      )}`
  );
}

{
  const gemini = AI_PROVIDERS?.find((p: any) => p.id === "gemini");
  let seenUrl = "";
  let seenHeaders: Record<string, string> = {};
  let seenSignal: unknown = null;
  const fetchImpl = (async (input: any, init?: RequestInit) => {
    seenUrl = String(input);
    seenHeaders = (init?.headers ?? {}) as Record<string, string>;
    seenSignal = init?.signal ?? null;
    return new Response(
      JSON.stringify({
        models: [
          {
            name: "models/gemini-2.5-flash",
            supportedGenerationMethods: ["generateContent"],
          },
          {
            name: "models/text-embedding-004",
            supportedGenerationMethods: ["embedContent"],
          },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  }) as unknown as typeof globalThis.fetch;

  const result = await fetchProviderModels(
    gemini,
    { Api_Key: "gem-secret-key" },
    { fetchImpl, timeoutMs: 1_000 }
  );
  check(
    "Gemini model list resolves with the filtered model ids",
    result?.status === "ok" &&
      JSON.stringify(result.models) === JSON.stringify(["gemini-2.5-flash"]),
    () => `result=${JSON.stringify(result)}`
  );
  check(
    "Gemini API key is sent in x-goog-api-key and never in the URL query",
    !seenUrl.includes("gem-secret-key") &&
      !/[?&]key=/.test(seenUrl) &&
      headerValue(seenHeaders, "x-goog-api-key") === "gem-secret-key",
    () =>
      `url=${JSON.stringify(seenUrl)} headers=${JSON.stringify(seenHeaders)}`
  );
  check(
    "api_key lookup is case-insensitive",
    headerValue(seenHeaders, "x-goog-api-key") === "gem-secret-key",
    () => `headers=${JSON.stringify(seenHeaders)}`
  );
  check(
    "model-list request passes an AbortSignal to fetch",
    seenSignal instanceof AbortSignal,
    () => `signal=${String(seenSignal)}`
  );
}

{
  const openai = AI_PROVIDERS?.find((p: any) => p.id === "openai");
  let seenUrl = "";
  let seenHeaders: Record<string, string> = {};
  const fetchImpl = (async (input: any, init?: RequestInit) => {
    seenUrl = String(input);
    seenHeaders = (init?.headers ?? {}) as Record<string, string>;
    return new Response(
      JSON.stringify({ data: [{ id: "gpt-4o" }, { id: "gpt-4o-mini" }] }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  }) as unknown as typeof globalThis.fetch;
  const result = await fetchProviderModels(
    openai,
    { API_KEY: "openai-secret" },
    { fetchImpl, timeoutMs: 1_000 }
  );
  check(
    "normal provider templates still derive /models and carry auth headers",
    result?.status === "ok" &&
      result.models.includes("gpt-4o") &&
      seenUrl === "https://api.openai.com/v1/models" &&
      !seenUrl.includes("openai-secret") &&
      headerValue(seenHeaders, "authorization") === "Bearer openai-secret",
    () =>
      `result=${JSON.stringify(result)} url=${JSON.stringify(
        seenUrl
      )} headers=${JSON.stringify(seenHeaders)}`
  );
}

{
  const gemini = AI_PROVIDERS?.find((p: any) => p.id === "gemini");
  let aborted = false;
  const slowFetch = (async (_input: any, init?: RequestInit) => {
    return await new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      const onAbort = () => {
        aborted = true;
        const error = new Error("The operation was aborted.");
        error.name = "AbortError";
        reject(error);
      };
      if (signal?.aborted) onAbort();
      else signal?.addEventListener("abort", onAbort, { once: true });
    });
  }) as unknown as typeof globalThis.fetch;
  const started = Date.now();
  const result = await fetchProviderModels(
    gemini,
    { api_key: "timeout-key" },
    { fetchImpl: slowFetch, timeoutMs: 40 }
  );
  const elapsed = Date.now() - started;
  check(
    "a hanging model-list request is aborted by the timeout",
    result?.status === "error" &&
      /timed out/i.test(result.message) &&
      aborted &&
      elapsed < 2_000,
    () =>
      `result=${JSON.stringify(result)} aborted=${aborted} elapsed=${elapsed}ms`
  );
}

// ---------------------------------------------------------------------------
// C. External-link scheme allowlist
// ---------------------------------------------------------------------------
console.log("\nC. external links");

try {
  const mod: AnyMod = await import("../src/lib/open-external.ts");
  validateExternalUrl = mod.validateExternalUrl;
  openExternalUrl = mod.openExternalUrl;
} catch (error) {
  check(
    "src/lib/open-external.ts exists and exports the allowlist helper",
    false,
    () => (error instanceof Error ? error.message : String(error))
  );
}

if (validateExternalUrl && openExternalUrl) {
  const allowed = [
    "https://example.com/path?x=1#frag",
    "http://localhost:3000/a",
    "mailto:user@example.com",
    "tel:+15551234567",
  ];
  for (const url of allowed) {
    let parsed: URL | null = null;
    let thrown: Error | null = null;
    try {
      parsed = validateExternalUrl(url);
    } catch (error) {
      thrown = error as Error;
    }
    check(
      `allows ${url.split(":")[0]}: URL`,
      thrown === null && !!parsed,
      () => `thrown=${thrown?.message ?? "none"}`
    );
  }

  const rejected = [
    "javascript:alert(1)",
    "file:///C:/Windows/win.ini",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
    "not a url",
    "",
  ];
  for (const url of rejected) {
    let thrown: Error | null = null;
    try {
      validateExternalUrl(url);
    } catch (error) {
      thrown = error as Error;
    }
    check(
      `rejects ${url ? JSON.stringify(url) : "empty string"} with a clear allowlist error`,
      thrown !== null &&
        /only http, https, mailto and tel/i.test(thrown.message),
      () => `thrown=${thrown?.message ?? "none"}`
    );
  }

  let openRejected = false;
  try {
    await openExternalUrl("javascript:alert(1)");
  } catch (error) {
    openRejected = /only http, https, mailto and tel/i.test(
      (error as Error).message
    );
  }
  check(
    "openExternalUrl refuses a disallowed scheme before invoking the opener",
    openRejected,
    () => `openRejected=${openRejected}`
  );

  const markdown = read("src/components/Markdown/index.tsx");
  const sidebar = read("src/components/Sidebar.tsx");
  for (const [name, source] of [
    ["Markdown", markdown],
    ["Sidebar", sidebar],
  ] as const) {
    check(
      `${name} opens links through the scheme-allowlist helper`,
      /open-external/.test(source) &&
        /openExternalUrl/.test(source) &&
        !/from\s+["']@tauri-apps\/plugin-opener["']/.test(source) &&
        !/\bopenUrl\s*\(/.test(source),
      () =>
        "must import/use openExternalUrl from open-external and not call plugin-opener openUrl directly"
    );
  }
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------
console.log("\n" + "=".repeat(72));
if (failures.length === 0) {
  console.log(
    "PASS - SSE, model discovery and external-link transport invariants hold."
  );
  process.exit(0);
}
console.log(`FAIL - ${failures.length} transport-correctness check(s) failed.`);
process.exit(1);
