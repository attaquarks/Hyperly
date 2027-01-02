// Frontend dead-code / stale-docs cleanup guard (Q06).
//
// WHY THIS EXISTS
// ---------------
// The Rust-native migration retired several frontend surfaces. This guard
// pins the cleanup so they cannot creep back:
//   * `close_overlay_window` takes no `reason` argument (Rust command signature);
//   * `microphone.ts` documents WebView enumeration, not the removed
//     `get_input_devices` Rust command;
//   * dead `registerInputRef`/`globalInputRef`, `setByPath`, the no-op
//     `replace(/_/g, "_")` and unreachable filter code stay removed;
//   * the legacy `SYSTEM_AUDIO_CONTEXT` override, its `useSystemPrompt` /
//     `contextContent` state and the unimported `SettingsPanel.tsx` stay gone;
//   * the AEC preference key lives in the central STORAGE_KEYS constant;
//   * overlay glass stays documented as the native-backdrop architecture
//     (Rust overlay_backdrop OS blur + shared CSS tint, no vendored shader /
//     capture pipeline / quickLiquid / CSS-only claims);
//   * no TypeScript caller invokes the dead `manual_stop_continuous` command
//     (Rust removal is tracked separately in Q05).
//
// Run with: node --experimental-strip-types scripts/fe-cleanup-check.ts

import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const readRel = (relPath: string): string => {
  try {
    return readFileSync(join(ROOT, relPath), "utf8");
  } catch {
    return "";
  }
};

const exists = (relPath: string): boolean => {
  try {
    return statSync(join(ROOT, relPath)).isFile();
  } catch {
    return false;
  }
};

/** Compare code, not prose: comments legitimately name retired symbols. */
const code = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

const walk = (relDir: string, ext: string): string => {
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
      else if (child.endsWith(ext)) out.push(readRel(child));
    }
  };
  visit(relDir);
  return out.join("\n");
};

type Failure = { where: string; problem: string };
const failures: Failure[] = [];
const fail = (where: string, problem: string) => {
  failures.push({ where, problem });
};
const expect = (cond: boolean, where: string, what: string) => {
  if (!cond) fail(where, what);
};

console.log("=".repeat(72));
console.log("frontend cleanup - stale docs / dead code retired (Q06)");
console.log("=".repeat(72));

// ---- 1. close_overlay_window takes no reason argument -----------------------
const overlay = code(readRel("src/components/Overlay.tsx"));
expect(
  /invoke\("close_overlay_window"\)/.test(overlay) &&
    !/close_overlay_window"\s*,\s*\{/.test(overlay),
  "Overlay.tsx",
  "close_overlay_window must be invoked without a reason argument"
);

// ---- 2. microphone.ts documents WebView enumeration -------------------------
const microphone = readRel("src/lib/microphone.ts");
expect(
  !microphone.includes("get_input_devices") &&
    /enumerateDevices\(\)/.test(microphone) &&
    /enumerateMicrophoneInputs/.test(microphone),
  "microphone.ts",
  "docs must describe WebView enumerateDevices() and not the removed get_input_devices command"
);

// ---- 3. dead registerInputRef / globalInputRef ------------------------------
const frontendSrc = code(walk("src", ".ts")) + code(walk("src", ".tsx"));
expect(
  !frontendSrc.includes("registerInputRef") &&
    !frontendSrc.includes("globalInputRef"),
  "src",
  "dead registerInputRef / globalInputRef plumbing must be gone"
);

