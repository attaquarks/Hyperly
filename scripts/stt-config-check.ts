// STT provider/model configuration + Urdu text compatibility guard.
//
// Drives the REAL modules with an injected fetch (no network, no Tauri):
//   A. Registry: six built-in providers — five streaming-only (Deepgram,
//      ElevenLabs, OpenAI, AssemblyAI, Gemini Live) and Groq Whisper as the
//      only batch provider. Azure, IBM and Google Chirp are gone. Every model
//      declares only the two user-facing language modes (auto | single),
//      honest capability states (tested|documented|unsupported), and Urdu is
//      only advertised where the language list actually has it.
//   B/C. Batch requests: streaming-only providers refuse with an explicit
//      error (no hidden batch path) and Groq builds the documented multipart
//      request. Validation rejects unsupported model/language/mode/advanced
//      combinations BEFORE any network call; legacy hint variables are
//      silently ignored.
//   D. Streaming: every streaming-capable provider resolves a session config
//      with the right protocol/model/language; Groq resolves none.
//   E. Urdu text: native Urdu survives echo-align, mic-echo-dedup and the
//      question gate; English behaviour is unchanged (regression).
//
// Run with: node --experimental-strip-types scripts/stt-config-check.ts

import { register } from "node:module";
import { readFileSync, statSync } from "node:fs";
import { dirname, resolve as resolvePath, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolvePath(dirname(fileURLToPath(import.meta.url)), "..");
const HOOK = `
import { statSync } from "node:fs";
import { pathToFileURL, fileURLToPath } from "node:url";
import { dirname, resolve as resolvePath, sep } from "node:path";
const ROOT = ${JSON.stringify(ROOT)};
const SRC = resolvePath(ROOT, "src") + sep;
const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };
export async function resolve(specifier, context, nextResolve) {
  let base = null;
  if (specifier.startsWith("@/")) {
    base = resolvePath(SRC, specifier.slice(2));
  } else if (
    (specifier.startsWith("./") || specifier.startsWith("../")) &&
    context.parentURL &&
    context.parentURL.startsWith("file:")
  ) {
    const parent = fileURLToPath(context.parentURL);
    if (parent.startsWith(SRC)) base = resolvePath(dirname(parent), specifier);
  }
  if (base) {
    for (const candidate of [base, base + ".ts", base + ".tsx", base + sep + "index.ts", base + sep + "index.tsx"]) {
      if (isFile(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true };
    }
  }
  return nextResolve(specifier, context);
}
`;
register(`data:text/javascript,${encodeURIComponent(HOOK)}`, import.meta.url);

type Failure = { name: string; problem: string };
const failures: Failure[] = [];
const check = (name: string, condition: boolean, detail: () => string) => {
  if (condition) {
    console.log(`  ok    ${name}`);
  } else {
    failures.push({ name, problem: detail() });
    console.log(`  FAIL  ${name}\n        ${detail()}`);
  }
};

const sttModels = await import("../src/config/stt.models.ts");
const sttRequest = await import("../src/lib/stt-request.ts");
const byok = await import("../src/lib/byok.ts");
const sttFunction = await import("../src/lib/functions/stt.function.ts");
const sttConstants = await import("../src/config/stt.constants.ts");
const sttProfile = await import("../src/lib/stt-profile.ts");
const echoAlign = await import("../src/lib/echo-align.ts");
const micEchoDedup = await import("../src/lib/mic-echo-dedup.ts");
const responsePolicy = await import("../src/lib/response-policy.ts");

const providers = sttConstants.SPEECH_TO_TEXT_PROVIDERS;
const providerById = (id: string) => {
  const provider = providers.find((p: any) => p.id === id);
  if (!provider) throw new Error(`missing built-in provider ${id}`);
  return provider;
};

console.log("=".repeat(72));
console.log("A. registry and capability honesty");
console.log("=".repeat(72));

for (const def of sttModels.STT_PROVIDER_DEFINITIONS) {
  check(
    `${def.providerId} has structured models with a valid default`,
    def.models.length > 0 &&
      def.models.some((m: any) => m.id === def.defaultModelId),
    () => `models=${def.models.map((m: any) => m.id).join(",")}`
  );
  for (const model of def.models) {
    const states = Object.values(model.capabilities).map((c: any) => c.status);
    check(
      `${def.providerId}/${model.id} capability states are honest`,
      states.every((s: string) =>
        ["tested", "documented", "unsupported"].includes(s)
      ),
      () => `states=${states.join(",")}`
    );
    check(
      `${def.providerId}/${model.id} default mode is supported`,
      model.languageModes.includes(model.defaultMode),
      () => `default=${model.defaultMode} modes=${model.languageModes.join(",")}`
    );
    const urdu = model.capabilities.urdu;
    const hasUrdu =
      model.languages.includes("ur") ||
      model.languages.some((l: string) => l.startsWith("ur-"));
    check(
      `${def.providerId}/${model.id} Urdu advertised only when listed`,
      urdu.status === "unsupported" || hasUrdu,
      () => `urdu=${urdu.status} languages include ur=${hasUrdu}`
    );
    const streaming = model.capabilities.streaming;
    check(
      `${def.providerId}/${model.id} streaming advertised only with an adapter`,
      (streaming.status !== "unsupported") === !!model.streamingProtocol,
      () => `streaming=${streaming.status} protocol=${model.streamingProtocol ?? "none"}`
    );
  }
}

const nova3 = sttModels.getSttModelDefinition("deepgram-stt", "nova-3")!;
check(
  "Deepgram Nova-3: auto + single, Urdu is single-language only",
  nova3.languages.includes("ur") &&
    nova3.languageModes.includes("auto") &&
    nova3.languageModes.includes("single"),
  () => `languages has ur=${nova3.languages.includes("ur")} modes=${nova3.languageModes.join(",")}`
);
const nova2 = sttModels.getSttModelDefinition("deepgram-stt", "nova-2")!;
check(
  "Deepgram Nova-2 (legacy): auto-detect disabled (single only)",
  nova2.legacy === true &&
    JSON.stringify(nova2.languageModes) === JSON.stringify(["single"]) &&
    nova2.defaultMode === "single",
  () => `legacy=${nova2.legacy} modes=${nova2.languageModes.join(",")} default=${nova2.defaultMode}`
);
check(
  "Exactly the required model ids exist per provider",
  JSON.stringify(
    sttModels.STT_PROVIDER_DEFINITIONS.map((def: any) => [
      def.providerId,
      def.models.map((m: any) => m.id),
    ])
  ) ===
    JSON.stringify([
      ["deepgram-stt", ["nova-3", "nova-2"]],
      ["elevenlabs-stt", ["scribe_v3_live", "scribe_v2_realtime"]],
      ["openai-whisper", ["gpt-live-transcribe", "gpt-4o-transcribe"]],
      ["assemblyai-stt", ["assemblyai-stt-3-7-realtime", "universal-3-6-pro"]],
      ["gemini-stt", ["gemini-transcribe-live-1", "gemini-3.5-transcribe-live"]],
      ["sarvam-stt", ["saaras:v4"]],
      ["groq", ["whisper-large-v3-turbo", "whisper-large-v3"]],
    ]),
  () =>
    JSON.stringify(
      sttModels.STT_PROVIDER_DEFINITIONS.map((def: any) => [
        def.providerId,
        def.models.map((m: any) => m.id),
      ])
    )
);
check(
  "Legacy models carry (legacy) in the label, never in the id",
  sttModels.STT_PROVIDER_DEFINITIONS.every((def: any) =>
    def.models.every(
      (m: any) =>
        (/\(legacy\)/.test(m.label) === (m.legacy === true)) &&
        !m.id.includes("legacy")
    )
  ),
  () => "legacy marker mismatch between label and id"
);
check(
  "Every streaming-provider model supports auto|single except Nova-2",
  sttModels.STT_PROVIDER_DEFINITIONS.filter(
    (def: any) => def.providerId !== "groq" && def.providerId !== "deepgram-stt"
  ).every((def: any) =>
    def.models.every(
      (m: any) =>
        m.languageModes.includes("auto") && m.languageModes.includes("single")
    )
  ) &&
    sttModels
      .getSttProviderDefinition("deepgram-stt")!
      .models.filter((m: any) => m.id !== "nova-2")
      .every(
        (m: any) =>
          m.languageModes.includes("auto") && m.languageModes.includes("single")
      ),
  () => "a model is missing auto or single mode"
);
check(
  "Removed providers (Azure, IBM Watson, Google Chirp) are absent",
  !["azure-stt", "ibm-watson-stt", "google-stt"].some(
    (id) =>
      !!sttModels.getSttProviderDefinition(id) ||
      providers.some((p: any) => p.id === id)
  ),
  () => "a removed provider is still registered"
);
check(
  "Built-in provider list is the six streaming providers + Groq",
  JSON.stringify(providers.map((p: any) => p.id)) ===
    JSON.stringify([
      "deepgram-stt",
      "elevenlabs-stt",
      "openai-whisper",
      "assemblyai-stt",
      "gemini-stt",
      "sarvam-stt",
      "groq",
    ]),
  () => `providers=${providers.map((p: any) => p.id).join(",")}`
);
check(
  "Streaming providers have NO batch endpoint configured (empty curl, streamingBaseUrl only)",
  providers
    .filter((p: any) => p.id !== "groq")
    .every(
      (p: any) =>
        p.curl === "" &&
        typeof p.streamingBaseUrl === "string" &&
        p.streamingBaseUrl.startsWith("https://")
    ),
  () => "a streaming provider still carries a batch curl"
);
check(
  "Groq is batch-only (batch curl, no streaming endpoint, no streaming adapter)",
  (() => {
    const groqProvider = providerById("groq");
    const groqDef = sttModels.getSttProviderDefinition("groq")!;
    return (
      groqProvider.curl.includes("/audio/transcriptions") &&
      !groqProvider.streamingBaseUrl &&
      groqDef.models.every((m: any) => m.streamingProtocol === undefined)
    );
  })(),
  () => "Groq has a streaming endpoint or adapter, or lost its batch curl"
);
const scribe3 = sttModels.getSttModelDefinition(
  "elevenlabs-stt",
  "scribe_v3_live"
)!;
check(
  "ElevenLabs Scribe v3 Live supports Urdu + auto language",
  scribe3.languages.includes("ur") &&
    scribe3.streamingProtocol === "elevenlabs" &&
    scribe3.languageModes.includes("auto"),
  () => `ur=${scribe3.languages.includes("ur")} proto=${scribe3.streamingProtocol}`
);
const scribe2 = sttModels.getSttModelDefinition(
  "elevenlabs-stt",
  "scribe_v2_realtime"
)!;
check(
  "ElevenLabs Scribe v2 Realtime (legacy) supports auto language",
  scribe2.legacy === true &&
    scribe2.streamingProtocol === "elevenlabs" &&
    scribe2.languageModes.includes("auto"),
  () => `legacy=${scribe2.legacy} proto=${scribe2.streamingProtocol}`
);
const gpt = sttModels.getSttModelDefinition("openai-whisper", "gpt-live-transcribe")!;
check(
  "OpenAI gpt-live-transcribe streams over the openai protocol",
  gpt.streamingProtocol === "openai" &&
    gpt.languageModes.includes("auto") &&
    sttModels.getSttModelDefinition("openai-whisper", "gpt-4o-transcribe")?.legacy === true,
  () => `proto=${gpt.streamingProtocol}`
);
const aai = sttModels.getSttModelDefinition(
  "assemblyai-stt",
  "assemblyai-stt-3-7-realtime"
)!;
const aaiLegacy = sttModels.getSttModelDefinition(
  "assemblyai-stt",
  "universal-3-6-pro"
)!;
check(
  "AssemblyAI main lists Urdu; legacy auto-detect is limited to EN/ES/FR/DE/IT/PT",
  aai.streamingProtocol === "assemblyai" &&
    aai.languages.includes("ur") &&
    aaiLegacy.legacy === true &&
    JSON.stringify(aaiLegacy.languages) ===
      JSON.stringify(["en", "es", "fr", "de", "it", "pt"]),
  () => `aai ur=${aai.languages.includes("ur")} legacy=${JSON.stringify(aaiLegacy.languages)}`
);
const gemini = sttModels.getSttModelDefinition(
  "gemini-stt",
  "gemini-transcribe-live-1"
)!;
check(
  "Gemini Live streams over the gemini protocol and does NOT claim Urdu",
  gemini.streamingProtocol === "gemini" &&
    !gemini.languages.includes("ur") &&
    gemini.capabilities.urdu.status === "unsupported" &&
    sttModels.getSttModelDefinition("gemini-stt", "gemini-3.5-transcribe-live")?.streamingProtocol === "gemini" &&
    !sttModels.getSttModelDefinition("gemini-stt", "gemini-3.5-transcribe-live")?.label.includes("legacy"),
  () => `proto=${gemini.streamingProtocol} ur=${gemini.languages.includes("ur")} cap=${gemini.capabilities.urdu.status}`
);

console.log("=".repeat(72));
console.log("B/C. batch request configuration + validation");
console.log("=".repeat(72));

const audioBlob = () =>
  new Blob([new Uint8Array(64).fill(3)], { type: "audio/wav" });

type InvokeCall = { command: string; args: any };
const recordInvoke = (reply?: (args: any) => any) => {
  const calls: InvokeCall[] = [];
  const impl = async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === "stt_transcribe_batch") {
      return reply ? reply(args?.request) : { status: "ok", text: "ok" };
    }
    if (command === "transliterate_hinglish") {
      return (args?.text as string) ?? "";
    }
    if (command === "stt_cancel_batch") return true;
    return undefined;
  };
  return { impl, calls };
};

