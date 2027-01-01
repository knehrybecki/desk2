//! Cross-platform floating bar and marks overlay for Windows and Linux,
//! backed by borderless, transparent, always-on-top Tauri webview windows.
use super::{
    LABEL, MARKS, MARKS_CHANGED, board,
    marks::Marks,
    shape::{self, Frame, Size},
};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

const FIRST: Size = (540., 100.);
const FALLBACK_DISPLAY: Frame = Frame { x: 0., y: 0., w: 1920., h: 1080. };

#[derive(Default)]
struct State {
    open: bool,
    display: Frame,
}

static STATE: Mutex<State> = Mutex::new(State { open: false, display: FALLBACK_DISPLAY });

pub fn state() -> (bool, Option<Size>) {
    let st = STATE.lock().unwrap_or_else(|e| e.into_inner());
    (st.open, None)
}

pub fn is_open() -> bool {
    STATE.lock().unwrap_or_else(|e| e.into_inner()).open
}

fn active_display(app: &AppHandle) -> Frame {
    let monitor = crate::main_window(app)
        .and_then(|w| w.current_monitor().ok().flatten().or_else(|| w.primary_monitor().ok().flatten()))
        .or_else(|| app.primary_monitor().ok().flatten());
    let Some(m) = monitor else {
        return FALLBACK_DISPLAY;
    };
    let scale = m.scale_factor().max(0.5);
    let pos = m.position();
    let size = m.size();
    Frame {
        x: pos.x as f64 / scale,
        y: pos.y as f64 / scale,
        w: size.width as f64 / scale,
        h: size.height as f64 / scale,
    }
}

fn ensure_bar_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(window) = app.get_webview_window(LABEL) {
        return Ok(window);
    }
    WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("bar.html".into()))
        .title("Desk")
        .inner_size(FIRST.0, FIRST.1)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .visible(false)
        .focused(false)
        .build()
        .map_err(|e| e.to_string())
}

fn ensure_marks_window(app: &AppHandle, frame: Frame) -> Result<WebviewWindow, String> {
    if let Some(window) = app.get_webview_window(MARKS) {
        return Ok(window);
    }
    let window = WebviewWindowBuilder::new(app, MARKS, WebviewUrl::App("marks.html".into()))
        .title("Desk")
        // Windows leaves it out of every picture of the screen, so the agent never sees its own drawing.
        .content_protected(true)
        .inner_size(frame.w.max(1.), frame.h.max(1.))
        .position(frame.x, frame.y)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .visible(false)
        .focused(false)
        .build()
        .map_err(|e| e.to_string())?;
    let _ = window.set_ignore_cursor_events(true);
    let _ = window.set_focusable(false);
    Ok(window)
}

fn place(window: &WebviewWindow, frame: Frame) {
    let _ = window.set_size(LogicalSize::new(frame.w, frame.h));
    let _ = window.set_position(LogicalPosition::new(frame.x, frame.y));
}

pub fn open(app: &AppHandle, keyboard: bool) -> Result<(), String> {
    let window = ensure_bar_window(app)?;
    let display = active_display(app);
    let first_open = {
        let mut st = STATE.lock().unwrap_or_else(|e| e.into_inner());
        st.display = display;
        let was_open = st.open;
        st.open = true;
        !was_open
    };
    if first_open {
        place(&window, shape::hanging_top_down(display, FIRST));
    }
    let _ = window.set_always_on_top(true);
    let _ = window.set_focusable(keyboard);
    let _ = window.show();
    if keyboard {
        let _ = window.set_focus();
    }
    Ok(())
}

pub fn fit(app: &AppHandle, width: f64, height: f64, keyboard: bool) {
    let (open, display) = {
        let st = STATE.lock().unwrap_or_else(|e| e.into_inner());
        (st.open, st.display)
    };
    if !open {
        return;
    }
    if let Some(window) = app.get_webview_window(LABEL) {
        place(&window, shape::hanging_top_down(display, (width, height)));
        let _ = window.set_focusable(keyboard);
    }
}

pub fn close(app: &AppHandle) {
    STATE.lock().unwrap_or_else(|e| e.into_inner()).open = false;
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.hide();
    }
    if let Some(window) = app.get_webview_window(MARKS) {
        let _ = window.hide();
    }
    board().draw(None);
    let _ = app.emit_to(MARKS, MARKS_CHANGED, ());
}

pub fn forget() {
    STATE.lock().unwrap_or_else(|e| e.into_inner()).open = false;
}

pub fn draw(app: &AppHandle, marks: Option<Marks>) -> Result<(), String> {
    let Some(marks) = marks else {
        board().draw(None);
        let _ = app.emit_to(MARKS, MARKS_CHANGED, ());
        if let Some(window) = app.get_webview_window(MARKS) {
            let _ = window.hide();
        }
        return Ok(());
    };
    if !is_open() {
        return Ok(());
    }
    let mut marks = marks;
    marks.ringed();
    // The drawing counts in pixels of the desktop from the corner of its area, and the page in its own.
    let (x, y, width, height) = marks.place_on_desktop();
    let middle = marks.middle();
    let scale = app
        .monitor_from_point(middle.0, middle.1)
        .ok()
        .flatten()
        .map_or(1., |monitor| monitor.scale_factor().max(0.5));
    let marks = marks.scaled(scale);
    let window = ensure_marks_window(app, Frame { x: x / scale, y: y / scale, w: width / scale, h: height / scale })?;
    let _ = window.set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32));
    let _ = window.set_size(PhysicalSize::new(width.round() as u32, height.round() as u32));
    let _ = window.set_ignore_cursor_events(true);
    let _ = window.set_always_on_top(true);
    board().draw(Some(marks));
    let _ = app.emit_to(MARKS, MARKS_CHANGED, ());
    let _ = window.show();
    Ok(())
}
