// AI03 slice 1 guard: typed Rust AI gateway adapter parity + channel bridge.
//
// Asserts the wrapper command names match `generate_handler![]` in
// src-tauri/src/lib.rs, no `any` escapes appear in the adapter, and exercises
// the pure ChatEventStream/textStream ordering + typed error envelope with
// injected invoke/channel doubles.
//
// Run with: node --experimental-strip-types scripts/ai-gateway-adapter-check.ts

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (relPath: string): string => readFileSync(join(ROOT, relPath), "utf8");
const code = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

type Failure = { where: string; problem: string };
const failures: Failure[] = [];
const expect = (cond: boolean, where: string, what: string) => {
  if (!cond) {
    failures.push({ where, problem: what });
    console.error(`FAIL  [${where}] ${what}`);
  } else {
    console.log(`ok    ${where}`);
  }
};

const AI_COMMANDS = [
  "chat_start",
  "chat_cancel",
  "models_list",
  "models_list_draft",
  "provider_test_draft",
  "provider_test_saved",
  "provider_test_vision_draft",
  "provider_test_vision_saved",
] as const;

const adapterSource = read("src/lib/rust/ai.ts");
const adapterCode = code(adapterSource);
const rustLib = code(read("src-tauri/src/lib.rs"));

// ---- 1. No `any` escapes in the adapter ------------------------------------
expect(
  !/\bany\b/.test(adapterCode),
  "src/lib/rust/ai.ts",
  "must not use any type escapes"
);

// ---- 2. Wrapper command names match Rust generate_handler![] ----------------
for (const command of AI_COMMANDS) {
  expect(
    adapterCode.includes(`"${command}"`),
    `ai.ts -> ${command}`,
    `typed wrapper must reference command ${command}`
  );
  expect(
    rustLib.includes(`ai_commands::${command}`),
    `lib.rs -> ${command}`,
    `generate_handler![] must register ai_commands::${command}`
  );
}
const registeredAi = Array.from(
  rustLib.matchAll(/ai_commands::([a-z_]+)/g),
  (match) => match[1]
);
const uniqueRegistered = [...new Set(registeredAi)].sort();
const expectedSorted = [...AI_COMMANDS].sort();
expect(
  JSON.stringify(uniqueRegistered) === JSON.stringify(expectedSorted),
  "lib.rs AI registration set",
  `registered=${JSON.stringify(uniqueRegistered)} expected=${JSON.stringify(expectedSorted)}`
);

// ---- 3. Channel bridge + wrappers with injected doubles ---------------------
type AiModule = typeof import("../src/lib/rust/ai.ts");
let ai: AiModule;
try {
  ai = await import("../src/lib/rust/ai.ts");
} catch (error) {
  console.error("could not load src/lib/rust/ai.ts:", error);
  process.exit(1);
}

{
  const calls: Array<{ command: string; args: Record<string, unknown> | undefined }> = [];
  const invokeImpl = async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === "chat_cancel") return true;
    if (command === "models_list" || command === "models_list_draft") {
      return { models: ["m1", "m2"] };
    }
    if (command === "provider_test_vision_draft" || command === "provider_test_vision_saved") {
      return { status: "supported", ok: true, message: "red" };
    }
    if (command === "provider_test_draft" || command === "provider_test_saved") {
      return { ok: true, models: ["m1"], message: "ok" };
    }
    return undefined;
  };

  const models = await ai.modelsList("openai", invokeImpl);
  expect(
    models.models.length === 2 &&
      calls[0]?.command === "models_list" &&
      calls[0]?.args?.providerId === "openai",
    "models_list wrapper",
    "modelsList invokes models_list with providerId and returns typed models"
  );

  await ai.modelsListDraft({ providerId: "openai" }, invokeImpl);
  expect(
    calls[1]?.command === "models_list_draft" &&
      (calls[1]?.args?.input as { providerId?: string })?.providerId === "openai",
    "models_list_draft wrapper",
    "modelsListDraft forwards the camelCase ProviderTestInput as input"
  );

  await ai.providerTestDraft({ providerId: "openai" }, invokeImpl);
  await ai.providerTestSaved("openai", invokeImpl);
  await ai.providerTestVisionDraft({ providerId: "openai" }, invokeImpl);
  await ai.providerTestVisionSaved("openai", invokeImpl);
  expect(
    calls[2]?.command === "provider_test_draft" &&
      calls[3]?.command === "provider_test_saved" &&
      calls[3]?.args?.providerId === "openai" &&
      calls[4]?.command === "provider_test_vision_draft" &&
      calls[5]?.command === "provider_test_vision_saved" &&
      calls[5]?.args?.providerId === "openai",
    "provider test/vision wrappers",
    "draft/saved test and vision wrappers map to the exact Rust commands"
  );

  expect(
    (await ai.chatCancel("chat-1", invokeImpl)) === true &&
      calls[6]?.command === "chat_cancel" &&
      calls[6]?.args?.requestId === "chat-1",
    "chat_cancel wrapper",
    "chatCancel forwards requestId and returns boolean"
  );
}

