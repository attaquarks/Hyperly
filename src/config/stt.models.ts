import {
  ASSEMBLYAI_STREAMING_LANGUAGES,
  DEEPGRAM_NOVA2_LANGUAGES,
  DEEPGRAM_NOVA3_MONOLINGUAL_LANGUAGES,
  ELEVENLABS_LANGUAGES,
  GEMINI_LIVE_LANGUAGES,
  WHISPER_LANGUAGES,
} from "./stt.languages.ts";

/** The product exposes exactly two language modes: native auto-detect or one
 * fixed language. Multilingual/hint configuration was removed — every provider
 * auto-detects natively. */
export type SttLanguageMode = "auto" | "single";

/**
 * "tested" = a Hyperly guard/integration test exercises this path,
 * "documented" = stated in official provider docs but not proven end-to-end,
 * "unsupported" = not documented or not implemented. Unknown is always
 * represented as unsupported — never advertised as supported.
 */
export type SttCapabilityStatus = "tested" | "documented" | "unsupported";
export interface SttCapability {
  status: SttCapabilityStatus;
  note?: string;
}

export interface SttModelCapabilities {
  languageDetection: SttCapability;
  multilingualTranscription: SttCapability;
  codeSwitching: SttCapability;
  urdu: SttCapability;
  nativeScript: SttCapability;
  streaming: SttCapability;
  interimResults: SttCapability;
  diarization: SttCapability;
  wordTimestamps: SttCapability;
}

/**
 * Where a streaming adapter has actually been proven. Capability statuses and
 * the matrix the UI renders are derived from this, so nothing is advertised as
 * live-verified without a recorded verification:
 *
 * - `handshake`: the WebSocket upgrade (URL + auth) matches the provider docs.
 * - `protocolTests`: Hyperly's protocol-level tests exercise this wire schema
 *   (the Rust `streaming-stt` mock-socket tests).
 * - `liveAudio`: a real round-trip against the provider's live endpoint was
 *   performed (only ElevenLabs Scribe v3 so far).
 */
export interface SttStreamingVerification {
  handshake: boolean;
  protocolTests: boolean;
  liveAudio: boolean;
  note?: string;
}

export interface SttAdvancedParam {
  key: string;
  label: string;
  description: string;
  kind: "text" | "select";
  placeholder?: string;
  options?: { label: string; value: string }[];
}

export interface SttModelDefinition {
  id: string;
  providerId: string;
  label: string;
  legacy?: boolean;
  deprecationNote?: string;
  languages: readonly string[];
  languageModes: SttLanguageMode[];
  defaultMode: SttLanguageMode;
  defaultLanguage?: string;
  languageListVerified: boolean;
  languageNote?: string;
  /** WebSocket protocol adapter implemented in `streaming-stt`. */
  streamingProtocol?: "deepgram" | "elevenlabs" | "openai" | "assemblyai" | "gemini";
  /** Model id used by the streaming API when it differs from the batch model. */
  streamingModelId?: string;
  /** What has actually been verified for this model's streaming adapter. */
  streamingVerification?: SttStreamingVerification;
  capabilities: SttModelCapabilities;
  advancedParams?: SttAdvancedParam[];
  note?: string;
}

export interface SttProviderDefinition {
  providerId: string;
  displayName: string;
  defaultModelId: string;
  models: SttModelDefinition[];
  visibleCredentialVariables: string[];
}

export const STT_VARIABLE_KEYS = {
  model: "model",
  languageMode: "stt_language_mode",
  language: "stt_language",
} as const;

/**
 * Variables from the removed multilingual/hint UI. They are silently ignored
 * during validation (no error for a stale saved value) and are never emitted
 * into a request.
 */
export const LEGACY_IGNORED_KEYS = [
  "stt_language_hints",
  "stt_multilingual_mode",
] as const;

const cap = (status: SttCapabilityStatus, note?: string): SttCapability =>
  note ? { status, note } : { status };

const baseCapabilities = (): SttModelCapabilities => ({
  languageDetection: cap("unsupported"),
  multilingualTranscription: cap("unsupported"),
  codeSwitching: cap("unsupported"),
  urdu: cap("unsupported"),
  nativeScript: cap("unsupported"),
  streaming: cap("unsupported"),
  interimResults: cap("unsupported"),
  diarization: cap("unsupported"),
  wordTimestamps: cap("unsupported"),
});

