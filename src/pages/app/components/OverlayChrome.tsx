import { useEffect } from "react";
import {
  LayoutDashboardIcon,
  MinusIcon,
  XIcon,
} from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Button, DragButton } from "@/components";
import { SHAPES, useOverlayGlassSettings } from "@/lib/overlay-glass";
import { cn } from "@/lib/utils";
import { OverlayGlass } from "./OverlayGlass";

export type OverlayMode = "ask" | "listen";

type OverlayChromeProps = {
  mode: OverlayMode;
  onModeChange: (mode: OverlayMode) => void;
  status: string;
  statusTone?: "ready" | "active" | "working";
  children: React.ReactNode;
};

const statusToneClasses = {
  ready: "bg-white/55",
  active: "bg-emerald-400",
  working: "bg-amber-300",
};

export const OverlayChrome = ({
  mode,
  onModeChange,
  status,
  statusTone = "ready",
  children,
}: OverlayChromeProps) => {
  const { settings } = useOverlayGlassSettings();
  const shape = settings.shape;
  const shapeSpec = SHAPES[shape];

  // The shape lives in dashboard Settings; mirror it onto the native window
  // whenever it changes (or on mount) so the overlay has the geometry that
  // matches its glass shape.
  useEffect(() => {
    void invoke("set_window_size", {
      width: shapeSpec.width,
      height: shapeSpec.height,
    }).catch((error) => console.error("Failed to resize window:", error));
  }, [shapeSpec.width, shapeSpec.height]);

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
    <div className="hyperly-overlay-root" data-liquid-glass={shape}>
      <OverlayGlass cornerRadius={shapeSpec.radius} />
      <div className="hyperly-overlay-ui">
        <header
          className="hyperly-overlay-header"
          aria-label="Hyperly overlay navigation"
          data-tauri-drag-region={true}
        >
          <div className="flex items-center gap-2">
            <span className="hyperly-wordmark">Hyperly</span>
            <nav
              className="hyperly-tab-pill"
              aria-label="Assistant mode"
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
            </nav>
          </div>

          <div className="flex items-center gap-1.5">
            <span className="hyperly-status" aria-live="polite">
              <span className={cn("hyperly-status-dot", statusToneClasses[statusTone])} />
              {status}
            </span>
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
    </div>
  );
};
