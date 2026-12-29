// STT02 slice 2b — provider store + UI wiring guard.
//
// Drives the REAL pure mapping/import modules under Node and asserts the
// security/ordering invariants around legacy STT import, masked keys, save
// mapping, and the providerId/channel-only streaming configure cutover.
//
// Run with: node --experimental-strip-types scripts/stt-provider-check.ts

import { register } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, resolve as resolvePath, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolvePath(dirname(fileURLToPath(import.meta.url)), "..");
const HOOK = `
import { statSync } from "node:fs";
import { pathToFileURL, fileURLToPath } from "node:url";
import { dirname, resolve as resolvePath, sep } from "node:path";
const ROOT = ${JSON.stringify(ROOT)};
const SRC = resolvePath(ROOT, "src") + sep;
const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };
export async function resolve(specifier, context, nextResolve) {
  let base = null;
  if (specifier.startsWith("@/")) {
    base = resolvePath(SRC, specifier.slice(2));
  } else if (
    (specifier.startsWith("./") || specifier.startsWith("../")) &&
    context.parentURL &&
    context.parentURL.startsWith("file:")
  ) {
    const parent = fileURLToPath(context.parentURL);
    if (parent.startsWith(SRC)) base = resolvePath(dirname(parent), specifier);
  }
  if (base) {
    for (const candidate of [base, base + ".ts", base + ".tsx", base + sep + "index.ts", base + sep + "index.tsx"]) {
      if (isFile(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true };
    }
  }
  return nextResolve(specifier, context);
}
`;
register(`data:text/javascript,${encodeURIComponent(HOOK)}`, import.meta.url);

const read = (rel: string): string => readFileSync(resolvePath(ROOT, rel), "utf8");
const code = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

const failures: string[] = [];
const check = (name: string, condition: boolean, detail = "") => {
  if (!condition) failures.push(detail ? `${name}: ${detail}` : name);
};

// ---- 1. Legacy import verify-before-delete wrapper -------------------------
const storageMap = new Map<string, string>();
Object.defineProperty(globalThis, "window", {
  value: {
    localStorage: {
      getItem: (key: string) => storageMap.get(key) ?? null,
      setItem: (key: string, value: string) => void storageMap.set(key, value),
      removeItem: (key: string) => void storageMap.delete(key),
    },
  },
  configurable: true,
});

const legacy = await import("../src/lib/rust/stt-legacy.ts");
const seedLegacy = () => {
  storageMap.clear();
  storageMap.set(legacy.LEGACY_STT_KEYS.providers, '[{"id":"p1"}]');
  storageMap.set(legacy.LEGACY_STT_KEYS.variables, '{"p1":{"api_key":"k1"}}');
  storageMap.set(legacy.LEGACY_STT_KEYS.selected, "p1");
};
const calls: Array<{ command: string; args: any }> = [];
const invoker = (reply: any) => async (command: string, args?: any) => {
  calls.push({ command, args });
  return reply;
};
const hasAnyLegacy = () =>
  Object.values(legacy.LEGACY_STT_KEYS).some((key) => storageMap.has(key));

seedLegacy();
let report = await legacy.importLegacySttState(
  invoker({
    version: 0,
    alreadyImported: false,
    imported: ["p1"],
    skipped: [],
    needsReentry: ["p1"],
  })
);
check(
  "legacy STT import retains legacy keys when needsReentry is non-empty",
  hasAnyLegacy() && report?.needsReentry?.[0] === "p1"
);

seedLegacy();
await legacy.importLegacySttState(
  invoker({
    version: 0,
    alreadyImported: false,
    imported: [],
    skipped: ["p1"],
    needsReentry: [],
  })
);
check(
  "legacy STT import retains legacy keys when skipped is non-empty",
  hasAnyLegacy()
);

