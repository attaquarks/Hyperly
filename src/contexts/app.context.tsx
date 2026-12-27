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
  resolveSavedAiSelection,
  resolveSavedSttSelection,
} from "@/lib";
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
        } catch (e) {
          return false;
        }

        return true;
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
  const [systemPrompt, setSystemPrompt] = useState<string>(
    safeLocalStorage.getItem(STORAGE_KEYS.SYSTEM_PROMPT) ||
      DEFAULT_SYSTEM_PROMPT
  );

  const [selectedAudioDevices, setSelectedAudioDevices] = useState<{
    input: { id: string; name: string };
    output: { id: string; name: string };
  }>(() => {
    const savedDevices = safeLocalStorage.getItem(
      STORAGE_KEYS.SELECTED_AUDIO_DEVICES
    );
    if (savedDevices) {
      try {
        return JSON.parse(savedDevices);
      } catch {
        // Return default on parse error
      }
    }

    return {
      input: { id: "", name: "" },
      output: { id: "", name: "" },
    };
  });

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

  const [screenshotConfiguration, setScreenshotConfiguration] =
    useState<ScreenshotConfig>({
      mode: "manual",
      autoPrompt: "Analyze this screenshot and provide insights",
      enabled: true,
    });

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

  // Function to load AI, STT, system prompt and screenshot config data from storage
  const loadData = () => {
    // Load system prompt
    const savedSystemPrompt = safeLocalStorage.getItem(
      STORAGE_KEYS.SYSTEM_PROMPT
    );
    if (savedSystemPrompt) {
      setSystemPrompt(savedSystemPrompt || DEFAULT_SYSTEM_PROMPT);
    }

    // Load screenshot configuration
    const savedScreenshotConfig = safeLocalStorage.getItem(
      STORAGE_KEYS.SCREENSHOT_CONFIG
    );
    if (savedScreenshotConfig) {
      try {
        const parsed = JSON.parse(savedScreenshotConfig);
        if (typeof parsed === "object" && parsed !== null) {
          setScreenshotConfiguration({
            mode: parsed.mode || "manual",
            autoPrompt:
              parsed.autoPrompt ||
              "Analyze this screenshot and provide insights",
            enabled: parsed.enabled !== undefined ? parsed.enabled : false,
          });
        }
      } catch {
        console.warn("Failed to parse screenshot configuration");
      }
    }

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

    // Load selected AI provider. Resolve against the freshly loaded list — a
    // saved id that no longer exists (deleted custom provider, or a stale
    // selection from a previous run) is cleared, never resurrected.
    const savedSelectedAi = safeLocalStorage.getItem(
      STORAGE_KEYS.SELECTED_AI_PROVIDER
    );
    if (savedSelectedAi) {
      try {
        const parsed = JSON.parse(savedSelectedAi);
        if (parsed && typeof parsed === "object") {
          const savedSelection = {
            provider: parsed.provider ?? "",
            variables: parsed.variables ?? {},
          };
          const resolved = resolveSavedAiSelection(savedSelection, [
            ...AI_PROVIDERS,
            ...aiList,
          ]);
          setSelectedAIProvider(resolved.selection);
          if (resolved.changed) {
            safeLocalStorage.removeItem(STORAGE_KEYS.SELECTED_AI_PROVIDER);
            if (savedSelection.provider) {
              removeProviderVariables("ai", savedSelection.provider);
            }
          }
        }
      } catch {
        console.warn("Failed to parse selected AI provider");
      }
    }

    // Load selected STT provider. D9: a selection saved before
    // Speechmatics/Rev.ai were removed (or for a deleted custom provider)
    // falls back to the first built-in so the queue never throws "Speech
    // provider config not found". Resolve against the freshly loaded sttList,
    // NOT the stale customSttProviders state from this render's closure.
    const savedSelectedStt = safeLocalStorage.getItem(
      STORAGE_KEYS.SELECTED_STT_PROVIDER
    );
    if (savedSelectedStt) {
      try {
        const parsed = JSON.parse(savedSelectedStt);
        if (parsed && typeof parsed === "object") {
          const savedSelection = {
            provider: parsed.provider ?? "",
            variables: parsed.variables ?? {},
          };
          const knownStt = [...SPEECH_TO_TEXT_PROVIDERS, ...sttList];
          const resolved = resolveSavedSttSelection(
            savedSelection,
            knownStt,
            SPEECH_TO_TEXT_PROVIDERS[0]?.id ?? ""
          );
          setSelectedSttProvider(resolved.selection);
          if (resolved.changed) {
            if (savedSelection.provider) {
              removeProviderVariables("stt", savedSelection.provider);
            }
            if (resolved.selection.provider) {
              safeLocalStorage.setItem(
                STORAGE_KEYS.SELECTED_STT_PROVIDER,
                JSON.stringify(resolved.selection)
              );
            } else {
              safeLocalStorage.removeItem(STORAGE_KEYS.SELECTED_STT_PROVIDER);
            }
          }
        }
      } catch {
        console.warn("Failed to parse selected STT provider");
      }
    }

    // Load customizable state
    const customizableState = getCustomizableState();
    setCustomizable(customizableState);

    updateCursor(customizableState.cursor.type || "default");

    const stored = safeLocalStorage.getItem(STORAGE_KEYS.CUSTOMIZABLE);
    if (!stored) {
      // save the default state
      setCustomizableState(customizableState);
    }

    // Load selected audio devices
    const savedAudioDevices = safeLocalStorage.getItem(
      STORAGE_KEYS.SELECTED_AUDIO_DEVICES
    );
    if (savedAudioDevices) {
      try {
        const parsed = JSON.parse(savedAudioDevices);
        if (parsed && typeof parsed === "object") {
          setSelectedAudioDevices(parsed);
        }
      } catch {
        console.warn("Failed to parse selected audio devices");
      }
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

  // Load data on mount
  useEffect(() => {
    loadData();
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

  // Latest loadData for the storage listener (registered once). Without this
  // ref the listener permanently closed over the first render's state.
  const loadDataRef = useRef(loadData);
  loadDataRef.current = loadData;

  // Listen to storage events for real-time sync (e.g., multi-tab)
  useEffect(() => {
    const handleStorageChange = (e: StorageEvent) => {
      // Sync supportsImages across windows
      if (e.key === STORAGE_KEYS.SUPPORTS_IMAGES && e.newValue !== null) {
        setSupportsImagesState(e.newValue === "true");
      }

      if (
        e.key === STORAGE_KEYS.CUSTOM_AI_PROVIDERS ||
        e.key === STORAGE_KEYS.SELECTED_AI_PROVIDER ||
        e.key === STORAGE_KEYS.AI_PROVIDER_VISION_OVERRIDES ||
        e.key === STORAGE_KEYS.CUSTOM_SPEECH_PROVIDERS ||
        e.key === STORAGE_KEYS.SELECTED_STT_PROVIDER ||
        e.key === STORAGE_KEYS.SYSTEM_PROMPT ||
        e.key === STORAGE_KEYS.SCREENSHOT_CONFIG ||
        e.key === STORAGE_KEYS.CUSTOMIZABLE ||
        e.key === STORAGE_KEYS.SELECTED_AUDIO_DEVICES
      ) {
        loadDataRef.current();
      }
    };
    window.addEventListener("storage", handleStorageChange);
    return () => window.removeEventListener("storage", handleStorageChange);
  }, []);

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

  // Sync selected AI to localStorage
  useEffect(() => {
    if (selectedAIProvider.provider) {
      safeLocalStorage.setItem(
        STORAGE_KEYS.SELECTED_AI_PROVIDER,
        JSON.stringify(selectedAIProvider)
      );
    }
  }, [selectedAIProvider]);

  // Sync selected STT to localStorage
  useEffect(() => {
    if (selectedSttProvider.provider) {
      safeLocalStorage.setItem(
        STORAGE_KEYS.SELECTED_STT_PROVIDER,
        JSON.stringify(selectedSttProvider)
      );
    }
  }, [selectedSttProvider]);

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
    if (provider && !allAiProviders.some((p) => p.id === provider)) {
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
      safeLocalStorage.removeItem(STORAGE_KEYS.SELECTED_AI_PROVIDER);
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
    if (provider && !allSttProviders.some((p) => p.id === provider)) {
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
      safeLocalStorage.removeItem(STORAGE_KEYS.SELECTED_STT_PROVIDER);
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