// ---- 4. setByPath and the no-op replace -------------------------------------
const common = code(readRel("src/lib/functions/common.function.ts"));
expect(
  !/function setByPath/.test(common),
  "common.function.ts",
  "unused setByPath must be removed"
);
expect(
  !/\.replace\(\/_\//.test(common),
  "common.function.ts",
  "the no-op .replace(/_/g, '_') must be removed"
);

// ---- 5. unreachable filter return in validateAndProcessCurlProviders --------
const appContext = code(readRel("src/contexts/app.context.tsx"));
expect(
  !/catch\s*\{\s*return false;\s*\}\s*return true;/.test(appContext),
  "app.context.tsx",
  "unreachable return after the curl validation try/catch must be removed"
);

// ---- 6. legacy SYSTEM_AUDIO_CONTEXT override + SettingsPanel ----------------
expect(
  !exists("src/pages/app/components/speech/SettingsPanel.tsx"),
  "SettingsPanel.tsx",
  "the unimported legacy SettingsPanel must stay deleted"
);
const constants = code(readRel("src/config/constants.ts"));
expect(
  !frontendSrc.includes("SYSTEM_AUDIO_CONTEXT") &&
    !/\buseSystemPrompt\b/.test(frontendSrc) &&
    !frontendSrc.includes("contextContent") &&
    !constants.includes("SYSTEM_AUDIO_CONTEXT"),
  "src",
  "legacy SYSTEM_AUDIO_CONTEXT / useSystemPrompt / contextContent state must be gone"
);

// ---- 7. AEC preference key is a named STORAGE_KEYS constant -----------------
const aec = code(readRel("src/lib/aec/index.ts"));
expect(
  /AEC_ENABLED:\s*"hyperly\.aec\.enabled"/.test(constants) &&
    /AEC_ENABLED_STORAGE_KEY\s*=\s*STORAGE_KEYS\.AEC_ENABLED/.test(aec) &&
    !/"hyperly\.aec\.enabled"/.test(aec),
  "aec/index.ts",
  "the AEC storage key must come from the named STORAGE_KEYS.AEC_ENABLED constant"
);

// ---- 8. overlay glass docs match the native-backdrop architecture ----------
const glassSensitive = [
  "src/lib/storage/customizable.storage.ts",
  "src/types/context.type.ts",
  "src/global.css",
].map(readRel);
for (const [index, text] of glassSensitive.entries()) {
  expect(
    !/set_overlay_glass|overlay-glass-status|OS acrylic/i.test(text),
    "overlay glass docs",
    `stale OS-acrylic claim remains in ${[
      "customizable.storage.ts",
      "context.type.ts",
      "global.css",
    ][index]}`
  );
}
expect(
  !exists("src/vendor/liquidglass") &&
    exists("src-tauri/src/overlay_backdrop.rs") &&
    !exists("src-tauri/src/backdrop.rs"),
  "overlay glass architecture",
  "vendored liquidglass + capture module must be gone; native overlay_backdrop adapter must exist"
);
const packageJsonText = readRel("package.json");
const packageLockText = readRel("package-lock.json");
expect(
  !packageJsonText.includes("quick-liquid") &&
    !packageLockText.includes("quick-liquid"),
  "overlay glass deps",
  "quick-liquid must stay removed from package.json and package-lock.json"
);
for (const docPath of [
  "README.md",
  "SECURITY.md",
  "docs/decisions/0008-liquid-glass-overlay-architecture.md",
]) {
  const doc = readRel(docPath);
  expect(
    /overlay_backdrop/.test(doc) &&
      /native|OS-level|operating system/i.test(doc) &&
      /blur/i.test(doc) &&
      /dashboard/i.test(doc),
    docPath,
    "overlay glass docs must describe the native OS backdrop adapter, CSS glass and dashboard design system"
  );
  expect(
    !/Tier-1|Tier-2|LiquidSurface|CSS-only|quick-liquid@|hyperly-liquid-scene|liquid-glass-check|liquid-glass-tier2/i.test(
      doc
    ) &&
      (!/quick-liquid|quickLiquid/i.test(doc) ||
        /removed|gone|no\s+`?quick-liquid/i.test(doc)) &&
      (!/@ybouane\/liquidglass|backdrop\.rs/i.test(doc) ||
        /removed|gone|replaces|replaced|no longer|no desktop capture|gone/i.test(
          doc
        )),
    docPath,
    "overlay glass docs must not keep old capture/WebGL/quickLiquid overlay claims"
  );
}

// ---- 9. no TS invoke of dead manual_stop_continuous -------------------------
const tsCode = frontendSrc;
expect(
  !/invoke\(\s*["']manual_stop_continuous["']/.test(tsCode),
  "src",
  "no TypeScript caller may invoke the dead manual_stop_continuous command"
);

// ---- report -----------------------------------------------------------------
if (failures.length > 0) {
  console.error(`FAIL - frontend cleanup invariants broken (${failures.length}):`);
  for (const failure of failures) {
    console.error(`  - [${failure.where}] ${failure.problem}`);
  }
  process.exit(1);
}
console.log(
  "PASS - frontend cleanup: dead code, retired legacy state, and stale docs are gone."
);
