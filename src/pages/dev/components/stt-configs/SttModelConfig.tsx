import { Header, Input, Selection } from "@/components";
import {
  STT_VARIABLE_KEYS,
  getDefaultSttModel,
  getSttProviderDefinition,
  languageLabel,
  type SttLanguageMode,
  type SttModelDefinition,
} from "@/config";
import { getSttVariable, resolveSttSelection } from "@/lib/stt-request";
import { useMemo, useState } from "react";

const MODE_LABELS: Record<SttLanguageMode, string> = {
  auto: "Auto-detect language",
  single: "Specific language",
};

const LanguagePicker = ({
  codes,
  selected,
  onSelect,
}: {
  codes: readonly string[];
  selected: string;
  onSelect: (code: string) => void;
}) => (
  <div className="space-y-2">
    <div className="max-h-44 overflow-y-auto rounded-xl border border-input/50 p-1">
      {codes.length === 0 ? (
        <p className="px-2 py-2 text-xs text-muted-foreground">
          No matching language.
        </p>
      ) : (
        codes.map((code) => {
          const active = selected === code;
          return (
            <button
              type="button"
              key={code}
              onClick={() => onSelect(code)}
              className={`flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-xs transition-colors ${
                active
                  ? "bg-primary/15 text-primary"
                  : "hover:bg-accent/50 text-foreground"
              }`}
            >
              <span>{languageLabel(code)}</span>
              <span className="font-mono text-[10px] text-muted-foreground">
                {code}
              </span>
            </button>
          );
        })
      )}
    </div>
  </div>
);

export const SttModelConfig = ({
  providerId,
  variables,
  onChange,
}: {
  providerId: string;
  variables: Record<string, string>;
  onChange: (next: Record<string, string>) => void;
}) => {
  const providerDef = getSttProviderDefinition(providerId);
  const providerShim = { id: providerId, curl: "" };
  const resolved = providerDef
    ? resolveSttSelection(providerShim, variables)
    : null;

  if (!providerDef) return null;

  const fallbackModel = getDefaultSttModel(providerId)!;
  const model =
    resolved?.ok && resolved.selection.model
      ? resolved.selection.model
      : getSttModelDefinitionSafe(
          providerId,
          getSttVariable(variables, STT_VARIABLE_KEYS.model)
        ) ?? fallbackModel;
  const mode =
    resolved?.ok && resolved.selection.languageMode
      ? resolved.selection.languageMode
      : model.defaultMode;
  const language =
    resolved?.ok && resolved.selection.language
      ? resolved.selection.language
      : getSttVariable(variables, STT_VARIABLE_KEYS.language) ||
        model.defaultLanguage ||
        "";
  const [languageQuery, setLanguageQuery] = useState("");
  const visibleLanguages = useMemo(() => {
    const needle = languageQuery.trim().toLowerCase();
    if (!needle) return model.languages;
    return model.languages.filter((code) => {
      const name = languageLabel(code).toLowerCase();
      return code.toLowerCase().includes(needle) || name.includes(needle);
    });
  }, [model.languages, languageQuery]);

  const update = (patch: Record<string, string>) =>
    onChange({ ...variables, ...patch });

  const selectModel = (modelId: string) => {
    const nextModel = providerDef.models.find((m) => m.id === modelId);
    if (!nextModel) return;
    // Keep credentials and unrelated keys; reset every model-scoped key.
    const preserved = Object.fromEntries(
      Object.entries(variables).filter(([key]) => {
        const lower = key.toLowerCase();
        return lower !== "model" && !lower.startsWith("stt_");
      })
    );
    const nextMode = nextModel.defaultMode;
    onChange({
      ...preserved,
      [STT_VARIABLE_KEYS.model]: nextModel.id,
      [STT_VARIABLE_KEYS.languageMode]: nextMode,
      [STT_VARIABLE_KEYS.language]:
        nextMode === "single"
          ? nextModel.defaultLanguage ?? nextModel.languages[0] ?? ""
          : "",
    });
    setLanguageQuery("");
  };

  const selectMode = (nextMode: SttLanguageMode) => {
    const nextLanguage =
      language || model.defaultLanguage || model.languages[0] || "";
    onChange({
      ...variables,
      [STT_VARIABLE_KEYS.languageMode]: nextMode,
      [STT_VARIABLE_KEYS.language]:
        nextMode === "auto" ? "" : nextLanguage,
    });
  };

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Header title="Model" description="" />
        <Selection
          selected={model.id}
          options={providerDef.models.map((m) => ({
            label: m.label,
            value: m.id,
          }))}
          placeholder="Choose a model"
          onChange={selectModel}
        />
      </div>

      <div className="space-y-2">
        <Header title="Language mode" description="" />
        <Selection
          selected={mode}
          options={model.languageModes.map((option) => ({
            label: MODE_LABELS[option],
            value: option,
          }))}
          placeholder="Choose a language mode"
          onChange={(value) => selectMode(value as SttLanguageMode)}
        />
      </div>

      {mode === "single" ? (
        <div className="space-y-2">
          <Header
            title="Language"
            description={`${model.languages.length} supported language${
              model.languages.length === 1 ? "" : "s"
            }`}
          />
          <Input
            placeholder="Search languages by name or code…"
            value={languageQuery}
            onChange={(event) => setLanguageQuery(event.target.value)}
            className="h-11 border-1 border-input/50 focus:border-primary/50 transition-colors"
          />
          <LanguagePicker
            codes={visibleLanguages}
            selected={language}
            onSelect={(code) =>
              update({ [STT_VARIABLE_KEYS.language]: code })
            }
          />
        </div>
      ) : null}

      {resolved && !resolved.ok ? (
        <p className="text-xs text-destructive">{resolved.error}</p>
      ) : null}
    </div>
  );
};

const getSttModelDefinitionSafe = (
  providerId: string,
  modelId: string
): SttModelDefinition | undefined =>
  getSttProviderDefinition(providerId)?.models.find((m) => m.id === modelId);
