import { Header, Input, Selection, TextInput } from "@/components";
import {
  STT_VARIABLE_KEYS,
  getDefaultSttModel,
  getSttProviderDefinition,
  languageLabel,
  modelSupportsHints,
  type SttCapability,
  type SttLanguageMode,
  type SttModelCapabilities,
  type SttModelDefinition,
} from "@/config";
import {
  getSttVariable,
  parseSttLanguageHints,
  resolveSttSelection,
  serializeSttLanguageHints,
} from "@/lib/stt-request";
import { useMemo, useState } from "react";

const MODE_LABELS: Record<SttLanguageMode, string> = {
  auto: "Auto-detect language",
  single: "Specific language",
  multilingual: "Multilingual / code-switching",
};

const CAPABILITY_LABELS: Record<keyof SttModelCapabilities, string> = {
  languageDetection: "Automatic language detection",
  multilingualTranscription: "Multilingual transcription",
  codeSwitching: "Mid-utterance code-switching",
  urdu: "Urdu support",
  nativeScript: "Native-script output",
  streaming: "Streaming",
  interimResults: "Interim results",
  languageHints: "Language hints",
  diarization: "Diarization",
  wordTimestamps: "Word timestamps",
};

const STATUS_LABELS = {
  tested: "Tested in Hyperly",
  documented: "Documented",
  unsupported: "Not supported",
} as const;

const statusClass = (status: SttCapability["status"]): string =>
  status === "tested"
    ? "text-emerald-500 border-emerald-500/40"
    : status === "documented"
    ? "text-sky-500 border-sky-500/40"
    : "text-muted-foreground border-input/50";

