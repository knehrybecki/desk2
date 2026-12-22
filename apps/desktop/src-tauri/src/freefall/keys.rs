//! Keys pressed with Command while the bar has the keyboard.

/// What a text field does itself. In a window it comes from the menu, but
/// Desk's menu has no "Select All" or "Undo", and the bar belongs to no window.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Edit {
    SelectAll,
    Copy,
    Cut,
    Paste,
    Undo,
    Redo,
}

/// Everything that is not editing ends in the bar: Command and Q pressed in it
/// must not quit Desk.
pub fn editing(key: &str, shift: bool, option_or_control: bool) -> Option<Edit> {
    if option_or_control {
        return None;
    }
    match (key.to_ascii_lowercase().as_str(), shift) {
        ("a", false) => Some(Edit::SelectAll),
        ("c", false) => Some(Edit::Copy),
        ("x", false) => Some(Edit::Cut),
        ("v", false) => Some(Edit::Paste),
        ("z", false) => Some(Edit::Undo),
        ("z", true) => Some(Edit::Redo),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::{Edit, editing};

    #[test]
    fn the_shortcuts_of_a_text_field_work_in_the_bar() {
        for (key, shift, edit) in [
            ("a", false, Edit::SelectAll),
            ("c", false, Edit::Copy),
            ("x", false, Edit::Cut),
            ("v", false, Edit::Paste),
            ("z", false, Edit::Undo),
            ("Z", true, Edit::Redo),
        ] {
            assert_eq!(editing(key, shift, false), Some(edit), "Command and {key}");
        }
    }

    #[test]
    fn no_other_shortcut_leaves_the_bar() {
        // Quit, close the window, hide Desk, a new session, options.
        for key in ["q", "w", "h", "m", "n", "o", ",", ""] {
            assert_eq!(editing(key, false, false), None, "Command and {key}");
        }
        // Command, Shift and A changes the account in Desk; with Option, V pastes elsewhere.
        assert_eq!(editing("A", true, false), None);
        assert_eq!(editing("v", false, true), None);
    }
}
