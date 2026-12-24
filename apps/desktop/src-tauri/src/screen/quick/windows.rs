//! Applications side by side: the front window of each takes a half of the
//! screen that the menu bar and the Dock leave free.
use super::{apps, run::Check};
use crate::screen::{ax::Node, frame::Rect};
use std::{
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Side {
    Left,
    Right,
}

#[derive(Clone, Debug)]
pub struct Put {
    pub side: Side,
    pub app: PathBuf,
    pub name: String,
}

/// AppKit counts `y` up from the bottom of the main display, Accessibility down from its top.
pub fn from_top(x: f64, y: f64, w: f64, h: f64, main_height: f64) -> Rect {
    Rect { x, y: main_height - y - h, w, h }
}

pub fn half(area: Rect, side: Side) -> Rect {
    let left = (area.w / 2.).floor();
    match side {
        Side::Left => Rect { w: left, ..area },
        Side::Right => Rect { x: area.x + left, w: area.w - left, ..area },
    }
}

/// An application may keep a smallest size; where its window starts and stops must still be about right.
fn there(window: Rect, wanted: Rect) -> bool {
    (window.x - wanted.x).abs() < 24. && (window.y - wanted.y).abs() < 48. && (window.w - wanted.w).abs() < 48.
}

fn until<T>(most: Duration, mut look: impl FnMut() -> Option<T>) -> Option<T> {
    let end = Instant::now() + most;
    loop {
        if let Some(found) = look() {
            return Some(found);
        }
        if Instant::now() >= end {
            return None;
        }
        std::thread::sleep(Duration::from_millis(60));
    }
}

fn window_of(pid: i32) -> Option<Node> {
    let app = Node::application(pid)?.answer_within(0.5);
    app.node("AXMainWindow")
        .or_else(|| app.node("AXFocusedWindow"))
        .or_else(|| app.list("AXWindows").into_iter().next())
}

/// Opens what is not running or has no window, then moves it. True when it stands there.
fn put(app: &Path, to: Rect, check: Check) -> Result<bool, String> {
    let open = || apps::at(app).and_then(|running| window_of(running.pid));
    let window = match open() {
        Some(window) => Some(window),
        None => {
            check()?;
            apps::open(app).then(|| until(Duration::from_secs(6), open)).flatten()
        }
    };
    let Some(window) = window.map(|window| window.answer_within(0.5)) else { return Ok(false) };
    check()?;
    let left = window.full_screen(false) | window.minimised(false);
    if left {
        // The way out of full screen or the Dock takes a moment.
        std::thread::sleep(Duration::from_millis(900));
        check()?;
    }
    window.place(to);
    let stands = until(Duration::from_millis(600), || window.rect().filter(|now| there(*now, to))).is_some();
    if let Some(running) = apps::at(app) {
        apps::bring_back(running.pid);
    }
    Ok(stands)
}

/// The names of those that could not be moved.
pub fn arrange(sides: &[Put], area: Rect, check: Check) -> Result<Vec<String>, String> {
    let mut failed = Vec::new();
    // The one said first ends up in front.
    for one in sides.iter().rev() {
        if !put(&one.app, half(area, one.side), check)? {
            failed.insert(0, one.name.clone());
        }
    }
    Ok(failed)
}

#[cfg(test)]
mod tests {
    use super::*;

    const AREA: Rect = Rect { x: 0., y: 38., w: 1511., h: 900. };

    #[test]
    fn the_halves_fill_the_free_part_of_the_screen() {
        let (left, right) = (half(AREA, Side::Left), half(AREA, Side::Right));
        assert_eq!((left.x, left.y, left.w, left.h), (0., 38., 755., 900.));
        assert_eq!((right.x, right.y, right.w, right.h), (755., 38., 756., 900.));
    }

    #[test]
    fn a_screen_of_appkit_is_counted_from_the_top() {
        // A Dock of 60 below, a menu bar of 38 above, on the main display.
        let area = from_top(0., 60., 1512., 884., 982.);
        assert_eq!((area.x, area.y, area.w, area.h), (0., 38., 1512., 884.));
        // A second display to the right, standing lower.
        let area = from_top(1512., -200., 1920., 1040., 982.);
        assert_eq!((area.x, area.y), (1512., 142.));
    }

    #[test]
    fn a_window_that_stayed_elsewhere_is_noticed() {
        let wanted = half(AREA, Side::Right);
        assert!(there(Rect { h: 700., ..wanted }, wanted));
        assert!(!there(Rect { x: 100., ..wanted }, wanted));
        assert!(!there(Rect { w: 1200., ..wanted }, wanted));
    }
}
