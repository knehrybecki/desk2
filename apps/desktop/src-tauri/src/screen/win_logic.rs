//! Platform-independent Windows UI Automation & SendInput logic so that tree
//! conversion, multi-monitor DPI coordinate scaling, password blocking and UIPI
//! elevation checks are unit-tested on every operating system.
use super::{
    frame::Rect,
    platform::{Lying, Press},
    quick::judge::{Thing, Value, View, Window},
};
use std::hash::{DefaultHasher, Hash, Hasher};

// Standard Windows UIA ControlType IDs (Win32::UI::Accessibility).
pub(crate) const UIA_BUTTON: i32 = 50000;
pub(crate) const UIA_CHECKBOX: i32 = 50002;
pub(crate) const UIA_COMBOBOX: i32 = 50003;
pub(crate) const UIA_EDIT: i32 = 50004;
pub(crate) const UIA_HYPERLINK: i32 = 50005;
pub(crate) const UIA_IMAGE: i32 = 50006;
pub(crate) const UIA_LIST_ITEM: i32 = 50007;
pub(crate) const UIA_LIST: i32 = 50008;
pub(crate) const UIA_MENU_ITEM: i32 = 50011;
pub(crate) const UIA_RADIO_BUTTON: i32 = 50013;
pub(crate) const UIA_SLIDER: i32 = 50015;
pub(crate) const UIA_TAB: i32 = 50018;
pub(crate) const UIA_TAB_ITEM: i32 = 50019;
pub(crate) const UIA_TEXT: i32 = 50020;
pub(crate) const UIA_TREE: i32 = 50023;
pub(crate) const UIA_DATA_ITEM: i32 = 50029;
pub(crate) const UIA_DOCUMENT: i32 = 50030;
pub(crate) const UIA_SPLIT_BUTTON: i32 = 50031;
pub(crate) const UIA_WINDOW: i32 = 50032;
pub(crate) const UIA_PANE: i32 = 50033;

/// One cached UIA node extracted in-process from `IUIAutomationCacheRequest`.
#[derive(Clone, Debug)]
pub(crate) struct RawUiaNode {
    pub key: u64,
    pub control_type: i32,
    pub name: String,
    pub help: String,
    /// `AutomationId`.
    pub id: String,
    pub rect: Rect,
    pub enabled: bool,
    pub offscreen: bool,
    pub password: bool,
    pub focused: bool,
    pub parent: Option<usize>,
    /// Its text cannot be changed: a page of a browser is such a document.
    pub read_only: bool,
    /// True when the control exposes UIA `ScrollPattern` and can scroll in at least one axis.
    pub scrollable: bool,
    /// It offers a pattern that acts on a press, whatever kind it is: also a picture or a group of a page.
    pub press: bool,
    /// Something about it, or what lies in it, did not come with the window.
    pub unread: bool,
    /// Toggle state (`0` off, `1` on, `2` indeterminate) or selection state (`0`/`1`).
    pub state: Option<i64>,
    /// Text value of a non-password field. Must always be `None` when `password` is true.
    pub text_value: Option<String>,
}

/// Maps a Windows UIA ControlType ID to the canonical role string understood by `judge.rs`.
pub(crate) fn map_uia_role(control_type: i32) -> Option<&'static str> {
    match control_type {
        UIA_BUTTON | UIA_SPLIT_BUTTON => Some("AXButton"),
        UIA_HYPERLINK => Some("AXLink"),
        UIA_MENU_ITEM => Some("AXMenuItem"),
        UIA_CHECKBOX => Some("AXCheckBox"),
        UIA_RADIO_BUTTON => Some("AXRadioButton"),
        UIA_TAB_ITEM => Some("AXTab"),
        UIA_TAB => Some("AXTabGroup"),
        UIA_EDIT => Some("AXTextField"),
        UIA_DOCUMENT => Some("AXTextArea"),
        UIA_COMBOBOX => Some("AXComboBox"),
        UIA_TEXT => Some("AXStaticText"),
        UIA_IMAGE => Some("AXImage"),
        UIA_SLIDER => Some("AXSlider"),
        UIA_LIST_ITEM | UIA_DATA_ITEM => Some("AXRow"),
        _ => None,
    }
}

