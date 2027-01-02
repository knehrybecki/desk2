//! The hand of a Live session: moves the pointer, clicks and types.
//!
//! A click is a real one, at the pointer, as if the person made it. Mouse
//! events sent to a single process carry no window, and applications ignore
//! them. So the target is checked again right before the button goes down:
//! the person has not taken the mouse, the same window is still there, it is the
//! one that they have agreed to and it is not Desk. Every event carries
//! `LIVE_EVENT_TAG`, so Desk never takes it for the person's own consent.
//! Keys go straight to the application in front: they cannot land in Desk.
use super::{
    Button, ax, control, desktop, frame,
    input_target::{Receiver, allowed_owner, click_target, still_there},
    keys, on_main,
    windows::ScreenWindow,
};
use core_foundation::{
    base::{CFType, TCFType},
    dictionary::{CFDictionary, CFDictionaryRef},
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
};
use objc2::rc::autoreleasepool;
use objc2_app_kit::{NSRunningApplication, NSWorkspace};
use std::{thread::sleep, time::Duration};
use tauri::AppHandle;

#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXIsProcessTrusted() -> bool;
}

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGEventSourceSecondsSinceLastEventType(state: i32, event_type: u32) -> f64;
    fn CGEventSourceButtonState(state: i32, button: u32) -> bool;
    fn CGSessionCopyCurrentDictionary() -> CFDictionaryRef;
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

fn taken() -> String {
    tr!("Mysz się poruszyła, więc nic nie kliknięto.", "The mouse moved, so nothing was clicked.").into()
}

/// The way of the pointer: 12 steps, about a fifth of a second.
const STEPS: u32 = 12;
const STEP: Duration = Duration::from_millis(14);
/// Time for the page or menu under the pointer to react to it.
const ARRIVED: Duration = Duration::from_millis(40);
const HELD: Duration = Duration::from_millis(30);
const BETWEEN_CLICKS: Duration = Duration::from_millis(60);

type Point = (f64, f64);
/// Fails once the person stopped, paused or locked Desk.
pub(super) use super::platform::Check;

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

/// The process and the window behind the number that macOS gave for a place.
/// Never Desk.
fn target(hit: i64) -> Result<(i32, ScreenWindow), String> {
    let windows = desktop::windows()?;
    autoreleasepool(|_| {
        let owner = |pid| {
            let bundle = NSRunningApplication::runningApplicationWithProcessIdentifier(pid)
                .and_then(|app| app.bundleIdentifier())
                .map(|value| value.to_string());
            allowed_owner(std::process::id() as i32, pid, bundle.as_deref())
        };
        click_target(hit, &windows, owner, foreground_pid).map(|(pid, window)| (pid, window.clone()))
    })
}

/// Who would get a click at this point now.
fn receiver_at(app: &AppHandle, at: Point) -> Result<Receiver, String> {
    target(super::hit(app, at)?).map(|(pid, window)| (pid, window.number))
}

/// Who gets a click of Desk at this point. Its bar steps aside for that, so what
/// counts is below the bar.
fn below_bar(app: &AppHandle, (x, y): Point) -> Result<(i32, ScreenWindow), String> {
    target(on_main(app, move |main| match desktop::window_at(x, y, 0, main) {
        bar if crate::freefall::is_bar(bar) => desktop::window_at(x, y, bar, main),
        hit => hit,
    })?)
}

/// The application and the window that get a click at this point.
pub(super) fn window_at(app: &AppHandle, x: f64, y: f64) -> Result<super::Front, String> {
    let (pid, window) = below_bar(app, place(x, y)?)?;
    let app = autoreleasepool(|_| {
        NSRunningApplication::runningApplicationWithProcessIdentifier(pid)
            .and_then(|app| app.localizedName())
            .map(|name| name.to_string())
    });
    Ok(super::Front {
        app: app.unwrap_or_default(),
        window: window.name().into(),
        id: Some(window.number),
    })
}

