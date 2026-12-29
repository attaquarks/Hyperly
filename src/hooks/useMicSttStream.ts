import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { MicPcmPump } from "@/lib/mic-stream";
import { configureSttStreaming } from "@/lib/rust/stt";

/**
 * Shared microphone streaming transport for the Ask room.
 *
 * The Listen room owns the same Tauri commands on the `microphone` channel
 * inside `useSystemAudio`; both rooms share the Rust protocol adapters
 * (streaming-stt) and the `MicPcmPump` chunker. This hook packages the
 * connection lifecycle, bounded PCM transport and transcript event routing
 * so Ask can stream with a streaming provider instead of calling the batch
 * endpoint (batch is rejected for those providers — there is no fallback).
 *
 * Audio arrives as post-AEC 16 kHz frames (Option A: only while GTCRN is
 * confirmed active, gated by `useVoiceInput`). Events are tagged with
 * `channel: "microphone"` and filtered here so the system session can never
 * leak into the mic transcript.
 */
export interface MicSttStreamEvents {
  /** Latest interim hypothesis from the provider (one segment). */
  onInterim?: (text: string) => void;
  /** One finalized segment from the provider. */
  onFinal?: (text: string) => void;
  /** Session lifecycle: false when the provider closed or errored. */
  onStatus?: (active: boolean, reason?: string) => void;
  /** Real, user-visible failure (connect/send/session errors). */
  onError?: (message: string) => void;
}

export interface MicSttStreamOptions extends MicSttStreamEvents {
  /** Saved STT provider id; Rust resolves the profile + keychain secret. */
  providerId: string | null;
  /** Whether the session should be open (mic on, or finalizing a release). */
  enabled: boolean;
}

export interface MicSttStream {
  /** True once configure_stt_streaming succeeded and audio may flow. */
  active: boolean;
  pushFrame: (frame: Float32Array) => void;
  /** Ask the provider to finalize the current utterance. */
  commit: () => void;
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export const useMicSttStream = ({
  providerId,
  enabled,
  onInterim,
  onFinal,
  onStatus,
  onError,
}: MicSttStreamOptions): MicSttStream => {
  const [active, setActive] = useState(false);
  const activeRef = useRef(false);
  const pumpRef = useRef<MicPcmPump | null>(null);
  const callbacksRef = useRef({ onInterim, onFinal, onStatus, onError });
  callbacksRef.current = { onInterim, onFinal, onStatus, onError };

  const configKey = providerId ?? "";

  // Transcript events: registered once for the hook's lifetime so a config
  // change cannot strand a listener (the leak class documented in
  // useSystemAudio).
  useEffect(() => {
    let disposed = false;
    const unlistens: Array<() => void> = [];

    const register = async () => {
      const partialUnlisten = await listen<{
        text: string;
        channel?: string;
      }>("stt-stream-partial", (event) => {
        if (disposed) return;
        if ((event.payload.channel ?? "system") !== "microphone") return;
        if (!activeRef.current) return;
        const text = event.payload.text.trim();
        if (text) callbacksRef.current.onInterim?.(text);
      });
      if (disposed) {
        partialUnlisten();
        return;
      }
      unlistens.push(partialUnlisten);

      const finalUnlisten = await listen<{
        text: string;
        channel?: string;
      }>("stt-stream-final", (event) => {
        if (disposed) return;
        if ((event.payload.channel ?? "system") !== "microphone") return;
        if (!activeRef.current) return;
        const text = event.payload.text.trim();
        if (text) callbacksRef.current.onFinal?.(text);
      });
      if (disposed) {
        finalUnlisten();
        return;
      }
      unlistens.push(finalUnlisten);

      const statusUnlisten = await listen<{
        active: boolean;
        channel?: string;
        reason?: string;
      }>("stt-stream-status", (event) => {
        if (disposed) return;
        if ((event.payload.channel ?? "system") !== "microphone") return;
        if (event.payload.active) return;
        const wasActive = activeRef.current;
        activeRef.current = false;
        pumpRef.current?.close();
        pumpRef.current = null;
        setActive(false);
        if (wasActive || event.payload.reason) {
          callbacksRef.current.onStatus?.(false, event.payload.reason);
        }
        if (event.payload.reason) {
          callbacksRef.current.onError?.(
            `Streaming transcription failed: ${event.payload.reason}`
          );
        }
      });
      if (disposed) {
        statusUnlisten();
        return;
      }
      unlistens.push(statusUnlisten);
    };
    void register();

    return () => {
      disposed = true;
      unlistens.forEach((unlisten) => unlisten());
    };
  }, []);

  // Connection lifecycle: open on enabled, tear down when disabled. The
  // disabled path flushes the pump tail and closes only the microphone
  // channel (the system channel is independent).
  useEffect(() => {
    if (!enabled || !providerId) return;
    let disposed = false;

    const start = async () => {
      try {
        await configureSttStreaming({
          providerId,
          channel: "microphone",
        });
        if (disposed) {
          void configureSttStreaming({ channel: "microphone" }).catch(
            () => {}
          );
          return;
        }
        pumpRef.current = new MicPcmPump((audioB64) =>
          invoke("feed_stt_streaming_audio", {
            channel: "microphone",
            audioB64,
          })
        );
        activeRef.current = true;
        setActive(true);
        callbacksRef.current.onStatus?.(true);
      } catch (error) {
        activeRef.current = false;
        setActive(false);
        callbacksRef.current.onError?.(
          `Streaming transcription failed to start: ${messageOf(error)}`
        );
      }
    };
    void start();

    return () => {
      disposed = true;
      pumpRef.current?.close();
      pumpRef.current = null;
      activeRef.current = false;
      setActive(false);
      void configureSttStreaming({ channel: "microphone" }).catch(() => {});
    };
    // providerId fully identifies the Rust-resolved session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, configKey]);

  const pushFrame = useCallback((frame: Float32Array) => {
    pumpRef.current?.push(frame);
  }, []);

  const commit = useCallback(() => {
    if (!activeRef.current) return;
    void invoke("commit_stt_streaming", { channel: "microphone" }).catch(
      () => {}
    );
  }, []);

  return { active, pushFrame, commit };
};
