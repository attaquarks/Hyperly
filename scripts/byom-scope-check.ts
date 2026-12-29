// Bring-your-own-model connectivity: local providers must be reachable.
//
// AI04 cutover note: AI provider networking moved to the Rust gateway and the
// WebView no longer uses @tauri-apps/plugin-http. BYOM connectivity is now
// enforced by hyperly_core::net::url_policy (https anywhere; plaintext http/ws
// only for loopback hosts such as localhost:PORT, 127.0.0.1 and [::1]; private
// LAN plaintext requires explicit opt-in; public plaintext and userinfo are
// rejected) and covered by Rust url_policy/gateway tests.
//
// THIS SCRIPT asserts, on the real tree:
//   A. the AI/vision provider request paths delegate to the Rust gateway (no
//      plugin-http/tauriFetch or legacy curl runtime in the WebView);
//   B. the Rust URL policy still allows loopback BYOM ports and private HTTP
//      only with opt-in (CAPABILITY grants are owned by SEC01/m/45, so this
//      guard does not require or forbid any plugin-http capability here).
import { readFileSync } from "node:fs";
import { join, dirname, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolvePath(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string): string => {
  try {
    return readFileSync(join(ROOT, rel), "utf8");
  } catch {
    return "";
  }
};

const failures: string[] = [];
const assert = (condition: boolean, message: string): void => {
  if (!condition) failures.push(message);
};

// The request paths must go through the Tauri/Rust client, whose scope allows
// local ports — a web fetch would hit CORS on servers that do not send the
// CORS headers, which is most local model servers.
// STT02 cutover: batch STT now executes in the Rust backend (reqwest) through
// stt_transcribe_batch, so STT must NOT use plugin-http directly anymore.
const stt = read("src/lib/functions/stt.function.ts");
assert(
  /sttTranscribeBatch\(/.test(stt) &&
    /@\/lib\/rust\/stt/.test(stt) &&
    !/@tauri-apps\/plugin-http/.test(stt) &&
    !/tauriFetch/.test(stt),
  "stt.function.ts: STT requests must delegate to the Rust STT service (stt_transcribe_batch), not plugin-http"
);
const ai = read("src/lib/functions/ai-response.function.ts");
assert(
  /chatStart\(/.test(ai) &&
    /chatCancel\(/.test(ai) &&
    !/plugin-http|tauriFetch|curl2Json|curl-to-json/.test(ai),
  "ai-response.function.ts: AI requests must go through the Rust gateway adapter (no plugin-http/legacy curl runtime)"
);
const modelsFn = read("src/lib/functions/fetch-models.function.ts");
assert(
  /modelsList\(/.test(modelsFn) &&
    !/plugin-http|tauriFetch|curl2Json|curl-to-json/.test(modelsFn),
  "fetch-models.function.ts: model discovery must go through the Rust gateway (no plugin-http/legacy curl runtime)"
);
const visionProbe = read("src/lib/vision-probe.ts");
assert(
  /providerTestVisionDraft/.test(visionProbe) &&
    /providerTestVisionSaved/.test(visionProbe) &&
    !/plugin-http|tauriFetch|curl2Json|curl-to-json/.test(visionProbe),
  "vision-probe.ts: vision probes must go through the Rust commands (no plugin-http/legacy curl runtime)"
);

// Rust owns outbound requests and its URL policy keeps loopback BYOM servers
// (localhost:PORT / 127.0.0.1 / [::1], http or https) reachable while public
// plaintext HTTP is rejected and private/LAN HTTP requires explicit opt-in.
const urlPolicy = read("src-tauri/app-core/src/net/url_policy.rs");
assert(
  /pub fn validate_url/.test(urlPolicy) &&
    /HostClass::Loopback => Ok\(\(\)\)/.test(urlPolicy) &&
    /HostClass::Private =>/.test(urlPolicy) &&
    /allow_private_insecure/.test(urlPolicy) &&
    /http_loopback_is_allowed/.test(urlPolicy) &&
    /http_private_requires_opt_in/.test(urlPolicy) &&
    /http:\/\/localhost:1234\/v1/.test(urlPolicy) &&
    /http:\/\/127\.0\.0\.1:9000\/stt/.test(urlPolicy) &&
    /http:\/\/192\.168\.1\.20:11434\/v1/.test(urlPolicy),
  "url_policy.rs: Rust URL policy/tests must allow loopback BYOM ports and private HTTP only with opt-in"
);
const gateway = read("src-tauri/app-core/src/ai/gateway.rs");
const models = read("src-tauri/app-core/src/ai/models.rs");
assert(
  /UrlPolicy::strict\(\)/.test(gateway) && /UrlPolicy::strict\(\)/.test(models),
  "Rust AI gateway/models: outbound requests must enforce the Rust URL policy"
);

if (failures.length > 0) {
  console.error(`FAIL - BYOM scope invariants broken (${failures.length}):`);
  for (const message of failures) console.error(`  - ${message}`);
  process.exit(1);
}

console.log(
  "PASS - BYOM connectivity: AI/vision requests route through the Rust gateway\n" +
    "       and Rust url_policy/gateway tests keep loopback BYOM ports reachable\n" +
    "       with private/LAN HTTP opt-in (SEC01 owns capability grants)."
);
