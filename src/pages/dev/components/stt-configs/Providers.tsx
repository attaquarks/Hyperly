import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ApiKeyInput, Button, Header, Selection, TextInput } from "@/components";
import { UseSettingsReturn } from "@/types";
import {
  STT_VARIABLE_KEYS,
  getDefaultSttModel,
  getSttModelDefinition,
  getSttProviderDefinition,
  modelSupportsMode,
} from "@/config";
import { useApp } from "@/contexts";
import {
  buildByokProvider,
  isStreamingCapableStt,
  resolveSttStreamConfig,
} from "@/lib/byok";
import { fetchSTT } from "@/lib/functions/stt.function";
import {
  getProviderVariables,
  updateCustomSttProvider,
} from "@/lib/storage";
import { getSttVariable } from "@/lib/stt-request";
import { SttModelConfig } from "./SttModelConfig";

const setVarCaseInsensitive = (
  variables: Record<string, string>,
  key: string,
  value: string
): Record<string, string> => {
  const lower = key.toLowerCase();
  const next = Object.fromEntries(
    Object.entries(variables).filter(([name]) => name.toLowerCase() !== lower)
  );
  next[key] = value;
  return next;
};

const LanguageModeFields = ({
  variables,
  supportsAuto,
  mode,
  language,
  onChange,
}: {
  variables: Record<string, string>;
  supportsAuto: boolean;
  mode: string;
  language: string;
  onChange: (next: Record<string, string>) => void;
}) => (
  <div className="space-y-2">
    <Header title="Language mode" description="" />
    <Selection
      selected={mode}
      options={[
        ...(supportsAuto
          ? [{ label: "Auto-detect language", value: "auto" }]
          : []),
        { label: "Specific language", value: "single" },
      ]}
      placeholder="Choose a language mode"
      onChange={(value) =>
        onChange({
          ...variables,
          [STT_VARIABLE_KEYS.languageMode]: value,
          [STT_VARIABLE_KEYS.language]: value === "auto" ? "" : language,
        })
      }
    />
    {mode === "single" ? (
      <TextInput
        placeholder="Language code, e.g. en, ur, ur-IN"
        value={language}
        onChange={(value) =>
          onChange({
            ...variables,
            [STT_VARIABLE_KEYS.language]: value,
          })
        }
      />
    ) : null}
  </div>
);

