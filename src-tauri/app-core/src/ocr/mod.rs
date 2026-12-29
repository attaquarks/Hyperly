//! Screen-OCR core (OCR01 slice 1).
//!
//! An injectable [`ScreenOcrEngine`] owns the actual OCR call so unit tests run
//! with a deterministic fake and the Windows implementation can be swapped or
//! tested without a screen/language pack. The core never touches the
//! filesystem, clipboard, windows or focus state.

use serde::{Deserialize, Serialize};

use crate::{AppError, ErrorCode};

/// In-memory RGBA image handed to the OCR engine (never written to disk).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OcrImage {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

/// Typed OCR result returned to the UI/command layer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrScanResult {
    pub text: String,
    pub width: u32,
    pub height: u32,
    pub line_count: u32,
    pub engine: String,
}

/// Injectable local OCR engine. Implementations must not use network/cloud
/// services; failures are typed `AppError`s (OCR01 requires `Unavailable` when
/// the OS engine/language pack cannot be created).
pub trait ScreenOcrEngine: Send + Sync {
    /// Short stable engine id recorded in the result metadata.
    fn name(&self) -> &'static str {
        "custom"
    }

    fn recognize(&self, image: &OcrImage) -> Result<String, AppError>;
}

/// Validate the image and run the supplied engine, returning text + metadata.
///
/// A blank OCR result is A valid result (`text: ""`, `lineCount: 0`) — not an
/// error; engine unavailability is propagated as a typed `AppError`.
pub fn run_screen_ocr(
    engine: &dyn ScreenOcrEngine,
    image: &OcrImage,
) -> Result<OcrScanResult, AppError> {
    if image.width == 0 || image.height == 0 {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "OCR image has zero width or height",
        ));
    }
    if image.width > i32::MAX as u32 || image.height > i32::MAX as u32 {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            "OCR image dimensions exceed i32::MAX",
        ));
    }
    let expected = (image.width as usize)
        .checked_mul(image.height as usize)
        .and_then(|pixels| pixels.checked_mul(4))
        .ok_or_else(|| AppError::new(ErrorCode::InvalidInput, "OCR image dimensions overflow"))?;
    if image.rgba.len() != expected {
        return Err(AppError::new(
            ErrorCode::InvalidInput,
            format!(
                "OCR image buffer has {} bytes; expected {} for {}x{} RGBA",
                image.rgba.len(),
                expected,
                image.width,
                image.height
            ),
        ));
    }

    let raw_text = engine.recognize(image)?;
    let text = raw_text.trim().to_string();
    let line_count = if text.is_empty() {
        0
    } else {
        text.lines().filter(|line| !line.trim().is_empty()).count() as u32
    };

    Ok(OcrScanResult {
        text,
        width: image.width,
        height: image.height,
        line_count,
        engine: engine.name().to_string(),
    })
}

/// True when a BCP-47 language tag is an English OCR recognizer language
/// (`en` or `en-*`). OCR01 v1 is local English OCR only; never fall back to a
/// non-English profile language.
pub fn is_english_ocr_language_tag(tag: &str) -> bool {
    let tag = tag.trim();
    tag.eq_ignore_ascii_case("en")
        || tag
            .as_bytes()
            .get(..3)
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case(b"en-"))
}

/// Fallback engine used on non-Windows builds (and available to tests).
pub struct UnavailableOcrEngine {
    pub reason: &'static str,
}

impl Default for UnavailableOcrEngine {
    fn default() -> Self {
        Self {
            reason: "Screen OCR is only available on Windows in this build",
        }
    }
}

