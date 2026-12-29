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

// ---------------------------------------------------------------------------
// AI gateway (AI02)
// ---------------------------------------------------------------------------

export interface ChatMessage {
  role: string;
  content: unknown;
}

export interface ChatRequest {
  providerId: string;
  variables?: Record<string, string>;
  baseSystemPrompt?: string;
  userText?: string;
  history?: ChatMessage[];
  images?: string[];
  rawSystemPrompt?: boolean;
  streaming?: boolean | null;
}

export type ChatEvent =
  | { type: "delta"; text: string }
  | { type: "done"; text: string }
  | { type: "error"; code: string; message: string };

export interface ProviderTestInput {
  providerId?: string;
  template?: ProviderTemplate;
  variables?: Record<string, string>;
  apiKey?: string;
}

export interface ModelListResult {
  models: string[];
}

export interface ByokTestResult {
  ok: boolean;
  models: string[];
  message: string;
}

export interface VisionProbeResult {
  status: "supported" | "unsupported" | "error";
  ok: boolean;
  message: string;
}

export interface ChatSession {
  requestId: string;
  key: string;
  events: () => Promise<ChatEvent[]>;
  waitFor: (
    predicate: (events: ChatEvent[]) => boolean,
    timeoutMs?: number
  ) => Promise<ChatEvent[]>;
  waitForTerminal: (timeoutMs?: number) => Promise<ChatEvent[]>;
  dispose: () => Promise<void>;
}

const gatewayBrowser = (): any => {
  const browser = (globalThis as { browser?: unknown }).browser;
  if (!browser) {
    throw new Error(
      "WebdriverIO browser global is not available in this context"
    );
  }
  return browser;
};

/**
 * Start a Rust gateway chat and collect its `Channel<ChatEvent>` messages.
 *
 * The channel is created inside the webview with Tauri's own
 * `transformCallback` and passed as the `__CHANNEL__:<id>` marker Tauri's
 * `Channel` argument deserializer expects.
 */
