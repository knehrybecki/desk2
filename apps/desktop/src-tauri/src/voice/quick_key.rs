//! Right ⌘ held alone for a moment: a short command is being said. With another
//! key, a click or the wheel it is an ordinary shortcut and nothing happens.
//! Nothing is taken away from other applications.
use std::time::Duration;

/// How long the key is held alone before Desk listens.
const WAIT: Duration = Duration::from_millis(300);
/// A command is a few words; longer than this and something is wrong.
const LONGEST: Duration = Duration::from_secs(30);
const RIGHT_COMMAND: u16 = 0x36;
/// The bit of the right ⌘ among the modifier flags (IOLLEvent.h).
const RIGHT_BIT: usize = 0x10;
/// Both Controls, both Shifts, both Options, the left ⌘ and Fn.
const OTHERS: usize = 0x0001 | 0x2000 | 0x0002 | 0x0004 | 0x0020 | 0x0040 | 0x0008 | 0x0080_0000;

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
    /// A modifier went down or up.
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
    fn watched(&self, turn: u64) -> bool {
        self.turn == turn && matches!(self.state, State::Waiting | State::Listening)
    }

    /// One look of the watcher. `used`: another key or the mouse since the press.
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
}

#[cfg(target_os = "macos")]
mod mac {
    use super::{Do, Hold, RIGHT_COMMAND};
    use block2::RcBlock;
    use objc2_app_kit::{NSEvent, NSEventMask};
    use std::{
        ptr::NonNull,
        sync::Mutex,
        time::{Duration, Instant},
    };
    use tauri::{AppHandle, Emitter, Manager};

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

    fn tell(app: &AppHandle, what: Do) {
        let phase = match what {
            Do::Listen if !app.state::<crate::lock::Lock>().is_locked() => "down",
            Do::Finish => "up",
            Do::Cancel => "cancel",
            _ => return,
        };
        let _ = app.emit_to("main", "voice://quick", serde_json::json!({ "phase": phase }));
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

#[cfg(target_os = "macos")]
pub(super) use mac::install;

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
}
