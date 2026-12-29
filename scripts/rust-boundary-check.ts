// Rust boundary guard (F05, narrowed start).
//
// WHY THIS EXISTS
// ---------------
// F05 moves transcript persistence off the WebView's SQL plugin onto Rust
// commands and removes the `sql` capability grants from both capability files.
// This guard keeps the boundary closed while later tasks (STT02/SEC01) finish
// removing the HTTP/opener surfaces:
//   * no runtime TS file imports `@tauri-apps/plugin-sql`;
//   * the JS dependency is not in package.json / package-lock.json;
//   * neither capability file grants any `sql:*` permission (while the Rust
//     `tauri-plugin-sql` crate stays registered for preload/migrations);
//   * transcript-adapter.ts uses the Rust wrappers and never the old runtime
//     SQL/pure-store path; `transcript-store.ts` is test-only.
//
// Run with: node --experimental-strip-types scripts/rust-boundary-check.ts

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
      let isDir = false;
      try {
        isDir = statSync(join(ROOT, child)).isDirectory();
      } catch {
        continue;
      }
      if (isDir) visit(child);
      else if (child.endsWith(ext)) out.push(child);
    }
  };
  visit(relDir);
  return out;
};

// ---- 1. No runtime TS import of plugin-sql / getDatabase --------------------
const runtimeFiles = [...walk("src", ".ts"), ...walk("src", ".tsx")];
for (const file of runtimeFiles) {
  const source = code(read(file));
  expect(
    !/@tauri-apps\/plugin-sql/.test(source),
    file,
    "runtime TS must not import @tauri-apps/plugin-sql"
  );
}

// ---- 2. JS dependency removed ------------------------------------------------
const pkg = JSON.parse(read("package.json")) as {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};
expect(
  !(pkg.dependencies ?? {})["@tauri-apps/plugin-sql"] &&
    !(pkg.devDependencies ?? {})["@tauri-apps/plugin-sql"],
  "package.json",
  "@tauri-apps/plugin-sql must be removed from JS dependencies"
);
expect(
  !read("package-lock.json").includes("@tauri-apps/plugin-sql"),
  "package-lock.json",
  "plugin-sql lock entry must be gone once the dependency is removed"
);

// ---- 3. Capabilities grant no SQL permissions --------------------------------
for (const cap of [
  "src-tauri/capabilities/default.json",
  "src-tauri/capabilities/cross-platform.json",
]) {
  const raw = read(cap);
  let permissions: unknown[] = [];
  try {
    permissions = (JSON.parse(raw).permissions ?? []) as unknown[];
  } catch {
    // handled by the raw text check below
  }
  const sqlPermission = permissions.find(
    (permission) =>
      typeof permission === "string" && permission.startsWith("sql:")
  );
  expect(
    !sqlPermission &&
      !raw.includes("sql:default") &&
      !raw.includes("sql:allow-execute"),
    cap,
    "both capability files must not grant sql:default or sql:allow-execute"
  );
}

