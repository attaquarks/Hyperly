import { STORAGE_KEYS } from "@/config";
import { safeLocalStorage } from "./helper";

type ProviderKind = "ai" | "stt";
type VariableMap = Record<string, Record<string, string>>;

const storageKey = (kind: ProviderKind): string =>
  kind === "ai"
    ? STORAGE_KEYS.AI_PROVIDER_VARIABLES
    : STORAGE_KEYS.STT_PROVIDER_VARIABLES;

const readMap = (kind: ProviderKind): VariableMap => {
  const raw = safeLocalStorage.getItem(storageKey(kind));
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const map: VariableMap = {};
    for (const [id, vars] of Object.entries(parsed)) {
      if (vars && typeof vars === "object" && !Array.isArray(vars)) {
        map[id] = Object.fromEntries(
          Object.entries(vars as Record<string, unknown>).filter(
            ([, value]) => typeof value === "string"
          )
        ) as Record<string, string>;
      }
    }
    return map;
  } catch {
    return {};
  }
};

export const getProviderVariables = (
  kind: ProviderKind,
  providerId: string
): Record<string, string> => {
  if (!providerId) return {};
  return readMap(kind)[providerId] ?? {};
};

export const setProviderVariables = (
  kind: ProviderKind,
  providerId: string,
  variables: Record<string, string>
): void => {
  if (!providerId) return;
  const map = readMap(kind);
  map[providerId] = { ...variables };
  safeLocalStorage.setItem(storageKey(kind), JSON.stringify(map));
};

/**
 * Drop a deleted provider's saved variables so its (often secret) values never
 * linger as an orphan in localStorage.
 */
export const removeProviderVariables = (
  kind: ProviderKind,
  providerId: string
): void => {
  if (!providerId) return;
  const map = readMap(kind);
  if (!(providerId in map)) return;
  delete map[providerId];
  safeLocalStorage.setItem(storageKey(kind), JSON.stringify(map));
};
