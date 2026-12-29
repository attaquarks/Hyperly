import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ApiKeyInput, Button, Card, Header, Selection, TextInput } from "@/components";
import { useApp } from "@/contexts";
import { providerCopySecret, providerSave } from "@/lib/rust/providers";
import { providerTestDraft } from "@/lib/rust/ai";
import { templateFromCurl } from "@/lib/rust/provider-template";
import { sttProviderSave } from "@/lib/rust/stt";
import { buildSttProviderSaveInput } from "@/lib/stt-profile";
import type { TYPE_PROVIDER } from "@/types";
import {
  buildByokProvider,
  normalizeByokBase,
  ByokForm,
  type SttStreamProtocol,
} from "@/lib/byok";
import {
  testProviderVision,
  visionProbeProviderFromForm,
  type VisionProbeResult,
} from "@/lib/vision-probe";

/**
 * The simple BYOK form: base URL + API key + model. No curl, no JSON, no
 * response paths — the provider record is generated from this form and the
 * existing request machinery handles it. Fetch Models discovers the
 * endpoint's model list; Test Connection reports any problem IN the panel,
 * in plain language, before the user ever starts the overlay.
 */

interface ByokTestResult {
  ok: boolean;
  models: string[];
  message: string;
}

const PLACEHOLDERS: Record<"ai" | "stt", { url: string; model: string }> = {
  ai: {
    url: "https://api.openai.com/v1 or http://localhost:1234",
    model: "gpt-4o-mini",
  },
  stt: {
    url: "https://api.deepgram.com or http://localhost:9000",
    model: "nova-3",
  },
};

