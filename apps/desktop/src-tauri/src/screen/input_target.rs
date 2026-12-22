//! Policy for the Live input adapter. It must not operate Desk's own windows,
//! in particular the local consent controls.
use super::windows::ScreenWindow;

const DESK_WINDOW: &str = "Live nie może klikać ani wpisywać w oknach Desk.";
const UNKNOWN_WINDOW: &str = "Nie można ustalić aplikacji docelowej. Nic nie wykonano.";

pub(super) fn allowed_owner(current: i32, pid: i32, bundle: Option<&str>) -> Result<i32, String> {
    if pid == current
        || bundle.is_some_and(|id| {
            ["local.desk2.app", "local.desk2.app.dev", "local.desk.app"].contains(&id)
        })
    {
        return Err(DESK_WINDOW.into());
    }
    if pid <= 0 || bundle.is_none_or(str::is_empty) {
        return Err(UNKNOWN_WINDOW.into());
    }
    Ok(pid)
}

/// The process and the window that get a click. `hit` is the number of the
/// window macOS itself would give a click at that point. The window list alone
/// cannot tell: it starts with windows that let clicks through, such as the
/// Dock's, which covers the whole display. A missing or unknown window is a
/// denial. The menu bar is drawn by the system but belongs to the application
/// in `front`.
pub(super) fn click_target(
    hit: i64,
    windows: &[ScreenWindow],
    owner: impl Fn(i32) -> Result<i32, String>,
    front: impl Fn() -> Result<i32, String>,
) -> Result<(i32, &ScreenWindow), String> {
    let window = windows
        .iter()
        .find(|window| hit > 0 && window.number == hit)
        .ok_or(UNKNOWN_WINDOW)?;
    let pid = match owner(window.pid) {
        Err(why) if window.is_menu_bar() && why == UNKNOWN_WINDOW => front()?,
        known => known?,
    };
    Ok((pid, window))
}

/// The process and the number of the window that get a click.
pub(super) type Receiver = (i32, i64);

/// `meant`: who would have got the click when the pointer set off. `agreed`: the
/// window from the question that the person has said yes to.
pub(super) fn still_there(meant: Receiver, agreed: Option<i64>, now: Receiver) -> Result<(), String> {
    (meant == now && agreed.is_none_or(|window| window == now.1))
        .then_some(())
        .ok_or_else(|| {
            tr!(
                "W tym miejscu pojawiło się inne okno. Desk go nie kliknął.",
                "Another window has appeared there. Desk did not click it."
            )
            .into()
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    const DESK: i32 = 10;
    const NOTES: i32 = 20;
    const DOCK: i32 = 5;

    fn on_layer(layer: i64, number: i64, pid: i32) -> ScreenWindow {
        let bounds = crate::screen::frame::Rect { x: 0., y: 0., w: 900., h: 600. };
        ScreenWindow { number, pid, layer, bounds, title: String::new() }
    }
    fn window(number: i64, pid: i32) -> ScreenWindow {
        on_layer(0, number, pid)
    }
    fn owner(pid: i32) -> Result<i32, String> {
        allowed_owner(DESK, pid, Some("test.notes"))
    }
    /// The process and the number of the window that get the click.
    fn click(hit: i64, windows: &[ScreenWindow]) -> Result<(i32, i64), String> {
        click_target(hit, windows, owner, || panic!("this is not the menu bar"))
            .map(|(pid, window)| (pid, window.number))
    }

    #[test]
    fn focused_input_requires_a_known_non_desk_application() {
        assert_eq!(allowed_owner(10, 20, Some("test.notes")), Ok(20));
        assert!(allowed_owner(10, 10, Some("test.other")).is_err());
        assert!(allowed_owner(10, 11, Some("local.desk2.app.dev")).is_err());
        assert!(allowed_owner(10, 0, None).is_err());
        assert!(allowed_owner(10, 22, None).is_err());
    }

    /// The Dock keeps an invisible window over the whole display, listed before
    /// every application. Clicks sent to its owner never reached the app.
    #[test]
    fn a_click_goes_to_the_window_macos_would_hit_not_to_the_first_one_listed() {
        let screen = [window(1, DOCK), window(2, NOTES)];
        assert_eq!(click(2, &screen), Ok((NOTES, 2)));
    }

    #[test]
    fn a_desk_window_hidden_behind_the_target_does_not_block_the_click() {
        let screen = [window(2, NOTES), window(3, DESK)];
        assert_eq!(click(2, &screen), Ok((NOTES, 2)));
    }

    #[test]
    fn a_click_on_desk_itself_is_refused_whatever_lies_behind_it() {
        let screen = [window(1, DOCK), window(3, DESK), window(2, NOTES)];
        assert_eq!(click(3, &screen), Err(DESK_WINDOW.into()));
    }

    #[test]
    fn a_click_without_a_known_window_is_refused() {
        let screen = [window(2, NOTES)];
        assert_eq!(click(0, &screen), Err(UNKNOWN_WINDOW.into()));
        // The window closed between the hit test and the list.
        assert_eq!(click(9, &screen), Err(UNKNOWN_WINDOW.into()));
    }

    /// The pointer needs a moment to get there, and the person has agreed to one window.
    #[test]
    fn a_click_does_not_go_to_a_window_that_has_come_over_the_place() {
        let notes = (NOTES, 2);
        assert_eq!(still_there(notes, None, notes), Ok(()));
        assert_eq!(still_there(notes, Some(2), notes), Ok(()));
        // A question that the same application has just opened there.
        assert!(still_there(notes, None, (NOTES, 7)).is_err());
        assert!(still_there(notes, None, (DOCK, 2)).is_err());
        // It was there before the pointer set off, but the person has seen another one.
        assert!(still_there(notes, Some(3), notes).is_err());
    }

    /// The menu bar is drawn by the window server, a process without a bundle.
    #[test]
    fn a_click_on_the_menu_bar_goes_to_the_application_in_front() {
        const SERVER: i32 = 3;
        let bar = [on_layer(24, 4, SERVER)];
        let owner = |pid| allowed_owner(DESK, pid, (pid != SERVER).then_some("test.notes"));
        let click = |windows: &[ScreenWindow], front: i32| {
            click_target(4, windows, owner, || allowed_owner(DESK, front, Some("test.notes"))).map(|(pid, _)| pid)
        };
        assert_eq!(click(&bar, NOTES), Ok(NOTES));
        assert_eq!(click(&bar, DESK), Err(DESK_WINDOW.into()));
        // Another nameless window of the system is still nobody's.
        assert_eq!(click(&[on_layer(20, 4, SERVER)], NOTES), Err(UNKNOWN_WINDOW.into()));
        // Desk's own window at the height of the menu bar is Desk.
        assert_eq!(click(&[on_layer(24, 4, DESK)], NOTES), Err(DESK_WINDOW.into()));
    }
}