const whisper = WHISPER_LANGUAGES as readonly string[];
const eleven = ELEVENLABS_LANGUAGES as readonly string[];
const assemblyai = ASSEMBLYAI_STREAMING_LANGUAGES as readonly string[];
const geminiLive = GEMINI_LIVE_LANGUAGES as readonly string[];
const nova3Mono = DEEPGRAM_NOVA3_MONOLINGUAL_LANGUAGES as readonly string[];
const nova2Mono = DEEPGRAM_NOVA2_LANGUAGES as readonly string[];

const PROMPT_PARAM = (description: string, placeholder: string): SttAdvancedParam => ({
  key: "stt_prompt",
  label: "Transcription prompt",
  description,
  kind: "text",
  placeholder,
});

const KEYWORDS_PARAM = (): SttAdvancedParam => ({
  key: "stt_keywords",
  label: "Keywords",
  description: "Optional comma-separated literal terms expected in the audio.",
  kind: "text",
  placeholder: "e.g. Hyperly, AC-42, billing",
});

const deepgramModels: SttModelDefinition[] = [
  {
    id: "nova-3",
    providerId: "deepgram-stt",
    label: "Nova-3",
    streamingProtocol: "deepgram",
    languages: nova3Mono,
    languageModes: ["auto", "single"],
    defaultMode: "auto",
    defaultLanguage: "en",
    languageListVerified: true,
    languageNote:
      "Nova-3 monolingual supports Urdu (`ur`). Auto-detect sends Deepgram's `language=multi`, which covers 55 languages and does NOT include Urdu.",
    streamingVerification: {
      handshake: true,
      protocolTests: true,
      liveAudio: false,
      note: "WebSocket engine + mock-socket integration tests in `streaming-stt`. Live round-trip not performed (no credentials).",
    },
    capabilities: {
      ...baseCapabilities(),
      languageDetection: cap("documented", "`language=multi` auto-detects."),
      urdu: cap("documented", "Monolingual `ur` only — not in Nova-3's 55-language `multi` set."),
      nativeScript: cap("documented"),
      streaming: cap("tested", "WebSocket engine + mock integration tests in `streaming-stt`."),
      interimResults: cap("tested", "Interim/final lifecycle exercised by streaming tests."),
      diarization: cap("documented", "Batch `diarize`; not surfaced here."),
      wordTimestamps: cap("documented", "Word timings returned; not surfaced here."),
    },
    note: "Streaming only: the WebSocket listen protocol is the sole request path.",
  },
  {
    id: "nova-2",
    providerId: "deepgram-stt",
    label: "Nova-2",
    streamingProtocol: "deepgram",
    languages: nova2Mono,
    languageModes: ["auto", "single"],
    defaultMode: "auto",
    defaultLanguage: "en",
    languageListVerified: true,
    languageNote:
      "Nova-2 has no Urdu. Auto-detect relies on Deepgram's `language=multi`, documented for Nova-2 as English + Spanish only.",
    streamingVerification: {
      handshake: true,
      protocolTests: true,
      liveAudio: false,
      note: "Same Deepgram WebSocket engine as Nova-3; mock/protocol-tested only (no credentials).",
    },
    capabilities: {
      ...baseCapabilities(),
      languageDetection: cap("documented", "`language=multi`; Nova-2 documents English + Spanish for multi."),
      nativeScript: cap("documented"),
      streaming: cap("tested", "Same Deepgram WebSocket engine."),
      interimResults: cap("tested", "Interim/final lifecycle exercised by streaming tests."),
      diarization: cap("documented"),
      wordTimestamps: cap("documented"),
    },
    note: "Streaming only. Nova-2 does not document the same auto-detect coverage as Nova-3.",
  },
];

