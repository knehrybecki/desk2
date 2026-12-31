//! Types the owner's password on the lock screen of macOS or of a Linux desktop, sent by a phone that has the right
//! to it. The password is never kept, and never typed anywhere but on the lock screen: before
//! every letter the computer is asked again whether it is still locked.
use std::{
    sync::atomic::{AtomicU32, Ordering::SeqCst},
    time::Duration,
};

/// Wrong passwords in a row. Then the computer has to be unlocked by hand once.
const TRIES: u32 = 5;

/// Failures since the computer was last seen unlocked.
static FAILED: AtomicU32 = AtomicU32::new(0);

trait LockScreen {
    /// Fails when the system does not tell: then nothing is typed and no failure is forgotten.
    fn locked(&self) -> Result<bool, String>;
    fn wake(&self) -> Result<(), String>;
    /// Empties the password field.
    fn clear(&self) -> Result<(), String>;
    fn letter(&self, letter: char) -> Result<(), String>;
    fn enter(&self) -> Result<(), String>;
    fn wait(&self, time: Duration);
}

fn unlock(screen: &impl LockScreen, password: &str, failed: &AtomicU32) -> Result<(), String> {
    if !screen.locked()? {
        failed.store(0, SeqCst);
        return Ok(());
    }
    if failed.load(SeqCst) >= TRIES {
        return Err(tr!(
            "Za dużo złych haseł. Odblokuj komputer raz przy biurku.",
            "Too many wrong passwords. Unlock the computer once by hand."
        )
        .into());
    }
    screen.wake()?;
    // The password field shows up a moment after the display.
    screen.wait(Duration::from_millis(1000));
    if screen.locked()? {
        screen.clear()?;
    }
    for letter in password.chars() {
        // Somebody at the desk was faster: the rest would land in their window.
        if !screen.locked()? {
            return Ok(());
        }
        screen.letter(letter)?;
        screen.wait(Duration::from_millis(15));
    }
    if screen.locked()? {
        screen.enter()?;
    }
    for _ in 0..50 {
        if !screen.locked()? {
            failed.store(0, SeqCst);
            return Ok(());
        }
        screen.wait(Duration::from_millis(100));
    }
    failed.fetch_add(1, SeqCst);
    Err(tr!(
        "Komputer się nie odblokował. Sprawdź hasło i spróbuj jeszcze raz.",
        "The computer did not unlock. Check the password and try again."
    )
    .into())
}

/// Linux with X11: the lock screen takes what XTest sends like the keyboard, and it is the lock screen that checks
/// the password. Only where the desktop says that it is locked (`linux::is_screen_locked`); Wayland gives no way.
#[cfg(target_os = "linux")]
mod x11 {
    use super::*;
    use crate::screen::{linux, remote_hand};

    const XK_SHIFT_L: u32 = 0xFFE1;

    fn state() -> Option<bool> {
        let state = linux::screen_lock_state();
        // Only a plain "unlocked" forgets the wrong passwords: an answer that did not come proves nothing.
        if state == Some(false) {
            FAILED.store(0, SeqCst);
        }
        state
    }

    pub fn locked() -> bool {
        state() == Some(true)
    }

    struct X11;

    impl LockScreen for X11 {
        fn locked(&self) -> Result<bool, String> {
            state().ok_or_else(|| {
                tr!(
                    "System nie mówi teraz, czy ekran jest zablokowany, więc Desk nic więcej nie wpisuje.",
                    "The system does not tell whether the screen is locked, so Desk types nothing more."
                )
                .into()
            })
        }
        fn wake(&self) -> Result<(), String> {
            // Without `xset` the key below wakes the display too.
            let _ = crate::phone_host::screen_on();
            // A dark or idle screen goes away with a key; one that was not really locked is then found unlocked.
            let (conn, _, root, _) = linux::x11::connect()?;
            linux::phone_hand_at_work();
            linux::x11::send_keysym(&conn, root, XK_SHIFT_L)
        }
        fn clear(&self) -> Result<(), String> {
            remote_hand::system().press("ctrl+a")?;
            remote_hand::system().press("backspace")
        }
        fn letter(&self, letter: char) -> Result<(), String> {
            remote_hand::system().type_text(letter.encode_utf8(&mut [0; 4]))
        }
        fn enter(&self) -> Result<(), String> {
            remote_hand::system().press("return")
        }
        fn wait(&self, time: Duration) {
            std::thread::sleep(time);
        }
    }

