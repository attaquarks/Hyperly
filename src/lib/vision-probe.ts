import type { TYPE_PROVIDER } from "@/types";
import { fetchAIResponse } from "./functions/ai-response.function";
import { buildByokProvider, normalizeByokBase } from "./byok";

// A 32x32 solid-red PNG. Sent as the only image in a vision check so the model
// must see the image and name its color; a text-only model rejects the image
// content or answers without naming red.
export const VISION_TEST_IMAGE_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAAsSURBVFhH7c4hAQAADASh61/6F2MGgafVPgkICAgICAgICAgICAgICDwH2gFUDfhqkE3cCgAAAABJRU5ErkJggg==";

export type VisionProbeStatus = "supported" | "unsupported" | "error";

export interface VisionProbeResult {
  status: VisionProbeStatus;
  ok: boolean;
  message: string;
}

/**
 * Build the provider record used for a vision probe. A BYOK provider is
 * rebuilt non-streaming WITH the image slot, so an existing text-only BYOK
 * record can be tested before/while it is migrated to vision support. Other
 * providers are probed through their real request template.
 */
export const visionProbeProviderFor = (
  provider: TYPE_PROVIDER
): TYPE_PROVIDER => {
  if (provider.byok) {
    const record = buildByokProvider(
      {
        name: provider.name || "Vision probe",
        baseUrl: provider.byok.baseUrl,
        apiKey: provider.byok.apiKey,
        model: provider.byok.model,
        streaming: false,
        supportsImages: true,
      },
      "ai"
    );
    return {
      ...record,
      id: provider.id ?? "vision-probe",
      isCustom: true,
    };
  }
  return provider;
};

export const visionProbeProviderFromForm = (form: {
  name?: string;
  baseUrl: string;
  apiKey: string;
  model: string;
}): TYPE_PROVIDER => ({
  ...buildByokProvider(
    {
      name: form.name?.trim() || "Vision probe",
      baseUrl: normalizeByokBase(form.baseUrl),
      apiKey: form.apiKey.trim(),
      model: form.model.trim(),
      streaming: false,
      supportsImages: true,
    },
    "ai"
  ),
  id: "vision-probe",
  isCustom: true,
});

/** Send one tiny red image through the provider's real request path and check
 * that the configured model names the color. */
export const testProviderVision = async (
  provider: TYPE_PROVIDER,
  variables: Record<string, string> = {}
): Promise<VisionProbeResult> => {
  const probeProvider = visionProbeProviderFor(provider);
  if (!probeProvider.curl?.includes("{{IMAGE}}")) {
    return {
      status: "unsupported",
      ok: false,
      message:
        "This provider's request template has no image input slot, so vision cannot be tested. Enable vision support or add {{IMAGE}} to the template first.",
    };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30_000);
  try {
    let responseText = "";
    for await (const chunk of fetchAIResponse({
      provider: probeProvider,
      selectedProvider: {
        provider: probeProvider.id ?? "vision-probe",
        variables,
      },
      systemPrompt:
        "You are a vision capability check. Answer with only the color name.",
      userMessage:
        "This image is one solid color. Reply with only the color name.",
      imagesBase64: [VISION_TEST_IMAGE_BASE64],
      signal: controller.signal,
      rawSystemPrompt: true,
    })) {
      responseText += chunk;
    }

    if (controller.signal.aborted) {
      return {
        status: "error",
        ok: false,
        message:
          "The vision check timed out after 30 s. Check the provider connection and try again.",
      };
    }

    const reply = responseText.trim();
    const model =
      probeProvider.byok?.model || variables?.model || variables?.MODEL || "";
    if (/\bred\b/i.test(reply)) {
      return {
        status: "supported",
        ok: true,
        message: `Vision supported — ${
          model ? `'${model}'` : "the model"
        } read the red test image correctly.`,
      };
    }
    if (!reply) {
      return {
        status: "unsupported",
        ok: false,
        message:
          "The model returned no answer to the image test, so vision could not be verified. The model may not accept images.",
      };
    }
    return {
      status: "unsupported",
      ok: false,
      message: `Vision not verified — the model answered "${reply.slice(
        0,
        120
      )}" instead of naming the red test image.`,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/API request failed: (400|415|422)\b/.test(message)) {
      return {
        status: "unsupported",
        ok: false,
        message: `Vision rejected — the provider refused the image request: ${message}`,
      };
    }
    return {
      status: "error",
      ok: false,
      message: `Vision check could not run: ${message}`,
    };
  } finally {
    clearTimeout(timeout);
  }
};