const elevenlabsModels: SttModelDefinition[] = [
  {
    id: "scribe_v3",
    providerId: "elevenlabs-stt",
    label: "Scribe v3 (recommended)",
    streamingProtocol: "elevenlabs",
    streamingModelId: "scribe_v3_live",
    languages: eleven,
    languageModes: ["auto", "single"],
    defaultMode: "auto",
    defaultLanguage: "en",
    languageListVerified: true,
    languageNote:
      "90+ languages including Urdu (`ur`). Scribe v2 published WER for Urdu is in the >25–50% tier; v3 claims lower WER but no per-language table is shown here.",
    streamingVerification: {
      handshake: true,
      protocolTests: true,
      liveAudio: true,
      note: "LIVE round-trip verified (TTS→STT): partials + committed transcript.",
    },
    capabilities: {
      ...baseCapabilities(),
      languageDetection: cap("documented", "Automatic when `language_code` is omitted."),
      urdu: cap("documented", "Urdu (urd) is in the supported list."),
      nativeScript: cap("documented", "Transcribes in the spoken language; no translation."),
      diarization: cap("documented", "`diarize` parameter; not surfaced here."),
      wordTimestamps: cap("documented", "Word timestamps available; not surfaced here."),
      streaming: cap("tested", "Realtime WebSocket adapter (`scribe_v3_live`): message_type/audio_base_64 chunks, commit_strategy=vad. LIVE round-trip verified (TTS→STT, partials + committed transcript)."),
      interimResults: cap("tested", "partial_transcript events drive live text; committed_transcript is final."),
    },
    advancedParams: [
      {
        key: "stt_numbers_format",
        label: "Numbers format",
        description: "Scribe v3 only: digits or words; omit to let the model choose.",
        kind: "select",
        options: [
          // Radix Select forbids empty-string item values — the "unset" state
          // is a sentinel the streaming config maps to omitting the parameter.
          { label: "Model chooses (default)", value: "model-chooses" },
          { label: "Digits", value: "digits" },
          { label: "Words", value: "words" },
        ],
      },
    ],
    note: "Streaming uses the Scribe v3 Live WebSocket (scribe_v3_live); batch requests are disabled.",
  },
  {
    id: "scribe_v2",
    providerId: "elevenlabs-stt",
    label: "Scribe v2 (legacy)",
    legacy: true,
    languages: eleven,
    languageModes: ["auto", "single"],
    defaultMode: "auto",
    defaultLanguage: "en",
    languageListVerified: true,
    capabilities: {
      ...baseCapabilities(),
      languageDetection: cap("documented"),
      urdu: cap("documented", "Supported; published WER tier is Moderate (>25–50%)."),
      nativeScript: cap("documented"),
      diarization: cap("documented"),
      wordTimestamps: cap("documented"),
    },
    note: "Legacy batch-only model: no streaming adapter, and batch requests are disabled for ElevenLabs.",
  },
];

const openaiModels: SttModelDefinition[] = [
  {
    id: "gpt-transcribe",
    providerId: "openai-whisper",
    label: "GPT-Transcribe (recommended)",
    streamingProtocol: "openai",
    streamingModelId: "gpt-live-transcribe",
    languages: whisper,
    languageModes: ["auto", "single"],
    defaultMode: "auto",
    defaultLanguage: "en",
    languageListVerified: false,
    languageNote:
      "OpenAI does not publish a per-model language list. `language` accepts ISO 639-1 codes and rejects unsupported ones; suggestions use Whisper's language set.",
    streamingVerification: {
      handshake: true,
      protocolTests: true,
      liveAudio: false,
      note: "Realtime adapter (`gpt-live-transcribe`) built per the official transcription guide: session.update shape, 24 kHz resample, client commit at the silence gate. Mock/protocol-tested only (no credentials).",
    },
    capabilities: {
      ...baseCapabilities(),
      languageDetection: cap("documented", "Response includes detected languages."),
      urdu: cap("documented", "ISO 639-1 `ur` fits the documented format; accuracy unverified per OpenAI (no published list)."),
      nativeScript: cap("documented", "Original language, no translation."),
      streaming: cap("documented", "Realtime WebSocket adapter (`gpt-live-transcribe`) built per the official transcription guide: session.update shape, 24 kHz resample, client commit at the silence gate. Schema unit-tested; NOT live-verified (no key)."),
      interimResults: cap("tested", "Realtime transcription delta events are accumulated per item."),
    },
    advancedParams: [
      PROMPT_PARAM("Optional context or spelling guidance.", "e.g. product names, domain terms"),
      KEYWORDS_PARAM(),
    ],
    note: "Streaming uses the Realtime WebSocket with gpt-live-transcribe; batch requests are disabled.",
  },
  {
    id: "whisper-1",
    providerId: "openai-whisper",
    label: "Whisper-1 (legacy)",
    legacy: true,
    deprecationNote: "Deprecated by OpenAI; shutdown scheduled February 26, 2027.",
    languages: whisper,
    languageModes: ["auto", "single"],
    defaultMode: "auto",
    defaultLanguage: "en",
    languageListVerified: true,
    capabilities: {
      ...baseCapabilities(),
      languageDetection: cap("documented", "Whisper auto-detects when `language` is omitted."),
      urdu: cap("documented", "Urdu (`ur`) is in the Whisper language list; accuracy varies."),
      nativeScript: cap("documented"),
      wordTimestamps: cap("documented", "`verbose_json` + word granularities; not surfaced here."),
    },
    advancedParams: [PROMPT_PARAM("Optional prompt (limit: 224 tokens).", "Optional spelling/context hint")],
    note: "OpenAI does not support streaming for whisper-1, and batch requests are disabled.",
  },
];

