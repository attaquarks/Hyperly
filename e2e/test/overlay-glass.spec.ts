import fs from "node:fs";
import path from "node:path";
import {
  focusDashboardWindow,
  focusMainWindow,
  invoke,
} from "../helpers/app.ts";

/**
 * Overlay clear-glass v2 real-app E2E.
 *
 * The overlay and both wings render ONE shared OverlayGlass layer (vendored
 * @ybouane/liquidglass over the live Rust desktop backdrop capture). This spec
 * drives the dashboard's minimal Overlay Glass panel (og-* sliders/shape/
 * reset), asserts hyperly.overlay-glass persistence and live data-config
 * updates on .hyperly-glass-layer, checks injected canvas alpha (0 => fully
 * transparent glass with text still visible; >0 => glass visible), verifies
 * Card/Pill window size + cornerRadius, and checks the history/library wings
 * reach data-glass-ready="true" with the same glass layer.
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

type GlassConfig = Record<string, number | boolean>;

type GlassState = {
  overlayRoot: boolean;
  shape: string;
  glassRootCount: number;
  glassReady: boolean;
  layerCount: number;
  layerVisibility: string;
  canvasCount: number;
  config: GlassConfig | null;
  configRaw: string;
  alphaMax: number;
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
    const canvas = layer
      ? layer.querySelector<HTMLCanvasElement>("canvas")
      : null;
    let alphaMax = -1;
    if (canvas && canvas.width > 0 && canvas.height > 0) {
      try {
        const probe = document.createElement("canvas");
        probe.width = 24;
        probe.height = 24;
        const ctx = probe.getContext("2d");
        if (ctx) {
          ctx.drawImage(
            canvas,
            0,
            0,
            canvas.width,
            canvas.height,
            0,
            0,
            24,
            24
          );
          const data = ctx.getImageData(0, 0, 24, 24).data;
          let max = 0;
          for (let i = 3; i < data.length; i += 4) {
            if (data[i] > max) max = data[i];
          }
          alphaMax = max;
        }
      } catch {
        alphaMax = -1;
      }
    }
    const configRaw = layer?.dataset.config ?? "";
    let config: Record<string, number | boolean> | null = null;
    if (configRaw) {
      try {
        const parsed = JSON.parse(configRaw) as Record<
          string,
          number | boolean
        >;
        config = parsed && typeof parsed === "object" ? parsed : null;
      } catch {
        config = null;
      }
    }
    const wordmark = document.querySelector<HTMLElement>(".hyperly-wordmark");
    const activeTab = document.querySelector<HTMLElement>(".hyperly-tab-active");
    return {
      overlayRoot: !!overlayRoot,
      shape: overlayRoot?.getAttribute("data-liquid-glass") ?? "",
      glassRootCount: document.querySelectorAll(".hyperly-glass-root").length,
      glassReady: glassRoot.getAttribute("data-glass-ready") === "true",
      layerCount: document.querySelectorAll(".hyperly-glass-layer").length,
      layerVisibility: layerStyle ? layerStyle.visibility : "",
      canvasCount: layer ? layer.querySelectorAll("canvas").length : 0,
      config,
      configRaw,
      alphaMax,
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

describe("Overlay clear-glass v2", () => {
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
          opacity: 0.8,
          blur: 0.2,
          brightness: 0,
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

  it("renders the shared clear-glass layer and applies opacity/blur/brightness live", async () => {
    await resetOverlayGlassPrefs();
    const initial = await waitForGlassState(
      (s) =>
        s.overlayRoot &&
        s.shape === "card" &&
        s.glassRootCount === 1 &&
        s.layerCount === 1 &&
        s.glassReady &&
        s.layerVisibility === "visible" &&
        s.canvasCount >= 1 &&
        s.config !== null &&
        Number(s.config.opacity) === 0.8 &&
        Number(s.config.blurAmount) === 0.2 &&
        Number(s.config.brightness) === 0 &&
        Number(s.config.cornerRadius) === 28 &&
        Number(s.config.refraction) === 0 &&
        Number(s.config.chromAberration) === 0 &&
        Number(s.config.distortion) === 0 &&
        Number(s.config.shadowOpacity) === 0 &&
        s.alphaMax > 0 &&
        Math.abs(s.innerWidth - 760) <= 2 &&
        Math.abs(s.innerHeight - 560) <= 2,
      "initial clear-glass overlay did not become ready from backdrop frames"
    );
    const timeOrigin = initial.timeOrigin;
    expect(initial.glassRootCount).toBe(1);
    expect(initial.alphaMax).toBeGreaterThan(0);
    expect(initial.wordmarkText).toContain("Hyperly");
    expect(initial.wordmarkColor).toBe("rgb(255, 255, 255)");
    expect(initial.tabActiveBg).toMatch(/rgba\(0, 0, 0, 0\)|transparent/);

    await openDashboardSettings();
    expect(
      await (await $('[data-testid="og-opacity"] [role="slider"]')).getAttribute(
        "aria-valuenow"
      )
    ).toBe("80");
    expect(
      await (await $('[data-testid="og-blur"] [role="slider"]')).getAttribute(
        "aria-valuenow"
      )
    ).toBe("20");
    expect(
      await (
        await $('[data-testid="og-brightness"] [role="slider"]')
      ).getAttribute("aria-valuenow")
    ).toBe("0");
    expect(
      await (await $('[data-testid="og-shape-card"]')).getAttribute(
        "aria-pressed"
      )
    ).toBe("true");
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
    expect(panelText).toContain("Brightness");
    expect(panelText).toContain("Reset");
    expect(panelText).not.toContain("Window Transparency");
    await shot("dashboard-overlay-glass-settings");

    // Opacity 0 => injected glass canvas is fully transparent; text remains.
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
        s.config !== null &&
        Number(s.config.opacity) === 0 &&
        s.alphaMax === 0,
      "opacity 0 did not clear the injected glass canvas alpha"
    );
    expect(transparent.alphaMax).toBe(0);
    expect(transparent.wordmarkText).toContain("Hyperly");
    expect(transparent.wordmarkColor).toBe("rgb(255, 255, 255)");
    expect(transparent.timeOrigin).toBe(timeOrigin);
    await shot("glass-opacity-zero");

    // Reset restores the visible glass (alpha > 0) and defaults.
    await openDashboardSettings();
    await (await $('[data-testid="og-reset"]')).click();
    await waitForOgSetting(
      (s) =>
        Number(s.opacity) === 0.8 &&
        Number(s.blur) === 0.2 &&
        Number(s.brightness) === 0 &&
        s.shape === "card",
      "og-reset did not restore defaults"
    );

    // Blur slider updates data-config live on the glass layer.
    await setSliderByDomKeys(
      "og-blur",
      Array(10).fill("ArrowRight"),
      0,
      100,
      30,
      async () => {
        const settings = await readOgSettings();
        return !!settings && Math.abs(Number(settings.blur) - 0.3) < 0.001;
      }
    );
    await waitForOgSetting(
      (s) => Math.abs(Number(s.blur) - 0.3) < 0.001,
      "blur 0.3 did not persist"
    );
    await focusMainWindow();
    const blurred = await waitForGlassState(
      (s) =>
        s.config !== null &&
        Math.abs(Number(s.config.blurAmount) - 0.3) < 0.001 &&
        s.alphaMax > 0,
      "blur change did not update .hyperly-glass-layer data-config live"
    );
    expect(blurred.timeOrigin).toBe(timeOrigin);

    // Brightness slider updates data-config live on the glass layer.
    await openDashboardSettings();
    await setSliderByDomKeys(
      "og-brightness",
      Array(10).fill("ArrowLeft"),
      -50,
      50,
      -10,
      async () => {
        const settings = await readOgSettings();
        return !!settings && Math.abs(Number(settings.brightness) + 0.1) < 0.001;
      }
    );
    await waitForOgSetting(
      (s) => Math.abs(Number(s.brightness) + 0.1) < 0.001,
      "brightness -0.1 did not persist"
    );
    await focusMainWindow();
    const dimmed = await waitForGlassState(
      (s) =>
        s.config !== null &&
        Math.abs(Number(s.config.brightness) + 0.1) < 0.001 &&
        s.alphaMax > 0,
      "brightness change did not update .hyperly-glass-layer data-config live"
    );
    expect(dimmed.timeOrigin).toBe(timeOrigin);

    await openDashboardSettings();
    await (await $('[data-testid="og-reset"]')).click();
    await waitForOgSetting(
      (s) =>
        Number(s.opacity) === 0.8 &&
        Number(s.blur) === 0.2 &&
        Number(s.brightness) === 0,
      "final og-reset did not restore defaults"
    );
  });

  it("switches Card and Pill shapes with window size, corner radius and screenshots", async () => {
    await resetOverlayGlassPrefs();
    const card = await waitForGlassState(
      (s) =>
        s.overlayRoot &&
        s.shape === "card" &&
        s.glassReady &&
        s.config !== null &&
        Number(s.config.cornerRadius) === 28 &&
        s.alphaMax > 0 &&
        Math.abs(s.innerWidth - 760) <= 2 &&
        Math.abs(s.innerHeight - 560) <= 2,
      "Card shape did not size the overlay to 760x560 with cornerRadius 28"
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
        s.config !== null &&
        Number(s.config.cornerRadius) === 36 &&
        s.alphaMax > 0 &&
        Math.abs(s.innerWidth - 520) <= 2 &&
        Math.abs(s.innerHeight - 760) <= 2,
      "Pill shape did not size the overlay to 520x760 with cornerRadius 36"
    );
    expect(pill.timeOrigin).toBe(card.timeOrigin);
    await shot("glass-pill");

    await openDashboardSettings();
    await (await $('[data-testid="og-reset"]')).click();
    await waitForOgSetting(
      (s) => s.shape === "card" && Number(s.opacity) === 0.8,
      "og-reset did not restore Card shape"
    );
    await focusMainWindow();
    const restored = await waitForGlassState(
      (s) =>
        s.overlayRoot &&
        s.shape === "card" &&
        s.glassReady &&
        s.config !== null &&
        Number(s.config.cornerRadius) === 28 &&
        Math.abs(s.innerWidth - 760) <= 2 &&
        Math.abs(s.innerHeight - 560) <= 2,
      "Card shape did not return after og-reset"
    );
    expect(restored.glassReady).toBe(true);
  });

  it("mounts the same ready glass layer in the history and library wings", async () => {
    await resetOverlayGlassPrefs();
    await waitForGlassState(
      (s) => s.overlayRoot && s.glassReady && s.alphaMax > 0,
      "main overlay glass did not settle before opening wings"
    );

    await invoke("open_history_wing");
    await switchToWindowLabel("history-wing");
    const history = await waitForGlassState(
      (s) =>
        s.wingShell &&
        s.wingBubble &&
        s.glassRootCount === 1 &&
        s.glassReady &&
        s.layerVisibility === "visible" &&
        s.canvasCount >= 1 &&
        s.config !== null &&
        Number(s.config.cornerRadius) === 22 &&
        Number(s.config.opacity) === 0.8 &&
        s.alphaMax > 0,
      "history wing glass layer did not become ready from backdrop frames",
      30_000
    );
    expect(history.wingBubble).toBe(true);
    expect(history.alphaMax).toBeGreaterThan(0);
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
        s.glassReady &&
        s.layerVisibility === "visible" &&
        s.canvasCount >= 1 &&
        s.config !== null &&
        Number(s.config.cornerRadius) === 22 &&
        Number(s.config.opacity) === 0.8 &&
        s.alphaMax > 0,
      "library wing glass layer did not become ready from backdrop frames",
      30_000
    );
    expect(library.wingBubble).toBe(true);
    expect(library.alphaMax).toBeGreaterThan(0);
    await shot("glass-wing-library");
    await (await $(".hyperly-wing-close")).click();
    await focusMainWindow();
  });
});
