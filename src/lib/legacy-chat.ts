/**
 * Pure normalisation of the legacy localStorage `chat_history` payload into
 * the Rust `Conversation` DTO shape (camelCase).
 *
 * Kept import-free so `scripts/rust-db-parity-check.ts` can drive the real
 * function under Node's type stripping.
 *
 * Rules mirror the old TS migration:
 *  - a non-object/non-array payload produces nothing;
 *  - invalid conversations keep empty id/title (Rust counts them as failed);
 *  - invalid messages are skipped;
 *  - missing/invalid timestamps fall back to `nowMs` (like the old `|| Date.now()`).
 */

export type LegacyRole = "user" | "assistant" | "system";

export interface LegacyMessageRecord {
  id: string;
  role: LegacyRole;
  content: string;
  timestamp: number;
  attachedFiles?: unknown;
}

export interface LegacyConversationRecord {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: LegacyMessageRecord[];
}

const VALID_ROLES: readonly LegacyRole[] = ["user", "assistant", "system"];

const asTimestamp = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;

export const normalizeLegacyConversations = (
  parsed: unknown,
  nowMs: number
): LegacyConversationRecord[] => {
  if (!Array.isArray(parsed)) return [];

  return parsed.map((entry) => {
    const source =
      entry && typeof entry === "object"
        ? (entry as Record<string, unknown>)
        : {};
    const id = typeof source.id === "string" ? source.id : "";
    const title = typeof source.title === "string" ? source.title : "";
    const created = asTimestamp(source.createdAt);
    const updated = asTimestamp(source.updatedAt);

    const rawMessages = Array.isArray(source.messages) ? source.messages : [];
    const messages: LegacyMessageRecord[] = [];
    for (const raw of rawMessages) {
      if (!raw || typeof raw !== "object") continue;
      const message = raw as Record<string, unknown>;
      const role =
        typeof message.role === "string" &&
        VALID_ROLES.includes(message.role as LegacyRole)
          ? (message.role as LegacyRole)
          : null;
      if (
        typeof message.id !== "string" ||
        !message.id ||
        !role ||
        typeof message.content !== "string"
      ) {
        continue;
      }
      const record: LegacyMessageRecord = {
        id: message.id,
        role,
        content: message.content,
        timestamp: asTimestamp(message.timestamp) ?? nowMs,
      };
      if (message.attachedFiles !== undefined) {
        record.attachedFiles = message.attachedFiles;
      }
      messages.push(record);
    }

    return {
      id,
      title,
      createdAt: created && created > 0 ? created : nowMs,
      updatedAt: updated && updated > 0 ? updated : nowMs,
      messages,
    };
  });
};
