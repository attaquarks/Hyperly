import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { useCallback, useEffect } from "react";

// The overlay is an always-expanded panel sized only by the footer's presets
// (see ListenFooter). Nothing in the UI resizes the window implicitly — the
// old auto-resize effects and the width-hardcoded set_window_height path were
// removed because they fought each other and ignored the chosen preset.

interface UseWindowFocusOptions {
  onFocusLost?: () => void;
  onFocusGained?: () => void;
}

export const useWindowFocus = ({
  onFocusLost,
  onFocusGained,
}: UseWindowFocusOptions = {}) => {
  const handleFocusChange = useCallback(
    async (focused: boolean) => {
      if (focused && onFocusGained) {
        onFocusGained();
      } else if (!focused && onFocusLost) {
        onFocusLost();
      }
    },
    [onFocusLost, onFocusGained]
  );

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let disposed = false;

    const setupFocusListener = async () => {
      try {
        const window = getCurrentWebviewWindow();

        // Listen to focus change events
        const cleanup = await window.onFocusChanged(({ payload: focused }) => {
          handleFocusChange(focused);
        });

        // The effect may have unmounted while onFocusChanged() was resolving.
        // Without this guard the listener registered after disposal leaks.
        if (disposed) {
          cleanup();
          return;
        }
        unlisten = cleanup;
      } catch (error) {
        console.error("Failed to setup focus listener:", error);
      }
    };

    setupFocusListener();

    // Cleanup
    return () => {
      disposed = true;
      if (unlisten) {
        unlisten();
        unlisten = null;
      }
    };
  }, [handleFocusChange]);
};
