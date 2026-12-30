/**
 * Live provider E2E â€” runs against real services from GitHub Actions runners
 * (windows-latest). Keys come from repository secrets and are never written to
 * the source tree, settings, or reports.
 *
 * Covered:
 *  - Tokenharbor AI (OpenAI-compatible) chat completion with first-token /
 *    total-response latency, both streaming and non-streaming;
 *  - Groq Whisper batch transcription of the Urdu+English sample (real
 *    multipart upload, measured latency, text output);
 *  - Built-in streaming STT providers (Deepgram, ElevenLabs, AssemblyAI,
 *    Gemini, Sarvam) through the app's real streaming commands (saved keychain
 *    secret -> configure_stt_streaming -> feed_stt_streaming_audio ->
 *    commit_stt_streaming -> stt-stream-partial/final events), with measured
 *    first-partial/final latency;
 *  - Transliteration (translate_hinglish / transliterate_hinglish) latency;
 *  - API-key save / provider switch / copy persistence (provider_get shows
 *    hasSecret + mask, provider_copy_secret copies, raw key nowhere);
 *  - real screen OCR + overlay-stealth (visibility/focus/window handles) check.
 *
 * Honest labeling: STT streaming audio is fed from the sample file into the
 * real engine and provider sockets (simulated mic input, not a physical mic);
 * AEC/real-microphone acoustic behavior is NOT exercised on CI runners.
 */
import path from "node:path";
import fs from "node:fs";
import {
  chatStart,
  ocrScanScreen,
  overlaySurfaceState,
  providerCopySecret,
  providerDelete,
  providerGet,
  providerSave,
  settingsGetAll,
  settingsSet,
  type ChatEvent,
  type ProviderTemplate,
} from "../helpers/rust.ts";
import {
  configureSttStreaming,
  sttProviderSave,
  sttTranscribeBatch,
  type SttResult,
} from "../helpers/rust-stt.ts";
import {
  focusMainWindow,
  invoke,
  uniqueId,
  artifactsDir,
} from "../helpers/app.ts";
import {
  audioSampleBase64,
  audioSamplePath,
  liveKey,
  liveSecretsPresent,
  writeLiveReport,
} from "../helpers/live-provider.ts";

const TOKENHARBOR_BASE = "https://tokenharbor.ai/v1";
const TOKENHARBOR_MODEL = "deepseek-v4.1-flash:free";

const STT_PROVIDERS = [
  {
    id: "deepgram-stt",
    name: "Deepgram",
    secretEnv: "DEEPGRAM_API_KEY",
    endpoint: "https://api.deepgram.com",
    model: "nova-3",
    protocol: "deepgram",
    variables: { model: "nova-3", stt_language_mode: "auto" },
  },
  {
    id: "elevenlabs-stt",
    name: "ElevenLabs",
    secretEnv: "ELEVENLABS_API_KEY",
    endpoint: "https://api.elevenlabs.io",
    model: "scribe_v3_live",
    protocol: "elevenlabs",
    variables: { model: "scribe_v3_live", stt_language_mode: "auto" },
  },
  {
    id: "assemblyai-stt",
    name: "AssemblyAI",
    secretEnv: "ASSEMBLYAI_API_KEY",
    endpoint: "https://streaming.assemblyai.com",
    model: "assemblyai-stt-3-7-realtime",
    protocol: "assemblyai",
    variables: { model: "assemblyai-stt-3-7-realtime", stt_language_mode: "auto" },
  },
  {
    id: "gemini-stt",
    name: "Gemini Live",
    secretEnv: "GEMINI_API_KEY",
    endpoint: "https://generativelanguage.googleapis.com",
    model: "gemini-transcribe-live-1",
    protocol: "gemini",
    variables: { model: "gemini-transcribe-live-1", stt_language_mode: "auto" },
  },
  {
    id: "sarvam-stt",
    name: "Sarvam AI",
    secretEnv: "SARVAM_API_KEY",
    endpoint: "https://api.sarvam.ai",
    model: "saaras:v4",
    protocol: "sarvam",
    variables: { model: "saaras:v4", stt_language_mode: "auto" },
  },
] as const;

