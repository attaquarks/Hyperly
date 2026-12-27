import { invoke } from "@tauri-apps/api/core";

/** Schemes the app is willing to hand to the OS opener. */
export const ALLOWED_EXTERNAL_PROTOCOLS = [
  "http:",
  "https:",
  "mailto:",
  "tel:",
] as const;

const ALLOWED_TEXT = "http, https, mailto and tel";

/**
 * Validate an external URL before opening it. Rejects anything that is not an
 * absolute http/https/mailto/tel URL with a clear error, so model-generated
 * Markdown links cannot reach `javascript:`, `file:`, `data:` or similar.
 * The Rust `open_external_url` command re-validates the same policy and adds
 * the sender-window allowlist.
 */
export function validateExternalUrl(raw: string): URL {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) {
    throw new Error(
      `Refusing to open an empty link. Only ${ALLOWED_TEXT} links are allowed.`
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(
      `Refusing to open invalid URL "${value}". Only ${ALLOWED_TEXT} links are allowed.`
    );
  }
  if (!(ALLOWED_EXTERNAL_PROTOCOLS as readonly string[]).includes(parsed.protocol)) {
    throw new Error(
      `Refusing to open unsupported scheme "${parsed.protocol.replace(
        /:$/,
        ""
      )}". Only ${ALLOWED_TEXT} links are allowed.`
    );
  }
  return parsed;
}

/** Validate the scheme allowlist, then open the URL through the Rust command. */
export async function openExternalUrl(raw: string): Promise<void> {
  const parsed = validateExternalUrl(raw);
  await invoke<void>("open_external_url", { url: parsed.href });
}
