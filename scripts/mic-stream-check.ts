// Live microphone WebSocket guard.
//
// WHY THIS EXISTS
// ---------------
// feat/live-mic-websocket adds a SECOND streaming session fed with post-AEC
// audio. The invariants that keep it honest are invisible at build time:
// channels must be independent, the feed must be gated on GTCRN being
// CONFIRMED ACTIVE (Option A — Ask, which has no loopback reference feed,
// opts out explicitly), interims must stay display-only, finals must
// assemble exactly once, and there is NO batch fallback for a streaming
// provider: a failed stream is reported, never uploaded to a batch endpoint.
//
// THIS SCRIPT ENFORCES
//   1. PCM encoding + bounded pump fixtures (100 ms chunks, bounded backlog,
//      little-endian i16);
//   2. the utterance assembler flushes EXACTLY ONCE;
//   3. Rust glue: channel-keyed sessions, channel-tagged events, per-channel
//      teardown, and the feed command;
//   4. the frontend gate: frames flow ONLY while AEC is active (unless the
//      caller explicitly opts out, as Ask does), from the existing post-AEC
//      frame callback (no second capture, no second AEC);
//   5. mic interims never dispatch — provisional display only, echo-stripped;
//   6. finals route through the EXISTING mic pipeline exactly once;
//   7. streaming-owned microphones never fall back to the batch queue, and a
//      failed stream is reported instead of uploaded.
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
  /if \(\s*micStreamEnabledRef\.current &&\s*\n\s*\(!micStreamRequiresAecRef\.current \|\| aecActiveRef\.current\)\s*\n\s*\) \{\s*\n\s*onMicFrameRef\.current\?\.\(frame\);/.test(
    voice
  ),
  "useVoiceInput",
  "frames reach the websocket ONLY while GTCRN is confirmed active, unless the caller opts out (Ask: requiresAec = false)"
);
expect(
  /const isActive = status\?\.state === "active";\s*\n\s*if \(isActive !== aecActiveRef\.current\)/.test(
    voice
  ),
  "useVoiceInput",
  "AEC availability transitions are published on change"
);
expect(
  /if \(micStreamEnabledRef\.current\) return;\s*\n\s*getQueue\(\)\.enqueue\("microphone", audio\);/.test(
    voice
  ) && !/batchFallbackEnabled/.test(voice),
  "useVoiceInput",
  "a streaming-owned mic never hands its utterance to the batch queue (no batch fallback)"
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
  /if \(\(event\.payload\.channel \?\? "system"\) === "microphone"\) \{\s*\n\s*if \(!micStreamEventAllowed\(\)\) return;\s*\n\s*handleMicInterim\(text\);/.test(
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
  ) &&
    !/batch fallback/.test(
      systemAudio.match(/onAecActiveChange: \(active: boolean\) => \{[\s\S]*?\n {6}\},/) ?.[0] ?? ""
    ),
  "useSystemAudio",
  "GTCRN becoming inactive suspends mic streaming — no batch fallback"
);
expect(
  /if \(channel === "microphone"\) \{[\s\S]*?micStreamingActiveRef\.current = false;[\s\S]*?\n\s*return;/.test(
    systemAudio
  ) &&
    /Microphone streaming transcription failed:/.test(systemAudio),
  "useSystemAudio",
  "a mic websocket failure is reported as an error, never re-uploaded to batch"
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
    !/batchFallbackEnabled/.test(
      read("src/pages/app/components/speech/index.tsx")
    ) &&
    !/batchFallbackEnabled/.test(listenMic) &&
    /onAecActiveChange=\{micStream\.onAecActiveChange\}/.test(
      read("src/pages/app/components/speech/index.tsx")
    ),
  "speech/index.tsx",
  "the room wires the enable gate and the AEC signal, with no batch-fallback switch"
);
expect(
  /if \(streamingProviderRef\.current\) return;/.test(systemAudio) &&
    (systemAudio.match(/if \(streamingProviderRef\.current\) return;/g) ?? []).length >= 2,
  "useSystemAudio",
  "a streaming-only provider's failed/inactive session never falls back to the batch system handlers"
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
// 7. Ask mode streams through the SAME infrastructure (no batch branch).
// ---------------------------------------------------------------------------
const ask = read("src/pages/app/components/completion/AutoSpeechVad.tsx");
const askStream = read("src/hooks/useMicSttStream.ts");

expect(
  /import \{ useMicSttStream \} from "@\/hooks\/useMicSttStream"/.test(ask) &&
  /useMicSttStream\(\{[\s\S]*?providerId: provider\?\.id \?\? null,[\s\S]*?enabled: streamingProvider && \(enableVAD \|\| releasePending\)/.test(
    ask
  ) &&
    !/useMicSttStream\(\{[\s\S]*?config:/.test(ask),
  "AutoSpeechVad",
  "Ask opens the shared Tauri streaming session (useMicSttStream) on provider id only"
);
expect(
  /micStreamEnabled: streamingProvider,[\s\S]{0,220}?micStreamRequiresAec: false,/.test(
    ask
  ),
  "AutoSpeechVad",
  "Ask streams raw 16 kHz frames (no loopback reference feed) and never batch-uploads"
);
expect(
  /if \(!streamingProvider \|\| streamReady\) return;/.test(ask) &&
    /isSttStreamingReady\(provider, selectedSttProvider\?\.variables\)/.test(
      ask
    ) &&
    /uses streaming /.test(ask) &&
    /transcription only, but its streaming configuration is incomplete\./.test(ask) &&
    /Batch /.test(ask) &&
    /transcription is disabled for this provider\./.test(ask),
  "AutoSpeechVad",
  "an incomplete streaming config surfaces a real error instead of a silent batch branch"
);
expect(
  /const releasePendingRef = useRef\(false\)/.test(ask) &&
    /streamRef\.current\.commit\(\)/.test(ask) &&
    /ASK_FINAL_GRACE_MS/.test(ask) &&
    /if \(bufferRef\.current\.length === 0 && interimRef\.current\.trim\(\)\)/.test(
      ask
    ) &&
    /const submitBuffered = \(\) => \{[\s\S]*?if \(submittedRef\.current\) return;[\s\S]*?submittedRef\.current = true;/.test(
      ask
    ),
  "AutoSpeechVad",
  "Ask commits on release, keeps the session open for the final, and submits exactly once"
);
expect(
  /configureSttStreaming\(\{[\s\S]*?providerId,[\s\S]*?channel: "microphone"/.test(
    askStream
  ) &&
    !/config:\s*\{[\s\S]{0,400}?api_key/.test(askStream) &&
    /invoke\("feed_stt_streaming_audio", \{[\s\S]*?channel: "microphone"/.test(
      askStream
    ) &&
    /invoke\("commit_stt_streaming", \{ channel: "microphone" \}\)/.test(
      askStream
    ) &&
    /new MicPcmPump/.test(askStream),
  "useMicSttStream",
  "Ask uses the same channel-keyed Rust session (provider id only), PCM pump, feed and commit commands as Listen"
);
expect(
  /if \(\(event\.payload\.channel \?\? "system"\) !== "microphone"\) return;/.test(
    askStream
  ) &&
    /if \(event\.payload\.reason\) \{[\s\S]*?onError\?\.\([\s\S]*?Streaming transcription failed:/.test(
      askStream
    ),
  "useMicSttStream",
  "Ask filters to its own channel and reports stream failures (no upload)"
);

// ---------------------------------------------------------------------------
// 8. Commit safety: duplicate commits cannot duplicate (or empty-commit).
// ---------------------------------------------------------------------------
expect(
  /if !audio_ready \{\s*\n\s*\/\/ Gemini: audio is still buffered behind setupComplete;[\s\S]*?pending_commit = true;/.test(
    read("src-tauri/streaming-stt/src/lib.rs")
  ) &&
    /if !audio_since_commit \{\s*\n\s*\/\/ Duplicate commit with no new audio:[\s\S]*?continue;/.test(
      read("src-tauri/streaming-stt/src/lib.rs")
    ) &&
    /audio_since_commit = false;/.test(read("src-tauri/streaming-stt/src/lib.rs")),
  "streaming-stt",
  "commit signals are coalesced: none before Gemini setupComplete, none without new audio"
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
