//! Where the bar's window stands and how big it is. Pure arithmetic in AppKit
//! points: the desktop starts at the bottom left corner of the main display and
//! y grows upwards.
pub type Size = (f64, f64);

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Frame {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// The bar is drawn in the top middle of a page of this size (pasek.css).
pub const PAGE: Size = (640., 480.);

/// The concave corners that join the bar with the edge stand out this much.
const CORNER: f64 = 14.;

/// The window of a bar of this size, hanging from the top edge of the display.
/// It is as tight as it can be: a window catches clicks also where it is clear.
pub fn hanging(display: Frame, size: Size) -> Frame {
    let w = (size.0.max(0.).ceil() + 2. * CORNER).min(PAGE.0);
    let h = size.1.max(1.).ceil().min(PAGE.1);
    Frame {
        x: (display.x + (display.w - w) / 2.).round(),
        y: display.y + display.h - h,
        w,
        h,
    }
}

/// The window of a bar of this size, hanging from the top edge of the display
/// in top-down coordinates (Windows and Linux, where `display.y` is the top edge).
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub fn hanging_top_down(display: Frame, size: Size) -> Frame {
    let w = (size.0.max(0.).ceil() + 2. * CORNER).min(PAGE.0);
    let h = size.1.max(1.).ceil().min(PAGE.1);
    Frame {
        x: (display.x + (display.w - w) / 2.).round(),
        y: display.y.round(),
        w,
        h,
    }
}

/// The place of the notch on its display.
pub fn notch(display: Frame, (w, h): Size) -> Frame {
    Frame { x: display.x + (display.w - w) / 2., y: display.y + display.h - h, w, h }
}

/// The size of the window while the bar grows or shrinks to a new size.
pub fn during(old: Size, new: Size) -> Size {
    (old.0.max(new.0), old.1.max(new.1))
}

/// The place the window takes. The page moves the bar to its new size for a
/// moment, and the window must be large enough for all of that way.
#[derive(Default)]
pub struct Room {
    taken: Size,
    wanted: Size,
    change: u64,
}

impl Room {
    /// The place it has at this moment.
    pub fn taken(&self) -> Size {
        self.taken
    }

    /// The bar starts to change its size: the place it needs from now on, and
    /// the number of this change.
    pub fn change(&mut self, to: Size) -> (Size, u64) {
        self.taken = during(self.taken, to);
        self.wanted = to;
        self.change += 1;
        (self.taken, self.change)
    }

    /// The bar stands still again: its exact size, unless it has started to
    /// change once more.
    pub fn settled(&mut self, change: u64) -> Option<Size> {
        if change != self.change {
            return None;
        }
        self.taken = self.wanted;
        Some(self.taken)
    }
}

/// The display with the pointer, or the first one.
pub fn with_pointer(displays: &[Frame], (x, y): (f64, f64)) -> Option<usize> {
    displays
        .iter()
        .position(|d| x >= d.x && x < d.x + d.w && y > d.y && y <= d.y + d.h)
        .or_else(|| (!displays.is_empty()).then_some(0))
}

#[cfg(test)]
mod tests {
    use super::*;

    const BUILT_IN: Frame = Frame { x: 0., y: 0., w: 1512., h: 982. };
    const LEFT_OF_IT: Frame = Frame { x: -3440., y: 0., w: 3440., h: 1440. };

    #[test]
    fn the_bar_hangs_in_the_middle_of_the_top_edge_with_room_for_its_corners() {
        // 14 points on each side for the corners that join it with the edge.
        assert_eq!(hanging(BUILT_IN, (540., 100.)), Frame { x: 472., y: 882., w: 568., h: 100. });
        assert_eq!(hanging(LEFT_OF_IT, (540., 100.)), Frame { x: -2004., y: 1340., w: 568., h: 100. });
        // Top-down coordinates (Windows / Linux): y stays at the top edge of the display.
        assert_eq!(hanging_top_down(BUILT_IN, (540., 100.)), Frame { x: 472., y: 0., w: 568., h: 100. });
        assert_eq!(hanging_top_down(LEFT_OF_IT, (540., 100.)), Frame { x: -2004., y: 0., w: 568., h: 100. });
    }

    #[test]
    fn a_closed_bar_waits_for_a_click_exactly_over_the_notch() {
        assert_eq!(notch(BUILT_IN, (185., 32.)), Frame { x: 663.5, y: 950., w: 185., h: 32. });
    }

    #[test]
    fn the_window_stands_on_whole_points_so_the_text_stays_sharp() {
        let odd = Frame { w: 1511., ..BUILT_IN };
        assert_eq!(hanging(odd, (540., 99.6)), Frame { x: 472., y: 882., w: 568., h: 100. });
    }

    #[test]
    fn the_window_never_outgrows_the_page_it_shows() {
        assert_eq!(hanging(BUILT_IN, (9000., 9000.)), Frame { x: 436., y: 502., w: 640., h: 480. });
        assert_eq!(hanging(BUILT_IN, (f64::NAN, -5.)), Frame { x: 742., y: 981., w: 28., h: 1. });
    }

    #[test]
    fn a_growing_bar_is_never_cut_and_a_shrinking_one_keeps_its_room_until_it_is_small() {
        assert_eq!(during((350., 64.), (540., 178.)), (540., 178.));
        assert_eq!(during((540., 178.), (350., 64.)), (540., 178.));
        assert_eq!(during((350., 200.), (540., 100.)), (540., 200.));
    }

    #[test]
    fn the_window_shrinks_only_after_the_bar_did() {
        let mut room = Room::default();
        let (size, first) = room.change((540., 178.));
        assert_eq!(size, (540., 178.));
        assert_eq!(room.settled(first), Some((540., 178.)));
        let (size, second) = room.change((350., 64.));
        assert_eq!(size, (540., 178.), "still drawn at its old size");
        assert_eq!(room.taken(), (540., 178.), "also when a display changes in the meantime");
        assert_eq!(room.settled(second), Some((350., 64.)));
        assert_eq!(room.change((350., 64.)).0, (350., 64.));
    }

    #[test]
    fn a_bar_that_changes_again_on_its_way_is_not_cut() {
        let mut room = Room::default();
        let (_, open) = room.change((540., 178.));
        room.settled(open);
        let (_, small) = room.change((350., 64.));
        let (size, tall) = room.change((400., 300.));
        // It may still be drawn at 178 by 540 on the way to 64, and grows to 300.
        assert_eq!(size, (540., 300.));
        assert_eq!(room.settled(small), None, "the first change is over, the bar still moves");
        assert_eq!(room.settled(tall), Some((400., 300.)));
    }

    #[test]
    fn the_bar_opens_on_the_display_with_the_pointer() {
        let displays = [BUILT_IN, LEFT_OF_IT];
        assert_eq!(with_pointer(&displays, (700., 500.)), Some(0));
        assert_eq!(with_pointer(&displays, (-10., 1200.)), Some(1));
        assert_eq!(with_pointer(&displays, (-1., 982.)), Some(1));
        // At the very top edge the pointer reports the height of the display itself.
        assert_eq!(with_pointer(&displays, (-1700., 1440.)), Some(1));
        // Between displays, for example while one is being unplugged.
        assert_eq!(with_pointer(&displays, (9000., 9000.)), Some(0));
        assert_eq!(with_pointer(&[], (0., 0.)), None);
    }
}
