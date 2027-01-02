import fs from "node:fs";
import path from "node:path";
import {
  focusDashboardWindow,
  focusMainWindow,
  invoke,
} from "../helpers/app.ts";

/**
 * Overlay native-glass real-app E2E.
 *
 * The overlay and both wings render ONE shared CSS OverlayGlass layer; the OS
 * blurs the real desktop through Rust `overlay_backdrop` (no canvas, no
 * backdrop frames). This spec drives the dashboard's Overlay Glass panel
 * (`og-opacity` slider, `og-blur` switch, Card/Pill shape, reset), asserts
 * `hyperly.overlay-glass` persistence, checks the live glass CSS variables on
 * `.hyperly-glass-root`/`.hyperly-glass-layer` (opacity 0 => no tint; default
 * => 0.34 tint alpha), verifies there is no canvas, that blur toggles call the
 * native adapter, Card/Pill resize to 760x560 / 520x760 with radius 28/36, and
 * both wings mount the same ready glass with radius 22.
 */
const OG_STORAGE_KEY = "hyperly.overlay-glass";
const LEGACY_GLASS_KEY = "hyperly.liquid-glass";
const artifactsDir = process.env.E2E_ARTIFACTS_DIR
  ? path.resolve(process.env.E2E_ARTIFACTS_DIR)
  : path.resolve(import.meta.dirname ?? ".", "..", "artifacts");

const shot = async (name: string): Promise<void> => {
  fs.mkdirSync(artifactsDir, { recursive: true });
  await browser.pause(250);
  await browser.saveScreenshot(path.join(artifactsDir, `${name}.png`));
};

type GlassState = {
  overlayRoot: boolean;
  shape: string;
  glassRootCount: number;
  layerCount: number;
  canvasCount: number;
  glassReady: boolean;
  blurState: string;
  blurSupported: string;
  blurApplied: string;
  material: string;
  opacityAttr: string;
  tintAlpha: string;
  radius: string;
  layerRadius: string;
  layerHasGradient: boolean;
  layerHasShadow: boolean;
  wordmarkText: string;
  wordmarkColor: string;
  wingShell: boolean;
  wingBubble: boolean;
  tabActiveBg: string;
  tabActiveBorder: string;
  innerWidth: number;
  innerHeight: number;
  timeOrigin: number;
};

const readGlassState = (): Promise<GlassState | null> =>
  browser.execute(() => {
    const glassRoot = document.querySelector<HTMLElement>(".hyperly-glass-root");
    if (!glassRoot) return null;
    const overlayRoot = document.querySelector<HTMLElement>(
      ".hyperly-overlay-root"
    );
    const layer = document.querySelector<HTMLElement>(".hyperly-glass-layer");
    const layerStyle = layer ? getComputedStyle(layer) : null;
    const rootStyle = getComputedStyle(glassRoot);
    const wordmark = document.querySelector<HTMLElement>(".hyperly-wordmark");
    const activeTab = document.querySelector<HTMLElement>(".hyperly-tab-active");
    return {
      overlayRoot: !!overlayRoot,
      shape: overlayRoot?.getAttribute("data-liquid-glass") ?? "",
      glassRootCount: document.querySelectorAll(".hyperly-glass-root").length,
      layerCount: document.querySelectorAll(".hyperly-glass-layer").length,
      canvasCount: glassRoot.querySelectorAll("canvas").length,
      glassReady: glassRoot.getAttribute("data-glass-ready") === "true",
      blurState: glassRoot.dataset.blur ?? "",
      blurSupported: glassRoot.dataset.blurSupported ?? "",
      blurApplied: glassRoot.dataset.blurApplied ?? "",
      material: glassRoot.dataset.material ?? "",
      opacityAttr: glassRoot.dataset.opacity ?? "",
      tintAlpha: rootStyle.getPropertyValue("--og-tint-alpha").trim(),
      radius: rootStyle.getPropertyValue("--og-radius").trim(),
      layerRadius: layerStyle ? layerStyle.borderRadius : "",
      layerHasGradient: !!layerStyle?.backgroundImage.includes("gradient"),
      layerHasShadow: !!layerStyle && layerStyle.boxShadow !== "none",
      wordmarkText: wordmark?.textContent ?? "",
      wordmarkColor: wordmark ? getComputedStyle(wordmark).color : "",
      wingShell: !!document.querySelector(".hyperly-wing-shell"),
      wingBubble: !!document.querySelector(".hyperly-wing-bubble"),
      tabActiveBg: activeTab ? getComputedStyle(activeTab).backgroundColor : "",
      tabActiveBorder: activeTab
        ? getComputedStyle(activeTab).borderColor
        : "",
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      timeOrigin: performance.timeOrigin,
    };
  }) as Promise<GlassState | null>;

