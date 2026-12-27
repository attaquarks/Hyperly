// Rust DB parity + legacy chat import guard (F04).
//
// WHY THIS EXISTS
// ---------------
// F04 moves system prompts and conversations off TypeScript SQL onto the Rust
// SQLite repositories. This guard asserts:
//   * the TS action modules no longer touch plugin-sql directly and instead
//     call the exact F03/F04 commands;
//   * the Rust command layer/registration actually exposes those commands
//     (including the idempotent legacy import);
//   * the pure legacy chat normaliser keeps the old migration semantics;
//   * localStorage is deleted only after a successful legacy import.
//
// Run with: node --experimental-strip-types scripts/rust-db-parity-check.ts

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (relPath: string): string =>
  readFileSync(join(ROOT, relPath), "utf8");
const code = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

type Failure = { where: string; problem: string };
const failures: Failure[] = [];
const expect = (cond: boolean, where: string, what: string) => {
  if (!cond) failures.push({ where, problem: what });
};

// ---------------------------------------------------------------------------
// 1. Pure legacy normaliser (real module).
// ---------------------------------------------------------------------------
const { normalizeLegacyConversations } = await import(
  "file://" + join(ROOT, "src/lib/legacy-chat.ts")
);

{
  const now = 5000;
  const normalized = normalizeLegacyConversations(
    [
      {
        id: "c1",
        title: "Legacy",
        createdAt: 100,
        updatedAt: 200,
        messages: [
          { id: "m1", role: "user", content: "hi", timestamp: 150 },
          { id: "m2", role: "tool", content: "bad role", timestamp: 160 },
          { id: "", role: "user", content: "no id", timestamp: 170 },
          { id: "m3", role: "assistant", content: "yo", attachedFiles: [{ id: "f" }] },
        ],
      },
      { id: "c2", title: "No timestamps", messages: [{ id: "m4", role: "user", content: "x" }] },
      { title: "No id" },
      "not-an-object",
    ],
    now
  );

  expect(normalized.length === 4, "legacy normaliser", "array entries keep their count (invalid ones count as failed in Rust)");
  const first = normalized[0];
  expect(
    first.id === "c1" &&
      first.title === "Legacy" &&
      first.createdAt === 100 &&
      first.updatedAt === 200,
    "legacy normaliser",
    "valid conversation metadata is preserved"
  );
  expect(
    first.messages.length === 2 &&
      first.messages[0].id === "m1" &&
      first.messages[1].id === "m3" &&
      JSON.stringify(first.messages[1].attachedFiles) === '[{"id":"f"}]',
    "legacy normaliser",
    "invalid-role/blank-id messages are skipped and attachedFiles preserved"
  );
  expect(
    normalized[1].createdAt === now &&
      normalized[1].updatedAt === now &&
      normalized[1].messages[0].timestamp === now,
    "legacy normaliser",
    "missing timestamps fall back to now (old `|| Date.now()` behaviour)"
  );
  expect(
    normalized[2].id === "" &&
      normalized[2].title === "No id" &&
      normalized[3].id === "",
    "legacy normaliser",
    "entries without a string id keep an empty id so Rust counts them as failed"
  );
  expect(
    normalizeLegacyConversations({ not: "an array" }, now).length === 0,
    "legacy normaliser",
    "non-array payloads normalise to nothing"
  );
}

// ---------------------------------------------------------------------------
// 2. TS action modules call Rust commands, not plugin-sql.
// ---------------------------------------------------------------------------
const chatAction = code(read("src/lib/database/chat-history.action.ts"));
const promptAction = code(read("src/lib/database/system-prompt.action.ts"));
const wrappers = code(read("src/lib/rust/db.ts"));

for (const [name, source] of [
  ["chat-history.action.ts", chatAction],
  ["system-prompt.action.ts", promptAction],
] as const) {
  expect(
    !/plugin-sql/.test(source) && !/getDatabase/.test(source),
    name,
    "must not use @tauri-apps/plugin-sql/getDatabase directly"
  );
  expect(
    !/\b(SELECT|INSERT INTO|UPDATE |DELETE FROM)\b/.test(source),
    name,
    "must not contain raw SQL anymore"
  );
}

const requiredCommands = [
  "system_prompts_list",
  "system_prompts_get",
  "system_prompts_create",
  "system_prompts_update",
  "system_prompts_delete",
  "conversations_list",
  "conversations_get",
  "conversations_create",
  "conversations_update",
  "conversations_save",
  "conversations_delete",
  "conversations_delete_all",
  "conversations_import_legacy",
];

