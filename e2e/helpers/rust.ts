/**
 * Typed Tauri-command wrappers for the Rust-owned SQLite repositories (F03/F04).
 *
 * Specs drive the real app through `invoke` from `helpers/app.ts`; these
 * wrappers pin the exact command names in `src-tauri/src/db/commands.rs` and
 * the camelCase DTO shapes returned by Rust. No local SQL/network is involved.
 */
import { invoke } from "./app.ts";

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

export interface SettingsSnapshot {
  values: Record<string, unknown>;
}

export interface LegacyStateImport {
  entries: Record<string, string>;
}

export interface SettingsLegacyImportReport {
  version: number;
  alreadyImported: boolean;
  imported: string[];
  skipped: string[];
}

// ---------------------------------------------------------------------------
// System prompts
// ---------------------------------------------------------------------------

export const systemPromptsList = (): Promise<RustSystemPrompt[]> =>
  invoke<RustSystemPrompt[]>("system_prompts_list");

export const systemPromptsGet = (
  id: number
): Promise<RustSystemPrompt | null> =>
  invoke<RustSystemPrompt | null>("system_prompts_get", { id });

export const systemPromptsCreate = (
  input: SystemPromptInput
): Promise<RustSystemPrompt> =>
  invoke<RustSystemPrompt>("system_prompts_create", { input });

export const systemPromptsUpdate = (
  id: number,
  input: UpdateSystemPromptInput
): Promise<RustSystemPrompt> =>
  invoke<RustSystemPrompt>("system_prompts_update", { id, input });

export const systemPromptsDelete = (id: number): Promise<void> =>
  invoke<void>("system_prompts_delete", { id });

// ---------------------------------------------------------------------------
// Conversations + messages
// ---------------------------------------------------------------------------

export const conversationsList = (): Promise<RustConversation[]> =>
  invoke<RustConversation[]>("conversations_list");

export const conversationsGet = (
  id: string
): Promise<RustConversation | null> =>
  invoke<RustConversation | null>("conversations_get", { id });

export const conversationsCreate = (
  conversation: RustConversation
): Promise<RustConversation> =>
  invoke<RustConversation>("conversations_create", { conversation });

export const conversationsUpdate = (
  conversation: RustConversation
): Promise<RustConversation> =>
  invoke<RustConversation>("conversations_update", { conversation });

export const conversationsSave = (
  conversation: RustConversation
): Promise<RustConversation> =>
  invoke<RustConversation>("conversations_save", { conversation });

export const conversationsDelete = (id: string): Promise<boolean> =>
  invoke<boolean>("conversations_delete", { id });

export const conversationsDeleteAll = (): Promise<void> =>
  invoke<void>("conversations_delete_all");

export const conversationsImportLegacy = (
  conversations: RustConversation[]
): Promise<LegacyImportReport> =>
  invoke<LegacyImportReport>("conversations_import_legacy", {
    conversations,
  });

// ---------------------------------------------------------------------------
// Transcript events + dead-letter audio
// ---------------------------------------------------------------------------

export const transcriptAddEvent = (
  input: AddTranscriptEventInput
): Promise<RustTranscriptEvent> =>
  invoke<RustTranscriptEvent>("transcript_add_event", { input });

export const transcriptListEvents = (
  conversationId: string,
  limit?: number
): Promise<RustTranscriptEvent[]> =>
  invoke<RustTranscriptEvent[]>("transcript_list_events", {
    conversationId,
    limit,
  });

export const transcriptListRecentOrphans = (
  limit?: number
): Promise<RustTranscriptEvent[]> =>
  invoke<RustTranscriptEvent[]>("transcript_list_recent_orphans", { limit });

export const transcriptAddDeadLetter = (
  input: AddDeadLetterInput
): Promise<RustDeadLetterAudio> =>
  invoke<RustDeadLetterAudio>("transcript_add_dead_letter", { input });

export const transcriptListDeadLetters = (
  limit?: number
): Promise<RustDeadLetterAudio[]> =>
  invoke<RustDeadLetterAudio[]>("transcript_list_dead_letters", { limit });

export const transcriptPruneOrphans = (): Promise<PruneOrphansResult> =>
  invoke<PruneOrphansResult>("transcript_prune_orphans");

