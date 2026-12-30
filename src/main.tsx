import React from "react";
import ReactDOM from "react-dom/client";
import Overlay from "./components/Overlay";
import { AppProvider, ThemeProvider } from "./contexts";
import "./global.css";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import AppRoutes from "./routes";
import { HistoryWing } from "./pages/HistoryWing";
import { LibraryWing } from "./pages/LibraryWing";
import { MicConsentDialog } from "./components/mic-consent/MicConsentDialog";
import { syncMicConsent, bootstrapSettings } from "./lib/rust/settings";
import {
  applyLiquidGlassVars,
  subscribe,
} from "./lib/liquid-glass";

// Apply the Liquid Glass CSS variable contract before first paint in every
// window, then keep it live across windows via the storage event.
applyLiquidGlassVars();
subscribe(applyLiquidGlassVars);

const logFrontend = (level: string, message: string) => {
  console.log(`[hyperly] ${level}: ${message}`);
  void invoke("log_frontend", { level, message }).catch(() => {});
};

const paintBootFailure = (message: string) => {
  const root = document.getElementById("root");
  if (!root) return;
  root.innerHTML = `
    <div style="box-sizing:border-box;width:100%;height:100%;padding:18px 20px;color:#f8f8f8;background:rgba(16,16,18,0.96);border:1px solid rgba(255,255,255,0.12);border-radius:14px;font:13px/1.45 Segoe UI,system-ui,sans-serif;">
      <strong style="display:block;margin-bottom:8px;">Hyperly failed to start</strong>
      <span>${message.replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" }[c] as string))}</span>
    </div>
  `;
};

window.addEventListener("error", (event) => {
  const where = event.filename
    ? ` @ ${event.filename}:${event.lineno}:${event.colno}`
    : "";
  logFrontend("error", `${event.message}${where}`);
});

window.addEventListener("unhandledrejection", (event) => {
  logFrontend("error", `unhandledrejection ${String(event.reason)}`);
});

try {
  // Bootstrap the Rust settings snapshot before any React render. A top-level
  // await keeps the boot watchdog cleared and the error listeners installed,
  // and guarantees the first painted state reflects Rust values after reload.
  const boot = async () => {
    // The boot watchdog (index.html) paints a "the UI did not start" panel if
    // the module graph never finished evaluating — the silent vite cold-start
    // optimizer hold. Clear it the moment this module body runs: everything
    // after this line has its own failure surfaces (paintBootFailure, the
    // window error/unhandledrejection listeners).
    (
      window as unknown as { __HYPERLY_BOOTED__?: boolean }
    ).__HYPERLY_BOOTED__ = true;
    clearTimeout(
      (
        window as unknown as { __HYPERLY_BOOT_WATCHDOG__?: number }
      ).__HYPERLY_BOOT_WATCHDOG__
    );

  const currentWindow = getCurrentWindow();
  const windowLabel = currentWindow.label;
  logFrontend("info", `webview boot ${windowLabel}`);

  // One-time legacy localStorage import + Rust mic-consent gate sync (F06/F07).
  // Await before the first React render so the initial snapshot is the Rust
  // state (not defaults or an empty cache), which also prevents a stale first
  // paint from writing defaults back.
  const rootEl = document.getElementById("root");
  if (!rootEl) {
    throw new Error("#root is missing");
  }

  const isProviderWindow =
    !windowLabel.startsWith("capture-overlay-") &&
    windowLabel !== "history-wing" &&
    windowLabel !== "library-wing";

  if (isProviderWindow) {
    await bootstrapSettings().then(() => syncMicConsent());
  }

  if (windowLabel === "history-wing") {
    // The Listen history "wing": its own always-on-top bubble window docked
    // next to the overlay (Rust positions it), so history never covers the
    // live room.
    ReactDOM.createRoot(rootEl).render(
      <React.StrictMode>
        <ThemeProvider>
          <HistoryWing />
        </ThemeProvider>
      </React.StrictMode>
    );
  } else if (windowLabel === "library-wing") {
    // The knowledge Library wing: the history wing's LEFT-side twin. It owns
    // folder picking and file reading (File objects cannot cross windows) and
    // ships the finished KnowledgeFile to the overlay by event.
    ReactDOM.createRoot(rootEl).render(
      <React.StrictMode>
        <ThemeProvider>
          <LibraryWing />
        </ThemeProvider>
      </React.StrictMode>
    );
  } else if (windowLabel.startsWith("capture-overlay-")) {
    const monitorIndex = parseInt(windowLabel.split("-")[2], 10) || 0;
    ReactDOM.createRoot(rootEl).render(
      <React.StrictMode>
        <Overlay monitorIndex={monitorIndex} />
      </React.StrictMode>
    );
  } else {
    ReactDOM.createRoot(rootEl).render(
      <React.StrictMode>
        <ThemeProvider>
          <AppProvider>
            <AppRoutes />
            <MicConsentDialog />
          </AppProvider>
        </ThemeProvider>
      </React.StrictMode>
    );
  }
  };
  void boot().catch((err) => {
    const message = err instanceof Error ? err.stack || err.message : String(err);
    logFrontend("error", `boot failed: ${message}`);
    paintBootFailure(message);
  });
} catch (err) {
  const message = err instanceof Error ? err.stack || err.message : String(err);
  logFrontend("error", `boot failed: ${message}`);
  paintBootFailure(message);
}
