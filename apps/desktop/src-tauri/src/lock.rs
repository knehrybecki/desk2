//! Lock: the screen stays on and the terminals stay visible, but nothing can
//! be typed into them until the owner unlocks: Touch ID or the account
//! password on macOS (LocalAuthentication), Windows Hello (PIN, fingerprint,
//! face) on Windows, the account password (PAM) on Linux. While locked:
//! - `pty_write` refuses input (enforced here, not only in the UI),
//! - the window covers the screen (macOS kiosk options also hide the Dock and
//!   menu bar and disable app switching, Force Quit and log out),
//! - every other screen goes dark under a window that stays on top, takes the
//!   clicks and never the focus; screens plugged in while locked get one too.
//!   On macOS it sits above the Dock and the menu bar and just below the
//!   Touch ID dialog, which may open on that screen,
//! - quitting desk or closing its window is refused, the menu shrinks to
//!   Edit > Copy, and the window comes back to the front if it loses focus
//!   or gets minimized.
//!
//! This guards desk's sessions, not the whole computer: the tmux sessions on
//! the `desk` socket are still reachable from any other program that runs as
//! you. For the whole machine use the system's lock screen.

use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

/// Labels of the windows over the other screens: `lock-cover-0`, `-1`, ...
const COVER: &str = "lock-cover";

/// In the support folder while Desk is open for its owner. The lock itself does not outlive Desk;
/// without this file remote access does not come back by itself after a restart. Locking removes
/// it, which works on a full disk too.
pub const OPEN_FILE: &str = "desk-open";

#[derive(Default)]
pub struct Lock {
    /// `OPEN_FILE` with its folder; changes only while `state` is held. None in tests.
    open_file: Option<std::path::PathBuf>,
    /// `(locked, epoch)`. `epoch` bumps on every transition so queued work can
    /// detect both an active lock and a lock+unlock that happened in between.
    state: Mutex<(bool, u64)>,
    /// The Touch ID / password dialog is up and must keep the focus.
    authenticating: AtomicBool,
    /// Held while the covers change, so unlocking cannot race the watcher.
    covers: Mutex<()>,
}

/// Who wants a session opened.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Permit {
    /// Somebody at the keyboard, the phone or a tool: only while Desk is unlocked.
    Unlocked,
    /// A workflow the owner started before locking Desk works on through the night.
    /// It opens only sessions of the definition the owner approved.
    OwnersRun,
}

impl Permit {
    pub fn check(self, lock: &Lock) -> Result<(), String> {
        if self == Self::OwnersRun { Ok(()) } else { crate::unlocked(lock) }
    }
}

impl Lock {
    pub fn in_dir(dir: &std::path::Path) -> Self {
        Self { open_file: Some(dir.join(OPEN_FILE)), ..Self::default() }
    }

    fn mark_open(&self, open: bool) {
        let Some(file) = &self.open_file else { return };
        let done = if open { std::fs::write(file, "") } else { std::fs::remove_file(file) };
        if let Err(e) = done
            && e.kind() != std::io::ErrorKind::NotFound
        {
            eprintln!("desk: {}: {e}", file.display());
        }
    }

    /// The owner used remote access at an open Desk, so it may come back after a restart.
    pub fn owner_is_here(&self) {
        let state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if !state.0 {
            self.mark_open(true);
        }
    }