seedLegacy();
calls.length = 0;
await legacy.importLegacySttState(
  invoker({
    version: 1,
    alreadyImported: false,
    imported: ["p1"],
    skipped: [],
    needsReentry: [],
  })
);
const importCall = calls.find((call) => call.command === "stt_import_legacy");
check(
  "legacy STT import sends localStorage values to stt_import_legacy then deletes keys on complete import",
  calls[0]?.command === "stt_import_legacy" &&
    importCall?.args?.payload?.customSpeechProviders === '[{"id":"p1"}]' &&
    importCall?.args?.payload?.selectedSttProvider === "p1" &&
    !hasAnyLegacy()
);

seedLegacy();
await legacy.importLegacySttState(
  invoker({
    version: 1,
    alreadyImported: true,
    imported: [],
    skipped: [],
    needsReentry: [],
  })
);
check(
  "legacy STT import deletes legacy keys when already imported",
  !hasAnyLegacy()
);

storageMap.clear();
calls.length = 0;
const empty = await legacy.importLegacySttState(
  invoker({ version: 0, alreadyImported: false, imported: [], skipped: [], needsReentry: [] })
);
check(
  "legacy STT import is a no-op with no legacy keys",
  empty === null && calls.length === 0
);

// ---- 2. Provider mapping + masked keys -------------------------------------
const profile = await import("../src/lib/stt-profile.ts");
const mask = "abcd****wxyz";
const detail = {
  id: "deepgram-stt",
  kind: "stt",
  name: "Deepgram",
  isCustom: false,
  supportsImages: null,
  streaming: true,
  needsReentry: false,
  hasSecret: true,
  secretMask: mask,
  template: null,
  variables: {
    __stt_auto_detect_language: "true",
    __stt_stream: JSON.stringify({
      providerId: "deepgram-stt",
      protocol: "deepgram",
      baseUrl: "https://api.deepgram.com",
      model: "nova-3",
      language: "multi",
    }),
  },
};
const vars = profile.sttVariablesFromDetail(detail);
const uiProvider = profile.detailToSttProvider(detail);
check(
  "detail mapping derives model/language mode + masked key only",
  vars.model === "nova-3" &&
    vars.stt_language_mode === "auto" &&
    vars.api_key === mask &&
    uiProvider.hasSecret === true &&
    uiProvider.secretMask === mask
);
const savedFromMasked = profile.buildSttProviderSaveInput(uiProvider, vars);
check(
  "saving a masked detail preserves the profile without resending the key/mask",
  savedFromMasked.stream?.model === "nova-3" &&
    savedFromMasked.stream?.protocol === "deepgram" &&
    savedFromMasked.autoDetectLanguage === true &&
    !JSON.stringify(savedFromMasked).includes(mask) &&
    !JSON.stringify(savedFromMasked).includes("api_key")
);
const savedWithNewKey = profile.buildSttProviderSaveInput(uiProvider, {
  ...vars,
  api_key: "replacement-secret",
});
check(
  "typing a replacement key sends it once in the save payload for keychain storage",
  savedWithNewKey.stream?.apiKey === "replacement-secret" &&
    !JSON.stringify(savedWithNewKey.stream).includes("api_key")
);

const customUi = {
  id: "custom-both",
  name: "Custom Both",
  isCustom: true,
  curl: "",
  responseContentPath: "text",
  streaming: true,
  customStt: {
    autoDetectLanguage: true,
    streaming: {
      ...profile.DEFAULT_STT_STREAM_SETTINGS,
      enabled: true,
      url: "wss://api.example.com/ws",
      apiKey: "custom-secret",
      model: "stream-model",
    },
    batch: {
      ...profile.DEFAULT_STT_BATCH_SETTINGS,
      enabled: true,
      url: "https://api.example.com/audio/transcriptions",
      model: "batch-model",
    },
  },
};
const bothSave = profile.buildSttProviderSaveInput(customUi, {
  stt_language_mode: "single",
  stt_language: "ur",
});
check(
  "custom provider with streaming+batch on the same host saves one key + auto-detect metadata",
  bothSave.profile.apiKey === "custom-secret" &&
    bothSave.profile.language === "ur" &&
    bothSave.stream?.model === "stream-model" &&
    bothSave.stream?.language === "ur" &&
    bothSave.stream?.apiKey === undefined &&
    bothSave.autoDetectLanguage === true
);
let crossOriginRejected = false;
try {
  profile.buildSttProviderSaveInput(
    {
      ...customUi,
      customStt: {
        ...customUi.customStt,
        streaming: {
          ...customUi.customStt.streaming,
          url: "wss://evil.example.com/ws",
        },
      },
    },
    {}
  );
} catch {
  crossOriginRejected = true;
}
check("custom stream/batch different-host origins are rejected", crossOriginRejected);

