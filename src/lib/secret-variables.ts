/**
 * Provider variable secret classification shared by the settings migration and
 * the runtime provider-variable store (F07 R4).
 *
 * Provider variable maps hold template inputs such as `model` or `language`
 * next to credentials such as `api_key`. Raw credentials must never be written
 * to Rust `app_settings` or the legacy localStorage maps; they stay in memory
 * until AI03/STT02's keychain import takes over.
 *
 * Pure and import-free so the check scripts can drive it under Node.
 */
const normalize = (name: string): string =>
  name.trim().toUpperCase().replace(/[-\s]+/g, "_");

export const isSecretVariableKey = (name: string): boolean => {
  const key = normalize(name);
  if (!key) return false;
  return (
    key === "API_KEY" ||
    key === "APIKEY" ||
    key === "KEY" ||
    key === "AUTHORIZATION" ||
    key.endsWith("_KEY") ||
    key.includes("TOKEN") ||
    key.includes("SECRET") ||
    key.includes("PASSWORD")
  );
};

/** Keep only non-secret string entries from a provider variable map. */
export const filterSecretVariables = (
  variables: Record<string, unknown>
): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(variables)) {
    if (typeof value !== "string") continue;
    if (isSecretVariableKey(name)) continue;
    out[name] = value;
  }
  return out;
};

/** True when a variable map contains at least one secret-named entry. */
export const hasSecretVariable = (
  variables: Record<string, unknown>
): boolean => Object.keys(variables).some((name) => isSecretVariableKey(name));