for (const command of requiredCommands) {
  expect(
    wrappers.includes(`"${command}"`),
    "src/lib/rust/db.ts",
    `missing invoke wrapper for ${command}`
  );
}

expect(
  /conversationsList\(/.test(chatAction) &&
    /conversationsGet\(/.test(chatAction) &&
    /conversationsSave\(/.test(chatAction) &&
    /conversationsDeleteAll\(/.test(chatAction) &&
    /conversationsImportLegacy\(/.test(chatAction),
  "chat-history.action.ts",
  "must delegate conversations to the typed Rust wrappers"
);
expect(
  /systemPromptsList\(/.test(promptAction) &&
    /systemPromptsCreate\(/.test(promptAction) &&
    /systemPromptsUpdate\(/.test(promptAction) &&
    /systemPromptsDelete\(/.test(promptAction),
  "system-prompt.action.ts",
  "must delegate system prompts to the typed Rust wrappers"
);
expect(
  /created_at:\s*row\.createdAt/.test(promptAction) &&
    /updated_at:\s*row\.updatedAt/.test(promptAction),
  "system-prompt.action.ts",
  "must map Rust camelCase timestamps back to the frontend SystemPrompt shape"
);

// ---------------------------------------------------------------------------
// 3. Rust command + repo parity.
// ---------------------------------------------------------------------------
const rustCommands = code(read("src-tauri/src/db/commands.rs"));
const rustLib = code(read("src-tauri/src/lib.rs"));
const rustConversations = code(read("src-tauri/app-core/src/db/conversations.rs"));

const rustCommandNames = [
  "system_prompts_list",
  "system_prompts_get",
  "system_prompts_create",
  "system_prompts_update",
  "system_prompts_delete",
  "conversations_list",
  "conversations_get",
  "conversations_create",
  "conversations_update",
  "conversations_save",
  "conversations_delete",
  "conversations_delete_all",
  "conversations_import_legacy",
];
for (const name of rustCommandNames) {
  expect(
    new RegExp(`pub async fn ${name}\\(`).test(rustCommands),
    "src-tauri/src/db/commands.rs",
    `missing Tauri command ${name}`
  );
  expect(
    new RegExp(`db::commands::${name}\\b`).test(rustLib),
    "src-tauri/src/lib.rs",
    `command ${name} is not registered in generate_handler`
  );
}

expect(
  /pub async fn import_legacy_conversations\(/.test(rustConversations) &&
    /Ok\(Some\(_\)\)\s*=>\s*\{\s*report\.skipped \+= 1;/.test(rustConversations),
  "conversations.rs",
  "legacy import must exist and skip already-present ids (idempotent)"
);

// ---------------------------------------------------------------------------
// 4. localStorage is deleted only after a successful import.
// ---------------------------------------------------------------------------
const failedGuardAt = chatAction.indexOf("if (report.failed > 0)");
const afterFailedGuard = failedGuardAt >= 0 ? chatAction.slice(failedGuardAt) : "";
const markerInSuccessBranch = afterFailedGuard.indexOf(
  'safeLocalStorage.setItem(migrationKey, "true")'
);
const removeInSuccessBranch = afterFailedGuard.indexOf(
  "safeLocalStorage.removeItem(LEGACY_CHAT_HISTORY_KEY)"
);
expect(
  failedGuardAt >= 0 &&
    markerInSuccessBranch >= 0 &&
    removeInSuccessBranch > markerInSuccessBranch,
  "chat-history.action.ts",
  "the legacy localStorage copy must be marked/removed only after report.failed === 0"
);
expect(
  /migrateLocalStorageToSQLite/.test(chatAction) &&
    /conversationsImportLegacy/.test(chatAction),
  "chat-history.action.ts",
  "migrateLocalStorageToSQLite must go through the Rust import command"
);

if (failures.length > 0) {
  console.error(`FAIL - Rust DB parity invariants broken (${failures.length}):`);
  for (const failure of failures) {
    console.error(`  - [${failure.where}] ${failure.problem}`);
  }
  process.exit(1);
}
console.log(
  "PASS - Rust DB parity: TS wrappers call F03/F04 commands, legacy import stays idempotent, localStorage deleted only on success."
);
