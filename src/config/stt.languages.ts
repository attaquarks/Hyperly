/**
 * Language code tables used by the STT model registry.
 *
 * Every list is copied from the provider's current official documentation
 * (retrieved 2026-12-23). Codes are kept exactly as the provider documents
 * them — Deepgram mixes base codes and locale tags, Google uses BCP-47 locale
 * tags, Azure uses BCP-47, IBM names its models by locale, and Whisper uses
 * its tokenizer language codes. Display names are derived at runtime with
 * `Intl.DisplayNames`, so there is no hand-written name table to drift.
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

/** Deepgram Nova-2 monolingual languages. */
export const DEEPGRAM_NOVA2_LANGUAGES = [
  "bg", "ca", "zh", "zh-CN", "zh-Hans", "zh-TW", "zh-Hant", "zh-HK", "cs",
  "da", "da-DK", "nl", "en", "en-US", "en-AU", "en-GB", "en-NZ", "en-IN",
  "et", "fi", "nl-BE", "fr", "fr-CA", "de", "de-CH", "el", "hi", "hu", "id",
  "it", "ja", "ko", "ko-KR", "lv", "lt", "ms", "no", "pl", "pt", "pt-BR",
  "pt-PT", "ro", "ru", "sk", "es", "es-419", "sv", "sv-SE", "th", "th-TH",
  "tr", "uk", "vi",
] as const;

/** Nova-2 `language=multi` is documented as Spanish + English only. */
export const DEEPGRAM_NOVA2_MULTILINGUAL_LANGUAGES = ["en", "es"] as const;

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

/** Google Cloud Speech-to-Text V2 Chirp 3 supported locales (excerpt: full table). */
export const GOOGLE_CHIRP3_LANGUAGES = [
  "af-ZA", "sq-AL", "am-ET", "ar-DZ", "ar-BH", "ar-EG", "ar-IQ", "ar-IL",
  "ar-JO", "ar-KW", "ar-LB", "ar-MR", "ar-MA", "ar-OM", "ar-XA", "ar-QA",
  "ar-SA", "ar-PS", "ar-SY", "ar-TN", "ar-AE", "ar-YE", "hy-AM", "as-IN",
  "ast-ES", "az-AZ", "eu-ES", "bn-BD", "bn-IN", "bg-BG", "my-MM", "ca-ES",
  "cmn-Hans-CN", "yue-Hant-HK", "cmn-Hant-TW", "hr-HR", "cs-CZ", "da-DK",
  "nl-NL", "en-AU", "en-IN", "en-PH", "en-GB", "en-US", "et-EE", "fil-PH",
  "fi-FI", "fr-CA", "fr-FR", "gl-ES", "ka-GE", "de-DE", "el-GR", "gu-IN",
  "ha-NG", "iw-IL", "hi-IN", "hu-HU", "is-IS", "id-ID", "it-IT", "ja-JP",
  "jv-ID", "kn-IN", "kk-KZ", "km-KH", "ko-KR", "ky-KG", "lo-LA", "lv-LV",
  "lt-LT", "lb-LU", "mk-MK", "ms-MY", "ml-IN", "mt-MT", "mi-NZ", "mr-IN",
  "mn-MN", "ne-NP", "no-NO", "or-IN", "fa-IR", "pl-PL", "pt-BR", "pt-PT",
  "pa-Guru-IN", "ro-RO", "ru-RU", "nso-ZA", "sr-RS", "sk-SK", "sl-SI",
  "es-MX", "es-ES", "es-US", "sw", "sw-KE", "sv-SE", "ta-IN", "te-IN",
  "th-TH", "tr-TR", "uk-UA", "ur-PK", "uz-UZ", "vi-VN", "cy-GB", "wo-SN",
  "xh-ZA", "yo-NG", "zu-ZA",
] as const;

/** Azure Speech real-time transcription locales (language-support table). */
export const AZURE_REALTIME_LOCALES = [
  "af-ZA", "am-ET", "ar-AE", "ar-BH", "ar-DZ", "ar-EG", "ar-IL", "ar-IQ",
  "ar-JO", "ar-KW", "ar-LB", "ar-LY", "ar-MA", "ar-OM", "ar-PS", "ar-QA",
  "ar-SA", "ar-SY", "ar-TN", "ar-YE", "as-IN", "az-AZ", "bg-BG", "bho-IN",
  "bn-IN", "bs-BA", "ca-ES", "cs-CZ", "cy-GB", "da-DK", "de-AT", "de-CH",
  "de-DE", "el-GR", "en-AU", "en-CA", "en-GB", "en-GH", "en-HK", "en-IE",
  "en-IN", "en-KE", "en-NG", "en-NZ", "en-PH", "en-SG", "en-TZ", "en-US",
  "en-ZA", "es-AR", "es-BO", "es-CL", "es-CO", "es-CR", "es-CU", "es-DO",
  "es-EC", "es-ES", "es-GQ", "es-GT", "es-HN", "es-MX", "es-NI", "es-PA",
  "es-PE", "es-PR", "es-PY", "es-SV", "es-US", "es-UY", "es-VE", "et-EE",
  "eu-ES", "fa-IR", "fi-FI", "fil-PH", "fr-BE", "fr-CA", "fr-CH", "fr-FR",
  "ga-IE", "gl-ES", "gu-IN", "he-IL", "hi-IN", "hr-HR", "hu-HU", "hy-AM",
  "id-ID", "is-IS", "it-CH", "it-IT", "ja-JP", "jv-ID", "ka-GE", "kk-KZ",
  "km-KH", "kn-IN", "ko-KR", "lo-LA", "lt-LT", "lv-LV", "mk-MK", "ml-IN",
  "mn-MN", "mr-IN", "ms-MY", "mt-MT", "my-MM", "nb-NO", "ne-NP", "nl-BE",
  "nl-NL", "or-IN", "pa-IN", "pl-PL", "ps-AF", "pt-BR", "pt-PT", "ro-RO",
  "ru-RU", "si-LK", "sk-SK", "sl-SI", "so-SO", "sq-AL", "sr-ME", "sr-RS",
  "sr-XK", "sv-SE", "sw-KE", "sw-TZ", "ta-IN", "te-IN", "th-TH", "tr-TR",
  "uk-UA", "ur-IN", "uz-UZ", "vi-VN", "wuu-CN", "yue-CN", "zh-CN",
  "zh-CN-shandong", "zh-CN-sichuan", "zh-HK", "zh-TW", "zu-ZA",
] as const;

/** IBM large speech models: model id equals locale; no Urdu, no multi-language. */
export const IBM_LARGE_SPEECH_MODELS = [
  "nl-NL", "en-AU", "en-IN", "en-GB", "en-US", "fr-CA", "fr-FR", "de-DE",
  "it-IT", "ja-JP", "pt-BR", "pt-PT", "es-ES", "es-AR", "es-CL", "es-CO",
  "es-MX", "es-PE",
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
