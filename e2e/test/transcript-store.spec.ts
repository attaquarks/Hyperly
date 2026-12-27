/**
 * F05 — Rust transcript-store E2E.
 *
 * Proves the real app persists transcript events and dead-letter audio through
 * the Rust commands the TS adapter now delegates to, and that the event is
 * still present after a reload. No UI navigation is required; cleanup leaves
 * the dashboard on /chats for the specs that follow.
 */
import {
  focusDashboardWindow,
  focusMainWindow,
  invoke,
  reloadApp,
  uniqueId,
} from "../helpers/app.ts";

interface RustTranscriptEvent {
  id: number;
  conversationId: string | null;
  source: string;
  kind: string;
  text: string;
  createdAt: number;
}

interface RustDeadLetter {
  id: number;
  source: string;
  audioBase64: string;
  byteLength: number;
  attempts: number;
  error: string | null;
  createdAt: number;
}

describe("Transcript store persistence (F05)", () => {
  const eventText = `E2E transcript ${uniqueId("event")}`;
  const deadLetterBase64 = "aGVsbG8tdHJhbnNjcmlwdA=="; // "hello-transcript" (16 bytes)

  after(async () => {
    // Leave the dashboard on /chats so later specs find the overlay by URL.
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

  it("writes a transcript event through Rust, reads it back, and survives reload", async () => {
    await focusMainWindow();

    const before = await invoke<number>("transcript_count_events");
    const created = await invoke<RustTranscriptEvent>("transcript_add_event", {
      input: {
        source: "system",
        kind: "final",
        text: eventText,
      },
    });
    expect(created.text).toBe(eventText);
    expect(created.conversationId).toBeNull();
    expect(created.id).toBeGreaterThan(0);

    const afterWrite = await invoke<number>("transcript_count_events");
    expect(afterWrite).toBe(before + 1);

    const orphansBefore = await invoke<RustTranscriptEvent[]>(
      "transcript_list_recent_orphans",
      { limit: 50 }
    );
    expect(
      orphansBefore.some(
        (event) => event.id === created.id && event.text === eventText
      )
    ).toBe(true);

    // The event must survive a fresh webview/document (and the Rust DB stays).
    await reloadApp();
    await focusMainWindow();

    const orphansAfter = await invoke<RustTranscriptEvent[]>(
      "transcript_list_recent_orphans",
      { limit: 50 }
    );
    expect(
      orphansAfter.some(
        (event) => event.id === created.id && event.text === eventText
      )
    ).toBe(true);
  });

  it("round-trips dead-letter audio through Rust with the exact base64 payload", async () => {
    await focusMainWindow();

    const created = await invoke<RustDeadLetter>(
      "transcript_add_dead_letter",
      {
        input: {
          source: "microphone",
          audioBase64: deadLetterBase64,
          attempts: 2,
          error: "e2e mock failure",
        },
      }
    );
    expect(created.byteLength).toBe(16);
    expect(created.audioBase64).toBe(deadLetterBase64);
    expect(created.attempts).toBe(2);

    const listed = await invoke<RustDeadLetter[]>(
      "transcript_list_dead_letters",
      { limit: 20 }
    );
    const found = listed.find((row) => row.id === created.id);
    expect(found).not.toBeUndefined();
    expect(found?.audioBase64).toBe(deadLetterBase64);
    expect(found?.error).toBe("e2e mock failure");
  });
});
