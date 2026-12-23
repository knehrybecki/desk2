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

/// What a chord does. In a native page only the pane's own chord counts beside the three that always do.
fn action_of(key: &str, shift: bool, in_page: bool, keys: &BTreeMap<String, String>) -> Option<&'static str> {
    let always = matches!((key, shift), ("q", _) | ("a", true));
    if !always && !in_page {
        return None;
    }
    let pressed = format!("⌘{}{}", if shift { "⇧" } else { "" }, key.to_uppercase());
    crate::layout::mac_shortcut_action(&pressed, keys).filter(|action| always || *action == "preview")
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
            let flags = e.modifierFlags();
            if !flags.contains(M::Command) || flags.intersects(M::Control | M::Option) {
                return event.as_ptr();
            }
            let Some(key) = e.charactersIgnoringModifiers().map(|c| c.to_string().to_lowercase()) else {
                return event.as_ptr();
            };
            // SAFETY: the window of a key event, asked for on the main thread.
            let window: Option<Retained<AnyObject>> = unsafe { msg_send![e, window] };
            let in_page = window.is_some_and(|w| native_page_has_keys(&w));
            let action = {
                let guard = keys_for_monitor.lock().unwrap_or_else(|e| e.into_inner());
                action_of(&key, flags.contains(M::Shift), in_page, &guard)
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
        assert_eq!(action_of("w", false, true, &keys), Some("preview"));
        // Desk's own page handles it itself.
        assert_eq!(action_of("w", false, false, &keys), None);
        // ⌘F, ⌘R, ⌘L and the rest belong to the page.
        for key in ["f", "r", "l", "t", "c", "v", "s"] {
            assert_eq!(action_of(key, false, true, &keys), None, "{key}");
        }
        for in_page in [true, false] {
            assert_eq!(action_of("q", false, in_page, &keys), Some("close"));
            assert_eq!(action_of("q", true, in_page, &keys), Some("kill"));
            assert_eq!(action_of("a", true, in_page, &keys), Some("account"));
            assert_eq!(action_of("a", false, in_page, &keys), None);
        }
        let moved = BTreeMap::from([("preview".to_string(), "⌘⇧W".to_string())]);
        assert_eq!(action_of("w", false, true, &moved), None);
        assert_eq!(action_of("w", true, true, &moved), Some("preview"));
        let off = BTreeMap::from([("preview".to_string(), String::new())]);
        assert_eq!(action_of("w", false, true, &off), None);
    }
}
