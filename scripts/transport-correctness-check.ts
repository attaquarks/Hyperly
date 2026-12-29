// Transport correctness guard (AI03 slice 2 cutover).
//
// SSE parsing, request rendering and model discovery now live in Rust
// (`hyperly_core::ai::gateway` / `models`). This guard asserts the WebView
// adapter delegates to those commands (no plugin-http/fetch in the AI path)
// and preserves its typed result shapes, plus the external-link allowlist.
//
// Run with:  node --experimental-strip-types scripts/transport-correctness-check.ts

import { register } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolvePath(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string): string => {
  try {
    return readFileSync(join(ROOT, rel), "utf8");
  } catch {
    return "";
  }
};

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
console.log("transport correctness: Rust AI gateway delegation + external links");
console.log("=".repeat(72));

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

let fetchAIResponse: (params: any) => AsyncIterable<string>;
let fetchProviderModels: (
  provider: any,
  variables: Record<string, string>,
  options?: any
) => Promise<any>;
try {
  fetchAIResponse = (
    await import("../src/lib/functions/ai-response.function.ts")
  ).fetchAIResponse;
  fetchProviderModels = (
    await import("../src/lib/functions/fetch-models.function.ts")
  ).fetchProviderModels;
} catch (error) {
  console.log("  FAIL  could not load the AI adapter modules");
  console.log(`        ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

console.log("\nA. Rust gateway delegation");

{
  const aiSource = read("src/lib/functions/ai-response.function.ts");
  const modelsSource = read("src/lib/functions/fetch-models.function.ts");
  const gateway = read("src-tauri/app-core/src/ai/gateway.rs");
  check(
    "ai-response delegates chat to Rust chat_start/chat_cancel",
    /chatStart\(/.test(aiSource) &&
      /chatCancel\(/.test(aiSource) &&
      !/plugin-http|tauriFetch|globalThis\.fetch/.test(aiSource),
    () => "ai-response.function.ts still performs HTTP or bypasses the Rust gateway"
  );
  check(
    "fetch-models delegates discovery to Rust models_list",
    /modelsList\(/.test(modelsSource) &&
      !/plugin-http|tauriFetch|globalThis\.fetch/.test(modelsSource),
    () => "fetch-models.function.ts still performs HTTP or bypasses the Rust gateway"
  );
  check(
    "SSE parsing remains in the Rust gateway",
    /data:/.test(gateway) && /stream/.test(gateway),
    () => "app-core/src/ai/gateway.rs no longer owns SSE streaming"
  );
}

{
  const provider = { id: "gemini", curl: "", streaming: true };
  const calls: Array<{ command: string; args: any }> = [];
  const invokeImpl = async (command: string, args?: any) => {
    calls.push({ command, args });
    if (command === "models_list") {
      return { models: ["gemini-2.5-pro", "gemini-2.5-flash"] };
    }
    if (command === "chat_start") {
      const channel = args?.onEvent;
      channel.onmessage({ type: "delta", text: "Hel" });
      channel.onmessage({ type: "delta", text: "lo" });
      channel.onmessage({ type: "done", text: "Hello" });
      return "req-1";
    }
    if (command === "chat_cancel") return true;
    return null;
  };

  const models = await fetchProviderModels(provider, {}, { invokeImpl });
  check(
    "model list resolves through models_list",
    models.status === "ok" &&
      models.models.join(",") === "gemini-2.5-pro,gemini-2.5-flash" &&
      calls[0]?.command === "models_list" &&
      calls[0]?.args?.providerId === "gemini",
    () => `result=${JSON.stringify(models)} calls=${JSON.stringify(calls)}`
  );

  const unavailable = await fetchProviderModels(
    provider,
    {},
    {
      invokeImpl: async () => {
        const err: any = new Error("does not expose a model list");
        err.code = "invalid_input";
        throw err;
      },
    }
  );
  check(
    "providers without a model list map to unsupported",
    unavailable.status === "unsupported",
    () => `result=${JSON.stringify(unavailable)}`
  );

  const deltas: string[] = [];
  for await (const chunk of fetchAIResponse({
    provider,
    selectedProvider: { provider: "gemini", variables: { model: "m" } },
    userMessage: "hi",
    invokeImpl,
  })) {
    deltas.push(chunk);
  }
  check(
    "streaming deltas are yielded through the Channel adapter",
    deltas.join("") === "Hello",
    () => `got=${JSON.stringify(deltas)}`
  );

  let surfaced: Error | null = null;
  try {
    for await (const _chunk of fetchAIResponse({
      provider,
      selectedProvider: { provider: "gemini", variables: { model: "m" } },
      userMessage: "hi",
      invokeImpl: async (command: string, args?: any) => {
        if (command === "chat_start") {
          args?.onEvent?.onmessage({
            type: "error",
            code: "provider_error",
            message: "boom",
          });
          return "req-2";
        }
        return true;
      },
    })) {
      // no content expected
    }
  } catch (error) {
    surfaced = error as Error;
  }
  check(
    "a gateway error surfaces as a thrown error, never yielded content",
    surfaced !== null && /boom/.test(surfaced.message),
    () => `surfaced=${surfaced?.message ?? "none"}`
  );
}

console.log("\nB. external links");
let validateExternalUrl: ((url: string) => URL) | null = null;
let openExternalUrl: ((url: string) => Promise<void>) | null = null;
try {
  const mod: any = await import("../src/lib/open-external.ts");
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
  for (const url of [
    "https://example.com/path?x=1#frag",
    "http://localhost:3000/a",
    "mailto:user@example.com",
    "tel:+15551234567",
  ]) {
    let thrown: Error | null = null;
    try {
      validateExternalUrl(url);
    } catch (error) {
      thrown = error as Error;
    }
    check(
      `allows ${url.split(":")[0]}: URL`,
      thrown === null,
      () => `thrown=${thrown?.message ?? "none"}`
    );
  }
  for (const url of [
    "javascript:alert(1)",
    "file:///C:/Windows/win.ini",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
    "not a url",
    "",
  ]) {
    let thrown: Error | null = null;
    try {
      validateExternalUrl(url);
    } catch (error) {
      thrown = error as Error;
    }
    check(
      `rejects ${url ? JSON.stringify(url) : "empty string"} with a clear allowlist error`,
      thrown !== null && /only http, https, mailto and tel/i.test(thrown.message),
      () => `thrown=${thrown?.message ?? "none"}`
    );
  }
  let openRejected = false;
  try {
    await openExternalUrl("javascript:alert(1)");
  } catch (error) {
    openRejected = /only http, https, mailto and tel/i.test((error as Error).message);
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
      () => "must import/use openExternalUrl and not call plugin-opener openUrl directly"
    );
  }
}

console.log("\n" + "=".repeat(72));
if (failures.length === 0) {
  console.log(
    "PASS - Rust gateway delegation and external-link transport invariants hold."
  );
  process.exit(0);
}
console.log(`FAIL - ${failures.length} transport-correctness check(s) failed.`);
process.exit(1);
