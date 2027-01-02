use super::*;
use crate::screen::guard;
use tauri::{AppHandle, Emitter, Manager, Webview, WebviewUrl, WebviewWindowBuilder};

fn with_guard_error(mut status: Status) -> Status {
    // Only platforms with a `computer_control` backend surface status, pause, and consent cards here.
    status.enabled &= cfg!(any(target_os = "macos", target_os = "windows"));
    if status.enabled {
        status.guard_error = guard::require_computer_guard().err();
    }
    status
}

fn publish(app: &AppHandle, status: Status) {
    let _ = app.emit_to("main", "computer://status", with_guard_error(status));
}

fn apply_options(app: &AppHandle, layout: &crate::layout::Layout) -> Status {
    let c = app.state::<Controller>();
    c.configure(layout.computer_use, layout.computer_ask);
    guard::configure_computer(app, layout.computer_use, layout.computer_pause);
    c.status()
}

/// Called on the main thread at startup and after writing Layout.
pub fn layout_changed(app: &AppHandle, layout: &crate::layout::Layout) {
    publish(app, apply_options(app, layout));
}

pub(crate) fn clear_local_gesture(app: &AppHandle) {
    if let Some(c) = app.try_state::<Controller>() {
        c.local_gesture.clear();
    }
}

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
pub(crate) enum GesturePhase {
    Press,
    Release,
    Activate,
}

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
pub(crate) fn record_local_gesture(app: &AppHandle, kind: GestureKind, phase: GesturePhase) {
    let c = app.state::<Controller>();
    // Lifting a pause gives no right by itself: every action checks its own
    // guard. An agent's request needs the strict one to be answered at all.
    let intent = c.local_intent().filter(|intent| {
        *intent == LocalIntent::Resume || guard::require_computer_guard().is_ok()
    });
    if !app.state::<crate::lock::Lock>().is_locked()
        && let Some(intent) = intent
    {
        let now = Instant::now();
        match phase {
            GesturePhase::Press => c.local_gesture.begin(intent, kind, now),
            GesturePhase::Release => c.local_gesture.complete(intent, kind, now),
            GesturePhase::Activate => c.local_gesture.record(intent, kind, now),
        }
    } else {
        c.local_gesture.clear();
    }
}

fn require_local_gesture(
    view: &Webview,
    c: &Controller,
    intent: LocalIntent,
    kind: GestureKind,
) -> Result<(), String> {
    if view.label() != "main"
        || view.window().label() != "main"
        || !view.window().is_focused().unwrap_or(false)
        || !c.local_gesture.take(&intent, kind, Instant::now())
    {
        return Err("Potwierdź osobiście w aktywnym oknie Desk.".into());
    }
    Ok(())
}

struct Desktop {
    app: AppHandle,
}
impl Backend for Desktop {
    fn permissions(&self) -> Permissions {
        native::permissions()
    }
    fn target(&self, app: &str) -> Result<Target, String> {
        native::target(app)
    }
    fn observe(
        &self,
        t: &Target,
        s: bool,
        c: &dyn Fn() -> Result<(), String>,
    ) -> Result<(Vec<Element>, Option<String>), String> {
        native::observe(t, s, c)
    }
    fn act(&self, p: &Plan, c: &dyn Fn() -> Result<(), String>) -> Result<Value, String> {
        #[cfg(target_os = "windows")]
        {
            // Close the highlight overlay after the preview pause and before Win32 hit-testing
            // so `WindowFromPoint` and pointer input always reach the target window underneath.
            let _ = self.guide(None);
            std::thread::sleep(Duration::from_millis(30));
        }
        native::act(p, c)
    }
    fn changed(&self, s: Status) {
        publish(&self.app, s);
    }
    fn guide(&self, plan: Option<&Plan>) -> Result<(), String> {
        let app = self.app.clone();
        let element = plan.and_then(|p| p.element.clone());
        let (tx, rx) = mpsc::channel();
        self.app
            .run_on_main_thread(move || {
                let result = (|| -> Result<(), String> {
                    if let Some(window) = app.get_webview_window("computer-guide") {
                        window.close().map_err(|e| e.to_string())?;
                    }
                    if let Some(e) = element {
                        // This local, inert document has no IPC capability. Text never becomes HTML.
                        let url = format!(
                            "guide.html?width={}&height={}",
                            e.w.max(24.).round(),
                            e.h.max(24.).round()
                        );
                        let window = WebviewWindowBuilder::new(
                            &app,
                            "computer-guide",
                            WebviewUrl::App(url.into()),
                        )
                        .title("Desk - sterowanie")
                        .position(e.x - 8., e.y - 8.)
                        .inner_size(e.w.max(24.) + 16., e.h.max(24.) + 16.)
                        .decorations(false)
                        .transparent(true)
                        .shadow(false)
                        .always_on_top(true)
                        .skip_taskbar(true)
                        .focused(false)
                        .focusable(false)
                        .visible(false)
                        .build()
                        .map_err(|e| e.to_string())?;
                        #[cfg(target_os = "windows")]
                        {
                            let (px, py, pw, ph) = win_logic::physical_guide_rect(&e);
                            let _ = window.set_position(tauri::PhysicalPosition::new(px, py));
                            let _ = window.set_size(tauri::PhysicalSize::new(pw, ph));
                        }
                        window
                            .set_ignore_cursor_events(true)
                            .map_err(|e| e.to_string())?;
                        window.show().map_err(|e| e.to_string())?;
                    }
                    Ok(())
                })();
                let _ = tx.send(result);
            })
            .map_err(|e| e.to_string())?;
        rx.recv_timeout(Duration::from_secs(3))
            .map_err(|_| "Nie udało się pokazać wskazania. Nic nie wykonano.")?
    }
}

