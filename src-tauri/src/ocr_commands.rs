//! OCR01 slice 1: memory-only overlay-monitor capture + local OCR command.
//!
//! Privacy/stealth invariants:
//! - pixels stay in an in-memory `OcrImage` (no file, no temp file, no clipboard);
//! - the overlay window is never shown/hidden/focused and no extra window is
//!   created; the monitor is chosen from the overlay's current monitor;
//! - OCR is local only (Windows.Media.Ocr on Windows; Unavailable elsewhere).

use hyperly_core::ocr::{
    run_screen_ocr, OcrImage, OcrScanResult, ScreenOcrEngine, UnavailableOcrEngine,
};
use hyperly_core::{AppError, ErrorCode};
use tauri::WebviewWindow;
use xcap::Monitor;

#[cfg(windows)]
struct WindowsOcrEngine;

#[cfg(windows)]
impl ScreenOcrEngine for WindowsOcrEngine {
    fn name(&self) -> &'static str {
        "windows-media-ocr"
    }

    fn recognize(&self, image: &OcrImage) -> Result<String, AppError> {
        if image.width > i32::MAX as u32 || image.height > i32::MAX as u32 {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "OCR image dimensions exceed i32::MAX",
            ));
        }
        recognize_windows(image).map_err(|error| {
            AppError::new(
                ErrorCode::Unavailable,
                format!("Windows OCR is unavailable: {error}"),
            )
        })
    }
}

#[cfg(windows)]
fn recognize_windows(image: &OcrImage) -> windows::core::Result<String> {
    use windows::core::HSTRING;
    use windows::Globalization::Language;
    use windows::Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap};
    use windows::Media::Ocr::OcrEngine;
    use windows::Storage::Streams::DataWriter;

    // M32-1: the OCR command runs on a spawn_blocking thread that has no
    // COM/WinRT apartment yet. Initialize MTA on THIS thread before any WinRT
    // call; failure maps to ErrorCode::Unavailable via the caller.
    unsafe {
        windows::Win32::System::Com::CoInitializeEx(
            None,
            windows::Win32::System::Com::COINIT_MULTITHREADED,
        )
        .ok()?;
    }

    // Local Windows.Media.Ocr, English profile. A missing OCR engine or
    // language pack returns a WinRT error mapped to ErrorCode::Unavailable.
    let language = Language::CreateLanguage(&HSTRING::from("en-US"))?;
    let engine = OcrEngine::TryCreateFromLanguage(&language)?;

    // Windows.Media.Ocr wants Bgra8; convert RGBA -> BGRA in memory.
    let mut bgra = Vec::with_capacity(image.rgba.len());
    for px in image.rgba.chunks_exact(4) {
        bgra.push(px[2]);
        bgra.push(px[1]);
        bgra.push(px[0]);
        bgra.push(px[3]);
    }
    let writer = DataWriter::new()?;
    writer.WriteBytes(&bgra)?;
    let buffer = writer.DetachBuffer()?;
    let bitmap = SoftwareBitmap::CreateCopyFromBuffer(
        &buffer,
        BitmapPixelFormat::Bgra8,
        image.width as i32,
        image.height as i32,
    )?;

    let result = engine.RecognizeAsync(&bitmap)?.get()?;
    Ok(result.Text()?.to_string())
}

#[cfg(windows)]
fn platform_engine() -> Box<dyn ScreenOcrEngine> {
    Box::new(WindowsOcrEngine)
}

#[cfg(not(windows))]
fn platform_engine() -> Box<dyn ScreenOcrEngine> {
    Box::new(UnavailableOcrEngine::default())
}

/// Capture the monitor under the overlay, in memory only.
fn capture_monitor_image(target: Option<(i32, i32, u32, u32)>) -> Result<OcrImage, AppError> {
    let monitors = Monitor::all().map_err(|error| {
        AppError::new(
            ErrorCode::Unavailable,
            format!("Failed to enumerate monitors: {error}"),
        )
    })?;
    if monitors.is_empty() {
        return Err(AppError::new(ErrorCode::Unavailable, "No monitors found"));
    }

    let chosen = match target {
        Some((x, y, width, height)) => {
            let target_left = x as i64;
            let target_top = y as i64;
            let target_right = target_left + width as i64;
            let target_bottom = target_top + height as i64;
            monitors
                .iter()
                .max_by_key(|monitor| {
                    let left = monitor.x() as i64;
                    let top = monitor.y() as i64;
                    let right = left + monitor.width() as i64;
                    let bottom = top + monitor.height() as i64;
                    let overlap_w = (target_right.min(right) - target_left.max(left)).max(0);
                    let overlap_h = (target_bottom.min(bottom) - target_top.max(top)).max(0);
                    overlap_w * overlap_h
                })
                .unwrap_or(&monitors[0])
        }
        None => &monitors[0],
    };

    let image = chosen.capture_image().map_err(|error| {
        AppError::new(
            ErrorCode::Unavailable,
            format!("Screen capture failed: {error}"),
        )
    })?;
    let (width, height) = image.dimensions();
    Ok(OcrImage {
        width,
        height,
        rgba: image.into_raw(),
    })
}

/// OCR the monitor under the overlay. Memory only: no file, clipboard, focus
/// change, or visible window; never touches stealth/WDA_EXCLUDEFROMCAPTURE.
#[tauri::command]
pub async fn ocr_scan_screen(window: WebviewWindow) -> Result<OcrScanResult, AppError> {
    crate::command_auth::require_command_window(&window, "ocr_scan_screen")?;

    let target = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten())
        .map(|monitor| {
            let position = monitor.position();
            let size = monitor.size();
            (position.x, position.y, size.width, size.height)
        });

    let image = tauri::async_runtime::spawn_blocking(move || capture_monitor_image(target))
        .await
        .map_err(|error| {
            AppError::new(
                ErrorCode::Internal,
                format!("OCR capture task failed: {error}"),
            )
        })??;

    tauri::async_runtime::spawn_blocking(move || {
        let engine = platform_engine();
        run_screen_ocr(engine.as_ref(), &image)
    })
    .await
    .map_err(|error| AppError::new(ErrorCode::Internal, format!("OCR task failed: {error}")))?
}
