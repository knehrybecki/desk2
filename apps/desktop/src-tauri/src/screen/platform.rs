//! Narrow cross-platform boundary for reading the front window and sending
//! mouse and keyboard input.
//!
//! Every operating system implements [`ScreenPlatform`] once behind [`backend`].
//! Lock checks, the stop brake, risk judgement (`quick::judge`) and password
//! rules live in the shared callers above this boundary.
use super::{
    Activity, Button, Front, Permissions, Snapshot,
    frame::Rect,
    quick::judge::View,
};
use std::time::Duration;
use tauri::AppHandle;

/// Fails once the person stopped, paused or locked Desk.
pub(crate) type Check<'a> = &'a dyn Fn() -> Result<(), String>;

/// Result of reading the frontmost application's accessibility tree into the
/// platform-independent `judge::View`.
pub(crate) struct WindowRead {
    pub app: String,
    pub view: View,
    /// All that lies in the window, for strokes of a drawing: also what `view` leaves out because quick commands have no
    /// name for it. None when anything was not read, and on macOS, which tells what is at a point.
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    pub lying: Option<Vec<Lying>>,
}

/// One thing of a window, whatever kind it is.
#[derive(Clone, Debug)]
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub(crate) struct Lying {
    pub key: u64,
    /// As in `judge`, or the system's own name of a kind that it does not know.
    pub role: String,
    pub names: Vec<String>,
    pub rect: Rect,
    pub press: Press,
}

/// Whether a thing takes a press.
#[derive(Clone, Copy, Debug, PartialEq)]
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub(crate) enum Press {
    No,
    Yes,
    /// It has actions, and only their names tell (`ScreenPlatform::presses`).
    Ask,
}

/// Platform backend for window inspection and input injection.
pub(crate) trait ScreenPlatform: Sync {
    /// Fast static capability check (no OS calls).
    fn supported(&self) -> bool;

    /// Current OS permission and capability status for the settings UI.
    fn permissions(&self) -> Permissions;

    /// Fails when the OS has not granted permission to read or control windows.
    fn require_access(&self) -> Result<(), String>;

    /// Frontmost application and its working window (cheap check before acting).
    fn front(&self) -> Result<Front, String>;

    /// Window that would receive a click at `(x, y)` (for consent prompts).
    fn window_at(&self, app: &AppHandle, x: f64, y: f64) -> Result<Front, String>;

    /// Where the window with this number is; None when it is gone.
    fn window_box(&self, window: i64) -> Result<Option<Rect>, String>;

    /// Reads the frontmost non-Desk application into `judge::View` within
    /// `limit`. Returns `Ok(None)` when there is no readable front application
    /// or its name matches `skip_app`. Never reads password values.
    fn read_front_window(
        &self,
        limit: Duration,
        skip_app: Option<&str>,
    ) -> Result<Option<WindowRead>, String>;

    /// While Desk itself is in front: gives the front back to this window, or to the one right under Desk (which
    /// `read_front_window` reads then). False: nothing was given back.
    fn bring_forward(&self, _window: Option<u64>) -> Result<bool, String> {
        Ok(false)
    }

    /// Accessibility snapshot for `screen_ax`.
    fn ax_snapshot(&self) -> Result<Snapshot, String>;

    /// Moves the pointer to `(x, y)`, stopping immediately on `check` or user
    /// mouse takeover.
    fn move_to(&self, x: f64, y: f64, check: Check) -> Result<(), String>;

    /// Clicks at `(x, y)` (or the current pointer when `None`), verifying that
    /// the target window still matches `agreed` (when given) and is not Desk.
    fn click(
        &self,
        app: &AppHandle,
        x: Option<f64>,
        y: Option<f64>,
        button: Button,
        double: bool,
        agreed: Option<i64>,
        check: Check,
    ) -> Result<(), String>;

