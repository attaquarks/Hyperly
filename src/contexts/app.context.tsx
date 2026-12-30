import {
  AI_PROVIDERS,
  DEFAULT_SYSTEM_PROMPT,
  SPEECH_TO_TEXT_PROVIDERS,
  STORAGE_KEYS,
} from "@/config";
import {
  getPlatform,
  safeLocalStorage,
  parseSelectedProviderId,
  resolveSavedAiSelection,
  resolveSavedSttSelection,
} from "@/lib";
import {
  getSetting,
  setSetting,
  refreshSettings,
  SETTINGS_KEYS,
} from "@/lib/rust/settings";
import {
  getKnownProviderIds,
  rustKnownProviders,
} from "@/lib/rust/provider-ids";
import { importLegacyAiState } from "@/lib/rust/ai-legacy";
import { importLegacySttState } from "@/lib/rust/stt-legacy";
import { sttProviderSave } from "@/lib/rust/stt";
import {
  buildSttProviderSaveInput,
  detailToSttProvider,
  sttVariablesFromDetail,
} from "@/lib/stt-profile";
import {
  providerGet,
  providerList,
  providerSave,
  type ProviderDetail,
  type ProviderSummary,
} from "@/lib/rust/providers";
import {
  curlFromTemplate,
  templateFromCurl,
  templateHasImageSlot,
} from "@/lib/rust/provider-template";
import {
  isSecretVariableKey,
} from "@/lib/secret-variables.ts";
import {
  subscribeSettingsChanged,
  watchCosmeticStorageEvents,
  refreshKnownProviderIds,
} from "@/lib/rust/settings-sync";
import { getShortcutsConfig, getVisionOverrides, setVisionOverride } from "@/lib/storage";
import { getProviderVariables } from "@/lib/storage/provider-variables";
import { buildByokProvider } from "@/lib/byok";
import {
  providerModelValue,
  resolveProviderVisionSupport,
} from "@/lib/provider-vision";
import type { VisionOverrides } from "@/lib/provider-vision";
import {
  getCustomizableState,
  setCustomizableState,
  updateAppIconVisibility,
  updateAlwaysOnTop,
  updateOverlayGlass,
  CustomizableState,
  DEFAULT_CUSTOMIZABLE_STATE,
  CursorType,
  updateCursorType,
} from "@/lib/storage";
import { DEFAULT_OCR_CONFIG, IContextType, ScreenshotConfig, TYPE_PROVIDER } from "@/types";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  ReactNode,
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";

const detailToAiProvider = (detail: ProviderDetail): TYPE_PROVIDER => {
  const template = detail.template;
  const curl = template ? curlFromTemplate(template) : "";
  const body =
    template?.body && typeof template.body === "object" && !Array.isArray(template.body)
      ? (template.body as Record<string, unknown>)
      : {};
  const rawModel = body.model;
  const model = typeof rawModel === "string" ? rawModel : "";
  const baseUrl = template?.url
    ? template.url.replace(/\/chat\/completions.*$/, "")
    : "";
  const isBuiltIn = AI_PROVIDERS.some((provider) => provider.id === detail.id);
  return {
    id: detail.id,
    name: detail.name,
    isCustom: !isBuiltIn,
    curl,
    responseContentPath:
      template?.responseContentPath ?? "choices[0].message.content",
    streaming: detail.streaming,
    supportsImages:
      detail.supportsImages ?? templateHasImageSlot(template),
    ...(!isBuiltIn && baseUrl
      ? {
          byok: {
            baseUrl,
            apiKey: "",
            model,
          },
        }
      : {}),
  };
};

const detailVariables = (detail: ProviderDetail | undefined): Record<string, string> => {
  const variables: Record<string, string> = {
    ...(detail?.variables ?? {}),
  };
  if (detail?.secretMask) variables.api_key = detail.secretMask;
  return variables;
};

const isMaskedSecret = (value: string | undefined): boolean =>
  typeof value === "string" && value.includes("*");