pub fn run(
    app: &AppHandle,
    actor: &str,
    action: Action,
    voice: bool,
    alive: &dyn Fn() -> bool,
) -> Result<Value, String> {
    let c = app.state::<Controller>();
    let l = crate::layout::load(&app.state::<crate::App>().layout_path);
    c.configure(l.computer_use, l.computer_ask);
    let approval = if voice {
        ClickApproval::from_setting(&l.click_approval)
    } else {
        ClickApproval::Agent
    };
    let lock = app.state::<crate::lock::Lock>();
    let epoch = lock.begin_unlocked()?;
    require_status(&c.status())?;
    guard::require_computer_guard()?;
    let res = c.call_with_approval(actor, action, approval, &Desktop { app: app.clone() }, &|| {
        let current = crate::layout::load(&app.state::<crate::App>().layout_path);
        current.computer_use
            && current.computer_ask == l.computer_ask
            && current.computer_pause == l.computer_pause
            && (!voice || current.click_approval == l.click_approval)
            && guard::require_computer_guard().is_ok()
            && lock.still_unlocked(epoch).is_ok()
            && alive()
    });
    if res.is_ok() {
        publish_undo(&app, &c.undo_list(None));
    }
    res
}

#[tauri::command]
pub fn computer_status(app: AppHandle) -> Status {
    let l = crate::layout::load(&app.state::<crate::App>().layout_path);
    with_guard_error(apply_options(&app, &l))
}
#[cfg_attr(not(target_os = "linux"), tauri::command)]
#[cfg_attr(target_os = "linux", tauri::command(async))]
pub fn computer_permissions() -> Permissions {
    native::permissions()
}
#[tauri::command]
pub fn computer_answer(
    app: AppHandle,
    webview: Webview,
    id: String,
    allow: bool,
    remember: bool,
    gesture: GestureKind,
) -> Result<(), String> {
    app.state::<crate::lock::Lock>().require_unlocked()?;
    require_enabled(&app)?;
    let c = app.state::<Controller>();
    require_local_gesture(&webview, &c, LocalIntent::Answer(id.clone()), gesture)?;
    c.answer(&id, allow, remember)
}
pub fn pause(app: &AppHandle) {
    guard::stop_live();
    // Pause holds agents on platforms with native local-gesture resume (macOS & Windows).
    if cfg!(any(target_os = "macos", target_os = "windows"))
        && let Some(c) = app.try_state::<Controller>()
    {
        c.pause();
        publish(app, c.status());
    }
    if let Some(w) = app.get_webview_window("computer-guide") {
        let _ = w.close();
    }
}
fn current_status(app: &AppHandle) -> Status {
    let l = crate::layout::load(&app.state::<crate::App>().layout_path);
    let c = app.state::<Controller>();
    c.configure(l.computer_use, l.computer_ask);
    c.status()
}
pub fn require_enabled(app: &AppHandle) -> Result<(), String> {
    require_status(&current_status(app))?;
    guard::require_computer_guard()
}
/// A Live session is the person's own work: they start it, watch it and answer
/// it. The master switch and every stop hold it too, but a stop ends with their
/// next task. Agents stay paused until the person resumes them in Desk.
/// `task`: the one that the action belongs to, from `guard::live_task`.
pub fn require_live(app: &AppHandle, task: u64) -> Result<(), String> {
    require_switched_on(&current_status(app))?;
    guard::require_live_guard(task)
}
/// The same session only looks where the pointer is and when the person last touched something, also while it is paused.
pub fn require_live_watch(app: &AppHandle) -> Result<(), String> {
    require_switched_on(&current_status(app))?;
    guard::require_live_watch()
}
/// Quick commands (`screen/quick`) have no agent that looks and thinks in
/// between, so a pause of the control holds them until the person resumes it.
pub fn require_not_paused(app: &AppHandle) -> Result<(), String> {
    require_status(&current_status(app))
}
pub(super) fn require_switched_on(s: &Status) -> Result<(), String> {
    if s.enabled {
        return Ok(());
    }
    Err("Włącz Sterowanie komputerem w Opcjach.".into())
}
pub fn require_status(s: &Status) -> Result<(), String> {
    require_switched_on(s)?;
    if s.paused {
        return Err("Sterowanie jest wstrzymane. Wznów je ręcznie w Desk.".into());
    }
    Ok(())
}
#[tauri::command]
pub fn computer_pause(app: AppHandle) {
    pause(&app);
    let _ = app.emit_to("main", "live://stop", ());
}
#[tauri::command]
pub fn computer_resume(
    app: AppHandle,
    webview: Webview,
    gesture: GestureKind,
) -> Result<(), String> {
    app.state::<crate::lock::Lock>().require_unlocked()?;
    let c = app.state::<Controller>();
    require_local_gesture(&webview, &c, LocalIntent::Resume, gesture)?;
    c.resume();
    publish(&app, c.status());
    Ok(())
}
#[tauri::command(async)]
pub fn computer_request(app: AppHandle, action: Action) -> Result<Value, String> {
    run(&app, "Rozmowa lub głos", action, true, &|| true)
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PermissionPane {
    Accessibility,
    ScreenRecording,
    InputMonitoring,
}
#[tauri::command]
pub fn computer_permission_settings(app: AppHandle, pane: PermissionPane) -> Result<(), String> {
    app.state::<crate::lock::Lock>().require_unlocked()?;
    #[cfg(target_os = "macos")]
    {
        let id = match pane {
            PermissionPane::Accessibility => "Privacy_Accessibility",
            PermissionPane::ScreenRecording => "Privacy_ScreenCapture",
            PermissionPane::InputMonitoring => "Privacy_ListenEvent",
        };
        let status = crate::background::command("/usr/bin/open")
            .arg(format!(
                "x-apple.systempreferences:com.apple.preference.security?{id}"
            ))
            .status()
            .map_err(|e| e.to_string())?;
        if status.success() {
            Ok(())
        } else {
            Err("Nie można otworzyć ustawień prywatności.".into())
        }
    }
    #[cfg(target_os = "linux")]
    {
        let _ = pane;
        Err(if crate::screen::linux::on_wayland() {
            crate::screen::linux_logic::wayland_read_only_reason()
        } else {
            tr!(
                "Otwórz ustawienia ułatwień dostępu (AT-SPI) w swoim środowisku graficznym.",
                "Open accessibility (AT-SPI) settings in your desktop environment."
            )
            .into()
        })
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = pane;
        Err("Te ustawienia są dostępne tylko na macOS.".into())
    }
}

fn publish_undo(app: &AppHandle, steps: &[undo::UndoStepView]) {
    let _ = app.emit_to("main", "computer://undo", steps);
}

#[tauri::command]
pub fn computer_undo_list(
    app: AppHandle,
    session_id: Option<String>,
) -> Vec<undo::UndoStepView> {
    app.state::<Controller>().undo_list(session_id.as_deref())
}

fn run_undo_from_ui(
    app: AppHandle,
    webview: Webview,
    session_id: Option<String>,
    target_step_id: Option<String>,
) -> Result<undo::UndoResult, String> {
    if webview.label() != "main" || webview.window().label() != "main" {
        return Err("Cofanie sterowania komputerem jest dostępne wyłącznie w głównym oknie Desk.".into());
    }
    let lock = app.state::<crate::lock::Lock>();
    let epoch = lock.begin_unlocked()?;
    let c = app.state::<Controller>();
    let l = crate::layout::load(&app.state::<crate::App>().layout_path);
    c.configure(l.computer_use, l.computer_ask);
    require_switched_on(&c.status())?;
    guard::require_computer_guard()?;
    let res = c.undo_steps(
        session_id.as_deref(),
        target_step_id.as_deref(),
        &Desktop { app: app.clone() },
        &|| {
            let current = crate::layout::load(&app.state::<crate::App>().layout_path);
            current.computer_use
                && guard::require_computer_guard().is_ok()
                && lock.still_unlocked(epoch).is_ok()
        },
    )?;
    publish_undo(&app, &res.steps);
    Ok(res)
}

#[tauri::command(async)]
pub fn computer_undo_step(
    app: AppHandle,
    webview: Webview,
    step_id: String,
    session_id: Option<String>,
) -> Result<undo::UndoResult, String> {
    run_undo_from_ui(app, webview, session_id, Some(step_id))
}

#[tauri::command(async)]
pub fn computer_undo_to(
    app: AppHandle,
    webview: Webview,
    step_id: String,
    session_id: Option<String>,
) -> Result<undo::UndoResult, String> {
    run_undo_from_ui(app, webview, session_id, Some(step_id))
}

#[tauri::command(async)]
pub fn computer_undo_all(
    app: AppHandle,
    webview: Webview,
    session_id: Option<String>,
) -> Result<undo::UndoResult, String> {
    run_undo_from_ui(app, webview, session_id, None)
}
