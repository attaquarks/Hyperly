// Provider vision capability guard.
//
// WHY THIS EXISTS
// ---------------
// The custom (BYOK) provider form generated a text-only request template
// (`"content": "{{TEXT}}"`) and the app inferred image support solely from a
// literal `{{IMAGE}}` in the curl. A vision-capable model behind a BYOK
// provider therefore looked unsupported: the Capture/Attach controls were
// disabled and any attached image failed with "Provider ... does not support
// image input". This guard pins the fix:
//   A. a BYOK AI provider with vision enabled generates the image content part
//      and an explicit capability flag; vision disabled stays text-only;
//   B. capability resolution honours explicit provider flags, per-model
//      overrides saved by the dashboard check, and the legacy template slot;
//   C. the dashboard exposes the vision toggle/check and the custom-provider
//      edit action.

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildByokProvider } from "../src/lib/byok.ts";
import {
  resolveProviderVisionSupport,
  visionOverrideKey,
} from "../src/lib/provider-vision.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string): string => {
  try {
    return readFileSync(join(ROOT, rel), "utf8");
  } catch {
    return "";
  }
};
const failures: string[] = [];
const expect = (ok: boolean, message: string): void => {
  if (!ok) failures.push(message);
};

const baseForm = {
  name: "probe",
  baseUrl: "http://127.0.0.1:31415/v1/",
  apiKey: "test-key",
  model: "test-model",
  streaming: true,
};

const visionProvider = buildByokProvider(
  { ...baseForm, supportsImages: true },
  "ai"
);
expect(
  visionProvider.supportsImages === true,
  "vision-enabled BYOK provider must carry supportsImages: true"
);
expect(
  visionProvider.curl.includes("{{IMAGE}}") &&
    visionProvider.curl.includes("image_url") &&
    visionProvider.curl.includes('"type": "text"'),
  "vision-enabled BYOK curl must include the text + image_url content parts"
);

const textOnly = buildByokProvider(
  { ...baseForm, supportsImages: false },
  "ai"
);
expect(
  textOnly.supportsImages === false,
  "text-only BYOK provider must carry supportsImages: false"
);
expect(
  !textOnly.curl.includes("{{IMAGE}}") && !textOnly.curl.includes("image_url"),
  "text-only BYOK curl must not include an image slot"
);

const legacyImage = { id: "builtin", curl: 'content: "{{IMAGE}}"' };
const legacyText = { id: "builtin-text", curl: 'content: "{{TEXT}}"' };
expect(
  resolveProviderVisionSupport(legacyImage, {}, {}) === true,
  "legacy template with {{IMAGE}} must report vision support"
);
expect(
  resolveProviderVisionSupport(legacyText, {}, {}) === false,
  "legacy template without {{IMAGE}} must not report vision support"
);
expect(
  resolveProviderVisionSupport(
    { ...legacyImage, supportsImages: false },
    {},
    {}
  ) === false,
  "explicit provider supportsImages=false must win over the template"
);

const overrideKey = visionOverrideKey("openai", "gpt-text");
expect(
  resolveProviderVisionSupport(
    { id: "openai", curl: 'content: "{{IMAGE}}"' },
    { model: "gpt-text" },
    { [overrideKey]: false }
  ) === false,
  "per-model vision override false must disable an image-capable template"
);
expect(
  resolveProviderVisionSupport(
    { id: "openai", curl: 'content: "{{IMAGE}}"' },
    { model: "gpt-vision" },
    { [overrideKey]: false }
  ) === true,
  "an override for one model must not leak to another model"
);
expect(
  resolveProviderVisionSupport(
    { id: "openai", curl: 'content: "{{IMAGE}}"' },
    { model: "gpt-text" },
    { [overrideKey]: true }
  ) === true,
  "per-model vision override true must enable vision"
);

const byokCard = read("src/pages/dev/components/byok/ByokProviderCard.tsx");
expect(
  byokCard.includes("Check vision") && byokCard.includes("Vision support"),
  "BYOK form must expose the vision toggle and Check vision action"
);
expect(
  byokCard.includes("providerSave") && byokCard.includes("editingId"),
  "BYOK form must support updating an existing provider (Rust provider store)"
);
const providerList = read("src/pages/dev/components/byok/CustomProviderList.tsx");
expect(
  providerList.includes("onEdit") && providerList.includes("PencilIcon"),
  "custom provider list must expose the edit action"
);
const providersView = read("src/pages/dev/components/ai-configs/Providers.tsx");
expect(
  providersView.includes("Check vision") &&
    providersView.includes("setProviderVisionSupport"),
  "selected-provider settings must expose the vision toggle and Check vision"
);
const probe = read("src/lib/vision-probe.ts");
expect(
  probe.includes("providerTestVisionDraft") &&
    probe.includes("providerTestVisionSaved") &&
    !/plugin-http|tauriFetch|curl2Json|curl-to-json/.test(probe),
  "vision probe must run through the Rust vision-test commands (no WebView network/legacy curl)"
);
const rustAiCommands = read("src-tauri/src/ai_commands.rs");
const rustLib = read("src-tauri/src/lib.rs");
expect(
  /async fn vision_probe/.test(rustAiCommands) &&
    rustAiCommands.includes("VISION_TEST_IMAGE_BASE64") &&
    rustLib.includes("ai_commands::provider_test_vision_draft") &&
    rustLib.includes("ai_commands::provider_test_vision_saved"),
  "vision probe must be implemented/registered in Rust"
);

if (failures.length > 0) {
  console.error(`FAIL - provider vision invariants broken (${failures.length}):`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(
  "PASS - provider vision: BYOK image templates, capability resolution, and settings controls hold."
);