export const transcriptCountEvents = (): Promise<number> =>
  invoke<number>("transcript_count_events");

// ---------------------------------------------------------------------------
// Settings store + legacy state import (F06)
// ---------------------------------------------------------------------------

export const settingsGetAll = (): Promise<SettingsSnapshot> =>
  invoke<SettingsSnapshot>("settings_get_all");

export const settingsSet = (
  key: string,
  value: unknown
): Promise<SettingsSnapshot> =>
  invoke<SettingsSnapshot>("settings_set", { key, value });

export const settingsReset = (key: string): Promise<SettingsSnapshot> =>
  invoke<SettingsSnapshot>("settings_reset", { key });

export const settingsClearDeadLetterAudio = (): Promise<number> =>
  invoke<number>("settings_clear_dead_letter_audio");

export const stateImportLegacy = (
  entries: Record<string, string>
): Promise<SettingsLegacyImportReport> => {
  const payload: LegacyStateImport = { entries };
  return invoke<SettingsLegacyImportReport>("state_import_legacy", {
    payload,
  });
};

export const syncMicConsent = (): Promise<boolean> =>
  invoke<boolean>("sync_mic_consent");

export const openConversationInOverlay = (
  conversationId: string
): Promise<void> =>
  invoke<void>("open_conversation_in_overlay", { conversationId });

export const openExternalUrl = (url: string): Promise<void> =>
  invoke<void>("open_external_url", { url });

// ---------------------------------------------------------------------------
// OCR01 screen OCR + shortcut/overlay inspection
// ---------------------------------------------------------------------------

export interface RustOcrScanResult {
  text: string;
  width: number;
  height: number;
  lineCount: number;
  engine: string;
}

export interface OverlaySurfaceState {
  visible: boolean;
  focused: boolean;
}

export const ocrScanScreen = (): Promise<RustOcrScanResult> =>
  invoke<RustOcrScanResult>("ocr_scan_screen");

export const getRegisteredShortcuts = (): Promise<Record<string, string>> =>
  invoke<Record<string, string>>("get_registered_shortcuts");

export const overlaySurfaceState = (): Promise<OverlaySurfaceState> =>
  invoke<OverlaySurfaceState>("overlay_surface_state");

// ---------------------------------------------------------------------------
// Provider store + secrets (AI01)
// ---------------------------------------------------------------------------

export interface ProviderTemplate {
  method: string;
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
  responseContentPath?: string | null;
  streaming?: boolean;
}

export interface ProviderSummary {
  id: string;
  kind: string;
  name: string;
  isCustom: boolean;
  supportsImages: boolean | null;
  streaming: boolean;
  needsReentry: boolean;
  hasSecret: boolean;
  secretMask: string | null;
}

export interface ProviderDetail extends ProviderSummary {
  template: ProviderTemplate | null;
  variables: Record<string, string>;
}

export interface ProviderSaveInput {
  id: string;
  kind: string;
  name: string;
  template?: ProviderTemplate | null;
  variables: Record<string, string>;
  supportsImages?: boolean | null;
  streaming: boolean;
  apiKey?: string | null;
}

export interface LegacyAiImport {
  customAiProviders?: string | null;
  aiProviderVariables?: string | null;
  selectedAiProvider?: string | null;
}

export interface LegacyAiReport {
  version: number;
  alreadyImported: boolean;
  imported: string[];
  skipped: string[];
  needsReentry: string[];
}

export const providerList = (): Promise<ProviderSummary[]> =>
  invoke<ProviderSummary[]>("provider_list");

export const providerGet = (id: string): Promise<ProviderDetail | null> =>
  invoke<ProviderDetail | null>("provider_get", { id });

export const providerSave = (
  input: ProviderSaveInput
): Promise<ProviderSummary> =>
  invoke<ProviderSummary>("provider_save", { input });

export const providerDelete = (id: string): Promise<void> =>
  invoke<void>("provider_delete", { id });

export const providerCopySecret = (id: string): Promise<boolean> =>
  invoke<boolean>("provider_copy_secret", { id });

export const providerImportLegacy = (
  payload: LegacyAiImport
): Promise<LegacyAiReport> =>
  invoke<LegacyAiReport>("provider_import_legacy", { payload });
