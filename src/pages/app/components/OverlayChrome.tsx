import {
  LayoutDashboardIcon,
  Loader2,
  MinusIcon,
  MoonIcon,
  ScanTextIcon,
  SunIcon,
  XIcon,
} from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Button, DragButton } from "@/components";
import { useTheme } from "@/contexts/theme.context";
import { cn } from "@/lib/utils";

export type OverlayMode = "ask" | "listen";

type OverlayChromeProps = {
  mode: OverlayMode;
  onModeChange: (mode: OverlayMode) => void;
  /** Render the CSS-only ambient aurora-glass material (no OS blur). */
  ambientGlass?: boolean;
  /** OCR01: Windows-only overlay screen-OCR trigger (shared handler). */
  showScreenOcr?: boolean;
  isScreenOcrBusy?: boolean;
  onScreenOcr?: () => void;
  status: string;
  statusTone?: "ready" | "active" | "working";
  children: React.ReactNode;
};

const statusToneClasses = {
  ready: "bg-muted-foreground/50",
  active: "bg-emerald-400 shadow-[0_0_0_3px_rgb(52_211_153/0.12)]",
  working: "bg-amber-300 shadow-[0_0_0_3px_rgb(252_211_77/0.12)]",
};

export const OverlayChrome = ({
  mode,
  onModeChange,
  ambientGlass = false,
  showScreenOcr = false,
  isScreenOcrBusy = false,
  onScreenOcr,
  status,
  statusTone = "ready",
  children,
}: OverlayChromeProps) => {
  const { theme, setTheme } = useTheme();
  const isDark = theme === "dark";

  const openDashboard = () => {
    void invoke("open_dashboard").catch((error) =>
      console.error("Failed to open dashboard:", error)
    );
  };

  const minimizeWindow = async () => {
    try {
      await getCurrentWindow().minimize();
    } catch (error) {
      console.error("Failed to minimize window:", error);
    }
  };

  const closeWindow = async () => {
    try {
      // Route through the shortcut handler so the Rust-side hidden flag stays
      // in sync — hiding the window directly turns the next Ctrl+\ into a no-op.
      await invoke("toggle_main_window");
    } catch (error) {
      console.error("Failed to hide window:", error);
    }
  };

  return (
    <div className={cn("hyperly-overlay-shell", ambientGlass && "glass-ambient")}>
      {ambientGlass && (
        <div className="hyperly-ambient-layer" aria-hidden="true" />
      )}
      <header
        className="hyperly-overlay-header"
        aria-label="Hyperly overlay navigation"
        data-tauri-drag-region={true}
      >
        <div className="flex items-center gap-2">
          <span className="hyperly-wordmark">Hyperly</span>
          <nav className="flex items-center gap-1" aria-label="Assistant mode">
            {(["ask", "listen"] as const).map((item) => (
              <button
                key={item}
                type="button"
                aria-current={mode === item ? "page" : undefined}
                onClick={() => onModeChange(item)}
                className={cn(
                  "hyperly-tab",
                  mode === item && "hyperly-tab-active"
                )}
              >
                {item === "ask" ? "Ask" : "Listen"}
              </button>
            ))}
          </nav>
        </div>

        <div className="flex items-center gap-1.5">
          <span className="hyperly-status" aria-live="polite">
            <span className={cn("hyperly-status-dot", statusToneClasses[statusTone])} />
            {status}
          </span>
          {showScreenOcr && onScreenOcr && (
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="hyperly-header-icon"
              data-testid="screen-ocr-button"
              aria-label="Scan screen text"
              title="Scan screen text (Ctrl+Shift+O)"
              disabled={isScreenOcrBusy}
              onClick={onScreenOcr}
            >
              {isScreenOcrBusy ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <ScanTextIcon className="size-3.5" />
              )}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="hyperly-header-action"
            onClick={openDashboard}
            title="Open dashboard"
          >
            <LayoutDashboardIcon className="size-3.5" />
            Dashboard
          </Button>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="hyperly-header-icon"
            onClick={() => setTheme(isDark ? "light" : "dark")}
            title={`Switch to ${isDark ? "light" : "dark"} theme`}
          >
            {isDark ? <SunIcon className="size-3.5" /> : <MoonIcon className="size-3.5" />}
          </Button>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="hyperly-header-icon"
            onClick={minimizeWindow}
            title="Minimize window"
          >
            <MinusIcon className="size-3.5" />
          </Button>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="hyperly-header-icon"
            onClick={closeWindow}
            title="Hide window (Ctrl+\)"
          >
            <XIcon className="size-3.5" />
          </Button>
          <DragButton />
        </div>
      </header>
      <div className="hyperly-overlay-content">{children}</div>
    </div>
  );
};
