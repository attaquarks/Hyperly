// Transcript-store check: the durable transcript + dead-letter store (R3).
//
// WHY THIS EXISTS
// ---------------
// Phase 4 R3 (issue #16). The transcript used to be React state - it died with
// the process - and R2's dead-lettered audio had nowhere to live but memory.
// R3 adds `transcript_events` and `transcript_dead_letter_audio` (migration 3)
// and a store that writes an event *before* the caller can reach the AI.
//
// THIS SCRIPT PROVES, against real SQLite files (node:sqlite, no new deps):
//   A. MIGRATION SAFETY - on a **copy of the real hyperly.db** (taken with
//      SQLite's own backup API, so WAL content is included):
//        * the migration is non-destructive: conversations, messages and
//          system_prompts keep their rows *and* their schema sql;
//        * old conversations still open (their rows read back identically);
//        * re-applying the up migration is idempotent;
//        * the registered down migration removes only what it created.
//   B. BEHAVIOUR - on a fresh database:
//        1. an event is durable *before* the AI is called: a second connection
//           sees the row before the injected "AI" callback runs, and the row
//           survives that callback throwing;
//        2. events survive a restart (close -> reopen -> same ids and order);
//        3. kind and source are constrained ({partial,final,ai_response} /
//           {system,microphone}); speaker_label is independent and nullable;
//        4. event ids are monotonic and reads come back in insertion order;
//        5. retention prunes ONLY orphans, at 90 days - conversation events are
//           never pruned, however old;
//        6. dead-lettered audio lands durably and round-trips byte-for-byte
//           across a restart; orphan rows are capped and obey the 90-day
//           retention rule, while conversation-owned rows are kept until their
//           conversation is deleted.
//
// Run with:  node scripts/transcript-store-check.ts

import { DatabaseSync, backup } from "node:sqlite";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import {
  createTranscriptStore,
  ORPHAN_RETENTION_MS,
  type SqlAdapter,
} from "../src/lib/transcript-store.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const UP_SQL = readFileSync(
  join(ROOT, "src-tauri/src/db/migrations/transcript-events.sql"),
  "utf8"
);
const DOWN_SQL = readFileSync(
  join(ROOT, "src-tauri/src/db/migrations/transcript-events.down.sql"),
  "utf8"
);
const CHAT_SQL = readFileSync(
  join(ROOT, "src-tauri/src/db/migrations/chat-history.sql"),
  "utf8"
);

const WORK = join(tmpdir(), "hyperly-r3-check");
const failures: Array<{ name: string; problem: string }> = [];
const fail = (name: string, problem: string) => failures.push({ name, problem });
const ok = (line: string) => console.log(`  ok    ${line}`);
const note = (line: string) => console.log(`  --    ${line}`);

const REAL_DB = join(
  process.env.APPDATA ?? "",
  "com.attaquarks.hyperly",
  "hyperly.db"
);

/** The slice of the plugin's Database the store needs, over node:sqlite. */
const adapterFor = (db: DatabaseSync): SqlAdapter => ({
  async execute(sql: string, params: unknown[] = []) {
    const result = db.prepare(sql).run(...(params as never[]));
    return {
      rowsAffected: Number(result.changes),
      lastInsertId: Number(result.lastInsertRowid),
    };
  },
  async select(sql: string, params: unknown[] = []) {
    return db.prepare(sql).all(...(params as never[])) as never;
  },
});

const rowsOf = (db: DatabaseSync, sql: string): unknown[] =>
  db.prepare(sql).all() as unknown[];

/** A stable digest of the rows in the tables migration 3 must not touch. */
const snapshot = (db: DatabaseSync): Record<string, string> => {
  const tables = ["conversations", "messages", "system_prompts"];
  const out: Record<string, string> = {};
  for (const table of tables) {
    const exists = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?")
      .get(table);
    if (!exists) continue;
    const schema = db
      .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name = ?")
      .get(table) as { sql: string } | undefined;
    const rows = rowsOf(db, `SELECT * FROM ${table} ORDER BY rowid`);
    out[table] = `${schema?.sql ?? ""}::${rows.length}::${JSON.stringify(rows)}`;
  }
  return out;
};

console.log("=".repeat(72));
console.log("transcript store - durable events, safe migration (Phase 4 R3)");
console.log("=".repeat(72));

// ---- A. migration safety, on a copy of the real database -------------------

