// Migration 5 guard (F03): app_settings + providers tables and their reversal.
//
// WHY THIS EXISTS
// ---------------
// F03 adds migration 5 to the existing ledger without touching migrations 1–4.
// This guard drives the REAL SQL files against an in-memory SQLite database
// (node:sqlite) and asserts:
//   * migrations 1–5 apply cleanly and create app_settings / providers;
//   * the down script removes ONLY those two tables and preserves existing
//     conversations / messages / system prompts;
//   * db/main.rs registers version 5 Up + Down with the right SQL files while
//     migrations 1–4 stay registered;
//   * the schema has the required columns/constraints.
//
// Run with: node --experimental-strip-types scripts/migration-5-check.ts

import { DatabaseSync } from "node:sqlite";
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

const MIGRATIONS = [
  "src-tauri/src/db/migrations/system-prompts.sql",
  "src-tauri/src/db/migrations/chat-history.sql",
  "src-tauri/src/db/migrations/transcript-events.sql",
  "src-tauri/src/db/migrations/conversation-timestamp.sql",
  "src-tauri/src/db/migrations/app-settings-providers.sql",
];

const UP_5 = read("src-tauri/src/db/migrations/app-settings-providers.sql");
const DOWN_5 = read("src-tauri/src/db/migrations/app-settings-providers.down.sql");
const mainRs = code(read("src-tauri/src/db/main.rs"));

// ---- 1. Schema contract -----------------------------------------------------
expect(
  /CREATE TABLE IF NOT EXISTS app_settings[\s\S]*?key TEXT PRIMARY KEY[\s\S]*?value_json TEXT NOT NULL[\s\S]*?updated_at INTEGER NOT NULL/.test(
    UP_5
  ),
  "app-settings-providers.sql",
  "app_settings must have key PK, value_json NOT NULL, updated_at NOT NULL"
);
expect(
  /CREATE TABLE IF NOT EXISTS providers[\s\S]*?id TEXT PRIMARY KEY[\s\S]*?kind TEXT NOT NULL CHECK\(kind IN \('ai', 'stt'\)\)/.test(
    UP_5
  ),
  "app-settings-providers.sql",
  "providers must have id PK and ai/stt kind constraint"
);

// ---- 2. Registration in db/main.rs -----------------------------------------
expect(
  (mainRs.match(/version:\s*5/g) ?? []).length === 2 &&
    /app-settings-providers\.sql/.test(mainRs) &&
    /app-settings-providers\.down\.sql/.test(mainRs),
  "src-tauri/src/db/main.rs",
  "migration 5 must be registered with both Up and Down SQL files"
);
for (const version of [1, 2, 3, 4]) {
  expect(
    (mainRs.match(new RegExp(`version:\\s*${version}`, "g")) ?? []).length >= 1,
    "src-tauri/src/db/main.rs",
    `migration ${version} must stay registered`
  );
}

// ---- 3. Up applies cleanly on top of 1–4 and tables exist -------------------
{
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  try {
    for (const file of MIGRATIONS) db.exec(read(file));

    const tables = new Set(
      (
        db
          .prepare("SELECT name FROM sqlite_master WHERE type='table'")
          .all() as Array<{ name: string }>
      ).map((row) => row.name)
    );
    expect(
      tables.has("app_settings") && tables.has("providers"),
      "migration 5",
      "app_settings and providers tables must exist after Up"
    );

    // Seed existing data before applying the Down script.
    db.exec(
      "INSERT INTO system_prompts (name, prompt) VALUES ('Keep', 'Keep prompt')"
    );
    db.exec(
      "INSERT INTO conversations (id, title, created_at, updated_at) VALUES ('c1', 'Keep conv', 1, 1)"
    );
    db.exec(
      "INSERT INTO messages (id, conversation_id, role, content, timestamp) VALUES ('m1', 'c1', 'user', 'hi', 1)"
    );
    db.exec(
      "INSERT INTO app_settings (key, value_json, updated_at) VALUES ('theme', '\"dark\"', 1)"
    );

    // Down drops only the two new tables.
    db.exec(DOWN_5);
    const afterDown = new Set(
      (
        db
          .prepare("SELECT name FROM sqlite_master WHERE type='table'")
          .all() as Array<{ name: string }>
      ).map((row) => row.name)
    );
    expect(
      !afterDown.has("app_settings") && !afterDown.has("providers"),
      "migration 5 down",
      "down script must drop app_settings and providers"
    );
    expect(
      afterDown.has("system_prompts") &&
        afterDown.has("conversations") &&
        afterDown.has("messages"),
      "migration 5 down",
      "down script must not touch migrations 1–4 tables"
    );

    const prompts = db
      .prepare("SELECT COUNT(*) AS n FROM system_prompts")
      .get() as { n: number };
    const convs = db
      .prepare("SELECT COUNT(*) AS n FROM conversations")
      .get() as { n: number };
    const msgs = db
      .prepare("SELECT COUNT(*) AS n FROM messages")
      .get() as { n: number };
    expect(
      prompts.n === 1 && convs.n === 1 && msgs.n === 1,
      "migration 5 down",
      "existing user data must survive the down migration"
    );
  } catch (error) {
    expect(
      false,
      "migration 5",
      `SQL execution failed: ${(error as Error).message}`
    );
  } finally {
    db.close();
  }
}

if (failures.length > 0) {
  console.error(`FAIL - migration 5 invariants broken (${failures.length}):`);
  for (const failure of failures) {
    console.error(`  - [${failure.where}] ${failure.problem}`);
  }
  process.exit(1);
}
console.log(
  "PASS - migration 5: app_settings/providers apply cleanly, register Up+Down, and reverse non-destructively."
);
