//! Desk's bar over the system. On macOS it grows out of the notch (or hangs
//! from the top edge of a display without one) inside an `NSPanel`. On Windows
//! and Linux it runs as a borderless, transparent, always-on-top Tauri window
//! hanging from the top edge of the active display.
//!
//! The bar's page only shows things and passes on what the person did, through
//! the mailbox. The work is a Live session in Desk's own window (state/bar.tsx),
//! which also asks, stops and keeps the history. So the page needs no command
//! but its own three, and none of them reaches the screen, a model or a file.

#[cfg(target_os = "macos")]
mod bar;
#[cfg(any(target_os = "macos", test))]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod keys;
mod mailbox;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod marks;
#[cfg(target_os = "macos")]
mod overlay;
#[cfg(target_os = "macos")]
mod page;
#[cfg(target_os = "macos")]
mod panel;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod shape;
mod shortcut;
#[cfg(not(target_os = "macos"))]
mod window;

use mailbox::Mailbox;
use marks::{Board, Marks};
use serde::Serialize;
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};
use tauri::{
    AppHandle, Emitter, Manager, Runtime,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

/// The webview with the bar's page.
const LABEL: &str = "freefall";
/// The webview with what Desk draws over the other applications.
const MARKS: &str = "freefall-marks";
/// "Look into the mailbox": to Desk's window and to the bar.
const ORDERS: &str = "freefall://orders";
/// How loud the person is, for the wave in the bar.
const LEVEL: &str = "voice://level";
const VIEW: &str = "freefall://view";
/// "Look at the board": to the drawing.
const MARKS_CHANGED: &str = "freefall://marks";

static MAIL: Mutex<Mailbox> = Mutex::new(Mailbox::new());
static BOARD: Mutex<Board> = Mutex::new(Board::new());
/// Goes up when the bar is put away or Desk's page starts: a drawing asked for
/// before that is for nobody.
static ROUND: AtomicU64 = AtomicU64::new(0);

fn mail() -> MutexGuard<'static, Mailbox> {
    MAIL.lock().unwrap_or_else(|e| e.into_inner())
}

fn board() -> MutexGuard<'static, Board> {
    BOARD.lock().unwrap_or_else(|e| e.into_inner())
}

/// Tells Desk's window something. The bar only gets what the window shows in it, and how loud the person is: that
/// comes fifteen times a second, too often for a whole new view.
pub fn emit_ui<R: Runtime, S: Serialize + Clone>(app: &AppHandle<R>, event: &str, payload: S) {
    if event == LEVEL {
        let _ = app.emit_to(LABEL, LEVEL, payload.clone());
    }
    let _ = app.emit_to("main", event, payload);
}

/// The menu bar icon and the shortcuts that call the bar.
pub fn setup(app: &AppHandle) {
    setup_tray(app);
    #[cfg(target_os = "macos")]
    {
        if let Some(main) = objc2::MainThreadMarker::new() {
            bar::setup(app, main);
            overlay::setup(app);
        }
        page::keep_time(app);
    }
    if !crate::dropdown::is_wayland() {
        let layout = crate::layout::load(&app.state::<crate::App>().layout_path);
        if let Err(e) = apply_shortcuts(app, &layout.keys) {
            eprintln!("bar: {e}");
        }
    }
}

