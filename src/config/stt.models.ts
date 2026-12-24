import {
  AZURE_REALTIME_LOCALES,
  DEEPGRAM_NOVA2_LANGUAGES,
  DEEPGRAM_NOVA2_MULTILINGUAL_LANGUAGES,
  DEEPGRAM_NOVA3_MONOLINGUAL_LANGUAGES,
  DEEPGRAM_NOVA3_MULTILINGUAL_LANGUAGES,
  ELEVENLABS_LANGUAGES,
  GOOGLE_CHIRP3_LANGUAGES,
  IBM_LARGE_SPEECH_MODELS,
  WHISPER_LANGUAGES,
  languageLabel,
} from "./stt.languages.ts";

export type SttLanguageMode = "auto" | "single" | "multilingual";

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
  languageHints: SttCapability;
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
  legacy?: boolean;
  deprecationNote?: string;
  languages: readonly string[];
  languageModes: SttLanguageMode[];
  defaultMode: SttLanguageMode;
  defaultLanguage?: string;
  languageHintModes?: SttLanguageMode[];
  languageHintCodes?: readonly string[];
  multilingualRequiresPrimary?: boolean;
  multilingualRequiresHints?: boolean;
  languageListVerified: boolean;
  languageNote?: string;
  fixedLanguage?: string;
  /** WebSocket protocol adapter implemented in `streaming-stt`. */
  streamingProtocol?: "deepgram" | "elevenlabs" | "openai" | "ibm" | "azure-mai";
  /** Model id used by the streaming API when it differs from the batch model. */
  streamingModelId?: string;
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
  languageHints: "stt_language_hints",
} as const;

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
  languageHints: cap("unsupported"),
  diarization: cap("unsupported"),
  wordTimestamps: cap("unsupported"),
});

const whisper = WHISPER_LANGUAGES as readonly string[];
const eleven = ELEVENLABS_LANGUAGES as readonly string[];
const google = GOOGLE_CHIRP3_LANGUAGES as readonly string[];
const azure = AZURE_REALTIME_LOCALES as readonly string[];
const nova3Multi = DEEPGRAM_NOVA3_MULTILINGUAL_LANGUAGES as readonly string[];
const nova3Mono = DEEPGRAM_NOVA3_MONOLINGUAL_LANGUAGES as readonly string[];
const nova2Mono = DEEPGRAM_NOVA2_LANGUAGES as readonly string[];
const nova2Multi = DEEPGRAM_NOVA2_MULTILINGUAL_LANGUAGES as readonly string[];
const PROMPT_PARAM = (description: string, placeholder: string): SttAdvancedParam => ({
  key: "stt_prompt",
  label: "Transcription prompt",
  description,
  kind: "text",
  placeholder,
});

const openaiModels: SttModelDefinition[] = [
  {
    id: "gpt-transcribe",
    providerId: "openai-whisper",
    label: "GPT-Transcribe (recommended)",
    streamingProtocol: "openai",
    streamingModelId: "gpt-live-transcribe",
    languages: whisper,
    languageModes: ["auto", "single", "multilingual"],
    defaultMode: "auto",
    defaultLanguage: "en",
    languageHintModes: ["multilingual"],
    languageHintCodes: whisper,
    multilingualRequiresHints: true,
    languageListVerified: false,
    languageNote:
      "OpenAI does not publish a per-model language list. `languages` accepts ISO 639-1 codes and rejects unsupported ones; suggestions use Whisper's language set.",
    capabilities: {
      ...baseCapabilities(),
      languageDetection: cap("documented", "Response includes detected languages."),
      multilingualTranscription: cap("documented", "Multiple language hints for multilingual audio."),
      codeSwitching: cap("documented", "Model docs state language hints improve code-switching."),
      urdu: cap("documented", "ISO 639-1 `ur` fits the documented format; accuracy unverified per OpenAI (no published list)."),
      nativeScript: cap("documented", "Original language, no translation."),
      languageHints: cap("documented", "Repeated `languages[]` multipart field."),
      streaming: cap("documented", "Realtime WebSocket adapter (`gpt-live-transcribe`) built per the official transcription guide: session.update shape, 24 kHz resample, client commit at the silence gate. Schema unit-tested; NOT live-verified (no key). Batch uses gpt-transcribe."),
      interimResults: cap("tested", "Realtime transcription delta events are accumulated per item."),
    },
    advancedParams: [
      PROMPT_PARAM("Optional context or spelling guidance.", "e.g. product names, domain terms"),
      {
        key: "stt_keywords",
        label: "Keywords",
        description: "Optional comma-separated literal terms expected in the audio.",
        kind: "text",
        placeholder: "e.g. Hyperly, AC-42, billing",
      },
    ],
    note: "Streaming uses the Realtime WebSocket with gpt-live-transcribe; batch uses gpt-transcribe.",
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
    note: "OpenAI does not support streaming for whisper-1.",
  },
];

