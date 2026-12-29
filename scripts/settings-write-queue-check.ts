// Settings write-queue guard (F07 R10).
//
// Drives the REAL `src/lib/rust/settings.ts` writer under Node with a mocked
// Tauri invoke: rapid same-key writes must keep the latest optimistic value,
// and a failure must roll back to the last value Rust actually persisted (not
// to an earlier failed optimistic write).
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

type SetCall = {
  args: { key: string; value: unknown };
  resolve: (value: { values: Record<string, unknown> }) => void;
  reject: (error: Error) => void;
};

const store: Record<string, unknown> = {};
const pendingSets: SetCall[] = [];
const failures: string[] = [];
const expect = (cond: boolean, label: string): void => {
  if (!cond) failures.push(label);
};

const mockInvoke = (
  cmd: string,
  args?: Record<string, unknown>
): Promise<unknown> => {
  if (cmd === "settings_get_all") {
    return Promise.resolve({ values: { ...store } });
  }
  if (cmd === "settings_set") {
    return new Promise((resolve, reject) => {
      pendingSets.push({
        args: args as { key: string; value: unknown },
        resolve: resolve as SetCall["resolve"],
        reject,
      });
    });
  }
  return Promise.reject(new Error(`unexpected command ${cmd}`));
};

Object.defineProperty(globalThis, "window", {
  value: { __TAURI_INTERNALS__: { invoke: mockInvoke } },
  configurable: true,
  writable: true,
});

const settings = await import("file://" + join(ROOT, "src/lib/rust/settings.ts"));

const nextSet = async (): Promise<SetCall> => {
  const deadline = Date.now() + 1000;
  while (pendingSets.length === 0) {
    if (Date.now() > deadline) throw new Error("settings_set was never invoked");
    await new Promise((r) => setTimeout(r, 0));
  }
  return pendingSets.shift()!;
};

const originalError = console.error;
console.error = () => {};
try {
  // 1. Two rapid same-key failures: rollback reaches the pre-write persisted
  // value, not the first failed optimistic value.
  store.system_prompt = "orig";
  await settings.refreshSettings();
  const p1 = settings.setSetting("system_prompt", "first");
  const p2 = settings.setSetting("system_prompt", "second");
  expect(
    settings.getSetting("system_prompt", "") === "second",
    "rapid same-key writes keep the latest optimistic value"
  );
  (await nextSet()).reject(new Error("first failed"));
  await p1;
  expect(
    settings.getSetting("system_prompt", "") === "second",
    "an earlier failed write does not clobber a newer pending write"
  );
  (await nextSet()).reject(new Error("second failed"));
  await p2;
  expect(
    settings.getSetting("system_prompt", "") === "orig",
    "two failed same-key writes roll back to the last persisted value"
  );

  // 2. Earlier write succeeds, later write fails: rollback keeps the success.
  store.screenshot_config = { mode: "auto" };
  await settings.refreshSettings();
  const q1 = settings.setSetting("screenshot_config", { mode: "manual" });
  const q2 = settings.setSetting("screenshot_config", { mode: "auto" });
  const first = await nextSet();
  store.screenshot_config = first.args.value;
  first.resolve({ values: { ...store } });
  await q1;
  expect(
    JSON.stringify(settings.getSetting("screenshot_config", null)) ===
      JSON.stringify({ mode: "auto" }),
    "later optimistic write survives earlier success"
  );
  (await nextSet()).reject(new Error("second failed"));
  await q2;
  expect(
    JSON.stringify(settings.getSetting("screenshot_config", null)) ===
      JSON.stringify({ mode: "manual" }),
    "failed later write rolls back to the value Rust persisted"
  );

  // 3. Two rapid successes: last write wins and no pending alias remains.
  store.vad_config = "orig";
  await settings.refreshSettings();
  const r1 = settings.setSetting("vad_config", "a");
  const r2 = settings.setSetting("vad_config", "b");
  const rFirst = await nextSet();
  store.vad_config = rFirst.args.value;
  rFirst.resolve({ values: { ...store } });
  await r1;
  const rSecond = await nextSet();
  store.vad_config = rSecond.args.value;
  rSecond.resolve({ values: { ...store } });
  await r2;
  await settings.refreshSettings();
  expect(
    settings.getSetting("vad_config", "") === "b",
    "rapid same-key successes persist the last value"
  );

  // 4. Failed write of a previously absent key removes the optimistic value.
  delete store.mic_consent;
  await settings.refreshSettings();
  const s1 = settings.setSetting("mic_consent", true);
  (await nextSet()).reject(new Error("failed"));
  await s1;
  expect(
    settings.getSetting("mic_consent", "absent") === "absent",
    "failed first write of an absent key rolls back to absent"
  );
} finally {
  console.error = originalError;
}

if (failures.length > 0) {
  console.error(`settings-write-queue-check: ${failures.length} failure(s):`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(
  "PASS - settings write queue: latest optimistic value wins and failed writes roll back to persisted state."
);
