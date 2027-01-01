//! Opens, sizes and closes the bar on macOS. All of it runs on the main thread.
use super::{
    LABEL, page, panel,
    shape::{self, Frame, PAGE, Room, Size},
};
use crate::screen::{hit, on_main};
use block2::RcBlock;
use objc2::MainThreadMarker;
use objc2_app_kit::NSApplicationDidChangeScreenParametersNotification;
use objc2_foundation::{NSNotification, NSNotificationCenter};
use std::{
    cell::RefCell,
    ptr::NonNull,
    time::{Duration, Instant},
};
use tauri::AppHandle;

/// The page moves the bar to a new size in 460 ms (styles/bar.css).
const MOVE: Duration = Duration::from_millis(520);
/// The size it opens with. The page asks for its own one right after.
const FIRST: Size = (540., 100.);
/// Time for the application in front to take the keyboard back.
const HANDED_BACK: Duration = Duration::from_millis(60);
/// The longest wait for macOS to let clicks through the bar.
const STEPPED_ASIDE: Duration = Duration::from_millis(250);
const LOOK_AGAIN: Duration = Duration::from_millis(4);

#[derive(Default)]
struct Bar {
    /// Nobody is there to answer it any more.
    gone: bool,
    open: bool,
    display: Frame,
    notch: Option<Size>,
    room: Room,
}

thread_local! {
    static BAR: RefCell<Bar> = RefCell::default();
}

/// Makes the panel, which waits over the notch from now on.
pub fn setup(app: &AppHandle, main: MainThreadMarker) {
    let handle = app.clone();
    panel::create(main, move || {
        let _ = super::open(&handle, false);
    });
    rest(main);
    let changed = RcBlock::new(move |_: NonNull<NSNotification>| displays_changed(main));
    // SAFETY: AppKit posts this one on the main thread, where the block belongs.
    let observer = unsafe {
        NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
            Some(NSApplicationDidChangeScreenParametersNotification),
            None,
            None,
            &changed,
        )
    };
    // For as long as Desk runs.
    std::mem::forget(observer);
}

/// Is the bar open, and how big is the notch it grows out of?
pub fn state() -> (bool, Option<Size>) {
    BAR.with_borrow(|bar| (bar.open, bar.notch))
}

/// Opens the bar on the display with the pointer. `keyboard`: it takes the
/// keyboard, also an open one; otherwise that stays where the person works.
pub fn open(app: &AppHandle, main: MainThreadMarker, keyboard: bool) -> Result<(), String> {
    page::make(app, LABEL, "bar.html", PAGE, panel::adopt)?;
    if !BAR.with_borrow(|bar| bar.open) {
        stand_with_the_pointer(main)?;
        BAR.with_borrow_mut(|bar| bar.open = true);
        resize(app, FIRST);
    }
    panel::show(keyboard);
    Ok(())
}

/// Gives the keyboard back at once and goes away when the page has moved it.
pub fn close(app: &AppHandle) {
    if BAR.with_borrow_mut(|bar| std::mem::take(&mut bar.open)) {
        panel::release_keyboard();
        resize(app, (0., 0.));
    }
}

/// Desk's window is gone for good: at once, and it does not wait over the notch.
pub fn forget(main: MainThreadMarker) {
    BAR.set(Bar { gone: true, ..Bar::default() });
    rest(main);
}

/// The page draws the bar in this size from now on.
pub fn fit(app: &AppHandle, size: Size) {
    if BAR.with_borrow(|bar| bar.open) {
        resize(app, size);
    }
}

fn resize(app: &AppHandle, size: Size) {
    let (frame, change) = BAR.with_borrow_mut(|bar| {
        let (taken, change) = bar.room.change(size);
        (shape::hanging(bar.display, taken), change)
    });
    panel::place(frame);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(MOVE).await;
        let _ = app.run_on_main_thread(move || {
            if let Some(main) = MainThreadMarker::new() {
                settle(change, main);
            }
        });
    });
}

fn settle(change: u64, main: MainThreadMarker) {
    let now = BAR.with_borrow_mut(|bar| {
        let size = bar.room.settled(change)?;
        Some((bar.open, shape::hanging(bar.display, size)))
    });
    match now {
        Some((true, frame)) => panel::place(frame),
        Some((false, _)) => rest(main),
        None => {}
    }
}

/// Closed, the bar waits for a click over the notch, if a display has one.
fn rest(main: MainThreadMarker) {
    let mut displays = panel::displays(main);
    if BAR.with_borrow(|bar| bar.gone) {
        displays.clear();
    }
    let notch = displays
        .into_iter()
        .find_map(|(display, notch)| Some(shape::notch(display, notch?)));
    panel::rest(notch);
}

fn stand_with_the_pointer(main: MainThreadMarker) -> Result<(), String> {
    let displays = panel::displays(main);
    let frames: Vec<Frame> = displays.iter().map(|(frame, _)| *frame).collect();
    let at = shape::with_pointer(&frames, panel::pointer())
        .ok_or_else(|| tr!("Nie widać żadnego ekranu.", "No display found."))?;
    BAR.with_borrow_mut(|bar| (bar.display, bar.notch) = displays[at]);
    Ok(())
}

fn displays_changed(main: MainThreadMarker) {
    if !BAR.with_borrow(|bar| bar.open) {
        rest(main);
    } else if stand_with_the_pointer(main).is_ok() {
        panel::place(BAR.with_borrow(|bar| shape::hanging(bar.display, bar.room.taken())));
    }
}

/// Gives the keyboard back to the application in front, before Desk types.
pub fn release_keyboard(app: &AppHandle) -> Result<(), String> {
    if on_main(app, |_| panel::release_keyboard())? {
        std::thread::sleep(HANDED_BACK);
    }
    Ok(())
}

/// While it lives, clicks go through the bar to what is below it.
pub struct OutOfTheWay(AppHandle);

impl Drop for OutOfTheWay {
    fn drop(&mut self) {
        // However late the main thread comes to it: a bar that nobody can click is of no use.
        let _ = self.0.run_on_main_thread(|| panel::let_clicks_through(false));
    }
}

/// Desk is about to click at this point of the desktop, in Quartz points: they
/// start at the top left corner of the main display and y grows downwards.
pub fn step_aside(app: &AppHandle, x: f64, y: f64) -> Result<Option<OutOfTheWay>, String> {
    step_aside_for(app, vec![(x, y)])
}

/// The same for a stroke through all these points.
pub fn step_aside_for(app: &AppHandle, points: Vec<(f64, f64)>) -> Result<Option<OutOfTheWay>, String> {
    let below = on_main(app, move |main| {
        let height = panel::displays(main).first().map_or(0., |(frame, _)| frame.h);
        let below = points.into_iter().find(|&(x, y)| panel::covers(x, height - y));
        if below.is_some() {
            panel::let_clicks_through(true);
        }
        below
    })?;
    let Some((x, y)) = below else { return Ok(None) };
    let aside = OutOfTheWay(app.clone());
    // macOS hears of it only some 10 ms later. Until then the bar would get the click.
    let since = Instant::now();
    while super::is_bar(hit(app, (x, y))?) && since.elapsed() < STEPPED_ASIDE {
        std::thread::sleep(LOOK_AGAIN);
    }
    Ok(Some(aside))
}
