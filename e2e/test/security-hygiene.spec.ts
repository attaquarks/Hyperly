/**
 * H01 / SEC01+SEC02 security hygiene real-app E2E.
 *
 * Drives Rust `open_external_url` (disallowed schemes rejected before any OS
 * opener; a valid URL is never invoked so no browser launches on CI), the
 * Audio Settings dead-letter clear control, and SEC02 retention invariants:
 * conversation-owned dead-letter audio is removed with its conversation
 * (`conversations_delete` / `conversations_delete_all`) while orphan rows stay;
 * orphan dead-letter rows are capped to the newest 20 (MAX_DEAD_LETTERS) and
 * conversation-owned rows are exempt. `transcript_prune_orphans` reports
 * `{events, deadLetters}` counts for expired orphans only.
 *
 * Residual (R8): the 90-day startup-retention pass is covered by Rust unit
 * tests and guards only. No existing command accepts a `created_at`/now
 * override and production test-only commands are not allowed, so old-timestamp
 * rows cannot be seeded and asserted across a real app boot here.
 *
 * CSP connect-src lockdown (SEC01 final part 2 / m/45): the WebView production
 * CSP allows `connect-src 'self' ipc: http://ipc.localhost` only. From the live
 * page context a direct fetch to a remote origin (and, on the embedded
 * production CSP, to a loopback non-IPC origin) must be blocked by CSP (quick
 * rejection + a `securitypolicyviolation` event for connect-src), while a Tauri
 * command invoke (`get_app_version`) still succeeds through the IPC channel.
 * CSP enforcement is observable only on the embedded production build: the
 * dev-server WebView (`devCsp`, which allows `http://localhost:*` for Vite HMR
 * and matches `127.0.0.1` to `localhost`) emits no securitypolicyviolation
 * event for blocked fetches. The whole fetch/violation probe loop is therefore
 * gated on production mode; the dev-server job asserts only the IPC invoke.
 *
 * Every seeded row uses unique ids; created conversations and dead-letter
 * audio are cleaned up. The after hook leaves the dashboard on /chats.
 */
import {
  focusDashboardWindow,
  focusMainWindow,
  uniqueId,
} from "../helpers/app.ts";
import {
  conversationsCreate,
  conversationsDelete,
  conversationsDeleteAll,
  conversationsGet,
  conversationsList,
  openExternalUrl,
  settingsClearDeadLetterAudio,
  transcriptAddDeadLetter,
  transcriptListDeadLetters,
  transcriptPruneOrphans,
} from "../helpers/rust.ts";

const E2E_AUDIO_BASE64 = Buffer.from("sec02-dead-letter-e2e-seed").toString(
  "base64"
);

