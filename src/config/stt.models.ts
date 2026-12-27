import {
  ASSEMBLYAI_STREAMING_LANGUAGES,
  DEEPGRAM_NOVA2_LANGUAGES,
  DEEPGRAM_NOVA3_MONOLINGUAL_LANGUAGES,
  ELEVENLABS_LANGUAGES,
  GEMINI_LIVE_LANGUAGES,
  SARVAM_LANGUAGES,
  WHISPER_LANGUAGES,
} from "./stt.languages.ts";

/** Exactly two product language modes: native auto-detect or one fixed language. */
export type SttLanguageMode = "auto" | "single";

/**
 * "tested" = a Hyperly guard/integration test exercises this path,
 * "documented" = stated in official provider docs,
 * "unsupported" = not documented or not implemented.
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
  /** Legacy model: shown with "(legacy)" in its label, but the id stays exact. */
  legacy?: boolean;
  languages: readonly string[];
  languageModes: SttLanguageMode[];
  defaultMode: SttLanguageMode;
  defaultLanguage?: string;
  languageListVerified?: boolean;
  languageNote?: string;
  /** WebSocket protocol adapter implemented in `streaming-stt`. */
  streamingProtocol?: "deepgram" | "elevenlabs" | "openai" | "assemblyai" | "gemini" | "sarvam";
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

/** Variables from the removed multilingual/hint UI — ignored, never emitted. */
export const LEGACY_IGNORED_KEYS = [
  "stt_language_hints",
  "stt_multilingual_mode",
] as const;

const cap = (status: SttCapabilityStatus, note?: string): SttCapability =>
  note ? { status, note } : { status };

const modelCapabilities = (options: {
  languages: readonly string[];
  auto: boolean;
  streaming: boolean;
}): SttModelCapabilities => ({
  languageDetection: cap(options.auto ? "documented" : "unsupported"),
  multilingualTranscription: cap(options.auto ? "documented" : "unsupported"),
  codeSwitching: cap(options.auto ? "documented" : "unsupported"),
  urdu: cap(
    options.languages.some((language) => language === "ur" || language.startsWith("ur-"))
      ? "documented"
      : "unsupported"
  ),
  nativeScript: cap("documented"),
  streaming: cap(options.streaming ? "documented" : "unsupported"),
  interimResults: cap(options.streaming ? "documented" : "unsupported"),
  diarization: cap("unsupported"),
  wordTimestamps: cap("documented"),
});

const whisper = WHISPER_LANGUAGES as readonly string[];
const eleven = ELEVENLABS_LANGUAGES as readonly string[];
const assemblyai = ASSEMBLYAI_STREAMING_LANGUAGES as readonly string[];
const assemblyaiLegacy = ["en", "es", "fr", "de", "it", "pt"] as const;
const geminiLive = GEMINI_LIVE_LANGUAGES as readonly string[];
const sarvam = SARVAM_LANGUAGES as readonly string[];
const nova3Mono = DEEPGRAM_NOVA3_MONOLINGUAL_LANGUAGES as readonly string[];
const nova2Mono = DEEPGRAM_NOVA2_LANGUAGES as readonly string[];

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
      "Auto-detect sends Deepgram's `language=multi` (55 languages, excludes Urdu). Urdu requires specific language `ur`.",
    capabilities: modelCapabilities({ languages: nova3Mono, auto: true, streaming: true }),
    note: "Streaming WebSocket only.",
  },
  {
    id: "nova-2",
    providerId: "deepgram-stt",
    label: "Nova-2 (legacy)",
    legacy: true,
    streamingProtocol: "deepgram",
    languages: nova2Mono,
    languageModes: ["single"],
    defaultMode: "single",
    defaultLanguage: "en",
    languageListVerified: true,
    languageNote: "Specific language only — auto-detect is not supported for Nova-2.",
    capabilities: modelCapabilities({ languages: nova2Mono, auto: false, streaming: true }),
    note: "Streaming WebSocket only. Legacy model.",
  },
];

const elevenlabsModels: SttModelDefinition[] = [
  {
    id: "scribe_v3_live",
    providerId: "elevenlabs-stt",
    label: "Scribe v3 Live",
    streamingProtocol: "elevenlabs",
    languages: eleven,
    languageModes: ["auto", "single"],
    defaultMode: "auto",
    defaultLanguage: "en",
    languageListVerified: true,
    languageNote: "90+ languages including Urdu (`ur`).",
    capabilities: modelCapabilities({ languages: eleven, auto: true, streaming: true }),
    note: "Streaming WebSocket only.",
  },
  {
    id: "scribe_v2_realtime",
    providerId: "elevenlabs-stt",
    label: "Scribe v2 Realtime (legacy)",
    legacy: true,
    streamingProtocol: "elevenlabs",
    languages: eleven,
    languageModes: ["auto", "single"],
    defaultMode: "auto",
    defaultLanguage: "en",
    languageListVerified: true,
    languageNote: "90+ languages including Urdu (`ur`).",
    capabilities: modelCapabilities({ languages: eleven, auto: true, streaming: true }),
    note: "Streaming WebSocket only. Legacy model.",
  },
];

