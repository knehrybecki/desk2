//! Register each accelerator with its own handler so the dropdown and
//! push-to-talk can coexist.
//!
//! Single-modifier hold-to-talk keys:
//! - **macOS**: `Fn` (via AppKit `FlagsChanged`).
//! - **Windows**: `RightCtrl` (default) or `RightAlt` (via Win32 `GetAsyncKeyState` on a background thread).
//! - **Linux X11**: `RightCtrl` (default) or `RightAlt` (via `libX11.so.6` `XQueryKeymap` on a background thread).
//! - **Linux Wayland**: global shortcuts outside Desk are blocked by the compositor; Desk reports this clearly without crashing.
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

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum HoldModifier {
    RightCtrl,
    RightAlt,
}

impl HoldModifier {
    fn as_str(self) -> &'static str {
        match self {
            Self::RightCtrl => "RightCtrl",
            Self::RightAlt => "RightAlt",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Binding {
    Off,
    #[cfg(target_os = "macos")]
    Fn,
    Modifier(HoldModifier),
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
        return Err(tr!(
            "Klawisz Fn działa tylko na macOS. Wybierz RightCtrl, RightAlt lub skrót klawiszowy.",
            "Fn is only supported on macOS. Choose RightCtrl, RightAlt, or a shortcut."
        )
        .into());
    }
    match text.to_ascii_lowercase().as_str() {
        "rightctrl" | "rightcontrol" | "rctrl" | "rcontrol" | "controlright" => {
            return Ok(Binding::Modifier(HoldModifier::RightCtrl));
        }
        "rightalt" | "ralt" | "altright" => {
            return Ok(Binding::Modifier(HoldModifier::RightAlt));
        }
        _ => {}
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
    #[serde(skip_serializing_if = "Option::is_none")]
    note: Option<String>,
}

fn wayland_note() -> String {
    tr!(
        "Na Waylandzie globalne skróty spoza Deska są blokowane przez system. Użyj sesji X11 lub skrótu w oknie Deska.",
        "On Wayland, global shortcuts outside Desk are blocked by the compositor. Use an X11 session or shortcuts inside Desk."
    )
    .into()
}

fn status(shortcuts: &Shortcuts) -> Status {
    let shortcut = fs::read_to_string(&shortcuts.path).unwrap_or_else(|_| "auto".into());
    let active = match *shortcuts.binding.lock().unwrap() {
        Binding::Off => None,
        #[cfg(target_os = "macos")]
        Binding::Fn => Some("Fn".into()),
        Binding::Modifier(m) => Some(m.as_str().into()),
        Binding::Key(key) => Some(key.into_string()),
    };
    let note = if crate::dropdown::is_wayland() && active.is_none() && !shortcut.trim().eq_ignore_ascii_case("off") {
        Some(wayland_note())
    } else {
        None
    };
    Status { shortcut, active, note }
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
    // Right ⌘ on macOS, Right Alt on Windows / Linux X11 held alone says a short command.
    super::quick_key::install(app);
    // Register conflict-free `⌥⇧D` (`Alt+Shift+D`) as a system-wide Quick Write dictation toggle.
    if !crate::dropdown::is_wayland()
        && let Ok(key) = GLOBAL_DICTATE_TOGGLE.parse::<Shortcut>()
    {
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
            super::hold_error(app, e);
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
        Binding::Modifier(modifier) => {
            #[cfg(any(windows, target_os = "linux"))]
            {
                modifier_key::install(app, modifier)?;
                super::quick_key::set_suspended(modifier == HoldModifier::RightAlt);
                Ok(())
            }
            #[cfg(not(any(windows, target_os = "linux")))]
            {
                let _ = (app, modifier);
                Err(tr!(
                    "Na macOS użyj klawisza Fn lub skrótu klawiszowego.",
                    "On macOS, use Fn or a keyboard shortcut."
                )
                .into())
            }
        }
        Binding::Key(key) => {
            if crate::dropdown::is_wayland() {
                return Err(wayland_note());
            }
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
        Binding::Modifier(_) => {
            #[cfg(any(windows, target_os = "linux"))]
            {
                modifier_key::remove();
                super::quick_key::set_suspended(false);
            }
            Ok(())
        }
        Binding::Key(key) => {
            if crate::dropdown::is_wayland() {
                return Ok(());
            }
            app.global_shortcut()
                .unregister(key)
                .map_err(|e| e.to_string())
        }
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
        if crate::dropdown::is_wayland() {
            return change(Binding::Off);
        }
        #[cfg(target_os = "macos")]
        if change(Binding::Fn).is_ok() {
            return Ok(());
        }
        #[cfg(any(windows, target_os = "linux"))]
        if change(Binding::Modifier(HoldModifier::RightCtrl)).is_ok() {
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

/// Pure hold-to-talk edge detector used by Windows and Linux X11 background threads:
/// starts hold only when the modifier is pressed alone (so `RightCtrl+C` never starts dictation)
/// and ends hold as soon as the key is released.
#[cfg(any(windows, target_os = "linux", test))]
#[derive(Default)]
struct ModifierHold {
    active: bool,
    spoiled: bool,
}

#[cfg(any(windows, target_os = "linux", test))]
impl ModifierHold {
    fn step(&mut self, target_down: bool, other_down: bool) -> Option<bool> {
        if !target_down {
            self.spoiled = false;
            if self.active {
                self.active = false;
                return Some(false);
            }
            return None;
        }
        if !self.active && !self.spoiled {
            if other_down {
                self.spoiled = true;
                return None;
            }
            self.active = true;
            return Some(true);
        }
        None
    }
}

#[cfg(windows)]
mod modifier_key {
    use super::{HoldModifier, ModifierHold, held};
    use crate::voice::quick_key::win_other_pressed;
    use std::sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    };
    use std::time::Duration;
    use tauri::AppHandle;

    const VK_RCONTROL: i32 = 0xA3;
    const VK_RMENU: i32 = 0xA5;

    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetAsyncKeyState(vkey: i32) -> i16;
    }

    fn key_down(vk: i32) -> bool {
        // SAFETY: Win32 thread-safe key state query.
        (unsafe { GetAsyncKeyState(vk) } as u16 & 0x8000) != 0
    }

    static STOP: Mutex<Option<Arc<AtomicBool>>> = Mutex::new(None);

    pub fn install(app: &AppHandle, modifier: HoldModifier) -> Result<(), String> {
        remove();
        let vk = match modifier {
            HoldModifier::RightCtrl => VK_RCONTROL,
            HoldModifier::RightAlt => VK_RMENU,
        };
        let stop = Arc::new(AtomicBool::new(false));
        *STOP.lock().unwrap_or_else(|e| e.into_inner()) = Some(stop.clone());
        let app = app.clone();
        std::thread::Builder::new()
            .name("voice-hold-win".into())
            .spawn(move || {
                let mut state = ModifierHold::default();
                while !stop.load(Ordering::Acquire) {
                    std::thread::sleep(Duration::from_millis(25));
                    let down = key_down(vk);
                    let other = if down && !state.active {
                        win_other_pressed(vk, key_down)
                    } else {
                        false
                    };
                    if let Some(pressed) = state.step(down, other) {
                        held(&app, pressed);
                    }
                }
                if state.active {
                    held(&app, false);
                }
            })
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn remove() {
        if let Some(stop) = STOP.lock().unwrap_or_else(|e| e.into_inner()).take() {
            stop.store(true, Ordering::Release);
        }
    }
}

#[cfg(target_os = "linux")]
mod modifier_key {
    use super::{HoldModifier, ModifierHold, held, wayland_note};
    use crate::voice::quick_key::x11_keymap_state;
    use std::ffi::{c_char, c_int, c_ulong, c_void};
    use std::sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    };
    use std::time::Duration;
    use tauri::AppHandle;

    const XK_CONTROL_R: c_ulong = 0xffe4;
    const XK_ALT_R: c_ulong = 0xffea;
    const XK_ISO_LEVEL3_SHIFT: c_ulong = 0xfe03;

    type XOpenDisplayFn = unsafe extern "C" fn(*const c_char) -> *mut c_void;
    type XCloseDisplayFn = unsafe extern "C" fn(*mut c_void) -> c_int;
    type XKeysymToKeycodeFn = unsafe extern "C" fn(*mut c_void, c_ulong) -> u8;
    type XQueryKeymapFn = unsafe extern "C" fn(*mut c_void, *mut u8) -> c_int;

    static STOP: Mutex<Option<Arc<AtomicBool>>> = Mutex::new(None);

    pub fn install(app: &AppHandle, modifier: HoldModifier) -> Result<(), String> {
        if crate::dropdown::is_wayland() {
            return Err(wayland_note());
        }
        // Verify libX11 + DISPLAY are reachable before spawning the watcher thread.
        let lib = unsafe { libloading::Library::new("libX11.so.6") }
            .map_err(|_| "Brak biblioteki libX11.so.6 do globalnych skrótów na X11.".to_string())?;
        let display_ok = unsafe {
            let open = lib
                .get::<XOpenDisplayFn>(b"XOpenDisplay\0")
                .map_err(|e| e.to_string())?;
            let close = lib
                .get::<XCloseDisplayFn>(b"XCloseDisplay\0")
                .map_err(|e| e.to_string())?;
            let d = open(std::ptr::null());
            if d.is_null() {
                false
            } else {
                close(d);
                true
            }
        };
        if !display_ok {
            return Err("Brak aktywnego serwera X11 (DISPLAY) dla globalnego skrótu.".into());
        }
        drop(lib);

        remove();
        let stop = Arc::new(AtomicBool::new(false));
        *STOP.lock().unwrap_or_else(|e| e.into_inner()) = Some(stop.clone());
        let app = app.clone();
        std::thread::Builder::new()
            .name("voice-hold-x11".into())
            .spawn(move || {
                let Ok(lib) = (unsafe { libloading::Library::new("libX11.so.6") }) else {
                    return;
                };
                let (open_display, close_display, keysym_to_kc, query_keymap) = unsafe {
                    let Ok(open_display) = lib.get::<XOpenDisplayFn>(b"XOpenDisplay\0") else { return };
                    let Ok(close_display) = lib.get::<XCloseDisplayFn>(b"XCloseDisplay\0") else { return };
                    let Ok(keysym_to_kc) = lib.get::<XKeysymToKeycodeFn>(b"XKeysymToKeycode\0") else { return };
                    let Ok(query_keymap) = lib.get::<XQueryKeymapFn>(b"XQueryKeymap\0") else { return };
                    (open_display, close_display, keysym_to_kc, query_keymap)
                };
                let display = unsafe { open_display(std::ptr::null()) };
                if display.is_null() {
                    return;
                }
                let syms: &[c_ulong] = match modifier {
                    HoldModifier::RightCtrl => &[XK_CONTROL_R],
                    HoldModifier::RightAlt => &[XK_ALT_R, XK_ISO_LEVEL3_SHIFT],
                };
                let mut targets = Vec::new();
                for &sym in syms {
                    let kc = unsafe { keysym_to_kc(display, sym) };
                    if kc != 0 && !targets.contains(&kc) {
                        targets.push(kc);
                    }
                }
                if targets.is_empty() {
                    unsafe { close_display(display) };
                    return;
                }
                let mut state = ModifierHold::default();
                let mut keymap = [0u8; 32];
                while !stop.load(Ordering::Acquire) {
                    std::thread::sleep(Duration::from_millis(25));
                    unsafe { query_keymap(display, keymap.as_mut_ptr()) };
                    let (down, other) = x11_keymap_state(&keymap, &targets);
                    if let Some(pressed) = state.step(down, other) {
                        held(&app, pressed);
                    }
                }
                if state.active {
                    held(&app, false);
                }
                unsafe { close_display(display) };
            })
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn remove() {
        if let Some(stop) = STOP.lock().unwrap_or_else(|e| e.into_inner()).take() {
            stop.store(true, Ordering::Release);
        }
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
        assert_eq!(parse("RightCtrl"), Ok(Binding::Modifier(HoldModifier::RightCtrl)));
        assert_eq!(parse("rctrl"), Ok(Binding::Modifier(HoldModifier::RightCtrl)));
        assert_eq!(parse("RightControl"), Ok(Binding::Modifier(HoldModifier::RightCtrl)));
        assert_eq!(parse("RightAlt"), Ok(Binding::Modifier(HoldModifier::RightAlt)));
        assert_eq!(parse("ralt"), Ok(Binding::Modifier(HoldModifier::RightAlt)));
        for bad in ["", "ctrl+", "Ctrl++X", "Alt+Control", "A+B", "Fn+J"] {
            assert!(parse(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn modifier_hold_ignores_combos_and_releases_cleanly() {
        let mut h = ModifierHold::default();
        assert_eq!(h.step(false, false), None);
        // Pressed alone -> starts hold.
        assert_eq!(h.step(true, false), Some(true));
        // Held -> no duplicate start.
        assert_eq!(h.step(true, false), None);
        // Released -> stops hold.
        assert_eq!(h.step(false, false), Some(false));
        // Pressed together with another key -> spoiled, never starts.
        assert_eq!(h.step(true, true), None);
        assert_eq!(h.step(true, false), None);
        assert_eq!(h.step(false, false), None);
        // Next solo press works again.
        assert_eq!(h.step(true, false), Some(true));
    }

    #[test]
    fn status_has_the_keys_of_voice_shortcut() {
        let json = serde_json::to_value(Status {
            shortcut: "auto".into(),
            active: None,
            note: None,
        })
        .unwrap();
        assert_eq!(json, serde_json::json!({ "shortcut": "auto", "active": null }));
    }
}