const byokDetail = {
  ...detail,
  id: "custom-byok-1",
  name: "Custom BYOK",
  isCustom: true,
  variables: {
    __stt_auto_detect_language: "false",
    __stt_batch: JSON.stringify({ url: "", model: "stream-model" }),
    __stt_stream: JSON.stringify({
      providerId: "custom-byok-1",
      protocol: "deepgram",
      baseUrl: "wss://api.example.com/ws",
      model: "stream-model",
    }),
  },
};
const byokUi = profile.detailToSttProvider(byokDetail);
check(
  "empty batch profile url is not treated as an enabled custom batch (BYOK form stays BYOK)",
  byokUi.byok?.baseUrl === "wss://api.example.com/ws" &&
    byokUi.customStt === undefined
);

// ---- 3. Static wiring invariants -------------------------------------------
const appContext = code(read("src/contexts/app.context.tsx"));
check(
  "app.context imports legacy STT state before loadData and persists through stt_provider_save",
  /importLegacySttState/.test(appContext) &&
    /sttProviderSave\(/.test(appContext) &&
    /\.then\(\(\) =>\s*importLegacySttState\(\)/.test(appContext)
);
check(
  "STT variable edits do not echo selected-id settings or let in-flight detail fetches clobber them",
  /getSetting<string>\(SETTINGS_KEYS\.SELECTED_STT_PROVIDER, ""\) !== provider/.test(
    appContext
  ) &&
    /prev\.provider === provider && Object\.keys\(prev\.variables\)\.length === 0/.test(
      appContext
    ) &&
    /prev\.provider === selectedId && Object\.keys\(prev\.variables\)\.length > 0/.test(
      appContext
    )
);

for (const file of [
  "src/pages/dev/components/stt-configs/Providers.tsx",
  "src/pages/dev/components/byok/CustomSttProviderCard.tsx",
  "src/pages/dev/components/byok/CustomProviderList.tsx",
  "src/contexts/app.context.tsx",
]) {
  const source = code(read(file));
  check(
    `${file} does not use legacy STT localStorage storage`,
    !/storage\/stt-providers/.test(source) &&
      !/CUSTOM_SPEECH_PROVIDERS/.test(source) &&
      !/stt_provider_variables/.test(source)
  );
}
const providersUi = code(
  read("src/pages/dev/components/stt-configs/Providers.tsx")
);
check(
  "built-in STT UI saves through stt_provider_save and masks keys via Rust",
  /sttProviderSave\(/.test(providersUi) &&
    /providerCopySecret\(/.test(providersUi) &&
    /hideReveal=\{apiKeyIsMasked\}/.test(providersUi)
);
const customUiSource = code(
  read("src/pages/dev/components/byok/CustomSttProviderCard.tsx")
);
check(
  "custom STT form saves through stt_provider_save and copies stored keys via Rust",
  /sttProviderSave\(/.test(customUiSource) &&
    /providerCopySecret\(/.test(customUiSource) &&
    /sttTestStreamSaved\(/.test(customUiSource) &&
    /sttTestBatchSaved\(/.test(customUiSource)
);
const sttFunction = code(read("src/lib/functions/stt.function.ts"));
check(
  "fetchSTT delegates to the Rust STT service, validates registry config and strips secret/legacy variables",
  /sttTranscribeBatch\(/.test(sttFunction) &&
    /sttCancelBatch\(/.test(sttFunction) &&
    /filterSecretVariables\(/.test(sttFunction) &&
    /stripLegacySttVariables\(/.test(sttFunction) &&
    /resolveSttSelection\(/.test(sttFunction) &&
    !/buildSttRequest|buildCurlProfile|curl2Json|curl-to-json|plugin-http|tauriFetch/.test(
      sttFunction
    )
);
check(
  "fetchSTT never sends a WebView-built custom profile or secret key",
  !/custom:\s*\{/.test(sttFunction) &&
    !/\bapiKey\s*:/.test(sttFunction) &&
    !/plugin-http/.test(sttFunction)
);
const sttRequestSource = code(read("src/lib/stt-request.ts"));
check(
  "stt-request.ts keeps config-time selection helpers only (no curl runtime builder)",
  /resolveSttSelection/.test(sttRequestSource) &&
    /stripLegacySttVariables/.test(sttRequestSource) &&
    !/buildSttRequest|curlFromLines|plugin-http|tauriFetch/.test(
      sttRequestSource
    )
);
const sttProfileSource = code(read("src/lib/stt-profile.ts"));
check(
  "stt-profile.ts builds structured profiles only (no legacy curl parser)",
  /buildSttProviderSaveInput/.test(sttProfileSource) &&
    !/curl2Json|curl-to-json|buildCurlBatchProfile/.test(sttProfileSource)
);

for (const file of [
  "src/hooks/useSystemAudio.ts",
  "src/hooks/useMicSttStream.ts",
  "src/pages/dev/components/byok/CustomProviderList.tsx",
]) {
  const source = code(read(file));
  const configureCalls = source.match(/configureSttStreaming\(\{[\s\S]*?\}\)/g) ?? [];
  check(
    `${file} configure calls pass channel/providerId only (no TS-built config)`,
    configureCalls.length > 0 &&
      configureCalls.every(
        (call) => !/\b(config|draft|variables)\s*:/.test(call)
      )
  );
}
const vad = code(
  read("src/pages/app/components/completion/AutoSpeechVad.tsx")
);
check(
  "Ask passes providerId (not a resolved secret config) into useMicSttStream",
  /providerId: provider\?\.id \?\? null/.test(vad) &&
    !/resolveSttStreamConfig/.test(vad)
);

const rustLib = code(read("src-tauri/src/lib.rs"));
const rustStt = code(read("src-tauri/src/stt_commands.rs"));
const rustLegacy = code(read("src-tauri/app-core/src/stt/legacy.rs"));
check(
  "configure_stt_streaming rejects WebView config and resolves saved provider rows in Rust",
  /if config\.is_some\(\)/.test(rustLib) &&
    /resolve_stream_config_for_command/.test(rustLib) &&
    /resolve_saved_stream_config/.test(rustStt) &&
    /origins_related/.test(rustStt)
);
check(
  "stt_provider_save clears the key before storing profile variables, persists auto-detect metadata, and pins built-in stream URLs to the registry",
  /profile\.api_key\.clear\(\)/.test(rustStt) &&
    /STT_AUTO_DETECT_VAR_KEY/.test(rustStt) &&
    /draft\.api_key = None/.test(rustStt) &&
    /builtin_stream_url\.as_deref\(\) != Some\(url\)/.test(rustStt)
);
check(
  "saved built-in streaming rows resolve through the registry builder (HTTPS registry endpoints), not ws-only draft validation",
  /fn builtin_stream_variables\(/.test(rustStt) &&
    /builtin_stream_variables\(&row\.variables, draft\.as_ref\(\)\)/.test(
      rustStt
    ) &&
    /resolve_stream_config\(Some\(provider_id\), &variables, secret\.as_deref\(\), None\)/.test(
      rustStt
    )
);
check(
  "legacy STT import writes the marker only on a complete import and migrates built-in STT rows",
  /let complete = skipped\.is_empty\(\) && needs_reentry\.is_empty\(\)/.test(
    rustLegacy
  ) && /if complete \{\s*write_import_version/.test(rustLegacy) &&
    /provider_definition\(id\)\.is_some\(\)/.test(rustLegacy) &&
    /SELECTED_STT_PROVIDER/.test(rustLegacy)
);

if (failures.length > 0) {
  console.error(`FAIL - STT provider wiring invariants broken (${failures.length}):`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(
  "PASS - STT provider store/UI wiring: verify-before-delete import, masked keys, providerId-only streaming config."
);