const groqModels: SttModelDefinition[] = ["whisper-large-v3", "whisper-large-v3-turbo"].map(
  (id): SttModelDefinition => ({
    id,
    providerId: "groq",
    label: `${id} (Multilingual)`,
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
    advancedParams: [PROMPT_PARAM("Optional hint to guide spelling or style (limit: 224 tokens).", "Optional spelling/context hint")],
    note: id === "whisper-large-v3-turbo" ? "Transcription only. Batch only." : "Transcription and translation endpoint. Batch only.",
  })
);

const elevenlabsModels: SttModelDefinition[] = [
  {
    id: "scribe_v3",
    providerId: "elevenlabs-stt",
    label: "Scribe v3 (recommended)",
    streamingProtocol: "elevenlabs",
    streamingModelId: "scribe_v3_live",
    languages: eleven,
    languageModes: ["auto", "single", "multilingual"],
    defaultMode: "auto",
    defaultLanguage: "en",
    languageHintModes: ["multilingual"],
    languageHintCodes: eleven,
    multilingualRequiresPrimary: true,
    // Streaming `multilang_mode=true` works without hints; the BATCH request
    // still requires secondary_language_codes (enforced in the request builder).
    multilingualRequiresHints: false,
    languageListVerified: true,
    languageNote:
      "90+ languages including Urdu (`ur`). Scribe v2 published WER for Urdu is in the >25–50% tier; v3 claims lower WER but no per-language table is shown here.",
    capabilities: {
      ...baseCapabilities(),
      languageDetection: cap("documented", "Automatic when `language_code` is omitted."),
      multilingualTranscription: cap("documented", "`secondary_language_codes` for mixed-language audio."),
      codeSwitching: cap("documented", "Primary `language_code` + repeated `secondary_language_codes`."),
      urdu: cap("documented", "Urdu (urd) is in the supported list."),
      nativeScript: cap("documented", "Transcribes in the spoken language; no translation."),
      languageHints: cap("documented", "`secondary_language_codes` repeated form field; requires `language_code`."),
      diarization: cap("documented", "`diarize` parameter; not surfaced here."),
      wordTimestamps: cap("documented", "Word timestamps available; not surfaced here."),
      streaming: cap("tested", "Realtime WebSocket adapter (`scribe_v3_live`): message_type/audio_base_64 chunks, commit_strategy=vad. LIVE round-trip verified (TTS→STT, partials + committed transcript). Batch uses scribe_v3."),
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
          // is a sentinel the request builder maps to omitting the parameter.
          { label: "Model chooses (default)", value: "model-chooses" },
          { label: "Digits", value: "digits" },
          { label: "Words", value: "words" },
        ],
      },
    ],
    note: "Batch uses scribe_v3; streaming uses the Scribe v3 Live WebSocket (scribe_v3_live).",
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
    note: "`secondary_language_codes` and `numbers_format` are rejected for Scribe v2.",
  },
];
const googleModels: SttModelDefinition[] = [
  {
    id: "chirp_3",
    providerId: "google-stt",
    label: "Chirp 3",
    languages: google,
    languageModes: ["auto", "single"],
    defaultMode: "auto",
    defaultLanguage: "en-US",
    languageHintModes: ["auto"],
    languageHintCodes: google,
    languageListVerified: true,
    languageNote:
      "Requires API V2 on a regional endpoint. `language_codes=[\"auto\"]` detects the dominant language; expected locales restrict detection. Not a code-switching model.",
    capabilities: {
      ...baseCapabilities(),
      languageDetection: cap("documented", "`language_codes: [\"auto\"]`; detected locale returned per result."),
      multilingualTranscription: cap(
        "unsupported",
        "Not claimed: Chirp 3 infers the dominant language; multiple locales are expected-locale hints, not multilingual/code-switching transcription."
      ),
      urdu: cap("documented", "`ur-PK` is listed for chirp_3 in the V2 languages table."),
      nativeScript: cap("documented"),
      languageHints: cap("documented", "Expected-locale hints via `language_codes`; dominant language only."),
      diarization: cap("documented", "Recognize/BatchRecognize only; not surfaced here."),
      wordTimestamps: cap("documented", "Recognize/BatchRecognize only; not surfaced here."),
    },
    note: "Hyperly calls V2 REST Recognize (batch). StreamingRecognize is gRPC-only (no WebSocket API) and is not implemented; streaming stays batch-only.",
  },
];

