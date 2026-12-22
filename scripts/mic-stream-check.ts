// Live microphone WebSocket guard.
//
// WHY THIS EXISTS
// ---------------
// feat/live-mic-websocket adds a SECOND streaming session fed with post-AEC
// audio. The invariants that keep it honest are invisible at build time:
// channels must be independent, the feed must be gated on GTCRN being
// CONFIRMED ACTIVE (raw audio must never reach the websocket), interims must
// stay display-only, finals must assemble exactly once, and the batch path
// must still work when either GTCRN or the websocket fails.
//
// THIS SCRIPT ENFORCES
//   1. PCM encoding + bounded pump fixtures (100 ms chunks, bounded backlog,
//      little-endian i16);
//   2. the utterance assembler flushes EXACTLY ONCE;
//   3. Rust glue: channel-keyed sessions, channel-tagged events, per-channel
//      teardown, and the feed command;
//   4. the frontend gate: frames flow ONLY while AEC is active, from the
//      existing post-AEC frame callback (no second capture, no second AEC);
//   5. mic interims never dispatch — provisional display only, echo-stripped;
//   6. finals route through the EXISTING mic pipeline exactly once;
//   7. the batch path stays the fallback when streaming is unavailable.
//
// Run with:  node scripts/mic-stream-check.ts

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

type Failure = { where: string; problem: string };
const failures: Failure[] = [];

const read = (relPath: string): string => {
  try {
    return readFileSync(join(ROOT, relPath), "utf8");
  } catch {
    return "";
  }
};

const fail = (where: string, problem: string): void => {
  failures.push({ where, problem });
};

const expect = (cond: boolean, where: string, what: string): void => {
  if (!cond) fail(where, what);
};

// ---------------------------------------------------------------------------
// 1. Pure modules: encoding, bounded pump, exactly-once assembly.
// ---------------------------------------------------------------------------
const {
  MIC_STREAM_CHUNK_SAMPLES,
  MIC_STREAM_MAX_BACKLOG,
  MicPcmPump,
  MicUtteranceAssembler,
  floatToPcm16Base64,
} = await import("file://" + join(ROOT, "src/lib/mic-stream.ts"));

expect(
  MIC_STREAM_CHUNK_SAMPLES === 1600 && MIC_STREAM_MAX_BACKLOG === 5,
  "mic-stream constants",
  "chunks are ~100 ms of 16 kHz audio and the backlog bound is ~500 ms"
);

{
  // i16 round-trip: +1 maps to 0x7FFF, -1 to 0x8000, 0 to 0.
  const b64 = floatToPcm16Base64(new Float32Array([0, 1, -1]));
  const bytes = Buffer.from(b64, "base64");
  const values = [0, 2, 4].map((i) => bytes.readInt16LE(i));
  expect(
    values[0] === 0 && values[1] === 0x7fff && values[2] === -0x8000,
    "mic-stream encoding",
    `linear16 little-endian mapping (got ${values.join(",")})`
  );
}

{
  // Chunking: 2.5 chunks in → 1 chunk sent, the tail flushed on close().
  const sent: string[] = [];
  const pump = new MicPcmPump((b64) => {
    sent.push(b64);
    return Promise.resolve();
  });
  const frame = new Float32Array(512).fill(0.25);
  for (let i = 0; i < 5; i += 1) pump.push(frame); // 2560 samples
  pump.close(); // 1600 → chunk, 960 → tail
  // The sends are sequential; after close the queue drains asynchronously.
  await new Promise((resolve) => setTimeout(resolve, 0));
  const stats = pump.stats();
  expect(
    stats.sentChunks === 2 &&
      stats.pendingSamples === 0 &&
      sent.every((b64) => Buffer.from(b64, "base64").length % 2 === 0 && Buffer.from(b64, "base64").length > 0),
    "mic-stream pump",
    `full chunk + flushed tail are sent as valid i16 payloads (got ${JSON.stringify(stats)})`
  );
}

{
  // Bounded backlog: a stalled send never grows the queue past the bound.
  const pump = new MicPcmPump(() => new Promise<void>(() => {}));
  const chunk = new Float32Array(MIC_STREAM_CHUNK_SAMPLES).fill(0.1);
  for (let i = 0; i < 10; i += 1) pump.push(chunk);
  const stats = pump.stats();
  expect(
    stats.sentChunks === 1 &&
      stats.backlog === MIC_STREAM_MAX_BACKLOG &&
      stats.droppedChunks === 10 - 1 - MIC_STREAM_MAX_BACKLOG,
    "mic-stream pump bound",
    `stalled transport: 1 in flight + ${MIC_STREAM_MAX_BACKLOG} queued, oldest ` +
      `dropped beyond the bound (got ${JSON.stringify(stats)})`
  );
}

