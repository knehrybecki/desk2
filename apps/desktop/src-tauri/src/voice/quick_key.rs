//! Quick voice command key held alone for a moment: a short command is being
//! said. With another key, a click or the wheel it is an ordinary shortcut and
//! nothing happens. Nothing is taken away from other applications.
//!
//! - **macOS**: Right ⌘ (`kVK_RightCommand`).
//! - **Windows**: Right Alt (`VK_RMENU`, safely ignoring Windows AltGr's
//!   synthetic `VK_LCONTROL` so Polish diacritics never collide).
//! - **Linux X11**: Right Alt / AltGr (`XK_Alt_R` or `XK_ISO_Level3_Shift`)
//!   queried via `libX11.so.6` on a background thread.
//! - **Linux Wayland**: cleanly disabled without crashing.
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

/// How long the key is held alone before Desk listens.
const WAIT: Duration = Duration::from_millis(300);
/// A command is a few words; longer than this and something is wrong.
const LONGEST: Duration = Duration::from_secs(30);
#[cfg(any(target_os = "macos", test))]
const RIGHT_COMMAND: u16 = 0x36;
/// The bit of the right ⌘ among the modifier flags (IOLLEvent.h).
#[cfg(any(target_os = "macos", test))]
const RIGHT_BIT: usize = 0x10;
/// Both Controls, both Shifts, both Options, the left ⌘ and Fn.
#[cfg(any(target_os = "macos", test))]
const OTHERS: usize = 0x0001 | 0x2000 | 0x0002 | 0x0004 | 0x0020 | 0x0040 | 0x0008 | 0x0080_0000;

/// Suspended when the user explicitly binds the same key (RightAlt) to hold-to-talk.
static SUSPENDED: AtomicBool = AtomicBool::new(false);

#[cfg_attr(target_os = "macos", allow(dead_code))]
pub(super) fn set_suspended(on: bool) {
    SUSPENDED.store(on, Ordering::Release);
}

#[derive(Default, PartialEq, Debug)]
enum State {
    #[default]
    Idle,
    Waiting,
    Listening,
    /// Something joined the key: nothing until it is let go.
    Spoiled,
}

#[derive(Default)]
struct Hold {
    state: State,
    /// Of the press: a watcher of an earlier one has nothing to say.
    turn: u64,
}

#[derive(PartialEq, Debug)]
enum Do {
    Nothing,
    /// The key has gone down alone: watch it.
    Watch(u64),
    Listen,
    Finish,
    Cancel,
}

impl Hold {
    /// A modifier went down or up (macOS FlagsChanged path).
    #[cfg(any(target_os = "macos", test))]
    fn flags(&mut self, key: u16, flags: usize) -> Do {
        if key != RIGHT_COMMAND {
            return self.other();
        }
        if flags & RIGHT_BIT == 0 {
            return self.released();
        }
        // A press while one is still known: its release was never heard of.
        if self.state != State::Idle {
            return match std::mem::take(&mut self.state) {
                State::Listening => Do::Cancel,
                _ => Do::Nothing,
            };
        }
        self.turn += 1;
        if flags & OTHERS != 0 {
            self.state = State::Spoiled;
            return Do::Nothing;
        }
        self.state = State::Waiting;
        Do::Watch(self.turn)
    }

    /// Another key, a click or the wheel.
    fn other(&mut self) -> Do {
        match self.state {
            State::Idle => Do::Nothing,
            State::Listening => {
                self.state = State::Spoiled;
                Do::Cancel
            }
            _ => {
                self.state = State::Spoiled;
                Do::Nothing
            }
        }
    }

    fn released(&mut self) -> Do {
        match std::mem::take(&mut self.state) {
            State::Listening => Do::Finish,
            _ => Do::Nothing,
        }
    }

    /// Whether the watcher of this press still has something to watch.
    #[cfg(any(target_os = "macos", test))]
    fn watched(&self, turn: u64) -> bool {
        self.turn == turn && matches!(self.state, State::Waiting | State::Listening)
    }