const runFetch = async (
  providerId: string,
  variables: Record<string, string>,
  reply?: (args: any) => any
) => {
  const { impl, calls } = recordInvoke(reply);
  const result = await sttFunction.fetchSTT({
    provider: providerById(providerId),
    selectedProvider: {
      provider: providerId,
      variables: { api_key: "k", ...variables },
    },
    audio: audioBlob(),
    invokeImpl: impl,
  });
  return {
    result,
    calls: calls.filter((call) => call.command === "stt_transcribe_batch"),
    allCalls: calls,
  };
};

// --- Streaming-only providers refuse batch before any Rust command ---
for (const streamingId of [
  "deepgram-stt",
  "elevenlabs-stt",
  "openai-whisper",
  "assemblyai-stt",
  "gemini-stt",
  "sarvam-stt",
]) {
  const { result, calls } = await runFetch(streamingId, {});
  check(
    `${streamingId} refuses batch requests (streaming-only)`,
    result.status === "error" &&
      result.message.includes("streaming transcription only") &&
      calls.length === 0,
    () => `result=${JSON.stringify(result)} calls=${calls.length}`
  );
}

// --- Groq (the only batch provider) delegates to stt_transcribe_batch ---
{
  const { result, calls } = await runFetch("groq", {
    model: "whisper-large-v3",
    stt_language_mode: "auto",
  });
  const request = calls[0]?.args?.request;
  check(
    "Groq auto delegates to Rust stt_transcribe_batch with model and variables",
    result.status === "ok" &&
      calls.length === 1 &&
      request?.providerId === "groq" &&
      request?.variables?.model === "whisper-large-v3" &&
      request?.variables?.stt_language_mode === "auto" &&
      typeof request?.audioBase64 === "string" &&
      request.audioBase64.length > 0 &&
      request?.fileName === "audio.wav",
    () => `result=${JSON.stringify(result)} request=${JSON.stringify(request)}`
  );
}
{
  const { result, calls } = await runFetch("groq", {
    model: "whisper-large-v3-turbo",
    stt_language_mode: "single",
    stt_language: "ur",
    stt_prompt: "product names",
  });
  const request = calls[0]?.args?.request;
  check(
    "Groq single Urdu forwards model/language mode/language + mapped prompt to Rust",
    result.status === "ok" &&
      request?.variables?.model === "whisper-large-v3-turbo" &&
      request?.variables?.stt_language_mode === "single" &&
      request?.variables?.stt_language === "ur" &&
      request?.variables?.prompt === "product names",
    () => `request=${JSON.stringify(request)}`
  );
}

