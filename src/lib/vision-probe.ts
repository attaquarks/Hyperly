import type { TYPE_PROVIDER } from "@/types";
import { buildByokProvider, normalizeByokBase } from "./byok";
import {
  providerTestVisionDraft,
  providerTestVisionSaved,
  type AiInvoke,
} from "./rust/ai";
import { templateFromCurl } from "./rust/provider-template";

// A 32x32 solid-red PNG, mirrored by the Rust vision probe's own sample.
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

const DRAFT_PROBE_IDS = new Set(["vision-probe", "byok-preview"]);

/** Run the Rust vision capability probe (`provider_test_vision_saved` for a
 * stored provider, `provider_test_vision_draft` for an unsaved form record). */
export const testProviderVision = async (
  provider: TYPE_PROVIDER,
  variables: Record<string, string> = {},
  invokeImpl?: AiInvoke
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

  const providerId = probeProvider.id ?? "vision-probe";
  try {
    if (!DRAFT_PROBE_IDS.has(providerId)) {
      try {
        const outcome = await providerTestVisionSaved(providerId, invokeImpl);
        return {
          status: outcome.status,
          ok: outcome.ok,
          message: outcome.message,
        };
      } catch {
        // No saved row yet (selection is still being persisted): fall through
        // to a draft probe from the template/variables in hand.
      }
    }

    const extracted = templateFromCurl(probeProvider.curl, {
      responseContentPath: probeProvider.responseContentPath ?? null,
      streaming: false,
      scrubSecrets: true,
    });
    const suppliedKey = variables?.api_key || variables?.API_KEY;
    const chosenKey = suppliedKey && !suppliedKey.includes("*") ? suppliedKey : extracted.apiKey;
    const normalizedVariables: Record<string, string> = {};
    for (const [key, value] of Object.entries(variables || {})) {
      if (typeof value === "string" && key.toLowerCase() !== "api_key") {
        normalizedVariables[key.toUpperCase()] = value;
      }
    }
    const outcome = await providerTestVisionDraft(
      {
        providerId,
        template: extracted.template,
        variables: normalizedVariables,
        apiKey: chosenKey || null,
      },
      invokeImpl
    );
    return {
      status: outcome.status,
      ok: outcome.ok,
      message: outcome.message,
    };
  } catch (error) {
    return {
      status: "error",
      ok: false,
      message: `Vision check could not run: ${
        error instanceof Error ? error.message : String(error)
      }`,
    };
  }
};
