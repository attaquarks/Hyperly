//! Native overlay backdrop (platform adapter).
//!
//! The overlay windows are transparent; the shared frontend paints the tint,
//! gradients and rim, while this module asks the operating system to blur the
//! real desktop *behind* the window:
//!
//! - Windows 10 (1809+): `SetWindowCompositionAttribute` blur-behind (SWCA
//!   acrylic lags while dragging on Windows 10 1903+).
//! - Windows 11 (build 22523+): DWM `DWMSBT_TRANSIENTWINDOW` (Acrylic), which
//!   DWM composites on the GPU.
//! - macOS: `NSVisualEffectView` vibrancy (`HudWindow`).
//! - Linux (and anything else): unsupported; the transparent CSS glass stays.
//!
//! No desktop capture, JPEG encoding, IPC frames or WebGL run here. On
//! Windows the window region is rounded to match the CSS shape so the DWM
//! backdrop cannot leak into the transparent corners.

use serde::Serialize;
use tauri::WebviewWindow;

use crate::command_auth::require_command_window;

const MAX_RADIUS: u32 = 128;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OverlayBackdropCapabilities {
    pub blur: bool,
    pub material: &'static str,
}

/// Pick the smooth native blur path for a Windows build number.
/// `None` means the OS has no supported native backdrop.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn windows_backdrop_material(build: u32) -> Option<&'static str> {
    const WIN10_MIN_BUILD: u32 = 17763;
    const WIN11_DWM_BACKDROP_MIN_BUILD: u32 = 22523;
    if build >= WIN11_DWM_BACKDROP_MIN_BUILD {
        Some("acrylic")
    } else if build >= WIN10_MIN_BUILD {
        Some("blur")
    } else {
        None
    }
}

fn normalize_radius(radius: u32) -> u32 {
    radius.min(MAX_RADIUS)
}

pub fn capabilities() -> OverlayBackdropCapabilities {
    #[cfg(target_os = "windows")]
    {
        let build = windows_version::OsVersion::current().build;
        match windows_backdrop_material(build) {
            Some(material) => OverlayBackdropCapabilities {
                blur: true,
                material,
            },
            None => OverlayBackdropCapabilities {
                blur: false,
                material: "none",
            },
        }
    }
    #[cfg(target_os = "macos")]
    {
        OverlayBackdropCapabilities {
            blur: true,
            material: "vibrancy",
        }
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        OverlayBackdropCapabilities {
            blur: false,
            material: "none",
        }
    }
}

#[tauri::command]
pub fn get_overlay_backdrop_capabilities(
    window: WebviewWindow,
) -> Result<OverlayBackdropCapabilities, String> {
    require_command_window(&window, "get_overlay_backdrop_capabilities").map_err(|e| e.message)?;
    Ok(capabilities())
}

#[tauri::command]
pub fn set_overlay_backdrop(
    window: WebviewWindow,
    blur: bool,
    radius: u32,
) -> Result<OverlayBackdropCapabilities, String> {
    require_command_window(&window, "set_overlay_backdrop").map_err(|e| e.message)?;
    let caps = capabilities();
    let radius = normalize_radius(radius);
    apply_native_backdrop(&window, blur && caps.blur, &caps, radius);
    Ok(caps)
}

fn apply_native_backdrop(
    window: &WebviewWindow,
    blur: bool,
    caps: &OverlayBackdropCapabilities,
    radius: u32,
) {
    #[cfg(target_os = "windows")]
    apply_windows(window, blur, caps.material, radius);
    #[cfg(target_os = "macos")]
    {
        let _ = caps;
        apply_macos(window, blur, radius);
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = (window, blur, caps, radius);
    }
}

#[cfg(target_os = "windows")]
fn apply_windows(window: &WebviewWindow, blur: bool, material: &str, radius: u32) {
    use tauri::utils::config::WindowEffectsConfig;
    use tauri::window::{Color, Effect, EffectsBuilder};

    // Windows 10 SWCA blur needs a non-zero alpha to stay visible; alpha 1 is
    // imperceptible, the shared CSS layer owns the actual tint (opacity).
    const SWCA_TINT: Color = Color(10, 14, 24, 1);

    if blur {
        let builder = if material == "acrylic" {
            // Windows 11 DWM system backdrop ignores the color.
            EffectsBuilder::new().effect(Effect::Acrylic)
        } else {
            EffectsBuilder::new().effect(Effect::Blur).color(SWCA_TINT)
        };
        if let Err(error) = window.set_effects(Some(builder.build())) {
            eprintln!("Failed to apply native overlay backdrop: {error}");
        }
    } else if let Err(error) = window.set_effects(None::<WindowEffectsConfig>) {
        eprintln!("Failed to clear native overlay backdrop: {error}");
    }
    apply_windows_region(window, blur, radius);
}