/// How `build_view` marks the text of a field.
pub(crate) fn hash_text(text: &str) -> u64 {
    let mut hasher = DefaultHasher::new();
    text.hash(&mut hasher);
    hasher.finish()
}

/// Builds a shared `judge::View` from cached UIA nodes of the front window.
/// Password fields never expose their text or hash, and offscreen/zero-sized
/// nodes are skipped.
pub(crate) fn build_view(
    window_key: u64,
    window_title: String,
    modal: bool,
    raw: &[RawUiaNode],
    complete: bool,
) -> View {
    let mut view = View {
        windows: vec![Window {
            key: window_key,
            title: window_title,
            modal,
        }],
        things: Vec::new(),
        focused: None,
        complete,
    };
    // For each node the nearest thing it lies in, itself when it is one, and whether it is part of a page.
    let mut nearest: Vec<Option<usize>> = vec![None; raw.len()];
    let mut in_page = vec![false; raw.len()];

    for (raw_idx, node) in raw.iter().enumerate() {
        let parent = node.parent.and_then(|p| nearest.get(p).copied().flatten());
        nearest[raw_idx] = parent;
        // A page names its fields as it likes, so what it calls "Search" proves nothing about Return.
        in_page[raw_idx] = node.control_type == UIA_DOCUMENT || node.parent.is_some_and(|p| in_page.get(p) == Some(&true));
        if node.offscreen || node.rect.w <= 0.0 || node.rect.h <= 0.0 {
            continue;
        }
        let Some(role) = map_uia_role(node.control_type) else {
            continue;
        };
        let role = if node.read_only && node.control_type == UIA_DOCUMENT { "AXWebArea" } else { role };
        let is_field = matches!(role, "AXTextField" | "AXTextArea" | "AXComboBox");
        let is_chosen = matches!(role, "AXCheckBox" | "AXRadioButton" | "AXTab");
        let secure = node.password;

        let mut names = Vec::new();
        let trimmed_name = node.name.trim();
        if !trimmed_name.is_empty() {
            names.push(trimmed_name.to_string());
        }
        let trimmed_help = node.help.trim();
        if names.is_empty() && !trimmed_help.is_empty() {
            names.push(trimmed_help.to_string());
        }

        let value = if secure {
            // Password contents are never read, hashed or stored.
            Value::None
        } else if is_field {
            // Hash 0 means that the field does not tell what stands in it. An empty one does tell.
            match node.text_value.as_deref() {
                Some(text) => Value::Field { hash: hash_text(text), len: text.encode_utf16().count() },
                None => Value::Field { hash: 0, len: 1 },
            }
        } else if is_chosen || role == "AXRow" {
            node.state.map_or(Value::None, Value::State)
        } else {
            Value::None
        };

        let out_idx = view.things.len();
        nearest[raw_idx] = Some(out_idx);
        if node.focused {
            view.focused = Some(out_idx);
        }
        view.things.push(Thing {
            key: node.key,
            role: role.to_string(),
            subrole: if secure { "AXSecureTextField".into() } else { String::new() },
            names,
            id: node.id.clone(),
            value,
            rect: node.rect,
            enabled: node.enabled,
            secure,
            window: 0,
            parent,
            web: in_page[raw_idx],
        });
    }
    view
}