    /// One look of the watcher. `used`: another key or the mouse since the press.
    #[cfg(any(target_os = "macos", test))]
    fn look(&mut self, turn: u64, held: Duration, down: bool, used: bool) -> Do {
        if !self.watched(turn) {
            return Do::Nothing;
        }
        if used {
            return self.other();
        }
        if !down {
            return self.released();
        }
        if self.state == State::Waiting && held >= WAIT {
            self.state = State::Listening;
            return Do::Listen;
        }
        if held >= LONGEST {
            return self.other();
        }
        Do::Nothing
    }

    /// Polling step for Windows and Linux X11 background threads.
    #[cfg(any(windows, target_os = "linux", test))]
    fn poll(&mut self, target_down: bool, other_down: bool, held: Duration) -> Do {
        match self.state {
            State::Idle => {
                if !target_down {
                    return Do::Nothing;
                }
                self.turn += 1;
                if other_down {
                    self.state = State::Spoiled;
                    return Do::Nothing;
                }
                self.state = State::Waiting;
                Do::Watch(self.turn)
            }
            State::Spoiled => {
                if !target_down {
                    self.state = State::Idle;
                }
                Do::Nothing
            }
            State::Waiting | State::Listening => {
                if other_down {
                    return self.other();
                }
                if !target_down {
                    return self.released();
                }
                if self.state == State::Waiting && held >= WAIT {
                    self.state = State::Listening;
                    return Do::Listen;
                }
                if held >= LONGEST {
                    return self.other();
                }
                Do::Nothing
            }
        }
    }
}

#[cfg(any(target_os = "macos", windows, target_os = "linux"))]
fn tell(app: &tauri::AppHandle, what: Do) {
    use tauri::{Emitter, Manager};
    let phase = match what {
        Do::Listen if !app.state::<crate::lock::Lock>().is_locked() => "down",
        Do::Finish => "up",
        Do::Cancel => "cancel",
        _ => return,
    };
    let _ = app.emit_to("main", "voice://quick", serde_json::json!({ "phase": phase }));
}

/// Evaluates whether any non-target key or mouse button is pressed on Windows.
/// For `VK_RMENU` (0xA5, Right Alt), ignores Windows's synthetic `VK_LCONTROL` (0xA2)
/// emitted by AltGr layouts (e.g. Polish Programmers) as well as generic `VK_CONTROL` / `VK_MENU`.
#[cfg(any(windows, test))]
pub(super) fn win_other_pressed(target_vk: i32, is_down: impl Fn(i32) -> bool) -> bool {
    const VK_LBUTTON: i32 = 0x01;
    const VK_RBUTTON: i32 = 0x02;
    const VK_MBUTTON: i32 = 0x04;
    const VK_CONTROL: i32 = 0x11;
    const VK_MENU: i32 = 0x12;
    const VK_CAPITAL: i32 = 0x14;
    const VK_NUMLOCK: i32 = 0x90;
    const VK_SCROLL: i32 = 0x91;
    const VK_LCONTROL: i32 = 0xA2;
    const VK_RCONTROL: i32 = 0xA3;
    const VK_RMENU: i32 = 0xA5;

    if is_down(VK_LBUTTON) || is_down(VK_RBUTTON) || is_down(VK_MBUTTON) {
        return true;
    }
    for vk in 0x08..=0xFE {
        if vk == target_vk || vk == VK_CAPITAL || vk == VK_NUMLOCK || vk == VK_SCROLL {
            continue;
        }
        if target_vk == VK_RMENU && matches!(vk, VK_MENU | VK_CONTROL | VK_LCONTROL) {
            continue;
        }
        if target_vk == VK_RCONTROL && vk == VK_CONTROL {
            continue;
        }
        if is_down(vk) {
            return true;
        }
    }
    false
}

/// Evaluates a 32-byte X11 `XQueryKeymap` bitmask for any of `target_keycodes`.
/// Returns `(target_down, other_key_down)`.
#[cfg(any(target_os = "linux", test))]
pub(super) fn x11_keymap_state(keymap: &[u8; 32], target_keycodes: &[u8]) -> (bool, bool) {
    let mut target_down = false;
    let mut other_down = false;
    for (byte_idx, &byte) in keymap.iter().enumerate() {
        if byte == 0 {
            continue;
        }
        for bit in 0..8u8 {
            if (byte & (1 << bit)) != 0 {
                let kc = (byte_idx as u8) * 8 + bit;
                if kc != 0 && target_keycodes.contains(&kc) {
                    target_down = true;
                } else {
                    other_down = true;
                }
            }
        }
    }
    (target_down, other_down)
}

