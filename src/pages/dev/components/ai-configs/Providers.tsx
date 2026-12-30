import { ApiKeyInput, Button, Header, Selection, Switch, TextInput } from "@/components";
import { UseSettingsReturn } from "@/types";
import { useApp } from "@/contexts";
import { RefreshCwIcon } from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/utils";
import {
  testProviderVision,
  type VisionProbeResult,
} from "@/lib/vision-probe";
import { providerCopySecret } from "@/lib/rust/providers";
import { providerTestDraft, providerTestSaved } from "@/lib/rust/ai";
import { templateFromCurl } from "@/lib/rust/provider-template";

export const Providers = ({
  allAiProviders,
  selectedAIProvider,
  onSetSelectedAIProvider,
  variables,
  modelList,
  refreshModels,
}: UseSettingsReturn) => {
  const { supportsImages, setProviderVisionSupport } = useApp();
  const [checkingVision, setCheckingVision] = useState(false);
  const [visionResult, setVisionResult] = useState<VisionProbeResult | null>(
    null
  );
  const [testingConnection, setTestingConnection] = useState(false);
  const [connectionResult, setConnectionResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const selectedProvider = allAiProviders?.find(
    (provider) => provider?.id === selectedAIProvider?.provider
  );

  const handleToggleVision = (supported: boolean) => {
    if (!selectedProvider?.id) return;
    setVisionResult(null);
    const ok = setProviderVisionSupport(selectedProvider.id, supported);
    if (!ok) {
      setVisionResult({
        status: "error",
        ok: false,
        message: supported
          ? "Could not enable vision: this provider's request template has no image input slot. Edit the provider to add image support."
          : "Could not update vision support for this provider.",
      });
    }
  };

  const handleCheckVision = async () => {
    if (!selectedProvider) return;
    setCheckingVision(true);
    setVisionResult(null);
    const outcome = await testProviderVision(
      selectedProvider,
      selectedAIProvider?.variables || {}
    );
    if (
      selectedProvider.id &&
      (outcome.status === "supported" || outcome.status === "unsupported")
    ) {
      const updated = setProviderVisionSupport(
        selectedProvider.id,
        outcome.status === "supported"
      );
      if (!updated && outcome.status === "supported") {
        setVisionResult({
          status: "error",
          ok: false,
          message:
            "The model supports vision, but this provider's request template has no image input slot. Edit the provider to enable it.",
        });
        setCheckingVision(false);
        return;
      }
    }
    setVisionResult(outcome);
    setCheckingVision(false);
  };

  const testAiConnection = async () => {
    if (!selectedProvider) return;
    setTestingConnection(true);
    setConnectionResult(null);
    const started = performance.now();
    try {
      const rawVariables = selectedAIProvider?.variables || {};
      const rawKey = rawVariables?.api_key || rawVariables?.API_KEY;
      const typedKey = rawKey && !rawKey.includes("*") ? rawKey : "";
      let outcome;
      if (!typedKey && selectedAIProvider.provider) {
        try {
          outcome = await providerTestSaved(selectedAIProvider.provider);
        } catch {
          outcome = undefined;
        }
      }
      if (!outcome) {
        const extracted = templateFromCurl(selectedProvider.curl, {
          responseContentPath: selectedProvider.responseContentPath ?? null,
          streaming: false,
          scrubSecrets: true,
        });
        const vars: Record<string, string> = {};
        for (const [key, value] of Object.entries(rawVariables)) {
          if (typeof value !== "string" || key.toLowerCase() === "api_key") continue;
          vars[key.toUpperCase()] = value;
        }
        outcome = await providerTestDraft({
          providerId: selectedProvider.id,
          template: extracted.template,
          variables: vars,
          apiKey: typedKey || extracted.apiKey || null,
        });
      }
      if (!outcome.ok) {
        throw new Error(outcome.message || "Provider returned an empty response");
      }
      setConnectionResult({
        ok: true,
        message: `✓ ${outcome.message || outcome.models?.slice(0, 1).join("") || "OK"} (${Math.round(
          performance.now() - started
        )} ms)`,
      });
    } catch (error) {
      setConnectionResult({
        ok: false,
        message: `✗ ${error instanceof Error ? error.message : String(error)}`,
      });
    } finally {
      setTestingConnection(false);
    }
  };

  const findKeyAndValue = (key: string) => {
    return variables?.find((v) => v?.key === key);
  };

  const apiKeyVar = findKeyAndValue("api_key");
  // Custom providers edit their API key inside the custom-provider block (the
  // curl/editor section), not here — hide the API key input for them and only
  // show it for built-in providers.
  const showApiKeyInput = !!apiKeyVar && selectedProvider?.isCustom !== true;
  const getApiKeyValue = () => {
    if (!apiKeyVar || !selectedAIProvider?.variables) return "";
    return selectedAIProvider?.variables?.[apiKeyVar.key] || "";
  };
  const apiKeyValue = getApiKeyValue();
  const apiKeyIsMasked = apiKeyValue.includes("*");

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Header title="Select AI Provider" description="" />
        <Selection
          selected={selectedAIProvider?.provider}
          options={allAiProviders?.map((provider) => ({
            label: provider?.name || provider?.id || "Custom Provider",
            value: provider?.id || "Custom Provider",
            isCustom: provider?.isCustom,
          }))}
          placeholder="Choose your AI provider"
          onChange={(value) => {
            onSetSelectedAIProvider({
              provider: value,
              variables: {},
            });
          }}
        />
      </div>

      {showApiKeyInput ? (
        <div className="space-y-2">
          <Header title="API Key" description="" />
          <ApiKeyInput
            value={apiKeyIsMasked ? "" : apiKeyValue}
            placeholder={apiKeyIsMasked ? apiKeyValue : "**********"}
            hideReveal={apiKeyIsMasked}
            onCopy={
              apiKeyIsMasked && selectedAIProvider.provider
                ? async () => providerCopySecret(selectedAIProvider.provider)
                : undefined
            }
            onChange={(value) => {
              if (!apiKeyVar || !selectedAIProvider) return;
              onSetSelectedAIProvider({
                ...selectedAIProvider,
                variables: {
                  ...selectedAIProvider.variables,
                  [apiKeyVar.key]: value,
                },
              });
            }}
          />
        </div>
      ) : null}

      <div className="space-y-3">
        {variables
          .filter((variable) => variable.key !== apiKeyVar?.key)
          .map((variable) => {
            const getVariableValue = () => {
              if (!variable?.key || !selectedAIProvider?.variables) return "";
              return selectedAIProvider.variables[variable.key] || "";
            };

            const setVariableValue = (value: string) => {
              if (!variable?.key || !selectedAIProvider) return;

              onSetSelectedAIProvider({
                ...selectedAIProvider,
                variables: {
                  ...selectedAIProvider.variables,
                  [variable.key]: value,
                },
              });
            };

            const isModelVariable = variable?.key === "model";
            const storedModel = isModelVariable ? getVariableValue() : "";
            const modelOptions = (
              storedModel && !modelList.models.includes(storedModel)
                ? [storedModel, ...modelList.models]
                : modelList.models
            ).map((id) => ({ label: id, value: id }));
            const showModelDropdown =
              modelList.status === "ok" || modelList.status === "loading";

            return (
              <div className="space-y-2" key={variable?.key}>
                <Header
                  title={variable?.value || variable?.key || ""}
                  description=""
                />
                {isModelVariable ? (
                  <div className="space-y-1">
                    <div className="flex gap-2">
                      <div className="flex-1">
                        {showModelDropdown ? (
                          <Selection
                            selected={storedModel}
                            options={modelOptions}
                            placeholder="Select a model"
                            isLoading={modelList.status === "loading"}
                            onChange={(value) => setVariableValue(value)}
                          />
                        ) : (
                          <TextInput
                            placeholder="Enter model"
                            value={storedModel}
                            onChange={(value) => setVariableValue(value)}
                          />
                        )}
                      </div>
                      {modelList.status !== "unsupported" ? (
                        <Button
                          variant="outline"
                          size="icon"
                          className="shrink-0 h-11 w-11 border-1 border-input/50"
                          title="Refresh model list"
                          disabled={modelList.status === "loading"}
                          onClick={refreshModels}
                        >
                          <RefreshCwIcon
                            className={cn(
                              "h-4 w-4",
                              modelList.status === "loading" && "animate-spin"
                            )}
                          />
                        </Button>
                      ) : null}
                    </div>
                    {modelList.status === "error" ? (
                      <p className="text-xs text-red-500">
                        Couldn't fetch the model list: {modelList.error}
                      </p>
                    ) : null}
                  </div>
                ) : (
                  <TextInput
                    placeholder={`Enter ${variable?.key?.replace(/_/g, " ") || "value"}`}
                    value={getVariableValue()}
                    onChange={(value) => setVariableValue(value)}
                  />
                )}
              </div>
            );
          })}
      </div>

      {selectedProvider ? (
        <div className="space-y-2 pt-2 border-t border-input/40">
          <div className="flex items-center justify-between gap-3">
            <Header title="Vision support" description="" />
            <Switch
              checked={supportsImages}
              onCheckedChange={handleToggleVision}
            />
          </div>
          <div className="flex items-start gap-2">
            <Button
              variant="outline"
              size="sm"
              className="text-xs shrink-0"
              disabled={checkingVision}
              onClick={() => void handleCheckVision()}
            >
              {checkingVision ? "Checking vision…" : "Check vision"}
            </Button>
            {visionResult && (
              <p
                className={`text-xs ${
                  visionResult.status === "supported"
                    ? "text-green-500"
                    : visionResult.status === "unsupported"
                      ? "text-red-500"
                      : "text-muted-foreground"
                }`}
              >
                {visionResult.message}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button
              variant="outline"
              size="sm"
              className="text-xs shrink-0"
              disabled={testingConnection}
              onClick={() => void testAiConnection()}
            >
              {testingConnection ? "Testing…" : "Test connection"}
            </Button>
            {connectionResult && (
              <p
                className={`text-xs ${
                  connectionResult.ok ? "text-green-500" : "text-red-500"
                }`}
              >
                {connectionResult.message}
              </p>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
};