    /// Tries to activate a control through its native accessibility pattern
    /// (e.g. Windows UIA Invoke/Toggle/SelectionItem or Linux AT-SPI Action).
    /// Returns `Ok(true)` if invoked, `Ok(false)` to fall back to a pointer click.
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    fn invoke_control(
        &self,
        _app: &AppHandle,
        _key: u64,
        _center: (f64, f64),
        _check: Check,
    ) -> Result<bool, String> {
        Ok(false)
    }

    /// Whether the thing with this key of the last reading takes a press, when that was `Press::Ask`.
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    fn presses(&self, _key: u64) -> Result<bool, String> {
        Ok(true)
    }

    /// Types Unicode text into the frontmost non-Desk application, refusing
    /// password fields and window switches.
    fn type_text(&self, text: &str, check: Check) -> Result<(), String>;

    /// Presses a key combination such as `return` or `cmd+t`, refusing keys
    /// that would write into a password field.
    fn press_key(&self, combo: &str, check: Check) -> Result<(), String>;

    /// True when Desk itself is the frontmost application.
    fn desk_is_frontmost(&self) -> bool;

    /// Pointer position and input idle timers for takeover detection.
    fn activity(&self) -> Result<Activity, String>;

    /// Seconds since any user input (0 when the OS does not expose it).
    fn idle_secs(&self) -> u64;
}

/// Active platform implementation.
pub(crate) fn backend() -> &'static dyn ScreenPlatform {
    #[cfg(target_os = "macos")]
    {
        &macos::MACOS
    }
    #[cfg(target_os = "windows")]
    {
        &super::win::WINDOWS
    }
    #[cfg(target_os = "linux")]
    {
        &super::linux::LINUX
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        &unsupported::UNSUPPORTED_BACKEND
    }
}

#[cfg(target_os = "macos")]
mod macos {
    use super::*;
    use crate::screen::{ax, desktop, input, quick};

    pub(super) struct MacOs;
    pub(super) static MACOS: MacOs = MacOs;

    #[link(name = "ApplicationServices", kind = "framework")]
    unsafe extern "C" {
        fn AXIsProcessTrusted() -> bool;
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGPreflightScreenCaptureAccess() -> bool;
    }

    impl ScreenPlatform for MacOs {
        fn supported(&self) -> bool {
            true
        }

        fn permissions(&self) -> Permissions {
            // SAFETY: preflight calls take no arguments and do not prompt.
            let accessibility = unsafe { AXIsProcessTrusted() };
            let screen_recording = unsafe { CGPreflightScreenCaptureAccess() };
            let reason = match (screen_recording, accessibility) {
                (true, true) => None,
                (false, false) => Some(
                    tr!(
                        "Włącz Nagrywanie ekranu i Dostępność dla Desk w ustawieniach prywatności macOS.",
                        "Enable Screen Recording and Accessibility for Desk in macOS Privacy & Security."
                    )
                    .into(),
                ),
                (false, true) => Some(
                    tr!(
                        "Włącz Nagrywanie ekranu dla Desk w ustawieniach prywatności macOS.",
                        "Enable Screen Recording for Desk in macOS Privacy & Security."
                    )
                    .into(),
                ),
                (true, false) => Some(
                    tr!(
                        "Włącz Dostępność dla Desk w ustawieniach prywatności macOS.",
                        "Enable Accessibility for Desk in macOS Privacy & Security."
                    )
                    .into(),
                ),
            };
            Permissions {
                supported: true,
                accessibility,
                screen_recording,
                input_monitoring: objc2::available!(macos = 10.15)
                    && objc2_core_graphics::CGPreflightListenEventAccess(),
                reason,
                platform: Some("macos"),
                session: None,
                capabilities: None,
            }
        }

        fn require_access(&self) -> Result<(), String> {
            input::require_access()
        }

        fn front(&self) -> Result<Front, String> {
            let front = desktop::front().ok_or("No frontmost application")?;
            let id = front.window.as_ref().map(|window| window.number);
            let window = front.window.map(|window| window.title).unwrap_or_default();
            Ok(Front {
                app: front.app,
                window,
                id,
            })
        }

        fn window_at(&self, app: &AppHandle, x: f64, y: f64) -> Result<Front, String> {
            input::window_at(app, x, y)
        }

