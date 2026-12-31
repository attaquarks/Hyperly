use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use base64::Engine as _;
use once_cell::sync::Lazy;
use tauri::{AppHandle, Emitter, Manager};

use crate::command_auth::require_command_window;

const FRAME_INTERVAL: Duration = Duration::from_millis(100);
const JPEG_QUALITY: u8 = 75;
const SAMPLE_STEP_PIXELS: usize = 16;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct CaptureRect {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

#[derive(Default)]
struct BackdropState {
    running: bool,
    /// Active window labels mapped to the checksum of their last emitted frame
    /// (`None` forces the first frame).
    windows: HashMap<String, Option<u64>>,
}

static STATE: Lazy<Mutex<BackdropState>> = Lazy::new(|| Mutex::new(BackdropState::default()));

fn lock_state() -> std::sync::MutexGuard<'static, BackdropState> {
    STATE.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Intersect `rect` with the virtual screen bounds; `None` when empty.
fn clamp_rect(rect: CaptureRect, screen: CaptureRect) -> Option<CaptureRect> {
    let left = i64::from(rect.x).max(i64::from(screen.x));
    let top = i64::from(rect.y).max(i64::from(screen.y));
    let right = (i64::from(rect.x) + i64::from(rect.width))
        .min(i64::from(screen.x) + i64::from(screen.width));
    let bottom = (i64::from(rect.y) + i64::from(rect.height))
        .min(i64::from(screen.y) + i64::from(screen.height));
    if right <= left || bottom <= top {
        return None;
    }
    Some(CaptureRect {
        x: left as i32,
        y: top as i32,
        width: (right - left) as u32,
        height: (bottom - top) as u32,
    })
}

fn subsampled_checksum(bgra: &[u8], width: u32, height: u32) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in width.to_le_bytes().into_iter().chain(height.to_le_bytes()) {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    for pixel in bgra.chunks_exact(4).step_by(SAMPLE_STEP_PIXELS) {
        for &byte in pixel {
            hash ^= u64::from(byte);
            hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
        }
    }
    hash
}

fn should_emit(previous: Option<u64>, current: u64) -> bool {
    previous != Some(current)
}

#[tauri::command]
pub fn start_overlay_backdrop(window: tauri::WebviewWindow, app: AppHandle) -> Result<(), String> {
    require_command_window(&window, "start_overlay_backdrop").map_err(|e| e.message)?;
    let label = window.label().to_string();
    let mut state = lock_state();
    state.windows.entry(label).or_insert(None);
    if state.running {
        return Ok(());
    }
    state.running = true;
    drop(state);
    let spawned = std::thread::Builder::new()
        .name("overlay-backdrop".to_string())
        .spawn(move || capture_loop(app));
    if spawned.is_err() {
        lock_state().running = false;
        return Err("failed to start overlay backdrop capture thread".to_string());
    }
    Ok(())
}

#[tauri::command]
pub fn stop_overlay_backdrop(window: tauri::WebviewWindow, _app: AppHandle) -> Result<(), String> {
    require_command_window(&window, "stop_overlay_backdrop").map_err(|e| e.message)?;
    lock_state().windows.remove(window.label());
    Ok(())
}

fn capture_loop(app: AppHandle) {
    loop {
        let targets: Vec<(String, Option<u64>)> = {
            let mut state = lock_state();
            if state.windows.is_empty() {
                state.running = false;
                return;
            }
            state
                .windows
                .iter()
                .map(|(label, checksum)| (label.clone(), *checksum))
                .collect()
        };
        let cycle_start = Instant::now();
        for (label, previous) in targets {
            if let Some((checksum, base64_frame)) = capture_frame(&app, &label, previous) {
                let mut state = lock_state();
                if let Some(slot) = state.windows.get_mut(&label) {
                    *slot = Some(checksum);
                    let _ = app.emit_to(label.as_str(), "overlay-backdrop-frame", base64_frame);
                }
            }
        }
        if let Some(remaining) = FRAME_INTERVAL.checked_sub(cycle_start.elapsed()) {
            std::thread::sleep(remaining);
        }
    }
}

fn capture_frame(app: &AppHandle, label: &str, previous: Option<u64>) -> Option<(u64, String)> {
    let window = app.get_webview_window(label)?;
    if !window.is_visible().unwrap_or(false) || window.is_minimized().unwrap_or(false) {
        return None;
    }
    let position = window.outer_position().ok()?;
    let size = window.outer_size().ok()?;
    let rect = clamp_rect(
        CaptureRect {
            x: position.x,
            y: position.y,
            width: size.width,
            height: size.height,
        },
        virtual_screen_rect()?,
    )?;
    let bgra = capture_bgra(rect)?;
    let checksum = subsampled_checksum(&bgra, rect.width, rect.height);
    if !should_emit(previous, checksum) {
        return None;
    }
    let jpeg = encode_jpeg(&bgra, rect.width, rect.height)?;
    Some((checksum, base64::engine::general_purpose::STANDARD.encode(jpeg)))
}

#[cfg(target_os = "windows")]
fn virtual_screen_rect() -> Option<CaptureRect> {
    use windows::Win32::UI::WindowsAndMessaging::{
        GetSystemMetrics, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN,
        SM_YVIRTUALSCREEN,
    };
    let width = unsafe { GetSystemMetrics(SM_CXVIRTUALSCREEN) };
    let height = unsafe { GetSystemMetrics(SM_CYVIRTUALSCREEN) };
    if width <= 0 || height <= 0 {
        return None;
    }
    Some(CaptureRect {
        x: unsafe { GetSystemMetrics(SM_XVIRTUALSCREEN) },
        y: unsafe { GetSystemMetrics(SM_YVIRTUALSCREEN) },
        width: width as u32,
        height: height as u32,
    })
}

#[cfg(not(target_os = "windows"))]
fn virtual_screen_rect() -> Option<CaptureRect> {
    None
}

#[cfg(target_os = "windows")]
fn capture_bgra(rect: CaptureRect) -> Option<Vec<u8>> {
    use windows::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GetDC, ReleaseDC,
        SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HGDIOBJ, SRCCOPY,
    };
    let width = i32::try_from(rect.width).ok()?;
    let height = i32::try_from(rect.height).ok()?;
    if width <= 0 || height <= 0 {
        return None;
    }
    unsafe {
        let screen_dc = GetDC(None);
        if screen_dc.is_invalid() {
            return None;
        }
        let mem_dc = CreateCompatibleDC(Some(screen_dc));
        if mem_dc.is_invalid() {
            ReleaseDC(None, screen_dc);
            return None;
        }
        let bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            bmiColors: Default::default(),
        };
        let mut bits: *mut core::ffi::c_void = std::ptr::null_mut();
        let bitmap =
            match CreateDIBSection(Some(screen_dc), &bmi, DIB_RGB_COLORS, &mut bits, None, 0) {
                Ok(bitmap) => bitmap,
                Err(_) => {
                    let _ = DeleteDC(mem_dc);
                    ReleaseDC(None, screen_dc);
                    return None;
                }
            };
        let previous = SelectObject(mem_dc, HGDIOBJ(bitmap.0));
        let blt = BitBlt(
            mem_dc,
            0,
            0,
            width,
            height,
            Some(screen_dc),
            rect.x,
            rect.y,
            SRCCOPY,
        );
        let result = if blt.is_ok() && !bits.is_null() {
            let len = rect.width as usize * rect.height as usize * 4;
            Some(std::slice::from_raw_parts(bits as *const u8, len).to_vec())
        } else {
            None
        };
        SelectObject(mem_dc, previous);
        let _ = DeleteObject(HGDIOBJ(bitmap.0));
        let _ = DeleteDC(mem_dc);
        ReleaseDC(None, screen_dc);
        result
    }
}

