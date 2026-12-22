//! Intercepts ⌘Q / ⌘⇧Q / ⌘⇧A on macOS only when a Desk binding currently uses that
//! chord (default: close / kill). Rebound or unbound chords pass through
//! untouched instead of being swallowed.

use block2::RcBlock;
use objc2_app_kit::{NSEvent, NSEventMask, NSEventModifierFlags as M};
use std::collections::BTreeMap;
use std::ptr::NonNull;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};

pub fn install(
    app: &AppHandle,
    initial_keys: BTreeMap<String, String>,
) -> Arc<Mutex<BTreeMap<String, String>>> {
    let keys = Arc::new(Mutex::new(initial_keys));
    let keys_for_monitor = keys.clone();
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let block = RcBlock::new(move |event: NonNull<NSEvent>| -> *mut NSEvent {
            // SAFETY: AppKit passes a valid event for the duration of the call.
            let e = unsafe { event.as_ref() };
            // The bar over the system has its own keys: ⌘Q there must not close a tile here.
            if crate::freefall::is_bar(e.windowNumber() as i64) {
                return event.as_ptr();
            }
            let flags = e.modifierFlags();
            let key = e.charactersIgnoringModifiers().map(|c| c.to_string().to_lowercase());
            if !flags.contains(M::Command) || flags.intersects(M::Control | M::Option) {
                return event.as_ptr();
            }
            let pressed = match (key.as_deref(), flags.contains(M::Shift)) {
                (Some("q"), false) => "⌘Q",
                (Some("q"), true) => "⌘⇧Q",
                (Some("a"), true) => "⌘⇧A",
                _ => return event.as_ptr(),
            };
            let action = {
                let guard = keys_for_monitor.lock().unwrap_or_else(|e| e.into_inner());
                crate::layout::mac_shortcut_action(pressed, &guard)
            };
            let Some(action) = action else {
                return event.as_ptr();
            };
            // Held down, it would close one tile after another.
            if !e.isARepeat() {
                let _ = handle.emit_to("main", "shortcut", action);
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