#[cfg(target_os = "macos")]
mod mac {
    use super::{Do, Hold, RIGHT_COMMAND, tell};
    use block2::RcBlock;
    use objc2_app_kit::{NSEvent, NSEventMask};
    use std::{
        ptr::NonNull,
        sync::Mutex,
        time::{Duration, Instant},
    };
    use tauri::AppHandle;

    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGEventSourceKeyState(state: i32, key: u16) -> bool;
        fn CGEventSourceSecondsSinceLastEventType(state: i32, event_type: u32) -> f64;
    }

    static HOLD: Mutex<Option<Hold>> = Mutex::new(None);

    fn hold<T>(work: impl FnOnce(&mut Hold) -> T) -> T {
        work(HOLD.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_default())
    }

    /// Since the press: a key, a mouse button or the wheel.
    fn used(held: Duration) -> bool {
        const HID: i32 = 1;
        // Key down, left, right and other mouse down, scroll wheel.
        [10, 1, 3, 25, 22].iter().any(|kind| {
            // SAFETY: reads a clock of the system; no arguments are pointers.
            (unsafe { CGEventSourceSecondsSinceLastEventType(HID, *kind) }) < held.as_secs_f64()
        })
    }

    fn watch(app: AppHandle, turn: u64) {
        let pressed = Instant::now();
        std::thread::spawn(move || {
            while hold(|hold| hold.watched(turn)) {
                std::thread::sleep(Duration::from_millis(30));
                let held = pressed.elapsed();
                // SAFETY: reads the state of one key.
                let down = unsafe { CGEventSourceKeyState(1, RIGHT_COMMAND) };
                let what = hold(|hold| hold.look(turn, held, down, used(held)));
                tell(&app, what);
            }
        });
    }

    fn changed(app: &AppHandle, event: NonNull<NSEvent>) {
        // SAFETY: AppKit keeps this flags-changed event alive during the callback.
        let event = unsafe { event.as_ref() };
        match hold(|hold| hold.flags(event.keyCode(), event.modifierFlags().0)) {
            Do::Watch(turn) => watch(app.clone(), turn),
            what => tell(app, what),
        }
    }

    /// Once, on the AppKit thread. Without Input Monitoring nothing is heard.
    pub fn install(app: &AppHandle) {
        let handle = app.clone();
        let global = RcBlock::new(move |e| changed(&handle, e));
        let global = NSEvent::addGlobalMonitorForEventsMatchingMask_handler(NSEventMask::FlagsChanged, &global);
        let handle = app.clone();
        let local = RcBlock::new(move |e: NonNull<NSEvent>| {
            changed(&handle, e);
            e.as_ptr()
        });
        // SAFETY: the handler returns the original event, still owned by AppKit.
        let local = unsafe { NSEvent::addLocalMonitorForEventsMatchingMask_handler(NSEventMask::FlagsChanged, &local) };
        // They watch as long as Desk runs.
        std::mem::forget((global, local));
    }
}

#[cfg(windows)]
mod win {
    use super::{Do, Hold, SUSPENDED, tell, win_other_pressed};
    use std::sync::atomic::Ordering;
    use std::time::{Duration, Instant};
    use tauri::AppHandle;

