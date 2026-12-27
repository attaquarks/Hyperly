import path from "node:path";
import fs from "node:fs";

/**
 * Overlay ambient-glass material E2E:
 * - glass-on renders the ambient aurora layer and a genuinely translucent
 *   shell in both dark and light themes (never the old opaque white override);
 * - glass-off removes the ambient layer and restores the near-opaque surface;
 * - toggling Ambient Glass in dashboard Settings flips the overlay live across
 *   windows (no reload), and the Transparency slider moves the shell alpha;
 * - saves glass-on/off dark/light screenshots as artifacts for visual review.
 */
const artifactsDir = process.env.E2E_ARTIFACTS_DIR
  ? path.resolve(process.env.E2E_ARTIFACTS_DIR)
  : path.resolve(import.meta.dirname ?? ".", "..", "artifacts");

const shot = async (name: string): Promise<void> => {
  fs.mkdirSync(artifactsDir, { recursive: true });
  await browser.saveScreenshot(path.join(artifactsDir, `${name}.png`));
};

const invoke = <T = unknown>(
  command: string,
  args?: Record<string, unknown>
): Promise<T> =>
  browser.execute(
    (cmd, payload) =>
      (
        window as unknown as {
          __TAURI_INTERNALS__: {
            invoke: (
              c: string,
              a?: Record<string, unknown>
            ) => Promise<unknown>;
          };
        }
      ).__TAURI_INTERNALS__.invoke(cmd, payload),
    command,
    args
  ) as Promise<T>;

type GlassPrefs = {
  theme?: "dark" | "light";
  transparency?: number;
  glass?: boolean;
};

type GlassState = {
  htmlClass: string;
  hasGlassClass: boolean;
  ambientCount: number;
  ambientWidth: number;
  ambientHeight: number;
  ambientPointerEvents: string;
  ambientBackgroundImage: string;
  shellBackgroundColor: string;
  shellAlpha: number;
  contentBackdropFilter: string;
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

const focusDashboardWindow = async (): Promise<string> => {
  await invoke("open_dashboard");
  let found: string | null = null;
  await browser.waitUntil(
    async () => {
      for (const handle of await browser.getWindowHandles()) {
        await browser.switchToWindow(handle);
        const url = await browser.getUrl();
        const title = await browser.getTitle();
        if (
          url.includes("/chats") ||
          url.includes("/settings") ||
          url.includes("/dashboard") ||
          url.includes("/dev-space") ||
          title.includes("Dashboard")
        ) {
          found = handle;
          return true;
        }
      }
      return false;
    },
    {
      timeout: 20_000,
      timeoutMsg: "dashboard window was not available",
    }
  );
  if (!found) throw new Error("dashboard handle missing");
  await browser.switchToWindow(found);
  return found;
};

const openDashboardSettings = async (): Promise<void> => {
  await focusDashboardWindow();
  const nav = await $(
    '//button[contains(normalize-space(.), "App Settings")]'
  );
  await nav.waitForExist({ timeout: 30_000 });
  await nav.click();
  await $("#overlay-glass").waitForExist({ timeout: 20_000 });
  await $('#overlay-glass [role="switch"]').waitForExist({ timeout: 10_000 });
};

const applyPrefs = async (prefs: GlassPrefs): Promise<void> => {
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
    if (typeof p.glass === "boolean") {
      let parsed: Record<string, unknown> = {};
      try {
        const raw = localStorage.getItem("customizable");
        parsed = raw ? JSON.parse(raw) : {};
      } catch {
        parsed = {};
      }
      const next = JSON.stringify({
        ...parsed,
        glass: { ...(parsed.glass as object | undefined), overlay: p.glass },
      });
      localStorage.setItem("customizable", next);
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: "customizable",
          newValue: next,
        })
      );
    }
  }, prefs);
};

const readGlassState = (): Promise<GlassState | null> =>
  browser.execute(() => {
    const shell = document.querySelector(".hyperly-overlay-shell");
    const content = document.querySelector(".hyperly-overlay-content");
    if (!shell || !content) return null;
    const ambient = document.querySelector(".hyperly-ambient-layer");
    const shellStyle = getComputedStyle(shell);
    const alphaOf = (value: string): number => {
      const rgb = value.match(/rgba?\(([^)]+)\)/);
      if (rgb) {
        const parts = rgb[1].split(/[,\s/]+/).filter(Boolean);
        return parts.length >= 4 ? Number(parts[3]) : 1;
      }
      const slash = value.match(/\/\s*([0-9.]+)\s*\)/);
      return slash ? Number(slash[1]) : 1;
    };
    const rect = ambient ? ambient.getBoundingClientRect() : null;
    const ambientStyle = ambient ? getComputedStyle(ambient) : null;
    return {
      htmlClass: document.documentElement.className,
      hasGlassClass: shell.classList.contains("glass-ambient"),
      ambientCount: document.querySelectorAll(".hyperly-ambient-layer").length,
      ambientWidth: rect ? rect.width : 0,
      ambientHeight: rect ? rect.height : 0,
      ambientPointerEvents: ambientStyle ? ambientStyle.pointerEvents : "",
      ambientBackgroundImage: ambientStyle
        ? ambientStyle.backgroundImage
        : "",
      shellBackgroundColor: shellStyle.backgroundColor,
      shellAlpha: alphaOf(shellStyle.backgroundColor),
      contentBackdropFilter: getComputedStyle(content).backdropFilter,
    };
  }) as Promise<GlassState | null>;

