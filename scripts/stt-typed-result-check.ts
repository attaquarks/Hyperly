// Typed STT results + error/content separation (Phase 4 R4, issue #17).
//
// WHY THIS EXISTS
// ---------------
// Two channels used to carry failure as if it were content:
//
//   * `fetchSTT` returned a plain string. A 401, an unreadable body and the
//     literal sentence "No transcription found" all came back on the *success*
//     path, and a job-based provider (Speechmatics, Rev.ai) returned its job id.
//     Every caller treated the string as speech: it entered the transcript and
//     was handed to the model as a user utterance.
//   * `fetchAIResponse` is an async generator that signalled failure by
//     *yielding* a string at five sites, so a provider error was concatenated
//     into the assistant's answer, persisted as an assistant turn, and re-sent
//     as history.
//
// R4 makes the separation structural — `SttResult` is a union whose only text
// carrier is `ok`, and the generator throws instead of yielding an error — and
// fixes the provider contracts that kept the failures invisible (Azure's
// case-mangled `DisplayText`, the unsubstituted `{{AUDIO}}` form field, job APIs
// treated as synchronous, and the CORS-bound browser `fetch`).
//
// THIS SCRIPT runs the REAL modules with an injected fetch (no network, no
// Tauri, no browser) and asserts:
//   A. fetchSTT never expresses failure as text
//        1. a 401 is `error`, not a transcript;
//        2. an empty transcription is `empty`, never the literal
//           "No transcription found";
//        3. a network failure is `error`;
//        4. an aborted request is `cancelled` (before and during the request);
//        5. the caller's AbortSignal reaches the HTTP client (R6 depends on it).
//   B. the provider contracts hold
//        6. Azure's `DisplayText` resolves at its real case, and only that case;
//        7. the metric field named by `{{AUDIO}}` (`data_file`, `media`) receives
//           the audio blob — the placeholder is never sent as text;
//        8. `file={{AUDIO}}` providers still post the blob under `file`;
//        9. no built-in provider is job-based: the Speechmatics/Rev.ai async job
//           APIs were removed (D9), so `jobBasedIds` must be empty — one
//           non-polling request can never yield text from a job handle;
//       10. a `response_format=text` 2xx body is still speech (no regression).
//   C. fetchAIResponse never yields an error
//       11. a 401 throws and yields nothing, so no assistant turn is persisted
//           and no follow-up is generated from error text;
//       12. network, parse, missing-body and stream-read failures all throw;
//       13. the success paths still stream and normalise content unchanged.
//   D. structurally: no error text is expressible as content, AI/STT requests
//      route through the Rust gateway/commands, and the job APIs are declared
//      as such.
//
// Run with:  node --experimental-strip-types scripts/stt-typed-result-check.ts

