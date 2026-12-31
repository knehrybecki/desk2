//! Key names the agent may press, shared by the validation and the
//! CoreGraphics backend. Names are lowercase; combos join with `+`.
use serde::Deserialize;

#[derive(Debug, PartialEq, Clone, Copy, Default, Deserialize)]
pub struct Modifiers {
    pub cmd: bool,
    pub shift: bool,
    pub alt: bool,
    pub ctrl: bool,
}

/// macOS virtual key code of a named key (ANSI layout).
pub fn keycode(name: &str) -> Option<u16> {
    Some(match name {
        "return" | "enter" => 0x24,
        "tab" => 0x30,
        "space" => 0x31,
        "backspace" | "delete" => 0x33,
        "escape" | "esc" => 0x35,
        "left" => 0x7B,
        "right" => 0x7C,
        "down" => 0x7D,
        "up" => 0x7E,
        "home" => 0x73,
        "end" => 0x77,
        "pageup" => 0x74,
        "pagedown" => 0x79,
        "a" => 0x00, "s" => 0x01, "d" => 0x02, "f" => 0x03, "h" => 0x04, "g" => 0x05,
        "z" => 0x06, "x" => 0x07, "c" => 0x08, "v" => 0x09, "b" => 0x0B, "q" => 0x0C,
        "w" => 0x0D, "e" => 0x0E, "r" => 0x0F, "y" => 0x10, "t" => 0x11, "o" => 0x1F,
        "[" => 0x21, "]" => 0x1E,
        "u" => 0x20, "i" => 0x22, "p" => 0x23, "l" => 0x25, "j" => 0x26, "k" => 0x28,
        "n" => 0x2D, "m" => 0x2E,
        "1" => 0x12, "2" => 0x13, "3" => 0x14, "4" => 0x15, "5" => 0x17, "6" => 0x16,
        "7" => 0x1A, "8" => 0x1C, "9" => 0x19, "0" => 0x1D,
        _ => return None,
    })
}

/// The key of a combination that is not a modifier, wherever it stands in it.
pub fn key_name(combo: &str) -> String {
    combo.split('+').map(|part| part.trim().to_ascii_lowercase()).find(|part| keycode(part).is_some()).unwrap_or_default()
}

/// Parses `cmd+shift+t`, `return`, `escape`. Exactly one non-modifier key.
pub fn parse_combo(text: &str) -> Result<(u16, Modifiers), String> {
    let mut mods = Modifiers::default();
    let mut key = None;
    for part in text.split('+') {
        match part.trim().to_ascii_lowercase().as_str() {
            "cmd" | "command" | "meta" => mods.cmd = true,
            "shift" => mods.shift = true,
            "alt" | "option" => mods.alt = true,
            "ctrl" | "control" => mods.ctrl = true,
            other => {
                let code = keycode(other).ok_or_else(|| format!("Unknown key: {other}"))?;
                if key.replace(code).is_some() {
                    return Err("Only one key per combination".into());
                }
            }
        }
    }
    key.map(|k| (k, mods)).ok_or_else(|| "No key in combination".into())
}

/// Where the keyboard goes, as far as the application tells.
#[derive(Debug, PartialEq, Clone, Copy)]
pub enum Focus {
    /// A password field.
    Secret,
    /// An ordinary field for text.
    Field,
    /// Something else, or it does not say.
    Unknown,
}

/// Who has switched on the secure keyboard of macOS, as programs do while a
/// password is typed.
#[derive(Debug, PartialEq, Clone, Copy)]
pub enum SecureInput {
    Off,
    /// The application that would get the keys, or nobody can tell which.
    Here,
    /// Another one, which may hold it without a password on the screen.
    Elsewhere,
}

/// Desk writes nothing there.
pub fn password_field(focus: Focus, secure: SecureInput) -> bool {
    match (focus, secure) {
        (Focus::Secret, _) | (_, SecureInput::Here) => true,
        (Focus::Unknown, SecureInput::Elsewhere) => true,
        _ => false,
    }
}

/// An agent writes combinations as on a Mac. On a PC ⌘ is Ctrl; the Windows key would lock the screen or open "Run".
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub fn for_pc(mods: Modifiers) -> Modifiers {
    Modifiers { ctrl: mods.ctrl || mods.cmd, cmd: false, ..mods }
}

/// Outside macOS Escape is a global shortcut of Desk while it works: the key would come back as the person's stop.
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub fn refuse_stop_key(name: &str) -> Result<(), String> {
    if !matches!(name, "escape" | "esc") {
        return Ok(());
    }
    Err(tr!(
        "Klawisz Esc zatrzymuje tu Deska, więc Desk go nie naciska. Zamknij to przyciskiem.",
        "Here the Esc key stops Desk, so Desk does not press it. Close this with a button."
    )
    .into())
}