const assemblyaiModels: SttModelDefinition[] = [
  {
    id: "assemblyai-stt-3-7-realtime-agent",
    providerId: "assemblyai-stt",
    label: "Universal 3.7 Realtime Agent (recommended)",
    streamingProtocol: "assemblyai",
    languages: assemblyai,
    languageModes: ["auto", "single"],
    defaultMode: "auto",
    defaultLanguage: "en",
    languageListVerified: true,
    languageNote:
      "32 streaming languages (bare ISO 639-1 codes) including Urdu (`ur`). No batch API is used.",
    streamingVerification: {
      handshake: true,
      protocolTests: true,
      liveAudio: false,
      note: "v3 WebSocket: `Authorization: <key>` without Bearer, raw binary PCM s16le, `ForceEndpoint` on commit. Mock/protocol-tested only (no credentials).",
    },
    capabilities: {
      ...baseCapabilities(),
      languageDetection: cap("documented", "`language_detection=true` in the streaming URL; server reports `language_code`."),
      urdu: cap("documented", "Urdu (`ur`) is in the streaming language table."),
      nativeScript: cap("documented"),
      streaming: cap("documented", "v3 WebSocket adapter (streaming.assemblyai.com/v3/ws). Mock/protocol-tested; NOT live-verified (no key)."),
      interimResults: cap("tested", "`Turn` events with `end_of_turn=false` drive live text; `end_of_turn=true` is final."),
    },
    note: "Streaming only (AssemblyAI realtime agent model).",
  },
  {
    id: "assemblyai-stt-3-7-realtime",
    providerId: "assemblyai-stt",
    label: "Universal 3.7 Realtime",
    streamingProtocol: "assemblyai",
    languages: assemblyai,
    languageModes: ["auto", "single"],
    defaultMode: "auto",
    defaultLanguage: "en",
    languageListVerified: true,
    languageNote: "32 streaming languages including Urdu (`ur`).",
    streamingVerification: {
      handshake: true,
      protocolTests: true,
      liveAudio: false,
      note: "Same v3 WebSocket adapter as the realtime-agent model; mock/protocol-tested only (no credentials).",
    },
    capabilities: {
      ...baseCapabilities(),
      languageDetection: cap("documented", "`language_detection=true` in the streaming URL."),
      urdu: cap("documented", "Urdu (`ur`) is in the streaming language table."),
      nativeScript: cap("documented"),
      streaming: cap("documented", "v3 WebSocket adapter. Mock/protocol-tested; NOT live-verified (no key)."),
      interimResults: cap("tested", "`Turn` events drive live/final text."),
    },
    note: "Streaming only.",
  },
  {
    id: "universal-3-6-pro",
    providerId: "assemblyai-stt",
    label: "Universal 3.6 Pro",
    streamingProtocol: "assemblyai",
    languages: assemblyai,
    languageModes: ["auto", "single"],
    defaultMode: "auto",
    defaultLanguage: "en",
    languageListVerified: true,
    languageNote: "32 streaming languages including Urdu (`ur`).",
    streamingVerification: {
      handshake: true,
      protocolTests: true,
      liveAudio: false,
      note: "Same v3 WebSocket adapter; mock/protocol-tested only (no credentials).",
    },
    capabilities: {
      ...baseCapabilities(),
      languageDetection: cap("documented", "`language_detection=true` in the streaming URL."),
      urdu: cap("documented", "Urdu (`ur`) is in the streaming language table."),
      nativeScript: cap("documented"),
      streaming: cap("documented", "v3 WebSocket adapter. Mock/protocol-tested; NOT live-verified (no key)."),
      interimResults: cap("tested", "`Turn` events drive live/final text."),
    },
    note: "Streaming only.",
  },
];

