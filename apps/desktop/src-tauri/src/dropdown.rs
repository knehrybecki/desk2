//! Dropdown, like iTerm's hotkey window: ⌘` (Ctrl+` on Windows and Linux, or
//! any shortcut set in Options) slides desk's window down from the top of the
//! screen under the mouse, and pressing it again slides it back up and gives
//! the focus back to the app you were in. While dropped down the window spans
//! the screen's width under the menu bar, floats above other apps, follows you
//! to every Space and hides when another app takes the focus (Options can turn
//! that off). Its height is kept when you drag its edge; it cannot be moved
//! off the top. The button in place of the traffic lights, or turning the
//! shortcut off, puts the window back where it was.
//!
//! On macOS desk turns into an accessory app while docked, like iTerm's
//! hotkey window: the menu bar keeps the menus of the app you were in, and
//! desk leaves the Dock and ⌘Tab (its window cannot become an NSPanel: tao's
//! window class carries its own state).
//!
//! Nothing happens while desk is locked: the lock keeps the window in front.

use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use crate::window_place::{self as place, Place};
use tauri::{AppHandle, Emitter, LogicalSize, Manager, Window};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

/// One step of the slide, about two frames.
const FRAME: Duration = Duration::from_millis(8);
/// Time for the focus to arrive after taking it again.
const FOCUS_SETTLE: Duration = Duration::from_millis(100);
/// How long becoming an accessory app takes to deactivate desk, at most.
const POLICY_SETTLE: Duration = Duration::from_millis(250);

/// ⌘` on macOS, Ctrl+` elsewhere (with Shift, ` is ~ on most layouts).
pub const DEFAULT_HOTKEY: &str = if cfg!(target_os = "macos") {
    "Super+Backquote"
} else {
    "Control+Backquote"
};

/// The window's minimum size while docked, so its edge can make it short
/// (tauri.conf.json has the usual one).
const DOCKED_MIN: LogicalSize<f64> = LogicalSize::new(400.0, 120.0);
const NORMAL_MIN: LogicalSize<f64> = LogicalSize::new(800.0, 500.0);
/// A place for the window when it cannot say where it is.
const SOMEWHERE: Place = Place { x: 0.0, y: 0.0, width: 1600.0, height: 1000.0 };

pub struct Dropdown {
    layout_path: PathBuf,
    /// The window's place before it first dropped down; Some while docked.
    normal: Mutex<Option<Place>>,
    /// A slide is running; presses in the meantime are dropped.
    sliding: AtomicBool,
    /// The shortcut registered now.
    hotkey: Mutex<Option<Shortcut>>,
}

impl Dropdown {
    pub fn new(layout_path: PathBuf) -> Self {
        Self {
            layout_path,
            normal: Mutex::new(None),
            sliding: AtomicBool::new(false),
            hotkey: Mutex::new(None),
        }
    }

    fn options(&self) -> crate::layout::Layout {
        crate::layout::load(&self.layout_path)
    }

    pub(crate) fn docked(&self) -> bool {
        self.normal.lock().unwrap().is_some()
    }
}

