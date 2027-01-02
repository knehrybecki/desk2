//! Esc Esc is a persistent stop latch, including between computer tool calls.
//! Two monitors watch input. The one for Desk's own windows needs no permission
//! and witnesses the person's consent. The one for the whole Mac needs Input
//! Monitoring; agents may not touch the computer without it.
//! A Live session is started, watched and answered by the person, so for it a
//! global Escape shortcut is enough. It takes Escape away from other
//! applications, so it is registered only while such a session works, or waits
//! to go on by itself.
use std::{
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter};
#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
use tauri::Manager;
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
static RECORDING: AtomicBool = AtomicBool::new(false);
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

    /// Working means that the person has just given a task, or resumed it. Returning means only that their hands have
    /// rested: it goes on with what waits, and never after a stop. False when it may not.
    fn enter(&mut self, mode: Live) -> bool {
        if mode == Live::Returning {
            if self.mode != Live::Yielded || self.stopped {
                return false;
            }
            self.task += 1;
            self.mode = Live::Working;
            return true;
        }
        self.mode = mode;
        if mode == Live::Working {
            self.task += 1;
            self.stopped = false;
        }
        true
    }

    /// The session is on and nobody has stopped it; it may be waiting for the person's hands to rest.
    fn watching(&self) -> bool {
        self.mode != Live::Off && !self.stopped
    }

    /// The task that may act now. None while they have paused it.
    fn task(&self) -> Option<u64> {
        (self.mode == Live::Working && !self.stopped).then_some(self.task)
    }
}

pub(crate) fn stop_live() {
    LIVE.lock().unwrap().stopped = true;
}

/// Tells a long reading that the person has stopped it. A stop holds until their next task, and a command is read before
/// that task begins: one from earlier must not cut short every reading that follows.
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub(crate) fn stops_from_now() -> impl Fn() -> bool {
    let stopped = || LIVE.lock().unwrap_or_else(|e| e.into_inner()).stopped;
    let before = stopped();
    move || !before && stopped()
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

/// The session may look at the person's hands, also while it waits for them.
pub fn require_live_watch() -> Result<(), String> {
    LIVE.lock().unwrap().watching().then_some(()).ok_or_else(stopped)
}

fn escape() -> Shortcut {
    Shortcut::new(None, Code::Escape)
}

pub(crate) fn recording() -> bool {
    RECORDING.load(Ordering::SeqCst)
}

#[cfg(target_os = "macos")]
pub(crate) fn input_monitoring_available() -> bool {
    monitor::available()
}

/// Enables or disables the OS global input monitor for step recording.
/// Dispatches to the AppKit main thread on macOS so `NSEvent` monitors are always managed there.
#[cfg_attr(not(any(target_os = "macos", target_os = "linux", target_os = "windows")), allow(dead_code))]
pub(crate) fn set_recording(app: &AppHandle, on: bool) -> Result<(), String> {
    RECORDING.store(on, Ordering::SeqCst);
    #[cfg(target_os = "macos")]
    {
        let handle = app.clone();
        super::on_main(app, move |_| {
            let res = apply_guard(&handle);
            if on && !NATIVE.load(Ordering::SeqCst) {
                RECORDING.store(false, Ordering::SeqCst);
                let _ = apply_guard(&handle);
                return Err(
                    tr!(
                        "Włącz Monitorowanie wprowadzania dla Desk w ustawieniach prywatności macOS.",
                        "Enable Input Monitoring for Desk in macOS Privacy & Security."
                    )
                    .into(),
                );
            }
            res
        })??;
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        apply_guard(app)
    }
}

/// Ensures the Windows Esc Esc and physical-consent-click hooks are active before replay playback starts.
#[cfg(target_os = "windows")]
pub(crate) fn ensure_replay_guard(app: &AppHandle) {
    let _ = apply_guard(app);
}

fn stop_requested(tap: &mut DoubleTap, computer_enabled: bool, live: bool, at: Instant) -> bool {
    (computer_enabled || live) && tap.press(at)
}

fn pressed(app: &AppHandle) {
    let computer = COMPUTER.load(Ordering::SeqCst);
    let rec = recording();
    let playing = super::replay::is_playing();
    let narrating = super::narration::is_active();
    if stop_requested(
        &mut TAP.lock().unwrap(),
        computer,
        live() != Live::Off || rec || playing || narrating,
        Instant::now(),
    ) {
        stop_live();
        if rec {
            super::replay::stop_on_escape(app);
        }
        if narrating {
            super::narration::stop_on_escape(app);
        }
        super::replay::stop_playback_on_escape();
        if computer {
            crate::computer::pause(app);
        }
        let _ = app.emit_to("main", "live://stop", ());
    }
}

/// The person used the computer while an agent was acting on it. A Live session
/// notices this by itself (liveSession.ts) and can be resumed in one click.
#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
fn takeover(app: &AppHandle) {
    if COMPUTER.load(Ordering::SeqCst)
        && AUTO_PAUSE.load(Ordering::SeqCst)
        && app.state::<crate::computer::Controller>().acting()
    {
        crate::computer::pause(app);
        let _ = app.emit_to("main", "live://stop", ());
    }
}

/// On Wayland the global shortcut reaches Desk only from windows of the old kind (XWayland), so Esc Esc would often do
/// nothing. There Desk moves and types nothing.
#[cfg(target_os = "linux")]
pub(crate) fn escape_is_heard() -> Result<(), String> {
    if !super::linux::on_wayland() {
        return Ok(());
    }
    Err(super::linux_logic::wayland_read_only_reason())
}

fn install_fallback(app: &AppHandle) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    escape_is_heard()?;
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
    /// The person has the mouse, and it goes on by itself once their hands have rested.
    Yielded,
    /// A way into `Working`, not a state: see `Session::enter`.
    Returning,
}

