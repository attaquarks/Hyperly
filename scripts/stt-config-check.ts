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
import { statSync } from "node:fs";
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
  "Deepgram Nova-3: Urdu is monolingual-only (multi auto-detect excludes it)",
  nova3.languages.includes("ur") &&
    !sttModels
      .getSttProviderDefinition("deepgram-stt")!
      .models.flatMap((m: any) => m.languageModes)
      .includes("multilingual" as any),
  () => `languages has ur=${nova3.languages.includes("ur")}`
);
check(
  "Every model exposes exactly the two language modes auto|single",
  sttModels.STT_PROVIDER_DEFINITIONS.every((def: any) =>
    def.models.every(
      (m: any) =>
        m.languageModes.length === 2 &&
        m.languageModes.includes("auto") &&
        m.languageModes.includes("single")
    )
  ),
  () => "a model exposes a mode other than auto|single"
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
  "Built-in provider list is the five streaming providers + Groq",
  JSON.stringify(providers.map((p: any) => p.id)) ===
    JSON.stringify([
      "deepgram-stt",
      "elevenlabs-stt",
      "openai-whisper",
      "assemblyai-stt",
      "gemini-stt",
      "groq",
    ]),
  () => `providers=${providers.map((p: any) => p.id).join(",")}`
);
const groqDef = sttModels.getSttProviderDefinition("groq")!;
check(
  "Groq is the only batch provider (no streaming adapter on any model)",
  groqDef.models.every((m: any) => m.streamingProtocol === undefined) &&
    sttModels.STT_PROVIDER_DEFINITIONS.filter(
      (def: any) =>
        def.providerId !== "groq" &&
        def.models.some((m: any) => m.streamingProtocol !== undefined)
    ).length === 5,
  () => "streaming adapter present on Groq or missing on a streaming provider"
);
const scribe3 = sttModels.getSttModelDefinition("elevenlabs-stt", "scribe_v3")!;
check(
  "ElevenLabs Scribe v3 supports Urdu and streaming uses scribe_v3_live",
  scribe3.languages.includes("ur") &&
    scribe3.streamingProtocol === "elevenlabs" &&
    scribe3.streamingModelId === "scribe_v3_live" &&
    scribe3.streamingVerification?.liveAudio === true,
  () => `ur=${scribe3.languages.includes("ur")} proto=${scribe3.streamingProtocol} live=${scribe3.streamingVerification?.liveAudio}`
);
const gpt = sttModels.getSttModelDefinition("openai-whisper", "gpt-transcribe")!;
check(
  "OpenAI gpt-transcribe streams via gpt-live-transcribe",
  gpt.streamingProtocol === "openai" &&
    gpt.streamingModelId === "gpt-live-transcribe" &&
    gpt.streamingVerification?.liveAudio === false,
  () => `proto=${gpt.streamingProtocol} model=${gpt.streamingModelId}`
);
const aai = sttModels.getSttModelDefinition(
  "assemblyai-stt",
  "assemblyai-stt-3-7-realtime-agent"
)!;
check(
  "AssemblyAI realtime agent streams over the assemblyai protocol and lists Urdu",
  aai.streamingProtocol === "assemblyai" &&
    aai.languages.includes("ur") &&
    aai.streamingVerification?.liveAudio === false,
  () => `proto=${aai.streamingProtocol} ur=${aai.languages.includes("ur")}`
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
    gemini.streamingVerification?.liveAudio === false,
  () => `proto=${gemini.streamingProtocol} ur=${gemini.languages.includes("ur")} cap=${gemini.capabilities.urdu.status}`
);
check(
  "Only ElevenLabs claims a live-audio round-trip (honesty)",
  sttModels.STT_PROVIDER_DEFINITIONS.flatMap((def: any) =>
    def.models.filter((m: any) => m.streamingVerification?.liveAudio === true)
  ).every((m: any) => m.id === "scribe_v3"),
  () => "a provider without live credentials claims liveAudio=true"
);

console.log("=".repeat(72));
console.log("B/C. batch request configuration + validation");
console.log("=".repeat(72));

const audioBlob = () =>
  new Blob([new Uint8Array(64).fill(3)], { type: "audio/wav" });

type RecordedCall = { url: string; init: RequestInit };
const recordFetch = (body: unknown) => {
  const calls: RecordedCall[] = [];
  const impl = (async (input: any, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return new Response(JSON.stringify(body), { status: 200 });
  }) as unknown as typeof globalThis.fetch;
  return { impl, calls };
};

const defaultReply = (_providerId: string) => ({ text: "ok" });

const runFetch = async (
  providerId: string,
  variables: Record<string, string>
) => {
  const { impl, calls } = recordFetch(defaultReply(providerId));
  const result = await sttFunction.fetchSTT({
    provider: providerById(providerId),
    selectedProvider: {
      provider: providerId,
      variables: { api_key: "k", ...variables },
    },
    audio: audioBlob(),
    fetchImpl: impl,
  });
  return { result, calls };
};

const formMap = (call: RecordedCall | undefined) => {
  const map = new Map<string, string[]>();
  const body = call?.init.body;
  if (body && typeof (body as any).entries === "function") {
    for (const [key, value] of (body as any).entries()) {
      if (typeof value === "string") {
        map.set(key, [...(map.get(key) ?? []), value]);
      }
    }
  }
  return map;
};