    const VK_RMENU: i32 = 0xA5;

    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetAsyncKeyState(vkey: i32) -> i16;
    }

    fn key_down(vk: i32) -> bool {
        // SAFETY: Win32 thread-safe synchronous key state query.
        (unsafe { GetAsyncKeyState(vk) } as u16 & 0x8000) != 0
    }

    pub fn install(app: &AppHandle) {
        let app = app.clone();
        let _ = std::thread::Builder::new()
            .name("voice-quick-key-win".into())
            .spawn(move || {
                let mut hold = Hold::default();
                let mut pressed_at: Option<Instant> = None;
                loop {
                    std::thread::sleep(Duration::from_millis(25));
                    if SUSPENDED.load(Ordering::Acquire) {
                        if hold.state != super::State::Idle {
                            let what = hold.other();
                            tell(&app, what);
                            hold = Hold::default();
                            pressed_at = None;
                        }
                        continue;
                    }
                    let down = key_down(VK_RMENU);
                    let other = if down || hold.state != super::State::Idle {
                        win_other_pressed(VK_RMENU, key_down)
                    } else {
                        false
                    };
                    let held = pressed_at.map_or(Duration::ZERO, |t| t.elapsed());
                    let what = hold.poll(down, other, held);
                    match what {
                        Do::Watch(_) => pressed_at = Some(Instant::now()),
                        Do::Nothing => {
                            if !down && hold.state == super::State::Idle {
                                pressed_at = None;
                            }
                        }
                        other_do => {
                            if matches!(other_do, Do::Finish | Do::Cancel) {
                                pressed_at = None;
                            }
                            tell(&app, other_do);
                        }
                    }
                }
            });
    }
}

#[cfg(target_os = "linux")]
mod linux_x11 {
    use super::{Do, Hold, SUSPENDED, tell, x11_keymap_state};
    use std::ffi::{c_char, c_int, c_uint, c_ulong, c_void};
    use std::sync::atomic::Ordering;
    use std::time::{Duration, Instant};
    use tauri::AppHandle;

    const XK_ALT_R: c_ulong = 0xffea;
    const XK_ISO_LEVEL3_SHIFT: c_ulong = 0xfe03;
    const MOUSE_BUTTON_MASK: c_uint = (1 << 8) | (1 << 9) | (1 << 10);

    type XOpenDisplayFn = unsafe extern "C" fn(*const c_char) -> *mut c_void;
    type XCloseDisplayFn = unsafe extern "C" fn(*mut c_void) -> c_int;
    type XDefaultRootWindowFn = unsafe extern "C" fn(*mut c_void) -> c_ulong;
    type XKeysymToKeycodeFn = unsafe extern "C" fn(*mut c_void, c_ulong) -> u8;
    type XQueryKeymapFn = unsafe extern "C" fn(*mut c_void, *mut u8) -> c_int;
    type XQueryPointerFn = unsafe extern "C" fn(
        *mut c_void,
        c_ulong,
        *mut c_ulong,
        *mut c_ulong,
        *mut c_int,
        *mut c_int,
        *mut c_int,
        *mut c_int,
        *mut c_uint,
    ) -> c_int;