// ---- 4. Rust still owns the plugin preload/migrations -----------------------
const rustLib = code(read("src-tauri/src/lib.rs"));
expect(
  /tauri_plugin_sql::Builder::default\(\)/.test(rustLib) &&
    /add_migrations\("sqlite:hyperly\.db"/.test(rustLib),
  "src-tauri/src/lib.rs",
  "tauri-plugin-sql must stay registered in Rust for preload/migrations"
);

// ---- 5. Transcript adapter uses Rust commands; pure store is test-only ------
const adapter = code(read("src/lib/database/transcript-adapter.ts"));
expect(
  /from "@\/lib\/rust\/db"/.test(adapter) &&
    /transcriptAddEvent\(/.test(adapter) &&
    /transcriptListEvents\(/.test(adapter) &&
    /transcriptListRecentOrphans\(/.test(adapter) &&
    /transcriptAddDeadLetter\(/.test(adapter) &&
    /transcriptListDeadLetters\(/.test(adapter) &&
    /transcriptPruneOrphans\(/.test(adapter) &&
    /transcriptCountEvents\(/.test(adapter),
  "src/lib/database/transcript-adapter.ts",
  "adapter must delegate every store method to the Rust transcript_* commands"
);
expect(
  !/createTranscriptStore\(/.test(adapter) &&
    !/SqlAdapter/.test(adapter) &&
    !/getDatabase/.test(adapter),
  "src/lib/database/transcript-adapter.ts",
  "adapter must not use the old SqlAdapter/getDatabase path"
);
for (const file of runtimeFiles) {
  const source = code(read(file));
  expect(
    !/from\s+["'][^"']*transcript-store["']/.test(source) ||
      (file.endsWith("transcript-adapter.ts") &&
        /import\s+type\s*\{[\s\S]*?\}\s*from\s*["']@\/lib\/transcript-store["']/.test(
          source
        )),
    file,
    "transcript-store.ts must be test-only (only `import type` in the adapter is allowed)"
  );
}

// ---- 6. SEC01 final: HTTP plugin removed at every boundary ------------------
for (const file of runtimeFiles) {
  const source = code(read(file));
  for (const dep of [
    "@tauri-apps/plugin-http",
    "@tauri-apps/plugin-opener",
    "@tauri-apps/plugin-shell",
  ]) {
    expect(
      !source.includes(dep),
      file,
      `runtime TS must not import ${dep}`
    );
  }
}
for (const dep of [
  "@tauri-apps/plugin-http",
  "@tauri-apps/plugin-opener",
  "@tauri-apps/plugin-shell",
]) {
  expect(
    !(pkg.dependencies ?? {})[dep] && !(pkg.devDependencies ?? {})[dep],
    "package.json",
    `${dep} must not be a JS dependency`
  );
  expect(
    !read("package-lock.json").includes(dep),
    "package-lock.json",
    `${dep} lock entry must be gone`
  );
}
const cargoToml = code(read("src-tauri/Cargo.toml"));
expect(
  !/tauri-plugin-http/.test(cargoToml) &&
    !read("src-tauri/Cargo.lock").includes("name = \"tauri-plugin-http\""),
  "src-tauri/Cargo.toml/Cargo.lock",
  "tauri-plugin-http must be removed from Cargo dependencies and lockfile"
);
expect(
  !/tauri_plugin_http/.test(rustLib),
  "src-tauri/src/lib.rs",
  "tauri_plugin_http registration must be removed"
);
expect(
  /tauri_plugin_opener::Builder::new\(\)/.test(rustLib) &&
    /tauri_plugin_shell::init\(\)/.test(rustLib),
  "src-tauri/src/lib.rs",
  "Rust opener/shell plugin registrations must stay"
);

for (const cap of [
  "src-tauri/capabilities/default.json",
  "src-tauri/capabilities/cross-platform.json",
]) {
  const raw = read(cap);
  expect(
    !raw.includes("http:default") &&
      !raw.includes("http://**") &&
      !raw.includes("https://**") &&
      !raw.includes("http://**:*") &&
      !raw.includes("https://**:*"),
    cap,
    "capability must not grant http:default or wildcard http(s) URL access"
  );
  for (const permission of [
    "opener:",
    "shell:",
  ]) {
    expect(
      !raw.includes(permission),
      cap,
      `capability must not grant ${permission}* permissions`
    );
  }
}

// ---- 7. Narrow WebView CSP --------------------------------------------------
const tauriConf = JSON.parse(read("src-tauri/tauri.conf.json")) as {
  app?: { security?: { csp?: string; devCsp?: string } };
};
const csp = tauriConf.app?.security?.csp ?? "";
const devCsp = tauriConf.app?.security?.devCsp ?? "";
const connectTokens = (value: string): string[] => {
  const match = /(?:^|;)\s*connect-src\s+([^;]+)/i.exec(value);
  return match ? match[1].trim().split(/\s+/).filter(Boolean) : [];
};
const prodConnect = connectTokens(csp);
const prodAllowed = ["'self'", "ipc:", "http://ipc.localhost"];
expect(
  prodAllowed.every((token) => prodConnect.includes(token)) &&
    prodConnect.every((token) => prodAllowed.includes(token)),
  "src-tauri/tauri.conf.json csp",
  `production connect-src must be exactly ${prodAllowed.join(" ")} (got ${prodConnect.join(" ")})`
);
const devConnect = connectTokens(devCsp);
const devAllowed = [
  "'self'",
  "ipc:",
  "http://ipc.localhost",
  "http://localhost:*",
  "ws://localhost:*",
];
expect(
  devAllowed.every((token) => devConnect.includes(token)) &&
    devConnect.every((token) => devAllowed.includes(token)),
  "src-tauri/tauri.conf.json devCsp",
  `dev connect-src must only allow local Vite HMR + IPC (got ${devConnect.join(" ")})`
);
expect(
  /img-src[^;]*https:/.test(csp) && /img-src[^;]*https:/.test(devCsp),
  "src-tauri/tauri.conf.json",
  "img-src https: must stay for remote Markdown images"
);

if (failures.length > 0) {
  console.error(`FAIL - Rust boundary invariants broken (${failures.length}):`);
  for (const failure of failures) {
    console.error(`  - [${failure.where}] ${failure.problem}`);
  }
  process.exit(1);
}
console.log(
  "PASS - Rust boundary: no SQL/HTTP/opener/shell JS plugins, no SQL/http wildcard grants, narrow CSP, Rust owns persistence + shell/opener."
);