const deepgramModels: SttModelDefinition[] = [
  {
    id: "nova-3",
    providerId: "deepgram-stt",
    label: "Nova-3",
    streamingProtocol: "deepgram",
    languages: nova3Mono,
    languageModes: ["auto", "single", "multilingual"],
    defaultMode: "auto",
    defaultLanguage: "en",
    languageHintModes: ["auto", "multilingual"],
    languageHintCodes: nova3Multi,
    languageListVerified: true,
    languageNote:
      "Nova-3 monolingual supports Urdu (`ur`). Nova-3 multilingual (`language=multi`) supports 55 languages and does NOT include Urdu; hints only apply with `language=multi`.",
    capabilities: {
      ...baseCapabilities(),
      languageDetection: cap("documented", "`language=multi` auto-detects; optional `language_hint` biases detection."),
      multilingualTranscription: cap("documented", "55-language multilingual model; Urdu not included."),
      codeSwitching: cap("documented", "Mid-conversation switching documented for multilingual Nova-3; excludes Urdu."),
      urdu: cap("documented", "Monolingual `ur` only — not in Nova-3 multilingual/code-switching mode."),
      nativeScript: cap("documented"),
      streaming: cap("tested", "WebSocket engine + mock integration tests in `streaming-stt`."),
      interimResults: cap("tested", "Interim/final lifecycle exercised by streaming tests."),
      languageHints: cap("documented", "`language_hint` query param, only with `language=multi`."),
      diarization: cap("documented", "Batch `diarize`; not surfaced here."),
      wordTimestamps: cap("documented", "Word timings returned; not surfaced here."),
    },
    note: "Batch and streaming both use `/v1/listen`; streaming gets the same language settings.",
  },
  {
    id: "nova-2",
    providerId: "deepgram-stt",
    label: "Nova-2",
    streamingProtocol: "deepgram",
    languages: nova2Mono,
    languageModes: ["single", "multilingual"],
    defaultMode: "single",
    defaultLanguage: "en",
    languageHintCodes: nova2Multi,
    languageListVerified: true,
    languageNote:
      "Nova-2 multilingual (`language=multi`) is documented as Spanish + English only. Nova-2 does not support `language_hint`.",
    capabilities: {
      ...baseCapabilities(),
      multilingualTranscription: cap("documented", "`language=multi` supports English + Spanish only."),
      codeSwitching: cap("documented", "Documented multilingual code-switching on Nova-2; English + Spanish only."),
      nativeScript: cap("documented"),
      streaming: cap("tested", "Same Deepgram WebSocket engine."),
      interimResults: cap("tested", "Interim/final lifecycle exercised by streaming tests."),
      diarization: cap("documented"),
      wordTimestamps: cap("documented"),
    },
    note: "No automatic-detection mode advertised for Nova-2 (not documented like Nova-3).",
  },
];

