import path from "node:path";
import fs from "node:fs";
import { focusDashboardWindow } from "../helpers/app.ts";

/**
 * Overlay Liquid Glass E2E (U02 minimal adaptation; U03 owns the final rewrite).
 *
 * Verifies the painted scene, --lg-* surface styling, the dashboard Settings
 * master switch/shape/true-refraction opt-in, and transparency live sync.
 */
const artifactsDir = process.env.E2E_ARTIFACTS_DIR
  ? path.resolve(process.env.E2E_ARTIFACTS_DIR)
  : path.resolve(import.meta.dirname ?? ".", "..", "artifacts");

const shot = async (name: string): Promise<void> => {
  fs.mkdirSync(artifactsDir, { recursive: true });
  await browser.saveScreenshot(path.join(artifactsDir, `${name}.png`));
};

const STORAGE_KEY = "hyperly.liquid-glass";

type Prefs = {
  theme?: "dark" | "light";
  transparency?: number;
  liquid?: Record<string, unknown>;
};

type OverlayState = {
  htmlClass: string;
  shellClasses: string;
  shape: string;
  enabled: string;
  appearance: string;
  sceneCount: number;
  sceneWidth: number;
  sceneHeight: number;
  scenePointerEvents: string;
  sceneBackgroundImage: string;
  sceneOpacity: number;
  shellBackgroundColor: string;
  shellAlpha: number;
  composerBackdropFilter: string;
  qlContentCount: number;
  footerHasSizeMenu: boolean;
};

const focusOverlayWindow = async (): Promise<string> => {
  for (const handle of await browser.getWindowHandles()) {
    await browser.switchToWindow(handle);
    const isOverlay = await browser.execute(
      () => !!document.querySelector(".hyperly-overlay-shell")
    );
    if (isOverlay) return handle;
  }
  throw new Error("main overlay window (.hyperly-overlay-shell) not found");
};

const openDashboardSettings = async (): Promise<void> => {
  await focusDashboardWindow();
  const nav = await $(
    '//button[contains(normalize-space(.), "App Settings")]'
  );
  await nav.waitForExist({ timeout: 30_000 });
  await nav.click();
  await $("#liquid-glass-settings").waitForExist({ timeout: 20_000 });
  await $(
    '#liquid-glass-settings [data-testid="lg-enabled"]'
  ).waitForExist({ timeout: 10_000 });
};

const applyPrefs = async (prefs: Prefs): Promise<void> => {
  await browser.execute((p) => {
    if (p.theme) {
      localStorage.setItem("theme", p.theme);
      window.dispatchEvent(
        new StorageEvent("storage", { key: "theme", newValue: p.theme })
      );
    }
    if (typeof p.transparency === "number") {
      const value = String(p.transparency);
      localStorage.setItem("transparency", value);
      window.dispatchEvent(
        new StorageEvent("storage", { key: "transparency", newValue: value })
      );
    }
    if (p.liquid) {
      const raw = localStorage.getItem("hyperly.liquid-glass");
      let current: Record<string, unknown> = {};
      try {
        current = raw ? JSON.parse(raw) : {};
      } catch {
        current = {};
      }
      const next = JSON.stringify({ ...current, ...p.liquid });
      localStorage.setItem("hyperly.liquid-glass", next);
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: "hyperly.liquid-glass",
          newValue: next,
        })
      );
    }
  }, prefs);
};