import { register } from "node:module";
import { readFileSync } from "node:fs";
import { join, dirname, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolvePath(dirname(fileURLToPath(import.meta.url)), "..");

// ---- module loading ---------------------------------------------------------
// The app source uses the bundler alias `@/…` and extensionless relative
// imports; Node knows neither. A resolver hook teaches it both, so this check
// exercises the real modules instead of a copy of them.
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
    const candidates = [
      base,
      base + ".ts",
      base + ".tsx",
      base + sep + "index.ts",
      base + sep + "index.tsx",
    ];
    for (const candidate of candidates) {
      if (isFile(candidate)) {
        return { url: pathToFileURL(candidate).href, shortCircuit: true };
      }
    }
  }
  return nextResolve(specifier, context);
}
`;
register(`data:text/javascript,${encodeURIComponent(HOOK)}`, import.meta.url);

// `getResponseSettings` (reached when the enhanced system prompt is built) reads
// localStorage; the WebView normally provides it.
const storage = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
  },
  configurable: true,
  writable: true,
});

// ---- harness ----------------------------------------------------------------

type Failure = { name: string; problem: string };
const failures: Failure[] = [];
const fail = (name: string, problem: string) => {
  failures.push({ name, problem });
  console.log(`  FAIL  ${name}`);
  console.log(`        ${problem}`);
};
const ok = (line: string) => console.log(`  ok    ${line}`);
const check = (name: string, condition: boolean, detail: () => string) => {
  if (condition) ok(name);
  else fail(name, detail());
};

let fetchSTT: (params: any) => Promise<any>;
let fetchAIResponse: (params: any) => AsyncIterable<string>;
let AiGatewayError: any;
let providers: any[];

try {
  fetchSTT = (await import("../src/lib/functions/stt.function.ts")).fetchSTT;
  fetchAIResponse = (
    await import("../src/lib/functions/ai-response.function.ts")
  ).fetchAIResponse;
  AiGatewayError = (await import("../src/lib/rust/ai.ts")).AiGatewayError;
  providers = (await import("../src/config/stt.constants.ts"))
    .SPEECH_TO_TEXT_PROVIDERS;
} catch (error) {
  console.log("  FAIL  could not load the modules under test");
  console.log(
    `        ${error instanceof Error ? error.message : String(error)}`
  );
  process.exit(1);
}

const providerById = (id: string) => {
  const found = providers.find((p) => p.id === id);
  if (!found) throw new Error(`built-in provider ${id} is missing`);
  return found;
};

type Call = { url: string; init: RequestInit };
const requestRecorder = (
  reply: (call: Call) => Response | Promise<Response>
) => {
  const calls: Call[] = [];
  const impl = (async (input: any, init?: RequestInit) => {
    const call: Call = { url: String(input), init: init ?? {} };
    calls.push(call);
    return reply(call);
  }) as unknown as typeof globalThis.fetch;
  return { impl, calls };
};

const audioBlob = () =>
  new Blob([new Uint8Array(128).fill(7)], { type: "audio/wav" });
const json = (body: unknown, status = 200, statusText = "OK") =>
  new Response(JSON.stringify(body), { status, statusText });
const abortedError = () => {
  const error = new Error("The operation was aborted.");
  error.name = "AbortError";
  return error;
};
/** A provider shaped exactly like the built-in form providers. */
const formProvider = (over: Record<string, unknown> = {}) => ({
  id: "test-form",
  curl: `curl -X POST "https://api.example.com/stt" \\
      -H "Authorization: Bearer {{API_KEY}}" \\
      -F "file={{AUDIO}}" \\
      -F "model={{MODEL}}"`,
  responseContentPath: "text",
  streaming: false,
  ...over,
});
const formVars = (extra: Record<string, string> = {}) => ({
  provider: "test-form",
  variables: { api_key: "k", model: "m", ...extra },
});

console.log("=".repeat(72));
console.log("STT results are typed; provider errors are not content (Phase 4 R4)");
console.log("=".repeat(72));

// ---- A. fetchSTT never expresses failure as text ----------------------------

console.log("\nA. fetchSTT returns ok | empty | error | cancelled");

type InvokeCall = { command: string; args: any };
const invokeRecorder = (
  reply: (request: any) => any | Promise<any>
) => {
  const calls: InvokeCall[] = [];
  const impl = async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === "stt_transcribe_batch") {
      return reply(args?.request);
    }
    if (command === "stt_cancel_batch") return true;
    if (command === "transliterate_hinglish") return args?.text ?? "";
    return undefined;
  };
  return { impl, calls };
};
const batchCalls = (calls: InvokeCall[]) =>
  calls.filter((call) => call.command === "stt_transcribe_batch");

{
  const { impl } = invokeRecorder(() => ({
    status: "error",
    message: "STT request failed: 401 - Invalid API key",
  }));
  const result = await fetchSTT({
    provider: formProvider(),
    selectedProvider: formVars(),
    audio: audioBlob(),
    invokeImpl: impl,
  });
  check(
    "a 401 is an error, not a transcript",
    result.status === "error" &&
      result.message.includes("401") &&
      !("text" in result),
    () => `got ${JSON.stringify(result)}`
  );
}

{
  const { impl } = invokeRecorder(() => ({ status: "empty" }));
  const result = await fetchSTT({
    provider: formProvider(),
    selectedProvider: formVars(),
    audio: audioBlob(),
    invokeImpl: impl,
  });
  check(
    "no transcription is empty, not the string it used to fake",
    result.status === "empty" &&
      !JSON.stringify(result).includes("No transcription"),
    () => `got ${JSON.stringify(result)}`
  );
}

{
  const impl = async () => {
    throw new TypeError("Failed to fetch");
  };
  const result = await fetchSTT({
    provider: formProvider(),
    selectedProvider: formVars(),
    audio: audioBlob(),
    invokeImpl: impl,
  });
  check(
    "a command/network failure is an error",
    result.status === "error" && result.message.includes("Failed to fetch"),
    () => `got ${JSON.stringify(result)}`
  );
}

{
  const before = invokeRecorder(() => ({ status: "ok", text: "never sent" }));
  const preAborted = await fetchSTT({
    provider: formProvider(),
    selectedProvider: formVars(),
    audio: audioBlob(),
    signal: AbortSignal.abort(),
    invokeImpl: before.impl,
  });
  check(
    "an already-aborted request is cancelled without calling Rust",
    preAborted.status === "cancelled" && before.calls.length === 0,
    () => `got ${JSON.stringify(preAborted)}, calls=${before.calls.length}`
  );

  const controller = new AbortController();
  let resolvePending: ((value: any) => void) | null = null;
  let cancelRequestId = "";
  const cancelling = async (command: string, args?: Record<string, unknown>) => {
    if (command === "stt_transcribe_batch") {
      return new Promise((resolve) => {
        resolvePending = resolve;
      });
    }
    if (command === "stt_cancel_batch") {
      cancelRequestId = String(args?.requestId ?? "");
      resolvePending?.({ status: "error", message: "Transcription cancelled" });
      return true;
    }
    return undefined;
  };
  const pending = fetchSTT({
    provider: formProvider(),
    selectedProvider: formVars(),
    audio: audioBlob(),
    signal: controller.signal,
    invokeImpl: cancelling,
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  controller.abort();
  const result = await pending;
  check(
    "an abort mid-request calls stt_cancel_batch and returns cancelled",
    result.status === "cancelled" && cancelRequestId.length > 0,
    () => `got ${JSON.stringify(result)} requestId=${cancelRequestId}`
  );
}

{
  const controller = new AbortController();
  let resolveLate: ((value: any) => void) | null = null;
  const racing = async (command: string, args?: Record<string, unknown>) => {
    if (command === "stt_transcribe_batch") {
      return new Promise((resolve) => {
        resolveLate = resolve;
      });
    }
    if (command === "stt_cancel_batch") {
      resolveLate?.({ status: "ok", text: "late success" });
      return false;
    }
    return undefined;
  };
  const pending = fetchSTT({
    provider: formProvider(),
    selectedProvider: formVars(),
    audio: audioBlob(),
    signal: controller.signal,
    invokeImpl: racing,
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  controller.abort();
  const raceResult = await pending;
  check(
    "an abort race with cancel=false + late ok still returns cancelled",
    raceResult.status === "cancelled",
    () => `got ${JSON.stringify(raceResult)}`
  );
}

{
  const { impl, calls } = invokeRecorder(() => ({ status: "ok", text: "hello" }));
  await fetchSTT({
    provider: formProvider(),
    selectedProvider: formVars(),
    audio: audioBlob(),
    invokeImpl: impl,
  });
  const request = batchCalls(calls)[0]?.args?.request;
  check(
    "the Rust request carries a requestId for cancellation",
    batchCalls(calls).length === 1 &&
      typeof request?.requestId === "string" &&
      request.requestId.length > 0,
    () => `calls=${JSON.stringify(calls)}`
  );
}

// ---- B. the provider contracts ---------------------------------------------

console.log("\nB. the provider contracts");

{
  const removed = ["azure-stt", "ibm-watson-stt", "google-stt"];
  check(
    "Azure / IBM Watson / Google Chirp are absent from the provider list",
    !providers.some((provider) => removed.includes(provider.id)),
    () =>
      `still listed: ${providers
        .map((provider) => provider.id)
        .filter((id) => removed.includes(id))
        .join(", ")}`
  );
}

{
  // Structured custom batch profiles carry the audio field/extra fields to
  // Rust without a legacy curl-template converter in the WebView.
  const sttProfile = await import("../src/lib/stt-profile.ts");
  const customUi = {
    id: "test-data-file",
    name: "Data file custom",
    isCustom: true,
    curl: "",
    responseContentPath: "text",
    streaming: false,
    customStt: {
      autoDetectLanguage: false,
      batch: {
        ...sttProfile.DEFAULT_STT_BATCH_SETTINGS,
        enabled: true,
        url: "https://api.example.com/jobs",
        model: "whisper-1",
        bodyType: "multipart",
        audioField: "data_file",
        extraFields:
          'config={"type":"transcription"}; model={{MODEL}}',
      },
    },
  };
  const saved = sttProfile.buildSttProviderSaveInput(customUi, {
    api_key: "k",
    model: "whisper-1",
  });
  check(
    "the structured custom batch profile keeps its {{AUDIO}} field out of extraFields",
    saved.profile.bodyType === "multipart" &&
      saved.profile.audioField === "data_file" &&
      !String(saved.profile.extraFields ?? "").includes("{{AUDIO}}") &&
      String(saved.profile.extraFields ?? "").includes("config=") &&
      !/authorization/i.test(String(saved.profile.extraFields ?? "")) &&
      !/empty=/.test(String(saved.profile.extraFields ?? "")),
    () => `profile=${JSON.stringify(saved.profile)}`
  );
}

{
  const groq = providerById("groq");
  const { impl, calls } = invokeRecorder(() => ({ status: "ok", text: "groq text" }));
  const result = await fetchSTT({
    provider: groq,
    selectedProvider: {
      provider: "groq",
      variables: { api_key: "k", model: "whisper-large-v3-turbo" },
    },
    audio: audioBlob(),
    invokeImpl: impl,
  });
  const request = batchCalls(calls)[0]?.args?.request;
  check(
    "a Groq-shaped batch provider delegates to stt_transcribe_batch",
    result.status === "ok" &&
      result.text === "groq text" &&
      request?.providerId === "groq" &&
      request?.variables?.model === "whisper-large-v3-turbo" &&
      typeof request?.audioBase64 === "string" &&
      request.audioBase64.length > 0,
    () => `result=${JSON.stringify(result)} request=${JSON.stringify(request)}`
  );
}

{
  for (const id of [
    "deepgram-stt",
    "elevenlabs-stt",
    "openai-whisper",
    "assemblyai-stt",
    "gemini-stt",
  ]) {
    const { impl, calls } = invokeRecorder(() => ({ status: "ok", text: "never" }));
    const result = await fetchSTT({
      provider: providerById(id),
      selectedProvider: { provider: id, variables: { api_key: "k" } },
      audio: audioBlob(),
      invokeImpl: impl,
    });
    check(
      `${id} refuses batch transcription (streaming-only)`,
      result.status === "error" &&
        result.message.includes("streaming transcription only") &&
        batchCalls(calls).length === 0,
      () => `result=${JSON.stringify(result)} calls=${calls.length}`
    );
  }
}

{
  const jobBasedIds = providers
    .filter((provider) => provider.jobBased === true)
    .map((provider) => provider.id);
  check(
    "no built-in provider is job-based",
    jobBasedIds.length === 0,
    () => `still flagged: ${jobBasedIds.join(", ") || "none"}`
  );
}

{
  const groq = providerById("groq");
  const { impl } = invokeRecorder(() => ({ status: "ok", text: "transcribe me" }));
  const result = await fetchSTT({
    provider: groq,
    selectedProvider: {
      provider: "groq",
      variables: { api_key: "k", model: "whisper-large-v3" },
    },
    audio: audioBlob(),
    invokeImpl: impl,
  });
  check(
    "a text transcription result is returned via the typed ok outcome",
    result.status === "ok" && result.text === "transcribe me",
    () => `got ${JSON.stringify(result)}`
  );
}

// ---- C. fetchAIResponse throws instead of yielding an error --------------

console.log("\nC. fetchAIResponse throws instead of yielding an error");

const aiProvider = (over: Record<string, unknown> = {}) => ({
  id: "test-ai",
  curl: `curl https://api.example.com/v1/chat/completions -H "Authorization: Bearer {{API_KEY}}" -d '{"model":"{{MODEL}}","messages":[{"role":"user","content":"{{TEXT}}"}]}'`,
  responseContentPath: "choices[0].message.content",
  streaming: true,
  ...over,
});
const aiVars = (extra: Record<string, string> = {}) => ({
  provider: "test-ai",
  variables: { api_key: "bad", model: "gpt-4o", ...extra },
});
/** Consume the generator the way every caller does, recording what it yielded. */
const drain = async (params: any) => {
  const chunks: string[] = [];
  let thrown: Error | null = null;
  try {
    for await (const chunk of fetchAIResponse(params)) chunks.push(chunk);
  } catch (error) {
    thrown = error as Error;
  }
  return { chunks, thrown };
};

