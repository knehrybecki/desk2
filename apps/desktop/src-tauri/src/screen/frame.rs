//! Which part of the desktop a Live picture shows. Coordinates are global
//! Quartz points: the origin is the top left corner of the main display, so
//! displays to the left of it or above it have negative ones.

#[derive(Clone, Copy, Debug, PartialEq, serde::Deserialize, serde::Serialize)]
pub(crate) struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Rect {
    fn overlap(&self, other: &Rect) -> f64 {
        let w = (self.x + self.w).min(other.x + other.w) - self.x.max(other.x);
        let h = (self.y + self.h).min(other.y + other.h) - self.y.max(other.y);
        w.max(0.) * h.max(0.)
    }
}

/// A display wider than this is not shown whole: text would become unreadable
/// once the picture is scaled down for the model.
const WIDE: f64 = 2100.;
/// The least area shown on such a display.
const AREA: (f64, f64) = (1800., 1200.);

/// The display with the most of the window in front, and how much of it is
/// there. The first display is the main one.
fn display_of(front: Option<Rect>, displays: &[Rect]) -> (usize, f64) {
    let mut best = (0, 0.);
    if let Some(window) = front {
        for (index, display) in displays.iter().enumerate() {
            let overlap = display.overlap(&window);
            if overlap > best.1 {
                best = (index, overlap);
            }
        }
    }
    best
}

/// The same display as in `view`, always all of it: for looking, not for clicks.
pub(super) fn whole(front: Option<Rect>, displays: &[Rect]) -> Option<(usize, Rect)> {
    let (index, _) = display_of(front, displays);
    Some((index, *displays.get(index)?))
}

/// The display to look at and the area of it to take.
pub(super) fn view(front: Option<Rect>, displays: &[Rect]) -> Option<(usize, Rect)> {
    let best = display_of(front, displays);
    let display = *displays.get(best.0)?;
    let Some(window) = front.filter(|_| best.1 > 0. && display.w > WIDE) else {
        return Some((best.0, display));
    };
    // Around the middle of the window, but never beyond the display.
    let along = |start: f64, length: f64, least: f64, edge: f64, room: f64| {
        let size = length.max(least).min(room);
        let from = (start + (length - size) / 2.).clamp(edge, edge + room - size);
        (from.round(), size.round())
    };
    let (x, w) = along(window.x, window.w, AREA.0, display.x, display.w);
    let (y, h) = along(window.y, window.h, AREA.1, display.y, display.h);
    Some((best.0, Rect { x, y, w, h }))
}

/// Size in pixels of a picture of `area`, reduced to `max_edge` and never
/// enlarged beyond what the display shows.
pub(super) fn picture_size(area: Rect, pixels_per_point: f64, max_edge: f64) -> (u32, u32) {
    let (w, h) = (area.w * pixels_per_point, area.h * pixels_per_point);
    let scale = (max_edge / w.max(h)).min(1.);
    let pixels = |length: f64| (length * scale).round().max(1.) as u32;
    (pixels(w), pixels(h))
}

const OUTSIDE: &str = "Ten punkt leży poza ekranem. Nic nie wykonano.";

/// The point rounded to where a click can go: strictly inside one of the
/// displays (their right and bottom edges belong to the next one).
pub(super) fn on_desktop(x: f64, y: f64, displays: &[Rect]) -> Result<(f64, f64), String> {
    // Adding zero turns -0 into 0.
    let (x, y) = (x.round() + 0., y.round() + 0.);
    displays
        .iter()
        .any(|d| x >= d.x && y >= d.y && x < d.x + d.w && y < d.y + d.h)
        .then_some((x, y))
        .ok_or_else(|| OUTSIDE.into())
}

fn holds(area: &Rect, (x, y): (f64, f64)) -> bool {
    x >= area.x && y >= area.y && x < area.x + area.w && y < area.y + area.h
}

/// The display that has this point, or the first one.
pub(super) fn display_at(at: (f64, f64), displays: &[Rect]) -> Option<usize> {
    displays.iter().position(|d| holds(d, at)).or((!displays.is_empty()).then_some(0))
}

