/**
 * Minimal Hinglish transliteration layer for STT transcripts.
 *
 * Some providers return native-script text (Devanagari or Urdu) while others
 * (Sarvam mode=translit, Gemini 3.5 transcribe live) already return Latin
 * Hinglish. This pure helper converts native runs to readable Latin/Hinglish
 * and leaves Latin text untouched, so it is idempotent and safe to apply to
 * every transcript before the overlay displays it.
 */

const DEVANAGARI = /[\u0900-\u097F]/;
const URDU = /[\u0600-\u06FF]/;

const DEV_INDEPENDENT_VOWELS: Record<string, string> = {
  "\u0905": "a", // अ
  "\u0906": "aa", // आ
  "\u0907": "i", // इ
  "\u0908": "i", // ई
  "\u0909": "u", // उ
  "\u090A": "u", // ऊ
  "\u090B": "ri", // ऋ
  "\u090F": "e", // ए
  "\u0910": "ai", // ऐ
  "\u0913": "o", // ओ
  "\u0914": "au", // औ
  "\u0911": "o", // ऑ
  "\u090D": "e", // ऍ
  "\u0960": "ri", // ॠ
  "\u0961": "li", // ॡ
};

const DEV_SIGNS: Record<string, string> = {
  "\u093E": "a", // ा
  "\u093F": "i", // ि
  "\u0940": "i", // ी
  "\u0941": "u", // ु
  "\u0942": "u", // ू
  "\u0943": "ri", // ृ
  "\u0947": "e", // े
  "\u0948": "ai", // ै
  "\u094B": "o", // ो
  "\u094C": "au", // ौ
  "\u0945": "e", // ॅ
  "\u0949": "o", // ॉ
  "\u0902": "n", // ं
  "\u0901": "n", // ँ
  "\u0903": "h", // ः
};

const DEV_CONSONANTS: Record<string, string> = {
  "\u0915": "k", // क
  "\u0916": "kh", // ख
  "\u0917": "g", // ग
  "\u0918": "gh", // घ
  "\u0919": "n", // ङ
  "\u091A": "ch", // च
  "\u091B": "chh", // छ
  "\u091C": "j", // ज
  "\u091D": "jh", // झ
  "\u091E": "n", // ञ
  "\u091F": "t", // ट
  "\u0920": "th", // ठ
  "\u0921": "d", // ड
  "\u0922": "dh", // ढ
  "\u0923": "n", // ण
  "\u0924": "t", // त
  "\u0925": "th", // थ
  "\u0926": "d", // द
  "\u0927": "dh", // ध
  "\u0928": "n", // न
  "\u092A": "p", // प
  "\u092B": "ph", // फ
  "\u092C": "b", // ब
  "\u092D": "bh", // भ
  "\u092E": "m", // म
  "\u092F": "y", // य
  "\u0930": "r", // र
  "\u0932": "l", // ल
  "\u0933": "l", // ळ
  "\u0935": "v", // व
  "\u0936": "sh", // श
  "\u0937": "sh", // ष
  "\u0938": "s", // स
  "\u0939": "h", // ह
  "\u0958": "q", // क़
  "\u0959": "kh", // ख़
  "\u095A": "gh", // ग़
  "\u095B": "z", // ज़
  "\u095C": "r", // ड़
  "\u095D": "rh", // ढ़
  "\u095E": "f", // फ़
  "\u095F": "y", // य़
};

const transliterateDevanagari = (word: string): string => {
  const chars = Array.from(word);
  let out = "";
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (ch === "\u0964" || ch === "\u0965") {
      out += ".";
      continue;
    }
    if (ch in DEV_CONSONANTS) {
      out += DEV_CONSONANTS[ch];
      let next = chars[i + 1];
      if (next === "\u093C") {
        // Combining nukta: ignore; precomposed nukta letters are mapped above.
        i++;
        next = chars[i + 1];
      }
      if (next && next in DEV_SIGNS) {
        out += DEV_SIGNS[next];
        i++;
      } else if (next === "\u094D") {
        // Virama suppresses the inherent vowel.
        i++;
      } else if (next && (next in DEV_CONSONANTS || next in DEV_INDEPENDENT_VOWELS)) {
        // Inherent vowel before another consonant or an independent vowel.
        out += "a";
      }
      // Word-final consonant: drop the schwa (Hindi final-schwa deletion).
      continue;
    }
    if (ch in DEV_INDEPENDENT_VOWELS) {
      out += DEV_INDEPENDENT_VOWELS[ch];
      continue;
    }
    if (ch in DEV_SIGNS) {
      out += DEV_SIGNS[ch];
      continue;
    }
    if (ch === "\u094D" || ch === "\u093C") continue;
    if (!DEVANAGARI.test(ch)) out += ch;
  }
  return out;
};

