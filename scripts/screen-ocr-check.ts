// OCR01 (overlay screen OCR, Windows-only v1) guard.
//
// WHY THIS EXISTS
// ---------------
// Screen OCR touches screen pixels and model context. This guard pins:
//   1. the two triggers (Ctrl+Shift+O shortcut + per-room OCR buttons
//      ask-ocr-button / listen-ocr-button) share ONE handler and ONE
//      `ocr_scan_screen` invocation; the old duplicate header button is gone;
//   2. the capture/OCR path is memory-only and non-interfering: no file/temp
//      write, no clipboard write, no focus/show/hide/extra window, local-only;
//   3. the overlay window label ("main") is covered by OCR_COMMANDS policy;
//   4. Ask appends OCR text to the system prompt with the exact fixed line
//      `Analyze this from screen`;
//   5. Listen attaches OCR text like a `.txt` attachment and consumes it with
//      the same pending lifecycle as screenshots without touching transcript
//      blocks;
//   6. Windows-only gating, English-only fallback, and clean failure handling;
//   7. default shortcut binding does not conflict with existing shortcuts.
//
// Run with:  node --experimental-strip-types scripts/screen-ocr-check.ts

import {
  readFileSync,
  readdirSync,
  statSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const failures: Array<{ where: string; problem: string }> = [];
const expect = (cond: boolean, where: string, what: string): void => {
  if (!cond) failures.push({ where, problem: what });
};
const read = (rel: string): string => readFileSync(join(ROOT, rel), "utf8");
const stripComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

const { DEFAULT_SHORTCUT_ACTIONS } = await import(
  "file://" + join(ROOT, "src/config/shortcuts.ts")
);
const ocr = await import(
  "file://" + join(ROOT, "src/lib/screen-ocr.ts")
);

// 1. Shortcut default: Ctrl+Shift+O, documented in config/UI, no default clash.
const ocrAction = (DEFAULT_SHORTCUT_ACTIONS as any[]).find(
  (action) => action.id === "screen_ocr"
);
expect(Boolean(ocrAction), "shortcuts config", "screen_ocr action exists");
expect(
  ocrAction?.defaultKey?.windows === "ctrl+shift+o",
  "shortcuts config",
  "screen_ocr Windows default is ctrl+shift+o"
);
expect(
  /ocr/i.test(`${ocrAction?.name ?? ""} ${ocrAction?.description ?? ""}`),
  "shortcuts config",
  "screen_ocr name/description documents the action"
);
for (const platform of ["windows", "macos", "linux"]) {
  const key = ocrAction?.defaultKey?.[platform]?.toLowerCase();
  const clashes = (DEFAULT_SHORTCUT_ACTIONS as any[]).filter(
    (action) =>
      action.id !== "screen_ocr" &&
      action.defaultKey?.[platform]?.toLowerCase() === key
  );
  expect(
    Boolean(key) && clashes.length === 0,
    "shortcuts config",
    `screen_ocr default does not clash on ${platform}`
  );
}

// 2. Pure OCR text helpers: exact Ask instruction, Listen txt attachment,
//    clean error/empty handling.
expect(
  ocr.SCREEN_OCR_INSTRUCTION === "Analyze this from screen",
  "screen-ocr helpers",
  "fixed instruction is exactly 'Analyze this from screen'"
);
const askPrompt = ocr.appendScreenOcrToSystemPrompt(
  "BASE PROMPT",
  "  Screen line 1\nScreen line 2  "
);
expect(
  askPrompt ===
    "BASE PROMPT\n\nAnalyze this from screen\nScreen line 1\nScreen line 2",
  "screen-ocr helpers",
  "Ask appends OCR text after base prompt with exact fixed instruction"
);
expect(
  ocr.appendScreenOcrToSystemPrompt(undefined, "only screen") ===
    "Analyze this from screen\nonly screen",
  "screen-ocr helpers",
  "Ask works without a base prompt"
);
const attachment = ocr.screenOcrTextAttachment("  screen words  ");
expect(
  attachment.name === "screen_ocr.txt" &&
    attachment.type === "text/plain" &&
    attachment.text === "screen words",
  "screen-ocr helpers",
  "OCR text is modeled as a screen_ocr.txt text/plain attachment"
);
const listenPrompt = ocr.appendScreenOcrToListenPrompt(
  "LISTEN PROMPT",
  "  attached screen text  "
);
expect(
  listenPrompt.includes("LISTEN PROMPT") &&
    listenPrompt.includes('Attachment "screen_ocr.txt" (text/plain):') &&
    listenPrompt.includes("attached screen text"),
  "screen-ocr helpers",
  "Listen attaches OCR text as a txt-style attachment"
);
expect(
  !listenPrompt.includes(ocr.SCREEN_OCR_INSTRUCTION),
  "screen-ocr helpers",
  "Listen uses attachment semantics, not the Ask fixed instruction"
);
const ok = ocr.normalizeScreenOcrResult({ text: "  hello  " });
const blank = ocr.normalizeScreenOcrResult({ text: " \n " });
expect(
  ok.ok === true && ok.text === "hello",
  "screen-ocr helpers",
  "mock OCR output is trimmed and accepted"
);
expect(
  blank.ok === false && blank.error === ocr.SCREEN_OCR_NO_TEXT_MESSAGE,
  "screen-ocr helpers",
  "blank OCR output maps to a clean non-crashing error"
);
expect(
  ocr.screenOcrErrorMessage({ message: "Windows OCR is unavailable: no pack" }) ===
    "Windows OCR is unavailable: no pack" &&
    ocr.screenOcrErrorMessage({ weird: true }) ===
      "Screen OCR failed. Please try again.",
  "screen-ocr helpers",
  "invoke errors normalize to clean user-facing messages"
);

// 3. Static source checks (strip comments so docs never satisfy code checks).
const shortcutsRust = stripComments(read("src-tauri/src/shortcuts.rs"));
const globalShortcuts = stripComments(
  read("src/hooks/useGlobalShortcuts.ts")
);
const appIndex = stripComments(read("src/pages/app/index.tsx"));
const chrome = stripComments(
  read("src/pages/app/components/OverlayChrome.tsx")
);
const actionRow = stripComments(
  read("src/pages/app/components/completion/ActionRow.tsx")
);
const listeningBar = stripComments(
  read("src/pages/app/components/speech/ListeningBar.tsx")
);
const ocrCommands = stripComments(read("src-tauri/src/ocr_commands.rs"));
const captureRust = stripComments(read("src-tauri/src/capture.rs"));
const authRust = stripComments(read("src-tauri/app-core/src/command_auth.rs"));
const completion = stripComments(read("src/hooks/useCompletion.ts"));
const systemAudio = stripComments(read("src/hooks/useSystemAudio.ts"));
const screenOcrModule = stripComments(read("src/lib/screen-ocr.ts"));
const ocrWrapper = stripComments(read("src/lib/rust/ocr.ts"));
const shortcutsStorage = stripComments(
  read("src/lib/storage/shortcuts.storage.ts")
);
const configJson = JSON.parse(read("src-tauri/tauri.conf.json"));

// One shared handler for both triggers.
expect(
  shortcutsRust.includes('"screen_ocr" => handle_screen_ocr_shortcut(app)') &&
    shortcutsRust.includes("fn handle_screen_ocr_shortcut") &&
    shortcutsRust.includes('emit("trigger-screen-ocr"'),
  "shortcuts.rs",
  "global Ctrl+Shift+O action dispatches trigger-screen-ocr"
);
expect(
  /if action_id == "screen_ocr" && !cfg!\(target_os = "windows"\)/.test(
    shortcutsRust
  ),
  "shortcuts.rs",
  "screen_ocr shortcut is not registered on non-Windows builds"
);
expect(
  globalShortcuts.includes('listen("trigger-screen-ocr"') &&
    (globalShortcuts.match(/listen\("trigger-screen-ocr"/g) ?? []).length === 1 &&
    globalShortcuts.includes("registerScreenOcrCallback") &&
    globalShortcuts.includes("globalScreenOcrCallback"),
  "useGlobalShortcuts.ts",
  "one debounced trigger-screen-ocr listener calls the registered handler"
);
expect(
  (appIndex.match(/handleScreenOcr/g) ?? []).length >= 3 &&
    appIndex.includes("registerScreenOcrCallback(handleScreenOcr)") &&
    appIndex.includes("const isWindows = platform === \"windows\""),
  "app/index.tsx",
  "global shortcut callback calls the shared handleScreenOcr"
);
expect(
  (appIndex.match(/\bocrScanScreen\(\)/g) ?? []).length === 1 &&
    (ocrWrapper.match(/\bocrScanScreen\(\)/g) ?? []).length === 0 &&
    ocrWrapper.includes('invoke<OcrScanResult>("ocr_scan_screen")'),
  "app/index.tsx",
  "only the shared handler invokes the Rust OCR command once"
);
expect(
  actionRow.includes('data-testid="ask-ocr-button"') &&
    actionRow.includes("runOverlayOcr()"),
  "ActionRow.tsx",
  "Ask OCR button (ask-ocr-button) must be wired to the shared runOverlayOcr handler"
);
expect(
  listeningBar.includes('data-testid="listen-ocr-button"') &&
    listeningBar.includes("onOcr?.()"),
  "ListeningBar.tsx",
  "Listen OCR button (listen-ocr-button) must be wired to the shared onOcr handler"
);
expect(
  !chrome.includes('data-testid="screen-ocr-button"') &&
    !chrome.includes("onScreenOcr") &&
    !chrome.includes("showScreenOcr") &&
    !chrome.includes("isScreenOcrBusy") &&
    !chrome.includes("ScanTextIcon"),
  "OverlayChrome.tsx",
  "duplicate overlay header OCR button (screen-ocr-button) and its props must stay removed"
);

// No heading-duplicate OCR leftover in product code, tests, or docs.
const walkOcrFiles = (relDir: string, skip: (rel: string) => boolean): string[] => {
  const out: string[] = [];
  const visit = (rel: string): void => {
    for (const entry of readdirSync(join(ROOT, rel))) {
      const child = `${rel}/${entry}`;
      if (skip(child)) continue;
      if (statSync(join(ROOT, child)).isDirectory()) visit(child);
      else if (/\.(ts|tsx|md|json|css)$/.test(entry)) out.push(child);
    }
  };
  visit(relDir);
  return out;
};
const ocrLeftoverFiles = [
  ...walkOcrFiles("src", () => false),
  ...walkOcrFiles("e2e", (rel) =>
    /node_modules|artifacts|^e2e\/test\/screen-ocr\.spec\.ts$/.test(rel)
  ),
  ...walkOcrFiles("docs", () => false),
  "README.md",
  "SECURITY.md",
];
for (const file of ocrLeftoverFiles) {
  const source = read(file);
  expect(
    !source.includes("screen-ocr-button"),
    file,
    "screen-ocr-button leftover remains (header OCR duplicate must be gone)"
  );
}

// Capture/OCR privacy and non-interference (memory only).
expect(
  ocrCommands.includes('require_command_window(&window, "ocr_scan_screen")'),
  "ocr_commands.rs",
  "OCR command enforces per-window authorization"
);
expect(
  ocrCommands.includes("window_target_rect") &&
    ocrCommands.includes("outer_position") &&
    ocrCommands.includes("outer_size") &&
    captureRust.includes("outer_position") &&
    captureRust.includes("outer_size"),
  "ocr_commands.rs",
  "OCR uses the same monitor-under-window selection geometry as screenshots"
);
expect(
  ocrCommands.includes("set_capture_protection(&window, true)"),
  "ocr_commands.rs",
  "OCR re-asserts the existing WDA capture exclusion on the visible overlay"
);
const privacyBanned = [
  "std::fs",
  "File::",
  "OpenOptions",
  "clipboard",
  "set_focus",
  "start_screen_capture",
  "capture_to_base64",
  ".show(",
  ".hide(",
  "reqwest",
  "tauri_fetch",
];
for (const banned of privacyBanned) {
  expect(
    !ocrCommands.includes(banned),
    "ocr_commands.rs",
    `OCR path must not use ${banned}`
  );
}
expect(
  !/std::fs|File::|OpenOptions|clipboard|writeFile|localStorage|sessionStorage/.test(
    screenOcrModule
  ) &&
    !/localStorage|sessionStorage|writeFile|std::fs|clipboard/.test(
      ocrWrapper
    ),
  "screen-ocr.ts",
  "OCR text plumbing is pure/in-memory (no OCR-only store or file/clipboard)"
);
const constantsSource = stripComments(read("src/config/constants.ts"));
expect(
  !/ocr/i.test(constantsSource) &&
    !/localStorage|sessionStorage/.test(appIndex) &&
    !/localStorage|sessionStorage/.test(completion),
  "storage",
  "no OCR-only localStorage/settings key or store was added"
);

// Authorization policy: the overlay window label is `main` (tauri.conf windows
// entry has no explicit label), and OCR_COMMANDS allows exactly main/dashboard.
const firstWindow = configJson.app?.windows?.[0] ?? {};
const overlayLabel = firstWindow.label ?? "main";
expect(
  overlayLabel === "main" &&
    authRust.includes('pub const OCR_COMMANDS: [&str; 1] = ["ocr_scan_screen"]') &&
    authRust.includes('pub const APP_WINDOW_LABELS: [&str; 2] = ["main", "dashboard"]') &&
    authRust.includes("OCR_COMMANDS.contains(&command)"),
  "command_auth.rs",
  "overlay label 'main' is included in OCR_COMMANDS policy"
);

// Windows-only gating + English-only fallback + clean Unavailable error.
expect(
  ocrCommands.includes("TryCreateFromLanguage(&language)") &&
    ocrCommands.includes("AvailableRecognizerLanguages") &&
    ocrCommands.includes("is_english_ocr_language_tag") &&
    !ocrCommands.includes("TryCreateFromUserProfileLanguages") &&
    /#\[cfg\(not\(target_os = "windows"\)\)\][\s\S]{0,220}ErrorCode::Unavailable/.test(
      ocrCommands
    ),
  "ocr_commands.rs",
  "Windows OCR prefers en-US, falls back only to installed English recognizer languages, and non-Windows gates cleanly"
);
expect(
  /AppError::new\(\s*ErrorCode::Unavailable/.test(ocrCommands),
  "ocr_commands.rs",
  "missing engine/language pack maps to typed Unavailable error"
);

// Ask exact instruction and Listen attachment path.
expect(
  completion.includes("SCREEN_OCR_EVENT") &&
    completion.includes('detail.mode !== "ask"') &&
    completion.includes("screenOcrInstructionBlock(detail.text)") &&
    completion.includes("submit(SCREEN_OCR_INSTRUCTION, [], systemPromptAppend)") &&
    completion.includes(
      "appendSystemPromptSection(promptWithKnowledge, systemPromptAppend)"
    ),
  "useCompletion.ts",
  "Ask routes OCR text into the system prompt with the exact fixed instruction"
);
expect(
  systemAudio.includes("SCREEN_OCR_EVENT") &&
    systemAudio.includes('detail.mode !== "listen"') &&
    systemAudio.includes("appendScreenOcrToListenPrompt") &&
    /const screenshotsForThisCall = pendingScreenshotsRef\.current;[\s\S]{0,500}const screenOcrForThisCall = pendingScreenOcrRef\.current;[\s\S]{0,120}pendingScreenOcrRef\.current = null;/.test(
      systemAudio
    ),
  "useSystemAudio.ts",
  "Listen attaches OCR text as a txt attachment and clears it with the pending screenshot lifecycle"
);
expect(
  !/screenOcrForThisCall[\s\S]{0,120}(transcriptSegments|storedContent|setConversation)/.test(
    systemAudio
  ) &&
    !/pendingScreenOcr[\s\S]{0,120}(transcriptSegments|setConversation)/.test(
      systemAudio
    ),
  "useSystemAudio.ts",
  "OCR attachment never replaces or merges User/System transcript blocks"
);

// Configured-shortcut conflict avoidance.
expect(
  shortcutsStorage.includes("parsed.bindings?.screen_ocr") &&
    shortcutsStorage.includes("bindings.screen_ocr = { ...ocrBinding, enabled: false }"),
  "shortcuts.storage.ts",
  "pre-existing user shortcut using Ctrl+Shift+O disables the new OCR default instead of colliding"
);

if (failures.length > 0) {
  console.error(`screen-ocr-check: ${failures.length} failure(s):`);
  for (const failure of failures) {
    console.error(`  - [${failure.where}] ${failure.problem}`);
  }
  process.exit(1);
}
console.log(
  "PASS - overlay screen OCR has one shared trigger/handler, memory-only Windows OCR, exact Ask instruction, Listen txt attachment, screenshot-path parity and no OCR-only store."
);
