import { useState } from "react";
import { ChevronDownIcon, ChevronRightIcon, RotateCcwIcon } from "lucide-react";
import {
  Button,
  Header,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Slider,
  Switch,
} from "@/components";
import {
  MATERIAL_PRESETS,
  SHAPES,
  useLiquidGlassSettings,
  type LiquidGlassAppearance,
  type LiquidGlassDispersionMode,
  type LiquidGlassMaterial,
  type LiquidGlassQuality,
  type LiquidGlassRefractionMode,
  type LiquidGlassSettings as LiquidGlassSettingsValue,
  type LiquidGlassShape,
} from "@/lib/liquid-glass";
import { useApp } from "@/contexts";

const MATERIAL_ORDER: readonly LiquidGlassMaterial[] = [
  "clear",
  "thin",
  "regular",
  "thick",
  "ultra",
  "adaptive",
];

const MATERIAL_HINTS: Record<LiquidGlassMaterial, string> = {
  clear: "Low frost, crisp bezel lensing",
  thin: "Light frost for compact surfaces",
  regular: "Balanced frost and refraction",
  thick: "Heavier frost, calmer lensing",
  ultra: "Dense frost for text-heavy panels",
  adaptive: "Tint adapts to the backdrop",
};

const APPEARANCE_OPTIONS: readonly { value: LiquidGlassAppearance; label: string }[] = [
  { value: "auto", label: "Auto" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

const QUALITY_OPTIONS: readonly { value: LiquidGlassQuality; label: string }[] = [
  { value: "low", label: "Low - fastest" },
  { value: "medium", label: "Medium - balanced (default)" },
  { value: "high", label: "High - crisp" },
  { value: "ultra", label: "Ultra - detailed" },
  { value: "extreme", label: "Extreme - showcase" },
];

const DISPERSION_MODE_OPTIONS: readonly {
  value: LiquidGlassDispersionMode;
  label: string;
}[] = [
  { value: "auto", label: "Auto - skip if hidden by frost" },
  { value: "exact", label: "Exact - always keep RGB" },
];

const REFRACTION_MODE_OPTIONS: readonly {
  value: LiquidGlassRefractionMode;
  label: string;
}[] = [
  { value: "auto", label: "Auto - probe SVG support" },
  { value: "svg", label: "SVG - request refraction" },
  { value: "css", label: "CSS - frost/tint only" },
];

const TINT_CHANNELS = [
  { key: "r", label: "R", testId: "lg-tint-r" },
  { key: "g", label: "G", testId: "lg-tint-g" },
  { key: "b", label: "B", testId: "lg-tint-b" },
] as const;

interface SliderRowProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  testId: string;
  onChange: (value: number) => void;
  format?: (value: number) => string;
  description?: string;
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
  description,
}: SliderRowProps) => (
  <div className="space-y-1.5">
    <div className="flex items-center justify-between gap-2">
      <Label className="text-xs font-medium">{label}</Label>
      <span className="text-[11px] tabular-nums text-muted-foreground">
        {format ? format(value) : value}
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
    {description ? (
      <p className="text-[10px] leading-relaxed text-muted-foreground">
        {description}
      </p>
    ) : null}
  </div>
);

interface SwitchRowProps {
  label: string;
  description?: string;
  checked: boolean;
  testId: string;
  onCheckedChange: (checked: boolean) => void;
}

const SwitchRow = ({
  label,
  description,
  checked,
  testId,
  onCheckedChange,
}: SwitchRowProps) => (
  <div className="flex items-center justify-between gap-3">
    <div>
      <Label className="text-xs font-medium">{label}</Label>
      {description ? (
        <p className="mt-0.5 text-[10px] leading-relaxed text-muted-foreground">
          {description}
        </p>
      ) : null}
    </div>
    <Switch
      aria-label={label}
      data-testid={testId}
      checked={checked}
      onCheckedChange={onCheckedChange}
    />
  </div>
);

interface SelectRowProps {
  label: string;
  value: string;
  testId: string;
  options: readonly { value: string; label: string }[];
  onValueChange: (value: string) => void;
}

const SelectRow = ({
  label,
  value,
  testId,
  options,
  onValueChange,
}: SelectRowProps) => (
  <div className="flex items-center justify-between gap-3">
    <Label className="text-xs font-medium">{label}</Label>
    <Select value={value} onValueChange={onValueChange}>
      <SelectTrigger
        size="sm"
        className="w-[190px]"
        aria-label={label}
        data-testid={testId}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  </div>
);

