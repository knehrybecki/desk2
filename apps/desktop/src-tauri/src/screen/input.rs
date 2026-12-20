use super::{Button, keys};
use core_graphics::{
    display::CGDisplay,
    event::{
        CGEvent, CGEventFlags, CGEventTapLocation::HID, CGEventType as Kind, CGMouseButton,
        EventField,
    },
    event_source::{CGEventSource, CGEventSourceStateID},
    geometry::CGPoint,
};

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
        (Some(x), Some(y)) => {
            let pos = point(x, y)?;
            move_cursor(pos)?;
            pos
        }
        (None, None) => CGEvent::new(source()?).map_err(|_| EVENT_ERROR)?.location(),
        _ => return Err("Specify both x and y, or neither".into()),
    };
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
        for event in [make(down)?, make(up)?] {
            event.set_integer_value_field(EventField::MOUSE_EVENT_CLICK_STATE, count);
            event.post(HID);
        }
    }
    Ok(())
}

/// Longest text one action may type.
const MAX_TYPED: usize = 2000;

/// Types text as Unicode key events (layout independent), 16 UTF-16 units at a time.
pub(super) fn type_text(text: &str) -> Result<(), String> {
    require_access()?;
    if text.chars().count() > MAX_TYPED {
        return Err("Text is too long".into());
    }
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
        let make = |down| {
            CGEvent::new_keyboard_event(src.clone(), 0, down).map_err(|_| EVENT_ERROR)
        };
        let (down, up) = (make(true)?, make(false)?);
        down.set_string(&chunk);
        up.set_string(&chunk);
        down.post(HID);
        up.post(HID);
        at = end;
    }
    Ok(())
}

/// Presses one key combination such as `return` or `cmd+t`.
pub(super) fn press_key(combo: &str) -> Result<(), String> {
    require_access()?;
    let (code, mods) = keys::parse_combo(combo)?;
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
    down.post(HID);
    up.post(HID);
    Ok(())
}

/// Pointer position and seconds since the last key press, to notice the
/// person taking over. Reads only; needs no permission.
pub(super) fn activity() -> Result<super::Activity, String> {
    let pos = CGEvent::new(source()?).map_err(|_| EVENT_ERROR)?.location();
    // SAFETY: plain value arguments; 1 = HID system state, 10 = key down.
    let key_idle = unsafe { CGEventSourceSecondsSinceLastEventType(1, 10) };
    Ok(super::Activity { x: pos.x, y: pos.y, key_idle_secs: key_idle })
}
