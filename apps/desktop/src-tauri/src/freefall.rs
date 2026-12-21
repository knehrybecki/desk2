//! System-wide floating Freefall / Sky-style desktop assistant HUD.
//!
//! Creates a lightweight always-on-top frameless glass window (`label: "freefall"`)
//! anchored at the bottom-center of the active display and toggled globally via
//! Option+Space (`Alt+Space`) from any macOS/desktop application.

use serde::Serialize;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Runtime, WebviewUrl,
    WebviewWindowBuilder,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

pub const LABEL: &str = "freefall";
pub const WIDTH: f64 = 560.0;
pub const COMPACT_HEIGHT: f64 = 108.0;
pub const MIN_HEIGHT: f64 = 96.0;
pub const MAX_HEIGHT: f64 = 400.0;
const BOTTOM_MARGIN: f64 = 44.0;

/// Emit an event to Desk's trusted UI webviews (`main`, and `freefall` only while visible), never to `preview`.
pub fn emit_ui<R: Runtime, S: Serialize + Clone>(app: &AppHandle<R>, event: &str, payload: S) {
    let _ = app.emit_to("main", event, payload.clone());
    if let Some(win) = app.get_webview_window(LABEL)
        && win.is_visible().unwrap_or(false)
    {
        let _ = app.emit_to(LABEL, event, payload);
    }
}

fn bottom_center_pos<R: Runtime>(app: &AppHandle<R>, height: f64) -> (f64, f64) {
    let monitor = app
        .get_webview_window("main")
        .and_then(|w| w.current_monitor().ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten())
        .or_else(|| {
            app.get_webview_window(LABEL)
                .and_then(|w| w.current_monitor().ok().flatten())
        });
    if let Some(m) = monitor {
        let scale = m.scale_factor().max(1.0);
        let mx = m.position().x as f64 / scale;
        let my = m.position().y as f64 / scale;
        let mw = m.size().width as f64 / scale;
        let mh = m.size().height as f64 / scale;
        let x = mx + ((mw - WIDTH) / 2.0).max(16.0);
        let y = my + (mh - height - BOTTOM_MARGIN).max(40.0);
        return (x, y);
    }
    (420.0, 680.0)
}

fn setup_tray<R: Runtime>(app: &AppHandle<R>) {
    let Ok(toggle_item) = MenuItem::with_id(app, "freefall-toggle", "Pokaż / Ukryj Freefall (⌃Space)", true, None::<&str>) else {
        return;
    };
    let Ok(show_desk) = MenuItem::with_id(app, "freefall-desk", "Otwórz okno Desk", true, None::<&str>) else {
        return;
    };
    let Ok(sep) = PredefinedMenuItem::separator(app) else {
        return;
    };
    let Ok(quit_item) = MenuItem::with_id(app, "freefall-quit", "Zakończ Desk", true, None::<&str>) else {
        return;
    };
    let Ok(menu) = Menu::with_items(app, &[&toggle_item, &show_desk, &sep, &quit_item]) else {
        return;
    };

    let mut builder = TrayIconBuilder::with_id("desk-freefall-tray")
        .menu(&menu)
        .tooltip("Desk Freefall (⌃Space / ⌥⇧Space)")
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "freefall-toggle" => {
                let h = app.clone();
                tauri::async_runtime::spawn(async move {
                    let _ = toggle(&h, None, true);
                });
            }
            "freefall-desk" => {
                if let Some(main) = app.get_window("main") {
                    let _ = main.show();
                    let _ = main.unminimize();
                    let _ = main.set_focus();
                }
            }
            "freefall-quit" => {
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let h = tray.app_handle().clone();
                tauri::async_runtime::spawn(async move {
                    let _ = toggle(&h, None, true);
                });
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }
    #[cfg(target_os = "macos")]
    {
        builder = builder.icon_as_template(true);
    }
    let _ = builder.build(app);
}

/// Register the macOS/desktop menu bar Freefall icon and global shortcuts
/// (`⌃Space` like native Freefall + `⌥⇧Space` fallback).
pub fn setup<R: Runtime>(app: &AppHandle<R>) {
    setup_tray(app);
    let log_path = crate::env::support_dir().join("freefall.log");
    let mut registered = Vec::new();
    for candidate in ["Control+Space", "Alt+Shift+Space"] {
        let Ok(shortcut) = candidate.parse::<Shortcut>() else {
            continue;
        };
        let handle = app.clone();
        match app
            .global_shortcut()
            .on_shortcut(shortcut, move |_app, _sc, ev| {
                if ev.state == ShortcutState::Pressed {
                    let h = handle.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = toggle(&h, None, true);
                    });
                }
            }) {
            Ok(()) => {
                registered.push(candidate);
            }
            Err(e) => {
                let _ = std::fs::write(&log_path, format!("shortcut {candidate} failed: {e}\n"));
            }
        }
    }
    let _ = std::fs::write(&log_path, format!("registered: {:?}\n", registered));
}