export const Providers = ({
  allSttProviders,
  selectedSttProvider,
  onSetSelectedSttProvider,
  sttVariables,
}: UseSettingsReturn) => {
  const { loadData } = useApp();
  const currentProvider = allSttProviders?.find(
    (p) => p?.id === selectedSttProvider?.provider
  );
  const providerDef = getSttProviderDefinition(selectedSttProvider?.provider);
  const isBuiltIn = !!providerDef && !currentProvider?.isCustom;
  const isCustomStt = !!currentProvider?.customStt;
  const isByokCustom =
    !isCustomStt && !!currentProvider?.byok && !!currentProvider?.isCustom;
  const variables = selectedSttProvider?.variables ?? {};

  const updateVariables = (next: Record<string, string>) => {
    if (!selectedSttProvider) return;
    onSetSelectedSttProvider({ ...selectedSttProvider, variables: next });
  };

  const updateCustomByok = (patch: { apiKey?: string; model?: string }) => {
    if (!currentProvider?.byok || !currentProvider.id) return;
    const byok = currentProvider.byok;
    const next = buildByokProvider(
      {
        name: currentProvider.name ?? byok.baseUrl,
        baseUrl: byok.baseUrl,
        apiKey: patch.apiKey ?? byok.apiKey,
        model: patch.model ?? byok.model,
        streaming: currentProvider.streaming ?? false,
        protocol: byok.protocol,
        autoDetectLanguage: byok.autoDetectLanguage,
      },
      "stt"
    );
    updateCustomSttProvider(currentProvider.id, next);
    loadData();
  };

  const legacyApiKeyVariable = sttVariables?.find((v) =>
    ["api_key", "apikey", "key"].includes(v.key.toLowerCase())
  );
  const apiKeyValue = isBuiltIn
    ? getSttVariable(variables, "api_key")
    : isByokCustom
      ? currentProvider?.byok?.apiKey ?? ""
      : legacyApiKeyVariable
        ? variables[legacyApiKeyVariable.key] ?? ""
        : "";

  const setApiKey = (value: string) => {
    if (isBuiltIn) {
      updateVariables(setVarCaseInsensitive(variables, "api_key", value));
      return;
    }
    if (isByokCustom) {
      updateCustomByok({ apiKey: value });
      return;
    }
    if (legacyApiKeyVariable) {
      updateVariables({ ...variables, [legacyApiKeyVariable.key]: value });
    }
  };

  const showApiKey =
    isBuiltIn || isByokCustom || (!isCustomStt && !!legacyApiKeyVariable);

  const [testingConnection, setTestingConnection] = useState(false);
  const [connectionResult, setConnectionResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  const testConnection = async () => {
    if (!isBuiltIn || !currentProvider) return;
    setTestingConnection(true);
    setConnectionResult(null);
    const started = performance.now();
    try {
      if (!isStreamingCapableStt(currentProvider, variables)) {
        // Batch-only built-in (Groq): run its real multipart request on the
        // bundled sample.
        const sampleB64 = await invoke<string>("stt_test_sample_base64");
        const binary = atob(sampleB64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        const result = await fetchSTT({
          provider: currentProvider,
          selectedProvider: {
            provider: selectedSttProvider.provider,
            variables,
          },
          audio: new Blob([bytes], { type: "audio/wav" }),
        });
        if (result.status === "ok") {
          setConnectionResult({
            ok: true,
            message: `✓ ${result.text} (${Math.round(performance.now() - started)} ms)`,
          });
        } else {
          setConnectionResult({
            ok: false,
            message: `✗ ${
              "message" in result && result.message
                ? result.message
                : result.status
            }`,
          });
        }
        return;
      }
      const config = resolveSttStreamConfig(currentProvider, variables);
      if (!config) {
        throw new Error("Add the API key and choose a model first.");
      }
      const outcome = await invoke<{ text: string; latencyMs: number }>(
        "custom_stt_stream_test",
        { config }
      );
      setConnectionResult({
        ok: true,
        message: `✓ ${outcome.text} (${outcome.latencyMs} ms)`,
      });
    } catch (error) {
      setConnectionResult({
        ok: false,
        message: `✗ ${
          error instanceof Error ? error.message : String(error)
        }`,
      });
    } finally {
      setTestingConnection(false);
    }
  };

  const customSupportsAuto =
    !!currentProvider?.customStt?.autoDetectLanguage ||
    !!currentProvider?.byok?.autoDetectLanguage;
  const storedCustomMode = getSttVariable(variables, STT_VARIABLE_KEYS.languageMode);
  const customMode = customSupportsAuto
    ? storedCustomMode || "auto"
    : "single";
  const customLanguage = getSttVariable(variables, STT_VARIABLE_KEYS.language);

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Header title="Select STT Provider" description="" />
        <Selection
          selected={selectedSttProvider?.provider}
          options={allSttProviders?.map((provider) => ({
            label: provider?.name || provider?.id || "Custom Provider",
            value: provider?.id || "Custom Provider",
            isCustom: provider?.isCustom,
          }))}
          placeholder="Choose your STT provider"
          onChange={(value) => {
            const saved = getProviderVariables("stt", value);
            const nextVars: Record<string, string> = { ...saved };
            const nextModel = getDefaultSttModel(value);
            if (getSttProviderDefinition(value) && nextModel) {
              const storedModel = getSttVariable(saved, "model");
              const validModel =
                getSttModelDefinition(value, storedModel) ?? nextModel;
              const storedMode = getSttVariable(
                saved,
                STT_VARIABLE_KEYS.languageMode
              );
              const mode = modelSupportsMode(validModel, storedMode)
                ? storedMode
                : validModel.defaultMode;
              nextVars[STT_VARIABLE_KEYS.model] = validModel.id;
              nextVars[STT_VARIABLE_KEYS.languageMode] = mode;
              nextVars[STT_VARIABLE_KEYS.language] =
                mode === "single"
                  ? getSttVariable(saved, STT_VARIABLE_KEYS.language) ||
                    validModel.defaultLanguage ||
                    validModel.languages[0] ||
                    ""
                  : "";
            }
            onSetSelectedSttProvider({
              provider: value,
              variables: nextVars,
            });
          }}
        />
      </div>

      {showApiKey ? (
        <div className="space-y-2">
          <Header title="API Key" description="" />
          <ApiKeyInput value={apiKeyValue} onChange={setApiKey} />
        </div>
      ) : null}

      {isBuiltIn && providerDef ? (
        <>
          <SttModelConfig
            providerId={providerDef.providerId}
            variables={variables}
            onChange={updateVariables}
          />
        </>
      ) : isByokCustom ? (
        <>
          <div className="space-y-2">
            <Header title="Model" description="" />
            <TextInput
              placeholder="Model id"
              value={currentProvider?.byok?.model ?? ""}
              onChange={(value) => updateCustomByok({ model: value })}
            />
          </div>
          <LanguageModeFields
            variables={variables}
            supportsAuto={customSupportsAuto}
            mode={customMode}
            language={customLanguage}
            onChange={updateVariables}
          />
        </>
      ) : isCustomStt ? (
        <>
          <LanguageModeFields
            variables={variables}
            supportsAuto={customSupportsAuto}
            mode={customMode}
            language={customLanguage}
            onChange={updateVariables}
          />
        </>
      ) : (
        <>
          <div className="space-y-3">
            {sttVariables
              ?.filter(
                (variable) => variable?.key !== legacyApiKeyVariable?.key
              )
              .map((variable) => (
                <div className="space-y-2" key={variable.key}>
                  <Header title={variable.value || ""} description="" />
                  <TextInput
                    placeholder={`Enter ${variable.key.replace(/_/g, " ")}`}
                    value={variables[variable.key] ?? ""}
                    onChange={(value) =>
                      updateVariables({ ...variables, [variable.key]: value })
                    }
                  />
                </div>
              ))}
          </div>
          <LanguageModeFields
            variables={variables}
            supportsAuto={customSupportsAuto}
            mode={customMode}
            language={customLanguage}
            onChange={updateVariables}
          />
        </>
      )}

      {isBuiltIn ? (
        <div className="space-y-2 pt-2 border-t border-input/40">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              className="text-xs shrink-0"
              disabled={testingConnection}
              onClick={() => void testConnection()}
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