const waitForOverlayState = async (
  predicate: (state: GlassState) => boolean,
  timeoutMsg: string
): Promise<GlassState> => {
  let latest: GlassState | null = null;
  await browser.waitUntil(
    async () => {
      latest = await readGlassState();
      return !!latest && predicate(latest);
    },
    { timeout: 15_000, timeoutMsg }
  );
  if (!latest) throw new Error(timeoutMsg);
  return latest;
};

describe("Overlay ambient glass material", () => {
  const original: {
    theme: string | null;
    transparency: string | null;
    customizable: string | null;
  } = { theme: null, transparency: null, customizable: null };

  before(async () => {
    await focusOverlayWindow();
    const stored = await browser.execute(() => ({
      theme: localStorage.getItem("theme"),
      transparency: localStorage.getItem("transparency"),
      customizable: localStorage.getItem("customizable"),
    }));
    original.theme = stored.theme as string | null;
    original.transparency = stored.transparency as string | null;
    original.customizable = stored.customizable as string | null;
  });

  after(async () => {
    try {
      await focusOverlayWindow();
      await browser.execute((o) => {
        const restore = (key: string, value: string | null, fallback: string) => {
          if (value === null) localStorage.removeItem(key);
          else localStorage.setItem(key, value);
          window.dispatchEvent(
            new StorageEvent("storage", {
              key,
              newValue: value ?? fallback,
            })
          );
        };
        restore("theme", o.theme, "system");
        restore("transparency", o.transparency, "10");
        restore("customizable", o.customizable, "{}");
      }, original);
    } catch {
      // Best-effort cleanup; the failing test reports its own error.
    }
    // Leave the dashboard on its default /chats route so later specs can still
    // identify the main overlay window by URL (same cleanup as providers.spec).
    try {
      await focusDashboardWindow();
      const chatsNav = await $('//button[contains(normalize-space(.), "Chats")]');
      if (await chatsNav.isExisting()) {
        await chatsNav.click();
        await browser.pause(400);
      }
    } catch {
      // Best-effort cleanup; a failure here is reported by the failing test.
    }
  });

  it("renders visible ambient glass in dark and light, with distinct glass-off surfaces", async () => {
    await focusOverlayWindow();
    await applyPrefs({ theme: "dark", transparency: 10, glass: true });
    const onDark = await waitForOverlayState(
      (s) =>
        s.htmlClass.includes("dark") &&
        s.hasGlassClass &&
        s.ambientCount === 1 &&
        s.ambientWidth > 0 &&
        s.ambientHeight > 0 &&
        s.shellAlpha > 0 &&
        s.shellAlpha < 0.8 &&
        s.contentBackdropFilter.includes("blur("),
      "dark ambient glass layer/styles never settled"
    );
    expect(onDark.ambientCount).toBe(1);
    expect(onDark.ambientWidth).toBeGreaterThan(0);
    expect(onDark.ambientHeight).toBeGreaterThan(0);
    expect(onDark.ambientPointerEvents).toBe("none");
    expect(onDark.ambientBackgroundImage).toContain("gradient");
    expect(onDark.shellAlpha).toBeLessThan(0.8);
    expect(onDark.shellAlpha).toBeGreaterThan(0);
    expect(onDark.contentBackdropFilter).toContain("blur(");
    await shot("glass-on-dark");

    await applyPrefs({ glass: false });
    const offDark = await waitForOverlayState(
      (s) =>
        !s.hasGlassClass &&
        s.ambientCount === 0 &&
        s.htmlClass.includes("dark") &&
        s.shellAlpha > 0.8 &&
        (s.contentBackdropFilter === "none" ||
          s.contentBackdropFilter === ""),
      "dark glass-off did not settle to the solid surface"
    );
    expect(offDark.shellAlpha).toBeGreaterThan(onDark.shellAlpha + 0.2);
    expect(["none", ""]).toContain(offDark.contentBackdropFilter);
    await shot("glass-off-dark");

    await applyPrefs({ theme: "light", glass: true });
    const onLight = await waitForOverlayState(
      (s) =>
        s.htmlClass.includes("light") &&
        s.hasGlassClass &&
        s.ambientCount === 1 &&
        s.ambientWidth > 0 &&
        s.ambientHeight > 0 &&
        s.shellAlpha > 0 &&
        s.shellAlpha < 0.75 &&
        s.contentBackdropFilter.includes("blur("),
      "light ambient glass layer/styles never settled"
    );
    expect(onLight.ambientPointerEvents).toBe("none");
    expect(onLight.ambientBackgroundImage).toContain("gradient");
    // New light glass base is ~0.46 * opacity (< 0.75), not the old 0.94/0.99
    // near-opaque white sheet.
    expect(onLight.shellAlpha).toBeLessThan(0.75);
    expect(onLight.shellAlpha).toBeGreaterThan(0);
    expect(onLight.contentBackdropFilter).toContain("blur(");
    await shot("glass-on-light");

    await applyPrefs({ glass: false });
    const offLight = await waitForOverlayState(
      (s) =>
        s.htmlClass.includes("light") &&
        !s.hasGlassClass &&
        s.ambientCount === 0 &&
        s.shellAlpha > 0.75 &&
        (s.contentBackdropFilter === "none" ||
          s.contentBackdropFilter === ""),
      "light glass-off did not settle to the solid surface"
    );
    expect(offLight.shellAlpha).toBeGreaterThan(onLight.shellAlpha + 0.2);
    expect(["none", ""]).toContain(offLight.contentBackdropFilter);
    await shot("glass-off-light");
  });

  it("toggles ambient glass in Settings and wires transparency live across windows", async () => {
    await focusOverlayWindow();
    await applyPrefs({ theme: "dark", transparency: 10, glass: true });
    const before = await waitForOverlayState(
      (s) =>
        s.hasGlassClass &&
        s.ambientCount === 1 &&
        s.ambientWidth > 0 &&
        s.shellAlpha < 0.8,
      "glass-on overlay was not ready before the Settings toggle test"
    );
    const timeOrigin = await browser.execute(() => performance.timeOrigin);

    await openDashboardSettings();
    const toggle = await $('#overlay-glass [role="switch"]');
    await browser.waitUntil(
      async () => (await toggle.getAttribute("aria-checked")) === "true",
      {
        timeout: 10_000,
        timeoutMsg: "Ambient Glass switch was not checked for the glass-on state",
      }
    );
    await toggle.click();
    await browser.waitUntil(
      async () => (await toggle.getAttribute("aria-checked")) === "false",
      {
        timeout: 10_000,
        timeoutMsg: "Ambient Glass switch did not turn off",
      }
    );
    const storedOff = await browser.execute(() => {
      const raw = localStorage.getItem("customizable");
      return raw ? JSON.parse(raw)?.glass?.overlay : null;
    });
    expect(storedOff).toBe(false);

    await focusOverlayWindow();
    const liveOff = await waitForOverlayState(
      (s) =>
        !s.hasGlassClass && s.ambientCount === 0 && s.shellAlpha > 0.8,
      "overlay did not flip to glass-off live after dashboard Settings toggle"
    );
    expect(liveOff.shellAlpha).toBeGreaterThan(before.shellAlpha + 0.2);
    const timeOriginAfterToggle = await browser.execute(
      () => performance.timeOrigin
    );
    expect(timeOriginAfterToggle).toBe(timeOrigin);

    await openDashboardSettings();
    const toggleAgain = await $('#overlay-glass [role="switch"]');
    await toggleAgain.waitForExist({ timeout: 10_000 });
    await toggleAgain.click();
    await browser.waitUntil(
      async () => (await toggleAgain.getAttribute("aria-checked")) === "true",
      {
        timeout: 10_000,
        timeoutMsg: "Ambient Glass switch did not turn back on",
      }
    );

    await focusOverlayWindow();
    const liveOn = await waitForOverlayState(
      (s) =>
        s.hasGlassClass &&
        s.ambientCount === 1 &&
        s.ambientWidth > 0 &&
        s.shellAlpha < 0.8,
      "overlay did not flip back to glass-on live after dashboard Settings toggle"
    );
    expect(liveOn.shellAlpha).toBeLessThan(before.shellAlpha + 0.05);
    const alphaBeforeSlider = liveOn.shellAlpha;

    await focusDashboardWindow();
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
        s.hasGlassClass &&
        s.ambientCount === 1 &&
        s.shellAlpha < alphaBeforeSlider - 0.02,
      "overlay glass alpha did not follow the Transparency slider"
    );
    expect(afterSlider.shellAlpha).toBeLessThan(alphaBeforeSlider);
    const timeOriginAfterSlider = await browser.execute(
      () => performance.timeOrigin
    );
    expect(timeOriginAfterSlider).toBe(timeOrigin);
  });
});