const azureModels: SttModelDefinition[] = [
  {
    id: "conversation-rest",
    providerId: "azure-stt",
    label: "Conversation (REST)",
    streamingProtocol: "azure-mai",
    languages: azure,
    languageModes: ["single"],
    defaultMode: "single",
    defaultLanguage: "en-US",
    languageListVerified: true,
    languageNote:
      "Locales from Azure's real-time transcription table; Urdu is `ur-IN` (there is no `ur-PK` row).",
    capabilities: {
      ...baseCapabilities(),
      urdu: cap("documented", "Supported as `ur-IN` by Azure real-time transcription."),
      nativeScript: cap("documented"),
      streaming: cap("documented", "Voice Live WebSocket adapter per the 2026-06-01-preview reference (model= query, 24 kHz input, manual commit). Schema unit-tested; NOT live-verified (no key). Requires resource_name + deployment."),
      interimResults: cap("tested", "intermediate/delta + completed events drive live/final text."),
    },
    note:
      "Batch uses the REST conversation endpoint (region). Streaming uses the documented MAI-Transcribe-2-Streaming Realtime WebSocket (preview) and requires `resource_name` + `deployment`; if missing, streaming falls back to batch.",
  },
];

const ibmModels: SttModelDefinition[] = IBM_LARGE_SPEECH_MODELS.map(
  (locale): SttModelDefinition => ({
    id: locale,
    providerId: "ibm-watson-stt",
    label: `${languageLabel(locale)} — Large Speech Model (${locale})`,
    streamingProtocol: "ibm",
    languages: [locale],
    fixedLanguage: locale,
    languageModes: ["single"],
    defaultMode: "single",
    defaultLanguage: locale,
    languageListVerified: true,
    languageNote:
      "Each IBM large speech model is named by locale and supports that language only. IBM does not list Urdu for current large/next-generation models.",
    capabilities: {
      ...baseCapabilities(),
      nativeScript: cap("documented"),
      streaming: cap("documented", "Watson `/v1/recognize` WebSocket adapter (start JSON, binary PCM, inactivity_timeout=-1). Schema unit-tested; NOT live-verified (no key)."),
      interimResults: cap("tested", "Intermediate results (`final: false`) and final phrases (`final: true`) are parsed."),
    },
    note: "Batch `?model=<locale>` and WebSocket `/v1/recognize` both use the same IBM model id.",
  })
);

export const STT_PROVIDER_DEFINITIONS: SttProviderDefinition[] = [
  { providerId: "openai-whisper", displayName: "OpenAI", defaultModelId: "gpt-transcribe", models: openaiModels, visibleCredentialVariables: [] },
  { providerId: "groq", displayName: "Groq Whisper", defaultModelId: "whisper-large-v3", models: groqModels, visibleCredentialVariables: [] },
  { providerId: "elevenlabs-stt", displayName: "ElevenLabs", defaultModelId: "scribe_v3", models: elevenlabsModels, visibleCredentialVariables: [] },
  { providerId: "google-stt", displayName: "Google Speech-to-Text", defaultModelId: "chirp_3", models: googleModels, visibleCredentialVariables: ["region", "project_id"] },
  { providerId: "deepgram-stt", displayName: "Deepgram", defaultModelId: "nova-3", models: deepgramModels, visibleCredentialVariables: [] },
  { providerId: "azure-stt", displayName: "Azure Speech", defaultModelId: "conversation-rest", models: azureModels, visibleCredentialVariables: ["region", "resource_name", "deployment"] },
  { providerId: "ibm-watson-stt", displayName: "IBM Watson", defaultModelId: "en-US", models: ibmModels, visibleCredentialVariables: [] },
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
): boolean => {
  if (model.fixedLanguage) return model.fixedLanguage === code;
  return model.languages.includes(code);
};

export const modelSupportsMode = (
  model: SttModelDefinition,
  mode: string
): mode is SttLanguageMode =>
  (model.languageModes as string[]).includes(mode);

export const modelSupportsHints = (
  model: SttModelDefinition,
  mode: SttLanguageMode
): boolean =>
  !!model.languageHintModes?.includes(mode) &&
  model.capabilities.languageHints.status !== "unsupported";

export const capabilitySupported = (capability: SttCapability): boolean =>
  capability.status !== "unsupported";

