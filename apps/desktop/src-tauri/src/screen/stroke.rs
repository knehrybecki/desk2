//! What an agent does with the mouse that takes time: one stroke of a drawing with the button held, and scrolling that
//! the eye can follow. What each system needs for it is in the hand of a phone ([`Hand`]).
//!
//! The same movement that draws a line in Paint would move a file in Finder, so the button goes up by itself however a
//! stroke ends ([`Held`]), and nothing begins before `in_place` has said that the window is still where it was.
//!
//! The pauses after the press and before the release, and the scrolling that slows down, are after BlueSki (MIT, see
//! THIRD_PARTY_NOTICES.md); the code is Desk's own.
use super::{
    frame::{moved_away, path},
    platform::Check,
    remote_hand::{Hand, Point},
};
use serde::Serialize;
use std::{
    thread::sleep,
    time::{Duration, Instant},
};

/// Why a movement ended before its end.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Halt {
    /// The person has the mouse.
    Taken,
    /// The window has moved, or another one lies there.
    Moved,
    /// Stopped, paused or locked.
    Stopped,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct Drawn {
    /// How much of the stroke is there, 0 to 1: the rest can be drawn later from here.
    pub done: f64,
    pub halt: Option<Halt>,
}

/// Points of the desktop in a second, at 100% scaling.
const SPEED: f64 = 900.;
const LEAST: Duration = Duration::from_millis(160);
const STEP: Duration = Duration::from_millis(8);
/// A page that draws takes the place of the press a moment later, and the last point has to arrive before the release.
const PRESSED: Duration = Duration::from_millis(20);
const ARRIVED: Duration = Duration::from_millis(18);
/// The way to the beginning, without the button.
const GLIDE_STEPS: u32 = 12;
const GLIDE: Duration = Duration::from_millis(14);
const SCROLL_STEP: Duration = Duration::from_millis(12);

/// The left button, held. It goes up when this is dropped: at the end, after an error and in a panic.
struct Held<'a>(&'a dyn Hand);

impl<'a> Held<'a> {
    fn press(hand: &'a dyn Hand) -> Result<Self, String> {
        // Made first: a press that reports an error may still have gone down.
        let held = Self(hand);
        hand.button(true)?;
        Ok(held)
    }
}

impl Drop for Held<'_> {
    fn drop(&mut self) {
        let _ = self.0.button(false).or_else(|_| self.0.button(false));
    }
}

/// A line through points, measured along it.
struct Way {
    /// Each point, and how far along the line it is.
    points: Vec<(f64, Point)>,
}

impl Way {
    fn new(points: &[Point]) -> Option<Self> {
        let (&first, rest) = points.split_first()?;
        if points.iter().any(|p| !p.0.is_finite() || !p.1.is_finite()) {
            return None;
        }
        let (mut far, mut last) = (0., first);
        let mut all = vec![(0., first)];
        for &next in rest {
            far += (next.0 - last.0).hypot(next.1 - last.1);
            all.push((far, next));
            last = next;
        }
        Some(Self { points: all })
    }

    fn length(&self) -> f64 {
        self.points.last().map_or(0., |last| last.0)
    }

    fn at(&self, far: f64) -> Point {
        let after = self.points.partition_point(|point| point.0 < far).min(self.points.len() - 1);
        let (end, to) = self.points[after];
        let (begin, from) = self.points[after.saturating_sub(1)];
        if end <= begin {
            return to;
        }
        let share = ((far - begin) / (end - begin)).clamp(0., 1.);
        (from.0 + (to.0 - from.0) * share, from.1 + (to.1 - from.1) * share)
    }

    /// Where the pointer goes between two looks at the clock: also through every corner on the way, or a fast hand would
    /// cut them off.
    fn between(&self, from: f64, to: f64) -> Vec<(f64, Point)> {
        let corners = self.points.iter().filter(|point| point.0 > from && point.0 < to).copied();
        corners.chain((to > from).then(|| (to, self.at(to)))).collect()
    }
}

/// None when it is there.
fn glide(hand: &dyn Hand, to: Point, check: Check) -> Result<Option<Halt>, String> {
    let mut placed = hand.pointer()?;
    for step in path(placed, to, GLIDE_STEPS, &hand.displays()) {
        if check().is_err() {
            return Ok(Some(Halt::Stopped));
        }
        if moved_away(placed, hand.pointer()?) {
            return Ok(Some(Halt::Taken));
        }
        hand.go(step, false)?;
        placed = step;
        sleep(GLIDE);
    }
    Ok(None)
}

