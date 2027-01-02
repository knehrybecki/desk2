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
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) mod frame;
pub mod guard;
#[cfg(any(target_os = "macos", test))]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod handover;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) mod keys;
#[cfg(target_os = "macos")]
mod input;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod input_target;
#[cfg(target_os = "linux")]
pub(crate) mod linux;
#[cfg(target_os = "linux")]
mod linux_hand;
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(crate) mod linux_logic;
#[cfg(target_os = "macos")]
mod ocr;
#[cfg(target_os = "macos")]
mod picture;
pub(crate) mod platform;
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub(crate) mod programs;
#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
mod remote_hand;
#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
mod stroke;
pub(crate) mod quick;
/// Recorded steps ("Pokaż raz, Desk powtórzy").
pub(crate) mod replay;
/// Screen + voice narration ("Nagraj ekran i opowiedz").
pub(crate) mod narration;
#[cfg(any(target_os = "macos", target_os = "linux", test))]
#[cfg_attr(not(any(target_os = "macos", target_os = "linux")), allow(dead_code))]
mod unlock;
#[cfg(target_os = "windows")]
pub(crate) mod win;
#[cfg(target_os = "windows")]
pub(crate) mod win_hand;
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) mod win_logic;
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

/// Before Desk shows a question over another program.
#[cfg(target_os = "windows")]
pub(crate) fn may_take_front() {
    win::may_take_front();
}

/// Where the pointer is and how long the keyboard has been quiet.
pub fn idle_secs() -> u64 {
    platform::backend().idle_secs()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Activity {
    x: f64,
    y: f64,
    key_idle_secs: f64,
    click_idle_secs: f64,
    scroll_idle_secs: f64,
    /// A mouse button is down.
    held: bool,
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
pub struct Capabilities {
    pub read: bool,
    pub click: bool,
    pub stop: bool,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub platform: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub capabilities: Option<Capabilities>,
}

// On Linux this asks other programs, which must not hold the window of Desk.
#[cfg_attr(not(target_os = "linux"), tauri::command)]
#[cfg_attr(target_os = "linux", tauri::command(async))]
pub fn screen_permissions() -> Permissions {
    platform::backend().permissions()
}

#[allow(dead_code)]
pub(crate) const UNSUPPORTED: &str = "Screen access is not supported on this system yet";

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
async fn act<T, F>(app: AppHandle, work: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&AppHandle, platform::Check) -> Result<T, String> + Send + 'static,
{
    if !platform::backend().supported() {
        return Err(UNSUPPORTED.into());
    }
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
        #[cfg(target_os = "macos")]
        {
            crate::freefall::release_keyboard(&app)?;
            // That takes a moment, in which the person may have stopped it.
            check()?;
        }
        work(&app, &check)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// What a phone can do with the screen of this computer. It shows only that.
#[derive(Debug, PartialEq)]
pub(crate) struct PhoneAbilities {
    pub sees: bool,
    pub controls: bool,
    /// The lock screen takes a password from the phone. Windows lets only the system itself type there.
    pub unlocks: bool,
    pub wayland: bool,
}

pub(crate) fn phone_abilities(permissions: &Permissions) -> PhoneAbilities {
    let wayland = permissions.session.is_some_and(|session| session.starts_with("wayland"));
    // The hand of a person needs no reading of windows: on Linux only XTest, which `click` tells.
    let controls = permissions.capabilities.as_ref().map_or(permissions.accessibility, |can| can.click);
    let unlocks = match permissions.platform {
        Some("macos") => true,
        Some("linux") => !wayland && controls,
        _ => false,
    };
    PhoneAbilities { sees: permissions.screen_recording, controls, unlocks, wayland }
}

/// The picture for a paired phone. `after`: the picture it shows; then only the pointer is told.
pub(crate) fn phone_look(app: &AppHandle, width: u32, after: Option<&str>) -> Result<serde_json::Value, String> {
    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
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
            "screen": { "w": shot.screen.0, "h": shot.screen.1 },
            "pointer": { "x": shot.pointer.0, "y": shot.pointer.1 },
        }))
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = (app, width, after);
        Err(UNSUPPORTED.into())
    }
}