#[cfg(not(target_os = "windows"))]
fn capture_bgra(_rect: CaptureRect) -> Option<Vec<u8>> {
    None
}

#[cfg(target_os = "windows")]
fn encode_jpeg(bgra: &[u8], width: u32, height: u32) -> Option<Vec<u8>> {
    use image::codecs::jpeg::JpegEncoder;
    use image::ExtendedColorType;
    let mut rgb = Vec::with_capacity(bgra.len() / 4 * 3);
    for pixel in bgra.chunks_exact(4) {
        rgb.extend_from_slice(&[pixel[2], pixel[1], pixel[0]]);
    }
    let mut jpeg = Vec::new();
    JpegEncoder::new_with_quality(&mut jpeg, JPEG_QUALITY)
        .encode(&rgb, width, height, ExtendedColorType::Rgb8)
        .ok()?;
    Some(jpeg)
}

#[cfg(not(target_os = "windows"))]
fn encode_jpeg(_bgra: &[u8], _width: u32, _height: u32) -> Option<Vec<u8>> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCREEN: CaptureRect = CaptureRect {
        x: -1920,
        y: 0,
        width: 3840,
        height: 1080,
    };

    #[test]
    fn clamp_rect_keeps_rect_inside_screen() {
        let rect = CaptureRect {
            x: 100,
            y: 50,
            width: 760,
            height: 560,
        };
        assert_eq!(clamp_rect(rect, SCREEN), Some(rect));
    }

    #[test]
    fn clamp_rect_clips_to_screen_edges() {
        let rect = CaptureRect {
            x: -2000,
            y: -20,
            width: 400,
            height: 200,
        };
        assert_eq!(
            clamp_rect(rect, SCREEN),
            Some(CaptureRect {
                x: -1920,
                y: 0,
                width: 320,
                height: 180,
            })
        );
        let right = CaptureRect {
            x: 1800,
            y: 1000,
            width: 500,
            height: 500,
        };
        assert_eq!(
            clamp_rect(right, SCREEN),
            Some(CaptureRect {
                x: 1800,
                y: 1000,
                width: 120,
                height: 80,
            })
        );
    }

    #[test]
    fn clamp_rect_rejects_rects_outside_or_empty() {
        let outside = CaptureRect {
            x: 5000,
            y: 0,
            width: 100,
            height: 100,
        };
        assert_eq!(clamp_rect(outside, SCREEN), None);
        let empty = CaptureRect {
            x: 0,
            y: 0,
            width: 0,
            height: 100,
        };
        assert_eq!(clamp_rect(empty, SCREEN), None);
    }

    #[test]
    fn checksum_detects_sampled_pixel_change() {
        let mut frame = vec![0u8; 32 * 4 * 4];
        let before = subsampled_checksum(&frame, 8, 4);
        frame[0] = 255;
        assert_ne!(subsampled_checksum(&frame, 8, 4), before);
    }

    #[test]
    fn checksum_ignores_unsampled_pixel_change() {
        let mut frame = vec![0u8; 32 * 4 * 4];
        let before = subsampled_checksum(&frame, 8, 4);
        frame[4] = 255;
        assert_eq!(subsampled_checksum(&frame, 8, 4), before);
    }

    #[test]
    fn checksum_depends_on_dimensions() {
        let frame = vec![0u8; 32 * 4 * 4];
        assert_ne!(
            subsampled_checksum(&frame, 8, 4),
            subsampled_checksum(&frame, 4, 8)
        );
    }

    #[test]
    fn first_frame_emits_and_unchanged_frame_skips() {
        let checksum = 42;
        assert!(should_emit(None, checksum));
        assert!(!should_emit(Some(checksum), checksum));
        assert!(should_emit(Some(checksum), 43));
    }
}
