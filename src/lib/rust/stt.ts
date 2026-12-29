/**
 * Typed Tauri-command wrappers for the Rust STT service (STT01/STT02).
 *
 * Callers use these wrappers instead of a WebView HTTP path (the plugin-HTTP
 * path was removed with the SEC01 final part 2 lockdown, ADR-0006): every STT
 * network request runs in Rust and secrets resolve from the origin-bound OS
 * keychain. The remaining STT02 slice 2b cutover (UI/hooks/context and the
 * saved-profile streaming runtime) is tracked as STT02/STT03 in
 * docs/rust-native-migration.
 */
import { invoke } from "@tauri-apps/api/core";

/** Typed transcription outcome mirrored from `hyperly_core::stt::SttResult`. */
export type SttResult =
  | { status: "ok"; text: string }
  | { status: "empty" }
  | { status: "error"; message: string };

/** UI-shaped custom batch profile (camelCase Rust `SttBatchProfileInput`). */
export interface SttBatchProfileInput {
  url?: string;
  apiKey?: string;
  model?: string;
  /** "header" | "query" | "none" | "basic" */
  authType?: string;
  authHeader?: string;
  authPrefix?: string;
  queryParams?: string;
  extraHeaders?: string;
  /** "multipart" | "binary" | "json" */
  bodyType?: string;
  audioField?: string;
  extraFields?: string;
  jsonTemplate?: string;
  /** "text" | "json" */
  responseType?: string;
  responseTextPath?: string;
  language?: string;
  prompt?: string;
}

export interface SttBatchRequest {
  requestId?: string;
  providerId?: string;
  variables?: Record<string, string>;
  apiKey?: string;
  custom?: SttBatchProfileInput;
  audioBase64: string;
  fileName?: string;
}

export interface SttBatchOutcome {
  result: SttResult;
  latencyMs: number;
}

/** Declarative wire profile for custom streaming STT providers. */
export interface SttCustomStreamConfig {
  url?: string;
  authType?: string;
  authHeader?: string;
  authPrefix?: string;
  queryParams?: string;
  extraHeaders?: string;
  audioEncoding?: string;
  sampleRate?: number;
  frameType?: string;
  audioTemplate?: string;
  initMessage?: string;
  initAfterMarker?: string;
  startMessage?: string;
  commitMessage?: string;
  waitForReady?: boolean;
  readyMarker?: string;
  partialAccumulate?: boolean;
  partialEventField?: string;
  partialEventValue?: string;
  partialTextPath?: string;
  finalEventField?: string;
  finalEventValue?: string;
  finalTextPath?: string;
  errorTextPath?: string;
}

export interface SttStreamDraft {
  providerId?: string;
  protocol?: string;
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  language?: string;
  prompt?: string;
  keywords?: string[];
  custom?: SttCustomStreamConfig | null;
}

export interface StreamTestOutcome {
  supported: boolean;
  message: string;
}

export interface SttProviderSaveInput {
  id: string;
  name: string;
  profile: SttBatchProfileInput;
  stream?: SttStreamDraft | null;
}

export interface LegacySttImport {
  customSpeechProviders?: string;
  sttProviderVariables?: string;
  selectedSttProvider?: string;
}

export interface LegacySttReport {
  version: number;
  alreadyImported: boolean;
  imported: string[];
  skipped: string[];
  needsReentry: string[];
}

export interface SttBatchTestDraft {
  profile: SttBatchProfileInput;
  audioBase64: string;
  fileName?: string;
}

export type SttStreamingChannel = "system" | "microphone";

/**
 * Legacy prebuilt streaming config accepted by `configure_stt_streaming`.
 * Mirrors `streaming_stt::SttStreamConfig` exactly: top-level fields are
 * snake_case (that struct has no `rename_all`), while its nested
 * `CustomStreamConfig` uses camelCase (`rename_all = "camelCase"`).
 */
export interface SttStreamConfig {
  base_url: string;
  api_key: string;
  model: string;
  protocol?: string | null;
  language?: string | null;
  language_hints?: string[];
  multilingual_mode?: boolean;
  prompt?: string | null;
  keywords?: string[];
  custom?: SttCustomStreamConfig | null;
}

export interface ConfigureSttStreamingArgs {
  config?: SttStreamConfig | null;
  channel: SttStreamingChannel | string;
  providerId?: string | null;
  variables?: Record<string, string> | null;
  draft?: SttStreamDraft | null;
}

export type SttInvoke = (
  command: string,
  args?: Record<string, unknown>
) => Promise<unknown>;

const call = async <T>(
  command: string,
  args?: Record<string, unknown>,
  invokeImpl?: SttInvoke
): Promise<T> => {
  try {
    const fn = invokeImpl ?? invoke;
    return (await fn(command, args)) as T;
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
// Batch transcription + cancellation
// ---------------------------------------------------------------------------

export const sttTranscribeBatch = (
  request: SttBatchRequest,
  invokeImpl?: SttInvoke
): Promise<SttResult> =>
  call("stt_transcribe_batch", { request }, invokeImpl);

export const sttCancelBatch = (
  requestId: string,
  invokeImpl?: SttInvoke
): Promise<boolean> => call("stt_cancel_batch", { requestId }, invokeImpl);

// ---------------------------------------------------------------------------
// Draft/saved batch tests
// ---------------------------------------------------------------------------

export const sttTestBatchDraft = (
  input: SttBatchTestDraft
): Promise<SttBatchOutcome> => call("stt_test_batch_draft", { input });

export const sttTestBatchSaved = (
  providerId: string,
  audioBase64: string,
  fileName?: string
): Promise<SttBatchOutcome> =>
  call("stt_test_batch_saved", { providerId, audioBase64, fileName });

// ---------------------------------------------------------------------------
// Streaming config + test bridges
// ---------------------------------------------------------------------------

export const configureSttStreaming = (
  args: ConfigureSttStreamingArgs
): Promise<void> => call("configure_stt_streaming", { ...args });

export const feedSttStreamingAudio = (
  channel: SttStreamingChannel | string,
  audioB64: string
): Promise<void> =>
  call("feed_stt_streaming_audio", { channel, audioB64 });

export const commitSttStreaming = (
  channel: SttStreamingChannel | string
): Promise<void> => call("commit_stt_streaming", { channel });

export const sttTestStreamDraft = (
  draft: SttStreamDraft
): Promise<StreamTestOutcome> => call("stt_test_stream_draft", { draft });

export const sttTestStreamSaved = (
  providerId: string
): Promise<StreamTestOutcome> =>
  call("stt_test_stream_saved", { providerId });

// ---------------------------------------------------------------------------
// Legacy import + provider profile persistence
// ---------------------------------------------------------------------------

export const sttImportLegacy = (
  payload: LegacySttImport
): Promise<LegacySttReport> => call("stt_import_legacy", { payload });

export const sttProviderSave = (
  input: SttProviderSaveInput
): Promise<void> => call("stt_provider_save", { input });

export const sttClearLegacyImportMarker = (): Promise<void> =>
  call("stt_clear_legacy_import_marker");
