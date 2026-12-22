//! Which box on the screen a click at a place would press.
use super::frame::Rect;

/// Anything larger is a page, a list or a text, not one thing to press.
const LARGEST: (f64, f64) = (640., 200.);

/// The box of the button, link or field at `place`. `chain` is what the
/// application has there: the thing itself first, then what it lies in.
pub(super) fn around(place: (f64, f64), chain: &[(String, Rect)]) -> Option<Rect> {
    let there = |b: &Rect| {
        let (x, y) = (place.0 - b.x, place.1 - b.y);
        x >= 0. && x < b.w && y >= 0. && y < b.h && b.w <= LARGEST.0 && b.h <= LARGEST.1
    };
    chain
        .iter()
        .find(|(role, b)| pressed(role) && there(b))
        .or_else(|| chain.first().filter(|(_, b)| there(b)))
        .map(|(_, b)| *b)
}

fn pressed(role: &str) -> bool {
    matches!(
        role,
        "AXButton"
            | "AXLink"
            | "AXMenuItem"
            | "AXMenuBarItem"
            | "AXMenuButton"
            | "AXPopUpButton"
            | "AXCheckBox"
            | "AXRadioButton"
            | "AXSwitch"
            | "AXTab"
            | "AXTextField"
            | "AXTextArea"
            | "AXComboBox"
            | "AXDisclosureTriangle"
            | "AXDockItem"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const fn rect(x: f64, y: f64, w: f64, h: f64) -> Rect {
        Rect { x, y, w, h }
    }
    const PLACE: (f64, f64) = (-1000., 200.);
    const WINDOW: Rect = rect(-1900., -300., 1500., 900.);

    fn at(chain: &[(&str, Rect)]) -> Option<Rect> {
        let chain: Vec<_> = chain.iter().map(|(role, rect)| (role.to_string(), *rect)).collect();
        around(PLACE, &chain)
    }

    #[test]
    fn a_word_or_an_icon_in_a_button_means_the_whole_button() {
        let button = rect(-1040., 184., 84., 32.);
        let chain = [
            ("AXStaticText", rect(-1020., 192., 44., 16.)),
            ("AXGroup", rect(-1030., 188., 64., 24.)),
            ("AXButton", button),
            ("AXWindow", WINDOW),
        ];
        assert_eq!(at(&chain), Some(button));
    }

    #[test]
    fn a_small_thing_that_is_no_button_is_shown_by_itself() {
        let cell = rect(-1100., 190., 240., 24.);
        assert_eq!(at(&[("AXCell", cell), ("AXTable", rect(-1500., 0., 900., 500.))]), Some(cell));
    }

    /// A frame around a whole page or text says nothing about the place.
    #[test]
    fn a_large_thing_has_no_box() {
        assert_eq!(at(&[("AXWebArea", rect(-1900., -200., 1500., 800.)), ("AXWindow", WINDOW)]), None);
        assert_eq!(at(&[("AXTextArea", rect(-1900., -200., 1500., 800.))]), None);
        assert_eq!(at(&[]), None);
    }

    /// Some applications give old or empty frames.
    #[test]
    fn a_box_that_is_not_at_the_place_is_not_shown() {
        assert_eq!(at(&[("AXButton", rect(300., 184., 84., 32.))]), None);
        assert_eq!(at(&[("AXButton", rect(-1000., 200., 0., 0.))]), None);
        assert_eq!(at(&[("AXButton", rect(f64::NAN, 184., 84., 32.))]), None);
        let link = rect(-1030., 190., 90., 18.);
        assert_eq!(at(&[("AXImage", rect(0., 0., 16., 16.)), ("AXLink", link)]), Some(link));
    }
}
