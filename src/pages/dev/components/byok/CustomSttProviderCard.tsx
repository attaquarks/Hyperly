import { useEffect, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ApiKeyInput, Button, Card, Header, Selection, TextInput } from "@/components";
import { useApp } from "@/contexts";
import { providerCopySecret } from "@/lib/rust/providers";
import {
  sttProviderSave,
  sttTestBatchDraft,
  sttTestBatchSaved,
  sttTestStreamDraft,
  sttTestStreamSaved,
} from "@/lib/rust/stt";
import {
  buildSttProviderSaveInput,
  DEFAULT_STT_BATCH_SETTINGS,
  DEFAULT_STT_STREAM_SETTINGS,
} from "@/lib/stt-profile";
import type {
  CustomSttBatchSettings,
  CustomSttStreamSettings,
  TYPE_PROVIDER,
} from "@/types";
import {
  STT_VARIABLE_KEYS,
} from "@/config";
import { getSttVariable } from "@/lib/stt-request";

const DEFAULT_STREAMING = DEFAULT_STT_STREAM_SETTINGS;
const DEFAULT_BATCH = DEFAULT_STT_BATCH_SETTINGS;

type TestState = { ok: boolean; message: string } | null;

const Field = ({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) => (
  <div className="space-y-1">
    <label className="text-xs text-muted-foreground">{label}</label>
    {children}
  </div>
);

const CustomSttForm = ({
  editing,
  onSaved,
}: {
  editing?: TYPE_PROVIDER | null;
  onSaved?: () => void;
}) => {
  const { loadData } = useApp();
  const editingId = editing?.id ?? null;
  const savedStreaming = editing?.customStt?.streaming;
  const savedBatch = editing?.customStt?.batch;
  const legacyByok = editing?.byok;
  const storedKeyMask =
    editingId && editing?.hasSecret
      ? editing.secretMask || "**********"
      : "";
  const getStoredSecret = (): (() => Promise<boolean>) | undefined =>
    editingId && editing?.hasSecret
      ? () => providerCopySecret(editingId)
      : undefined;

  const [name, setName] = useState(editing?.name ?? "");
  const [streamingEnabled, setStreamingEnabled] = useState(
    savedStreaming?.enabled ??
      (legacyByok ? editing?.streaming !== false : !editing)
  );
  const [batchEnabled, setBatchEnabled] = useState(savedBatch?.enabled ?? false);
  const [streaming, setStreaming] = useState<CustomSttStreamSettings>({
    ...DEFAULT_STREAMING,
    ...(savedStreaming ?? {}),
    ...(savedStreaming
      ? {}
      : legacyByok
        ? {
            enabled: true,
            url: legacyByok.baseUrl,
            apiKey: legacyByok.apiKey,
            model: legacyByok.model,
          }
        : {}),
  });
  const [batch, setBatch] = useState<CustomSttBatchSettings>({
    ...DEFAULT_BATCH,
    ...(savedBatch ?? {}),
    ...(savedBatch || !legacyByok
      ? {}
      : {
          url: legacyByok.baseUrl,
          apiKey: legacyByok.apiKey,
          model: legacyByok.model,
        }),
  });
  const [autoDetectLanguage, setAutoDetectLanguage] = useState(
    editing?.customStt?.autoDetectLanguage ??
      editing?.byok?.autoDetectLanguage ??
      false
  );
  const [showStreamAdvanced, setShowStreamAdvanced] = useState(false);
  const [showBatchAdvanced, setShowBatchAdvanced] = useState(false);
  const [testingStream, setTestingStream] = useState(false);
  const [testingBatch, setTestingBatch] = useState(false);
  const [streamResult, setStreamResult] = useState<TestState>(null);
  const [batchResult, setBatchResult] = useState<TestState>(null);
  const [saveError, setSaveError] = useState("");

  const updateStreaming = (patch: Partial<CustomSttStreamSettings>) =>
    setStreaming((prev) => ({ ...prev, ...patch }));
  const updateBatch = (patch: Partial<CustomSttBatchSettings>) =>
    setBatch((prev) => ({ ...prev, ...patch }));

  const buildStreamDraftForBackend = () => ({
    providerId: editingId ?? undefined,
    protocol: "custom",
    baseUrl: streaming.url.trim(),
    ...(streaming.apiKey.trim() ? { apiKey: streaming.apiKey.trim() } : {}),
    model: streaming.model.trim(),
    language:
      getSttVariable(editing?.sttVariables, STT_VARIABLE_KEYS.languageMode) ===
      "single"
        ? getSttVariable(editing?.sttVariables, STT_VARIABLE_KEYS.language)
        : undefined,
    custom: {
      authType: streaming.authType,
      authHeader: streaming.authHeader,
      authPrefix: streaming.authPrefix,
      queryParams: streaming.queryParams,
      extraHeaders: streaming.extraHeaders,
      audioEncoding: streaming.audioEncoding,
      sampleRate: streaming.sampleRate,
      frameType: streaming.frameType,
      audioTemplate: streaming.audioTemplate,
      initMessage: streaming.initMessage,
      initAfterMarker: streaming.initAfterMarker,
      startMessage: streaming.startMessage,
      commitMessage: streaming.commitMessage,
      waitForReady: streaming.waitForReady,
      readyMarker: streaming.readyMarker,
      partialAccumulate: streaming.partialAccumulate,
      partialEventField: streaming.partialEventField,
      partialEventValue: streaming.partialEventValue,
      partialTextPath: streaming.partialTextPath,
      finalEventField: streaming.finalEventField,
      finalEventValue: streaming.finalEventValue,
      finalTextPath: streaming.finalTextPath,
      errorTextPath: streaming.errorTextPath,
    },
  });

  const testStreaming = async () => {
    setTestingStream(true);
    setStreamResult(null);
    try {
      const canUseSavedStream = Boolean(
        editingId &&
          savedStreaming?.enabled &&
          !streaming.apiKey.trim() &&
          streaming.url.trim() === savedStreaming.url.trim() &&
          streaming.model.trim() === savedStreaming.model.trim()
      );
      const outcome = canUseSavedStream
        ? await sttTestStreamSaved(editingId as string)
        : await sttTestStreamDraft(buildStreamDraftForBackend());
      setStreamResult({
        ok: outcome.supported,
        message: `${outcome.supported ? "✓" : "✗"} ${outcome.message}`,
      });
    } catch (error) {
      setStreamResult({
        ok: false,
        message: `✗ ${
          error instanceof Error ? error.message : String(error)
        }`,
      });
    } finally {
      setTestingStream(false);
    }
  };

  const testBatch = async () => {
    setTestingBatch(true);
    setBatchResult(null);
    try {
      const sampleBase64 = await invoke<string>("stt_test_sample_base64");
      const canUseSavedBatch = Boolean(
        editingId &&
          savedBatch?.enabled &&
          !batch.apiKey.trim() &&
          batch.url.trim() === savedBatch.url.trim() &&
          batch.model.trim() === savedBatch.model.trim()
      );
      const outcome = canUseSavedBatch
        ? await sttTestBatchSaved(editingId as string, sampleBase64, "sample.wav")
        : await sttTestBatchDraft({
              profile: {
                url: batch.url.trim(),
                ...(batch.apiKey.trim() ? { apiKey: batch.apiKey.trim() } : {}),
                model: batch.model.trim(),
                authType: batch.authType,
                authHeader: batch.authHeader,
                authPrefix: batch.authPrefix,
                queryParams: batch.queryParams,
                extraHeaders: batch.extraHeaders,
                bodyType: batch.bodyType,
                audioField: batch.audioField,
                extraFields: batch.extraFields,
                jsonTemplate: batch.jsonTemplate,
                responseType: batch.responseType,
                responseTextPath: batch.responseTextPath,
              },
              audioBase64: sampleBase64,
              fileName: "sample.wav",
            });
      if (outcome.result.status === "ok") {
        setBatchResult({
          ok: true,
          message: `✓ ${outcome.result.text} (${outcome.latencyMs} ms)`,
        });
      } else {
        setBatchResult({
          ok: false,
          message: `✗ ${
            outcome.result.status === "error"
              ? outcome.result.message
              : "Empty transcription"
          }`,
        });
      }
    } catch (error) {
      setBatchResult({
        ok: false,
        message: `✗ ${
          error instanceof Error ? error.message : String(error)
        }`,
      });
    } finally {
      setTestingBatch(false);
    }
  };

  const save = async () => {
    setSaveError("");
    if (!name.trim()) {
      setSaveError("Provider name is required.");
      return;
    }
    if (!streamingEnabled && !batchEnabled) {
      setSaveError("Enable streaming, batch, or both.");
      return;
    }
    if (streamingEnabled && (!streaming.url.trim() || !streaming.model.trim())) {
      setSaveError("Streaming requires a WebSocket URL and model.");
      return;
    }
    if (batchEnabled && (!batch.url.trim() || !batch.model.trim())) {
      setSaveError("Batch requires an endpoint URL and model.");
      return;
    }
    const record: TYPE_PROVIDER = {
      id:
        editingId ??
        `custom-stt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name: name.trim(),
      isCustom: true,
      curl: "",
      responseContentPath: batch.responseTextPath.trim() || "text",
      streaming: streamingEnabled,
      customStt: {
        autoDetectLanguage,
        streaming: streamingEnabled
          ? { ...streaming, enabled: true }
          : undefined,
        batch: batchEnabled ? { ...batch, enabled: true } : undefined,
      },
    };
    try {
      await sttProviderSave(
        buildSttProviderSaveInput(record, editing?.sttVariables ?? {})
      );
    } catch (error) {
      setSaveError(
        `Could not save the provider — ${
          error instanceof Error ? error.message : String(error)
        }`
      );
      return;
    }
    loadData();
    setStreamResult(null);
    setBatchResult(null);
    if (editingId) onSaved?.();
    else {
      setName("");
      setStreaming({ ...DEFAULT_STREAMING });
      setBatch({ ...DEFAULT_BATCH });
      setStreamingEnabled(true);
      setBatchEnabled(false);
      setAutoDetectLanguage(false);
    }
  };

  return (
    <Card className="p-3 border !bg-transparent border-input/50 space-y-3">
      <Header
        title={editing ? "Edit custom STT provider" : "Bring your own key"}
        description="Configure a streaming WebSocket and/or an HTTP batch endpoint."
      />

      <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
        <Field label="Provider name">
          <TextInput
            placeholder="My STT provider"
            value={name}
            onChange={setName}
          />
        </Field>
        <div className="flex flex-col justify-end gap-1 pb-1">
          <div className="flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={streamingEnabled}
                onChange={(e) => setStreamingEnabled(e.target.checked)}
                className="accent-primary"
              />
              Streaming (WebSocket)
            </label>
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={batchEnabled}
                onChange={(e) => setBatchEnabled(e.target.checked)}
                className="accent-primary"
              />
              Batch (HTTP)
            </label>
          </div>
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={autoDetectLanguage}
              onChange={(e) => setAutoDetectLanguage(e.target.checked)}
              className="accent-primary"
            />
            Supports auto-detect language / code-switching
          </label>
        </div>
      </div>

      {streamingEnabled && (
        <div className="space-y-3 rounded-xl border border-input/40 p-3">
          <Header title="Streaming" description="" />
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            <Field label="WebSocket URL">
              <TextInput
                placeholder="wss://api.example.com/speech-to-text/ws (ws://localhost allowed)"
                value={streaming.url}
                onChange={(url) => updateStreaming({ url })}
              />
            </Field>
            <Field label="API key">
              <ApiKeyInput
                placeholder={
                  editingId && editing?.hasSecret && !streaming.apiKey
                    ? storedKeyMask
                    : "API key (optional for localhost / no-auth)"
                }
                value={streaming.apiKey}
                onChange={(apiKey) => updateStreaming({ apiKey })}
                hideReveal={Boolean(
                  editingId && editing?.hasSecret && !streaming.apiKey
                )}
                onCopy={
                  editingId && editing?.hasSecret && !streaming.apiKey
                    ? getStoredSecret()
                    : undefined
                }
              />
            </Field>
            <Field label="Model">
              <TextInput
                placeholder="Model id, e.g. saaras:v4"
                value={streaming.model}
                onChange={(model) => updateStreaming({ model })}
              />
            </Field>
            <Field label="Auth type">
              <Selection
                selected={streaming.authType}
                options={[
                  { label: "Header", value: "header" },
                  { label: "Query parameter", value: "query" },
                  { label: "None", value: "none" },
                ]}
                placeholder="Where to send the API key"
                onChange={(authType) => updateStreaming({ authType })}
              />
            </Field>
            {streaming.authType !== "none" && (
              <Field
                label={
                  streaming.authType === "header"
                    ? "Auth header name"
                    : "Auth query parameter"
                }
              >
                <TextInput
                  placeholder={
                    streaming.authType === "header"
                      ? "Authorization, Api-Subscription-Key, xi-api-key …"
                      : "api_key, key, token …"
                  }
                  value={streaming.authHeader}
                  onChange={(authHeader) => updateStreaming({ authHeader })}
                />
              </Field>
            )}
            {streaming.authType === "header" && (
              <Field label="Auth prefix">
                <Selection
                  selected={streaming.authPrefix || "__none__"}
                  options={[
                    { label: "Bearer", value: "Bearer" },
                    { label: "Token", value: "Token" },
                    { label: "Basic", value: "Basic" },
                    { label: "Raw (no prefix)", value: "__none__" },
                  ]}
                  placeholder="Prefix before the key"
                  onChange={(authPrefix) =>
                    updateStreaming({
                      authPrefix: authPrefix === "__none__" ? "" : authPrefix,
                    })
                  }
                />
              </Field>
            )}
            <Field label="Sample rate">
              <Selection
                selected={String(streaming.sampleRate)}
                options={[
                  { label: "16000 Hz", value: "16000" },
                  { label: "24000 Hz", value: "24000" },
                ]}
                placeholder="Audio sample rate"
                onChange={(value) =>
                  updateStreaming({ sampleRate: Number(value) as 16000 | 24000 })
                }
              />
            </Field>
            <Field label="Audio frame">
              <Selection
                selected={streaming.frameType}
                options={[
                  { label: "Binary PCM (s16le)", value: "binary" },
                  { label: "JSON base64", value: "json" },
                ]}
                placeholder="How audio frames are sent"
                onChange={(frameType) => updateStreaming({ frameType })}
              />
            </Field>
          </div>

          <Button
            variant="outline"
            className="text-xs"
            onClick={() => setShowStreamAdvanced((v) => !v)}
          >
            {showStreamAdvanced ? "Hide advanced streaming settings" : "Advanced streaming settings"}
          </Button>

          {showStreamAdvanced && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              <Field label="Query parameters">
                <TextInput
                  placeholder="key=value; key2=value2 (supports {{LANGUAGE}}, {{MODEL}}, {{API_KEY}})"
                  value={streaming.queryParams}
                  onChange={(queryParams) => updateStreaming({ queryParams })}
                />
              </Field>
              <Field label="Extra headers">
                <TextInput
                  placeholder="Name: value; Name2: value2 (supports placeholders)"
                  value={streaming.extraHeaders}
                  onChange={(extraHeaders) => updateStreaming({ extraHeaders })}
                />
              </Field>
              <Field label="Audio JSON template">
                <TextInput
                  placeholder='{"audio":"{{AUDIO_BASE64}}"} (JSON frame mode)'
                  value={streaming.audioTemplate}
                  onChange={(audioTemplate) => updateStreaming({ audioTemplate })}
                />
              </Field>
              <Field label="Init message">
                <TextInput
                  placeholder='JSON sent right after connect, e.g. {"setup":{...}}'
                  value={streaming.initMessage}
                  onChange={(initMessage) => updateStreaming({ initMessage })}
                />
              </Field>
              <Field label="Init after marker">
                <TextInput
                  placeholder="Wait for this server text before sending init, e.g. session.created"
                  value={streaming.initAfterMarker}
                  onChange={(initAfterMarker) => updateStreaming({ initAfterMarker })}
                />
              </Field>
              <Field label="Start message">
                <TextInput
                  placeholder='JSON sent before first audio, e.g. {"event":"speech_start"}'
                  value={streaming.startMessage}
                  onChange={(startMessage) => updateStreaming({ startMessage })}
                />
              </Field>
              <Field label="Commit message">
                <TextInput
                  placeholder='JSON sent on utterance end, e.g. {"event":"speech_end"}'
                  value={streaming.commitMessage}
                  onChange={(commitMessage) => updateStreaming({ commitMessage })}
                />
              </Field>
              <Field label="Partial event field">
                <TextInput
                  placeholder="Field to compare, e.g. event or type"
                  value={streaming.partialEventField}
                  onChange={(partialEventField) => updateStreaming({ partialEventField })}
                />
              </Field>
              <Field label="Partial event value">
                <TextInput
                  placeholder="e.g. transcript.partial or interim"
                  value={streaming.partialEventValue}
                  onChange={(partialEventValue) => updateStreaming({ partialEventValue })}
                />
              </Field>
              <Field label="Partial text JSON path">
                <TextInput
                  placeholder="e.g. text or channel.alternatives.0.transcript"
                  value={streaming.partialTextPath}
                  onChange={(partialTextPath) => updateStreaming({ partialTextPath })}
                />
              </Field>
              <label className="flex items-center gap-2 text-xs text-muted-foreground md:col-span-2">
                <input
                  type="checkbox"
                  checked={streaming.partialAccumulate}
                  onChange={(e) =>
                    updateStreaming({ partialAccumulate: e.target.checked })
                  }
                  className="accent-primary"
                />
                Accumulate partial deltas (providers that stream incremental text, e.g. OpenAI Realtime)
              </label>
              <Field label="Final event field">
                <TextInput
                  placeholder="Field to compare, e.g. event or type"
                  value={streaming.finalEventField}
                  onChange={(finalEventField) => updateStreaming({ finalEventField })}
                />
              </Field>
              <Field label="Final event value">
                <TextInput
                  placeholder="e.g. transcript.final or Results"
                  value={streaming.finalEventValue}
                  onChange={(finalEventValue) => updateStreaming({ finalEventValue })}
                />
              </Field>
              <Field label="Final text JSON path">
                <TextInput
                  placeholder="e.g. text or transcript.final.text"
                  value={streaming.finalTextPath}
                  onChange={(finalTextPath) => updateStreaming({ finalTextPath })}
                />
              </Field>
              <Field label="Error text JSON path">
                <TextInput
                  placeholder="e.g. error.message (empty checks the error field)"
                  value={streaming.errorTextPath}
                  onChange={(errorTextPath) => updateStreaming({ errorTextPath })}
                />
              </Field>
              <Field label="Ready marker">
                <TextInput
                  placeholder="Text in first server frame, e.g. setupComplete"
                  value={streaming.readyMarker}
                  onChange={(readyMarker) => updateStreaming({ readyMarker })}
                />
              </Field>
              <label className="flex items-center gap-2 text-xs text-muted-foreground md:col-span-2">
                <input
                  type="checkbox"
                  checked={streaming.waitForReady}
                  onChange={(e) => updateStreaming({ waitForReady: e.target.checked })}
                  className="accent-primary"
                />
                Wait for the ready marker before sending audio
              </label>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              className="text-xs"
              disabled={
                testingStream || !streaming.url.trim() || !streaming.model.trim()
              }
              onClick={() => void testStreaming()}
            >
              {testingStream ? "Testing…" : "Test connection"}
            </Button>
            {streamResult && (
              <p
                className={`text-xs ${
                  streamResult.ok ? "text-green-500" : "text-red-500"
                }`}
              >
                {streamResult.message}
              </p>
            )}
          </div>
        </div>
      )}

      {batchEnabled && (
        <div className="space-y-3 rounded-xl border border-input/40 p-3">
          <Header title="Batch" description="" />
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            <Field label="Endpoint URL">
              <TextInput
                placeholder="https://api.example.com/audio/transcriptions or http://localhost:9000/…"
                value={batch.url}
                onChange={(url) => updateBatch({ url })}
              />
            </Field>
            <Field label="API key">
              <ApiKeyInput
                placeholder={
                  editingId && editing?.hasSecret && !batch.apiKey
                    ? storedKeyMask
                    : "API key (optional for localhost / no-auth)"
                }
                value={batch.apiKey}
                onChange={(apiKey) => updateBatch({ apiKey })}
                hideReveal={Boolean(
                  editingId && editing?.hasSecret && !batch.apiKey
                )}
                onCopy={
                  editingId && editing?.hasSecret && !batch.apiKey
                    ? getStoredSecret()
                    : undefined
                }
              />
            </Field>
            <Field label="Model">
              <TextInput
                placeholder="Model id, e.g. whisper-large-v3"
                value={batch.model}
                onChange={(model) => updateBatch({ model })}
              />
            </Field>
            <Field label="Auth type">
              <Selection
                selected={batch.authType}
                options={[
                  { label: "Header", value: "header" },
                  { label: "Query parameter", value: "query" },
                  { label: "Basic auth", value: "basic" },
                  { label: "None", value: "none" },
                ]}
                placeholder="Where to send the API key"
                onChange={(authType) => updateBatch({ authType })}
              />
            </Field>
            {(batch.authType === "header" || batch.authType === "query") && (
              <Field
                label={
                  batch.authType === "header"
                    ? "Auth header name"
                    : "Auth query parameter"
                }
              >
                <TextInput
                  placeholder={
                    batch.authType === "header"
                      ? "Authorization, api-subscription-key, x-api-key …"
                      : "api_key, key, token …"
                  }
                  value={batch.authHeader}
                  onChange={(authHeader) => updateBatch({ authHeader })}
                />
              </Field>
            )}
            {batch.authType === "header" && (
              <Field label="Auth prefix">
                <Selection
                  selected={batch.authPrefix || "__none__"}
                  options={[
                    { label: "Bearer", value: "Bearer" },
                    { label: "Token", value: "Token" },
                    { label: "Raw (no prefix)", value: "__none__" },
                  ]}
                  placeholder="Prefix before the key"
                  onChange={(authPrefix) =>
                    updateBatch({
                      authPrefix: authPrefix === "__none__" ? "" : authPrefix,
                    })
                  }
                />
              </Field>
            )}
            <Field label="Request format">
              <Selection
                selected={batch.bodyType}
                options={[
                  { label: "Multipart form", value: "multipart" },
                  { label: "Raw binary body", value: "binary" },
                  { label: "JSON with base64 audio", value: "json" },
                ]}
                placeholder="How the audio is sent"
                onChange={(bodyType) => updateBatch({ bodyType })}
              />
            </Field>
          </div>

          <Button
            variant="outline"
            className="text-xs"
            onClick={() => setShowBatchAdvanced((v) => !v)}
          >
            {showBatchAdvanced ? "Hide advanced batch settings" : "Advanced batch settings"}
          </Button>

          {showBatchAdvanced && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              <Field label="Audio field / body key">
                <TextInput
                  placeholder="Multipart field name, e.g. file"
                  value={batch.audioField}
                  onChange={(audioField) => updateBatch({ audioField })}
                />
              </Field>
              <Field label="Extra form fields">
                <TextInput
                  placeholder="model={{MODEL}}; language={{LANGUAGE}}; mode=translit"
                  value={batch.extraFields}
                  onChange={(extraFields) => updateBatch({ extraFields })}
                />
              </Field>
              <Field label="JSON body template">
                <TextInput
                  placeholder='{"model":"{{MODEL}}","audio":"{{AUDIO_BASE64}}"}'
                  value={batch.jsonTemplate}
                  onChange={(jsonTemplate) => updateBatch({ jsonTemplate })}
                />
              </Field>
              <Field label="Query parameters">
                <TextInput
                  placeholder="key=value; key2=value2 (supports placeholders)"
                  value={batch.queryParams}
                  onChange={(queryParams) => updateBatch({ queryParams })}
                />
              </Field>
              <Field label="Extra headers">
                <TextInput
                  placeholder="Name: value; Name2: value2 (supports placeholders)"
                  value={batch.extraHeaders}
                  onChange={(extraHeaders) => updateBatch({ extraHeaders })}
                />
              </Field>
              <Field label="Response format">
                <Selection
                  selected={batch.responseType}
                  options={[
                    { label: "Raw text", value: "text" },
                    { label: "JSON with text path", value: "json" },
                  ]}
                  placeholder="How the response is read"
                  onChange={(responseType) => updateBatch({ responseType })}
                />
              </Field>
              {batch.responseType === "json" && (
                <Field label="Response text JSON path">
                  <TextInput
                    placeholder="e.g. text or transcript or data.text"
                    value={batch.responseTextPath}
                    onChange={(responseTextPath) =>
                      updateBatch({ responseTextPath })
                    }
                  />
                </Field>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              className="text-xs"
              disabled={testingBatch || !batch.url.trim() || !batch.model.trim()}
              onClick={() => void testBatch()}
            >
              {testingBatch ? "Testing…" : "Test connection"}
            </Button>
            {batchResult && (
              <p
                className={`text-xs ${
                  batchResult.ok ? "text-green-500" : "text-red-500"
                }`}
              >
                {batchResult.message}
              </p>
            )}
          </div>
        </div>
      )}

      <div className="flex items-center gap-2">
        <Button className="text-xs" onClick={() => void save()}>
          {editing ? "Update provider" : "Save provider"}
        </Button>
      </div>
      {saveError && <p className="text-xs text-red-500">{saveError}</p>}
    </Card>
  );
};

export const CustomSttProviderCard = ({
  editing = null,
  onFinishEdit,
}: {
  editing?: TYPE_PROVIDER | null;
  onFinishEdit?: () => void;
}) => {
  const [open, setOpen] = useState(Boolean(editing));
  useEffect(() => {
    if (editing) setOpen(true);
  }, [editing?.id]);
  const label = "custom STT provider";
  if (!open) {
    return (
      <Button className="text-xs w-full" onClick={() => setOpen(true)}>
        + Add {label}
      </Button>
    );
  }
  return (
    <div className="space-y-2">
      <CustomSttForm
        key={editing?.id ?? "new"}
        editing={editing}
        onSaved={() => {
          setOpen(false);
          onFinishEdit?.();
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