/// The process that gets a click at this point, and the place on the desktop.
pub(super) fn receiver_of(app: &AppHandle, x: f64, y: f64) -> Result<(i32, Point), String> {
    let at = place(x, y)?;
    Ok((below_bar(app, at)?.0, at))
}

/// The box of the button, link or field that a click at this point would press.
pub(super) fn control_at(app: &AppHandle, at: Point) -> Option<frame::Rect> {
    let (pid, _) = below_bar(app, at).ok()?;
    control::around(at, &ax::chain_at(pid, at))
}

fn source() -> Result<CGEventSource, String> {
    CGEventSource::new(CGEventSourceStateID::CombinedSessionState).map_err(|_| EVENT_ERROR.into())
}

pub(super) fn pointer() -> Result<Point, String> {
    let at = CGEvent::new(source()?).map_err(|_| EVENT_ERROR)?.location();
    Ok((at.x, at.y))
}

fn displays() -> Vec<frame::Rect> {
    desktop::displays().iter().map(|d| d.bounds).collect()
}

fn place(x: f64, y: f64) -> Result<Point, String> {
    frame::on_desktop(x, y, &displays())
}

fn put_pointer((x, y): Point) -> Result<(), String> {
    let at = CGPoint::new(x, y);
    let event = CGEvent::new_mouse_event(source()?, Kind::MouseMoved, at, CGMouseButton::Left)
        .map_err(|_| EVENT_ERROR)?;
    CGDisplay::warp_mouse_cursor_position(at).map_err(|e| format!("Cannot move cursor: {e:?}"))?;
    // After a warp macOS ignores the real mouse for a quarter of a second.
    // This ends that at once: the person must be able to take the mouse.
    let _ = CGDisplay::associate_mouse_and_mouse_cursor_position(true);
    tagged(&event);
    event.post(HID);
    Ok(())
}

fn glide(to: Point, check: Check) -> Result<(), String> {
    let mut placed = pointer()?;
    for step in frame::path(placed, to, STEPS, &displays()) {
        check()?;
        if frame::moved_away(placed, pointer()?) {
            return Err(taken());
        }
        put_pointer(step)?;
        placed = step;
        sleep(STEP);
    }
    sleep(ARRIVED);
    Ok(())
}

pub(super) fn move_to(x: f64, y: f64, check: Check) -> Result<(), String> {
    require_access()?;
    glide(place(x, y)?, check)
}

/// `agreed`: the number of the window that the person has agreed to.
pub(super) fn click(
    app: &AppHandle,
    x: Option<f64>,
    y: Option<f64>,
    button: Button,
    double: bool,
    agreed: Option<i64>,
    check: Check,
) -> Result<(), String> {
    require_access()?;
    let at = match (x, y) {
        (Some(x), Some(y)) => place(x, y)?,
        (None, None) => pointer()?,
        _ => return Err("Specify both x and y, or neither".into()),
    };
    let meant = receiver_at(app, at)?;
    glide(at, check)?;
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
            let event =
                CGEvent::new_mouse_event(src.clone(), kind, CGPoint::new(at.0, at.1), button)
                    .map_err(|_| EVENT_ERROR)?;
            event.set_integer_value_field(EventField::MOUSE_EVENT_CLICK_STATE, count);
            tagged(&event);
            Ok::<_, String>(event)
        };
        let (down, up) = (make(down)?, make(up)?);
        check()?;
        if frame::moved_away(at, pointer()?) {
            return Err(taken());
        }
        still_there(meant, agreed, receiver_at(app, at)?)?;
        down.post(HID);
        sleep(HELD);
        up.post(HID);
        sleep(BETWEEN_CLICKS);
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
pub(super) fn type_text(text: &str, check: Check) -> Result<(), String> {
    require_access()?;
    if text.chars().count() > MAX_TYPED {
        return Err("Text is too long".into());
    }
    let pid = foreground_pid()?;
    let src = source()?;
    for part in keys::parts(text) {
        let make =
            |down| CGEvent::new_keyboard_event(src.clone(), 0, down).map_err(|_| EVENT_ERROR);
        let (down, up) = (make(true)?, make(false)?);
        down.set_string(&part);
        up.set_string(&part);
        check()?;
        if foreground_pid()? != pid {
            return Err(WINDOW_ERROR.into());
        }
        refuse_password(pid)?;
        for event in [down, up] {
            tagged(&event);
            event.post_to_pid(pid);
        }
        // The application moves to the next field in its own time.
        if part.ends_with(['\t', '\n', '\r']) {
            sleep(MOVES_ON);
        }
    }
    Ok(())
}

