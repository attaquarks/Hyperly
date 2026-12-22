/**
 * Microphone streaming plumbing: PCM chunking + bounded transport + final
 * assembly. Pure modules with no Tauri/WebAudio imports so the guards drive
 * them directly (scripts/mic-stream-check.ts).
 *
 * FLOW: vad-web's onFrameProcessed emits 16 kHz mono Float32 frames of the
 * POST-AEC audio (the same bytes the batch path uploads). The pump accumulates
 * them into ~100 ms chunks, converts to little-endian i16 (the streaming
 * protocol's linear16), base64-encodes, and hands each chunk to the transport
 * callback. The transport is fire-and-forget with a BOUNDED backlog: at most
 * MIC_STREAM_MAX_BACKLOG encoded chunks (≈500 ms) may wait behind one
 * in-flight send; beyond that the OLDEST chunk is dropped and counted. This
 * keeps a slow/blocked invoke from growing memory without ever blocking the
 * audio callback.
 */

/** 100 ms of 16 kHz mono — the chunk size sent over the WebSocket. */
export const MIC_STREAM_CHUNK_SAMPLES = 1600;
/** Bounded queue: at most ~500 ms of audio may wait for the transport. */
export const MIC_STREAM_MAX_BACKLOG = 5;

/** Convert float samples to the protocol's linear16 bytes, base64-encoded. */
export const floatToPcm16Base64 = (samples: Float32Array): string => {
  const bytes = new Uint8Array(samples.length * 2);
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    const value =
      clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    bytes[i * 2] = value & 0xff;
    bytes[i * 2 + 1] = (value >> 8) & 0xff;
  }
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode.apply(
      null,
      Array.from(bytes.subarray(i, i + CHUNK))
    );
  }
  return btoa(binary);
};

export interface MicPcmPumpStats {
  sentChunks: number;
  droppedChunks: number;
  pendingSamples: number;
  backlog: number;
}

export class MicPcmPump {
  private pending: number[] = [];
  private backlog: string[] = [];
  private inFlight = false;
  private closed = false;
  private sentChunks = 0;
  private droppedChunks = 0;

  private readonly send: (base64: string) => Promise<void>;

  constructor(send: (base64: string) => Promise<void>) {
    this.send = send;
  }

  /** Feed one post-AEC frame. Never blocks: returns after queue bookkeeping. */
  push(frame: Float32Array): void {
    if (this.closed) return;
    for (let i = 0; i < frame.length; i += 1) {
      this.pending.push(frame[i]);
    }
    this.chunkOut();
  }

  /** Flush the sub-chunk tail (e.g. utterance end) and stop accepting input. */
  close(): void {
    if (this.closed) return;
    this.chunkOut(true);
    this.closed = true;
    this.drain();
  }

  stats(): MicPcmPumpStats {
    return {
      sentChunks: this.sentChunks,
      droppedChunks: this.droppedChunks,
      pendingSamples: this.pending.length,
      backlog: this.backlog.length,
    };
  }

  private chunkOut(flushTail = false): void {
    while (this.pending.length >= MIC_STREAM_CHUNK_SAMPLES) {
      const chunk = this.pending.splice(0, MIC_STREAM_CHUNK_SAMPLES);
      this.backlog.push(floatToPcm16Base64(new Float32Array(chunk)));
      this.enforceBound();
    }
    if (flushTail && this.pending.length > 0) {
      this.backlog.push(floatToPcm16Base64(new Float32Array(this.pending)));
      this.pending = [];
      this.enforceBound();
    }
    this.drain();
  }

  private enforceBound(): void {
    while (this.backlog.length > MIC_STREAM_MAX_BACKLOG) {
      this.backlog.shift();
      this.droppedChunks += 1;
    }
  }

  private drain(): void {
    if (this.inFlight) return;
    const next = this.backlog.shift();
    if (!next) return;
    this.inFlight = true;
    this.sentChunks += 1;
    this.send(next)
      .catch(() => {
        // Transport failures are reported by the session layer; the pump's
        // job is only to keep the audio callback non-blocking.
      })
      .finally(() => {
        this.inFlight = false;
        this.drain();
      });
  }
}

/**
 * Assembles the mic WebSocket's per-segment finals into ONE utterance.
 *
 * Deepgram emits several `is_final` segments for one spoken utterance (its
 * endpointing segments pauses), and the vad-web utterance boundary is the
 * authoritative end of the utterance. Finals therefore accumulate here and
 * flush EXACTLY ONCE — on the vad utterance end, or on a short quiet window
 * after the last final if the vad end was missed (whichever comes first).
 * `take()` clears, so a second flush cannot resubmit.
 */
export class MicUtteranceAssembler {
  private parts: string[] = [];

  addFinal(text: string): void {
    const trimmed = text.trim();
    if (trimmed) this.parts.push(trimmed);
  }

  hasPending(): boolean {
    return this.parts.length > 0;
  }

  /** The text accumulated so far, without consuming it (live display). */
  peek(): string {
    return this.parts.join(" ").trim();
  }

  /** The assembled utterance, cleared atomically. Empty when none pending. */
  take(): string {
    if (this.parts.length === 0) return "";
    const text = this.parts.join(" ").trim();
    this.parts = [];
    return text;
  }

  clear(): void {
    this.parts = [];
  }
}
