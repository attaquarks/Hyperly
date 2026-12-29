/**
 * Shared helpers for the desktop E2E suite.
 *
 * Specs drive the real Tauri app through WebDriver, so the `browser` global
 * exists only inside the WDIO worker. Reaching it through `globalThis` keeps
 * this module importable from plain Node tooling (e.g. a typecheck run or a
 * quick harness sanity check) without needing WebdriverIO's ambient types.
 *
 * Every helper here is intentionally small and side-effect free apart from the
 * action it names — specs compose them (window focus + localStorage + reload,
 * mock provider + invoke, etc.).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

/** Same resolution as wdio.conf.ts: env override, else e2e/artifacts. */
export const artifactsDir = process.env.E2E_ARTIFACTS_DIR
  ? path.resolve(process.env.E2E_ARTIFACTS_DIR)
  : path.resolve(here, "..", "artifacts");

const getBrowser = (): any => {
  const browser = (globalThis as { browser?: unknown }).browser;
  if (!browser) {
    throw new Error(
      "WebdriverIO browser global is not available in this context"
    );
  }
  return browser;
};

/**
 * Invoke a Tauri command from the active webview. Returns whatever the Rust
 * command resolves to (structured-cloned across the IPC boundary).
 */
export const invoke = async <T = unknown>(
  command: string,
  args?: Record<string, unknown>
): Promise<T> => {
  const browser = getBrowser();
  // WebdriverIO treats a command result object with a truthy `error` or
  // `stackTrace` field as a WebDriver protocol error, so wrap the Tauri value.
  const wrapped = (await browser.execute(
    (
      cmd: string,
      payload: Record<string, unknown> | undefined
    ) =>
      (
        window as unknown as {
          __TAURI_INTERNALS__: {
            invoke: (
              name: string,
              invokeArgs?: Record<string, unknown>
            ) => Promise<unknown>;
          };
        }
      ).__TAURI_INTERNALS__.invoke(cmd, payload).then((value) => ({
        e2eValue: value === undefined ? null : value,
      })),
    command,
    args
  )) as { e2eValue: T };
  return wrapped.e2eValue;
};

/** Version reported by the running Rust app (`get_app_version`). */
export const getAppVersion = (): Promise<string> =>
  invoke<string>("get_app_version");

/**
 * Switch the WebDriver session to the main overlay window. WDIO window
 * handles are Tauri webview labels (`main`, `dashboard`, `history-wing`,
 * `library-wing`, `capture-overlay-N`), so prefer the exact `main` label and
 * only fall back to URL matching if a driver exposes opaque handles.
 */
export const focusMainWindow = async (): Promise<void> => {
  const browser = getBrowser();
  const handles = (await browser.getWindowHandles()) as string[];
  if (handles.includes("main")) {
    await browser.switchToWindow("main");
    return;
  }
  for (const handle of handles) {
    await browser.switchToWindow(handle);
    const url = String(await browser.getUrl());
    if (!url.includes("/chats")) return;
  }
  throw new Error(
    `main overlay window not found among ${handles.length} webview handle(s)`
  );
};

/**
 * Open (or focus) the dashboard window and switch the session to it. WDIO
 * window handles are Tauri webview labels, so prefer the exact `dashboard`
 * label regardless of the route it is on. Keep the title/URL heuristic only as
 * a fallback for drivers that expose opaque handles.
 */
export const focusDashboardWindow = async (): Promise<void> => {
  const browser = getBrowser();
  await invoke("open_dashboard");
  try {
    await browser.waitUntil(
      async () => {
        const handles = (await browser.getWindowHandles()) as string[];
        if (!handles.includes("dashboard")) return false;
        await browser.switchToWindow("dashboard");
        return true;
      },
      {
        timeout: 20_000,
        timeoutMsg: "dashboard webview handle was not available",
      }
    );
    return;
  } catch {
    // Fall back to the title/URL heuristic only when no `dashboard` label appears.
  }
  await browser.waitUntil(
    async () => {
      for (const handle of await browser.getWindowHandles()) {
        await browser.switchToWindow(handle);
        const title = String(await browser.getTitle());
        const url = String(await browser.getUrl());
        if (
          title.includes("Dashboard") ||
          url.includes("/chats") ||
          url.includes("/dev-space") ||
          url.includes("/dashboard")
        ) {
          return true;
        }
      }
      return false;
    },
    {
      timeout: 20_000,
      timeoutMsg:
        "dashboard window (title 'Hyperly - Dashboard') was not available",
    }
  );
};

