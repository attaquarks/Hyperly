/**
 * Known Rust provider ids used to avoid wiping a freshly imported provider's
 * selection when localStorage has not (yet) been repopulated.
 *
 * `settings-changed { key: "*" }` is emitted by `provider_import_legacy` after
 * Rust has written the provider row + `curl_selected_ai_provider`, so the
 * overlay's `loadData` runs BEFORE the dashboard JS gets a chance to mirror
 * that provider into localStorage. Resolving the selection against only
 * localStorage lists would wrongly treat the imported id as unknown and clear
 * both the selection and its variable map. This cache is refreshed from
 * `provider_list` on boot and before every settings-changed `loadData`.
 *
 * Pure (no Tauri import) so `scripts/settings-store-check.ts` can unit-test the
 * resolution bridge under Node's type stripping.
 */
import type { TYPE_PROVIDER } from "@/types";

export type KnownProviderIds = Record<"ai" | "stt", Set<string>>;

let knownProviderIds: KnownProviderIds = {
  ai: new Set<string>(),
  stt: new Set<string>(),
};

export const getKnownProviderIds = (): KnownProviderIds => knownProviderIds;

export const setKnownProviderIds = (ids: KnownProviderIds): void => {
  knownProviderIds = ids;
};

export interface ProviderSummaryLike {
  id: string;
  kind?: string;
}

export const emptyKnownProviderIds = (): KnownProviderIds => ({
  ai: new Set<string>(),
  stt: new Set<string>(),
});

export const knownProviderIdsFromList = (
  providers: ProviderSummaryLike[]
): KnownProviderIds => {
  const ids = emptyKnownProviderIds();
  for (const provider of providers) {
    const kind = provider.kind === "stt" ? "stt" : "ai";
    ids[kind].add(provider.id);
  }
  return ids;
};

/**
 * Build a synthetic provider list for ids known only in the Rust provider
 * store, so resolution keeps the id + variables without inventing a template.
 */
export const rustKnownProviders = (
  known: TYPE_PROVIDER[],
  rustIds: Set<string>
): TYPE_PROVIDER[] => {
  const existing = new Set(known.map((provider) => provider.id));
  return [
    ...known,
    ...[...rustIds]
      .filter((id) => !existing.has(id))
      .map((id) => ({ id, isCustom: true } as TYPE_PROVIDER)),
  ];
};
