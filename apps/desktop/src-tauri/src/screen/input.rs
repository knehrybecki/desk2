use super::{
    Button,
    input_target::{WindowAtPoint, allowed_owner, pointer_owner},
    keys,
};
use core_foundation::{
    base::{CFType, TCFType},
    dictionary::CFDictionary,
    number::CFNumber,
    string::CFString,
};
use core_graphics::{
    display::CGDisplay,
    event::{
        CGEvent, CGEventFlags, CGEventTapLocation::HID, CGEventType as Kind, CGMouseButton,
        EventField,
    },
    event_source::{CGEventSource, CGEventSourceStateID},
    geometry::CGPoint,
    window::{
        copy_window_info, kCGNullWindowID, kCGWindowListExcludeDesktopElements,
        kCGWindowListOptionOnScreenOnly,
    },
};
use objc2::rc::autoreleasepool;
use objc2_app_kit::{NSRunningApplication, NSWorkspace};
use std::ffi::c_void;

#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXIsProcessTrusted() -> bool;
}

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGEventSourceSecondsSinceLastEventType(state: i32, event_type: u32) -> f64;
}

pub(super) fn require_access() -> Result<(), String> {
    // SAFETY: this preflight takes no arguments and does not prompt.
    unsafe { AXIsProcessTrusted() }
        .then_some(())
        .ok_or_else(|| {
            tr!(
                "Włącz Dostępność dla Desk w ustawieniach prywatności macOS.",
                "Enable Accessibility for Desk in macOS Privacy & Security."
            )
            .into()
        })
}

const EVENT_ERROR: &str = "Cannot create CoreGraphics event";
const WINDOW_ERROR: &str = "Nie można ustalić okna docelowego. Nic nie wykonano.";

fn tagged(event: &CGEvent) {
    event.set_integer_value_field(
        EventField::EVENT_SOURCE_USER_DATA,
        crate::computer::LIVE_EVENT_TAG,
    );
}

fn foreground_pid() -> Result<i32, String> {
    autoreleasepool(|_| {
        let front = NSWorkspace::sharedWorkspace()
            .frontmostApplication()
            .ok_or(WINDOW_ERROR)?;
        let bundle = front.bundleIdentifier().map(|value| value.to_string());
        allowed_owner(
            std::process::id() as i32,
            front.processIdentifier(),
            bundle.as_deref(),
        )
    })
}

fn pointer_pid(pos: CGPoint) -> Result<i32, String> {
    let list = copy_window_info(
        kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements,
        kCGNullWindowID,
    )
    .ok_or(WINDOW_ERROR)?;
    let mut windows = Vec::new();
    for raw in list.iter() {
        // SAFETY: the Quartz window array owns a CFDictionary per entry.
        let entry = unsafe { CFType::wrap_under_get_rule(*raw) };
        let dictionary = |item: &CFType| {
            (item.type_of() == CFDictionary::<*const c_void, *const c_void>::type_id()).then(
                || unsafe {
                    CFDictionary::<CFString, CFType>::wrap_under_get_rule(
                        item.as_CFTypeRef().cast(),
                    )
                },
            )
        };
        let info = dictionary(&entry).ok_or(WINDOW_ERROR)?;
        let pid = info
            .find(&CFString::new("kCGWindowOwnerPID"))
            .and_then(|v| v.downcast::<CFNumber>())
            .and_then(|v| v.to_i64())
            .and_then(|pid| i32::try_from(pid).ok())
            .ok_or(WINDOW_ERROR)?;
        let raw_bounds = info
            .find(&CFString::new("kCGWindowBounds"))
            .ok_or(WINDOW_ERROR)?;
        let bounds = dictionary(&raw_bounds).ok_or(WINDOW_ERROR)?;
        let get = |key| {
            bounds
                .find(&CFString::new(key))
                .and_then(|v| v.downcast::<CFNumber>())
                .and_then(|v| v.to_f64())
                .ok_or(WINDOW_ERROR)
        };
        windows.push(WindowAtPoint {
            pid,
            bounds: [get("X")?, get("Y")?, get("Width")?, get("Height")?],
        });
    }
    autoreleasepool(|_| {
        pointer_owner(pos.x, pos.y, windows, |pid| {
            let bundle = NSRunningApplication::runningApplicationWithProcessIdentifier(pid)
                .and_then(|app| app.bundleIdentifier())
                .map(|value| value.to_string());
            allowed_owner(std::process::id() as i32, pid, bundle.as_deref())
        })
    })
}

fn source() -> Result<CGEventSource, String> {
    CGEventSource::new(CGEventSourceStateID::CombinedSessionState).map_err(|_| EVENT_ERROR.into())
}

fn point(x: f64, y: f64) -> Result<CGPoint, String> {
    let bounds = CGDisplay::main().bounds();
    let (rx, ry) = super::point_in_bounds(
        x,
        y,
        bounds.origin.x,
        bounds.origin.y,
        bounds.size.width,
        bounds.size.height,
    )?;
    Ok(CGPoint::new(rx, ry))
}