{
  // Exactly-once assembly: take() clears; a second take is empty.
  const assembler = new MicUtteranceAssembler();
  assembler.addFinal("hello");
  assembler.addFinal("world");
  expect(
    assembler.hasPending() && assembler.take() === "hello world",
    "mic-stream assembler",
    "segments assemble in order"
  );
  expect(
    assembler.take() === "" && !assembler.hasPending(),
    "mic-stream assembler",
    "a second flush cannot resubmit the utterance"
  );
}

// ---------------------------------------------------------------------------
// 2. Rust glue: channel-keyed sessions, channel-tagged events, feed command.
// ---------------------------------------------------------------------------
const rustLib = read("src-tauri/src/lib.rs");
const rustCommands = read("src-tauri/src/speaker/commands.rs");

expect(
  /stt_streaming: Arc<Mutex<std::collections::HashMap<String, SttStreamingSession>>>/.test(
    rustLib
  ),
  "lib.rs",
  "streaming sessions must be keyed by channel"
);
expect(
  /async fn configure_stt_streaming\([\s\S]*?channel: String,?[\s\S]*?\) -> Result<\(\), String>/.test(
    rustLib
  ),
  "lib.rs",
  "configure_stt_streaming must take a channel"
);
expect(
  /sessions\.remove\(&channel\)/.test(rustLib) &&
    /sessions\.insert\(\s*channel,/.test(rustLib),
  "lib.rs",
  "per-channel teardown/insert (stopping one channel never touches the other)"
);
expect(
  /"channel": channel_for_events/.test(rustLib) &&
    /"channel": channel\b/.test(rustLib),
  "lib.rs",
  "every streaming event carries its channel"
);
expect(
  /fn feed_stt_streaming_audio\(/.test(rustLib) &&
    /general_purpose::STANDARD\s*\n?\s*\.decode/.test(rustLib) &&
    /chunks_exact\(2\)/.test(rustLib),
  "lib.rs",
  "the feed command decodes base64 little-endian i16 PCM"
);
expect(
  /sessions\.get\(&channel\)/.test(rustLib),
  "lib.rs",
  "the feed targets exactly one channel's session"
);
expect(
  /streaming_guard\.get\("system"\)/.test(rustCommands) &&
    /sessions\.remove\("system"\)/.test(rustCommands),
  "speaker/commands.rs",
  "the system VAD loop feeds and tears down only the system channel"
);

// ---------------------------------------------------------------------------
// 3. The frontend gate: post-AEC frames ONLY while AEC is active.
// ---------------------------------------------------------------------------
const voice = read("src/hooks/useVoiceInput.ts");
const systemAudio = read("src/hooks/useSystemAudio.ts");
const listenMic = read("src/pages/app/components/speech/ListenUserMic.tsx");

expect(
  /if \(micStreamEnabledRef\.current && aecActiveRef\.current\) \{\s*\n\s*onMicFrameRef\.current\?\.\(frame\);/.test(
    voice
  ),
  "useVoiceInput",
  "frames reach the websocket ONLY while GTCRN is confirmed active (Option A)"
);
expect(
  /const isActive = status\?\.state === "active";\s*\n\s*if \(isActive !== aecActiveRef\.current\)/.test(
    voice
  ),
  "useVoiceInput",
  "AEC availability transitions are published on change"
);
expect(
  /const streamingOwnsUtterance =\s*\n\s*!batchFallbackEnabledRef\.current &&\s*\n\s*micStreamEnabledRef\.current &&\s*\n\s*aecActiveRef\.current;/.test(
    voice
  ) &&
    /if \(!streamingOwnsUtterance\) \{\s*\n\s*getQueue\(\)\.enqueue\("microphone", audio\);/.test(
      voice
    ),
  "useVoiceInput",
  "the batch mic queue owns every utterance streaming cannot cover (WS down OR GTCRN not yet active)"
);
expect(
  /onUtteranceEndRef\.current\?\.\(\);\s*\n\s*\/\/ Phase 4 R2/.test(voice),
  "useVoiceInput",
  "the VAD utterance boundary is the assembler's flush signal"
);
expect(
  voice.includes("getMicrophoneStream") &&
    (voice.match(/getMicrophoneStream\(/g) ?? []).length === 1,
  "useVoiceInput",
  "no second microphone capture was added"
);
expect(
  !/createMicAec\(/.test(systemAudio) && !/getUserMedia/.test(systemAudio),
  "useSystemAudio",
  "no AEC duplication in the streaming glue (frames are copies)"
);

// ---------------------------------------------------------------------------
// 4. Interim text: provisional only, echo-stripped, never dispatched.
// ---------------------------------------------------------------------------
expect(
  /if \(\(event\.payload\.channel \?\? "system"\) === "microphone"\) \{\s*\n\s*if \(!micStreamEventAllowed\(\)\) return;\s*\n\s*const interim = event\.payload\.text\.trim\(\);\s*\n\s*if \(interim\) handleMicInterim\(interim\);/.test(
    systemAudio
  ),
  "useSystemAudio",
  "mic interims must go ONLY to handleMicInterim (provisional display)"
);
expect(
  /const showMicProvisional = \(text: string\): void => \{[\s\S]*?stripEcho\(text, systemTexts\)[\s\S]*?setMicProvisional/.test(
    systemAudio
  ) &&
    /const handleMicInterim = \(text: string\): void => \{[\s\S]*?showMicProvisional\(/.test(
      systemAudio
    ),
  "useSystemAudio",
  "provisional text is echo-stripped before it can display"
);
const interimHandler =
  systemAudio.match(
    /handleMicInterim\(interim\);([\s\S]{0,400}?)return;/
  )?.[1] ?? "";
expect(
  !/submitUserUtterance|processWithAI|stopAndSend/.test(interimHandler),
  "useSystemAudio",
  "the interim path must never reach the model or the utterance pipeline"
);

// ---------------------------------------------------------------------------
// 5. Finals: assemble exactly once through the EXISTING pipeline.
// ---------------------------------------------------------------------------
expect(
  /micAssemblerRef\.current\.addFinal\(finalText\)/.test(systemAudio) &&
    /scheduleMicFlush\(\)/.test(systemAudio),
  "useSystemAudio",
  "mic finals accumulate and schedule the quiet-window flush"
);
expect(
  /const text = micAssemblerRef\.current\.take\(\);/.test(systemAudio),
  "useSystemAudio",
  "the flush takes the assembler exactly once"
);
expect(
  /void submitUtteranceRef\.current\?\.\(text\);/.test(systemAudio),
  "useSystemAudio",
  "flushed text routes through the EXISTING mic pipeline (strip, dedup, plan)"
);
expect(
  /if \(holdForRound\) \{[\s\S]*?pendingUserRef\.current = pendingUserRef\.current/.test(
    systemAudio
  ),
  "useSystemAudio",
  "a Stop flushes into the round composite instead of a second trip"
);

// Stale events: a mic event already queued when a session tears down must not
// update the NEXT session. Teardown stamps a short ignore window and every mic
// handler passes the allowed() gate. (includes() checks keep this assertion
// escape-proof.)
expect(
  systemAudio.includes("micIgnoreEventsUntilRef.current = Date.now() + 500;") &&
    systemAudio.includes("const micStreamEventAllowed = (): boolean =>") &&
    systemAudio.includes("micStreamingActiveRef.current && Date.now() >= micIgnoreEventsUntilRef.current"),
  "useSystemAudio",
  "teardown stamps a stale-event window; mic events must pass the allowed() gate"
);


// ---------------------------------------------------------------------------
// 6. Failure isolation: AEC bypass and WS failure are separate.
// ---------------------------------------------------------------------------
expect(
  /onAecActiveChange: \(active: boolean\) => \{[\s\S]*?teardownMicStream\(\);/.test(
    systemAudio
  ),
  "useSystemAudio",
  "GTCRN becoming inactive suspends mic streaming (batch resumes)"
);
expect(
  /if \(channel === "microphone"\) \{[\s\S]*?micStreamingActiveRef\.current = false;[\s\S]*?\n\s*return;/.test(
    systemAudio
  ),
  "useSystemAudio",
  "a mic websocket failure only resumes the batch mic path"
);
expect(
  /const wasActive = streamingActiveRef\.current;\s*\n\s*streamingActiveRef\.current = event\.payload\.active;/.test(
    systemAudio
  ),
  "useSystemAudio",
  "the system channel's status handling is untouched by mic events"
);
expect(
  /micStreamEnabled=\{micStream\.enabled\}/.test(
    read("src/pages/app/components/speech/index.tsx")
  ) &&
    /batchFallbackEnabled=\{micStream\.batchFallbackEnabled\}/.test(
      read("src/pages/app/components/speech/index.tsx")
    ) &&
    /onAecActiveChange=\{micStream\.onAecActiveChange\}/.test(
      read("src/pages/app/components/speech/index.tsx")
    ),
  "speech/index.tsx",
  "the room wires the enable gate, the fallback switch and the AEC signal"
);
expect(
  /userProvisional=\{micProvisional\}/.test(
    read("src/pages/app/components/speech/index.tsx")
  ) &&
    /hyperly-transcript-provisional/.test(
      read("src/pages/app/components/speech/TranscriptThread.tsx")
    ),
  "TranscriptThread",
  "provisional mic text renders distinctly and is never confirmed"
);

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------
if (failures.length > 0) {
  console.error(`mic-stream-check: ${failures.length} failure(s):`);
  for (const f of failures) {
    console.error(`  ✗ [${f.where}] ${f.problem}`);
  }
  process.exit(1);
}
console.log("mic-stream-check: live mic websocket invariants hold");