pub(crate) fn phone_input(app: &AppHandle, events: &[crate::phone::Input]) -> Result<(), String> {
    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    {
        let epoch = begin_unlocked(app)?;
        remote_hand::act(events, &|| app.state::<crate::lock::Lock>().still_unlocked(epoch))
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = (app, events);
        Err(UNSUPPORTED.into())
    }
}

/// The computer shows its own lock screen. Not the lock of Desk.
pub(crate) fn computer_locked() -> bool {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    return unlock::locked();
    #[cfg(target_os = "windows")]
    return win_hand::locked();
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    false
}

pub(crate) fn phone_unlock(password: &str) -> Result<(), String> {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    return unlock::type_password(password);
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = password;
        Err(tr!(
            "Windows nie pozwala odblokować komputera z telefonu: na ekranie blokady może pisać tylko sam system. Odblokuj go przy komputerze.",
            "Windows does not let a phone unlock the computer: only the system itself may type on the lock screen. Unlock it at the computer."
        )
        .into())
    }
}

#[tauri::command]
pub async fn screen_ax(app: AppHandle) -> Result<Snapshot, String> {
    let epoch = begin_unlocked(&app)?;
    if !platform::backend().supported() {
        return Err(UNSUPPORTED.into());
    }
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        handle.state::<crate::lock::Lock>().still_unlocked(epoch)?;
        let snap = platform::backend().ax_snapshot()?;
        handle.state::<crate::lock::Lock>().still_unlocked(epoch)?;
        Ok(snap)
    })
    .await
    .map_err(|e| e.to_string())?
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
    act(app, move |_, check| platform::backend().move_to(x, y, check)).await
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
    let (button, double) = (button.unwrap_or_default(), double.unwrap_or(false));
    act(app, move |app, check| {
        platform::backend().click(app, x, y, button, double, window, check)
    })
    .await
}

/// Where a window is, to notice that it has moved since the person agreed to something in it.
#[tauri::command]
pub(crate) async fn screen_window_box(app: AppHandle, window: i64) -> Result<Option<frame::Rect>, String> {
    unlocked(&app)?;
    tauri::async_runtime::spawn_blocking(move || platform::backend().window_box(window))
        .await
        .map_err(|e| e.to_string())?
}

/// One stroke with the button held, from the share of it that is there already. `window`: its number, from
/// `screen_window_at`, and `place`: where it was when the person agreed to the drawing.
#[tauri::command]
pub(crate) async fn screen_draw(
    app: AppHandle,
    points: Vec<(f64, f64)>,
    from: f64,
    window: i64,
    place: frame::Rect,
) -> Result<serde_json::Value, String> {
    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    return act(app, move |app, check| {
        let hand = remote_hand::system();
        hand.access()?;
        let ends = [points.first(), points.last()].into_iter().flatten().copied().collect::<Vec<_>>();
        #[cfg(target_os = "macos")]
        let _aside = crate::freefall::step_aside_for(app, points.clone())?;
        let in_place = |start: (f64, f64)| -> Result<bool, String> {
            let backend = platform::backend();
            if backend.window_box(window)? != Some(place) {
                return Ok(false);
            }
            for (x, y) in ends.iter().copied().chain([start]) {
                let under = backend.window_at(app, x, y)?;
                programs::may_draw(&under.app)?;
                if under.id != Some(window) {
                    return Ok(false);
                }
            }
            Ok(true)
        };
        let drawn = stroke::draw(hand, &points, from, &in_place, check)?;
        serde_json::to_value(drawn).map_err(|e| e.to_string())
    })
    .await;
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = (app, points, from, window, place);
        Err(UNSUPPORTED.into())
    }
}

