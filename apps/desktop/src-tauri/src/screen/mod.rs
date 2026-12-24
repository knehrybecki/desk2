//! Local Live screen commands. Coordinates are global Quartz points, with
//! the origin at the top left of the primary display.
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

#[cfg(target_os = "macos")]
pub(crate) mod ax;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) mod capture;
#[cfg(any(target_os = "macos", test))]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod control;
#[cfg(target_os = "macos")]
mod desktop;
#[cfg(any(target_os = "macos", test))]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod frame;
pub mod guard;
#[cfg(any(target_os = "macos", test))]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod handover;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod keys;
#[cfg(target_os = "macos")]
mod input;
#[cfg(any(target_os = "macos", test))]
mod input_target;
#[cfg(target_os = "macos")]
mod ocr;
#[cfg(target_os = "macos")]
mod picture;
#[cfg(target_os = "macos")]
mod remote_hand;
pub(crate) mod quick;
#[cfg(any(target_os = "macos", test))]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod unlock;
#[cfg(any(target_os = "macos", test))]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod windows;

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
#[cfg(target_os = "macos")]
pub fn idle_secs() -> u64 {
    input::idle_secs()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Activity {
    x: f64,
    y: f64,
    key_idle_secs: f64,
}

/// The application in front and its window, without reading what is in it.
#[derive(Serialize)]
pub struct Front {
    app: String,
    window: String,
    id: Option<i64>,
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

/// Runs `work` on the main thread, where AppKit lives, and waits for its answer.
/// After an error it has not run and never will.
#[cfg(target_os = "macos")]
pub(crate) fn on_main<T: Send + 'static>(
    app: &AppHandle,
    work: impl FnOnce(objc2::MainThreadMarker) -> T + Send + 'static,
) -> Result<T, String> {
    if let Some(main) = objc2::MainThreadMarker::new() {
        return Ok(work(main));
    }
    handover::hand_over(
        |work| app.run_on_main_thread(work).map_err(|e| e.to_string()),
        || objc2::MainThreadMarker::new().map(work),
        std::time::Duration::from_secs(3),
    )?
    .flatten()
    .ok_or_else(|| {
        tr!(
            "Okno Desk nie odpowiada. Nic nie wykonano.",
            "The Desk window does not respond. Nothing was done."
        )
        .into()
    })
}

/// The number of the window macOS would give a click at this point now; 0 for
/// none.
#[cfg(target_os = "macos")]
pub(crate) fn hit(app: &AppHandle, (x, y): (f64, f64)) -> Result<i64, String> {
    on_main(app, move |main| desktop::window_at(x, y, 0, main))
}

/// The button, link or field that a click at this point would press, if its
/// application tells: x, y, width and height. Not for the main thread.
#[cfg(target_os = "macos")]
pub(crate) fn control_at(app: &AppHandle, place: (f64, f64)) -> Option<(f64, f64, f64, f64)> {
    input::control_at(app, place).map(|b| (b.x, b.y, b.w, b.h))
}

/// One action of the Live hand, off the main thread because it takes time. It
/// starts and goes on only while Desk is unlocked and the person lets the task
/// go on that it was started for.
#[cfg(target_os = "macos")]
async fn act<T, F>(app: AppHandle, work: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&AppHandle, input::Check) -> Result<T, String> + Send + 'static,
{
    static HAND: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let epoch = begin_unlocked(&app)?;
    let task = guard::live_task()?;
    tauri::async_runtime::spawn_blocking(move || {
        let _one_at_a_time = HAND.lock().unwrap_or_else(|e| e.into_inner());
        let check = || {
            app.state::<crate::lock::Lock>().still_unlocked(epoch)?;
            crate::computer::require_live(&app, task)
        };
        check()?;
        crate::freefall::release_keyboard(&app)?;
        // That takes a moment, in which the person may have stopped it.
        check()?;
        work(&app, &check)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The picture for a paired phone. `after`: the picture it shows; then only the pointer is told.
pub(crate) fn phone_look(app: &AppHandle, width: u32, after: Option<&str>) -> Result<serde_json::Value, String> {
    #[cfg(target_os = "macos")]
    {
        use base64::Engine;
        use sha2::Digest;
        // In base64 it is a third longer, and an answer to a phone holds 1 MB.
        const MOST: usize = 740_000;
        let epoch = begin_unlocked(app)?;
        let mut shot = remote_hand::look(width)?;
        while shot.jpeg.len() > MOST && shot.size.0 > 640 {
            shot = remote_hand::look(shot.size.0 * 3 / 4)?;
        }
        app.state::<crate::lock::Lock>().still_unlocked(epoch)?;
        let id: String = sha2::Sha256::digest(&shot.jpeg).iter().take(8).map(|b| format!("{b:02x}")).collect();
        let same = after == Some(id.as_str());
        Ok(serde_json::json!({
            "id": id,
            "jpeg": (!same).then(|| base64::engine::general_purpose::STANDARD.encode(&shot.jpeg)),
            "width": shot.size.0,
            "height": shot.size.1,
            "screen": { "w": shot.area.w, "h": shot.area.h },
            "pointer": { "x": shot.pointer.0 - shot.area.x, "y": shot.pointer.1 - shot.area.y },
        }))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, width, after);
        Err(UNSUPPORTED.into())
    }
}

pub(crate) fn phone_input(app: &AppHandle, events: &[crate::phone::Input]) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let epoch = begin_unlocked(app)?;
        remote_hand::act(events, &|| app.state::<crate::lock::Lock>().still_unlocked(epoch)).map(|_| ())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, events);
        Err(UNSUPPORTED.into())
    }
}