const CapabilityBadge = ({ capability }: { capability: SttCapability }) => (
  <span
    title={capability.note ?? undefined}
    className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${statusClass(
      capability.status
    )}`}
  >
    {STATUS_LABELS[capability.status]}
  </span>
);

const LanguagePicker = ({
  codes,
  selected,
  onSelect,
  placeholder,
  label,
}: {
  codes: readonly string[];
  selected: string;
  onSelect: (code: string) => void;
  placeholder: string;
  label: string;
}) => {
  const [query, setQuery] = useState("");
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return codes;
    return codes.filter((code) => {
      const name = languageLabel(code).toLowerCase();
      return code.toLowerCase().includes(needle) || name.includes(needle);
    });
  }, [codes, query]);

  return (
    <div className="space-y-2">
      <Header
        title={label}
        description={`${codes.length} supported language${
          codes.length === 1 ? "" : "s"
        } — search by name or code.`}
      />
      {codes.length > 1 ? (
        <Input
          placeholder={placeholder}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="h-11 border-1 border-input/50 focus:border-primary/50 transition-colors"
        />
      ) : null}
      <div className="max-h-44 overflow-y-auto rounded-xl border border-input/50 p-1">
        {filtered.length === 0 ? (
          <p className="px-2 py-2 text-xs text-muted-foreground">
            No matching language.
          </p>
        ) : (
          filtered.map((code) => {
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
};

const HintPicker = ({
  codes,
  selected,
  onToggle,
  label,
  description,
}: {
  codes: readonly string[];
  selected: string[];
  onToggle: (code: string) => void;
  label: string;
  description: string;
}) => {
  const [query, setQuery] = useState("");
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return codes;
    return codes.filter((code) => {
      const name = languageLabel(code).toLowerCase();
      return code.toLowerCase().includes(needle) || name.includes(needle);
    });
  }, [codes, query]);

  return (
    <div className="space-y-2">
      <Header title={label} description={description} />
      {selected.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {selected.map((code) => (
            <button
              type="button"
              key={code}
              onClick={() => onToggle(code)}
              className="rounded-full border border-primary/40 bg-primary/10 px-2 py-0.5 text-[10px] text-primary"
              title="Remove hint"
            >
              {languageLabel(code)} ({code}) ×
            </button>
          ))}
        </div>
      ) : null}
      <Input
        placeholder="Search languages to add as hints…"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        className="h-11 border-1 border-input/50 focus:border-primary/50 transition-colors"
      />
      <div className="max-h-36 overflow-y-auto rounded-xl border border-input/50 p-1">
        {filtered.length === 0 ? (
          <p className="px-2 py-2 text-xs text-muted-foreground">
            No matching language.
          </p>
        ) : (
          filtered.map((code) => {
            const active = selected.includes(code);
            return (
              <button
                type="button"
                key={code}
                onClick={() => onToggle(code)}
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
};

const ModelCapabilitiesPanel = ({ model }: { model: SttModelDefinition }) => (
  <div className="space-y-2 rounded-xl border border-input/50 p-3">
    <Header
      title="Model capabilities"
      description="Documented by the provider or tested in Hyperly — never assumed."
    />
    <div className="grid grid-cols-1 gap-x-4 gap-y-1.5 sm:grid-cols-2">
      {(Object.keys(CAPABILITY_LABELS) as (keyof SttModelCapabilities)[]).map(
        (key) => (
          <div key={key} className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-foreground">
              {CAPABILITY_LABELS[key]}
            </span>
            <CapabilityBadge capability={model.capabilities[key]} />
          </div>
        )
      )}
    </div>
    {!model.languageListVerified ? (
      <p className="text-[10px] text-amber-500">
        Language list not published by the provider — suggestions are
        unverified; the API validates codes.
      </p>
    ) : null}
    {model.languageNote ? (
      <p className="text-[10px] text-muted-foreground">{model.languageNote}</p>
    ) : null}
    {model.note ? (
      <p className="text-[10px] text-muted-foreground">{model.note}</p>
    ) : null}
    {model.deprecationNote ? (
      <p className="text-[10px] text-amber-500">{model.deprecationNote}</p>
    ) : null}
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
      : getSttModelDefinitionSafe(providerId, getSttVariable(variables, STT_VARIABLE_KEYS.model)) ??
        fallbackModel;
  const mode =
    resolved?.ok && resolved.selection.languageMode
      ? resolved.selection.languageMode
      : model.defaultMode;
  const language =
    resolved?.ok && resolved.selection.language
      ? resolved.selection.language
      : getSttVariable(variables, STT_VARIABLE_KEYS.language) ||
        model.fixedLanguage ||
        model.defaultLanguage ||
        "";
  const hints = resolved?.ok
    ? resolved.selection.languageHints
    : parseSttLanguageHints(
        getSttVariable(variables, STT_VARIABLE_KEYS.languageHints)
      );

  const update = (patch: Record<string, string>) =>
    onChange({ ...variables, ...patch });

  const selectModel = (modelId: string) => {
    const nextModel = providerDef.models.find((m) => m.id === modelId);
    if (!nextModel) return;
    // Drop every structured key tied to the old model (language mode,
    // language, hints, advanced params); keep credentials/endpoint fields.
    const preserved = Object.fromEntries(
      Object.entries(variables).filter(([key]) => {
        const lower = key.toLowerCase();
        return (
          lower !== "model" &&
          lower !== STT_VARIABLE_KEYS.languageMode &&
          lower !== STT_VARIABLE_KEYS.language &&
          lower !== STT_VARIABLE_KEYS.languageHints &&
          !lower.startsWith("stt_")
        );
      })
    );
    onChange({
      ...preserved,
      [STT_VARIABLE_KEYS.model]: nextModel.id,
      [STT_VARIABLE_KEYS.languageMode]: nextModel.defaultMode,
      [STT_VARIABLE_KEYS.language]:
        nextModel.fixedLanguage ?? nextModel.defaultLanguage ?? "",
      [STT_VARIABLE_KEYS.languageHints]: "",
    });
  };

  const selectMode = (nextMode: SttLanguageMode) => {
    const nextLanguage =
      language ||
      model.fixedLanguage ||
      model.defaultLanguage ||
      model.languages[0] ||
      "";
    onChange({
      ...variables,
      [STT_VARIABLE_KEYS.languageMode]: nextMode,
      [STT_VARIABLE_KEYS.language]:
        nextMode === "auto" ? "" : nextLanguage,
      [STT_VARIABLE_KEYS.languageHints]: modelSupportsHints(model, nextMode)
        ? serializeSttLanguageHints(hints)
        : "",
    });
  };

  const hintsSupported = modelSupportsHints(model, mode);
  const showPrimaryLanguage =
    mode === "single" ||
    (mode === "multilingual" && model.multilingualRequiresPrimary === true);
  const primaryCodes =
    model.languages.length > 0 ? model.languages : [language || model.id];
  const hintCodes = (model.languageHintCodes ?? model.languages).filter(
    (code) => !(model.multilingualRequiresPrimary && code === language)
  );

  const toggleHint = (code: string) => {
    const next = hints.includes(code)
      ? hints.filter((hint) => hint !== code)
      : [...hints, code];
    update({
      [STT_VARIABLE_KEYS.languageHints]: serializeSttLanguageHints(next),
    });
  };

  const modeDescription =
    mode === "auto"
      ? model.capabilities.languageDetection.note ??
        "The provider detects the spoken language automatically."
      : mode === "single"
      ? "Force transcription to one language from the supported list."
      : model.capabilities.codeSwitching.note ??
        model.capabilities.multilingualTranscription.note ??
        "Multilingual mode uses the model's documented language handling.";

  return (
    <div className="space-y-4 rounded-xl border border-input/50 p-3">
      <div className="space-y-2">
        <Header
          title="Model"
          description="Verified models for this provider. Changing the model updates languages and capabilities."
        />
        <Selection
          selected={model.id}
          options={providerDef.models.map((m) => ({
            label: m.label,
            value: m.id,
          }))}
          placeholder="Choose a model"
          onChange={selectModel}
        />
        {model.legacy ? (
          <p className="text-[10px] text-amber-500">
            Legacy model{model.deprecationNote ? ` — ${model.deprecationNote}` : ""}
          </p>
        ) : null}
      </div>

      <div className="space-y-2">
        <Header
          title="Language mode"
          description={modeDescription}
        />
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

      {showPrimaryLanguage ? (
        model.fixedLanguage ? (
          <div className="rounded-xl border border-input/50 p-3 text-xs">
            <p className="font-medium">{languageLabel(model.fixedLanguage)}</p>
            <p className="text-muted-foreground">
              Fixed by this IBM model ({model.fixedLanguage}).
            </p>
          </div>
        ) : (
          <LanguagePicker
            label={
              mode === "multilingual"
                ? "Primary language (language_code)"
                : "Language"
            }
            codes={primaryCodes}
            selected={language}
            placeholder="Search languages by name or code…"
            onSelect={(code) =>
              update({ [STT_VARIABLE_KEYS.language]: code })
            }
          />
        )
      ) : null}

      {hintsSupported ? (
        <HintPicker
          label={
            model.multilingualRequiresPrimary
              ? "Secondary languages (secondary_language_codes)"
              : "Language hints"
          }
          description={
            model.multilingualRequiresPrimary
              ? "Repeated secondary_language_codes form fields — the model transcribes each spoken language in its own script."
              : "Optional hints bias detection. Only the languages listed for this model are accepted."
          }
          codes={hintCodes}
          selected={hints}
          onToggle={toggleHint}
        />
      ) : null}

      {resolved && !resolved.ok ? (
        <p className="text-xs text-destructive">{resolved.error}</p>
      ) : null}

      {model.advancedParams && model.advancedParams.length > 0 ? (
        <div className="space-y-3">
          <Header
            title="Advanced model settings"
            description="Only parameters documented for this model are shown."
          />
          {model.advancedParams.map((param) =>
            param.kind === "select" ? (
              <div className="space-y-1" key={param.key}>
                <Header title={param.label} description={param.description} />
                <Selection
                  selected={getSttVariable(variables, param.key)}
                  options={param.options ?? []}
                  placeholder={param.options?.[0]?.label ?? "Choose"}
                  onChange={(value) => update({ [param.key]: value })}
                />
              </div>
            ) : (
              <TextInput
                key={param.key}
                label={param.label}
                notes={param.description}
                placeholder={param.placeholder ?? ""}
                value={getSttVariable(variables, param.key)}
                onChange={(value) => update({ [param.key]: value })}
              />
            )
          )}
        </div>
      ) : null}

      <ModelCapabilitiesPanel model={model} />
    </div>
  );
};

const getSttModelDefinitionSafe = (
  providerId: string,
  modelId: string
): SttModelDefinition | undefined =>
  getSttProviderDefinition(providerId)?.models.find((m) => m.id === modelId);
