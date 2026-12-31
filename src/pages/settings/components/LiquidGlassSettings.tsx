import { RotateCcwIcon } from "lucide-react";
import { Button, Header, Label, Slider } from "@/components";
import {
  SHAPES,
  useOverlayGlassSettings,
  type OverlayGlassShape,
} from "@/lib/overlay-glass";

interface SliderRowProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  testId: string;
  onChange: (value: number) => void;
  format: (value: number) => string;
}

const SliderRow = ({
  label,
  value,
  min,
  max,
  step,
  testId,
  onChange,
  format,
}: SliderRowProps) => (
  <div className="space-y-1.5">
    <div className="flex items-center justify-between gap-2">
      <Label className="text-xs font-medium">{label}</Label>
      <span className="text-[11px] tabular-nums text-muted-foreground">
        {format(value)}
      </span>
    </div>
    <Slider
      aria-label={label}
      data-testid={testId}
      value={[value]}
      min={min}
      max={max}
      step={step}
      onValueChange={(next: number[]) => onChange(next[0])}
    />
  </div>
);

export const LiquidGlassSettings = ({
  className,
}: {
  className?: string;
}) => {
  const { settings, updateSettings, resetSettings } = useOverlayGlassSettings();

  return (
    <div
      id="overlay-glass-settings"
      data-testid="og-settings"
      className={`space-y-4 ${className ?? ""}`}
    >
      <Header
        title="Overlay Glass"
        description="Clear glass for the overlay windows."
        isMainTitle
      />

      <SliderRow
        label="Opacity"
        value={Math.round(settings.opacity * 100)}
        min={0}
        max={100}
        step={1}
        testId="og-opacity"
        onChange={(value) => updateSettings({ opacity: value / 100 })}
        format={(value) => `${value}%`}
      />
      <SliderRow
        label="Blur"
        value={Math.round(settings.blur * 100)}
        min={0}
        max={100}
        step={1}
        testId="og-blur"
        onChange={(value) => updateSettings({ blur: value / 100 })}
        format={(value) => `${value}%`}
      />
      <SliderRow
        label="Brightness"
        value={Math.round(settings.brightness * 100)}
        min={-50}
        max={50}
        step={1}
        testId="og-brightness"
        onChange={(value) => updateSettings({ brightness: value / 100 })}
        format={(value) => `${value > 0 ? "+" : ""}${value}%`}
      />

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
