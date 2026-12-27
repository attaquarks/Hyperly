/**
 * Typed Tauri-command wrappers for the Rust SQLite repositories (F03/F04).
 *
 * Every function invokes a command from `src-tauri/src/db/commands.rs`; no
 * TypeScript module opens or queries the database anymore. Shapes mirror the
 * Rust camelCase DTOs. Error payloads from Rust are `AppError { code, message }`
 * and are normalised into a real `Error` so existing callers can keep reading
 * `error.message`.
 */
import { invoke } from "@tauri-apps/api/core";

export interface RustSystemPrompt {
  id: number;
  name: string;
  prompt: string;
  createdAt: string;
  updatedAt: string;
}

export interface SystemPromptInput {
  name: string;
  prompt: string;
}

export interface UpdateSystemPromptInput {
  name?: string;
  prompt?: string;
}

export interface RustChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  timestamp: number;
  attachedFiles?: unknown;
}

export interface RustConversation {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: RustChatMessage[];
}

export interface LegacyImportReport {
  imported: number;
  skipped: number;
  failed: number;
}

export interface RustTranscriptEvent {
  id: number;
  conversationId: string | null;
  source: "system" | "microphone";
  kind: "partial" | "final" | "ai_response";
  text: string;
  startMs: number | null;
  endMs: number | null;
  speakerLabel: string | null;
  createdAt: number;
}

export interface AddTranscriptEventInput {
  source: "system" | "microphone";
  kind: "partial" | "final" | "ai_response";
  text: string;
  conversationId?: string | null;
  startMs?: number | null;
  endMs?: number | null;
  speakerLabel?: string | null;
}

export interface RustDeadLetterAudio {
  id: number;
  conversationId: string | null;
  source: "system" | "microphone";
  audioBase64: string;
  byteLength: number;
  attempts: number;
  error: string | null;
  createdAt: number;
}

export interface AddDeadLetterInput {
  source: "system" | "microphone";
  audioBase64: string;
  attempts: number;
  error?: string | null;
  conversationId?: string | null;
}

export interface PruneOrphansResult {
  events: number;
  deadLetters: number;
}

const call = async <T>(
  command: string,
  args?: Record<string, unknown>
): Promise<T> => {
  try {
    return await invoke<T>(command, args);
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "message" in error &&
      typeof (error as { message?: unknown }).message === "string"
    ) {
      const wrapped = new Error((error as { message: string }).message);
      const code = (error as { code?: unknown }).code;
      if (typeof code === "string") {
        (wrapped as Error & { code?: string }).code = code;
      }
      throw wrapped;
    }
    throw error instanceof Error ? error : new Error(String(error));
  }
};

// ---------------------------------------------------------------------------
// System prompts
// ---------------------------------------------------------------------------

export const systemPromptsList = (): Promise<RustSystemPrompt[]> =>
  call("system_prompts_list");

export const systemPromptsGet = (
  id: number
): Promise<RustSystemPrompt | null> => call("system_prompts_get", { id });

export const systemPromptsCreate = (
  input: SystemPromptInput
): Promise<RustSystemPrompt> => call("system_prompts_create", { input });

export const systemPromptsUpdate = (
  id: number,
  input: UpdateSystemPromptInput
): Promise<RustSystemPrompt> =>
  call("system_prompts_update", { id, input });

export const systemPromptsDelete = (id: number): Promise<void> =>
  call("system_prompts_delete", { id });

// ---------------------------------------------------------------------------
// Conversations + messages
// ---------------------------------------------------------------------------

export const conversationsList = (): Promise<RustConversation[]> =>
  call("conversations_list");

export const conversationsGet = (
  id: string
): Promise<RustConversation | null> => call("conversations_get", { id });

export const conversationsCreate = (
  conversation: RustConversation
): Promise<RustConversation> =>
  call("conversations_create", { conversation });

export const conversationsUpdate = (
  conversation: RustConversation
): Promise<RustConversation> =>
  call("conversations_update", { conversation });

export const conversationsSave = (
  conversation: RustConversation
): Promise<RustConversation> =>
  call("conversations_save", { conversation });

export const conversationsDelete = (id: string): Promise<boolean> =>
  call("conversations_delete", { id });

export const conversationsDeleteAll = (): Promise<void> =>
  call("conversations_delete_all");

export const conversationsImportLegacy = (
  conversations: RustConversation[]
): Promise<LegacyImportReport> =>
  call("conversations_import_legacy", { conversations });

// ---------------------------------------------------------------------------
// Transcript events + dead-letter audio (F05 switches the store to these)
// ---------------------------------------------------------------------------

export const transcriptAddEvent = (
  input: AddTranscriptEventInput
): Promise<RustTranscriptEvent> => call("transcript_add_event", { input });

export const transcriptListEvents = (
  conversationId: string,
  limit?: number
): Promise<RustTranscriptEvent[]> =>
  call("transcript_list_events", { conversationId, limit });

export const transcriptListRecentOrphans = (
  limit?: number
): Promise<RustTranscriptEvent[]> =>
  call("transcript_list_recent_orphans", { limit });

export const transcriptAddDeadLetter = (
  input: AddDeadLetterInput
): Promise<RustDeadLetterAudio> =>
  call("transcript_add_dead_letter", { input });

export const transcriptListDeadLetters = (
  limit?: number
): Promise<RustDeadLetterAudio[]> =>
  call("transcript_list_dead_letters", { limit });

export const transcriptPruneOrphans = (): Promise<PruneOrphansResult> =>
  call("transcript_prune_orphans");

export const transcriptCountEvents = (): Promise<number> =>
  call("transcript_count_events");
