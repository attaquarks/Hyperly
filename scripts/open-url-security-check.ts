// External-link security hygiene guard (SEC01 slice).
//
// The JS opener plugin path was removed: external links now go through the
// Rust `open_external_url` command with a pure scheme allowlist in
// `hyperly-core::net::external_url` and a sender-window allowlist.
//
// This guard asserts:
//   A. `@tauri-apps/plugin-opener` is gone from package.json, package-lock.json
//      and every TS/TSX source (no dependency, no import).
//   B. Both capability files no longer grant `opener:default`,
//      `shell:allow-open` or any other opener/shell permission.
//   C. `src/lib/open-external.ts` keeps its public API but delegates to the
//      Rust `open_external_url` command, not plugin-opener.
//   D. The Rust command re-validates the URL and sender window, uses the
//      opener plugin (still registered without its JS anchor-click shim), and
//      the Tauri handler registers the command.
//
// Run with: node --experimental-strip-types scripts/open-url-security-check.ts

import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const failures: Array<{ name: string; detail: string }> = [];
const check = (name: string, ok: boolean, detail: () => string) => {
  if (ok) {
    console.log(`  ok    ${name}`);
  } else {
    const problem = detail();
    failures.push({ name, detail: problem });
    console.log(`  FAIL  ${name}\n        ${problem}`);
  }
};

const read = (rel: string): string => {
  try {
    return readFileSync(join(ROOT, rel), "utf8");
  } catch {
    return "";
  }
};

const walk = (dir: string, exts: string[]): string[] => {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "target" || entry.startsWith(".")) {
      continue;
    }
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) out.push(...walk(full, exts));
    else if (exts.some((ext) => entry.endsWith(ext))) out.push(full);
  }
  return out;
};

const rel = (p: string): string => relative(ROOT, p).replaceAll("\\", "/");

console.log("=".repeat(72));
console.log("External URL security hygiene");
console.log("=".repeat(72));

console.log("\nA. plugin-opener removed from JS dependency/source");
const pkg = JSON.parse(read("package.json") || "{}");
check(
  "package.json has no @tauri-apps/plugin-opener dependency",
  !JSON.stringify(pkg.dependencies ?? {}).includes("plugin-opener") &&
    !JSON.stringify(pkg.devDependencies ?? {}).includes("plugin-opener"),
  () => "package.json still depends on @tauri-apps/plugin-opener"
);
const lock = read("package-lock.json");
check(
  "package-lock.json has no plugin-opener entries",
  !lock.includes("@tauri-apps/plugin-opener"),
  () => "package-lock.json still contains @tauri-apps/plugin-opener"
);
const pluginImports: string[] = [];
for (const file of [
  ...walk(join(ROOT, "src"), [".ts", ".tsx"]),
  ...walk(join(ROOT, "e2e"), [".ts", ".tsx"]),
]) {
  if (readFileSync(file, "utf8").includes("@tauri-apps/plugin-opener")) {
    pluginImports.push(rel(file));
  }
}
check(
  "no TS/TSX file imports @tauri-apps/plugin-opener",
  pluginImports.length === 0,
  () => `found in: ${pluginImports.join(", ")}`
);

console.log("\nB. capabilities remove opener/shell-open grants");
for (const capPath of [
  "src-tauri/capabilities/default.json",
  "src-tauri/capabilities/cross-platform.json",
]) {
  const raw = read(capPath);
  let permissions: string[] = [];
  try {
    permissions = JSON.parse(raw).permissions ?? [];
  } catch {
    permissions = [];
  }
  const forbidden = permissions.filter(
    (permission) =>
      typeof permission === "string" &&
      (permission.startsWith("opener:") || permission.startsWith("shell:"))
  );
  check(
    `${capPath} has no opener/shell permission grants`,
    raw.length > 0 &&
      forbidden.length === 0 &&
      !/"opener:default"/.test(raw) &&
      !/"shell:allow-open"/.test(raw),
    () => `forbidden=${JSON.stringify(forbidden)}`
  );
}