const readOverlayState = (): Promise<OverlayState | null> =>
  browser.execute(() => {
    const shell = document.querySelector(".hyperly-overlay-shell") as
      | HTMLElement
      | null;
    const scene = document.querySelector(".hyperly-liquid-scene") as
      | HTMLElement
      | null;
    const composer = document.querySelector(".hyperly-composer") as
      | HTMLElement
      | null;
    if (!shell || !scene || !composer) return null;
    const shellStyle = getComputedStyle(shell);
    const sceneStyle = getComputedStyle(scene);
    const alphaOf = (value: string): number => {
      const rgb = value.match(/rgba?\(([^)]+)\)/);
      if (rgb) {
        const parts = rgb[1].split(/[,\s/]+/).filter(Boolean);
        return parts.length >= 4 ? Number(parts[3]) : 1;
      }
      const slash = value.match(/\/\s*([0-9.]+)\s*\)/);
      return slash ? Number(slash[1]) : 1;
    };
    const rect = scene.getBoundingClientRect();
    const footer = document.querySelector(".hyperly-overlay-footer");
    return {
      htmlClass: document.documentElement.className,
      shellClasses: shell.className,
      shape: shell.getAttribute("data-liquid-glass") ?? "",
      enabled: shell.getAttribute("data-lg-enabled") ?? "",
      appearance: shell.getAttribute("data-lg-appearance") ?? "",
      sceneCount: document.querySelectorAll(".hyperly-liquid-scene").length,
      sceneWidth: rect.width,
      sceneHeight: rect.height,
      scenePointerEvents: sceneStyle.pointerEvents,
      sceneBackgroundImage: sceneStyle.backgroundImage,
      sceneOpacity: Number(sceneStyle.opacity),
      shellBackgroundColor: shellStyle.backgroundColor,
      shellAlpha: alphaOf(shellStyle.backgroundColor),
      composerBackdropFilter: getComputedStyle(composer).backdropFilter,
      qlContentCount: document.querySelectorAll(".ql-content").length,
      footerHasSizeMenu: Boolean(
        footer?.querySelector('[title="Overlay size"]')
      ),
    };
  }) as Promise<OverlayState | null>;

const waitForOverlayState = async (
  predicate: (state: OverlayState) => boolean,
  timeoutMsg: string
): Promise<OverlayState> => {
  let latest: OverlayState | null = null;
  await browser.waitUntil(
    async () => {
      latest = await readOverlayState();
      return !!latest && predicate(latest);
    },
    { timeout: 15_000, timeoutMsg }
  );
  if (!latest) throw new Error(timeoutMsg);
  return latest;
};

