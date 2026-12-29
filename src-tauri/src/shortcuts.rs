use crate::command_auth::require_command_window;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};
use tokio::time::{sleep, Duration};

use crate::window;

#[cfg(target_os = "macos")]
use tauri_nspanel::ManagerExt;

use crate::window::show_dashboard_window;
// State for window visibility
pub struct WindowVisibility {
    #[allow(dead_code)]
    pub is_hidden: Mutex<bool>,
}

// State for registered shortcuts
pub struct RegisteredShortcuts {
    pub shortcuts: Mutex<HashMap<String, String>>, // action_id -> shortcut_key
}

impl Default for RegisteredShortcuts {
    fn default() -> Self {
        RegisteredShortcuts {
            shortcuts: Mutex::new(HashMap::new()),
        }
    }
}

pub(crate) type MoveWindowTask = Arc<AtomicBool>;

pub(crate) struct MoveWindowState {
    tasks: Mutex<HashMap<String, MoveWindowTask>>,
}

impl Default for MoveWindowState {
    fn default() -> Self {
        MoveWindowState {
            tasks: Mutex::new(HashMap::new()),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShortcutBinding {
    pub action: String,
    pub key: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShortcutsConfig {
    pub bindings: HashMap<String, ShortcutBinding>,
}

/// Initialize global shortcuts for the application
pub fn setup_global_shortcuts<R: Runtime>(
    app: &AppHandle<R>,
) -> Result<(), Box<dyn std::error::Error>> {
    // Bind hide/show before the webview mounts. If React never reaches
    // `update_shortcuts`, Ctrl+\ still works and a transparent skip-taskbar
    // window is not a dead process with no way to surface it.
    let default_toggle = if cfg!(target_os = "macos") {
        "cmd+backslash"
    } else {
        "ctrl+backslash"
    };

    match default_toggle.parse::<Shortcut>() {
        Ok(shortcut) => match app.global_shortcut().register(shortcut) {
            Ok(_) => {
                let state = app.state::<RegisteredShortcuts>();
                let mut registered = match state.shortcuts.lock() {
                    Ok(guard) => guard,
                    Err(poisoned) => {
                        eprintln!("Mutex poisoned in setup, recovering...");
                        poisoned.into_inner()
                    }
                };
                registered.insert("toggle_window".to_string(), default_toggle.to_string());
                eprintln!(
                    "Registered default toggle_window shortcut: {}",
                    default_toggle
                );
            }
            Err(e) => {
                eprintln!(
                    "Failed to register default toggle_window shortcut {}: {}",
                    default_toggle, e
                );
            }
        },
        Err(e) => {
            eprintln!(
                "Invalid default toggle shortcut '{}': {}",
                default_toggle, e
            );
        }
    }

    eprintln!("Global shortcuts initialized; frontend config may replace these bindings");

    Ok(())
}

/// Handle shortcut action based on action_id
pub fn handle_shortcut_action<R: Runtime>(app: &AppHandle<R>, action_id: &str) {
    match action_id {
        "toggle_dashboard" => handle_toggle_dashboard(app),
        "toggle_window" => handle_toggle_window(app),
        "focus_input" => handle_focus_input(app),
        "move_window_up" => handle_move_window(app, "up"),
        "move_window_down" => handle_move_window(app, "down"),
        "move_window_left" => handle_move_window(app, "left"),
        "move_window_right" => handle_move_window(app, "right"),
        "audio_recording" => handle_audio_shortcut(app),
        "screenshot" => handle_screenshot_shortcut(app),
        "screen_ocr" => handle_screen_ocr_shortcut(app),
        "system_audio" => handle_system_audio_shortcut(app),
        custom_action => {
            // Emit custom action event for frontend to handle
            if let Some(window) = app.get_webview_window("main") {
                if let Err(e) = window.emit(
                    "custom-shortcut-triggered",
                    json!({ "action": custom_action }),
                ) {
                    eprintln!("Failed to emit custom shortcut event: {}", e);
                }
            }
        }
    }
}

pub fn start_move_window<R: Runtime>(app: &AppHandle<R>, direction: &str) {
    // License gating removed: 4-way window movement is always available.
    let state = app.state::<MoveWindowState>();
    let mut tasks = match state.tasks.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };

    if tasks.contains_key(direction) {
        return;
    }

    let stop_flag: MoveWindowTask = Arc::new(AtomicBool::new(false));
    let flag_clone = stop_flag.clone();
    let dir = direction.to_string();
    let app_handle = app.clone();

    tauri::async_runtime::spawn(async move {
        let interval = Duration::from_millis(16);
        while !flag_clone.load(Ordering::Relaxed) {
            handle_move_window(&app_handle, &dir);
            sleep(interval).await;
        }
    });

    tasks.insert(direction.to_string(), stop_flag);
}

pub fn stop_move_window<R: Runtime>(app: &AppHandle<R>, direction: &str) {
    let state = app.state::<MoveWindowState>();
    let mut tasks = match state.tasks.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };

    if let Some(flag) = tasks.remove(direction) {
        flag.store(true, Ordering::Relaxed);
    }
}

pub fn stop_all_move_windows<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<MoveWindowState>();
    let mut tasks = match state.tasks.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };

