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
//   A. the AI/vision/STT provider request paths delegate to the Rust gateway /
//      STT service (no plugin-http/tauriFetch or legacy curl runtime in the
//      WebView, and no runtime TS imports @tauri-apps/plugin-http);
//   B. the Rust URL policy and STT modules keep loopback BYOM ports reachable
//      while rejecting public plaintext/userinfo/non-loopback ws (CAPABILITY
//      grants are owned by SEC01/m/45, so this guard does not require or
//      forbid any plugin-http capability here).
import { readFileSync, readdirSync, statSync } from "node:fs";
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
    /sttCancelBatch\(/.test(stt) &&
    /@\/lib\/rust\/stt/.test(stt) &&
    /resolveSttSelection\(/.test(stt) &&
    !/@tauri-apps\/plugin-http/.test(stt) &&
    !/tauriFetch/.test(stt) &&
    !/curl2Json|curl-to-json|buildSttRequest|buildCurlProfile/.test(stt),
  "stt.function.ts: STT requests must delegate to the Rust STT service (stt_transcribe_batch), not plugin-http/legacy curl runtime"
);
const sttRequest = read("src/lib/stt-request.ts");
assert(
  /resolveSttSelection/.test(sttRequest) &&
    !/buildSttRequest|curlFromLines|@tauri-apps\/plugin-http|tauriFetch/.test(
      sttRequest
    ),
  "stt-request.ts: config-time selection helpers only (no runtime curl/request builder)"
);
const sttProfile = read("src/lib/stt-profile.ts");
assert(
  /buildSttProviderSaveInput/.test(sttProfile) &&
    !/curl2Json|curl-to-json|buildCurlBatchProfile/.test(sttProfile),
  "stt-profile.ts: structured save mapping only (no legacy curl parser)"
);
const walk = (relDir: string): string[] => {
  const out: string[] = [];
  const visit = (rel: string): void => {
    let entries: string[] = [];
    try {
      entries = readdirSync(resolvePath(ROOT, rel));
    } catch {
      return;
    }
    for (const entry of entries) {
      const child = `${rel}/${entry}`;
      let isDir = false;
      try {
        isDir = statSync(resolvePath(ROOT, child)).isDirectory();
      } catch {
        continue;
      }
      if (isDir) visit(child);
      else if (/\.(ts|tsx)$/.test(child)) out.push(child);
    }
  };
  visit(relDir);
  return out;
};
const pluginHttpImporters = walk("src").filter((file) =>
  /from\s+["']@tauri-apps\/plugin-http["']/.test(read(file))
);
assert(
  pluginHttpImporters.length === 0,
  `no runtime TS file may import @tauri-apps/plugin-http (found: ${pluginHttpImporters.join(", ")})`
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
const sttBatch = read("src-tauri/app-core/src/stt/batch.rs");
const sttStream = read("src-tauri/app-core/src/stt/stream.rs");
const sttMod = read("src-tauri/app-core/src/stt/mod.rs");
const sttCommands = read("src-tauri/src/stt_commands.rs");
assert(
  /pub fn from_profile\(/.test(sttBatch) &&
    /validate_url\(&url, UrlPolicy::strict\(\)\)/.test(sttBatch) &&
    /pub fn builtin_batch_config\(/.test(sttBatch) &&
    /pub async fn execute_batch\(/.test(sttBatch) &&
    /json_profile_renders_template_and_path_and_rejects_bad_urls\(/.test(
      sttBatch
    ) &&
    /http:\/\/127\.0\.0\.1:9000\/stt/.test(sttBatch) &&
    /http:\/\/api\.example\.com\/stt/.test(sttBatch) &&
    /pub fn validate_stream_url\(/.test(sttStream) &&
    /custom_draft_round_trips_wire_config_and_enforces_url_policy\(/.test(
      sttStream
    ) &&
    /ws:\/\/localhost:9000\/ws/.test(sttStream) &&
    /ws:\/\/api\.example\.com\/ws/.test(sttStream) &&
    /wss:\/\/user:pw@api\.example\.com\/ws/.test(sttStream),
  "Rust STT batch/stream: outbound requests must enforce strict URL policy (loopback HTTP/ws allowed, public plaintext/userinfo rejected)"
);
assert(
  /pub fn validate_loopback_endpoint_override\(/.test(sttMod) &&
    /fn endpoint_override_allows_only_loopback_http_or_https\(/.test(sttMod) &&
    /fn stored_key_override_is_rejected_and_transient_key_loopback_allowed\(/.test(
      sttMod
    ) &&
    /stt_transcribe_batch/.test(sttCommands) &&
    /resolve_saved_batch_config\(/.test(sttCommands) &&
    /validate_stream_url\(/.test(sttCommands),
  "Rust STT loopback endpoint override/key binding and command resolution invariants missing"
);

if (failures.length > 0) {
  console.error(`FAIL - BYOM scope invariants broken (${failures.length}):`);
  for (const message of failures) console.error(`  - ${message}`);
  process.exit(1);
}

console.log(
  "PASS - BYOM connectivity: AI/vision/STT requests route through Rust only\n" +
    "       and Rust url_policy/STT tests keep loopback BYOM ports reachable\n" +
    "       while rejecting public plaintext/userinfo/non-loopback ws."
);