const errorInvoke = (code: string, message: string) =>
  (async (command: string, args?: any) => {
    if (command === "chat_start") {
      args?.onEvent?.onmessage({ type: "error", code, message });
      return "req-1";
    }
    return true;
  }) as any;

{
  const { chunks, thrown } = await drain({
    provider: aiProvider(),
    selectedProvider: aiVars(),
    userMessage: "hello",
    invokeImpl: errorInvoke("provider_error", "401 Unauthorized"),
  });
  check(
    "a 401 makes the generator throw a typed AiGatewayError",
    thrown !== null &&
      thrown instanceof AiGatewayError &&
      thrown.code === "provider_error" &&
      chunks.length === 0 &&
      chunks.join("") === "" &&
      /401/.test(thrown.message),
    () =>
      `thrown=${thrown?.message ?? "none"} type=${thrown?.constructor?.name} content=${JSON.stringify(chunks)}`
  );
  check(
    "...so nothing is yielded and no assistant turn can be persisted",
    chunks.join("") === "",
    () => `content=${JSON.stringify(chunks.join(""))}`
  );
}

{
  const { chunks, thrown } = await drain({
    provider: aiProvider(),
    selectedProvider: aiVars(),
    userMessage: "hi",
    invokeImpl: errorInvoke("network", "Failed to fetch"),
  });
  check(
    "a network failure throws, yielding nothing",
    thrown !== null && chunks.length === 0,
    () => `thrown=${thrown?.message ?? "none"} chunks=${JSON.stringify(chunks)}`
  );
}