/// Of a window, what one page of it takes: the rest is its title, its tools and a line to go on reading from.
const PAGE: f64 = 0.7;

/// Scrolls what is at this point, or in the middle of the window in front. `right` and `down`: points, or pages when
/// `pages`. The answer says what cut it short.
#[tauri::command]
pub(crate) async fn screen_scroll(
    app: AppHandle,
    x: Option<f64>,
    y: Option<f64>,
    right: f64,
    down: f64,
    pages: bool,
) -> Result<serde_json::Value, String> {
    #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
    return act(app, move |app, check| {
        let (hand, backend) = (remote_hand::system(), platform::backend());
        hand.access()?;
        let middle = |area: frame::Rect| (area.x + area.w / 2., area.y + area.h / 2.);
        let front = || -> Result<frame::Rect, String> {
            let window = backend.front()?.id.ok_or(UNSUPPORTED)?;
            backend.window_box(window)?.ok_or_else(|| UNSUPPORTED.into())
        };
        let at = match (x, y) {
            (Some(x), Some(y)) => frame::on_desktop(x, y, &hand.displays())?,
            _ => middle(front()?),
        };
        #[cfg(target_os = "macos")]
        let _aside = crate::freefall::step_aside(app, at.0, at.1)?;
        // Never Desk itself, a password manager or a question of the system: the same rule as for a click.
        let meant = backend.window_at(app, at.0, at.1)?.id;
        let (right, down) = if pages {
            let area = match meant.map(|window| backend.window_box(window)).transpose()?.flatten() {
                Some(area) => area,
                None => front()?,
            };
            let scale = hand.scale(at);
            (right * area.w * PAGE / scale, down * area.h * PAGE / scale)
        } else {
            (right, down)
        };
        let in_place = || backend.window_at(app, at.0, at.1).map(|under| under.id == meant);
        let halt = stroke::scroll(hand, at, (right, down), &in_place, check)?;
        serde_json::to_value(halt).map_err(|e| e.to_string())
    })
    .await;
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = (app, x, y, right, down, pages);
        Err(UNSUPPORTED.into())
    }
}

/// Cheap enough to ask before every action: is the window from the picture
/// still the one in front?
#[tauri::command]
pub async fn screen_front(app: AppHandle) -> Result<Front, String> {
    unlocked(&app)?;
    #[cfg(target_os = "macos")]
    return platform::backend().front();
    #[cfg(not(target_os = "macos"))]
    tauri::async_runtime::spawn_blocking(|| platform::backend().front())
        .await
        .map_err(|e| e.to_string())?
}