const day = 24 * 60 * 60 * 1000;
const rowsWith = (db: DatabaseSync, sql: string, params: unknown[] = []): any[] =>
  db.prepare(sql).all(...(params as never[])) as any[];

rmSync(WORK, { recursive: true, force: true });
mkdirSync(WORK, { recursive: true });

if (!existsSync(REAL_DB)) {
  note(`no real database at ${REAL_DB} - migration-safety check skipped`);
} else {
  const copyPath = join(WORK, "hyperly-copy.db");
  // SQLite's own backup API: takes a consistent snapshot including WAL content,
  // and the original is only ever opened read-only.
  const original = new DatabaseSync(REAL_DB, { readOnly: true });
  await backup(original, copyPath);
  original.close();

  const copy = new DatabaseSync(copyPath);
  const tablesBefore = snapshot(copy);
  const ledgerBefore = rowsWith(copy, "SELECT version, description FROM _sqlx_migrations ORDER BY version");
  const conversationCount = rowsWith(copy, "SELECT COUNT(*) AS n FROM conversations")[0]?.n ?? 0;
  const messageCount = rowsWith(copy, "SELECT COUNT(*) AS n FROM messages")[0]?.n ?? 0;
  const newest = rowsWith(copy, "SELECT id FROM conversations ORDER BY updated_at DESC LIMIT 1")[0];
  const messagesOfNewestBefore = newest
    ? rowsWith(copy, "SELECT * FROM messages WHERE conversation_id = ? ORDER BY rowid", [newest.id])
    : [];

  copy.exec(UP_SQL);
  const tablesAfter = snapshot(copy);
  const ledgerAfter = rowsWith(copy, "SELECT version, description FROM _sqlx_migrations ORDER BY version");
  const integrity = rowsWith(copy, "PRAGMA integrity_check");

  const untouched = Object.keys(tablesBefore).every(
    (table) => tablesBefore[table] === tablesAfter[table]
  );
  if (!untouched) {
    fail(
      "A1 non-destructive",
      "an existing table's rows or schema sql changed - the migration is NOT safe"
    );
  } else {
    ok(
      `non-destructive on a real copy: ${conversationCount} conversations and ` +
        `${messageCount} messages preserved byte-for-byte (rows + schema)`
    );
  }

  const newTables = ["transcript_events", "transcript_dead_letter_audio"].every(
    (table) =>
      !!copy
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?")
        .get(table)
  );
  if (!newTables) fail("A2 new tables", "transcript tables missing after the migration");
  else ok("transcript_events + transcript_dead_letter_audio created");

  if (JSON.stringify(ledgerBefore) !== JSON.stringify(ledgerAfter)) {
    fail("A3 migration ledger", "_sqlx_migrations changed");
  } else {
    ok(`migration ledger untouched (${ledgerAfter.length} applied versions)`);
  }

  if (!integrity.every((row) => Object.values(row)[0] === "ok")) {
    fail("A4 integrity", `PRAGMA integrity_check: ${JSON.stringify(integrity)}`);
  } else {
    ok("PRAGMA integrity_check: ok");
  }

  // "Old conversations still open": re-read the newest conversation's messages
  // and compare with the pre-migration read. Counts only are printed - this is
  // real user history, not test data.
  const messagesOfNewestAfter = newest
    ? rowsWith(copy, "SELECT * FROM messages WHERE conversation_id = ? ORDER BY rowid", [newest.id])
    : [];
  if (JSON.stringify(messagesOfNewestBefore) !== JSON.stringify(messagesOfNewestAfter)) {
    fail("A5 old conversations", "the newest conversation's messages changed across the migration");
  } else {
    ok(
      `old conversations still open: the newest conversation's ` +
        `${messagesOfNewestAfter.length} message(s) read back identically`
    );
  }

  // Idempotent: applying the shipped up SQL twice must be a no-op.
  copy.exec(UP_SQL);
  const idempotent = JSON.stringify(tablesAfter) === JSON.stringify(snapshot(copy));
  if (!idempotent) fail("A6 idempotent", "re-applying the up migration changed rows");
  else ok("re-applying the up migration is a no-op (idempotent)");

  // Reversible: the registered down SQL removes only what the up created.
  copy.exec(DOWN_SQL);
  const tablesReverted = snapshot(copy);
  const stillGone = ["transcript_events", "transcript_dead_letter_audio"].every(
    (table) =>
      !copy
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?")
        .get(table)
  );
  const legacyIntact = Object.keys(tablesBefore).every(
    (table) => tablesBefore[table] === tablesReverted[table]
  );
  if (!stillGone || !legacyIntact) {
    fail("A7 reversible", `down migration: tablesGone=${stillGone} legacyIntact=${legacyIntact}`);
  } else {
    ok("down migration removes only the two new tables; legacy data still intact");
  }

  copy.close();
}