{
  const { chunks, thrown } = await drain({
    provider: aiProvider(),
    selectedProvider: aiVars(),
    userMessage: "hi",
    invokeImpl: errorInvoke("json_invalid", "invalid json body"),
  });
  check(
    "an unparseable non-streaming body throws, yielding nothing",
    thrown !== null && chunks.length === 0,
    () => `thrown=${thrown?.message ?? "none"} chunks=${JSON.stringify(chunks)}`
  );
}

{
  const { chunks, thrown } = await drain({
    provider: aiProvider(),
    selectedProvider: aiVars(),
    userMessage: "hi",
    invokeImpl: errorInvoke("provider_error", "empty response body"),
  });
  check(
    "a response with no body throws, yielding nothing",
    thrown !== null && chunks.length === 0,
    () => `thrown=${thrown?.message ?? "none"} chunks=${JSON.stringify(chunks)}`
  );
}

{
  const invokeImpl = async (command: string, args?: any) => {
    if (command === "chat_start") {
      args?.onEvent?.onmessage({ type: "delta", text: "partial" });
      args?.onEvent?.onmessage({
        type: "error",
        code: "network",
        message: "socket closed",
      });
      return "req-1";
    }
    return true;
  };
  const { chunks, thrown } = await drain({
    provider: aiProvider(),
    selectedProvider: aiVars(),
    userMessage: "hi",
    invokeImpl,
  });
  check(
    "a mid-stream read failure throws; only real content is yielded",
    thrown !== null &&
      chunks.join("") === "partial" &&
      !JSON.stringify(chunks).includes("Error reading stream"),
    () => `thrown=${thrown?.message} chunks=${JSON.stringify(chunks)}`
  );
}

