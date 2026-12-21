//! Esc Esc is a persistent stop latch, including between computer tool calls.
//! The macOS monitor does not consume Escape and also witnesses local consent.
//! The legacy Escape shortcut fallback is available only for an active Live
//! session; it is not sufficient to authorize any computer input.
use std::{
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Shortcut, ShortcutState};

const WINDOW: Duration = Duration::from_millis(600);

#[derive(Default)]
pub struct DoubleTap {
    last: Option<Instant>,
}

impl DoubleTap {
    /// True when this press completes a double press.
    pub fn press(&mut self, now: Instant) -> bool {
        match self
            .last
            .take_if(|t| now.saturating_duration_since(*t) <= WINDOW)
        {
            Some(_) => true,
            None => {
                self.last = Some(now);
                false
            }
        }
    }
}

static COMPUTER: AtomicBool = AtomicBool::new(false);
static AUTO_PAUSE: AtomicBool = AtomicBool::new(false);
static LIVE: AtomicBool = AtomicBool::new(false);
static NATIVE: AtomicBool = AtomicBool::new(false);
static TAP: Mutex<DoubleTap> = Mutex::new(DoubleTap { last: None });
static VIA_SHORTCUT: AtomicBool = AtomicBool::new(false);

fn escape() -> Shortcut {
    Shortcut::new(None, Code::Escape)
}

fn stop_requested(tap: &mut DoubleTap, computer_enabled: bool, live: bool, at: Instant) -> bool {
    (computer_enabled || live) && tap.press(at)
}

fn pressed(app: &AppHandle) {
    let computer = COMPUTER.load(Ordering::SeqCst);
    if stop_requested(
        &mut TAP.lock().unwrap(),
        computer,
        LIVE.load(Ordering::SeqCst),
        Instant::now(),
    ) {
        if computer {
            crate::computer::pause(app);
        }
        let _ = app.emit_to("main", "live://stop", ());
    }
}

#[cfg(target_os = "macos")]
fn takeover(app: &AppHandle) {
    if COMPUTER.load(Ordering::SeqCst)
        && AUTO_PAUSE.load(Ordering::SeqCst)
        && app
            .state::<crate::computer::Controller>()
            .enabled_and_running()
    {
        crate::computer::pause(app);
        let _ = app.emit_to("main", "live://stop", ());
    }
}

fn install_fallback(app: &AppHandle) -> Result<(), String> {
    let manager = app.global_shortcut();
    if manager.is_registered(escape()) {
        return Err(tr!(
            "Esc jest już używany w Desk",
            "Esc is already in use in Desk"
        )
        .into());
    }
    manager
        .on_shortcut(escape(), |app, _, event| {
            if event.state() == ShortcutState::Pressed {
                pressed(app);
            }
        })
        .map_err(|e| e.to_string())?;
    VIA_SHORTCUT.store(true, Ordering::SeqCst);
    Ok(())
}

fn remove_fallback(app: &AppHandle) {
    if VIA_SHORTCUT.swap(false, Ordering::SeqCst) {
        let _ = app.global_shortcut().unregister(escape());
    }
}

/// Turns the Esc Esc guard on or off. Runs on the AppKit thread (sync command).
#[tauri::command]
pub fn live_guard(app: AppHandle, active: bool) -> Result<(), String> {
    LIVE.store(active, Ordering::SeqCst);
    apply_guard(&app)
}

/// Runs on the AppKit thread at startup and when options change, not per action.
pub fn configure_computer(app: &AppHandle, enabled: bool, auto_pause: bool) {
    if COMPUTER.swap(enabled, Ordering::SeqCst) != enabled {
        *TAP.lock().unwrap() = DoubleTap::default();
    }
    AUTO_PAUSE.store(auto_pause, Ordering::SeqCst);
    let _ = apply_guard(app);
}