export const LiquidGlassSettings = ({
  className,
}: {
  className?: string;
}) => {
  const { settings, updateSettings, resetSettings } = useLiquidGlassSettings();
  const { toggleOverlayGlass } = useApp();
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const tintChannels = settings.tint
    .split(",")
    .map((part) => Number(part.trim()));

  const setTintChannel = (index: number, raw: string) => {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return;
    const next = [...tintChannels];
    next[index] = Math.min(255, Math.max(0, Math.round(parsed)));
    updateSettings({ tint: next.join(", ") });
  };

  const selectMaterial = (material: LiquidGlassMaterial) => {
    const preset = MATERIAL_PRESETS[material] ?? {};
    const patch: Partial<LiquidGlassSettingsValue> = {
      material,
      adaptiveTint: preset.adaptiveTint === true,
    };
    const keys = [
      "blur",
      "saturation",
      "tintOpacity",
      "refractionStrength",
      "bezelWidth",
      "thickness",
    ] as const;
    for (const key of keys) {
      const value = preset[key];
      if (typeof value === "number") patch[key] = value;
    }
    updateSettings(patch);
  };

  return (
    <div
      id="liquid-glass-settings"
      data-testid="lg-settings"
      className={`space-y-4 ${className ?? ""}`}
    >
      <Header
        title="Liquid Glass"
        description="Frost, refraction and lighting for the overlay liquid-glass look. Settings apply live across windows."
        isMainTitle
      />

      <SwitchRow
        label="Enable Liquid Glass"
        description="Tier-1 CSS glass is always used; turn off for the solid fallback."
        checked={settings.enabled}
        testId="lg-enabled"
        onCheckedChange={(checked) => {
          updateSettings({ enabled: checked });
          // U02 removes this legacy ambient-glass bridge when the old system is deleted.
          void toggleOverlayGlass(checked);
        }}
      />

      <div className="flex items-center justify-between gap-3">
        <Label className="text-xs font-medium">Appearance</Label>
        <Select
          value={settings.appearance}
          onValueChange={(value) =>
            updateSettings({ appearance: value as LiquidGlassAppearance })
          }
        >
          <SelectTrigger
            size="sm"
            className="w-[190px]"
            aria-label="Appearance"
            data-testid="lg-appearance"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {APPEARANCE_OPTIONS.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-2">
        <Label className="text-xs font-medium">Material preset</Label>
        <div className="grid grid-cols-2 gap-2" data-testid="lg-material">
          {MATERIAL_ORDER.map((material) => (
            <Button
              key={material}
              type="button"
              variant={settings.material === material ? "secondary" : "outline"}
              aria-pressed={settings.material === material}
              data-testid={`lg-material-${material}`}
              onClick={() => selectMaterial(material)}
              className="h-auto min-h-0 flex-col items-start justify-start gap-0.5 whitespace-normal px-3 py-2 text-left"
            >
              <span className="text-xs font-medium capitalize">{material}</span>
              <span className="text-[10px] font-normal leading-tight text-muted-foreground">
                {MATERIAL_HINTS[material]}
              </span>
            </Button>
          ))}
        </div>
      </div>

      <div className="space-y-2">
        <Label className="text-xs font-medium">Shape</Label>
        <div className="grid grid-cols-2 gap-2" data-testid="lg-shape">
          {(Object.keys(SHAPES) as LiquidGlassShape[]).map((shape) => {
            const spec = SHAPES[shape];
            return (
              <Button
                key={shape}
                type="button"
                variant={settings.shape === shape ? "secondary" : "outline"}
                aria-pressed={settings.shape === shape}
                data-testid={`lg-shape-${shape}`}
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
        <p className="text-[10px] text-muted-foreground">
          Card is wide; Pill is tall.
        </p>
      </div>

      <SliderRow
        label="Frost (blur)"
        value={settings.blur}
        min={0}
        max={80}
        step={1}
        testId="lg-blur"
        onChange={(value) => updateSettings({ blur: value })}
        format={(value) => `${value} px`}
      />
      <SliderRow
        label="Refraction strength"
        value={settings.refractionStrength}
        min={0}
        max={150}
        step={1}
        testId="lg-refraction-strength"
        onChange={(value) => updateSettings({ refractionStrength: value })}
      />
      <SliderRow
        label="Dispersion"
        value={settings.chromaticAberration}
        min={0}
        max={1}
        step={0.01}
        testId="lg-dispersion"
        onChange={(value) => updateSettings({ chromaticAberration: value })}
        format={(value) => value.toFixed(2)}
      />
      <SliderRow
        label="Tint opacity"
        value={settings.tintOpacity}
        min={0}
        max={1}
        step={0.01}
        testId="lg-tint-opacity"
        onChange={(value) => updateSettings({ tintOpacity: value })}
        format={(value) => value.toFixed(2)}
      />

      <SelectRow
        label="Quality"
        value={settings.quality}
        testId="lg-quality"
        options={QUALITY_OPTIONS}
        onValueChange={(value) =>
          updateSettings({ quality: value as LiquidGlassQuality })
        }
      />

      <SwitchRow
        label="True refraction (optics)"
        description="Off by default: real quickLiquid SVG refraction is heavier and can drop frames on low-end PCs. Best kept to hero surfaces."
        checked={settings.trueRefraction}
        testId="lg-true-refraction"
        onCheckedChange={(checked) =>
          updateSettings({ trueRefraction: checked })
        }
      />

      <SwitchRow
        label="Cursor lighting"
        description="Light follows the pointer across glass (off by default to avoid idle cost)."
        checked={settings.cursorTracking}
        testId="lg-cursor-lighting"
        onCheckedChange={(checked) =>
          updateSettings({ cursorTracking: checked })
        }
      />

      <SwitchRow
        label="Respect system accessibility"
        description="Honor reduced motion and reduced transparency from the operating system."
        checked={settings.respectPreferences}
        testId="lg-respect-preferences"
        onCheckedChange={(checked) =>
          updateSettings({ respectPreferences: checked })
        }
      />

      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="w-full justify-start gap-1.5 px-2"
        aria-expanded={advancedOpen}
        data-testid="lg-advanced-toggle"
        onClick={() => setAdvancedOpen((open) => !open)}
      >
        {advancedOpen ? (
          <ChevronDownIcon className="size-4" />
        ) : (
          <ChevronRightIcon className="size-4" />
        )}
        Advanced
      </Button>

      {advancedOpen && (
        <div
          className="space-y-4 rounded-xl border border-input/50 p-3"
          data-testid="lg-advanced"
        >
          <SliderRow
            label="Saturation"
            value={settings.saturation}
            min={0}
            max={4}
            step={0.05}
            testId="lg-saturation"
            onChange={(value) => updateSettings({ saturation: value })}
            format={(value) => value.toFixed(2)}
          />

          <div className="space-y-1.5">
            <Label className="text-xs font-medium">Tint RGB</Label>
            <div className="grid grid-cols-3 gap-2">
              {TINT_CHANNELS.map((channel, index) => (
                <Input
                  key={channel.key}
                  type="number"
                  min={0}
                  max={255}
                  step={1}
                  className="h-8"
                  aria-label={`Tint ${channel.label}`}
                  data-testid={channel.testId}
                  value={
                    Number.isFinite(tintChannels[index])
                      ? tintChannels[index]
                      : 0
                  }
                  onChange={(event) =>
                    setTintChannel(index, event.target.value)
                  }
                />
              ))}
            </div>
            <p className="text-[10px] text-muted-foreground">
              Red, green, blue channels (0-255).
            </p>
          </div>

          <SliderRow
            label="Bezel width"
            value={settings.bezelWidth}
            min={0.5}
            max={256}
            step={0.5}
            testId="lg-bezel-width"
            onChange={(value) => updateSettings({ bezelWidth: value })}
            format={(value) => `${value} px`}
          />
          <SliderRow
            label="Thickness"
            value={settings.thickness}
            min={0.1}
            max={256}
            step={0.5}
            testId="lg-thickness"
            onChange={(value) => updateSettings({ thickness: value })}
            format={(value) => `${value} px`}
          />
          <SliderRow
            label="Index of refraction (IOR)"
            value={settings.ior}
            min={1}
            max={3}
            step={0.01}
            testId="lg-ior"
            onChange={(value) => updateSettings({ ior: value })}
            format={(value) => value.toFixed(2)}
          />
          <SelectRow
            label="Dispersion mode"
            value={settings.dispersionMode}
            testId="lg-dispersion-mode"
            options={DISPERSION_MODE_OPTIONS}
            onValueChange={(value) =>
              updateSettings({
                dispersionMode: value as LiquidGlassDispersionMode,
              })
            }
          />
          <SliderRow
            label="Light angle"
            value={settings.lightAngle}
            min={-180}
            max={180}
            step={1}
            testId="lg-light-angle"
            onChange={(value) => updateSettings({ lightAngle: value })}
            format={(value) => `${value} deg`}
          />
          <SliderRow
            label="Edge highlight"
            value={settings.edgeHighlight}
            min={0}
            max={1}
            step={0.01}
            testId="lg-edge-highlight"
            onChange={(value) => updateSettings({ edgeHighlight: value })}
            format={(value) => value.toFixed(2)}
          />
          <SliderRow
            label="Specular strength"
            value={settings.specularStrength}
            min={0}
            max={1}
            step={0.01}
            testId="lg-specular-strength"
            onChange={(value) => updateSettings({ specularStrength: value })}
            format={(value) => value.toFixed(2)}
          />
          <SliderRow
            label="Fresnel power"
            value={settings.fresnelPower}
            min={1}
            max={6}
            step={0.1}
            testId="lg-fresnel-power"
            onChange={(value) => updateSettings({ fresnelPower: value })}
            format={(value) => value.toFixed(1)}
          />
          <SliderRow
            label="Elevation"
            value={settings.elevation}
            min={0}
            max={5}
            step={0.1}
            testId="lg-elevation"
            onChange={(value) => updateSettings({ elevation: value })}
            format={(value) => value.toFixed(1)}
          />
          <SliderRow
            label="Noise opacity"
            value={settings.noiseOpacity}
            min={0}
            max={1}
            step={0.01}
            testId="lg-noise-opacity"
            onChange={(value) => updateSettings({ noiseOpacity: value })}
            format={(value) => value.toFixed(2)}
          />
          <SliderRow
            label="Noise scale"
            value={settings.noiseScale}
            min={0.1}
            max={10}
            step={0.1}
            testId="lg-noise-scale"
            onChange={(value) => updateSettings({ noiseScale: value })}
            format={(value) => value.toFixed(1)}
          />
          <SliderRow
            label="Shell radius"
            value={settings.radiusShell}
            min={0}
            max={64}
            step={1}
            testId="lg-radius-shell"
            onChange={(value) => updateSettings({ radiusShell: value })}
            format={(value) => `${value} px`}
          />
          <SliderRow
            label="Card radius"
            value={settings.radiusCard}
            min={0}
            max={64}
            step={1}
            testId="lg-radius-card"
            onChange={(value) => updateSettings({ radiusCard: value })}
            format={(value) => `${value} px`}
          />
          <SliderRow
            label="Control radius"
            value={settings.radiusControl}
            min={0}
            max={48}
            step={1}
            testId="lg-radius-control"
            onChange={(value) => updateSettings({ radiusControl: value })}
            format={(value) => `${value} px`}
          />
          <SliderRow
            label="Magnification"
            value={settings.magnification}
            min={1}
            max={3}
            step={0.05}
            testId="lg-magnification"
            onChange={(value) => updateSettings({ magnification: value })}
            format={(value) => `${value.toFixed(2)}x`}
          />
          <SelectRow
            label="Refraction mode"
            value={settings.refractionMode}
            testId="lg-refraction-mode"
            options={REFRACTION_MODE_OPTIONS}
            onValueChange={(value) =>
              updateSettings({
                refractionMode: value as LiquidGlassRefractionMode,
              })
            }
          />

          <div className="space-y-1.5">
            <SliderRow
              label="Backdrop luminance"
              value={settings.backdropLuminance ?? 0}
              min={0}
              max={1}
              step={0.05}
              testId="lg-backdrop-luminance"
              onChange={(value) =>
                updateSettings({ backdropLuminance: value })
              }
              format={() =>
                settings.backdropLuminance === null
                  ? "Auto"
                  : settings.backdropLuminance.toFixed(2)
              }
              description="Auto follows appearance; set 0 (dark) to 1 (light) to override."
            />
            {settings.backdropLuminance !== null && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-testid="lg-backdrop-luminance-auto"
                onClick={() => updateSettings({ backdropLuminance: null })}
              >
                Use auto
              </Button>
            )}
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            className="gap-1.5"
            data-testid="lg-reset"
            onClick={resetSettings}
          >
            <RotateCcwIcon className="size-3.5" />
            Reset Liquid Glass
          </Button>
        </div>
      )}
    </div>
  );
};
