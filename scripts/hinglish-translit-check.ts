import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { toHinglishTranslit } from "../src/lib/hinglish.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const failures: string[] = [];
const expect = (ok: boolean, message: string): void => {
  if (!ok) failures.push(message);
};

const latin =
  "Israel yani ke pro India aadmi aake baitha hai, if it ever happens.";
expect(
  toHinglishTranslit(latin) === latin,
  "already-Latin translit output must pass through unchanged"
);

const devanagari =
  "इसराइल यानी कि pro India आदमी आकर बैठा है if it ever happens.";
const fromDevanagari = toHinglishTranslit(devanagari).toLowerCase();
expect(
  !/[\u0900-\u097F]/.test(fromDevanagari),
  `Devanagari left in output: ${fromDevanagari}`
);
for (const token of ["isarail", "yani", "ki", "pro", "india", "aadami", "aakar", "baitha", "hai", "if it ever happens"]) {
  expect(
    fromDevanagari.includes(token),
    `Devanagari transliteration missing '${token}': ${fromDevanagari}`
  );
}

const urdu = "اسرائیل یعنی کہ پرو انڈیا آدمی آکے بیٹھا ہے اگر یہ بھی ہوگا";
const fromUrdu = toHinglishTranslit(urdu).toLowerCase();
expect(
  !/[\u0600-\u06FF]/.test(fromUrdu),
  `Urdu script left in output: ${fromUrdu}`
);
for (const token of ["israel", "yani", "ke", "pro", "india", "aadmi", "aake", "baitha", "hai", "agar", "ye", "bhi", "hoga"]) {
  expect(
    fromUrdu.includes(token),
    `Urdu transliteration missing '${token}': ${fromUrdu}`
  );
}

const mixed = "इसराइल यानी कि pro India आदमी";
const once = toHinglishTranslit(mixed);
expect(
  toHinglishTranslit(once) === once,
  "transliteration must be idempotent after the first pass"
);

const hooks = readFileSync(
  join(ROOT, "src/hooks/useSystemAudio.ts"),
  "utf8"
);
const askHook = readFileSync(
  join(ROOT, "src/hooks/useMicSttStream.ts"),
  "utf8"
);
const batch = readFileSync(
  join(ROOT, "src/lib/functions/stt.function.ts"),
  "utf8"
);
expect(
  hooks.includes("toHinglishTranslit") &&
    askHook.includes("toHinglishTranslit") &&
    batch.includes("toHinglishTranslit"),
  "translit layer must be wired into Listen, Ask streaming, and batch STT ingress"
);

if (failures.length > 0) {
  console.error(`FAIL - Hinglish translit invariants broken (${failures.length}):`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(
  "PASS - Hinglish translit converts Devanagari/Urdu transcripts and leaves Latin text unchanged."
);