pub fn require_computer_guard() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        if COMPUTER.load(Ordering::SeqCst) && NATIVE.load(Ordering::SeqCst) && monitor::available()
        {
            return Ok(());
        }
        Err("Nie działa straż Esc Esc. Włącz Monitorowanie wprowadzania dla Desk w ustawieniach macOS.".into())
    }
    #[cfg(not(target_os = "macos"))]
    Err("Sterowanie jest dostępne tylko na macOS.".into())
}

fn apply_guard(app: &AppHandle) -> Result<(), String> {
    let live = LIVE.load(Ordering::SeqCst);
    #[cfg(target_os = "macos")]
    {
        let want_native = (live || COMPUTER.load(Ordering::SeqCst)) && monitor::available();
        if want_native && !NATIVE.load(Ordering::SeqCst) {
            NATIVE.store(monitor::install(app).is_ok(), Ordering::SeqCst);
        } else if !want_native && NATIVE.swap(false, Ordering::SeqCst) {
            monitor::remove();
            crate::computer::clear_local_gesture(app);
        }
    }
    if live && !NATIVE.load(Ordering::SeqCst) {
        if !VIA_SHORTCUT.load(Ordering::SeqCst) {
            install_fallback(app)?;
        }
    } else {
        remove_fallback(app);
    }
    Ok(())
}

#[cfg(target_os = "macos")]
mod monitor {
    use block2::RcBlock;
    use objc2::{MainThreadMarker, rc::Retained, runtime::AnyObject};
    use objc2_app_kit::{
        NSEvent, NSEventMask as Mask, NSEventModifierFlags as Mods, NSEventType as Kind,
    };
    use objc2_core_graphics::{CGEvent, CGEventField as Field, CGEventSourceStateID};
    use std::{cell::RefCell, ptr::NonNull};
    use tauri::AppHandle;

    thread_local! {
        static MONITORS: RefCell<Vec<Retained<AnyObject>>> = const { RefCell::new(Vec::new()) };
    }

    pub fn available() -> bool {
        objc2::available!(macos = 10.15) && objc2_core_graphics::CGPreflightListenEventAccess()
    }

    fn physical(event: &NSEvent) -> bool {
        let Some(cg) = event.CGEvent() else {
            return false;
        };
        let get = |field| CGEvent::integer_value_field(Some(&cg), field);
        crate::computer::physical_input(
            get(Field::EventSourceUnixProcessID),
            get(Field::EventSourceStateID) == i64::from(CGEventSourceStateID::HIDSystemState.0),
            get(Field::EventSourceUserData),
        )
    }

    fn main_window_event(app: &AppHandle, event: &NSEvent) -> bool {
        let Some(mtm) = MainThreadMarker::new() else {
            return false;
        };
        let Some(window) = event.window(mtm) else {
            return false;
        };
        crate::main_window(app)
            .and_then(|w| w.ns_window().ok())
            .is_some_and(|main| {
                Retained::as_ptr(&window).cast::<std::ffi::c_void>() == main.cast_const()
                    && window.isKeyWindow()
            })
    }

    fn local_event(app: &AppHandle, event: &NSEvent) {
        use crate::computer::{
            GestureKind as Gesture, GesturePhase as Phase, record_local_gesture as record,
        };
        let kind = event.r#type();
        let key = matches!(kind, Kind::KeyDown | Kind::KeyUp).then(|| event.keyCode());
        // Stopping does not require the stricter provenance of granting consent.
        if kind == Kind::KeyDown && key == Some(0x35) && !event.isARepeat() {
            super::pressed(app);
        }
        if !physical(event) || !main_window_event(app, event) {
            crate::computer::clear_local_gesture(app);
            return;
        }
        let plain = !event
            .modifierFlags()
            .intersects(Mods::Command | Mods::Control | Mods::Option);
        match (kind, key) {
            (Kind::LeftMouseDown, _) if plain => record(app, Gesture::Pointer, Phase::Press),
            (Kind::LeftMouseUp, _) if plain => record(app, Gesture::Pointer, Phase::Release),
            (Kind::KeyDown, Some(0x24 | 0x4c)) if plain && !event.isARepeat() => {
                record(app, Gesture::Keyboard, Phase::Activate);
            }
            (Kind::KeyDown, Some(0x31)) if plain && !event.isARepeat() => {
                record(app, Gesture::Keyboard, Phase::Press);
            }
            (Kind::KeyUp, Some(0x31)) if plain => record(app, Gesture::Keyboard, Phase::Release),
            // Return normally generates the button click on keydown. Its
            // physical release does not issue another ticket or clear it.
            (Kind::KeyUp, Some(0x24 | 0x4c)) if plain => {}
            _ => crate::computer::clear_local_gesture(app),
        }
    }