    fn snapshot(&self) -> (bool, u64) {
        *self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn is_locked(&self) -> bool {
        self.snapshot().0
    }

    pub fn epoch(&self) -> u64 {
        self.snapshot().1
    }

    pub fn require_unlocked(&self) -> Result<(), String> {
        self.begin_unlocked().map(|_| ())
    }

    #[cfg(test)]
    pub(crate) fn set_locked_for_test(&self, locked: bool) {
        if locked {
            self.lock_transition();
        } else {
            self.unlock_transition();
        }
    }

    /// Returns the current lock epoch if unlocked, for fencing queued async work.
    pub fn begin_unlocked(&self) -> Result<u64, String> {
        let (locked, epoch) = self.snapshot();
        if locked {
            return Err(tr!("Desk jest zablokowany", "Desk is locked").into());
        }
        Ok(epoch)
    }

    /// Fails if Desk is locked now or transitioned through lock since `expected_epoch`.
    pub fn still_unlocked(&self, expected_epoch: u64) -> Result<(), String> {
        let (locked, epoch) = self.snapshot();
        if locked || epoch != expected_epoch {
            return Err(tr!("Desk jest zablokowany", "Desk is locked").into());
        }
        Ok(())
    }

    fn lock_transition(&self) -> bool {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if state.0 {
            return false;
        }
        state.0 = true;
        state.1 = state.1.wrapping_add(1);
        self.mark_open(false);
        true
    }

    fn unlock_transition(&self) {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if state.0 {
            state.0 = false;
            state.1 = state.1.wrapping_add(1);
            self.mark_open(true);
        }
    }

    /// Locked and not showing the unlock dialog: desk keeps itself in front.
    pub fn holds_focus(&self) -> bool {
        self.is_locked() && !self.authenticating.load(Ordering::SeqCst)
    }

    fn begin_lock(&self, ready: Result<(), String>) -> Result<bool, String> {
        ready?;
        Ok(self.lock_transition())
    }

    pub fn lock(&self, app: &AppHandle) -> Result<(), String> {
        #[cfg(windows)]
        let ready = hello_ready();
        #[cfg(not(windows))]
        let ready = Ok(());
        if !self.begin_lock(ready)? {
            return Ok(());
        }
        let _ = app.emit("desk-lock", true);
        // Neither the notifications of the system nor the list say anything while Desk is locked.
        crate::mac_notices::clear_all();
        crate::inbox::changed(app);
        crate::evening::changed(app);
        // The bar stands above every window, also above the lock.
        let _ = crate::freefall::close(app);
        crate::screen::replay::stop_on_lock(app);
        crate::screen::narration::stop_on_lock(app);
        if cfg!(target_os = "macos") {
            let _ = crate::menu(app, true).and_then(|m| app.set_menu(m));
        }
        kiosk(app, true);
        // Off the main thread: a command that builds windows on it deadlocks on
        // Windows. It also follows screens plugged in or out while locked.
        let app = app.clone();
        std::thread::spawn(move || {
            loop {
                let lock = app.state::<Lock>();
                let _covers = lock.covers.lock().unwrap_or_else(|e| e.into_inner());
                if !lock.is_locked() {
                    break;
                }
                cover_screens(&app, true);
                drop(_covers);
                std::thread::sleep(Duration::from_secs(1));
            }
        });
        Ok(())
    }

    /// Blocks until the user authenticates or cancels. `password` is the
    /// account password typed on the lock screen (Linux); macOS and Windows
    /// show their own dialog.
    pub fn unlock(&self, app: &AppHandle, password: Option<&str>) -> Result<(), String> {
        if !self.is_locked() {
            return Ok(());
        }
        // One system prompt at a time (the lock screen's button and the
        // face trigger can ask together).
        if self
            .authenticating
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return Err(tr!("Trwa już uwierzytelnianie", "Already authenticating").into());
        }
        let result = authenticate(app, tr!("odblokować desk", "unlock desk"), password);
        self.authenticating.store(false, Ordering::SeqCst);
        result?;
        self.unlock_transition();
        let _ = app.emit("desk-lock", false);
        crate::evening::changed(app);
        {
            let _covers = self.covers.lock().unwrap_or_else(|e| e.into_inner());
            cover_screens(app, false);
        }
        kiosk(app, false);
        if cfg!(target_os = "macos") {
            let _ = crate::menu(app, false).and_then(|m| app.set_menu(m));
            #[cfg(target_os = "macos")]
            crate::fix_mac_redo_shortcut(app);
        }
        Ok(())
    }
}

/// One dark window over each screen except the one desk's window is on, or
/// none (`on` false). Windows already in place are only moved, so calling it
/// again does not flicker.
fn cover_screens(app: &AppHandle, on: bool) {
    let mut screens = Vec::new();
    if on && let Some(main) = crate::main_window(app) {
        let here = main.current_monitor().ok().flatten().map(|m| *m.position());
        screens = main.available_monitors().unwrap_or_default();
        screens.retain(|m| Some(*m.position()) != here);
    }
    let labels: Vec<String> = (0..screens.len()).map(|i| format!("{COVER}-{i}")).collect();
    for (label, window) in app.windows() {
        if label.starts_with(COVER) && !labels.contains(&label) {
            let _ = window.destroy();
        }
    }
    for (screen, label) in screens.iter().zip(&labels) {
        let window = match app.get_window(label) {
            Some(w) => w,
            None => {
                let at = screen.position().to_logical::<f64>(screen.scale_factor());
                let size = screen.size().to_logical::<f64>(screen.scale_factor());
                match tauri::window::WindowBuilder::new(app, label)
                    .title("desk")
                    .position(at.x, at.y)
                    .inner_size(size.width, size.height)
                    .decorations(false)
                    .shadow(false)
                    .resizable(false)
                    .always_on_top(true)
                    .visible_on_all_workspaces(true)
                    .skip_taskbar(true)
                    .focused(false)
                    .focusable(false)
                    .background_color(tauri::window::Color(11, 13, 16, 255))
                    .build()
                {
                    Ok(w) => {
                        above_everything(&w);
                        w
                    }
                    Err(_) => continue,
                }
            }
        };
        // Exact pixels, now that the window sits on its screen.
        let _ = window.set_position(*screen.position());
        let _ = window.set_size(*screen.size());
    }
}

