// STT provider/model configuration + Urdu text compatibility guard (Phase 1).
//
// Drives the REAL modules with an injected fetch (no network, no Tauri):
//   A. Registry: every built-in provider has structured models, valid default
//      language modes, honest capability states (tested|documented|unsupported),
//      and Urdu is only advertised where the language list actually has it.
//   B. Provider request configuration per provider: English, Urdu, auto-detect
//      and multilingual modes produce the provider's REAL parameters (and the
//      hardcoded English defaults are gone).
//   C. Validation: unsupported language/model combinations, undocumented modes
//      and invalid advanced parameters are rejected BEFORE any network call.
//   D. Streaming: every streaming-capable provider resolves a session config
//      with the right protocol/model/language; batch-only providers (Google,
//      Groq) resolve none.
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
  "Deepgram Nova-3: Urdu is monolingual-only, multilingual hints exclude it",
  nova3.languages.includes("ur") && !nova3.languageHintCodes!.includes("ur"),
  () => `languages has ur=${nova3.languages.includes("ur")}`
);
const chirp3 = sttModels.getSttModelDefinition("google-stt", "chirp_3")!;
check(
  "Google Chirp 3 does not claim multilingual/code-switching",
  chirp3.capabilities.multilingualTranscription.status === "unsupported" &&
    chirp3.capabilities.codeSwitching.status === "unsupported",
  () => `multi=${chirp3.capabilities.multilingualTranscription.status} switch=${chirp3.capabilities.codeSwitching.status}`
);
check(
  "Google and Groq have no streaming adapter (batch-only per docs)",
  chirp3.streamingProtocol === undefined &&
    sttModels
      .getSttProviderDefinition("groq")!
      .models.every((m: any) => m.streamingProtocol === undefined),
  () => "streaming adapter present on a gRPC-only/batch-only provider"
);
const scribe3 = sttModels.getSttModelDefinition("elevenlabs-stt", "scribe_v3")!;
check(
  "ElevenLabs Scribe v3 supports Urdu and streaming uses scribe_v3_live",
  scribe3.languages.includes("ur") &&
    scribe3.streamingProtocol === "elevenlabs" &&
    scribe3.streamingModelId === "scribe_v3_live",
  () => `ur=${scribe3.languages.includes("ur")} proto=${scribe3.streamingProtocol}`
);
const gpt = sttModels.getSttModelDefinition("openai-whisper", "gpt-transcribe")!;
check(
  "OpenAI gpt-transcribe streams via gpt-live-transcribe",
  gpt.streamingProtocol === "openai" &&
    gpt.streamingModelId === "gpt-live-transcribe",
  () => `proto=${gpt.streamingProtocol} model=${gpt.streamingModelId}`
);
const azure = sttModels.getSttModelDefinition("azure-stt", "conversation-rest")!;
check(
  "Azure streams via azure-mai protocol and needs resource/deployment vars",
  azure.streamingProtocol === "azure-mai",
  () => `proto=${azure.streamingProtocol}`
);

console.log("=".repeat(72));
console.log("B/C. provider request configuration + validation");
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

const defaultReply = (providerId: string) =>
  providerId === "deepgram-stt"
    ? { results: { channels: [{ alternatives: [{ transcript: "ok" }] }] } }
    : providerId === "azure-stt"
    ? { DisplayText: "ok" }
    : providerId === "google-stt" || providerId === "ibm-watson-stt"
    ? { results: [{ alternatives: [{ transcript: "ok" }] }] }
    : { text: "ok" };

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

// --- OpenAI ---
{
  const { result, calls } = await runFetch("openai-whisper", {
    model: "gpt-transcribe",
    stt_language_mode: "single",
    stt_language: "ur",
  });
  const form = formMap(calls[0]);
  check(
    "OpenAI gpt-transcribe single Urdu sends languages[]=ur (never singular language)",
    result.status === "ok" &&
      form.get("languages[]")?.join(",") === "ur" &&
      !form.has("language"),
    () => `result=${JSON.stringify(result)} form=${JSON.stringify([...form])}`
  );
}
{
  const { result, calls } = await runFetch("openai-whisper", {
    model: "gpt-transcribe",
    stt_language_mode: "multilingual",
    stt_language_hints: "en,ur",
  });
  const form = formMap(calls[0]);
  check(
    "OpenAI gpt-transcribe multilingual repeats languages[] hints",
    result.status === "ok" &&
      form.get("languages[]")?.join(",") === "en,ur",
    () => `form=${JSON.stringify([...form])}`
  );
}
{
  const { result, calls } = await runFetch("openai-whisper", {
    model: "whisper-1",
    stt_language_mode: "auto",
  });
  const form = formMap(calls[0]);
  check(
    "OpenAI whisper-1 auto omits language (no hardcoded English)",
    result.status === "ok" && !form.has("language"),
    () => `form=${JSON.stringify([...form])}`
  );
}
{
  const { result, calls } = await runFetch("openai-whisper", {
    model: "whisper-1",
    stt_language_mode: "single",
    stt_language: "ur",
  });
  const form = formMap(calls[0]);
  check(
    "OpenAI whisper-1 single Urdu sends language=ur",
    result.status === "ok" && form.get("language")?.[0] === "ur",
    () => `form=${JSON.stringify([...form])}`
  );
}