const MOVES_ON: Duration = Duration::from_millis(150);

#[link(name = "Carbon", kind = "framework")]
unsafe extern "C" {
    fn IsSecureEventInputEnabled() -> u8;
}

pub(super) fn secure_input(pid: i32) -> keys::SecureInput {
    // SAFETY: takes no arguments and only reads.
    if unsafe { IsSecureEventInputEnabled() } == 0 {
        return keys::SecureInput::Off;
    }
    // SAFETY: Copy returns an owned dictionary, or null outside a login session.
    let session = unsafe { CGSessionCopyCurrentDictionary() };
    if session.is_null() {
        return keys::SecureInput::Here;
    }
    // SAFETY: a dictionary of the create rule with string keys.
    let session: CFDictionary<CFString, CFType> = unsafe { CFDictionary::wrap_under_create_rule(session) };
    let holder = session
        .find(CFString::from_static_string("kCGSSessionSecureInputPID"))
        .and_then(|v| v.downcast::<CFNumber>())
        .and_then(|n| n.to_i32());
    match holder {
        Some(holder) if holder != pid => keys::SecureInput::Elsewhere,
        _ => keys::SecureInput::Here,
    }
}

pub(super) fn refuse_password(pid: i32) -> Result<(), String> {
    if keys::password_field(ax::focus(pid), secure_input(pid)) {
        return Err(password_refusal());
    }
    Ok(())
}

/// The interface recognizes it by these words (`isPasswordRefusal` in api.ts).
pub(super) fn password_refusal() -> String {
    tr!("To pole hasła. Desk nic w nim nie wpisuje.", "This is a password field. Desk types nothing into it.").into()
}

/// Presses one key combination such as `return` or `cmd+t`.
pub(super) fn press_key(combo: &str, check: Check) -> Result<(), String> {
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
    check()?;
    if foreground_pid()? != pid {
        return Err(WINDOW_ERROR.into());
    }
    if keys::writes(code, mods) {
        refuse_password(pid)?;
    }
    for event in [down, up] {
        tagged(&event);
        event.post_to_pid(pid);
    }
    Ok(())
}

/// Seconds since the last key, move, click or scroll of a person.
pub(super) fn idle_secs() -> u64 {
    // SAFETY: plain value arguments; 1 = HID system state, u32::MAX = any input.
    unsafe { CGEventSourceSecondsSinceLastEventType(1, u32::MAX) }.max(0.0) as u64
}

/// Where the pointer is and how long ago the person last pressed a key, clicked and scrolled, to notice them taking over
/// and letting go. Reads only; needs no permission.
pub(super) fn activity() -> Result<super::Activity, String> {
    let (x, y) = pointer()?;
    // SAFETY: plain value arguments; 1 = HID system state, then the kind of the event (CGEventType).
    let since = |kind: Kind| unsafe { CGEventSourceSecondsSinceLastEventType(1, kind as u32) };
    let clicks = [Kind::LeftMouseDown, Kind::LeftMouseUp, Kind::RightMouseDown, Kind::RightMouseUp, Kind::OtherMouseDown];
    // SAFETY: plain value arguments; 0 to 2 = the left, right and middle button.
    let held = (0..3).any(|button| unsafe { CGEventSourceButtonState(1, button) });
    Ok(super::Activity {
        x,
        y,
        key_idle_secs: since(Kind::KeyDown),
        click_idle_secs: clicks.into_iter().map(since).fold(f64::INFINITY, f64::min),
        scroll_idle_secs: since(Kind::ScrollWheel),
        held,
    })
}