    pub fn type_password(password: &str) -> Result<(), String> {
        // Not `access`: that one refuses on the lock screen.
        if linux::on_wayland() {
            return Err(crate::screen::linux_logic::wayland_read_only_reason());
        }
        // Nothing else from a phone may come between the letters.
        let _hand = remote_hand::hand();
        unlock(&X11, password, &FAILED)
    }
}
#[cfg(target_os = "linux")]
pub use x11::{locked, type_password};

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use core_foundation::{
        base::{CFType, TCFType},
        boolean::CFBoolean,
        dictionary::{CFDictionary, CFDictionaryRef},
        number::CFNumber,
        string::CFString,
    };

    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGSessionCopyCurrentDictionary() -> CFDictionaryRef;
    }

    /// Whether the lock screen of macOS is up. False also when macOS does not tell.
    pub fn locked() -> bool {
        // SAFETY: takes nothing; the caller owns the dictionary, or gets null without a session.
        let session = unsafe {
            let raw = CGSessionCopyCurrentDictionary();
            if raw.is_null() {
                return false;
            }
            CFDictionary::<CFString, CFType>::wrap_under_create_rule(raw)
        };
        let locked = session.find(CFString::from_static_string("CGSSessionScreenIsLocked")).is_some_and(|v| {
            v.downcast::<CFBoolean>().map(bool::from).or_else(|| v.downcast::<CFNumber>().and_then(|n| n.to_i32()).map(|n| n != 0)).unwrap_or(false)
        });
        if !locked {
            FAILED.store(0, SeqCst);
        }
        locked
    }

    struct Mac;

    impl LockScreen for Mac {
        fn locked(&self) -> Result<bool, String> {
            Ok(locked())
        }
        fn wake(&self) -> Result<(), String> {
            crate::phone_host::screen_on()
        }
        fn clear(&self) -> Result<(), String> {
            super::super::remote_hand::system().press("cmd+a")?;
            super::super::remote_hand::system().press("backspace")
        }
        fn letter(&self, letter: char) -> Result<(), String> {
            super::super::remote_hand::system().type_text(letter.encode_utf8(&mut [0; 4]))
        }
        fn enter(&self) -> Result<(), String> {
            super::super::remote_hand::system().press("return")
        }
        fn wait(&self, time: Duration) {
            std::thread::sleep(time);
        }
    }

    pub fn type_password(password: &str) -> Result<(), String> {
        super::super::input::require_access()?;
        // Nothing else from a phone may come between the letters.
        let _hand = super::super::remote_hand::hand();
        unlock(&Mac, password, &FAILED)
    }
}
#[cfg(target_os = "macos")]
pub use mac::{locked, type_password};

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};

    /// Unlocks with "tajne", or by hand after `by_hand` letters.
    struct Fake {
        locked: Cell<bool>,
        typed: RefCell<String>,
        by_hand: usize,
        /// From this many letters on the system does not tell whether it is locked.
        silent_after: usize,
    }

    impl Fake {
        fn new(locked: bool) -> Self {
            Self { locked: Cell::new(locked), typed: RefCell::default(), by_hand: usize::MAX, silent_after: usize::MAX }
        }
    }

    impl LockScreen for Fake {
        fn locked(&self) -> Result<bool, String> {
            if self.typed.borrow().len() >= self.silent_after {
                return Err("nobody tells".into());
            }
            Ok(self.locked.get())
        }
        fn wake(&self) -> Result<(), String> {
            Ok(())
        }
        fn clear(&self) -> Result<(), String> {
            self.typed.borrow_mut().clear();
            Ok(())
        }
        fn letter(&self, letter: char) -> Result<(), String> {
            assert!(self.locked.get(), "a letter of the password outside the lock screen");
            self.typed.borrow_mut().push(letter);
            if self.typed.borrow().len() == self.by_hand {
                self.locked.set(false);
            }
            Ok(())
        }
        fn enter(&self) -> Result<(), String> {
            assert!(self.locked.get());
            if *self.typed.borrow() == "tajne" {
                self.locked.set(false);
            }
            Ok(())
        }
        fn wait(&self, _: Duration) {}
    }

    #[test]
    fn the_right_password_unlocks_and_forgets_the_failures() {
        let failed = AtomicU32::new(2);
        let screen = Fake::new(true);
        screen.typed.borrow_mut().push_str("left over");
        assert!(unlock(&screen, "tajne", &failed).is_ok());
        assert_eq!(failed.load(SeqCst), 0);
    }

    #[test]
    fn nothing_is_typed_once_the_computer_is_unlocked() {
        let open = Fake::new(false);
        assert!(unlock(&open, "tajne", &AtomicU32::new(0)).is_ok());
        assert_eq!(*open.typed.borrow(), "");
        let meanwhile = Fake { by_hand: 2, ..Fake::new(true) };
        assert!(unlock(&meanwhile, "tajne", &AtomicU32::new(0)).is_ok());
        assert_eq!(*meanwhile.typed.borrow(), "ta");
    }

    #[test]
    fn a_system_that_does_not_tell_stops_the_typing_and_keeps_the_failures() {
        let failed = AtomicU32::new(3);
        let screen = Fake { silent_after: 2, ..Fake::new(true) };
        assert!(unlock(&screen, "tajne", &failed).is_err());
        assert_eq!(*screen.typed.borrow(), "ta");
        assert_eq!(failed.load(SeqCst), 3);
    }

    #[test]
    fn after_five_wrong_passwords_nothing_more_is_tried() {
        let failed = AtomicU32::new(0);
        for _ in 0..TRIES {
            assert!(unlock(&Fake::new(true), "zle", &failed).is_err());
        }
        let screen = Fake::new(true);
        assert!(unlock(&screen, "tajne", &failed).is_err());
        assert_eq!(*screen.typed.borrow(), "");
    }
}