// --- Groq ---
{
  const { result, calls } = await runFetch("groq", {
    model: "whisper-large-v3",
    stt_language_mode: "auto",
  });
  const form = formMap(calls[0]);
  check(
    "Groq auto drops the hardcoded language=en",
    result.status === "ok" && !form.has("language"),
    () => `form=${JSON.stringify([...form])}`
  );
}
{
  const { result, calls } = await runFetch("groq", {
    model: "whisper-large-v3-turbo",
    stt_language_mode: "single",
    stt_language: "ur",
  });
  const form = formMap(calls[0]);
  check(
    "Groq single Urdu sends language=ur",
    result.status === "ok" && form.get("language")?.[0] === "ur",
    () => `form=${JSON.stringify([...form])}`
  );
}

// --- ElevenLabs ---
{
  const { result, calls } = await runFetch("elevenlabs-stt", {
    model: "scribe_v3",
    stt_language_mode: "single",
    stt_language: "ur",
  });
  const form = formMap(calls[0]);
  check(
    "ElevenLabs single Urdu sends language_code=ur",
    result.status === "ok" && form.get("language_code")?.[0] === "ur",
    () => `form=${JSON.stringify([...form])}`
  );
}
{
  const { result, calls } = await runFetch("elevenlabs-stt", {
    model: "scribe_v3",
    stt_language_mode: "multilingual",
    stt_language: "en",
    stt_language_hints: "ur",
  });
  const form = formMap(calls[0]);
  check(
    "ElevenLabs multilingual sends primary + secondary_language_codes",
    result.status === "ok" &&
      form.get("language_code")?.[0] === "en" &&
      form.get("secondary_language_codes")?.join(",") === "ur",
    () => `form=${JSON.stringify([...form])}`
  );
}
{
  const { result, calls } = await runFetch("elevenlabs-stt", {
    model: "scribe_v3",
    stt_numbers_format: "model-chooses",
  });
  const form = formMap(calls[0]);
  check(
    "ElevenLabs 'model-chooses' sentinel omits numbers_format",
    result.status === "ok" && !form.has("numbers_format"),
    () => `result=${JSON.stringify(result)} form=${JSON.stringify([...form])}`
  );
}

{
  const { result, calls } = await runFetch("elevenlabs-stt", {
    model: "scribe_v3",
    stt_numbers_format: "model-chooses",
  });
  const form = formMap(calls[0]);
  check(
    "ElevenLabs 'model-chooses' sentinel omits numbers_format",
    result.status === "ok" && !form.has("numbers_format"),
    () => `result=${JSON.stringify(result)} form=${JSON.stringify([...form])}`
  );
}

{
  const { result, calls } = await runFetch("elevenlabs-stt", {
    model: "scribe_v3",
    stt_numbers_format: "model-chooses",
  });
  const form = formMap(calls[0]);
  check(
    "ElevenLabs 'model-chooses' sentinel omits numbers_format",
    result.status === "ok" && !form.has("numbers_format"),
    () => `result=${JSON.stringify(result)} form=${JSON.stringify([...form])}`
  );
}

{
  const { result, calls } = await runFetch("elevenlabs-stt", {
    model: "scribe_v3",
    stt_numbers_format: "model-chooses",
  });
  const form = formMap(calls[0]);
  check(
    "ElevenLabs 'model-chooses' sentinel omits numbers_format",
    result.status === "ok" && !form.has("numbers_format"),
    () => `result=${JSON.stringify(result)} form=${JSON.stringify([...form])}`
  );
}

// --- Google V2 Chirp 3 ---
{
  const { result, calls } = await runFetch("google-stt", {
    project_id: "proj",
    region: "us",
    model: "chirp_3",
    stt_language_mode: "auto",
  });
  const body = JSON.parse(String(calls[0]?.init.body ?? "{}"));
  check(
    "Google Chirp 3 auto hits V2 regional endpoint with languageCodes=[auto]",
    result.status === "ok" &&
      String(calls[0].url).startsWith(
        "https://us-speech.googleapis.com/v2/projects/proj/locations/us/recognizers/_:recognize"
      ) &&
      JSON.stringify(body.config.languageCodes) === '["auto"]',
    () => `result=${JSON.stringify(result)} url=${calls[0]?.url} body=${JSON.stringify(body)}`
  );
}
{
  const { result, calls } = await runFetch("google-stt", {
    project_id: "proj",
    region: "eu",
    model: "chirp_3",
    stt_language_mode: "single",
    stt_language: "ur-PK",
  });
  const body = JSON.parse(String(calls[0]?.init.body ?? "{}"));
  check(
    "Google Chirp 3 single Urdu sends languageCodes=[ur-PK] on eu",
    result.status === "ok" &&
      String(calls[0].url).includes("eu-speech.googleapis.com") &&
      JSON.stringify(body.config.languageCodes) === '["ur-PK"]',
    () => `url=${calls[0]?.url} body=${JSON.stringify(body)}`
  );
}