const URDU_CHARS: Record<string, string> = {
  "\u0627": "a", // ا
  "\u0622": "aa", // آ
  "\u0623": "a", // أ
  "\u0625": "i", // إ
  "\u0628": "b", // ب
  "\u067E": "p", // پ
  "\u062A": "t", // ت
  "\u0679": "t", // ٹ
  "\u062B": "s", // ث
  "\u062C": "j", // ج
  "\u0686": "ch", // چ
  "\u062D": "h", // ح
  "\u062E": "kh", // خ
  "\u062F": "d", // د
  "\u0688": "d", // ڈ
  "\u0630": "z", // ذ
  "\u0631": "r", // ر
  "\u0691": "r", // ڑ
  "\u0632": "z", // ز
  "\u0698": "zh", // ژ
  "\u0633": "s", // س
  "\u0634": "sh", // ش
  "\u0635": "s", // ص
  "\u0636": "z", // ض
  "\u0637": "t", // ط
  "\u0638": "z", // ظ
  "\u0639": "a", // ع
  "\u063A": "gh", // غ
  "\u0641": "f", // ف
  "\u0642": "q", // ق
  "\u06A9": "k", // ک
  "\u0643": "k", // ك
  "\u06AF": "g", // گ
  "\u0644": "l", // ل
  "\u0645": "m", // م
  "\u0646": "n", // ن
  "\u06BA": "n", // ں
  "\u0648": "o", // و
  "\u06C1": "h", // ہ
  "\u06BE": "h", // ھ
  "\u0621": "", // ء
  "\u06CC": "i", // ی
  "\u064A": "i", // ي
  "\u06D2": "e", // ے
  "\u0626": "i", // ئ
  "\u0624": "o", // ؤ
  "\u06D3": "e", // ۓ
  "\u06C3": "h", // ۃ
  "\u06C2": "e", // ۂ
  "\u0670": "a", // ٰ
  "\u064E": "a", // َ
  "\u0650": "i", // ِ
  "\u064F": "u", // ُ
  "\u064B": "an", // ً
  "\u064D": "in", // ٍ
  "\u064C": "un", // ٌ
  "\u0651": "", // ّ
  "\u0652": "", // ْ
  "\u0640": "", // ـ
};

/** High-frequency Urdu words where a purely character-level mapping reads badly. */
const URDU_WORDS: Record<string, string> = {
  "اسرائیل": "israel",
  "یعنی": "yani",
  "کہ": "ke",
  "پرو": "pro",
  "انڈیا": "india",
  "آدمی": "aadmi",
  "آکے": "aake",
  "آکر": "aakar",
  "بیٹھا": "baitha",
  "ہے": "hai",
  "اگر": "agar",
  "یہ": "ye",
  "بھی": "bhi",
  "ہوگا": "hoga",
  "کبھی": "kabhi",
  "ہوا": "hua",
  "اف": "if",
  "اٹ": "it",
  "ایور": "ever",
  "ہیپنس": "happens",
  "کر": "kar",
  "رہے": "rahe",
  "تھے": "the",
  "رہا": "raha",
  "رہی": "rahi",
  "میں": "mein",
  "کا": "ka",
  "کی": "ki",
  "کے": "ke",
  "کو": "ko",
  "سے": "se",
  "پر": "par",
  "نہیں": "nahin",
  "اور": "aur",
  "تو": "to",
  "جو": "jo",
  "وہ": "wo",
  "کیا": "kya",
  "کہاں": "kahan",
  "حال": "hal",
  "ہوں": "hoon",
  "نے": "ne",
  "نہ": "na",
  "آپ": "aap",
  "ہم": "hum",
  "تم": "tum",
  "چاہیے": "chahiye",
};

const transliterateUrdu = (word: string): string => {
  if (word in URDU_WORDS) return URDU_WORDS[word];
  let out = "";
  for (const ch of Array.from(word)) {
    out += URDU_CHARS[ch] ?? "";
  }
  return out;
};

/** Convert native-script runs in a transcript to Latin/Hinglish. Latin text is unchanged. */
export const toHinglishTranslit = (text: string): string => {
  if (!text) return text;
  if (!DEVANAGARI.test(text) && !URDU.test(text)) return text;
  let out = text;
  if (DEVANAGARI.test(out)) {
    out = out.replace(/[\u0900-\u097F]+/g, (word) => transliterateDevanagari(word));
  }
  if (URDU.test(out)) {
    out = out.replace(/[\u0600-\u06FF]+/g, (word) => transliterateUrdu(word));
  }
  return out;
};
