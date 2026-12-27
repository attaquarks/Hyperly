import sttRegistryData from "../../src-tauri/shared/stt-providers.json" with { type: "json" };

/**
 * Built-in speech-to-text providers.
 *
 * The six streaming providers (deepgram-stt, elevenlabs-stt, openai-whisper,
 * assemblyai-stt, gemini-stt, sarvam-stt) have NO batch endpoint: their only
 * transport is the realtime WebSocket engine in `streaming-stt`, addressed by
 * `streamingBaseUrl`. The `curl` field is intentionally empty for them.
 *
 * Groq Whisper is the only batch provider: its single multipart POST
 * (`response_format=text`) is its only endpoint, and it has no streaming
 * adapter.
 *
 * Data lives in `src-tauri/shared/stt-providers.json` so Rust and TypeScript
 * read the same registry.
 */
export interface SpeechToTextProvider {
  id: string;
  name: string;
  curl: string;
  streamingBaseUrl?: string;
  responseContentPath: string;
  streaming: boolean;
}

export const SPEECH_TO_TEXT_PROVIDERS: SpeechToTextProvider[] =
  sttRegistryData.providers as SpeechToTextProvider[];