    for (_direction, flag) in tasks.drain() {
        flag.store(true, Ordering::Relaxed);
    }
}

/// Show the overlay WITHOUT stealing the desktop foreground. Keeping all
/// three sources of truth in sync: the OS window, our own `is_hidden` flag
/// (so the next toggle_window press hides instead of no-oping), and the
/// frontend's `isHidden` state (which keeps the React root `hidden` until it
/// receives this event — without it, a shortcut fired on a hidden window
/// changes state invisibly). Every shortcut handler that surfaces the window
/// goes through here.
///
/// The old sequence — `show()` + `unminimize()` + `set_focus()` — was the
/// whole "taskbar appears / Chrome drops fullscreen" bug: `show()` maps to
/// `ShowWindow(SW_SHOW)` which ACTIVATES the window, and `set_focus()` is an
/// explicit `SetForegroundWindow`. Either one makes Hyperly the foreground
/// window, which breaks the previously active app's fullscreen presentation
/// and raises the taskbar over it. Windows now surfaces the overlay through
/// the non-activating Win32 primitives (win_activation): it appears above the
/// fullscreen foreground app, stays mouse-interactive, and the keyboard stays
/// with the app the user was in. macOS keeps `set_focus` — the overlay is an
/// NSPanel with the non-activating style mask, so there "focus" means
/// key-window without app activation, which is how typing works on that
/// platform.
fn show_main_window<R: Runtime>(app: &AppHandle<R>) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };

    #[cfg(target_os = "windows")]
    if let Err(e) = crate::win_activation::show_window_no_activate(&window) {
        // Never leave the user with an invisible overlay because the raw
        // Win32 path failed: fall back to the activating show.
        eprintln!("Failed to show overlay without activation: {}", e);
        if let Err(e) = window.show() {
            eprintln!("Failed to show window: {}", e);
        }
    }
    // Protection goes back ON only now that the window is actually visible
    // (see set_capture_protection: the flag must never survive a hide).
    #[cfg(target_os = "windows")]
    crate::win_activation::set_capture_protection(&window, true);

    #[cfg(not(target_os = "windows"))]
    {
        if let Err(e) = window.show() {
            eprintln!("Failed to show window: {}", e);
        }
        if let Err(e) = window.unminimize() {
            // Unminimize is best-effort; ignore errors (window may not be minimized).
            eprintln!("Failed to unminimize window (non-fatal): {}", e);
        }
        if let Err(e) = window.set_focus() {
            eprintln!("Failed to focus window (non-fatal): {}", e);
        }
    }

    // On macOS the overlay window is an NSPanel: re-show it as a panel so it
    // floats above full-screen apps and joins all Spaces. (Hiding needs no
    // panel call — `window.hide()` already covers it.)
    #[cfg(target_os = "macos")]
    {
        if let Some(panel) = app.get_webview_panel("main") {
            panel.show();
        } else {
            eprintln!("Failed to re-show main window as a panel: panel missing");
        }
    }

    {
        let state = app.state::<WindowVisibility>();
        let mut is_hidden = state
            .is_hidden
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *is_hidden = false;
    }

    if let Err(e) = window.emit("toggle-window-visibility", false) {
        eprintln!("Failed to emit toggle-window-visibility event: {}", e);
    }

    // Show transition: the frontend always restores the app/taskbar icon on show.
    let _ = app.emit("handle-app-icon-on-show", ());
}