// --- Validation rejects before any Rust command call ---
const rejectsBeforeNetwork = async (
  label: string,
  providerId: string,
  variables: Record<string, string>,
  needle: string
) => {
  const { result, calls } = await runFetch(providerId, variables);
  check(
    label,
    result.status === "error" &&
      result.message.includes(needle) &&
      calls.length === 0,
    () => `result=${JSON.stringify(result)} batchCalls=${calls.length}`
  );
};

await rejectsBeforeNetwork(
  "unknown model rejected before any command",
  "openai-whisper",
  { model: "does-not-exist" },
  "Unsupported model"
);
await rejectsBeforeNetwork(
  "Deepgram Nova-2 rejects Urdu (not in its language list)",
  "deepgram-stt",
  { model: "nova-2", stt_language_mode: "single", stt_language: "ur" },
  "not supported"
);
await rejectsBeforeNetwork(
  "Gemini rejects Urdu (not in the Live locale list)",
  "gemini-stt",
  { model: "gemini-transcribe-live-1", stt_language_mode: "single", stt_language: "ur" },
  "not supported"
);
await rejectsBeforeNetwork(
  "Groq rejects the removed multilingual mode",
  "groq",
  { model: "whisper-large-v3", stt_language_mode: "multilingual" },
  "not supported"
);
await rejectsBeforeNetwork(
  "stale advanced param from another model rejected",
  "groq",
  { model: "whisper-large-v3", stt_numbers_format: "digits" },
  "not supported"
);

