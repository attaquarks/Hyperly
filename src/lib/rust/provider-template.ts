/**
 * Config-time conversion between legacy `curl` strings and the structured
 * Rust `ProviderTemplate` used by the provider store / AI gateway.
 *
 * When a provider is saved we convert its curl to a structured template.
 * Literal credentials in headers, URL userinfo, sensitive query parameters and
 * JSON body fields are never persisted in the template: they are replaced with
 * `{{API_KEY}}` and returned to the caller so `provider_save` stores the raw
 * value in the OS keychain instead.
 */
import curl2Json from "@bany/curl-to-json";
import type { ProviderTemplate, JsonValue } from "./ai";

const SECRET_HEADER_NAMES = new Set([
  "authorization",
  "x-api-key",
  "api-key",
  "x-goog-api-key",
  "proxy-authorization",
]);

const SECRET_FIELD_NAMES = new Set([
  "api_key",
  "apikey",
  "api-key",
  "key",
  "token",
  "access_token",
  "refresh_token",
  "id_token",
  "authorization",
  "secret",
  "password",
  "credential",
  "auth",
]);

const looksLikeCredentialValue = (value: string): boolean =>
  /^(sk-|gsk_|AIza|xai-|xox[baprs]-|gh[pousr]_|AKIA|Bearer\s)/i.test(
    value.trim()
  ) || /^(?:[A-Za-z0-9._~-]{24,})$/.test(value.trim());

export interface ExtractedTemplate {
  template: ProviderTemplate;
  apiKey?: string;
}

const isSecretField = (key: string): boolean => {
  const lower = key.toLowerCase();
  return (
    SECRET_FIELD_NAMES.has(lower) ||
    lower.endsWith("_key") ||
    lower.endsWith("_token") ||
    lower.endsWith("_secret") ||
    lower.endsWith("_password") ||
    lower.endsWith("-key") ||
    lower.endsWith("-token") ||
    lower.endsWith("-secret")
  );
};

const isSecretHeaderName = (name: string): boolean => {
  const lower = name.toLowerCase();
  return (
    SECRET_HEADER_NAMES.has(lower) ||
    lower.includes("auth") ||
    lower.includes("credential") ||
    lower.includes("apikey") ||
    lower.endsWith("-key") ||
    lower.endsWith("_key") ||
    lower.endsWith("-token") ||
    lower.endsWith("_token") ||
    lower.endsWith("-secret") ||
    lower.endsWith("_secret")
  );
};

const secretHeaderReplacement = (
  value: string
): { value: string; tokenValue?: string } => {
  if (value.includes("{{")) return { value };
  const match = value.match(/^(\s*(?:Bearer|Token|Basic)\s+)(.+)$/i);
  if (match) {
    return {
      value: `${match[1]}{{API_KEY}}`,
      tokenValue: match[2].trim(),
    };
  }
  return { value: "{{API_KEY}}", tokenValue: value.trim() };
};

