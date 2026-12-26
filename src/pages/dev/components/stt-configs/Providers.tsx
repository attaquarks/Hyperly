import { ApiKeyInput, Header, Selection, TextInput } from "@/components";
import { UseSettingsReturn } from "@/types";
import {
  STT_VARIABLE_KEYS,
  getDefaultSttModel,
  getSttModelDefinition,
  getSttProviderDefinition,
  modelSupportsMode,
} from "@/config";
import { useApp } from "@/contexts";
import { buildByokProvider } from "@/lib/byok";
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
  const isByokCustom = !!currentProvider?.byok && !!currentProvider?.isCustom;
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

  const showApiKey = isBuiltIn || isByokCustom || !!legacyApiKeyVariable;

  const customSupportsAuto = !!currentProvider?.byok?.autoDetectLanguage;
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
          <div className="space-y-2">
            <Header title="Language mode" description="" />
            <Selection
              selected={customMode}
              options={[
                ...(customSupportsAuto
                  ? [{ label: "Auto-detect language", value: "auto" }]
                  : []),
                { label: "Specific language", value: "single" },
              ]}
              placeholder="Choose a language mode"
              onChange={(value) =>
                updateVariables({
                  ...variables,
                  [STT_VARIABLE_KEYS.languageMode]: value,
                  [STT_VARIABLE_KEYS.language]:
                    value === "auto" ? "" : customLanguage,
                })
              }
            />
            {customMode === "single" ? (
              <TextInput
                placeholder="Language code, e.g. en, ur"
                value={customLanguage}
                onChange={(value) =>
                  updateVariables({
                    ...variables,
                    [STT_VARIABLE_KEYS.language]: value,
                  })
                }
              />
            ) : null}
          </div>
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
          <div className="space-y-2">
            <Header title="Language mode" description="" />
            <Selection
              selected={customMode}
              options={[
                ...(customSupportsAuto
                  ? [{ label: "Auto-detect language", value: "auto" }]
                  : []),
                { label: "Specific language", value: "single" },
              ]}
              placeholder="Choose a language mode"
              onChange={(value) =>
                updateVariables({
                  ...variables,
                  [STT_VARIABLE_KEYS.languageMode]: value,
                  [STT_VARIABLE_KEYS.language]:
                    value === "auto" ? "" : customLanguage,
                })
              }
            />
            {customMode === "single" ? (
              <TextInput
                placeholder="Language code, e.g. en, ur"
                value={customLanguage}
                onChange={(value) =>
                  updateVariables({
                    ...variables,
                    [STT_VARIABLE_KEYS.language]: value,
                  })
                }
              />
            ) : null}
          </div>
        </>
      )}
    </div>
  );
};