fn setup_tray(app: &AppHandle) {
    let item = |id: &str, text: &str| MenuItem::with_id(app, id, text, true, None::<&str>);
    let menu = || -> tauri::Result<Menu<_>> {
        let menu = Menu::new(app)?;
        menu.append(&item("tray-bar", tr!("Otwórz pasek Desk", "Open the Desk bar"))?)?;
        menu.append(&item("tray-window", tr!("Otwórz okno Desk", "Open the Desk window"))?)?;
        menu.append(&PredefinedMenuItem::separator(app)?)?;
        menu.append(&item("tray-quit", tr!("Zakończ Desk", "Quit Desk"))?)?;
        Ok(menu)
    };
    let Ok(menu) = menu() else { return };
    let mut tray = TrayIconBuilder::with_id("desk-tray")
        .menu(&menu)
        .tooltip("Desk")
        .show_menu_on_left_click(false)
        .icon_as_template(cfg!(target_os = "macos"))
        // It hears about the items of every menu of Desk.
        .on_menu_event(|app, event| match event.id().as_ref() {
            "tray-bar" => {
                let _ = open(app, false);
            }
            "tray-window" => show_desk(app.clone()),
            "tray-quit" => crate::artifacts::host::quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let _ = toggle(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon().cloned() {
        tray = tray.icon(icon);
    }
    let _ = tray.build(app);
}

/// The keys registered now.
static SHORTCUTS: Mutex<Vec<Shortcut>> = Mutex::new(Vec::new());

fn apply_shortcuts(app: &AppHandle, keys: &BTreeMap<String, String>) -> Result<(), String> {
    if crate::dropdown::is_wayland() {
        return Ok(());
    }
    let wanted = shortcut::wanted(keys)?;
    let shortcuts = app.global_shortcut();
    shortcut::swap(
        &mut SHORTCUTS.lock().unwrap_or_else(|e| e.into_inner()),
        &wanted,
        |new| {
            if shortcuts.is_registered(new) {
                return Err(tr!("Skrót jest już używany w Desk", "Shortcut already in use in Desk").into());
            }
            shortcuts
                .on_shortcut(new, |app, _, event| {
                    if event.state == ShortcutState::Pressed {
                        let _ = toggle(app);
                    }
                })
                .map_err(|e| tr!(format!("skrót {new}: {e}"), format!("shortcut {new}: {e}")))
        },
        |old| {
            let _ = shortcuts.unregister(old);
        },
    )
}

/// Brings Desk's window in front of the other applications.
#[tauri::command]
pub(crate) fn show_desk(app: AppHandle) {
    if let Some(window) = crate::main_window(&app) {
        let _ = window.show();
        let _ = window.unminimize();
        #[cfg(target_os = "windows")]
        crate::screen::may_take_front();
        let _ = window.set_focus();
    }
}

fn locked(app: &AppHandle) -> bool {
    app.state::<crate::lock::Lock>().is_locked()
}

/// An order for Desk's window.
fn give(app: &AppHandle, order: String) -> Result<(), String> {
    if !mail().give(order) {
        return Err(tr!("Okno Desk nie odpowiada paskowi.", "The Desk window does not answer the bar.").into());
    }
    let _ = app.emit_to("main", ORDERS, ());
    Ok(())
}

/// Opens the bar with the keyboard in it. `voice`: the person called it out loud,
/// so it has to listen; otherwise that is as they have chosen.
pub fn open(app: &AppHandle, voice: bool) -> Result<(), String> {
    if locked(app) {
        // Whoever presses something should see why the bar does not come. A voice
        // may be anybody's.
        if !voice {
            show_desk(app.clone());
        }
        return Ok(());
    }
    if crate::main_window(app).is_none() {
        return Err(tr!("Okno Desk jest zamknięte.", "The Desk window is closed.").into());
    }
    #[cfg(target_os = "macos")]
    {
        let handle = app.clone();
        crate::screen::on_main(app, move |main| bar::open(&handle, main, true))??;
    }
    #[cfg(not(target_os = "macos"))]
    {
        window::open(app, true)?;
    }
    let _ = app.emit_to(LABEL, VIEW, ());
    give(app, serde_json::json!({ "type": "opened", "voice": voice }).to_string())
}

/// Shows the bar while the person works elsewhere: the keyboard stays where it
/// is, and Desk's window, which asked for this, gets no order back.
fn appear(app: &AppHandle) -> Result<(), String> {
    if locked(app) {
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        let handle = app.clone();
        crate::screen::on_main(app, move |main| bar::open(&handle, main, false))??;
    }
    #[cfg(not(target_os = "macos"))]
    {
        window::open(app, false)?;
    }
    let _ = app.emit_to(LABEL, VIEW, ());
    Ok(())
}

/// Puts the bar away, and everything that Desk has drawn over the other
/// applications. What runs in it is stopped by Desk's window.
pub fn close(app: &AppHandle) -> Result<(), String> {
    ROUND.fetch_add(1, Ordering::SeqCst);
    #[cfg(target_os = "macos")]
    {
        let handle = app.clone();
        crate::screen::on_main(app, move |main| {
            bar::close(&handle);
            overlay::draw(&handle, None, main)
        })??;
    }
    #[cfg(not(target_os = "macos"))]
    {
        window::close(app);
    }
    let _ = app.emit_to(LABEL, VIEW, ());
    Ok(())
}

/// The same keys call the bar and, pressed in it, put it away. Desk's window
/// decides about the second: a task that runs keeps the bar on the screen.
pub fn toggle(app: &AppHandle) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    if crate::screen::on_main(app, |_| bar::state().0 && panel::release_keyboard())? {
        return give(app, r#"{"type":"leave"}"#.into());
    }
    #[cfg(not(target_os = "macos"))]
    if window::is_open() {
        return give(app, r#"{"type":"leave"}"#.into());
    }
    open(app, false)
}

/// Desk's page starts, so what the bar shows is no longer true. It stays open
/// only when an order waits for this page: the person has just called it.
pub fn page_started(app: &AppHandle) {
    ROUND.fetch_add(1, Ordering::SeqCst);
    if !mail().has_orders() {
        mail().show(String::new());
        let _ = close(app);
    }
}

/// Desk's window is gone, and nobody answers the bar any more. The hidden
/// windows of its pages would keep Desk running.
pub fn forget(app: &AppHandle) {
    let _ = close(app);
    #[cfg(target_os = "macos")]
    let _ = crate::screen::on_main(app, bar::forget);
    #[cfg(not(target_os = "macos"))]
    window::forget();
    for label in [LABEL, MARKS] {
        if let Some(window) = app.get_webview_window(label) {
            let _ = window.destroy();
        }
    }
}

#[cfg(target_os = "macos")]
pub(crate) use bar::{release_keyboard, step_aside, step_aside_for};

/// Desk's bar and what it draws: they are never in a picture of the screen.
#[cfg(target_os = "macos")]
pub(crate) fn own_windows() -> Vec<u32> {
    [panel::number(), overlay::number()]
        .into_iter()
        .filter_map(|number| u32::try_from(number).ok().filter(|number| *number > 0))
        .collect()
}

#[cfg(target_os = "macos")]
pub(crate) fn is_bar(window: i64) -> bool {
    window > 0 && window == panel::number()
}

/// For the bar: what the person did in it.
#[tauri::command]
pub(crate) fn freefall_order(app: AppHandle, order: String) -> Result<(), String> {
    app.state::<crate::lock::Lock>().require_unlocked()?;
    give(&app, order)
}

#[derive(Serialize, Default)]
pub(crate) struct Page {
    open: bool,
    /// Width and height of the notch the bar grows out of.
    notch: Option<(f64, f64)>,
    view: String,
}

/// For the bar: what to show.
#[tauri::command]
pub(crate) fn freefall_view() -> Page {
    let view = mail().view().to_string();
    #[cfg(target_os = "macos")]
    let (open, notch) = bar::state();
    #[cfg(not(target_os = "macos"))]
    let (open, notch) = window::state();
    Page { open, notch, view }
}

/// For the bar: its size from now on. The keyboard comes with the person, who
/// opens or clicks the bar; here it can only go back.
#[tauri::command]
pub(crate) fn freefall_fit(app: AppHandle, width: f64, height: f64, keyboard: bool) {
    #[cfg(target_os = "macos")]
    {
        bar::fit(&app, (width, height));
        if !keyboard {
            panel::release_keyboard();
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        window::fit(&app, width, height, keyboard);
    }
}

/// For Desk's window: what the person did in the bar since the last time.
#[tauri::command]
pub(crate) fn freefall_orders() -> Vec<String> {
    mail().take()
}

/// For Desk's window: what the bar should show.
#[tauri::command]
pub(crate) fn freefall_show(app: AppHandle, view: String) {
    if mail().show(view) {
        let _ = app.emit_to(LABEL, VIEW, ());
    }
}

/// For Desk's window: what to draw over the other applications, instead of what
/// was there. Only while the bar is open.
#[tauri::command]
pub(crate) async fn freefall_draw(app: AppHandle, marks: Option<Marks>) -> Result<(), String> {
    if marks.is_some() {
        app.state::<crate::lock::Lock>().require_unlocked()?;
    }
    let round = ROUND.load(Ordering::SeqCst);
    #[cfg(target_os = "macos")]
    {
        tauri::async_runtime::spawn_blocking(move || {
            let handle = app.clone();
            let Some(mut marks) = marks else {
                // However late the main thread comes to it: an old drawing must not stay.
                return app
                    .run_on_main_thread(move || {
                        if let Some(main) = objc2::MainThreadMarker::new() {
                            let _ = overlay::draw(&handle, None, main);
                        }
                    })
                    .map_err(|e| e.to_string());
            };
            if !marks.ringed()
                && let Some(button) = marks.place().and_then(|place| crate::screen::control_at(&app, place))
            {
                marks.surround(button);
            }
            crate::screen::on_main(&app, move |main| {
                // The bar may have been put away in the meantime, also by the
                // lock, and even opened anew.
                let still = bar::state().0 && ROUND.load(Ordering::SeqCst) == round;
                overlay::draw(&handle, Some(marks).filter(|_| still), main)
            })?
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    {
        let still = marks.is_some() && window::is_open() && ROUND.load(Ordering::SeqCst) == round;
        window::draw(&app, marks.filter(|_| still))
    }
}

/// For the page over the other applications: what to draw.
#[tauri::command]
pub(crate) fn freefall_marks() -> Option<Marks> {
    board().marks().cloned()
}

#[tauri::command]
pub(crate) fn freefall_open(app: AppHandle, voice: bool, quiet: Option<bool>) -> Result<(), String> {
    if quiet == Some(true) { appear(&app) } else { open(&app, voice) }
}

#[tauri::command]
pub(crate) fn freefall_close(app: AppHandle) -> Result<(), String> {
    close(&app)
}

/// Options changed the keys: they call the bar from now on, or the old ones
/// still do and Options tell why.
#[tauri::command]
pub(crate) fn freefall_shortcut(app: AppHandle, keys: BTreeMap<String, String>) -> Result<(), String> {
    apply_shortcuts(&app, &keys)
}
