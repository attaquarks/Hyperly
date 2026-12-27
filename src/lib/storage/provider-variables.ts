import {
  getSetting,
  setSetting,
  SETTINGS_KEYS,
  SettingsKey,
} from "@/lib/rust/settings";

type ProviderKind = "ai" | "stt";
type VariableMap = Record<string, Record<string, string>>;

const settingsKey = (kind: ProviderKind): SettingsKey =>
  kind === "ai"
    ? SETTINGS_KEYS.AI_PROVIDER_VARIABLES
    : SETTINGS_KEYS.STT_PROVIDER_VARIABLES;

/** Read the Rust map, keeping only provider ids mapped to string maps. */
const readMap = (kind: ProviderKind): VariableMap => {
  const raw = getSetting<unknown>(settingsKey(kind), {});
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const map: VariableMap = {};
  for (const [id, vars] of Object.entries(raw as Record<string, unknown>)) {
    if (!vars || typeof vars !== "object" || Array.isArray(vars)) continue;
    map[id] = Object.fromEntries(
      Object.entries(vars as Record<string, unknown>).filter(
        ([, value]) => typeof value === "string"
      )
    ) as Record<string, string>;
  }
  return map;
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
  void setSetting(settingsKey(kind), map);
};

/**
 * Drop a deleted provider's saved variables so its (often secret) values never
 * linger as an orphan in the Rust settings store.
 */
export const removeProviderVariables = (
  kind: ProviderKind,
  providerId: string
): void => {
  if (!providerId) return;
  const map = readMap(kind);
  if (!(providerId in map)) return;
  delete map[providerId];
  void setSetting(settingsKey(kind), map);
};