console.log("\nC. TS open-external uses the Rust command");
const openExternal = read("src/lib/open-external.ts");
check(
  "open-external imports invoke and calls open_external_url",
  /from\s+["']@tauri-apps\/api\/core["']/.test(openExternal) &&
    /invoke\s*(?:<[^>]*>)?\s*\(\s*["']open_external_url["']/.test(openExternal) &&
    /validateExternalUrl/.test(openExternal) &&
    /export\s+async\s+function\s+openExternalUrl/.test(openExternal),
  () => "open-external.ts must call invoke('open_external_url', ...) and keep exported API"
);
check(
  "open-external has no plugin-opener/openUrl call",
  !/plugin-opener/.test(openExternal) && !/\bopenUrl\s*\(/.test(openExternal),
  () => "open-external.ts still references plugin-opener/openUrl"
);
for (const [name, file] of [
  ["Markdown", "src/components/Markdown/index.tsx"],
  ["Sidebar", "src/components/Sidebar.tsx"],
] as const) {
  const source = read(file);
  check(
    `${name} still routes links through openExternalUrl`,
    /openExternalUrl/.test(source) &&
      !/from\s+["']@tauri-apps\/plugin-opener["']/.test(source) &&
      !/\bopenUrl\s*\(/.test(source),
    () => `${file} must use openExternalUrl and not plugin-opener openUrl`
  );
}

console.log("\nD. Rust policy/command wiring");
const policy = read("src-tauri/app-core/src/net/external_url.rs");
check(
  "hyperly-core external_url policy exists with tests",
  /ALLOWED_EXTERNAL_SCHEMES/.test(policy) &&
    /ALLOWED_EXTERNAL_URL_WINDOWS/.test(policy) &&
    /pub fn validate_external_url/.test(policy) &&
    /pub fn is_allowed_external_url_window/.test(policy) &&
    /#\[cfg\(test\)\]/.test(policy) &&
    /#\[test\]/.test(policy),
  () => "missing external_url policy/tests in hyperly-core"
);
check(
  "hyperly-core net module exports external_url",
  /pub mod external_url;/.test(read("src-tauri/app-core/src/net/mod.rs")),
  () => "src-tauri/app-core/src/net/mod.rs must export external_url"
);
const command = read("src-tauri/src/external_url.rs");
check(
  "Rust open_external_url validates URL and sender window before opening",
  /#\[tauri::command\]/.test(command) &&
    /pub fn open_external_url/.test(command) &&
    /require_command_window/.test(command) &&
    /OPEN_EXTERNAL_URL_COMMAND/.test(command) &&
    /validate_external_url/.test(command) &&
    /\.open_url\s*\(/.test(command),
  () => "src-tauri/src/external_url.rs must re-validate URL + window and use opener"
);
const lib = read("src-tauri/src/lib.rs");
check(
  "Tauri handler registers open_external_url",
  /external_url::open_external_url/.test(lib) && /mod external_url;/.test(lib),
  () => "src-tauri/src/lib.rs must register external_url::open_external_url"
);
check(
  "opener plugin is registered without the JS anchor-click shim",
  /tauri_plugin_opener::Builder::new\(\)[\s\S]*?open_js_links_on_click\(false\)[\s\S]*?build\(\)/.test(
    lib
  ) && !/tauri_plugin_opener::init\(\)/.test(lib),
  () => "opener plugin must keep Rust state while disabling injected JS links"
);
check(
  "Rust Cargo.toml keeps tauri-plugin-opener for the command",
  /tauri-plugin-opener\s*=/.test(read("src-tauri/Cargo.toml")),
  () => "Rust opener crate dependency missing"
);

console.log("\n" + "=".repeat(72));
if (failures.length === 0) {
  console.log(
    "PASS - external links use the Rust allowlist command; JS opener path and\n" +
      "       capability grants are gone."
  );
  process.exit(0);
}
console.log(`FAIL - ${failures.length} external-URL security checks failed:`);
for (const failure of failures) {
  console.log(`  - ${failure.name}: ${failure.detail}`);
}
process.exit(1);
