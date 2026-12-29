import { UseCompletionReturn } from "@/types";
import { useVoiceInput } from "@/hooks/useVoiceInput";
import { useMicSttStream } from "@/hooks/useMicSttStream";
import { useApp } from "@/contexts";
import { isSttStreamingReady, STREAMING_STT_PROVIDER_IDS } from "@/lib/byok";
import { useEffect, useRef, useState } from "react";
import { captureOwnership } from "@/lib/capture-owner";

type Props = Pick<
  UseCompletionReturn,
  "submit" | "setState" | "enableVAD" | "setMicTranscript"
> & {
  /**
   * Voice sensitivity, 0.0-1.0. `useVoiceInput` reads it when it builds the VAD
   * and applies later changes to the live detector with `setOptions`, so a slider
   * step no longer remounts this component (Phase 4 R11).
   */
  sensitivity?: number;
};

// How long the Ask room waits for the provider's final transcript after the
// key is released. Deepgram/ElevenLabs finalize on their own boundary
// (usually well inside this window); OpenAI, AssemblyAI and Gemini finalize
// only after the explicit commit/audioStreamEnd and answer shortly after.
const ASK_FINAL_GRACE_MS = 900;

/**
 * Headless mic for the Ask room: renders nothing, and everything said while the
 * spacebar is held is transcribed and sent to the completion flow in one go.
 *
 * All the VAD/STT work lives in `useVoiceInput` — the same hook Listen uses —
 * so there is one microphone implementation in the app. This module is behind
 * React.lazy (see MicDriver) to keep the VAD runtime off the overlay's
 * first-paint graph.
 *
 * Streaming providers (Deepgram, ElevenLabs, OpenAI, AssemblyAI, Gemini,
 * Sarvam) run through the shared Tauri streaming session on the `microphone`
 * channel —
 * the same Rust adapters and `MicPcmPump` transport Listen uses — with the
 * provider's finals accumulated while the key is held and committed/submitted
 * exactly once on release. There is NO batch fallback for those providers.
 * Groq Whisper (the only batch provider) keeps the batch path.
 */
