//! Esc Esc is a persistent stop latch, including between computer tool calls.
//! Two monitors watch input. The one for Desk's own windows needs no permission
//! and witnesses the person's consent. The one for the whole Mac needs Input
//! Monitoring; agents may not touch the computer without it.
//! A Live session is started, watched and answered by the person, so for it a
//! global Escape shortcut is enough. It takes Escape away from other
//! applications, so it is registered only while such a session works.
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
static LIVE: Mutex<Session> = Mutex::new(Session::new());
static NATIVE: AtomicBool = AtomicBool::new(false);
static TAP: Mutex<DoubleTap> = Mutex::new(DoubleTap { last: None });
static VIA_SHORTCUT: AtomicBool = AtomicBool::new(false);

/// The Live session, as far as the person lets it act.
struct Session {
    mode: Live,
    /// Counts the person's tasks. An action takes a moment, so it remembers
    /// the one it belongs to and does not go on in the next.
    task: u64,
    /// They stopped it. It holds until their next task.
    stopped: bool,
}

impl Session {
    const fn new() -> Self {
        Self { mode: Live::Off, task: 0, stopped: false }
    }

    /// Working means that the person has just given a task, or resumed it.
    fn enter(&mut self, mode: Live) {
        self.mode = mode;
        if mode == Live::Working {
            self.task += 1;
            self.stopped = false;
        }
    }

    /// The task that may act now. None while they have paused it.
    fn task(&self) -> Option<u64> {
        (self.mode == Live::Working && !self.stopped).then_some(self.task)
    }
}

pub(crate) fn stop_live() {
    LIVE.lock().unwrap().stopped = true;
}

fn live() -> Live {
    LIVE.lock().unwrap().mode
}

fn stopped() -> String {
    tr!("Zatrzymane. Nic nie wykonano.", "Stopped. Nothing was done.").into()
}

/// The task that an action started now belongs to.
pub fn live_task() -> Result<u64, String> {
    LIVE.lock().unwrap().task().ok_or_else(stopped)
}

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
        live() != Live::Off,
        Instant::now(),
    ) {
        stop_live();
        if computer {
            crate::computer::pause(app);
        }
        let _ = app.emit_to("main", "live://stop", ());
    }
}

/// The person used the Mac while an agent was acting on it. A Live session
/// notices this by itself (liveSession.ts) and can be resumed in one click.
#[cfg(target_os = "macos")]
fn takeover(app: &AppHandle) {
    if COMPUTER.load(Ordering::SeqCst)
        && AUTO_PAUSE.load(Ordering::SeqCst)
        && app.state::<crate::computer::Controller>().acting()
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

/// What the Live session does (`LiveGuard` in liveSession.ts).
#[derive(Clone, Copy, PartialEq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Live {
    Off,
    Listening,
    Working,
}

/// Escape is taken away from other applications only while Desk does a task and
/// nothing else would notice it.
fn takes_escape(live: Live, whole_mac_watched: bool) -> bool {
    live == Live::Working && !whole_mac_watched
}

/// Sets the Esc Esc guard. Runs on the AppKit thread (sync command).
#[tauri::command]
pub fn live_guard(app: AppHandle, mode: Live) -> Result<(), String> {
    LIVE.lock().unwrap().enter(mode);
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

/// The task still goes on, and Esc Esc works: without it a Live session may not
/// move anything.
pub fn require_live_guard(task: u64) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        if live_task()? != task {
            return Err(stopped());
        }
        if VIA_SHORTCUT.load(Ordering::SeqCst)
            || (NATIVE.load(Ordering::SeqCst) && monitor::available())
        {
            return Ok(());
        }
        Err(tr!(
            "Nie działa zatrzymywanie klawiszem Esc. Nic nie wykonano.",
            "Stopping with the Esc key does not work. Nothing was done."
        )
        .into())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = task;
        Err("Sterowanie jest dostępne tylko na macOS.".into())
    }
}