/// All that is on the screen in the window, also the kinds that `build_view` leaves out. Not the window itself, which has
/// no parent. None when anything was not read.
pub(crate) fn lying(raw: &[RawUiaNode]) -> Option<Vec<Lying>> {
    let read = raw.iter().all(|node| !node.unread);
    read.then(|| raw.iter()
        .filter(|node| node.parent.is_some() && !node.offscreen && node.rect.w > 0. && node.rect.h > 0.)
        .map(|node| Lying {
            key: node.key,
            role: map_uia_role(node.control_type).map_or_else(|| format!("control {}", node.control_type), str::to_string),
            names: [&node.name, &node.help].into_iter().map(|name| name.trim().to_string()).filter(|name| !name.is_empty()).collect(),
            rect: node.rect,
            press: if node.press || node.password { Press::Yes } else { Press::No },
        })
        .collect())
}

/// Converts a virtual-desktop physical pixel `(x, y)` to the `0..=65535` range
/// required by Win32 `SendInput` with `MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK`.
/// Handles 125–200% DPI scaling and multi-monitor layouts with negative origins.
pub(crate) fn to_virtual_abs(
    x: f64,
    y: f64,
    virtual_origin: (i32, i32),
    virtual_size: (i32, i32),
) -> Result<(i32, i32), String> {
    let (vx, vy) = virtual_origin;
    let (vw, vh) = virtual_size;
    if vw <= 1 || vh <= 1 || !x.is_finite() || !y.is_finite() {
        return Err(tr!(
            "Nieprawidłowe współrzędne ekranu. Nic nie wykonano.",
            "Invalid screen coordinates. Nothing was done."
        )
        .into());
    }
    let nx = ((x - f64::from(vx)) * 65535.0 / f64::from(vw - 1)).round();
    let ny = ((y - f64::from(vy)) * 65535.0 / f64::from(vh - 1)).round();
    Ok((nx.clamp(0.0, 65535.0) as i32, ny.clamp(0.0, 65535.0) as i32))
}

/// Converts logical coordinates on a monitor with DPI `scale` (e.g. `1.25`, `1.5`, `2.0`)
/// to virtual-desktop physical pixels.
#[allow(dead_code)]
pub(crate) fn logical_to_physical(
    logical: (f64, f64),
    monitor_origin_px: (i32, i32),
    scale: f64,
) -> (f64, f64) {
    let s = if scale.is_finite() && scale > 0.0 { scale } else { 1.0 };
    (
        f64::from(monitor_origin_px.0) + logical.0 * s,
        f64::from(monitor_origin_px.1) + logical.1 * s,
    )
}

/// Desk never touches a window of an administrator, also when it runs as one itself. Otherwise Windows would let it
/// through there, and a mistake could change the whole computer.
pub(crate) fn refuse_elevated(target_elevated: bool) -> Result<(), String> {
    if target_elevated {
        return Err(tr!(
            "To okno działa jako administrator. Desk go nie dotyka, zrób to samodzielnie.",
            "This window runs as administrator. Desk does not touch it, do it yourself."
        )
        .into());
    }
    Ok(())
}

/// Refuses typing when the focused Windows UIA element is a password field.
pub(crate) fn check_password(is_password: bool) -> Result<(), String> {
    if is_password {
        return Err(tr!(
            "To pole hasła. Desk nic w nim nie wpisuje.",
            "This is a password field. Desk types nothing into it."
        )
        .into());
    }
    Ok(())
}

/// Maps Desk's normalized key names (`keys::key_name`) to Windows Virtual-Key codes.
pub(crate) fn win_vk(name: &str) -> Option<u16> {
    Some(match name {
        "return" | "enter" => 0x0D,
        "tab" => 0x09,
        "space" => 0x20,
        "backspace" => 0x08,
        "delete" => 0x2E,
        "escape" | "esc" => 0x1B,
        "left" => 0x25,
        "up" => 0x26,
        "right" => 0x27,
        "down" => 0x28,
        "home" => 0x24,
        "end" => 0x23,
        "pageup" => 0x21,
        "pagedown" => 0x22,
        other if other.len() == 1 => {
            let b = other.as_bytes()[0];
            if b.is_ascii_lowercase() {
                u16::from(b.to_ascii_uppercase())
            } else if b.is_ascii_digit() {
                u16::from(b)
            } else {
                return None;
            }
        }
        _ => return None,
    })
}

