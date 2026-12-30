import fs from "node:fs";
import path from "node:path";
import {
  focusDashboardWindow,
  focusMainWindow,
} from "../helpers/app.ts";

/**
 * H01 / U03 — Liquid Glass overlay real-app E2E.
 *
 * Covers the Tier-1 CSS liquid-glass material, the live dashboard settings
 * bridge (material / tintOpacity / transparency / appearance), Card vs Pill
 * window + radius shapes, master-off solid fallback, opt-in Tier-2 quickLiquid
 * engine limits (heroes <= 4, no blob/console errors), and the reduced
 * transparency fallback. Finds are exact-label (`main`/`dashboard`) and the
 * after-hook leaves the dashboard on /chats.
 */
const LG_STORAGE_KEY = "hyperly.liquid-glass";
const artifactsDir = process.env.E2E_ARTIFACTS_DIR
  ? path.resolve(process.env.E2E_ARTIFACTS_DIR)
  : path.resolve(import.meta.dirname ?? ".", "..", "artifacts");

const shot = async (name: string): Promise<void> => {
  fs.mkdirSync(artifactsDir, { recursive: true });
  await browser.pause(250);
  await browser.saveScreenshot(path.join(artifactsDir, `${name}.png`));
};

type Rgba = { r: number; g: number; b: number; a: number };

const parseRgba = (value: string): Rgba => {
  const match = value.match(/rgba?\(([^)]+)\)/);
  if (!match) return { r: 0, g: 0, b: 0, a: 0 };
  const parts = match[1]
    .split(/[\s,/]+/)
    .filter(Boolean)
    .map(Number);
  return {
    r: parts[0] ?? 0,
    g: parts[1] ?? 0,
    b: parts[2] ?? 0,
    a: parts.length >= 4 ? parts[3] : 1,
  };
};

const relativeLuminance = ({ r, g, b }: Rgba): number => {
  const channel = (v: number): number => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
};

const contrastRatio = (fg: Rgba, bg: Rgba): number => {
  const a = relativeLuminance(fg);
  const b = relativeLuminance(bg);
  const lighter = Math.max(a, b);
  const darker = Math.min(a, b);
  return (lighter + 0.05) / (darker + 0.05);
};

type LgOverlayState = {
  htmlClass: string;
  hasShell: boolean;
  shellClass: string;
  shellRadius: string;
  shellBgColor: string;
  shellBgImage: string;
  shellBackdropFilter: string;
  dataShape: string;
  dataEnabled: string;
  dataAppearance: string;
  dataMaterial: string;
  sceneCount: number;
  sceneWidth: number;
  sceneHeight: number;
  scenePointerEvents: string;
  sceneOpacity: string;
  sceneBgColor: string;
  sceneBgImage: string;
  surfaceCount: number;
  surfaceBackdropFilter: string;
  surfaceBgColor: string;
  footerText: string;
  overlayHasSettingsPanel: boolean;
  tier2Hosts: number;
  tier2HostsWithoutHero: number;
  heroHosts: number;
  qlLenses: number;
  qlLayers: number;
  qlLensBackdropFilter: string;
  qlTintBgColor: string;
  svgFilters: number;
  displacements: number;
  feImageHrefs: string[];
  qlEngineCount: number;
  qlMapErrors: string[];
  activeTabColor: string;
  activeTabOpacity: string;
  activeTabBgColor: string;
  activeTabBgImage: string;
  vars: Record<string, string>;
  innerWidth: number;
  innerHeight: number;
  timeOrigin: number;
};

