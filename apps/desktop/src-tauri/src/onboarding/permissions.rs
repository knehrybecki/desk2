//! Passive permission probes. Opening the wizard never requests consent or starts capture.
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Permission { Microphone, Camera, Screen, Accessibility }

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Status { Granted, Denied, Restricted, NotDetermined, Unsupported, Unknown }

#[derive(Serialize)]
pub struct Statuses { pub microphone: Status, pub camera: Status, pub screen: Status, pub accessibility: Status }

pub fn pane(permission: Permission) -> &'static str {
    match permission {
        Permission::Microphone => "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
        Permission::Camera => "x-apple.systempreferences:com.apple.preference.security?Privacy_Camera",
        Permission::Screen => "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
        Permission::Accessibility => "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
    }
}

pub fn open(permission: Permission) -> Result<(), String> {
    #[cfg(all(target_os = "macos", not(test)))]
    {
        let status = std::process::Command::new("/usr/bin/open").arg(pane(permission)).status().map_err(|e| e.to_string())?;
        return if status.success() { Ok(()) } else { Err(tr!("Nie można otworzyć Ustawień systemowych.", "Cannot open System Settings.").into()) };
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
            // These are preflight reads, not requestAccess, so no prompt or device is opened.
            (AVMediaTypeAudio.map(|t| media_status(AVCaptureDevice::authorizationStatusForMediaType(t).0)).unwrap_or(Status::Unknown),
             AVMediaTypeVideo.map(|t| media_status(AVCaptureDevice::authorizationStatusForMediaType(t).0)).unwrap_or(Status::Unknown))
        };
        #[cfg(not(feature = "voice"))]
        let (microphone, camera) = (Status::Unsupported, Status::Unsupported);
        return Statuses { microphone, camera,
            screen: if objc2_core_graphics::CGPreflightScreenCaptureAccess() { Status::Granted } else { Status::Denied },
            accessibility: if unsafe { AXIsProcessTrusted() } { Status::Granted } else { Status::Denied },
        };
    }
    #[cfg(any(not(target_os = "macos"), test))]
    Statuses { microphone: Status::Unsupported, camera: Status::Unsupported, screen: Status::Unsupported, accessibility: Status::Unsupported }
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
    fn permission_links_are_a_fixed_allowlist_not_an_external_command() {
        for (permission, suffix) in [(Permission::Microphone,"Microphone"),(Permission::Camera,"Camera"),(Permission::Screen,"ScreenCapture"),(Permission::Accessibility,"Accessibility")] {
            assert!(pane(permission).ends_with(&format!("Privacy_{suffix}")));
        }
        assert!(serde_json::from_str::<Permission>("\"open-anything\"").is_err());
    }
}
