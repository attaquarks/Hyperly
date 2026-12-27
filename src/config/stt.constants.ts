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
 */
export const SPEECH_TO_TEXT_PROVIDERS = [
  {
    id: "deepgram-stt",
    name: "Deepgram",
    curl: "",
    streamingBaseUrl: "https://api.deepgram.com",
    responseContentPath: "",
    streaming: true,
  },
  {
    id: "elevenlabs-stt",
    name: "ElevenLabs",
    curl: "",
    streamingBaseUrl: "https://api.elevenlabs.io",
    responseContentPath: "",
    streaming: true,
  },
  {
    id: "openai-whisper",
    name: "OpenAI",
    curl: "",
    streamingBaseUrl: "https://api.openai.com",
    responseContentPath: "",
    streaming: true,
  },
  {
    id: "assemblyai-stt",
    name: "AssemblyAI",
    curl: "",
    streamingBaseUrl: "https://streaming.assemblyai.com",
    responseContentPath: "",
    streaming: true,
  },
  {
    id: "gemini-stt",
    name: "Gemini Live",
    curl: "",
    streamingBaseUrl: "https://generativelanguage.googleapis.com",
    responseContentPath: "",
    streaming: true,
  },
  {
    id: "sarvam-stt",
    name: "Sarvam AI",
    curl: "",
    streamingBaseUrl: "https://api.sarvam.ai",
    responseContentPath: "",
    streaming: true,
  },
  {
    id: "groq",
    name: "Groq Whisper",
    curl: `curl -X POST https://api.groq.com/openai/v1/audio/transcriptions \\
      -H "Authorization: bearer {{API_KEY}}" \\
      -F "file={{AUDIO}}" \\
      -F model={{MODEL}} \\
      -F "language={{LANGUAGE}}" \\
      -F "prompt={{PROMPT}}" \\
      -F temperature=0 \\
      -F response_format=text`,
    responseContentPath: "text",
    streaming: false,
  },
];
