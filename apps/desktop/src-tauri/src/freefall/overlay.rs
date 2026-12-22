//! The window that Desk draws in over the other applications, on macOS: clear,
//! above them and below the bar. Every click goes through it, and it is never in
//! the agent's picture. All of it runs on the main thread.
use super::{MARKS, MARKS_CHANGED, board, marks::Marks, page, panel, shape::Frame};
use block2::RcBlock;
use objc2::{MainThreadMarker, MainThreadOnly, rc::Retained, runtime::AnyObject};
use objc2_app_kit::{
    NSApplicationDidChangeScreenParametersNotification, NSAutoresizingMaskOptions as Follows,
    NSBackingStoreType, NSEvent, NSEventMask, NSPanel, NSView, NSWindowStyleMask, NSWorkspace,
    NSWorkspaceActiveSpaceDidChangeNotification, NSWorkspaceDidActivateApplicationNotification,
};
use objc2_foundation::{NSNotification, NSNotificationCenter};
use std::{
    cell::{OnceCell, RefCell},
    ptr::NonNull,
    sync::atomic::{AtomicI64, Ordering},
    time::Duration,
};
use tauri::{AppHandle, Emitter};

/// The page fades out in 250 ms (styles/marks.css).
const FADED: Duration = Duration::from_millis(300);

thread_local! {
    // AppKit's objects, touched on its thread only.
    static PANEL: OnceCell<Retained<NSPanel>> = const { OnceCell::new() };
    static MOUSE: RefCell<Option<Retained<AnyObject>>> = const { RefCell::new(None) };
}
/// The number of the window; 0 before it is made.
static NUMBER: AtomicI64 = AtomicI64::new(0);

pub fn number() -> i64 {
    NUMBER.load(Ordering::SeqCst)
}

/// Desk hears from now on that what it has drawn may no longer be true.
pub fn setup(app: &AppHandle) {
    let workspace = NSWorkspace::sharedWorkspace().notificationCenter();
    let own = NSNotificationCenter::defaultCenter();
    // SAFETY: constants of AppKit.
    let (application, space, displays) = unsafe {
        (
            NSWorkspaceDidActivateApplicationNotification,
            NSWorkspaceActiveSpaceDidChangeNotification,
            NSApplicationDidChangeScreenParametersNotification,
        )
    };
    for (center, name, all) in
        [(&workspace, application, false), (&workspace, space, false), (&own, displays, true)]
    {
        let app = app.clone();
        let changed = RcBlock::new(move |_: NonNull<NSNotification>| outdated(&app, all));
        // SAFETY: AppKit posts these on the main thread; the block captures only the handle.
        let observer = unsafe {
            center.addObserverForName_object_queue_usingBlock(Some(name), None, None, &changed)
        };
        // For as long as Desk runs.
        std::mem::forget(observer);
    }
}

/// The person went on in another application, so labels no longer stand at their
/// places; a question waits where it is. Or `all` of it lost its place.
fn outdated(app: &AppHandle, all: bool) {
    let app = app.clone();
    // Not at once: this is called by what it is going to remove.
    tauri::async_runtime::spawn(async move {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(main) = MainThreadMarker::new()
                && (all || board().is_a_hint())
            {
                let _ = draw(&handle, None, main);
            }
        });
    });
}

/// Draws this instead of what was there.
pub fn draw(app: &AppHandle, marks: Option<Marks>, main: MainThreadMarker) -> Result<(), String> {
    if let Some(marks) = &marks {
        let height = panel::displays(main).first().map_or(0., |(display, _)| display.h);
        show(app, marks.window(height), main)?;
    }
    let turn = board().draw(marks);
    let _ = app.emit_to(MARKS, MARKS_CHANGED, ());
    let hint = board().is_a_hint();
    watch_the_mouse(app, hint);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(FADED).await;
        let _ = app.run_on_main_thread(move || {
            if board().empty_since(turn) {
                PANEL.with(|panel| {
                    if let Some(panel) = panel.get() {
                        panel.orderOut(None);
                    }
                });
            }
        });
    });
    Ok(())
}

fn show(app: &AppHandle, frame: Frame, main: MainThreadMarker) -> Result<(), String> {
    let panel = PANEL.with(|slot| slot.get_or_init(|| new_panel(frame, main)).clone());
    page::make(app, MARKS, "marks.html", (frame.w, frame.h), adopt)?;
    panel.setFrame_display(panel::rect(frame), false);
    panel.orderFrontRegardless();
    Ok(())
}

fn new_panel(frame: Frame, main: MainThreadMarker) -> Retained<NSPanel> {
    let panel = NSPanel::initWithContentRect_styleMask_backing_defer(
        NSPanel::alloc(main),
        panel::rect(frame),
        NSWindowStyleMask::Borderless | NSWindowStyleMask::NonactivatingPanel,
        NSBackingStoreType::Buffered,
        false,
    );
    panel::float(&panel, panel::LEVEL - 1);
    panel.setIgnoresMouseEvents(true);
    NUMBER.store(panel.windowNumber() as i64, Ordering::SeqCst);
    panel
}

/// The page is always as large as the window.
fn adopt(page: Retained<NSView>) {
    PANEL.with(|panel| {
        let Some(content) = panel.get().and_then(|panel| panel.contentView()) else { return };
        page.setFrame(content.bounds());
        page.setAutoresizingMask(Follows::ViewWidthSizable | Follows::ViewHeightSizable);
        content.addSubview(&page);
    });
}

/// Clicks and scrolling in other applications, only while there are labels to
/// take away. macOS asks for no permission to hear about the mouse.
fn watch_the_mouse(app: &AppHandle, on: bool) {
    MOUSE.with_borrow_mut(|watch| {
        if on && watch.is_none() {
            let app = app.clone();
            let used = RcBlock::new(move |_: NonNull<NSEvent>| outdated(&app, false));
            *watch = NSEvent::addGlobalMonitorForEventsMatchingMask_handler(
                NSEventMask::LeftMouseDown | NSEventMask::RightMouseDown | NSEventMask::ScrollWheel,
                &used,
            );
        } else if !on && let Some(old) = watch.take() {
            // SAFETY: AppKit's own handle, removed once.
            unsafe { NSEvent::removeMonitor(&old) };
        }
    });
}