const geminiModels: SttModelDefinition[] = [
  {
    id: "gemini-transcribe-live-1",
    providerId: "gemini-stt",
    label: "Gemini Transcribe Live 1",
    streamingProtocol: "gemini",
    languages: geminiLive,
    languageModes: ["auto", "single"],
    defaultMode: "auto",
    defaultLanguage: "en-US",
    languageListVerified: true,
    languageNote:
      "82 BCP-47 locales exactly as Gemini's Live API documents them. Urdu is not among them, so it is not offered.",
    streamingVerification: {
      handshake: true,
      protocolTests: true,
      liveAudio: false,
      note: "BidiGenerateContent: `setup` frame gated on `setupComplete`, base64 PCM16 16 kHz text frames. Mock/protocol-tested only (no credentials).",
    },
    capabilities: {
      ...baseCapabilities(),
      languageDetection: cap("documented", "An empty `languageCodes` list means native auto-detection."),
      nativeScript: cap("documented"),
      streaming: cap("documented", "Gemini Live BidiGenerateContent adapter (setup/gated audio, interim + final input transcription). Mock/protocol-tested; NOT live-verified (no key)."),
      interimResults: cap("tested", "`interimInputTranscription` drives live text; `inputTranscription` is final."),
    },
    note: "Streaming only (Gemini Live BidiGenerateContent).",
  },
];

const groqModels: SttModelDefinition[] = [
  "whisper-large-v3-turbo",
  "whisper-large-v3",
].map(
  (id): SttModelDefinition => ({
    id,
    providerId: "groq",
    label:
      id === "whisper-large-v3-turbo"
        ? "whisper-large-v3-turbo (default)"
        : "whisper-large-v3 (accuracy)",
    languages: whisper,
    languageModes: ["auto", "single"],
    defaultMode: "auto",
    defaultLanguage: "en",
    languageListVerified: false,
    languageNote:
      "Groq documents ISO 639-1 codes for the optional `language` parameter; suggestions use Whisper's language set.",
    capabilities: {
      ...baseCapabilities(),
      languageDetection: cap("documented", "`language` is optional; Whisper auto-detects when omitted."),
      urdu: cap("documented", "Whisper language set includes `ur`; accuracy varies."),
      nativeScript: cap("documented", "Whisper transcribes in the source language."),
      wordTimestamps: cap("documented", "`verbose_json` + granularities; not surfaced here."),
    },
    advancedParams: [
      PROMPT_PARAM("Optional hint to guide spelling or style (limit: 224 tokens).", "Optional spelling/context hint"),
    ],
    note:
      id === "whisper-large-v3-turbo"
        ? "Transcription only. Batch only."
        : "Transcription and translation endpoint. Batch only.",
  })
);

export const STT_PROVIDER_DEFINITIONS: SttProviderDefinition[] = [
  { providerId: "deepgram-stt", displayName: "Deepgram", defaultModelId: "nova-3", models: deepgramModels, visibleCredentialVariables: [] },
  { providerId: "elevenlabs-stt", displayName: "ElevenLabs", defaultModelId: "scribe_v3", models: elevenlabsModels, visibleCredentialVariables: [] },
  { providerId: "openai-whisper", displayName: "OpenAI", defaultModelId: "gpt-transcribe", models: openaiModels, visibleCredentialVariables: [] },
  { providerId: "assemblyai-stt", displayName: "AssemblyAI", defaultModelId: "assemblyai-stt-3-7-realtime-agent", models: assemblyaiModels, visibleCredentialVariables: [] },
  { providerId: "gemini-stt", displayName: "Gemini Live", defaultModelId: "gemini-transcribe-live-1", models: geminiModels, visibleCredentialVariables: [] },
  { providerId: "groq", displayName: "Groq Whisper", defaultModelId: "whisper-large-v3-turbo", models: groqModels, visibleCredentialVariables: [] },
];

export const getSttProviderDefinition = (
  providerId: string | undefined
): SttProviderDefinition | undefined =>
  providerId
    ? STT_PROVIDER_DEFINITIONS.find((p) => p.providerId === providerId)
    : undefined;

export const getSttModelDefinition = (
  providerId: string | undefined,
  modelId: string | undefined
): SttModelDefinition | undefined => {
  const provider = getSttProviderDefinition(providerId);
  if (!provider) return undefined;
  return provider.models.find((m) => m.id === modelId);
};

export const getDefaultSttModel = (
  providerId: string | undefined
): SttModelDefinition | undefined => {
  const provider = getSttProviderDefinition(providerId);
  return provider
    ? provider.models.find((m) => m.id === provider.defaultModelId) ?? provider.models[0]
    : undefined;
};

export const modelSupportsLanguage = (
  model: SttModelDefinition,
  code: string
): boolean => model.languages.includes(code);

export const modelSupportsMode = (
  model: SttModelDefinition,
  mode: string
): mode is SttLanguageMode =>
  (model.languageModes as string[]).includes(mode);

export const capabilitySupported = (capability: SttCapability): boolean =>
  capability.status !== "unsupported";
