// Command authorization drift guard (SEC01 / R6).
//
// WHY THIS EXISTS
// ---------------
// `tauri::generate_handler![...]` is the complete IPC surface exposed to the
// WebView. `hyperly_core::command_auth` is the sender-window policy. Both live
// in different files and grow independently, so a newly registered command can
// silently bypass the per-window policy: nothing fails at compile time when a
// command is added to the handler list without a `require_command_window`
// call and a policy entry.
//
// This guard ties the two together:
//   * every registered command must either be on the explicit public allowlist
//     (`PUBLIC_COMMANDS` in command_auth.rs) or be policed:
//       - `require_command_window(&window, "<name>")` (or a constant that
//         resolves to `<name>`) is called in `src-tauri/src`, and
//       - `<name>` appears in the policy file (an allowed_windows_for_command
//         entry).
//   * nothing may be policed without being registered (stale entries are noise).
//
// Run with: node --experimental-strip-types scripts/command-authz-drift-check.ts

import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (relPath: string): string => readFileSync(join(ROOT, relPath), "utf8");
const code = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

type Failure = { where: string; problem: string };
const failures: Failure[] = [];
const expect = (cond: boolean, where: string, what: string) => {
  if (!cond) failures.push({ where, problem: what });
};

const walk = (relDir: string, ext: string): string[] => {
  const out: string[] = [];
  const visit = (rel: string) => {
    let entries: string[] = [];
    try {
      entries = readdirSync(join(ROOT, rel));
    } catch {
      return;
    }
    for (const entry of entries) {
      const child = `${rel}/${entry}`;
      const stat = statSync(join(ROOT, child));
      if (stat.isDirectory()) visit(child);
      else if (entry.endsWith(ext)) out.push(child);
    }
  };
  visit(relDir);
  return out;
};

// 1. Registered commands from generate_handler![...]
const libSource = code(read("src-tauri/src/lib.rs"));
const handlerStart = libSource.indexOf("generate_handler![");
expect(handlerStart !== -1, "src-tauri/src/lib.rs", "generate_handler![...] not found");
const handlerEnd = libSource.indexOf("])", handlerStart);
const handlerBlock = libSource.slice(handlerStart, handlerEnd);
const registered = handlerBlock
  .split("\n")
  .map((line) => line.trim().replace(/,$/, ""))
  .filter((line) => line && /^[A-Za-z0-9_:]+$/.test(line) && !line.endsWith("![") && !line.endsWith("!["))
  .map((line) => line.split("::").pop() as string);
expect(registered.length > 0, "src-tauri/src/lib.rs", "no commands parsed from generate_handler![]");

// 2. Policy file: public allowlist + string constants
const policySource = code(read("src-tauri/app-core/src/command_auth.rs"));
const publicMatch = policySource.match(/PUBLIC_COMMANDS[^=]*=\s*\[([\s\S]*?)\]/);
expect(!!publicMatch, "command_auth.rs", "PUBLIC_COMMANDS array not found");
const publicCommands = new Set(
  (publicMatch ? publicMatch[1] : "")
    .split("\n")
    .map((line) => line.match(/"([a-z0-9_]+)"/))
    .filter((m): m is RegExpMatchArray => !!m)
    .map((m) => m[1]),
);

// String constants across the Rust sources (used to call the guard by name).
const constantValues = new Map<string, string>();
for (const file of [...walk("src-tauri/src", ".rs"), ...walk("src-tauri/app-core/src", ".rs")]) {
  for (const m of code(read(file)).matchAll(
    /const\s+([A-Z0-9_]+)\s*:\s*&(?:'static\s+)?str\s*=\s*"([a-z0-9_]+)"/g,
  )) {
    constantValues.set(m[1], m[2]);
  }
}

// 3. Guard call sites across the app crate
const guarded = new Set<string>();
for (const file of walk("src-tauri/src", ".rs")) {
  const source = code(read(file));
  for (const m of source.matchAll(/require_command_window\(\s*&?\w+\s*,\s*([^)]+?)\s*\)/g)) {
    const arg = m[1].trim();
    const literal = arg.match(/^"([a-z0-9_]+)"$/);
    if (literal) {
      guarded.add(literal[1]);
      continue;
    }
    if (constantValues.has(arg)) {
      guarded.add(constantValues.get(arg) as string);
    }
  }
}

// 4. Policy coverage: every policed command name appears in command_auth.rs
const policyNames = new Set(
  [...policySource.matchAll(/"([a-z0-9_]+)"/g)].map((m) => m[1]),
);

for (const command of registered) {
  if (publicCommands.has(command)) continue;
  expect(
    guarded.has(command),
    `cmd:${command}`,
    "registered in generate_handler![] but has no require_command_window call (add one or add it to PUBLIC_COMMANDS)",
  );
  expect(
    policyNames.has(command),
    `cmd:${command}`,
    "registered but missing from hyperly_core::command_auth policy (allowed_windows_for_command coverage)",
  );
}

for (const command of guarded) {
  expect(
    registered.includes(command),
    `cmd:${command}`,
    "require_command_window call for a command that is not registered in generate_handler![]",
  );
}

for (const command of publicCommands) {
  expect(
    registered.includes(command),
    `cmd:${command}`,
    "PUBLIC_COMMANDS entry for a command that is not registered in generate_handler![]",
  );
}

if (failures.length > 0) {
  console.error("command-authz-drift-check: FAILED");
  for (const failure of failures) {
    console.error(`  ${failure.where}: ${failure.problem}`);
  }
  process.exit(1);
}

console.log(
  `command-authz-drift-check: PASS (${registered.length} registered, ${guarded.size} policed, ${publicCommands.size} public)`,
);