const readOverlayState = (): Promise<LgOverlayState | null> =>
  browser.execute(() => {
    const shell = document.querySelector<HTMLElement>(".hyperly-overlay-shell");
    if (!shell) return null;
    const scene = document.querySelector<HTMLElement>(".hyperly-liquid-scene");
    const rootStyle = getComputedStyle(document.documentElement);
    const readVar = (name: string): string =>
      rootStyle.getPropertyValue(name).trim();
    const rect = scene ? scene.getBoundingClientRect() : null;
    const sceneStyle = scene ? getComputedStyle(scene) : null;
    const shellStyle = getComputedStyle(shell);
    const firstSurface = document.querySelector<HTMLElement>(
      ".lg-surface:not(.lg-shell):not(.lg-surface--bar):not(.lg-surface--footer)"
    );
    const firstSurfaceStyle = firstSurface ? getComputedStyle(firstSurface) : null;
    const firstLens = document.querySelector<HTMLElement>(".ql-lens");
    const firstTint = document.querySelector<HTMLElement>(".ql-tint");
    const tier2 = Array.from(document.querySelectorAll<HTMLElement>(".lg-tier2-host"));
    const feImages = Array.from(document.querySelectorAll("svg filter feImage"));
    const activeTab = document.querySelector<HTMLElement>(".hyperly-tab-active");
    const activeTabStyle = activeTab ? getComputedStyle(activeTab) : null;
    const qlMetrics = (
      globalThis as unknown as {
        __QUICK_LIQUID__?: {
          metrics?: () => {
            engineCount?: number;
            engines?: Array<{ mapError?: string | null }>;
          };
        };
      }
    ).__QUICK_LIQUID__?.metrics?.();
    const qlEngines = qlMetrics?.engines ?? [];
    return {
      htmlClass: document.documentElement.className,
      hasShell: true,
      shellClass: shell.className,
      shellRadius: shellStyle.borderTopLeftRadius,
      shellBgColor: shellStyle.backgroundColor,
      shellBgImage: shellStyle.backgroundImage,
      shellBackdropFilter: shellStyle.backdropFilter,
      dataShape: shell.getAttribute("data-liquid-glass") ?? "",
      dataEnabled: shell.getAttribute("data-lg-enabled") ?? "",
      dataAppearance: shell.getAttribute("data-lg-appearance") ?? "",
      dataMaterial: shell.getAttribute("data-lg-material") ?? "",
      sceneCount: document.querySelectorAll(".hyperly-liquid-scene").length,
      sceneWidth: rect ? rect.width : 0,
      sceneHeight: rect ? rect.height : 0,
      scenePointerEvents: sceneStyle ? sceneStyle.pointerEvents : "",
      sceneOpacity: sceneStyle ? sceneStyle.opacity : "",
      sceneBgColor: sceneStyle ? sceneStyle.backgroundColor : "",
      sceneBgImage: sceneStyle ? sceneStyle.backgroundImage : "",
      surfaceCount: document.querySelectorAll(".lg-surface").length,
      surfaceBackdropFilter: firstSurfaceStyle
        ? firstSurfaceStyle.backdropFilter
        : "",
      surfaceBgColor: firstSurfaceStyle ? firstSurfaceStyle.backgroundColor : "",
      footerText:
        document.querySelector(".hyperly-overlay-footer")?.textContent ?? "",
      overlayHasSettingsPanel: !!document.querySelector("#liquid-glass-settings"),
      tier2Hosts: tier2.length,
      tier2HostsWithoutHero: tier2.filter(
        (el) => !el.classList.contains("lg-hero")
      ).length,
      heroHosts: document.querySelectorAll(".lg-hero").length,
      qlLenses: document.querySelectorAll(".ql-lens").length,
      qlLayers: document.querySelectorAll(
        ".ql-lens, .ql-tint, .ql-sheen, .ql-rim"
      ).length,
      qlLensBackdropFilter: firstLens
        ? getComputedStyle(firstLens).backdropFilter
        : "",
      qlTintBgColor: firstTint ? getComputedStyle(firstTint).backgroundColor : "",
      svgFilters: document.querySelectorAll("svg filter").length,
      displacements: document.querySelectorAll("feDisplacementMap").length,
      feImageHrefs: feImages
        .map((node) => node.getAttribute("href") ?? "")
        .filter(Boolean)
        .slice(0, 6),
      qlEngineCount: qlMetrics?.engineCount ?? qlEngines.length,
      qlMapErrors: qlEngines
        .map((engine) => engine.mapError)
        .filter((error): error is string => !!error),
      activeTabColor: activeTabStyle ? activeTabStyle.color : "",
      activeTabOpacity: activeTabStyle ? activeTabStyle.opacity : "0",
      activeTabBgColor: activeTabStyle ? activeTabStyle.backgroundColor : "",
      activeTabBgImage: activeTabStyle ? activeTabStyle.backgroundImage : "",
      vars: {
        enabled: readVar("--lg-enabled"),
        appearance: readVar("--lg-appearance"),
        material: readVar("--lg-material"),
        shape: readVar("--lg-shape"),
        blur: readVar("--lg-blur"),
        tint: readVar("--lg-tint"),
        tintOpacity: readVar("--lg-tint-opacity"),
        refraction: readVar("--lg-refraction"),
        radiusShell: readVar("--lg-radius-shell"),
        radiusCard: readVar("--lg-radius-card"),
        radiusControl: readVar("--lg-radius-control"),
        trueRefraction: readVar("--lg-true-refraction"),
        opacity: readVar("--opacity"),
      },
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      timeOrigin: performance.timeOrigin,
    };
  }) as Promise<LgOverlayState | null>;

