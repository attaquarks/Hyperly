import {
  getSetting,
  setSetting,
  SETTINGS_KEYS,
  SettingsKey,
} from "@/lib/rust/settings";
import {
  filterSecretVariables,
  isSecretVariableKey,
} from "@/lib/secret-variables.ts";

type ProviderKind = "ai" | "stt";
type VariableMap = Record<string, Record<string, string>>;

const settingsKey = (kind: ProviderKind): SettingsKey =>
  kind === "ai"
    ? SETTINGS_KEYS.AI_PROVIDER_VARIABLES
    : SETTINGS_KEYS.STT_PROVIDER_VARIABLES;

/**
 * Session-only secret values. F07 R4: secrets must never be persisted to Rust
 * `app_settings` or localStorage; keeping them here keeps the active provider
 * usable for the current window until AI03/STT02 keychain storage lands.
 * shortcut: secrets are re-entered after reload, remove once AI03/STT02 own credentials.
 */
const sessionSecrets = new Map<string, Record<string, string>>();
const cacheKey = (kind: ProviderKind, providerId: string): string =>
  `${kind}:${providerId}`;

/** Read the Rust map, keeping only non-secret string maps. */
const readMap = (kind: ProviderKind): VariableMap => {
  const raw = getSetting<unknown>(settingsKey(kind), {});
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const map: VariableMap = {};
  for (const [id, vars] of Object.entries(raw as Record<string, unknown>)) {
    if (!vars || typeof vars !== "object" || Array.isArray(vars)) continue;
    map[id] = filterSecretVariables(vars as Record<string, unknown>);
  }
  return map;
};

export const getProviderVariables = (
  kind: ProviderKind,
  providerId: string
): Record<string, string> => {
  if (!providerId) return {};
  return {
    ...(readMap(kind)[providerId] ?? {}),
    ...(sessionSecrets.get(cacheKey(kind, providerId)) ?? {}),
  };
};

export const setProviderVariables = (
  kind: ProviderKind,
  providerId: string,
  variables: Record<string, string>
): void => {
  if (!providerId) return;
  const visible: Record<string, string> = {};
  const secrets: Record<string, string> = {};
  for (const [name, value] of Object.entries(variables)) {
    if (typeof value !== "string") continue;
    if (isSecretVariableKey(name)) secrets[name] = value;
    else visible[name] = value;
  }
  const key = cacheKey(kind, providerId);
  if (Object.keys(secrets).length > 0) sessionSecrets.set(key, secrets);
  else sessionSecrets.delete(key);
  const map = readMap(kind);
  map[providerId] = visible;
  void setSetting(settingsKey(kind), map);
};

/**
 * Drop a deleted provider's saved variables so its non-secret values never
 * linger as an orphan in the Rust settings store (and its session secret is
 * dropped too).
 */
export const removeProviderVariables = (
  kind: ProviderKind,
  providerId: string
): void => {
  if (!providerId) return;
  sessionSecrets.delete(cacheKey(kind, providerId));
  const map = readMap(kind);
  if (!(providerId in map)) return;
  delete map[providerId];
  void setSetting(settingsKey(kind), map);
};
