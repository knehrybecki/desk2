//! The screen, mouse and keyboard of a paired phone. This is the owner's own hand, only
//! further away, so nothing here asks which window it touches. It never answers for the
//! owner in Desk's consent questions: every event carries `LIVE_EVENT_TAG`.
use super::{desktop, frame::Rect, input::require_access, keys, picture};
use crate::phone::Input;
use core_graphics::{
    display::CGDisplay,
    event::{CGEvent, CGEventFlags, CGEventTapLocation::HID, CGEventType as Kind, CGMouseButton, EventField, ScrollEventUnit},
    event_source::{CGEventSource, CGEventSourceStateID},
    geometry::CGPoint,
};
use std::{
    sync::{Mutex, MutexGuard},
    thread::sleep,
    time::{Duration, Instant},
};

const EVENT_ERROR: &str = "Cannot create CoreGraphics event";
const TAP: Duration = Duration::from_millis(20);

type Point = (f64, f64);

/// One phone at a time. While it holds the left button down: when it was last heard.
static HAND: Mutex<Option<Instant>> = Mutex::new(None);
/// A phone that lost the connection cannot let go, so the button goes up by itself.
const SILENCE: Duration = Duration::from_secs(20);

pub(super) fn hand() -> MutexGuard<'static, Option<Instant>> {
    HAND.lock().unwrap_or_else(|e| e.into_inner())
}

fn let_go(held: &mut Option<Instant>) -> Result<(), String> {
    if held.take().is_some() {
        post(&mouse(Kind::LeftMouseUp, pointer()?, CGMouseButton::Left, 1)?);
    }
    Ok(())
}

fn watch() {
    std::thread::spawn(|| loop {
        sleep(Duration::from_secs(2));
        let mut held = hand();
        match *held {
            None => return,
            Some(heard) if heard.elapsed() > SILENCE => {
                let _ = let_go(&mut held);
                return;
            }
            Some(_) => {}
        }
    });
}

pub(super) struct Shot {
    pub jpeg: Vec<u8>,
    pub size: (u32, u32),
    /// The display in points and the pointer on it.
    pub area: Rect,
    pub pointer: Point,
}

fn source() -> Result<CGEventSource, String> {
    CGEventSource::new(CGEventSourceStateID::CombinedSessionState).map_err(|_| EVENT_ERROR.into())
}

fn pointer() -> Result<Point, String> {
    let at = CGEvent::new(source()?).map_err(|_| EVENT_ERROR)?.location();
    Ok((at.x, at.y))
}

fn holds(area: &Rect, (x, y): Point) -> bool {
    x >= area.x && y >= area.y && x < area.x + area.w && y < area.y + area.h
}

/// Where the pointer goes: onto a neighbouring display, or along the edge of its own.
fn step((x, y): Point, (dx, dy): Point, displays: &[Rect]) -> Point {
    let to = (x + dx, y + dy);
    if displays.iter().any(|d| holds(d, to)) {
        return to;
    }
    match displays.iter().find(|d| holds(d, (x, y))).or(displays.first()) {
        Some(d) => (to.0.clamp(d.x, d.x + d.w - 1.), to.1.clamp(d.y, d.y + d.h - 1.)),
        None => (x, y),
    }
}

fn post(event: &CGEvent) {
    event.set_integer_value_field(EventField::EVENT_SOURCE_USER_DATA, crate::computer::LIVE_EVENT_TAG);
    event.post(HID);
}

fn mouse(kind: Kind, (x, y): Point, button: CGMouseButton, count: i64) -> Result<CGEvent, String> {
    let event = CGEvent::new_mouse_event(source()?, kind, CGPoint::new(x, y), button).map_err(|_| EVENT_ERROR)?;
    event.set_integer_value_field(EventField::MOUSE_EVENT_CLICK_STATE, count);
    Ok(event)
}

fn go(to: Point, held: bool) -> Result<(), String> {
    CGDisplay::warp_mouse_cursor_position(CGPoint::new(to.0, to.1)).map_err(|e| format!("Cannot move cursor: {e:?}"))?;
    // Without this macOS ignores the mouse on the desk for a quarter of a second.
    let _ = CGDisplay::associate_mouse_and_mouse_cursor_position(true);
    post(&mouse(if held { Kind::LeftMouseDragged } else { Kind::MouseMoved }, to, CGMouseButton::Left, 0)?);
    Ok(())
}

fn click(right: bool, double: bool) -> Result<(), String> {
    let at = pointer()?;
    let (down, up, button) = if right {
        (Kind::RightMouseDown, Kind::RightMouseUp, CGMouseButton::Right)
    } else {
        (Kind::LeftMouseDown, Kind::LeftMouseUp, CGMouseButton::Left)
    };
    for count in 1..=if double { 2 } else { 1 } {
        // Both exist before the button goes down, so it cannot stay down.
        let (down, up) = (mouse(down, at, button, count)?, mouse(up, at, button, count)?);
        post(&down);
        sleep(TAP);
        post(&up);
        sleep(TAP);
    }
    Ok(())
}