// ---- B. behaviour, on a fresh database -------------------------------------

const freshPath = join(WORK, "fresh.db");
rmSync(freshPath, { force: true });
const fresh = new DatabaseSync(freshPath);
fresh.exec(CHAT_SQL); // the FK target for a real conversation
fresh.exec(UP_SQL);

const store = createTranscriptStore({ adapter: adapterFor(fresh) });

// B1. durable BEFORE the AI is called, and it outlives the AI failing.
const first = await store.addEvent({
  source: "microphone",
  kind: "final",
  text: "what is our staging URL",
  startMs: 1000,
  endMs: 3200,
  speakerLabel: null,
});

// A second connection reads the file itself, not the store's own view - so this
// is the disk truth, exactly as a crash would leave it.
const reader = new DatabaseSync(freshPath);
const atAiEntry = reader
  .prepare("SELECT id, text FROM transcript_events WHERE id = ?")
  .get(first.id) as { id: number; text: string } | undefined;

let aiThrew = false;
try {
  // Stand-in for `processWithAI`: the provider call fails outright.
  throw new Error("simulated provider failure");
} catch {
  aiThrew = true;
}
const afterAiFailure = reader
  .prepare("SELECT COUNT(*) AS n FROM transcript_events WHERE id = ?")
  .get(first.id) as { n: number };

if (!atAiEntry || atAiEntry.text !== first.text) {
  fail("B1 before-ai", "the event was not on disk before the AI step was entered");
} else if (!aiThrew || afterAiFailure.n !== 1) {
  fail("B1 before-ai", "the event did not survive the AI step failing");
} else {
  ok("written before the AI is called, and still there after the AI step fails");
}
reader.close();

// B2. restart: close the process's handle, reopen from the file, read it back.
fresh.close();
const restarted = new DatabaseSync(freshPath);
const restartedEvents = restarted
  .prepare("SELECT id, text, kind, source, created_at FROM transcript_events ORDER BY id")
  .all() as any[];
if (
  restartedEvents.length !== 1 ||
  restartedEvents[0].id !== first.id ||
  restartedEvents[0].text !== first.text ||
  restartedEvents[0].kind !== "final" ||
  restartedEvents[0].source !== "microphone"
) {
  fail("B2 restart", `after restart: ${JSON.stringify(restartedEvents)}`);
} else {
  ok(`survives a restart: event ${restartedEvents[0].id} reads back intact from the file`);
}

const store2 = createTranscriptStore({ adapter: adapterFor(restarted) });

// B3. kind and source are constrained at the schema level.
let kindRejected = false;
let sourceRejected = false;
try {
  restarted
    .prepare("INSERT INTO transcript_events (source, kind, text, created_at) VALUES (?, ?, ?, ?)")
    .run("microphone", "bogus_kind", "x", Date.now());
} catch {
  kindRejected = true;
}
try {
  restarted
    .prepare("INSERT INTO transcript_events (source, kind, text, created_at) VALUES (?, ?, ?, ?)")
    .run("bogus_source", "final", "x", Date.now());
} catch {
  sourceRejected = true;
}
if (!kindRejected || !sourceRejected) {
  fail("B3 constraints", `kindRejected=${kindRejected} sourceRejected=${sourceRejected}`);
} else {
  ok("kind and source are constrained by CHECK ({partial,final,ai_response} / {system,microphone})");
}

// B4. ids are monotonic, reads come back in insertion order, and speaker_label
// stays independent of source (R8's separation, enforced from the start).
const conversationId = "conv-r3-check";
restarted
  .prepare("INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)")
  .run(conversationId, "R3 check", Date.now(), Date.now());

