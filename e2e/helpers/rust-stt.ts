/**
 * Typed wrappers for the STT01 Tauri commands (`src-tauri/src/stt_commands.rs`).
 * Kept separate from helpers/rust.ts so AI-gateway wrappers can evolve without
 * conflicts.
 */
import { invoke } from "./app.ts";

export type SttResult =
  | { status: "ok"; text: string }
  | { status: "empty" }
  | { status: "error"; message: string };

export interface SttBatchProfileInput {
  url: string;
  apiKey?: string;
  model?: string;
  authType?: string;
  authHeader?: string;
  authPrefix?: string;
  queryParams?: string;
  extraHeaders?: string;
  bodyType?: string;
  audioField?: string;
  extraFields?: string;
  jsonTemplate?: string;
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
  endpointUrl?: string;
}

export interface SttStreamDraft {
  providerId?: string;
  protocol?: string;
  baseUrl: string;
  apiKey?: string;
  model: string;
  language?: string;
  prompt?: string;
  keywords?: string[];
  custom?: Record<string, unknown>;
}

export interface SttBatchOutcome {
  result: SttResult;
  latencyMs: number;
}

export interface StreamTestOutcome {
  supported: boolean;
  message: string;
}

export interface SttProviderSaveInput {
  id: string;
  name: string;
  profile: SttBatchProfileInput;
  stream?: SttStreamDraft;
  autoDetectLanguage?: boolean;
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

export interface ConfigureSttStreamingArgs {
  config?: unknown | null;
  channel: string;
  providerId?: string | null;
  variables?: Record<string, string> | null;
  draft?: SttStreamDraft | null;
}

export const sttTranscribeBatch = (
  request: SttBatchRequest
): Promise<SttResult> =>
  invoke<SttResult>("stt_transcribe_batch", { request });

export const sttCancelBatch = (requestId: string): Promise<boolean> =>
  invoke<boolean>("stt_cancel_batch", { requestId });

export const sttTestBatchDraft = (input: {
  profile: SttBatchProfileInput;
  audioBase64: string;
  fileName?: string;
}): Promise<SttBatchOutcome> =>
  invoke<SttBatchOutcome>("stt_test_batch_draft", { input });

export const sttTestBatchSaved = (
  providerId: string,
  audioBase64: string,
  fileName?: string
): Promise<SttBatchOutcome> =>
  invoke<SttBatchOutcome>("stt_test_batch_saved", {
    providerId,
    audioBase64,
    fileName,
  });

export const sttTestStreamDraft = (
  draft: SttStreamDraft
): Promise<StreamTestOutcome> =>
  invoke<StreamTestOutcome>("stt_test_stream_draft", { draft });

export const sttTestStreamSaved = (
  providerId: string
): Promise<StreamTestOutcome> =>
  invoke<StreamTestOutcome>("stt_test_stream_saved", { providerId });

export const sttImportLegacy = (
  payload: LegacySttImport
): Promise<LegacySttReport> =>
  invoke<LegacySttReport>("stt_import_legacy", { payload });

export const sttProviderSave = (
  input: SttProviderSaveInput
): Promise<void> => invoke<void>("stt_provider_save", { input });

export const configureSttStreaming = (
  args: ConfigureSttStreamingArgs
): Promise<void> => invoke<void>("configure_stt_streaming", { ...args });

export const sttClearLegacyImportMarker = (): Promise<void> =>
  invoke<void>("stt_clear_legacy_import_marker");
