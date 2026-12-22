// Streaming-turn assembly guard.
//
// WHY THIS EXISTS
// ---------------
// With streaming STT (Deepgram), the provider's URL sets endpointing=300 ms, so
// every short mid-sentence pause emits `is_final=true`. The old frontend
// treated each `stt-stream-final` as a finished turn: Auto dispatched the
// fragment immediately and the transcript row broke at every 300 ms pause.
// The mic path had a similar leak: its 600 ms quiet timer was reset only by
// finals, so continuing interims never held it back.
//
// THIS SCRIPT ENFORCES
//   1. the streaming utterance assembler accumulates finals + interim into one
//      utterance and returns it exactly once;
//   2. the system channel no longer dispatches per `stt-stream-final`; it
//      flushes on the shared 1.2 s turn hangover (or the Rust VAD boundary);
//   3. the mic quiet window is the same shared turn hangover and new interims
//      reset it, so mid-sentence fragments are not flushed;
//   4. the live display has one copy of the partial row.

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { StreamUtteranceAssembler } from "../src/lib/stream-utterance.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string): string => {
  try {
    return readFileSync(join(ROOT, rel), "utf8");
  } catch {
    return "";
  }
};

const failures: string[] = [];
const expect = (ok: boolean, message: string): void => {
  if (!ok) failures.push(message);
};

const assembler = new StreamUtteranceAssembler();
assembler.addFinal("so i want");
assembler.addFinal("to know");
expect(
  assembler.display() === "so i want to know",
  "finals must accumulate in order into one utterance"
);
expect(
  assembler.setInterim("what kind of") === true &&
    assembler.display() === "so i want to know what kind of",
  "the live interim must extend the same utterance"
);
expect(
  assembler.setInterim("what kind of") === false,
  "an unchanged interim must not report a change (quiet-timer reset)"
);
assembler.addFinal("what kind of");
expect(
  assembler.display() === "so i want to know what kind of" &&
    assembler.hasFinals() &&
    !assembler.hasInterim(),
  "a final segment must replace its interim without duplicating it"
);
expect(
  assembler.take() === "so i want to know what kind of" &&
    assembler.display() === "" &&
    !assembler.hasFinals(),
  "take() must return the whole utterance exactly once"
);

const hook = read("src/hooks/useSystemAudio.ts");
expect(
  /const MIC_FINAL_QUIET_MS = TURN_HANGOVER_MS;/.test(hook) &&
    /const SYSTEM_FINAL_QUIET_MS = TURN_HANGOVER_MS;/.test(hook),
  "both streaming quiet windows must use the shared 1.2 s turn hangover"
);
expect(
  /const handleSystemStreamFinal = \(text: string\): void => \{[\s\S]*?addFinal\(trimmed\)[\s\S]*?scheduleSystemStreamFlush\(\);/.test(
    hook
  ),
  "system finals must accumulate and schedule the quiet-window commit"
);
expect(
  /const handleSystemStreamInterim = \(text: string\): void => \{[\s\S]*?setInterim\(trimmed\)[\s\S]*?scheduleSystemStreamFlush\(\);/.test(
    hook
  ),
  "system interims must update the same utterance and reset the quiet window"
);
expect(
  /const flushSystemStreamUtterance = \(\): void => \{[\s\S]*?take\(\);[\s\S]*?applyTranscriptionRef\.current\(text\);/.test(
    hook
  ),
  "the system utterance must commit through applyTranscription once"
);
expect(
  /systemStreamAssemblerRef\.current\.hasFinals\(\)[\s\S]{0,200}?flushSystemStreamUtterance\(\);/.test(
    hook
  ),
  "the Rust VAD boundary must commit an all-final streaming utterance"
);
const finalHandler =
  hook.match(/"stt-stream-final"[\s\S]*?streamFinalUnlisten\(\)/)?.[0] ?? "";
expect(
  /handleSystemStreamFinal\(text\);/.test(finalHandler) &&
    !/void applyTranscriptionRef\.current\(text\);/.test(finalHandler),
  "system stt-stream-final must not dispatch each provider fragment directly"
);
expect(
  /const handleMicInterim = \(text: string\): void => \{[\s\S]*?scheduleMicFlush\(\);/.test(
    hook
  ),
  "mic interims must reset the quiet window while finals are pending"
);
const micFinalHandler =
  hook.match(/micAssemblerRef\.current\.addFinal\(finalText\);[\s\S]{0,300}?return;/)?.[0] ?? "";
expect(
  /showMicProvisional\(micAssemblerRef\.current\.peek\(\)\)/.test(
    micFinalHandler
  ) && /scheduleMicFlush\(\);/.test(micFinalHandler),
  "mic finals must keep the assembled provisional visible and schedule the quiet flush"
);

const thread = read(
  "src/pages/app/components/speech/TranscriptThread.tsx"
);
expect(
  /!systemSegments\.some\(\(segment\) => segment\.isPartial\)/.test(thread),
  "TranscriptThread must not render a second live copy beside the partial segment"
);

if (failures.length > 0) {
  console.error(
    `FAIL - streaming turn assembly invariants broken (${failures.length}):`
  );
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(
  "PASS - streaming turns: finals assemble into one utterance, quiet window resets on interims, and no per-fragment Auto dispatch."
);