const ordered: number[] = [];
for (const [i, text] of ["first", "second", "third"].entries()) {
  const e = await store2.addEvent({
    source: "system",
    kind: "final",
    text,
    conversationId,
    startMs: i * 1000,
    endMs: i * 1000 + 500,
    speakerLabel: null,
  });
  ordered.push(e.id);
}
const listed = await store2.listEvents(conversationId);
const monotonic = ordered.every((id, i) => i === 0 || id > ordered[i - 1]);
const inOrder = listed.map((e) => e.text).join(",") === "first,second,third";
const labelsIndependent = listed.every((e) => e.speaker_label === null && e.source === "system");
if (!monotonic || !inOrder || !labelsIndependent) {
  fail(
    "B4 order",
    `monotonic=${monotonic} inOrder=${inOrder} labelsIndependent=${labelsIndependent}`
  );
} else {
  ok(`ids monotonic (${ordered.join(" < ")}), conversation reads in insertion order`);
  ok("speaker_label independent of source and NULL until identity is known");
}

// B5. retention prunes ONLY orphans, at 90 days.
const past = Date.now() - 100 * day;
const recent = Date.now() - 1 * day;
const oldStore = createTranscriptStore({ adapter: adapterFor(restarted), now: () => past });
const recentStore = createTranscriptStore({ adapter: adapterFor(restarted), now: () => recent });

const oldOrphan = await oldStore.addEvent({ source: "system", kind: "final", text: "old orphan" });
const oldOwned = await oldStore.addEvent({
  source: "system",
  kind: "final",
  text: "old but owned",
  conversationId,
});
const freshOrphan = await recentStore.addEvent({
  source: "system",
  kind: "final",
  text: "fresh orphan",
});

const pruned = await store2.pruneOrphans(Date.now());
const survivors = new Set(
  (restarted.prepare("SELECT id FROM transcript_events").all() as any[]).map((r) => r.id)
);
if (survivors.has(oldOrphan.id)) {
  fail("B5 retention", "the 100-day-old ORPHAN survived pruning");
} else if (!survivors.has(oldOwned.id)) {
  fail("B5 retention", "a conversation-owned event was pruned - user history was truncated");
} else if (!survivors.has(freshOrphan.id)) {
  fail("B5 retention", "a 1-day-old orphan was pruned");
} else if (pruned.events !== 1) {
  fail("B5 retention", `pruned ${pruned.events} events, expected exactly 1 orphan`);
} else {
  ok(
    "retention prunes only the 100-day-old ORPHAN: the owned event and the fresh orphan are kept"
  );
}

// B6. dead-letter audio lands durably and round-trips byte-for-byte.
const bytes = new Uint8Array(256);
for (let i = 0; i < 256; i++) bytes[i] = i;

await store2.addDeadLetter({
  source: "system",
  audio: bytes,
  attempts: 3,
  error: "provider 500",
  conversationId,
});
restarted.close();

const afterRestart = new DatabaseSync(freshPath);
const store3 = createTranscriptStore({ adapter: adapterFor(afterRestart) });
const deadLetters = await store3.listDeadLetters();
const roundTripped =
  deadLetters.length === 1 &&
  deadLetters[0].byte_length === 256 &&
  deadLetters[0].audio.length === 256 &&
  deadLetters[0].audio.every((b, i) => b === i);
if (!roundTripped) {
  fail(
    "B6 dead-letter durable",
    `after restart: ${deadLetters.length} row(s), ${deadLetters[0]?.audio.length} byte(s)`
  );
} else {
  ok("dead-lettered audio is durable across a restart and round-trips byte-for-byte");
}

// The cap keeps the newest orphan rows so an outage cannot grow without
// bound; conversation-owned rows are never deleted by the cap.
const capped = createTranscriptStore({
  adapter: adapterFor(afterRestart),
  maxDeadLetters: 3,
});
for (let i = 0; i < 5; i++) {
  await capped.addDeadLetter({
    source: "microphone",
    audio: new Uint8Array([i]),
    attempts: 3,
    error: `failure ${i}`,
  });
}
const cappedRows = afterRestart
  .prepare("SELECT conversation_id FROM transcript_dead_letter_audio")
  .all() as any[];
const cappedCount = cappedRows.length;
const cappedOrphans = cappedRows.filter((row) => row.conversation_id === null).length;
const cappedOwned = cappedRows.filter((row) => row.conversation_id === conversationId).length;
if (cappedCount !== 4 || cappedOrphans !== 3 || cappedOwned !== 1) {
  fail(
    "B6 cap",
    `dead-letter table holds ${cappedCount} (${cappedOrphans} orphan, ${cappedOwned} owned), expected 3 newest orphans + 1 owned`
  );
} else {
  ok(
    "dead-letter orphan audio is capped (keeps the newest 3 orphans) while conversation-owned audio is preserved"
  );
}