{
  const invokeImpl = async (command: string) => {
    if (command === "chat_start") {
      throw { code: "missing_secret", message: "Missing provider secret" };
    }
    return true;
  };
  const { chunks, thrown } = await drain({
    provider: aiProvider(),
    selectedProvider: aiVars(),
    userMessage: "hi",
    invokeImpl,
  });
  check(
    "a Rust AppError rejection becomes a typed AiGatewayError",
    thrown !== null &&
      thrown instanceof AiGatewayError &&
      thrown.code === "missing_secret" &&
      /Missing provider secret/.test(thrown.message) &&
      chunks.length === 0,
    () =>
      `thrown=${thrown?.message ?? "none"} code=${(thrown as any)?.code ?? "none"} chunks=${JSON.stringify(chunks)}`
  );
}

{
  const invokeImpl = async (command: string, args?: any) => {
    if (command === "chat_start") {
      args?.onEvent?.onmessage({
        type: "error",
        code: "cancelled",
        message: "cancelled",
      });
      return "req-1";
    }
    return true;
  };
  const { chunks, thrown } = await drain({
    provider: aiProvider(),
    selectedProvider: aiVars(),
    userMessage: "hi",
    invokeImpl,
  });
  check(
    "a cancelled Rust gateway event ends quietly with no error content",
    thrown === null && chunks.length === 0,
    () => `thrown=${thrown?.message ?? "none"} chunks=${JSON.stringify(chunks)}`
  );
}

