import { useEffect, useRef, type CSSProperties } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  tintAlphaForOpacity,
  useOverlayGlassSettings,
} from "@/lib/overlay-glass";

type BackdropCapabilities = {
  blur: boolean;
  material: string;
};

type OverlayGlassProps = {
  cornerRadius: number;
  /** Main overlay passes its shape size so the resize happens before the
   * native backdrop/region is applied. Wings leave it undefined. */
  size?: { width: number; height: number };
};

/**
 * Shared overlay glass surface. The tint/gradients/rim are pure CSS; the OS
 * blurs the real desktop behind the transparent window (no capture, no WebGL).
 */
export const OverlayGlass = ({ cornerRadius, size }: OverlayGlassProps) => {
  const { settings } = useOverlayGlassSettings();
  const rootRef = useRef<HTMLDivElement>(null);
  const appliedSizeRef = useRef<string | null>(null);
  const tintAlpha = tintAlphaForOpacity(settings.opacity);

  useEffect(() => {
    let cancelled = false;

    const apply = async () => {
      try {
        if (size) {
          const sizeKey = `${size.width}x${size.height}`;
          // Only resize/re-center when the shape actually changes, never on a
          // blur toggle (which must not move a window the user positioned).
          if (appliedSizeRef.current !== sizeKey) {
            await invoke("set_window_size", {
              width: size.width,
              height: size.height,
            });
            appliedSizeRef.current = sizeKey;
          }
        }
        if (cancelled) return;
        const caps = await invoke<BackdropCapabilities>(
          "set_overlay_backdrop",
          { blur: settings.blur, radius: cornerRadius }
        );
        if (cancelled || !rootRef.current) return;
        const supported = !!caps?.blur;
        const applied = supported && settings.blur;
        rootRef.current.dataset.blurSupported = String(supported);
        rootRef.current.dataset.blurApplied = String(applied);
        rootRef.current.dataset.material = caps?.material ?? "none";
      } catch (error) {
        if (!cancelled) {
          console.error("OverlayGlass: failed to apply backdrop", error);
        }
      }
    };

    void apply();
    return () => {
      cancelled = true;
    };
  }, [settings.blur, cornerRadius, size?.width, size?.height]);

  const style = {
    "--og-radius": `${cornerRadius}px`,
    "--og-tint-alpha": String(tintAlpha),
  } as CSSProperties;

  return (
    <div
      ref={rootRef}
      className="hyperly-glass-root"
      data-glass-ready="true"
      data-blur={settings.blur ? "on" : "off"}
      data-opacity={Math.round(settings.opacity * 100)}
      style={style}
      aria-hidden="true"
    >
      <div className="hyperly-glass-layer" />
    </div>
  );
};