// ---- 4. chat_start channel bridge + text stream -----------------------------
{
  let capturedRequest: Record<string, unknown> | undefined;
  const createChannel = () => ({
    onmessage: (_event: import("../src/lib/rust/ai.ts").ChatEvent) => {},
  });
  const invokeImpl = async (command: string, args?: Record<string, unknown>) => {
    if (command !== "chat_start") return undefined;
    capturedRequest = args?.request as Record<string, unknown>;
    const channel = args?.onEvent as { onmessage: (event: unknown) => void };
    channel.onmessage({ type: "delta", text: "Hel" });
    channel.onmessage({ type: "delta", text: "lo" });
    channel.onmessage({ type: "done", text: "Hello" });
    return "chat-42";
  };
  const handle = await ai.chatStart(
    {
      providerId: "openai",
      userText: "hi",
      streaming: true,
    },
    { invokeImpl, createChannel }
  );
  const chunks: string[] = [];
  for await (const chunk of handle.text()) chunks.push(chunk);
  expect(
    handle.requestId === "chat-42" &&
      capturedRequest?.providerId === "openai" &&
      capturedRequest?.userText === "hi" &&
      JSON.stringify(chunks) === JSON.stringify(["Hel", "lo"]),
    "chat_start channel bridge",
    "chatStart returns requestId and text() yields delta chunks until done"
  );
}

// ---- 5. Index-ordered delivery + error envelope -----------------------------
{
  const stream = new ai.ChatEventStream();
  stream.push({ type: "delta", text: "second" }, 1);
  stream.push({ type: "delta", text: "first" }, 0);
  stream.push({ type: "done", text: "second" }, 2);
  const ordered: string[] = [];
  for await (const event of stream) {
    if (event.type === "delta") ordered.push(event.text);
  }
  expect(
    JSON.stringify(ordered) === JSON.stringify(["first", "second"]),
    "ChatEventStream ordering",
    `expected index-ordered [first,second], got ${JSON.stringify(ordered)}`
  );

  const textStream = new ai.ChatEventStream();
  textStream.push({ type: "delta", text: "b" }, 1);
  textStream.push({ type: "delta", text: "a" }, 0);
  textStream.push({ type: "done", text: "ab" }, 2);
  const textChunks: string[] = [];
  for await (const chunk of textStream.textStream()) textChunks.push(chunk);
  expect(
    JSON.stringify(textChunks) === JSON.stringify(["a", "b"]),
    "textStream ordering",
    "textStream yields deltas in index order"
  );

  const errorStream = new ai.ChatEventStream();
  errorStream.push(
    { type: "error", code: "provider_error", message: "boom" },
    0
  );
  let thrown: Error | null = null;
  try {
    for await (const _chunk of errorStream.textStream()) {
      // should throw before yielding content
    }
  } catch (error) {
    thrown = error as Error;
  }
  expect(
    thrown instanceof ai.AiGatewayError &&
      thrown.code === "provider_error" &&
      thrown.message === "boom",
    "typed error envelope",
    "error event throws typed AiGatewayError(code,message), never yields content"
  );

  let rejected: Error | null = null;
  try {
    await ai.modelsList("openai", async () => {
      throw { code: "network", message: "down" };
    });
  } catch (error) {
    rejected = error as Error;
  }
  expect(
    rejected instanceof ai.AiGatewayError &&
      rejected.code === "network" &&
      rejected.message === "down",
    "typed invoke error normalization",
    "AppError {code,message} rejection becomes AiGatewayError"
  );
}

if (failures.length > 0) {
  console.error(`FAIL - AI gateway adapter invariants broken (${failures.length}):`);
  process.exit(1);
}
console.log(
  "PASS - AI gateway adapter: 8 commands match Rust registration, channel bridge is index-ordered and typed errors throw."
);