/// Draws one stroke, from the share of it that is there already. `in_place`: the window that the person has agreed to is
/// still where it was, and gets a press at this point, which is not the first one when the stroke goes on.
pub(super) fn draw(
    hand: &dyn Hand,
    points: &[Point],
    from: f64,
    in_place: &dyn Fn(Point) -> Result<bool, String>,
    check: Check,
) -> Result<Drawn, String> {
    let way = Way::new(points).ok_or("A stroke needs points")?;
    let length = way.length();
    let begin = length * from.clamp(0., 1.);
    let share = |far: f64| if length > 0. { far / length } else { 1. };
    let not_begun = |halt| Ok(Drawn { done: from.clamp(0., 1.), halt: Some(halt) });
    let start = way.at(begin);
    if !in_place(start)? {
        return not_begun(Halt::Moved);
    }
    if let Some(halt) = glide(hand, start, check)? {
        return not_begun(halt);
    }
    // The way there took a moment.
    if !in_place(start)? {
        return not_begun(Halt::Moved);
    }
    if check().is_err() {
        return not_begun(Halt::Stopped);
    }
    let time = ((length - begin) / (SPEED * hand.scale(start))).max(LEAST.as_secs_f64());
    let held = Held::press(hand)?;
    sleep(PRESSED);
    let began = Instant::now();
    let (mut done, mut placed) = (begin, start);
    let halt = 'stroke: loop {
        // By the clock, not by counting: a system may sleep longer than it was asked to.
        let gone = (began.elapsed().as_secs_f64() / time).min(1.);
        for (far, at) in way.between(done, begin + (length - begin) * gone) {
            if check().is_err() {
                break 'stroke Some(Halt::Stopped);
            }
            if moved_away(placed, hand.pointer()?) {
                break 'stroke Some(Halt::Taken);
            }
            hand.go(at, true)?;
            (done, placed) = (far, at);
        }
        if gone >= 1. {
            break None;
        }
        if check().is_err() {
            break Some(Halt::Stopped);
        }
        sleep(STEP);
    };
    if halt.is_none() {
        sleep(ARRIVED);
    }
    drop(held);
    Ok(Drawn { done: if halt.is_none() { 1. } else { share(done) }, halt })
}

/// How far a wheel goes for a way in points: whole notches, or a program that counts them keeps a part of one for later.
fn notches(way: f64, notch: f64) -> f64 {
    if way == 0. || !way.is_finite() {
        return 0.;
    }
    (way.abs() / notch).round().max(1.) * notch * way.signum()
}

