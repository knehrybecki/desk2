//! The screen, mouse and keyboard of a paired phone. This is the owner's own hand, only
//! further away, so nothing here asks which window it touches. It never answers for the
//! owner in Desk's consent questions: every event carries `LIVE_EVENT_TAG` (macOS, Windows)
//! or is marked as sent by Desk (Linux).
//!
//! What a finger means is decided here once; each system only does it ([`Hand`]).
//! What the system itself does not let through stays closed: the lock screen and the
//! administrator question of Windows, and programs of an administrator there.
use super::{frame, frame::Rect, platform::Check};
use crate::phone::Input;
use std::{
    sync::{Mutex, MutexGuard},
    thread::sleep,
    time::{Duration, Instant},
};

pub(super) type Point = (f64, f64);

/// Two clicks this near to each other, in pixels, can be one double click.
const SAME_PLACE: f64 = 4.;

#[derive(Default)]
pub(super) struct State {
    /// While the phone holds the left button down: when it was last heard.
    held: Option<Instant>,
    /// The part of a pixel that the last movement could not go.
    carry: Point,
    /// The last single left or right click: when, where, and whether it was the right one.
    clicked: Option<(Instant, Point, bool)>,
}

/// One phone at a time.
static HAND: Mutex<State> = Mutex::new(State { held: None, carry: (0., 0.), clicked: None });
/// A phone that lost the connection cannot let go, so the button goes up by itself.
const SILENCE: Duration = Duration::from_secs(20);

pub(super) struct Shot {
    pub jpeg: Vec<u8>,
    pub size: (u32, u32),
    /// The display in the units that the phone moves in, and the pointer on it.
    pub screen: (f64, f64),
    pub pointer: Point,
}

/// What a system does for the hand of a phone. Coordinates are those of its desktop.
pub(super) trait Hand: Sync {
    /// Fails, with the reason, when the system would not let input through now.
    fn access(&self) -> Result<(), String>;
    fn pointer(&self) -> Result<Point, String>;
    fn displays(&self) -> Vec<Rect>;
    /// Units of the desktop in one unit of the phone at this place: the display scaling of Windows.
    fn scale(&self, _at: Point) -> f64 {
        1.
    }
    /// The pointer stands on whole pixels, so parts of one are carried to the next movement.
    fn whole_pixels(&self) -> bool {
        true
    }
    /// Within it two clicks are a double click for programs. None: each click says itself which of the two it is (macOS).
    fn double_click_time(&self) -> Option<Duration>;
    fn go(&self, to: Point, held: bool) -> Result<(), String>;
    /// One press and release where the pointer is; `count`: the first or the second of a double click.
    fn click(&self, right: bool, count: i64) -> Result<(), String>;
    /// Presses or lets go of the left button, to drag.
    fn button(&self, down: bool) -> Result<(), String>;
    /// As the fingers went: down (`dy` above zero) shows what is above.
    fn scroll(&self, dx: f64, dy: f64) -> Result<(), String>;
    /// The least that every program answers to, in the same units: one notch of a wheel where there are notches.
    fn notch(&self) -> f64 {
        1.
    }
    /// The least that the system can send.
    fn grain(&self) -> f64 {
        1.
    }
    fn type_text(&self, text: &str) -> Result<(), String>;
    fn press(&self, combo: &str) -> Result<(), String>;
    /// The display that the pointer is on, at most `width` pixels wide.
    fn look(&self, width: u32) -> Result<Shot, String>;
}

/// The hand of this system.
#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
pub(super) fn system() -> &'static dyn Hand {
    #[cfg(target_os = "macos")]
    return &mac::Mac;
    #[cfg(target_os = "windows")]
    return &super::win_hand::Windows;
    #[cfg(target_os = "linux")]
    return &super::linux_hand::X11;
}

pub(super) fn hand() -> MutexGuard<'static, State> {
    HAND.lock().unwrap_or_else(|e| e.into_inner())
}

fn let_go(hand: &dyn Hand, state: &mut State) -> Result<(), String> {
    if state.held.take().is_some() {
        hand.button(false)?;
    }
    Ok(())
}

fn watch(hand_of_system: &'static dyn Hand) {
    std::thread::spawn(move || loop {
        sleep(Duration::from_secs(2));
        let mut state = hand();
        match state.held {
            None => return,
            Some(heard) if heard.elapsed() > SILENCE => {
                let _ = let_go(hand_of_system, &mut state);
                return;
            }
            Some(_) => {}
        }
    });
}

