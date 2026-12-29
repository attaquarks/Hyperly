// Boot hydration guard — Rust settings must be loaded before the first React
// paint (F01/F07). Without gating render on `bootstrapSettings()`, a reload can
// briefly show default prompt/context/settings and overwrite Rust state.
//
// Run with:  node --experimental-strip-types scripts/boot-hydration-check.ts

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string): string =>
  readFileSync(join(ROOT, rel), "utf8");

const failures: string[] = [];
const expect = (cond: boolean, label: string): void => {
  if (!cond) failures.push(label);
};

const main = read("src/main.tsx");
expect(
  /await bootstrapSettings\(\)/.test(main),
  "main.tsx must await bootstrapSettings() before rendering"
);
expect(
  /bootstrapSettings\(\)\.then\(\(\) => syncMicConsent\(\)\)/.test(main),
  "main.tsx must still sync mic consent after boot import"
);
// Render calls must appear after the awaited bootstrap in the module body.
const bootAt = main.indexOf("await bootstrapSettings()");
const firstRenderAt = main.indexOf("ReactDOM.createRoot(rootEl).render(");
expect(
  bootAt !== -1 && firstRenderAt !== -1 && bootAt < firstRenderAt,
  "no React render may execute before boot settings hydration"
);

const personalContext = read("src/pages/settings/components/PersonalContext.tsx");
expect(
  /subscribeSettingsChanged\(/.test(personalContext) &&
    /getPersonalContext\(\)/.test(personalContext) &&
    /isInterviewContextEnabled\(\)/.test(personalContext),
  "PersonalContext must subscribe to settings-changed and refresh text + enabled"
);

if (failures.length > 0) {
  console.error(`boot-hydration-check: ${failures.length} failure(s):`);
  for (const f of failures) console.error(`  ✗ ${f}`);
  process.exit(1);
}
console.log("boot-hydration-check: first paint is hydrated from Rust and PersonalContext stays live");
