//! Platform-independent Linux AT-SPI, X11 and Wayland logic so that session
//! detection, capability reporting, AT-SPI tree conversion, password blocking,
//! privilege checks, X11 ZPixmap decoding, app matching and keysym mapping are
//! unit-tested on every OS.
use super::{
    Capabilities, Permissions,
    frame::Rect,
    keys::Focus,
    platform::{Lying, Press},
    quick::judge::{Thing, Value, View, Window},
};
use std::hash::{DefaultHasher, Hash, Hasher};

/// Detected Linux display session type.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum LinuxSession {
    X11,
    WaylandGnome,
    WaylandKde,
    WaylandOther,
    Unknown,
}

impl LinuxSession {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::X11 => "x11",
            Self::WaylandGnome => "wayland-gnome",
            Self::WaylandKde => "wayland-kde",
            Self::WaylandOther => "wayland-other",
            Self::Unknown => "unknown",
        }
    }

    pub(crate) fn is_wayland(self) -> bool {
        matches!(self, Self::WaylandGnome | Self::WaylandKde | Self::WaylandOther)
    }
}

/// Detects the Linux display server and desktop environment from standard env vars.
pub(crate) fn detect_session(
    wayland_display: Option<&str>,
    xdg_session_type: Option<&str>,
    xdg_current_desktop: Option<&str>,
    display: Option<&str>,
) -> LinuxSession {
    let session_type = xdg_session_type
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    let has_wayland = wayland_display.is_some_and(|v| !v.trim().is_empty())
        || session_type == "wayland";
    if has_wayland {
        let desktop = xdg_current_desktop
            .unwrap_or_default()
            .to_ascii_lowercase();
        if desktop.contains("gnome") || desktop.contains("ubuntu") || desktop.contains("cinnamon") {
            return LinuxSession::WaylandGnome;
        }
        if desktop.contains("kde") || desktop.contains("plasma") {
            return LinuxSession::WaylandKde;
        }
        return LinuxSession::WaylandOther;
    }
    if session_type == "x11" || display.is_some_and(|v| !v.trim().is_empty()) {
        return LinuxSession::X11;
    }
    LinuxSession::Unknown
}

/// Builds `Permissions` for Linux based on session type and live probe results.
pub(crate) fn permissions_for_linux(
    session: LinuxSession,
    atspi_ok: bool,
    xtest_ok: bool,
    x11_capture_ok: bool,
) -> Permissions {
    match session {
        LinuxSession::X11 => {
            let reason = match (atspi_ok, xtest_ok, x11_capture_ok) {
                (true, true, true) => None,
                (false, true, _) => Some(
                    tr!(
                        "Włącz ułatwienia dostępu (AT-SPI) w ustawieniach systemu, aby Desk mógł czytać okna.",
                        "Enable accessibility (AT-SPI) in system settings so Desk can read windows."
                    )
                    .into(),
                ),
                (true, false, _) => Some(
                    tr!(
                        "Serwer X11 nie udostępnia rozszerzenia XTest, więc Desk nie może klikać.",
                        "The X11 server does not expose the XTest extension, so Desk cannot click."
                    )
                    .into(),
                ),
                (true, true, false) => Some(
                    tr!(
                        "Nie udało się połączyć z serwerem X11 do odczytu obrazu ekranu.",
                        "Could not connect to the X11 server for screen capture."
                    )
                    .into(),
                ),
                (false, false, _) => Some(
                    tr!(
                        "Brakuje dostępu AT-SPI oraz rozszerzenia X11 XTest.",
                        "AT-SPI accessibility and X11 XTest extension are missing."
                    )
                    .into(),
                ),
            };
            Permissions {
                supported: true,
                accessibility: atspi_ok && xtest_ok,
                screen_recording: x11_capture_ok,
                input_monitoring: x11_capture_ok,
                reason,
                platform: Some("linux"),
                session: Some(session.as_str()),
                capabilities: Some(Capabilities {
                    read: atspi_ok,
                    click: xtest_ok,
                    stop: x11_capture_ok,
                }),
            }
        }
        // Wayland is intentionally read-only: global Esc Esc and window-under-point are unavailable.
        LinuxSession::WaylandGnome | LinuxSession::WaylandKde | LinuxSession::WaylandOther => {
            Permissions {
                supported: true,
                accessibility: false,
                screen_recording: false,
                input_monitoring: false,
                reason: Some(wayland_read_only_reason()),
                platform: Some("linux"),
                session: Some(session.as_str()),
                capabilities: Some(Capabilities {
                    read: atspi_ok,
                    click: false,
                    stop: false,
                }),
            }
        }
        LinuxSession::Unknown => Permissions {
            supported: false,
            accessibility: false,
            screen_recording: false,
            input_monitoring: false,
            reason: Some(
                tr!(
                    "Nie wykryto sesji graficznej X11 ani Wayland.",
                    "No X11 or Wayland graphical session was detected."
                )
                .into(),
            ),
            platform: Some("linux"),
            session: Some(session.as_str()),
            capabilities: Some(Capabilities {
                read: false,
                click: false,
                stop: false,
            }),
        },
    }
}