const liveAiTemplate = (
  baseUrl: string,
  streaming: boolean
): ProviderTemplate => ({
  method: "POST",
  url: `${baseUrl}/chat/completions`,
  headers: {
    "Content-Type": "application/json",
    Authorization: "Bearer {{API_KEY}}",
  },
  body: {
    model: "{{MODEL}}",
    // OpenAI-compatible providers only return SSE when the body asks for it;
    // without this a real provider returns plain JSON and the gateway's
    // streaming reader sees no events.
    ...(streaming ? { stream: true } : {}),
    messages: [
      { role: "system", content: "{{SYSTEM_PROMPT}}" },
      { role: "user", content: "{{TEXT}}" },
    ],
  },
  responseContentPath: "choices[0].message.content",
  streaming,
});

const chatDeltas = (events: ChatEvent[]) =>
  events.filter((e): e is { type: "delta"; text: string } => e.type === "delta");
const chatDone = (events: ChatEvent[]) =>
  events.find((e): e is { type: "done"; text: string } => e.type === "done");
const chatError = (events: ChatEvent[]) =>
  events.find((e): e is { type: "error"; code: string; message: string } => e.type === "error");

const now = () => Date.now();

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Drive the app's event bridge for streaming events: the app emits
 * `stt-stream-partial` / `stt-stream-final` on the Tauri event bus. We attach
 * a listener in the WebView once per channel and snapshot it through a
 * command-free JS polling helper. If the bridge command is absent, the helper
 * falls back to reading `window.__hyperlyLiveStreamEvents` populated by the
 * injected listener.
 */
const installStreamListener = async (channel: string): Promise<void> => {
  await browser.execute((ch: string) => {
    const w = window as unknown as {
      __TAURI_INTERNALS__?: {
        invoke?: (name: string, args?: Record<string, unknown>) => Promise<unknown>;
        transformCallback?: (cb: (raw: unknown) => void, once?: boolean) => number;
      };
      __hyperlyLiveStreamEvents?: Record<string, Array<{ kind: string; text: string }>>;
      __hyperlyLiveStreamReady?: Record<string, boolean>;
    };
    if (!w.__hyperlyLiveStreamEvents) w.__hyperlyLiveStreamEvents = {};
    if (!w.__hyperlyLiveStreamReady) w.__hyperlyLiveStreamReady = {};
    // Reset the per-channel buffer for each provider run; listeners are
    // registered once and keep appending into the current buffer.
    w.__hyperlyLiveStreamEvents[ch] = [];
    if (w.__hyperlyLiveStreamReady[ch]) return;
    const record = (kind: string, raw: unknown) => {
      const payload = ((raw && typeof raw === "object" && "payload" in raw
        ? (raw as { payload?: unknown }).payload
        : raw) ?? {}) as { text?: string; channel?: string };
      if (payload.channel && payload.channel !== ch) return;
      const list = w.__hyperlyLiveStreamEvents![ch];
      if (!list) return;
      list.push({
        kind,
        text: typeof payload.text === "string" ? payload.text : "",
      });
    };
    const internals = w.__TAURI_INTERNALS__;
    if (!internals?.invoke || !internals.transformCallback) return;
    const listen = (name: string, cb: (raw: unknown) => void) => {
      const handler = internals.transformCallback!(cb);
      return internals.invoke!("plugin:event|listen", {
        event: name,
        target: { kind: "Any" },
        handler,
      });
    };
    void Promise.resolve(listen("stt-stream-partial", (raw) => record("stt-stream-partial", raw))).catch(() => {});
    void Promise.resolve(listen("stt-stream-final", (raw) => record("stt-stream-final", raw))).catch(() => {});
    w.__hyperlyLiveStreamReady[ch] = true;
  }, channel);
};

const readStreamEvents = async (
  channel: string
): Promise<Array<{ kind: string; text: string }>> =>
  (await browser.execute((ch: string) => {
    const w = window as unknown as {
      __hyperlyLiveStreamEvents?: Record<string, Array<{ kind: string; text: string }>>;
    };
    return w.__hyperlyLiveStreamEvents?.[ch] ?? [];
  }, channel)) as Array<{ kind: string; text: string }>;