// --- Streaming-only providers refuse batch before any network call ---
for (const streamingId of [
  "deepgram-stt",
  "elevenlabs-stt",
  "openai-whisper",
  "assemblyai-stt",
  "gemini-stt",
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

// --- Groq (the only batch provider) ---
{
  const { result, calls } = await runFetch("groq", {
    model: "whisper-large-v3",
    stt_language_mode: "auto",
  });
  const form = formMap(calls[0]);
  check(
    "Groq auto sends model=whisper-large-v3 and omits language",
    result.status === "ok" &&
      form.get("model")?.[0] === "whisper-large-v3" &&
      !form.has("language") &&
      form.get("response_format")?.[0] === "text",
    () => `result=${JSON.stringify(result)} form=${JSON.stringify([...form])}`
  );
}
{
  const { result, calls } = await runFetch("groq", {
    model: "whisper-large-v3-turbo",
    stt_language_mode: "single",
    stt_language: "ur",
    stt_prompt: "product names",
  });
  const form = formMap(calls[0]);
  check(
    "Groq single Urdu sends language=ur and the prompt",
    result.status === "ok" &&
      form.get("language")?.[0] === "ur" &&
      form.get("prompt")?.[0] === "product names",
    () => `form=${JSON.stringify([...form])}`
  );
}

// --- Validation rejects before any network call ---
const rejectsBeforeNetwork = async (
  label: string,
  providerId: string,
  variables: Record<string, string>,
  needle: string
) => {
  let networkCalls = 0;
  const impl = (async () => {
    networkCalls += 1;
    return new Response(JSON.stringify(defaultReply(providerId)), {
      status: 200,
    });
  }) as unknown as typeof globalThis.fetch;
  const result = await sttFunction.fetchSTT({
    provider: providerById(providerId),
    selectedProvider: {
      provider: providerId,
      variables: { api_key: "k", ...variables },
    },
    audio: audioBlob(),
    fetchImpl: impl,
  });
  check(
    label,
    result.status === "error" &&
      result.message.includes(needle) &&
      networkCalls === 0,
    () => `result=${JSON.stringify(result)} networkCalls=${networkCalls}`
  );
};

await rejectsBeforeNetwork(
  "unknown model rejected before network",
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
  "Scribe v2 rejects numbers_format (Scribe v3 only)",
  "elevenlabs-stt",
  { model: "scribe_v2", stt_numbers_format: "digits" },
  "not supported"
);
await rejectsBeforeNetwork(
  "stale advanced param from another model rejected",
  "groq",
  { model: "whisper-large-v3", stt_numbers_format: "digits" },
  "not supported"
);

{
  // Legacy hint/multilingual variables are silently ignored, never emitted.
  const result = sttRequest.buildSttRequest(providerById("groq"), {
    api_key: "k",
    model: "whisper-large-v3",
    stt_language_mode: "auto",
    stt_language_hints: "en,ur",
    stt_multilingual_mode: "true",
  });
  check(
    "legacy stt_language_hints / stt_multilingual_mode are ignored",
    result.ok &&
      !JSON.stringify(result.variables).includes("language_hints") &&
      !JSON.stringify(result.variables).includes("multilingual_mode"),
    () => `result=${JSON.stringify(result.ok ? result.variables : result)}`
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
    streamVars({ model: "scribe_v3", stt_language_mode: "auto" })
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
    providerById("openai-whisper"),
    streamVars({
      model: "gpt-transcribe",
      stt_language_mode: "single",
      stt_language: "ur",
      stt_prompt: "support call",
      stt_keywords: "AC-42, billing",
    })
  );
  check(
    "OpenAI streaming: gpt-live-transcribe with language, prompt, keywords",
    !!config &&
      config.protocol === "openai" &&
      config.model === "gpt-live-transcribe" &&
      config.language === "ur" &&
      config.prompt === "support call" &&
      JSON.stringify(config.keywords) === '["AC-42","billing"]' &&
      config.base_url === "https://api.openai.com",
    () => `config=${JSON.stringify(config)}`
  );
}
{
  const config = byok.resolveSttStreamConfig(
    providerById("assemblyai-stt"),
    streamVars({
      model: "assemblyai-stt-3-7-realtime-agent",
      stt_language_mode: "single",
      stt_language: "ur",
    })
  );
  check(
    "AssemblyAI streaming: protocol assemblyai on streaming.assemblyai.com",
    !!config &&
      config.protocol === "assemblyai" &&
      config.model === "assemblyai-stt-3-7-realtime-agent" &&
      config.language === "ur" &&
      config.base_url === "https://streaming.assemblyai.com",
    () => `config=${JSON.stringify(config)}`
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
  check(
    "Gemini streaming: protocol gemini, single locale passed, auto omits it",
    !!config &&
      config.protocol === "gemini" &&
      config.model === "gemini-transcribe-live-1" &&
      config.language === "ar-EG" &&
      config.base_url === "https://generativelanguage.googleapis.com" &&
      !!auto &&
      auto.language === undefined,
    () => `config=${JSON.stringify(config)} auto=${JSON.stringify(auto)}`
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
}
{
  const legacy = byok.resolveSttStreamConfig(
    providerById("openai-whisper"),
    streamVars({ model: "whisper-1" })
  );
  check(
    "a legacy batch-only model resolves no streaming session",
    legacy === null,
    () => `legacy=${JSON.stringify(legacy)}`
  );
  check(
    "isStreamingCapableStt is false for legacy models and batch providers",
    byok.isStreamingCapableStt(providerById("openai-whisper"), {
      model: "whisper-1",
    }) === false &&
      byok.isStreamingCapableStt(providerById("groq"), {
        model: "whisper-large-v3",
      }) === false &&
      byok.isStreamingCapableStt(providerById("gemini-stt"), {}) === true,
    () => "isStreamingCapableStt misclassified a provider"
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
if (failures.length === 0) {
  console.log("ALL CHECKS PASSED");
} else {
  console.log(`${failures.length} CHECK(S) FAILED:`);
  for (const failure of failures) {
    console.log(`  - ${failure.name}\n      ${failure.problem}`);
  }
  process.exit(1);
}
