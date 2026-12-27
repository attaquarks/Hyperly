// Shared AI/STT registry parity guard.
//
// WHY THIS EXISTS
// ---------------
// The built-in AI provider templates, STT provider/model/language capabilities
// and model-list override descriptors used to live only as TypeScript constants.
// Rust now needs the same data for the native gateway/STT service, so the data
// moved to `src-tauri/shared/*.json` and both sides load it:
//   * TypeScript adapters (`src/config/*.ts`) import the JSON at build time and
//     keep the existing public APIs (`AI_PROVIDERS`, `STT_PROVIDER_DEFINITIONS`,
//     `getSttProviderDefinition`, `MODEL_LIST_OVERRIDES`, ...).
//   * Rust `hyperly-core::registry` embeds the exact same JSON with
//     `include_str!` and deserializes it with camelCase serde structs. Its unit
//     tests assert the same canonical provider/model/protocol ids pinned here.
//
// This guard drives the real TypeScript modules and reads the shared JSON
// directly, asserting:
//   A. shared JSON files exist and contain the canonical provider/model ids;
//   B. TS sees exactly the same provider ids, model ids, streaming protocols
//      and language tables as the JSON (no drift/adaptation bug);
//   C. model-list overrides are data descriptors (URL strings, not functions),
//      Gemini keeps its documented URL + x-goog-api-key header and never embeds
//      a key in the URL query;
//   D. Rust embeds the same three shared JSON files with `include_str!` and
//      exports the registry module (its unit tests pin the same canonical ids).
//
// Run with: node --experimental-strip-types scripts/registry-parity-check.ts

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const failures: Array<{ name: string; detail: string }> = [];
const check = (name: string, ok: boolean, detail: () => string) => {
  if (ok) {
    console.log(`  ok    ${name}`);
  } else {
    const problem = detail();
    failures.push({ name, detail: problem });
    console.log(`  FAIL  ${name}\n        ${problem}`);
  }
};

const read = (rel: string): string => {
  try {
    return readFileSync(join(ROOT, rel), "utf8");
  } catch {
    return "";
  }
};

const CANONICAL_AI_PROVIDER_IDS = [
  "openai",
  "claude",
  "grok",
  "gemini",
  "mistral",
  "cohere",
  "groq",
  "perplexity",
  "openrouter",
  "ollama",
];

const CANONICAL_STT_PROVIDER_IDS = [
  "deepgram-stt",
  "elevenlabs-stt",
  "openai-whisper",
  "assemblyai-stt",
  "gemini-stt",
  "sarvam-stt",
  "groq",
];

const CANONICAL_STT_PROTOCOLS: Array<[string, string, string | null]> = [
  ["deepgram-stt", "nova-3", "deepgram"],
  ["deepgram-stt", "nova-2", "deepgram"],
  ["elevenlabs-stt", "scribe_v3_live", "elevenlabs"],
  ["elevenlabs-stt", "scribe_v2_realtime", "elevenlabs"],
  ["openai-whisper", "gpt-live-transcribe", "openai"],
  ["openai-whisper", "gpt-4o-transcribe", "openai"],
  ["assemblyai-stt", "assemblyai-stt-3-7-realtime", "assemblyai"],
  ["assemblyai-stt", "universal-3-6-pro", "assemblyai"],
  ["gemini-stt", "gemini-transcribe-live-1", "gemini"],
  ["gemini-stt", "gemini-3.5-transcribe-live", "gemini"],
  ["sarvam-stt", "saaras:v4", "sarvam"],
  ["groq", "whisper-large-v3-turbo", null],
  ["groq", "whisper-large-v3", null],
];

const readJson = (rel: string): any => {
  const source = read(rel);
  if (!source) return null;
  try {
    return JSON.parse(source);
  } catch {
    return null;
  }
};

console.log("=".repeat(72));
console.log("Shared AI/STT registry parity");
console.log("=".repeat(72));

const aiJson = readJson("src-tauri/shared/ai-providers.json");
const sttJson = readJson("src-tauri/shared/stt-providers.json");
const overridesJson = readJson("src-tauri/shared/model-list-overrides.json");

console.log("\nA. shared JSON files");
check("ai-providers.json parses", aiJson !== null, () => "missing or invalid JSON");
check("stt-providers.json parses", sttJson !== null, () => "missing or invalid JSON");
check(
  "model-list-overrides.json parses",
  overridesJson !== null,
  () => "missing or invalid JSON"
);
if (!aiJson || !sttJson || !overridesJson) {
  console.log(`\nFAIL - ${failures.length} shared-registry checks failed.`);
  process.exit(1);
}

const jsonAiIds: string[] = (aiJson.providers ?? []).map((p: any) => p.id);
check(
  "shared AI provider ids are canonical",
  JSON.stringify(jsonAiIds) === JSON.stringify(CANONICAL_AI_PROVIDER_IDS),
  () => `ids=${JSON.stringify(jsonAiIds)}`
);