describe("Security hygiene through Rust commands (SEC01/SEC02/H01)", () => {
  const conversationIds: string[] = [];

  const createTestConversation = async (prefix: string): Promise<string> => {
    const id = uniqueId(prefix);
    const conversation = await conversationsCreate({
      id,
      title: `E2E retention ${id}`,
      createdAt: 1000,
      updatedAt: 1000,
      messages: [],
    });
    expect(conversation.id).toBe(id);
    conversationIds.push(id);
    return id;
  };

  after(async () => {
    for (const id of conversationIds) {
      try {
        await conversationsDelete(id);
      } catch {
        // Best-effort cleanup.
      }
    }
    try {
      await settingsClearDeadLetterAudio();
    } catch {
      // Best-effort cleanup.
    }
    await focusDashboardWindow();
    const chatsNav = await $(
      '//button[contains(normalize-space(.), "Chats")]'
    );
    await chatsNav.waitForExist({ timeout: 30_000 });
    await chatsNav.click();
    await browser.waitUntil(
      async () => String(await browser.getUrl()).includes("/chats"),
      {
        timeout: 15_000,
        timeoutMsg: "dashboard did not return to /chats after security-hygiene",
      }
    );
  });

  it("rejects javascript:, file: and data: URLs without opening anything", async () => {
    await focusMainWindow();

    const disallowed = [
      "javascript:alert(1)",
      "file:///C:/Windows/win.ini",
      "data:text/html,<script>alert(1)</script>",
      "",
    ];
    for (const url of disallowed) {
      let rejected = false;
      let error: unknown = null;
      try {
        await openExternalUrl(url);
      } catch (caught) {
        rejected = true;
        error = caught;
      }
      expect(rejected).toBe(true);
      expect(error).not.toBeNull();
    }
  });

  it("blocks remote and loopback non-IPC fetches via CSP while IPC invoke still works", async () => {
    await focusDashboardWindow();

    type CspProbeResult = {
      settled: boolean;
      status: number | null;
      elapsedMs: number;
      violation: string | null;
    };

    const probeCspFetch = async (url: string): Promise<CspProbeResult> =>
      (await browser.execute(
        (target: string) =>
          new Promise<CspProbeResult>((resolve) => {
            let violation: string | null = null;
            const onViolation = (event: SecurityPolicyViolationEvent) => {
              violation = `${event.violatedDirective}|${event.blockedURI}`;
            };
            document.addEventListener("securitypolicyviolation", onViolation);
            const started = Date.now();
            const finish = (status: number | null) => {
              const elapsedMs = Date.now() - started;
              // Give the async securitypolicyviolation event a tick to land.
              setTimeout(() => {
                document.removeEventListener(
                  "securitypolicyviolation",
                  onViolation
                );
                resolve({ settled: status !== null, status, elapsedMs, violation });
              }, 100);
            };
            void fetch(target, { method: "GET", cache: "no-store" })
              .then((response) => finish(response.status))
              .catch(() => finish(null));
          }),
        url
      )) as unknown as CspProbeResult;

    // CSP enforcement is asserted on the embedded production build only. The
    // dev-server WebView (devCsp, which also allows http://localhost:* for the
    // Vite HMR socket and matches 127.0.0.1 to localhost) does not emit a
    // securitypolicyviolation event for blocked fetches, so enforcing assertions
    // there would be untestable in this harness. The IPC assertion below runs
    // in both modes.
    const pageOrigin = (await browser.execute(
      () => window.location.origin
    )) as string;
    const servedFromDevServer = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(
      pageOrigin
    );
    if (!servedFromDevServer) {
      const targets = [
        "https://example.com/",
        "http://example.org/",
        "http://127.0.0.1:9/",
      ];
      for (const target of targets) {
        const probe = await probeCspFetch(target);
        expect(probe.settled).toBe(false);
        expect(probe.status).toBeNull();
        expect(probe.elapsedMs).toBeLessThan(15_000);
        expect(probe.violation).not.toBeNull();
        expect(probe.violation).toContain("connect-src");
        expect(probe.violation).toContain(target.replace(/\/$/, ""));
      }
    }

    // IPC is not governed by connect-src: a Tauri command still answers.
    const version = (await browser.execute(
      () =>
        (
          window as unknown as {
            __TAURI_INTERNALS__: {
              invoke: (
                command: string,
                args?: Record<string, unknown>
              ) => Promise<unknown>;
            };
          }
        ).__TAURI_INTERNALS__.invoke("get_app_version")
    )) as string;
    expect(typeof version).toBe("string");
    expect(version.length).toBeGreaterThan(0);
  });

  it("clears stored dead-letter audio from Audio Settings UI with count feedback", async () => {
    await focusDashboardWindow();

    // Seed a real dead-letter row so the clear test proves DB state changes,
    // not just that the button renders.
    const seeded = await transcriptAddDeadLetter({
      source: "microphone",
      audioBase64: Buffer.from("sec02-dead-letter-e2e-seed").toString(
        "base64"
      ),
      attempts: 2,
      error: "sec02 seeded dead letter",
    });
    expect(seeded.id).toBeGreaterThan(0);
    const beforeClear = await transcriptListDeadLetters(1000);
    expect(beforeClear.length).toBeGreaterThan(0);
    expect(beforeClear.some((row) => row.id === seeded.id)).toBe(true);

    const audioNav = await $(
      '//button[contains(normalize-space(.), "Audio")]'
    );
    await audioNav.waitForExist({ timeout: 30_000 });
    await audioNav.click();

    const clearButton = await $("#clear-dead-letter-audio");
    await clearButton.waitForExist({ timeout: 20_000 });
    await clearButton.click();

    const status = await $("#dead-letter-audio-status");
    await status.waitForExist({ timeout: 15_000 });
    expect(await status.getText()).toMatch(
      /Cleared \d+ stored audio items?\./
    );

    const afterClear = await transcriptListDeadLetters(1000);
    expect(afterClear.length).toBe(0);
  });

  it("deletes conversation-owned dead-letter audio with its conversation and on delete-all, preserving orphans", async () => {
    await focusMainWindow();

    const ownedDeleteId = await createTestConversation("e2e-retention-owned");
    const ownedKeepId = await createTestConversation("e2e-retention-kept");
    const ownedDelete = await transcriptAddDeadLetter({
      source: "microphone",
      audioBase64: E2E_AUDIO_BASE64,
      attempts: 2,
      error: "sec02 owned delete fixture",
      conversationId: ownedDeleteId,
    });
    const ownedKeep = await transcriptAddDeadLetter({
      source: "system",
      audioBase64: E2E_AUDIO_BASE64,
      attempts: 1,
      error: "sec02 owned keep fixture",
      conversationId: ownedKeepId,
    });
    const orphan = await transcriptAddDeadLetter({
      source: "microphone",
      audioBase64: E2E_AUDIO_BASE64,
      attempts: 3,
      error: "sec02 orphan fixture",
      conversationId: null,
    });
    expect(ownedDelete.conversationId).toBe(ownedDeleteId);
    expect(ownedKeep.conversationId).toBe(ownedKeepId);
    expect(orphan.conversationId).toBeNull();

    const beforeDelete = await transcriptListDeadLetters(1000);
    expect(beforeDelete.some((row) => row.id === ownedDelete.id)).toBe(true);
    expect(beforeDelete.some((row) => row.id === ownedKeep.id)).toBe(true);
    expect(beforeDelete.some((row) => row.id === orphan.id)).toBe(true);

    expect(await conversationsDelete(ownedDeleteId)).toBe(true);
    expect(await conversationsDelete(ownedDeleteId)).toBe(false);
    expect(await conversationsGet(ownedDeleteId)).toBeNull();

    const afterDelete = await transcriptListDeadLetters(1000);
    expect(afterDelete.some((row) => row.id === ownedDelete.id)).toBe(false);
    expect(
      afterDelete.find((row) => row.id === ownedKeep.id)?.conversationId
    ).toBe(ownedKeepId);
    expect(afterDelete.find((row) => row.id === orphan.id)?.conversationId).toBeNull();

    await conversationsDeleteAll();
    conversationIds.length = 0;
    expect((await conversationsList()).some((row) => row.id === ownedKeepId)).toBe(false);
    expect(await conversationsGet(ownedKeepId)).toBeNull();

    const afterDeleteAll = await transcriptListDeadLetters(1000);
    expect(afterDeleteAll.some((row) => row.id === ownedKeep.id)).toBe(false);
    expect(afterDeleteAll.some((row) => row.conversationId === ownedKeepId)).toBe(false);
    expect(afterDeleteAll.some((row) => row.id === orphan.id)).toBe(true);
    expect(afterDeleteAll.find((row) => row.id === orphan.id)?.conversationId).toBeNull();

    // Cleanup the surviving orphan row through the existing clear command.
    const cleared = await settingsClearDeadLetterAudio();
    expect(cleared).toBeGreaterThanOrEqual(1);
    expect(
      (await transcriptListDeadLetters(1000)).some((row) => row.id === orphan.id)
    ).toBe(false);
  });

  it("caps orphan dead-letter audio to the newest 20 while preserving conversation-owned audio", async () => {
    await focusMainWindow();

    const ownedId = await createTestConversation("e2e-retention-cap");
    const owned = await transcriptAddDeadLetter({
      source: "microphone",
      audioBase64: E2E_AUDIO_BASE64,
      attempts: 1,
      error: "sec02 cap owned fixture",
      conversationId: ownedId,
    });

    // The insert path applies the MAX_DEAD_LETTERS=20 cap to orphan rows only;
    // seed >20 so the oldest orphans are pruned and the owned row survives.
    const orphans = [];
    for (let i = 0; i < 25; i += 1) {
      orphans.push(
        await transcriptAddDeadLetter({
          source: i % 2 === 0 ? "system" : "microphone",
          audioBase64: Buffer.from(
            `sec02 overflow fixture ${i} ${uniqueId("audio")}`
          ).toString("base64"),
          attempts: 1,
          error: `sec02 overflow fixture ${i}`,
          conversationId: null,
        })
      );
    }

    // Fresh rows are within the 90-day window: prune reports its counts and
    // must not drop fresh orphans or conversation-owned rows.
    const pruned = await transcriptPruneOrphans();
    expect(typeof pruned.events).toBe("number");
    expect(pruned.events).toBeGreaterThanOrEqual(0);
    expect(typeof pruned.deadLetters).toBe("number");
    expect(pruned.deadLetters).toBeGreaterThanOrEqual(0);

    const rows = await transcriptListDeadLetters(1000);
    const orphanRows = rows.filter((row) => row.conversationId === null);
    expect(orphanRows).toHaveLength(20);
    const droppedIds = orphans.slice(0, 5).map((row) => row.id);
    const newestIds = orphans.slice(-20).map((row) => row.id);
    expect(orphanRows.map((row) => row.id)).toEqual([...newestIds].reverse());
    expect(orphanRows.some((row) => droppedIds.includes(row.id))).toBe(false);
    expect(rows.find((row) => row.id === owned.id)?.conversationId).toBe(ownedId);
    expect(orphanRows.some((row) => row.id === owned.id)).toBe(false);

    expect(await conversationsDelete(ownedId)).toBe(true);
    expect(
      (await transcriptListDeadLetters(1000)).some((row) => row.id === owned.id)
    ).toBe(false);
    const cleared = await settingsClearDeadLetterAudio();
    expect(cleared).toBeGreaterThanOrEqual(20);
    expect(await transcriptListDeadLetters(1000)).toHaveLength(0);
  });
});