fn move_cursor(pos: CGPoint) -> Result<(), String> {
    let event = CGEvent::new_mouse_event(source()?, Kind::MouseMoved, pos, CGMouseButton::Left)
        .map_err(|_| EVENT_ERROR)?;
    CGDisplay::warp_mouse_cursor_position(pos).map_err(|e| format!("Cannot move cursor: {e:?}"))?;
    tagged(&event);
    event.post(HID);
    Ok(())
}

pub(super) fn move_to(x: f64, y: f64) -> Result<(), String> {
    require_access()?;
    move_cursor(point(x, y)?)
}

pub(super) fn click(
    x: Option<f64>,
    y: Option<f64>,
    button: Button,
    double: bool,
) -> Result<(), String> {
    require_access()?;
    let pos = match (x, y) {
        (Some(x), Some(y)) => point(x, y)?,
        (None, None) => CGEvent::new(source()?).map_err(|_| EVENT_ERROR)?.location(),
        _ => return Err("Specify both x and y, or neither".into()),
    };
    let pid = pointer_pid(pos)?;
    let (down, up, button) = match button {
        Button::Left => (Kind::LeftMouseDown, Kind::LeftMouseUp, CGMouseButton::Left),
        Button::Right => (
            Kind::RightMouseDown,
            Kind::RightMouseUp,
            CGMouseButton::Right,
        ),
    };
    let src = source()?;
    for count in 1..=if double { 2 } else { 1 } {
        // Construct both events before posting either to avoid a stuck button.
        let make = |kind| {
            CGEvent::new_mouse_event(src.clone(), kind, pos, button).map_err(|_| EVENT_ERROR)
        };
        let events = [make(down)?, make(up)?];
        if pointer_pid(pos)? != pid {
            return Err(WINDOW_ERROR.into());
        }
        for event in events {
            event.set_integer_value_field(EventField::MOUSE_EVENT_CLICK_STATE, count);
            tagged(&event);
            // Never hand the event to whatever happens to be frontmost after
            // validation. In particular it cannot be routed to Desk.
            event.post_to_pid(pid);
        }
    }
    Ok(())
}

/// Returns true when Desk itself is the frontmost macOS application.
pub(super) fn desk_is_frontmost() -> bool {
    autoreleasepool(|_| {
        NSWorkspace::sharedWorkspace()
            .frontmostApplication()
            .is_some_and(|front| front.processIdentifier() == std::process::id() as i32)
    })
}

/// Longest text one action may type.
const MAX_TYPED: usize = 2000;

/// Types text as Unicode key events (layout independent), 16 UTF-16 units at a time.
pub(super) fn type_text(text: &str) -> Result<(), String> {
    require_access()?;
    if text.chars().count() > MAX_TYPED {
        return Err("Text is too long".into());
    }
    let pid = foreground_pid()?;
    let src = source()?;
    let units: Vec<u16> = text.encode_utf16().collect();
    let mut at = 0;
    while at < units.len() {
        // Never split a surrogate pair.
        let mut end = (at + 16).min(units.len());
        if end < units.len() && (0xDC00..0xE000).contains(&units[end]) {
            end -= 1;
        }
        let chunk = String::from_utf16(&units[at..end]).map_err(|e| e.to_string())?;
        let make =
            |down| CGEvent::new_keyboard_event(src.clone(), 0, down).map_err(|_| EVENT_ERROR);
        let (down, up) = (make(true)?, make(false)?);
        down.set_string(&chunk);
        up.set_string(&chunk);
        if foreground_pid()? != pid {
            return Err(WINDOW_ERROR.into());
        }
        for event in [down, up] {
            tagged(&event);
            event.post_to_pid(pid);
        }
        at = end;
    }
    Ok(())
}

/// Presses one key combination such as `return` or `cmd+t`.
pub(super) fn press_key(combo: &str) -> Result<(), String> {
    require_access()?;
    let (code, mods) = keys::parse_combo(combo)?;
    let pid = foreground_pid()?;
    let mut flags = CGEventFlags::empty();
    for (on, flag) in [
        (mods.cmd, CGEventFlags::CGEventFlagCommand),
        (mods.shift, CGEventFlags::CGEventFlagShift),
        (mods.alt, CGEventFlags::CGEventFlagAlternate),
        (mods.ctrl, CGEventFlags::CGEventFlagControl),
    ] {
        if on {
            flags |= flag;
        }
    }
    let src = source()?;
    let make = |down| CGEvent::new_keyboard_event(src.clone(), code, down).map_err(|_| EVENT_ERROR);
    let (down, up) = (make(true)?, make(false)?);
    down.set_flags(flags);
    up.set_flags(flags);
    if foreground_pid()? != pid {
        return Err(WINDOW_ERROR.into());
    }
    for event in [down, up] {
        tagged(&event);
        event.post_to_pid(pid);
    }
    Ok(())
}

/// Pointer position and seconds since the last key press, to notice the
/// person taking over. Reads only; needs no permission.
pub(super) fn activity() -> Result<super::Activity, String> {
    let pos = CGEvent::new(source()?).map_err(|_| EVENT_ERROR)?.location();
    // SAFETY: plain value arguments; 1 = HID system state, 10 = key down.
    let key_idle = unsafe { CGEventSourceSecondsSinceLastEventType(1, 10) };
    Ok(super::Activity {
        x: pos.x,
        y: pos.y,
        key_idle_secs: key_idle,
    })
}
