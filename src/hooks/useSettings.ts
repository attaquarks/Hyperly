import { useEffect, useRef, useState } from "react";
import { useApp } from "@/contexts";
import { extractVariables, deleteAllConversations, fetchProviderModels } from "@/lib";
import { ModelListState, TYPE_PROVIDER } from "@/types";

export const useSettings = () => {
  const {
    screenshotConfiguration,
    setScreenshotConfiguration,
    allAiProviders,
    allSttProviders,
    selectedAIProvider,
    selectedSttProvider,
    onSetSelectedAIProvider,
    onSetSelectedSttProvider,
  } = useApp();
  const [variables, setVariables] = useState<{ key: string; value: string }[]>(
    []
  );
  const [sttVariables, setSttVariables] = useState<
    {
      key: string;
      value: string;
    }[]
  >([]);

  const [showDeleteConfirmDialog, setShowDeleteConfirmDialog] = useState(false);
  const [modelList, setModelList] = useState<ModelListState>({
    status: "idle",
    models: [],
  });

  const handleScreenshotModeChange = (value: "auto" | "manual") => {
    setScreenshotConfiguration({ ...screenshotConfiguration, mode: value });
  };

  const handleScreenshotPromptChange = (value: string) => {
    setScreenshotConfiguration({ ...screenshotConfiguration, autoPrompt: value });
  };

  const handleScreenshotEnabledChange = (enabled: boolean) => {
    // License gating removed: screenshot mode is always allowed to be toggled.
    setScreenshotConfiguration({ ...screenshotConfiguration, enabled });
  };

  const withOcr = (
    patch: Partial<NonNullable<typeof screenshotConfiguration.ocr>>
  ) => {
    const ocr = {
      captureMode: "full" as const,
      mode: "manual" as const,
      autoPrompt: "Analyze this from screen",
      ...(screenshotConfiguration.ocr ?? {}),
      ...patch,
    };
    setScreenshotConfiguration({ ...screenshotConfiguration, ocr });
  };

  const handleOcrCaptureModeChange = (value: "full" | "selection") => {
    withOcr({ captureMode: value });
  };

  const handleOcrModeChange = (value: "auto" | "manual") => {
    withOcr({ mode: value });
  };

  const handleOcrPromptChange = (value: string) => {
    withOcr({ autoPrompt: value });
  };


  // Derive the provider DEFINITION, not just the selected id: when a custom
  // provider's curl is edited/rebuilt (same id, new definition), the variable
  // list must refresh too. Depending only on `.provider` left stale fields.
  const selectedAiDefinition = allAiProviders.find(
    (p) => p.id === selectedAIProvider.provider
  );
  const selectedSttDefinition = allSttProviders.find(
    (p) => p.id === selectedSttProvider.provider
  );
  const selectedAiCurl = selectedAiDefinition?.curl ?? "";
  const selectedSttCurl = selectedSttDefinition?.curl ?? "";

  useEffect(() => {
    if (selectedAIProvider.provider && selectedAiDefinition) {
      setVariables(extractVariables(selectedAiCurl));
    } else if (!selectedAIProvider.provider) {
      setVariables([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedAIProvider.provider, selectedAiCurl]);

  useEffect(() => {
    if (selectedSttProvider.provider && selectedSttDefinition) {
      setSttVariables(extractVariables(selectedSttCurl));
    } else if (!selectedSttProvider.provider) {
      setSttVariables([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedSttProvider.provider, selectedSttCurl]);

  // Guards against a slow response for a previously selected provider
  // overwriting the list of the current one.
  const modelRequestRef = useRef(0);

  const loadModels = (
    provider: TYPE_PROVIDER,
    variables: Record<string, string>,
    keepModels = false
  ) => {
    const requestId = ++modelRequestRef.current;
    setModelList((prev) => ({
      status: "loading",
      models: keepModels ? prev.models : [],
    }));
    fetchProviderModels(provider, variables).then((result) => {
      if (requestId !== modelRequestRef.current) return;
      if (result.status === "ok") {
        setModelList({ status: "ok", models: result.models });
      } else if (result.status === "unsupported") {
        setModelList({ status: "unsupported", models: [] });
      } else {
        setModelList({ status: "error", models: [], error: result.message });
      }
    });
  };

  // Model auto-detect: fetch the provider's model list when the selection
  // changes — but only unprompted when the request can't fail for missing
  // credentials, i.e. an API key is already stored or the endpoint is local
  // and keyless. Otherwise the user triggers the fetch with the refresh
  // button once they've entered the key (the key input commits per
  // keystroke, so watching it would fire a request per character).
  useEffect(() => {
    const provider = allAiProviders.find(
      (p) => p.id === selectedAIProvider.provider
    );
    if (!provider) {
      modelRequestRef.current++;
      setModelList({ status: "idle", models: [] });
      return;
    }
    const needsKey = provider.curl.includes("{{API_KEY}}");
    const hasKey = !!selectedAIProvider.variables?.api_key?.trim();
    const isLocal = /localhost|127\.0\.0\.1/.test(provider.curl);
    if (needsKey && !hasKey && !isLocal) {
      modelRequestRef.current++;
      setModelList({ status: "idle", models: [] });
      return;
    }
    loadModels(provider, selectedAIProvider.variables);
  }, [selectedAIProvider.provider]);

  const refreshModels = () => {
    const provider = allAiProviders.find(
      (p) => p.id === selectedAIProvider.provider
    );
    if (!provider) return;
    loadModels(provider, selectedAIProvider.variables, true);
  };

  const handleDeleteAllChatsConfirm = async () => {
    try {
      await deleteAllConversations();
      setShowDeleteConfirmDialog(false);
    } catch (error) {
      console.error("Failed to delete all conversations:", error);
    }
  };

  return {
    screenshotConfiguration,
    setScreenshotConfiguration,
    handleScreenshotModeChange,
    handleScreenshotPromptChange,
    handleScreenshotEnabledChange,
    handleOcrCaptureModeChange,
    handleOcrModeChange,
    handleOcrPromptChange,
    allAiProviders,
    allSttProviders,
    selectedAIProvider,
    selectedSttProvider,
    onSetSelectedAIProvider,
    onSetSelectedSttProvider,
    handleDeleteAllChatsConfirm,
    showDeleteConfirmDialog,
    setShowDeleteConfirmDialog,
    variables,
    sttVariables,
    modelList,
    refreshModels,
  };
};
