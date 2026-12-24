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
    /// Without it no key is heard while another application is in front.
    pub input_monitoring: bool,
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
        input_monitoring: objc2::available!(macos = 10.15) && objc2_core_graphics::CGPreflightListenEventAccess(),
        reason,
    }
}

#[cfg(not(target_os = "macos"))]
fn permissions_status() -> Permissions {
    Permissions {
        supported: false,
        accessibility: false,
        screen_recording: false,
        input_monitoring: false,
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
            let hidden = crate::freefall::own_windows();
            let Ok(cap) =
                capture::capture_with_fence(&crate::env::support_dir(), &hidden, false, check)
            else {
                return Ok(None);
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
            let (gx, gy) = cap.to_desktop(pt.x as f64, pt.y as f64);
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
    fn permissions_payload() {
        let val = serde_json::to_value(Permissions {
            supported: true,
            accessibility: false,
            screen_recording: true,
            input_monitoring: false,
            reason: Some("missing accessibility".into()),
        })
        .unwrap();
        assert_eq!(
            val,
            serde_json::json!({
                "supported": true,
                "accessibility": false,
                "screenRecording": true,
                "inputMonitoring": false,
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