/// Tauri's always-on-top level is below the Dock and the menu bar, which then
/// stay clickable on a covered screen. One below the screen saver's level is
/// above them and above menus, and still under the Touch ID dialog (coreautha
/// shows it at the screen saver's level), which may open on a covered screen.
#[cfg(target_os = "macos")]
fn above_everything(window: &tauri::Window) {
    use objc2_app_kit::{NSScreenSaverWindowLevel, NSWindow, NSWindowCollectionBehavior as B};
    let Ok(ptr) = window.ns_window() else {
        return;
    };
    let ptr = ptr as usize;
    let _ = window.run_on_main_thread(move || {
        // SAFETY: the NSWindow of a window desk keeps open; used on the main thread.
        let ns = unsafe { &*(ptr as *const NSWindow) };
        ns.setLevel(NSScreenSaverWindowLevel - 1);
        ns.setCollectionBehavior(
            B::CanJoinAllSpaces | B::Stationary | B::FullScreenAuxiliary | B::IgnoresCycle,
        );
    });
}

#[cfg(not(target_os = "macos"))]
fn above_everything(_window: &tauri::Window) {}

#[cfg(target_os = "macos")]
fn kiosk(app: &AppHandle, on: bool) {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSApplication, NSApplicationPresentationOptions as O};
    if let Some(w) = crate::main_window(app) {
        let _ = w.set_simple_fullscreen(on);
        let _ = w.set_focus();
    }
    let _ = app.run_on_main_thread(move || {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        let opts = if on {
            O::HideDock
                | O::HideMenuBar
                | O::DisableProcessSwitching
                | O::DisableForceQuit
                | O::DisableSessionTermination
                | O::DisableHideApplication
                | O::DisableAppleMenu
        } else {
            O::Default
        };
        NSApplication::sharedApplication(mtm).setPresentationOptions(opts);
    });
}

/// Windows, Linux: the window fills the screen while locked.
#[cfg(not(target_os = "macos"))]
fn kiosk(app: &AppHandle, on: bool) {
    if let Some(w) = crate::main_window(app) {
        let _ = w.set_fullscreen(on);
        let _ = w.set_focus();
    }
}

/// Touch ID, Apple Watch or the account password, via the system dialog.
#[cfg(target_os = "macos")]
fn authenticate(_app: &AppHandle, reason: &str, _password: Option<&str>) -> Result<(), String> {
    use objc2::runtime::Bool;
    use objc2_foundation::{NSError, NSString};
    use objc2_local_authentication::{LAContext, LAPolicy};
    use std::sync::mpsc;
    use std::time::Duration;

    let (tx, rx) = mpsc::channel::<Result<(), String>>();
    let reply = block2::RcBlock::new(move |ok: Bool, err: *mut NSError| {
        let result = if ok.as_bool() {
            Ok(())
        } else if err.is_null() {
            Err(tr!("nie udało się odblokować", "could not unlock").into())
        } else {
            // SAFETY: LocalAuthentication passes a valid NSError when ok is false.
            Err(unsafe { &*err }.localizedDescription().to_string())
        };
        let _ = tx.send(result);
    });
    // SAFETY: plain LocalAuthentication calls; the reply block is retained by the framework.
    unsafe {
        let ctx = LAContext::new();
        ctx.evaluatePolicy_localizedReason_reply(
            LAPolicy::DeviceOwnerAuthentication,
            &NSString::from_str(reason),
            &reply,
        );
        rx.recv_timeout(Duration::from_secs(600))
            .map_err(|_| {
                tr!("czas na odblokowanie minął", "the time to unlock ran out").to_string()
            })?
    }
}

#[cfg(windows)]
fn hello_ready() -> Result<(), String> {
    use windows::Security::Credentials::UI::{UserConsentVerifier, UserConsentVerifierAvailability};
    let status = UserConsentVerifier::CheckAvailabilityAsync().and_then(|op| op.join());
    if matches!(status, Ok(UserConsentVerifierAvailability::Available)) {
        return Ok(());
    }
    Err(tr!(
        "Windows Hello jest niedostępne. Sprawdź PIN w Ustawienia → Konta → Opcje logowania i spróbuj ponownie.",
        "Windows Hello is unavailable. Check your PIN in Settings → Accounts → Sign-in options and try again."
    ).into())
}