const jsonSttProviders: any[] = sttJson.providers ?? [];
const jsonSttDefinitions: any[] = sttJson.providerDefinitions ?? [];
check(
  "shared STT provider ids are canonical (constants + definitions agree)",
  JSON.stringify(jsonSttProviders.map((p) => p.id)) ===
    JSON.stringify(CANONICAL_STT_PROVIDER_IDS) &&
    JSON.stringify(jsonSttDefinitions.map((d) => d.providerId)) ===
      JSON.stringify(CANONICAL_STT_PROVIDER_IDS),
  () =>
    `providers=${JSON.stringify(jsonSttProviders.map((p) => p.id))} definitions=${JSON.stringify(jsonSttDefinitions.map((d) => d.providerId))}`
);

const jsonProtocols = jsonSttDefinitions.flatMap((def: any) =>
  (def.models ?? []).map((model: any) => [
    def.providerId,
    model.id,
    model.streamingProtocol ?? null,
  ])
);
check(
  "shared STT model/protocol ids are canonical",
  JSON.stringify(jsonProtocols) === JSON.stringify(CANONICAL_STT_PROTOCOLS),
  () => `tuples=${JSON.stringify(jsonProtocols)}`
);

const allLanguageCodes = Object.values(sttJson.languages ?? {}).flat() as string[];
check(
  "every STT model languageTable resolves to a shared language table",
  jsonSttDefinitions.every((def: any) =>
    (def.models ?? []).every(
      (model: any) =>
        typeof model.languageTable === "string" &&
        Array.isArray(sttJson.languages?.[model.languageTable]) &&
        sttJson.languages[model.languageTable].length > 0
    )
  ) && allLanguageCodes.length > 0,
  () => "a model references a missing/empty languageTable"
);

console.log("\nB. TypeScript adapters match shared JSON");

const aiConfig = await import("../src/config/ai-providers.constants.ts");
const sttModels = await import("../src/config/stt.models.ts");
const sttConstants = await import("../src/config/stt.constants.ts");
const sttLanguages = await import("../src/config/stt.languages.ts");

const tsAiIds: string[] = aiConfig.AI_PROVIDERS.map((p: any) => p.id);
check(
  "TS AI_PROVIDERS ids match shared JSON",
  JSON.stringify(tsAiIds) === JSON.stringify(jsonAiIds),
  () => `ts=${JSON.stringify(tsAiIds)} json=${JSON.stringify(jsonAiIds)}`
);
check(
  "TS AI_PROVIDERS templates match shared JSON exactly",
  JSON.stringify(aiConfig.AI_PROVIDERS) === JSON.stringify(aiJson.providers),
  () => "TS AI_PROVIDERS data drifted from shared JSON"
);

const tsSttIds: string[] = sttConstants.SPEECH_TO_TEXT_PROVIDERS.map(
  (p: any) => p.id
);
check(
  "TS SPEECH_TO_TEXT_PROVIDERS ids match shared JSON",
  JSON.stringify(tsSttIds) === JSON.stringify(jsonSttProviders.map((p) => p.id)),
  () => `ts=${JSON.stringify(tsSttIds)}`
);
check(
  "TS SPEECH_TO_TEXT_PROVIDERS data matches shared JSON exactly",
  JSON.stringify(sttConstants.SPEECH_TO_TEXT_PROVIDERS) ===
    JSON.stringify(jsonSttProviders),
  () => "TS SPEECH_TO_TEXT_PROVIDERS data drifted from shared JSON"
);

const tsDefinitionIds: string[] = sttModels.STT_PROVIDER_DEFINITIONS.map(
  (d: any) => d.providerId
);
check(
  "TS STT provider definition ids match shared JSON",
  JSON.stringify(tsDefinitionIds) ===
    JSON.stringify(jsonSttDefinitions.map((d) => d.providerId)),
  () => `ts=${JSON.stringify(tsDefinitionIds)}`
);

const tsProtocols = sttModels.STT_PROVIDER_DEFINITIONS.flatMap((def: any) =>
  def.models.map((model: any) => [
    def.providerId,
    model.id,
    model.streamingProtocol ?? null,
  ])
);
check(
  "TS STT model/protocol ids match shared JSON",
  JSON.stringify(tsProtocols) === JSON.stringify(jsonProtocols),
  () => `tuples=${JSON.stringify(tsProtocols)}`
);

const modelLanguagesMatch = sttModels.STT_PROVIDER_DEFINITIONS.every(
  (def: any) =>
    def.models.every((model: any) => {
      const raw = jsonSttDefinitions
        .find((d: any) => d.providerId === def.providerId)
        ?.models.find((m: any) => m.id === model.id);
      const expected = raw ? sttJson.languages[raw.languageTable] : undefined;
      return (
        Array.isArray(expected) &&
        JSON.stringify(model.languages) === JSON.stringify(expected)
      );
    })
);
check(
  "TS STT model languages resolve from shared language tables",
  modelLanguagesMatch,
  () => "a TS model language list drifted from its JSON languageTable"
);

