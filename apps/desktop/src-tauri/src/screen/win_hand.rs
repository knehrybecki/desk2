//! The hand of a phone on Windows (`remote_hand`): GDI pictures and `SendInput`.
//!
//! The lock screen and the question of UAC stand on a desktop of their own, and what is sent to a program of an
//! administrator is dropped. Neither is worked around: that would take a service that runs as SYSTEM.
use super::{
    frame::{self, Rect},
    keys,
    remote_hand::{Hand, Point, Shot, jpeg, picture_size},
    win::{self, DibCanvas, Layout, mouse_input, send_inputs},
    win_logic::win_vk,
};
use std::{mem::size_of, thread::sleep, time::Duration};
use windows::Win32::{
    Foundation::{HWND, POINT},
    Graphics::Gdi::{HALFTONE, MONITOR_DEFAULTTONEAREST, MonitorFromPoint, SRCCOPY, SetStretchBltMode, StretchBlt},
    System::{
        Power::{ES_DISPLAY_REQUIRED, SetThreadExecutionState},
        RemoteDesktop::{
            WTS_CURRENT_SERVER_HANDLE, WTS_CURRENT_SESSION, WTS_SESSIONSTATE_LOCK, WTSFreeMemory, WTSINFOEXW,
            WTSQuerySessionInformationW, WTSSessionInfoEx,
        },
        Threading::GetCurrentProcess,
    },
    UI::{
        HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI},
        Input::KeyboardAndMouse::{
            GetDoubleClickTime, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MOVE, MOUSEEVENTF_RIGHTDOWN,
            MOUSEEVENTF_RIGHTUP,
        },
        WindowsAndMessaging::{
            GA_ROOT, GetAncestor, GetForegroundWindow, GetShellWindow, GetSystemMetrics, SM_SWAPBUTTON,
            SetForegroundWindow, WindowFromPoint,
        },
    },
};
use windows::core::PWSTR;

const TAP: Duration = Duration::from_millis(30);

pub(super) struct Windows;

/// Windows drops what a program without the rights of an administrator sends to one that has them, without a word.
fn refuse_admin(hwnd: HWND) -> Result<(), String> {
    // SAFETY: the pseudo handle of this process needs no closing.
    let own = unsafe { GetCurrentProcess() };
    if hwnd.0.is_null() || win::is_handle_elevated(own) == Some(true) || !win::target_is_elevated(win::program_pid(hwnd)) {
        return Ok(());
    }
    Err(tr!(
        "To okno działa jako administrator. Windows nie przyjmuje w nim kliknięć ani pisania z telefonu.",
        "This window runs as administrator. Windows takes no clicks or typing from a phone there."
    )
    .into())
}

/// While a program of an administrator is in front, Windows lets a program without those rights not even move the
/// pointer, so a phone could never leave it. The focus goes to the desktop first, as after a click beside the window;
/// nothing is sent to that program, and Windows allows exactly this.
fn leave_admin_window() -> Result<(), String> {
    // SAFETY: takes nothing.
    let front = unsafe { GetForegroundWindow() };
    if refuse_admin(front).is_ok() {
        return Ok(());
    }
    win::may_take_front();
    // SAFETY: the window of the shell, or null, which Windows refuses.
    let _ = unsafe { SetForegroundWindow(GetShellWindow()) };
    // SAFETY: takes nothing.
    refuse_admin(unsafe { GetForegroundWindow() })
}

fn under_pointer() -> Result<HWND, String> {
    let at = win::cursor_pos()?;
    let point = POINT { x: at.0 as i32, y: at.1 as i32 };
    // SAFETY: a point by value; a null window comes back as null.
    Ok(unsafe { GetAncestor(WindowFromPoint(point), GA_ROOT) })
}

/// The button of the device for what the person means: Windows swaps them afterwards for a left-handed one.
fn press(right: bool, down: bool) -> Result<(), String> {
    // SAFETY: reads a setting.
    let swapped = unsafe { GetSystemMetrics(SM_SWAPBUTTON) } != 0;
    let flag = match (right != swapped, down) {
        (false, true) => MOUSEEVENTF_LEFTDOWN,
        (false, false) => MOUSEEVENTF_LEFTUP,
        (true, true) => MOUSEEVENTF_RIGHTDOWN,
        (true, false) => MOUSEEVENTF_RIGHTUP,
    };
    let input = [mouse_input(0, 0, flag)];
    // A button that stays down would drag whatever the pointer passes.
    if down { send_inputs(&input) } else { send_inputs(&input).or_else(|_| send_inputs(&input)) }
}

impl Hand for Windows {
    fn access(&self) -> Result<(), String> {
        // The curtain of the lock screen still stands on the person's own desktop, so that check alone lets it through.
        if locked() {
            return Err(tr!(
                "Komputer jest zablokowany. Windows nie przyjmuje niczego z telefonu na ekranie blokady.",
                "The computer is locked. Windows takes nothing from a phone on the lock screen."
            )
            .into());
        }
        win::require_own_desktop()
    }

    fn pointer(&self) -> Result<Point, String> {
        win::cursor_pos()
    }

    fn displays(&self) -> Vec<Rect> {
        win::displays()
    }

