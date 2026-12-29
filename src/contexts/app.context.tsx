import {
  AI_PROVIDERS,
  DEFAULT_SYSTEM_PROMPT,
  SPEECH_TO_TEXT_PROVIDERS,
  STORAGE_KEYS,
} from "@/config";
import {
  getPlatform,
  safeLocalStorage,
  updateCustomAiProvider,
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
import {
  subscribeSettingsChanged,
  watchCosmeticStorageEvents,
  refreshKnownProviderIds,
} from "@/lib/rust/settings-sync";
import { getShortcutsConfig, getVisionOverrides, setVisionOverride } from "@/lib/storage";
import {
  getProviderVariables,
  removeProviderVariables,
  setProviderVariables,
} from "@/lib/storage/provider-variables";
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
import { IContextType, ScreenshotConfig, TYPE_PROVIDER } from "@/types";
import curl2Json from "@bany/curl-to-json";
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

const validateAndProcessCurlProviders = (
  providersJson: string,
  providerType: "AI" | "STT"
): TYPE_PROVIDER[] => {
  try {
    const parsed = JSON.parse(providersJson);
    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed
      .filter((p) => {
        try {
          curl2Json(p.curl);
          return true;
        } catch {
          return false;
        }
      })
      .map((p) => {
        const provider = { ...p, isCustom: true };
        if (providerType === "STT" && provider.curl) {
          provider.curl = provider.curl.replace(/AUDIO_BASE64/g, "AUDIO");
        }
        return provider;
      });
  } catch (e) {
    console.warn(`Failed to parse custom ${providerType} providers`, e);
    return [];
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

  // Function to load Rust-backed settings and local cosmetic prefs.
  const loadData = () => {
    setSystemPromptState(
      getSetting<string>(SETTINGS_KEYS.SYSTEM_PROMPT, DEFAULT_SYSTEM_PROMPT)
    );
    setScreenshotConfigurationState(
      getSetting<ScreenshotConfig>(SETTINGS_KEYS.SCREENSHOT_CONFIG, {
        mode: "auto",
        autoPrompt: "Analyze this screenshot and provide insights",
        enabled: true,
      })
    );

    // Load custom AI providers
    const savedAi = safeLocalStorage.getItem(STORAGE_KEYS.CUSTOM_AI_PROVIDERS);
    let aiList: TYPE_PROVIDER[] = [];
    if (savedAi) {
      aiList = validateAndProcessCurlProviders(savedAi, "AI");
    }
    setCustomAiProviders(aiList);
    setVisionOverrides(getVisionOverrides());

    // Load custom STT providers
    const savedStt = safeLocalStorage.getItem(
      STORAGE_KEYS.CUSTOM_SPEECH_PROVIDERS
    );
    let sttList: TYPE_PROVIDER[] = [];
    if (savedStt) {
      sttList = validateAndProcessCurlProviders(savedStt, "STT");
    }
    setCustomSttProviders(sttList);

    // Load selected AI provider. Rust stores only the id string; variables
    // live in the separate ai_provider_variables map. Resolve against the
    // freshly loaded list PLUS ids known in the Rust provider store: an import
    // via provider_import_legacy emits settings-changed "*" before the
    // dashboard mirrors the new provider into localStorage, so treating it as
    // unknown would wipe the freshly imported selection and variables.
    const savedAiId = parseSelectedProviderId(
      getSetting<unknown>(SETTINGS_KEYS.SELECTED_AI_PROVIDER, "")
    );
    const savedAiSelection = {
      provider: savedAiId,
      variables: savedAiId ? getProviderVariables("ai", savedAiId) : {},
    };
    const resolvedAi = resolveSavedAiSelection(
      savedAiSelection,
      rustKnownProviders(
        [...AI_PROVIDERS, ...aiList],
        getKnownProviderIds().ai
      )
    );
    setSelectedAIProvider(resolvedAi.selection);
    if (resolvedAi.changed) {
      if (savedAiId) removeProviderVariables("ai", savedAiId);
      void setSetting(
        SETTINGS_KEYS.SELECTED_AI_PROVIDER,
        resolvedAi.selection.provider || ""
      );
    }

    const savedSttId = parseSelectedProviderId(
      getSetting<unknown>(SETTINGS_KEYS.SELECTED_STT_PROVIDER, "")
    );
    const savedSttSelection = {
      provider: savedSttId,
      variables: savedSttId ? getProviderVariables("stt", savedSttId) : {},
    };
    const knownStt = rustKnownProviders(
      [...SPEECH_TO_TEXT_PROVIDERS, ...sttList],
      getKnownProviderIds().stt
    );
    const resolvedStt = resolveSavedSttSelection(
      savedSttSelection,
      knownStt,
      SPEECH_TO_TEXT_PROVIDERS[0]?.id ?? ""
    );
    setSelectedSttProvider(resolvedStt.selection);
    if (resolvedStt.changed) {
      if (savedSttId) removeProviderVariables("stt", savedSttId);
      void setSetting(
        SETTINGS_KEYS.SELECTED_STT_PROVIDER,
        resolvedStt.selection.provider || ""
      );
    }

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
      // type means the VISIBLE default — coercing a missing setting to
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

  // Load data on mount; resync once the boot import has populated the cache.
  // Refresh known Rust provider ids before loadData so a provider imported
  // into Rust is never treated as deleted by localStorage-only resolution.
  useEffect(() => {
    void refreshSettings()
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

    if (selectedAIProvider.provider) {
      setProviderVariables("ai", selectedAIProvider.provider, selectedAIProvider.variables);
    }
    const nextVariables =
      provider !== selectedAIProvider.provider && Object.keys(variables).length === 0
        ? getProviderVariables("ai", provider)
        : variables;
    if (provider) {
      setProviderVariables("ai", provider, nextVariables);
    } else {
      // Deleting the selected provider must not leave its id behind in
      // storage (otherwise the next loadData resurrects the dead selection).
      void setSetting(SETTINGS_KEYS.SELECTED_AI_PROVIDER, "");
    }

    // Update supportsImages immediately when provider changes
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

    if (selectedSttProvider.provider) {
      setProviderVariables("stt", selectedSttProvider.provider, selectedSttProvider.variables);
    }
    const nextVariables =
      provider !== selectedSttProvider.provider && Object.keys(variables).length === 0
        ? getProviderVariables("stt", provider)
        : variables;
    if (provider) {
      setProviderVariables("stt", provider, nextVariables);
    } else {
      void setSetting(SETTINGS_KEYS.SELECTED_STT_PROVIDER, "");
    }

    setSelectedSttProvider({ provider, variables: nextVariables });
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
        const ok = updateCustomAiProvider(providerId, rebuilt);
        if (ok) loadData();
        return ok;
      }
      if (supported && !(provider.curl ?? "").includes("{{IMAGE}}")) {
        return false;
      }
      const ok = updateCustomAiProvider(providerId, {
        supportsImages: supported,
      });
      if (ok) loadData();
      return ok;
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
  // context value and flips its CSS surface immediately — no Rust round trip.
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
