//! Local Live screen commands. Coordinates are global Quartz points, with
//! the origin at the top left of the primary display.
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

#[cfg(target_os = "macos")]
mod ax;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod capture;
pub mod guard;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod keys;
#[cfg(target_os = "macos")]
mod input;
#[cfg(any(target_os = "macos", test))]
mod input_target;
#[cfg(target_os = "macos")]
mod ocr;

#[derive(Serialize)]
pub struct Snapshot {
    app: String,
    window: String,
    elements: Vec<Element>,
}

#[derive(Serialize)]
struct Element {
    id: String,
    role: String,
    title: String,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

#[derive(Serialize)]
pub struct Ocr {
    text: String,
    engine: &'static str,
    confidence: f32,
}

/// Where the pointer is and how long the keyboard has been quiet.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Activity {
    x: f64,
    y: f64,
    key_idle_secs: f64,
}

#[derive(Deserialize, Clone, Copy, Default)]
#[serde(rename_all = "lowercase")]
pub enum Button {
    #[default]
    Left,
    Right,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Permissions {
    pub supported: bool,
    pub accessibility: bool,
    pub screen_recording: bool,
    pub reason: Option<String>,
}

#[cfg(target_os = "macos")]
#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXIsProcessTrusted() -> bool;
}

#[cfg(target_os = "macos")]
#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
}

#[cfg(target_os = "macos")]
fn permissions_status() -> Permissions {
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
        reason,
    }
}

#[cfg(not(target_os = "macos"))]
fn permissions_status() -> Permissions {
    Permissions {
        supported: false,
        accessibility: false,
        screen_recording: false,
        reason: Some(UNSUPPORTED.into()),
    }
}

#[tauri::command]
pub fn screen_permissions() -> Permissions {
    permissions_status()
}

#[cfg(not(target_os = "macos"))]
const UNSUPPORTED: &str = "Screen access is not supported on this system yet";

fn unlocked(app: &AppHandle) -> Result<(), String> {
    app.state::<crate::lock::Lock>().require_unlocked()
}

fn begin_unlocked(app: &AppHandle) -> Result<u64, String> {
    app.state::<crate::lock::Lock>().begin_unlocked()
}

/// Validates the rounded coordinate against the captured display bounds (exclusive upper edge).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(super) fn point_in_bounds(
    x: f64,
    y: f64,
    origin_x: f64,
    origin_y: f64,
    width: f64,
    height: f64,
) -> Result<(f64, f64), String> {
    if !x.is_finite()
        || !y.is_finite()
        || !origin_x.is_finite()
        || !origin_y.is_finite()
        || !width.is_finite()
        || !height.is_finite()
        || width <= 0.0
        || height <= 0.0
    {
        return Err("Point is outside the captured display".into());
    }
    let rx = x.round();
    let ry = y.round();
    let rx = if rx == 0.0 { 0.0 } else { rx };
    let ry = if ry == 0.0 { 0.0 } else { ry };
    if rx < origin_x || ry < origin_y || rx >= origin_x + width || ry >= origin_y + height {
        return Err("Point is outside the captured display".into());
    }
    Ok((rx, ry))
}

#[tauri::command]
pub async fn screen_ax(app: AppHandle) -> Result<Snapshot, String> {
    let epoch = begin_unlocked(&app)?;
    #[cfg(target_os = "macos")]
    {
        let handle = app.clone();
        return tauri::async_runtime::spawn_blocking(move || {
            handle.state::<crate::lock::Lock>().still_unlocked(epoch)?;
            let snap = ax::snapshot()?;
            handle.state::<crate::lock::Lock>().still_unlocked(epoch)?;
            Ok(snap)
        })
        .await
        .map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = epoch;
        Err(UNSUPPORTED.into())
    }
}

#[tauri::command]
pub async fn screen_ocr(app: AppHandle, png_base64: Option<String>) -> Result<Ocr, String> {
    let epoch = begin_unlocked(&app)?;
    #[cfg(target_os = "macos")]
    {
        let handle = app.clone();
        return tauri::async_runtime::spawn_blocking(move || {
            handle.state::<crate::lock::Lock>().still_unlocked(epoch)?;
            let ocr = ocr::recognize(png_base64.as_deref())?;
            handle.state::<crate::lock::Lock>().still_unlocked(epoch)?;
            Ok(ocr)
        })
        .await
        .map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (epoch, png_base64);
        Err(UNSUPPORTED.into())
    }
}

#[tauri::command]
pub fn screen_move(app: AppHandle, x: f64, y: f64) -> Result<(), String> {
    unlocked(&app)?;
    crate::computer::require_enabled(&app)?;
    #[cfg(target_os = "macos")]
    return input::move_to(x, y);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (x, y);
        Err(UNSUPPORTED.into())
    }
}