// --- Deepgram batch ---
{
  const { result, calls } = await runFetch("deepgram-stt", {
    model: "nova-3",
    stt_language_mode: "auto",
  });
  check(
    "Deepgram Nova-3 auto sends model=nova-3&language=multi",
    result.status === "ok" &&
      String(calls[0].url).includes("model=nova-3") &&
      String(calls[0].url).includes("language=multi"),
    () => `url=${calls[0]?.url}`
  );
}
{
  const { result, calls } = await runFetch("deepgram-stt", {
    model: "nova-3",
    stt_language_mode: "single",
    stt_language: "ur",
  });
  check(
    "Deepgram Nova-3 single Urdu sends language=ur",
    result.status === "ok" && String(calls[0].url).includes("language=ur"),
    () => `url=${calls[0]?.url}`
  );
}
{
  const { result, calls } = await runFetch("deepgram-stt", {
    model: "nova-3",
    stt_language_mode: "multilingual",
    stt_language_hints: "en,hi",
  });
  const url = String(calls[0]?.url ?? "");
  check(
    "Deepgram multilingual keeps repeated language_hint params",
    result.status === "ok" &&
      url.includes("language_hint=en") &&
      url.includes("language_hint=hi"),
    () => `url=${url}`
  );
}

// --- Azure ---
{
  const { result, calls } = await runFetch("azure-stt", {
    region: "westus",
    stt_language_mode: "single",
    stt_language: "ur-IN",
  });
  check(
    "Azure single Urdu sends language=ur-IN on region host",
    result.status === "ok" &&
      String(calls[0].url).includes("westus.stt.speech.microsoft.com") &&
      String(calls[0].url).includes("language=ur-IN"),
    () => `url=${calls[0]?.url}`
  );
}
{
  const { result, calls } = await runFetch("azure-stt", { region: "westus" });
  check(
    "Azure default stays en-US",
    result.status === "ok" &&
      String(calls[0].url).includes("language=en-US"),
    () => `url=${calls[0]?.url}`
  );
}