const waitForGlassState = async (
  predicate: (state: GlassState) => boolean,
  timeoutMsg: string,
  timeout = 25_000
): Promise<GlassState> => {
  let latest: GlassState | null = null;
  await browser.waitUntil(
    async () => {
      try {
        latest = await readGlassState();
      } catch {
        latest = null;
      }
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
      for (const [key, value] of Object.entries(items)) {
        window.dispatchEvent(
          new StorageEvent("storage", {
            key,
            newValue: value === null ? (fallbacks[key] ?? null) : value,
          })
        );
      }
    },
    entries,
    eventFallbacks
  );
};

const setStorageBoth = async (
  entries: Record<string, string | null>,
  eventFallbacks: Record<string, string> = {}
): Promise<void> => {
  await focusMainWindow();
  await dispatchStorage(entries, eventFallbacks);
  await focusDashboardWindow();
  await dispatchStorage(entries, eventFallbacks);
  await focusMainWindow();
};

const resetOverlayGlassPrefs = async (): Promise<void> => {
  await setStorageBoth({
    [OG_STORAGE_KEY]: null,
    [LEGACY_GLASS_KEY]: null,
    theme: "dark",
  });
  await focusMainWindow();
};

const openDashboardSettings = async (): Promise<void> => {
  await focusDashboardWindow();
  const nav = await $(
    '//button[contains(normalize-space(.), "App Settings")]'
  );
  await nav.waitForExist({ timeout: 30_000 });
  await nav.click();
  await $("#overlay-glass-settings").waitForExist({ timeout: 20_000 });
  await $("#theme").waitForExist({ timeout: 20_000 });
};

const readOgSettings = async (): Promise<Record<string, unknown> | null> =>
  browser.execute((key: string) => {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return null;
    }
  }, OG_STORAGE_KEY);

const waitForOgSetting = async (
  predicate: (settings: Record<string, unknown>) => boolean,
  timeoutMsg: string
): Promise<void> => {
  await browser.waitUntil(
    async () => {
      const current = await readOgSettings();
      return !!current && predicate(current);
    },
    { timeout: 10_000, timeoutMsg }
  );
};

const setSliderByDomKeys = async (
  testId: string,
  keys: string[],
  min: number,
  max: number,
  target: number,
  waitForChange: () => Promise<boolean>
): Promise<void> => {
  const root = await $(`[data-testid="${testId}"]`);
  await root.waitForExist({ timeout: 15_000 });
  const thumb = await root.$('[role="slider"]');
  await thumb.waitForExist({ timeout: 15_000 });
  const before = Number(await thumb.getAttribute("aria-valuenow"));
  let expected = before;
  for (const key of keys) {
    if (key === "Home") expected = min;
    else if (key === "End") expected = max;
    else if (key === "ArrowRight" || key === "ArrowUp") {
      expected = Math.min(max, expected + 1);
    } else if (key === "ArrowLeft" || key === "ArrowDown") {
      expected = Math.max(min, expected - 1);
    }
    await browser.execute(
      (id: string, pressedKey: string) => {
        const el = document.querySelector<HTMLElement>(
          `[data-testid="${id}"] [role="slider"]`
        );
        if (!el) return;
        el.focus();
        el.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: pressedKey,
            bubbles: true,
            cancelable: true,
          })
        );
        el.dispatchEvent(
          new KeyboardEvent("keyup", {
            key: pressedKey,
            bubbles: true,
            cancelable: true,
          })
        );
      },
      testId,
      key
    );
    await browser.waitUntil(
      async () => Number(await thumb.getAttribute("aria-valuenow")) === expected,
      {
        timeout: 5_000,
        timeoutMsg: `slider ${testId} did not move to ${expected} after DOM key ${key}`,
      }
    );
  }
  await browser.waitUntil(waitForChange, {
    timeout: 10_000,
    timeoutMsg: `slider ${testId} did not change to ${target} via DOM keys`,
  });
  const after = Number(await thumb.getAttribute("aria-valuenow"));
  expect(Number.isFinite(before) && Number.isFinite(after)).toBe(true);
  expect(after).toBe(target);
  expect(after).not.toBe(before);
};