// --- Custom STT providers: save profile mapping + saved-row batch delegation ---
{
  const provider = {
    id: "custom-batch-e2e",
    name: "Custom batch E2E",
    curl: "",
    isCustom: true,
    customStt: {
      autoDetectLanguage: false,
      batch: {
        enabled: true,
        url: "http://127.0.0.1:59999/audio/transcriptions",
        apiKey: "batch.apiKey",
        model: "custom-model",
        authType: "header",
        authHeader: "Authorization",
        authPrefix: "Bearer",
        queryParams: "",
        extraHeaders: "",
        bodyType: "multipart",
        audioField: "file",
        extraFields: "model={{MODEL}}",
        responseType: "json",
        responseTextPath: "text",
      },
    },
  };
  const saveInput = sttProfile.buildSttProviderSaveInput(provider, {
    api_key: "typed-save-key",
    stt_language_mode: "auto",
    stt_language: "ur",
  });
  check(
    "customStt.batch maps to stt_provider_save profile with the typed key separated",
    saveInput.id === "custom-batch-e2e" &&
      saveInput.name === "Custom batch E2E" &&
      saveInput.profile.url ===
        "http://127.0.0.1:59999/audio/transcriptions" &&
      saveInput.profile.model === "custom-model" &&
      saveInput.profile.authHeader === "Authorization" &&
      saveInput.profile.responseTextPath === "text" &&
      saveInput.profile.apiKey === "typed-save-key" &&
      saveInput.profile.language === "" &&
      saveInput.stream == null &&
      saveInput.autoDetectLanguage === false,
    () => `saveInput=${JSON.stringify(saveInput)}`
  );

  const singleInput = sttProfile.buildSttProviderSaveInput(provider, {
    api_key: "typed-save-key",
    stt_language_mode: "single",
    stt_language: "ur",
  });
  check(
    "customStt.batch single language survives save mapping",
    singleInput.profile.language === "ur",
    () => `saveInput=${JSON.stringify(singleInput)}`
  );

  // fetchSTT no longer builds a profile or carries a key: Rust resolves the
  // saved provider row and origin-bound keychain secret by providerId.
  const { impl, calls } = recordInvoke(() => ({ status: "ok", text: "custom ok" }));
  const result = await sttFunction.fetchSTT({
    provider,
    selectedProvider: {
      provider: "custom-batch-e2e",
      variables: { api_key: "typed-save-key" },
    },
    audio: audioBlob(),
    invokeImpl: impl,
  });
  const request = calls[0]?.args?.request;
  check(
    "custom STT fetch delegates to stt_transcribe_batch by providerId only (no profile/secret)",
    result.status === "ok" &&
      result.text === "custom ok" &&
      calls[0]?.command === "stt_transcribe_batch" &&
      request?.providerId === "custom-batch-e2e" &&
      request?.custom === undefined &&
      !JSON.stringify(request ?? {}).includes("typed-save-key"),
    () => `result=${JSON.stringify(result)} request=${JSON.stringify(request)}`
  );
}

// --- Built-in Groq save profile is generated from structured config ---
{
  const saved = sttProfile.buildSttProviderSaveInput(providerById("groq"), {
    model: "whisper-large-v3",
    stt_language_mode: "single",
    stt_language: "en",
    prompt: "product names",
  });
  const fields = String(saved.profile.extraFields ?? "");
  check(
    "Groq save profile maps to the structured multipart endpoint without curl parsing",
    saved.profile.url === "https://api.groq.com/openai/v1/audio/transcriptions" &&
      saved.profile.authType === "header" &&
      saved.profile.authHeader === "Authorization" &&
      saved.profile.authPrefix === "Bearer" &&
      saved.profile.bodyType === "multipart" &&
      saved.profile.audioField === "file" &&
      saved.profile.model === "whisper-large-v3" &&
      saved.profile.language === "en" &&
      saved.profile.prompt === "product names" &&
      fields.includes("model={{MODEL}}") &&
      fields.includes("language={{LANGUAGE}}") &&
      fields.includes("prompt={{PROMPT}}") &&
      fields.includes("response_format=text") &&
      saved.stream == null,
    () => `saved=${JSON.stringify(saved)}`
  );
  const auto = sttProfile.buildSttProviderSaveInput(providerById("groq"), {
    model: "whisper-large-v3-turbo",
    stt_language_mode: "auto",
  });
  check(
    "Groq auto save omits the language form field",
    !String(auto.profile.extraFields ?? "").includes("language=") &&
      auto.profile.language === undefined,
    () => `profile=${JSON.stringify(auto.profile)}`
  );
}

