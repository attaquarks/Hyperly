/**
 * Config-time conversion between legacy `curl` strings and the structured
 * Rust `ProviderTemplate` used by the provider store / AI gateway.
 *
 * Existing UI/provider records still carry a curl string for variable
 * extraction and auto-fill; when a provider is saved we convert it to a
 * structured template. Secrets embedded in auth headers are never persisted in
 * the template: they are replaced with `{{API_KEY}}` and returned to the caller
 * so `provider_save` can store them in the OS keychain instead.
 */
import curl2Json from "@bany/curl-to-json";
import type { ProviderTemplate } from "./ai";

const SECRET_HEADER_NAMES = new Set([
  "authorization",
  "x-api-key",
  "api-key",
  "x-goog-api-key",
  "proxy-authorization",
]);

export interface ExtractedTemplate {
  template: ProviderTemplate;
  apiKey?: string;
}

const secretHeaderReplacement = (
  value: string
): { value: string; tokenValue?: string } => {
  if (value.includes("{{")) return { value };
  const match = value.match(/^(\s*(?:Bearer|Token)\s+)(.+)$/i);
  if (match) return { value: `${match[1]}{{API_KEY}}`, tokenValue: match[2].trim() };
  return { value: "{{API_KEY}}", tokenValue: value.trim() };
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
    header?: Record<string, string>;
    data?: unknown;
  };
  const url = (parsed.url || "").trim();
  if (!url) throw new Error("Curl command has no URL");
  const headers: Record<string, string> = {};
  const tokenBucket: string[] = [];
  for (const [name, value] of Object.entries(parsed.header || {})) {
    if (typeof value !== "string") continue;
    if (options.scrubSecrets && SECRET_HEADER_NAMES.has(name.toLowerCase())) {
      const extracted = secretHeaderReplacement(value);
      headers[name] = extracted.value;
      if (extracted.tokenValue) tokenBucket.push(extracted.tokenValue);
    } else {
      headers[name] = value;
    }
  }
  let body: ProviderTemplate["body"] = null;
  if (parsed.data !== undefined && parsed.data !== null) {
    if (typeof parsed.data === "string") {
      try {
        body = JSON.parse(parsed.data);
      } catch {
        body = parsed.data;
      }
    } else {
      body = parsed.data as ProviderTemplate["body"];
    }
  }
  return {
    template: {
      method: (parsed.method || "POST").toUpperCase(),
      url,
      headers,
      body,
      responseContentPath: options.responseContentPath ?? null,
      streaming: options.streaming === true,
    },
    ...(tokenBucket[0] ? { apiKey: tokenBucket[0] } : {}),
  };
};

export const curlFromTemplate = (template: ProviderTemplate): string => {
  const method = (template.method || "POST").toUpperCase();
  const lines = [`curl -X ${method} ${JSON.stringify(template.url)}`];
  for (const [name, value] of Object.entries(template.headers || {})) {
    lines.push(`  -H ${JSON.stringify(`${name}: ${value}`)}`);
  }
  if (template.body !== undefined && template.body !== null) {
    lines.push(`  -d ${JSON.stringify(JSON.stringify(template.body))}`);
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
