//! macOS permission probes and explicit native permission requests for onboarding.
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Permission { Microphone, Camera, Screen, Accessibility, FullDisk }

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Status { Granted, Denied, Restricted, NotDetermined, Unsupported, Unknown }

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Statuses { pub microphone: Status, pub camera: Status, pub screen: Status, pub accessibility: Status, pub full_disk: Status }

/// macOS has no question for Full Disk Access and no call that tells its state. The list of
/// permissions itself is readable only with it, so opening that file (nothing is read) answers.
fn full_disk_status(opened: std::io::Result<std::fs::File>) -> Status {
    match opened {
        Ok(_) => Status::Granted,
        Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => Status::Denied,
        Err(_) => Status::Unknown,
    }
}

pub fn full_disk() -> Status {
    if cfg!(all(target_os = "macos", not(test))) {
        full_disk_status(std::fs::File::open(crate::env::home().join("Library/Application Support/com.apple.TCC/TCC.db")))
    } else {
        Status::Unsupported
    }
}

/// Shows the running app in Finder, ready to be dragged onto the list if it is not there yet.
#[cfg(all(target_os = "macos", not(test)))]
fn reveal_app() {
    if let Ok(exe) = std::env::current_exe()
        && let Some(app) = exe.ancestors().find(|p| p.extension().is_some_and(|e| e == "app"))
    {
        let _ = std::process::Command::new("/usr/bin/open").arg("-R").arg(app).status();
    }
}

pub fn pane(permission: Permission) -> &'static str {
    match permission {
        Permission::Microphone => "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
        Permission::Camera => "x-apple.systempreferences:com.apple.preference.security?Privacy_Camera",
        Permission::Screen => "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
        Permission::Accessibility => "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
        Permission::FullDisk => "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
    }
}

#[cfg(all(target_os = "macos", not(test)))]
fn open_pane(permission: Permission) -> Result<(), String> {
    let status = std::process::Command::new("/usr/bin/open")
        .arg(pane(permission))
        .status()
        .map_err(|e| e.to_string())?;
    if status.success() {
        Ok(())
    } else {
        Err(tr!("Nie można otworzyć Ustawień systemowych.", "Cannot open System Settings.").into())
    }
}

#[cfg(all(target_os = "macos", feature = "voice", not(test)))]
fn has_usage_description(key_name: &str) -> bool {
    use core_foundation::{base::TCFType, string::{CFString, CFStringRef}};
    use std::ffi::c_void;
    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFBundleGetMainBundle() -> *const c_void;
        fn CFBundleGetValueForInfoDictionaryKey(bundle: *const c_void, key: CFStringRef) -> *const c_void;
    }
    unsafe {
        let bundle = CFBundleGetMainBundle();
        if bundle.is_null() {
            return false;
        }
        let key = CFString::new(key_name);
        !CFBundleGetValueForInfoDictionaryKey(bundle, key.as_concrete_TypeRef()).is_null()
    }
}

#[cfg(all(target_os = "macos", feature = "voice", not(test)))]
fn request_av_media(media_type: Option<&objc2_av_foundation::AVMediaType>, plist_key: &str) -> Option<bool> {
    use block2::RcBlock;
    use objc2::runtime::Bool;
    use objc2_av_foundation::AVCaptureDevice;
    use std::{sync::mpsc, time::Duration};

    let media = media_type?;
    // 0 = NotDetermined, 1 = Restricted, 2 = Denied, 3 = Authorized
    let current = unsafe { AVCaptureDevice::authorizationStatusForMediaType(media).0 };
    if current == 3 {
        return Some(true);
    }
    if current != 0 {
        return Some(false);
    }
    // Never trigger TCC SIGABRT if running outside a `.app` bundle (e.g. `tauri dev` under node)
    // or if the running binary lacks the required usage description key.
    if !crate::env::running_inside_app_bundle() || !has_usage_description(plist_key) {
        return Some(false);
    }
    let (tx, rx) = mpsc::channel();
    let callback = RcBlock::new(move |granted: Bool| {
        let _ = tx.send(granted.as_bool());
    });
    // SAFETY: `media` is an AVFoundation media constant and `callback` owns `tx`.
    unsafe {
        AVCaptureDevice::requestAccessForMediaType_completionHandler(media, &callback);
    }
    Some(rx.recv_timeout(Duration::from_secs(60)).unwrap_or(false))
}

#[cfg(all(target_os = "macos", not(test)))]
fn request_accessibility() -> bool {
    use core_foundation::{
        base::TCFType,
        boolean::CFBoolean,
        dictionary::{CFDictionary, CFDictionaryRef},
        string::{CFString, CFStringRef},
    };
    #[link(name = "ApplicationServices", kind = "framework")]
    unsafe extern "C" {
        static kAXTrustedCheckOptionPrompt: CFStringRef;
        fn AXIsProcessTrustedWithOptions(options: CFDictionaryRef) -> bool;
    }
    unsafe {
        let key = CFString::wrap_under_get_rule(kAXTrustedCheckOptionPrompt);
        let dict = CFDictionary::from_CFType_pairs(&[(key, CFBoolean::true_value())]);
        AXIsProcessTrustedWithOptions(dict.as_concrete_TypeRef())
    }
}

