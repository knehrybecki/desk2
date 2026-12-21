//! Native screen lifecycle is independent of window visibility. A hidden dropdown must not
//! stop gestures; a sleeping display, suspended system or locked login session must.
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};

const DISPLAY: u8 = 1;
const SYSTEM: u8 = 2;
const SESSION: u8 = 4;
const SCREEN_LOCK: u8 = 8;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    sleeping: bool,
    revision: u64,
    camera_allowed: bool,
}

fn camera_allowed_in_process() -> bool {
    #[cfg(all(target_os = "macos", not(test)))]
    {
        crate::env::running_inside_app_bundle()
    }
    #[cfg(any(not(target_os = "macos"), test))]
    {
        true
    }
}

#[derive(Default)]
pub struct Environment(Mutex<(u8, u64)>);

impl Environment {
    fn snapshot(&self) -> Snapshot {
        let state = self.0.lock().unwrap_or_else(|e| e.into_inner());
        Snapshot { sleeping: state.0 != 0, revision: state.1, camera_allowed: camera_allowed_in_process() }
    }

    fn update(&self, flag: u8, paused: bool) -> Snapshot {
        let mut state = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if paused { state.0 |= flag; } else { state.0 &= !flag; }
        state.1 = state.1.wrapping_add(1);
        Snapshot { sleeping: state.0 != 0, revision: state.1, camera_allowed: camera_allowed_in_process() }
    }
}

#[tauri::command]
pub fn gesture_environment(app: AppHandle) -> Snapshot {
    app.state::<Environment>().snapshot()
}

/// A fixed settings destination, not a general URL opener or a permission grant.
#[tauri::command]
pub fn open_camera_settings() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let result = std::process::Command::new("/usr/bin/open")
        .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_Camera")
        .status();
    #[cfg(target_os = "windows")]
    let result = std::process::Command::new("explorer.exe").arg("ms-settings:privacy-webcam").status();
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    return Err(tr!("Włącz dostęp do kamery w ustawieniach prywatności systemu.", "Enable camera access in the system privacy settings.").into());
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    match result {
        Ok(status) if status.success() => Ok(()),
        _ => Err(tr!("Nie udało się otworzyć ustawień kamery.", "Could not open camera settings.").into()),
    }
}

pub fn camera_permission(label: &str, url: Option<&url::Url>) -> tauri::webview::PermissionResponse {
    use tauri::webview::PermissionResponse;
    #[cfg(all(target_os = "macos", not(test)))]
    if !crate::env::running_inside_app_bundle() {
        eprintln!("camera: skipping WebKit TCC camera request outside .app bundle (dev mode)");
        return PermissionResponse::Deny;
    }
    let local = url.is_some_and(|url| {
        (url.scheme() == "tauri" && url.host_str() == Some("localhost"))
            || (url.scheme() == "http" && url.host_str() == Some("tauri.localhost"))
            || (cfg!(debug_assertions) && url.scheme() == "http" && url.host_str() == Some("localhost") && url.port() == Some(1420))
    });
    if label == "main" && local {
        #[cfg(all(debug_assertions, not(test)))]
        {
            return PermissionResponse::Allow;
        }
        #[cfg(not(all(debug_assertions, not(test))))]
        {
            return PermissionResponse::Default;
        }
    }
    PermissionResponse::Deny
}

pub fn install(app: &AppHandle) {
    app.manage(Environment::default());
    #[cfg(target_os = "macos")]
    {
        use block2::RcBlock;
        use objc2_app_kit::{NSWorkspace, NSWorkspaceDidWakeNotification, NSWorkspaceWillSleepNotification,
            NSWorkspaceScreensDidSleepNotification, NSWorkspaceScreensDidWakeNotification,
            NSWorkspaceSessionDidBecomeActiveNotification, NSWorkspaceSessionDidResignActiveNotification};
        use objc2_foundation::{NSDistributedNotificationCenter, NSNotification, NSString};
        use std::ptr::NonNull;
        // setup runs on the main thread. The observer tokens are kept for the app lifetime.
        let center = NSWorkspace::sharedWorkspace().notificationCenter();
        let notifications = unsafe { [
            (NSWorkspaceWillSleepNotification, SYSTEM, true),
            (NSWorkspaceDidWakeNotification, SYSTEM, false),
            (NSWorkspaceScreensDidSleepNotification, DISPLAY, true),
            (NSWorkspaceScreensDidWakeNotification, DISPLAY, false),
            (NSWorkspaceSessionDidResignActiveNotification, SESSION, true),
            (NSWorkspaceSessionDidBecomeActiveNotification, SESSION, false),
        ] };
        for (name, flag, paused) in notifications {
            let handle = app.clone();
            let block = RcBlock::new(move |_event: NonNull<NSNotification>| {
                let state = handle.state::<Environment>().update(flag, paused);
                let _ = handle.emit_to("main", "gestures://environment", state);
            });
            // SAFETY: name is a system notification, block is sendable and captures only AppHandle.
            let token = unsafe { center.addObserverForName_object_queue_usingBlock(Some(name), None, None, &block) };
            std::mem::forget(token);
        }
        // Login-window screen lock does not always put the display to sleep.
        let center = NSDistributedNotificationCenter::defaultCenter();
        for (name, paused) in [("com.apple.screenIsLocked", true), ("com.apple.screenIsUnlocked", false)] {
            let handle = app.clone();
            let block = RcBlock::new(move |_event: NonNull<NSNotification>| {
                let state = handle.state::<Environment>().update(SCREEN_LOCK, paused);
                let _ = handle.emit_to("main", "gestures://environment", state);
            });
            let name = NSString::from_str(name);
            // SAFETY: the observer receives only a notification; no object is cast or dereferenced.
            let token = unsafe { center.addObserverForName_object_queue_usingBlock(Some(&name), None, None, &block) };
            std::mem::forget(token);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wake_does_not_clear_a_still_sleeping_display_or_locked_session() {
        let state = Environment::default();
        assert!(!state.snapshot().sleeping);
        assert!(state.update(DISPLAY, true).sleeping);
        state.update(SYSTEM, true);
        assert!(state.update(SYSTEM, false).sleeping);
        state.update(SCREEN_LOCK, true);
        assert!(state.update(DISPLAY, false).sleeping);
        assert!(!state.update(SCREEN_LOCK, false).sleeping);
        assert!(state.update(SESSION, true).sleeping);
        assert!(!state.update(SESSION, false).sleeping);
        assert_eq!(state.snapshot().revision, 8);
    }

    #[test]
    fn camera_uses_the_system_permission_decision_and_rejects_remote_windows() {
        use tauri::webview::PermissionResponse as P;
        let local = url::Url::parse("tauri://localhost/index.html").unwrap();
        assert!(matches!(camera_permission("main", Some(&local)), P::Default));
        assert!(matches!(camera_permission("preview", Some(&local)), P::Deny));
        assert!(matches!(camera_permission("main", None), P::Deny));
        let remote = url::Url::parse("https://example.org").unwrap();
        assert!(matches!(camera_permission("main", Some(&remote)), P::Deny));
    }
}
