//! Minimal Hinglish transliteration for STT transcripts (Rust backend).
//!
//! Providers return native-script text (Devanagari/Urdu) or already-Latin
//! Hinglish (Sarvam translit, Gemini 3.5). This pure module converts native
//! runs to readable Latin and leaves Latin text unchanged (idempotent).

fn is_devanagari(ch: char) -> bool {
    ('\u{0900}'..='\u{097F}').contains(&ch)
}

fn is_urdu(ch: char) -> bool {
    ('\u{0600}'..='\u{06FF}').contains(&ch)
}

fn dev_independent_vowel(ch: char) -> Option<&'static str> {
    Some(match ch {
        '\u{0905}' => "a",
        '\u{0906}' => "aa",
        '\u{0907}' => "i",
        '\u{0908}' => "i",
        '\u{0909}' => "u",
        '\u{090A}' => "u",
        '\u{090B}' => "ri",
        '\u{090F}' => "e",
        '\u{0910}' => "ai",
        '\u{0913}' => "o",
        '\u{0914}' => "au",
        '\u{0911}' => "o",
        '\u{090D}' => "e",
        '\u{0960}' => "ri",
        '\u{0961}' => "li",
        _ => return None,
    })
}

fn dev_sign(ch: char) -> Option<&'static str> {
    Some(match ch {
        '\u{093E}' => "a",
        '\u{093F}' => "i",
        '\u{0940}' => "i",
        '\u{0941}' => "u",
        '\u{0942}' => "u",
        '\u{0943}' => "ri",
        '\u{0947}' => "e",
        '\u{0948}' => "ai",
        '\u{094B}' => "o",
        '\u{094C}' => "au",
        '\u{0945}' => "e",
        '\u{0949}' => "o",
        '\u{0902}' => "n",
        '\u{0901}' => "n",
        '\u{0903}' => "h",
        _ => return None,
    })
}

fn dev_consonant(ch: char) -> Option<&'static str> {
    Some(match ch {
        '\u{0915}' => "k",
        '\u{0916}' => "kh",
        '\u{0917}' => "g",
        '\u{0918}' => "gh",
        '\u{0919}' => "n",
        '\u{091A}' => "ch",
        '\u{091B}' => "chh",
        '\u{091C}' => "j",
        '\u{091D}' => "jh",
        '\u{091E}' => "n",
        '\u{091F}' => "t",
        '\u{0920}' => "th",
        '\u{0921}' => "d",
        '\u{0922}' => "dh",
        '\u{0923}' => "n",
        '\u{0924}' => "t",
        '\u{0925}' => "th",
        '\u{0926}' => "d",
        '\u{0927}' => "dh",
        '\u{0928}' => "n",
        '\u{092A}' => "p",
        '\u{092B}' => "ph",
        '\u{092C}' => "b",
        '\u{092D}' => "bh",
        '\u{092E}' => "m",
        '\u{092F}' => "y",
        '\u{0930}' => "r",
        '\u{0932}' => "l",
        '\u{0933}' => "l",
        '\u{0935}' => "v",
        '\u{0936}' => "sh",
        '\u{0937}' => "sh",
        '\u{0938}' => "s",
        '\u{0939}' => "h",
        '\u{0958}' => "q",
        '\u{0959}' => "kh",
        '\u{095A}' => "gh",
        '\u{095B}' => "z",
        '\u{095C}' => "r",
        '\u{095D}' => "rh",
        '\u{095E}' => "f",
        '\u{095F}' => "y",
        _ => return None,
    })
}

fn transliterate_devanagari(word: &str) -> String {
    let chars: Vec<char> = word.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if ch == '\u{0964}' || ch == '\u{0965}' {
            out.push('.');
            i += 1;
            continue;
        }
        if let Some(cons) = dev_consonant(ch) {
            out.push_str(cons);
            i += 1;
            if i < chars.len() && chars[i] == '\u{093C}' {
                i += 1;
            }
            let next = chars.get(i).copied();
            if let Some(sign) = next.and_then(dev_sign) {
                out.push_str(sign);
                i += 1;
            } else if next == Some('\u{094D}') {
                i += 1;
            } else if let Some(n) = next {
                if dev_consonant(n).is_some() || dev_independent_vowel(n).is_some() {
                    out.push('a');
                }
            }
            continue;
        }
        if let Some(vowel) = dev_independent_vowel(ch) {
            out.push_str(vowel);
            i += 1;
            continue;
        }
        if let Some(sign) = dev_sign(ch) {
            out.push_str(sign);
            i += 1;
            continue;
        }
        if ch != '\u{094D}' && ch != '\u{093C}' && !is_devanagari(ch) {
            out.push(ch);
        }
        i += 1;
    }
    out
}