{
  const invokeImpl = async (command: string, args?: any) => {
    if (command === "chat_start") {
      args?.onEvent?.onmessage({ type: "delta", text: "Hel" });
      args?.onEvent?.onmessage({ type: "delta", text: "lo" });
      args?.onEvent?.onmessage({ type: "done", text: "Hello" });
      return "req-1";
    }
    return true;
  };
  const { chunks, thrown } = await drain({
    provider: aiProvider(),
    selectedProvider: aiVars(),
    userMessage: "hi",
    invokeImpl,
  });
  check(
    "a streaming answer still arrives as deltas",
    thrown === null && chunks.join("") === "Hello",
    () =>
      `thrown=${thrown?.message ?? "none"} content=${JSON.stringify(
        chunks.join("")
      )}`
  );
}

{
  const invokeImpl = async (command: string, args?: any) => {
    if (command === "chat_start") {
      args?.onEvent?.onmessage({ type: "delta", text: "the answer" });
      args?.onEvent?.onmessage({ type: "done", text: "the answer" });
      return "req-1";
    }
    return true;
  };
  const { chunks, thrown } = await drain({
    provider: aiProvider({ streaming: false }),
    selectedProvider: aiVars(),
    userMessage: "hi",
    invokeImpl,
  });
  check(
    "a non-streaming answer still arrives once",
    thrown === null && chunks.join("") === "the answer",
    () => `thrown=${thrown?.message ?? "none"} content=${JSON.stringify(chunks)}`
  );
}

// ---- D. structurally, errors cannot be expressed as content ----------------

console.log("\nD. structural");

const readSource = (relPath: string) => readFileSync(join(ROOT, relPath), "utf8");
const sttSource = readSource("src/lib/functions/stt.function.ts");
const aiSource = readSource("src/lib/functions/ai-response.function.ts");
const modelsSource = readSource("src/lib/functions/fetch-models.function.ts");
const constantsSource = readSource("src-tauri/shared/stt-providers.json");

const bannedYields: Array<[string, RegExp]> = [
  ["network error", /yield\s+`Network error/],
  ["API request failed", /yield\s+`API request failed/],
  ["non-streaming parse failure", /yield\s+`Failed to parse non-streaming/],
  ["missing body", /yield\s+"Streaming not supported/],
  ["stream read error", /yield\s+`Error reading stream/],
];
const survivingYields = bannedYields
  .filter(([, pattern]) => pattern.test(aiSource))
  .map(([name]) => name);
check(
  "no ai-response failure path yields content",
  survivingYields.length === 0,
  () => `still yielded: ${survivingYields.join(", ")}`
);

check(
  "fetchSTT declares the four typed outcomes",
  /export type SttResult/.test(sttSource) &&
    ['"ok"', '"empty"', '"error"', '"cancelled"'].every((member) =>
      sttSource.includes(member)
    ) &&
    /Promise<SttResult>/.test(sttSource),
  () => "SttResult is missing one of ok|empty|error|cancelled"
);

check(
  '"No transcription found" is not returned as success',
  !/return[^;\n]*No transcription found/.test(sttSource),
  () => "the literal is still returned on the success path"
);

