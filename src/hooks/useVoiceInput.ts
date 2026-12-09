import { useCallback, useEffect, useRef, useState } from "react";
import { MicVAD } from "@ricky0123/vad-web";
import { fetchSTT } from "@/lib";
import { SpeechBlockQueue } from "@/lib/speech-block-queue";
import { getTranscriptStore } from "@/lib/database/transcript-adapter";
import { floatArrayToWav } from "@/lib/utils";
import { readStoredVadConfig } from "@/lib/vad-config";
import { getMicrophoneStream, setAecStatus } from "@/lib/microphone";
import { micRedemptionMs } from "@/lib/turn-boundary";
import { audioContextPool } from "@/lib/audio-context";
import { speechThresholds } from "@/lib/vad-sensitivity";
import { createMicAec, readAecEnabled, type AecStatus, type MicAecSession } from "@/lib/aec";
import { releaseMicAecSession } from "@/lib/aec/release";
import { getActiveAecReferenceFeed } from "@/lib/aec/reference";
import { useApp } from "@/contexts";

/**
 * The one microphone implementation, shared by the Ask room and Listen.
 *
 * This drives `MicVAD` from `@ricky0123/vad-web` directly, instead of through
 * that package's `useMicVAD` React wrapper. The wrapper's teardown is unsafe in
 * a way that permanently disables the microphone in both rooms:
 *
 *   1. Its setup effect sets `canceled = true` in the cleanup, then resolves its
 *      async setup and runs `if (canceled) { await myvad.destroy(); return; }`.
 *      React StrictMode double-invokes effects in development, so this runs on
 *      every mount: an instance is created, torn down, and never started.
 *   2. `MicVAD.destroy()` calls `getAudioInstances()` unconditionally as its
 *      first statement, and that accessor throws "MicVAD has null stream, audio
 *      context, or processor adapter" while `_stream`/`_audioContext`/`_vadNode`
 *      are null. They are only assigned inside `start()`, so destroying an
 *      unstarted instance always throws.
 *   3. The wrapper catches that throw inside the same effect and stores it as
 *      its own `errored` state, which then blocks its `start()` forever.
 *
 * The symptom was a mic that switched on, captured nothing, and produced no
 * `user` transcript, with no permission prompt ever shown — `getUserMedia` was
 * never reached, because the failure is in teardown rather than acquisition.
 *
 * Note step 2 also fires whenever the wrapper's effect deps change, so this is
 * not only a development/StrictMode problem.
 *
 * Owning the lifecycle here removes the whole class of bug: an instance that was
 * never started is never destroyed, and no failure latches the hook off.
 *
 * Callbacks are held in refs, so callers may pass fresh inline closures every
 * render without rebuilding the VAD.
 *
 * Device switching: the instance is rebuilt per microphone id, so consumers
 * additionally remount this hook on `key={`${deviceId}:${sensitivity}`}`. That
 * keeps a slider change (which alters the detection thresholds) taking effect,
 * since those are read when the instance is created.
 */