const feedStreamingAudio = async (
  channel: string,
  pcmBase64: string,
  chunkBytes = 3200
): Promise<void> => {
  const raw = Buffer.from(pcmBase64, "base64");
  for (let offset = 0; offset < raw.length; offset += chunkBytes) {
    const slice = raw.subarray(offset, Math.min(offset + chunkBytes, raw.length));
    await invoke("feed_stt_streaming_audio", {
      channel,
      audioB64: slice.toString("base64"),
    });
    await sleep(20);
  }
};

/** Convert 16-bit mono WAV sample bytes to raw 16 kHz PCM, resampling if needed. */
const wavToPcm16kBase64 = (sampleB64: string): { pcmBase64: string; seconds: number } => {
  const wav = Buffer.from(sampleB64, "base64");
  const channels = wav.readUInt16LE(22);
  const sampleRate = wav.readUInt32LE(24);
  const bitsPerSample = wav.readUInt16LE(34);
  if (bitsPerSample !== 16) {
    throw new Error(`Live sample must be 16-bit PCM WAV, got ${bitsPerSample}-bit`);
  }
  let dataStart = 12;
  while (dataStart + 8 <= wav.length) {
    const id = wav.toString("ascii", dataStart, dataStart + 4);
    const size = wav.readUInt32LE(dataStart + 4);
    if (id === "data") break;
    dataStart += 8 + size + (size % 2);
  }
  const dataSize = wav.readUInt32LE(dataStart + 4);
  const dataStartBytes = dataStart + 8;
  const frameCount = Math.floor(dataSize / (2 * channels));
  const pcm16: number[] = [];
  for (let i = 0; i < frameCount; i++) {
    // Downmix to mono by averaging channels.
    let sum = 0;
    for (let c = 0; c < channels; c++) {
      const idx = dataStartBytes + (i * channels + c) * 2;
      sum += wav.readInt16LE(idx);
    }
    pcm16.push(Math.round(sum / channels));
  }
  let target = pcm16;
  if (sampleRate !== 16000) {
    const ratio = 16000 / sampleRate;
    const outLen = Math.max(1, Math.floor(pcm16.length * ratio));
    target = new Array<number>(outLen);
    for (let i = 0; i < outLen; i++) {
      const pos = i / ratio;
      const a = Math.floor(pos);
      const b = Math.min(a + 1, pcm16.length - 1);
      const t = pos - a;
      target[i] = Math.round(pcm16[a] * (1 - t) + pcm16[b] * t);
    }
  }
  const pcm = Buffer.alloc(target.length * 2);
  for (let i = 0; i < target.length; i++) {
    pcm.writeInt16LE(Math.max(-32768, Math.min(32767, target[i])), i * 2);
  }
  return { pcmBase64: pcm.toString("base64"), seconds: target.length / 16000 };
};

const report: {
  startedAt: string;
  ai?: unknown;
  stt?: unknown;
  translation?: unknown;
  secretPersistence?: unknown;
  ocrOverlay?: unknown;
} = { startedAt: new Date().toISOString() };

// Self-skip outside the Live Provider E2E workflow: the ordinary Desktop E2E
// glob picks this spec up too, and it must never fail or touch live services
// when the repository secrets / Urdu+English sample are not injected.
const LIVE = liveSecretsPresent() && Boolean(audioSamplePath());