/// Which clicks of a double click are still to be done.
fn clicks(state: &State, double: bool, right: bool, at: Point, within: Option<Duration>) -> &'static [i64] {
    if !double {
        return &[1];
    }
    // The first tap has just clicked here: a third click would select a paragraph or open something twice.
    let first_done = within.is_some_and(|within| {
        state.clicked.is_some_and(|(when, place, was_right)| {
            was_right == right && when.elapsed() < within && (place.0 - at.0).abs() <= SAME_PLACE && (place.1 - at.1).abs() <= SAME_PLACE
        })
    });
    if first_done { &[2] } else { &[1, 2] }
}

/// Carries out what the fingers did, in order. `check` fails once Desk was locked.
fn play(hand: &dyn Hand, state: &mut State, events: &[Input], check: Check) -> Result<(), String> {
    let displays = hand.displays();
    for event in events {
        if let Err(e) = check() {
            let_go(hand, state)?;
            return Err(e);
        }
        match event {
            Input::Move { dx, dy } => {
                let at = hand.pointer()?;
                let scale = hand.scale(at);
                let by = (dx * scale + state.carry.0, dy * scale + state.carry.1);
                let mut to = frame::step(at, by, &displays);
                if hand.whole_pixels() {
                    let pixel = (to.0.round(), to.1.round());
                    state.carry = (to.0 - pixel.0, to.1 - pixel.1);
                    to = pixel;
                }
                hand.go(to, state.held.is_some())?;
            }
            Input::Click { right, double } => {
                let at = hand.pointer()?;
                let counts = clicks(state, *double, *right, at, hand.double_click_time());
                for &count in counts {
                    hand.click(*right, count)?;
                }
                state.clicked = (!*double).then(|| (Instant::now(), at, *right));
            }
            Input::Hold { down: false } => let_go(hand, state)?,
            Input::Hold { down: true } if state.held.is_none() => {
                hand.button(true)?;
                state.held = Some(Instant::now());
            }
            Input::Hold { .. } => {}
            Input::Scroll { dx, dy } => hand.scroll(*dx, *dy)?,
            Input::Type { text } => hand.type_text(text)?,
            Input::Keys { combo } => hand.press(combo)?,
        }
    }
    Ok(())
}

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
pub(super) fn act(events: &[Input], check: Check) -> Result<(), String> {
    let system = system();
    system.access()?;
    let mut state = hand();
    let was_held = state.held.is_some();
    if was_held {
        state.held = Some(Instant::now());
    }
    let done = play(system, &mut state, events, check);
    // Also after an error: the button may be down by now.
    if !was_held && state.held.is_some() {
        watch(system);
    }
    done
}

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
pub(super) fn look(width: u32) -> Result<Shot, String> {
    system().look(width)
}

/// Pixels of the picture of a display: no wider than the phone asked for, never enlarged.
pub(super) fn picture_size(width: u32, area: Rect) -> (u32, u32) {
    let width = f64::from(width.clamp(320, 1920)).min(area.w);
    (width.round() as u32, (width * area.h / area.w).round().max(1.) as u32)
}

