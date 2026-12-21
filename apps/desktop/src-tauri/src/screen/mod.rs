//! Local Live screen commands. Coordinates are global Quartz points, with
//! the origin at the top left of the primary display.
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

#[cfg(target_os = "macos")]
pub(crate) mod ax;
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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroundedTarget {
    pub app: String,
    pub window: String,
    pub label: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub source: &'static str,
    pub ms: u64,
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

/// Global dictation ("Quick Write / Dictate Anywhere"):
/// - If Desk itself is frontmost, returns `Ok(false)` so the Desk webview inserts into the focused input.
/// - If any other macOS app is frontmost (Safari, Chrome, Slack, Mail, VS Code, Terminal, Notes...),
///   types the cleaned Unicode Polish text directly at the cursor and returns `Ok(true)`.
#[tauri::command]
pub fn screen_dictate_insert(app: AppHandle, text: String) -> Result<bool, String> {
    unlocked(&app)?;
    if text.trim().is_empty() {
        return Ok(false);
    }
    #[cfg(target_os = "macos")]
    {
        if input::desk_is_frontmost() {
            return Ok(false);
        }
        input::type_text(&text)?;
        Ok(true)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = text;
        Ok(false)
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

/// Maps common Polish and short desktop app names to native macOS application bundle names.
pub fn resolve_app_alias(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_matches(|c: char| matches!(c, '.' | ',' | '!' | '?' | '"' | '\''));
    if trimmed.is_empty() || trimmed.len() > 80 || trimmed.starts_with('-') {
        return None;
    }
    let lower = trimmed.to_lowercase();
    let mapped = match lower.as_str() {
        "safari" | "przeglądarka" | "przegladarka" => "Safari",
        "chrome" | "google chrome" => "Google Chrome",
        "brave" | "brave browser" => "Brave Browser",
        "arc" => "Arc",
        "firefox" => "Firefox",
        "finder" | "pliki mac" => "Finder",
        "terminal" | "konsola" => "Terminal",
        "iterm" | "iterm2" => "iTerm",
        "notatki" | "notes" => "Notes",
        "kalkulator" | "calculator" => "Calculator",
        "kalendarz" | "calendar" => "Calendar",
        "poczta" | "mail" => "Mail",
        "wiadomości" | "wiadomosci" | "messages" => "Messages",
        "ustawienia" | "ustawienia systemowe" | "system settings" => "System Settings",
        "spotify" | "muzyka" => "Spotify",
        "slack" => "Slack",
        "discord" => "Discord",
        "figma" => "Figma",
        "cursor" => "Cursor",
        "vscode" | "vs code" | "visual studio code" | "code" => "Visual Studio Code",
        "xcode" => "Xcode",
        "whatsapp" => "WhatsApp",
        "telegram" => "Telegram",
        "notion" => "Notion",
        "linear" => "Linear",
        _ => trimmed,
    };
    if mapped
        .chars()
        .all(|c| c.is_alphanumeric() || matches!(c, ' ' | '.' | '-' | '_'))
    {
        Some(mapped.to_string())
    } else {
        None
    }
}

/// OpenSky-style 0 ms deterministic desktop app launcher (zero LLM round-trip).
#[tauri::command]
pub fn screen_open_app(app: AppHandle, name: String) -> Result<String, String> {
    unlocked(&app)?;
    let resolved = resolve_app_alias(&name)
        .ok_or_else(|| format!("Nieprawidłowa nazwa aplikacji: {name}"))?;
    #[cfg(target_os = "macos")]
    {
        let status = std::process::Command::new("/usr/bin/open")
            .args(["-a", &resolved])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map_err(|e| format!("Nie udało się uruchomić {resolved}: {e}"))?;
        if !status.success() {
            return Err(format!("Nie znaleziono aplikacji „{resolved}”."));
        }
        Ok(resolved)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = resolved;
        Err(UNSUPPORTED.into())
    }
}

fn match_ax_element<'a>(elements: &'a [Element], query: &str) -> Option<&'a Element> {
    let q = query.trim().to_lowercase();
    if q.is_empty() {
        return None;
    }
    let q_words: Vec<&str> = q.split_whitespace().filter(|w| w.chars().count() >= 2).collect();
    let mut best: Option<(i32, &'a Element)> = None;
    for el in elements {
        let title = el.title.trim().to_lowercase();
        if title.is_empty() {
            continue;
        }
        let mut score = if title == q {
            100
        } else if title.starts_with(&q) || q.starts_with(&title) {
            80
        } else if title.contains(&q) {
            65
        } else if !q_words.is_empty() {
            let hits = q_words.iter().filter(|w| title.contains(*w)).count();
            if hits == q_words.len() {
                60
            } else if hits > 0 {
                (hits as i32 * 45) / (q_words.len() as i32)
            } else {
                0
            }
        } else {
            0
        };
        if score == 0 {
            continue;
        }
        // Prefer clickable controls over passive static labels.
        if matches!(
            el.role.as_str(),
            "AXButton" | "AXLink" | "AXMenuItem" | "AXTab" | "AXTextField" | "AXTextArea" | "AXCheckBox"
        ) {
            score += 12;
        }
        if best.is_none_or(|(b, _)| score > b) {
            best = Some((score, el));
        }
    }
    best.and_then(|(score, el)| (score >= 45).then_some(el))
}

/// Hybrid OpenSky + Freefall target grounder:
/// 1) Native macOS AX Tree first (<20 ms, zero AI).
/// 2) Falls back to Desk's built-in local Qwen3-VL-2B vision grounder (~150 ms) when enabled.
#[tauri::command]
pub async fn screen_ground_target(
    app: AppHandle,
    target: String,
    prefer_local: Option<bool>,
) -> Result<Option<GroundedTarget>, String> {
    let epoch = begin_unlocked(&app)?;
    let target = target.trim().to_string();
    if target.is_empty() {
        return Ok(None);
    }
    let use_local = prefer_local.unwrap_or(true);
    #[cfg(target_os = "macos")]
    {
        let handle = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let started = std::time::Instant::now();
            handle.state::<crate::lock::Lock>().still_unlocked(epoch)?;
            let mut active_app = String::new();
            let mut active_win = String::new();
            if let Ok(snap) = ax::snapshot() {
                active_app = snap.app.clone();
                active_win = snap.window.clone();
                if let Some(el) = match_ax_element(&snap.elements, &target) {
                    return Ok(Some(GroundedTarget {
                        app: snap.app,
                        window: snap.window,
                        label: if el.title.trim().is_empty() {
                            target
                        } else {
                            el.title.clone()
                        },
                        x: (el.x + el.w / 2.0).round(),
                        y: (el.y + el.h / 2.0).round(),
                        width: el.w.max(24.0),
                        height: el.h.max(24.0),
                        source: "ax",
                        ms: started.elapsed().as_millis() as u64,
                    }));
                }
            }
            if !use_local {
                return Ok(None);
            }
            let perms = permissions_status();
            if !perms.screen_recording {
                return Ok(None);
            }
            let grounder = handle.state::<crate::local_grounder::LocalGrounder>();
            if !grounder.status().available {
                return Ok(None);
            }
            let check = || handle.state::<crate::lock::Lock>().still_unlocked(epoch);
            let cap = match capture::capture_with_fence(&crate::env::support_dir(), check) {
                Ok(c) => c,
                Err(_) => return Ok(None),
            };
            let refined = grounder.refine(
                std::path::Path::new(&cap.path),
                &target,
                cap.width,
                cap.height,
                None,
            )?;
            let Some(pt) = refined else {
                return Ok(None);
            };
            let gx = if cap.width > 0 {
                (pt.x as f64) * cap.screen_width / (cap.width as f64)
            } else {
                pt.x as f64
            };
            let gy = if cap.height > 0 {
                (pt.y as f64) * cap.screen_height / (cap.height as f64)
            } else {
                pt.y as f64
            };
            Ok(Some(GroundedTarget {
                app: cap
                    .target_app
                    .filter(|s| !s.is_empty())
                    .unwrap_or(active_app),
                window: cap
                    .target_window
                    .filter(|s| !s.is_empty())
                    .unwrap_or(active_win),
                label: target,
                x: gx.round(),
                y: gy.round(),
                width: 44.0,
                height: 32.0,
                source: "local-2b",
                ms: started.elapsed().as_millis() as u64,
            }))
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (epoch, target, use_local);
        Ok(None)
    }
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

    #[test]
    fn resolves_polish_app_aliases_and_matches_ax_elements() {
        assert_eq!(resolve_app_alias("przeglądarka").as_deref(), Some("Safari"));
        assert_eq!(resolve_app_alias("notatki!").as_deref(), Some("Notes"));
        assert_eq!(resolve_app_alias("vs code").as_deref(), Some("Visual Studio Code"));
        assert_eq!(resolve_app_alias("--evil"), None);
        let elements = vec![
            Element { id: "1".into(), role: "AXStaticText".into(), title: "Wyślij wiadomość".into(), x: 10., y: 10., w: 100., h: 20. },
            Element { id: "2".into(), role: "AXButton".into(), title: "Wyślij".into(), x: 200., y: 300., w: 80., h: 32. },
        ];
        let hit = match_ax_element(&elements, "wyślij").expect("button match");
        assert_eq!(hit.id, "2");
    }
}
