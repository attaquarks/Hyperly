//! System-prompt CRUD (migration 1's `system_prompts` table).
//!
//! Mirrors `src/lib/database/system-prompt.action.ts`: list ordered by
//! `created_at DESC`, trims + validates non-empty name/prompt on create and
//! update, and keeps the existing trigger that bumps `updated_at`.

use super::{
    invalid_input, map_storage_error, not_found, SystemPrompt, SystemPromptInput,
    UpdateSystemPromptInput,
};
use crate::AppError;
use sqlx::sqlite::SqliteRow;
use sqlx::{Row, SqlitePool};

const SELECT_COLUMNS: &str = "id, name, prompt, created_at, updated_at";

fn map_row(row: &SqliteRow) -> Result<SystemPrompt, AppError> {
    Ok(SystemPrompt {
        id: row
            .try_get("id")
            .map_err(|e| map_storage_error("system prompt id", e))?,
        name: row
            .try_get("name")
            .map_err(|e| map_storage_error("system prompt name", e))?,
        prompt: row
            .try_get("prompt")
            .map_err(|e| map_storage_error("system prompt text", e))?,
        created_at: row
            .try_get("created_at")
            .map_err(|e| map_storage_error("system prompt created_at", e))?,
        updated_at: row
            .try_get("updated_at")
            .map_err(|e| map_storage_error("system prompt updated_at", e))?,
    })
}

fn validate_name(name: &str) -> Result<String, AppError> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(invalid_input("System prompt name cannot be empty"));
    }
    Ok(trimmed.to_string())
}

fn validate_prompt(prompt: &str) -> Result<String, AppError> {
    let trimmed = prompt.trim();
    if trimmed.is_empty() {
        return Err(invalid_input("System prompt text cannot be empty"));
    }
    Ok(trimmed.to_string())
}

pub async fn list_system_prompts(pool: &SqlitePool) -> Result<Vec<SystemPrompt>, AppError> {
    let rows = sqlx::query(&format!(
        "SELECT {} FROM system_prompts ORDER BY created_at DESC",
        SELECT_COLUMNS
    ))
    .fetch_all(pool)
    .await
    .map_err(|e| map_storage_error("list system prompts", e))?;
    rows.iter().map(map_row).collect()
}

pub async fn get_system_prompt(
    pool: &SqlitePool,
    id: i64,
) -> Result<Option<SystemPrompt>, AppError> {
    let row = sqlx::query(&format!(
        "SELECT {} FROM system_prompts WHERE id = ?",
        SELECT_COLUMNS
    ))
    .bind(id)
    .fetch_optional(pool)
    .await
    .map_err(|e| map_storage_error("get system prompt", e))?;
    row.as_ref().map(map_row).transpose()
}

pub async fn create_system_prompt(
    pool: &SqlitePool,
    input: SystemPromptInput,
) -> Result<SystemPrompt, AppError> {
    let name = validate_name(&input.name)?;
    let prompt = validate_prompt(&input.prompt)?;

    let result = sqlx::query("INSERT INTO system_prompts (name, prompt) VALUES (?, ?)")
        .bind(&name)
        .bind(&prompt)
        .execute(pool)
        .await
        .map_err(|e| map_storage_error("create system prompt", e))?;

    get_system_prompt(pool, result.last_insert_rowid())
        .await?
        .ok_or_else(|| not_found("Failed to retrieve created system prompt"))
}

pub async fn update_system_prompt(
    pool: &SqlitePool,
    id: i64,
    input: UpdateSystemPromptInput,
) -> Result<SystemPrompt, AppError> {
    let name = input.name.as_deref().map(validate_name).transpose()?;
    let prompt = input.prompt.as_deref().map(validate_prompt).transpose()?;

    if name.is_none() && prompt.is_none() {
        return Err(invalid_input("No fields to update"));
    }

    match (name, prompt) {
        (Some(name), Some(prompt)) => {
            sqlx::query("UPDATE system_prompts SET name = ?, prompt = ? WHERE id = ?")
                .bind(name)
                .bind(prompt)
                .bind(id)
                .execute(pool)
                .await
                .map_err(|e| map_storage_error("update system prompt", e))?;
        }
        (Some(name), None) => {
            sqlx::query("UPDATE system_prompts SET name = ? WHERE id = ?")
                .bind(name)
                .bind(id)
                .execute(pool)
                .await
                .map_err(|e| map_storage_error("update system prompt", e))?;
        }
        (None, Some(prompt)) => {
            sqlx::query("UPDATE system_prompts SET prompt = ? WHERE id = ?")
                .bind(prompt)
                .bind(id)
                .execute(pool)
                .await
                .map_err(|e| map_storage_error("update system prompt", e))?;
        }
        (None, None) => unreachable!("validated above"),
    }

    get_system_prompt(pool, id)
        .await?
        .ok_or_else(|| not_found("System prompt not found after update"))
}

pub async fn delete_system_prompt(pool: &SqlitePool, id: i64) -> Result<(), AppError> {
    let result = sqlx::query("DELETE FROM system_prompts WHERE id = ?")
        .bind(id)
        .execute(pool)
        .await
        .map_err(|e| map_storage_error("delete system prompt", e))?;
    if result.rows_affected() == 0 {
        return Err(not_found("System prompt not found"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::test_support::{cleanup, test_pool};

    #[tokio::test]
    async fn crud_round_trip_and_validation() {
        let (pool, path) = test_pool().await;

        let created = create_system_prompt(
            &pool,
            SystemPromptInput {
                name: "  Interview  ".into(),
                prompt: "  Answer concisely.  ".into(),
            },
        )
        .await
        .unwrap();
        assert_eq!(created.name, "Interview");
        assert_eq!(created.prompt, "Answer concisely.");
        assert!(created.id > 0);
        assert!(!created.created_at.is_empty());
        assert!(!created.updated_at.is_empty());

        let listed = list_system_prompts(&pool).await.unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, created.id);

        assert_eq!(
            get_system_prompt(&pool, created.id).await.unwrap().unwrap(),
            created
        );
        assert!(get_system_prompt(&pool, 9999).await.unwrap().is_none());

        let updated = update_system_prompt(
            &pool,
            created.id,
            UpdateSystemPromptInput {
                name: None,
                prompt: Some("New prompt".into()),
            },
        )
        .await
        .unwrap();
        assert_eq!(updated.name, "Interview");
        assert_eq!(updated.prompt, "New prompt");

        assert!(
            update_system_prompt(&pool, created.id, UpdateSystemPromptInput::default())
                .await
                .is_err()
        );
        assert!(update_system_prompt(
            &pool,
            created.id,
            UpdateSystemPromptInput {
                name: Some("   ".into()),
                prompt: None,
            }
        )
        .await
        .is_err());

        assert!(create_system_prompt(
            &pool,
            SystemPromptInput {
                name: " ".into(),
                prompt: "x".into(),
            }
        )
        .await
        .is_err());
        assert!(create_system_prompt(
            &pool,
            SystemPromptInput {
                name: "x".into(),
                prompt: " ".into(),
            }
        )
        .await
        .is_err());

        delete_system_prompt(&pool, created.id).await.unwrap();
        assert!(list_system_prompts(&pool).await.unwrap().is_empty());
        assert!(delete_system_prompt(&pool, created.id).await.is_err());

        cleanup(pool, path).await;
    }
}
