import { Header, Input, Selection, TextInput } from "@/components";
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

const StreamingVerificationLine = ({
  model,
}: {
  model: SttModelDefinition;
}) => {
  const verification = model.streamingVerification;
  if (!model.streamingProtocol || !verification) return null;
  const stages = [
    { label: "Configuration/handshake", ok: verification.handshake },
    { label: "Protocol tests", ok: verification.protocolTests },
    { label: "Live audio round-trip", ok: verification.liveAudio },
  ];
  return (
    <div className="space-y-1 rounded-xl border border-input/50 p-3">
      <Header
        title="Streaming verification"
        description="Only stages actually verified are marked done."
      />
      {stages.map((stage) => (
        <p
          key={stage.label}
          className={`text-[11px] ${
            stage.ok ? "text-emerald-500" : "text-muted-foreground"
          }`}
        >
          {stage.ok ? "✓" : "○"} {stage.label}
          {stage.ok ? " verified" : " not verified"}
        </p>
      ))}
      {verification.note ? (
        <p className="text-[10px] text-muted-foreground">{verification.note}</p>
      ) : null}
    </div>
  );
};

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

  const update = (patch: Record<string, string>) =>
    onChange({ ...variables, ...patch });

  const selectModel = (modelId: string) => {
    const nextModel = providerDef.models.find((m) => m.id === modelId);
    if (!nextModel) return;
    // Drop every structured key tied to the old model (language mode,
    // language, advanced params); keep credentials/endpoint fields.
    const preserved = Object.fromEntries(
      Object.entries(variables).filter(([key]) => {
        const lower = key.toLowerCase();
        return (
          lower !== "model" &&
          !lower.startsWith("stt_")
        );
      })
    );
    onChange({
      ...preserved,
      [STT_VARIABLE_KEYS.model]: nextModel.id,
      [STT_VARIABLE_KEYS.languageMode]: nextModel.defaultMode,
      [STT_VARIABLE_KEYS.language]:
        nextModel.defaultLanguage ?? nextModel.languages[0] ?? "",
    });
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

  const modeDescription =
    mode === "auto"
      ? model.capabilities.languageDetection.note ??
        "The provider detects the spoken language automatically."
      : "Force transcription to one language from the supported list.";

  return (
    <div className="space-y-4 rounded-xl border border-input/50 p-3">
      <div className="space-y-2">
        <Header
          title="Model"
          description="Models for this provider. Changing the model updates the available languages."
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
            Legacy model
            {model.deprecationNote ? ` — ${model.deprecationNote}` : ""}
          </p>
        ) : null}
      </div>

      <div className="space-y-2">
        <Header title="Language mode" description={modeDescription} />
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
        <LanguagePicker
          label="Language"
          codes={model.languages}
          selected={language}
          placeholder="Search languages by name or code…"
          onSelect={(code) => update({ [STT_VARIABLE_KEYS.language]: code })}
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

      <StreamingVerificationLine model={model} />
    </div>
  );
};

const getSttModelDefinitionSafe = (
  providerId: string,
  modelId: string
): SttModelDefinition | undefined =>
  getSttProviderDefinition(providerId)?.models.find((m) => m.id === modelId);