/// Checks that a Windows target process is not Desk itself.
pub(crate) fn allowed_win_pid(current_pid: u32, target_pid: u32) -> Result<u32, String> {
    if target_pid == 0 {
        return Err(tr!(
            "Nie można ustalić okna docelowego. Nic nie wykonano.",
            "Cannot determine the target window. Nothing was done."
        )
        .into());
    }
    if target_pid == current_pid {
        return Err(tr!(
            "Live nie może klikać ani wpisywać w oknach Desk.",
            "Live cannot click or type inside Desk windows."
        )
        .into());
    }
    Ok(target_pid)
}

/// Converts a top-down 32-bit BGRA Win32 DIB buffer to opaque RGBA pixels.
/// GDI `BitBlt`/`PrintWindow` frequently leave alpha at 0 for opaque windows.
pub(crate) fn bgra_to_rgba(bgra: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(bgra.len());
    for px in bgra.chunks_exact(4) {
        out.extend_from_slice(&[px[2], px[1], px[0], 0xFF]);
    }
    out
}

/// Computes the crop rectangle `(x, y, w, h)` of `inner` (e.g. `DWMWA_EXTENDED_FRAME_BOUNDS`)
/// inside `outer` (e.g. `GetWindowRect`), clamped to valid pixel bounds.
pub(crate) fn crop_rect_within(outer: Rect, inner: Rect) -> Option<(u32, u32, u32, u32)> {
    let ow = outer.w.round() as i64;
    let oh = outer.h.round() as i64;
    if ow <= 0 || oh <= 0 {
        return None;
    }
    let left = (inner.x - outer.x).round() as i64;
    let top = (inner.y - outer.y).round() as i64;
    let right = (inner.x + inner.w - outer.x).round() as i64;
    let bottom = (inner.y + inner.h - outer.y).round() as i64;
    let cx = left.clamp(0, ow);
    let cy = top.clamp(0, oh);
    let cr = right.clamp(cx, ow);
    let cb = bottom.clamp(cy, oh);
    let cw = (cr - cx) as u32;
    let ch = (cb - cy) as u32;
    (cw > 0 && ch > 0).then_some((cx as u32, cy as u32, cw, ch))
}