fn apply_guard(app: &AppHandle) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let watch = live() != Live::Off || COMPUTER.load(Ordering::SeqCst);
        // Always: a consent for the safety brake needs a press that a program cannot make (brake/consent.rs).
        if !monitor::watch_own_windows(app, true) {
            crate::computer::clear_local_gesture(app);
        }
        NATIVE.store(
            monitor::watch_everything(app, watch && monitor::available()),
            Ordering::SeqCst,
        );
    }
    if takes_escape(live(), NATIVE.load(Ordering::SeqCst)) {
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
    use std::{cell::RefCell, ptr::NonNull, sync::atomic::Ordering, thread::LocalKey};
    use tauri::AppHandle;

    type Token = RefCell<Option<Retained<AnyObject>>>;
    // AppKit's handles, touched on its thread only.
    thread_local! {
        static OWN: Token = const { RefCell::new(None) };
        static ALL: Token = const { RefCell::new(None) };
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
        use crate::brake::consent;
        use crate::computer::{
            GestureKind as Gesture, GesturePhase as Phase, record_local_gesture as record,
        };
        let kind = event.r#type();
        let key = matches!(kind, Kind::KeyDown | Kind::KeyUp).then(|| event.keyCode());
        // Stopping does not require the stricter provenance of granting consent.
        // Without a session or the monitor of the whole Mac there is nothing to
        // stop, and Esc Esc in a terminal must not leave control paused.
        if kind == Kind::KeyDown
            && key == Some(0x35)
            && !event.isARepeat()
            && (super::live() != super::Live::Off || super::NATIVE.load(Ordering::SeqCst))
        {
            super::pressed(app);
        }
        if !physical(event) || !main_window_event(app, event) {
            crate::computer::clear_local_gesture(app);
            consent::no_press();
            return;
        }
        let plain = !event
            .modifierFlags()
            .intersects(Mods::Command | Mods::Control | Mods::Option);
        let now = std::time::Instant::now();
        match (kind, key) {
            // A key that is held repeats; it is still the first press.
            (Kind::KeyDown, Some(0x24 | 0x4c | 0x31)) if plain && event.isARepeat() => {}
            (Kind::LeftMouseDown, _) | (Kind::KeyDown, Some(0x24 | 0x4c | 0x31)) if plain => consent::pressed(now),
            (Kind::LeftMouseUp, _) | (Kind::KeyUp, Some(0x24 | 0x4c | 0x31)) if plain => consent::released(now),
            _ => consent::no_press(),
        }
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

    /// Starts or ends one monitor; true while it works.
    fn switch(
        slot: &'static LocalKey<Token>,
        on: bool,
        start: impl FnOnce() -> Option<Retained<AnyObject>>,
    ) -> bool {
        slot.with_borrow_mut(|token| {
            if on && token.is_none() {
                *token = start();
            } else if !on && let Some(old) = token.take() {
                // SAFETY: AppKit's own handle, removed once.
                unsafe { NSEvent::removeMonitor(&old) };
            }
            token.is_some()
        })
    }

    /// Input in other applications. Needs Input Monitoring.
    pub fn watch_everything(app: &AppHandle, on: bool) -> bool {
        switch(&ALL, on, || {
            let handle = app.clone();
            let seen = RcBlock::new(move |e: NonNull<NSEvent>| {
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
            NSEvent::addGlobalMonitorForEventsMatchingMask_handler(
                Mask::KeyDown
                    | Mask::MouseMoved
                    | Mask::LeftMouseDown
                    | Mask::RightMouseDown
                    | Mask::OtherMouseDown
                    | Mask::LeftMouseDragged
                    | Mask::RightMouseDragged,
                &seen,
            )
        })
    }

    /// Input in Desk's own windows. Needs no permission.
    pub fn watch_own_windows(app: &AppHandle, on: bool) -> bool {
        switch(&OWN, on, || {
            let handle = app.clone();
            let seen = RcBlock::new(move |e: NonNull<NSEvent>| {
                // SAFETY: AppKit owns the event for the callback duration.
                local_event(&handle, unsafe { e.as_ref() });
                e.as_ptr()
            });
            // SAFETY: the handler returns the original event, still owned by AppKit.
            unsafe {
                NSEvent::addLocalMonitorForEventsMatchingMask_handler(
                    Mask::KeyDown
                        | Mask::KeyUp
                        | Mask::LeftMouseDown
                        | Mask::LeftMouseUp
                        | Mask::RightMouseDown
                        | Mask::OtherMouseDown,
                    &seen,
                )
            }
        })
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
    fn other_applications_keep_escape_unless_desk_does_a_task_and_cannot_see_it() {
        assert!(takes_escape(Live::Working, false));
        assert!(!takes_escape(Live::Working, true), "the monitor of the whole Mac sees it");
        assert!(!takes_escape(Live::Listening, false), "the bar only waits for a task");
        assert!(!takes_escape(Live::Off, false));
    }

    /// An action takes a moment: the pointer glides, a long text is typed in parts.
    #[test]
    fn a_stop_or_a_pause_ends_the_action_on_its_way_and_the_next_task_does_not_revive_it() {
        let mut session = Session::new();
        assert_eq!(session.task(), None, "nobody has given a task yet");
        session.enter(Live::Working);
        let gliding = session.task();
        assert!(gliding.is_some());
        session.enter(Live::Listening);
        assert_eq!(session.task(), None, "paused");
        session.enter(Live::Working);
        assert!(session.task().is_some(), "resumed");
        assert_ne!(session.task(), gliding);

        let gliding = session.task();
        session.enter(Live::Off);
        assert_eq!(session.task(), None, "ended with the Stop button");
        session.enter(Live::Working);
        assert_ne!(session.task(), gliding);

        let gliding = session.task();
        session.stopped = true;
        assert_eq!(session.task(), None, "Esc Esc");
        session.enter(Live::Working);
        assert!(session.task().is_some());
        assert_ne!(session.task(), gliding);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn after_a_stop_nothing_moves_until_the_person_gives_a_new_task() {
        let enter = |mode| LIVE.lock().unwrap().enter(mode);
        VIA_SHORTCUT.store(true, Ordering::SeqCst);
        enter(Live::Working);
        let first = live_task().unwrap();
        assert!(require_live_guard(first).is_ok());
        stop_live();
        let refused = require_live_guard(first).unwrap_err();
        assert!(refused.contains("Nic nie wykonano"), "{refused}");
        // Looking or listening on does not lift it, only a new task does.
        enter(Live::Listening);
        assert!(live_task().is_err());
        enter(Live::Working);
        assert!(require_live_guard(first).is_err(), "what was on its way stays stopped");
        let second = live_task().unwrap();
        assert!(require_live_guard(second).is_ok());
        VIA_SHORTCUT.store(false, Ordering::SeqCst);
        assert!(require_live_guard(second).is_err(), "no way to stop it, so no way to start");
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
        assert!(crate::computer::require_status(&c.status()).is_err());
        c.resume();
        assert!(crate::computer::require_status(&c.status()).is_ok());
    }
}