pub fn open<R: Runtime>(
    app: &AppHandle<R>,
    initial_prompt: Option<String>,
    auto_listen: bool,
) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(LABEL) {
        let (x, y) = bottom_center_pos(app, COMPACT_HEIGHT);
        let _ = win.set_size(LogicalSize::new(WIDTH, COMPACT_HEIGHT));
        let _ = win.set_position(LogicalPosition::new(x, y));
        let _ = win.show();
        let _ = win.set_focus();
        let _ = app.emit_to(
            LABEL,
            "freefall://opened",
            serde_json::json!({ "prompt": initial_prompt, "autoListen": auto_listen }),
        );
        return Ok(());
    }

    let (x, y) = bottom_center_pos(app, COMPACT_HEIGHT);
    let mut url_str = String::from("index.html#/freefall");
    let mut qs: Vec<String> = Vec::new();
    if auto_listen {
        qs.push("listen=1".into());
    }
    if let Some(ref p) = initial_prompt
        && !p.trim().is_empty()
    {
        let mut encoded = String::new();
        for b in p.trim().as_bytes() {
            if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
                encoded.push(*b as char);
            } else {
                encoded.push_str(&format!("%{b:02X}"));
            }
        }
        qs.push(format!("prompt={encoded}"));
    }
    if !qs.is_empty() {
        url_str.push('?');
        url_str.push_str(&qs.join("&"));
    }

    let win = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App(url_str.into()))
        .title("Desk Freefall")
        .inner_size(WIDTH, COMPACT_HEIGHT)
        .position(x, y)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(false)
        .build()
        .map_err(|e| e.to_string())?;
    let _ = win.set_focus();
    Ok(())
}

pub fn close<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(LABEL) {
        let _ = app.emit_to(LABEL, "freefall://closed", serde_json::json!({}));
        let _ = win.hide();
    }
    Ok(())
}

pub fn toggle<R: Runtime>(
    app: &AppHandle<R>,
    initial_prompt: Option<String>,
    auto_listen: bool,
) -> Result<bool, String> {
    if let Some(win) = app.get_webview_window(LABEL)
        && win.is_visible().unwrap_or(false)
        && initial_prompt.is_none()
    {
        let _ = app.emit_to(LABEL, "freefall://closed", serde_json::json!({}));
        let _ = win.hide();
        return Ok(false);
    }
    open(app, initial_prompt, auto_listen)?;
    Ok(true)
}

pub fn resize<R: Runtime>(app: &AppHandle<R>, height: f64) -> Result<(), String> {
    let clamped = height.clamp(MIN_HEIGHT, MAX_HEIGHT);
    if let Some(win) = app.get_webview_window(LABEL) {
        let (x, y) = bottom_center_pos(app, clamped);
        let _ = win.set_size(LogicalSize::new(WIDTH, clamped));
        let _ = win.set_position(LogicalPosition::new(x, y));
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn freefall_open(
    app: AppHandle,
    prompt: Option<String>,
    auto_listen: Option<bool>,
) -> Result<(), String> {
    open(&app, prompt, auto_listen.unwrap_or(false))
}

#[tauri::command]
pub(crate) async fn freefall_close(app: AppHandle) -> Result<(), String> {
    close(&app)
}

#[tauri::command]
pub(crate) async fn freefall_toggle(
    app: AppHandle,
    prompt: Option<String>,
    auto_listen: Option<bool>,
) -> Result<bool, String> {
    toggle(&app, prompt, auto_listen.unwrap_or(false))
}

#[tauri::command]
pub(crate) async fn freefall_resize(app: AppHandle, height: f64) -> Result<(), String> {
    resize(&app, height)
}

#[tauri::command]
pub(crate) async fn freefall_focus_main(app: AppHandle) -> Result<(), String> {
    if let Some(main) = crate::main_window(&app) {
        let _ = main.show();
        let _ = main.unminimize();
        let _ = main.set_focus();
    }
    Ok(())
}