/// Windows and Linux have no switch like the secure keyboard of macOS that would tell of a password nobody has named, so
/// where the keys go must be known.
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub fn refuse_unless_field(focus: Focus) -> Result<(), String> {
    match focus {
        Focus::Field => Ok(()),
        Focus::Secret => Err(tr!("To pole hasła. Desk nic w nim nie wpisuje.", "This is a password field. Desk types nothing into it.").into()),
        Focus::Unknown => Err(tr!(
            "Desk nie widzi, czy to pole hasła, więc nic nie wpisał.",
            "Desk cannot see whether this is a password field, so it typed nothing."
        )
        .into()),
    }
}

/// This key puts characters into a field: a letter, a digit, the space, or paste.
pub fn writes(code: u16, mods: Modifiers) -> bool {
    let paste = mods.cmd && Some(code) == keycode("v");
    let printed = !mods.cmd
        && !mods.ctrl
        && (Some(code) == keycode("space")
            || "abcdefghijklmnopqrstuvwxyz0123456789[]".chars().any(|c| keycode(c.encode_utf8(&mut [0; 4])) == Some(code)));
    paste || printed
}

/// A text in parts that one keyboard event carries: at most 16 UTF-16 units,
/// and a tab or a new line ends a part, because it may move to another field.
pub fn parts(text: &str) -> Vec<String> {
    let mut parts = Vec::new();
    let mut part = String::new();
    let mut units = 0;
    for c in text.chars() {
        if units + c.len_utf16() > 16 {
            parts.push(std::mem::take(&mut part));
            units = 0;
        }
        part.push(c);
        units += c.len_utf16();
        if matches!(c, '\t' | '\n' | '\r') {
            parts.push(std::mem::take(&mut part));
            units = 0;
        }
    }
    if !part.is_empty() {
        parts.push(part);
    }
    parts
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nothing_is_written_into_a_password_field() {
        assert!(password_field(Focus::Secret, SecureInput::Off), "the application says so");
        assert!(password_field(Focus::Field, SecureInput::Here), "a password that looks like any field");
        assert!(password_field(Focus::Unknown, SecureInput::Elsewhere), "nobody knows where the keys go");
        assert!(!password_field(Focus::Field, SecureInput::Elsewhere), "another application holds secure input");
        assert!(!password_field(Focus::Field, SecureInput::Off));
        assert!(!password_field(Focus::Unknown, SecureInput::Off));
        assert!(refuse_unless_field(Focus::Field).is_ok());
        assert!(refuse_unless_field(Focus::Secret).is_err() && refuse_unless_field(Focus::Unknown).is_err());
        assert!(refuse_stop_key("escape").is_err() && refuse_stop_key("esc").is_err());
        assert!(refuse_stop_key("return").is_ok());
        let pc = for_pc(Modifiers { cmd: true, shift: true, alt: false, ctrl: false });
        assert!(pc.ctrl && !pc.cmd && pc.shift);
        for combo in ["a", "shift+b", "alt+a", "7", "space", "cmd+v", "cmd+shift+v"] {
            let (code, mods) = parse_combo(combo).unwrap();
            assert!(writes(code, mods), "{combo}");
        }
        for combo in ["return", "tab", "escape", "backspace", "cmd+a", "cmd+c", "ctrl+a", "down"] {
            let (code, mods) = parse_combo(combo).unwrap();
            assert!(!writes(code, mods), "{combo}");
        }
    }

    #[test]
    fn a_text_is_typed_in_parts_that_end_where_the_field_may_change() {
        assert_eq!(parts("ala\tma\nkota"), ["ala\t", "ma\n", "kota"]);
        assert_eq!(parts(&"x".repeat(33)).iter().map(String::len).collect::<Vec<_>>(), [16, 16, 1]);
        // Never half of a surrogate pair.
        assert_eq!(parts("abcdefghijklmno😀"), ["abcdefghijklmno", "😀"]);
        assert!(parts("").is_empty());
    }

    #[test]
    fn combos_parse_with_modifiers_and_reject_unknown_or_double_keys() {
        assert_eq!(parse_combo("return"), Ok((0x24, Modifiers::default())));
        let (code, mods) = parse_combo("Cmd+Shift+T").unwrap();
        assert_eq!(code, 0x11);
        assert!(mods.cmd && mods.shift && !mods.alt && !mods.ctrl);
        for (combo, name) in [("return+cmd", "return"), ("Delete+Cmd", "delete"), ("shift + return", "return"), ("cmd+shift+d", "d")] {
            assert_eq!(key_name(combo), name, "{combo}");
        }
        for bad in ["", "cmd+", "f13", "a+b", "cmd+shift", "hyper+a"] {
            assert!(parse_combo(bad).is_err(), "{bad}");
        }
    }
}