const languageExportMap: Record<string, string> = {
  WHISPER_LANGUAGES: "whisper",
  DEEPGRAM_NOVA3_MULTILINGUAL_LANGUAGES: "deepgramNova3Multilingual",
  DEEPGRAM_NOVA3_MONOLINGUAL_LANGUAGES: "deepgramNova3Monolingual",
  DEEPGRAM_NOVA2_LANGUAGES: "deepgramNova2",
  ELEVENLABS_LANGUAGES: "elevenlabs",
  ASSEMBLYAI_STREAMING_LANGUAGES: "assemblyaiStreaming",
  GEMINI_LIVE_LANGUAGES: "geminiLive",
  SARVAM_LANGUAGES: "sarvam",
};
for (const [exportName, tableName] of Object.entries(languageExportMap)) {
  check(
    `TS ${exportName} matches shared language table ${tableName}`,
    JSON.stringify(sttLanguages[exportName]) ===
      JSON.stringify(sttJson.languages?.[tableName]),
    () => "language list drifted from shared JSON"
  );
}

console.log("\nC. model-list override descriptors");

const overrides = overridesJson.overrides ?? {};
check(
  "model-list override descriptors match shared JSON",
  JSON.stringify(aiConfig.MODEL_LIST_OVERRIDES) === JSON.stringify(overrides),
  () => "TS MODEL_LIST_OVERRIDES drifted from shared JSON"
);

const geminiDescriptor = overrides.gemini;
check(
  "Gemini descriptor is data: url string, header auth, no key in query",
  geminiDescriptor &&
    typeof geminiDescriptor.url === "string" &&
    geminiDescriptor.url ===
      "https://generativelanguage.googleapis.com/v1beta/models" &&
    geminiDescriptor.apiKeyHeader === "x-goog-api-key" &&
    !/[?&]key=/i.test(geminiDescriptor.url),
  () => `descriptor=${JSON.stringify(geminiDescriptor)}`
);
check(
  "TS MODEL_LIST_OVERRIDES uses data URL strings, never URL functions",
  Object.values(aiConfig.MODEL_LIST_OVERRIDES).every(
    (descriptor: any) =>
      descriptor === null || typeof descriptor?.url === "string"
  ),
  () => "a model-list override still exposes a function URL"
);

if (typeof aiConfig.resolveModelListOverride !== "function") {
  check(
    "TS descriptor evaluator resolveModelListOverride is exported",
    false,
    () => "missing resolveModelListOverride"
  );
} else {
  const evaluated = aiConfig.resolveModelListOverride("gemini");
  check(
    "TS descriptor evaluator derives the Gemini plan from data",
    evaluated &&
      evaluated.url ===
        "https://generativelanguage.googleapis.com/v1beta/models" &&
      evaluated.apiKeyHeader === "x-goog-api-key" &&
      evaluated.listPath === "models" &&
      evaluated.idPath === "name" &&
      evaluated.stripPrefix === "models/" &&
      evaluated.filter?.path === "supportedGenerationMethods" &&
      evaluated.filter?.includes === "generateContent",
    () => `evaluated=${JSON.stringify(evaluated)}`
  );
  check(
    "TS descriptor evaluator preserves null (unsupported) vs missing (default)",
    aiConfig.resolveModelListOverride("perplexity") === null &&
      aiConfig.resolveModelListOverride("openai") === undefined,
    () =>
      `perplexity=${JSON.stringify(
        aiConfig.resolveModelListOverride("perplexity")
      )} openai=${JSON.stringify(aiConfig.resolveModelListOverride("openai"))}`
  );
}

console.log("\nD. Rust loader consumes the same shared JSON");

const rustRegistry = read("src-tauri/app-core/src/registry/mod.rs");
const rustLib = read("src-tauri/app-core/src/lib.rs");
for (const file of [
  "ai-providers.json",
  "stt-providers.json",
  "model-list-overrides.json",
]) {
  check(
    `Rust registry embeds shared/${file} via include_str!`,
    new RegExp(
      `include_str!\\(\\s*"[^"]*shared/${file.replace(".", "\\.")}"\\s*\\)`
    ).test(rustRegistry),
    () => "missing include_str! reference to the shared JSON file"
  );
}
check(
  "Rust hyperly-core exports the registry module",
  /\bpub\s+mod\s+registry\s*;/.test(rustLib) &&
    /\bpub\s+use\s+registry::/.test(rustLib),
  () => "src-tauri/app-core/src/lib.rs must export registry"
);
check(
  "Rust registry structs deserialize camelCase data",
  /#\[serde\(rename_all = "camelCase"\)\]/.test(rustRegistry),
  () => "missing serde camelCase on registry structs"
);

console.log("\n" + "=".repeat(72));
if (failures.length === 0) {
  console.log(
    "PASS - Rust and TypeScript share one AI/STT registry source of truth:\n" +
      "       provider/model/protocol ids and descriptors are identical."
  );
  process.exit(0);
}
console.log(`FAIL - ${failures.length} shared-registry checks failed:`);
for (const failure of failures) {
  console.log(`  - ${failure.name}: ${failure.detail}`);
}
process.exit(1);
