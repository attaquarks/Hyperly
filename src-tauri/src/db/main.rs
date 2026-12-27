use sqlx::sqlite::{SqliteConnectOptions, SqliteConnection};
use sqlx::Connection;
use std::fs;
use std::path::{Path, PathBuf};
use tauri_plugin_sql::{Migration, MigrationKind};

/// Returns all database migrations
pub fn migrations() -> Vec<Migration> {
    vec![
        // Migration 1: Create system_prompts table with indexes and triggers
        Migration {
            version: 1,
            description: "create_system_prompts_table",
            sql: include_str!("migrations/system-prompts.sql"),
            kind: MigrationKind::Up,
        },
        // Migration 2: Create chat history tables (conversations and messages)
        Migration {
            version: 2,
            description: "create_chat_history_tables",
            sql: include_str!("migrations/chat-history.sql"),
            kind: MigrationKind::Up,
        },
        // Migration 3: durable transcript events + dead-letter audio (Phase 4 R3).
        // Non-destructive: it creates two new tables and their indexes and never
        // touches conversations, messages or system_prompts. The paired Down
        // entry drops exactly those two objects, so sqlx has a real reversal.
        Migration {
            version: 3,
            description: "create_transcript_events",
            sql: include_str!("migrations/transcript-events.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 3,
            description: "drop_transcript_events",
            sql: include_str!("migrations/transcript-events.down.sql"),
            kind: MigrationKind::Down,
        },
        // Migration 4: make conversations.updated_at monotonic (Phase 4 R9).
        // Migration 2's trigger sets updated_at = NEW.timestamp per inserted
        // message, and Listen inserts newest-first, so the key ended up holding
        // the OLDEST message's time. This re-creates the same two triggers with
        // `max(updated_at, NEW.timestamp)`. It touches no table and no row - only
        // the triggers - so existing conversations, messages and their ids are
        // untouched, and the Down entry restores the migration-2 bodies.
        Migration {
            version: 4,
            description: "monotonic_conversation_timestamp",
            sql: include_str!("migrations/conversation-timestamp.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 4,
            description: "restore_conversation_timestamp",
            sql: include_str!("migrations/conversation-timestamp.down.sql"),
            kind: MigrationKind::Down,
        },
        // Migration 5 (F03): Rust-owned app settings + custom provider metadata.
        // Non-destructive: creates two new tables only; the paired Down drops
        // exactly those objects so sqlx has a real reversal.
        Migration {
            version: 5,
            description: "create_app_settings_and_providers",
            sql: include_str!("migrations/app-settings-providers.sql"),
            kind: MigrationKind::Up,
        },
        Migration {
            version: 5,
            description: "drop_app_settings_and_providers",
            sql: include_str!("migrations/app-settings-providers.down.sql"),
            kind: MigrationKind::Down,
        },
    ]
}

/// One-time data migration: copy the legacy Pluely database into Hyperly's
/// app-data directory so existing users keep their conversations and system
/// prompts across the rebrand.
///
/// Runs at the very top of `run()`, before the SQL plugin preload opens (and,
/// on Windows, locks) `hyperly.db`. Never overwrites an existing Hyperly DB.
///
/// PHASE B (one-shot gate): this import is deliberately KEPT — deleting it
/// outright would destroy a Pluely-upgrading user's history — but it is now
/// gated behind a `.legacy-migration-done` sentinel file beside the target
/// DB, so the whole path runs AT MOST ONCE EVER. Once the marker exists, the
/// import is skipped forever, whatever happens to either database afterwards.
/// That lets it ship safely now (users still migrate) and lets a later
/// release delete this code outright without it ever re-running. Only a
/// transient failure (dir creation, primary copy) leaves the marker unwritten,
/// so a failed migration retries on the next launch.
const LEGACY_DIR: &str = "com.srikanthnani.pluely";
const LEGACY_DB: &str = "pluely.db";
const TARGET_DIR: &str = "com.attaquarks.hyperly";
const TARGET_DB: &str = "hyperly.db";
const MIGRATION_MARKER: &str = ".legacy-migration-done";

/// Outcome of one legacy-migration attempt (also the test contract).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LegacyMigrationOutcome {
    AlreadyDone,
    ExistingTarget,
    NoLegacy,
    Migrated,
}

pub fn migrate_legacy_database() {
    let Some(base) = app_data_base() else {
        return;
    };
    match tauri::async_runtime::block_on(migrate_legacy_at(&base)) {
        Ok(LegacyMigrationOutcome::Migrated) => {
            eprintln!("DB migration: migrated legacy pluely.db to hyperly.db");
        }
        Ok(_) => {}
        Err(error) => {
            // Transient/failed import: no marker is written, so the next
            // launch retries. An existing target DB is never overwritten.
            eprintln!("DB migration: {}", error);
        }
    }
}

/// One-shot legacy Pluely DB import into Hyperly's app-data directory.
///
/// Uses SQLite's own `VACUUM INTO` to take a CONSISTENT snapshot of the legacy
/// database (including any uncheckpointed WAL content), writes it to a temp
/// file, verifies it, and only then atomically promotes it to `hyperly.db`.
/// The one-shot marker is written ATOMICALLY (temp + rename) and only after
/// the validated snapshot is in place — a failed copy leaves no marker so the
/// next launch retries instead of silently losing the user's history.
pub async fn migrate_legacy_at(base: &Path) -> Result<LegacyMigrationOutcome, String> {
    let legacy_dir = base.join(LEGACY_DIR);
    let legacy_db = legacy_dir.join(LEGACY_DB);
    let target_dir = base.join(TARGET_DIR);
    let target_db = target_dir.join(TARGET_DB);
    let marker = target_dir.join(MIGRATION_MARKER);

    // One-shot gate: after the first launch that reaches a decision, the
    // marker exists and everything below is skipped permanently.
    if marker.exists() {
        return Ok(LegacyMigrationOutcome::AlreadyDone);
    }

    if target_db.exists() {
        // An existing Hyperly DB — never overwrite it. Record the decision so
        // this is decided once, not on every launch.
        write_marker_atomic(&target_dir, &marker)?;
        return Ok(LegacyMigrationOutcome::ExistingTarget);
    }
    if !legacy_db.exists() {
        write_marker_atomic(&target_dir, &marker)?;
        return Ok(LegacyMigrationOutcome::NoLegacy);
    }

    fs::create_dir_all(&target_dir).map_err(|e| format!("failed to create app data dir: {}", e))?;

    let temp_db = target_dir.join(format!("{}.migrating-{}", TARGET_DB, std::process::id()));
    remove_db_files(&temp_db);

    // Consistent snapshot through SQLite (not a raw file copy): reads through
    // any WAL transparently and yields one self-contained database file.
    if let Err(error) = snapshot_database(&legacy_db, &temp_db).await {
        remove_db_files(&temp_db);
        return Err(format!(
            "legacy snapshot failed (no marker written; will retry): {}",
            error
        ));
    }
    if let Err(error) = verify_snapshot(&temp_db).await {
        remove_db_files(&temp_db);
        return Err(format!(
            "legacy snapshot verification failed (no marker written): {}",
            error
        ));
    }

    // Promote the complete snapshot atomically. Only after this succeeds do we
    // record the one-shot decision.
    if let Err(error) = fs::rename(&temp_db, &target_db) {
        remove_db_files(&temp_db);
        return Err(format!("failed to promote migrated database: {}", error));
    }
    // A raw copy or earlier run could have left sidecars beside the target;
    // they would corrupt the freshly promoted database if kept.
    let _ = fs::remove_file(target_dir.join(format!("{}-wal", TARGET_DB)));
    let _ = fs::remove_file(target_dir.join(format!("{}-shm", TARGET_DB)));

    write_marker_atomic(&target_dir, &marker)?;
    Ok(LegacyMigrationOutcome::Migrated)
}

fn remove_db_files(path: &Path) {
    let _ = fs::remove_file(path);
    let _ = fs::remove_file(format!("{}-wal", path.display()));
    let _ = fs::remove_file(format!("{}-shm", path.display()));
}

async fn snapshot_database(source: &Path, dest: &Path) -> Result<(), String> {
    let options = SqliteConnectOptions::new().filename(source);
    let mut connection = SqliteConnection::connect_with(&options)
        .await
        .map_err(|e| format!("open legacy db: {}", e))?;
    let dest_str = dest
        .to_str()
        .ok_or_else(|| "target path is not valid UTF-8".to_string())?;
    let result = sqlx::query("VACUUM INTO ?")
        .bind(dest_str)
        .execute(&mut connection)
        .await;
    let _ = connection.close().await;
    result.map_err(|e| format!("VACUUM INTO failed: {}", e))?;
    Ok(())
}

async fn verify_snapshot(path: &Path) -> Result<(), String> {
    let options = SqliteConnectOptions::new().filename(path).read_only(true);
    let mut connection = SqliteConnection::connect_with(&options)
        .await
        .map_err(|e| format!("open snapshot: {}", e))?;
    let check: String = sqlx::query_scalar("PRAGMA quick_check")
        .fetch_one(&mut connection)
        .await
        .map_err(|e| format!("quick_check failed: {}", e))?;
    let _ = connection.close().await;
    if check != "ok" {
        return Err(format!("quick_check reported: {}", check));
    }
    Ok(())
}

/// Write the one-shot marker atomically: write a temp file beside it, then
/// rename onto the final path (same-directory rename is atomic).
fn write_marker_atomic(target_dir: &Path, marker: &Path) -> Result<(), String> {
    fs::create_dir_all(target_dir)
        .map_err(|e| format!("cannot create dir for one-shot marker: {}", e))?;
    let temp = target_dir.join(format!("{}.tmp-{}", MIGRATION_MARKER, std::process::id()));
    fs::write(&temp, b"done").map_err(|e| format!("failed to write marker temp file: {}", e))?;
    match fs::rename(&temp, marker) {
        Ok(()) => Ok(()),
        Err(error) => {
            let _ = fs::remove_file(&temp);
            if marker.exists() {
                Ok(())
            } else {
                Err(format!("failed to atomically write marker: {}", error))
            }
        }
    }
}

#[cfg(test)]
mod legacy_migration_tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static COUNTER: AtomicU64 = AtomicU64::new(1);

    fn temp_base(name: &str) -> PathBuf {
        let id = COUNTER.fetch_add(1, Ordering::SeqCst);
        let dir = std::env::temp_dir().join(format!(
            "hyperly-legacy-{}-{}-{}",
            name,
            std::process::id(),
            id
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[tokio::test]
    async fn migrates_live_wal_database_consistently_and_marks_once() {
        let base = temp_base("wal");
        let legacy_dir = base.join(LEGACY_DIR);
        fs::create_dir_all(&legacy_dir).unwrap();
        let legacy_db = legacy_dir.join(LEGACY_DB);

        // Create a WAL-mode database and leave the connection OPEN so the
        // inserted row lives in pluely.db-wal, not the main file.
        let options = SqliteConnectOptions::new()
            .filename(&legacy_db)
            .create_if_missing(true)
            .journal_mode(sqlx::sqlite::SqliteJournalMode::Wal);
        let pool = sqlx::SqlitePool::connect_with(options).await.unwrap();
        sqlx::query("CREATE TABLE conversations (id TEXT PRIMARY KEY, title TEXT NOT NULL)")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO conversations (id, title) VALUES ('conv-1', 'From WAL')")
            .execute(&pool)
            .await
            .unwrap();

        // There is real uncheckpointed WAL state at migration time.
        assert!(legacy_dir.join("pluely.db-wal").exists());

        let outcome = migrate_legacy_at(&base).await.unwrap();
        assert_eq!(outcome, LegacyMigrationOutcome::Migrated);

        let marker = base.join(TARGET_DIR).join(MIGRATION_MARKER);
        assert!(marker.exists());
        assert_eq!(fs::read(&marker).unwrap(), b"done");

        let target_db = base.join(TARGET_DIR).join(TARGET_DB);
        let target_pool = sqlx::SqlitePool::connect(&format!("sqlite://{}", target_db.display()))
            .await
            .unwrap();
        let title: String =
            sqlx::query_scalar("SELECT title FROM conversations WHERE id = 'conv-1'")
                .fetch_one(&target_pool)
                .await
                .unwrap();
        assert_eq!(
            title, "From WAL",
            "snapshot must include uncheckpointed WAL data"
        );
        target_pool.close().await;
        pool.close().await;

        // One-shot gate: the second launch skips everything.
        let second = migrate_legacy_at(&base).await.unwrap();
        assert_eq!(second, LegacyMigrationOutcome::AlreadyDone);

        let _ = fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn existing_target_and_missing_legacy_both_mark_once() {
        let base = temp_base("no-legacy");
        let outcome = migrate_legacy_at(&base).await.unwrap();
        assert_eq!(outcome, LegacyMigrationOutcome::NoLegacy);
        assert!(base.join(TARGET_DIR).join(MIGRATION_MARKER).exists());
        let _ = fs::remove_dir_all(&base);

        let base = temp_base("existing");
        let target_dir = base.join(TARGET_DIR);
        fs::create_dir_all(&target_dir).unwrap();
        let existing = target_dir.join(TARGET_DB);
        fs::write(&existing, b"existing-hyperly-db").unwrap();
        // Even with a legacy db present, an existing target must never be overwritten.
        let legacy_dir = base.join(LEGACY_DIR);
        fs::create_dir_all(&legacy_dir).unwrap();
        fs::write(legacy_dir.join(LEGACY_DB), b"legacy").unwrap();

        let outcome = migrate_legacy_at(&base).await.unwrap();
        assert_eq!(outcome, LegacyMigrationOutcome::ExistingTarget);
        assert!(target_dir.join(MIGRATION_MARKER).exists());
        assert_eq!(fs::read(&existing).unwrap(), b"existing-hyperly-db");
        let _ = fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn failed_snapshot_leaves_no_marker_and_no_target() {
        let base = temp_base("corrupt");
        let legacy_dir = base.join(LEGACY_DIR);
        fs::create_dir_all(&legacy_dir).unwrap();
        // Not a SQLite database: the snapshot must fail and stay retryable.
        fs::write(legacy_dir.join(LEGACY_DB), b"definitely not sqlite").unwrap();

        let result = migrate_legacy_at(&base).await;
        assert!(
            result.is_err(),
            "corrupt legacy db must not migrate silently"
        );
        let target_dir = base.join(TARGET_DIR);
        assert!(!target_dir.join(MIGRATION_MARKER).exists());
        assert!(!target_dir.join(TARGET_DB).exists());

        let _ = fs::remove_dir_all(&base);
    }
}

/// Resolve the platform app-data base directory without an `AppHandle`
/// (this runs before the Tauri builder exists). Mirrors the bases Tauri's
/// `path().app_data_dir()` uses per platform.
fn app_data_base() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        std::env::var_os("APPDATA").map(PathBuf::from)
    }
    #[cfg(target_os = "macos")]
    {
        std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Library/Application Support"))
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/share")))
    }
}