/// Toggle the overlay's visibility through the exact same path as the global
/// shortcut. In-app Hide buttons must go through here — calling
/// `window.hide()` directly desyncs the Rust-side hidden flag and turns the
/// next shortcut press into a no-op.
#[tauri::command]
pub fn toggle_main_window(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> Result<(), String> {
    require_command_window(&window, "toggle_main_window").map_err(|e| e.message)?;
    handle_toggle_window(&app);
    Ok(())
}

/// Handle app toggle (hide/show) with input focus and app icon management
fn handle_toggle_window<R: Runtime>(app: &AppHandle<R>) {
    // Get the main window
    let Some(window) = app.get_webview_window("main") else {
        return;
    };

    // Unified behavior across all platforms:
    //   - Track our own "hidden" flag in Rust state (the OS visibility check
    //     on Windows is unreliable because focus changes can flip it).
    //   - Toggle the flag, then hide or show+focus accordingly.
    //   - No room switch on show: the overlay returns to the mode the user
    //     left (the focus-text-input emit moved out — see the show branch).
    // The guard is scoped to this block: show_main_window locks the same
    // mutex, and std Mutex is not reentrant.
    let should_be_hidden = {
        let state = app.state::<WindowVisibility>();
        let mut is_hidden = state
            .is_hidden
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *is_hidden = !*is_hidden;
        *is_hidden
    };

    if should_be_hidden {
        if let Err(e) = window.emit("toggle-window-visibility", true) {
            eprintln!("Failed to emit toggle-window-visibility event: {}", e);
        }
        // Capture protection OFF before the hide: the affinity flag on a
        // hidden WebView2 surface is what capture stacks render as a static
        // black box (the reported stealth failure). The flag must never
        // survive a hide.
        #[cfg(target_os = "windows")]
        crate::win_activation::set_capture_protection(&window, false);
        // Release any held mouse capture + the stale cursor shape, hide, and
        // GUARANTEE the region becomes inert (a still-visible window is
        // minimized as the fallback — minimized provably returns the mouse to
        // the foreground app).
        #[cfg(target_os = "windows")]
        crate::win_activation::hide_and_release_input(&window);
        #[cfg(not(target_os = "windows"))]
        if let Err(e) = window.hide() {
            eprintln!("Failed to hide window: {}", e);
        }
        // The wings are separate windows; an orphaned bubble above the meeting
        // would defeat the hide. Restore-on-show uses the Rust-side open flag.
        window::hide_history_wing_with_main(app);
        window::hide_library_wing_with_main(app);
        // Hide transition: the frontend hides the app/taskbar icon when the
        // user configured hide mode.
        let _ = app.emit("handle-app-icon-on-hide", ());
        return;
    }

    show_main_window(app);
    window::restore_history_wing_with_main(app);
    window::restore_library_wing_with_main(app);

    // NO focus-text-input here, on purpose. This event switched the overlay's
    // room to Ask on every show, which yanked the user out of the mode they
    // left: hide from Listen, press Ctrl+\ again, and Listen's transcript was
    // replaced by the Ask composer (the reported complaint). The React state
    // survives the hide untouched, so showing now returns to exactly where
    // the user was. Landing on the Ask composer remains the dedicated
    // focus_input shortcut's job (handle_focus_input below).
}

/// Handle audio shortcut
fn handle_audio_shortcut<R: Runtime>(app: &AppHandle<R>) {
    show_main_window(app);
    if let Some(window) = app.get_webview_window("main") {
        // Emit event to start audio recording
        if let Err(e) = window.emit("start-audio-recording", json!({})) {
            eprintln!("Failed to emit audio recording event: {}", e);
        }
    }
}

/// Handle screenshot shortcut
fn handle_screenshot_shortcut<R: Runtime>(app: &AppHandle<R>) {
    // This was the only action handler that never surfaced the window, so the
    // shortcut looked dead whenever the overlay was hidden — the screenshot
    // and its AI response land on the Ask panel, which the user has to see.
    show_main_window(app);
    if let Some(window) = app.get_webview_window("main") {
        // Emit event to trigger screenshot - frontend will determine auto/manual mode
        if let Err(e) = window.emit("trigger-screenshot", json!({})) {
            eprintln!("Failed to emit screenshot event: {}", e);
        }
    }
}

/// Handle screen-OCR shortcut (OCR01, Windows-only v1). The frontend's one
/// shared handler owns capture/OCR/attachment routing, so the shortcut and the
/// overlay button take the exact same path.
fn handle_screen_ocr_shortcut<R: Runtime>(app: &AppHandle<R>) {
    #[cfg(target_os = "windows")]
    {
        if let Some(window) = app.get_webview_window("main") {
            // If the overlay is already visible, leave its z-order/stealth state
            // untouched (the OCR path re-asserts capture protection itself). If
            // hidden, surface it through the same non-activating show path as
            // the other overlay shortcuts so the result is visible.
            if !window.is_visible().unwrap_or(false) {
                show_main_window(app);
            }
            if let Err(e) = window.emit("trigger-screen-ocr", json!({})) {
                eprintln!("Failed to emit screen OCR event: {}", e);
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = app;
    }
}

/// Handle system audio shortcut
fn handle_system_audio_shortcut<R: Runtime>(app: &AppHandle<R>) {
    show_main_window(app);
    if let Some(window) = app.get_webview_window("main") {
        // Emit event to toggle system audio capture - frontend will determine current state
        if let Err(e) = window.emit("toggle-system-audio", json!({})) {
            eprintln!("Failed to emit system audio event: {}", e);
        }
    }
}

/// Tauri command to get all registered shortcuts
#[tauri::command]
pub fn get_registered_shortcuts<R: Runtime>(
    window: tauri::WebviewWindow<R>,
    app: AppHandle<R>,
) -> Result<HashMap<String, String>, String> {
    require_command_window(&window, "get_registered_shortcuts").map_err(|e| e.message)?;
    let state = app.state::<RegisteredShortcuts>();
    let registered = match state.shortcuts.lock() {
        Ok(guard) => guard,
        Err(poisoned) => {
            eprintln!("Mutex poisoned in get_registered_shortcuts, recovering...");
            poisoned.into_inner()
        }
    };
    Ok(registered.clone())
}

/// Tauri command to update shortcuts dynamically
#[tauri::command]
pub fn update_shortcuts<R: Runtime>(
    window: tauri::WebviewWindow<R>,
    app: AppHandle<R>,
    config: ShortcutsConfig,
) -> Result<(), String> {
    require_command_window(&window, "update_shortcuts").map_err(|e| e.message)?;
    eprintln!("Updating shortcuts with {} bindings", config.bindings.len());

    let mut shortcuts_to_register = Vec::new();

    // License gating removed: all shortcuts (including move_window) are
    // always available to the user.

    for (action_id, binding) in &config.bindings {
        // OCR01 v1 is Windows-only; do not register its shortcut elsewhere.
        if action_id == "screen_ocr" && !cfg!(target_os = "windows") {
            continue;
        }
        if binding.enabled && !binding.key.is_empty() {
            if action_id == "move_window" {
                let modifiers = binding.key.trim();
                if modifiers.is_empty() {
                    continue;
                }

                let arrow_keys = vec!["up", "down", "left", "right"];
                for arrow in arrow_keys {
                    let full_key = format!("{}+{}", modifiers, arrow);
                    match full_key.parse::<Shortcut>() {
                        Ok(shortcut) => {
                            let direction_action_id = format!("move_window_{}", arrow);
                            shortcuts_to_register.push((direction_action_id, full_key, shortcut));
                        }
                        Err(e) => {
                            eprintln!("Invalid shortcut '{}' for move_window: {}", full_key, e);
                            return Err(format!(
                                "Invalid shortcut '{}' for move_window: {}",
                                full_key, e
                            ));
                        }
                    }
                }

                continue;
            }

            match binding.key.parse::<Shortcut>() {
                Ok(shortcut) => {
                    shortcuts_to_register.push((action_id.clone(), binding.key.clone(), shortcut));
                }
                Err(e) => {
                    eprintln!(
                        "Invalid shortcut '{}' for action '{}': {}",
                        binding.key, action_id, e
                    );
                    return Err(format!(
                        "Invalid shortcut '{}' for action '{}': {}",
                        binding.key, action_id, e
                    ));
                }
            }
        }
    }

    // First, stop any ongoing window movement
    stop_all_move_windows(&app);

    // Then, unregister all existing shortcuts
    unregister_all_shortcuts(&app)?;

    // Now register all new shortcuts
    let mut successfully_registered = HashMap::new();

    let mut registration_failures: Vec<(String, String, String)> = Vec::new();

    for (action_id, shortcut_str, shortcut) in shortcuts_to_register {
        match app.global_shortcut().register(shortcut) {
            Ok(_) => {
                eprintln!("Registered shortcut: {} -> {}", action_id, shortcut_str);
                successfully_registered.insert(action_id, shortcut_str);
            }
            Err(e) => {
                eprintln!("Failed to register {} shortcut: {}", action_id, e);
                registration_failures.push((action_id, shortcut_str, e.to_string()));
            }
        }
    }

    // Update state with successfully registered shortcuts
    {
        let state = app.state::<RegisteredShortcuts>();
        let mut registered = match state.shortcuts.lock() {
            Ok(guard) => guard,
            Err(poisoned) => {
                eprintln!("Mutex poisoned in update_shortcuts, recovering...");
                poisoned.into_inner()
            }
        };

        registered.clear();
        registered.extend(successfully_registered);
    }

    if !registration_failures.is_empty() {
        if let Some(window) = app.get_webview_window("main") {
            if let Err(e) = window.emit("shortcut-registration-error", &registration_failures) {
                eprintln!("Failed to emit shortcut registration error event: {}", e);
            }
        }

        let error_messages: Vec<String> = registration_failures
            .into_iter()
            .map(|(action, key, error)| format!("{} ({}) - {}", action, key, error))
            .collect();

        return Err(format!(
            "Some shortcuts could not be registered: {}",
            error_messages.join("; ")
        ));
    }

    Ok(())
}

/// Unregister all currently registered shortcuts
fn unregister_all_shortcuts<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let state = app.state::<RegisteredShortcuts>();
    let registered = match state.shortcuts.lock() {
        Ok(guard) => guard,
        Err(poisoned) => {
            eprintln!("Mutex poisoned in unregister_all_shortcuts, recovering...");
            poisoned.into_inner()
        }
    };

    for (action_id, shortcut_str) in registered.iter() {
        if let Ok(shortcut) = shortcut_str.parse::<Shortcut>() {
            match app.global_shortcut().unregister(shortcut) {
                Ok(_) => {
                    eprintln!("Unregistered shortcut: {} -> {}", action_id, shortcut_str);
                }
                Err(e) => {
                    eprintln!("Failed to unregister shortcut {}: {}", shortcut_str, e);
                }
            }
        }
    }

    Ok(())
}

/// Tauri command to check if shortcuts are registered
#[tauri::command]
pub fn check_shortcuts_registered<R: Runtime>(
    window: tauri::WebviewWindow<R>,
    app: AppHandle<R>,
) -> Result<bool, String> {
    require_command_window(&window, "check_shortcuts_registered").map_err(|e| e.message)?;
    let state = app.state::<RegisteredShortcuts>();
    let registered = match state.shortcuts.lock() {
        Ok(guard) => guard,
        Err(poisoned) => {
            eprintln!("Mutex poisoned in check_shortcuts_registered, recovering...");
            poisoned.into_inner()
        }
    };
    Ok(!registered.is_empty())
}

/// Tauri command to validate shortcut key
#[tauri::command]
pub fn validate_shortcut_key(window: tauri::WebviewWindow, key: String) -> Result<bool, String> {
    require_command_window(&window, "validate_shortcut_key").map_err(|e| e.message)?;
    match key.parse::<Shortcut>() {
        Ok(_) => Ok(true),
        Err(e) => {
            eprintln!("Invalid shortcut '{}': {}", key, e);
            Ok(false)
        }
    }
}

/// Tauri command to set app icon visibility in dock/taskbar
#[tauri::command]
pub fn set_app_icon_visibility<R: Runtime>(
    window: tauri::WebviewWindow<R>,
    app: AppHandle<R>,
    visible: bool,
) -> Result<(), String> {
    require_command_window(&window, "set_app_icon_visibility").map_err(|e| e.message)?;
    #[cfg(target_os = "macos")]
    {
        // On macOS, use activation policy to control dock icon
        let policy = if visible {
            tauri::ActivationPolicy::Regular
        } else {
            tauri::ActivationPolicy::Accessory
        };

        app.set_activation_policy(policy).map_err(|e| {
            eprintln!("Failed to set activation policy: {}", e);
            format!("Failed to set activation policy: {}", e)
        })?;
    }

    #[cfg(target_os = "windows")]
    {
        // On Windows, control taskbar icon visibility
        if let Some(window) = app.get_webview_window("main") {
            window
                .set_skip_taskbar(!visible)
                .map_err(|e| format!("Failed to set taskbar visibility: {}", e))?;
        } else {
            eprintln!("Main window not found on Windows");
        }
    }

    #[cfg(target_os = "linux")]
    {
        // On Linux, control panel icon visibility
        if let Some(window) = app.get_webview_window("main") {
            window
                .set_skip_taskbar(!visible)
                .map_err(|e| format!("Failed to set panel visibility: {}", e))?;
        } else {
            eprintln!("Main window not found on Linux");
        }
    }

    Ok(())
}

/// Tauri command to set always on top state
#[tauri::command]
pub fn set_always_on_top<R: Runtime>(
    window: tauri::WebviewWindow<R>,
    app: AppHandle<R>,
    enabled: bool,
) -> Result<(), String> {
    require_command_window(&window, "set_always_on_top").map_err(|e| e.message)?;
    if let Some(window) = app.get_webview_window("main") {
        window
            .set_always_on_top(enabled)
            .map_err(|e| format!("Failed to set always on top: {}", e))?;
    } else {
        return Err("Main window not found".to_string());
    }

    Ok(())
}

/// Handle toggle dashboard shortcut
fn handle_toggle_dashboard<R: Runtime>(app: &AppHandle<R>) {
    if let Some(dashboard_window) = app.get_webview_window("dashboard") {
        match dashboard_window.is_visible() {
            Ok(true) => {
                // Window is visible, hide it. Capture protection OFF before
                // the hide (stealth rule — see set_capture_protection).
                #[cfg(target_os = "windows")]
                crate::win_activation::set_capture_protection(&dashboard_window, false);
                if let Err(e) = dashboard_window.hide() {
                    eprintln!("Failed to hide dashboard window: {}", e);
                }
            }
            Ok(false) => {
                // Window is hidden, show and focus it
                if let Err(e) = dashboard_window.show() {
                    eprintln!("Failed to show dashboard window: {}", e);
                }
                if let Err(e) = dashboard_window.set_focus() {
                    eprintln!("Failed to focus dashboard window: {}", e);
                }
                // Protection ON while visible.
                #[cfg(target_os = "windows")]
                crate::win_activation::set_capture_protection(&dashboard_window, true);
            }
            Err(e) => {
                eprintln!("Failed to check dashboard visibility: {}", e);
            }
        }
    } else {
        // Window doesn't exist, create and show it
        match show_dashboard_window(app) {
            Ok(_) => eprintln!("Dashboard window created and shown successfully"),
            Err(e) => eprintln!("Failed to create/show dashboard window: {}", e),
        }
    }
}

/// Handle focus input shortcut
fn handle_focus_input<R: Runtime>(app: &AppHandle<R>) {
    show_main_window(app);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.emit("focus-text-input", json!({}));
    }
}

fn handle_move_window<R: Runtime>(app: &AppHandle<R>, direction: &str) {
    if let Some(window) = app.get_webview_window("main") {
        match window.outer_position() {
            Ok(current_pos) => {
                let step = 12;
                let (new_x, new_y) = match direction {
                    "up" => (current_pos.x, current_pos.y - step),
                    "down" => (current_pos.x, current_pos.y + step),
                    "left" => (current_pos.x - step, current_pos.y),
                    "right" => (current_pos.x + step, current_pos.y),
                    _ => {
                        eprintln!("Invalid direction: {}", direction);
                        return;
                    }
                };

                if let Err(e) =
                    window.set_position(tauri::Position::Physical(tauri::PhysicalPosition {
                        x: new_x,
                        y: new_y,
                    }))
                {
                    eprintln!("Failed to set window position: {}", e);
                }
            }
            Err(e) => {
                eprintln!("Failed to get window position: {}", e);
            }
        }
    } else {
        eprintln!("Main window not found");
    }
}

/// Tauri command to exit the application
#[tauri::command]
pub fn exit_app(
    window: tauri::WebviewWindow,
    app_handle: tauri::AppHandle,
) -> Result<(), hyperly_core::AppError> {
    require_command_window(&window, "exit_app")?;
    app_handle.exit(0);
    Ok(())
}