        fn window_box(&self, window: i64) -> Result<Option<Rect>, String> {
            Ok(desktop::windows()?.into_iter().find(|one| one.number == window).map(|one| one.bounds))
        }

        fn read_front_window(
            &self,
            limit: Duration,
            skip_app: Option<&str>,
        ) -> Result<Option<WindowRead>, String> {
            Ok(quick::read_front_window(limit, skip_app))
        }

        fn ax_snapshot(&self) -> Result<Snapshot, String> {
            ax::snapshot()
        }

        fn move_to(&self, x: f64, y: f64, check: Check) -> Result<(), String> {
            input::move_to(x, y, check)
        }

        fn click(
            &self,
            app: &AppHandle,
            x: Option<f64>,
            y: Option<f64>,
            button: Button,
            double: bool,
            agreed: Option<i64>,
            check: Check,
        ) -> Result<(), String> {
            // Desk's bar may stand over the place: the click is for what is below it.
            let _aside = match (x, y) {
                (Some(x), Some(y)) => crate::freefall::step_aside(app, x, y)?,
                _ => None,
            };
            input::click(app, x, y, button, double, agreed, check)
        }

        fn type_text(&self, text: &str, check: Check) -> Result<(), String> {
            input::type_text(text, check)
        }

        fn press_key(&self, combo: &str, check: Check) -> Result<(), String> {
            input::press_key(combo, check)
        }

        fn desk_is_frontmost(&self) -> bool {
            input::desk_is_frontmost()
        }

        fn activity(&self) -> Result<Activity, String> {
            input::activity()
        }

        fn idle_secs(&self) -> u64 {
            input::idle_secs()
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
mod unsupported {
    use super::*;
    use crate::screen::UNSUPPORTED;

    pub(super) struct Unsupported;
    pub(super) static UNSUPPORTED_BACKEND: Unsupported = Unsupported;

    impl ScreenPlatform for Unsupported {
        fn supported(&self) -> bool {
            false
        }

        fn permissions(&self) -> Permissions {
            Permissions {
                supported: false,
                accessibility: false,
                screen_recording: false,
                input_monitoring: false,
                reason: Some(UNSUPPORTED.into()),
                platform: None,
                session: None,
                capabilities: None,
            }
        }

        fn require_access(&self) -> Result<(), String> {
            Err(UNSUPPORTED.into())
        }

        fn front(&self) -> Result<Front, String> {
            Err(UNSUPPORTED.into())
        }

        fn window_at(&self, _app: &AppHandle, _x: f64, _y: f64) -> Result<Front, String> {
            Err(UNSUPPORTED.into())
        }

        fn window_box(&self, _window: i64) -> Result<Option<Rect>, String> {
            Err(UNSUPPORTED.into())
        }

        fn read_front_window(
            &self,
            _limit: Duration,
            _skip_app: Option<&str>,
        ) -> Result<Option<WindowRead>, String> {
            Ok(None)
        }

        fn ax_snapshot(&self) -> Result<Snapshot, String> {
            Err(UNSUPPORTED.into())
        }

        fn move_to(&self, _x: f64, _y: f64, _check: Check) -> Result<(), String> {
            Err(UNSUPPORTED.into())
        }

        fn click(
            &self,
            _app: &AppHandle,
            _x: Option<f64>,
            _y: Option<f64>,
            _button: Button,
            _double: bool,
            _agreed: Option<i64>,
            _check: Check,
        ) -> Result<(), String> {
            Err(UNSUPPORTED.into())
        }

        fn type_text(&self, _text: &str, _check: Check) -> Result<(), String> {
            Err(UNSUPPORTED.into())
        }

        fn press_key(&self, _combo: &str, _check: Check) -> Result<(), String> {
            Err(UNSUPPORTED.into())
        }

        fn desk_is_frontmost(&self) -> bool {
            false
        }

        fn activity(&self) -> Result<Activity, String> {
            Err(UNSUPPORTED.into())
        }

        fn idle_secs(&self) -> u64 {
            0
        }
    }
}
