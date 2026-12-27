/**
 * Language code tables used by the STT model registry.
 *
 * Every list is copied from the provider's current official documentation.
 * Codes are kept exactly as the provider documents them — Deepgram mixes base
 * codes and locale tags, AssemblyAI uses bare ISO 639-1 codes, Gemini Live
 * uses BCP-47 locale tags, and Whisper uses its tokenizer language codes.
 * Display names are derived at runtime with `Intl.DisplayNames`, so there is
 * no hand-written name table to drift.
 */

/** OpenAI Whisper's 99-language tokenizer list (openai/whisper tokenizer.py). */
export const WHISPER_LANGUAGES = [
  "en", "zh", "de", "es", "ru", "ko", "fr", "ja", "pt", "tr", "pl", "ca",
  "nl", "ar", "sv", "it", "id", "hi", "fi", "vi", "he", "uk", "el", "ms",
  "cs", "ro", "da", "hu", "ta", "no", "th", "ur", "hr", "bg", "lt", "la",
  "mi", "ml", "cy", "sk", "te", "fa", "lv", "bn", "sr", "az", "sl", "kn",
  "et", "mk", "br", "eu", "is", "hy", "ne", "mn", "bs", "kk", "sq", "sw",
  "gl", "mr", "pa", "si", "km", "sn", "yo", "so", "af", "oc", "ka", "be",
  "tg", "sd", "gu", "am", "yi", "lo", "uz", "fo", "ht", "ps", "tk", "nn",
  "mt", "sa", "lb", "my", "bo", "tl", "mg", "as", "tt", "haw", "ln", "ha",
  "ba", "jw", "su", "yue",
] as const;

/**
 * Deepgram Nova-3 multilingual model (docs: 55 languages, `language=multi`).
 * Notably does NOT include Urdu — Nova-3 Urdu is monolingual-only.
 * Retained for documentation of what Deepgram's `language=multi` (used by
 * auto mode) actually covers.
 */
export const DEEPGRAM_NOVA3_MULTILINGUAL_LANGUAGES = [
  "af", "ar", "be", "bn", "bs", "bg", "ca", "zh-HK", "zh", "zh-CN",
  "zh-Hans", "hr", "cs", "da", "nl", "en", "en-US", "en-GB", "en-AU",
  "en-NZ", "en-IN", "en-CA", "et", "fi", "nl-BE", "fr", "gl", "de", "el",
  "gu", "he", "hi", "hu", "id", "it", "ja", "kn", "ko", "lv", "lt", "mk",
  "ms", "mr", "no", "fa", "pl", "pt", "ro", "ru", "sr", "sk", "sl", "es",
  "sv", "tl", "ta", "te", "th", "tr", "uk", "vi", "xh", "zu",
] as const;

/** Deepgram Nova-3 monolingual language list (docs models-languages-overview). */
export const DEEPGRAM_NOVA3_MONOLINGUAL_LANGUAGES = [
  "ab", "ady", "af", "af-ZA", "ak", "sq", "am", "ar", "ar-AE", "ar-SA",
  "ar-QA", "ar-KW", "ar-SY", "ar-LB", "ar-PS", "ar-JO", "ar-EG", "ar-SD",
  "ar-TD", "ar-MA", "ar-DZ", "ar-TN", "ar-IQ", "ar-IR", "hy", "as", "as-IN",
  "az", "eu", "be", "bn", "brx", "bs", "bg", "ca", "ckb", "zh-HK", "zh",
  "zh-CN", "zh-Hans", "zh-TW", "zh-Hant", "hr", "cs", "cs-CZ", "da", "da-DK",
  "dv", "nl", "nl-BE", "mhr", "en", "en-US", "en-AU", "en-GB", "en-IN",
  "en-NZ", "et", "fi", "fr", "fr-CA", "gl", "ka", "ka-GE", "de", "de-DE",
  "de-AT", "de-CH", "el", "gu", "gu-IN", "ha", "he", "hi", "hu", "is",
  "is-IS", "id", "it", "ja", "kbd", "kab", "kln", "kn", "ks", "kk", "kk-KZ",
  "rw", "kok", "ko", "ko-KR", "ky", "lv", "lt", "lg", "luo", "mk", "ms",
  "ml", "mr", "mn", "ne", "kmr", "no", "or", "ps", "ps-AF", "fa", "pl",
  "pt", "pt-BR", "pt-PT", "pa", "pa-IN", "ro", "ru", "sat", "sr", "sk",
  "sl", "nr", "es", "es-419", "sw", "sv", "sv-SE", "tl", "dav", "ta", "te",
  "th", "th-TH", "tn", "tr", "tr-TR", "uk", "ur", "ug", "uz", "uz-UZ", "ve",
  "vi", "cy", "fy", "yo", "zu",
] as const;

