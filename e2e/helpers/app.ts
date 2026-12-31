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
  // A wing window (history-wing/library-wing) denies open_dashboard, and wing
  // webviews persist hidden after close, so the driver may still be focused on
  // one from the previous spec. Switch to an allowed window first.
  const handles = (await browser.getWindowHandles()) as string[];
  if (handles.includes("main")) {
    await browser.switchToWindow("main");
  } else if (handles.includes("dashboard")) {
    await browser.switchToWindow("dashboard");
  }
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

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Short per-poll script timeout while a reload can destroy the page context. */
const RELOAD_POLL_SCRIPT_TIMEOUT_MS = 2_000;
/** Grace period for the trigger script response before the timer reloads. */
const RELOAD_TRIGGER_DELAY_MS = 500;
/** Re-arm the reload when the old document is still alive after this long. */
const RELOAD_RETRY_AFTER_MS = 5_000;
const RELOAD_DEADLINE_MS = 30_000;

/**
 * Reload the current webview (simulates an app relaunch of the frontend) and
 * wait until a fresh document has booted.
 *
 * WebView2's ExecuteScript completion handler never fires when the document is
 * torn down mid-call, so the embedded driver only answers after the session
 * script timeout. With the default 30s timeout a poll that lands in the unload
 * window blocks past the deadline (the recurring "did not finish reloading"
 * flake). Keep the script timeout short during the reload so a racing poll
 * fails fast and is retried against the new document.
 *
 * A real navigation is proven by a token that persists in sessionStorage
 * across the reload while the old document's in-memory marker disappears;
 * readiness requires `document.readyState === "complete"` and the app's
 * `__HYPERLY_BOOTED__` flag. If the old document is still armed and no
 * navigation occurs, the reload trigger is re-armed.
 */
export const reloadApp = async (): Promise<void> => {
  const browser = getBrowser();
  const markerKey = "__hyperlyE2eReloadToken";
  const persistedKey = "__hyperlyE2eReloadMarker";
  const token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;

  await browser.setTimeout({ script: RELOAD_POLL_SCRIPT_TIMEOUT_MS });
  try {
    // Make the active webview explicit and restore it after navigation.
    const windowHandle = String(await browser.getWindowHandle());
    const armReload = async (): Promise<void> => {
      try {
        await browser.execute(
          (marker: string, storageKey: string, value: string, delayMs: number) => {
            const w = window as unknown as Record<string, unknown>;
            w[marker] = value;
            try {
              window.sessionStorage.setItem(storageKey, value);
            } catch {
              // Storage unavailable; the fresh-document check still applies.
            }
            setTimeout(() => window.location.reload(), delayMs);
          },
          markerKey,
          persistedKey,
          token,
          RELOAD_TRIGGER_DELAY_MS
        );
      } catch {
        // Expected if navigation tears down the execution context first.
      }
    };

    let lastTriggerAt = Date.now();
    await armReload();
    const deadline = lastTriggerAt + RELOAD_DEADLINE_MS;

    while (Date.now() < deadline) {
      await sleep(150);
      try {
        const probe = (await browser.execute(
          (marker: string, storageKey: string, value: string) => {
            const w = window as unknown as Record<string, unknown>;
            const fresh = w[marker] !== value;
            const appReady =
              document.readyState === "complete" &&
              w.__HYPERLY_BOOTED__ === true;
            const markerPersisted =
              window.sessionStorage.getItem(storageKey) === value;
            if (fresh && appReady && markerPersisted) {
              window.sessionStorage.removeItem(storageKey);
            }
            return {
              fresh,
              appReady,
              markerPersisted,
              stillArmed: w[marker] === value,
            };
          },
          markerKey,
          persistedKey,
          token
        )) as {
          fresh: boolean;
          appReady: boolean;
          markerPersisted: boolean;
          stillArmed: boolean;
        };
        if (probe?.fresh && probe.appReady && probe.markerPersisted) {
          await browser.switchToWindow(windowHandle);
          return;
        }
        if (
          probe?.stillArmed &&
          Date.now() - lastTriggerAt >= RELOAD_RETRY_AFTER_MS
        ) {
          lastTriggerAt = Date.now();
          await armReload();
        }
      } catch {
        // Mid-navigation: context replacement or the short script timeout.
      }
    }
    throw new Error("the app did not finish reloading");
  } finally {
    try {
      await browser.setTimeout({ script: 30_000 });
    } catch {
      // Best-effort restore of the driver default.
    }
  }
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
