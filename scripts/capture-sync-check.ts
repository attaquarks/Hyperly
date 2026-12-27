import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

const failures: string[] = [];
const expect = (ok: boolean, where: string, problem: string): void => {
  if (!ok) failures.push(`[${where}] ${problem}`);
};

const rust = read("src-tauri/src/speaker/commands.rs");
const tauriLib = read("src-tauri/src/lib.rs");
const hook = read("src/hooks/useSystemAudio.ts");
const speech = read("src/pages/app/components/speech/index.tsx");

// --- Backend: duplicate-capture guard stays, start/stop are serialized -------
expect(
  rust.includes('return Err("Capture already running".to_string())') &&
    rust.includes('warn!("Capture already running")'),
  "commands.rs",
  "the duplicate-capture guard/message must stay intact"
);
expect(
  /capture_lifecycle:\s*Arc<tokio::sync::Mutex<\(\)>>/.test(tauriLib) &&
    /capture_generation:\s*Arc<AtomicU64>/.test(tauriLib),
  "lib.rs",
  "AudioState must carry the capture lifecycle mutex + generation counter"
);
const startFn =
  rust.match(
    /pub async fn start_system_audio_capture[\s\S]*?\n}\n\n\/\/\/ Start the raw loopback/
  )?.[0] ?? "";
const stopFn =
  rust.match(
// Q05: the dead manual_stop_continuous doc block that followed this fn is gone; the next item is check_system_audio_access.
    /pub async fn stop_system_audio_capture[\s\S]*?\n}\n\n#\[tauri::command\]\npub fn check_system_audio_access/
  )?.[0] ?? "";
expect(
  startFn.includes("capture_lifecycle.lock().await") &&
    stopFn.includes("capture_lifecycle.lock().await"),
  "commands.rs",
  "start and stop must serialize on capture_lifecycle (no stop/start interleave)"
);
expect(
  /capture_generation[\s\S]{0,120}fetch_add/.test(startFn) &&
    /capture_generation[\s\S]{0,200}==\s*generation/.test(startFn),
  "commands.rs",
  "capture task cleanup must be generation-guarded so a stale task cannot clear a newer capture"
);
expect(
  /is_capturing[\s\S]{0,80}=\s*false/.test(startFn),
  "commands.rs",
  "task cleanup must clear is_capturing when the capture ends"
);
const statusFn =
  rust.match(
    /pub async fn get_capture_status[\s\S]*?\n}/
  )?.[0] ?? "";
expect(
  statusFn.includes("task_running || flag_set"),
  "commands.rs",
  "get_capture_status must reflect both task presence and the capturing flag"
);
expect(
  /app\.emit\("capture-stopped"/.test(rust),
  "commands.rs",
  "capture-stopped event must remain so the frontend can sync backend stop"
);

// --- Frontend: UI stoppage releases backend + ref state updated synchronously -
expect(
  hook.includes("releaseStaleBackendCapture") &&
    hook.includes('invoke<boolean>("get_capture_status")') &&
    /await releaseStaleBackendCapture\(\);/.test(hook),
  "useSystemAudio.ts",
  "startSessionCapture must release a stale backend capture when UI is stopped"
);
const startSessionFn =
  hook.match(
    /const startSessionCapture = useCallback\(async \(\) => \{[\s\S]*?\n  \}, \[[\s\S]*?\]\);/
  )?.[0] ?? "";
expect(
  startSessionFn.includes("startingRef.current || capturingRef.current") &&
    startSessionFn.includes("capturingRef.current = true") &&
    startSessionFn.includes("backendStarted") &&
    startSessionFn.includes("stop_system_audio_capture"),
  "useSystemAudio.ts",
  "startSessionCapture must guard double-start, sync capturingRef, and clean up a partial start"
);
expect(
  hook.includes("stopDeferredForSttRef") &&
    /stopRequestedRef\.current &&\s*\n\s*!stopDeferredForSttRef\.current/.test(hook),
  "useSystemAudio.ts",
  "capture-stopped ack must respect the deferred-STT stop flag"
);
const manualStopFn =
  hook.match(
    /const manualStopAndSend = useCallback\(async \(\) => \{[\s\S]*?\n  \}, \[stopAndSend, stopReferenceTap\]\);/
  )?.[0] ?? "";
expect(
  manualStopFn.length > 0 &&
    manualStopFn.includes('await invoke<string>("stop_system_audio_capture")') &&
    manualStopFn.includes("capturingRef.current = false") &&
    !/if \(sttInFlightRef\.current\) \{\s*\/\/[\s\S]*?setCapturing\(false\);\s*return;\s*\}/
      .test(manualStopFn),
  "useSystemAudio.ts",
  "manualStopAndSend must always stop the backend (old early sttInFlight return removed)"
);
expect(
  /capturingRef\.current = false;[\s\S]{0,120}setCapturing\(false\)/.test(hook) ||
    /setCapturing\(false\);[\s\S]{0,80}capturingRef\.current = false/.test(hook),
  "useSystemAudio.ts",
  "stop paths must sync capturingRef with setCapturing(false)"
);
expect(
  /if \(capturingRef\.current && !stopRequestedRef\.current\) \{\s*\n\s*console\.warn\(\s*\n?\s*"\[listen\] backend capture stopped while UI was capturing/.test(hook),
  "useSystemAudio.ts",
  "capture-stopped listener must sync UI to stopped when backend ends without a UI stop"
);
// Listener-leak resolution must persist: each event listener is still
// registered once in its effect, with disposed-guard cleanup.
const speechDetectedCount = (hook.match(/await listen\("speech-detected"/g) ?? []).length;
const partialCount = (hook.match(/await listen\(\s*"speech-partial"/g) ?? []).length &&
  (hook.match(/await listen\(\s*"speech-partial"/g) ?? []).length;
expect(
  speechDetectedCount === 1 &&
    ((hook.match(/await listen\(\s*"speech-partial"/g) ?? []).length === 1) &&
    hook.includes("if (disposed) return;"),
  "useSystemAudio.ts",
  "speech listeners must stay single-registration with disposed guards (no duplicate listener regression)"
);
expect(
  !speech.includes("Live streaming") &&
    !speech.includes('data-testid="listen-streaming-badge"'),
  "speech/index.tsx",
  "Listen top bar must not show the live-streaming badge"
);

if (failures.length > 0) {
  console.error(`capture-sync-check: ${failures.length} failure(s):`);
  for (const failure of failures) console.error(`  ✗ ${failure}`);
  process.exit(1);
}
console.log(
  "PASS — Listen UI/backend capture lifecycle stay in sync, stale backend capture is released, and duplicate-listener guards hold."
);