/// A picture of a display as a phone gets it: smaller, and as a JPEG of the same quality as on macOS.
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub(super) fn jpeg(picture: image::RgbaImage, size: (u32, u32)) -> Result<Vec<u8>, String> {
    let mut picture = image::DynamicImage::ImageRgba8(picture);
    if size.0 < picture.width() {
        picture = picture.thumbnail_exact(size.0, size.1);
    }
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 55)
        .encode_image(&picture.to_rgb8())
        .map_err(|e| e.to_string())?;
    Ok(out)
}

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use crate::screen::{desktop, input::require_access, keys, picture};
    use core_graphics::{
        display::CGDisplay,
        event::{CGEvent, CGEventFlags, CGEventTapLocation::HID, CGEventType as Kind, CGMouseButton, EventField, ScrollEventUnit},
        event_source::{CGEventSource, CGEventSourceStateID},
        geometry::CGPoint,
    };

    const EVENT_ERROR: &str = "Cannot create CoreGraphics event";
    const TAP: Duration = Duration::from_millis(20);

    pub(super) struct Mac;

    fn source() -> Result<CGEventSource, String> {
        CGEventSource::new(CGEventSourceStateID::CombinedSessionState).map_err(|_| EVENT_ERROR.into())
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

    impl Hand for Mac {
        fn access(&self) -> Result<(), String> {
            require_access()
        }

        fn pointer(&self) -> Result<Point, String> {
            let at = CGEvent::new(source()?).map_err(|_| EVENT_ERROR)?.location();
            Ok((at.x, at.y))
        }

        fn displays(&self) -> Vec<Rect> {
            desktop::displays().iter().map(|d| d.bounds).collect()
        }

        fn whole_pixels(&self) -> bool {
            false
        }

        fn double_click_time(&self) -> Option<Duration> {
            None
        }

        fn go(&self, to: Point, held: bool) -> Result<(), String> {
            CGDisplay::warp_mouse_cursor_position(CGPoint::new(to.0, to.1)).map_err(|e| format!("Cannot move cursor: {e:?}"))?;
            // Without this macOS ignores the mouse on the desk for a quarter of a second.
            let _ = CGDisplay::associate_mouse_and_mouse_cursor_position(true);
            post(&mouse(if held { Kind::LeftMouseDragged } else { Kind::MouseMoved }, to, CGMouseButton::Left, 0)?);
            Ok(())
        }

        fn click(&self, right: bool, count: i64) -> Result<(), String> {
            let at = self.pointer()?;
            let (down, up, button) = if right {
                (Kind::RightMouseDown, Kind::RightMouseUp, CGMouseButton::Right)
            } else {
                (Kind::LeftMouseDown, Kind::LeftMouseUp, CGMouseButton::Left)
            };
            // Both exist before the button goes down, so it cannot stay down.
            let (down, up) = (mouse(down, at, button, count)?, mouse(up, at, button, count)?);
            post(&down);
            sleep(TAP);
            post(&up);
            sleep(TAP);
            Ok(())
        }

        fn button(&self, down: bool) -> Result<(), String> {
            let kind = if down { Kind::LeftMouseDown } else { Kind::LeftMouseUp };
            post(&mouse(kind, self.pointer()?, CGMouseButton::Left, 1)?);
            Ok(())
        }

        fn scroll(&self, dx: f64, dy: f64) -> Result<(), String> {
            let lines = |v: f64| v.round().clamp(-2000., 2000.) as i32;
            let event = CGEvent::new_scroll_event(source()?, ScrollEventUnit::PIXEL, 2, lines(dy), lines(dx), 0).map_err(|_| EVENT_ERROR)?;
            post(&event);
            Ok(())
        }

        fn type_text(&self, text: &str) -> Result<(), String> {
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

        fn press(&self, combo: &str) -> Result<(), String> {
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

        fn look(&self, width: u32) -> Result<Shot, String> {
            let at = self.pointer()?;
            let displays = desktop::displays();
            let bounds: Vec<Rect> = displays.iter().map(|d| d.bounds).collect();
            let display = frame::display_at(at, &bounds).map(|i| &displays[i]).ok_or("No display")?;
            let area = display.bounds;
            // A Retina display has more pixels than points.
            let pixels = Rect { w: area.w * display.pixels_per_point, h: area.h * display.pixels_per_point, ..area };
            let size = picture_size(width, pixels);
            let jpeg = picture::take_jpeg(display, area, size).ok_or_else(|| {
                tr!(
                    "Nie udało się pobrać obrazu ekranu. Potrzebny jest macOS 14 i zgoda na nagrywanie ekranu.",
                    "Could not take a picture of the screen. It needs macOS 14 and the screen recording permission."
                )
                .to_string()
            })?;
            Ok(Shot { jpeg, size, screen: (area.w, area.h), pointer: (at.0 - area.x, at.1 - area.y) })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    /// Two displays side by side, the left one scaled to 150%.
    struct Fake {
        at: Mutex<Point>,
        done: Mutex<Vec<String>>,
        double: Option<Duration>,
    }

    impl Fake {
        fn new(at: Point, double: Option<Duration>) -> Self {
            Self { at: Mutex::new(at), done: Mutex::default(), double }
        }

        fn log(&self, what: String) -> Result<(), String> {
            self.done.lock().unwrap().push(what);
            Ok(())
        }
    }

    impl Hand for Fake {
        fn access(&self) -> Result<(), String> {
            Ok(())
        }
        fn pointer(&self) -> Result<Point, String> {
            Ok(*self.at.lock().unwrap())
        }
        fn displays(&self) -> Vec<Rect> {
            vec![Rect { x: 0., y: 0., w: 300., h: 300. }, Rect { x: 300., y: 0., w: 200., h: 200. }]
        }
        fn scale(&self, at: Point) -> f64 {
            if at.0 < 300. { 1.5 } else { 1. }
        }
        fn double_click_time(&self) -> Option<Duration> {
            self.double
        }
        fn go(&self, to: Point, held: bool) -> Result<(), String> {
            *self.at.lock().unwrap() = to;
            self.log(format!("go {} {}{}", to.0, to.1, if held { " held" } else { "" }))
        }
        fn click(&self, right: bool, count: i64) -> Result<(), String> {
            self.log(format!("click {right} {count}"))
        }
        fn button(&self, down: bool) -> Result<(), String> {
            self.log(format!("button {down}"))
        }
        fn scroll(&self, _: f64, _: f64) -> Result<(), String> {
            Ok(())
        }
        fn type_text(&self, _: &str) -> Result<(), String> {
            Ok(())
        }
        fn press(&self, _: &str) -> Result<(), String> {
            Ok(())
        }
        fn look(&self, _: u32) -> Result<Shot, String> {
            Err("no picture".into())
        }
    }

    const OK: Check = &|| Ok(());
    const MOVE: fn(f64, f64) -> Input = |dx, dy| Input::Move { dx, dy };
    const TAPPED: Input = Input::Click { right: false, double: false };
    const AGAIN: Input = Input::Click { right: false, double: true };

    #[test]
    fn a_movement_grows_with_the_scaling_of_the_display_and_keeps_parts_of_pixels() {
        let (fake, mut state) = (Fake::new((100., 100.), None), State::default());
        // 0.2 of a point is 0.3 of a pixel: four of them make more than one pixel.
        play(&fake, &mut state, &[MOVE(0.2, 0.), MOVE(0.2, 0.), MOVE(0.2, 0.), MOVE(0.2, 0.)], OK).unwrap();
        assert_eq!(fake.pointer().unwrap(), (101., 100.));
        play(&fake, &mut state, &[MOVE(200., 0.)], OK).unwrap();
        assert_eq!(fake.pointer().unwrap(), (401., 100.), "onto the next display");
        play(&fake, &mut state, &[MOVE(0., 500.)], OK).unwrap();
        assert_eq!(fake.pointer().unwrap(), (401., 199.), "no further than its edge, and 100% there");
    }

    #[test]
    fn a_double_tap_makes_one_double_click_and_no_third_click() {
        let second = Some(Duration::from_millis(500));
        let (fake, mut state) = (Fake::new((10., 10.), second), State::default());
        // The phone clicks at the first tap already.
        play(&fake, &mut state, &[TAPPED, AGAIN], OK).unwrap();
        assert_eq!(*fake.done.lock().unwrap(), ["click false 1", "click false 2"]);
        // Without a click just before, or after the pointer went elsewhere, both are needed.
        fake.done.lock().unwrap().clear();
        play(&fake, &mut state, &[AGAIN, TAPPED, MOVE(20., 0.), AGAIN], OK).unwrap();
        let done = fake.done.lock().unwrap().clone();
        assert_eq!(done, ["click false 1", "click false 2", "click false 1", "go 40 10", "click false 1", "click false 2"]);
        // macOS is told which of the two a click is, as before.
        let (mac, mut state) = (Fake::new((10., 10.), None), State::default());
        play(&mac, &mut state, &[TAPPED, AGAIN], OK).unwrap();
        assert_eq!(*mac.done.lock().unwrap(), ["click false 1", "click false 1", "click false 2"]);
    }

    #[test]
    fn a_locked_desk_stops_at_once_and_lets_the_button_go() {
        let (fake, mut state) = (Fake::new((10., 10.), None), State::default());
        play(&fake, &mut state, &[Input::Hold { down: true }, MOVE(10., 0.)], OK).unwrap();
        assert!(play(&fake, &mut state, &[TAPPED], &|| Err("locked".into())).is_err());
        assert_eq!(*fake.done.lock().unwrap(), ["button true", "go 25 10 held", "button false"]);
        assert!(state.held.is_none());
    }

    #[test]
    fn the_picture_is_never_wider_than_the_display_or_the_phone_asked() {
        let area = Rect { x: 0., y: 0., w: 2560., h: 1440. };
        assert_eq!(picture_size(1280, area), (1280, 720));
        assert_eq!(picture_size(4000, area), (1920, 1080));
        assert_eq!(picture_size(800, Rect { w: 640., h: 480., ..area }), (640, 480));
    }
}