const splitAiVariables = (
  variables: Record<string, string>
): { variables: Record<string, string>; apiKey?: string } => {
  const nonSecret: Record<string, string> = {};
  let apiKey: string | undefined;
  for (const [key, value] of Object.entries(variables || {})) {
    if (typeof value !== "string") continue;
    if (isSecretVariableKey(key)) {
      if (key.toLowerCase() === "api_key" && value.trim() && !isMaskedSecret(value)) {
        apiKey = value.trim();
      }
      continue;
    }
    nonSecret[key] = value;
  }
  return { variables: nonSecret, apiKey };
};

const persistAiProvider = async (
  provider: TYPE_PROVIDER,
  variables: Record<string, string>
): Promise<ProviderSummary | null> => {
  const providerId = provider.id;
  if (!providerId || !provider.curl?.trim()) return null;
  try {
    const extracted = templateFromCurl(provider.curl, {
      responseContentPath: provider.responseContentPath ?? null,
      streaming: provider.streaming === true,
      scrubSecrets: true,
    });
    const split = splitAiVariables(variables);
    const apiKey = split.apiKey ?? extracted.apiKey;
    return await providerSave({
      id: providerId,
      kind: "ai",
      name: provider.name || providerId,
      template: extracted.template,
      variables: split.variables,
      supportsImages:
        provider.supportsImages ?? provider.curl.includes("{{IMAGE}}"),
      streaming: provider.streaming === true,
      ...(apiKey ? { apiKey } : {}),
    });
  } catch (error) {
    console.warn("Could not persist AI provider", providerId, error);
    return null;
  }
};

const persistSttProvider = async (
  provider: TYPE_PROVIDER,
  variables: Record<string, string>
): Promise<void> => {
  try {
    await sttProviderSave(buildSttProviderSaveInput(provider, variables));
  } catch (error) {
    console.warn("Could not persist STT provider", provider.id, error);
  }
};

// Create the context
const AppContext = createContext<IContextType | undefined>(undefined);