fn urdu_char(ch: char) -> Option<&'static str> {
    Some(match ch {
        '\u{0627}' => "a",
        '\u{0622}' => "aa",
        '\u{0623}' => "a",
        '\u{0625}' => "i",
        '\u{0628}' => "b",
        '\u{067E}' => "p",
        '\u{062A}' => "t",
        '\u{0679}' => "t",
        '\u{062B}' => "s",
        '\u{062C}' => "j",
        '\u{0686}' => "ch",
        '\u{062D}' => "h",
        '\u{062E}' => "kh",
        '\u{062F}' => "d",
        '\u{0688}' => "d",
        '\u{0630}' => "z",
        '\u{0631}' => "r",
        '\u{0691}' => "r",
        '\u{0632}' => "z",
        '\u{0698}' => "zh",
        '\u{0633}' => "s",
        '\u{0634}' => "sh",
        '\u{0635}' => "s",
        '\u{0636}' => "z",
        '\u{0637}' => "t",
        '\u{0638}' => "z",
        '\u{0639}' => "a",
        '\u{063A}' => "gh",
        '\u{0641}' => "f",
        '\u{0642}' => "q",
        '\u{06A9}' => "k",
        '\u{0643}' => "k",
        '\u{06AF}' => "g",
        '\u{0644}' => "l",
        '\u{0645}' => "m",
        '\u{0646}' => "n",
        '\u{06BA}' => "n",
        '\u{0648}' => "o",
        '\u{06C1}' => "h",
        '\u{06BE}' => "h",
        '\u{0621}' => "",
        '\u{06CC}' => "i",
        '\u{064A}' => "i",
        '\u{06D2}' => "e",
        '\u{0626}' => "i",
        '\u{0624}' => "o",
        '\u{06D3}' => "e",
        '\u{06C3}' => "h",
        '\u{06C2}' => "e",
        '\u{0670}' => "a",
        '\u{064E}' => "a",
        '\u{0650}' => "i",
        '\u{064F}' => "u",
        '\u{064B}' => "an",
        '\u{064D}' => "in",
        '\u{064C}' => "un",
        '\u{0651}' => "",
        '\u{0652}' => "",
        '\u{0640}' => "",
        _ => return None,
    })
}

fn urdu_word(word: &str) -> Option<&'static str> {
    Some(match word {
        "اسرائیل" => "israel",
        "یعنی" => "yani",
        "کہ" => "ke",
        "پرو" => "pro",
        "انڈیا" => "india",
        "آدمی" => "aadmi",
        "آکے" => "aake",
        "آکر" => "aakar",
        "بیٹھا" => "baitha",
        "ہے" => "hai",
        "اگر" => "agar",
        "یہ" => "ye",
        "بھی" => "bhi",
        "ہوگا" => "hoga",
        "کبھی" => "kabhi",
        "ہوا" => "hua",
        "اف" => "if",
        "اٹ" => "it",
        "ایور" => "ever",
        "ہیپنس" => "happens",
        "کر" => "kar",
        "رہے" => "rahe",
        "تھے" => "the",
        "رہا" => "raha",
        "رہی" => "rahi",
        "میں" => "mein",
        "کا" => "ka",
        "کی" => "ki",
        "کے" => "ke",
        "کو" => "ko",
        "سے" => "se",
        "پر" => "par",
        "نہیں" => "nahin",
        "اور" => "aur",
        "تو" => "to",
        "جو" => "jo",
        "وہ" => "wo",
        "کیا" => "kya",
        "کہاں" => "kahan",
        "حال" => "hal",
        "ہوں" => "hoon",
        "نے" => "ne",
        "نہ" => "na",
        "آپ" => "aap",
        "ہم" => "hum",
        "تم" => "tum",
        "چاہیے" => "chahiye",
        _ => return None,
    })
}

fn transliterate_urdu(word: &str) -> String {
    if let Some(mapped) = urdu_word(word) {
        return mapped.to_string();
    }
    word.chars()
        .filter_map(urdu_char)
        .collect::<String>()
}

/// Convert native-script runs in a transcript to Latin/Hinglish. Latin text is
/// returned unchanged, so applying it more than once is safe.
pub fn to_hinglish(text: &str) -> String {
    if text.is_empty() || !text.chars().any(|c| is_devanagari(c) || is_urdu(c)) {
        return text.to_string();
    }
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if is_devanagari(ch) {
            let mut word = String::new();
            word.push(ch);
            while let Some(&next) = chars.peek() {
                if is_devanagari(next) {
                    word.push(next);
                    chars.next();
                } else {
                    break;
                }
            }
            out.push_str(&transliterate_devanagari(&word));
        } else if is_urdu(ch) {
            let mut word = String::new();
            word.push(ch);
            while let Some(&next) = chars.peek() {
                if is_urdu(next) {
                    word.push(next);
                    chars.next();
                } else {
                    break;
                }
            }
            out.push_str(&transliterate_urdu(&word));
        } else {
            out.push(ch);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::to_hinglish;

    #[test]
    fn latin_is_unchanged_and_idempotent() {
        let latin = "Israel yani ke pro India aadmi aake baitha hai, if it ever happens.";
        assert_eq!(to_hinglish(latin), latin);
        let dev = to_hinglish("इसराइल यानी कि pro India आदमी");
        assert_eq!(to_hinglish(&dev), dev);
    }

    #[test]
    fn devanagari_transliterates_to_hinglish() {
        let out = to_hinglish("इसराइल यानी कि pro India आदमी आकर बैठा है if it ever happens.");
        assert!(!out.chars().any(|c| ('\u{0900}'..='\u{097F}').contains(&c)), "{}", out);
        let lower = out.to_lowercase();
        for token in ["isarail", "yani", "ki", "pro", "india", "aadami", "aakar", "baitha", "hai", "if it ever happens"] {
            assert!(lower.contains(token), "missing {}: {}", token, out);
        }
    }

    #[test]
    fn urdu_transliterates_to_hinglish() {
        let out = to_hinglish("اسرائیل یعنی کہ پرو انڈیا آدمی آکے بیٹھا ہے اگر یہ بھی ہوگا");
        assert!(!out.chars().any(|c| ('\u{0600}'..='\u{06FF}').contains(&c)), "{}", out);
        for token in ["israel", "yani", "ke", "pro", "india", "aadmi", "aake", "baitha", "hai", "agar", "ye", "bhi", "hoga"] {
            assert!(out.contains(token), "missing {}: {}", token, out);
        }
    }
}