impl ScreenOcrEngine for UnavailableOcrEngine {
    fn name(&self) -> &'static str {
        "unavailable"
    }

    fn recognize(&self, _image: &OcrImage) -> Result<String, AppError> {
        Err(AppError::new(ErrorCode::Unavailable, self.reason))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    struct FakeEngine {
        text: Result<String, AppError>,
    }

    impl ScreenOcrEngine for FakeEngine {
        fn name(&self) -> &'static str {
            "fake-ocr"
        }

        fn recognize(&self, _image: &OcrImage) -> Result<String, AppError> {
            self.text.clone()
        }
    }

    fn image(width: u32, height: u32) -> OcrImage {
        OcrImage {
            width,
            height,
            rgba: vec![128; (width * height * 4) as usize],
        }
    }

    #[test]
    fn fake_engine_returns_text_and_metadata() {
        let engine = FakeEngine {
            text: Ok("  Hello from screen\nsecond line  ".into()),
        };
        let result = run_screen_ocr(&engine, &image(480, 360)).unwrap();
        assert_eq!(result.text, "Hello from screen\nsecond line");
        assert_eq!(result.width, 480);
        assert_eq!(result.height, 360);
        assert_eq!(result.line_count, 2);
        assert_eq!(result.engine, "fake-ocr");
    }

    #[test]
    fn blank_result_is_valid_and_not_an_error() {
        let engine = FakeEngine {
            text: Ok("  \n \n".into()),
        };
        let result = run_screen_ocr(&engine, &image(100, 100)).unwrap();
        assert_eq!(result.text, "");
        assert_eq!(result.line_count, 0);
    }

    #[test]
    fn unavailable_engine_returns_typed_error() {
        let engine = UnavailableOcrEngine::default();
        let error = run_screen_ocr(&engine, &image(64, 64)).unwrap_err();
        assert_eq!(error.code, ErrorCode::Unavailable);

        let fake_error = FakeEngine {
            text: Err(AppError::new(
                ErrorCode::Unavailable,
                "no OCR language pack",
            )),
        };
        let error = run_screen_ocr(&fake_error, &image(64, 64)).unwrap_err();
        assert_eq!(error.code, ErrorCode::Unavailable);
    }

    #[test]
    fn invalid_image_dimensions_are_rejected_before_the_engine() {
        let engine = FakeEngine {
            text: Ok("should not be called".into()),
        };
        assert_eq!(
            run_screen_ocr(&engine, &image(0, 10)).unwrap_err().code,
            ErrorCode::InvalidInput
        );
        let wrong_buffer = OcrImage {
            width: 10,
            height: 10,
            rgba: vec![0; 16],
        };
        assert_eq!(
            run_screen_ocr(&engine, &wrong_buffer).unwrap_err().code,
            ErrorCode::InvalidInput
        );
        let too_wide = OcrImage {
            width: i32::MAX as u32 + 1,
            height: 1,
            rgba: Vec::new(),
        };
        assert_eq!(
            run_screen_ocr(&engine, &too_wide).unwrap_err().code,
            ErrorCode::InvalidInput
        );
    }

    #[test]
    fn english_ocr_language_tags_are_restricted_to_english() {
        for tag in ["en", "en-US", "en-GB", "EN-gb", " en-AU "] {
            assert!(is_english_ocr_language_tag(tag), "{tag} should be English");
        }
        for tag in ["", "eng", "fr-FR", "de-DE", "en_US", "ja-JP"] {
            assert!(
                !is_english_ocr_language_tag(tag),
                "{tag} must not be treated as English"
            );
        }
    }

    #[test]
    fn ocr_leaves_no_temp_files_in_the_work_directory() {
        static COUNTER: AtomicU64 = AtomicU64::new(1);
        let dir: PathBuf = std::env::temp_dir().join(format!(
            "hyperly-ocr-privacy-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let engine = FakeEngine {
            text: Ok("screen text".into()),
        };
        let result = run_screen_ocr(&engine, &image(32, 32)).unwrap();
        assert_eq!(result.text, "screen text");

        let entries: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(Result::ok)
            .collect();
        assert!(
            entries.is_empty(),
            "OCR core must not create temp files/screenshots: {entries:?}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