export const chatStart = async (
  request: ChatRequest
): Promise<ChatSession> => {
  const browser = gatewayBrowser();
  const key = `chat-${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 8)}`;
  const outcome = (await browser.execute(
    async (channelKey: string, payload: unknown) => {
      const w = window as unknown as {
        __TAURI_INTERNALS__: {
          invoke: (
            cmd: string,
            args?: Record<string, unknown>
          ) => Promise<unknown>;
          transformCallback: (cb: (raw: unknown) => void, once?: boolean) => number;
          unregisterCallback?: (id: number) => void;
        };
        __hyperlyE2eChatChannels?: Record<
          string,
          {
            events: Array<{ index: number; message: unknown }>;
            ended: boolean;
            callbackId: number;
          }
        >;
      };
      const channels = (w.__hyperlyE2eChatChannels ??= {});
      const record = {
        events: [] as Array<{ index: number; message: unknown }>,
        ended: false,
        callbackId: 0,
      };
      channels[channelKey] = record;
      record.callbackId = w.__TAURI_INTERNALS__.transformCallback(
        (raw: unknown) => {
          if (raw && typeof raw === "object" && "end" in raw) {
            record.ended = true;
            return;
          }
          const envelope =
            raw && typeof raw === "object"
              ? (raw as { index?: unknown; message?: unknown })
              : null;
          const index =
            envelope && typeof envelope.index === "number"
              ? envelope.index
              : record.events.length;
          const message =
            envelope && "message" in envelope ? envelope.message : raw;
          record.events.push({ index, message });
        }
      );
      try {
        const requestId = (await w.__TAURI_INTERNALS__.invoke("chat_start", {
          request: payload,
          onEvent: `__CHANNEL__:${record.callbackId}`,
        })) as string;
        return { ok: true as const, requestId };
      } catch (error) {
        delete channels[channelKey];
        try {
          w.__TAURI_INTERNALS__.unregisterCallback?.(record.callbackId);
        } catch {
          // Callback may already be gone after a page reload.
        }
        let parsed: unknown = error;
        if (typeof error === "string") {
          try {
            parsed = JSON.parse(error);
          } catch {
            parsed = error;
          }
        }
        const maybe = parsed as { code?: unknown; message?: unknown } | null;
        // Avoid a top-level `error` key: WebdriverIO treats it as a protocol error.
        return {
          ok: false as const,
          failure: {
            code:
              maybe && typeof maybe === "object" && "code" in maybe
                ? String(maybe.code)
                : undefined,
            message:
              maybe && typeof maybe === "object" && "message" in maybe
                ? String(maybe.message)
                : String(error),
          },
        };
      }
    },
    key,
    request
  )) as
    | { ok: true; requestId: string }
    | { ok: false; failure: { code?: string; message: string } };

  if (!outcome.ok) {
    const error = new Error(outcome.failure.message) as Error & {
      code?: string;
    };
    if (outcome.failure.code) error.code = outcome.failure.code;
    throw error;
  }

  const session: ChatSession = {
    requestId: outcome.requestId,
    key,
    async events() {
      return (await browser.execute((channelKey: string) => {
        const w = window as unknown as {
          __hyperlyE2eChatChannels?: Record<
            string,
            {
              events: Array<{ index: number; message: unknown }>;
              ended: boolean;
            }
          >;
        };
        const entries = w.__hyperlyE2eChatChannels?.[channelKey]?.events ?? [];
        return [...entries]
          .sort((a, b) => a.index - b.index)
          .map((entry) => entry.message) as unknown[];
      }, key)) as ChatEvent[];
    },
    async waitFor(predicate, timeoutMs = 30_000) {
      let latest: ChatEvent[] = [];
      await browser.waitUntil(
        async () => {
          latest = await session.events();
          return predicate(latest);
        },
        {
          timeout: timeoutMs,
          interval: 100,
          timeoutMsg: `chat channel ${key} did not reach the expected state; events=${JSON.stringify(
            latest
          )}`,
        }
      );
      return latest;
    },
    async waitForTerminal(timeoutMs = 30_000) {
      return session.waitFor(
        (events) =>
          events.some((event) => event.type === "done" || event.type === "error"),
        timeoutMs
      );
    },
    async dispose() {
      await browser.execute((channelKey: string) => {
        const w = window as unknown as {
          __TAURI_INTERNALS__?: {
            unregisterCallback?: (id: number) => void;
          };
          __hyperlyE2eChatChannels?: Record<
            string,
            { callbackId?: number }
          >;
        };
        const record = w.__hyperlyE2eChatChannels?.[channelKey];
        if (!record) return;
        try {
          if (record.callbackId !== undefined) {
            w.__TAURI_INTERNALS__?.unregisterCallback?.(record.callbackId);
          }
        } catch {
          // Callback may already be unregistered.
        }
        delete w.__hyperlyE2eChatChannels?.[channelKey];
      }, key);
    },
  };
  return session;
};

export const chatCancel = (requestId: string): Promise<boolean> =>
  invoke<boolean>("chat_cancel", { requestId });

export const modelsList = (providerId: string): Promise<ModelListResult> =>
  invoke<ModelListResult>("models_list", { providerId });

export const modelsListDraft = (
  input: ProviderTestInput
): Promise<ModelListResult> =>
  invoke<ModelListResult>("models_list_draft", { input });

export const providerTestDraft = (
  input: ProviderTestInput
): Promise<ByokTestResult> =>
  invoke<ByokTestResult>("provider_test_draft", { input });

export const providerTestSaved = (
  providerId: string
): Promise<ByokTestResult> =>
  invoke<ByokTestResult>("provider_test_saved", { providerId });

export const providerTestVisionDraft = (
  input: ProviderTestInput
): Promise<VisionProbeResult> =>
  invoke<VisionProbeResult>("provider_test_vision_draft", { input });

export const providerTestVisionSaved = (
  providerId: string
): Promise<VisionProbeResult> =>
  invoke<VisionProbeResult>("provider_test_vision_saved", { providerId });
