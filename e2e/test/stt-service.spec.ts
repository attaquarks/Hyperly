/**
 * H01 — STT service E2E (STT01 commands).
 *
 * Uses the loopback mock provider `/v1/audio/transcriptions` route for batch
 * transcription (multipart, JSON and binary bodies), draft/saved tests,
 * origin-bound saved-provider secrets, idempotent legacy import, and
 * configure_stt_streaming validation only (no real websockets are opened).
 */
import { MockProviderServer } from "../helpers/mock-provider-server.ts";
import {
  focusDashboardWindow,
  focusMainWindow,
  uniqueId,
} from "../helpers/app.ts";
import {
  providerDelete,
  providerGet,
  settingsGetAll,
  settingsSet,
} from "../helpers/rust.ts";
import {
  configureSttStreaming,
  sttImportLegacy,
  sttProviderSave,
  sttTestBatchDraft,
  sttTestBatchSaved,
  sttTestStreamDraft,
  sttTranscribeBatch,
  sttClearLegacyImportMarker,
  type SttBatchProfileInput,
  type SttResult,
} from "../helpers/rust-stt.ts";

const b64 = (text: string): string => Buffer.from(text, "utf8").toString("base64");

const rejectionMessage = async (promise: Promise<unknown>): Promise<string> => {
  let rejected = false;
  try {
    await promise;
  } catch (error) {
    rejected = true;
    if (error && typeof error === "object" && "message" in error) {
      return String((error as { message?: unknown }).message);
    }
    return String(error);
  }
  if (!rejected) throw new Error("expected command to reject, but it resolved");
  return "";
};

const multipartProfile = (
  url: string,
  apiKey: string,
  model: string
): SttBatchProfileInput => ({
  url,
  apiKey,
  model,
  authType: "header",
  authHeader: "Authorization",
  authPrefix: "Bearer",
  bodyType: "multipart",
  audioField: "file",
  extraFields: "model={{MODEL}}",
  responseType: "json",
  responseTextPath: "text",
});

