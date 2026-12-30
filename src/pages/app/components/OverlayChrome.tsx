import { useEffect, useState } from "react";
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
import { SHAPES, useLiquidGlassSettings } from "@/lib/liquid-glass";
import { cn } from "@/lib/utils";
import { LiquidSurface } from "./LiquidSurface";

export type OverlayMode = "ask" | "listen";

type OverlayChromeProps = {
  mode: OverlayMode;
  onModeChange: (mode: OverlayMode) => void;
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
  showScreenOcr = false,
  isScreenOcrBusy = false,
  onScreenOcr,
  status,
  statusTone = "ready",
  children,
}: OverlayChromeProps) => {
  const { theme, setTheme } = useTheme();
  const { settings } = useLiquidGlassSettings();
  const isDark = theme === "dark";
  const shape = settings.shape ?? "card";
  const shapeSpec = SHAPES[shape];

  // The shape lives in dashboard Settings now; mirror it onto the native
  // window whenever it changes (or on mount) so the overlay has the geometry
  // that matches its liquid-glass shape.
  useEffect(() => {
    void invoke("set_window_size", {
      width: shapeSpec.width,
      height: shapeSpec.height,
    }).catch((error) => console.error("Failed to resize window:", error));
  }, [shape, shapeSpec.width, shapeSpec.height]);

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
    <div
      className="hyperly-overlay-shell liquid-glass-shell lg-surface lg-shell"
      data-liquid-glass={shape}
      data-lg-enabled={settings.enabled ? "true" : "false"}
      data-lg-appearance={settings.appearance}
      data-lg-material={settings.material}
    >
      <div className="hyperly-liquid-scene" aria-hidden="true" />
      <header
        className="hyperly-overlay-header lg-surface lg-surface--bar"
        aria-label="Hyperly overlay navigation"
        data-tauri-drag-region={true}
      >
        <div className="flex items-center gap-2">
          <span className="hyperly-wordmark">Hyperly</span>
          <LiquidSurface
            as="nav"
            surface="control"
            aria-label="Assistant mode"
            className="hyperly-tab-pill lg-surface lg-surface--segmented"
          >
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
          </LiquidSurface>
        </div>

        <div className="flex items-center gap-1.5">
          <span className="hyperly-status lg-surface lg-surface--pill" aria-live="polite">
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