    pub fn install(app: &AppHandle) {
        if crate::dropdown::is_wayland() {
            return;
        }
        let app = app.clone();
        let _ = std::thread::Builder::new()
            .name("voice-quick-key-x11".into())
            .spawn(move || {
                // SAFETY: loads system libX11 dynamically so Wayland-only systems never fail to launch.
                let Ok(lib) = (unsafe { libloading::Library::new("libX11.so.6") }) else {
                    return;
                };
                let (open_display, close_display, default_root, keysym_to_kc, query_keymap, query_pointer) = unsafe {
                    let Ok(open_display) = lib.get::<XOpenDisplayFn>(b"XOpenDisplay\0") else { return };
                    let Ok(close_display) = lib.get::<XCloseDisplayFn>(b"XCloseDisplay\0") else { return };
                    let Ok(default_root) = lib.get::<XDefaultRootWindowFn>(b"XDefaultRootWindow\0") else { return };
                    let Ok(keysym_to_kc) = lib.get::<XKeysymToKeycodeFn>(b"XKeysymToKeycode\0") else { return };
                    let Ok(query_keymap) = lib.get::<XQueryKeymapFn>(b"XQueryKeymap\0") else { return };
                    let Ok(query_pointer) = lib.get::<XQueryPointerFn>(b"XQueryPointer\0") else { return };
                    (open_display, close_display, default_root, keysym_to_kc, query_keymap, query_pointer)
                };
                let display = unsafe { open_display(std::ptr::null()) };
                if display.is_null() {
                    return;
                }
                let root = unsafe { default_root(display) };
                let mut targets = Vec::new();
                for sym in [XK_ALT_R, XK_ISO_LEVEL3_SHIFT] {
                    let kc = unsafe { keysym_to_kc(display, sym) };
                    if kc != 0 && !targets.contains(&kc) {
                        targets.push(kc);
                    }
                }
                if targets.is_empty() {
                    unsafe { close_display(display) };
                    return;
                }
                let mut hold = Hold::default();
                let mut pressed_at: Option<Instant> = None;
                let mut keymap = [0u8; 32];
                loop {
                    std::thread::sleep(Duration::from_millis(25));
                    if SUSPENDED.load(Ordering::Acquire) {
                        if hold.state != super::State::Idle {
                            let what = hold.other();
                            tell(&app, what);
                            hold = Hold::default();
                            pressed_at = None;
                        }
                        continue;
                    }
                    unsafe { query_keymap(display, keymap.as_mut_ptr()) };
                    let (down, mut other) = x11_keymap_state(&keymap, &targets);
                    if down && !other {
                        let (mut rr, mut cr, mut rx, mut ry, mut wx, mut wy, mut mask) = (0, 0, 0, 0, 0, 0, 0);
                        unsafe {
                            query_pointer(
                                display,
                                root,
                                &mut rr,
                                &mut cr,
                                &mut rx,
                                &mut ry,
                                &mut wx,
                                &mut wy,
                                &mut mask,
                            );
                        }
                        if (mask & MOUSE_BUTTON_MASK) != 0 {
                            other = true;
                        }
                    }
                    let held = pressed_at.map_or(Duration::ZERO, |t| t.elapsed());
                    let what = hold.poll(down, other, held);
                    match what {
                        Do::Watch(_) => pressed_at = Some(Instant::now()),
                        Do::Nothing => {
                            if !down && hold.state == super::State::Idle {
                                pressed_at = None;
                            }
                        }
                        other_do => {
                            if matches!(other_do, Do::Finish | Do::Cancel) {
                                pressed_at = None;
                            }
                            tell(&app, other_do);
                        }
                    }
                }
            });
    }
}

#[cfg(target_os = "macos")]
pub(super) use mac::install;
#[cfg(windows)]
pub(super) use win::install;
#[cfg(target_os = "linux")]
pub(super) use linux_x11::install;
#[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
pub(super) fn install(_app: &tauri::AppHandle) {}

#[cfg(test)]
mod tests {
    use super::*;

    const LEFT_COMMAND: u16 = 0x37;
    const COMMAND: usize = 1 << 20;
    const DOWN: usize = COMMAND | RIGHT_BIT;
    const SOON: Duration = Duration::from_millis(100);
    const LATE: Duration = Duration::from_millis(350);

    fn pressed() -> (Hold, u64) {
        let mut hold = Hold::default();
        let Do::Watch(turn) = hold.flags(RIGHT_COMMAND, DOWN) else { panic!("not watched") };
        (hold, turn)
    }

    #[test]
    fn right_command_alone_listens_after_a_moment_and_finishes_on_release() {
        let (mut hold, turn) = pressed();
        assert_eq!(hold.look(turn, SOON, true, false), Do::Nothing);
        assert_eq!(hold.look(turn, LATE, true, false), Do::Listen);
        assert_eq!(hold.look(turn, LATE, true, false), Do::Nothing);
        assert_eq!(hold.flags(RIGHT_COMMAND, 0), Do::Finish);
        assert!(!hold.watched(turn));
    }

    #[test]
    fn a_tap_or_a_shortcut_does_nothing() {
        let (mut hold, turn) = pressed();
        assert_eq!(hold.flags(RIGHT_COMMAND, 0), Do::Nothing);
        assert_eq!(hold.look(turn, LATE, false, false), Do::Nothing);
        // ⌘C before the moment has passed.
        let (mut hold, turn) = pressed();
        assert_eq!(hold.look(turn, SOON, true, true), Do::Nothing);
        assert_eq!(hold.look(turn, LATE, true, false), Do::Nothing, "spoiled until it is let go");
        assert_eq!(hold.flags(RIGHT_COMMAND, 0), Do::Nothing);
        // With another modifier already down.
        let mut hold = Hold::default();
        assert_eq!(hold.flags(RIGHT_COMMAND, DOWN | 0x0008), Do::Nothing);
        assert_eq!(hold.flags(RIGHT_COMMAND, 0), Do::Nothing);
    }

