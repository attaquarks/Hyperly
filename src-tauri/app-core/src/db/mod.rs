//! SQLite repositories for Hyperly's local persistence.
//!
//! Tauri-free by construction: every function takes a `sqlx::SqlitePool`, so
//! the whole breadth of the repositories is unit-tested against temporary
//! databases (`cargo test -p hyperly-core`) without linking WebView2. The
//! Tauri command layer only borrows the pool from `tauri-plugin-sql`'s
//! `DbInstances` — no second connection is ever opened against `hyperly.db`.

pub mod conversations;
pub mod models;
pub mod providers;
pub mod settings;
pub mod system_prompts;
pub mod transcripts;

use crate::{AppError, ErrorCode};

pub use models::*;

/// Map a sqlx failure onto the structured storage error.
pub fn map_storage_error(context: &str, error: sqlx::Error) -> AppError {
    AppError::new(ErrorCode::Storage, format!("{context}: {error}"))
}

/// Malformed caller input / failed validation.
pub fn invalid_input(message: impl Into<String>) -> AppError {
    AppError::new(ErrorCode::InvalidInput, message)
}

/// A requested row does not exist.
pub fn not_found(message: impl Into<String>) -> AppError {
    AppError::new(ErrorCode::NotFound, message)
}

/// Apply the real migration SQL files (1–5) to a test database.
///
/// Tests drive the exact files the app registers in `src-tauri/src/db/main.rs`,
/// so the Rust repositories are verified against the same schema users get.
#[cfg(test)]
pub(crate) mod test_support {
    use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
    use sqlx::SqlitePool;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    static COUNTER: AtomicU64 = AtomicU64::new(1);

    pub(crate) const MIGRATION_FILES: [&str; 5] = [
        "system-prompts.sql",
        "chat-history.sql",
        "transcript-events.sql",
        "conversation-timestamp.sql",
        "app-settings-providers.sql",
    ];

    pub(crate) async fn test_pool() -> (SqlitePool, PathBuf) {
        let id = COUNTER.fetch_add(1, Ordering::SeqCst);
        let path = std::env::temp_dir().join(format!(
            "hyperly-core-db-{}-{}.sqlite",
            std::process::id(),
            id
        ));
        // Remove stale files from an aborted earlier run (plus sidecars).
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{}", path.display(), suffix));
        }

        let options = SqliteConnectOptions::new()
            .filename(&path)
            .create_if_missing(true)
            .foreign_keys(true);
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await
            .expect("open test sqlite database");

        for file in MIGRATION_FILES {
            let full = format!(
                "{}/../src/db/migrations/{}",
                env!("CARGO_MANIFEST_DIR"),
                file
            );
            let sql = std::fs::read_to_string(&full)
                .unwrap_or_else(|e| panic!("read migration {}: {}", full, e));
            sqlx::raw_sql(&sql)
                .execute(&pool)
                .await
                .unwrap_or_else(|e| panic!("apply migration {}: {}", file, e));
        }

        (pool, path)
    }

    pub(crate) async fn cleanup(pool: SqlitePool, path: PathBuf) {
        pool.close().await;
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{}", path.display(), suffix));
        }
    }
}