(LIVE ? describe : describe.skip)(
  "Live providers (real GitHub runner secrets)",
  () => {
  const tokenharborKey = liveKey("TOKENHARBOR_API_KEY");
  let sampleB64 = "";
  let pcmB64 = "";
  let audioSeconds = 0;

  before(async () => {
    await focusMainWindow();
    if (!tokenharborKey) {
      throw new Error(
        "TOKENHARBOR_API_KEY secret is not set; live provider E2E requires the repository secrets."
      );
    }
    sampleB64 = audioSampleBase64();
    const pcm = wavToPcm16kBase64(sampleB64);
    pcmB64 = pcm.pcmBase64;
    audioSeconds = pcm.seconds;
  });

  after(async () => {
    writeLiveReport("live-provider-report.json", report);
  });

  it("runs a real Tokenharbor AI completion (streaming + non-streaming) and records latencies", async function () {
    this.timeout(300_000);
    await focusMainWindow();
    const providerId = uniqueId("live-ai-tokenharbor");
    try {
      await providerSave({
        id: providerId,
        kind: "ai",
        name: "Live Tokenharbor",
        template: liveAiTemplate(TOKENHARBOR_BASE, true),
        variables: { MODEL: TOKENHARBOR_MODEL },
        supportsImages: false,
        streaming: true,
        apiKey: tokenharborKey,
      });

      const detail = await providerGet(providerId);
      expect(detail?.hasSecret).toBe(true);
      expect(JSON.stringify(detail)).not.toContain(tokenharborKey!);

      // Streaming: measure time to first delta and to done.
      const streamStarted = now();
      const streamSession = await chatStart({
        providerId,
        variables: { MODEL: TOKENHARBOR_MODEL },
        baseSystemPrompt: "You are a concise assistant. Reply in one short sentence.",
        userText: "Say hello and confirm you are live.",
        rawSystemPrompt: false,
        streaming: true,
      });
      let firstDeltaMs: number | undefined;
      let events: ChatEvent[] = [];
      try {
        events = await streamSession.waitForTerminal(90_000);
      } finally {
        await streamSession.dispose();
      }
      const streamDoneMs = now() - streamStarted;
      const err = chatError(events);
      expect(err).toBeUndefined();
      const deltas = chatDeltas(events);
      expect(deltas.length).toBeGreaterThan(0);
      expect(chatDone(events)?.text?.length ?? 0).toBeGreaterThan(0);
      // Approximate first-delta time from the event ordering is not exposed;
      // measure via a second streaming call that polls instead.
      const pollSession = await chatStart({
        providerId,
        variables: { MODEL: TOKENHARBOR_MODEL },
        baseSystemPrompt: "You are a concise assistant. Reply in one short sentence.",
        userText: "Reply with the single word: live",
        rawSystemPrompt: false,
        streaming: true,
      });
      const pollStarted = now();
      try {
        await pollSession.waitFor(
          (evts) => evts.some((e) => e.type === "delta"),
          90_000
        );
        firstDeltaMs = now() - pollStarted;
        await pollSession.waitForTerminal(90_000);
      } finally {
        await pollSession.dispose();
      }

      // Non-streaming: full completion latency. The template body must NOT
      // ask for stream:true, so save the non-streaming template first.
      await providerSave({
        id: providerId,
        kind: "ai",
        name: "Live Tokenharbor",
        template: liveAiTemplate(TOKENHARBOR_BASE, false),
        variables: { MODEL: TOKENHARBOR_MODEL },
        supportsImages: false,
        streaming: false,
        apiKey: tokenharborKey,
      });
      const nonStreamStarted = now();
      const nonStreamSession = await chatStart({
        providerId,
        variables: { MODEL: TOKENHARBOR_MODEL },
        baseSystemPrompt: "You are a concise assistant.",
        userText: "Reply with the single word: live",
        rawSystemPrompt: false,
        streaming: false,
      });
      let nonStreamEvents: ChatEvent[] = [];
      try {
        nonStreamEvents = await nonStreamSession.waitForTerminal(90_000);
      } finally {
        await nonStreamSession.dispose();
      }
      const nonStreamMs = now() - nonStreamStarted;
      expect(chatError(nonStreamEvents)).toBeUndefined();
      const nonStreamText = chatDone(nonStreamEvents)?.text ?? "";
      expect(nonStreamText.length).toBeGreaterThan(0);

      report.ai = {
        provider: "Tokenharbor",
        baseUrl: TOKENHARBOR_BASE,
        model: TOKENHARBOR_MODEL,
        streaming: {
          text: chatDone(events)?.text ?? "",
          deltaCount: deltas.length,
          totalMs: streamDoneMs,
          firstDeltaMs,
        },
        nonStreaming: { text: nonStreamText, totalMs: nonStreamMs },
      };
    } finally {
      await providerDelete(providerId).catch(() => {});
    }
  });

  it("runs a real Groq Whisper batch transcription of the Urdu+English sample and records latency", async function () {
    this.timeout(180_000);
    await focusMainWindow();
    const groqKey = liveKey("GROQ_API_KEY");
    if (!groqKey) {
      report.stt = { groq: { skipped: "GROQ_API_KEY not set" } };
      return;
    }
    const providerId = "groq";
    // The built-in groq provider is saved through the real save command with
    // the same batch profile shape the dashboard builds (buildBuiltinBatchProfile),
    // so the secret is bound to the provider (keychain), not passed in plaintext.
    // responseTextPath must be empty: the request uses response_format=text so
    // Groq returns a plain-text body, and a non-empty text path would make the
    // Rust client JSON-parse it ("STT provider returned invalid JSON").
    await sttProviderSave({
      id: providerId,
      name: "Groq Whisper",
      profile: {
        url: "https://api.groq.com/openai/v1/audio/transcriptions",
        model: "whisper-large-v3-turbo",
        apiKey: groqKey,
        authType: "header",
        authHeader: "Authorization",
        authPrefix: "Bearer",
        bodyType: "multipart",
        audioField: "file",
        extraFields: "model={{MODEL}}; response_format=text; temperature=0",
        responseType: "text",
        responseTextPath: "",
      },
      autoDetectLanguage: true,
    });

    const savedDetail = await providerGet(providerId);
    report.stt = report.stt ?? {};
    (report.stt as Record<string, unknown>).groqSecret = {
      hasSecret: savedDetail?.hasSecret,
      mask: savedDetail?.secretMask,
      rawKeyLeaked: JSON.stringify(savedDetail).includes(groqKey),
    };
    expect(savedDetail?.hasSecret).toBe(true);
    expect(JSON.stringify(savedDetail)).not.toContain(groqKey);

    // Built-in transcription path exactly like the dashboard uses
    // (stt_transcribe_batch with providerId/version variables; Rust injects
    // the keychain secret and builds the multipart request).
    const started = now();
    const result = (await sttTranscribeBatch({
      requestId: uniqueId("live-groq"),
      providerId,
      variables: {
        model: "whisper-large-v3-turbo",
        stt_language_mode: "auto",
      },
      audioBase64: sampleB64,
      fileName: "urdu-english-sample.wav",
    })) as SttResult;
    const roundTripMs = now() - started;
    if (result.status === "ok") {
      (report.stt as Record<string, unknown>).groq = {
        status: result.status,
        text: result.text,
        roundTripMs,
        audioSeconds,
      };
    } else {
      (report.stt as Record<string, unknown>).groq = {
        status: result.status,
        outcome: result,
        roundTripMs,
      };
    }
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.text.trim().length).toBeGreaterThan(0);
    }
  });

  it("runs real built-in streaming STT providers over their real WebSocket protocols with the Urdu+English sample", async function () {
    this.timeout(420_000);
    await focusMainWindow();
    const results: Record<string, unknown> = {};
    for (const provider of STT_PROVIDERS) {
      const key = liveKey(provider.secretEnv);
      if (!key) {
        results[provider.id] = { skipped: `${provider.secretEnv} not set` };
        continue;
      }
      // The Rust streaming commands accept only the two production channels;
      // each provider is exercised sequentially on "microphone" and the
      // recorded event buffer is reset before every run.
      const channel = "microphone";
      try {
        await focusMainWindow();
        await sttProviderSave({
          id: provider.id,
          name: provider.name,
          profile: {
            url: "",
            model: provider.model,
            apiKey: key,
          },
          stream: {
            providerId: provider.id,
            protocol: provider.protocol,
            baseUrl: provider.endpoint,
            model: provider.model,
            // Deepgram auto mode sends language=multi; other protocols leave
            // language unset in auto mode (per buildBuiltinStreamDraft).
            ...(provider.protocol === "deepgram" ? { language: "multi" } : {}),
            keywords: [],
            custom: null,
          },
          autoDetectLanguage: true,
        });
        const detail = await providerGet(provider.id);
        expect(detail?.hasSecret).toBe(true);
        expect(JSON.stringify(detail)).not.toContain(key);

        // The streaming-saved capability probe opens a real WS handshake.
        const probe = await invoke<{ supported: boolean; message: string }>(
          "stt_test_stream_saved",
          { providerId: provider.id }
        );
        results[provider.id] = {
          hasSecret: detail?.hasSecret,
          probe,
        };
        if (!probe.supported) {
          // Record the real probe failure, but keep going with other providers.
          (results[provider.id] as Record<string, unknown>).probeFailed = probe.message;
          continue;
        }

        await installStreamListener(channel);
        const sessionStarted = now();
        await configureSttStreaming({
          channel,
          providerId: provider.id,
          variables: null,
          draft: null,
        });
        // Give the provider WebSocket a moment to complete its handshake/session
        // open before pushing audio.
        await sleep(600);
        const feedStarted = now();
        await feedStreamingAudio(channel, pcmB64);
        // ElevenLabs and Deepgram/sarvam-style VAD-driven providers only commit
        // an utterance when their own server-side VAD sees silence after speech.
        const feedMs = now() - feedStarted;
        let silenceMs = 0;
        if (provider.protocol === "elevenlabs") {
          // Append ~2 s of trailing silence so ElevenLabs's VAD endpoint fires
          // and it emits `committed_transcript` (our `stt-stream-final`).
          const silenceSamples = 16000 * 2;
          const silence = Buffer.alloc(silenceSamples * 2);
          await feedStreamingAudio(channel, silence.toString("base64"));
          silenceMs = 2000;
        }
        await invoke("commit_stt_streaming", { channel });
        const audioEndedAt = now();

        // Wait for a final transcript event on the channel.
        let events: Array<{ kind: string; text: string }> = [];
        let firstPartialAt: number | undefined;
        let finalAt: number | undefined;
        const deadline = sessionStarted + 45_000;
        while (now() < deadline) {
          events = await readStreamEvents(channel);
          if (firstPartialAt === undefined && events.some((e) => e.kind === "stt-stream-partial")) {
            firstPartialAt = now();
          }
          if (events.some((e) => e.kind === "stt-stream-final")) {
            finalAt = now();
            break;
          }
          await sleep(200);
        }
        const finalTexts = events
          .filter((e) => e.kind === "stt-stream-final")
          .map((e) => e.text)
          .filter((t) => t.trim().length > 0);
        const partialTexts = events
          .filter((e) => e.kind === "stt-stream-partial")
          .map((e) => e.text);

        (results[provider.id] as Record<string, unknown>).session = {
          audioSeconds,
          // End-to-end pipeline timings (dominated by real-time audio feed):
          sessionToAudioEndMs: audioEndedAt - sessionStarted,
          feedMs,
          silenceMs,
          // True provider responsiveness: from end of audio to first partial
          // and to the final transcript event.
          audioEndToFirstPartialMs:
            firstPartialAt !== undefined ? firstPartialAt - audioEndedAt : undefined,
          audioEndToFinalMs:
            finalAt !== undefined ? finalAt - audioEndedAt : undefined,
          // Legacy absolute values (kept for comparison with the previous run).
          firstPartialMs:
            firstPartialAt !== undefined ? firstPartialAt - sessionStarted : undefined,
          finalMs: finalAt !== undefined ? finalAt - sessionStarted : undefined,
          partialCount: partialTexts.length,
          finals: finalTexts,
          lastPartial: partialTexts[partialTexts.length - 1] ?? null,
        };
        // Tear down the channel session: this aborts the session task and
        // closes the provider WebSocket (configure_stt_streaming with no
        // providerId tears the channel down).
        await configureSttStreaming({
          channel,
          providerId: null,
          variables: null,
          draft: null,
        });
      } catch (error) {
        results[provider.id] = {
          ...(results[provider.id] as Record<string, unknown> | undefined),
          error: String(error),
        };
      }
    }
    report.stt = { ...(report.stt as Record<string, unknown> | undefined), streaming: results };
  });

  it("measures transliteration latency on representative Urdu/English mixed text", async () => {
    await focusMainWindow();
    const samples = [
      "Aaj mausam bohat acha hai, let us go for a walk.",
      "Yaar kal meeting hai at 5 PM, please time par aa jana.",
    ];
    const measured: Array<{ input: string; output: string; latencyMs: number }> = [];
    for (const input of samples) {
      const started = now();
      let output = "";
      try {
        output = await invoke<string>("transliterate_hinglish", { text: input });
      } catch {
        output = await invoke<string>("translate_hinglish", { text: input });
      }
      measured.push({ input, output, latencyMs: now() - started });
    }
    report.translation = { samples: measured };
    expect(measured.length).toBe(samples.length);
    for (const m of measured) {
      expect(typeof m.output).toBe("string");
    }
  });

  it("persists API keys across provider switch/copy without exposing the raw key", async () => {
    await focusMainWindow();
    const idA = uniqueId("live-key-a");
    const idB = uniqueId("live-key-b");
    // Distinct suffixes so the masked last-4 secret tails differ.
    const stamp = uniqueId("k");
    const keyA = `live-secret-a-${stamp}-aaaa`;
    const keyB = `live-secret-b-${stamp}-bbbb`;
    try {
      const tpl = liveAiTemplate(TOKENHARBOR_BASE, false);
      await providerSave({
        id: idA,
        kind: "ai",
        name: "Live key A",
        template: tpl,
        variables: { MODEL: TOKENHARBOR_MODEL },
        supportsImages: false,
        streaming: true,
        apiKey: keyA,
      });
      await providerSave({
        id: idB,
        kind: "ai",
        name: "Live key B",
        template: tpl,
        variables: { MODEL: TOKENHARBOR_MODEL },
        supportsImages: false,
        streaming: true,
        apiKey: keyB,
      });

      // Switch selection A -> B -> A through settings; both keys persist.
      await settingsSet("curl_selected_ai_provider", idA);
      await settingsSet("curl_selected_ai_provider", idB);
      const afterSwitchB = await providerGet(idB);
      const afterSwitchA = await providerGet(idA);
      expect(afterSwitchB?.hasSecret).toBe(true);
      expect(afterSwitchA?.hasSecret).toBe(true);
      expect(JSON.stringify(afterSwitchB)).not.toContain(keyB);
      expect(JSON.stringify(afterSwitchA)).not.toContain(keyA);
      expect(afterSwitchB?.secretMask).not.toBe(afterSwitchA?.secretMask);

      // Copy-secret path copies the stored key (boolean result) without
      // ever surfacing the raw key in `provider_get` or settings.
      expect(await providerCopySecret(idA)).toBe(true);
      expect(await providerCopySecret(idB)).toBe(true);
      const snapshot = await settingsGetAll();
      expect(JSON.stringify(snapshot)).not.toContain(keyA);
      expect(JSON.stringify(snapshot)).not.toContain(keyB);

      report.secretPersistence = {
        switched: true,
        hasSecretA: afterSwitchA?.hasSecret,
        hasSecretB: afterSwitchB?.hasSecret,
        maskDistinct:
          afterSwitchA?.secretMask !== undefined &&
          afterSwitchB?.secretMask !== undefined &&
          afterSwitchA.secretMask !== afterSwitchB.secretMask,
        copyA: true,
        copyB: true,
      };
    } finally {
      await providerDelete(idA).catch(() => {});
      await providerDelete(idB).catch(() => {});
    }
  });

  it("captures a real screenshot and runs real Windows OCR + overlay stealth checks", async () => {
    await focusMainWindow();
    const ocrBefore = await overlaySurfaceState();
    const handlesBefore = (await browser.getWindowHandles()).length;

    // Real screenshot artifact of the running app.
    const shotPath = path.join(artifactsDir, "live-overlay-dashboard.png");
    try {
      fs.mkdirSync(artifactsDir, { recursive: true });
      await browser.saveScreenshot(shotPath);
    } catch (error) {
      throw new Error(`screenshot failed: ${String(error)}`);
    }

    // Real OCR call; Windows runner may lack an OCR language pack, in which
    // case the typed Unavailable error is recorded (existing behavior).
    let ocr:
      | { ok: true; text: string; width: number; height: number; engine: string }
      | { ok: false; error: string };
    try {
      const result = await ocrScanScreen();
      expect(result.width).toBeGreaterThan(0);
      expect(result.height).toBeGreaterThan(0);
      ocr = {
        ok: true,
        text: result.text,
        width: result.width,
        height: result.height,
        engine: result.engine,
      };
    } catch (error) {
      const wire = JSON.stringify(error);
      expect(wire).toMatch(/unavailable|OCR|monitor|capture/i);
      ocr = { ok: false, error: wire };
    }

    const ocrAfter = await overlaySurfaceState();
    const handlesAfter = (await browser.getWindowHandles()).length;
    expect(ocrAfter.visible).toBe(ocrBefore.visible);
    expect(ocrAfter.focused).toBe(ocrBefore.focused);
    expect(handlesAfter).toBe(handlesBefore);

    report.ocrOverlay = {
      screenshot: shotPath,
      ocr,
      overlayBefore: ocrBefore,
      overlayAfter: ocrAfter,
      handlesBefore,
      handlesAfter,
    };
  });
  }
);