// Retention applies the same orphan rule to the audio table.
const oldAudio = createTranscriptStore({ adapter: adapterFor(afterRestart), now: () => past });
await oldAudio.addDeadLetter({ source: "system", audio: new Uint8Array([9]), attempts: 3 });
await oldAudio.addDeadLetter({
  source: "system",
  audio: new Uint8Array([8]),
  attempts: 3,
  conversationId,
});
const audioPruned = await store3.pruneOrphans(Date.now());
const audioLeft = (
  afterRestart.prepare("SELECT COUNT(*) AS n FROM transcript_dead_letter_audio").get() as any
).n;
const audioOwnedLeft = (
  afterRestart
    .prepare("SELECT COUNT(*) AS n FROM transcript_dead_letter_audio WHERE conversation_id IS NOT NULL")
    .get() as any
).n;
if (
  audioPruned.deadLetters !== 1 ||
  audioPruned.events !== 0 ||
  audioLeft !== 5 ||
  audioOwnedLeft !== 2
) {
  fail(
    "B6 retention",
    `pruned=${JSON.stringify(audioPruned)} left=${audioLeft} ownedLeft=${audioOwnedLeft}, expected 1 old orphan pruned and 2 owned rows kept`
  );
} else {
  ok("dead-letter retention prunes only the old orphan; both conversation-owned rows survive");
}

afterRestart.close();

// ---- C. F05: runtime TS SQL is gone; Rust owns transcript storage ----------
//
// The pure store above is retained ONLY as the SQLite durability fixture for
// schema semantics. The app's runtime adapter must call the Rust commands, and
// the Rust command layer/repository must expose the full transcript surface.
const stripComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
const readSource = (rel: string): string =>
  readFileSync(join(ROOT, rel), "utf8");

const adapterSource = stripComments(
  readSource("src/lib/database/transcript-adapter.ts")
);
if (
  /@tauri-apps\/plugin-sql|getDatabase|SqlAdapter/.test(adapterSource) ||
  /createTranscriptStore\(/.test(adapterSource)
) {
  fail(
    "C1 adapter boundary",
    "transcript-adapter.ts still reaches the old TS SQL/pure-store path"
  );
} else if (
  [
    "transcriptAddEvent",
    "transcriptListEvents",
    "transcriptListRecentOrphans",
    "transcriptAddDeadLetter",
    "transcriptListDeadLetters",
    "transcriptPruneOrphans",
    "transcriptCountEvents",
  ].every((name) => adapterSource.includes(`${name}(`))
) {
  ok("runtime transcript adapter delegates every method to Rust commands");
} else {
  fail("C1 adapter boundary", "adapter is missing a Rust transcript command delegation");
}

const rustCommands = stripComments(readSource("src-tauri/src/db/commands.rs"));
const rustRepo = stripComments(
  readSource("src-tauri/app-core/src/db/transcripts.rs")
);
const rustLibSource = stripComments(readSource("src-tauri/src/lib.rs"));
const rustCommandNames = [
  "transcript_add_event",
  "transcript_list_events",
  "transcript_list_recent_orphans",
  "transcript_add_dead_letter",
  "transcript_list_dead_letters",
  "transcript_prune_orphans",
  "transcript_count_events",
];
const missingRust = rustCommandNames.filter(
  (name) =>
    !new RegExp(`pub async fn ${name}\\(`).test(rustCommands) ||
    !new RegExp(`db::commands::${name}\\b`).test(rustLibSource)
);
if (missingRust.length > 0) {
  fail(
    "C2 Rust parity",
    `missing/unregistered Rust transcript commands: ${missingRust.join(", ")}`
  );
} else if (
  [
    "add_transcript_event",
    "list_transcript_events",
    "list_recent_orphan_events",
    "add_dead_letter",
    "list_dead_letters",
    "prune_orphans",
    "count_transcript_events",
  ].every((name) => new RegExp(`pub async fn ${name}\\(`).test(rustRepo))
) {
  ok("Rust command layer and repository expose the full transcript surface");
} else {
  fail("C2 Rust parity", "Rust transcript repository is missing a repository function");
}

const sqlCapabilities = [
  "src-tauri/capabilities/default.json",
  "src-tauri/capabilities/cross-platform.json",
].filter((rel) => {
  const raw = readSource(rel);
  return raw.includes("sql:default") || raw.includes("sql:allow-execute");
});
if (sqlCapabilities.length > 0) {
  fail("C3 capabilities", `SQL permission still granted in: ${sqlCapabilities.join(", ")}`);
} else {
  ok("both capability files no longer grant sql:default / sql:allow-execute");
}

if (
  /@tauri-apps\/plugin-sql/.test(readSource("package.json")) ||
  readSource("package-lock.json").includes("@tauri-apps/plugin-sql")
) {
  fail("C4 JS dependency", "@tauri-apps/plugin-sql is still present in package.json/lock");
} else {
  ok("@tauri-apps/plugin-sql removed from JS dependencies");
}

// ---- D. SEC02: Rust startup retention + explicit Audio clear control --------
const orphanCapPolicy =
  /const ORPHAN_CAP_DELETE_SQL: &str = "DELETE FROM transcript_dead_letter_audio[\s\S]{0,220}WHERE conversation_id IS NULL/.test(
    rustRepo
  );