export interface VoiceInputOptions {
  /** Desired on/off state; the VAD is started and paused to follow it. */
  active: boolean;
  /**
   * Voice sensitivity, 0.0-1.0 (Phase 4 R11). Read when the VAD is built and
   * applied to the LIVE detector with `setOptions` when it changes, so a slider
   * step re-tunes the running VAD instead of rebuilding it and cycling an
   * AudioContext. Falls back to the stored value when omitted.
   */
  sensitivity?: number;
  /** Live partial transcript while the user is still speaking. */
  onPartial?: (text: string) => void;
  /**
   * Whether mid-utterance partial STT runs at all. Every partial re-uploads
   * the WHOLE accumulated buffer (a growing WAV every 600 ms), which is what
   * produced the HTTP 408 SLOW_UPLOAD storms under load — and in the Listen
   * round model the partial is not even displayed (the echo strip validates
   * mic words before display), so those uploads are pure bandwidth theft
   * from the FINAL that actually matters. Ask keeps them for its live
   * transcript; Listen passes false.
   */
  partialsEnabled?: boolean;
  /** A finalized utterance, already transcribed. */
  onUtterance: (text: string) => void;
  /** Load failures and failed transcriptions. */
  onError?: (message: string) => void;
  /**
   * LIVE MICROPHONE STREAMING (feat/live-mic-websocket). When true and the
   * GTCRN AEC is CONFIRMED ACTIVE (Option A — never raw audio), every
   * post-AEC 16 kHz frame is handed to `onMicFrame` BEFORE the accumulating
   * gate, so the WebSocket gets the continuous stream including silence
   * (Deepgram needs it for endpointing). The frames are copies of the same
   * audio the batch path consumes: vad-web's own resampler output.
   */
  micStreamEnabled?: boolean;
  onMicFrame?: (frame: Float32Array) => void;
  /**
   * The VAD utterance boundary. Listen's streaming path uses it to flush the
   * assembled mic utterance exactly once; the batch path ignores it.
   */
  onUtteranceEnd?: () => void;
  /**
   * Whether the batch queue still receives the utterance audio. False while
   * the mic WebSocket is live (streaming owns transcription); flipped back
   * to true when the AEC or the WebSocket fails, which IS the batch
   * fallback.
   */
  batchFallbackEnabled?: boolean;
  /**
   * GTCRN availability transitions: true = confirmed active (the only state
   * in which streaming may run), false = bypass/off/unavailable. The owner
   * starts/suspends the mic WebSocket from this signal.
   */
  onAecActiveChange?: (active: boolean) => void;
}

export interface VoiceInputState {
  listening: boolean;
  loading: boolean;
  errored: string | false;
  /** AEC telemetry is separate from the browser-applied processing report. */
  aecStatus?: AecStatus;
}

// How often a live partial transcript is produced mid-utterance. 600 ms to
// match the system path (PARTIAL_INTERVAL_MS in commands.rs): the old 2000 ms
// put the live mic transcript seconds behind the user's voice. Mic utterances
// are short, so the whole-buffer snapshot stays affordable here; the
// partialInFlightRef guard prevents overlapping uploads.
const PARTIAL_INTERVAL_MS = 600;

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

// The sensitivity-to-threshold mapping now lives in `@/lib/vad-sensitivity`
// (imported above), so the check script drives the real one — Phase 4 R11.

/**
 * Tear an instance down without letting teardown throw or leak.
 *
 * `MicVAD.destroy()` calls `getAudioInstances()` before it checks any state,
 * and that accessor throws whenever the stream, audio context or vad node are
 * still null — which is the case for an instance that was created but never
 * started. React StrictMode's double-invoked effects hit exactly that sequence,
 * and the wrapper's error state used to latch the mic off as a result.
 *
 * Do not "simplify" this to a bare `vad.destroy()`: the try/catch is the fix,
 * not defensive noise.
 */
const safeDestroy = async (vad: MicVAD): Promise<void> => {
  try {
    await vad.destroy();
  } catch (error) {
    // The throw happened at destroy()'s first statement, so it never reached
    // `model.release()`. Release it here so a create-then-teardown cycle does
    // not strand an ONNX session. `model` is private in the published types,
    // hence the narrow cast; every access is optional, so this degrades to a
    // no-op if the field is ever renamed.
    const model = (
      vad as unknown as { model?: { release?: () => Promise<void> } }
    ).model;
    try {
      await model?.release?.();
    } catch {
      // Nothing further to release.
    }
    console.debug("VAD torn down before it started:", messageOf(error));
  }
};

const concatFrames = (frames: Float32Array[]): Float32Array => {
  const total = frames.reduce((sum, frame) => sum + frame.length, 0);
  const out = new Float32Array(total);
  let offset = 0;
  for (const frame of frames) {
    out.set(frame, offset);
    offset += frame.length;
  }
  return out;
};

