//! Intercepts ⌘Q / ⌘⇧Q / ⌘⇧A on macOS only when a Desk binding currently uses that
//! chord (default: close / kill). Rebound or unbound chords pass through
//! untouched instead of being swallowed.
//!
//! A native page (stage.rs) with the keyboard gets every key before Desk's page does. The chord of
//! the browser pane (⌘W) closes the pane from there too.

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Bool};
use objc2::{class, msg_send};
use objc2_app_kit::{NSEvent, NSEventMask, NSEventModifierFlags as M};
use std::collections::BTreeMap;
use std::ptr::NonNull;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager};

/// The person pressed the chord of the browser pane inside a native page.
const EVENT_PAGE_CLOSE: &str = "native-page-close";

/// The view of Desk's own page in the main window. Only ever compared, never used as a pointer.
static HOME: AtomicUsize = AtomicUsize::new(0);

/// The web view that has the keyboard in `window`. On the main thread only.
fn keyboard_view(window: &AnyObject) -> Option<Retained<AnyObject>> {
    // SAFETY: getters of NSWindow and NSView with these types, on the main thread.
    unsafe {
        let mut view: Option<Retained<AnyObject>> = msg_send![window, firstResponder];
        while let Some(at) = view {
            let web: Bool = msg_send![&*at, isKindOfClass: class!(WKWebView)];
            if web.as_bool() {
                return Some(at);
            }
            let is_view: Bool = msg_send![&*at, isKindOfClass: class!(NSView)];
            view = if is_view.as_bool() { msg_send![&*at, superview] } else { None };
        }
    }
    None
}

fn native_page_has_keys(window: &AnyObject) -> bool {
    let home = HOME.load(Ordering::Relaxed);
    home != 0 && keyboard_view(window).is_some_and(|view| Retained::as_ptr(&view) as usize != home)
}

/// Does a native page of the main window have the keyboard now? On the main thread only.
pub fn page_has_keys(app: &AppHandle) -> bool {
    let Some(window) = app.get_window("main").and_then(|w| w.ns_window().ok()) else { return false };
    // SAFETY: Tauri hands over the live NSWindow; this runs on the main thread.
    unsafe { window.cast::<AnyObject>().as_ref() }.is_some_and(native_page_has_keys)
}

/// The chord as Options writes it (`optionCombo` in options.logic.ts). `key` is without modifiers, as AppKit gives it.
fn chord(key: &str, flags: M) -> String {
    let named = match key {
        " " => "Spacja".to_string(),
        "\u{f700}" => "↑".to_string(),
        "\u{f701}" => "↓".to_string(),
        "\u{f702}" => "←".to_string(),
        "\u{f703}" => "→".to_string(),
        "\r" => "↵".to_string(),
        "\u{7f}" => "⌫".to_string(),
        "\u{1b}" => "⎋".to_string(),
        _ => match key.chars().next().map(u32::from) {
            Some(code @ 0xf704..=0xf717) => format!("F{}", code - 0xf703),
            _ => key.to_uppercase(),
        },
    };
    let held = |flag, sign| if flags.contains(flag) { sign } else { "" };
    format!(
        "{}{}{}{}{named}",
        held(M::Command, "⌘"),
        held(M::Control, "Ctrl+"),
        held(M::Option, "⌥"),
        held(M::Shift, "⇧")
    )
}

/// What a chord does. In a native page only the pane's own chord counts beside the three that always do.
fn action_of(pressed: &str, in_page: bool, keys: &BTreeMap<String, String>) -> Option<&'static str> {
    let always = matches!(pressed, "⌘Q" | "⌘⇧Q" | "⌘⇧A");
    if !always && !in_page {
        return None;
    }
    crate::layout::mac_shortcut_action(pressed, keys).filter(|action| always || *action == "preview")
}

