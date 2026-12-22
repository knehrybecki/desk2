//! The windows on the screen as macOS lists them, front to back. Reading the
//! list needs no permission; titles come only with Screen Recording.
use super::frame::Rect;

/// Windows of applications are below this layer. The Dock, the menu bar and open
/// menus are above it, with titles that no person ever sees.
const DOCK: i64 = 20;
/// The menu bar is a window of the system on this layer.
const MENU_BAR: i64 = 24;
/// Applications keep tiny helper windows next to the ones people see.
const SMALLEST: f64 = 50.;

#[derive(Clone, Debug, PartialEq)]
pub(super) struct ScreenWindow {
    /// Quartz number, the same as long as the window lives.
    pub number: i64,
    pub pid: i32,
    pub layer: i64,
    pub bounds: Rect,
    pub title: String,
}

impl ScreenWindow {
    pub(super) fn is_menu_bar(&self) -> bool {
        self.layer == MENU_BAR
    }

    /// The title that the person knows it by; empty when there is none.
    pub(super) fn name(&self) -> &str {
        if self.layer < DOCK { &self.title } else { "" }
    }
}

/// The window the person works in when the application `pid` is in front.
pub(super) fn working_window(windows: &[ScreenWindow], pid: i32) -> Option<&ScreenWindow> {
    windows.iter().find(|window| {
        window.pid == pid
            && window.layer == 0
            && window.bounds.w >= SMALLEST
            && window.bounds.h >= SMALLEST
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn window(number: i64, pid: i32, layer: i64, w: f64, h: f64) -> ScreenWindow {
        ScreenWindow { number, pid, layer, bounds: Rect { x: 0., y: 0., w, h }, title: String::new() }
    }

    #[test]
    fn the_working_window_is_the_first_ordinary_one_of_the_front_application() {
        let screen = [
            window(1, 20, 25, 300., 200.), // its menu bar item
            window(2, 30, 0, 900., 600.),  // another application
            window(3, 20, 0, 1., 1.),      // its helper
            window(4, 20, 0, 900., 600.),
            window(5, 20, 0, 800., 500.),
        ];
        assert_eq!(working_window(&screen, 20).map(|w| w.number), Some(4));
    }

    /// A question about a click names the window. "Menubar" or "Item-0" would
    /// tell the person nothing.
    #[test]
    fn only_a_window_of_an_application_has_a_name() {
        let name = |layer| {
            let titled = ScreenWindow { title: "Plan".into(), ..window(1, 20, layer, 900., 600.) };
            titled.name().to_string()
        };
        // An ordinary window, a floating one, a question of the application.
        assert_eq!([0, 3, 8].map(name), ["Plan"; 3]);
        // The Dock, the menu bar, an icon in it, an open menu.
        assert_eq!([20, 24, 25, 101].map(name), [""; 4]);
    }

    #[test]
    fn an_application_without_windows_has_no_working_window() {
        let screen = [window(2, 30, 0, 900., 600.), window(3, 20, 25, 300., 200.)];
        assert_eq!(working_window(&screen, 20), None);
    }
}