const waitForOverlayState = async (
  predicate: (state: LgOverlayState) => boolean,
  timeoutMsg: string,
  timeout = 15_000
): Promise<LgOverlayState> => {
  let latest: LgOverlayState | null = null;
  await browser.waitUntil(
    async () => {
      latest = await readOverlayState();
      return !!latest && predicate(latest);
    },
    { timeout, timeoutMsg }
  );
  if (!latest) throw new Error(timeoutMsg);
  return latest;
};

const dispatchStorage = async (
  entries: Record<string, string | null>,
  eventFallbacks: Record<string, string> = {}
): Promise<void> => {
  await browser.execute(
    (
      items: Record<string, string | null>,
      fallbacks: Record<string, string>
    ) => {
      for (const [key, value] of Object.entries(items)) {
        if (value === null) window.localStorage.removeItem(key);
        else window.localStorage.setItem(key, value);
      }
      // Emit events only after every key is stored so a listener that reads
      // related legacy keys (U01 migration) sees the final state.
      for (const [key, value] of Object.entries(items)) {
        window.dispatchEvent(
          new StorageEvent("storage", {
            key,
            newValue:
              value === null ? (fallbacks[key] ?? null) : value,
          })
        );
      }
    },
    entries,
    eventFallbacks
  );
};

const setStorageBoth = async (
  entries: Record<string, string | null>
): Promise<void> => {
  await focusMainWindow();
  await dispatchStorage(entries);
  await focusDashboardWindow();
  await dispatchStorage(entries);
  await focusMainWindow();
};

const resetLiquidGlassPrefs = async (): Promise<void> => {
  await setStorageBoth({
    [LG_STORAGE_KEY]: null,
    // Neutralize legacy migration inputs so the U03 defaults are deterministic.
    customizable: null,
    overlay_size: null,
    theme: "dark",
    transparency: "10",
  });
};

const openDashboardSettings = async (): Promise<void> => {
  await focusDashboardWindow();
  const nav = await $(
    '//button[contains(normalize-space(.), "App Settings")]'
  );
  await nav.waitForExist({ timeout: 30_000 });
  await nav.click();
  await $("#liquid-glass-settings").waitForExist({ timeout: 20_000 });
  await $("#theme").waitForExist({ timeout: 20_000 });
};

const readLgSettings = async (): Promise<Record<string, unknown> | null> =>
  browser.execute((key: string) => {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return null;
    }
  }, LG_STORAGE_KEY);

const waitForLgSetting = async (
  predicate: (settings: Record<string, unknown>) => boolean,
  timeoutMsg: string
): Promise<void> => {
  await browser.waitUntil(
    async () => {
      const current = await readLgSettings();
      return !!current && predicate(current);
    },
    { timeout: 10_000, timeoutMsg }
  );
};

const setSwitch = async (testId: string, checked: boolean): Promise<void> => {
  const control = await $(`[data-testid="${testId}"]`);
  await control.waitForExist({ timeout: 15_000 });
  const isChecked = async (): Promise<boolean> =>
    (await control.getAttribute("aria-checked")) === "true";
  if ((await isChecked()) !== checked) await control.click();
  await browser.waitUntil(async () => (await isChecked()) === checked, {
    timeout: 10_000,
    timeoutMsg: `switch ${testId} did not become ${checked}`,
  });
};

const chooseSelect = async (testId: string, optionText: string): Promise<void> => {
  const trigger = await $(`[data-testid="${testId}"]`);
  await trigger.waitForExist({ timeout: 15_000 });
  await trigger.click();
  const option = await $(
    `//*[@role="option" and contains(normalize-space(.), "${optionText}")]`
  );
  await option.waitForExist({ timeout: 10_000 });
  await option.click();
  await browser.pause(200);
};

