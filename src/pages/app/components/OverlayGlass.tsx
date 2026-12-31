import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type Event } from "@tauri-apps/api/event";
import {
  toLiquidGlassConfig,
  useOverlayGlassSettings,
  type OverlayGlassSettings,
} from "@/lib/overlay-glass";
import { LiquidGlass } from "@/vendor/liquidglass";

const decodeJpegFrame = async (payload: string): Promise<ImageBitmap> => {
  const binary = atob(payload);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return createImageBitmap(new Blob([bytes], { type: "image/jpeg" }));
};

export const OverlayGlass = ({ cornerRadius }: { cornerRadius: number }) => {
  const { settings } = useOverlayGlassSettings();
  const rootRef = useRef<HTMLDivElement>(null);
  const sourceRef = useRef<HTMLCanvasElement>(null);
  const glassRef = useRef<HTMLDivElement>(null);
  const instanceRef = useRef<LiquidGlass | null>(null);
  const settingsRef = useRef<OverlayGlassSettings>(settings);
  const radiusRef = useRef(cornerRadius);
  const frameDrawnRef = useRef(false);
  const decodingRef = useRef(false);
  const pendingRef = useRef<string | null>(null);
  const initAttemptedRef = useRef(false);
  const cancelledRef = useRef(false);

  useEffect(() => {
    settingsRef.current = settings;
    radiusRef.current = cornerRadius;
    const layer = glassRef.current;
    if (layer) {
      layer.dataset.config = JSON.stringify(
        toLiquidGlassConfig(settings, cornerRadius)
      );
    }
  }, [settings, cornerRadius]);

  useEffect(() => {
    cancelledRef.current = false;

    const processFrames = async (first: string): Promise<void> => {
      decodingRef.current = true;
      let payload: string | null = first;
      try {
        while (payload !== null && !cancelledRef.current) {
          pendingRef.current = null;
          const bitmap = await decodeJpegFrame(payload);
          if (cancelledRef.current) {
            bitmap.close();
            break;
          }
          const canvas = sourceRef.current;
          const ctx = canvas?.getContext("2d");
          if (!canvas || !ctx) {
            bitmap.close();
            break;
          }
          if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
            canvas.width = bitmap.width;
            canvas.height = bitmap.height;
          }
          ctx.drawImage(bitmap, 0, 0);
          bitmap.close();
          frameDrawnRef.current = true;

          if (!instanceRef.current && !initAttemptedRef.current) {
            initAttemptedRef.current = true;
            const root = rootRef.current;
            const layer = glassRef.current;
            if (root && layer) {
              try {
                const instance = await LiquidGlass.init({
                  root,
                  glassElements: [layer],
                  defaults: toLiquidGlassConfig(
                    settingsRef.current,
                    radiusRef.current
                  ),
                });
                if (cancelledRef.current) {
                  instance.destroy();
                  break;
                }
                instanceRef.current = instance;
              } catch (error) {
                console.error("OverlayGlass: Liquid Glass init failed", error);
              }
            }
          }

          const instance = instanceRef.current;
          if (instance && sourceRef.current) {
            instance.markChanged(sourceRef.current);
            if (rootRef.current) {
              rootRef.current.dataset.glassReady = "true";
            }
          }
          payload = pendingRef.current;
        }
      } catch (error) {
        console.error("OverlayGlass: failed to draw backdrop frame", error);
      } finally {
        decodingRef.current = false;
      }
    };

    const handleFrame = (event: Event<string>) => {
      if (!event.payload) return;
      if (decodingRef.current) {
        pendingRef.current = event.payload;
        return;
      }
      void processFrames(event.payload);
    };

    let unlisten: (() => void) | null = null;
    void listen<string>("overlay-backdrop-frame", handleFrame).then((off) => {
      if (cancelledRef.current) off();
      else unlisten = off;
    });
    void invoke("start_overlay_backdrop").catch((error) =>
      console.error("OverlayGlass: failed to start backdrop capture", error)
    );

    return () => {
      cancelledRef.current = true;
      unlisten?.();
      instanceRef.current?.destroy();
      instanceRef.current = null;
      void invoke("stop_overlay_backdrop").catch(() => {});
    };
    // Mount-only lifecycle: settings/radius are read through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div
      className="hyperly-glass-root"
      data-glass-ready="false"
      ref={rootRef}
      aria-hidden="true"
    >
      <canvas className="hyperly-glass-source" ref={sourceRef} />
      <div className="hyperly-glass-layer" ref={glassRef} />
    </div>
  );
};
