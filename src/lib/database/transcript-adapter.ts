import type {
  AddDeadLetterInput,
  AddEventInput,
  DeadLetterAudio,
  TranscriptEvent,
  TranscriptStore,
} from "@/lib/transcript-store";
import {
  transcriptAddDeadLetter,
  transcriptAddEvent,
  transcriptCountEvents,
  transcriptListDeadLetters,
  transcriptListEvents,
  transcriptListRecentOrphans,
  transcriptPruneOrphans,
  type RustDeadLetterAudio,
  type RustTranscriptEvent,
} from "@/lib/rust/db";

/**
 * App-side wiring for the durable transcript store (F05).
 *
 * Runtime SQL has moved to the Rust SQLite repository: this adapter keeps the
 * existing `TranscriptStore` interface (snake_case events, Uint8Array audio)
 * for `useSystemAudio` / `useVoiceInput`, and simply maps it onto the typed
 * Tauri commands. The pure `transcript-store.ts` module is retained only as
 * the SQLite durability fixture driven by `scripts/transcript-store-check.ts`.
 */

const encodeBase64 = (bytes: Uint8Array): string => {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return typeof btoa === "function"
    ? btoa(binary)
    : Buffer.from(bytes).toString("base64");
};

const decodeBase64 = (text: string): Uint8Array => {
  if (typeof atob === "function") {
    const binary = atob(text);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  }
  return new Uint8Array(Buffer.from(text, "base64"));
};

const toTranscriptEvent = (row: RustTranscriptEvent): TranscriptEvent => ({
  id: row.id,
  conversation_id: row.conversationId,
  source: row.source,
  kind: row.kind,
  text: row.text,
  start_ms: row.startMs,
  end_ms: row.endMs,
  speaker_label: row.speakerLabel,
  created_at: row.createdAt,
});

const toDeadLetterAudio = (row: RustDeadLetterAudio): DeadLetterAudio => ({
  id: row.id,
  conversation_id: row.conversationId,
  source: row.source,
  audio: decodeBase64(row.audioBase64),
  byte_length: row.byteLength,
  attempts: row.attempts,
  error: row.error,
  created_at: row.createdAt,
});

const rustStore: TranscriptStore = {
  async addEvent(input: AddEventInput): Promise<TranscriptEvent> {
    const row = await transcriptAddEvent({
      source: input.source,
      kind: input.kind,
      text: input.text,
      conversationId: input.conversationId ?? null,
      startMs: input.startMs ?? null,
      endMs: input.endMs ?? null,
      speakerLabel: input.speakerLabel ?? null,
    });
    return toTranscriptEvent(row);
  },

  async listEvents(
    conversationId: string,
    limit = 500
  ): Promise<TranscriptEvent[]> {
    const rows = await transcriptListEvents(conversationId, limit);
    return rows.map(toTranscriptEvent);
  },

  async listRecentOrphans(limit = 200): Promise<TranscriptEvent[]> {
    const rows = await transcriptListRecentOrphans(limit);
    return rows.map(toTranscriptEvent);
  },

  async addDeadLetter(input: AddDeadLetterInput): Promise<DeadLetterAudio> {
    const row = await transcriptAddDeadLetter({
      source: input.source,
      audioBase64: encodeBase64(input.audio),
      attempts: input.attempts,
      error: input.error ?? null,
      conversationId: input.conversationId ?? null,
    });
    return toDeadLetterAudio(row);
  },

  async listDeadLetters(limit = 50): Promise<DeadLetterAudio[]> {
    const rows = await transcriptListDeadLetters(limit);
    return rows.map(toDeadLetterAudio);
  },

  async pruneOrphans(_now?: number): Promise<{
    events: number;
    deadLetters: number;
  }> {
    const result = await transcriptPruneOrphans();
    return { events: result.events, deadLetters: result.deadLetters };
  },

  async countEvents(): Promise<number> {
    return await transcriptCountEvents();
  },
};

let store: TranscriptStore | null = null;

export const getTranscriptStore = async (): Promise<TranscriptStore> => {
  if (!store) store = rustStore;
  return store;
};