/// Converts a shortcut string saved in `layout.keys` (e.g. `"⌘`"`, `"⌘⌥G"`,
/// `"Ctrl+Shift+Space"`) into a `tauri-plugin-global-shortcut` accelerator string.
/// Returns `Ok(None)` when the combo is explicitly empty (unbound).
pub fn combo_to_accelerator(combo: &str, mac: bool) -> Result<Option<String>, String> {
    let mut rest = combo.trim();
    if rest.is_empty() {
        return Ok(None);
    }
    let mut super_key = false;
    let mut ctrl = false;
    let mut alt = false;
    let mut shift = false;
    while !rest.is_empty() {
        if let Some(next) = rest.strip_prefix('⌘') {
            if mac {
                super_key = true;
            } else {
                ctrl = true;
                shift = true;
            }
            rest = next;
        } else if let Some(next) = rest.strip_prefix("Ctrl+") {
            ctrl = true;
            rest = next;
        } else if let Some(next) = rest.strip_prefix("Control+") {
            ctrl = true;
            rest = next;
        } else if let Some(next) = rest.strip_prefix('⌥') {
            alt = true;
            rest = next;
        } else if let Some(next) = rest.strip_prefix("Alt+") {
            alt = true;
            rest = next;
        } else if let Some(next) = rest.strip_prefix('⇧') {
            shift = true;
            rest = next;
        } else if let Some(next) = rest.strip_prefix("Shift+") {
            shift = true;
            rest = next;
        } else {
            break;
        }
    }
    if rest.is_empty() {
        return Err(tr!(format!("nieprawidłowy skrót: {combo}"), format!("invalid shortcut: {combo}")));
    }
    let key = match rest.to_lowercase().as_str() {
        "`" | "backquote" => "Backquote".to_string(),
        "spacja" | "space" | " " => "Space".to_string(),
        "↵" | "enter" => "Enter".to_string(),
        "⌫" | "backspace" => "Backspace".to_string(),
        "⎋" | "escape" | "esc" => "Escape".to_string(),
        "↑" | "arrowup" => "ArrowUp".to_string(),
        "↓" | "arrowdown" => "ArrowDown".to_string(),
        "←" | "arrowleft" => "ArrowLeft".to_string(),
        "→" | "arrowright" => "ArrowRight".to_string(),
        "-" => "Minus".to_string(),
        "=" => "Equal".to_string(),
        "[" => "BracketLeft".to_string(),
        "]" => "BracketRight".to_string(),
        "\\" => "Backslash".to_string(),
        ";" => "Semicolon".to_string(),
        "'" => "Quote".to_string(),
        "," => "Comma".to_string(),
        "." => "Period".to_string(),
        "/" => "Slash".to_string(),
        other if other.len() == 1 && other.as_bytes()[0].is_ascii_alphabetic() => {
            format!("Key{}", other.to_ascii_uppercase())
        }
        other if other.len() == 1 && other.as_bytes()[0].is_ascii_digit() => {
            format!("Digit{other}")
        }
        other
            if other.starts_with('f')
                && other.len() <= 3
                && other[1..].parse::<u8>().is_ok_and(|n| (1..=24).contains(&n)) =>
        {
            other.to_ascii_uppercase()
        }
        _ => rest.to_string(),
    };
    let mut parts = Vec::with_capacity(5);
    if super_key {
        parts.push("Super");
    }
    if ctrl {
        parts.push("Control");
    }
    if alt {
        parts.push("Alt");
    }
    if shift {
        parts.push("Shift");
    }
    parts.push(&key);
    Ok(Some(parts.join("+")))
}

/// Resolves the active dropdown accelerator from `layout.keys["dropdown"]`,
/// falling back to `layout.dropdown_hotkey` and `DEFAULT_HOTKEY` when not overridden.
pub fn resolve_dropdown_hotkey(options: &crate::layout::Layout, mac: bool) -> Result<Option<String>, String> {
    if let Some(override_combo) = options.keys.get("dropdown") {
        return combo_to_accelerator(override_combo, mac);
    }
    let text = if options.dropdown_hotkey.is_empty() {
        DEFAULT_HOTKEY
    } else {
        &options.dropdown_hotkey
    };
    Ok(Some(text.to_string()))
}

fn parse_hotkey(options: &crate::layout::Layout) -> Result<Option<Shortcut>, String> {
    match resolve_dropdown_hotkey(options, cfg!(target_os = "macos"))? {
        Some(text) => Ok(Some(
            text.parse::<Shortcut>()
                .map_err(|e| tr!(format!("skrót {text}: {e}"), format!("shortcut {text}: {e}")))?,
        )),
        None => Ok(None),
    }
}

