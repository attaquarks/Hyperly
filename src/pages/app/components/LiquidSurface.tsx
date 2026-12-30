import type { CSSProperties, ElementType, ReactNode } from "react";
import { LiquidGlass } from "quick-liquid/react";
import { useTheme } from "@/contexts/theme.context";
import {
  resolveGlassConfig,
  useLiquidGlassSettings,
  type LiquidGlassSurface,
} from "@/lib/liquid-glass";
import { cn } from "@/lib/utils";

type LiquidSurfaceProps = {
  as?: "div" | "section" | "nav" | "header" | "footer" | "aside";
  surface?: LiquidGlassSurface;
  /** Hero surfaces opt into Tier-2 true refraction when the setting is on. */
  tier2?: boolean;
  className?: string;
  /** Extra classes applied only to the Tier-2 engine host (e.g. focus rings). */
  tier2ClassName?: string;
  children?: ReactNode;
  style?: CSSProperties;
  "aria-label"?: string;
  "data-testid"?: string;
  "data-tauri-drag-region"?: boolean;
};

/**
 * Hero liquid-glass surface.
 *
 * Tier-1 (default) is a plain semantic element styled by `.lg-surface` CSS
 * tokens. Tier-2 replaces the host with quickLiquid's <LiquidGlass> engine
 * only when the user opted into true SVG refraction; the foreground content is
 * unchanged in both modes.
 */
export const LiquidSurface = ({
  as = "div",
  surface = "card",
  tier2 = true,
  className,
  tier2ClassName,
  children,
  style,
  ...rest
}: LiquidSurfaceProps) => {
  const { settings } = useLiquidGlassSettings();
  // Theme changes alter appearance:"auto" for Tier-2; subscribe so the engine
  // retunes its tint/lighting with the app theme.
  useTheme();
  const active = tier2 && settings.enabled && settings.trueRefraction;
  const surfaceAttr = { "data-lg-surface": surface };

  if (!active) {
    const Tag = as as ElementType;
    return (
      <Tag
        className={className}
        style={style}
        {...surfaceAttr}
        {...rest}
      >
        {children}
      </Tag>
    );
  }

  return (
    <LiquidGlass
      as={as}
      active
      className={cn("lg-tier2-host", className, tier2ClassName)}
      config={resolveGlassConfig(surface)}
      style={style}
      {...surfaceAttr}
      {...rest}
    >
      {children}
    </LiquidGlass>
  );
};
