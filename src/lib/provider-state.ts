import type { TYPE_PROVIDER } from "@/types";

/**
 * Pure provider-selection resolution.
 *
 * The dashboard persists the selected provider id + its variables in
 * localStorage. A provider can disappear between runs (deleted custom
 * provider, or a removed built-in). Loading must resolve against the providers
 * that ACTUALLY loaded — never a stale list — and must report whether the
 * stored selection changed so the caller can clean the persisted copy.
 *
 * Kept import-free (types only) so `scripts/provider-state-check.ts` can drive
 * the real functions under Node's type stripping.
 */
export interface ProviderSelection {
  provider: string;
  variables: Record<string, string>;
}

const EMPTY: ProviderSelection = { provider: "", variables: {} };

/**
 * Read a saved selected-provider setting as an id string. Rust F06 validates
 * the key as a string; legacy localStorage values (and legacy JSON-object
 * strings imported verbatim by F06) look like `{"provider":"id","variables":{}}`.
 */
export const parseSelectedProviderId = (raw: unknown): string => {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return "";
    if (trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed) as { provider?: unknown };
        return typeof parsed?.provider === "string" ? parsed.provider : "";
      } catch {
        return "";
      }
    }
    return trimmed;
  }
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const provider = (raw as { provider?: unknown }).provider;
    return typeof provider === "string" ? provider : "";
  }
  return "";
};

/**
 * Resolve a saved AI selection.
 * - known provider id -> keep id + variables
 * - unknown/deleted id -> clear (`changed: true`) so no dead id is preserved
 */
export const resolveSavedAiSelection = (
  saved: ProviderSelection | null | undefined,
  known: TYPE_PROVIDER[]
): { selection: ProviderSelection; changed: boolean } => {
  if (!saved || !saved.provider) {
    return { selection: { ...EMPTY, variables: {} }, changed: false };
  }
  if (known.some((provider) => provider.id === saved.provider)) {
    return {
      selection: {
        provider: saved.provider,
        variables: saved.variables ?? {},
      },
      changed: false,
    };
  }
  return { selection: { ...EMPTY, variables: {} }, changed: true };
};

/**
 * Resolve a saved STT selection.
 * - known provider id -> keep id + variables
 * - unknown/deleted id -> fall back to the first built-in STT provider (D9:
 *   the transcription queue throws / dead-letters when the provider id names
 *   nothing). Variables belong to the dead id, so they are dropped.
 */
export const resolveSavedSttSelection = (
  saved: ProviderSelection | null | undefined,
  known: TYPE_PROVIDER[],
  fallbackId: string
): { selection: ProviderSelection; changed: boolean } => {
  if (!saved || !saved.provider) {
    return {
      selection: { provider: fallbackId || "", variables: {} },
      changed: false,
    };
  }
  if (known.some((provider) => provider.id === saved.provider)) {
    return {
      selection: {
        provider: saved.provider,
        variables: saved.variables ?? {},
      },
      changed: false,
    };
  }
  const fallback = fallbackId || known[0]?.id || "";
  return {
    selection: { provider: fallback, variables: {} },
    changed: true,
  };
};

/** The STT provider selected after the current one is deleted. */
export const sttFallbackProviderId = (builtIns: TYPE_PROVIDER[]): string =>
  builtIns[0]?.id ?? "";