    fn scale(&self, (x, y): Point) -> f64 {
        let (mut dpi, mut other) = (96u32, 96u32);
        // SAFETY: both numbers live for the call; on failure they stay at 96.
        unsafe {
            let monitor = MonitorFromPoint(POINT { x: x as i32, y: y as i32 }, MONITOR_DEFAULTTONEAREST);
            let _ = GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &mut dpi, &mut other);
        }
        f64::from(dpi.max(96)) / 96.
    }

    fn double_click_time(&self) -> Option<Duration> {
        // SAFETY: reads a setting.
        Some(Duration::from_millis(u64::from(unsafe { GetDoubleClickTime() })))
    }

    fn go(&self, to: Point, _held: bool) -> Result<(), String> {
        leave_admin_window()?;
        win::put_pointer(to)
    }

    fn click(&self, right: bool, _count: i64) -> Result<(), String> {
        refuse_admin(under_pointer()?)?;
        press(right, true)?;
        sleep(TAP);
        press(right, false)?;
        sleep(TAP);
        Ok(())
    }

    fn button(&self, down: bool) -> Result<(), String> {
        // Letting go is never refused.
        if down {
            refuse_admin(under_pointer()?)?;
        }
        press(false, down)
    }

    fn scroll(&self, dx: f64, dy: f64) -> Result<(), String> {
        refuse_admin(under_pointer()?)?;
        // One notch of the wheel is 120, and about 100 points of a finger.
        let wheel = |v: f64| (v * 1.2).round().clamp(-1200., 1200.) as i32;
        // Fingers to the right bring what is on the left, which is a wheel to the left.
        for (horizontal, delta) in [(false, wheel(dy)), (true, wheel(-dx))] {
            if delta != 0 {
                send_inputs(&[win::wheel_input(horizontal, delta)])?;
            }
        }
        Ok(())
    }

    /// Older programs wait until a whole notch has come together.
    fn notch(&self) -> f64 {
        100.
    }

    fn grain(&self) -> f64 {
        1. / 1.2
    }

    fn type_text(&self, text: &str) -> Result<(), String> {
        // SAFETY: takes nothing.
        let front = unsafe { GetForegroundWindow() };
        refuse_admin(front)?;
        let layout = Layout::of(front);
        text.chars().try_for_each(|character| win::send_character(front, &layout, character))
    }

    fn press(&self, combo: &str) -> Result<(), String> {
        let (_, mods) = keys::parse_combo(combo)?;
        let name = keys::key_name(combo);
        let vk = win_vk(&name).ok_or_else(|| format!("Unknown key: {name}"))?;
        // SAFETY: takes nothing.
        refuse_admin(unsafe { GetForegroundWindow() })?;
        win::send_combo(vk, keys::for_pc(mods))
    }

    fn look(&self, width: u32) -> Result<Shot, String> {
        self.access()?;
        let at = win::cursor_pos()?;
        let displays = win::displays();
        let area = frame::display_at(at, &displays).map(|i| displays[i]).ok_or("No display")?;
        let size = picture_size(width, area);
        let canvas = DibCanvas::new(size.0 as i32, size.1 as i32)?;
        // SAFETY: both contexts live as long as `canvas`.
        let taken = unsafe {
            SetStretchBltMode(canvas.mem_dc, HALFTONE);
            StretchBlt(
                canvas.mem_dc,
                0,
                0,
                size.0 as i32,
                size.1 as i32,
                Some(canvas.screen_dc),
                area.x as i32,
                area.y as i32,
                area.w as i32,
                area.h as i32,
                SRCCOPY,
            )
        };
        // The screen may have been locked meanwhile.
        win::require_own_desktop()?;
        if !taken.as_bool() {
            return Err(tr!("Nie udało się pobrać obrazu ekranu.", "Could not take a picture of the screen.").into());
        }
        let scale = self.scale((area.x + area.w / 2., area.y + area.h / 2.));
        Ok(Shot {
            jpeg: jpeg(canvas.rgba()?, size)?,
            size,
            screen: (area.w / scale, area.h / scale),
            pointer: ((at.0 - area.x) / scale, (at.1 - area.y) / scale),
        })
    }
}

/// The lock screen of Windows is up. False also when Windows does not tell.
pub(crate) fn locked() -> bool {
    let mut buffer = PWSTR::null();
    let mut bytes = 0u32;
    // SAFETY: on success Windows hands over a buffer of `bytes` bytes, freed below.
    unsafe {
        let told = WTSQuerySessionInformationW(Some(WTS_CURRENT_SERVER_HANDLE), WTS_CURRENT_SESSION, WTSSessionInfoEx, &mut buffer, &mut bytes);
        if told.is_err() || buffer.is_null() {
            return false;
        }
        let info = buffer.0.cast::<WTSINFOEXW>();
        let locked = bytes as usize >= size_of::<WTSINFOEXW>()
            && (*info).Level == 1
            && (*info).Data.WTSInfoExLevel1.SessionFlags == WTS_SESSIONSTATE_LOCK as i32;
        WTSFreeMemory(buffer.0.cast());
        locked
    }
}

/// Turns a dark display on. It does not unlock anything.
pub(crate) fn wake() {
    // SAFETY: tells Windows that the display is needed now.
    unsafe { SetThreadExecutionState(ES_DISPLAY_REQUIRED) };
    // On the lock screen nothing can be sent, and the display is on its way anyway.
    let _ = send_inputs(&[mouse_input(1, 0, MOUSEEVENTF_MOVE)]);
    let _ = send_inputs(&[mouse_input(-1, 0, MOUSEEVENTF_MOVE)]);
}
