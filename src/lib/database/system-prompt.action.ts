import type {
  SystemPrompt,
  SystemPromptInput,
  UpdateSystemPromptInput,
} from "@/types";
import {
  systemPromptsCreate,
  systemPromptsDelete,
  systemPromptsGet,
  systemPromptsList,
  systemPromptsUpdate,
  type RustSystemPrompt,
} from "@/lib/rust/db";

/**
 * System-prompt CRUD is owned by the Rust SQLite repository (F03/F04).
 * These thin wrappers keep the existing call shapes and the frontend
 * `SystemPrompt` shape (snake_case created_at/updated_at) unchanged.
 */
const toSystemPrompt = (row: RustSystemPrompt): SystemPrompt => ({
  id: row.id,
  name: row.name,
  prompt: row.prompt,
  created_at: row.createdAt,
  updated_at: row.updatedAt,
});

export async function createSystemPrompt(
  input: SystemPromptInput
): Promise<SystemPrompt> {
  return toSystemPrompt(await systemPromptsCreate(input));
}

export async function getAllSystemPrompts(): Promise<SystemPrompt[]> {
  const rows = await systemPromptsList();
  return rows.map(toSystemPrompt);
}

export async function getSystemPromptById(
  id: number
): Promise<SystemPrompt | null> {
  const row = await systemPromptsGet(id);
  return row ? toSystemPrompt(row) : null;
}

export async function updateSystemPrompt(
  id: number,
  input: UpdateSystemPromptInput
): Promise<SystemPrompt> {
  return toSystemPrompt(await systemPromptsUpdate(id, input));
}

export async function deleteSystemPrompt(id: number): Promise<void> {
  await systemPromptsDelete(id);
}