const scrubUrlSecrets = (
  rawUrl: string,
  tokens: string[]
): string => {
  let result = rawUrl;
  // Remove userinfo (`user:pass@`) and retain the credential as the key.
  const schemeIndex = result.indexOf("://");
  if (schemeIndex !== -1) {
    const prefixEnd = schemeIndex + 3;
    const after = result.slice(prefixEnd);
    const authorityEndMatch = after.search(/[/?#]/);
    const authorityEnd =
      authorityEndMatch === -1 ? after.length : authorityEndMatch;
    const authority = after.slice(0, authorityEnd);
    const at = authority.lastIndexOf("@");
    if (at !== -1) {
      const userinfo = authority.slice(0, at);
      const host = authority.slice(at + 1);
      const colon = userinfo.indexOf(":");
      const candidate =
        colon === -1 ? userinfo : userinfo.slice(colon + 1) || userinfo;
      if (candidate && !candidate.includes("{{")) tokens.push(candidate);
      result = `${result.slice(0, schemeIndex)}://${host}${after.slice(authorityEnd)}`;
    }
  }
  // Scrub sensitive query parameters while keeping `{{API_KEY}}` literal.
  const hashIndex = result.indexOf("#");
  const fragment = hashIndex === -1 ? "" : result.slice(hashIndex);
  const beforeFragment = hashIndex === -1 ? result : result.slice(0, hashIndex);
  const queryIndex = beforeFragment.indexOf("?");
  if (queryIndex !== -1) {
    const base = beforeFragment.slice(0, queryIndex);
    const query = beforeFragment.slice(queryIndex + 1);
    let changed = false;
    const pairs = query.split("&").map((pair) => {
      const eq = pair.indexOf("=");
      if (eq === -1) return pair;
      const key = pair.slice(0, eq);
      const value = pair.slice(eq + 1);
      if (
        (isSecretField(key) || looksLikeCredentialValue(value)) &&
        value.trim() &&
        !value.includes("{{")
      ) {
        let decoded = value;
        try {
          decoded = decodeURIComponent(value);
        } catch {
          // Keep the raw value when it is not valid percent-encoding.
        }
        tokens.push(decoded);
        changed = true;
        return `${key}={{API_KEY}}`;
      }
      return pair;
    });
    if (changed) result = `${base}?${pairs.join("&")}${fragment}`;
  }
  return result;
};

const scrubRawBodySecrets = (
  raw: string,
  tokens: string[]
): string => {
  if (/^[^=&\s]+=[^&]*/.test(raw.trim())) {
    let changed = false;
    const scrubbed = raw.split("&").map((pair) => {
      const eq = pair.indexOf("=");
      if (eq === -1) return pair;
      const key = pair.slice(0, eq);
      const value = pair.slice(eq + 1);
      if (
        (isSecretField(key) || looksLikeCredentialValue(value)) &&
        value.trim() &&
        !value.includes("{{")
      ) {
        let decoded = value;
        try {
          decoded = decodeURIComponent(value);
        } catch {
          // Keep raw when not valid percent-encoding.
        }
        tokens.push(decoded);
        changed = true;
        return `${key}={{API_KEY}}`;
      }
      return pair;
    });
    if (changed) return scrubbed.join("&");
  }
  // Key/value or header-like string fallback (`api_key=...` / `token: ...`).
  return raw.replace(
    /(api[_-]?key|token|secret|password|authorization)(\s*[:=]\s*)([^\s,;&"'}]+)/gi,
    (_match, key: string, separator: string, value: string) => {
      if (value.includes("{{")) return `${key}${separator}${value}`;
      tokens.push(value);
      return `${key}${separator}{{API_KEY}}`;
    }
  );
};

const scrubBodySecrets = (node: JsonValue | null | undefined, tokens: string[]): JsonValue | null | undefined => {
  if (Array.isArray(node)) {
    for (let index = 0; index < node.length; index += 1) {
      node[index] = scrubBodySecrets(node[index], tokens) as JsonValue;
    }
    return node;
  }
  if (node && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) {
      if (
        isSecretField(key) &&
        typeof value === "string" &&
        value.trim() &&
        !value.includes("{{")
      ) {
        tokens.push(value);
        node[key] = "{{API_KEY}}";
      } else {
        node[key] = scrubBodySecrets(value, tokens) as JsonValue;
      }
    }
    return node;
  }
  return node;
};

export const templateFromCurl = (
  curl: string,
  options: {
    responseContentPath?: string | null;
    streaming?: boolean;
    scrubSecrets?: boolean;
  } = {}
): ExtractedTemplate => {
  const parsed = curl2Json(curl) as {
    method?: string;
    url?: string;
    params?: Record<string, string>;
    header?: Record<string, string>;
    data?: unknown;
  };
  let rawUrl = (parsed.url || "").trim();
  if (!rawUrl) throw new Error("Curl command has no URL");
  const headers: Record<string, string> = {};
  const tokens: string[] = [];
  // curl2json strips URL userinfo and moves query parameters into `params`.
  // Capture a userinfo credential from the raw curl and rebuild the query so
  // sensitive params can be replaced with `{{API_KEY}}` instead of dropped.
  if (options.scrubSecrets) {
    const userinfo = curl.match(/https?:\/\/([^/@\s"']+)@/i);
    if (userinfo) {
      const info = userinfo[1];
      const colon = info.indexOf(":");
      const credential = colon === -1 ? info : info.slice(colon + 1) || info;
      if (credential && !credential.includes("{{")) tokens.push(credential);
    }
  }
  if (parsed.params && Object.keys(parsed.params).length > 0) {
    const query = Object.entries(parsed.params)
      .map(
        ([key, value]) =>
          `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`
      )
      .join("&");
    rawUrl += (rawUrl.includes("?") ? "&" : "?") + query;
  }
  for (const [name, value] of Object.entries(parsed.header || {})) {
    if (typeof value !== "string") continue;
    if (options.scrubSecrets && isSecretHeaderName(name)) {
      const extracted = secretHeaderReplacement(value);
      headers[name] = extracted.value;
      if (extracted.tokenValue) tokens.push(extracted.tokenValue);
    } else {
      headers[name] = value;
    }
  }
  let url = rawUrl;
  if (options.scrubSecrets) url = scrubUrlSecrets(rawUrl, tokens);
  let body: ProviderTemplate["body"] = null;
  if (parsed.data !== undefined && parsed.data !== null) {
    if (typeof parsed.data === "string") {
      try {
        body = JSON.parse(parsed.data) as JsonValue;
      } catch {
        body = parsed.data;
      }
    } else {
      body = parsed.data as JsonValue;
    }
  }
  // Older `curlFromTemplate` output emitted `-d "{\"model\":...}"` (a
  // JSON-encoded string in double quotes). `@bany/curl-to-json` mis-parses
  // that into an object with a single key (the escaped JSON) whose value is
  // undefined/empty — recover the real body straight from the raw curl so a
  // re-save never persists `{}` and breaks the provider.
  const brokenBodyShape =
    body !== null &&
    typeof body === "object" &&
    !Array.isArray(body) &&
    Object.keys(body).length === 1 &&
    (Object.values(body as Record<string, unknown>)[0] === undefined ||
      Object.values(body as Record<string, unknown>)[0] === "");
  if (brokenBodyShape) {
    body = recoverEscapedDoubleQuotedBody(curl) ?? body;
  }
  if (options.scrubSecrets && body) {
    if (typeof body === "string") {
      body = scrubRawBodySecrets(body, tokens);
    } else if (typeof body === "object") {
      body = scrubBodySecrets(body, tokens);
    }
  }
  const apiKey = tokens.find((token) => token.trim().length > 0);
  return {
    template: {
      method: (parsed.method || "POST").toUpperCase(),
      url,
      headers,
      body,
      responseContentPath: options.responseContentPath ?? null,
      streaming: options.streaming === true,
    },
    ...(apiKey ? { apiKey } : {}),
  };
};

/**
 * Recover a JSON body written as a double-quoted shell string with escaped
 * quotes (`-d "{\"model\":\"x\"}"`), the shape older `curlFromTemplate`
 * produced. `@bany/curl-to-json` parses that into an empty object; parsing the
 * raw quoted literal ourselves restores the body.
 */
const recoverEscapedDoubleQuotedBody = (curl: string): JsonValue | null => {
  const match = curl.match(
    /(?:^|\s)(?:-d|--data|--data-raw|--data-binary|--data-ascii)\s+"((?:[^"\\]|\\.)*)"/s
  );
  if (!match) return null;
  try {
    const raw = match[1];
    const unescaped = JSON.parse(`"${raw}"`) as string;
    return JSON.parse(unescaped) as JsonValue;
  } catch {
    return null;
  }
};

export const curlFromTemplate = (template: ProviderTemplate): string => {
  const method = (template.method || "POST").toUpperCase();
  const lines = [`curl -X ${method} ${JSON.stringify(template.url)}`];
  for (const [name, value] of Object.entries(template.headers || {})) {
    lines.push(`  -H ${JSON.stringify(`${name}: ${value}`)}`);
  }
  if (template.body !== undefined && template.body !== null) {
    // Emit the body as a single-quoted JSON string (the same shape the
    // built-in and custom providers use). JSON.stringify(body) cast to double
    // quotes is NOT parseable by @bany/curl-to-json, which silently turns the
    // roundtrip into an empty `{}` body and breaks the provider on save.
    // A literal `'` inside the JSON is escaped as \u0027, which is valid JSON
    // and keeps the shell single-quoted literal closed.
    const json = JSON.stringify(template.body).replace(/'/g, "\\u0027");
    lines.push(`  -d '${json}'`);
  }
  return lines.join(" \\\n");
};

export const templateHasImageSlot = (
  template: ProviderTemplate | null
): boolean =>
  template !== null && JSON.stringify(template.body ?? null).includes("{{IMAGE}}");

export const templateUsesApiKey = (
  template: ProviderTemplate | null
): boolean =>
  template !== null &&
  JSON.stringify({
    url: template.url,
    headers: template.headers,
    body: template.body,
  }).includes("{{API_KEY}}");
