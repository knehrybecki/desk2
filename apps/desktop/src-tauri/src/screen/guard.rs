//! Esc Esc stops a Live screen session from anywhere on the Mac.
//!
//! While the guard is on, two Escape presses within 600 ms emit `live://stop`
//! to the main window. On macOS an NSEvent monitor watches without consuming
//! keys (needs Input Monitoring, like the Fn hold-to-talk key). Without that
//! access, and on other systems, Escape is registered as a global shortcut
//! instead: it works, but other apps lose Escape while a session is live.
use std::{
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Shortcut, ShortcutState};

const WINDOW: Duration = Duration::from_millis(600);

#[derive(Default)]
pub struct DoubleTap {
    last: Option<Instant>,
}

impl DoubleTap {
    /// True when this press completes a double press.
    pub fn press(&mut self, now: Instant) -> bool {
        match self.last.take_if(|t| now.saturating_duration_since(*t) <= WINDOW) {
            Some(_) => true,
            None => {
                self.last = Some(now);
                false
            }
        }
    }
}

static ACTIVE: AtomicBool = AtomicBool::new(false);
static TAP: Mutex<DoubleTap> = Mutex::new(DoubleTap { last: None });
static VIA_SHORTCUT: AtomicBool = AtomicBool::new(false);

fn escape() -> Shortcut {
    Shortcut::new(None, Code::Escape)
}

fn pressed(app: &AppHandle) {
    if !ACTIVE.load(Ordering::SeqCst) {
        return;
    }
    if TAP.lock().unwrap().press(Instant::now()) {
        let _ = app.emit_to("main", "live://stop", ());
    }
}

fn install(app: &AppHandle) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    if monitor::install(app).is_ok() {
        return Ok(());
    }
    let manager = app.global_shortcut();
    if manager.is_registered(escape()) {
        return Err(tr!("Esc jest już używany w Desk", "Esc is already in use in Desk").into());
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

fn remove(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    monitor::remove();
    if VIA_SHORTCUT.swap(false, Ordering::SeqCst) {
        let _ = app.global_shortcut().unregister(escape());
    }
}

/// Turns the Esc Esc guard on or off. Runs on the AppKit thread (sync command).
#[tauri::command]
pub fn live_guard(app: AppHandle, active: bool) -> Result<(), String> {
    if active == ACTIVE.load(Ordering::SeqCst) {
        return Ok(());
    }
    if active {
        *TAP.lock().unwrap() = DoubleTap::default();
        install(&app)?;
    } else {
        remove(&app);
    }
    ACTIVE.store(active, Ordering::SeqCst);
    Ok(())
}

#[cfg(target_os = "macos")]
mod monitor {
    use block2::RcBlock;
    use objc2::{rc::Retained, runtime::AnyObject};
    use objc2_app_kit::{NSEvent, NSEventMask};
    use std::{cell::RefCell, ptr::NonNull};
    use tauri::AppHandle;

    thread_local! {
        static MONITORS: RefCell<Vec<Retained<AnyObject>>> = const { RefCell::new(Vec::new()) };
    }

    fn keydown(app: &AppHandle, event: NonNull<NSEvent>) {
        // SAFETY: AppKit keeps the event alive during the callback.
        let event = unsafe { event.as_ref() };
        // kVK_Escape, and not a key repeat from holding it.
        if event.keyCode() == 0x35 && !event.isARepeat() {
            super::pressed(app);
        }
    }

    pub fn install(app: &AppHandle) -> Result<(), String> {
        if !objc2::available!(macos = 10.15) || !objc2_core_graphics::CGPreflightListenEventAccess()
        {
            return Err("Input Monitoring is off".into());
        }
        let handle = app.clone();
        let global = RcBlock::new(move |e| keydown(&handle, e));
        let global =
            NSEvent::addGlobalMonitorForEventsMatchingMask_handler(NSEventMask::KeyDown, &global)
                .ok_or("Cannot monitor global keys")?;
        let handle = app.clone();
        let local = RcBlock::new(move |e: NonNull<NSEvent>| {
            keydown(&handle, e);
            e.as_ptr()
        });
        // SAFETY: the handler returns the original event, still owned by AppKit.
        let local = unsafe {
            NSEvent::addLocalMonitorForEventsMatchingMask_handler(NSEventMask::KeyDown, &local)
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
}