const nudgeSlider = async (
  thumbSelector: string,
  key: string,
  times: number,
  waitForValueChange?: () => Promise<boolean>
): Promise<number> => {
  const thumb = await $(thumbSelector);
  await thumb.waitForExist({ timeout: 15_000 });
  const before = Number(await thumb.getAttribute("aria-valuenow"));
  await thumb.click();
  for (let i = 0; i < times; i += 1) await browser.keys([key]);
  if (waitForValueChange) {
    await browser.waitUntil(waitForValueChange, {
      timeout: 10_000,
      timeoutMsg: `slider ${thumbSelector} did not change via ${key}`,
    });
  }
  const after = Number(await thumb.getAttribute("aria-valuenow"));
  expect(Number.isFinite(before) && Number.isFinite(after)).toBe(true);
  expect(after).not.toBe(before);
  return after;
};

describe("Overlay Liquid Glass (U03)", () => {
  const original: Record<string, string | null> = {};

  before(async () => {
    await focusMainWindow();
    const captured = (await browser.execute((keys: string[]) => {
      const out: Record<string, string | null> = {};
      for (const key of keys) out[key] = window.localStorage.getItem(key);
      return out;
    }, [LG_STORAGE_KEY, "theme", "transparency", "customizable", "overlay_size"])) as Record<
      string,
      string | null
    >;
    Object.assign(original, captured);
  });

  after(async () => {
    try {
      const restore = { ...original };
      await focusMainWindow();
      await browser.execute(() => {
        const w = window as unknown as {
          __lgOrigMatchMedia?: typeof window.matchMedia;
          __lgOrigConsoleError?: typeof console.error;
        };
        if (w.__lgOrigMatchMedia) window.matchMedia = w.__lgOrigMatchMedia;
        if (w.__lgOrigConsoleError) console.error = w.__lgOrigConsoleError;
      });
      await dispatchStorage(restore, { theme: "system", transparency: "10" });
      await focusDashboardWindow();
      await dispatchStorage(restore, { theme: "system", transparency: "10" });
    } catch {
      // Best-effort state restore; the failing test reports its own error.
    }
    await focusDashboardWindow();
    const chatsNav = await $(
      '//button[contains(normalize-space(.), "Chats")]'
    );
    await chatsNav.waitForExist({ timeout: 30_000 });
    await chatsNav.click();
    await browser.waitUntil(
      async () => String(await browser.getUrl()).includes("/chats"),
      {
        timeout: 15_000,
        timeoutMsg: "dashboard did not return to /chats after liquid-glass",
      }
    );
  });

  it("renders Tier-1 liquid glass and applies live dashboard settings changes", async () => {
    await resetLiquidGlassPrefs();

    const initial = await waitForOverlayState(
      (s) =>
        s.dataShape === "card" &&
        s.vars.enabled === "1" &&
        s.htmlClass.includes("dark") &&
        s.sceneCount === 1 &&
        s.sceneWidth > 0 &&
        s.sceneHeight > 0 &&
        s.vars.material === "regular" &&
        s.vars.trueRefraction === "0",
      "initial Tier-1 liquid-glass overlay did not settle"
    );
    expect(initial.hasShell).toBe(true);
    expect(initial.shellClass).toContain("liquid-glass-shell");
    expect(initial.shellClass).toContain("lg-surface");
    expect(initial.scenePointerEvents).toBe("none");
    expect(Number(initial.sceneOpacity)).toBeGreaterThan(0);
    expect(initial.sceneBgImage).toContain("gradient");
    expect(initial.vars.tintOpacity).toBe("0.09");
    expect(parseFloat(initial.vars.radiusShell)).toBeGreaterThan(0);
    expect(initial.surfaceCount).toBeGreaterThan(0);
    expect(initial.surfaceBackdropFilter).toContain("blur(");
    expect(initial.footerText).toContain("Hide");
    expect(initial.footerText).not.toMatch(/Overlay size|Wide|Tall/);
    expect(initial.overlayHasSettingsPanel).toBe(false);
    // Tier-2 defaults: off, no quickLiquid layers/SVG filters.
    expect(initial.qlLenses).toBe(0);
    expect(initial.qlLayers).toBe(0);
    expect(initial.qlEngineCount).toBe(0);
    expect(initial.svgFilters).toBe(0);
    expect(initial.displacements).toBe(0);
    const timeOrigin = initial.timeOrigin;

    await openDashboardSettings();
    expect(
      await (await $('[data-testid="lg-enabled"]')).getAttribute("aria-checked")
    ).toBe("true");
    expect(
      await (
        await $('[data-testid="lg-true-refraction"]')
      ).getAttribute("aria-checked")
    ).toBe("false");
    expect(
      await (
        await $('[data-testid="lg-cursor-lighting"]')
      ).getAttribute("aria-checked")
    ).toBe("false");
    expect(
      await (
        await $('[data-testid="lg-respect-preferences"]')
      ).getAttribute("aria-checked")
    ).toBe("true");
    expect(
      await (await $('[data-testid="lg-quality"]')).getText()
    ).toContain("Medium");
    expect(
      await (await $('[data-testid="lg-shape-card"]')).getAttribute(
        "aria-pressed"
      )
    ).toBe("true");

    // Material preset change (thick: blur 22, tintOpacity 0.13).
    await (await $('[data-testid="lg-material-thick"]')).click();
    await waitForLgSetting(
      (s) => s.material === "thick",
      "material preset did not persist"
    );
    await focusMainWindow();
    const afterMaterial = await waitForOverlayState(
      (s) =>
        s.vars.material === "thick" &&
        s.dataMaterial === "thick" &&
        s.vars.blur === "22" &&
        s.vars.tintOpacity === "0.13",
      "material change did not apply live on the overlay"
    );
    expect(afterMaterial.timeOrigin).toBe(timeOrigin);

    // Tint opacity slider moves live.
    await openDashboardSettings();
    await nudgeSlider(
      '[data-testid="lg-tint-opacity"] [role="slider"]',
      "ArrowRight",
      5,
      async () => {
        const settings = await readLgSettings();
        return Number(settings?.tintOpacity ?? 0) > 0.13;
      }
    );
    await waitForLgSetting(
      (s) => Number(s.tintOpacity) > 0.13,
      "tintOpacity did not persist"
    );
    await focusMainWindow();
    const afterTint = await waitForOverlayState(
      (s) =>
        Number(s.vars.tintOpacity) > 0.13 &&
        s.shellBgColor !== afterMaterial.shellBgColor,
      "tintOpacity change did not update the shell surface"
    );
    expect(afterTint.timeOrigin).toBe(timeOrigin);

    // Theme transparency slider scales --opacity and the glass layers live.
    await openDashboardSettings();
    const opacityBefore = afterTint.vars.opacity;
    await nudgeSlider(
      '#theme [role="slider"]',
      "ArrowRight",
      6,
      async () =>
        Number(
          await browser.execute(() =>
            window.localStorage.getItem("transparency")
          )
        ) > 10
    );
    await focusMainWindow();
    const afterTransparency = await waitForOverlayState(
      (s) =>
        s.vars.opacity !== opacityBefore &&
        Number(s.sceneOpacity) < Number(afterTint.sceneOpacity),
      "transparency change did not update --opacity/scene opacity"
    );
    expect(afterTransparency.timeOrigin).toBe(timeOrigin);

    // Appearance select changes the scene/meta live.
    await openDashboardSettings();
    await chooseSelect("lg-appearance", "Light");
    await waitForLgSetting(
      (s) => s.appearance === "light",
      "appearance did not persist"
    );
    await focusMainWindow();
    const afterAppearance = await waitForOverlayState(
      (s) =>
        s.vars.appearance === "light" &&
        s.dataAppearance === "light" &&
        s.sceneBgImage !== afterTransparency.sceneBgImage,
      "appearance change did not restyle the scene live"
    );
    expect(afterAppearance.timeOrigin).toBe(timeOrigin);
  });

  it("switches Card and Pill shapes from dashboard Settings with window size, radius and screenshots", async () => {
    await resetLiquidGlassPrefs();

    const card = await waitForOverlayState(
      (s) =>
        s.dataShape === "card" &&
        s.htmlClass.includes("dark") &&
        Math.abs(s.innerWidth - 760) <= 2 &&
        Math.abs(s.innerHeight - 560) <= 2 &&
        parseFloat(s.shellRadius) > 0 &&
        s.sceneHeight > 500,
      "Card shape did not size the overlay to 760x560"
    );
    expect(parseFloat(card.shellRadius)).toBeGreaterThan(0);
    await shot("liquid-card-dark");

    await openDashboardSettings();
    await (await $('[data-testid="lg-shape-pill"]')).click();
    await waitForLgSetting((s) => s.shape === "pill", "shape did not persist");
    await focusMainWindow();
    const pillDark = await waitForOverlayState(
      (s) =>
        s.dataShape === "pill" &&
        s.htmlClass.includes("dark") &&
        Math.abs(s.innerWidth - 520) <= 2 &&
        Math.abs(s.innerHeight - 760) <= 2 &&
        parseFloat(s.shellRadius) > parseFloat(card.shellRadius) &&
        s.sceneWidth > 0 &&
        s.sceneHeight > 700,
      "Pill shape did not size the overlay to 520x760"
    );
    expect(parseFloat(pillDark.shellRadius)).toBeGreaterThan(
      parseFloat(card.shellRadius)
    );
    expect(pillDark.sceneWidth).toBeGreaterThan(0);
    expect(pillDark.sceneHeight).toBeGreaterThan(700);
    await shot("liquid-pill-dark");

    await setStorageBoth({ theme: "light" });
    const pillLight = await waitForOverlayState(
      (s) =>
        s.dataShape === "pill" &&
        s.htmlClass.includes("light") &&
        Math.abs(s.innerWidth - 520) <= 2 &&
        Math.abs(s.innerHeight - 760) <= 2 &&
        parseFloat(s.shellRadius) > parseFloat(card.shellRadius) &&
        s.shellBgColor !== pillDark.shellBgColor,
      "Pill shape did not follow the light theme"
    );
    expect(pillLight.sceneBgImage).toContain("gradient");
    expect(pillLight.shellBgColor).not.toBe(pillDark.shellBgColor);
    await shot("liquid-pill-light");

    await openDashboardSettings();
    await (await $('[data-testid="lg-shape-card"]')).click();
    await waitForLgSetting((s) => s.shape === "card", "shape did not persist");
    await focusMainWindow();
    const cardLight = await waitForOverlayState(
      (s) =>
        s.dataShape === "card" &&
        s.htmlClass.includes("light") &&
        Math.abs(s.innerWidth - 760) <= 2 &&
        Math.abs(s.innerHeight - 560) <= 2 &&
        parseFloat(s.shellRadius) < parseFloat(pillDark.shellRadius) &&
        s.sceneHeight < 600,
      "Card shape did not return after switching back from Pill"
    );
    expect(parseFloat(cardLight.shellRadius)).toBeLessThan(
      parseFloat(pillDark.shellRadius)
    );
    await shot("liquid-card-light");
  });

  it("falls back to the solid surface when the master switch is off", async () => {
    await resetLiquidGlassPrefs();
    const on = await waitForOverlayState(
      (s) =>
        s.dataEnabled === "true" &&
        s.vars.enabled === "1" &&
        Number(s.sceneOpacity) > 0,
      "liquid glass did not start enabled"
    );

    await openDashboardSettings();
    await setSwitch("lg-enabled", false);
    await waitForLgSetting(
      (s) => s.enabled === false,
      "master switch did not persist off"
    );
    await focusMainWindow();
    const off = await waitForOverlayState(
      (s) =>
        s.dataEnabled === "false" &&
        s.vars.enabled === "0" &&
        s.sceneOpacity === "0" &&
        parseRgba(s.shellBgColor).a >= 0.9 &&
        parseRgba(s.surfaceBgColor).a >= 0.9 &&
        parseRgba(s.activeTabBgColor).a >= 0.9 &&
        s.activeTabBgImage === "none",
      "master-off solid fallback did not settle"
    );
    expect(off.sceneOpacity).toBe("0");
    expect(off.sceneBgImage).toBeDefined();
    expect(off.shellBgColor).not.toBe(on.shellBgColor);
    // Master-off fallback is opaque + legible, not a transparent hole.
    expect(parseRgba(off.shellBgColor).a).toBeGreaterThanOrEqual(0.9);
    expect(parseRgba(off.surfaceBgColor).a).toBeGreaterThanOrEqual(0.9);
    expect(relativeLuminance(parseRgba(off.shellBgColor))).toBeLessThan(0.2);
    const activeTabColor = parseRgba(off.activeTabColor);
    expect(activeTabColor.a).toBeGreaterThanOrEqual(0.9);
    expect(parseFloat(off.activeTabOpacity)).toBeGreaterThanOrEqual(0.9);
    const activeTabBg = parseRgba(off.activeTabBgColor);
    expect(activeTabBg.a).toBeGreaterThanOrEqual(0.9);
    expect(off.activeTabBgImage).toBe("none");
    expect(contrastRatio(activeTabColor, activeTabBg)).toBeGreaterThanOrEqual(
      4.5
    );
    expect(
      contrastRatio(activeTabColor, parseRgba(off.shellBgColor))
    ).toBeGreaterThanOrEqual(4.5);
    expect(off.footerText).toContain("Hide");
    await shot("liquid-off-dark");

    await setStorageBoth({ theme: "light" });
    const offLight = await waitForOverlayState(
      (s) =>
        s.dataEnabled === "false" &&
        s.vars.enabled === "0" &&
        s.htmlClass.includes("light") &&
        s.sceneOpacity === "0" &&
        parseRgba(s.shellBgColor).a >= 0.9 &&
        parseRgba(s.surfaceBgColor).a >= 0.9 &&
        parseRgba(s.activeTabBgColor).a >= 0.9 &&
        s.activeTabBgImage === "none",
      "master-off light solid fallback did not settle"
    );
    expect(offLight.sceneOpacity).toBe("0");
    expect(parseRgba(offLight.shellBgColor).a).toBeGreaterThanOrEqual(0.9);
    expect(parseRgba(offLight.surfaceBgColor).a).toBeGreaterThanOrEqual(0.9);
    expect(offLight.shellBgColor).not.toBe(off.shellBgColor);
    expect(relativeLuminance(parseRgba(offLight.shellBgColor))).toBeGreaterThan(
      0.8
    );
    const lightTabColor = parseRgba(offLight.activeTabColor);
    expect(lightTabColor.a).toBeGreaterThanOrEqual(0.9);
    expect(parseFloat(offLight.activeTabOpacity)).toBeGreaterThanOrEqual(0.9);
    const lightTabBg = parseRgba(offLight.activeTabBgColor);
    expect(lightTabBg.a).toBeGreaterThanOrEqual(0.9);
    expect(offLight.activeTabBgImage).toBe("none");
    expect(contrastRatio(lightTabColor, lightTabBg)).toBeGreaterThanOrEqual(
      4.5
    );
    expect(
      contrastRatio(lightTabColor, parseRgba(offLight.shellBgColor))
    ).toBeGreaterThanOrEqual(4.5);
    expect(offLight.footerText).toContain("Hide");
    await shot("liquid-off-light");
  });

  it("mounts Tier-2 quickLiquid engines only when opted in (heroes <=4, no errors) and honors reduced transparency", async () => {
    await resetLiquidGlassPrefs();
    await focusMainWindow();
    await waitForOverlayState(
      (s) =>
        s.dataShape === "card" &&
        s.vars.trueRefraction === "0" &&
        s.tier2Hosts === 0 &&
        s.qlLayers === 0 &&
        s.svgFilters === 0,
      "Tier-2 must be off by default"
    );

    await browser.execute(() => {
      const w = window as unknown as {
        __lgTestErrors?: string[];
        __lgOrigConsoleError?: typeof console.error;
      };
      if (!w.__lgTestErrors) {
        w.__lgTestErrors = [];
        window.addEventListener("error", (event) => {
          w.__lgTestErrors?.push(`error:${event.message}`);
        });
        window.addEventListener("unhandledrejection", (event) => {
          w.__lgTestErrors?.push(`rejection:${String(event.reason)}`);
        });
        const originalConsoleError = console.error.bind(console);
        w.__lgOrigConsoleError = originalConsoleError;
        console.error = (...args: unknown[]) => {
          w.__lgTestErrors?.push(`console:${args.map(String).join(" ")}`);
          originalConsoleError(...args);
        };
      }
    });

    await openDashboardSettings();
    await setSwitch("lg-true-refraction", true);
    await waitForLgSetting(
      (s) => s.trueRefraction === true,
      "trueRefraction did not persist"
    );
    await focusMainWindow();
    const optics = await waitForOverlayState(
      (s) =>
        s.vars.trueRefraction === "1" &&
        s.tier2Hosts > 0 &&
        s.tier2Hosts <= 4 &&
        s.heroHosts >= s.tier2Hosts &&
        s.qlLenses > 0 &&
        s.qlLenses <= 4 &&
        s.qlEngineCount > 0 &&
        s.qlEngineCount <= 4 &&
        s.qlEngineCount === s.tier2Hosts &&
        s.qlMapErrors.length === 0 &&
        s.svgFilters > 0 &&
        s.displacements > 0,
      "Tier-2 quickLiquid engine layers/SVG filter did not mount on hero surfaces",
      25_000
    );
    expect(optics.tier2HostsWithoutHero).toBe(0);
    expect(optics.tier2Hosts).toBeLessThanOrEqual(4);
    expect(optics.qlEngineCount).toBe(optics.tier2Hosts);
    expect(optics.qlEngineCount).toBeLessThanOrEqual(4);
    expect(optics.qlLayers).toBeGreaterThanOrEqual(optics.tier2Hosts * 4);
    expect(optics.qlMapErrors).toEqual([]);
    expect(optics.qlLensBackdropFilter).toContain("url(");
    expect(optics.feImageHrefs.length).toBeGreaterThan(0);
    for (const href of optics.feImageHrefs) {
      expect(href.startsWith("blob:") || href.startsWith("data:image")).toBe(
        true
      );
    }
    const errors = (await browser.execute(
      () =>
        (window as unknown as { __lgTestErrors?: string[] }).__lgTestErrors ??
        []
    )) as string[];
    expect(errors).toEqual([]);
    expect(
      errors.filter((line) =>
        /quickliquid|quickLiquid|\bql\b|blob|Unable to encode|feImage|refraction map|mapError|rasterize/i.test(
          line
        )
      )
    ).toEqual([]);
    await shot("liquid-optics-on-card-dark");

    // Reduced transparency: remount with the preference emulated so the
    // quickLiquid engine must skip the SVG lens while keeping content legible.
    await browser.execute(() => {
      const w = window as unknown as {
        __lgOrigMatchMedia?: typeof window.matchMedia;
      };
      if (!w.__lgOrigMatchMedia) {
        w.__lgOrigMatchMedia = window.matchMedia.bind(window);
      }
      const original = w.__lgOrigMatchMedia;
      window.matchMedia = ((query: string) => {
        if (query.includes("prefers-reduced-transparency")) {
          return {
            matches: true,
            media: query,
            onchange: null,
            addListener: () => {},
            removeListener: () => {},
            addEventListener: () => {},
            removeEventListener: () => {},
            dispatchEvent: () => false,
          } as unknown as MediaQueryList;
        }
        return original(query);
      }) as typeof window.matchMedia;
    });
    await openDashboardSettings();
    await setSwitch("lg-enabled", false);
    await waitForLgSetting(
      (s) => s.enabled === false,
      "master switch did not turn off for reduced-transparency remount"
    );
    await setSwitch("lg-enabled", true);
    await waitForLgSetting(
      (s) => s.enabled === true,
      "master switch did not turn on for reduced-transparency remount"
    );
    await focusMainWindow();
    const reduced = await waitForOverlayState(
      (s) =>
        s.tier2Hosts > 0 &&
        s.tier2Hosts <= 4 &&
        s.qlLenses > 0 &&
        s.svgFilters === 0 &&
        s.displacements === 0 &&
        !s.qlLensBackdropFilter.includes("url("),
      "reduced transparency did not fall back to the CSS lens",
      25_000
    );
    expect(reduced.tier2Hosts).toBeLessThanOrEqual(4);
    await browser.execute(() => {
      const w = window as unknown as {
        __lgOrigMatchMedia?: typeof window.matchMedia;
      };
      if (w.__lgOrigMatchMedia) window.matchMedia = w.__lgOrigMatchMedia;
    });
    // Leave Tier-2 off so later specs (and the after-hook restore) never keep
    // engines mounted against the temporarily overridden prefers media query.
    await openDashboardSettings();
    await setSwitch("lg-true-refraction", false);
    await waitForLgSetting(
      (s) => s.trueRefraction === false,
      "trueRefraction did not turn back off after the reduced-transparency check"
    );
  });
});