pub(crate) fn wayland_read_only_reason() -> String {
    tr!(
        "Na Wayland Desk tylko czyta okna: nie usłyszałby zatrzymania klawiszem Esc Esc i nie wie, w które okno trafi klik. Przy logowaniu wybierz sesję X11.",
        "On Wayland Desk only reads windows: it would not hear the stop with Esc Esc and cannot tell which window gets a click. Choose an X11 session when you log in."
    )
    .into()
}

/// Platform-independent AT-SPI role subset mapped into `judge::View` and `computer_control`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum AtspiRole {
    Button,
    ToggleButton,
    Link,
    MenuItem,
    CheckMenuItem,
    RadioMenuItem,
    CheckBox,
    RadioButton,
    PageTab,
    PageTabList,
    Entry,
    PasswordText,
    SpinButton,
    Text,
    DocumentWeb,
    DocumentText,
    ComboBox,
    Label,
    Static,
    Heading,
    Image,
    Icon,
    Slider,
    ListItem,
    TableRow,
    TreeItem,
    ScrollPane,
    Other,
}

/// One node read from Linux AT-SPI2.
#[derive(Clone, Debug)]
pub(crate) struct RawAtspiNode {
    pub key: u64,
    pub role: AtspiRole,
    pub name: String,
    pub description: String,
    pub help: String,
    /// `accessible-id`; older libraries have none.
    pub id: String,
    pub rect: Rect,
    pub enabled: bool,
    /// On the screen now. A control on another page of a tab is "visible" and still not there.
    pub showing: bool,
    pub focused: bool,
    pub checked: bool,
    pub selected: bool,
    pub indeterminate: bool,
    pub password: bool,
    pub parent: Option<usize>,
    /// Never populated when `password` is true.
    pub text_value: Option<String>,
    /// It has actions. In Qt everything has one, if only to take the keyboard.
    pub acts: bool,
    /// It did not tell where it is or what it can do.
    pub unread: bool,
}

/// Actions that a left click does not do; every other one is a press. Not "ShowMenu": in Qt that is also what a button with
/// a menu does.
const HARMLESS: &[&str] = &["setfocus", "showcontextmenu"];

pub(crate) fn is_press(action: &str) -> bool {
    let name: String = action.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect();
    !HARMLESS.contains(&name.as_str())
}

/// All that is on the screen in the window, also the kinds that `build_view` leaves out. Not the window itself, which has
/// no parent. None when something did not answer.
pub(crate) fn lying(raw: &[RawAtspiNode]) -> Option<Vec<Lying>> {
    if raw.iter().any(|node| node.unread) {
        return None;
    }
    let shown = raw.iter().filter(|node| node.parent.is_some() && node.showing && node.rect.w > 0. && node.rect.h > 0.);
    Some(
        shown
            .map(|node| Lying {
                key: node.key,
                role: map_atspi_role(node.role).map_or_else(|| format!("{:?}", node.role), str::to_string),
                names: [&node.name, &node.description, &node.help]
                    .into_iter()
                    .map(|name| name.trim().to_string())
                    .filter(|name| !name.is_empty())
                    .collect(),
                rect: node.rect,
                press: if node.password {
                    Press::Yes
                } else if node.acts {
                    Press::Ask
                } else {
                    Press::No
                },
            })
            .collect(),
    )
}