#[cfg(target_os = "windows")]
fn apply_windows_region(window: &WebviewWindow, blur: bool, radius: u32) {
    use windows::Win32::Graphics::Gdi::{
        CreateRoundRectRgn, DeleteObject, SetWindowRgn, HGDIOBJ,
    };

    let hwnd = match window.hwnd() {
        Ok(hwnd) => hwnd.0 as usize,
        Err(error) => {
            eprintln!("Failed to read overlay HWND for rounded backdrop: {error}");
            return;
        }
    };
    let target = window.clone();
    let result = window.run_on_main_thread(move || {
        use windows::Win32::Foundation::HWND;
        let hwnd = HWND(hwnd as *mut core::ffi::c_void);
        // Read geometry on the owning thread so a just-queued resize (shape
        // switch) is already applied before the region is built.
        let scale = target.scale_factor().unwrap_or(1.0);
        let corner = ((radius as f64) * scale).round().max(0.0) as i32;
        // SAFETY: runs on the window's owning thread; the region created here
        // is owned by the OS after SetWindowRgn succeeds.
        unsafe {
            if blur && corner > 0 {
                let (width, height) = target
                    .outer_size()
                    .map(|size| (size.width as i32, size.height as i32))
                    .unwrap_or((0, 0));
                if width > 0 && height > 0 {
                    let region = CreateRoundRectRgn(0, 0, width + 1, height + 1, corner * 2, corner * 2);
                    // On failure the system did not take ownership; free it.
                    if SetWindowRgn(hwnd, Some(region), true) == 0 {
                        let _ = DeleteObject(HGDIOBJ(region.0));
                    }
                    return;
                }
            }
            let _ = SetWindowRgn(hwnd, None, true);
        }
    });
    if let Err(error) = result {
        eprintln!("Failed to schedule overlay window region update: {error}");
    }
}

#[cfg(target_os = "macos")]
fn apply_macos(window: &WebviewWindow, blur: bool, radius: u32) {
    use window_vibrancy::{
        apply_vibrancy, clear_vibrancy, NSVisualEffectMaterial, NSVisualEffectState,
    };

    let target = window.clone();
    let result = window.run_on_main_thread(move || {
        // window-vibrancy stacks a new NSVisualEffectView per apply and clears
        // only one, so always clear before re-applying (radius/shape changes).
        let _ = clear_vibrancy(&target);
        if blur {
            if let Err(error) = apply_vibrancy(
                &target,
                NSVisualEffectMaterial::HudWindow,
                Some(NSVisualEffectState::Active),
                Some(radius as f64),
            ) {
                eprintln!("Failed to apply macOS overlay vibrancy: {error}");
            }
        }
    });
    if let Err(error) = result {
        eprintln!("Failed to schedule macOS overlay vibrancy update: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_material_prefers_dwm_acrylic_on_win11_22h2() {
        assert_eq!(windows_backdrop_material(22523), Some("acrylic"));
        assert_eq!(windows_backdrop_material(26100), Some("acrylic"));
    }

    #[test]
    fn windows_material_uses_swca_blur_on_win10() {
        assert_eq!(windows_backdrop_material(19045), Some("blur"));
        assert_eq!(windows_backdrop_material(17763), Some("blur"));
        assert_eq!(windows_backdrop_material(22000), Some("blur"));
    }

    #[test]
    fn windows_material_is_none_before_win10_1809() {
        assert_eq!(windows_backdrop_material(17762), None);
        assert_eq!(windows_backdrop_material(0), None);
    }

    #[test]
    fn radius_is_clamped() {
        assert_eq!(normalize_radius(28), 28);
        assert_eq!(normalize_radius(128), 128);
        assert_eq!(normalize_radius(9999), 128);
    }
}
