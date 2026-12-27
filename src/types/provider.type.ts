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
    protocol?: "deepgram" | "elevenlabs" | "openai" | "assemblyai" | "gemini" | "sarvam";
    /** Custom STT: the provider natively auto-detects language / code-switches. */
    autoDetectLanguage?: boolean;
  };
}