    #[test]
    fn another_key_while_listening_cancels() {
        let (mut hold, turn) = pressed();
        assert_eq!(hold.look(turn, LATE, true, false), Do::Listen);
        assert_eq!(hold.flags(LEFT_COMMAND, DOWN | 0x0008), Do::Cancel);
        assert_eq!(hold.flags(RIGHT_COMMAND, 0), Do::Nothing);
        let (mut hold, turn) = pressed();
        hold.look(turn, LATE, true, false);
        assert_eq!(hold.look(turn, LATE, true, true), Do::Cancel);
    }

    #[test]
    fn a_release_that_was_not_heard_of_is_noticed() {
        let (mut hold, turn) = pressed();
        hold.look(turn, LATE, true, false);
        assert_eq!(hold.look(turn, LATE, false, false), Do::Finish);
        let (mut hold, turn) = pressed();
        hold.look(turn, LATE, true, false);
        assert_eq!(hold.flags(RIGHT_COMMAND, DOWN), Do::Cancel, "a second press without a release");
        assert!(matches!(hold.flags(RIGHT_COMMAND, DOWN), Do::Watch(_)));
    }

    #[test]
    fn a_key_held_too_long_is_given_up() {
        let (mut hold, turn) = pressed();
        hold.look(turn, LATE, true, false);
        assert_eq!(hold.look(turn, LONGEST, true, false), Do::Cancel);
    }

    #[test]
    fn polling_hold_listens_after_wait_and_cancels_on_polish_altgr_letter() {
        let mut hold = Hold::default();
        assert!(matches!(hold.poll(true, false, Duration::ZERO), Do::Watch(_)));
        assert_eq!(hold.poll(true, false, SOON), Do::Nothing);
        assert_eq!(hold.poll(true, false, LATE), Do::Listen);
        assert_eq!(hold.poll(false, false, LATE), Do::Finish);

        // Typing Polish 'ą' (RightAlt + 'a' quickly): spoiled, never listens.
        let mut hold = Hold::default();
        assert!(matches!(hold.poll(true, false, Duration::ZERO), Do::Watch(_)));
        assert_eq!(hold.poll(true, true, Duration::from_millis(50)), Do::Nothing);
        assert_eq!(hold.poll(true, false, LATE), Do::Nothing);
        assert_eq!(hold.poll(false, false, LATE), Do::Nothing);
    }

    #[test]
    fn win_altgr_synthetic_lcontrol_does_not_spoil_right_alt() {
        const VK_LCONTROL: i32 = 0xA2;
        const VK_CONTROL: i32 = 0x11;
        const VK_MENU: i32 = 0x12;
        const VK_RMENU: i32 = 0xA5;
        const VK_A: i32 = 0x41;

        // Right Alt held alone on Polish Programmers keyboard (synthetic LControl + Control + Menu).
        assert!(!win_other_pressed(VK_RMENU, |vk| {
            matches!(vk, VK_RMENU | VK_LCONTROL | VK_CONTROL | VK_MENU)
        }));
        // Right Alt + 'A' (typing 'ą') immediately reports other key pressed.
        assert!(win_other_pressed(VK_RMENU, |vk| {
            matches!(vk, VK_RMENU | VK_LCONTROL | VK_CONTROL | VK_MENU | VK_A)
        }));
    }

    #[test]
    fn x11_keymap_detects_target_alone_vs_combo() {
        let mut map = [0u8; 32];
        let alt_gr: u8 = 108; // typical X11 keycode for Alt_R / ISO_Level3_Shift
        let key_a: u8 = 38;
        map[(alt_gr / 8) as usize] |= 1 << (alt_gr % 8);
        assert_eq!(x11_keymap_state(&map, &[alt_gr]), (true, false));

        map[(key_a / 8) as usize] |= 1 << (key_a % 8);
        assert_eq!(x11_keymap_state(&map, &[alt_gr]), (true, true));
    }
}