/// The computer shows its own lock screen. Not the lock of Desk.
pub(crate) fn computer_locked() -> bool {
    #[cfg(target_os = "macos")]
    return unlock::locked();
    #[cfg(not(target_os = "macos"))]
    false
}

pub(crate) fn phone_unlock(password: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    return unlock::type_password(password);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = password;
        Err(UNSUPPORTED.into())
    }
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
pub async fn screen_move(app: AppHandle, x: f64, y: f64) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    return act(app, move |_, check| input::move_to(x, y, check)).await;
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, x, y);
        Err(UNSUPPORTED.into())
    }
}

/// `window`: the number of the window that the person has agreed to, from
/// `screen_window_at`. The click goes there or nowhere.
#[tauri::command]
pub async fn screen_click(
    app: AppHandle,
    x: Option<f64>,
    y: Option<f64>,
    button: Option<Button>,
    double: Option<bool>,
    window: Option<i64>,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    return act(app, move |app, check| {
        // Desk's bar may stand over the place: the click is for what is below it.
        let _aside = match (x, y) {
            (Some(x), Some(y)) => crate::freefall::step_aside(app, x, y)?,
            _ => None,
        };
        let (button, double) = (button.unwrap_or_default(), double.unwrap_or(false));
        input::click(app, x, y, button, double, window, check)
    })
    .await;
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, x, y, button, double, window);
        Err(UNSUPPORTED.into())
    }
}

/// Cheap enough to ask before every action: is the window from the picture
/// still the one in front?
#[tauri::command]
pub async fn screen_front(app: AppHandle) -> Result<Front, String> {
    unlocked(&app)?;
    #[cfg(target_os = "macos")]
    {
        let front = desktop::front().ok_or("No frontmost application")?;
        let id = front.window.as_ref().map(|window| window.number);
        let window = front.window.map(|window| window.title).unwrap_or_default();
        Ok(Front { app: front.app, window, id })
    }
    #[cfg(not(target_os = "macos"))]
    Err(UNSUPPORTED.into())
}

/// The window that a click at this point goes to, for the question about it.
/// That need not be the one in front.
#[tauri::command]
pub async fn screen_window_at(app: AppHandle, x: f64, y: f64) -> Result<Front, String> {
    unlocked(&app)?;
    #[cfg(target_os = "macos")]
    return tauri::async_runtime::spawn_blocking(move || input::window_at(&app, x, y))
        .await
        .map_err(|e| e.to_string())?;
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (x, y);
        Err(UNSUPPORTED.into())
    }
}

/// The display the person works on, without Desk's own bar and drawings. Blocking.
/// `whole`: all of it, even a very wide one.
pub fn look(app: &AppHandle, whole: bool) -> Result<capture::Capture, String> {
    let epoch = begin_unlocked(app)?;
    #[cfg(target_os = "macos")]
    {
        let check = || app.state::<crate::lock::Lock>().still_unlocked(epoch);
        let hidden = crate::freefall::own_windows();
        capture::capture_with_fence(&crate::env::support_dir(), &hidden, whole, check)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (epoch, whole);
        Err(UNSUPPORTED.into())
    }
}

#[tauri::command]
pub async fn screen_capture(app: AppHandle) -> Result<capture::Capture, String> {
    // Checked before the wait for a thread too.
    begin_unlocked(&app)?;
    tauri::async_runtime::spawn_blocking(move || look(&app, false)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn screen_type(app: AppHandle, text: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    return act(app, move |_, check| input::type_text(&text, check)).await;
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, text);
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
        input::type_text(&text, &|| unlocked(&app))?;
        Ok(true)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = text;
        Ok(false)
    }
}

#[tauri::command]
pub async fn screen_key(app: AppHandle, combo: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    return act(app, move |_, check| input::press_key(&combo, check)).await;
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, combo);
        Err(UNSUPPORTED.into())
    }
}

#[tauri::command]
pub fn screen_activity(app: AppHandle) -> Result<Activity, String> {
    unlocked(&app)?;
    crate::computer::require_live(&app, guard::live_task()?)?;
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
pub async fn screen_open_app(app: AppHandle, name: String) -> Result<String, String> {
    let resolved = resolve_app_alias(&name)
        .ok_or_else(|| format!("Nieprawidłowa nazwa aplikacji: {name}"))?;
    #[cfg(target_os = "macos")]
    return act(app, move |_, _| {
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
    })
    .await;
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, resolved);
        Err(UNSUPPORTED.into())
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
    fn resolves_polish_app_aliases() {
        assert_eq!(resolve_app_alias("przeglądarka").as_deref(), Some("Safari"));
        assert_eq!(resolve_app_alias("notatki!").as_deref(), Some("Notes"));
        assert_eq!(resolve_app_alias("vs code").as_deref(), Some("Visual Studio Code"));
        assert_eq!(resolve_app_alias("--evil"), None);
    }
}