pub(crate) fn map_atspi_role(role: AtspiRole) -> Option<&'static str> {
    match role {
        AtspiRole::Button | AtspiRole::ToggleButton => Some("AXButton"),
        AtspiRole::Link => Some("AXLink"),
        AtspiRole::MenuItem | AtspiRole::CheckMenuItem | AtspiRole::RadioMenuItem => {
            Some("AXMenuItem")
        }
        AtspiRole::CheckBox => Some("AXCheckBox"),
        AtspiRole::RadioButton => Some("AXRadioButton"),
        AtspiRole::PageTab => Some("AXTab"),
        AtspiRole::PageTabList => Some("AXTabGroup"),
        AtspiRole::Entry | AtspiRole::PasswordText | AtspiRole::SpinButton => Some("AXTextField"),
        AtspiRole::Text | AtspiRole::DocumentText => Some("AXTextArea"),
        // A page is not a field: nothing is typed "into" it, and it has no text of its own that could change.
        AtspiRole::DocumentWeb => Some("AXWebArea"),
        AtspiRole::ComboBox => Some("AXComboBox"),
        AtspiRole::Label | AtspiRole::Static => Some("AXStaticText"),
        AtspiRole::Heading => Some("AXHeading"),
        AtspiRole::Image | AtspiRole::Icon => Some("AXImage"),
        AtspiRole::Slider => Some("AXSlider"),
        AtspiRole::ListItem | AtspiRole::TableRow | AtspiRole::TreeItem => Some("AXRow"),
        AtspiRole::ScrollPane => Some("AXScrollArea"),
        AtspiRole::Other => None,
    }
}

pub(crate) fn hash_text(text: &str) -> u64 {
    let mut hasher = DefaultHasher::new();
    text.hash(&mut hasher);
    hasher.finish()
}

