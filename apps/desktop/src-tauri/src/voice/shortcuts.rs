//! Register each accelerator with its own handler so the dropdown and
//! push-to-talk can coexist. Fn alone has no Carbon hotkey representation.
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

const FALLBACK: &str = "Ctrl+Alt+Space";
const GLOBAL_DICTATE_TOGGLE: &str = "Alt+Shift+D";

#[derive(Clone, Copy, PartialEq, Debug)]
enum Binding {
    Off,
    #[cfg(target_os = "macos")]
    Fn,
    Key(Shortcut),
}

fn parse(text: &str) -> Result<Binding, String> {
    let text = text.trim();
    if text.eq_ignore_ascii_case("off") {
        return Ok(Binding::Off);
    }
    if text.eq_ignore_ascii_case("fn") {
        #[cfg(target_os = "macos")]
        return Ok(Binding::Fn);
        #[cfg(not(target_os = "macos"))]
        return Err("Fn is not supported on this system yet".into());
    }
    text.parse::<Shortcut>()
        .map(Binding::Key)
        .map_err(|e| e.to_string())
}

pub struct Shortcuts {
    path: PathBuf,
    binding: Mutex<Binding>,
}

#[derive(Serialize)]
pub struct Status {
    shortcut: String,
    active: Option<String>,
}

fn status(shortcuts: &Shortcuts) -> Status {
    let shortcut = fs::read_to_string(&shortcuts.path).unwrap_or_else(|_| "auto".into());
    let active = match *shortcuts.binding.lock().unwrap() {
        Binding::Off => None,
        #[cfg(target_os = "macos")]
        Binding::Fn => Some("Fn".into()),
        Binding::Key(key) => Some(key.into_string()),
    };
    Status { shortcut, active }
}

pub(super) fn setup(app: &AppHandle, support: &Path) {
    let shortcuts = Shortcuts {
        path: support.join("voice-shortcut.txt"),
        binding: Mutex::new(Binding::Off),
    };
    let saved = status(&shortcuts).shortcut;
    app.manage(shortcuts);
    if let Err(e) = apply(app, &saved) {
        eprintln!("Voice shortcut: {e}");
    }
    // Right ⌘ held alone says a short command, whatever key dictation has.
    #[cfg(target_os = "macos")]
    super::quick_key::install(app);
    // Register conflict-free `⌥⇧D` (`Alt+Shift+D`) as a system-wide Quick Write dictation toggle.
    if let Ok(key) = GLOBAL_DICTATE_TOGGLE.parse::<Shortcut>() {
        let manager = app.global_shortcut();
        if !manager.is_registered(key) {
            let _ = manager.on_shortcut(key, |app, _, event| {
                if event.state() == ShortcutState::Pressed {
                    let _ = app.emit_to("main", "voice://global-dictate-toggle", serde_json::json!({}));
                }
            });
        }
    }
}

fn held(app: &AppHandle, down: bool) {
    if down {
        if app.state::<crate::lock::Lock>().is_locked() {
            return;
        }
        if let Err(e) = super::start(app, true, Some(super::MicOwner::Hold)) {
            super::error(app, e);
        }
    } else {
        super::stop(app, true);
    }
}

fn register(app: &AppHandle, binding: Binding) -> Result<(), String> {
    match binding {
        Binding::Off => Ok(()),
        #[cfg(target_os = "macos")]
        Binding::Fn => function_key::install(app),
        Binding::Key(key) => {
            let manager = app.global_shortcut();
            if manager.is_registered(key) {
                return Err(tr!(
                    "Skrót jest już używany w Desk",
                    "Shortcut already in use in Desk"
                )
                .into());
            }
            manager
                .on_shortcut(key, |app, _, event| {
                    held(app, event.state() == ShortcutState::Pressed);
                })
                .map_err(|e| e.to_string())
        }
    }
}

fn unregister(app: &AppHandle, binding: Binding) -> Result<(), String> {
    match binding {
        Binding::Off => Ok(()),
        #[cfg(target_os = "macos")]
        Binding::Fn => {
            function_key::remove();
            Ok(())
        }
        Binding::Key(key) => app
            .global_shortcut()
            .unregister(key)
            .map_err(|e| e.to_string()),
    }
}

fn apply(app: &AppHandle, setting: &str) -> Result<(), String> {
    let shortcuts = app.state::<Shortcuts>();
    let mut current = shortcuts.binding.lock().unwrap();
    let mut change = |next| {
        if *current == next {
            return Ok(());
        }
        // Keep the original working if the requested accelerator is taken.
        register(app, next)?;
        if let Err(e) = unregister(app, *current) {
            let _ = unregister(app, next);
            return Err(e);
        }
        super::stop(app, true);
        *current = next;
        Ok(())
    };
    if setting.trim().eq_ignore_ascii_case("auto") {
        #[cfg(target_os = "macos")]
        if change(Binding::Fn).is_ok() {
            return Ok(());
        }
        return change(parse(FALLBACK)?);
    }
    change(parse(setting)?)
}