const openaiModels: SttModelDefinition[] = [
  {
    id: "gpt-live-transcribe",
    providerId: "openai-whisper",
    label: "GPT Live Transcribe",
    streamingProtocol: "openai",
    languages: whisper,
    languageModes: ["auto", "single"],
    defaultMode: "auto",
    defaultLanguage: "en",
    capabilities: modelCapabilities({ languages: whisper, auto: true, streaming: true }),
    languageNote: "Full multilingual; OpenAI does not publish a per-model language table.",
    note: "Streaming WebSocket only.",
  },
  {
    id: "gpt-4o-transcribe",
    providerId: "openai-whisper",
    label: "GPT-4o Transcribe (legacy)",
    legacy: true,
    streamingProtocol: "openai",
    languages: whisper,
    languageModes: ["auto", "single"],
    defaultMode: "auto",
    defaultLanguage: "en",
    capabilities: modelCapabilities({ languages: whisper, auto: true, streaming: true }),
    languageNote: "Full multilingual; OpenAI does not publish a per-model language table.",
    note: "Streaming WebSocket only. Legacy model.",
  },
];

const assemblyaiModels: SttModelDefinition[] = [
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
    capabilities: modelCapabilities({ languages: assemblyai, auto: true, streaming: true }),
    note: "Streaming WebSocket only.",
  },
  {
    id: "universal-3-6-pro",
    providerId: "assemblyai-stt",
    label: "Universal 3.6 Pro (legacy)",
    legacy: true,
    streamingProtocol: "assemblyai",
    languages: assemblyaiLegacy,
    languageModes: ["auto", "single"],
    defaultMode: "auto",
    defaultLanguage: "en",
    languageListVerified: true,
    languageNote:
      "Auto-detect/code-switching is limited to EN/ES/FR/DE/IT/PT for this legacy model.",
    capabilities: modelCapabilities({ languages: assemblyaiLegacy, auto: true, streaming: true }),
    note: "Streaming WebSocket only. Legacy model.",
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
    languageNote: "82 BCP-47 locales as documented by Gemini Live.",
    capabilities: modelCapabilities({ languages: geminiLive, auto: true, streaming: true }),
    note: "Streaming WebSocket only.",
  },
  {
    id: "gemini-3.5-transcribe-live",
    providerId: "gemini-stt",
    label: "Gemini 3.5 Transcribe Live (legacy)",
    legacy: true,
    streamingProtocol: "gemini",
    languages: geminiLive,
    languageModes: ["auto", "single"],
    defaultMode: "auto",
    defaultLanguage: "en-US",
    languageListVerified: true,
    languageNote: "82 BCP-47 locales as documented by Gemini Live.",
    capabilities: modelCapabilities({ languages: geminiLive, auto: true, streaming: true }),
    note: "Streaming WebSocket only. Legacy model.",
  },
];

const sarvamModels: SttModelDefinition[] = [
  {
    id: "saaras:v4",
    providerId: "sarvam-stt",
    label: "Saaras v4 (translit)",
    streamingProtocol: "sarvam",
    languages: sarvam,
    languageModes: ["auto", "single"],
    defaultMode: "auto",
    defaultLanguage: "ur-IN",
    languageListVerified: true,
    languageNote:
      "Realtime WebSocket uses mode=translit (Latin/Hinglish output); auto sends language_code=auto.",
    capabilities: modelCapabilities({ languages: sarvam, auto: true, streaming: true }),
    note: "Streaming WebSocket only. Mode: translit.",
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
        ? "Whisper Large v3 Turbo (default)"
        : "Whisper Large v3",
    languages: whisper,
    languageModes: ["auto", "single"],
    defaultMode: "auto",
    defaultLanguage: "en",
    capabilities: modelCapabilities({ languages: whisper, auto: true, streaming: false }),
    languageNote: "Batch-only Groq Whisper.",
    advancedParams: [
      {
        key: "stt_prompt",
        label: "Transcription prompt",
        description: "Optional hint to guide spelling or style.",
        kind: "text",
        placeholder: "Optional spelling/context hint",
      },
    ],
    note: "Batch transcription only.",
  })
);

export const STT_PROVIDER_DEFINITIONS: SttProviderDefinition[] = [
  { providerId: "deepgram-stt", displayName: "Deepgram", defaultModelId: "nova-3", models: deepgramModels, visibleCredentialVariables: [] },
  { providerId: "elevenlabs-stt", displayName: "ElevenLabs", defaultModelId: "scribe_v3_live", models: elevenlabsModels, visibleCredentialVariables: [] },
  { providerId: "openai-whisper", displayName: "OpenAI", defaultModelId: "gpt-live-transcribe", models: openaiModels, visibleCredentialVariables: [] },
  { providerId: "assemblyai-stt", displayName: "AssemblyAI", defaultModelId: "assemblyai-stt-3-7-realtime", models: assemblyaiModels, visibleCredentialVariables: [] },
  { providerId: "gemini-stt", displayName: "Gemini Live", defaultModelId: "gemini-transcribe-live-1", models: geminiModels, visibleCredentialVariables: [] },
  { providerId: "sarvam-stt", displayName: "Sarvam AI", defaultModelId: "saaras:v4", models: sarvamModels, visibleCredentialVariables: [] },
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