// --- IBM ---
{
  const { result, calls } = await runFetch("ibm-watson-stt", {
    model: "en-US",
  });
  check(
    "IBM sends model=en-US on /v1/recognize",
    result.status === "ok" &&
      String(calls[0].url).includes("/v1/recognize?model=en-US"),
    () => `url=${calls[0]?.url}`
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
  "Nova-3 multilingual rejects Urdu as a hint (not in the 55)",
  "deepgram-stt",
  { model: "nova-3", stt_language_mode: "multilingual", stt_language_hints: "en,ur" },
  "Unsupported language hint"
);
await rejectsBeforeNetwork(
  "Chirp 3 rejects multilingual mode (undocumented)",
  "google-stt",
  { project_id: "p", model: "chirp_3", stt_language_mode: "multilingual" },
  "not supported"
);
await rejectsBeforeNetwork(
  "Groq rejects multilingual mode (undocumented)",
  "groq",
  { model: "whisper-large-v3", stt_language_mode: "multilingual" },
  "not supported"
);
await rejectsBeforeNetwork(
  "whisper-1 rejects multilingual mode",
  "openai-whisper",
  { model: "whisper-1", stt_language_mode: "multilingual" },
  "not supported"
);
await rejectsBeforeNetwork(
  "Azure rejects multilingual mode (REST endpoint is single-language)",
  "azure-stt",
  { region: "westus", stt_language_mode: "multilingual" },
  "not supported"
);
await rejectsBeforeNetwork(
  "Scribe v2 rejects numbers_format (Scribe v3 only)",
  "elevenlabs-stt",
  { model: "scribe_v2", stt_numbers_format: "digits" },
  "not supported"
);
await rejectsBeforeNetwork(
  "Scribe v2 rejects multilingual mode",
  "elevenlabs-stt",
  { model: "scribe_v2", stt_language_mode: "multilingual" },
  "not supported"
);
await rejectsBeforeNetwork(
  "ElevenLabs batch multilingual requires at least one secondary language",
  "elevenlabs-stt",
  { model: "scribe_v3", stt_language_mode: "multilingual", stt_language: "en" },
  "at least one secondary language"
);
await rejectsBeforeNetwork(
  "gpt-transcribe multilingual requires hints",
  "openai-whisper",
  { model: "gpt-transcribe", stt_language_mode: "multilingual" },
  "at least one language hint"
);
await rejectsBeforeNetwork(
  "hints rejected in auto mode when the model does not support them there",
  "openai-whisper",
  { model: "gpt-transcribe", stt_language_mode: "auto", stt_language_hints: "en,ur" },
  "hints are not supported"
);
await rejectsBeforeNetwork(
  "stale advanced param from another model rejected",
  "groq",
  { model: "whisper-large-v3", stt_numbers_format: "digits" },
  "not supported"
);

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
      config.language === "ur",
    () => `config=${JSON.stringify(config)}`
  );
}
{
  const config = byok.resolveSttStreamConfig(
    providerById("deepgram-stt"),
    streamVars({
      model: "nova-3",
      stt_language_mode: "multilingual",
      stt_language_hints: "en,hi",
    })
  );
  check(
    "Deepgram streaming: multilingual => language=multi with hints",
    !!config &&
      config.language === "multi" &&
      JSON.stringify(config.language_hints) === '["en","hi"]',
    () => `config=${JSON.stringify(config)}`
  );
}
{
  const config = byok.resolveSttStreamConfig(
    providerById("elevenlabs-stt"),
    streamVars({ model: "scribe_v3", stt_language_mode: "multilingual" })
  );
  check(
    "ElevenLabs streaming: scribe_v3_live with multilang_mode (hints optional)",
    !!config &&
      config.protocol === "elevenlabs" &&
      config.model === "scribe_v3_live" &&
      config.multilingual_mode === true &&
      config.language === undefined,
    () => `config=${JSON.stringify(config)}`
  );
  const withHints = byok.resolveSttStreamConfig(
    providerById("elevenlabs-stt"),
    streamVars({
      model: "scribe_v3",
      stt_language_mode: "multilingual",
      stt_language_hints: "ur,hi",
    })
  );
  check(
    "ElevenLabs streaming passes selected hints as secondary_languages",
    !!withHints && JSON.stringify(withHints.language_hints) === '["ur","hi"]',
    () => `config=${JSON.stringify(withHints)}`
  );
}
{
  const config = byok.resolveSttStreamConfig(
    providerById("openai-whisper"),
    streamVars({
      model: "gpt-transcribe",
      stt_language_mode: "multilingual",
      stt_language_hints: "en,ur",
      stt_prompt: "support call",
      stt_keywords: "AC-42, billing",
    })
  );
  check(
    "OpenAI streaming: gpt-live-transcribe with languages hints, prompt, keywords",
    !!config &&
      config.protocol === "openai" &&
      config.model === "gpt-live-transcribe" &&
      JSON.stringify(config.language_hints) === '["en","ur"]' &&
      config.prompt === "support call" &&
      JSON.stringify(config.keywords) === '["AC-42","billing"]',
    () => `config=${JSON.stringify(config)}`
  );
}
{
  const config = byok.resolveSttStreamConfig(
    providerById("ibm-watson-stt"),
    streamVars({ model: "en-US" })
  );
  check(
    "IBM streaming: same locale model id over the ibm protocol",
    !!config && config.protocol === "ibm" && config.model === "en-US",
    () => `config=${JSON.stringify(config)}`
  );
}
{
  const withResource = byok.resolveSttStreamConfig(
    providerById("azure-stt"),
    streamVars({
      region: "westus",
      resource_name: "my-res",
      deployment: "mai-deploy",
      stt_language_mode: "single",
      stt_language: "ur-IN",
    })
  );
  const withoutResource = byok.resolveSttStreamConfig(
    providerById("azure-stt"),
    streamVars({ region: "westus" })
  );
  check(
    "Azure streaming: MAI realtime when resource+deployment exist, else batch fallback",
    !!withResource &&
      withResource.protocol === "azure-mai" &&
      withResource.base_url === "https://my-res.services.ai.azure.com" &&
      withResource.model === "mai-deploy" &&
      withResource.language === "ur-IN" &&
      withoutResource === null,
    () => `with=${JSON.stringify(withResource)} without=${JSON.stringify(withoutResource)}`
  );
}
{
  const google = byok.resolveSttStreamConfig(
    providerById("google-stt"),
    streamVars({ project_id: "p", region: "us", model: "chirp_3" })
  );
  const groq = byok.resolveSttStreamConfig(
    providerById("groq"),
    streamVars({ model: "whisper-large-v3" })
  );
  check(
    "Google and Groq resolve no streaming session (batch-only)",
    google === null && groq === null,
    () => `google=${JSON.stringify(google)} groq=${JSON.stringify(groq)}`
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