const switchToWindowLabel = async (label: string): Promise<void> => {
  await browser.waitUntil(
    async () => {
      const handles = (await browser.getWindowHandles()) as string[];
      if (!handles.includes(label)) return false;
      await browser.switchToWindow(label);
      return true;
    },
    {
      timeout: 20_000,
      timeoutMsg: `window '${label}' did not appear`,
    }
  );
};

const waitForReadyMain = async (
  predicate: (state: GlassState) => boolean,
  timeoutMsg: string
): Promise<GlassState> =>
  waitForGlassState(
    (s) =>
      s.overlayRoot &&
      s.glassRootCount === 1 &&
      s.layerCount === 1 &&
      s.canvasCount === 0 &&
      s.glassReady &&
      s.blurSupported !== "" &&
      s.blurApplied !== "" &&
      predicate(s),
    timeoutMsg
  );

describe("Overlay native glass", () => {
  const original: Record<string, string | null> = {};

  before(async () => {
    await focusMainWindow();
    const captured = (await browser.execute((keys: string[]) => {
      const out: Record<string, string | null> = {};
      for (const key of keys) out[key] = window.localStorage.getItem(key);
      return out;
    }, [OG_STORAGE_KEY, LEGACY_GLASS_KEY, "theme"])) as Record<
      string,
      string | null
    >;
    Object.assign(original, captured);
  });

  after(async () => {
    try {
      await focusMainWindow();
      await invoke("close_history_wing").catch(() => {});
      await invoke("close_library_wing").catch(() => {});
      const restore = {
        ...original,
        [OG_STORAGE_KEY]: JSON.stringify({
          opacity: 0.5,
          blur: true,
          shape: "card",
        }),
      };
      await dispatchStorage(restore, { theme: "system" });
      await focusDashboardWindow();
      await dispatchStorage(restore, { theme: "system" });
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
        timeoutMsg: "dashboard did not return to /chats after overlay glass",
      }
    );
    await focusMainWindow();
  });

  it("renders the CSS glass layer and applies opacity/blur settings live", async () => {
    await resetOverlayGlassPrefs();
    const initial = await waitForReadyMain(
      (s) =>
        s.shape === "card" &&
        s.blurState === "on" &&
        s.blurSupported === "true" &&
        s.blurApplied === "true" &&
        s.tintAlpha === "0.34" &&
        s.opacityAttr === "50" &&
        s.radius === "28px" &&
        s.layerRadius === "28px" &&
        s.layerHasGradient &&
        s.layerHasShadow &&
        Math.abs(s.innerWidth - 760) <= 2 &&
        Math.abs(s.innerHeight - 560) <= 2,
      "initial overlay glass did not become ready with native blur on"
    );
    const timeOrigin = initial.timeOrigin;
    expect(initial.glassRootCount).toBe(1);
    expect(initial.canvasCount).toBe(0);
    expect(initial.material === "blur" || initial.material === "acrylic").toBe(
      true
    );
    expect(initial.wordmarkText).toContain("Hyperly");
    expect(initial.wordmarkColor).toBe("rgb(255, 255, 255)");
    expect(initial.tabActiveBg).toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
    expect(await $("canvas.hyperly-glass-source").isExisting()).toBe(false);

    await openDashboardSettings();
    expect(
      await (await $('[data-testid="og-opacity"] [role="slider"]')).getAttribute(
        "aria-valuenow"
      )
    ).toBe("50");
    expect(
      await (await $('[data-testid="og-blur"]')).getAttribute("data-state")
    ).toBe("checked");
    expect(
      await (await $('[data-testid="og-shape-card"]')).getAttribute(
        "aria-pressed"
      )
    ).toBe("true");
    expect(await (await $('[data-testid="og-brightness"]')).isExisting()).toBe(
      false
    );
    expect(await (await $("#liquid-glass-settings")).isExisting()).toBe(false);
    expect(await (await $("#theme [role='slider']")).isExisting()).toBe(false);
    await browser.execute(() => {
      document
        .querySelector("#overlay-glass-settings")
        ?.scrollIntoView({ block: "center", inline: "nearest" });
    });
    await browser.pause(150);
    const panelText = await browser.execute(
      () =>
        document.querySelector("#overlay-glass-settings")?.textContent ?? ""
    );
    expect(panelText).toContain("Overlay Glass");
    expect(panelText).toContain("Opacity");
    expect(panelText).toContain("Blur");
    expect(panelText).toContain("Reset");
    expect(panelText).not.toContain("Brightness");
    expect(panelText).not.toContain("Window Transparency");
    await shot("dashboard-overlay-glass-settings");

    // Opacity 0 => no tint alpha; foreground text remains.
    await setSliderByDomKeys("og-opacity", ["Home"], 0, 100, 0, async () => {
      const settings = await readOgSettings();
      return !!settings && Number(settings.opacity) === 0;
    });
    await waitForOgSetting(
      (s) => Number(s.opacity) === 0,
      "opacity 0 did not persist to hyperly.overlay-glass"
    );
    await focusMainWindow();
    const transparent = await waitForGlassState(
      (s) =>
        s.overlayRoot &&
        s.glassReady &&
        s.tintAlpha === "0" &&
        s.opacityAttr === "0" &&
        s.canvasCount === 0,
      "opacity 0 did not clear the glass tint alpha"
    );
    expect(transparent.tintAlpha).toBe("0");
    expect(transparent.wordmarkText).toContain("Hyperly");
    expect(transparent.wordmarkColor).toBe("rgb(255, 255, 255)");
    expect(transparent.timeOrigin).toBe(timeOrigin);
    await shot("glass-opacity-zero");

    // Reset restores the default tint and blur setting.
    await openDashboardSettings();
    await (await $('[data-testid="og-reset"]')).click();
    await waitForOgSetting(
      (s) =>
        Number(s.opacity) === 0.5 &&
        s.blur === true &&
        s.shape === "card",
      "og-reset did not restore defaults"
    );
    await focusMainWindow();
    await waitForGlassState(
      (s) =>
        s.tintAlpha === "0.34" && s.opacityAttr === "50" && s.blurState === "on",
      "og-reset did not restore the default glass tint"
    );

    // Blur switch toggles the native backdrop off and on.
    await openDashboardSettings();
    const blurSwitch = await $('[data-testid="og-blur"]');
    await blurSwitch.click();
    await waitForOgSetting(
      (s) => s.blur === false,
      "og-blur did not persist blur=false"
    );
    await focusMainWindow();
    const blurOff = await waitForGlassState(
      (s) =>
        s.blurState === "off" &&
        s.blurApplied === "false" &&
        s.tintAlpha === "0.34",
      "blur off did not reach the overlay"
    );
    expect(blurOff.blurApplied).toBe("false");
    expect(blurOff.timeOrigin).toBe(timeOrigin);

    await openDashboardSettings();
    await (await $('[data-testid="og-blur"]')).click();
    await waitForOgSetting(
      (s) => s.blur === true,
      "og-blur did not persist blur=true"
    );
    await focusMainWindow();
    const blurOn = await waitForGlassState(
      (s) =>
        s.blurState === "on" &&
        s.blurApplied === "true" &&
        s.tintAlpha === "0.34",
      "blur on did not reach the overlay"
    );
    expect(blurOn.blurApplied).toBe("true");
    expect(blurOn.timeOrigin).toBe(timeOrigin);
  });

  it("switches Card and Pill shapes with window size, corner radius and screenshots", async () => {
    await resetOverlayGlassPrefs();
    const card = await waitForReadyMain(
      (s) =>
        s.shape === "card" &&
        s.radius === "28px" &&
        s.layerRadius === "28px" &&
        s.tintAlpha === "0.34" &&
        Math.abs(s.innerWidth - 760) <= 2 &&
        Math.abs(s.innerHeight - 560) <= 2,
      "Card shape did not size the overlay to 760x560 with radius 28"
    );
    await shot("glass-card");

    await openDashboardSettings();
    await (await $('[data-testid="og-shape-pill"]')).click();
    await waitForOgSetting(
      (s) => s.shape === "pill",
      "Pill shape did not persist"
    );
    expect(
      await (await $('[data-testid="og-shape-pill"]')).getAttribute(
        "aria-pressed"
      )
    ).toBe("true");
    await focusMainWindow();
    const pill = await waitForGlassState(
      (s) =>
        s.overlayRoot &&
        s.shape === "pill" &&
        s.glassReady &&
        s.canvasCount === 0 &&
        s.radius === "36px" &&
        s.layerRadius === "36px" &&
        s.tintAlpha === "0.34" &&
        Math.abs(s.innerWidth - 520) <= 2 &&
        Math.abs(s.innerHeight - 760) <= 2,
      "Pill shape did not size the overlay to 520x760 with radius 36"
    );
    expect(pill.timeOrigin).toBe(card.timeOrigin);
    await shot("glass-pill");

    await openDashboardSettings();
    await (await $('[data-testid="og-reset"]')).click();
    await waitForOgSetting(
      (s) => s.shape === "card" && Number(s.opacity) === 0.5,
      "og-reset did not restore Card shape"
    );
    await focusMainWindow();
    const restored = await waitForGlassState(
      (s) =>
        s.overlayRoot &&
        s.shape === "card" &&
        s.glassReady &&
        s.radius === "28px" &&
        Math.abs(s.innerWidth - 760) <= 2 &&
        Math.abs(s.innerHeight - 560) <= 2,
      "Card shape did not return after og-reset"
    );
    expect(restored.glassReady).toBe(true);
  });

  it("mounts the same ready glass layer in the history and library wings", async () => {
    await resetOverlayGlassPrefs();
    await waitForReadyMain(
      (s) => s.blurApplied === "true" && s.tintAlpha === "0.34",
      "main overlay glass did not settle before opening wings"
    );

    await invoke("open_history_wing");
    await switchToWindowLabel("history-wing");
    const history = await waitForGlassState(
      (s) =>
        s.wingShell &&
        s.wingBubble &&
        s.glassRootCount === 1 &&
        s.layerCount === 1 &&
        s.canvasCount === 0 &&
        s.glassReady &&
        s.blurSupported !== "" &&
        s.blurApplied === "true" &&
        s.blurState === "on" &&
        s.radius === "22px" &&
        s.layerRadius === "22px" &&
        s.tintAlpha === "0.34" &&
        s.layerHasGradient,
      "history wing glass layer did not become ready",
      30_000
    );
    expect(history.wingBubble).toBe(true);
    expect(history.canvasCount).toBe(0);
    await shot("glass-wing");
    await (await $(".hyperly-wing-close")).click();
    await focusMainWindow();

    await invoke("open_library_wing");
    await switchToWindowLabel("library-wing");
    const library = await waitForGlassState(
      (s) =>
        s.wingShell &&
        s.wingBubble &&
        s.glassRootCount === 1 &&
        s.layerCount === 1 &&
        s.canvasCount === 0 &&
        s.glassReady &&
        s.blurSupported !== "" &&
        s.blurApplied === "true" &&
        s.blurState === "on" &&
        s.radius === "22px" &&
        s.layerRadius === "22px" &&
        s.tintAlpha === "0.34" &&
        s.layerHasGradient,
      "library wing glass layer did not become ready",
      30_000
    );
    expect(library.wingBubble).toBe(true);
    expect(library.canvasCount).toBe(0);
    await shot("glass-wing-library");
    await (await $(".hyperly-wing-close")).click();
    await focusMainWindow();
  });
});