/// Escape is taken away from other applications only while Desk does a task, or
/// may go on with one by itself, and nothing else would notice it.
fn takes_escape(live: Live, whole_mac_watched: bool) -> bool {
    matches!(live, Live::Working | Live::Yielded) && !whole_mac_watched
}

/// Sets the Esc Esc guard. Runs on the AppKit thread (sync command).
#[tauri::command]
pub fn live_guard(app: AppHandle, mode: Live) -> Result<(), String> {
    if !LIVE.lock().unwrap().enter(mode) {
        return Err(stopped());
    }
    let watched = apply_guard(&app);
    // Nobody would see Esc Esc, so it does not go on by itself.
    if watched.is_err() && mode == Live::Returning {
        LIVE.lock().unwrap().enter(Live::Listening);
    }
    watched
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
    #[cfg(target_os = "linux")]
    {
        escape_is_heard()?;
        if COMPUTER.load(Ordering::SeqCst) && NATIVE.load(Ordering::SeqCst) {
            return Ok(());
        }
        Err(tr!(
            "Nie działa straż Esc Esc na X11. Upewnij się, że Desk działa w sesji X11 i sterowanie jest włączone.",
            "The X11 Esc Esc stop guard is not active. Make sure Desk runs in an X11 session and control is enabled."
        )
        .into())
    }
    #[cfg(target_os = "windows")]
    {
        if COMPUTER.load(Ordering::SeqCst) && NATIVE.load(Ordering::SeqCst) {
            return Ok(());
        }
        Err(tr!(
            "Nie działa straż Esc Esc w Windows. Uruchom Desk ponownie.",
            "The Esc Esc guard is not active on Windows. Restart Desk."
        )
        .into())
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    Err("Sterowanie komputerem nie jest dostępne na tym systemie.".into())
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
    #[cfg(target_os = "windows")]
    {
        if live_task()? != task {
            return Err(stopped());
        }
        if NATIVE.load(Ordering::SeqCst) || VIA_SHORTCUT.load(Ordering::SeqCst) {
            return Ok(());
        }
        Err(tr!(
            "Nie działa zatrzymywanie klawiszem Esc. Nic nie wykonano.",
            "Stopping with the Esc key does not work. Nothing was done."
        )
        .into())
    }
    #[cfg(target_os = "linux")]
    {
        if live_task()? != task {
            return Err(stopped());
        }
        escape_is_heard()?;
        if VIA_SHORTCUT.load(Ordering::SeqCst) || NATIVE.load(Ordering::SeqCst) {
            return Ok(());
        }
        Err(tr!(
            "Nie działa zatrzymywanie klawiszem Esc. Nic nie wykonano.",
            "Stopping with the Esc key does not work. Nothing was done."
        )
        .into())
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = task;
        Err("Sterowanie jest dostępne tylko na macOS, Windows i Linux.".into())
    }
}

fn apply_guard(app: &AppHandle) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let watch = live() != Live::Off || COMPUTER.load(Ordering::SeqCst) || RECORDING.load(Ordering::SeqCst);
        // Always: a consent for the safety brake needs a press that a program cannot make (brake/consent.rs).
        if !monitor::watch_own_windows(app, true) {
            crate::computer::clear_local_gesture(app);
        }
        NATIVE.store(
            monitor::watch_everything(app, watch && monitor::available()),
            Ordering::SeqCst,
        );
    }
    #[cfg(target_os = "linux")]
    {
        let watch = live() != Live::Off || COMPUTER.load(Ordering::SeqCst) || RECORDING.load(Ordering::SeqCst);
        if !linux_monitor::watch_own_windows(app) {
            crate::computer::clear_local_gesture(app);
        }
        let x11_ok = !super::linux::on_wayland() && super::linux::x11::x11_available();
        NATIVE.store(
            linux_monitor::watch_everything(app, watch && x11_ok),
            Ordering::SeqCst,
        );
    }
    #[cfg(target_os = "windows")]
    {
        let active = win_monitor::ensure_running(app);
        if !active {
            crate::computer::clear_local_gesture(app);
        }
        NATIVE.store(active, Ordering::SeqCst);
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

#[cfg(target_os = "linux")]
mod linux_monitor {
    use gtk::{gdk, prelude::*};
    use std::{
        sync::{
            Arc, Mutex, OnceLock,
            atomic::{AtomicBool, Ordering},
        },
        time::{Duration, Instant},
    };
    use tauri::{AppHandle, Manager};
    use x11rb::{connection::Connection as _, protocol::xproto::ConnectionExt as _};

    const XK_ESCAPE: u32 = 0xFF1B;

    static OWN_HOOKED: AtomicBool = AtomicBool::new(false);
    static X11_STOP: OnceLock<Mutex<Option<Arc<AtomicBool>>>> = OnceLock::new();

    fn stop_slot() -> &'static Mutex<Option<Arc<AtomicBool>>> {
        X11_STOP.get_or_init(|| Mutex::new(None))
    }

    fn key_down(keymap: &[u8; 32], keycode: u8) -> bool {
        let byte = usize::from(keycode / 8);
        let bit = keycode % 8;
        keymap.get(byte).is_some_and(|b| (b & (1 << bit)) != 0)
    }

    fn escape_keycode(conn: &x11rb::rust_connection::RustConnection) -> Option<u8> {
        let min_kc = conn.setup().min_keycode;
        let max_kc = conn.setup().max_keycode;
        let count = max_kc.saturating_sub(min_kc).saturating_add(1);
        let map = conn.get_keyboard_mapping(min_kc, count).ok()?.reply().ok()?;
        let per = map.keysyms_per_keycode as usize;
        if per == 0 {
            return None;
        }
        for (i, chunk) in map.keysyms.chunks(per).enumerate() {
            if chunk.first().copied() == Some(XK_ESCAPE) {
                return Some(min_kc.saturating_add(i as u8));
            }
        }
        None
    }

    /// Passive X11 global Esc Esc & takeover monitor using `XQueryKeymap`.
    /// Does not grab/steal Escape from other X11 applications.
    pub fn watch_everything(app: &AppHandle, on: bool) -> bool {
        let mut slot = stop_slot().lock().unwrap_or_else(|e| e.into_inner());
        if !on {
            if let Some(stop) = slot.take() {
                stop.store(true, Ordering::SeqCst);
            }
            return false;
        }
        if slot.is_some() {
            return true;
        }
        let Ok((conn, _)) = x11rb::connect(None) else {
            return false;
        };
        let Some(esc_kc) = escape_keycode(&conn) else {
            return false;
        };
        let stop = Arc::new(AtomicBool::new(false));
        *slot = Some(stop.clone());
        let handle = app.clone();
        std::thread::Builder::new()
            .name("desk-x11-guard".into())
            .spawn(move || {
                let mut esc_was_down = false;
                let mut prev_keys = [0u8; 32];
                while !stop.load(Ordering::SeqCst) {
                    let Ok(cookie) = conn.query_keymap() else {
                        break;
                    };
                    let Ok(reply) = cookie.reply() else {
                        break;
                    };
                    let keys = reply.keys;
                    let esc_now = key_down(&keys, esc_kc);
                    if esc_now && !esc_was_down {
                        super::pressed(&handle);
                    }
                    esc_was_down = esc_now;
                    // Any new physical key press while an agent is acting triggers takeover pause.
                    let desk_sending = super::super::linux::may_be_desk();
                    if !desk_sending && !esc_now {
                        let newly_pressed = keys
                            .iter()
                            .zip(prev_keys.iter())
                            .any(|(&now, &was)| (now & !was) != 0);
                        if newly_pressed {
                            super::takeover(&handle);
                        }
                    }
                    prev_keys = keys;
                    std::thread::sleep(Duration::from_millis(20));
                }
            })
            .is_ok()
    }

    fn is_plain(state: gdk::ModifierType) -> bool {
        !state.intersects(
            gdk::ModifierType::CONTROL_MASK
                | gdk::ModifierType::MOD1_MASK
                | gdk::ModifierType::SUPER_MASK
                | gdk::ModifierType::META_MASK,
        )
    }

    fn from_hardware(ev: &gdk::Event) -> bool {
        // XTest keeps its source device even when GTK delivers the event after the phone echo timeout.
        !ev.is_send_event()
            && ev.source_device().is_some_and(|device| device.name().is_some_and(|name| !name.contains("XTEST")))
            && !super::super::linux::may_be_desk()
    }

    // GTK sends keys to the window first, but WebKit handles button events before they
    // bubble to the window. Observe ::event on Desk's own view before WebKit handles them.
    fn watch_buttons(view: &gtk::Widget, record: impl Fn(Option<crate::computer::GesturePhase>) + 'static) {
        use crate::{brake::consent, computer::GesturePhase};
        view.connect_event(move |view, event| {
            if let Some(ev) = event.downcast_ref::<gdk::EventButton>() {
                let active = view.toplevel()
                    .and_then(|w| w.downcast::<gtk::Window>().ok())
                    .is_some_and(|w| w.is_active());
                if active && ev.button() == 1 && is_plain(ev.state()) && from_hardware(ev) {
                    let now = Instant::now();
                    super::super::replay::witness_consent_click(now);
                    if ev.event_type() == gdk::EventType::ButtonRelease {
                        consent::released(now);
                        record(Some(GesturePhase::Release));
                    } else {
                        consent::pressed(now);
                        record(Some(GesturePhase::Press));
                    }
                } else {
                    super::super::replay::clear_consent_click();
                    consent::no_press();
                    record(None);
                }
            }
            gtk::glib::Propagation::Proceed
        });
    }

    pub fn watch_own_windows(app: &AppHandle) -> bool {
        if OWN_HOOKED.load(Ordering::SeqCst) {
            return true;
        }
        let Some(view) = app.get_webview("main").filter(|v| v.window().label() == "main") else {
            return false;
        };
        let Ok(gtk_win) = view.window().gtk_window() else {
            return false;
        };
        if OWN_HOOKED.swap(true, Ordering::SeqCst) {
            return true;
        }
        let pointer = app.clone();
        if view.with_webview(move |platform| {
            use crate::computer::{GestureKind, clear_local_gesture, record_local_gesture};
            watch_buttons(platform.inner().upcast_ref(), move |phase| match phase {
                Some(phase) => record_local_gesture(&pointer, GestureKind::Pointer, phase),
                None => clear_local_gesture(&pointer),
            });
        }).is_err() {
            OWN_HOOKED.store(false, Ordering::SeqCst);
            return false;
        }
        let app_kd = app.clone();
        gtk_win.connect_key_press_event(move |w, ev| {
            use crate::computer::{GestureKind, GesturePhase, record_local_gesture};
            use gtk::gdk::keys::constants as k;
            let kv = ev.keyval();
            if kv == k::Escape && (super::live() != super::Live::Off || super::NATIVE.load(Ordering::SeqCst)) {
                super::pressed(&app_kd);
            }
            if !from_hardware(ev) || !w.is_active() || !is_plain(ev.state()) {
                crate::computer::clear_local_gesture(&app_kd);
                crate::brake::consent::no_press();
                return gtk::glib::Propagation::Proceed;
            }
            let now = Instant::now();
            if kv == k::Return || kv == k::KP_Enter {
                crate::brake::consent::pressed(now);
                record_local_gesture(&app_kd, GestureKind::Keyboard, GesturePhase::Activate);
            } else if kv == k::space {
                crate::brake::consent::pressed(now);
                record_local_gesture(&app_kd, GestureKind::Keyboard, GesturePhase::Press);
            } else {
                crate::computer::clear_local_gesture(&app_kd);
                crate::brake::consent::no_press();
            }
            gtk::glib::Propagation::Proceed
        });
        let app_ku = app.clone();
        gtk_win.connect_key_release_event(move |w, ev| {
            use crate::computer::{GestureKind, GesturePhase, record_local_gesture};
            use gtk::gdk::keys::constants as k;
            if !from_hardware(ev) || !w.is_active() || !is_plain(ev.state()) {
                return gtk::glib::Propagation::Proceed;
            }
            let kv = ev.keyval();
            if kv == k::space {
                crate::brake::consent::released(Instant::now());
                record_local_gesture(&app_ku, GestureKind::Keyboard, GesturePhase::Release);
            } else if kv == k::Return || kv == k::KP_Enter {
                crate::brake::consent::released(Instant::now());
            }
            gtk::glib::Propagation::Proceed
        });
        true
    }

    #[test]
    #[ignore = "run separately under xvfb-run with the Xvfb mouse and XTEST devices"]
    fn consent_sees_a_click_consumed_by_the_view_but_rejects_injected_input() {
        use crate::{brake::consent, computer::GesturePhase};
        use gdk::EventType::{ButtonPress, ButtonRelease};
        use gtk::glib::{Propagation, translate::ToGlibPtr};
        use std::{cell::RefCell, rc::Rc};

        gtk::init().unwrap();
        let window = gtk::Window::new(gtk::WindowType::Toplevel);
        let view = gtk::DrawingArea::new();
        window.add(&view);
        // Like WebKit, consume both events before the parent window can see them.
        view.connect_button_press_event(|_, _| Propagation::Stop);
        view.connect_button_release_event(|_, _| Propagation::Stop);
        let phases = Rc::new(RefCell::new(Vec::new()));
        let seen = phases.clone();
        watch_buttons(view.upcast_ref(), move |phase| seen.borrow_mut().push(phase));
        window.show_all();
        window.window().unwrap().focus(0);
        let until = Instant::now() + Duration::from_secs(3);
        while !window.is_active() {
            assert!(Instant::now() < until, "window did not get focus");
            gtk::main_iteration_do(false);
        }

        let seat = view.display().default_seat().unwrap();
        let devices = seat.slaves(gdk::SeatCapabilities::POINTER);
        let device = |xtest| devices.iter().find(|d| d.name().unwrap().contains("XTEST") == xtest).unwrap();
        let click = |source: &gdk::Device, sent: bool| {
            for kind in [ButtonPress, ButtonRelease] {
                let mut event = gdk::Event::new(kind);
                event.set_device(seat.pointer().as_ref());
                event.set_source_device(Some(source));
                let button = event.downcast_mut::<gdk::EventButton>().unwrap().as_mut();
                button.window = view.window().unwrap().to_glib_full();
                button.button = 1;
                button.send_event = i8::from(sent);
                gtk::propagate_event(&view, &mut event);
            }
        };
        click(device(false), false);
        assert!(matches!(phases.take().as_slice(), [Some(GesturePhase::Press), Some(GesturePhase::Release)]));
        assert!(consent::take_click(Instant::now()));
        assert!(!consent::take_click(Instant::now()));
        for (source, sent) in [(device(true), false), (device(false), true)] {
            click(source, sent);
            assert!(matches!(phases.take().as_slice(), [None, None]));
            assert!(!consent::take_click(Instant::now()));
        }
        window.close();
    }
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

    fn bar_window_event(event: &NSEvent) -> bool {
        let Some(mtm) = MainThreadMarker::new() else {
            return false;
        };
        let Some(window) = event.window(mtm) else {
            return false;
        };
        crate::freefall::is_bar(window.windowNumber() as i64)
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
            && (super::live() != super::Live::Off || super::recording() || super::NATIVE.load(Ordering::SeqCst))
        {
            super::pressed(app);
        }
        let in_main = main_window_event(app, event);
        let in_bar = !in_main && bar_window_event(event);
        let plain = !event
            .modifierFlags()
            .intersects(Mods::Command | Mods::Control | Mods::Option);
        let now = std::time::Instant::now();
        // Physical clicks in Desk's main window or bar witness human consent for replay's brake.
        if physical(event) && (in_main || in_bar) && plain {
            match (kind, key) {
                (Kind::LeftMouseDown, _) | (Kind::LeftMouseUp, _) => {
                    super::super::replay::witness_consent_click(now);
                }
                _ => {}
            }
        } else if !physical(event) {
            super::super::replay::clear_consent_click();
        }
        if !physical(event) || !in_main {
            crate::computer::clear_local_gesture(app);
            consent::no_press();
            return;
        }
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
                let kind = event.r#type();
                if kind == Kind::KeyDown && event.keyCode() == 0x35 {
                    if !event.isARepeat() {
                        super::pressed(&handle);
                    }
                    return;
                }
                if !physical(event) {
                    return;
                }
                if kind != Kind::LeftMouseUp {
                    super::takeover(&handle);
                }
                // Recording listens ONLY while explicitly active; Rule 1 drops typed characters
                // right here in this callback without ever reading event.characters().
                if super::recording() {
                    match kind {
                        Kind::KeyDown if !event.isARepeat() => {
                            let flags = event.modifierFlags();
                            super::super::replay::on_mac_key(
                                event.keyCode(),
                                flags.contains(Mods::Command),
                                flags.contains(Mods::Control),
                                flags.contains(Mods::Option),
                                flags.contains(Mods::Shift),
                            );
                        }
                        Kind::MouseMoved
                        | Kind::LeftMouseDown
                        | Kind::LeftMouseUp
                        | Kind::LeftMouseDragged => {
                            if let Some(cg) = event.CGEvent() {
                                let pt = CGEvent::location(Some(&cg));
                                let phase = match kind {
                                    Kind::MouseMoved => super::super::replay::PointerEvent::Moved,
                                    Kind::LeftMouseDown => super::super::replay::PointerEvent::Down,
                                    Kind::LeftMouseUp => super::super::replay::PointerEvent::Up,
                                    _ => super::super::replay::PointerEvent::Dragged,
                                };
                                super::super::replay::on_mac_pointer(phase, pt.x, pt.y);
                            }
                        }
                        _ => {}
                    }
                }
            });
            NSEvent::addGlobalMonitorForEventsMatchingMask_handler(
                Mask::KeyDown
                    | Mask::MouseMoved
                    | Mask::LeftMouseDown
                    | Mask::LeftMouseUp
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

#[cfg(target_os = "windows")]
mod win_monitor {
    use std::sync::{
        OnceLock,
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc,
    };
    use std::time::{Duration, Instant};
    use tauri::AppHandle;
    use windows::Win32::{
        Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM},
        UI::{
            Input::KeyboardAndMouse::{
                GetAsyncKeyState, VK_CONTROL, VK_ESCAPE, VK_MENU, VK_RETURN, VK_SPACE,
            },
            WindowsAndMessaging::{
                CallNextHookEx, DispatchMessageW, GA_ROOT, GetAncestor, GetForegroundWindow,
                GetMessageW, GetWindowRect, KBDLLHOOKSTRUCT, LLKHF_INJECTED, MSG, MSLLHOOKSTRUCT,
                SetWindowsHookExW, TranslateMessage, UnhookWindowsHookEx, WH_KEYBOARD_LL,
                WH_MOUSE_LL, WM_KEYDOWN, WM_KEYUP, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MBUTTONDOWN,
                WM_MOUSEMOVE, WM_RBUTTONDOWN, WM_SYSKEYDOWN, WM_SYSKEYUP, WindowFromPoint,
            },
        },
    };

    const LLMHF_ANY_INJECTED: u32 = 0x1 | 0x2;
    const LLKHF_ANY_INJECTED: u32 = LLKHF_INJECTED.0 | 0x2;

    static APP: OnceLock<AppHandle> = OnceLock::new();
    static STARTED: OnceLock<bool> = OnceLock::new();
    static MAIN_HWND: AtomicUsize = AtomicUsize::new(0);
    static ESC_DOWN: AtomicBool = AtomicBool::new(false);
    static RETURN_DOWN: AtomicBool = AtomicBool::new(false);
    static SPACE_DOWN: AtomicBool = AtomicBool::new(false);

    fn refresh_main_hwnd(app: &AppHandle) {
        if let Some(window) = crate::main_window(app)
            && let Ok(hwnd) = window.hwnd()
        {
            MAIN_HWND.store(hwnd.0 as usize, Ordering::Relaxed);
        }
    }

    pub fn ensure_running(app: &AppHandle) -> bool {
        let _ = APP.set(app.clone());
        refresh_main_hwnd(app);
        *STARTED.get_or_init(|| {
            let (tx, rx) = mpsc::channel();
            let spawned = std::thread::Builder::new()
                .name("desk-win-guard".into())
                .spawn(move || {
                    let kb = unsafe { SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_proc), None, 0) };
                    let ms = unsafe { SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_proc), None, 0) };
                    match (kb, ms) {
                        (Ok(kb_hook), Ok(ms_hook)) => {
                            let _ = tx.send(true);
                            let mut msg = MSG::default();
                            while unsafe { GetMessageW(&mut msg, None, 0, 0) }.as_bool() {
                                let _ = unsafe { TranslateMessage(&msg) };
                                unsafe { DispatchMessageW(&msg) };
                            }
                            let _ = unsafe { UnhookWindowsHookEx(kb_hook) };
                            let _ = unsafe { UnhookWindowsHookEx(ms_hook) };
                        }
                        (kb_res, ms_res) => {
                            if let Ok(h) = kb_res {
                                let _ = unsafe { UnhookWindowsHookEx(h) };
                            }
                            if let Ok(h) = ms_res {
                                let _ = unsafe { UnhookWindowsHookEx(h) };
                            }
                            let _ = tx.send(false);
                        }
                    }
                });
            if spawned.is_err() {
                return false;
            }
            rx.recv_timeout(Duration::from_secs(2)).unwrap_or(false)
        })
    }

    fn main_hwnd() -> Option<HWND> {
        let raw = MAIN_HWND.load(Ordering::Relaxed);
        (raw != 0).then_some(HWND(raw as *mut std::ffi::c_void))
    }

    fn main_is_foreground() -> bool {
        main_hwnd().is_some_and(|h| unsafe { GetForegroundWindow() } == h)
    }

    fn point_in_main(pt: POINT, require_foreground: bool) -> bool {
        let Some(main) = main_hwnd() else {
            return false;
        };
        if require_foreground && unsafe { GetForegroundWindow() } != main {
            return false;
        }
        let mut rect = RECT::default();
        if unsafe { GetWindowRect(main, &mut rect) }.is_err() {
            return false;
        }
        if pt.x < rect.left || pt.x >= rect.right || pt.y < rect.top || pt.y >= rect.bottom {
            return false;
        }
        let hit = unsafe { WindowFromPoint(pt) };
        if hit.0.is_null() {
            return false;
        }
        let root = unsafe { GetAncestor(hit, GA_ROOT) };
        let top = if root.0.is_null() { hit } else { root };
        top == main
    }

    fn point_in_own_window(pt: POINT) -> bool {
        let hit = unsafe { WindowFromPoint(pt) };
        if hit.0.is_null() {
            return false;
        }
        let root = unsafe { GetAncestor(hit, GA_ROOT) };
        let top = if root.0.is_null() { hit } else { root };
        super::super::win::is_ours(top)
    }

    fn plain_modifiers() -> bool {
        unsafe {
            GetAsyncKeyState(i32::from(VK_CONTROL.0)) >= 0
                && GetAsyncKeyState(i32::from(VK_MENU.0)) >= 0
        }
    }

    unsafe extern "system" fn keyboard_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code >= 0
            && let Some(app) = APP.get()
        {
            let info = unsafe { &*(lparam.0 as *const KBDLLHOOKSTRUCT) };
            let msg = wparam.0 as u32;
            let down = matches!(msg, WM_KEYDOWN | WM_SYSKEYDOWN);
            let up = matches!(msg, WM_KEYUP | WM_SYSKEYUP);
            let vk = info.vkCode;
            let physical = (info.flags.0 & LLKHF_ANY_INJECTED) == 0
                && info.dwExtraInfo != crate::computer::LIVE_EVENT_TAG as usize;

            if vk == u32::from(VK_ESCAPE.0) {
                if down {
                    if !ESC_DOWN.swap(true, Ordering::Relaxed)
                        && (super::live() != super::Live::Off
                            || super::COMPUTER.load(Ordering::Relaxed)
                            || super::recording()
                            || super::super::replay::is_playing())
                    {
                        super::pressed(app);
                    }
                } else if up {
                    ESC_DOWN.store(false, Ordering::Relaxed);
                }
            } else if main_is_foreground() {
                use crate::brake::consent;
                use crate::computer::{
                    GestureKind as Gesture, GesturePhase as Phase,
                    record_local_gesture as record,
                };
                if !physical {
                    crate::computer::clear_local_gesture(app);
                    consent::no_press();
                } else {
                    let plain = plain_modifiers();
                    let now = Instant::now();
                    if vk == u32::from(VK_RETURN.0) {
                        if down {
                            let repeat = RETURN_DOWN.swap(true, Ordering::Relaxed);
                            if plain && !repeat {
                                consent::pressed(now);
                                record(app, Gesture::Keyboard, Phase::Activate);
                            } else if !plain {
                                consent::no_press();
                                crate::computer::clear_local_gesture(app);
                            }
                        } else if up {
                            RETURN_DOWN.store(false, Ordering::Relaxed);
                            if plain {
                                consent::released(now);
                            }
                        }
                    } else if vk == u32::from(VK_SPACE.0) {
                        if down {
                            let repeat = SPACE_DOWN.swap(true, Ordering::Relaxed);
                            if plain && !repeat {
                                consent::pressed(now);
                                record(app, Gesture::Keyboard, Phase::Press);
                            } else if !plain {
                                consent::no_press();
                                crate::computer::clear_local_gesture(app);
                            }
                        } else if up {
                            SPACE_DOWN.store(false, Ordering::Relaxed);
                            if plain {
                                consent::released(now);
                                record(app, Gesture::Keyboard, Phase::Release);
                            }
                        }
                    } else if down {
                        consent::no_press();
                        crate::computer::clear_local_gesture(app);
                    }
                }
            } else if down && physical {
                super::takeover(app);
            }
        }
        unsafe { CallNextHookEx(None, code, wparam, lparam) }
    }

    unsafe extern "system" fn mouse_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code >= 0
            && let Some(app) = APP.get()
        {
            let msg = wparam.0 as u32;
            // Hot path: mouse move does two atomic loads when no agent is acting.
            if msg == WM_MOUSEMOVE {
                if super::COMPUTER.load(Ordering::Relaxed)
                    && super::AUTO_PAUSE.load(Ordering::Relaxed)
                {
                    let info = unsafe { &*(lparam.0 as *const MSLLHOOKSTRUCT) };
                    let physical = (info.flags & LLMHF_ANY_INJECTED) == 0
                        && info.dwExtraInfo != crate::computer::LIVE_EVENT_TAG as usize;
                    if physical {
                        super::takeover(app);
                    }
                }
                return unsafe { CallNextHookEx(None, code, wparam, lparam) };
            }
            let info = unsafe { &*(lparam.0 as *const MSLLHOOKSTRUCT) };
            let physical = (info.flags & LLMHF_ANY_INJECTED) == 0
                && info.dwExtraInfo != crate::computer::LIVE_EVENT_TAG as usize;
            match msg {
                WM_LBUTTONDOWN => {
                    use crate::brake::consent;
                    use crate::computer::{
                        GestureKind as Gesture, GesturePhase as Phase,
                        record_local_gesture as record,
                    };
                    let in_main = point_in_main(info.pt, false);
                    let in_own = in_main || point_in_own_window(info.pt);
                    if in_own {
                        if physical && plain_modifiers() {
                            super::super::replay::witness_consent_click(Instant::now());
                        } else if !physical {
                            super::super::replay::clear_consent_click();
                        }
                    } else if !physical {
                        super::super::replay::clear_consent_click();
                    }
                    if in_main {
                        if physical && plain_modifiers() {
                            consent::pressed(Instant::now());
                            record(app, Gesture::Pointer, Phase::Press);
                        } else {
                            consent::no_press();
                            crate::computer::clear_local_gesture(app);
                        }
                    } else if physical {
                        consent::no_press();
                        crate::computer::clear_local_gesture(app);
                        super::takeover(app);
                    }
                }
                WM_LBUTTONUP => {
                    use crate::brake::consent;
                    use crate::computer::{
                        GestureKind as Gesture, GesturePhase as Phase,
                        record_local_gesture as record,
                    };
                    let in_main = point_in_main(info.pt, false);
                    let in_own = in_main || point_in_own_window(info.pt);
                    if in_own {
                        if physical && plain_modifiers() {
                            super::super::replay::witness_consent_click(Instant::now());
                        } else if !physical {
                            super::super::replay::clear_consent_click();
                        }
                    } else if !physical {
                        super::super::replay::clear_consent_click();
                    }
                    if in_main {
                        if physical && plain_modifiers() {
                            consent::released(Instant::now());
                            record(app, Gesture::Pointer, Phase::Release);
                        } else {
                            consent::no_press();
                            crate::computer::clear_local_gesture(app);
                        }
                    } else {
                        consent::no_press();
                        crate::computer::clear_local_gesture(app);
                    }
                }
                WM_RBUTTONDOWN | WM_MBUTTONDOWN => {
                    crate::brake::consent::no_press();
                    crate::computer::clear_local_gesture(app);
                    if physical && !point_in_main(info.pt, true) {
                        super::takeover(app);
                    }
                }
                _ => {}
            }
        }
        unsafe { CallNextHookEx(None, code, wparam, lparam) }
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
        assert!(takes_escape(Live::Yielded, false), "it goes on by itself, so a stop has to be seen");
        assert!(!takes_escape(Live::Yielded, true));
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

    #[test]
    fn work_goes_on_by_itself_only_after_a_pause_and_never_after_a_stop() {
        let mut session = Session::new();
        assert!(!session.enter(Live::Returning), "there is no session");
        assert!(!session.watching());
        session.enter(Live::Working);
        let gliding = session.task();
        assert!(!session.enter(Live::Returning), "it already works");
        session.enter(Live::Listening);
        assert!(!session.enter(Live::Returning), "the person's own pause");
        session.enter(Live::Yielded);
        assert!(session.watching() && session.task().is_none(), "it sees the hands and touches nothing");
        assert!(session.enter(Live::Returning));
        assert!(session.task().is_some());
        assert_ne!(session.task(), gliding, "what was on its way stays stopped");

        session.enter(Live::Yielded);
        session.stopped = true;
        assert!(!session.enter(Live::Returning), "Esc Esc while the person had the mouse");
        assert!(!session.watching());
        assert_eq!(session.task(), None);
        session.enter(Live::Off);
        assert!(!session.enter(Live::Returning));
    }

    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    #[test]
    fn after_a_stop_nothing_moves_until_the_person_gives_a_new_task() {
        let enter = |mode| assert!(LIVE.lock().unwrap().enter(mode));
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