/// Scrolls what is under `at`, to the right and down in points. It starts at once and comes to rest gently.
pub(super) fn scroll(
    hand: &dyn Hand,
    at: Point,
    (right, down): Point,
    in_place: &dyn Fn() -> Result<bool, String>,
    check: Check,
) -> Result<Option<Halt>, String> {
    if let Some(halt) = glide(hand, at, check)? {
        return Ok(Some(halt));
    }
    if !in_place()? {
        return Ok(Some(Halt::Moved));
    }
    let (notch, grain) = (hand.notch(), hand.grain());
    let (right, down) = (notches(right, notch), notches(down, notch));
    let time = (0.32 + right.abs().max(down.abs()) * 0.000_35).min(0.9);
    let began = Instant::now();
    let mut sent = (0., 0.);
    loop {
        if check().is_err() {
            return Ok(Some(Halt::Stopped));
        }
        if moved_away(at, hand.pointer()?) {
            return Ok(Some(Halt::Taken));
        }
        let clock = (began.elapsed().as_secs_f64() / time).min(1.);
        let share = 1. - (1. - clock).powi(3);
        let upto = |way: f64| (way * share / grain).round() * grain;
        let to = (upto(right), upto(down));
        let by = (to.0 - sent.0, to.1 - sent.1);
        if by != (0., 0.) {
            // Fingers that go up show what is below.
            hand.scroll(-by.0, -by.1)?;
            sent = to;
        }
        if clock >= 1. {
            return Ok(None);
        }
        sleep(SCROLL_STEP);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::screen::{frame::Rect, remote_hand::Shot};
    use std::{cell::Cell, sync::Mutex};

    #[derive(Default)]
    struct Fake {
        at: Mutex<Point>,
        done: Mutex<Vec<String>>,
        /// The person takes the mouse after so many movements with the button down.
        taken_after: Option<usize>,
        /// The system refuses a movement after so many.
        fails_after: Option<usize>,
        scrolled: Mutex<Vec<f64>>,
    }

    impl Fake {
        fn held_moves(&self) -> usize {
            self.done.lock().unwrap().iter().filter(|what| what.starts_with("line")).count()
        }
        fn log(&self, what: String) {
            self.done.lock().unwrap().push(what);
        }
        fn last(&self) -> String {
            self.done.lock().unwrap().last().cloned().unwrap_or_default()
        }
    }

    impl Hand for Fake {
        fn access(&self) -> Result<(), String> {
            Ok(())
        }
        fn pointer(&self) -> Result<Point, String> {
            let at = *self.at.lock().unwrap();
            let taken = self.taken_after.is_some_and(|after| self.held_moves() >= after);
            Ok(if taken { (at.0 + 50., at.1) } else { at })
        }
        fn displays(&self) -> Vec<Rect> {
            vec![Rect { x: 0., y: 0., w: 1000., h: 1000. }]
        }
        fn double_click_time(&self) -> Option<Duration> {
            None
        }
        fn go(&self, to: Point, held: bool) -> Result<(), String> {
            if held && self.fails_after.is_some_and(|after| self.held_moves() >= after) {
                return Err("refused".into());
            }
            *self.at.lock().unwrap() = to;
            self.log(format!("{} {:.0} {:.0}", if held { "line" } else { "go" }, to.0, to.1));
            Ok(())
        }
        fn click(&self, _: bool, _: i64) -> Result<(), String> {
            Ok(())
        }
        fn button(&self, down: bool) -> Result<(), String> {
            self.log(if down { "down" } else { "up" }.into());
            Ok(())
        }
        fn scroll(&self, _: f64, dy: f64) -> Result<(), String> {
            self.scrolled.lock().unwrap().push(dy);
            Ok(())
        }
        fn notch(&self) -> f64 {
            100.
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

    const CORNER: [Point; 3] = [(100., 100.), (200., 100.), (200., 200.)];
    const GO: Check = &|| Ok(());
    const HERE: &dyn Fn(Point) -> Result<bool, String> = &|_| Ok(true);

    #[test]
    fn a_stroke_goes_through_its_corners_with_the_button_down_once() {
        let hand = Fake::default();
        assert_eq!(draw(&hand, &CORNER, 0., HERE, GO), Ok(Drawn { done: 1., halt: None }));
        let done = hand.done.lock().unwrap().clone();
        let down = done.iter().position(|what| what == "down").unwrap();
        assert_eq!(done[down - 1], "go 100 100", "the button goes down where the stroke begins");
        assert!(done[down..].contains(&"line 200 100".into()), "{done:?}");
        assert_eq!(done[done.len() - 2..], ["line 200 200", "up"]);
        assert_eq!(done.iter().filter(|what| *what == "down" || *what == "up").count(), 2);
    }

    /// A button that stays down would drag whatever the person touches next.
    #[test]
    fn the_button_goes_up_however_a_stroke_ends() {
        let taken = Fake { taken_after: Some(2), ..Fake::default() };
        let drawn = draw(&taken, &CORNER, 0., HERE, GO).unwrap();
        assert_eq!(drawn.halt, Some(Halt::Taken));
        assert!(drawn.done > 0. && drawn.done < 1., "{drawn:?}");
        assert_eq!(taken.last(), "up");

        let refused = Fake { fails_after: Some(2), ..Fake::default() };
        assert_eq!(draw(&refused, &CORNER, 0., HERE, GO), Err("refused".into()));
        assert_eq!(refused.last(), "up");

        let stopped = Fake::default();
        let drawn = draw(&stopped, &CORNER, 0., HERE, &|| if stopped.held_moves() < 3 { Ok(()) } else { Err("Esc Esc".into()) });
        assert_eq!(drawn.unwrap().halt, Some(Halt::Stopped));
        assert_eq!(stopped.last(), "up");
    }

    #[test]
    fn nothing_is_pressed_when_the_window_is_not_where_it_was() {
        let hand = Fake::default();
        // It goes away while the pointer is on its way.
        let looks = Cell::new(0);
        let in_place = |at| {
            assert_eq!(at, (200., 100.), "asked about the point that gets the press");
            looks.set(looks.get() + 1);
            Ok(looks.get() < 2)
        };
        assert_eq!(draw(&hand, &CORNER, 0.5, &in_place, GO), Ok(Drawn { done: 0.5, halt: Some(Halt::Moved) }));
        assert!(!hand.done.lock().unwrap().contains(&"down".into()));
    }

    #[test]
    fn a_stroke_that_was_cut_short_goes_on_from_the_same_place() {
        let hand = Fake::default();
        draw(&hand, &CORNER, 0.75, HERE, GO).unwrap();
        let done = hand.done.lock().unwrap().clone();
        let down = done.iter().position(|what| what == "down").unwrap();
        assert_eq!(done[down - 1], "go 200 150");
        assert!(!done[down..].contains(&"line 200 100".into()), "{done:?}");
    }

    #[test]
    fn a_dot_is_a_stroke_too_and_nothing_is_not() {
        let hand = Fake::default();
        assert_eq!(draw(&hand, &[(10., 10.)], 0., HERE, GO), Ok(Drawn { done: 1., halt: None }));
        assert_eq!(hand.last(), "up");
        assert!(draw(&hand, &[], 0., HERE, GO).is_err());
        assert!(draw(&hand, &[(f64::NAN, 1.)], 0., HERE, GO).is_err());
    }

    #[test]
    fn scrolling_comes_in_parts_that_get_smaller_and_make_whole_notches() {
        let hand = Fake::default();
        assert_eq!(scroll(&hand, (500., 500.), (0., 640.), &|| Ok(true), GO), Ok(None));
        let parts = hand.scrolled.lock().unwrap().clone();
        assert!(parts.len() > 5, "{parts:?}");
        assert!(parts.iter().all(|part| *part < 0.), "down shows what is below: {parts:?}");
        assert_eq!(parts.iter().sum::<f64>(), -600.);
        let half = parts.len() / 2;
        assert!(parts[..half].iter().sum::<f64>() < parts[half..].iter().sum::<f64>(), "most of it first: {parts:?}");
    }
}
