// AI03 slice 2 guard: structured-template secret scrubbing.
//
// Pasting a curl with literal credentials (auth headers, URL userinfo, query
// params, unknown credential headers, JSON body fields) must never store those
// literals in providers.template_json / provider_get; they become
// `{{API_KEY}}` and are returned to the caller for keychain storage.
//
// Run with: node --experimental-strip-types scripts/ai-template-scrub-check.ts

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { templateFromCurl } from "../src/lib/rust/provider-template.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const failures: string[] = [];
const expect = (ok: boolean, message: string) => {
  if (!ok) failures.push(message);
};

const secrets = {
  userinfo: "userinfo-secret-1",
  query: "query-secret-2",
  header: "header-secret-3",
  body: "body-secret-4",
};

const curl = `curl "https://user:${secrets.userinfo}@api.example.com/v1/chat/completions?key=${secrets.query}&x=1" \\
  -H "Content-Type: application/json" \\
  -H "X-Credential: ${secrets.header}" \\
  -H "Authorization: Bearer auth-secret-5" \\
  -d '{"api_key":"${secrets.body}","model":"{{MODEL}}","messages":[{"role":"user","content":"{{TEXT}}"}]}'`;

const extracted = templateFromCurl(curl, {
  responseContentPath: "choices[0].message.content",
  streaming: true,
  scrubSecrets: true,
});
const wire = JSON.stringify(extracted.template);
for (const [name, secret] of Object.entries({
  ...secrets,
  authorization: "auth-secret-5",
})) {
  expect(
    !wire.includes(secret),
    `${name} secret leaked into structured template: ${wire}`
  );
}
expect(
  extracted.template.url.includes("key={{API_KEY}}") &&
    !extracted.template.url.includes("%7B"),
  `query placeholder must stay literal: ${extracted.template.url}`
);
expect(
  !extracted.template.url.includes("@"),
  `URL userinfo was not removed: ${extracted.template.url}`
);
expect(
  extracted.template.headers?.["X-Credential"] === "{{API_KEY}}",
  `input header secret was not scrubbed: ${JSON.stringify(extracted.template.headers)}`
);
expect(
  extracted.template.headers?.Authorization === "Bearer {{API_KEY}}",
  "Authorization scheme was not preserved"
);
const body = extracted.template.body as Record<string, unknown> | null;
expect(
  body && body.api_key === "{{API_KEY}}",
  `body secret field was not scrubbed: ${JSON.stringify(body)}`
);
expect(
  typeof extracted.apiKey === "string" && extracted.apiKey.length > 0,
  "scrubbed secret must be returned as the transient apiKey"
);

const structural = readFileSync(
  join(ROOT, "src-tauri/app-core/src/providers/legacy.rs"),
  "utf8"
);
expect(
  structural.includes("scrub_url_secrets") &&
    structural.includes("scrub_template_secrets") &&
    structural.includes("is_secret_header"),
  "Rust legacy importer lost URL/header/body secret scrubbing"
);

if (failures.length > 0) {
  console.error(`FAIL - AI template scrub checks failed (${failures.length}):`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(
  "PASS - URL userinfo/query, credential headers and body secrets are scrubbed from structured templates."
);