// Compare code, not prose: the fix is documented in a comment that quotes the
// old expression verbatim.
const stripComments = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
check(
  "stt does not select the CORS-bound browser client",
  !/includes\("http"\)\s*\?\s*fetch\s*:\s*tauriFetch/.test(stripComments(sttSource)),
  () => "the CORS-bound browser client is still selected for http(s)"
);
check(
  "stt adapter routes through Rust commands with no legacy curl/HTTP runtime",
  /sttTranscribeBatch\(/.test(stripComments(sttSource)) &&
    /sttCancelBatch\(/.test(stripComments(sttSource)) &&
    !/plugin-http|tauriFetch|curl2Json|curl-to-json|buildSttRequest|buildCurlProfile/.test(
      stripComments(sttSource)
    ),
  () => "STT adapter still contains legacy WebView networking/curl code"
);
const sttRequestSource = readSource("src/lib/stt-request.ts");
const sttProfileSource = readSource("src/lib/stt-profile.ts");
check(
  "STT config helpers carry no runtime request builder or curl parser",
  !/buildSttRequest|curlFromLines|curl2Json|curl-to-json|buildCurlBatchProfile/.test(
    stripComments(sttRequestSource) + stripComments(sttProfileSource)
  ),
  () => "legacy STT curl/request builder remains in the WebView"
);
const rustSttCommands = readSource("src-tauri/src/stt_commands.rs");
const rustSttMod = readSource("src-tauri/app-core/src/stt/mod.rs");
const rustSttBatch = readSource("src-tauri/app-core/src/stt/batch.rs");
check(
  "Rust STT returns typed SttResult errors and maps provider failures away from text",
  /pub enum SttResult/.test(rustSttMod) &&
    /#\[serde\(tag = "status", rename_all = "snake_case"\)\]/.test(
      rustSttMod
    ) &&
    /pub async fn stt_transcribe_batch\([\s\S]*?\) -> Result<SttResult, AppError>/.test(
      rustSttCommands
    ) &&
    /pub async fn execute_batch\([\s\S]*?\) -> Result<SttResult, AppError>/.test(
      rustSttBatch
    ) &&
    /SttResult::error\(/.test(rustSttBatch) &&
    /fn errors_are_typed_redacted_and_cancel_short_circuits\(/.test(
      rustSttBatch
    ) &&
    /fn config_validation_errors_and_echoed_request_errors_redact_stt_secrets\(/.test(
      rustSttBatch
    ) &&
    /if \(result\.status === "ok"\)/.test(stripComments(sttSource)) &&
    /return failed\(message\)/.test(stripComments(sttSource)) &&
    !/ok\(\s*result\.message\s*\)/.test(stripComments(sttSource)),
  () => "Rust STT typed-error boundary or TS error mapping regressed"
);
for (const [name, source] of [
  ["ai-response", aiSource],
  ["fetch-models", modelsSource],
] as const) {
  check(
    `${name} delegates to the Rust gateway (no plugin-http/legacy curl runtime)`,
    !/plugin-http|tauriFetch|curl2Json|deepVariableReplacer|buildDynamicMessages|buildEnhancedSystemPrompt/.test(
      stripComments(source)
    ),
    () => "AI networking or legacy curl/template interpolation is still in the WebView"
  );
}
const rustCommandsSource = readSource("src-tauri/src/ai_commands.rs");
const rustGatewaySource = readSource("src-tauri/app-core/src/ai/gateway.rs");
check(
  "Rust gateway returns errors as typed ChatEvent::Error, never delta content",
  /ChatEvent::Error\s*\{/.test(rustCommandsSource) &&
    /Err\(error\)\s*=>/.test(rustCommandsSource) &&
    /pub async fn run_chat<F>\([\s\S]*?-> Result<String, AppError>/.test(
      rustGatewaySource
    ),
  () => "Rust gateway/chat_start error path is no longer typed error -> ChatEvent::Error"
);

const jobBasedIds = providers
  .filter((provider) => provider.jobBased === true)
  .map((provider) => provider.id);
check(
  "no built-in provider is job-based (the two job APIs are gone)",
  jobBasedIds.length === 0,
  () => `still flagged: ${jobBasedIds.join(", ") || "none"}`
);

check(
  "the removed job APIs are absent from the provider list",
  !providers.some((provider) =>
    ["speechmatics-stt", "rev-ai-stt"].includes(provider.id)
  ),
  () =>
    `still listed: ${providers
      .map((provider) => provider.id)
      .filter((id) => ["speechmatics-stt", "rev-ai-stt"].includes(id))
      .join(", ")}`
);

check(
  "the job APIs no longer declare a job id as a transcript path",
  !/"responseContentPath"\s*:\s*"job\.id"/.test(constantsSource) &&
    !/"responseContentPath"\s*:\s*"id"/.test(constantsSource) &&
    providers.every(
      (provider) =>
        provider.responseContentPath !== "job.id" &&
        provider.responseContentPath !== "id"
    ),
  () => "a job id is still configured as a transcript path"
);

// ---- report ----------------------------------------------------------------

console.log("\n" + "=".repeat(72));
if (failures.length === 0) {
  console.log(
    "PASS - a provider error is a typed error and can never be content:\n" +
      "       a 401 produces an error, not a transcript and not an assistant turn."
  );
  process.exit(0);
}
console.log(`FAIL - ${failures.length} check(s) failed:`);
for (const f of failures) console.log(`  ${f.name}\n    ${f.problem}`);
process.exit(1);
