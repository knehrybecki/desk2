//! Policy for the legacy Live input adapter. It must not operate Desk's own
//! windows, in particular the local consent controls.

const DESK_WINDOW: &str = "Live nie może klikać ani wpisywać w oknach Desk.";
const UNKNOWN_WINDOW: &str = "Nie można ustalić aplikacji docelowej. Nic nie wykonano.";

#[derive(Clone, Copy)]
pub(super) struct WindowAtPoint {
    pub pid: i32,
    pub bounds: [f64; 4],
}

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

/// Quartz's snapshot is in front-to-back order. Guard Desk rectangles even
/// behind another window: input must never fall through to Desk if a window
/// closes or changes order. An ambiguous or missing target is a denial.
pub(super) fn pointer_owner(
    x: f64,
    y: f64,
    stack: impl IntoIterator<Item = WindowAtPoint>,
    owner: impl Fn(i32) -> Result<i32, String>,
) -> Result<i32, String> {
    if !x.is_finite() || !y.is_finite() {
        return Err(UNKNOWN_WINDOW.into());
    }
    let mut front = None;
    for WindowAtPoint {
        pid,
        bounds: [left, top, w, h],
    } in stack
    {
        if ![left, top, w, h].iter().all(|n| n.is_finite()) || w < 0. || h < 0. {
            return Err(UNKNOWN_WINDOW.into());
        }
        if x >= left && x < left + w && y >= top && y < top + h {
            let pid = owner(pid)?;
            front.get_or_insert(pid);
        }
    }
    front.ok_or_else(|| UNKNOWN_WINDOW.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn focused_input_requires_a_known_non_desk_application() {
        assert_eq!(allowed_owner(10, 20, Some("test.notes")), Ok(20));
        assert!(allowed_owner(10, 10, Some("test.other")).is_err());
        assert!(allowed_owner(10, 11, Some("local.desk2.app.dev")).is_err());
        assert!(allowed_owner(10, 0, None).is_err());
        assert!(allowed_owner(10, 22, None).is_err());
    }

    #[test]
    fn pointer_requires_a_known_window_at_the_exact_point_and_excludes_desk_overlap() {
        let window = |pid, x| WindowAtPoint {
            pid,
            bounds: [x, 0., 100., 100.],
        };
        let owner = |pid| allowed_owner(10, pid, Some("test.notes"));
        assert_eq!(pointer_owner(10., 10., [window(20, 0.)], owner), Ok(20));
        assert!(pointer_owner(10., 10., [window(20, 0.), window(10, 0.)], owner).is_err());
        assert!(pointer_owner(10., 10., [window(10, 0.), window(20, 0.)], owner).is_err());
        assert_eq!(
            pointer_owner(210., 10., [window(10, 0.), window(20, 200.)], owner),
            Ok(20)
        );
        assert!(pointer_owner(100., 10., [window(20, 0.)], owner).is_err());
        assert!(pointer_owner(f64::NAN, 10., [window(20, 0.)], owner).is_err());
    }
}