#[tauri::command]
pub fn screen_click(
    app: AppHandle,
    x: Option<f64>,
    y: Option<f64>,
    button: Option<Button>,
    double: Option<bool>,
) -> Result<(), String> {
    unlocked(&app)?;
    crate::computer::require_enabled(&app)?;
    #[cfg(target_os = "macos")]
    return input::click(x, y, button.unwrap_or_default(), double.unwrap_or(false));
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (x, y, button, double);
        Err(UNSUPPORTED.into())
    }
}

#[tauri::command]
pub async fn screen_capture(app: AppHandle) -> Result<capture::Capture, String> {
    let epoch = begin_unlocked(&app)?;
    #[cfg(target_os = "macos")]
    {
        let handle = app.clone();
        return tauri::async_runtime::spawn_blocking(move || {
            let check = || handle.state::<crate::lock::Lock>().still_unlocked(epoch);
            capture::capture_with_fence(&crate::env::support_dir(), check)
        })
        .await
        .map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = epoch;
        Err(UNSUPPORTED.into())
    }
}

#[tauri::command]
pub fn screen_type(app: AppHandle, text: String) -> Result<(), String> {
    unlocked(&app)?;
    crate::computer::require_enabled(&app)?;
    #[cfg(target_os = "macos")]
    return input::type_text(&text);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = text;
        Err(UNSUPPORTED.into())
    }
}

#[tauri::command]
pub fn screen_key(app: AppHandle, combo: String) -> Result<(), String> {
    unlocked(&app)?;
    crate::computer::require_enabled(&app)?;
    #[cfg(target_os = "macos")]
    return input::press_key(&combo);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = combo;
        Err(UNSUPPORTED.into())
    }
}

#[tauri::command]
pub fn screen_activity(app: AppHandle) -> Result<Activity, String> {
    unlocked(&app)?;
    crate::computer::require_enabled(&app)?;
    #[cfg(target_os = "macos")]
    return input::activity();
    #[cfg(not(target_os = "macos"))]
    Err(UNSUPPORTED.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// protocol ScreenSnapshot, ScreenElement and ScreenOcr.
    #[test]
    fn payloads_use_the_field_names_of_the_protocol() {
        let snap = serde_json::to_value(Snapshot {
            app: "A".into(),
            window: "W".into(),
            elements: vec![Element {
                id: "e1".into(),
                role: "AXButton".into(),
                title: "OK".into(),
                x: 1.,
                y: 2.,
                w: 3.,
                h: 4.,
            }],
        })
        .unwrap();
        assert_eq!(
            snap,
            serde_json::json!({ "app": "A", "window": "W", "elements": [
                { "id": "e1", "role": "AXButton", "title": "OK", "x": 1.0, "y": 2.0, "w": 3.0, "h": 4.0 }
            ]})
        );
        let ocr = serde_json::to_value(Ocr {
            text: "t".into(),
            engine: "vision",
            confidence: 0.5,
        })
        .unwrap();
        assert_eq!(ocr, serde_json::json!({ "text": "t", "engine": "vision", "confidence": 0.5 }));
        let button: Button = serde_json::from_str("\"right\"").unwrap();
        assert!(matches!(button, Button::Right));
    }

    #[test]
    fn point_in_bounds_validates_the_rounded_point_against_the_captured_display() {
        assert_eq!(point_in_bounds(999.4, 499.4, 0.0, 0.0, 1000.0, 500.0), Ok((999.0, 499.0)));
        assert_eq!(point_in_bounds(-0.4, 0.0, 0.0, 0.0, 1000.0, 500.0), Ok((0.0, 0.0)));
        assert!(point_in_bounds(999.8, 10.0, 0.0, 0.0, 1000.0, 500.0).is_err());
        assert!(point_in_bounds(10.0, 499.5, 0.0, 0.0, 1000.0, 500.0).is_err());
        assert!(point_in_bounds(-0.6, 10.0, 0.0, 0.0, 1000.0, 500.0).is_err());
        assert!(point_in_bounds(1200.0, 10.0, 0.0, 0.0, 1000.0, 500.0).is_err());
        assert!(point_in_bounds(f64::NAN, 10.0, 0.0, 0.0, 1000.0, 500.0).is_err());
        assert!(point_in_bounds(10.0, 10.0, 0.0, 0.0, 0.0, 500.0).is_err());
        // Non-zero origin captured display:
        assert_eq!(point_in_bounds(100.4, 50.2, 100.0, 50.0, 800.0, 600.0), Ok((100.0, 50.0)));
        assert!(point_in_bounds(899.6, 50.0, 100.0, 50.0, 800.0, 600.0).is_err());
    }

    #[test]
    fn permissions_payload() {
        let val = serde_json::to_value(Permissions {
            supported: true,
            accessibility: false,
            screen_recording: true,
            reason: Some("missing accessibility".into()),
        })
        .unwrap();
        assert_eq!(
            val,
            serde_json::json!({
                "supported": true,
                "accessibility": false,
                "screenRecording": true,
                "reason": "missing accessibility"
            })
        );
    }
}
