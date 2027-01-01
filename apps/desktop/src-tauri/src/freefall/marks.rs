//! What Desk draws over the other applications: the agent's labels and the
//! place of a click it asks about. Desk's window counts it from the agent's
//! picture (barMarks in lib/bar.ts) and the page marks.html draws it.
use super::shape::Frame;
use serde::{Deserialize, Serialize};

/// A part of the desktop in points, y downwards.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
pub struct Area {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
struct Label {
    x: f64,
    y: f64,
    text: String,
    /// Not a caption of the agent but a number of a short command; the page knows the kinds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    kind: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
struct Target {
    x: f64,
    y: f64,
    /// The button that is there.
    #[serde(skip_deserializing)]
    around: Option<Area>,
    /// The part of the area that the question is about, when it is not a button: where Desk would draw.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ring: Option<Area>,
}

/// The area starts at the top left corner of the main display, all the rest is
/// counted from the corner of the area.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Marks {
    area: Area,
    labels: Vec<Label>,
    target: Option<Target>,
}

impl Marks {
    /// Where the click would go, on the desktop.
    pub fn place(&self) -> Option<(f64, f64)> {
        self.target.map(|to| (self.area.x + to.x, self.area.y + to.y))
    }

    /// Draws the ring around the part that came with the question. False: nothing came, so the button there gets it.
    pub fn ringed(&mut self) -> bool {
        let Some(target) = &mut self.target else { return false };
        target.around = target.ring.or(target.around);
        target.ring.is_some()
    }

    /// The middle of the area on the desktop.
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    pub fn middle(&self) -> (f64, f64) {
        (self.area.x + self.area.width / 2., self.area.y + self.area.height / 2.)
    }

    /// The same drawing for a page that has `scale` pixels of the desktop in one of its own.
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    pub fn scaled(mut self, scale: f64) -> Self {
        let area = |a: Area| Area { x: a.x / scale, y: a.y / scale, width: a.width / scale, height: a.height / scale };
        self.area = area(self.area);
        for label in &mut self.labels {
            (label.x, label.y) = (label.x / scale, label.y / scale);
        }
        if let Some(target) = &mut self.target {
            (target.x, target.y) = (target.x / scale, target.y / scale);
            (target.around, target.ring) = (target.around.map(area), target.ring.map(area));
        }
        self
    }

    /// The corner and the size of the area on the desktop.
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    pub fn place_on_desktop(&self) -> (f64, f64, f64, f64) {
        (self.area.x, self.area.y, self.area.width, self.area.height)
    }

    /// The button at that place, on the desktop: x, y, width and height.
    pub fn surround(&mut self, (x, y, width, height): (f64, f64, f64, f64)) {
        if let Some(target) = &mut self.target {
            target.around = Some(Area { x: x - self.area.x, y: y - self.area.y, width, height });
        }
    }

    /// The window over the area, in AppKit points, on a desktop whose main
    /// display is `main` points high.
    pub fn window(&self, main: f64) -> Frame {
        let Area { x, y, width: w, height: h } = self.area;
        Frame { x, y: main - (y + h), w, h }
    }
}

/// What is drawn at the moment.
#[derive(Default)]
pub struct Board {
    marks: Option<Marks>,
    turn: u64,
}

impl Board {
    pub const fn new() -> Self {
        Self { marks: None, turn: 0 }
    }

    pub fn marks(&self) -> Option<&Marks> {
        self.marks.as_ref()
    }

    /// Draws this instead of what was there. Returns the number of the change.
    pub fn draw(&mut self, marks: Option<Marks>) -> u64 {
        self.marks = marks;
        self.turn += 1;
        self.turn
    }

    /// Only labels: the person may do on the screen what they tell about.
    pub fn is_a_hint(&self) -> bool {
        self.marks.as_ref().is_some_and(|marks| marks.target.is_none())
    }