/// Replaces `current` with `wanted` atomically: validates conflicts and registers
/// `new` before unregistering `old` so a failed registration never drops the active hotkey.
fn swap_hotkey<S: Copy + PartialEq>(
    current: &mut Option<S>,
    wanted: Option<S>,
    is_registered: impl Fn(S) -> bool,
    register: impl Fn(S) -> Result<(), String>,
    unregister: impl Fn(S),
) -> Result<(), String> {
    if *current == wanted {
        return Ok(());
    }
    if let Some(new) = wanted {
        if is_registered(new) {
            return Err(tr!("Skrót jest już używany w Desk", "Shortcut already in use in Desk").into());
        }
        register(new)?;
        if let Some(old) = current.replace(new) {
            unregister(old);
        }
    } else if let Some(old) = current.take() {
        unregister(old);
    }
    Ok(())
}

/// Register the shortcut as Options say, and fit or release a docked window
/// (the height changed, or the shortcut was turned off).
pub fn apply(app: &AppHandle) -> Result<(), String> {
    apply_with_keys(app, None)
}

/// Like [`apply`], validating and registering against `keys_override` before the caller
/// persists the new shortcut map to `layout.json`.
pub fn apply_with_keys(
    app: &AppHandle,
    keys_override: Option<std::collections::BTreeMap<String, String>>,
) -> Result<(), String> {
    let dropdown = app.state::<Dropdown>();
    let mut options = dropdown.options();
    let explicit_rebind = keys_override.is_some();
    if let Some(keys) = keys_override {
        options.keys = keys;
    }
    let wanted = if options.dropdown {
        parse_hotkey(&options)?
    } else {
        if explicit_rebind {
            let _ = parse_hotkey(&options)?;
        }
        None
    };
    {
        let mut hotkey = dropdown.hotkey.lock().unwrap();
        let shortcuts = app.global_shortcut();
        swap_hotkey(
            &mut hotkey,
            wanted,
            |key| shortcuts.is_registered(key),
            |new| {
                // Taken by another app (iTerm's hotkey...): say so without dropping old.
                shortcuts
                    .on_shortcut(new, |app, _, event| {
                        if event.state() == ShortcutState::Pressed {
                            toggle(app);
                        }
                    })
                    .map_err(|e| {
                        let key = new.into_string();
                        tr!(format!("skrót {key}: {e}"), format!("shortcut {key}: {e}"))
                    })
            },
            |old| {
                let _ = shortcuts.unregister(old);
            },
        )?;
    }
    let Some(window) = crate::main_window(app) else {
        return Ok(());
    };
    if !dropdown.docked() {
        return Ok(());
    }
    if options.dropdown {
        if window.is_visible().unwrap_or(false) {
            place::put(&window, frame(&window, options.dropdown_height));
        }
    } else {
        undock(app, &window);
    }
    Ok(())
}

/// The shortcut was pressed: down if desk is not in front, up if it is.
pub fn toggle(app: &AppHandle) {
    if app.state::<crate::lock::Lock>().is_locked() {
        return;
    }
    let Some(window) = crate::main_window(app) else {
        return;
    };
    let dropdown = app.state::<Dropdown>();
    let shown = dropdown.docked()
        && window.is_visible().unwrap_or(false)
        && !window.is_minimized().unwrap_or(false)
        && window.is_focused().unwrap_or(false);
    if shown {
        slide_up(app, window);
    } else {
        slide_down(app, window);
    }
}

/// The window lost the focus: when another app took it (not a dialog of
/// desk's own), the dropdown goes up.
pub fn blurred(app: &AppHandle) {
    let dropdown = app.state::<Dropdown>();
    if !dropdown.docked() || dropdown.sliding.load(Ordering::SeqCst) {
        return;
    }
    if !dropdown.options().dropdown_autohide {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        // The focus may only be moving to a sheet or the file dialog.
        std::thread::sleep(Duration::from_millis(150));
        let Some(window) = crate::main_window(&app) else {
            return;
        };
        if app.state::<crate::lock::Lock>().is_locked()
            || !app.state::<Dropdown>().docked()
            || !window.is_visible().unwrap_or(false)
            || window.is_focused().unwrap_or(false)
            || app_active(&app)
        {
            return;
        }
        slide_up(&app, window);
    });
}