const ByokFormFields = ({
  kind,
  editing = null,
  onSaved,
}: {
  kind: "ai" | "stt";
  editing?: TYPE_PROVIDER | null;
  onSaved?: () => void;
}) => {
  const { loadData } = useApp();
  const editingId = editing?.id ?? null;
  const [name, setName] = useState(editing?.name ?? "");
  const [baseUrl, setBaseUrl] = useState(editing?.byok?.baseUrl ?? "");
  const [apiKey, setApiKey] = useState(editing?.byok?.apiKey ?? "");
  const [model, setModel] = useState(editing?.byok?.model ?? "");
  const [streaming, setStreaming] = useState(
    editing?.streaming ?? kind === "ai"
  );
  const [protocol, setProtocol] = useState<SttStreamProtocol>(
    editing?.byok?.protocol ?? "deepgram"
  );
  const [autoDetectLanguage, setAutoDetectLanguage] = useState(
    editing?.byok?.autoDetectLanguage ?? false
  );
  const [supportsImages, setSupportsImages] = useState(
    kind === "ai" &&
      (editing
        ? editing.supportsImages ?? editing.curl.includes("{{IMAGE}}")
        : false)
  );
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<ByokTestResult | null>(null);
  const [saveError, setSaveError] = useState("");
  const [detectingStreaming, setDetectingStreaming] = useState(false);
  const [streamingMessage, setStreamingMessage] = useState("");
  const [streamingDetected, setStreamingDetected] = useState(false);
  const [checkingVision, setCheckingVision] = useState(false);
  const [visionResult, setVisionResult] = useState<VisionProbeResult | null>(
    null
  );

  const detectStreaming = async () => {
    setDetectingStreaming(true);
    setStreamingMessage("");
    try {
      const outcome = await invoke<{ supported: boolean; message: string }>(
        "byok_test_streaming",
        {
          baseUrl: normalizeByokBase(baseUrl),
          apiKey,
          model: model.trim(),
          protocol,
          language: null,
          prompt: null,
          keywords: [],
        }
      );
      setStreamingDetected(outcome.supported);
      setStreaming(outcome.supported);
      setStreamingMessage(outcome.message);
    } catch (error) {
      setStreamingDetected(false);
      setStreaming(false);
      setStreamingMessage(
        `Streaming detection failed to run: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    } finally {
      setDetectingStreaming(false);
    }
  };

  const testConnection = async () => {
    setTesting(true);
    setResult(null);
    try {
      if (kind === "ai") {
        const record = buildByokProvider(
          {
            name: name.trim() || "AI connection test",
            baseUrl: normalizeByokBase(baseUrl),
            apiKey,
            model: model.trim(),
            streaming: false,
            supportsImages,
          },
          "ai"
        );
        const extracted = templateFromCurl(record.curl, {
          responseContentPath: record.responseContentPath ?? null,
          streaming: false,
          scrubSecrets: true,
        });
        const outcome = await providerTestDraft({
          providerId: editingId ?? "byok-preview",
          template: extracted.template,
          variables: {},
          apiKey: apiKey.trim() || extracted.apiKey || null,
        });
        setResult({
          ok: outcome.ok,
          models: outcome.models,
          message: outcome.message,
        });
        return;
      }
      const outcome = await invoke<ByokTestResult>("byok_test_connection", {
        baseUrl: normalizeByokBase(baseUrl),
        apiKey,
        kind,
        model: model.trim(),
      });
      setResult(outcome);
    } catch (error) {
      setResult({
        ok: false,
        models: [],
        message: `Connection test failed to run: ${
          error instanceof Error ? error.message : String(error)
        }`,
      });
    } finally {
      setTesting(false);
    }
  };

  const checkVision = async () => {
    if (!baseUrl.trim() || !model.trim()) return;
    setCheckingVision(true);
    setVisionResult(null);
    const probe = visionProbeProviderFromForm({
      name: name.trim(),
      baseUrl,
      apiKey,
      model,
    });
    const outcome = await testProviderVision(probe, {});
    setVisionResult(outcome);
    if (outcome.status === "supported") setSupportsImages(true);
    if (outcome.status === "unsupported") setSupportsImages(false);
    setCheckingVision(false);
  };

  const save = async () => {
    setSaveError("");
    if (!name.trim() || !baseUrl.trim() || !model.trim()) {
      setSaveError("Name, base URL and model are all required.");
      return;
    }
    const form: ByokForm = {
      name: name.trim(),
      baseUrl: normalizeByokBase(baseUrl),
      apiKey: apiKey.trim(),
      model: model.trim(),
      streaming,
      ...(kind === "ai" ? { supportsImages } : {}),
      ...(kind === "stt" ? { protocol, autoDetectLanguage } : {}),
    };
    const record = buildByokProvider(form, kind);
    if (kind === "ai") {
      try {
        const extracted = templateFromCurl(record.curl, {
          responseContentPath: record.responseContentPath ?? null,
          streaming: record.streaming === true,
          scrubSecrets: true,
        });
        const id =
          editingId ||
          `custom-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
        await providerSave({
          id,
          kind: "ai",
          name: form.name,
          template: extracted.template,
          variables: {},
          supportsImages,
          streaming,
          ...(apiKey.trim() || extracted.apiKey
            ? { apiKey: apiKey.trim() || extracted.apiKey }
            : {}),
        });
      } catch (error) {
        setSaveError(
          `Could not save the provider: ${
            error instanceof Error ? error.message : String(error)
          }`
        );
        return;
      }
    } else {
      try {
        const record = buildByokProvider(form, "stt");
        await sttProviderSave(
          buildSttProviderSaveInput(record, editing?.sttVariables ?? {})
        );
      } catch (error) {
        setSaveError(
          `Could not save the provider: ${
            error instanceof Error ? error.message : String(error)
          }`
        );
        return;
      }
    }
    loadData();
    setName("");
    setBaseUrl("");
    setApiKey("");
    setModel("");
    setResult(null);
    setVisionResult(null);
    if (editingId) onSaved?.();
  };

  const label =
    kind === "stt" ? "STT (speech-to-text)" : "AI (chat / answers)";
  const sttKeyMasked = Boolean(
    kind === "stt" && editingId && editing?.hasSecret && !apiKey
  );
  const storedSttKeyMask =
    editing?.secretMask || "**********";

  return (
    <Card className="p-3 border !bg-transparent border-input/50 space-y-3">
      <Header
        title={editing ? "Edit provider" : "Bring your own key"}
        description=""
      />

      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <label className="text-xs text-muted-foreground">
            Name ({label})
          </label>
          <TextInput
            placeholder={kind === "stt" ? "My STT server" : "My AI server"}
            value={name}
            onChange={setName}
          />
        </div>
        <div className="space-y-1">
          <label className="text-xs text-muted-foreground">
            Base URL (OpenAI-compatible)
          </label>
          <TextInput
            placeholder={PLACEHOLDERS[kind].url}
            value={baseUrl}
            onChange={setBaseUrl}
          />
        </div>
        <div className="space-y-1">
          <label className="text-xs text-muted-foreground">
            API key (optional for local servers)
          </label>
          <ApiKeyInput
            placeholder={sttKeyMasked ? storedSttKeyMask : "sk-…"}
            value={apiKey}
            onChange={setApiKey}
            hideReveal={sttKeyMasked}
            onCopy={
              sttKeyMasked && editingId
                ? () => providerCopySecret(editingId)
                : undefined
            }
          />
        </div>
        <div className="space-y-1">
          <label className="text-xs text-muted-foreground">
            Model (fetch, or type it)
          </label>
          <div className="flex gap-1">
            <TextInput
              placeholder={PLACEHOLDERS[kind].model}
              value={model}
              onChange={setModel}
            />
            <Button
              variant="outline"
              className="shrink-0 text-xs"
              disabled={testing || !baseUrl.trim()}
              onClick={testConnection}
            >
              {testing ? "Testing…" : "Fetch models"}
            </Button>
          </div>
        </div>
      </div>

      {result?.models && result.models.length > 0 && (
        <div className="space-y-1">
          <label className="text-xs text-muted-foreground">
            Discovered models — click one to use it
          </label>
          <div className="flex flex-wrap gap-1 max-h-24 overflow-y-auto">
            {result.models.slice(0, 24).map((id) => (
              <button
                key={id}
                type="button"
                onClick={() => setModel(id)}
                className={`text-xs px-2 py-1 rounded border ${
                  model === id
                    ? "border-primary text-primary"
                    : "border-input/50 text-muted-foreground hover:text-foreground"
                }`}
              >
                {id}
              </button>
            ))}
          </div>
        </div>
      )}

      {kind === "ai" && (
        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            <input
              id={`byok-vision-toggle-${kind}`}
              type="checkbox"
              checked={supportsImages}
              onChange={(e) => setSupportsImages(e.target.checked)}
              className="accent-primary"
            />
            <label
              htmlFor={`byok-vision-toggle-${kind}`}
              className="text-xs text-muted-foreground"
            >
              Vision support — model accepts screenshots and image attachments
            </label>
          </div>
          <div className="flex items-start gap-2">
            <Button
              variant="outline"
              className="text-xs shrink-0"
              disabled={checkingVision || !baseUrl.trim() || !model.trim()}
              onClick={() => void checkVision()}
            >
              {checkingVision ? "Checking…" : "Check vision"}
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
        </div>
      )}

      {kind === "ai" && (
        <div className="flex items-center gap-2">
          <input
            id="byok-streaming-toggle"
            type="checkbox"
            checked={streaming}
            onChange={(e) => setStreaming(e.target.checked)}
            className="accent-primary"
          />
          <label
            htmlFor="byok-streaming-toggle"
            className="text-xs text-muted-foreground"
          >
            Stream the answer as it is written (recommended; turn off if the
            server does not support it)
          </label>
        </div>
      )}
      {kind === "stt" && (
        <div className="space-y-3">
          <div className="space-y-2">
            <label className="text-xs text-muted-foreground">
              Streaming protocol
            </label>
            <Selection
              selected={protocol}
              options={[
                { label: "Deepgram", value: "deepgram" },
                { label: "ElevenLabs", value: "elevenlabs" },
                { label: "OpenAI Realtime", value: "openai" },
                { label: "AssemblyAI", value: "assemblyai" },
                { label: "Gemini Live", value: "gemini" },
                { label: "Sarvam AI", value: "sarvam" },
              ]}
              placeholder="Choose a protocol"
              onChange={(value) => setProtocol(value as SttStreamProtocol)}
            />
          </div>
          <div className="flex items-center gap-2">
            <input
              id="byok-auto-language-toggle"
              type="checkbox"
              checked={autoDetectLanguage}
              onChange={(e) => setAutoDetectLanguage(e.target.checked)}
              className="accent-primary"
            />
            <label
              htmlFor="byok-auto-language-toggle"
              className="text-xs text-muted-foreground"
            >
              Multilingual / code-switching — supports auto-detect language
            </label>
          </div>
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                className="text-xs"
                disabled={detectingStreaming || !baseUrl.trim() || !model.trim()}
                onClick={detectStreaming}
              >
                {detectingStreaming ? "Checking…" : "Detect streaming support"}
              </Button>
              {streaming && (
                <span className="text-xs text-green-500">
                  ● Streaming enabled
                </span>
              )}
            </div>
            {streamingMessage && (
              <p
                className={`text-xs ${
                  streamingDetected ? "text-green-500" : "text-muted-foreground"
                }`}
              >
                {streamingMessage}
              </p>
            )}
            <p className="text-xs italic text-muted-foreground">
              Without streaming, the batch endpoint is used.
            </p>
          </div>
        </div>
      )}

      <div className="flex items-center gap-2">
        <Button variant="outline" className="text-xs" disabled={testing || !baseUrl.trim()} onClick={testConnection}>
          Test connection
        </Button>
        <Button className="text-xs" onClick={save}>
          {editing ? "Update provider" : "Save provider"}
        </Button>
      </div>

      {result && (
        <p
          className={`text-xs ${result.ok ? "text-green-500" : "text-red-500"}`}
        >
          {result.ok ? "✓ " : "✗ "}
          {result.message}
        </p>
      )}
      {saveError && <p className="text-xs text-red-500">{saveError}</p>}
    </Card>
  );
};