// Create the provider component
export const AppProvider = ({ children }: { children: ReactNode }) => {
  const [systemPrompt, setSystemPromptState] = useState<string>(
    getSetting<string>(SETTINGS_KEYS.SYSTEM_PROMPT, DEFAULT_SYSTEM_PROMPT)
  );
  // Persist every effective system-prompt change to the Rust settings store.
  // Keep the write outside the React state updater so StrictMode/dev cannot
  // double-invoke it (F07 R10).
  const setSystemPrompt: typeof setSystemPromptState = (value) => {
    const next =
      typeof value === "function" ? value(systemPrompt) : value;
    setSystemPromptState(next);
    void setSetting(SETTINGS_KEYS.SYSTEM_PROMPT, next);
  };

  const [selectedAudioDevices, setSelectedAudioDevicesState] = useState<{
    input: { id: string; name: string };
    output: { id: string; name: string };
  }>(() =>
    getSetting(SETTINGS_KEYS.SELECTED_AUDIO_DEVICES, {
      input: { id: "", name: "" },
      output: { id: "", name: "" },
    })
  );
  const setSelectedAudioDevices: typeof setSelectedAudioDevicesState = (
    value
  ) => {
    const next =
      typeof value === "function" ? value(selectedAudioDevices) : value;
    setSelectedAudioDevicesState(next);
    void setSetting(SETTINGS_KEYS.SELECTED_AUDIO_DEVICES, next);
  };

  // AI Providers
  const [customAiProviders, setCustomAiProviders] = useState<TYPE_PROVIDER[]>(
    []
  );
  const [selectedAIProvider, setSelectedAIProvider] = useState<{
    provider: string;
    variables: Record<string, string>;
  }>({
    provider: "",
    variables: {},
  });

  // STT Providers
  const [customSttProviders, setCustomSttProviders] = useState<TYPE_PROVIDER[]>(
    []
  );
  const [selectedSttProvider, setSelectedSttProvider] = useState<{
    provider: string;
    variables: Record<string, string>;
  }>({
    provider: "",
    variables: {},
  });

  const [screenshotConfiguration, setScreenshotConfigurationState] =
    useState<ScreenshotConfig>({
      mode: "auto",
      autoPrompt: "Analyze this screenshot and provide insights",
      enabled: true,
      ocr: DEFAULT_OCR_CONFIG,
    });
  const setScreenshotConfiguration: typeof setScreenshotConfigurationState = (
    value
  ) => {
    const next =
      typeof value === "function" ? value(screenshotConfiguration) : value;
    setScreenshotConfigurationState(next);
    void setSetting(SETTINGS_KEYS.SCREENSHOT_CONFIG, next);
  };

  // Unified Customizable State
  const [customizable, setCustomizable] = useState<CustomizableState>(
    DEFAULT_CUSTOMIZABLE_STATE
  );
  const [supportsImages, setSupportsImagesState] = useState<boolean>(() => {
    const stored = safeLocalStorage.getItem(STORAGE_KEYS.SUPPORTS_IMAGES);
    return stored === null ? true : stored === "true";
  });

  // Wrapper to sync supportsImages to localStorage
  const setSupportsImages = (value: boolean) => {
    setSupportsImagesState(value);
    safeLocalStorage.setItem(STORAGE_KEYS.SUPPORTS_IMAGES, String(value));
  };

  // Per-provider/model vision overrides saved by the dashboard check.
  const [visionOverrides, setVisionOverrides] = useState<VisionOverrides>(() =>
    getVisionOverrides()
  );

  useEffect(() => {
    // Sync shortcut config to the backend on startup.
    const syncShortcuts = async () => {
      try {
        const config = getShortcutsConfig();
        await invoke("update_shortcuts", { config });
      } catch (error) {
        console.error("Failed to synchronize shortcuts:", error);
      }
    };

    syncShortcuts();
  }, []);

  // Read AI providers + the selected AI provider/variables from Rust.
  const loadAiStateFromRust = async () => {
    try {
      const rows = (await providerList()).filter((row) => row.kind === "ai");
      const details = (
        await Promise.all(rows.map((row) => providerGet(row.id)))
      ).filter((detail): detail is ProviderDetail => detail !== null);
      const custom = details
        .filter(
          (detail) => !AI_PROVIDERS.some((builtIn) => builtIn.id === detail.id)
        )
        .map(detailToAiProvider);
      setCustomAiProviders(custom);

      const savedAiId = parseSelectedProviderId(
        getSetting<unknown>(SETTINGS_KEYS.SELECTED_AI_PROVIDER, "")
      );
      const known = rustKnownProviders(
        [...AI_PROVIDERS, ...custom],
        getKnownProviderIds().ai
      );
      const resolved = resolveSavedAiSelection(
        { provider: savedAiId, variables: {} },
        known
      );
      if (resolved.changed) {
        void setSetting(SETTINGS_KEYS.SELECTED_AI_PROVIDER, "");
      }
      const selectedId = resolved.selection.provider;
      const detail = details.find((row) => row.id === selectedId);
      setSelectedAIProvider({
        provider: selectedId,
        variables: detail
          ? detailVariables(detail)
          : selectedId
            ? getProviderVariables("ai", selectedId)
            : {},
      });
    } catch (error) {
      console.warn("Could not load AI providers from Rust", error);
    }
  };

  // Read STT providers + the selected STT provider/variables from Rust.
  const loadSttStateFromRust = async () => {
    try {
      const rows = (await providerList()).filter((row) => row.kind === "stt");
      const details = (
        await Promise.all(rows.map((row) => providerGet(row.id)))
      ).filter((detail): detail is ProviderDetail => detail !== null);
      const custom = details
        .filter(
          (detail) =>
            !SPEECH_TO_TEXT_PROVIDERS.some(
              (builtIn) => builtIn.id === detail.id
            )
        )
        .map(detailToSttProvider);
      setCustomSttProviders(custom);

      const savedSttId = parseSelectedProviderId(
        getSetting<unknown>(SETTINGS_KEYS.SELECTED_STT_PROVIDER, "")
      );
      const known = rustKnownProviders(
        [...SPEECH_TO_TEXT_PROVIDERS, ...custom],
        getKnownProviderIds().stt
      );
      const resolved = resolveSavedSttSelection(
        { provider: savedSttId, variables: {} },
        known,
        SPEECH_TO_TEXT_PROVIDERS[0]?.id ?? ""
      );
      if (resolved.changed) {
        void setSetting(
          SETTINGS_KEYS.SELECTED_STT_PROVIDER,
          resolved.selection.provider || ""
        );
      }
      const selectedId = resolved.selection.provider;
      const detail = details.find((row) => row.id === selectedId);
      const nextVariables = detail ? sttVariablesFromDetail(detail) : {};
      setSelectedSttProvider((prev) =>
        prev.provider === selectedId && Object.keys(prev.variables).length > 0
          ? prev
          : { provider: selectedId, variables: nextVariables }
      );
    } catch (error) {
      console.warn("Could not load STT providers from Rust", error);
    }
  };

  // Function to load Rust-backed settings and local cosmetic prefs.
  const loadData = () => {
    setSystemPromptState(
      getSetting<string>(SETTINGS_KEYS.SYSTEM_PROMPT, DEFAULT_SYSTEM_PROMPT)
    );
    const storedScreenshot = getSetting<ScreenshotConfig>(
      SETTINGS_KEYS.SCREENSHOT_CONFIG,
      {
        mode: "auto",
        autoPrompt: "Analyze this screenshot and provide insights",
        enabled: true,
      }
    );
    setScreenshotConfigurationState({
      mode: storedScreenshot.mode,
      autoPrompt: storedScreenshot.autoPrompt,
      enabled: storedScreenshot.enabled,
      ocr: { ...DEFAULT_OCR_CONFIG, ...(storedScreenshot.ocr ?? {}) },
    });

    // Load AI/STT providers + selected providers from the Rust provider store.
    // Legacy localStorage providers are imported once before this runs.
    void loadAiStateFromRust();
    void loadSttStateFromRust();
    setVisionOverrides(getVisionOverrides());

    // Load customizable state (local cosmetic pref)
    const customizableState = getCustomizableState();
    setCustomizable(customizableState);

    updateCursor(customizableState.cursor.type || "default");

    const stored = safeLocalStorage.getItem(STORAGE_KEYS.CUSTOMIZABLE);
    if (!stored) {
      // save the default state
      setCustomizableState(customizableState);
    }

    // Load selected audio devices from the Rust settings store.
    const parsedDevices = getSetting<{
      input?: { id: string; name: string };
      output?: { id: string; name: string };
    } | null>(SETTINGS_KEYS.SELECTED_AUDIO_DEVICES, null);
    if (parsedDevices && typeof parsedDevices === "object") {
      setSelectedAudioDevicesState({
        input: parsedDevices.input ?? { id: "", name: "" },
        output: parsedDevices.output ?? { id: "", name: "" },
      });
    }
  };

  const updateCursor = (type: CursorType | undefined) => {
    try {
      const currentWindow = getCurrentWindow();
      const platform = getPlatform();
      // For Linux, always use default cursor
      if (platform === "linux") {
        document.documentElement.style.setProperty("--cursor-type", "default");
        return;
      }
      const windowLabel = currentWindow.label;

      if (windowLabel === "dashboard") {
        // For dashboard, always use default cursor
        document.documentElement.style.setProperty("--cursor-type", "default");
        return;
      }

      // For overlay windows (main, capture-overlay-*, history-wing). An unset
      // type means the VISIBLE default â€” coercing a missing setting to
      // "invisible" here is what hid the OS cursor inside the overlay and
      // left a stale hidden cursor over the overlay's region after it was
      // hidden (the Win32 cursor shape is only re-set by the next window's
      // WM_SETCURSOR, so the foreground app showed no pointer).
      const safeType = type || "default";
      const cursorValue = type === "invisible" ? "none" : safeType;
      document.documentElement.style.setProperty("--cursor-type", cursorValue);
    } catch (error) {
      document.documentElement.style.setProperty("--cursor-type", "default");
    }
  };

  // Latest loadData for listeners registered once (no first-render closure).
  const loadDataRef = useRef(loadData);
  loadDataRef.current = loadData;

  // Load data on mount; first import legacy AI/STT provider state into Rust
  // (verify-before-delete inside each import), then refresh the settings
  // snapshot and known provider ids before loadData.
  useEffect(() => {
    void importLegacyAiState()
      .catch((error) => console.warn("Legacy AI import failed", error))
      .then(() =>
        importLegacySttState().catch((error) =>
          console.warn("Legacy STT import failed", error)
        )
      )
      .then(() => refreshSettings())
      .then(refreshKnownProviderIds)
      .then(loadData);
    return subscribeSettingsChanged(() => loadDataRef.current());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Handle customizable settings on state changes
  useEffect(() => {
    const applyCustomizableSettings = async () => {
      try {
        await Promise.all([
          invoke("set_app_icon_visibility", {
            visible: customizable.appIcon.isVisible,
          }),
          invoke("set_always_on_top", {
            enabled: customizable.alwaysOnTop.isEnabled,
          }),
        ]);
      } catch (error) {
        console.error("Failed to apply customizable settings:", error);
      }
    };

    applyCustomizableSettings();
  }, [customizable]);

  // Listen for app icon hide/show events when window is toggled
  useEffect(() => {
    const handleAppIconVisibility = async (isVisible: boolean) => {
      try {
        await invoke("set_app_icon_visibility", { visible: isVisible });
      } catch (error) {
        console.error("Failed to set app icon visibility:", error);
      }
    };

    const unlistenHide = listen("handle-app-icon-on-hide", async () => {
      const currentState = getCustomizableState();
      // Only hide app icon if user has set it to hide mode
      if (!currentState.appIcon.isVisible) {
        await handleAppIconVisibility(false);
      }
    });

    const unlistenShow = listen("handle-app-icon-on-show", async () => {
      // Always show app icon when window is shown, regardless of user setting
      await handleAppIconVisibility(true);
    });

    return () => {
      unlistenHide.then((fn) => fn());
      unlistenShow.then((fn) => fn());
    };
  }, []);

  // Cosmetic prefs left local by F06 still use the storage-event bridge.
  // STORAGE_KEYS.CUSTOMIZABLE / SUPPORTS_IMAGES are intentionally local.
  useEffect(() =>
    watchCosmeticStorageEvents(
      () => loadDataRef.current(),
      (value) => setSupportsImagesState(value)
    ), []);

  // Check if the current AI provider/model supports images: an explicit
  // provider capability wins, then a per-model override from the dashboard's
  // vision check, then the request template's {{IMAGE}} slot.
  useEffect(() => {
    const provider = allAiProviders.find(
      (p) => p.id === selectedAIProvider.provider
    );
    if (provider) {
      setSupportsImages(
        resolveProviderVisionSupport(
          provider,
          selectedAIProvider.variables,
          visionOverrides
        )
      );
    } else {
      setSupportsImages(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    selectedAIProvider.provider,
    selectedAIProvider.variables?.model,
    customAiProviders,
    visionOverrides,
  ]);

  // Sync the selected AI id (string only) to the Rust settings store. Depend
  // on the id and skip when the cache already matches, so a settings-changed
  // reload cannot write the same value back in a loop.
  useEffect(() => {
    if (
      selectedAIProvider.provider &&
      getSetting<string>(SETTINGS_KEYS.SELECTED_AI_PROVIDER, "") !==
        selectedAIProvider.provider
    ) {
      void setSetting(
        SETTINGS_KEYS.SELECTED_AI_PROVIDER,
        selectedAIProvider.provider
      );
    }
  }, [selectedAIProvider.provider]);

  // Sync the selected STT id (string only) to the Rust settings store.
  useEffect(() => {
    if (
      selectedSttProvider.provider &&
      getSetting<string>(SETTINGS_KEYS.SELECTED_STT_PROVIDER, "") !==
        selectedSttProvider.provider
    ) {
      void setSetting(
        SETTINGS_KEYS.SELECTED_STT_PROVIDER,
        selectedSttProvider.provider
      );
    }
  }, [selectedSttProvider.provider]);

  // Computed all AI providers
  const allAiProviders: TYPE_PROVIDER[] = [
    ...AI_PROVIDERS,
    ...customAiProviders,
  ];

  // Computed all STT providers
  const allSttProviders: TYPE_PROVIDER[] = [
    ...SPEECH_TO_TEXT_PROVIDERS,
    ...customSttProviders,
  ];

  const onSetSelectedAIProvider = ({
    provider,
    variables,
  }: {
    provider: string;
    variables: Record<string, string>;
  }) => {
    const knownAi = rustKnownProviders(
      allAiProviders,
      getKnownProviderIds().ai
    );
    if (provider && !knownAi.some((p) => p.id === provider)) {
      console.warn(`Invalid AI provider ID: ${provider}`);
      return;
    }

    const nextVariables =
      provider !== selectedAIProvider.provider &&
      Object.keys(variables).length === 0
        ? getProviderVariables("ai", provider)
        : variables;
    if (!provider) {
      void setSetting(SETTINGS_KEYS.SELECTED_AI_PROVIDER, "");
    } else {
      void setSetting(SETTINGS_KEYS.SELECTED_AI_PROVIDER, provider);
    }

    const selectedProvider = allAiProviders.find((p) => p.id === provider);
    setSupportsImages(
      resolveProviderVisionSupport(
        selectedProvider,
        nextVariables,
        visionOverrides
      )
    );
    setSelectedAIProvider({
      provider,
      variables: nextVariables,
    });

    if (!provider || !selectedProvider) return;

    if (Object.keys(nextVariables).length > 0) {
      // Persisting the provider stores non-secret variables in SQLite and a
      // typed/replaced key in the OS keychain (never localStorage/DOM).
      void persistAiProvider(selectedProvider, nextVariables);
      return;
    }

    // Selecting a provider with no variables in hand: fetch the secret-free
    // row variables from Rust and merge them in WITHOUT overwriting the stored
    // variables with an empty map, and without clobbering anything the user has
    // already typed while the fetch was in flight (same guard as the STT path).
    void providerGet(provider)
      .then((detail) => {
        if (!detail) return;
        setSelectedAIProvider((prev) =>
          prev.provider === provider && Object.keys(prev.variables).length === 0
            ? { provider, variables: detailVariables(detail) }
            : prev
        );
      })
      .catch(() => undefined);
  };

  // Setter for selected STT with validation
  const onSetSelectedSttProvider = ({
    provider,
    variables,
  }: {
    provider: string;
    variables: Record<string, string>;
  }) => {
    const knownStt = rustKnownProviders(
      allSttProviders,
      getKnownProviderIds().stt
    );
    if (provider && !knownStt.some((p) => p.id === provider)) {
      console.warn(`Invalid STT provider ID: ${provider}`);
      return;
    }

    const providerChanged = provider !== selectedSttProvider.provider;
    const nextVariables =
      providerChanged && Object.keys(variables).length === 0
        ? {}
        : variables;
    // Only write the selected-id setting when the selection actually changes:
    // variable edits must not emit settings-changed and trigger a Rust reload
    // that can clobber in-flight edits with an older saved row.
    if (
      providerChanged ||
      getSetting<string>(SETTINGS_KEYS.SELECTED_STT_PROVIDER, "") !== provider
    ) {
      void setSetting(SETTINGS_KEYS.SELECTED_STT_PROVIDER, provider || "");
    }
    setSelectedSttProvider({ provider, variables: nextVariables });
    if (!provider) return;

    if (Object.keys(nextVariables).length > 0) {
      const selectedProvider = allSttProviders.find((p) => p.id === provider);
      if (selectedProvider) {
        // Persist non-secret profile/variables; any typed key is moved into
        // the OS keychain by Rust (never localStorage/DOM).
        void persistSttProvider(selectedProvider, nextVariables);
      }
      return;
    }

    // Selecting a provider with no variables in hand: fetch its saved
    // non-secret variables/mask from Rust instead of inventing defaults. Do
    // not overwrite edits the user already made while the fetch was in flight.
    void providerGet(provider)
      .then((detail) => {
        if (!detail) return;
        setSelectedSttProvider((prev) =>
          prev.provider === provider && Object.keys(prev.variables).length === 0
            ? { provider, variables: sttVariablesFromDetail(detail) }
            : prev
        );
      })
      .catch(() => undefined);
  };

  // Persist the vision capability for a provider/model. Custom providers get
  // their stored template rebuilt (BYOK records) or their explicit capability
  // flag updated; preconfigured providers store a per-model override.
  const setProviderVisionSupport = (
    providerId: string,
    supported: boolean
  ): boolean => {
    const provider = allAiProviders.find((p) => p.id === providerId);
    if (!provider) return false;
    if (provider.isCustom) {
      if (provider.byok) {
        const rebuilt = buildByokProvider(
          {
            name: provider.name ?? provider.byok.baseUrl,
            baseUrl: provider.byok.baseUrl,
            apiKey: provider.byok.apiKey,
            model: provider.byok.model,
            streaming: provider.streaming ?? false,
            supportsImages: supported,
          },
          "ai"
        );
        const nextProvider: TYPE_PROVIDER = {
          ...provider,
          ...rebuilt,
          id: providerId,
          isCustom: true,
        };
        void persistAiProvider(nextProvider, selectedAIProvider.variables).then(
          () => loadAiStateFromRust()
        );
        return true;
      }
      if (supported && !(provider.curl ?? "").includes("{{IMAGE}}")) {
        return false;
      }
      const nextProvider: TYPE_PROVIDER = {
        ...provider,
        supportsImages: supported,
      };
      void persistAiProvider(nextProvider, selectedAIProvider.variables).then(
        () => loadAiStateFromRust()
      );
      return true;
    }
    const model = providerModelValue(provider, selectedAIProvider.variables);
    const next = setVisionOverride(providerId, model, supported);
    setVisionOverrides(next);
    return true;
  };

  // Toggle handlers
  const toggleAppIconVisibility = async (isVisible: boolean) => {
    const newState = updateAppIconVisibility(isVisible);
    setCustomizable(newState);
    try {
      await invoke("set_app_icon_visibility", { visible: isVisible });
      loadData();
    } catch (error) {
      console.error("Failed to toggle app icon visibility:", error);
    }
  };

  const toggleAlwaysOnTop = async (isEnabled: boolean) => {
    const newState = updateAlwaysOnTop(isEnabled);
    setCustomizable(newState);
    try {
      await invoke("set_always_on_top", { enabled: isEnabled });
      loadData();
    } catch (error) {
      console.error("Failed to toggle always on top:", error);
    }
  };

  // The ambient-glass preference: storage only. The overlay shell reads the
  // context value and flips its CSS surface immediately â€” no Rust round trip.
  const toggleOverlayGlass = async (overlay: boolean) => {
    const newState = updateOverlayGlass(overlay);
    setCustomizable(newState);
  };

  const setCursorType = (type: CursorType) => {
    setCustomizable((prev) => ({ ...prev, cursor: { type } }));
    updateCursor(type);
    updateCursorType(type);
    loadData();
  };

  // Create the context value (extend IContextType accordingly)
  const value: IContextType = {
    systemPrompt,
    setSystemPrompt,
    allAiProviders,
    customAiProviders,
    selectedAIProvider,
    onSetSelectedAIProvider,
    allSttProviders,
    customSttProviders,
    selectedSttProvider,
    onSetSelectedSttProvider,
    screenshotConfiguration,
    setScreenshotConfiguration,
    customizable,
    toggleAppIconVisibility,
    toggleAlwaysOnTop,
    toggleOverlayGlass,
    loadData,
    selectedAudioDevices,
    setSelectedAudioDevices,
    setCursorType,
    supportsImages,
    setSupportsImages,
    setProviderVisionSupport,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
};

// Create a hook to access the context
export const useApp = () => {
  const context = useContext(AppContext);

  if (!context) {
    throw new Error("useApp must be used within a AppProvider");
  }

  return context;
};