export const useVoiceInput = ({
  active,
  sensitivity,
  onPartial,
  partialsEnabled = true,
  onUtterance,
  onError,
  micStreamEnabled = false,
  onMicFrame,
  onUtteranceEnd,
  batchFallbackEnabled = true,
  onAecActiveChange,
}: VoiceInputOptions): VoiceInputState => {
  const { selectedSttProvider, allSttProviders, selectedAudioDevices } =
    useApp();
  const micDeviceId = selectedAudioDevices.input?.id;
  // The name is what bridges the native id to the WebView one; without it a
  // mismatched id can only fall back to the system default.
  const micDeviceName = selectedAudioDevices.input?.name;

  // Latest callbacks and provider selection, so the VAD's own options never
  // need to change identity.
  const onPartialRef = useRef(onPartial);
  const partialsEnabledRef = useRef(partialsEnabled);
  const micStreamEnabledRef = useRef(micStreamEnabled);
  const onMicFrameRef = useRef(onMicFrame);
  const onUtteranceEndRef = useRef(onUtteranceEnd);
  const batchFallbackEnabledRef = useRef(batchFallbackEnabled);
  const onAecActiveChangeRef = useRef(onAecActiveChange);
  // GTCRN availability as last published — the mic streaming gate reads this
  // synchronously on the audio callback, and transition notifications only
  // fire when it CHANGES.
  const aecActiveRef = useRef(false);

  /** Publish an AEC status everywhere it matters, on change only. */
  const publishAecStatus = (status: AecStatus | undefined): void => {
    setAecStatus(status);
    setAecStatusState(status);
    const isActive = status?.state === "active";
    if (isActive !== aecActiveRef.current) {
      aecActiveRef.current = isActive;
      onAecActiveChangeRef.current?.(isActive);
    }
  };
  const onUtteranceRef = useRef(onUtterance);
  const onErrorRef = useRef(onError);
  const providerRef = useRef(selectedSttProvider);
  const providersRef = useRef(allSttProviders);

  useEffect(() => {
    onPartialRef.current = onPartial;
    partialsEnabledRef.current = partialsEnabled;
    micStreamEnabledRef.current = micStreamEnabled;
    onMicFrameRef.current = onMicFrame;
    onUtteranceEndRef.current = onUtteranceEnd;
    batchFallbackEnabledRef.current = batchFallbackEnabled;
    onAecActiveChangeRef.current = onAecActiveChange;
  }, [
    onPartial,
    partialsEnabled,
    micStreamEnabled,
    onMicFrame,
    onUtteranceEnd,
    batchFallbackEnabled,
    onAecActiveChange,
  ]);
  useEffect(() => {
    onUtteranceRef.current = onUtterance;
  }, [onUtterance]);
  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);
  useEffect(() => {
    providerRef.current = selectedSttProvider;
  }, [selectedSttProvider]);
  useEffect(() => {
    providersRef.current = allSttProviders;
  }, [allSttProviders]);

  const [listening, setListening] = useState(false);
  const [loading, setLoading] = useState(true);
  const [errored, setErrored] = useState<string | false>(false);
  const [aecStatus, setAecStatusState] = useState<AecStatus | undefined>();
  // Flips true once an instance exists and can be started. `active` is applied
  // against this rather than against mount, so a start requested while the
  // model is still loading is applied when it finishes instead of being lost.
  const [ready, setReady] = useState(false);

  const vadRef = useRef<MicVAD | null>(null);
  const micAecRef = useRef<MicAecSession | null>(null);
  // Bumped by every teardown. Async work captures the value it began with and
  // discards its result if the instance it was acting on has since been
  // replaced — otherwise a `start()` that resolves late would report state for
  // a destroyed VAD, or worse, act on one.
  const generationRef = useRef(0);
  // vad-web builds its own AudioContext inside start() and never resumes it —
  // there is no `resume()` call anywhere in the library. WebView2 can hand back
  // a context in the "suspended" state, and a suspended context connects the
  // worklet but never schedules it: the stream is live, the microphone indicator
  // is on, and the VAD receives zero frames. The result is no transcript and no
  // error to explain it, in every room that shares this hook. Owning the context
  // here is what lets us resume it as part of starting.
  const audioContextRef = useRef<AudioContext | null>(null);
  /**
   * The sensitivity this instance builds and re-tunes with (Phase 4 R11).
   * Consumers that read `useVoiceSensitivity` pass it in; anything else falls
   * back to the stored value, exactly as before.
   */
  const resolveSensitivity = (): number =>
    sensitivity ?? readStoredVadConfig().voice_sensitivity;

  const framesRef = useRef<Float32Array[]>([]);
  const accumulatingRef = useRef(false);
  const partialInFlightRef = useRef(false);
  const lastPartialAtRef = useRef(0);
  // Proves audio is actually flowing through the worklet. Without this, a
  // context that never schedules is indistinguishable from a silent room.
  const sawFrameRef = useRef(false);

  const resetAccumulator = useCallback(() => {
    accumulatingRef.current = false;
    framesRef.current = [];
    partialInFlightRef.current = false;
    onPartialRef.current?.("");
  }, []);

  const resolveProvider = () =>
    providerRef.current.provider
      ? providersRef.current.find((p) => p.id === providerRef.current.provider) ??
        null
      : null;

  /**
   * Transcribe a buffer into the queue's `string` contract (R4). `fetchSTT`
   * returns a typed `SttResult`; the queue's contract is "resolve with text, or
   * throw to retry", so a provider error is thrown — the queue retries it and
   * dead-letters it with its audio intact. `empty` (silence) and `cancelled`
   * resolve as "" and are never delivered as speech.
   */
  const transcribe = async (audio: Float32Array): Promise<string> => {
    const provider = resolveProvider();
    if (!provider) return "";
    const result = await fetchSTT({
      provider,
      selectedProvider: providerRef.current,
      audio: floatArrayToWav(audio, 16000, "wav"),
    });
    switch (result.status) {
      case "ok":
        return result.text;
      case "error":
        throw new Error(result.message);
      case "empty":
      case "cancelled":
        return "";
    }
  };

  /**
   * Durable speech blocks (Phase 4 R2, issue #15). The queue owns retry, backoff
   * and dead-lettering, so a provider failure can no longer destroy captured
   * audio: the frame accumulator is cleared only *after* the block has been
   * handed over. Every callback reads a ref, so the queue can be created once
   * and still see current props.
   */
  const queueRef = useRef<SpeechBlockQueue<Float32Array> | null>(null);
  const getQueue = (): SpeechBlockQueue<Float32Array> => {
    if (!queueRef.current) {
      queueRef.current = new SpeechBlockQueue<Float32Array>({
        transcribe: (block) => transcribe(block.audio),
        onText: async (text) => {
          const trimmed = text.trim();
          // Clear the live partial BEFORE handing the final words over. The Ask
          // room surfaces the final utterance through the same channel it uses
          // for partials, so clearing afterwards erased the text that had just
          // arrived and the transcript appeared to vanish.
          onPartialRef.current?.("");
          if (!trimmed) {
            if (!resolveProvider()) {
              onErrorRef.current?.(
                "No speech provider selected. Please select one in settings."
              );
            }
            return;
          }
          // Phase 4 R3: durable BEFORE the caller can hand this to the AI, and
          // the queue awaits this callback, so the write really has completed
          // first. A persistence failure is reported, never fatal.
          try {
            const store = await getTranscriptStore();
            await store.addEvent({
              source: "microphone",
              kind: "final",
              text: trimmed,
            });
          } catch (persistError) {
            console.warn("Could not persist mic transcript event:", persistError);
          }
          onUtteranceRef.current(trimmed);
        },
        onError: (error) => {
          console.error("Mic transcription failed:", error);
          onPartialRef.current?.("");
          onErrorRef.current?.(messageOf(error));
        },
        onDeadLetter: (block, error) => {
          // The audio stays in `queueRef.current.deadLetters`, and R3 gives it a
          // durable home: the raw f32 bytes go to `transcript_dead_letter_audio`
          // so a provider outage costs a retry, not the speech.
          void (async () => {
            try {
              const store = await getTranscriptStore();
              const raw = new Uint8Array(
                block.audio.buffer.slice(
                  block.audio.byteOffset,
                  block.audio.byteOffset + block.audio.byteLength
                )
              );
              await store.addDeadLetter({
                source: "microphone",
                audio: raw,
                attempts: block.attempts,
                error: messageOf(error),
              });
            } catch (persistError) {
              console.warn("Could not persist dead-letter audio:", persistError);
            }
          })();
          onErrorRef.current?.(
            `Microphone audio could not be transcribed after ${block.attempts} attempts: ${messageOf(error)}`
          );
        },
        onOverflow: () => {
          onErrorRef.current?.(
            "Speech queue is full; this utterance was not transcribed."
          );
        },
      });
    }
    return queueRef.current;
  };
  useEffect(() => () => queueRef.current?.dispose(), []);

  // Build (and rebuild) the VAD. Rebuilt per microphone id, which is also the
  // only input to the capture constraints below.
  useEffect(() => {
    // Bump the generation so any start/pause still in flight from the previous
    // instance discards its result. The value itself is read by the effect that
    // applies `active`; here it is only the increment that matters.
    ++generationRef.current;
    let disposed = false;

    vadRef.current = null;
    setReady(false);
    setLoading(true);
    setListening(false);
    setErrored(false);
    sawFrameRef.current = false;
    resetAccumulator();

    const acquire = async () => {
      // `getMicrophoneStream` verifies the stored id against the WebView's own
      // device list and recovers the device by name when it does not match.
      // The stored id comes from the Rust backend and is a native (WASAPI /
      // Core Audio / PulseAudio) endpoint id, which the WebView does not
      // recognise — passing it straight to getUserMedia threw
      // OverconstrainedError and the mic captured nothing at all.
      const source = await getMicrophoneStream(micDeviceId, micDeviceName);
      const previousSession = micAecRef.current;
      if (previousSession) {
        releaseMicAecSession(previousSession);
        if (micAecRef.current === previousSession) micAecRef.current = null;
      }
      const session = createMicAec(source, readAecEnabled());
      micAecRef.current = session;
      publishAecStatus(session.status);
      const context = audioContextRef.current;
      if (context) {
        // Do not hold up vad-web startup while the local worker loads. activate
        // installs a raw pass-through output graph synchronously, then replaces
        // it with the AEC route only after the worker and worklet are ready.
        void (async () => {
          await session.activate(context, getActiveAecReferenceFeed(), (nextStatus) => {
            publishAecStatus(nextStatus);
          });
          publishAecStatus(session.status);
        })().catch((error) => {
          console.warn("[aec] background activation failed; microphone startup continues:", error);
          publishAecStatus(session.status);
        });
      }
      const track = source.getAudioTracks()[0];
      console.info(
        `[voice] mic acquired: ${source.getAudioTracks().length} track(s), ` +
          `muted=${track?.muted}, enabled=${track?.enabled}, ` +
          `settings=${JSON.stringify(track?.getSettings?.() ?? {})}`
      );
      return session.output;
    };

    // Built here rather than in `acquire` because `MicVAD.start()` reads it
    // synchronously, and passed in so vad-web adopts ours instead of making its
    // own unreachable one. A context created before the user's gesture starts
    // suspended — the start path resumes it.
    // Phase 4 R11: the context comes from the pool, which creates it on first use
    // and hands the same one to every later holder. It is no longer built and
    // closed per mount, so a remount reuses it instead of cycling a hardware
    // context — Chromium caps live contexts, and an eviction would take the other
    // room's mic down with it.
    const audioContext = audioContextPool.acquire();
    audioContextRef.current = audioContext;
    console.info(
      `[voice] audio context created: state="${audioContext.state}", ` +
        `sampleRate=${audioContext.sampleRate}`
    );

    const thresholds = speechThresholds(resolveSensitivity());

    const setup = async () => {
      let vad: MicVAD;
      try {
        vad = await MicVAD.new({
          ...thresholds,
          // Phase 4 R1: the shared turn-finalization hangover (1200 ms - see
          // src/lib/turn-boundary.ts). vad-web's default is 1400 ms, which cut
          // the same sentence at a different pause than the Rust VAD loop used
          // for system audio. vad-web floors this to whole 96 ms frames and
          // restarts the countdown on speech, exactly like the Rust side.
          redemptionMs: micRedemptionMs(),
          // Serve the VAD runtime (worklet, Silero model, onnxruntime wasm) from
          // local assets in public/vad. The library defaults to jsdelivr CDN
          // URLs, which the app's CSP (script-src 'self') blocks — so the VAD
          // would silently fail to load and the mic would capture nothing.
          baseAssetPath: "/vad/",
          onnxWASMBasePath: "/vad/",
          // Must be explicit: vad-web's default is `true`, which makes
          // `MicVAD.new` start capturing the moment the model loads, before
          // `active` has any say. Actually starting is the drive effect's job —
          // it is the only place that knows `active`, and it applies `active`
          // again once `ready` flips, so a start requested during load is not
          // lost.
          startOnLoad: false,
          // Supplying the context keeps `ownsAudioContext` false, so vad-web will
          // not close it in destroy() — the teardown below does that instead.
          audioContext,
          getStream: acquire,
          // vad-web stops every track on pause, which is what we want — the mic
          // light must go out when the VAD is off. But its default resume
          // re-acquires the stream with its OWN hardcoded constraints, so a
          // pause/resume cycle silently swapped in the system-default device and
          // dropped the gain and echo settings. Both directions go through
          // `acquire`, so the mic that comes back is the one the user selected.
          pauseStream: async (stream: MediaStream) => {
            const session = micAecRef.current;
            if (session?.output === stream) {
              releaseMicAecSession(session);
              publishAecStatus(undefined);
              if (micAecRef.current === session) micAecRef.current = null;
              return;
            }
            stream.getTracks().forEach((track) => track.stop());
          },
          resumeStream: acquire,
          onSpeechStart: () => {
            framesRef.current = [];
            accumulatingRef.current = true;
            lastPartialAtRef.current = Date.now();
            onPartialRef.current?.("");
          },
          onVADMisfire: () => {
            accumulatingRef.current = false;
            framesRef.current = [];
            onPartialRef.current?.("");
          },
          onFrameProcessed: (
            probabilities: { isSpeech: number },
            frame: Float32Array
          ) => {
            // Proves the worklet is actually running and the model is returning
            // verdicts. Without it, a context that never schedules looks exactly
            // like a silent room.
            if (!sawFrameRef.current) {
              sawFrameRef.current = true;
              console.info(
                `[voice] first audio frame reached the VAD ` +
                  `(isSpeech=${probabilities.isSpeech.toFixed(3)}, ` +
                  `threshold=${thresholds.positiveSpeechThreshold.toFixed(2)})`
              );
            }

            // LIVE MIC STREAMING (Option A): only while GTCRN is CONFIRMED
            // ACTIVE. The frame is the exact post-AEC 16 kHz audio the batch
            // path uploads — a copy, never a tap that could block or delay
            // the AEC chain. Silence flows too: Deepgram's endpointing needs
            // the continuous stream to finalize utterances.
            if (micStreamEnabledRef.current && aecActiveRef.current) {
              onMicFrameRef.current?.(frame);
            }

            if (!accumulatingRef.current) return;
            framesRef.current.push(frame);

            // Partials off (Listen): the whole-buffer re-upload every 600 ms
            // was the HTTP 408 SLOW_UPLOAD source, and the round model does
            // not display mic partials. Finals still flow through the queue.
            if (!partialsEnabledRef.current) return;

            const now = Date.now();
            if (
              now - lastPartialAtRef.current < PARTIAL_INTERVAL_MS ||
              partialInFlightRef.current
            ) {
              return;
            }
            if (!resolveProvider()) return;

            lastPartialAtRef.current = now;
            partialInFlightRef.current = true;
            void transcribe(concatFrames(framesRef.current))
              .then((partial) => {
                if (partial && partial.trim()) onPartialRef.current?.(partial);
              })
              .catch((err) => console.warn("Partial mic STT failed:", err))
              .finally(() => {
                partialInFlightRef.current = false;
              });
          },
          onSpeechEnd: (audio) => {
            accumulatingRef.current = false;
            // The utterance boundary is ALSO the streaming assembler's flush
            // signal (exactly-once submission), so it fires in both modes.
            onUtteranceEndRef.current?.();
            // Phase 4 R2: the queue takes ownership of the audio here, so
            // clearing the accumulator can no longer lose the utterance. Its
            // `transcribe` is the same provider call as before; a failure now
            // means retry-then-dead-letter instead of silent loss.
            framesRef.current = [];
            // While the mic WebSocket is live AND GTCRN is active, streaming
            // owns transcription — the batch hop would transcribe the same
            // audio a second time. The AEC-active term matters: between
            // capture start and GTCRN activation no frames reach the
            // websocket, so the batch path must keep those early utterances.
            const streamingOwnsUtterance =
              !batchFallbackEnabledRef.current &&
              micStreamEnabledRef.current &&
              aecActiveRef.current;
            if (!streamingOwnsUtterance) {
              getQueue().enqueue("microphone", audio);
            }
          },
        });
      } catch (error) {
        // Model/worklet load failed. This is recoverable: the effect re-runs on
        // a device change, and nothing here latches the mic off.
        const session = micAecRef.current;
        releaseMicAecSession(session);
        publishAecStatus(undefined);
        micAecRef.current = null;
        if (disposed) return;
        setLoading(false);
        setErrored(messageOf(error));
        onErrorRef.current?.(`Voice input unavailable: ${messageOf(error)}`);
        return;
      }

      if (disposed) {
        // Torn down while the model was still loading, so this instance was
        // never started — `destroy()` would throw, see `safeDestroy`.
        void safeDestroy(vad);
        return;
      }

      vadRef.current = vad;
      setLoading(false);
      setReady(true);
    };

    void setup();

    return () => {
      disposed = true;
      // Invalidate any in-flight start/pause from this generation.
      generationRef.current += 1;
      const vad = vadRef.current;
      vadRef.current = null;
      if (vad) void safeDestroy(vad);
      const micAec = micAecRef.current;
      micAecRef.current = null;
      releaseMicAecSession(micAec);
      publishAecStatus(undefined);
      // We supplied the context, so vad-web's own close — guarded by
      // `ownsAudioContext` — never runs. The pool owns the close now (Phase 4
      // R11): it closes only when the LAST holder releases, so this instance
      // going away cannot close a context the other room is still using.
      audioContextRef.current = null;
      audioContextPool.release();
    };

    // `micDeviceId`/`micDeviceName` are the inputs to `acquire`, so they are
    // this effect's identity — a device rename must rebuild the VAD too.
    // `resetAccumulator` is stable.
  }, [micDeviceId, micDeviceName, resetAccumulator]);

  // Phase 4 R11: re-tune the live VAD in place. A sensitivity change used to
  // remount the whole hook (the consumer keyed on `deviceId:sensitivity`), which
  // built a second AudioContext and tore the device stream down and back up.
  // `setOptions` updates the frame processor's thresholds on the running
  // detector, so the slider applies with no context and no stream churn. It
  // depends on `ready` so a change made while the model was still loading is
  // applied as soon as the instance exists.
  useEffect(() => {
    const vad = vadRef.current;
    if (!vad) return;
    vad.setOptions(speechThresholds(resolveSensitivity()));
  }, [sensitivity, ready]);

  // Apply `active` to the instance, but only once it exists. This depends on
  // `ready` as well as `active` so that a start requested during model load is
  // applied the moment the model finishes — the previous implementation dropped
  // those starts silently.
  useEffect(() => {
    const vad = vadRef.current;
    if (!ready || !vad) return;

    const generation = generationRef.current;

    if (active && !vad.listening) {
      void (async () => {
        try {
          // The fix for a silently dead microphone. vad-web never resumes its
          // context, so if the browser created it suspended the worklet is
          // connected but never scheduled: no frames, no VAD, no transcript and
          // no error. Resuming here, on the user's gesture that turned the mic
          // on, is what starts audio actually flowing.
          const context = audioContextRef.current;
          if (context && context.state !== "running") {
            await context.resume();
            console.info(
              `[voice] audio context resumed: state="${context.state}"`
            );
          }
          await vad.start();
          if (generation !== generationRef.current) return;
          setErrored(false);
          setListening(true);
        } catch (error) {
          if (generation !== generationRef.current) return;
          // A genuine failure — a rejected `getUserMedia`, a device already in
          // use. Reported, but deliberately not latched: `ready` stays true, so
          // the next toggle retries rather than leaving a permanently dead mic.
          console.error("Mic capture failed:", error);
          setListening(false);
          setErrored(messageOf(error));
          onErrorRef.current?.(messageOf(error));
        }
      })();
    } else if (!active && vad.listening) {
      void (async () => {
        try {
          await vad.pause();
        } catch (error) {
          console.warn("VAD pause failed:", error);
        }
        if (generation !== generationRef.current) return;
        setListening(false);
        resetAccumulator();
      })();
    }
  }, [active, ready, resetAccumulator]);

  return {
    listening,
    loading,
    errored,
    aecStatus,
  };
};