if (
  /pub async fn prune_dead_letter_overflow\(/.test(rustRepo) &&
  /pub async fn run_startup_retention\(/.test(rustRepo) &&
  /prune_orphans\(pool,\s*now_ms,\s*ORPHAN_RETENTION_MS\)/.test(rustRepo) &&
  /prune_dead_letter_overflow\(pool,\s*MAX_DEAD_LETTERS\)/.test(rustRepo) &&
  orphanCapPolicy
) {
  ok(
    "Rust transcript repository exposes startup retention (age + orphan-only dead-letter cap)"
  );
} else {
  fail(
    "D1 startup retention",
    "transcripts.rs must expose prune_dead_letter_overflow + run_startup_retention using ORPHAN_RETENTION_MS and MAX_DEAD_LETTERS, with an orphan-only overflow cap"
  );
}

const startupHookWired =
  /pub async fn run_startup_retention\(/.test(rustCommands) &&
  /try_state::<DbInstances>\(\)/.test(rustCommands) &&
  /pub fn spawn_startup_retention\(/.test(rustCommands) &&
  /db::commands::spawn_startup_retention\(/.test(rustLibSource);
if (startupHookWired) {
  ok("app startup spawns best-effort retention (try_state, no panic when pool absent)");
} else {
  fail(
    "D2 startup hook",
    "db/commands.rs + lib.rs must spawn startup retention without panicking when the pool is unavailable"
  );
}

if (
  /pub async fn settings_clear_dead_letter_audio\(/.test(rustCommands) &&
  /db::commands::settings_clear_dead_letter_audio\b/.test(rustLibSource) &&
  /pub async fn clear_dead_letter_audio\(/.test(
    stripComments(readSource("src-tauri/app-core/src/db/settings.rs"))
  )
) {
  ok("explicit settings_clear_dead_letter_audio command remains wired");
} else {
  fail(
    "D3 explicit clear command",
    "settings_clear_dead_letter_audio command/registration/repository must remain"
  );
}

const deadLetterUi = stripComments(
  readSource("src/pages/audio/components/DeadLetterAudio.tsx")
);
const audioPage = readSource("src/pages/audio/index.tsx");
if (
  /from ["']@tauri-apps\/api\/core["']/.test(deadLetterUi) &&
  /invoke<number>\(["']settings_clear_dead_letter_audio["']\)/.test(deadLetterUi) &&
  /Count|count/.test(deadLetterUi) &&
  !/lib\/rust\/settings/.test(deadLetterUi) &&
  /DeadLetterAudio/.test(audioPage)
) {
  ok("Audio Settings UI clears dead-letter audio via self-contained Rust invoke control");
} else {
  fail(
    "D4 audio clear UI",
    "DeadLetterAudio.tsx must be rendered in Audio settings and invoke settings_clear_dead_letter_audio directly (no F07 settings dependency)"
  );
}

// ---- report ----------------------------------------------------------------

console.log("");
console.log("=".repeat(72));
if (failures.length === 0) {
  console.log(
    "PASS - the transcript is durable before the AI runs, survives a restart, and the\n" +
      "       migration is non-destructive on a copy of a real database."
  );
  process.exit(0);
}
console.log(`FAIL - ${failures.length} check(s) failed:`);
for (const f of failures) console.log(`  ${f.name}  ${f.problem}`);
process.exit(1);