/** Deepgram Nova-2 monolingual languages (no Urdu). */
export const DEEPGRAM_NOVA2_LANGUAGES = [
  "bg", "ca", "zh", "zh-CN", "zh-Hans", "zh-TW", "zh-Hant", "zh-HK", "cs",
  "da", "da-DK", "nl", "en", "en-US", "en-AU", "en-GB", "en-NZ", "en-IN",
  "et", "fi", "nl-BE", "fr", "fr-CA", "de", "de-CH", "el", "hi", "hu", "id",
  "it", "ja", "ko", "ko-KR", "lv", "lt", "ms", "no", "pl", "pt", "pt-BR",
  "pt-PT", "ro", "ru", "sk", "es", "es-419", "sv", "sv-SE", "th", "th-TH",
  "tr", "uk", "vi",
] as const;

/** ElevenLabs Scribe v3 / v2 supported languages (90+; Urdu included). */
export const ELEVENLABS_LANGUAGES = [
  "af", "am", "ar", "hy", "as", "ast", "az", "be", "bn", "bs", "bg", "my",
  "yue", "ca", "ceb", "ny", "hr", "cs", "da", "nl", "en", "et", "fil", "fi",
  "fr", "ff", "gl", "lg", "ka", "de", "el", "gu", "ha", "he", "hi", "hu",
  "is", "ig", "id", "ga", "it", "ja", "jv", "kea", "kn", "kk", "km", "ko",
  "ku", "ky", "lo", "lv", "ln", "lt", "luo", "lb", "mk", "ms", "ml", "mt",
  "zh", "mi", "mr", "mn", "ne", "nso", "no", "oc", "or", "ps", "fa", "pl",
  "pt", "pa", "ro", "ru", "sr", "sn", "sd", "si", "sk", "sl", "so", "es",
  "sw", "sv", "ta", "tg", "te", "th", "tr", "uk", "umb", "ur", "uz", "vi",
  "cy", "wo", "xh", "yo", "zu",
] as const;

/**
 * AssemblyAI streaming (realtime) transcription languages — bare ISO 639-1
 * codes from the streaming API's language table. Urdu (`ur`) is included.
 */
export const ASSEMBLYAI_STREAMING_LANGUAGES = [
  "af", "ar", "yue", "ca", "da", "nl", "en", "et", "fi", "fr", "gl", "de",
  "he", "hi", "it", "ja", "ko", "zh", "mr", "no", "nn", "fa", "pt", "ro",
  "ru", "es", "sv", "tr", "ur", "vi", "xh", "zu",
] as const;

/**
 * Gemini Live API input-audio-transcription locales (BCP-47 tags exactly as
 * documented). There is no Urdu locale in this table.
 */
export const GEMINI_LIVE_LANGUAGES = [
  "af-ZA", "am-ET", "ar-EG", "hy-AM", "as-IN", "az-AZ", "be-BY", "bn-BD",
  "bn-IN", "bs-BA", "bg-BG", "rup-BG", "my-MM", "yue-Hant-HK", "ca-ES",
  "ceb", "km-KH", "hr-HR", "cs-CZ", "da-DK", "nl-NL", "en-GB", "en-IN",
  "en-US", "et-EE", "fa-IR", "fil-PH", "fi-FI", "fr-FR", "gl-ES", "ka-GE",
  "de-DE", "el-GR", "gu-IN", "ha-NG", "he-IL", "hi-IN", "hu-HU", "is-IS",
  "id-ID", "it-IT", "ja-JP", "jv-ID", "kea-CV", "kn-IN", "kk-KZ", "ko-KR",
  "ky-KG", "lv-LV", "ln-CD", "lt-LT", "mk-MK", "ms-MY", "ml-IN", "mt-MT",
  "mr-IN", "mn-MN", "ne-NP", "nb-NO", "or-IN", "pl-PL", "pt-BR", "pt-PT",
  "pa-IN", "pa-Guru-IN", "ro-RO", "ru-RU", "sr-RS", "sd-Arab-IN", "sk-SK",
  "sl-SI", "es-419", "es-US", "sw-KE", "sv-SE", "tg-TJ", "te-IN", "th-TH",
  "tr-TR", "uk-UA", "uz-UZ", "vi-VN",
] as const;

/**
 * Sarvam AI Saaras v4 supported languages (BCP-47 codes documented for the
 * realtime streaming API). `auto` is handled as the model's auto mode, not a
 * language entry.
 */
export const SARVAM_LANGUAGES = [
  "as-IN", "bn-IN", "brx-IN", "doi-IN", "en-IN", "gu-IN", "hi-IN", "kn-IN",
  "kok-IN", "ks-IN", "mai-IN", "ml-IN", "mni-IN", "mr-IN", "ne-IN", "or-IN",
  "pa-IN", "sa-IN", "sat-IN", "sd-IN", "ta-IN", "te-IN", "ur-IN",
] as const;

const displayNames =
  typeof Intl !== "undefined" && "DisplayNames" in Intl
    ? new Intl.DisplayNames(["en"], { type: "language" })
    : null;

/** Human-readable name for a language/locale code, falling back to the code. */
export const languageLabel = (code: string): string => {
  try {
    const label = displayNames?.of(code);
    if (label && label.toLowerCase() !== code.toLowerCase()) return label;
  } catch {
    // Intl rejects malformed tags — the raw code is still a valid label.
  }
  return code;
};