/// You dragged the docked window's edge: the page keeps the new height
/// ("dropdown-height", percent of the screen) for the next time.
pub fn resized(app: &AppHandle) {
    let Some(window) = held(app) else {
        return;
    };
    pin(&window);
    let (Some(screen), Some(at)) = (window.current_monitor().ok().flatten(), place::here(&window))
    else {
        return;
    };
    let area = place::work_area(&screen).height.max(1.0);
    let pct = (at.height * 100.0 / area).round() as u32;
    if pct.clamp(20, 100) != app.state::<Dropdown>().options().dropdown_height {
        let _ = app.emit("dropdown-height", pct.clamp(20, 100));
    }
}

/// The docked window was moved (a drag, or its top or side edge).
pub fn moved(app: &AppHandle) {
    if let Some(window) = held(app) {
        pin(&window);
    }
}

/// The docked window, while it rests (not sliding, desk not locked).
fn held(app: &AppHandle) -> Option<Window> {
    let dropdown = app.state::<Dropdown>();
    if !dropdown.docked()
        || dropdown.sliding.load(Ordering::SeqCst)
        || app.state::<crate::lock::Lock>().is_locked()
    {
        return None;
    }
    crate::main_window(app)
}

/// Keep the docked window at the top of its screen, full width: only its
/// bottom edge changes how tall it is (dragging the top one ends the same).
fn pin(window: &Window) {
    let Some(screen) = window.current_monitor().ok().flatten() else {
        return;
    };
    let area = place::work_area(&screen);
    let Some(at) = place::here(window) else {
        return;
    };
    let off = |a: f64, b: f64| (a - b).abs() > 0.5;
    if off(at.x, area.x) || off(at.y, area.y) || off(at.width, area.width) {
        place::put(window, Place { height: at.height, ..area });
    }
}

/// The button in place of the traffic lights: back to the ordinary window.
/// The shortcut stays on and brings the dropdown down again.
pub fn leave(app: &AppHandle) {
    // Locked, the window stays as the lock holds it.
    if app.state::<Dropdown>().sliding.load(Ordering::SeqCst)
        || app.state::<crate::lock::Lock>().is_locked()
    {
        return;
    }
    if let Some(window) = crate::main_window(app) {
        undock(app, &window);
    }
}

/// Where the dropdown goes: the top of the work area (under the menu bar) of
/// the screen with the mouse, full width, `height` percent tall.
fn frame(window: &Window, height: u32) -> Place {
    let monitors = window.available_monitors().unwrap_or_default();
    let screens: Vec<Place> = monitors.iter().map(place::screen).collect();
    let screen = place::cursor(window)
        .and_then(|at| place::under(&screens, at))
        .map(|i| monitors[i].clone())
        .or_else(|| window.current_monitor().ok().flatten())
        .or_else(|| window.primary_monitor().ok().flatten());
    match screen {
        Some(screen) => fit(place::work_area(&screen), height),
        None => Place { x: 0.0, y: 0.0, ..place::here(window).unwrap_or(SOMEWHERE) },
    }
}

/// The top `height` percent of `area`.
fn fit(area: Place, height: u32) -> Place {
    let pct = f64::from(height.clamp(20, 100));
    Place { height: (area.height * pct / 100.0).floor(), ..area }
}

fn slide_down(app: &AppHandle, window: Window) {
    let dropdown = app.state::<Dropdown>();
    if dropdown.sliding.swap(true, Ordering::SeqCst) {
        return;
    }
    let options = dropdown.options();
    let docking = {
        let mut normal = dropdown.normal.lock().unwrap();
        let docking = normal.is_none();
        if docking {
            *normal = Some(place::here(&window).unwrap_or(SOMEWHERE));
            float(app, &window, true);
        }
        docking
    };
    let duration = Duration::from_millis(options.dropdown_animation.into());
    let to = frame(&window, options.dropdown_height);
    let above = to.y - to.height;
    let _ = window.unminimize();
    place::put(&window, Place { y: above, ..to });
    #[cfg(target_os = "macos")]
    let _ = app.show();
    let _ = window.show();
    let _ = window.set_focus();
    let app = app.clone();
    std::thread::spawn(move || {
        slide(&window, to.x, above, to.y, duration);
        // Becoming an accessory app (the first time down) deactivates desk a
        // moment after it took the focus: take it again while still sliding,
        // or losing it would send the dropdown straight back up.
        if docking {
            std::thread::sleep(POLICY_SETTLE.saturating_sub(duration));
        }
        if !window.is_focused().unwrap_or(false) {
            let _ = window.set_focus();
            std::thread::sleep(FOCUS_SETTLE);
        }
        app.state::<Dropdown>().sliding.store(false, Ordering::SeqCst);
    });
}