{
  // Legacy hint/multilingual variables are dropped before the Rust call.
  const { result, calls } = await runFetch("groq", {
    model: "whisper-large-v3",
    stt_language_mode: "auto",
    stt_language_hints: "en,ur",
    stt_multilingual_mode: "true",
  });
  const request = calls[0]?.args?.request;
  const selection = sttRequest.resolveSttSelection(providerById("groq"), {
    model: "whisper-large-v3",
    stt_language_mode: "auto",
    stt_language_hints: "en,ur",
    stt_multilingual_mode: "true",
  });
  check(
    "legacy stt_language_hints / stt_multilingual_mode are ignored",
    result.status === "ok" &&
      selection.ok &&
      !JSON.stringify(request?.variables ?? {}).includes("language_hints") &&
      !JSON.stringify(request?.variables ?? {}).includes("multilingual_mode"),
    () => `result=${JSON.stringify(result)} request=${JSON.stringify(request)}`
  );
}

console.log("=".repeat(72));
console.log("D. streaming session configs (protocol/model/language)");
console.log("=".repeat(72));

const streamVars = (
  extra: Record<string, string> = {}
): Record<string, string> => ({ api_key: "k", ...extra });

{
  const config = byok.resolveSttStreamConfig(
    providerById("deepgram-stt"),
    streamVars({ model: "nova-3", stt_language_mode: "single", stt_language: "ur" })
  );
  check(
    "Deepgram streaming: single Urdu => protocol deepgram, language=ur",
    !!config &&
      config.protocol === "deepgram" &&
      config.model === "nova-3" &&
      config.language === "ur" &&
      config.base_url === "https://api.deepgram.com",
    () => `config=${JSON.stringify(config)}`
  );
}
{
  const config = byok.resolveSttStreamConfig(
    providerById("deepgram-stt"),
    streamVars({ model: "nova-3", stt_language_mode: "auto" })
  );
  check(
    "Deepgram streaming: auto => language=multi (native multilingual detector)",
    !!config && config.language === "multi",
    () => `config=${JSON.stringify(config)}`
  );
}
{
  const config = byok.resolveSttStreamConfig(
    providerById("elevenlabs-stt"),
    streamVars({ model: "scribe_v3_live", stt_language_mode: "auto" })
  );
  check(
    "ElevenLabs streaming: scribe_v3_live, auto omits language",
    !!config &&
      config.protocol === "elevenlabs" &&
      config.model === "scribe_v3_live" &&
      config.language === undefined &&
      config.base_url === "https://api.elevenlabs.io",
    () => `config=${JSON.stringify(config)}`
  );
}
{
  const config = byok.resolveSttStreamConfig(
    providerById("elevenlabs-stt"),
    streamVars({ model: "scribe_v2_realtime", stt_language_mode: "auto" })
  );
  check(
    "ElevenLabs legacy streaming: scribe_v2_realtime still uses the adapter",
    !!config &&
      config.protocol === "elevenlabs" &&
      config.model === "scribe_v2_realtime",
    () => `config=${JSON.stringify(config)}`
  );
}
{
  const config = byok.resolveSttStreamConfig(
    providerById("openai-whisper"),
    streamVars({
      model: "gpt-live-transcribe",
      stt_language_mode: "single",
      stt_language: "ur",
    })
  );
  const legacy = byok.resolveSttStreamConfig(
    providerById("openai-whisper"),
    streamVars({ model: "gpt-4o-transcribe", stt_language_mode: "auto" })
  );
  check(
    "OpenAI streaming: gpt-live-transcribe and legacy gpt-4o-transcribe",
    !!config &&
      config.protocol === "openai" &&
      config.model === "gpt-live-transcribe" &&
      config.language === "ur" &&
      config.base_url === "https://api.openai.com" &&
      !!legacy &&
      legacy.model === "gpt-4o-transcribe" &&
      legacy.language === undefined,
    () => `config=${JSON.stringify(config)} legacy=${JSON.stringify(legacy)}`
  );
}
{
  const config = byok.resolveSttStreamConfig(
    providerById("assemblyai-stt"),
    streamVars({
      model: "assemblyai-stt-3-7-realtime",
      stt_language_mode: "single",
      stt_language: "ur",
    })
  );
  const legacy = byok.resolveSttStreamConfig(
    providerById("assemblyai-stt"),
    streamVars({
      model: "universal-3-6-pro",
      stt_language_mode: "single",
      stt_language: "fr",
    })
  );
  check(
    "AssemblyAI streaming: main + legacy on streaming.assemblyai.com",
    !!config &&
      config.protocol === "assemblyai" &&
      config.model === "assemblyai-stt-3-7-realtime" &&
      config.language === "ur" &&
      config.base_url === "https://streaming.assemblyai.com" &&
      !!legacy &&
      legacy.model === "universal-3-6-pro" &&
      legacy.language === "fr",
    () => `config=${JSON.stringify(config)} legacy=${JSON.stringify(legacy)}`
  );
}
{
  const config = byok.resolveSttStreamConfig(
    providerById("gemini-stt"),
    streamVars({
      model: "gemini-transcribe-live-1",
      stt_language_mode: "single",
      stt_language: "ar-EG",
    })
  );
  const auto = byok.resolveSttStreamConfig(
    providerById("gemini-stt"),
    streamVars({ model: "gemini-transcribe-live-1", stt_language_mode: "auto" })
  );
  const legacy = byok.resolveSttStreamConfig(
    providerById("gemini-stt"),
    streamVars({ model: "gemini-3.5-transcribe-live", stt_language_mode: "auto" })
  );
  check(
    "Gemini streaming: main + legacy, single locale passed, auto omits it",
    !!config &&
      config.protocol === "gemini" &&
      config.model === "gemini-transcribe-live-1" &&
      config.language === "ar-EG" &&
      config.base_url === "https://generativelanguage.googleapis.com" &&
      !!auto &&
      auto.language === undefined &&
      !!legacy &&
      legacy.model === "gemini-3.5-transcribe-live",
    () => `config=${JSON.stringify(config)} auto=${JSON.stringify(auto)} legacy=${JSON.stringify(legacy)}`
  );
}
{
  const sarvam = sttModels.getSttModelDefinition("sarvam-stt", "saaras:v4")!;
  const single = byok.resolveSttStreamConfig(
    providerById("sarvam-stt"),
    streamVars({
      model: "saaras:v4",
      stt_language_mode: "single",
      stt_language: "ur-IN",
    })
  );
  const auto = byok.resolveSttStreamConfig(
    providerById("sarvam-stt"),
    streamVars({ model: "saaras:v4", stt_language_mode: "auto" })
  );
  check(
    "Sarvam saaras:v4 streams over sarvam protocol with translit mode and language",
    sarvam.streamingProtocol === "sarvam" &&
      sarvam.languages.includes("ur-IN") &&
      sarvam.capabilities.urdu.status === "documented" &&
      !!single &&
      single.protocol === "sarvam" &&
      single.model === "saaras:v4" &&
      single.base_url === "https://api.sarvam.ai" &&
      single.language === "ur-IN" &&
      !!auto &&
      auto.language === undefined,
    () => `single=${JSON.stringify(single)} auto=${JSON.stringify(auto)}`
  );
}
{
  const groq = byok.resolveSttStreamConfig(
    providerById("groq"),
    streamVars({ model: "whisper-large-v3" })
  );
  check(
    "Groq resolves no streaming session (batch-only)",
    groq === null,
    () => `groq=${JSON.stringify(groq)}`
  );
  check(
    "isStreamingCapableStt: true for all six streaming providers, false for Groq",
    [
      "deepgram-stt",
      "elevenlabs-stt",
      "openai-whisper",
      "assemblyai-stt",
      "gemini-stt",
      "sarvam-stt",
    ].every((id) => byok.isStreamingCapableStt(providerById(id), {}) === true) &&
      byok.isStreamingCapableStt(providerById("groq"), {
        model: "whisper-large-v3",
      }) === false,
    () => "isStreamingCapableStt misclassified a provider"
  );
}
{
  const customStreaming = byok.buildByokProvider(
    {
      name: "My ElevenLabs proxy",
      baseUrl: "https://proxy.example.com",
      apiKey: "k",
      model: "scribe_v3_live",
      streaming: true,
      protocol: "elevenlabs",
      autoDetectLanguage: true,
    },
    "stt"
  );
  const provider = { ...customStreaming, id: "custom-stt-1", isCustom: true };
  const config = byok.resolveSttStreamConfig(provider, {
    stt_language_mode: "single",
    stt_language: "ur",
  });
  const auto = byok.resolveSttStreamConfig(provider, {
    stt_language_mode: "auto",
  });
  check(
    "custom streaming provider: chosen protocol + language mode reach the shared engine",
    provider.byok?.protocol === "elevenlabs" &&
      provider.byok?.autoDetectLanguage === true &&
      !!config &&
      config.protocol === "elevenlabs" &&
      config.base_url === "https://proxy.example.com" &&
      config.model === "scribe_v3_live" &&
      config.language === "ur" &&
      !!auto &&
      auto.language === undefined &&
      byok.isStreamingCapableStt(provider, {}) === true,
    () => `config=${JSON.stringify(config)} auto=${JSON.stringify(auto)}`
  );
  const customBatch = byok.buildByokProvider(
    {
      name: "My batch server",
      baseUrl: "https://batch.example.com/v1",
      apiKey: "k",
      model: "whisper-1",
      streaming: false,
    },
    "stt"
  );
  const batchProvider = { ...customBatch, id: "custom-stt-2", isCustom: true };
  check(
    "custom non-streaming provider: batch curl exists, streaming resolves nothing",
    batchProvider.curl.includes("/audio/transcriptions") &&
      byok.resolveSttStreamConfig(batchProvider, {}) === null &&
      byok.isStreamingCapableStt(batchProvider, {}) === false,
    () => `curl=${batchProvider.curl}`
  );
}
{
  const streamingProfile = {
    enabled: true,
    url: "http://localhost:9000/ws",
    apiKey: "k",
    model: "my-model",
    authType: "header",
    authHeader: "X-Api-Key",
    authPrefix: "Token",
    queryParams: "language={{LANGUAGE}}",
    extraHeaders: "X-Model: {{MODEL}}",
    audioEncoding: "pcm_s16le",
    sampleRate: 16000,
    frameType: "binary",
    audioTemplate: "",
    initMessage: "",
    startMessage: '{"event":"start"}',
    commitMessage: '{"event":"stop"}',
    waitForReady: false,
    readyMarker: "setupComplete",
    partialEventField: "event",
    partialEventValue: "partial",
    partialTextPath: "text",
    finalEventField: "event",
    finalEventValue: "final",
    finalTextPath: "data.text",
    errorTextPath: "",
  };
  const batchProfile = {
    enabled: true,
    url: "http://localhost:9000/batch",
    apiKey: "k",
    model: "my-model",
    authType: "header",
    authHeader: "Authorization",
    authPrefix: "Bearer",
    queryParams: "",
    extraHeaders: "",
    bodyType: "multipart",
    audioField: "file",
    extraFields: "model={{MODEL}}; language={{LANGUAGE}}",
    jsonTemplate: "",
    responseType: "json",
    responseTextPath: "text",
  };
  const provider: any = {
    id: "custom-stt-profile",
    name: "Custom profile",
    isCustom: true,
    curl: "",
    responseContentPath: "text",
    streaming: true,
    customStt: {
      autoDetectLanguage: true,
      streaming: streamingProfile,
      batch: batchProfile,
    },
  };
  const cfg = byok.resolveSttStreamConfig(provider, {
    stt_language_mode: "single",
    stt_language: "ur-IN",
  });
  check(
    "custom STT declarative profile: streaming wire config + language + batch coexist",
    !!cfg &&
      cfg.protocol === "custom" &&
      cfg.base_url === "http://localhost:9000/ws" &&
      cfg.model === "my-model" &&
      cfg.language === "ur-IN" &&
      cfg.custom?.finalEventValue === "final" &&
      cfg.custom?.finalTextPath === "data.text" &&
      cfg.custom?.startMessage === '{"event":"start"}' &&
      provider.customStt.batch.enabled === true &&
      provider.customStt.batch.url === "http://localhost:9000/batch" &&
      byok.isStreamingCapableStt(provider, {}) === true,
    () => `cfg=${JSON.stringify(cfg)}`
  );
}