/**
 * The collapsed-by-default entry point: the page shows the provider
 * selection list first; this button (and the form behind it) appears below.
 */
export const ByokProviderCard = ({
  kind,
  editing = null,
  onFinishEdit,
}: {
  kind: "ai" | "stt";
  editing?: TYPE_PROVIDER | null;
  onFinishEdit?: () => void;
}) => {
  const [open, setOpen] = useState(Boolean(editing));
  useEffect(() => {
    if (editing) setOpen(true);
  }, [editing?.id]);
  const label = kind === "stt" ? "custom STT provider" : "custom AI provider";
  if (!open) {
    return (
      <Button className="text-xs w-full" onClick={() => setOpen(true)}>
        + Add {label}
      </Button>
    );
  }
  return (
    <div className="space-y-2">
      <ByokFormFields
        key={editing?.id ?? "new"}
        kind={kind}
        editing={editing}
        onSaved={() => {
          if (editing) {
            setOpen(false);
            onFinishEdit?.();
          }
        }}
      />
      <Button
        variant="outline"
        className="text-xs w-full"
        onClick={() => {
          setOpen(false);
          onFinishEdit?.();
        }}
      >
        {editing ? `Cancel editing the ${label}` : `Hide the ${label} form`}
      </Button>
    </div>
  );
};
