import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { RotateCcwIcon } from "lucide-react";
import { Button, Header, Label, Slider, Switch } from "@/components";
import {
  SHAPES,
  useOverlayGlassSettings,
  type OverlayGlassShape,
} from "@/lib/overlay-glass";

type BackdropCapabilities = {
  blur: boolean;
  material: string;
};

export const LiquidGlassSettings = ({
  className,
}: {
  className?: string;
}) => {
  const { settings, updateSettings, resetSettings } = useOverlayGlassSettings();
  const [backdrop, setBackdrop] = useState<BackdropCapabilities | null>(null);

  useEffect(() => {
    let cancelled = false;
    void invoke<BackdropCapabilities>("get_overlay_backdrop_capabilities")
      .then((caps) => {
        if (!cancelled) setBackdrop(caps);
      })
      .catch(() => {
        // The overlay still works without native blur; leave the toggle usable.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const blurUnsupported = backdrop?.blur === false;

  return (
    <div
      id="overlay-glass-settings"
      data-testid="og-settings"
      className={`glass-panel space-y-4 p-5 ${className ?? ""}`}
    >
      <Header
        title="Overlay Glass"
        description="See-through tint and native desktop blur for the overlay windows."
        isMainTitle
      />

      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <Label className="text-xs font-medium">Opacity</Label>
          <span className="text-[11px] tabular-nums text-muted-foreground">
            {Math.round(settings.opacity * 100)}%
          </span>
        </div>
        <Slider
          aria-label="Opacity"
          data-testid="og-opacity"
          value={[Math.round(settings.opacity * 100)]}
          min={0}
          max={100}
          step={1}
          onValueChange={(next: number[]) =>
            updateSettings({ opacity: next[0] / 100 })
          }
        />
      </div>

      <div className="flex items-center justify-between gap-3">
        <div className="flex flex-col">
          <Label className="text-xs font-medium">Blur</Label>
          <span className="text-[10px] text-muted-foreground">
            {blurUnsupported
              ? "Native blur is unavailable on this platform"
              : settings.blur
                ? "Native desktop blur on"
                : "Native desktop blur off"}
          </span>
        </div>
        <Switch
          aria-label="Blur"
          data-testid="og-blur"
          checked={settings.blur && !blurUnsupported}
          disabled={blurUnsupported}
          onCheckedChange={(checked) => updateSettings({ blur: checked })}
        />
      </div>

      <div className="space-y-2">
        <Label className="text-xs font-medium">Shape</Label>
        <div className="grid grid-cols-2 gap-2" data-testid="og-shape">
          {(Object.keys(SHAPES) as OverlayGlassShape[]).map((shape) => {
            const spec = SHAPES[shape];
            return (
              <Button
                key={shape}
                type="button"
                variant={settings.shape === shape ? "secondary" : "outline"}
                aria-pressed={settings.shape === shape}
                data-testid={`og-shape-${shape}`}
                onClick={() => updateSettings({ shape })}
                className="h-auto min-h-0 flex-col items-start justify-start gap-0.5 px-3 py-2 text-left"
              >
                <span className="text-xs font-medium">{spec.label}</span>
                <span className="text-[10px] font-normal leading-tight text-muted-foreground">
                  {spec.width} x {spec.height}
                </span>
              </Button>
            );
          })}
        </div>
      </div>

      <Button
        type="button"
        variant="outline"
        size="sm"
        className="gap-1.5"
        data-testid="og-reset"
        onClick={resetSettings}
      >
        <RotateCcwIcon className="size-3.5" />
        Reset
      </Button>
    </div>
  );
};
