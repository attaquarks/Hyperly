/**
 * H01 (first slice) — Rust transcript persistence real-app E2E.
 *
 * Drives the REAL Tauri commands from `src-tauri/src/db/commands.rs`:
 * transcript event append/order/count, orphan listing, dead-letter audio
 * persistence, and the 90-day orphan retention command. No external network
 * and no SQL plugin call from JS.
 *
 * Every row is tagged with a unique conversation/id so existing user data is
 * never touched. Transcript rows are append-only by design (retention is the
 * only deletion path), so cleanup removes the test conversation and leaves the
 * dashboard on /chats for the specs that follow.
 */
import {
  focusDashboardWindow,
  focusMainWindow,
  reloadApp,
  uniqueId,
} from "../helpers/app.ts";
import {
  conversationsCreate,
  conversationsDelete,
  transcriptAddDeadLetter,
  transcriptAddEvent,
  transcriptCountEvents,
  transcriptListDeadLetters,
  transcriptListEvents,
  transcriptListRecentOrphans,
  transcriptPruneOrphans,
} from "../helpers/rust.ts";

const E2E_AUDIO_BASE64 = Buffer.from("e2e-dead-letter-wav-bytes").toString(
  "base64"
);

describe("Rust transcript persistence (H01)", () => {
  const conversationId = uniqueId("e2e-rust-transcript");
  const partialText = `partial ${uniqueId("e2e-partial")}`;
  const finalText = `final ${uniqueId("e2e-final")}`;
  const orphanText = `orphan ${uniqueId("e2e-orphan")}`;
  let deadLetterId: number | null = null;

  after(async () => {
    // Delete the test conversation row (messages cascade). Transcript rows have
    // no delete command by design; they stay bounded and unique-tagged. If the
    // conversation FK is enforced, its events become orphans and follow the
    // normal 90-day retention rule.
    try {
      await conversationsDelete(conversationId);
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

  it("persists transcript events and dead-letter audio through Rust commands", async () => {
    await focusMainWindow();

    const conversation = await conversationsCreate({
      id: conversationId,
      title: `E2E transcript ${conversationId}`,
      createdAt: 1000,
      updatedAt: 1000,
      messages: [],
    });
    expect(conversation.id).toBe(conversationId);

    const countBefore = await transcriptCountEvents();

    const first = await transcriptAddEvent({
      source: "system",
      kind: "partial",
      text: partialText,
      conversationId,
      startMs: 0,
      endMs: 400,
      speakerLabel: null,
    });
    expect(first.id).toBeGreaterThan(0);
    expect(first.conversationId).toBe(conversationId);
    expect(first.source).toBe("system");
    expect(first.kind).toBe("partial");
    expect(first.text).toBe(partialText);
    expect(first.speakerLabel).toBeNull();

    const second = await transcriptAddEvent({
      source: "microphone",
      kind: "final",
      text: finalText,
      conversationId,
      startMs: 400,
      endMs: 900,
      speakerLabel: "User",
    });
    expect(second.id).toBeGreaterThan(first.id);
    expect(second.conversationId).toBe(conversationId);

    const orphan = await transcriptAddEvent({
      source: "system",
      kind: "final",
      text: orphanText,
      conversationId: null,
      startMs: 900,
      endMs: 1200,
    });
    expect(orphan.conversationId).toBeNull();

    expect(await transcriptCountEvents()).toBe(countBefore + 3);

    const bound = await transcriptListEvents(conversationId, 100);
    expect(bound.map((event) => event.text)).toEqual([partialText, finalText]);
    expect(bound.map((event) => event.id)).toEqual([first.id, second.id]);

    const limited = await transcriptListEvents(conversationId, 1);
    expect(limited).toHaveLength(1);
    expect(limited[0].id).toBe(first.id);

    const recentOrphans = await transcriptListRecentOrphans(100);
    expect(recentOrphans.some((event) => event.id === orphan.id)).toBe(true);
    expect(
      recentOrphans.every((event) => event.conversationId === null)
    ).toBe(true);

    const deadLetter = await transcriptAddDeadLetter({
      source: "microphone",
      audioBase64: E2E_AUDIO_BASE64,
      attempts: 2,
      error: "e2e mock transcription failure",
      conversationId,
    });
    deadLetterId = deadLetter.id;
    expect(deadLetter.id).toBeGreaterThan(0);
    expect(deadLetter.conversationId).toBe(conversationId);
    expect(deadLetter.source).toBe("microphone");
    expect(deadLetter.audioBase64).toBe(E2E_AUDIO_BASE64);
    expect(deadLetter.byteLength).toBe(
      Buffer.from(E2E_AUDIO_BASE64, "base64").length
    );
    expect(deadLetter.attempts).toBe(2);
    expect(deadLetter.error).toBe("e2e mock transcription failure");

    const deadLetters = await transcriptListDeadLetters(50);
    const listedDeadLetter = deadLetters.find(
      (item) => item.id === deadLetter.id
    );
    expect(listedDeadLetter).toBeDefined();
    expect(listedDeadLetter?.audioBase64).toBe(E2E_AUDIO_BASE64);
    expect(listedDeadLetter?.byteLength).toBe(deadLetter.byteLength);

    // Fresh rows are inside the 90-day window; prune reports the shape and
    // must not drop conversation-bound or recent orphan events.
    const pruned = await transcriptPruneOrphans();
    expect(typeof pruned.events).toBe("number");
    expect(typeof pruned.deadLetters).toBe("number");
    expect(pruned.events).toBeGreaterThanOrEqual(0);
    expect(pruned.deadLetters).toBeGreaterThanOrEqual(0);
    expect(
      (await transcriptListEvents(conversationId, 100)).map((e) => e.id)
    ).toEqual([first.id, second.id]);

    // Reload the real app: Rust rows survive, not localStorage.
    await reloadApp();
    await focusMainWindow();

    expect(await transcriptCountEvents()).toBeGreaterThanOrEqual(
      countBefore + 3
    );
    const afterReload = await transcriptListEvents(conversationId, 100);
    expect(afterReload.map((event) => event.text)).toEqual([
      partialText,
      finalText,
    ]);
    const deadLettersAfterReload = await transcriptListDeadLetters(50);
    expect(
      deadLettersAfterReload.some(
        (item) =>
          item.id === deadLetterId && item.audioBase64 === E2E_AUDIO_BASE64
      )
    ).toBe(true);
  });
});