/// The window that a click at this point goes to, for the question about it.
/// That need not be the one in front.
#[tauri::command]
pub async fn screen_window_at(app: AppHandle, x: f64, y: f64) -> Result<Front, String> {
    unlocked(&app)?;
    if !platform::backend().supported() {
        return Err(UNSUPPORTED.into());
    }
    tauri::async_runtime::spawn_blocking(move || platform::backend().window_at(&app, x, y))
        .await
        .map_err(|e| e.to_string())?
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
    #[cfg(target_os = "linux")]
    {
        let check = || app.state::<crate::lock::Lock>().still_unlocked(epoch);
        linux::capture_screen(&crate::env::support_dir(), whole, &check)
    }
    #[cfg(target_os = "windows")]
    {
        win::capture_screen(app, whole, epoch)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = (epoch, whole);
        Err(no_pictures())
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
fn no_pictures() -> String {
    tr!(
        "Na tym systemie Desk nie robi jeszcze zrzutów ekranu, więc agent nic nie widzi. Działają krótkie polecenia, na przykład „kliknij Zapisz”.",
        "On this system Desk does not take pictures of the screen yet, so an agent sees nothing. Short commands work, for example \"click Save\"."
    )
    .into()
}

/// What the person points at now, for a remark said in a live conversation. Nothing goes to the disk. Blocking.
pub(crate) fn look_under_pointer(app: &AppHandle) -> Result<capture::Pointed, String> {
    let epoch = begin_unlocked(app)?;
    #[cfg(target_os = "macos")]
    {
        let check = || app.state::<crate::lock::Lock>().still_unlocked(epoch);
        capture::under_pointer(&crate::freefall::own_windows(), check)
    }
    #[cfg(target_os = "linux")]
    {
        let check = || app.state::<crate::lock::Lock>().still_unlocked(epoch);
        linux::capture_under_pointer(&check)
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = epoch;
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
    act(app, move |_, check| platform::backend().type_text(&text, check)).await
}

/// Global dictation ("Quick Write / Dictate Anywhere"):
/// - If Desk itself is frontmost, returns `Desk` so the Desk webview inserts into the focused input.
/// - If any other app is frontmost (Safari, Chrome, Slack, Mail, VS Code, Terminal, Notes...),
///   types the cleaned Unicode Polish text directly at the cursor.
///
/// `enter` ends the dictation with Enter, only in the window that got the text. Without `text` the words have been
/// typed before, and only Enter is missing.
// Outside macOS the question what has the keyboard goes to another program, which may take its time.
#[cfg_attr(target_os = "macos", tauri::command)]
#[cfg_attr(not(target_os = "macos"), tauri::command(async))]
pub fn screen_dictate_insert(app: AppHandle, text: String, enter: Option<bool>) -> Result<Dictated, String> {
    /// The window that got the last dictated words.
    static WRITTEN: std::sync::Mutex<Option<(String, Option<i64>)>> = std::sync::Mutex::new(None);
    unlocked(&app)?;
    let enter = enter.unwrap_or(false);
    let words = !text.trim().is_empty();
    let backend = platform::backend();
    let mut written = WRITTEN.lock().unwrap_or_else(|e| e.into_inner());
    let before = written.take();
    if !(words || enter) || !backend.supported() || backend.desk_is_frontmost() {
        return Ok(Dictated::Desk);
    }
    // Nothing is typed there, so the words stay in Desk.
    #[cfg(target_os = "linux")]
    if linux::on_wayland() {
        return Ok(Dictated::Desk);
    }
    let here = || backend.front().ok().map(|front| (front.app, front.id));
    let target = if words { here() } else { before };
    if words {
        backend.type_text(&text, &|| unlocked(&app))?;
    }
    // The text is there whatever comes of Enter, so from here on nothing is an error.
    let same = target.is_some() && here() == target;
    if enter && same && backend.press_key("return", &|| unlocked(&app)).is_ok() {
        return Ok(Dictated::Entered);
    }
    *written = target.filter(|_| same);
    Ok(Dictated::Typed)
}

/// What became of dictated words.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Dictated {
    /// Nothing was typed: Desk's window puts them in its own field, or keeps them.
    Desk,
    Typed,
    /// Typed, and Enter after them.
    Entered,
}

#[tauri::command]
pub async fn screen_key(app: AppHandle, combo: String) -> Result<(), String> {
    act(app, move |_, check| platform::backend().press_key(&combo, check)).await
}

#[cfg_attr(not(target_os = "linux"), tauri::command)]
#[cfg_attr(target_os = "linux", tauri::command(async))]
pub fn screen_activity(app: AppHandle) -> Result<Activity, String> {
    unlocked(&app)?;
    crate::computer::require_live_watch(&app)?;
    platform::backend().activity()
}

/// Maps common Polish and short desktop app names to native macOS application bundle names.
pub fn resolve_app_alias(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_matches(|c: char| matches!(c, '.' | ',' | '!' | '?' | '"' | '\''));
    if trimmed.is_empty() || trimmed.len() > 80 || trimmed.starts_with('-') {
        return None;
    }
    let lower = trimmed.to_lowercase();
    let mapped = match lower.as_str() {
        "safari" | "przeglądarka" | "przegladarka" | "przeglądarkę" | "przeglądarki" => "Safari",
        "chrome" | "google chrome" => "Google Chrome",
        "brave" | "brave browser" => "Brave Browser",
        "arc" => "Arc",
        "firefox" => "Firefox",
        "finder" | "pliki mac" => "Finder",
        "terminal" | "konsola" | "konsolę" | "terminala" => "Terminal",
        "iterm" | "iterm2" => "iTerm",
        // "Notatnik" is what people call it who come from Windows; an application really called so goes first.
        "notatki" | "notatek" | "notatnik" | "notatnika" | "notes" => "Notes",
        "kalkulator" | "kalkulatora" | "calculator" => "Calculator",
        "kalendarz" | "kalendarza" | "calendar" => "Calendar",
        "poczta" | "pocztę" | "poczty" | "mail" | "maila" => "Mail",
        "wiadomości" | "wiadomosci" | "messages" => "Messages",
        "ustawienia" | "ustawień" | "ustawienia systemowe" | "ustawień systemowych" | "system settings" => "System Settings",
        "spotify" | "muzyka" => "Spotify",
        "word" => "Microsoft Word",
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
        // Told by its path, it can be recognized afterwards, whatever its name on the screen is.
        if let Some(path) = quick::apps::find(&resolved) {
            if !quick::apps::open(&path) {
                return Err(format!("Nie udało się uruchomić {resolved}."));
            }
            let began = std::time::Instant::now();
            loop {
                if let Some(running) = quick::apps::at(&path).filter(|running| !running.name.is_empty()) {
                    return Ok(running.name);
                }
                if began.elapsed() > std::time::Duration::from_secs(3) {
                    return Ok(resolved);
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
        }
        let status = crate::background::command("/usr/bin/open")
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
    #[cfg(target_os = "windows")]
    return act(app, move |_, _| win::open_app(&resolved)).await;
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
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
            let perms = platform::backend().permissions();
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
    #[cfg(target_os = "windows")]
    {
        let _ = use_local;
        let handle = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let started = std::time::Instant::now();
            handle.state::<crate::lock::Lock>().still_unlocked(epoch)?;
            if let Ok(snap) = platform::backend().ax_snapshot()
                && let Some(el) = match_ax_element(&snap.elements, &target)
            {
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
            Ok(None)
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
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

    /// The phone offers only what really works: not control on Wayland, not unlocking on Windows.
    #[test]
    fn a_phone_is_told_what_each_system_can_do() {
        use super::linux_logic::{LinuxSession, permissions_for_linux};
        let abilities = |permissions| {
            let a = phone_abilities(&permissions);
            (a.sees, a.controls, a.unlocks, a.wayland)
        };
        // X11 without accessibility: the hand works all the same.
        assert_eq!(abilities(permissions_for_linux(LinuxSession::X11, false, true, true)), (true, true, true, false));
        assert_eq!(abilities(permissions_for_linux(LinuxSession::X11, true, false, true)), (true, false, false, false));
        assert_eq!(abilities(permissions_for_linux(LinuxSession::WaylandKde, true, true, true)), (false, false, false, true));
        let windows = Permissions {
            supported: true,
            accessibility: true,
            screen_recording: true,
            input_monitoring: true,
            reason: None,
            platform: Some("windows"),
            session: Some("win32"),
            capabilities: Some(Capabilities { read: true, click: true, stop: true }),
        };
        assert_eq!(abilities(windows.clone()), (true, true, false, false));
        let mac = Permissions { platform: Some("macos"), accessibility: false, session: None, capabilities: None, ..windows };
        assert_eq!(abilities(mac), (true, false, true, false));
    }

    #[test]
    fn permissions_payload() {
        let val = serde_json::to_value(Permissions {
            supported: true,
            accessibility: false,
            screen_recording: true,
            input_monitoring: false,
            reason: Some("missing accessibility".into()),
            platform: None,
            session: None,
            capabilities: None,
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
        assert_eq!(resolve_app_alias("Notatnik").as_deref(), Some("Notes"));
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