fn slide_up(app: &AppHandle, window: Window) {
    let dropdown = app.state::<Dropdown>();
    if dropdown.sliding.swap(true, Ordering::SeqCst) {
        return;
    }
    let duration = Duration::from_millis(dropdown.options().dropdown_animation.into());
    let app = app.clone();
    std::thread::spawn(move || {
        let Some(at) = place::here(&window) else {
            app.state::<Dropdown>().sliding.store(false, Ordering::SeqCst);
            return;
        };
        slide(&window, at.x, at.y, at.y - at.height, duration);
        // Hiding the app hands the focus back to the one you were in.
        #[cfg(target_os = "macos")]
        let _ = app.hide();
        #[cfg(not(target_os = "macos"))]
        let _ = window.hide();
        place::move_to(&window, at.x, at.y);
        app.state::<Dropdown>().sliding.store(false, Ordering::SeqCst);
    });
}

/// Move the window at `x` from `from` to `to` down the screen in `duration`
/// (none: at once), fast at first and slowing down.
fn slide(window: &Window, x: f64, from: f64, to: f64, duration: Duration) {
    let steps = (duration.as_millis() / FRAME.as_millis()).max(1) as u32;
    for step in 1..=steps {
        place::move_to(window, x, from + (to - from) * ease(step, steps));
        if step < steps {
            std::thread::sleep(duration / steps);
        }
    }
}

/// How far along the slide is after `step` of `steps` (0 to 1, ease-out).
fn ease(step: u32, steps: u32) -> f64 {
    let t = f64::from(step) / f64::from(steps);
    1.0 - (1.0 - t).powi(3)
}

/// Back to the window desk had before the first ⌘`.
fn undock(app: &AppHandle, window: &Window) {
    let Some(normal) = app.state::<Dropdown>().normal.lock().unwrap().take() else {
        return;
    };
    float(app, window, false);
    place::put(window, normal);
    #[cfg(target_os = "macos")]
    let _ = app.show();
    let _ = window.show();
    let _ = window.set_focus();
}

/// Above other apps' windows and on every Space (on macOS also allowed next
/// to an app in full screen), or back to an ordinary window. The page hears
/// about it ("dropdown"): the top bar keeps no room for the traffic lights.
fn float(app: &AppHandle, window: &Window, on: bool) {
    let _ = window.set_always_on_top(on);
    let _ = window.set_visible_on_all_workspaces(on);
    let _ = window.set_min_size(Some(if on { DOCKED_MIN } else { NORMAL_MIN }));
    #[cfg(target_os = "macos")]
    {
        use tauri::ActivationPolicy as P;
        let _ = app.set_activation_policy(if on { P::Accessory } else { P::Regular });
        dropdown_window(window, on);
    }
    let _ = app.emit("dropdown", on);
}

/// No traffic lights while docked (like iTerm's hotkey window), free to slide
/// above the screen's top edge, and allowed on a Space with an app in full
/// screen.
#[cfg(target_os = "macos")]
fn dropdown_window(window: &Window, on: bool) {
    use objc2_app_kit::{NSWindow, NSWindowButton, NSWindowCollectionBehavior as B};
    let Ok(ptr) = window.ns_window() else {
        return;
    };
    let ptr = ptr as usize;
    unconstrained::set(on.then_some(ptr));
    let _ = window.run_on_main_thread(move || {
        // SAFETY: the NSWindow of desk's main window, used on the main thread.
        let ns = unsafe { &*(ptr as *const NSWindow) };
        let mut behavior = ns.collectionBehavior();
        behavior.set(B::FullScreenAuxiliary, on);
        ns.setCollectionBehavior(behavior);
        // Docked it stays at the top: no drag moves it (dropdown::pin
        // catches its edges).
        ns.setMovable(!on);
        for button in [
            NSWindowButton::CloseButton,
            NSWindowButton::MiniaturizeButton,
            NSWindowButton::ZoomButton,
        ] {
            if let Some(b) = ns.standardWindowButton(button) {
                b.setHidden(on);
            }
        }
    });
}