/** Read a localStorage value from the active webview. */
export const lsGet = async (key: string): Promise<string | null> =>
  (await getBrowser().execute(
    (k: string) => window.localStorage.getItem(k),
    key
  )) as string | null;

/** Write a localStorage value in the active webview. */
export const lsSet = async (key: string, value: string): Promise<void> => {
  await getBrowser().execute(
    (k: string, v: string) => window.localStorage.setItem(k, v),
    key,
    value
  );
};

/** Remove one localStorage key in the active webview. */
export const lsRemove = async (key: string): Promise<void> => {
  await getBrowser().execute(
    (k: string) => window.localStorage.removeItem(k),
    key
  );
};

/** Clear all localStorage in the active webview (use sparingly). */
export const lsClear = async (): Promise<void> => {
  await getBrowser().execute(() => window.localStorage.clear());
};

/**
 * Reload the current webview (simulates an app relaunch of the frontend) and
 * wait until the document is ready again. A reload destroys the execution
 * context, so the reload call itself is allowed to reject.
 */
export const reloadApp = async (): Promise<void> => {
  const browser = getBrowser();
  const tokenKey = "__hyperlyE2eReloadToken";
  const token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  try {
    // Mark the OLD document and schedule the reload on a later task. Calling
    // window.location.reload() inline inside execute() hangs the WebDriver
    // script command until the navigation tears the context down (the 60s
    // "script execution timed out" failure). A 0ms timer races the driver in
    // the embedded build (the timer can fire before the execute response
    // reaches WebDriver), so give the driver a real window to receive the
    // result before navigation starts.
    await browser.execute(
      (key: string, value: string) => {
        (window as unknown as Record<string, unknown>)[key] = value;
        setTimeout(() => window.location.reload(), 500);
      },
      tokenKey,
      token
    );
  } catch {
    // Expected: the navigation may tear down the execution context first.
  }
  await browser.waitUntil(
    async () => {
      try {
        // A fresh document never carries the token. Require both the token to
        // be gone and the new document to be complete.
        const state = await browser.execute(
          (key: string, expected: string) => ({
            tokenGone:
              (window as unknown as Record<string, unknown>)[key] !== expected,
            ready: document.readyState === "complete",
          }),
          tokenKey,
          token
        );
        return state?.tokenGone === true && state?.ready === true;
      } catch {
        // Mid-navigation: the execution context is being replaced.
        return false;
      }
    },
    { timeout: 30_000, timeoutMsg: "the app did not finish reloading" }
  );
};

/** A collision-resistant id for test providers/settings keys. */
export const uniqueId = (prefix = "e2e"): string =>
  `${prefix}-${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 8)}`;

/** A human-readable, unique provider display name. */
export const uniqueProviderName = (prefix = "E2E mock"): string =>
  `${prefix} ${uniqueId("provider")}`;

/**
 * Save a screenshot into the suite artifacts directory and return its path.
 * Directory creation is idempotent; names are sanitized for Windows.
 */
export const saveArtifact = async (name: string): Promise<string> => {
  fs.mkdirSync(artifactsDir, { recursive: true });
  const safe = name.replace(/[^\w.-]+/g, "_");
  const file = path.join(
    artifactsDir,
    safe.toLowerCase().endsWith(".png") ? safe : `${safe}.png`
  );
  await getBrowser().saveScreenshot(file);
  return file;
};
