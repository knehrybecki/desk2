//! The hand of a phone on Linux (`remote_hand`): X11 with `XTest` and `GetImage`. On Wayland it does nothing.
use super::{
    frame::{self, Rect},
    keys,
    linux::{self, x11},
    linux_logic::{NOTCH, char_to_keysym, wayland_read_only_reason, x11_keysym, x11_wheel},
    remote_hand::{Hand, Point, Shot, jpeg, picture_size},
};
use std::{sync::Mutex, thread::sleep, time::Duration};
use x11rb::{
    CURRENT_TIME,
    protocol::{
        xproto::{BUTTON_PRESS_EVENT, BUTTON_RELEASE_EVENT, Window},
        xtest::ConnectionExt as _,
    },
    rust_connection::RustConnection,
};

const TAP: Duration = Duration::from_millis(30);

/// What the fingers rolled that was not yet a notch of the wheel.
static ROLLED: Mutex<(f64, f64)> = Mutex::new((0., 0.));

pub(super) struct X11;

fn connect() -> Result<(RustConnection, Window), String> {
    if linux::on_wayland() {
        return Err(wayland_read_only_reason());
    }
    x11::connect().map(|(conn, _, root, _)| (conn, root))
}

/// Sends input of the phone, marked before and after, so that Desk never takes it for a hand at the computer.
fn send(work: impl FnOnce(&RustConnection, Window) -> Result<(), String>) -> Result<(), String> {
    let (conn, root) = connect()?;
    linux::phone_hand_at_work();
    let done = work(&conn, root);
    linux::phone_hand_at_work();
    done
}

fn button(conn: &RustConnection, root: Window, number: u8, down: bool) -> Result<(), String> {
    let _guard = linux::InjectGuard::enter();
    let kind = if down { BUTTON_PRESS_EVENT } else { BUTTON_RELEASE_EVENT };
    conn.xtest_fake_input(kind, number, CURRENT_TIME, root, 0, 0, 0).map_err(|e| e.to_string())?;
    x11::sync(conn)
}

fn press_and_release(conn: &RustConnection, root: Window, number: u8, held: Duration) -> Result<(), String> {
    button(conn, root, number, true)?;
    sleep(held);
    button(conn, root, number, false).or_else(|_| button(conn, root, number, false))
}

impl Hand for X11 {
    fn access(&self) -> Result<(), String> {
        connect()?;
        // The password field takes a password from a phone only through "Unlock", which has its own right.
        match linux::screen_lock_state() {
            Some(false) => Ok(()),
            Some(true) => Err(tr!(
                "Komputer jest zablokowany. Z telefonu odblokujesz go przyciskiem „Odblokuj”.",
                "The computer is locked. From the phone, unlock it with the “Unlock” button."
            )
            .into()),
            // Nobody told in time: it may be the lock screen that takes the letters.
            None => Err(tr!(
                "System nie mówi teraz, czy ekran jest zablokowany, więc Desk nic nie robi. Spróbuj za chwilę.",
                "The system does not tell whether the screen is locked, so Desk does nothing. Try again in a moment."
            )
            .into()),
        }
    }

    fn pointer(&self) -> Result<Point, String> {
        x11::cursor_pos().map(|(x, y, _)| (x, y))
    }

    fn displays(&self) -> Vec<Rect> {
        x11::monitors()
    }

    /// The least of what toolkits take by default (GTK: 400 ms).
    fn double_click_time(&self) -> Option<Duration> {
        Some(Duration::from_millis(400))
    }

    fn go(&self, to: Point, _held: bool) -> Result<(), String> {
        send(|conn, root| x11::warp(conn, root, to))
    }

    fn click(&self, right: bool, _count: i64) -> Result<(), String> {
        send(|conn, root| {
            press_and_release(conn, root, if right { 3 } else { 1 }, TAP)?;
            sleep(TAP);
            Ok(())
        })
    }

    fn button(&self, down: bool) -> Result<(), String> {
        send(|conn, root| button(conn, root, 1, down))
    }

    fn scroll(&self, dx: f64, dy: f64) -> Result<(), String> {
        let presses = x11_wheel(&mut ROLLED.lock().unwrap_or_else(|e| e.into_inner()), (dx, dy));
        send(|conn, root| presses.iter().try_for_each(|&number| press_and_release(conn, root, number, Duration::ZERO)))
    }

    fn notch(&self) -> f64 {
        NOTCH
    }

    fn type_text(&self, text: &str) -> Result<(), String> {
        send(|conn, root| {
            x11::without_caps_lock(conn, root, || {
                text.chars().try_for_each(|character| x11::send_keysym(conn, root, char_to_keysym(character)))
            })
        })
    }

    fn press(&self, combo: &str) -> Result<(), String> {
        let (_, mods) = keys::parse_combo(combo)?;
        let name = keys::key_name(combo);
        let sym = x11_keysym(&name).ok_or_else(|| format!("Unknown key: {name}"))?;
        send(|conn, root| x11::send_combo(conn, root, sym, keys::for_pc(mods)))
    }

    fn look(&self, width: u32) -> Result<Shot, String> {
        self.access()?;
        let at = self.pointer()?;
        let displays = self.displays();
        let area = frame::display_at(at, &displays).map(|i| displays[i]).ok_or("No display")?;
        let (picture, taken) =
            x11::capture_region_rgba(area.x as i32, area.y as i32, area.w as u32, area.h as u32)?;
        // It may have been locked while the picture was taken.
        self.access()?;
        let size = picture_size(width, taken);
        Ok(Shot {
            jpeg: jpeg(picture, size)?,
            size,
            screen: (taken.w, taken.h),
            pointer: (at.0 - taken.x, at.1 - taken.y),
        })
    }
}