/// macOS keeps a window with a title bar below the menu bar, even when it is
/// moved by code, so the slide would never show. TaoWindow (tao's window
/// class) gets its own `constrainFrameRect:toScreen:` that lets the docked
/// window go where it is put and leaves every other window to NSWindow's.
#[cfg(target_os = "macos")]
mod unconstrained {
    use objc2::encode::Encode;
    use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
    use objc2::{ClassType, msg_send, sel};
    use objc2_app_kit::NSWindow;
    use objc2_foundation::NSRect;
    use std::sync::Once;
    use std::sync::atomic::{AtomicUsize, Ordering};

    /// The docked window's NSWindow, or 0.
    static DOCKED: AtomicUsize = AtomicUsize::new(0);

    pub fn set(window: Option<usize>) {
        static ADD: Once = Once::new();
        ADD.call_once(add_method);
        DOCKED.store(window.unwrap_or(0), Ordering::SeqCst);
    }

    unsafe extern "C-unwind" fn constrain(
        this: &AnyObject,
        _cmd: Sel,
        frame: NSRect,
        screen: Option<&AnyObject>,
    ) -> NSRect {
        if std::ptr::from_ref(this) as usize == DOCKED.load(Ordering::SeqCst) {
            return frame;
        }
        // SAFETY: NSWindow implements it; `this` is a TaoWindow, an NSWindow subclass.
        unsafe { msg_send![super(this, NSWindow::class()), constrainFrameRect: frame, toScreen: screen] }
    }

    fn add_method() {
        let Some(class) = AnyClass::get(c"TaoWindow") else {
            return;
        };
        let rect = NSRect::ENCODING;
        let types = std::ffi::CString::new(format!("{rect}@:{rect}@")).unwrap();
        type Constrain =
            unsafe extern "C-unwind" fn(&AnyObject, Sel, NSRect, Option<&AnyObject>) -> NSRect;
        // SAFETY: TaoWindow does not define this method, so it is added (not
        // replaced); the function matches the selector's signature and `types`.
        unsafe {
            let imp = std::mem::transmute::<Constrain, Imp>(constrain);
            objc2::ffi::class_addMethod(
                std::ptr::from_ref(class).cast_mut(),
                sel!(constrainFrameRect:toScreen:),
                imp,
                types.as_ptr(),
            );
        }
    }
}

/// desk is the active app (a dialog of its own may have the focus).
#[cfg(target_os = "macos")]
fn app_active(app: &AppHandle) -> bool {
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSApplication;
    let (tx, rx) = std::sync::mpsc::channel();
    let _ = app.run_on_main_thread(move || {
        if let Some(mtm) = MainThreadMarker::new() {
            let _ = tx.send(NSApplication::sharedApplication(mtm).isActive());
        }
    });
    rx.recv_timeout(Duration::from_secs(1)).unwrap_or(true)
}

