export interface CustomSttStreamSettings {
  enabled: boolean;
  url: string;
  apiKey: string;
  model: string;
  authType: "header" | "query" | "none";
  authHeader: string;
  authPrefix: string;
  queryParams: string;
  extraHeaders: string;
  audioEncoding: "pcm_s16le";
  sampleRate: 16000 | 24000;
  frameType: "binary" | "json";
  audioTemplate: string;
  initMessage: string;
  initAfterMarker: string;
  startMessage: string;
  commitMessage: string;
  waitForReady: boolean;
  readyMarker: string;
  partialAccumulate: boolean;
  partialEventField: string;
  partialEventValue: string;
  partialTextPath: string;
  finalEventField: string;
  finalEventValue: string;
  finalTextPath: string;
  errorTextPath: string;
}

export interface CustomSttBatchSettings {
  enabled: boolean;
  url: string;
  apiKey: string;
  model: string;
  authType: "header" | "query" | "none" | "basic";
  authHeader: string;
  authPrefix: string;
  queryParams: string;
  extraHeaders: string;
  bodyType: "multipart" | "binary" | "json";
  audioField: string;
  extraFields: string;
  jsonTemplate: string;
  responseType: "text" | "json";
  responseTextPath: string;
}

export interface CustomSttSettings {
  autoDetectLanguage?: boolean;
  streaming?: CustomSttStreamSettings;
  batch?: CustomSttBatchSettings;
}

export interface TYPE_PROVIDER {
  id?: string;
  /** The user's display name for a BYOK provider — shown in the selection
   * list instead of a derived URL. */
  name?: string;
  streaming?: boolean;
  responseContentPath?: string;
  isCustom?: boolean;
  curl: string;
  /** Streaming STT providers: WebSocket endpoint origin (no batch curl). */
  streamingBaseUrl?: string;
  /** Explicit image/vision capability. When unset, the capability falls back
   * to the curl template's image slot and any saved per-model override. */
  supportsImages?: boolean;
  /** The simple-form values behind a BYOK provider, kept on the record so
   * the streaming-STT session (which needs base URL / key / model as plain
   * fields) can be started without parsing the generated template. */
  byok?: {
    baseUrl: string;
    apiKey: string;
    model: string;
    protocol?: "deepgram" | "elevenlabs" | "openai" | "assemblyai" | "gemini" | "sarvam" | "custom";
    /** Custom STT: the provider natively auto-detects language / code-switches. */
    autoDetectLanguage?: boolean;
  };
  /** Custom STT provider declarative streaming + batch profiles. */
  customStt?: CustomSttSettings;
  /** Rust provider-store metadata (masked only; never the raw key). */
  hasSecret?: boolean;
  secretMask?: string | null;
  needsReentry?: boolean;
  /** Selected-provider variables loaded from Rust (non-secret + mask). */
  sttVariables?: Record<string, string>;
}