describe("Overlay Liquid Glass material (U02)", () => {
  const original: Record<string, string | null> = {};

  before(async () => {
    await focusOverlayWindow();
    const stored = await browser.execute(
      (key: string) => ({
        theme: localStorage.getItem("theme"),
        transparency: localStorage.getItem("transparency"),
        liquid: localStorage.getItem(key),
      }),
      STORAGE_KEY
    );
    original.theme = stored.theme as string | null;
    original.transparency = stored.transparency as string | null;
    original.liquid = stored.liquid as string | null;
  });

  after(async () => {
    try {
      await focusOverlayWindow();
      await browser.execute((o) => {
        const restore = (key: string, value: string | null) => {
          if (value === null) localStorage.removeItem(key);
          else localStorage.setItem(key, value);
          window.dispatchEvent(
            new StorageEvent("storage", {
              key,
              newValue: value ?? "",
            })
          );
        };
        restore("theme", o.theme);
        restore("transparency", o.transparency);
        restore("hyperly.liquid-glass", o.liquid);
      }, original);
    } catch {
      // Best-effort cleanup; the failing test reports its own error.
    }
    try {
      await focusDashboardWindow();
      const chatsNav = await $(
        '//button[contains(normalize-space(.), "Chats")]'
      );
      if (await chatsNav.isExisting()) {
        await chatsNav.click();
        await browser.pause(400);
      }
    } catch {
      // Best-effort cleanup; a failure here is reported by the failing test.
    }
  });

  it("renders the painted scene and glass surfaces in dark/light, with disabled fallback and Card/Pill shapes", async () => {
    await focusOverlayWindow();
    await applyPrefs({
      theme: "dark",
      transparency: 10,
      liquid: {
        enabled: true,
        appearance: "auto",
        shape: "card",
        trueRefraction: false,
      },
    });
    const onDark = await waitForOverlayState(
      (s) =>
        s.htmlClass.includes("dark") &&
        s.enabled === "true" &&
        s.shellClasses.includes("liquid-glass-shell") &&
        s.shellClasses.includes("lg-surface") &&
        s.shellClasses.includes("lg-shell") &&
        s.shape === "card" &&
        s.sceneCount === 1 &&
        s.sceneWidth > 0 &&
        s.sceneHeight > 0 &&
        s.scenePointerEvents === "none" &&
        s.sceneBackgroundImage.includes("gradient") &&
        s.sceneOpacity > 0 &&
        s.shellAlpha > 0 &&
        s.shellAlpha < 0.8 &&
        s.composerBackdropFilter.includes("blur(") &&
        s.qlContentCount === 0 &&
        !s.footerHasSizeMenu,
      "dark liquid-glass scene/surfaces never settled"
    );
    expect(onDark.sceneCount).toBe(1);
    expect(onDark.scenePointerEvents).toBe("none");
    expect(onDark.sceneBackgroundImage).toContain("gradient");
    expect(onDark.shellAlpha).toBeGreaterThan(0);
    expect(onDark.shellAlpha).toBeLessThan(0.8);
    expect(onDark.composerBackdropFilter).toContain("blur(");
    expect(onDark.qlContentCount).toBe(0);
    expect(onDark.footerHasSizeMenu).toBe(false);
    await shot("glass-on-dark");

    await applyPrefs({ liquid: { enabled: false } });
    const offDark = await waitForOverlayState(
      (s) =>
        s.enabled === "false" &&
        s.htmlClass.includes("dark") &&
        s.sceneOpacity === 0 &&
        s.qlContentCount === 0,
      "dark liquid-glass disabled fallback did not settle"
    );
    expect(offDark.enabled).toBe("false");
    expect(offDark.sceneOpacity).toBe(0);
    await shot("glass-off-dark");

    await applyPrefs({ theme: "light", liquid: { enabled: true } });
    const onLight = await waitForOverlayState(
      (s) =>
        s.htmlClass.includes("light") &&
        s.enabled === "true" &&
        s.sceneCount === 1 &&
        s.sceneWidth > 0 &&
        s.sceneHeight > 0 &&
        s.sceneBackgroundImage.includes("gradient") &&
        s.shellAlpha > 0 &&
        s.shellAlpha < 0.8 &&
        s.composerBackdropFilter.includes("blur("),
      "light liquid-glass scene/surfaces never settled"
    );
    expect(onLight.sceneBackgroundImage).toContain("gradient");
    expect(onLight.shellAlpha).toBeLessThan(0.8);
    await shot("glass-on-light");

    await applyPrefs({ liquid: { shape: "pill" } });
    const pill = await waitForOverlayState(
      (s) => s.shape === "pill" && s.enabled === "true",
      "pill shape data attribute did not settle"
    );
    expect(pill.shape).toBe("pill");
    await shot("glass-pill-light");
  });

  it("drives glass on/off, shape and opt-in true refraction from Settings live, and honors transparency", async () => {
    await focusOverlayWindow();
    await applyPrefs({
      theme: "dark",
      transparency: 10,
      liquid: {
        enabled: true,
        appearance: "auto",
        shape: "card",
        trueRefraction: false,
      },
    });
    await browser.execute(() => {
      document
        .querySelector<HTMLButtonElement>(".hyperly-tab:first-child")
        ?.click();
    });
    const before = await waitForOverlayState(
      (s) =>
        s.enabled === "true" &&
        s.shape === "card" &&
        s.sceneOpacity > 0 &&
        s.shellAlpha > 0 &&
        s.qlContentCount === 0,
      "liquid-glass overlay was not ready before Settings controls"
    );
    const timeOrigin = await browser.execute(() => performance.timeOrigin);

    await openDashboardSettings();
    const enableToggle = await $(
      '#liquid-glass-settings [data-testid="lg-enabled"]'
    );
    await browser.waitUntil(
      async () => (await enableToggle.getAttribute("aria-checked")) === "true",
      { timeout: 10_000, timeoutMsg: "Liquid Glass switch was not on" }
    );
    await enableToggle.click();
    await browser.waitUntil(
      async () => (await enableToggle.getAttribute("aria-checked")) === "false",
      { timeout: 10_000, timeoutMsg: "Liquid Glass switch did not turn off" }
    );
    await focusOverlayWindow();
    const liveOff = await waitForOverlayState(
      (s) => s.enabled === "false" && s.sceneOpacity === 0,
      "overlay did not flip to disabled-glass live"
    );
    expect(liveOff.enabled).toBe("false");

    await openDashboardSettings();
    const toggleAgain = await $(
      '#liquid-glass-settings [data-testid="lg-enabled"]'
    );
    await toggleAgain.click();
    await browser.waitUntil(
      async () => (await toggleAgain.getAttribute("aria-checked")) === "true",
      { timeout: 10_000, timeoutMsg: "Liquid Glass switch did not turn back on" }
    );

    // Shape control lives in dashboard Settings; overlay mirrors it live.
    const pillBtn = await $(
      '#liquid-glass-settings [data-testid="lg-shape-pill"]'
    );
    await pillBtn.click();
    await focusOverlayWindow();
    const livePill = await waitForOverlayState(
      (s) => s.enabled === "true" && s.shape === "pill",
      "overlay did not flip to Pill shape live"
    );
    expect(livePill.shape).toBe("pill");

    // Tier-2 true refraction is opt-in and mounts quickLiquid hero wrappers.
    await openDashboardSettings();
    const optics = await $(
      '#liquid-glass-settings [data-testid="lg-true-refraction"]'
    );
    await optics.waitForExist({ timeout: 10_000 });
    await optics.click();
    await browser.waitUntil(
      async () => (await optics.getAttribute("aria-checked")) === "true",
      { timeout: 10_000, timeoutMsg: "True refraction switch did not turn on" }
    );
    await focusOverlayWindow();
    const opticsOn = await waitForOverlayState(
      (s) => s.qlContentCount > 0,
      "Tier-2 quickLiquid hero surface did not mount when enabled"
    );
    expect(opticsOn.qlContentCount).toBeGreaterThan(0);
    expect(opticsOn.qlContentCount).toBeLessThanOrEqual(4);

    await openDashboardSettings();
    const opticsOff = await $(
      '#liquid-glass-settings [data-testid="lg-true-refraction"]'
    );
    await opticsOff.click();
    await browser.waitUntil(
      async () => (await opticsOff.getAttribute("aria-checked")) === "false",
      { timeout: 10_000, timeoutMsg: "True refraction switch did not turn off" }
    );
    await focusOverlayWindow();
    const opticsDefault = await waitForOverlayState(
      (s) => s.qlContentCount === 0,
      "Tier-2 hero surface did not tear down when disabled"
    );
    expect(opticsDefault.qlContentCount).toBe(0);

    // Transparency slider still moves the glass alpha live.
    await openDashboardSettings();
    const thumb = await $('#theme [data-slot="slider-thumb"]');
    await thumb.waitForExist({ timeout: 15_000 });
    const initialTransparency = Number(
      await thumb.getAttribute("aria-valuenow")
    );
    expect(Number.isFinite(initialTransparency)).toBe(true);
    await thumb.click();
    for (let i = 0; i < 20; i++) {
      await browser.keys(["ArrowRight"]);
    }
    await browser.waitUntil(
      async () =>
        Number(await thumb.getAttribute("aria-valuenow")) >
        initialTransparency,
      {
        timeout: 10_000,
        timeoutMsg: "Transparency slider value did not increase via keyboard",
      }
    );
    const newTransparency = Number(await thumb.getAttribute("aria-valuenow"));
    expect(newTransparency).toBeGreaterThan(initialTransparency);
    const storedTransparency = await browser.execute(() =>
      Number(localStorage.getItem("transparency"))
    );
    expect(storedTransparency).toBe(newTransparency);

    await focusOverlayWindow();
    const afterSlider = await waitForOverlayState(
      (s) =>
        s.enabled === "true" &&
        s.sceneOpacity > 0 &&
        s.shellAlpha < before.shellAlpha - 0.02,
      "overlay glass alpha did not follow the Transparency slider"
    );
    expect(afterSlider.shellAlpha).toBeLessThan(before.shellAlpha);
    const timeOriginAfter = await browser.execute(() => performance.timeOrigin);
    expect(timeOriginAfter).toBe(timeOrigin);
  });
});
