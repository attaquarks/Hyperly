/**
 * Built-in speech-to-text providers.
 *
 * Contract notes (Phase 4 R4, issue #17):
 *
 * - `curl` is parsed with curl2json. In a form (`-F`) provider, the field whose
 *   value is exactly `{{AUDIO}}` is the one that receives the audio blob —
 *   `file` for Groq. It must not be sent as the literal placeholder text.
 * - `responseContentPath` is matched against the JSON body **case-sensitively**
 *   (`getByPath`), so a provider that answers `DisplayText`-style capitalised
 *   keys must keep them capitalised.
 *
 * STREAMING-ONLY PROVIDERS (deepgram-stt, elevenlabs-stt, openai-whisper,
 * assemblyai-stt, gemini-stt):
 *
 *   These five speak a realtime WebSocket protocol implemented in the
 *   `streaming-stt` crate. Batch (single-request) transcription is DISABLED for
 *   them — `buildSttRequest` answers with an explicit "uses streaming
 *   transcription only" error instead of a curl. Their `curl` below is still
 *   required because the provider record carries the endpoint origin used to
 *   derive the WebSocket URL (`resolveSttStreamConfig` reads the origin), and
 *   because the dashboard lists every built-in from this array.
 *
 * BATCH-ONLY PROVIDER (groq):
 *
 *   Groq Whisper has no streaming adapter; it is transcribed with one multipart
 *   POST whose `response_format=text` body IS the transcript.
 *
 * Note (D9): Speechmatics and Rev.ai used to be listed here. They are
 * asynchronous job APIs — a single request answers with a job id, never with
 * text — so they could never work in this app, which makes exactly one
 * non-polling request (`fetchSTT`). They were removed rather than left to
 * exist only to fail (implementing polling is deliberately out of scope).
 * Azure, IBM Watson and Google Cloud were removed later: the product's STT
 * surface is the streaming providers above plus Groq Whisper.
 */
export const SPEECH_TO_TEXT_PROVIDERS = [
  {
    id: "deepgram-stt",
    name: "Deepgram",
    curl: `curl -X POST "https://api.deepgram.com/v1/listen" \\
      -H "Authorization: TOKEN {{API_KEY}}" \\
      -H "Content-Type: audio/wav" \\
      --data-binary {{AUDIO}}`,
    responseContentPath: "results.channels[0].alternatives[0].transcript",
    streaming: false,
  },
  {
    id: "elevenlabs-stt",
    name: "ElevenLabs",
    curl: `curl -X POST "https://api.elevenlabs.io/v1/speech-to-text" \\
      -H "xi-api-key: {{API_KEY}}" \\
      -F "file={{AUDIO}}" \\
      -F "model_id={{MODEL}}"`,
    responseContentPath: "text",
    streaming: false,
  },
  {
    id: "openai-whisper",
    name: "OpenAI",
    curl: `curl -X POST "https://api.openai.com/v1/audio/transcriptions" \\
      -H "Authorization: Bearer {{API_KEY}}" \\
      -F "file={{AUDIO}}" \\
      -F "model={{MODEL}}"`,
    responseContentPath: "text",
    streaming: false,
  },
  {
    id: "assemblyai-stt",
    name: "AssemblyAI",
    curl: `curl -X POST "https://streaming.assemblyai.com/v3/ws" \\
      -H "Authorization: {{API_KEY}}"`,
    responseContentPath: "transcript",
    streaming: false,
  },
  {
    id: "gemini-stt",
    name: "Gemini Live",
    curl: `curl -X POST "https://generativelanguage.googleapis.com/v1beta/models" \\
      -H "x-goog-api-key: {{API_KEY}}" \\
      -H "Content-Type: application/json" \\
      -d '{"model":"{{MODEL}}"}'`,
    responseContentPath: "text",
    streaming: false,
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