/// Converts AT-SPI nodes of the active window into the shared `judge::View`.
/// Password fields never expose their value or hash.
pub(crate) fn build_view(
    window_key: u64,
    window_title: String,
    modal: bool,
    raw: &[RawAtspiNode],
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
        in_page[raw_idx] = node.role == AtspiRole::DocumentWeb
            || node
                .parent
                .is_some_and(|p| in_page.get(p) == Some(&true));
        if !node.showing || node.rect.w <= 0.0 || node.rect.h <= 0.0 {
            continue;
        }
        let Some(role) = map_atspi_role(node.role) else {
            continue;
        };
        let secure = node.password || node.role == AtspiRole::PasswordText;
        let is_field = matches!(role, "AXTextField" | "AXTextArea" | "AXComboBox");
        let is_chosen = matches!(role, "AXCheckBox" | "AXRadioButton" | "AXTab");

        let mut names = Vec::new();
        for cand in [&node.name, &node.description, &node.help] {
            let trimmed = cand.trim();
            if !trimmed.is_empty() && !names.iter().any(|n| n == trimmed) {
                names.push(trimmed.to_string());
            }
        }

        let value = if secure {
            Value::None
        } else if is_field {
            // Hash 0 means that the field does not tell what stands in it. An empty one does tell.
            match node.text_value.as_deref() {
                Some(text) => Value::Field {
                    hash: hash_text(text),
                    len: text.encode_utf16().count(),
                },
                None => Value::Field { hash: 0, len: 1 },
            }
        } else if is_chosen || role == "AXRow" {
            let state = if node.indeterminate {
                2
            } else if node.checked || node.selected {
                1
            } else {
                0
            };
            Value::State(state)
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
            subrole: if secure {
                "AXSecureTextField".into()
            } else {
                String::new()
            },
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

/// What has the keyboard, and its key. A window that was read only in part may have it where nobody looked.
pub(crate) fn focused(raw: &[RawAtspiNode], complete: bool) -> (Focus, Option<u64>) {
    let with: Vec<&RawAtspiNode> = raw.iter().filter(|node| node.focused).collect();
    if let Some(secret) = with.iter().find(|node| node.password) {
        return (Focus::Secret, Some(secret.key));
    }
    let field = |node: &&&RawAtspiNode| {
        matches!(
            node.role,
            AtspiRole::Entry | AtspiRole::Text | AtspiRole::SpinButton | AtspiRole::ComboBox
        )
    };
    match with.iter().find(field).or(with.last().filter(|_| complete)) {
        Some(node) => (Focus::Field, Some(node.key)),
        None => (Focus::Unknown, None),
    }
}

/// Ensures Desk never clicks or types into its own Linux process.
pub(crate) fn allowed_linux_pid(current_pid: u32, target_pid: u32) -> Result<u32, String> {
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

/// Parses the `Uid:` line from `/proc/<pid>/status`: `(real, effective, saved, fs)`.
pub(crate) fn parse_proc_status_uids(status: &str) -> Option<(u32, u32, u32, u32)> {
    for line in status.lines() {
        let Some(rest) = line.strip_prefix("Uid:") else {
            continue;
        };
        let mut parts = rest.split_whitespace();
        let r = parts.next()?.parse().ok()?;
        let e = parts.next()?.parse().ok()?;
        let s = parts.next()?.parse().ok()?;
        let f = parts.next()?.parse().ok()?;
        return Some((r, e, s, f));
    }
    None
}

/// Desk never touches a window running as root (UID 0), setuid/elevated, or belonging to another
/// user — even when Desk itself runs as root. Fails closed if `/proc/<pid>/status` cannot be read.
pub(crate) fn check_linux_privilege(
    own_uid: u32,
    own_euid: u32,
    target_uids: Option<(u32, u32, u32, u32)>,
) -> Result<(), String> {
    let Some((ruid, euid, suid, fsuid)) = target_uids else {
        return Err(tr!(
            "To okno działa z podniesionymi uprawnieniami albo nie można sprawdzić jego właściciela. Desk go nie dotyka, zrób to samodzielnie.",
            "This window runs with elevated privileges or its owner cannot be verified. Desk does not touch it, do it yourself."
        )
        .into());
    };
    if ruid == 0 || euid == 0 || suid == 0 || fsuid == 0 {
        return Err(tr!(
            "To okno działa jako root (administrator). Desk go nie dotyka, zrób to samodzielnie.",
            "This window runs as root (administrator). Desk does not touch it, do it yourself."
        )
        .into());
    }
    if ruid != own_uid || euid != own_euid {
        return Err(tr!(
            "To okno należy do innego użytkownika albo ma podniesione uprawnienia. Desk go nie dotyka, zrób to samodzielnie.",
            "This window belongs to another user or has elevated privileges. Desk does not touch it, do it yourself."
        )
        .into());
    }
    Ok(())
}

/// Clamps a window rectangle `(x, y, w, h)` to the X11 root screen `(0, 0, screen_w, screen_h)`
/// so `GetImage` never fails with `BadMatch` for partially off-screen windows.
pub(crate) fn clamp_window_rect(
    x: i32,
    y: i32,
    w: u32,
    h: u32,
    screen_w: u16,
    screen_h: u16,
) -> Option<(i16, i16, u16, u16)> {
    let sw = i32::from(screen_w);
    let sh = i32::from(screen_h);
    if sw <= 0 || sh <= 0 || w == 0 || h == 0 {
        return None;
    }
    let x1 = x.clamp(0, sw);
    let y1 = y.clamp(0, sh);
    let x2 = x.saturating_add(w.min(i32::MAX as u32) as i32).clamp(0, sw);
    let y2 = y.saturating_add(h.min(i32::MAX as u32) as i32).clamp(0, sh);
    let cw = x2.saturating_sub(x1);
    let ch = y2.saturating_sub(y1);
    if cw <= 0 || ch <= 0 {
        return None;
    }
    Some((x1 as i16, y1 as i16, cw as u16, ch as u16))
}

fn channel_from_mask(pixel: u32, mask: u32) -> u8 {
    if mask == 0 {
        return 0;
    }
    let shift = mask.trailing_zeros();
    let max = mask >> shift;
    if max == 0 {
        return 0;
    }
    let val = (pixel & mask) >> shift;
    if max == 255 {
        val as u8
    } else {
        ((u64::from(val) * 255 + u64::from(max) / 2) / u64::from(max)) as u8
    }
}

/// Decodes raw X11 `ZPixmap` pixel bytes into packed RGBA8888 bytes.
#[allow(clippy::too_many_arguments)]
pub(crate) fn decode_x11_zpixmap(
    data: &[u8],
    width: u32,
    height: u32,
    bpp: u8,
    lsb_first: bool,
    red_mask: u32,
    green_mask: u32,
    blue_mask: u32,
) -> Result<Vec<u8>, String> {
    if width == 0 || height == 0 {
        return Err("Obraz okna ma zerowe wymiary.".into());
    }
    let bytes_per_pixel: usize = match bpp {
        32 => 4,
        24 => 3,
        16 => 2,
        other => return Err(format!("Nieobsługiwana głębia kolorów X11: {other} bpp.")),
    };
    let pixels = usize::try_from(width)
        .ok()
        .and_then(|w| usize::try_from(height).ok().and_then(|h| w.checked_mul(h)))
        .ok_or("Wymiary obrazu przekraczają limit.")?;
    let expected = pixels
        .checked_mul(bytes_per_pixel)
        .ok_or("Rozmiar obrazu przekracza limit.")?;
    if data.len() < expected {
        return Err("Serwer X11 zwrócił niepełny obraz okna.".into());
    }
    // Standard 24-bit TrueColor masks if visual masks were not provided.
    let (rm, gm, bm) = if red_mask == 0 && green_mask == 0 && blue_mask == 0 {
        (0x00FF_0000, 0x0000_FF00, 0x0000_00FF)
    } else {
        (red_mask, green_mask, blue_mask)
    };
    let mut out = vec![0u8; pixels * 4];
    for (i, chunk) in data[..expected].chunks_exact(bytes_per_pixel).enumerate() {
        let pixel = match bytes_per_pixel {
            4 => {
                let arr = [chunk[0], chunk[1], chunk[2], chunk[3]];
                if lsb_first {
                    u32::from_le_bytes(arr)
                } else {
                    u32::from_be_bytes(arr)
                }
            }
            3 => {
                if lsb_first {
                    u32::from(chunk[0])
                        | (u32::from(chunk[1]) << 8)
                        | (u32::from(chunk[2]) << 16)
                } else {
                    (u32::from(chunk[0]) << 16)
                        | (u32::from(chunk[1]) << 8)
                        | u32::from(chunk[2])
                }
            }
            2 => {
                let arr = [chunk[0], chunk[1]];
                u32::from(if lsb_first {
                    u16::from_le_bytes(arr)
                } else {
                    u16::from_be_bytes(arr)
                })
            }
            _ => unreachable!(),
        };
        let dst = i * 4;
        out[dst] = channel_from_mask(pixel, rm);
        out[dst + 1] = channel_from_mask(pixel, gm);
        out[dst + 2] = channel_from_mask(pixel, bm);
        out[dst + 3] = 255;
    }
    Ok(out)
}

/// Matches a requested Linux app identifier (e.g. `org.gnome.TextEditor`, `firefox`, `gedit`)
/// against a window's known identifiers (`_GTK_APPLICATION_ID`, `WM_CLASS` instance/class,
/// `/proc/<pid>/comm`, or AT-SPI app name).
pub(crate) fn match_linux_app_id(
    requested: &str,
    gtk_app_id: Option<&str>,
    wm_class: Option<(&str, &str)>,
    proc_name: &str,
    atspi_name: Option<&str>,
) -> bool {
    let want = requested.trim().trim_end_matches(".desktop").to_ascii_lowercase();
    if want.is_empty() {
        return false;
    }
    let eq = |cand: &str| {
        let c = cand.trim().trim_end_matches(".desktop").to_ascii_lowercase();
        !c.is_empty() && c == want
    };
    if gtk_app_id.is_some_and(eq)
        || atspi_name.is_some_and(eq)
        || eq(proc_name)
        || wm_class.is_some_and(|(inst, cls)| eq(inst) || eq(cls))
    {
        return true;
    }
    // Also match reverse-DNS desktop IDs (e.g. "org.mozilla.firefox") against simple WM_CLASS/comm ("firefox").
    if let Some(tail) = want.rsplit('.').next().filter(|t| !t.is_empty() && want.contains('.')) {
        let tail_eq = |cand: &str| {
            let c = cand.trim().to_ascii_lowercase();
            !c.is_empty() && c == tail
        };
        if eq(tail)
            || tail_eq(proc_name)
            || atspi_name.is_some_and(tail_eq)
            || wm_class.is_some_and(|(inst, cls)| tail_eq(inst) || tail_eq(cls))
        {
            return true;
        }
    }
    false
}

/// Maps Desk's normalized key names (`keys::key_name`) to X11/XKB keysyms.
pub(crate) fn x11_keysym(name: &str) -> Option<u32> {
    Some(match name {
        "return" | "enter" => 0xFF0D,
        "tab" => 0xFF09,
        "space" => 0x0020,
        "backspace" => 0xFF08,
        "delete" => 0xFFFF,
        "escape" | "esc" => 0xFF1B,
        "left" => 0xFF51,
        "up" => 0xFF52,
        "right" => 0xFF53,
        "down" => 0xFF54,
        "home" => 0xFF50,
        "end" => 0xFF57,
        "pageup" => 0xFF55,
        "pagedown" => 0xFF56,
        "[" => 0x005B,
        "]" => 0x005D,
        other if other.len() == 1 => {
            let b = other.as_bytes()[0];
            if b.is_ascii_lowercase() || b.is_ascii_digit() {
                u32::from(b)
            } else {
                return None;
            }
        }
        _ => return None,
    })
}

/// Converts a Unicode character (including Polish diacritics) to its X11/XKB keysym.
pub(crate) fn char_to_keysym(ch: char) -> u32 {
    match ch {
        '\n' | '\r' => 0xFF0D,
        '\t' => 0xFF09,
        c if (0x0020..=0x007E).contains(&(c as u32)) || (0x00A0..=0x00FF).contains(&(c as u32)) => {
            c as u32
        }
        c => 0x0100_0000 | (c as u32),
    }
}

/// X11 knows only whole notches of a wheel, and a finger moves in smaller steps.
pub(crate) const NOTCH: f64 = 40.;

/// The wheel buttons (4 up, 5 down, 6 left, 7 right) for how far the fingers went; the rest stays in `rolled`.
/// Fingers that go down show what is above, fingers that go right what is on the left.
pub(crate) fn x11_wheel(rolled: &mut (f64, f64), (dx, dy): (f64, f64)) -> Vec<u8> {
    let mut presses = Vec::new();
    for (left, by, forward, back) in [(&mut rolled.1, dy, 4, 5), (&mut rolled.0, dx, 6, 7)] {
        *left += by;
        let notches = (*left / NOTCH).trunc();
        *left -= notches * NOTCH;
        let button = if notches > 0. { forward } else { back };
        presses.extend(std::iter::repeat_n(button, notches.abs().min(30.) as usize));
    }
    presses
}

/// Clear one-sentence message for operations Wayland intentionally forbids.
pub(crate) fn wayland_unsupported_reason(op: &str) -> String {
    match op {
        "window_at" => tr!(
            "Wayland nie pozwala aplikacjom sprawdzać, jakie okno leży pod wskazanym punktem ekranu.",
            "Wayland does not allow apps to inspect which window lies under a given screen point."
        )
        .into(),
        "activity" => tr!(
            "Wayland nie udostępnia globalnego położenia kursora myszy innym aplikacjom.",
            "Wayland does not expose the global mouse pointer position to other apps."
        )
        .into(),
        "capture" => tr!(
            "Na Wayland zrzuty ekranu dla sterowania komputerem są wyłączone. Przy logowaniu wybierz sesję X11.",
            "On Wayland screenshots for computer control are disabled. Choose an X11 session when you log in."
        )
        .into(),
        _ => wayland_read_only_reason(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::screen::quick::judge::{self, Choice, Intent, Kind, Refusal};

    fn node(key: u64, role: AtspiRole, name: &str, x: f64, y: f64) -> RawAtspiNode {
        RawAtspiNode {
            key,
            role,
            name: name.into(),
            description: String::new(),
            help: String::new(),
            id: String::new(),
            rect: Rect {
                x,
                y,
                w: 100.0,
                h: 32.0,
            },
            enabled: true,
            showing: true,
            focused: false,
            checked: false,
            selected: false,
            indeterminate: false,
            password: false,
            parent: None,
            text_value: None,
            acts: false,
            unread: false,
        }
    }

    #[test]
    fn fingers_turn_the_x11_wheel_the_way_they_go() {
        let mut rolled = (0., 0.);
        assert!(x11_wheel(&mut rolled, (0., 30.)).is_empty(), "not a whole notch yet");
        assert_eq!(x11_wheel(&mut rolled, (0., 60.)), [4, 4]);
        assert_eq!(x11_wheel(&mut rolled, (45., -100.)), [5, 5, 6]);
    }

    #[test]
    fn detects_x11_and_wayland_desktop_sessions() {
        assert_eq!(
            detect_session(
                Some("wayland-0"),
                Some("wayland"),
                Some("ubuntu:GNOME"),
                Some(":0")
            ),
            LinuxSession::WaylandGnome
        );
        assert_eq!(
            detect_session(Some("wayland-0"), Some("wayland"), Some("KDE"), Some(":0")),
            LinuxSession::WaylandKde
        );
        assert_eq!(
            detect_session(Some("wayland-1"), Some("wayland"), Some("Hyprland"), None),
            LinuxSession::WaylandOther
        );
        assert_eq!(
            detect_session(None, Some("x11"), Some("XFCE"), Some(":0")),
            LinuxSession::X11
        );
        assert_eq!(detect_session(None, None, None, None), LinuxSession::Unknown);
    }

    #[test]
    fn wayland_reads_and_never_promises_a_click_screenshot_or_stop() {
        let x11 = permissions_for_linux(LinuxSession::X11, true, true, true);
        assert!(x11.supported && x11.accessibility && x11.screen_recording && x11.reason.is_none());
        assert_eq!(x11.session, Some("x11"));
        assert_eq!(
            x11.capabilities,
            Some(Capabilities {
                read: true,
                click: true,
                stop: true
            })
        );
        for session in [
            LinuxSession::WaylandGnome,
            LinuxSession::WaylandKde,
            LinuxSession::WaylandOther,
        ] {
            let wayland = permissions_for_linux(session, true, false, false);
            assert!(!wayland.accessibility && !wayland.screen_recording && wayland.reason.is_some());
            assert_eq!(
                wayland.capabilities,
                Some(Capabilities {
                    read: true,
                    click: false,
                    stop: false
                })
            );
        }
    }

    #[test]
    fn refuses_root_setuid_other_user_and_unreadable_processes() {
        let status = "Name:\tgedit\nUid:\t1000\t1000\t1000\t1000\nGid:\t1000\t1000\t1000\t1000\n";
        let uids = parse_proc_status_uids(status);
        assert_eq!(uids, Some((1000, 1000, 1000, 1000)));
        assert!(check_linux_privilege(1000, 1000, uids).is_ok());

        // Root target is ALWAYS refused, even if Desk itself ran as root (0).
        let root_uids = parse_proc_status_uids("Uid:\t0\t0\t0\t0\n");
        assert!(check_linux_privilege(1000, 1000, root_uids).is_err());
        assert!(check_linux_privilege(0, 0, root_uids).is_err());
        // Setuid root target
        assert!(check_linux_privilege(1000, 1000, Some((1000, 0, 0, 0))).is_err());
        // Another user
        assert!(check_linux_privilege(1000, 1000, Some((1001, 1001, 1001, 1001))).is_err());
        // Unreadable /proc/<pid>/status fails closed
        assert!(check_linux_privilege(1000, 1000, None).is_err());
    }

    #[test]
    fn decodes_x11_zpixmap_formats_and_clamps_window_bounds() {
        // 2x1 32-bit BGRX (LSB first): pixel 0 = red (R=0xAA,G=0xBB,B=0xCC), pixel 1 = green
        let bgrx = [0xCC, 0xBB, 0xAA, 0x00, 0x00, 0xFF, 0x00, 0xFF];
        let rgba = decode_x11_zpixmap(
            &bgrx,
            2,
            1,
            32,
            true,
            0x00FF_0000,
            0x0000_FF00,
            0x0000_00FF,
        )
        .unwrap();
        assert_eq!(rgba, [0xAA, 0xBB, 0xCC, 255, 0x00, 0xFF, 0x00, 255]);

        // 1x1 16-bit RGB565 pure red (0xF800)
        let rgb565 = 0xF800u16.to_le_bytes();
        let rgba16 = decode_x11_zpixmap(&rgb565, 1, 1, 16, true, 0xF800, 0x07E0, 0x001F).unwrap();
        assert_eq!(rgba16, [255, 0, 0, 255]);

        // Truncated data is rejected
        assert!(decode_x11_zpixmap(&[0, 1, 2], 1, 1, 32, true, 0xFF0000, 0xFF00, 0xFF).is_err());

        // Clamping partially off-screen windows
        assert_eq!(clamp_window_rect(-50, -20, 300, 200, 1920, 1080), Some((0, 0, 250, 180)));
        assert_eq!(clamp_window_rect(1800, 1000, 300, 200, 1920, 1080), Some((1800, 1000, 120, 80)));
        assert_eq!(clamp_window_rect(2000, 0, 100, 100, 1920, 1080), None);
    }

    #[test]
    fn matches_linux_app_identifiers() {
        assert!(match_linux_app_id(
            "org.gnome.TextEditor",
            Some("org.gnome.TextEditor"),
            Some(("gnome-text-editor", "gnome-text-editor")),
            "gnome-text-edit",
            Some("Text Editor")
        ));
        assert!(match_linux_app_id(
            "org.mozilla.firefox",
            None,
            Some(("Navigator", "firefox")),
            "firefox-bin",
            Some("Firefox")
        ));
        assert!(match_linux_app_id(
            "gedit",
            None,
            Some(("gedit", "Gedit")),
            "gedit",
            None
        ));
        assert!(!match_linux_app_id(
            "libreoffice",
            None,
            Some(("gedit", "Gedit")),
            "gedit",
            None
        ));
    }

    #[test]
    fn atspi_tree_maps_to_judge_view_and_protects_passwords() {
        let mut pwd = node(2, AtspiRole::PasswordText, "Hasło", 10.0, 50.0);
        pwd.password = true;
        pwd.text_value = Some("sekret".into());
        pwd.focused = true;

        let mut hidden = node(3, AtspiRole::Button, "Ukryty", 10.0, 120.0);
        hidden.showing = false;

        let view = build_view(
            77,
            "Ustawienia".into(),
            false,
            &[
                node(1, AtspiRole::Button, "Zapisz", 10.0, 10.0),
                pwd,
                hidden,
                node(4, AtspiRole::Button, "Wypchnij", 140.0, 10.0),
            ],
            true,
        );

        let mut nodes = [
            node(1, AtspiRole::DocumentWeb, "", 0.0, 0.0),
            node(2, AtspiRole::PasswordText, "", 0.0, 0.0),
        ];
        nodes[0].focused = true;
        assert_eq!(
            focused(&nodes[..1], false).0,
            Focus::Unknown,
            "the field inside the page was not reached"
        );
        assert_eq!(focused(&nodes[..1], true).0, Focus::Field);
        (nodes[1].focused, nodes[1].password) = (true, true);
        assert_eq!(focused(&nodes, true), (Focus::Secret, Some(2)));

        // An empty field is read; without that no risky step in its window could ever be agreed to.
        let mut form = [
            node(1, AtspiRole::DocumentWeb, "", 0.0, 0.0),
            node(2, AtspiRole::Other, "", 0.0, 0.0),
            node(3, AtspiRole::Entry, "Szukaj", 0.0, 0.0),
        ];
        (form[1].parent, form[2].parent, form[2].text_value) =
            (Some(0), Some(1), Some(String::new()));
        let page = build_view(1, "Sklep".into(), false, &form, true);
        assert!(judge::asked(&page, 0).is_some());
        assert!(page.things[1].web && page.things[1].parent == Some(0));

        assert_eq!(view.things.len(), 3);
        assert!(view.things[1].secure);
        assert_eq!(view.things[1].value, Value::None);
        assert_eq!(
            judge::choose(&view, &Intent::Click { name: "Zapisz".into() }),
            Some(Choice::Do(0))
        );
        assert_eq!(
            judge::choose(
                &view,
                &Intent::Type {
                    text: "abc".into(),
                    field: None
                }
            ),
            Some(Choice::Refuse(Refusal::Password))
        );
        assert_eq!(judge::risky(&view, 2), Some(Kind::Other));
    }

    #[test]
    fn maps_polish_keysyms_and_named_keys() {
        assert_eq!(x11_keysym("return"), Some(0xFF0D));
        assert_eq!(x11_keysym("escape"), Some(0xFF1B));
        assert_eq!(x11_keysym("["), Some(0x005B));
        assert_eq!(x11_keysym("]"), Some(0x005D));
        assert_eq!(char_to_keysym('a'), b'a' as u32);
        assert_eq!(char_to_keysym('ą'), 0x0100_0105);
        assert_eq!(char_to_keysym('ć'), 0x0100_0107);
        assert_eq!(char_to_keysym('ę'), 0x0100_0119);
        assert_eq!(char_to_keysym('ł'), 0x0100_0142);
        assert_eq!(char_to_keysym('ń'), 0x0100_0144);
        assert_eq!(char_to_keysym('ó'), 0x00F3);
        assert_eq!(char_to_keysym('ś'), 0x0100_015B);
        assert_eq!(char_to_keysym('ź'), 0x0100_017A);
        assert_eq!(char_to_keysym('ż'), 0x0100_017C);
        assert_eq!(char_to_keysym('Ż'), 0x0100_017B);
    }

    #[test]
    fn what_has_actions_is_asked_for_their_names_and_an_unread_thing_stops_everything() {
        let child = |key, acts| RawAtspiNode { parent: Some(0), acts, ..node(key, AtspiRole::Button, "", 0.0, 0.0) };
        let root = node(1, AtspiRole::Button, "Okno", 0.0, 0.0);
        let found = lying(&[root, child(2, false), child(3, true)]).unwrap();
        assert_eq!(found.iter().map(|one| (one.key, one.press)).collect::<Vec<_>>(), [(2, Press::No), (3, Press::Ask)]);
        assert!(lying(&[child(2, false), RawAtspiNode { unread: true, ..child(3, false) }]).is_none());
        for name in ["Press", "click", "click ancestor", "Toggle", "ShowMenu", ""] {
            assert!(is_press(name), "{name}");
        }
        for name in ["SetFocus", "Set focus", "showContextMenu"] {
            assert!(!is_press(name), "{name}");
        }
    }

}
