import sttRegistryData from "../../src-tauri/shared/stt-providers.json" with { type: "json" };

/**
 * Language code tables used by the STT model registry.
 *
 * Every list is copied from the provider's current official documentation and
 * lives in `src-tauri/shared/stt-providers.json` so Rust and TypeScript read
 * the same registry. Codes are kept exactly as the provider documents them —
 * Deepgram mixes base codes and locale tags, AssemblyAI uses bare ISO 639-1
 * codes, Gemini Live uses BCP-47 locale tags, and Whisper uses its tokenizer
 * language codes. Display names are derived at runtime with `Intl.DisplayNames`,
 * so there is no hand-written name table to drift.
 *
 * Each list is copied from the provider's current official documentation.
 */

const languageTables = sttRegistryData.languages as Record<string, string[]>;

/** OpenAI Whisper's 99-language tokenizer list (openai/whisper tokenizer.py). */
export const WHISPER_LANGUAGES: readonly string[] = languageTables.whisper;

/**
 * Deepgram Nova-3 multilingual model (docs: 55 languages, `language=multi`).
 * Notably does NOT include Urdu — Nova-3 Urdu is monolingual-only.
 * Retained for documentation of what Deepgram's `language=multi` (used by
 * auto mode) actually covers.
 */
export const DEEPGRAM_NOVA3_MULTILINGUAL_LANGUAGES: readonly string[] =
  languageTables.deepgramNova3Multilingual;

/** Deepgram Nova-3 monolingual language list (docs models-languages-overview). */
export const DEEPGRAM_NOVA3_MONOLINGUAL_LANGUAGES: readonly string[] =
  languageTables.deepgramNova3Monolingual;

/** Deepgram Nova-2 monolingual languages (no Urdu). */
export const DEEPGRAM_NOVA2_LANGUAGES: readonly string[] =
  languageTables.deepgramNova2;

/** ElevenLabs Scribe v3 / v2 supported languages (90+; Urdu included). */
export const ELEVENLABS_LANGUAGES: readonly string[] =
  languageTables.elevenlabs;

/**
 * AssemblyAI streaming (realtime) transcription languages — bare ISO 639-1
 * codes from the streaming API's language table. Urdu (`ur`) is included.
 */
export const ASSEMBLYAI_STREAMING_LANGUAGES: readonly string[] =
  languageTables.assemblyaiStreaming;

/**
 * Gemini Live API input-audio-transcription locales (BCP-47 tags exactly as
 * documented). There is no Urdu locale in this table.
 */
export const GEMINI_LIVE_LANGUAGES: readonly string[] =
  languageTables.geminiLive;

/**
 * Sarvam AI Saaras v4 supported languages (BCP-47 codes documented for the
 * realtime streaming API). `auto` is handled as the model's auto mode, not a
 * language entry.
 */
export const SARVAM_LANGUAGES: readonly string[] = languageTables.sarvam;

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
