//! What is on the desktop at this moment: displays, windows and the
//! application in front. Reads only.
use super::{
    frame::Rect,
    windows::{ScreenWindow, working_window},
};
use core_foundation::{
    base::{CFType, TCFType},
    dictionary::CFDictionary,
    number::CFNumber,
    string::CFString,
};
use core_graphics::{
    display::CGDisplay,
    geometry::CGRect,
    window::{copy_window_info, kCGNullWindowID, kCGWindowListOptionOnScreenOnly},
};
use objc2::{MainThreadMarker, rc::autoreleasepool};
use objc2_app_kit::{NSRunningApplication, NSWindow, NSWorkspace};
use objc2_foundation::NSPoint;
use std::ffi::c_void;

fn list_error() -> &'static str {
    tr!(
        "Nie można odczytać okien na ekranie. Nic nie wykonano.",
        "The windows on the screen cannot be read. Nothing was done."
    )
}

pub(super) struct Display {
    pub id: u32,
    pub bounds: Rect,
    pub pixels_per_point: f64,
}

fn rect(from: CGRect) -> Rect {
    Rect { x: from.origin.x, y: from.origin.y, w: from.size.width, h: from.size.height }
}

/// The active displays; the main one is first.
pub(super) fn displays() -> Vec<Display> {
    CGDisplay::active_displays()
        .unwrap_or_else(|_| vec![CGDisplay::main().id])
        .into_iter()
        .map(|id| {
            let display = CGDisplay::new(id);
            let pixels_per_point = display
                .display_mode()
                .filter(|mode| mode.width() > 0)
                .map_or(1., |mode| mode.pixel_width() as f64 / mode.width() as f64);
            Display { id, bounds: rect(display.bounds()), pixels_per_point }
        })
        .collect()
}

/// All windows on the screen, front to back.
pub(super) fn windows() -> Result<Vec<ScreenWindow>, String> {
    let list = copy_window_info(kCGWindowListOptionOnScreenOnly, kCGNullWindowID).ok_or_else(list_error)?;
    let dictionary = |item: &CFType| {
        (item.type_of() == CFDictionary::<*const c_void, *const c_void>::type_id()).then(|| {
            // SAFETY: the type was checked; the wrapper takes its own reference.
            unsafe { CFDictionary::<CFString, CFType>::wrap_under_get_rule(item.as_CFTypeRef().cast()) }
        })
    };
    let mut windows = Vec::new();
    for raw in list.iter() {
        // SAFETY: the Quartz window array owns a CFDictionary per entry.
        let entry = unsafe { CFType::wrap_under_get_rule(*raw) };
        let info = dictionary(&entry).ok_or_else(list_error)?;
        let value = |key: &str| info.find(CFString::new(key)).map(|v| v.clone());
        let number = |key: &str| {
            value(key)
                .and_then(|v| v.downcast::<CFNumber>())
                .and_then(|v| v.to_i64())
                .ok_or_else(list_error)
        };
        let bounds = value("kCGWindowBounds")
            .as_ref()
            .and_then(dictionary)
            .and_then(|d| CGRect::from_dict_representation(&d.to_untyped()))
            .ok_or_else(list_error)?;
        windows.push(ScreenWindow {
            number: number("kCGWindowNumber")?,
            pid: i32::try_from(number("kCGWindowOwnerPID")?).map_err(|_| list_error())?,
            layer: number("kCGWindowLayer")?,
            bounds: rect(bounds),
            title: value("kCGWindowName")
                .and_then(|v| v.downcast::<CFString>())
                .map(|v| v.to_string())
                .unwrap_or_default(),
        });
    }
    Ok(windows)
}

/// The windows of password managers and of the keychain.
pub(super) fn secret_windows() -> Result<Vec<u32>, String> {
    let mut known = std::collections::HashMap::new();
    Ok(windows()?
        .iter()
        .filter(|window| {
            *known.entry(window.pid).or_insert_with(|| {
                autoreleasepool(|_| {
                    let app = NSRunningApplication::runningApplicationWithProcessIdentifier(window.pid)?;
                    // A program without an identifier still has a name.
                    let id = app.bundleIdentifier().or_else(|| app.localizedName())?;
                    Some(crate::computer::native::keeps_secrets(&id.to_string()))
                })
                .unwrap_or(false)
            })
        })
        .filter_map(|window| u32::try_from(window.number).ok())
        .collect())
}

/// The application in front and the window the person works in. The floating
/// bar never counts: it takes the keyboard without coming to the front.
pub(super) struct Front {
    pub app: String,
    pub window: Option<ScreenWindow>,
}

pub(super) fn front() -> Option<Front> {
    let (app, pid) = autoreleasepool(|_| {
        let front = NSWorkspace::sharedWorkspace().frontmostApplication()?;
        let name = front.localizedName().map(|name| name.to_string());
        Some((name.unwrap_or_default(), front.processIdentifier()))
    })?;
    let windows = windows().unwrap_or_default();
    Some(Front { app, window: working_window(&windows, pid).cloned() })
}

/// Number of the window macOS would give a click at this point; 0 for none.
/// `below`: only among the windows behind this one, 0 for all.
pub(super) fn window_at(x: f64, y: f64, below: i64, main: MainThreadMarker) -> i64 {
    // AppKit counts from the bottom of the main display. The middle of the
    // point keeps its lowest row inside the window.
    let height = CGDisplay::main().bounds().size.height;
    let point = NSPoint::new(x + 0.5, height - (y + 0.5));
    NSWindow::windowNumberAtPoint_belowWindowWithWindowNumber(point, below as isize, main) as i64
}