console.log("=".repeat(72));
console.log("E. Urdu text survives echo/dedup/policy; English unchanged");
console.log("=".repeat(72));

{
  const urdu = "یہ ایک اہم بات ہے";
  const stripped = echoAlign.stripEcho(urdu, []);
  check(
    "stripEcho keeps pure Urdu text intact (no false echo)",
    !stripped.fullyEchoed && stripped.keptText.trim() === urdu,
    () => JSON.stringify(stripped)
  );
}
{
  // Mixed Urdu-English: the English echo part is masked, Urdu survives.
  const mic = "hello world یہ ایک اہم بات ہے";
  const system = ["hello world"];
  const stripped = echoAlign.stripEcho(mic, system);
  check(
    "stripEcho masks echoed English and keeps the Urdu tail",
    stripped.keptText.includes("یہ") && !stripped.fullyEchoed,
    () => JSON.stringify(stripped)
  );
}
{
  const urduTokens = micEchoDedup.normalizeUtterance("کیا حال ہے");
  check(
    "normalizeUtterance keeps Urdu tokens (was empty under Latin-only filter)",
    urduTokens.length >= 3,
    () => `tokens=${JSON.stringify(urduTokens)}`
  );
}
{
  const englishTokens = micEchoDedup.normalizeUtterance("hello there friend");
  check(
    "English tokenization unchanged",
    JSON.stringify(englishTokens) === JSON.stringify(["hello", "there", "friend"]),
    () => `tokens=${JSON.stringify(englishTokens)}`
  );
}
{
  const now = 100;
  const contained = micEchoDedup.isMicEchoOfSystem(
    "hello world",
    [{ text: "hello world please", atSeconds: now }],
    now
  );
  const distinct = micEchoDedup.isMicEchoOfSystem(
    "کیا حال ہے",
    [{ text: "hello world please", atSeconds: now }],
    now
  );
  check(
    "echo dedup: containment still detected, Urdu vs English not falsely matched",
    contained === true && distinct === false,
    () => `contained=${contained} distinct=${distinct}`
  );
}
{
  const now = 100;
  const urduEcho = micEchoDedup.isMicEchoOfSystem(
    "کیا حال ہے",
    [{ text: "کیا حال ہے", atSeconds: now }],
    now
  );
  check(
    "identical Urdu mic/system text is still detected as echo",
    urduEcho === true,
    () => `result=${urduEcho}`
  );
}
{
  const englishQuestion = responsePolicy.looksLikeQuestion("what is this?");
  const urduQuestion = responsePolicy.looksLikeQuestion("کیا حال ہے؟");
  const urduStatement = responsePolicy.looksLikeQuestion("یہ ایک اہم بات ہے");
  const urduOpener = responsePolicy.looksLikeQuestion("کہاں جا رہے ہو");
  check(
    "question gate: English/Urdu questions pass, Urdu statements don't",
    englishQuestion &&
      urduQuestion &&
      urduOpener &&
      !urduStatement,
    () =>
      `en=${englishQuestion} ur?=${urduQuestion} urStatement=${urduStatement} urOpener=${urduOpener}`
  );
}