pub(super) fn type_text(text: &str) -> Result<(), String> {
    let units: Vec<u16> = text.encode_utf16().collect();
    let mut at = 0;
    while at < units.len() {
        let mut end = (at + 16).min(units.len());
        // Never split a surrogate pair.
        if end < units.len() && (0xDC00..0xE000).contains(&units[end]) {
            end -= 1;
        }
        let chunk = String::from_utf16(&units[at..end]).map_err(|e| e.to_string())?;
        for down in [true, false] {
            let event = CGEvent::new_keyboard_event(source()?, 0, down).map_err(|_| EVENT_ERROR)?;
            event.set_string(&chunk);
            post(&event);
        }
        at = end;
    }
    Ok(())
}

pub(super) fn press(combo: &str) -> Result<(), String> {
    let (code, mods) = keys::parse_combo(combo)?;
    let mut flags = CGEventFlags::empty();
    for (on, flag) in [
        (mods.cmd, CGEventFlags::CGEventFlagCommand),
        (mods.shift, CGEventFlags::CGEventFlagShift),
        (mods.alt, CGEventFlags::CGEventFlagAlternate),
        (mods.ctrl, CGEventFlags::CGEventFlagControl),
    ] {
        flags.set(flag, on);
    }
    for down in [true, false] {
        let event = CGEvent::new_keyboard_event(source()?, code, down).map_err(|_| EVENT_ERROR)?;
        event.set_flags(flags);
        post(&event);
        sleep(TAP);
    }
    Ok(())
}

/// Carries out what the fingers did, in order. `check` fails once Desk was locked.
pub(super) fn act(events: &[Input], check: super::input::Check) -> Result<Point, String> {
    require_access()?;
    let mut held = hand();
    if held.is_some() {
        *held = Some(Instant::now());
    }
    let displays: Vec<Rect> = desktop::displays().iter().map(|d| d.bounds).collect();
    for event in events {
        if let Err(e) = check() {
            let_go(&mut held)?;
            return Err(e);
        }
        match event {
            Input::Move { dx, dy } => go(step(pointer()?, (*dx, *dy), &displays), held.is_some())?,
            Input::Click { right, double } => click(*right, *double)?,
            Input::Hold { down: false } => let_go(&mut held)?,
            Input::Hold { down: true } if held.is_none() => {
                post(&mouse(Kind::LeftMouseDown, pointer()?, CGMouseButton::Left, 1)?);
                *held = Some(Instant::now());
                watch();
            }
            Input::Hold { .. } => {}
            Input::Scroll { dx, dy } => {
                let lines = |v: f64| v.round().clamp(-2000., 2000.) as i32;
                let event = CGEvent::new_scroll_event(source()?, ScrollEventUnit::PIXEL, 2, lines(*dy), lines(*dx), 0).map_err(|_| EVENT_ERROR)?;
                post(&event);
            }
            Input::Type { text } => type_text(text)?,
            Input::Keys { combo } => press(combo)?,
        }
    }
    pointer()
}

/// The display that the pointer is on, at most `width` pixels wide.
pub(super) fn look(width: u32) -> Result<Shot, String> {
    let at = pointer()?;
    let displays = desktop::displays();
    let display = displays.iter().find(|d| holds(&d.bounds, at)).or(displays.first()).ok_or("No display")?;
    let area = display.bounds;
    let width = f64::from(width.clamp(320, 1920)).min(area.w * display.pixels_per_point);
    let size = (width.round() as u32, (width * area.h / area.w).round() as u32);
    let jpeg = picture::take_jpeg(display, area, size).ok_or_else(|| {
        tr!(
            "Nie udało się pobrać obrazu ekranu. Potrzebny jest macOS 14 i zgoda na nagrywanie ekranu.",
            "Could not take a picture of the screen. It needs macOS 14 and the screen recording permission."
        )
        .to_string()
    })?;
    Ok(Shot { jpeg, size, area, pointer: at })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_pointer_crosses_to_the_next_display_and_stops_at_an_outer_edge() {
        let displays = [Rect { x: 0., y: 0., w: 100., h: 100. }, Rect { x: 100., y: 0., w: 100., h: 50. }];
        assert_eq!(step((90., 10.), (20., 0.), &displays), (110., 10.));
        assert_eq!(step((10., 10.), (-50., 5.), &displays), (0., 15.));
        // Below the smaller display there is nothing.
        assert_eq!(step((150., 40.), (0., 30.), &displays), (150., 49.));
    }
}