/// Windows Hello (PIN, fingerprint or face), its dialog owned by desk's window.
#[cfg(windows)]
fn authenticate(app: &AppHandle, reason: &str, _password: Option<&str>) -> Result<(), String> {
    use windows::Security::Credentials::UI::{
        UserConsentVerificationResult as R, UserConsentVerifier,
    };
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::WinRT::IUserConsentVerifierInterop;
    use windows::core::{HSTRING, factory};

    let err = |e: windows::core::Error| e.message().to_string();
    hello_ready()?;
    let window = crate::main_window(app).ok_or(tr!("brak okna", "no window"))?;
    let hwnd = window.hwnd().map_err(|e| e.to_string())?;
    let interop = factory::<UserConsentVerifier, IUserConsentVerifierInterop>().map_err(err)?;
    // SAFETY: a valid window handle of this process and a message string.
    let op: windows_future::IAsyncOperation<R> = unsafe {
        interop.RequestVerificationForWindowAsync(HWND(hwnd.0 as _), &HSTRING::from(reason))
    }
    .map_err(err)?;
    match op.join().map_err(err)? {
        R::Verified => Ok(()),
        R::Canceled => Err("anulowano".into()),
        _ => Err(tr!("Windows Hello nie potwierdziło", "Windows Hello did not confirm").into()),
    }
}

/// The account password, checked by PAM.
#[cfg(target_os = "linux")]
fn authenticate(_app: &AppHandle, _reason: &str, password: Option<&str>) -> Result<(), String> {
    crate::pam::check_password(
        password.ok_or(tr!("wpisz hasło konta", "type the account password"))?,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_owners_run_passes_a_locked_desk() {
        let lock = Lock::default();
        assert!(Permit::Unlocked.check(&lock).is_ok() && Permit::OwnersRun.check(&lock).is_ok());
        lock.set_locked_for_test(true);
        assert!(Permit::Unlocked.check(&lock).is_err() && Permit::OwnersRun.check(&lock).is_ok());
    }

    /// A second place that hands the pass out would open Desk's lock to whoever reaches it.
    #[test]
    fn the_pass_is_given_out_in_one_place() {
        fn sources(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
            for path in std::fs::read_dir(dir).unwrap().map(|e| e.unwrap().path()) {
                if path.is_dir() {
                    sources(&path, out);
                } else if path.extension().is_some_and(|e| e == "rs") {
                    out.push(path);
                }
            }
        }
        let src = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut all = vec![];
        sources(&src, &mut all);
        let given: Vec<(String, usize)> = all
            .iter()
            .filter(|p| !p.ends_with("lock.rs"))
            .map(|p| (p.strip_prefix(&src).unwrap().display().to_string().replace('\\', "/"), std::fs::read_to_string(p).unwrap().matches("OwnersRun").count()))
            .filter(|(_, n)| *n > 0)
            .collect();
        assert_eq!(given, [("flow/host.rs".to_string(), 1)]);
    }

    #[test]
    fn a_locked_desk_leaves_no_open_file_whatever_the_page_asks_for() {
        let dir = tempfile::tempdir().unwrap();
        let open = || dir.path().join(OPEN_FILE).exists();
        let lock = Lock::in_dir(dir.path());
        assert!(!open());
        lock.owner_is_here();
        assert!(open());
        lock.lock_transition();
        lock.owner_is_here();
        assert!(!open());
        lock.unlock_transition();
        assert!(open());
    }

    #[test]
    fn lock_and_unlock_transitions_bump_epoch_and_fence_queued_work() {
        let lock = Lock::default();
        assert!(!lock.is_locked());
        let epoch0 = lock.begin_unlocked().unwrap();
        assert!(lock.still_unlocked(epoch0).is_ok());

        assert!(lock.lock_transition());
        assert!(!lock.lock_transition()); // idempotent while already locked
        assert!(lock.is_locked());
        assert!(lock.require_unlocked().is_err());
        assert!(lock.begin_unlocked().is_err());
        assert!(lock.still_unlocked(epoch0).is_err());

        // Even after unlocking, queued work captured before lock stays invalidated by epoch.
        lock.unlock_transition();
        assert!(!lock.is_locked());
        assert!(lock.still_unlocked(epoch0).is_err());
        let epoch2 = lock.begin_unlocked().unwrap();
        assert_ne!(epoch2, epoch0);
        assert!(lock.still_unlocked(epoch2).is_ok());
    }
}

#[test]
fn unavailable_unlock_does_not_change_lock_or_epoch() {
    let lock = Lock::default();
    let epoch = lock.epoch();
    assert!(lock.begin_lock(Err("Windows Hello".into())).is_err());
    assert!(!lock.is_locked());
    assert_eq!(lock.epoch(), epoch);
    assert_eq!(lock.begin_lock(Ok(())), Ok(true));
}