pub fn install(
    app: &AppHandle,
    initial_keys: BTreeMap<String, String>,
) -> Arc<Mutex<BTreeMap<String, String>>> {
    let keys = Arc::new(Mutex::new(initial_keys));
    let keys_for_monitor = keys.clone();
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(home) = handle.get_webview("main") {
            let _ = home.with_webview(|view| HOME.store(view.inner() as usize, Ordering::Relaxed));
        }
        let block = RcBlock::new(move |event: NonNull<NSEvent>| -> *mut NSEvent {
            // SAFETY: AppKit passes a valid event for the duration of the call.
            let e = unsafe { event.as_ref() };
            // The bar over the system has its own keys: ⌘Q there must not close a tile here.
            if crate::freefall::is_bar(e.windowNumber() as i64) {
                return event.as_ptr();
            }
            // SAFETY: the window of a key event, asked for on the main thread.
            let window: Option<Retained<AnyObject>> = unsafe { msg_send![e, window] };
            let in_page = window.is_some_and(|w| native_page_has_keys(&w));
            let flags = e.modifierFlags();
            // The person may give the pane a chord with other modifiers, or an F key.
            if !in_page && !flags.contains(M::Command) {
                return event.as_ptr();
            }
            let Some(key) = e.charactersIgnoringModifiers().map(|c| c.to_string()) else {
                return event.as_ptr();
            };
            let action = {
                let guard = keys_for_monitor.lock().unwrap_or_else(|e| e.into_inner());
                action_of(&chord(&key, flags), in_page, &guard)
            };
            let Some(action) = action else {
                return event.as_ptr();
            };
            // Held down, it would close one tile after another.
            if !e.isARepeat() {
                let _ = if in_page && action == "preview" {
                    handle.emit_to("main", EVENT_PAGE_CLOSE, ())
                } else {
                    handle.emit_to("main", "shortcut", action)
                };
            }
            std::ptr::null_mut()
        });
        // SAFETY: a key-down monitor whose block outlives it (kept below).
        let monitor =
            unsafe { NSEvent::addLocalMonitorForEventsMatchingMask_handler(NSEventMask::KeyDown, &block) };
        // For as long as desk runs.
        std::mem::forget(monitor);
        std::mem::forget(block);
    });
    keys
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_chord_of_the_pane_works_from_inside_a_page_and_nothing_else_is_taken_from_it() {
        let keys = BTreeMap::new();
        assert_eq!(action_of("⌘W", true, &keys), Some("preview"));
        // Desk's own page handles it itself.
        assert_eq!(action_of("⌘W", false, &keys), None);
        // ⌘F, ⌘R, ⌘L, plain letters and the rest belong to the page.
        for pressed in ["⌘F", "⌘R", "⌘L", "⌘T", "⌘C", "⌘V", "⌘S", "W", "⇧W", "⌥W", "Ctrl+W", "↵", "F5"] {
            assert_eq!(action_of(pressed, true, &keys), None, "{pressed}");
        }
        for in_page in [true, false] {
            assert_eq!(action_of("⌘Q", in_page, &keys), Some("close"));
            assert_eq!(action_of("⌘⇧Q", in_page, &keys), Some("kill"));
            assert_eq!(action_of("⌘⇧A", in_page, &keys), Some("account"));
            assert_eq!(action_of("⌘A", in_page, &keys), None);
        }
        let off = BTreeMap::from([("preview".to_string(), String::new())]);
        assert_eq!(action_of("⌘W", true, &off), None);
    }

    #[test]
    fn a_chord_chosen_by_the_person_closes_the_pane_from_inside_a_page_with_any_modifiers() {
        for (own, key, flags) in [
            ("⌘⇧W", "W", M::Command | M::Shift),
            ("⌘⌥P", "p", M::Command | M::Option),
            ("Ctrl+W", "w", M::Control),
            ("⌘Ctrl+⌥⇧→", "\u{f703}", M::Command | M::Control | M::Option | M::Shift),
            ("F5", "\u{f708}", M::Function),
        ] {
            let keys = BTreeMap::from([("preview".to_string(), own.to_string())]);
            assert_eq!(chord(key, flags), own);
            assert_eq!(action_of(&chord(key, flags), true, &keys), Some("preview"), "{own}");
            assert_eq!(action_of("⌘W", true, &keys), None, "{own}: ⌘W is free again");
        }
    }
}
