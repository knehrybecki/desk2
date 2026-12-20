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
        "u" => 0x20, "i" => 0x22, "p" => 0x23, "l" => 0x25, "j" => 0x26, "k" => 0x28,
        "n" => 0x2D, "m" => 0x2E,
        "1" => 0x12, "2" => 0x13, "3" => 0x14, "4" => 0x15, "5" => 0x17, "6" => 0x16,
        "7" => 0x1A, "8" => 0x1C, "9" => 0x19, "0" => 0x1D,
        _ => return None,
    })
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn combos_parse_with_modifiers_and_reject_unknown_or_double_keys() {
        assert_eq!(parse_combo("return"), Ok((0x24, Modifiers::default())));
        let (code, mods) = parse_combo("Cmd+Shift+T").unwrap();
        assert_eq!(code, 0x11);
        assert!(mods.cmd && mods.shift && !mods.alt && !mods.ctrl);
        for bad in ["", "cmd+", "f13", "a+b", "cmd+shift", "hyper+a"] {
            assert!(parse_combo(bad).is_err(), "{bad}");
        }
    }
}