console.log("=".repeat(72));
console.log("F. Rust STT module owns request config/execution; legacy TS runtime removed");
console.log("=".repeat(72));

const readSource = (rel: string): string =>
  readFileSync(resolvePath(ROOT, rel), "utf8");
const stripComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
const sttRequestSource = stripComments(readSource("src/lib/stt-request.ts"));
const sttFunctionSource = stripComments(
  readSource("src/lib/functions/stt.function.ts")
);
const sttProfileSource = stripComments(readSource("src/lib/stt-profile.ts"));
check(
  "stt-request.ts is config-only selection helpers (no curl builder/runtime request)",
  /export const resolveSttSelection/.test(sttRequestSource) &&
    /export const stripLegacySttVariables/.test(sttRequestSource) &&
    !/buildSttRequest|curlFromLines|plugin-http|tauriFetch/.test(
      sttRequestSource
    ),
  () => "stt-request.ts still contains a runtime curl/request builder"
);
check(
  "stt.function.ts delegates to the Rust command layer with no legacy curl runtime",
  /sttTranscribeBatch\(/.test(sttFunctionSource) &&
    /sttCancelBatch\(/.test(sttFunctionSource) &&
    /resolveSttSelection\(/.test(sttFunctionSource) &&
    /filterSecretVariables\(/.test(sttFunctionSource) &&
    !/buildSttRequest|buildCurlProfile|curl2Json|curl-to-json|@tauri-apps\/plugin-http|tauriFetch/.test(
      sttFunctionSource
    ),
  () => "stt.function.ts still carries legacy curl/HTTP runtime code"
);
check(
  "stt-profile.ts uses structured profiles only (no curl parsing)",
  /buildSttProviderSaveInput/.test(sttProfileSource) &&
    /buildBuiltinBatchProfile/.test(sttProfileSource) &&
    !/curl2Json|curl-to-json|buildCurlBatchProfile/.test(sttProfileSource),
  () => "stt-profile.ts still parses legacy curl templates"
);
const rustBatchSource = readSource("src-tauri/app-core/src/stt/batch.rs");
const rustModSource = readSource("src-tauri/app-core/src/stt/mod.rs");
const rustStreamSource = readSource("src-tauri/app-core/src/stt/stream.rs");
const rustLegacySource = readSource("src-tauri/app-core/src/stt/legacy.rs");
const rustSttCommands = readSource("src-tauri/src/stt_commands.rs");
const rustLibSource = readSource("src-tauri/src/lib.rs");
const rustSttLib = stripComments(readSource("src/lib/rust/stt.ts"));
check(
  "Rust batch module owns built-in Groq parity, profile validation, execution and redaction",
  /pub fn builtin_batch_config\(/.test(rustBatchSource) &&
    /pub fn from_profile\(/.test(rustBatchSource) &&
    /validate_url\(&url, UrlPolicy::strict\(\)\)/.test(rustBatchSource) &&
    /pub async fn execute_batch\(/.test(rustBatchSource) &&
    /SttResult::error\(/.test(rustBatchSource) &&
    /fn builtin_groq_parity_and_streaming_only_refusal\(/.test(
      rustBatchSource
    ) &&
    /fn multipart_profile_builds_headers_fields_and_response_spec\(/.test(
      rustBatchSource
    ) &&
    /fn json_profile_renders_template_and_path_and_rejects_bad_urls\(/.test(
      rustBatchSource
    ) &&
    /fn executes_multipart_json_and_binary_against_loopback_mock\(/.test(
      rustBatchSource
    ) &&
    /fn errors_are_typed_redacted_and_cancel_short_circuits\(/.test(
      rustBatchSource
    ) &&
    /fn config_validation_errors_and_echoed_request_errors_redact_stt_secrets\(/.test(
      rustBatchSource
    ) &&
    /http:\/\/127\.0\.0\.1:9000\/stt/.test(rustBatchSource),
  () => "Rust batch config/executor tests or URL policy anchors are missing"
);
check(
  "Rust STT module pins typed results, loopback endpoint overrides and streaming URL policy",
  /#\[serde\(tag = "status", rename_all = "snake_case"\)\]/.test(
    rustModSource
  ) &&
    /pub enum SttResult/.test(rustModSource) &&
    /pub fn validate_loopback_endpoint_override\(/.test(rustModSource) &&
    /fn endpoint_override_allows_only_loopback_http_or_https\(/.test(
      rustModSource
    ) &&
    /fn stored_key_override_is_rejected_and_transient_key_loopback_allowed\(/.test(
      rustModSource
    ) &&
    /pub fn validate_stream_url\(/.test(rustStreamSource) &&
    /fn six_builtin_streaming_providers_match_registry_protocols\(/.test(
      rustStreamSource
    ) &&
    /fn custom_draft_round_trips_wire_config_and_enforces_url_policy\(/.test(
      rustStreamSource
    ) &&
    /ws:\/\/localhost:9000\/ws/.test(rustStreamSource) &&
    /fn scrub_query_params_handles_non_first_pairs_and_preserves_structure\(/.test(
      rustLegacySource
    ),
  () => "Rust STT module/stream/legacy tests or anchors are missing"
);
check(
  "Tauri STT command wrappers and command layer drive Rust batch/stream/provider commands",
  ["stt_transcribe_batch", "stt_cancel_batch", "stt_provider_save", "configure_stt_streaming"].every(
    (command) => rustSttLib.includes(command)
  ) &&
    /pub async fn stt_transcribe_batch\(/.test(rustSttCommands) &&
    /pub async fn stt_cancel_batch\(/.test(rustSttCommands) &&
    /pub async fn stt_provider_save\(/.test(rustSttCommands) &&
    /resolve_batch_request\(/.test(rustSttCommands) &&
    /run_batch_with_cancel\(/.test(rustSttCommands) &&
    /async fn configure_stt_streaming\(/.test(rustLibSource) &&
    /resolve_stream_config_for_command\(/.test(rustLibSource),
  () => "STT TS wrappers/commands no longer map to the Rust command layer"
);

console.log("=".repeat(72));
if (failures.length === 0) {
  console.log("ALL CHECKS PASSED");
} else {
  console.log(`${failures.length} CHECK(S) FAILED:`);
  for (const failure of failures) {
    console.log(`  - ${failure.name}\n      ${failure.problem}`);
  }
  process.exit(1);
}