    /// Nothing has been drawn since that change, which took everything away.
    pub fn empty_since(&self, turn: u64) -> bool {
        self.marks.is_none() && self.turn == turn
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// On a display to the left of the main one and higher: 982 points high is
    /// the main one, 1800 by 1200 the part of the other that the agent has seen.
    fn marks(labels: serde_json::Value, target: serde_json::Value) -> Marks {
        let area = json!({ "x": -2013, "y": -458, "width": 1800, "height": 1200 });
        serde_json::from_value(json!({ "area": area, "labels": labels, "target": target })).unwrap()
    }
    fn labels() -> Marks {
        marks(json!([{ "x": 900, "y": 120, "text": "Tu" }]), json!(null))
    }
    fn question() -> Marks {
        marks(json!([]), json!({ "x": 450, "y": 600 }))
    }

    /// BarMarks in lib/bar.ts comes in, Drawn in routes/marks.tsx goes out.
    #[test]
    fn the_page_gets_what_the_window_gave_and_the_button_at_the_place() {
        let mut drawn = question();
        assert_eq!(drawn.place(), Some((-1563., 142.)));
        drawn.surround((-1600., 130., 84., 32.));
        assert_eq!(
            serde_json::to_value(&drawn).unwrap(),
            json!({
                "area": { "x": -2013.0, "y": -458.0, "width": 1800.0, "height": 1200.0 },
                "labels": [],
                "target": { "x": 450.0, "y": 600.0, "around": { "x": 413.0, "y": 588.0, "width": 84.0, "height": 32.0 } },
            })
        );
        let page = serde_json::to_value(labels()).unwrap();
        assert_eq!(page["labels"], json!([{ "x": 900.0, "y": 120.0, "text": "Tu" }]));
        assert_eq!(page["target"], json!(null));
        assert_eq!(labels().place(), None);
    }

    #[test]
    fn the_window_lies_exactly_over_the_part_of_the_desktop_in_the_picture() {
        // Its bottom edge is at 742 from the top of the main display, so 240 from its bottom.
        assert_eq!(labels().window(982.), Frame { x: -2013., y: 240., w: 1800., h: 1200. });
    }

    #[test]
    fn the_window_goes_away_only_when_nothing_new_was_drawn_while_the_page_faded_out() {
        let mut board = Board::new();
        board.draw(Some(labels()));
        let gone = board.draw(None);
        assert!(board.empty_since(gone));
        let shown = board.draw(Some(question()));
        assert_eq!(board.marks(), Some(&question()));
        assert!(!board.empty_since(gone), "there is something to see again");
        assert!(!board.empty_since(shown));
        let again = board.draw(None);
        assert!(!board.empty_since(gone), "this one still fades out");
        assert!(board.empty_since(again));
    }

    #[test]
    fn a_question_about_a_part_of_a_window_gets_its_ring_from_the_question() {
        let mut drawn = marks(json!([]), json!({ "x": 450, "y": 600, "ring": { "x": 100, "y": 200, "width": 700, "height": 800 } }));
        assert!(drawn.ringed());
        // A page at 200%: half as many pixels of its own.
        let page = serde_json::to_value(drawn.scaled(2.)).unwrap();
        assert_eq!(page["target"]["around"], json!({ "x": 50.0, "y": 100.0, "width": 350.0, "height": 400.0 }));
        assert_eq!(page["area"]["width"], json!(900.0));
        assert!(!question().ringed());
    }

    /// Labels go away when the person goes on in another application, and a
    /// question waits where it is, also with a label beside it.
    #[test]
    fn only_labels_without_a_question_are_a_hint() {
        let mut board = Board::new();
        assert!(!board.is_a_hint());
        board.draw(Some(labels()));
        assert!(board.is_a_hint());
        board.draw(Some(question()));
        assert!(!board.is_a_hint());
        board.draw(Some(marks(json!([{ "x": 1, "y": 1, "text": "Tu" }]), json!({ "x": 450, "y": 600 }))));
        assert!(!board.is_a_hint());
        board.draw(None);
        assert!(!board.is_a_hint());
    }
}