describe("STT service (STT01/H01)", () => {
  const server = new MockProviderServer();
  const savedProviderId = uniqueId("e2e-stt-saved");
  const legacyProviderId = uniqueId("e2e-stt-legacy");
  let originalSelectedStt: unknown;
  before(async () => {
    await focusMainWindow();
    await server.start();
    originalSelectedStt = (await settingsGetAll()).values
      .curl_selected_stt_provider;
    try {
      await sttClearLegacyImportMarker();
    } catch {
      // Fresh CI has no marker; cleanup support is best-effort.
    }
  });

  after(async () => {
    try {
      await server.stop();
    } catch {
      // Best-effort cleanup.
    }
    for (const id of [savedProviderId, legacyProviderId]) {
      try {
        await providerDelete(id);
      } catch {
        // Best-effort cleanup.
      }
    }
    try {
      if (originalSelectedStt !== undefined) {
        await settingsSet("curl_selected_stt_provider", originalSelectedStt);
      }
    } catch {
      // Best-effort cleanup.
    }
    try {
      await sttClearLegacyImportMarker();
    } catch {
      // Best-effort cleanup; the marker only affects a re-run.
    }
    // Leave the dashboard on /chats so later specs can identify the overlay.
    await focusDashboardWindow();
    const chatsNav = await $(
      '//button[contains(normalize-space(.), "Chats")]'
    );
    await chatsNav.waitForExist({ timeout: 30_000 });
    await chatsNav.click();
    await browser.waitUntil(
      async () => String(await browser.getUrl()).includes("/chats"),
      {
        timeout: 15_000,
        timeoutMsg: "dashboard did not return to /chats after stt-service",
      }
    );
  });

  it("transcribes through the built-in groq multipart request and returns a typed SttResult", async () => {
    await focusMainWindow();
    server.resetRequests();
    server.setTranscribe({ kind: "text", text: "groq transcript" });
    const audioText = "GROQ-AUDIO-BYTES";
    const audioBase64 = b64(audioText);

    const result = await sttTranscribeBatch({
      requestId: uniqueId("groq-req"),
      providerId: "groq",
      variables: {
        model: "whisper-large-v3-turbo",
        stt_language_mode: "single",
        stt_language: "en",
      },
      apiKey: "groq-test-key",
      endpointUrl: `${server.url}/v1/audio/transcriptions`,
      audioBase64,
      fileName: "groq-sample.wav",
    });

    expect(result).toEqual({ status: "ok", text: "groq transcript" } as SttResult);
    const record = server.lastRequest();
    expect(record?.path).toBe("/v1/audio/transcriptions");
    expect(record?.headers.authorization).toBe("Bearer groq-test-key");
    const fields = record?.multipart?.fields ?? [];
    expect(fields.find((field) => field.name === "model")?.text).toBe(
      "whisper-large-v3-turbo"
    );
    expect(fields.find((field) => field.name === "language")?.text).toBe("en");
    expect(fields.find((field) => field.name === "response_format")?.text).toBe(
      "text"
    );
    const file = fields.find((field) => field.name === "file");
    expect(file?.filename).toBe("groq-sample.wav");
    expect(file?.size).toBe(audioText.length);
  });

  it("supports custom draft profiles with JSON and binary bodies", async () => {
    await focusMainWindow();

    // JSON body
    server.resetRequests();
    server.setTranscribe({ kind: "json", text: "json transcript" });
    const audioBase64 = b64("JSON-AUDIO-BYTES");
    const jsonResult = await sttTranscribeBatch({
      requestId: uniqueId("json-req"),
      custom: {
        url: `${server.url}/v1/audio/transcriptions`,
        apiKey: "json-profile-key",
        model: "json-model",
        authType: "header",
        authHeader: "Authorization",
        authPrefix: "Bearer",
        bodyType: "json",
        jsonTemplate: '{"model":"{{MODEL}}","audio":"{{AUDIO_BASE64}}"}',
        responseType: "json",
        responseTextPath: "text",
      },
      audioBase64,
      fileName: "json.wav",
    });
    expect(jsonResult.status).toBe("ok");
    if (jsonResult.status === "ok") {
      expect(jsonResult.text).toBe("json transcript");
    }
    const jsonRecord = server.lastRequest();
    expect(jsonRecord?.json).toMatchObject({
      model: "json-model",
      audio: audioBase64,
    });
    expect(jsonRecord?.headers.authorization).toBe("Bearer json-profile-key");

    // Binary body
    const binaryText = "BINARY-AUDIO-BYTES";
    server.setTranscribe({ kind: "text", text: "binary transcript" });
    const binaryResult = await sttTranscribeBatch({
      requestId: uniqueId("binary-req"),
      custom: {
        url: `${server.url}/v1/audio/transcriptions`,
        apiKey: "binary-profile-key",
        model: "binary-model",
        authType: "header",
        authHeader: "Authorization",
        authPrefix: "Bearer",
        bodyType: "binary",
        extraHeaders: "Content-Type: audio/wav",
        responseType: "text",
      },
      audioBase64: b64(binaryText),
      fileName: "binary.raw",
    });
    expect(binaryResult).toEqual({
      status: "ok",
      text: "binary transcript",
    } as SttResult);
    const binaryRecord = server.lastRequest();
    expect(binaryRecord?.rawBody).toBe(binaryText);
    expect(binaryRecord?.headers["content-type"]).toBe("audio/wav");
  });

  it("runs stt_test_batch_draft with latency and the configured multipart field", async () => {
    await focusMainWindow();
    server.resetRequests();
    server.setTranscribe({ kind: "json", text: "draft transcript" });

    const outcome = await sttTestBatchDraft({
      profile: multipartProfile(
        `${server.url}/v1/audio/transcriptions`,
        "draft-key",
        "draft-model"
      ),
      audioBase64: b64("DRAFT-AUDIO"),
      fileName: "draft.wav",
    });
    expect(outcome.result).toEqual({
      status: "ok",
      text: "draft transcript",
    } as SttResult);
    expect(typeof outcome.latencyMs).toBe("number");
    expect(outcome.latencyMs).toBeGreaterThanOrEqual(0);

    const fields = server.lastRequest()?.multipart?.fields ?? [];
    expect(fields.find((field) => field.name === "file")?.filename).toBe(
      "draft.wav"
    );
    expect(fields.find((field) => field.name === "model")?.text).toBe(
      "draft-model"
    );
  });

  it("validates stt_test_stream_draft URLs and incomplete custom configs", async () => {
    await focusMainWindow();

    // wss:// is allowed by policy; a closed loopback port fails at connect but
    // is NOT rejected by URL validation.
    const wssOutcome = await sttTestStreamDraft({
      providerId: "custom-stt",
      protocol: "custom",
      baseUrl: "wss://127.0.0.1:1/ws",
      model: "stream-model",
      custom: {},
    });
    expect(typeof wssOutcome.supported).toBe("boolean");
    expect(wssOutcome.message).not.toContain("Unsupported streaming URL");
    expect(wssOutcome.message).not.toContain("only allowed for localhost");

    // Non-loopback plaintext ws:// is rejected before any connection.
    const wsError = await rejectionMessage(
      sttTestStreamDraft({
        providerId: "custom-stt",
        protocol: "custom",
        baseUrl: "ws://api.example.com/ws",
        model: "stream-model",
        custom: {},
      })
    );
    expect(wsError.toLowerCase()).toContain("localhost");

    // Missing endpoint URL is rejected as incomplete custom config.
    const incomplete = await rejectionMessage(
      sttTestStreamDraft({
        providerId: "custom-stt",
        protocol: "custom",
        baseUrl: "",
        model: "stream-model",
        custom: {},
      })
    );
    expect(incomplete.toLowerCase()).toContain("url");
  });

  it("saves an STT provider with an origin-bound secret and runs saved batch tests/transcription", async () => {
    await focusMainWindow();
    server.resetRequests();
    server.setTranscribe({ kind: "json", text: "saved transcript" });

    const profile = multipartProfile(
      `${server.url}/v1/audio/transcriptions`,
      "saved-provider-key",
      "saved-model"
    );
    await sttProviderSave({
      id: savedProviderId,
      name: "E2E Saved STT",
      profile,
    });

    const detail = await providerGet(savedProviderId);
    expect(detail).not.toBeNull();
    expect(detail?.hasSecret).toBe(true);
    expect(JSON.stringify(detail)).not.toContain("saved-provider-key");
    expect(detail?.streaming).toBe(false);

    const outcome = await sttTestBatchSaved(
      savedProviderId,
      b64("SAVED-AUDIO"),
      "saved.wav"
    );
    expect(outcome.result).toEqual({
      status: "ok",
      text: "saved transcript",
    } as SttResult);
    expect(typeof outcome.latencyMs).toBe("number");

    const fields = server.lastRequest()?.multipart?.fields ?? [];
    expect(fields.find((field) => field.name === "model")?.text).toBe(
      "saved-model"
    );
    expect(fields.find((field) => field.name === "file")?.filename).toBe(
      "saved.wav"
    );

    const direct = await sttTranscribeBatch({
      requestId: uniqueId("saved-req"),
      providerId: savedProviderId,
      audioBase64: b64("SAVED-AUDIO-2"),
    });
    expect(direct).toEqual({
      status: "ok",
      text: "saved transcript",
    } as SttResult);
    expect(server.lastRequest()?.headers.authorization).toBe(
      "Bearer saved-provider-key"
    );
  });

  it("imports legacy STT providers idempotently without leaking the raw key", async () => {
    await focusMainWindow();
    server.resetRequests();
    server.setTranscribe({ kind: "json", text: "legacy transcript" });
    const legacyKey = "legacy-stt-raw-key";
    const providers = [
      {
        id: legacyProviderId,
        name: "E2E Legacy STT",
        curl: "",
        customStt: {
          batch: {
            enabled: true,
            url: `${server.url}/v1/audio/transcriptions`,
            apiKey: legacyKey,
            model: "legacy-model",
            authType: "header",
            authHeader: "Authorization",
            authPrefix: "Bearer",
            bodyType: "multipart",
            audioField: "file",
            extraFields: "model={{MODEL}}",
            responseType: "json",
            responseTextPath: "text",
          },
        },
      },
    ];
    const payload = {
      customSpeechProviders: JSON.stringify(providers),
      selectedSttProvider: legacyProviderId,
    };

    const first = await sttImportLegacy(payload);
    expect(first.alreadyImported).toBe(false);
    expect(first.imported).toContain(legacyProviderId);
    expect(
      (await settingsGetAll()).values.curl_selected_stt_provider
    ).toBe(legacyProviderId);

    const second = await sttImportLegacy(payload);
    expect(second.alreadyImported).toBe(true);
    expect(second.imported).toEqual([]);

    const detail = await providerGet(legacyProviderId);
    expect(detail).not.toBeNull();
    expect(detail?.hasSecret).toBe(true);
    expect(JSON.stringify(detail)).not.toContain(legacyKey);

    const snapshot = await settingsGetAll();
    expect(JSON.stringify(snapshot)).not.toContain(legacyKey);

    const result = await sttTranscribeBatch({
      requestId: uniqueId("legacy-req"),
      providerId: legacyProviderId,
      audioBase64: b64("LEGACY-AUDIO"),
    });
    expect(result).toEqual({
      status: "ok",
      text: "legacy transcript",
    } as SttResult);
    expect(server.lastRequest()?.headers.authorization).toBe(
      `Bearer ${legacyKey}`
    );
  });

  it("rejects invalid configure_stt_streaming validation paths without opening a socket", async () => {
    await focusMainWindow();

    const badChannel = await rejectionMessage(
      configureSttStreaming({
        channel: "bogus",
        providerId: null,
        variables: null,
        draft: null,
      })
    );
    expect(badChannel).toContain("Invalid streaming channel");

    const nonStreaming = await rejectionMessage(
      configureSttStreaming({
        channel: "system",
        providerId: "groq",
        variables: { model: "whisper-large-v3-turbo" },
        draft: null,
      })
    );
    expect(nonStreaming.toLowerCase()).toContain("streaming");

    const badWs = await rejectionMessage(
      configureSttStreaming({
        channel: "microphone",
        providerId: "custom-provider",
        variables: null,
        draft: {
          providerId: "custom-provider",
          protocol: "custom",
          baseUrl: "ws://api.example.com/ws",
          model: "stream-model",
        },
      })
    );
    expect(badWs.toLowerCase()).toContain("localhost");

    const webviewConfig = await rejectionMessage(
      configureSttStreaming({
        config: {
          base_url: "wss://api.example.com/ws",
          api_key: "should-never-be-accepted",
          model: "stream-model",
        },
        channel: "system",
        providerId: "groq",
        variables: null,
        draft: null,
      })
    );
    expect(webviewConfig).toContain("providerId and channel only");
  });
});
