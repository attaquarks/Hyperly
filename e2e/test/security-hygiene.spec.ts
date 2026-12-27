/**
 * H01 / SEC01 initial slice — external-link security hygiene real-app E2E.
 *
 * Drives the Rust `open_external_url` command with disallowed schemes and
 * asserts the Rust allowlist rejects them before any OS opener is reached.
 * Deliberately never invokes a valid URL (that would launch a browser on the
 * CI runner). The after hook leaves the dashboard on /chats.
 */
import { focusDashboardWindow, focusMainWindow } from "../helpers/app.ts";
import { openExternalUrl } from "../helpers/rust.ts";

describe("External URL allowlist through Rust (SEC01/H01)", () => {
  after(async () => {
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
});