/// Where a pointer moved by a phone goes: onto a neighbouring display, or along the edge of its own.
pub(super) fn step((x, y): (f64, f64), (dx, dy): (f64, f64), displays: &[Rect]) -> (f64, f64) {
    let to = (x + dx, y + dy);
    if displays.iter().any(|d| holds(d, to)) {
        return to;
    }
    match display_at((x, y), displays).map(|at| displays[at]) {
        Some(d) => (to.0.clamp(d.x, d.x + d.w - 1.), to.1.clamp(d.y, d.y + d.h - 1.)),
        None => (x, y),
    }
}

/// Points the pointer may drift before it counts as moved by the person.
const TREMBLE: f64 = 8.;

/// The person took the mouse: it is no longer where Desk put it.
pub(super) fn moved_away(placed: (f64, f64), now: (f64, f64)) -> bool {
    (placed.0 - now.0).hypot(placed.1 - now.1) > TREMBLE
}

/// Where the pointer passes on its way: a person sees it coming, and pages
/// react to it as to a hand. It starts and stops gently and ends at `to`. Where
/// no display is it cannot stand, so it jumps over such places.
pub(super) fn path(from: (f64, f64), to: (f64, f64), steps: u32, displays: &[Rect]) -> Vec<(f64, f64)> {
    let before_last = if from == to { 0 } else { steps - 1 };
    (1..=before_last)
        .map(|step| {
            let time = f64::from(step) / f64::from(steps);
            let gone = time * time * (3. - 2. * time);
            (from.0 + (to.0 - from.0) * gone, from.1 + (to.1 - from.1) * gone)
        })
        .filter(|&(x, y)| on_desktop(x, y, displays).is_ok())
        .chain([to])
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const fn rect(x: f64, y: f64, w: f64, h: f64) -> Rect {
        Rect { x, y, w, h }
    }
    const LAPTOP: Rect = rect(0., 0., 1512., 982.);
    /// An ultrawide monitor to the left of the laptop and higher than it.
    const WIDE: Rect = rect(-3440., -458., 3440., 1440.);

    #[test]
    fn without_a_front_window_the_picture_shows_the_main_display() {
        assert_eq!(view(None, &[LAPTOP, WIDE]), Some((0, LAPTOP)));
        assert_eq!(view(None, &[]), None);
    }

    #[test]
    fn the_picture_shows_the_display_that_holds_most_of_the_front_window() {
        let second = rect(1512., 0., 1920., 1080.);
        // 412 of its 1000 points are on the laptop.
        let window = rect(1100., 100., 1000., 700.);
        assert_eq!(view(Some(window), &[LAPTOP, second]), Some((1, second)));
        let window = rect(900., 100., 1000., 700.);
        assert_eq!(view(Some(window), &[LAPTOP, second]), Some((0, LAPTOP)));
    }

    /// The whole monitor scaled to 1568 pixels is unreadable: 3440 points in a
    /// picture less than half as wide.
    #[test]
    fn on_a_very_wide_display_the_picture_shows_the_area_around_the_window() {
        let window = rect(-1869., -343., 1512., 858.);
        assert_eq!(
            view(Some(window), &[LAPTOP, WIDE]),
            Some((1, rect(-2013., -458., 1800., 1200.)))
        );
    }

    #[test]
    fn a_whole_picture_shows_all_of_a_very_wide_display() {
        let window = rect(-1869., -343., 1512., 858.);
        assert_eq!(whole(Some(window), &[LAPTOP, WIDE]), Some((1, WIDE)));
        assert_eq!(whole(None, &[LAPTOP, WIDE]), Some((0, LAPTOP)));
    }

    #[test]
    fn the_area_never_leaves_the_display() {
        // In the left bottom corner.
        let window = rect(-3440., 700., 600., 282.);
        assert_eq!(
            view(Some(window), &[LAPTOP, WIDE]),
            Some((1, rect(-3440., -218., 1800., 1200.)))
        );
        // In the right top corner, partly beyond the edge.
        let window = rect(-300., -500., 600., 300.);
        assert_eq!(
            view(Some(window), &[LAPTOP, WIDE]),
            Some((1, rect(-1800., -458., 1800., 1200.)))
        );
    }

    #[test]
    fn a_window_larger_than_the_area_is_shown_whole() {
        let window = rect(-3440., -428., 2600., 1410.);
        assert_eq!(
            view(Some(window), &[LAPTOP, WIDE]),
            Some((1, window))
        );
    }

    #[test]
    fn a_window_that_touches_no_display_falls_back_to_the_main_one() {
        let window = rect(9000., 9000., 600., 300.);
        assert_eq!(view(Some(window), &[LAPTOP, WIDE]), Some((0, LAPTOP)));
    }

    #[test]
    fn a_click_may_go_to_any_display_but_not_between_them() {
        let desktop = [LAPTOP, WIDE];
        assert_eq!(on_desktop(700.4, 300.6, &desktop), Ok((700., 301.)));
        assert_eq!(on_desktop(-3440., -458., &desktop), Ok((-3440., -458.)));
        assert_eq!(on_desktop(-0.6, 981.4, &desktop), Ok((-1., 981.)));
        // Above the laptop, where only the higher monitor reaches.
        assert!(on_desktop(700., -10., &desktop).is_err());
        // Beyond the right and the bottom edge, also after rounding.
        assert!(on_desktop(1511.6, 300., &desktop).is_err());
        assert!(on_desktop(-10., 982., &desktop).is_err());
        assert!(on_desktop(f64::NAN, 10., &desktop).is_err());
        assert!(on_desktop(10., f64::INFINITY, &desktop).is_err());
        assert!(on_desktop(10., 10., &[]).is_err());
    }

    #[test]
    fn the_pointer_glides_to_the_target_and_stops_exactly_there() {
        // Slow, fast, slow: 5/32, 11/16 and 5/32 of the way in four steps.
        assert_eq!(
            path((-40., 100.), (-8., 36.), 4, &[WIDE]),
            [(-35., 90.), (-24., 68.), (-13., 46.), (-8., 36.)]
        );
        assert_eq!(path((7., 7.), (7., 7.), 4, &[LAPTOP]), [(7., 7.)]);
    }

    /// macOS pushes a pointer from there back to a display. Desk would take that
    /// for the hand of the person and would click nothing.
    #[test]
    fn on_its_way_to_another_display_the_pointer_skips_the_places_without_one() {
        let desktop = [LAPTOP, WIDE];
        // From the top of the higher monitor, over the corner, to the laptop.
        let way = path((-100., -400.), (1400., 100.), 12, &desktop);
        assert_eq!(way.len(), 5, "{way:?}");
        assert!(way.iter().all(|&(x, y)| on_desktop(x, y, &desktop).is_ok()), "{way:?}");
        assert_eq!(way.last(), Some(&(1400., 100.)));
    }

    #[test]
    fn a_phone_moves_the_pointer_to_the_next_display_and_stops_at_an_outer_edge() {
        let displays = [rect(0., 0., 100., 100.), rect(100., 0., 100., 50.)];
        assert_eq!(step((90., 10.), (20., 0.), &displays), (110., 10.));
        assert_eq!(step((10., 10.), (-50., 5.), &displays), (0., 15.));
        // Below the smaller display there is nothing.
        assert_eq!(step((150., 40.), (0., 30.), &displays), (150., 49.));
    }

    #[test]
    fn a_small_tremble_of_the_mouse_is_not_a_takeover() {
        assert!(!moved_away((100., 100.), (105., 104.)));
        assert!(moved_away((100., 100.), (100., 110.)));
        assert!(moved_away((-100., 100.), (100., 100.)));
    }

    #[test]
    fn a_picture_is_scaled_down_to_the_longest_edge_and_never_up() {
        // Retina: 3024 pixels wide, reduced.
        assert_eq!(picture_size(LAPTOP, 2., 1568.), (1568, 1018));
        assert_eq!(picture_size(rect(0., 0., 1800., 1200.), 1., 1568.), (1568, 1045));
        // A tall display.
        assert_eq!(picture_size(rect(0., 0., 1080., 1920.), 1., 1568.), (882, 1568));
        // A small display at one pixel per point stays as it is.
        assert_eq!(picture_size(rect(0., 0., 1280., 800.), 1., 1568.), (1280, 800));
    }
}
