/**
 * H01 / SEC01 initial slice — external-link security hygiene real-app E2E.
 *
 * Drives the Rust `open_external_url` command with disallowed schemes and
 * asserts the Rust allowlist rejects them before any OS opener is reached.
 * Deliberately never invokes a valid URL (that would launch a browser on the
 * CI runner). The after hook leaves the dashboard on /chats.
 */
import { focusDashboardWindow, focusMainWindow } from "../helpers/app.ts";
import {
  openExternalUrl,
  transcriptAddDeadLetter,
  transcriptListDeadLetters,
} from "../helpers/rust.ts";

describe("Security hygiene through Rust commands (SEC01/SEC02/H01)", () => {
  after(async () => {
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
});