export const AutoSpeechVAD = ({
  submit,
  setState,
  enableVAD,
  setMicTranscript,
  sensitivity,
}: Props) => {
  const { selectedSttProvider, allSttProviders } = useApp();
  const provider = allSttProviders?.find(
    (p) => p?.id === selectedSttProvider?.provider
  );
  // Streaming providers are streaming-only: batch is never used for them, so
  // the gate is provider identity (not "did a config resolve"). A streaming
  // provider with a missing key / unsupported model must surface a real
  // error instead of silently falling into the batch branch.
  const streamingProvider =
    !!provider &&
    ((provider.customStt?.streaming?.enabled === true) ||
      (!!provider.byok && provider.streaming === true) ||
      STREAMING_STT_PROVIDER_IDS.includes(provider.id ?? ""));
  const streamReady = streamingProvider
    ? isSttStreamingReady(provider, selectedSttProvider?.variables)
    : false;

  // A streaming provider with an incomplete configuration (missing key,
  // legacy batch-only model, unresolved language) has NO batch endpoint, so
  // the hold must fail loudly instead of silently transcribing nothing.
  useEffect(() => {
    if (!streamingProvider || streamReady) return;
    setState((prev: any) => ({
      ...prev,
      error:
        `${provider?.name ?? "The selected provider"} uses streaming ` +
        `transcription only, but its streaming configuration is incomplete. ` +
        `Check the API key, model and language in Settings. Batch ` +
        `transcription is disabled for this provider.`,
    }));
  }, [streamingProvider, streamReady, provider?.name, setState]);

  // Everything finalized during one hold, joined in order on release.
  const bufferRef = useRef<string[]>([]);
  const interimRef = useRef("");
  // Latest hold state for the stream callbacks (the hook is mounted for the
  // component's lifetime, the hold toggles per press).
  const holdRef = useRef(false);
  // True from key release until the buffered transcript is submitted: keeps
  // the streaming session OPEN for the provider's final (the hook's cleanup
  // would otherwise send config:null the instant enableVAD flips false).
  const releasePendingRef = useRef(false);
  const [releasePending, setReleasePending] = useState(false);
  const releaseTimerRef = useRef<number | null>(null);
  const submittedRef = useRef(false);

  const submitBuffered = () => {
    if (submittedRef.current) return;
    submittedRef.current = true;
    releasePendingRef.current = false;
    setReleasePending(false);
    if (releaseTimerRef.current !== null) {
      window.clearTimeout(releaseTimerRef.current);
      releaseTimerRef.current = null;
    }
    const said = bufferRef.current.join(" ").trim();
    bufferRef.current = [];
    interimRef.current = "";
    if (!said) return;
    submit(said);
  };

  const stream = useMicSttStream({
    providerId: provider?.id ?? null,
    // Keep the session alive across the release grace window so the final
    // transcript requested by commit() can actually arrive.
    enabled: streamingProvider && (enableVAD || releasePending),
    onInterim: (text) => {
      if (!holdRef.current) return;
      interimRef.current = text;
      const pending = bufferRef.current.join(" ").trim();
      setMicTranscript(pending ? `${pending} ${text}` : text);
    },
    onFinal: (text) => {
      if (!holdRef.current && !releasePendingRef.current) return;
      bufferRef.current.push(text);
      interimRef.current = "";
      setMicTranscript(bufferRef.current.join(" "));
      // A release is waiting for this final: submit as soon as it lands.
      if (releasePendingRef.current && submittedRef.current === false) {
        submitBuffered();
      }
    },
    onStatus: (active) => {
      if (!active) {
        // The session closed (stop or provider termination). If a release is
        // pending, flush what was captured; the error path already reported
        // the reason.
        if (releasePendingRef.current) submitBuffered();
      }
    },
    onError: (message) => {
      setState((prev: any) => ({ ...prev, error: message }));
    },
  });
  const streamRef = useRef(stream);
  streamRef.current = stream;

  useVoiceInput({
    active: enableVAD,
    sensitivity,
    // Ask shows the live transcript. In streaming mode the interim comes from
    // the provider events; in batch mode useVoiceInput's partials fill it.
    onPartial: streamingProvider ? undefined : setMicTranscript,
    partialsEnabled: !streamingProvider,
    onUtterance: (text) => {
      // Batch (Groq): accumulate only. Silence between sentences is not a
      // stop signal; the whole hold is flushed on release.
      setMicTranscript(text);
      bufferRef.current.push(text);
    },
    onError: (message) => setState((prev: any) => ({ ...prev, error: message })),
    micStreamEnabled: streamingProvider,
    // Ask has no loopback reference feed, so GTCRN never becomes active
    // here; stream the capture's 16 kHz frames directly.
    micStreamRequiresAec: false,
    onMicFrame: (frame: Float32Array) => streamRef.current.pushFrame(frame),
  });

  // Key released: join everything captured during the hold and send it once.
  // A pause mid-hold never reaches this, so nothing goes out early.
  // [D4] INSTRUMENTATION (temporary, kept deliberately — see PR): point (c)
  // the Ask mic starting. Rising-edge guarded, so a `submit` identity change
  // mid-hold or a MicDriver remount cannot fake a start. The pass condition:
  // an [D4][ask-start] on the SAME press as its [D4][ask-attempt] GRANTED —
  // within one frame — and no start without one.
  const prevStartRef = useRef(false);
  useEffect(() => {
    if (enableVAD) {
      if (!prevStartRef.current) {
        console.log(
          `[D4][ask-start] owner=${captureOwnership.owner ?? "null"}; token=${
            captureOwnership.token?.id ?? "null"
          }`
        );
      }
      prevStartRef.current = true;
      holdRef.current = true;
      submittedRef.current = false;
      bufferRef.current = [];
      interimRef.current = "";
      // A new hold always starts on a fresh session; a pending release from
      // the previous press was already submitted or timed out.
      releasePendingRef.current = false;
      setReleasePending(false);
      return;
    }
    prevStartRef.current = false;
    holdRef.current = false;

    if (streamingProvider) {
      // Ask the provider to finalize (OpenAI commit / AssemblyAI ForceEndpoint
      // / Gemini audioStreamEnd; Deepgram and ElevenLabs ignore it), then wait
      // briefly for the final transcript before submitting. The session must
      // stay OPEN during that wait: `enabled` is `enableVAD || releasePending`,
      // so the hook does not tear the WebSocket down before the final arrives.
      if (submittedRef.current) return;
      releasePendingRef.current = true;
      setReleasePending(true);
      streamRef.current.commit();
      releaseTimerRef.current = window.setTimeout(() => {
        releaseTimerRef.current = null;
        // Fall back to the in-progress hypothesis only if no final arrived —
        // the provider's last interim still carries the spoken words.
        if (bufferRef.current.length === 0 && interimRef.current.trim()) {
          bufferRef.current.push(interimRef.current.trim());
        }
        submitBuffered();
      }, ASK_FINAL_GRACE_MS);
      return;
    }

    // Batch (Groq) path: join the accumulated utterances and send once.
    const said = bufferRef.current.join(" ").trim();
    bufferRef.current = [];
    if (!said) return;
    submit(said);
  }, [enableVAD, submit, streamingProvider]);

  // Cancel a pending release timer on unmount so it cannot submit after the
  // room is gone.
  useEffect(
    () => () => {
      if (releaseTimerRef.current !== null) {
        window.clearTimeout(releaseTimerRef.current);
        releaseTimerRef.current = null;
      }
      releasePendingRef.current = false;
    },
    []
  );

  return null;
};
