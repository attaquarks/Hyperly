// AI03 slice 2 guard: legacy AI import verifies before deleting localStorage.
//
// The legacy localStorage keys are the only copy of skipped/ambiguous provider
// data. They must be retained unless the Rust import reports a complete import
// (no skipped entries and no needs-reentry entries) or was already imported.
//
// Run with: node --experimental-strip-types scripts/ai-legacy-import-check.ts

import { register } from "node:module";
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

const keys = [
  "curl_custom_ai_providers",
  "ai_provider_variables",
  "curl_selected_ai_provider",
];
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
Object.defineProperty(globalThis, "window", {
  value: { localStorage: globalThis.localStorage },
  configurable: true,
  writable: true,
});

const { importLegacyAiState } = await import("../src/lib/rust/ai-legacy.ts");
const seed = () => {
  storage.set(keys[0], '[{"id":"p1"}]');
  storage.set(keys[1], '{"p1":{"api_key":"k"}}');
  storage.set(keys[2], "p1");
};
const allPresent = () => keys.every((key) => storage.has(key));
const failures: string[] = [];
const expect = (ok: boolean, message: string) => {
  if (!ok) failures.push(message);
};

const baseReport = {
  version: 1,
  alreadyImported: false,
  imported: ["p1"],
  skipped: [] as string[],
  needsReentry: [] as string[],
};

seed();
await importLegacyAiState((async () => ({
  ...baseReport,
  skipped: ["p-corrupt"],
})) as never);
expect(allPresent(), "skipped import must retain legacy AI localStorage keys");

seed();
await importLegacyAiState((async () => ({
  ...baseReport,
  needsReentry: ["p-ambiguous"],
})) as never);
expect(
  allPresent(),
  "needs-reentry import must retain legacy AI localStorage keys"
);

seed();
await importLegacyAiState((async () => ({
  ...baseReport,
  alreadyImported: true,
})) as never);
expect(!allPresent(), "already-imported complete import should clear leftovers");

seed();
await importLegacyAiState((async () => baseReport) as never);
expect(!allPresent(), "complete import should delete legacy AI localStorage keys");

if (failures.length > 0) {
  console.error(`FAIL - legacy AI import retention checks failed (${failures.length}):`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(
  "PASS - legacy AI keys are deleted only after a verified complete import."
);
