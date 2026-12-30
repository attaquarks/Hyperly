import type { TYPE_PROVIDER } from "@/types";

/** Per-provider/model vision results saved from the dashboard. */
export type VisionOverrides = Record<string, boolean>;

export const visionOverrideKey = (
  providerId: string,
  model: string
): string => `${providerId}::${(model ?? "").trim()}`;

/** The configured model id for a provider: BYOK records bake it in, built-ins
 * carry it as the selected `model` variable. */
export const providerModelValue = (
  provider: TYPE_PROVIDER | undefined,
  variables: Record<string, string> | undefined
): string => {
  const baked = provider?.byok?.model?.trim();
  if (baked) return baked;
  const raw = variables?.model ?? variables?.MODEL ?? "";
  return (raw ?? "").trim();
};

/**
 * Resolve whether the selected provider/model accepts image input:
 *   1. a saved per-model override from the dashboard vision check (an actual
 *      probe result for this provider+model beats a stale capability flag),
 *   2. an explicit provider-level capability (custom/provider records),
 *   3. the request template's `{{IMAGE}}` slot.
 */
export const resolveProviderVisionSupport = (
  provider: TYPE_PROVIDER | undefined,
  variables: Record<string, string> | undefined,
  overrides: VisionOverrides = {}
): boolean => {
  if (!provider) return true;
  if (provider.id) {
    const key = visionOverrideKey(
      provider.id,
      providerModelValue(provider, variables)
    );
    if (typeof overrides[key] === "boolean") return overrides[key];
  }
  if (typeof provider.supportsImages === "boolean") {
    return provider.supportsImages;
  }
  return provider.curl?.includes("{{IMAGE}}") ?? false;
};