#[cfg(not(target_os = "macos"))]
fn app_active(app: &AppHandle) -> bool {
    app.webview_windows()
        .values()
        .any(|w| w.is_focused().unwrap_or(false))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_slide_starts_fast_and_lands_exactly() {
        assert_eq!(ease(10, 10), 1.0);
        assert!(ease(1, 10) > 0.25, "first step covers a quarter");
        assert!(ease(5, 10) - ease(4, 10) > ease(10, 10) - ease(9, 10));
    }

    #[test]
    fn the_dropdown_fills_the_top_of_the_work_area() {
        let area = Place { x: 1512.0, y: -303.0, width: 2560.0, height: 1440.0 };
        assert_eq!(fit(area, 50), Place { height: 720.0, ..area });
        assert_eq!(fit(area, 5), Place { height: 288.0, ..area });
        assert_eq!(fit(area, 150), area);
    }

    #[test]
    fn default_hotkey_parses() {
        let s: Shortcut = DEFAULT_HOTKEY.parse().unwrap();
        assert_eq!(s.key, tauri_plugin_global_shortcut::Code::Backquote);
    }

    #[test]
    fn resolve_dropdown_hotkey_reads_rebound_keys_and_unbind() {
        let mut l = crate::layout::Layout::default();
        assert_eq!(
            resolve_dropdown_hotkey(&l, true).unwrap().as_deref(),
            Some(DEFAULT_HOTKEY)
        );
        l.keys.insert("dropdown".into(), "⌘⌥G".into());
        let mac_acc = resolve_dropdown_hotkey(&l, true).unwrap().unwrap();
        assert_eq!(mac_acc, "Super+Alt+KeyG");
        assert!(mac_acc.parse::<Shortcut>().is_ok());

        l.keys.insert("dropdown".into(), "Ctrl+Alt+`".into());
        let non_mac_acc = resolve_dropdown_hotkey(&l, false).unwrap().unwrap();
        assert_eq!(non_mac_acc, "Control+Alt+Backquote");
        assert!(non_mac_acc.parse::<Shortcut>().is_ok());

        l.keys.insert("dropdown".into(), "Ctrl+Shift+Space".into());
        let sp = resolve_dropdown_hotkey(&l, false).unwrap().unwrap();
        assert_eq!(sp, "Control+Shift+Space");
        assert!(sp.parse::<Shortcut>().is_ok());

        l.keys.insert("dropdown".into(), "⌘`".into());
        let win_cmd = resolve_dropdown_hotkey(&l, false).unwrap().unwrap();
        assert_eq!(win_cmd, "Control+Shift+Backquote");
        assert!(win_cmd.parse::<Shortcut>().is_ok());

        l.keys.insert("dropdown".into(), "".into());
        assert_eq!(resolve_dropdown_hotkey(&l, true).unwrap(), None);

        l.keys.insert("dropdown".into(), "⌘?".into());
        assert!(parse_hotkey(&l).is_err());
    }

    #[test]
    fn swap_hotkey_keeps_old_on_failure_and_registers_before_unregistering() {
        let events: std::cell::RefCell<Vec<&str>> = std::cell::RefCell::new(Vec::new());
        let mut current = Some("old");

        // Conflict with another Desk binding: old remains active.
        assert!(
            swap_hotkey(
                &mut current,
                Some("taken"),
                |k| k == "taken",
                |_| {
                    events.borrow_mut().push("reg");
                    Ok(())
                },
                |_| events.borrow_mut().push("unreg"),
            )
            .is_err()
        );
        assert_eq!(current, Some("old"));
        assert!(events.borrow().is_empty());

        // OS registration error: old is never unregistered.
        assert!(
            swap_hotkey(
                &mut current,
                Some("bad"),
                |_| false,
                |_| {
                    events.borrow_mut().push("reg-fail");
                    Err("busy".into())
                },
                |_| events.borrow_mut().push("unreg"),
            )
            .is_err()
        );
        assert_eq!(current, Some("old"));
        assert_eq!(*events.borrow(), vec!["reg-fail"]);

        // Successful swap: register new before unregistering old.
        events.borrow_mut().clear();
        swap_hotkey(
            &mut current,
            Some("new"),
            |_| false,
            |_| {
                events.borrow_mut().push("reg-new");
                Ok(())
            },
            |_| events.borrow_mut().push("unreg-old"),
        )
        .unwrap();
        assert_eq!(current, Some("new"));
        assert_eq!(*events.borrow(), vec!["reg-new", "unreg-old"]);

        // Unbind removes active hotkey.
        events.borrow_mut().clear();
        swap_hotkey(
            &mut current,
            None,
            |_| false,
            |_| Ok(()),
            |_| events.borrow_mut().push("unreg-new"),
        )
        .unwrap();
        assert_eq!(current, None);
        assert_eq!(*events.borrow(), vec!["unreg-new"]);
    }
}
