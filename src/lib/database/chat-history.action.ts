import type { ChatConversation } from "@/types";
import { safeLocalStorage } from "../storage/helper";
import {
  conversationsCreate,
  conversationsDelete,
  conversationsDeleteAll,
  conversationsGet,
  conversationsImportLegacy,
  conversationsList,
  conversationsSave,
  conversationsUpdate,
  type RustConversation,
} from "@/lib/rust/db";
import { normalizeLegacyConversations } from "../legacy-chat";

/**
 * Conversations + messages are owned by the Rust SQLite repository (F03/F04).
 * Every exported function keeps the previous call shape so hooks and pages
 * work unchanged.
 */
const LEGACY_CHAT_HISTORY_KEY = "chat_history";
const LEGACY_MIGRATION_MARKER_KEY = "chat_history_migrated_to_sqlite";

const toChatConversation = (row: RustConversation): ChatConversation =>
  row as unknown as ChatConversation;

export async function createConversation(
  conversation: ChatConversation
): Promise<ChatConversation> {
  return toChatConversation(
    await conversationsCreate(conversation as RustConversation)
  );
}

export async function getAllConversations(): Promise<ChatConversation[]> {
  const rows = await conversationsList();
  return rows.map(toChatConversation);
}

export async function getConversationById(
  id: string
): Promise<ChatConversation | null> {
  if (!id || typeof id !== "string") return null;
  const row = await conversationsGet(id);
  return row ? toChatConversation(row) : null;
}

export async function updateConversation(
  conversation: ChatConversation
): Promise<ChatConversation> {
  return toChatConversation(
    await conversationsUpdate(conversation as RustConversation)
  );
}

export async function saveConversation(
  conversation: ChatConversation
): Promise<ChatConversation> {
  return toChatConversation(
    await conversationsSave(conversation as RustConversation)
  );
}

export async function deleteConversation(id: string): Promise<boolean> {
  if (!id || typeof id !== "string") return false;
  return await conversationsDelete(id);
}

export async function deleteAllConversations(): Promise<void> {
  await conversationsDeleteAll();
}

/** Return the user message as the conversation title. */
export function generateConversationTitle(userMessage: string): string {
  return userMessage.trim();
}

/**
 * One-time legacy localStorage -> Rust SQLite import (F04).
 *
 * The payload is normalised in TS (`normalizeLegacyConversations`) and handed
 * to the idempotent Rust command `conversations_import_legacy`: existing ids
 * are skipped, never overwritten. The localStorage copy is deleted (and the
 * one-shot marker written) ONLY after the import reports zero failures; a
 * transient/IPC failure leaves the legacy data in place so the next boot
 * retries safely.
 */
export async function migrateLocalStorageToSQLite(): Promise<{
  success: boolean;
  migratedCount: number;
  error?: string;
}> {
  const migrationKey = LEGACY_MIGRATION_MARKER_KEY;

  try {
    if (safeLocalStorage.getItem(migrationKey) === "true") {
      return { success: true, migratedCount: 0 };
    }

    const existingData = safeLocalStorage.getItem(LEGACY_CHAT_HISTORY_KEY);
    if (!existingData) {
      safeLocalStorage.setItem(migrationKey, "true");
      return { success: true, migratedCount: 0 };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(existingData);
    } catch (parseError) {
      console.error("Failed to parse localStorage chat history:", parseError);
      return {
        success: false,
        migratedCount: 0,
        error: "Failed to parse localStorage data",
      };
    }

    const conversations = normalizeLegacyConversations(parsed, Date.now());
    const report = await conversationsImportLegacy(
      conversations as unknown as RustConversation[]
    );

    if (report.failed > 0) {
      return {
        success: false,
        migratedCount: report.imported,
        error: `${report.failed} conversations failed to migrate`,
      };
    }

    // Success: safe to mark done and remove the legacy localStorage copy.
    safeLocalStorage.setItem(migrationKey, "true");
    safeLocalStorage.removeItem(LEGACY_CHAT_HISTORY_KEY);
    return { success: true, migratedCount: report.imported };
  } catch (error) {
    console.error("Migration failed:", error);
    return {
      success: false,
      migratedCount: 0,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