/// Triggers the native macOS permission prompt directly when possible, and falls
/// back to the matching System Settings privacy pane if macOS already denied it
/// or requires a manual toggle.
pub fn open(permission: Permission) -> Result<(), String> {
    #[cfg(all(target_os = "macos", not(test)))]
    {
        match permission {
            Permission::Microphone => {
                #[cfg(feature = "voice")]
                {
                    let audio = unsafe { objc2_av_foundation::AVMediaTypeAudio };
                    if request_av_media(audio, "NSMicrophoneUsageDescription") == Some(true) {
                        return Ok(());
                    }
                    // If the user just saw the native prompt and declined (or it was already denied),
                    // open System Settings only when it was already denied/restricted beforehand.
                    let after = audio
                        .map(|t| media_status(unsafe { objc2_av_foundation::AVCaptureDevice::authorizationStatusForMediaType(t).0 }))
                        .unwrap_or(Status::Unknown);
                    if after == Status::Granted {
                        return Ok(());
                    }
                }
                return open_pane(permission);
            }
            Permission::Camera => {
                #[cfg(feature = "voice")]
                {
                    let video = unsafe { objc2_av_foundation::AVMediaTypeVideo };
                    if request_av_media(video, "NSCameraUsageDescription") == Some(true) {
                        return Ok(());
                    }
                    let after = video
                        .map(|t| media_status(unsafe { objc2_av_foundation::AVCaptureDevice::authorizationStatusForMediaType(t).0 }))
                        .unwrap_or(Status::Unknown);
                    if after == Status::Granted {
                        return Ok(());
                    }
                }
                return open_pane(permission);
            }
            Permission::Screen => {
                if objc2_core_graphics::CGPreflightScreenCaptureAccess() {
                    return Ok(());
                }
                if objc2_core_graphics::CGRequestScreenCaptureAccess() {
                    return Ok(());
                }
                return open_pane(permission);
            }
            Permission::Accessibility => {
                if request_accessibility() {
                    return Ok(());
                }
                return Ok(());
            }
            Permission::FullDisk => {
                reveal_app();
                return open_pane(permission);
            }
        }
    }
    #[cfg(any(not(target_os = "macos"), test))]
    { let _ = permission; Err(tr!("Ta akcja jest dostępna w aplikacji na macOS.", "This action is available in the macOS app.").into()) }
}

fn media_status(code: isize) -> Status {
    match code { 0 => Status::NotDetermined, 1 => Status::Restricted, 2 => Status::Denied, 3 => Status::Granted, _ => Status::Unknown }
}

pub fn statuses() -> Statuses {
    #[cfg(all(target_os = "macos", not(test)))]
    {
        #[link(name = "ApplicationServices", kind = "framework")]
        unsafe extern "C" { fn AXIsProcessTrusted() -> bool; }
        #[cfg(feature = "voice")]
        let (microphone, camera) = unsafe {
            use objc2_av_foundation::{AVCaptureDevice, AVMediaTypeAudio, AVMediaTypeVideo};
            // Passive preflight reads only; prompts happen via `open`.
            (AVMediaTypeAudio.map(|t| media_status(AVCaptureDevice::authorizationStatusForMediaType(t).0)).unwrap_or(Status::Unknown),
             AVMediaTypeVideo.map(|t| media_status(AVCaptureDevice::authorizationStatusForMediaType(t).0)).unwrap_or(Status::Unknown))
        };
        #[cfg(not(feature = "voice"))]
        let (microphone, camera) = (Status::Unsupported, Status::Unsupported);
        return Statuses { microphone, camera,
            screen: if objc2_core_graphics::CGPreflightScreenCaptureAccess() { Status::Granted } else { Status::Denied },
            accessibility: if unsafe { AXIsProcessTrusted() } { Status::Granted } else { Status::Denied },
            full_disk: full_disk(),
        };
    }
    #[cfg(any(not(target_os = "macos"), test))]
    Statuses { microphone: Status::Unsupported, camera: Status::Unsupported, screen: Status::Unsupported, accessibility: Status::Unsupported, full_disk: full_disk() }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reads_os_states_without_treating_unknown_or_unasked_as_granted() {
        assert_eq!(media_status(0), Status::NotDetermined);
        assert_eq!(media_status(1), Status::Restricted);
        assert_eq!(media_status(2), Status::Denied);
        assert_eq!(media_status(3), Status::Granted);
        assert_eq!(media_status(44), Status::Unknown);
    }
    #[test]
    fn full_disk_access_is_granted_only_when_the_protected_file_opens() {
        use std::io::{Error, ErrorKind};
        assert_eq!(full_disk_status(tempfile::tempfile()), Status::Granted);
        assert_eq!(full_disk_status(Err(Error::from(ErrorKind::PermissionDenied))), Status::Denied);
        assert_eq!(full_disk_status(Err(Error::from(ErrorKind::NotFound))), Status::Unknown);
    }
    #[test]
    fn permission_links_are_a_fixed_allowlist_not_an_external_command() {
        for (permission, suffix) in [(Permission::Microphone,"Microphone"),(Permission::Camera,"Camera"),(Permission::Screen,"ScreenCapture"),(Permission::Accessibility,"Accessibility"),(Permission::FullDisk,"AllFiles")] {
            assert!(pane(permission).ends_with(&format!("Privacy_{suffix}")));
        }
        assert_eq!(serde_json::from_str::<Permission>("\"fullDisk\"").unwrap(), Permission::FullDisk);
        assert!(serde_json::from_str::<Permission>("\"open-anything\"").is_err());
    }
}