#[tauri::command]
pub fn voice_shortcut(shortcuts: State<'_, Shortcuts>) -> Status {
    status(&shortcuts)
}

#[tauri::command]
pub fn voice_set_shortcut(app: AppHandle, shortcut: String) -> Result<Status, String> {
    let shortcuts = app.state::<Shortcuts>();
    let old = status(&shortcuts).shortcut;
    let shortcut = shortcut.trim();
    apply(&app, shortcut)?;
    if let Err(e) = fs::write(&shortcuts.path, shortcut) {
        let _ = apply(&app, &old);
        return Err(e.to_string());
    }
    Ok(status(&shortcuts))
}

#[cfg(target_os = "macos")]
mod function_key {
    use block2::RcBlock;
    use objc2::{rc::Retained, runtime::AnyObject};
    use objc2_app_kit::{NSEvent, NSEventMask, NSEventModifierFlags};
    use std::{cell::RefCell, ptr::NonNull};
    use tauri::AppHandle;

    // Setup and the synchronous shortcut command run on the AppKit thread.
    thread_local! {
        static MONITORS: RefCell<Vec<Retained<AnyObject>>> = const { RefCell::new(Vec::new()) };
    }

    fn changed(app: &AppHandle, event: NonNull<NSEvent>) {
        // SAFETY: AppKit keeps this flags-changed event alive during the callback.
        let event = unsafe { event.as_ref() };
        if event.keyCode() == 0x3f {
            // kVK_Function, not an arrow or an F-key.
            super::held(
                app,
                event
                    .modifierFlags()
                    .contains(NSEventModifierFlags::Function),
            );
        }
    }

    pub fn install(app: &AppHandle) -> Result<(), String> {
        if !objc2::available!(macos = 10.15) || !objc2_core_graphics::CGPreflightListenEventAccess()
        {
            return Err("Fn requires Input Monitoring access in macOS System Settings".into());
        }
        // Global events exclude our own application. Watch both without
        // consuming the event so system Fn combinations remain available.
        let handle = app.clone();
        let global = RcBlock::new(move |e| changed(&handle, e));
        let global = NSEvent::addGlobalMonitorForEventsMatchingMask_handler(
            NSEventMask::FlagsChanged,
            &global,
        )
        .ok_or("Cannot monitor global Fn changes")?;
        let handle = app.clone();
        let local = RcBlock::new(move |e: NonNull<NSEvent>| {
            changed(&handle, e);
            e.as_ptr()
        });
        // SAFETY: the handler returns the original event, still owned by AppKit.
        let local = unsafe {
            NSEvent::addLocalMonitorForEventsMatchingMask_handler(NSEventMask::FlagsChanged, &local)
        };
        let Some(local) = local else {
            // SAFETY: remove the monitor just installed exactly once.
            unsafe { NSEvent::removeMonitor(&global) };
            return Err("Cannot monitor local Fn changes".into());
        };
        MONITORS.with_borrow_mut(|tokens| tokens.extend([global, local]));
        Ok(())
    }

    pub fn remove() {
        MONITORS.with_borrow_mut(|tokens| {
            for token in tokens.drain(..) {
                // SAFETY: these are AppKit's monitor handles, removed only once.
                unsafe { NSEvent::removeMonitor(&token) };
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri_plugin_global_shortcut::{Code, Modifiers};

    #[test]
    fn shortcut_parsing() {
        assert_eq!(
            parse(FALLBACK),
            Ok(Binding::Key(Shortcut::new(
                Some(Modifiers::CONTROL | Modifiers::ALT),
                Code::Space,
            )))
        );
        assert_eq!(parse(" control + Alt + Space "), parse(FALLBACK));
        assert_eq!(
            parse("Shift+F8"),
            Ok(Binding::Key(Shortcut::new(
                Some(Modifiers::SHIFT),
                Code::F8
            )))
        );
        assert_eq!(parse("off"), Ok(Binding::Off));
        assert_eq!(parse("Fn").is_ok(), cfg!(target_os = "macos"));
        for bad in ["", "ctrl+", "Ctrl++X", "Alt+Control", "A+B", "Fn+J"] {
            assert!(parse(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn status_has_the_keys_of_voice_shortcut() {
        let json = serde_json::to_value(Status {
            shortcut: "auto".into(),
            active: None,
        })
        .unwrap();
        assert_eq!(json, serde_json::json!({ "shortcut": "auto", "active": null }));
    }
}
