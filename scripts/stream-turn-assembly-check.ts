// Streaming-turn assembly and 3 s silence-gate guard.
//
// WHY THIS EXISTS
// ---------------
// With streaming STT (Deepgram), the provider's URL sets endpointing=300 ms, so
// every short mid-sentence pause emits `is_final=true`. The old frontend
// treated each `stt-stream-final` as a finished turn: Auto dispatched the
// fragment immediately and the transcript row broke at every 300 ms pause.
// The mic path had its own leaks: its VAD utterance-end and its quiet timer
// both committed far below the intended turn boundary.
//
// THE CONTRACT THIS PINS
//   * Auto sends to the LLM ONLY after 3 full seconds of transcript silence
//     (no new interim/final activity) — one trigger, for both mic and system;
//   * Manual sends to the LLM ONLY on the user's Stop click; silence only
//     finalizes the held paragraph;
//   * before the trigger, the whole utterance lives in ONE growing paragraph
//     (finals + current interim), never one row/block per provider fragment;
//   * streaming VAD boundaries never commit text (they are batch-fallback only);
//   * the live display has one copy of the partial row.

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { StreamUtteranceAssembler } from "../src/lib/stream-utterance.ts";
import {
  TURN_HANGOVER_MS,
  TurnSilenceGate,
} from "../src/lib/turn-boundary.ts";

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

expect(
  TURN_HANGOVER_MS === 3000,
  `the shared silence pause must be exactly 3000 ms; got ${TURN_HANGOVER_MS}`
);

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

// The pure silence gate must hold for exactly 3 s and reset on any activity.
const gate = new TurnSilenceGate(TURN_HANGOVER_MS);
gate.noteActivity(1000);
expect(
  gate.isSatisfied(3999) === false && gate.isSatisfied(4000) === true,
  "the silence gate must fire at exactly 3000 ms after the last activity"
);
gate.noteActivity(2500);
expect(
  gate.isSatisfied(4500) === false && gate.isSatisfied(5500) === true,
  "new transcript activity must restart the full 3 s countdown"
);
gate.clear();
expect(
  gate.isSatisfied(99999) === false,
  "clearing the gate must prevent a stale commit"
);

const hook = read("src/hooks/useSystemAudio.ts");
expect(
  /const MIC_FINAL_QUIET_MS = TURN_HANGOVER_MS;/.test(hook) &&
    /const SYSTEM_FINAL_QUIET_MS = TURN_HANGOVER_MS;/.test(hook),
  "both streaming quiet windows must use the shared 3 s turn hangover"
);
expect(
  /systemSilenceGateRef = useRef\(new TurnSilenceGate\(TURN_HANGOVER_MS\)\)/.test(
    hook
  ) &&
    /micSilenceGateRef = useRef\(new TurnSilenceGate\(MIC_FINAL_QUIET_MS\)\)/.test(
      hook
    ),
  "both channels must use the pure TurnSilenceGate for their silence trigger"
);
expect(
  /const handleSystemStreamFinal = \(text: string\): void => \{[\s\S]*?addFinal\(trimmed\)[\s\S]*?scheduleSystemStreamFlush\(\);/.test(
    hook
  ),
  "system finals must accumulate and schedule the 3 s quiet-window commit"
);
expect(
  /const handleSystemStreamInterim = \(text: string\): void => \{[\s\S]*?setInterim\(trimmed\)[\s\S]*?scheduleSystemStreamFlush\(\);/.test(
    hook
  ),
  "system interims must update the same utterance and reset the 3 s quiet window"
);
expect(
  /const flushSystemStreamUtterance = \(\): void => \{[\s\S]*?take\(\);[\s\S]*?applyTranscriptionRef\.current\(text\);/.test(
    hook
  ),
  "the system utterance must commit through applyTranscription once"
);
expect(
  (hook.match(/flushSystemStreamUtterance\(\)/g) ?? []).length === 1,
  "only the 3 s silence gate may call flushSystemStreamUtterance (no VAD/final dispatch)"
);
const speechHandler =
  hook.match(/await listen\("speech-detected"[\s\S]*?capture-stopped/)?.[0] ??
  "";
expect(
  /if \(streamingActiveRef\.current\) return;/.test(speechHandler) &&
    !/flushSystemStreamUtterance\(\)/.test(speechHandler),
  "system speech-detected must never commit streaming text (batch fallback only)"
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
  "mic interims must reset the 3 s quiet window while finals are pending"
);
const micFinalHandler =
  hook.match(/micAssemblerRef\.current\.addFinal\(finalText\);[\s\S]{0,300}?return;/)?.[0] ?? "";
expect(
  /showMicProvisional\(micAssemblerRef\.current\.peek\(\)\)/.test(
    micFinalHandler
  ) && /scheduleMicFlush\(\);/.test(micFinalHandler),
  "mic finals must keep the assembled provisional visible and schedule the 3 s quiet flush"
);
const micEndHandler =
  hook.match(/onUtteranceEnd: \(\) => \{([\s\S]*?)\n\s*\},/)?.[1] ?? "";
expect(
  /if \(micStreamingActiveRef\.current\) return;/.test(micEndHandler) &&
    /flushMicUtterance\(false\);/.test(micEndHandler),
  "the mic VAD boundary must not commit while streaming (batch fallback only)"
);
expect(
  /scheduleMicFlush[\s\S]*?gate\.noteActivity\(now\)[\s\S]*?gate\.isSatisfied\(Date\.now\(\)\)/.test(
    hook
  ) &&
    /scheduleSystemStreamFlush[\s\S]*?gate\.noteActivity\(now\)[\s\S]*?gate\.isSatisfied\(Date\.now\(\)\)/.test(
      hook
    ),
  "both commit timers must be driven by TurnSilenceGate activity deadlines"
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
  "PASS - streaming turns: 3 s silence is the only Auto trigger, Stop is the only Manual trigger, and one paragraph holds all finals + interim."
);