/// Maps common Polish/English desktop names to Windows executable names for `screen_open_app`.
pub(crate) fn resolve_win_app_alias(raw: &str) -> Option<String> {
    let trimmed = raw
        .trim()
        .trim_matches(|c: char| matches!(c, '.' | ',' | '!' | '?' | '"' | '\''));
    if trimmed.is_empty() || trimmed.len() > 80 || trimmed.starts_with('-') {
        return None;
    }
    let lower = trimmed.to_lowercase();
    let mapped = match lower.as_str() {
        "notes" | "notatki" | "notatek" | "notatnik" | "notatnika" | "notepad" | "notepad.exe" => "notepad.exe",
        "calculator" | "kalkulator" | "kalkulatora" | "calc" | "calc.exe" => "calc.exe",
        "safari" | "edge" | "microsoft edge" | "msedge" | "msedge.exe" | "przeglądarka" | "przegladarka" => "msedge.exe",
        "google chrome" | "chrome" | "chrome.exe" => "chrome.exe",
        "brave" | "brave browser" | "brave.exe" => "brave.exe",
        "firefox" | "firefox.exe" => "firefox.exe",
        "finder" | "eksper" | "eksplorator" | "explorer" | "explorer.exe" | "pliki" => "explorer.exe",
        "paint" | "mspaint" | "mspaint.exe" => "mspaint.exe",
        "microsoft word" | "word" | "winword" | "winword.exe" => "winword.exe",
        "excel" | "microsoft excel" | "excel.exe" => "excel.exe",
        "visual studio code" | "vscode" | "vs code" | "code" | "code.exe" => "code.exe",
        "spotify" | "muzyka" | "spotify.exe" => "spotify.exe",
        "slack" | "slack.exe" => "slack.exe",
        "discord" | "discord.exe" => "discord.exe",
        "telegram" | "telegram.exe" => "telegram.exe",
        "whatsapp" | "whatsapp.exe" => "whatsapp.exe",
        _ => trimmed,
    };
    if super::programs::closed(mapped.trim_end_matches(".exe")) {
        return None;
    }
    if mapped
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
    {
        Some(mapped.to_string())
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::screen::quick::judge::{self, Choice, Intent, Kind, Refusal};

    fn node(key: u64, control_type: i32, name: &str, x: f64, y: f64) -> RawUiaNode {
        RawUiaNode {
            key,
            control_type,
            name: name.into(),
            help: String::new(),
            id: String::new(),
            rect: Rect { x, y, w: 100.0, h: 32.0 },
            enabled: true,
            offscreen: false,
            password: false,
            focused: false,
            parent: None,
            state: None,
            read_only: false,
            scrollable: false,
            press: false,
            unread: false,
            text_value: None,
        }
    }

    #[test]
    fn uia_tree_maps_to_judge_view_and_hides_password_values() {
        let mut secret = node(2, UIA_EDIT, "Hasło", 10.0, 60.0);
        secret.password = true;
        secret.text_value = Some("tajne123".into());
        secret.focused = true;

        let mut offscreen = node(3, UIA_BUTTON, "Ukryty", 10.0, 120.0);
        offscreen.offscreen = true;

        let mut check = node(4, UIA_CHECKBOX, "Darmowa dostawa", 10.0, 100.0);
        check.state = Some(1);

        let view = build_view(
            42,
            "Ustawienia".into(),
            false,
            &[node(1, UIA_BUTTON, "Zapisz", 10.0, 10.0), secret, offscreen, check, node(5, UIA_BUTTON, "Push", 120.0, 10.0)],
            true,
        );

        assert_eq!(view.things.len(), 4, "offscreen node must be skipped");
        assert_eq!(view.focused, Some(1));
        assert!(view.things[1].secure);
        assert_eq!(view.things[1].value, Value::None, "password text must never enter View");

        // Shared judge.rs rules work unchanged on the Windows View.
        assert_eq!(judge::choose(&view, &Intent::Click { name: "Zapisz".into() }), Some(Choice::Do(0)));
        assert_eq!(
            judge::choose(&view, &Intent::Type { text: "abc".into(), field: None }),
            Some(Choice::Refuse(Refusal::Password))
        );
        assert_eq!(judge::risky(&view, 3), Some(Kind::Other), "Push stays risky on Windows");
        let (items, all) = judge::listed(&view, 0, 20);
        assert!(all);
        let pwd = items.iter().find(|it| it.name == "Hasło").expect("password item listed");
        assert_eq!(pwd.state, "password");
        assert_eq!(pwd.mark, None);
    }

    #[test]
    fn virtual_desktop_scaling_handles_125_to_200_dpi_and_dual_monitors() {
        // Primary 4K at 200% (0..3840 x 0..2160) + left QHD at 125% (-2560..0 x 0..1440).
        let origin = (-2560, 0);
        let size = (6400, 2160);

        // Top-left of left monitor maps to (0, 0).
        assert_eq!(to_virtual_abs(-2560.0, 0.0, origin, size), Ok((0, 0)));
        // Bottom-right of primary monitor maps to (65535, 65535).
        assert_eq!(to_virtual_abs(3839.0, 2159.0, origin, size), Ok((65535, 65535)));

        // Logical point (400, 200) on left 125% monitor -> physical (-2060, 250).
        let p_left = logical_to_physical((400.0, 200.0), (-2560, 0), 1.25);
        assert_eq!(p_left, (-2060.0, 250.0));
        let (ax, ay) = to_virtual_abs(p_left.0, p_left.1, origin, size).unwrap();
        assert_eq!(ax, ((500.0_f64 * 65535.0) / 6399.0).round() as i32);
        assert_eq!(ay, ((250.0_f64 * 65535.0) / 2159.0).round() as i32);

        // Logical point (500, 300) on primary 200% monitor -> physical (1000, 600).
        let p_right = logical_to_physical((500.0, 300.0), (0, 0), 2.0);
        assert_eq!(p_right, (1000.0, 600.0));
        let (bx, by) = to_virtual_abs(p_right.0, p_right.1, origin, size).unwrap();
        assert_eq!(bx, ((3560.0_f64 * 65535.0) / 6399.0).round() as i32);
        assert_eq!(by, ((600.0_f64 * 65535.0) / 2159.0).round() as i32);
    }

    #[test]
    fn uipi_and_password_guards_return_clear_errors() {
        assert!(refuse_elevated(false).is_ok());
        let err = refuse_elevated(true).unwrap_err();
        assert!(err.contains("administrator") || err.contains("Administrator"), "{err}");

        assert!(check_password(false).is_ok());
        let perr = check_password(true).unwrap_err();
        assert!(perr.contains("hasła") || perr.contains("password"), "{perr}");

        assert!(allowed_win_pid(100, 100).is_err());
        assert!(allowed_win_pid(100, 0).is_err());
        assert_eq!(allowed_win_pid(100, 200), Ok(200));
    }

    #[test]
    fn bgra_conversion_dwm_crop_and_win_app_aliases_work() {
        // Blue, Green, Red, Alpha=0 -> Red, Green, Blue, Alpha=255.
        assert_eq!(bgra_to_rgba(&[10, 20, 30, 0, 1, 2, 3, 128]), vec![30, 20, 10, 255, 3, 2, 1, 255]);
        // DWM extended bounds inside GetWindowRect with 7px drop-shadow border at 200% DPI (14px).
        let outer = Rect { x: 100.0, y: 200.0, w: 1028.0, h: 614.0 };
        let inner = Rect { x: 114.0, y: 200.0, w: 1000.0, h: 600.0 };
        assert_eq!(crop_rect_within(outer, inner), Some((14, 0, 1000, 600)));
        assert_eq!(crop_rect_within(Rect { x: 0.0, y: 0.0, w: 0.0, h: 100.0 }, inner), None);

        assert_eq!(resolve_win_app_alias("Notatnik").as_deref(), Some("notepad.exe"));
        assert_eq!(resolve_win_app_alias("Kalkulator").as_deref(), Some("calc.exe"));
        assert_eq!(resolve_win_app_alias("Edge").as_deref(), Some("msedge.exe"));
        assert_eq!(resolve_win_app_alias("cmd.exe"), None);
        assert_eq!(resolve_win_app_alias("Bitwarden"), None);
        assert_eq!(resolve_win_app_alias("Desk"), None);
    }

    /// What has no name among quick commands still takes a press.
    #[test]
    fn a_picture_that_can_be_invoked_and_an_unknown_kind_are_not_lost() {
        const CUSTOM: i32 = 50025;
        let root = node(1, 50032, "Paint", 0.0, 0.0);
        let inside = |mut node: RawUiaNode, press| {
            node.parent = Some(0);
            node.press = press;
            node
        };
        let hidden = RawUiaNode { offscreen: true, ..inside(node(5, UIA_BUTTON, "Stary", 0.0, 0.0), true) };
        let raw = [root, inside(node(2, CUSTOM, "", 0.0, 0.0), false), inside(node(3, CUSTOM, "Kup", 0.0, 0.0), true), hidden];
        let found: Vec<_> = lying(&raw).unwrap().into_iter().map(|one| (one.key, one.press)).collect();
        assert_eq!(found, [(2, Press::No), (3, Press::Yes)]);
        let part = RawUiaNode { unread: true, ..raw[1].clone() };
        assert!(lying(&[raw[0].clone(), part]).is_none(), "nobody knows what was not read");
    }

}
