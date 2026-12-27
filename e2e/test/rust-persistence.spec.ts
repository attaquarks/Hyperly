/**
 * F04 — Rust persistence E2E.
 *
 * Drives the REAL Tauri commands from `src-tauri/src/db/commands.rs`:
 * system-prompt CRUD, conversation/message persistence across a reload, and
 * the idempotent legacy `chat_history` localStorage -> Rust import.
 *
 * No UI navigation is needed for the command checks; the legacy import test
 * reloads the main overlay so the normal boot migration (`useApp`) runs.
 */
import {
  focusDashboardWindow,
  focusMainWindow,
  invoke,
  lsGet,
  lsRemove,
  lsSet,
  reloadApp,
  uniqueId,
} from "../helpers/app.ts";

interface RustSystemPrompt {
  id: number;
  name: string;
  prompt: string;
  createdAt: string;
  updatedAt: string;
}

interface RustConversation {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: Array<{
    id: string;
    role: string;
    content: string;
    timestamp: number;
  }>;
}

describe("Rust persistence (F04)", () => {
  const promptName = `E2E Rust Prompt ${uniqueId("prompt")}`;
  const conversationId = uniqueId("e2e-rust-conv");
  const legacyConversationId = uniqueId("e2e-legacy-conv");
  let promptId: number | null = null;

  after(async () => {
    try {
      if (promptId !== null) {
        await invoke("system_prompts_delete", { id: promptId });
      }
    } catch {
      // Best-effort cleanup.
    }
    try {
      await invoke("conversations_delete", { id: conversationId });
    } catch {
      // Best-effort cleanup.
    }
    try {
      await invoke("conversations_delete", { id: legacyConversationId });
    } catch {
      // Best-effort cleanup.
    }
    // Leave the dashboard on /chats so later specs can identify the overlay.
    try {
      await focusDashboardWindow();
      const chatsNav = await $(
        '//button[contains(normalize-space(.), "Chats")]'
      );
      if (await chatsNav.isExisting()) {
        await chatsNav.click();
        await browser.pause(400);
      }
    } catch {
      // Best-effort cleanup.
    }
  });

  it("creates, lists, updates, reads and deletes a system prompt through Rust", async () => {
    await focusMainWindow();

    const created = await invoke<RustSystemPrompt>("system_prompts_create", {
      input: { name: promptName, prompt: "first prompt" },
    });
    promptId = created.id;
    expect(created.name).toBe(promptName);
    expect(created.prompt).toBe("first prompt");

    const listed = await invoke<RustSystemPrompt[]>("system_prompts_list");
    expect(listed.some((prompt) => prompt.id === created.id)).toBe(true);

    const updated = await invoke<RustSystemPrompt>("system_prompts_update", {
      id: created.id,
      input: { prompt: "second prompt" },
    });
    expect(updated.prompt).toBe("second prompt");
    expect(updated.name).toBe(promptName);

    const fetched = await invoke<RustSystemPrompt | null>("system_prompts_get", {
      id: created.id,
    });
    expect(fetched?.prompt).toBe("second prompt");

    await invoke("system_prompts_delete", { id: created.id });
    expect(
      await invoke<RustSystemPrompt | null>("system_prompts_get", {
        id: created.id,
      })
    ).toBeNull();
    promptId = null;
  });

  it("persists a conversation and its messages across reload through Rust", async () => {
    await focusMainWindow();

    const saved = await invoke<RustConversation>("conversations_save", {
      conversation: {
        id: conversationId,
        title: "E2E Rust conversation",
        createdAt: 1000,
        updatedAt: 1000,
        messages: [
          {
            id: uniqueId("msg-user"),
            role: "user",
            content: "hello from rust persistence",
            timestamp: 1100,
          },
          {
            id: uniqueId("msg-assistant"),
            role: "assistant",
            content: "hi back",
            timestamp: 1200,
          },
        ],
      },
    });
    expect(saved.id).toBe(conversationId);

    await reloadApp();
    await focusMainWindow();

    const stored = await invoke<RustConversation | null>("conversations_get", {
      id: conversationId,
    });
    expect(stored).not.toBeNull();
    expect(stored?.title).toBe("E2E Rust conversation");
    expect(stored?.messages.length).toBe(2);
    expect(stored?.messages[0].content).toBe("hello from rust persistence");
    expect(stored?.messages[1].content).toBe("hi back");
    // Migration-4 monotonic trigger: updated_at is the newest message timestamp.
    expect(stored?.updatedAt).toBe(1200);

    const all = await invoke<RustConversation[]>("conversations_list");
    expect(all.some((conversation) => conversation.id === conversationId)).toBe(
      true
    );

    await invoke("conversations_delete", { id: conversationId });
    expect(
      await invoke<RustConversation | null>("conversations_get", {
        id: conversationId,
      })
    ).toBeNull();
  });

  it("imports legacy localStorage chat_history idempotently and clears it only on success", async () => {
    await focusMainWindow();

    const legacyPayload = [
      {
        id: legacyConversationId,
        title: "Legacy E2E conversation",
        createdAt: 500,
        updatedAt: 500,
        messages: [
          {
            id: uniqueId("legacy-msg"),
            role: "user",
            content: "from localStorage",
            timestamp: 600,
          },
        ],
      },
    ];
    await lsRemove("chat_history_migrated_to_sqlite");
    await lsSet("chat_history", JSON.stringify(legacyPayload));

    // Reload the main overlay: useApp's boot migration calls the Rust import.
    await reloadApp();
    await focusMainWindow();

    await browser.waitUntil(
      async () => {
        const stored = await invoke<RustConversation | null>(
          "conversations_get",
          { id: legacyConversationId }
        );
        const marker = await lsGet("chat_history_migrated_to_sqlite");
        const legacy = await lsGet("chat_history");
        return stored !== null && marker === "true" && legacy === null;
      },
      {
        timeout: 15_000,
        timeoutMsg:
          "legacy chat_history was not imported through Rust / not cleared after success",
      }
    );

    const imported = await invoke<RustConversation | null>(
      "conversations_get",
      { id: legacyConversationId }
    );
    expect(imported?.messages.length).toBe(1);
    expect(imported?.messages[0].content).toBe("from localStorage");

    // Idempotency: resending the same payload skips the existing id.
    const report = await invoke<{
      imported: number;
      skipped: number;
      failed: number;
    }>("conversations_import_legacy", { conversations: legacyPayload });
    expect(report.imported).toBe(0);
    expect(report.skipped).toBe(1);
    expect(report.failed).toBe(0);

    await invoke("conversations_delete", { id: legacyConversationId });
  });
});
