// App icon visibility follows the main window hide/show transitions.
//
// The frontend listens for `handle-app-icon-on-hide` (hide icon when the user
// configured hide mode) and `handle-app-icon-on-show` (always restore the icon
// on show). Q05: Rust had never emitted either event, so the listener was dead.
// The Rust hide branch of `handle_toggle_window` now emits the hide event and
// the show path (`show_main_window`) emits the show event.
//
// Run with: node --experimental-strip-types scripts/app-icon-event-check.ts

import { readFileSync } from "node:fs";
import { dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolvePath(dirname(fileURLToPath(import.meta.url)), "..");
const readRel = (rel: string): string => {
  try {
    return readFileSync(join(ROOT, rel), "utf8");
  } catch {
    return "";
  }
};

const failures: string[] = [];
const check = (name: string, ok: boolean, problem: string) => {
  if (!ok) failures.push(`${name}: ${problem}`);
};

const shortcuts = readRel("src-tauri/src/shortcuts.rs");
const context = readRel("src/contexts/app.context.tsx");

check(
  "Rust emits handle-app-icon-on-hide",
  /emit\(\s*"handle-app-icon-on-hide"/.test(shortcuts),
  "shortcuts.rs no longer emits the hide event"
);
check(
  "Rust emits handle-app-icon-on-show",
  /emit\(\s*"handle-app-icon-on-show"/.test(shortcuts),
  "shortcuts.rs no longer emits the show event"
);
check(
  "TS listens for both app-icon events",
  context.includes('listen("handle-app-icon-on-hide"') &&
    context.includes('listen("handle-app-icon-on-show"'),
  "app.context.tsx no longer listens for both app-icon events"
);

// Ensure the two emits live in the right functions.
const fnBody = (source: string, name: string): string => {
  const start = source.indexOf(`fn ${name}<`);
  if (start < 0) return "";
  // Next top-level fn item is a close-enough bound for these functions.
  const rest = source.slice(start + 1);
  const nextFn = rest.search(/\n(?:pub\s+)?(?:async\s+)?fn\s/);
  return nextFn < 0 ? rest : rest.slice(0, nextFn);
};
const showMain = fnBody(shortcuts, "show_main_window");
const toggle = fnBody(shortcuts, "handle_toggle_window");
check(
  "hide emit lives in handle_toggle_window",
  toggle.includes('"handle-app-icon-on-hide"'),
  "the hide event emit moved out of handle_toggle_window"
);
check(
  "show emit lives in show_main_window",
  showMain.includes('"handle-app-icon-on-show"'),
  "the show event emit moved out of show_main_window"
);

console.log("\n" + "=".repeat(72));
if (failures.length === 0) {
  console.log(
    "PASS - app-icon hide/show events are emitted at the overlay window\n" +
      "       hide/show transitions and listened for by the frontend."
  );
  process.exit(0);
}
console.log(`FAIL - ${failures.length} check(s) failed:`);
for (const f of failures) console.log(`  ${f}`);
process.exit(1);