    pub fn install(app: &AppHandle) -> Result<(), String> {
        let handle = app.clone();
        let global = RcBlock::new(move |e: NonNull<NSEvent>| {
            // SAFETY: AppKit owns the event for the callback duration.
            let event = unsafe { e.as_ref() };
            if event.r#type() == Kind::KeyDown && event.keyCode() == 0x35 {
                if !event.isARepeat() {
                    super::pressed(&handle);
                }
            } else if physical(event) {
                super::takeover(&handle);
            }
        });
        let global = NSEvent::addGlobalMonitorForEventsMatchingMask_handler(
            Mask::KeyDown
                | Mask::MouseMoved
                | Mask::LeftMouseDown
                | Mask::RightMouseDown
                | Mask::OtherMouseDown
                | Mask::LeftMouseDragged
                | Mask::RightMouseDragged,
            &global,
        )
        .ok_or("Cannot monitor global input")?;
        let handle = app.clone();
        let local = RcBlock::new(move |e: NonNull<NSEvent>| {
            // SAFETY: AppKit owns the event for the callback duration.
            local_event(&handle, unsafe { e.as_ref() });
            e.as_ptr()
        });
        // SAFETY: the handler returns the original event, still owned by AppKit.
        let local = unsafe {
            NSEvent::addLocalMonitorForEventsMatchingMask_handler(
                Mask::KeyDown
                    | Mask::KeyUp
                    | Mask::LeftMouseDown
                    | Mask::LeftMouseUp
                    | Mask::RightMouseDown
                    | Mask::OtherMouseDown,
                &local,
            )
        };
        let Some(local) = local else {
            // SAFETY: remove the monitor just installed exactly once.
            unsafe { NSEvent::removeMonitor(&global) };
            return Err("Cannot monitor local keys".into());
        };
        MONITORS.with_borrow_mut(|tokens| tokens.extend([global, local]));
        Ok(())
    }

    pub fn remove() {
        MONITORS.with_borrow_mut(|tokens| {
            for token in tokens.drain(..) {
                // SAFETY: AppKit's monitor handles, removed once.
                unsafe { NSEvent::removeMonitor(&token) };
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn two_escapes_within_600ms_stop_and_slow_or_single_ones_do_not() {
        let t0 = Instant::now();
        let ms = Duration::from_millis;
        let mut tap = DoubleTap::default();
        assert!(!tap.press(t0));
        assert!(tap.press(t0 + ms(600)));
        // A third press starts over: it is not a double with the second.
        assert!(!tap.press(t0 + ms(700)));
        assert!(!tap.press(t0 + ms(1400)));
        assert!(tap.press(t0 + ms(1500)));
    }

    #[test]
    fn esc_esc_latches_the_controller_while_enabled_but_idle() {
        let c = crate::computer::Controller::default();
        c.configure(true, false);
        assert!(!c.status().active);
        assert!(c.status().pending.is_empty());

        let now = Instant::now();
        let mut tap = DoubleTap::default();
        assert!(!stop_requested(&mut tap, true, false, now));
        if stop_requested(&mut tap, true, false, now + Duration::from_millis(100)) {
            c.pause();
        }
        assert!(c.status().paused);
        assert!(!c.enabled_and_running());
        assert!(crate::computer::require_status(&c.status()).is_err());
        c.resume();
        assert!(crate::computer::require_status(&c.status()).is_ok());
    }
}
