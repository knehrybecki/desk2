//! Linux X11 backend for "Pokaż raz, Desk powtórzy":
//! - Platform-independent pure logic (Wayland vs X11 session checks, AT-SPI2 password/role mapping,
//!   point-to-control matching, XInput2 XTEST/repeat filtering, X11 keysym classification, browser
//!   metadata URL extraction, and app validation) so unit tests run on every OS (macOS, Windows, Linux).
//! - `#[cfg(target_os = "linux")]` implementation:
//!   - Honest Polish refusal on Wayland for both recording and playback.
//!   - `LinuxHands` implementing `play::Hands` over AT-SPI2 + X11 (`x11rb` / `XTest` / `gtk-launch`).
//!   - Live recording on X11 via XInput2 raw events (`RawButtonPress`, `RawButtonRelease`,
//!     `RawMotion`, `RawKeyPress`) on a dedicated listener thread feeding an AT-SPI2 worker thread
//!     driving `record::Recorder` and all 7 guards from `sensitive.rs`.
use super::sensitive::{KeyAction, is_forbidden_app, is_password_field_name};
use crate::screen::{
    keys,
    linux_logic::{AtspiRole, LinuxSession, RawAtspiNode, build_view},
    programs,
    quick::judge,
};
use std::collections::{HashMap, HashSet};

// ---------------------------------------------------------------------------
// Platform-independent helpers (compiled and unit-tested on every OS)
// ---------------------------------------------------------------------------

/// Honest refusal message shown on Wayland for both recording and playback.
pub(crate) fn wayland_replay_refusal() -> String {
    tr!(
        "Powtórki na Linuksie wymagają sesji X11. Na Waylandzie Desk nie może nasłuchiwać kliknięć ani klawiszy w innych oknach, więc nagrywanie i odtwarzanie są wyłączone. Przy logowaniu wybierz sesję X11.",
        "Replays on Linux require an X11 session. On Wayland Desk cannot observe clicks or keys in other windows, so recording and playback are disabled. Choose an X11 session when you log in."
    )
    .into()
}

/// Verifies that the current Linux graphical session supports replay recording and playback (X11 only).
pub(crate) fn check_replay_session(session: LinuxSession) -> Result<(), String> {
    match session {
        LinuxSession::X11 => Ok(()),
        LinuxSession::WaylandGnome | LinuxSession::WaylandKde | LinuxSession::WaylandOther => {
            Err(wayland_replay_refusal())
        }
        LinuxSession::Unknown => Err(tr!(
            "Nie wykryto sesji graficznej X11. Powtórki na Linuksie wymagają sesji X11.",
            "No X11 graphical session was detected. Replays on Linux require an X11 session."
        )
        .into()),
    }
}

/// Recognizes AT-SPI2 password text role names (`password text`, `ROLE_PASSWORD_TEXT`, etc.).
pub(crate) fn is_atspi_password_role(role_name: &str) -> bool {
    let cleaned: String = role_name
        .trim()
        .to_ascii_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();
    matches!(
        cleaned.as_str(),
        "passwordtext" | "rolepasswordtext" | "axsecuretextfield"
    )
}

/// Rule 2 & 4: identifies password fields from AT-SPI2 role, raw role string, or accessible names.
pub(crate) fn is_password_control(
    role: AtspiRole,
    raw_role_name: Option<&str>,
    names: &[String],
) -> bool {
    role == AtspiRole::PasswordText
        || raw_role_name.is_some_and(is_atspi_password_role)
        || is_password_field_name(names)
}

/// Interactive AX-normalized roles eligible for click recording and point lookup.
pub(crate) fn is_interactive_ax_role(thing: &judge::Thing) -> bool {
    judge::is_field(thing)
        || judge::is_tab(thing)
        || matches!(
            thing.role.as_str(),
            "AXButton"
                | "AXLink"
                | "AXMenuItem"
                | "AXMenuButton"
                | "AXPopUpButton"
                | "AXCheckBox"
                | "AXRadioButton"
                | "AXSwitch"
                | "AXDisclosureTriangle"
                | "AXRow"
        )
}

/// Known Linux web browser identifiers (`_GTK_APPLICATION_ID`, `WM_CLASS`, `/proc/<pid>/comm`, AT-SPI name).
pub(crate) fn is_linux_browser(app_id: &str, app_name: &str) -> bool {
    const BROWSERS: &[&str] = &[
        "firefox",
        "firefox-esr",
        "chrome",
        "google-chrome",
        "chromium",
        "chromium-browser",
        "brave",
        "brave-browser",
        "vivaldi",
        "vivaldi-stable",
        "opera",
        "microsoft-edge",
        "edge",
        "epiphany",
        "zen",
        "zen-browser",
        "librewolf",
        "waterfox",
        "floorp",
        "falkon",
        "midori",
    ];
    let matches_one = |raw: &str| {
        let lower = raw
            .trim()
            .trim_end_matches(".desktop")
            .to_ascii_lowercase();
        if lower.is_empty() {
            return false;
        }
        let tail = lower.rsplit('.').next().unwrap_or(lower.as_str());
        BROWSERS.iter().any(|&b| {
            lower == b
                || tail == b
                || lower.starts_with(&format!("{b}-"))
                || lower.starts_with(&format!("{b} "))
                || tail.starts_with(&format!("{b}-"))
        })
    };
    matches_one(app_id) || matches_one(app_name)
}

/// Rule 6: password managers, system auth/consent prompts, terminals, settings, and Desk itself.
/// Fails closed if all identifiers are empty.
pub(crate) fn is_forbidden_linux_app(app_id: &str, proc_name: &str, atspi_name: &str) -> bool {
    let a = app_id.trim();
    let p = proc_name.trim();
    let n = atspi_name.trim();
    if a.is_empty() && p.is_empty() && n.is_empty() {
        return true;
    }
    let check_one = |s: &str| {
        !s.is_empty()
            && (is_forbidden_app(s, s)
                || programs::closed(s)
                || crate::computer::native::protected_app(s))
    };
    check_one(a) || check_one(p) || check_one(n)
}

/// Picks a stable Linux application identifier for `Looked::app` and `Act::Open { app }`.
pub(crate) fn canonical_app_id(
    gtk_app_id: Option<&str>,
    wm_class: Option<(&str, &str)>,
    proc_name: &str,
    atspi_name: &str,
) -> String {
    if let Some(id) = gtk_app_id.map(str::trim).filter(|s| !s.is_empty()) {
        return id.trim_end_matches(".desktop").to_string();
    }
    let proc_trimmed = proc_name.trim();
    if !proc_trimmed.is_empty() {
        return proc_trimmed.to_string();
    }
    if let Some((inst, cls)) = wm_class {
        let inst = inst.trim();
        if !inst.is_empty() {
            return inst.to_string();
        }
        let cls = cls.trim();
        if !cls.is_empty() {
            return cls.to_string();
        }
    }
    atspi_name.trim().to_string()
}

/// Rejects paths, flags, or traversal sequences before launching a Linux app via `gtk-launch`.
pub(crate) fn validate_launch_id(app: &str) -> Result<(), String> {
    let trimmed = app.trim();
    if trimmed.is_empty()
        || trimmed.starts_with('-')
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains("..")
        || trimmed.contains(char::is_control)
    {
        return Err(tr!(
            "Podaj identyfikator aplikacji, nie ścieżkę ani polecenie.",
            "Provide an application identifier, not a path or command."
        )
        .into());
    }
    Ok(())
}

/// Merges multiple AT-SPI2 windows of the same application (e.g. main window + modal dialog)
/// into one `judge::View` while keeping `window`, `parent`, `focused`, and `complete` accurate.
pub(crate) fn merge_window_views(
    windows: Vec<(u64, String, bool, Vec<RawAtspiNode>, bool)>,
) -> judge::View {
    let mut merged = judge::View {
        windows: Vec::with_capacity(windows.len()),
        things: Vec::new(),
        focused: None,
        complete: !windows.is_empty(),
    };
    for (win_key, title, modal, raw, complete) in windows {
        let part = build_view(win_key, title, modal, &raw, complete);
        let win_idx = merged.windows.len();
        let thing_offset = merged.things.len();
        merged.complete &= part.complete;
        merged.windows.extend(part.windows);
        if let Some(local_focus) = part.focused {
            merged.focused = Some(thing_offset + local_focus);
        }
        for mut thing in part.things {
            thing.window = win_idx;
            thing.parent = thing.parent.map(|p| thing_offset + p);
            merged.things.push(thing);
        }
    }
    merged
}

/// Depth of a control in `view.things` (used to break area ties in favor of inner controls).
fn thing_depth(view: &judge::View, idx: usize) -> usize {
    let mut depth = 0usize;
    let mut cur = view.things.get(idx).and_then(|t| t.parent);
    while let Some(p) = cur {
        depth += 1;
        if depth > 64 {
            break;
        }
        cur = view.things.get(p).and_then(|t| t.parent);
    }
    depth
}

/// Picks the deepest / smallest interactive control (or secure password field) in the front window
/// whose AT-SPI2 screen rectangle contains `(x, y)`.
pub(crate) fn pick_thing_at_point(view: &judge::View, x: f64, y: f64) -> Option<usize> {
    if view.windows.is_empty() {
        return None;
    }
    let front_win = judge::front_window(view);
    let mut best: Option<(f64, usize, usize)> = None; // (area, depth, index)
    for (i, t) in view.things.iter().enumerate() {
        if t.window != front_win || t.rect.w <= 0.0 || t.rect.h <= 0.0 {
            continue;
        }
        if !(is_interactive_ax_role(t) || t.secure) {
            continue;
        }
        let r = t.rect;
        if x < r.x || x >= r.x + r.w || y < r.y || y >= r.y + r.h {
            continue;
        }
        let area = r.w * r.h;
        let depth = thing_depth(view, i);
        let replace = match best {
            None => true,
            Some((best_area, best_depth, _)) => {
                area < best_area - 1.0
                    || ((area - best_area).abs() <= 1.0 && depth >= best_depth)
            }
        };
        if replace {
            best = Some((area, depth, i));
        }
    }
    best.map(|(_, _, idx)| idx)
}

/// Extracts the page URL ONLY from AT-SPI2 `Document` attributes (`DocURL` / `URI` / `url`).
pub(crate) fn extract_document_url(attrs: &HashMap<String, String>) -> Option<String> {
    for key in ["DocURL", "docurl", "URI", "uri", "url", "URL"] {
        if let Some(val) = attrs.get(key) {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

/// Recognizes synthetic XTEST virtual pointer/keyboard devices in XInput2 device lists.
pub(crate) fn is_xtest_device_name(name: &str) -> bool {
    name.to_ascii_lowercase().contains("xtest")
}

/// Filters out synthetic XTEST events, events emitted while Desk injects input, and key auto-repeats.
pub(crate) fn should_ignore_xinput_event(
    source_device_id: u16,
    xtest_ids: &HashSet<u16>,
    desk_injecting: bool,
    is_key_repeat: bool,
) -> bool {
    desk_injecting || is_key_repeat || xtest_ids.contains(&source_device_id)
}

/// Modifiers tracked for XInput2 raw keyboard events.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct LinuxModifiers {
    pub ctrl: bool,
    pub alt: bool,
    pub shift: bool,
    pub super_key: bool,
    /// ISO_Level3_Shift (Mod5 / AltGr) — produces Polish diacritics (`ą ć ę ł ń ó ś ź ż`), never shortcuts.
    pub altgr: bool,
}

/// Classification of a raw X11 keysym directly inside the XInput2 listener thread (Rule 1).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum LinuxKeyClassification {
    /// Bare Escape immediately stops recording.
    Escape,
    /// Modifier key itself (Shift, Ctrl, Alt, Super, AltGr, CapsLock): produces no recording event.
    ModifierOnly,
    /// Filtered `KeyAction`: printable characters become `TypingActivity` with zero payload.
    Action(KeyAction),
}

/// True for X11 modifier/lock keysyms that should never emit typing or shortcut steps by themselves.
pub(crate) fn is_modifier_keysym(keysym: u32) -> bool {
    matches!(
        keysym,
        0xFFE1..=0xFFEE // Shift_L..Hyper_R (includes Control, CapsLock, Meta, Alt, Super, Hyper)
        | 0xFE03        // ISO_Level3_Shift (AltGr)
        | 0xFE01        // ISO_Lock
        | 0xFF7E        // Mode_switch
        | 0xFF7F        // Num_Lock
        | 0xFF14        // Scroll_Lock
    )
}

/// Maps an X11 keysym to its normalized `screen::keys` name.
pub(crate) fn x11_keysym_to_key_name(keysym: u32) -> Option<&'static str> {
    Some(match keysym {
        0xFF0D | 0xFF8D => "return",
        0xFF09 | 0xFE20 => "tab",
        0x0020 => "space",
        0xFF08 => "backspace",
        0xFFFF => "delete",
        0xFF1B => "escape",
        0xFF51 => "left",
        0xFF52 => "up",
        0xFF53 => "right",
        0xFF54 => "down",
        0xFF50 => "home",
        0xFF57 => "end",
        0xFF55 => "pageup",
        0xFF56 => "pagedown",
        0x005B => "[",
        0x005D => "]",
        0x0061 | 0x0041 => "a",
        0x0062 | 0x0042 => "b",
        0x0063 | 0x0043 => "c",
        0x0064 | 0x0044 => "d",
        0x0065 | 0x0045 => "e",
        0x0066 | 0x0046 => "f",
        0x0067 | 0x0047 => "g",
        0x0068 | 0x0048 => "h",
        0x0069 | 0x0049 => "i",
        0x006A | 0x004A => "j",
        0x006B | 0x004B => "k",
        0x006C | 0x004C => "l",
        0x006D | 0x004D => "m",
        0x006E | 0x004E => "n",
        0x006F | 0x004F => "o",
        0x0070 | 0x0050 => "p",
        0x0071 | 0x0051 => "q",
        0x0072 | 0x0052 => "r",
        0x0073 | 0x0053 => "s",
        0x0074 | 0x0054 => "t",
        0x0075 | 0x0055 => "u",
        0x0076 | 0x0056 => "v",
        0x0077 | 0x0057 => "w",
        0x0078 | 0x0058 => "x",
        0x0079 | 0x0059 => "y",
        0x007A | 0x005A => "z",
        0x0030 => "0",
        0x0031 => "1",
        0x0032 => "2",
        0x0033 => "3",
        0x0034 => "4",
        0x0035 => "5",
        0x0036 => "6",
        0x0037 => "7",
        0x0038 => "8",
        0x0039 => "9",
        _ => return None,
    })
}

fn format_linux_combo(name: &str, ctrl: bool, alt: bool, shift: bool) -> String {
    let mut parts = Vec::with_capacity(4);
    if ctrl {
        parts.push("ctrl");
    }
    if alt {
        parts.push("alt");
    }
    if shift {
        parts.push("shift");
    }
    parts.push(name);
    parts.join("+")
}

/// Rule 1 key classifier called directly on raw XInput2 key events on Linux X11.
/// Printable characters (including Polish AltGr diacritics) are dropped immediately as `TypingActivity`.
pub(crate) fn classify_x11_keysym(keysym: u32, mods: LinuxModifiers) -> LinuxKeyClassification {
    if keysym == 0 || is_modifier_keysym(keysym) {
        return LinuxKeyClassification::ModifierOnly;
    }
    // Immediate recording stop on Escape (unless modified by Ctrl/Super).
    if keysym == 0xFF1B && !mods.ctrl && !mods.super_key {
        return LinuxKeyClassification::Escape;
    }
    // Desktop-level Super shortcuts are not replayed via XTest.
    if mods.super_key && !mods.ctrl {
        return LinuxKeyClassification::Action(KeyAction::Ignored);
    }
    // AltGr (ISO_Level3_Shift) produces Polish diacritics (ą, ć, ę, ł, ń, ó, ś, ź, ż) -> TypingActivity.
    if mods.altgr && !mods.ctrl {
        return LinuxKeyClassification::Action(KeyAction::TypingActivity);
    }
    let Some(name) = x11_keysym_to_key_name(keysym) else {
        return LinuxKeyClassification::Action(if mods.ctrl || mods.alt {
            KeyAction::Ignored
        } else {
            KeyAction::TypingActivity
        });
    };
    let shift = mods.shift || keysym == 0xFE20; // ISO_Left_Tab implies Shift+Tab
    let nav_or_submit = matches!(
        name,
        "return"
            | "tab"
            | "left"
            | "right"
            | "down"
            | "up"
            | "home"
            | "end"
            | "pageup"
            | "pagedown"
    );
    // Plain backspace/delete inside text fields is typing activity (never leak password edits).
    if matches!(name, "backspace" | "delete") && !mods.ctrl && !mods.alt {
        return LinuxKeyClassification::Action(KeyAction::TypingActivity);
    }
    // Ctrl shortcuts (e.g. ctrl+c, ctrl+v, ctrl+shift+t, ctrl+tab) and Alt shortcuts (when not AltGr).
    if mods.ctrl || (mods.alt && (nav_or_submit || name != "space")) {
        let combo = format_linux_combo(name, mods.ctrl, mods.alt, shift);
        return LinuxKeyClassification::Action(if keys::parse_combo(&combo).is_ok() {
            KeyAction::Combo(combo)
        } else {
            KeyAction::Ignored
        });
    }
    if nav_or_submit {
        let combo = format_linux_combo(name, false, false, shift);
        return LinuxKeyClassification::Action(if keys::parse_combo(&combo).is_ok() {
            KeyAction::Combo(combo)
        } else {
            KeyAction::Ignored
        });
    }
    // Plain letters, digits, Space, Shift+letter, punctuation -> TypingActivity with zero character data.
    LinuxKeyClassification::Action(KeyAction::TypingActivity)
}

// ---------------------------------------------------------------------------
// Linux X11 + AT-SPI2 implementation
// ---------------------------------------------------------------------------

#[cfg(target_os = "linux")]
mod imp {
    use super::*;
    use crate::screen::{
        Button,
        frame::{self, Rect},
        guard,
        linux::{
            self, FIND, ONE_CONTROL, ONE_PROGRAM, accessible, atspi_available, atspi_invoke_at,
            bus_pid, check_pid_allowed, check_pid_privilege, current_session, extents, map_role,
            node_key, process_name, require_unlocked_screen, within, x11,
        },
        linux_logic::match_linux_app_id,
        quick::judge::{Focused, Kind, Value},
        replay::{
            play::Hands,
            record::{
                ClickOutcome, FieldRead, FocusInfo, HoveredControl, RawEvent, RecordDraft,
                RecordStatus, Recorder, StopReason,
            },
            sensitive::{resolve_site, wipe_bytes, wipe_string},
            target::{Looked, Site, Target},
        },
    };
    use atspi::{
        AccessibilityConnection, Interface, Role, State,
        proxy::{
            accessible::ObjectRefExt,
            component::ComponentProxy,
            document::DocumentProxy,
            editable_text::EditableTextProxy,
            text::TextProxy,
        },
    };
    use std::{
        collections::VecDeque,
        path::PathBuf,
        sync::{
            Arc, Mutex,
            atomic::{AtomicBool, Ordering},
            mpsc::{self, RecvTimeoutError, SyncSender},
        },
        time::{Duration, Instant},
    };
    use tauri::{AppHandle, Manager};
    use x11rb::{
        connection::Connection as X11Conn,
        protocol::{
            Event as X11Event,
            xinput::{self, Device as XiDevice, EventMask as XiEventMask, KeyEventFlags, XIEventMask},
            xproto::{self, AtomEnum, ConnectionExt as _, KeyButMask},
        },
        rust_connection::RustConnection,
    };

    const MAX_NODES: usize = 3000;
    const READ_LIMIT: Duration = Duration::from_millis(1500);
    const HOVER_READ_LIMIT: Duration = Duration::from_millis(600);
    const HOVER_DWELL: Duration = Duration::from_millis(120);
    const WORKER_TICK: Duration = Duration::from_millis(120);
    const CLICK_SETTLE: Duration = Duration::from_millis(140);
    const MOTION_THROTTLE: Duration = Duration::from_millis(25);
    const PRESS_LIMIT: Duration = Duration::from_secs(2);
    const FIELD_READ_LIMIT: Duration = Duration::from_millis(700);

    /// Refuses Wayland and unknown sessions immediately with an honest Polish message.
    pub(crate) fn ensure_x11_replay() -> Result<(), String> {
        check_replay_session(current_session())
    }

    /// Reads `_GTK_APPLICATION_ID` from an X11 window if set.
    fn read_gtk_app_id(conn: &RustConnection, win: xproto::Window) -> Option<String> {
        let atom = conn
            .intern_atom(false, b"_GTK_APPLICATION_ID")
            .ok()?
            .reply()
            .ok()?
            .atom;
        let utf8 = conn
            .intern_atom(false, b"UTF8_STRING")
            .ok()?
            .reply()
            .ok()?
            .atom;
        let reply = conn
            .get_property(false, win, atom, utf8, 0, 256)
            .ok()?
            .reply()
            .ok()?;
        if !reply.value.is_empty() {
            return Some(
                String::from_utf8_lossy(&reply.value)
                    .trim_matches('\0')
                    .to_string(),
            );
        }
        let reply = conn
            .get_property(false, win, atom, AtomEnum::STRING, 0, 256)
            .ok()?
            .reply()
            .ok()?;
        (!reply.value.is_empty()).then(|| {
            String::from_utf8_lossy(&reply.value)
                .trim_matches('\0')
                .to_string()
        })
    }

    /// Basic metadata of an allowed non-Desk X11 application window.
    #[derive(Clone)]
    struct FrontApp {
        x11_window: xproto::Window,
        x11_title: String,
        pid: u32,
        app_id: String,
        proc_name: String,
        wm_class: Option<(String, String)>,
        gtk_app_id: Option<String>,
    }

    fn build_app_info(
        conn: &RustConnection,
        win: xproto::Window,
        pid: u32,
        x11_title: String,
    ) -> Option<FrontApp> {
        if pid == 0 || pid == std::process::id() {
            return None;
        }
        if check_pid_allowed(pid).is_err() {
            return None;
        }
        let proc_name = process_name(pid);
        let wm_class = x11::window_wm_class(conn, win);
        let gtk_app_id = read_gtk_app_id(conn, win);
        let wm_pair = wm_class.as_ref().map(|(a, b)| (a.as_str(), b.as_str()));
        let app_id = canonical_app_id(gtk_app_id.as_deref(), wm_pair, &proc_name, "");
        if is_forbidden_linux_app(&app_id, &proc_name, "") {
            return None;
        }
        if let Some((ref i, ref c)) = wm_class
            && (is_forbidden_linux_app(i, &proc_name, "")
                || is_forbidden_linux_app(c, &proc_name, ""))
        {
            return None;
        }
        Some(FrontApp {
            x11_window: win,
            x11_title,
            pid,
            app_id,
            proc_name,
            wm_class,
            gtk_app_id,
        })
    }

    fn front_app_info() -> Option<FrontApp> {
        let (conn, _, _, _) = x11::connect().ok()?;
        let (win, pid, title) = x11::front_window_raw().ok()?;
        build_app_info(&conn, win, pid, title)
    }

    /// Resolves the allowed non-Desk X11 window directly under `(x, y)` (so hovering or clicking
    /// an inactive window right after clicking "Start recording" in Desk works immediately).
    fn app_info_at(at: (f64, f64)) -> Option<FrontApp> {
        let (rpid, rwin, title) = x11::receiver_at(at).ok()?;
        let pid = u32::try_from(rpid).ok()?;
        let win = u32::try_from(rwin).ok()?;
        let (conn, _, _, _) = x11::connect().ok()?;
        build_app_info(&conn, win, pid, title)
    }

    /// Returns true if `(x, y)` lies over any X11 window belonging to Desk itself.
    fn point_in_desk_window(at: (f64, f64)) -> bool {
        let Ok((conn, _, root, _)) = x11::connect() else {
            return true;
        };
        let (x, y) = (at.0.round() as i16, at.1.round() as i16);
        let own_pid = std::process::id();
        let mut outer = root;
        for _ in 0..16 {
            let Ok(cookie) = conn.translate_coordinates(root, outer, x, y) else {
                return true;
            };
            let Ok(found) = cookie.reply() else {
                return true;
            };
            if found.child == x11rb::NONE {
                break;
            }
            let child = found.child;
            let pid = x11::window_pid(&conn, child);
            if pid == own_pid {
                return true;
            }
            if pid != 0 && programs::is_desk(&process_name(pid)) {
                return true;
            }
            outer = child;
        }
        false
    }

    /// Snapshot of the frontmost Linux application read via AT-SPI2.
    /// Field text values are wiped in `Drop` so no text lingers in heap memory.
    struct LinuxTree {
        app_id: String,
        #[allow(dead_code)]
        app_name: String,
        #[allow(dead_code)]
        proc_name: String,
        pid: u32,
        x11_window: xproto::Window,
        site: Site,
        view: judge::View,
        places: HashMap<u64, (String, String)>,
        texts: HashMap<u64, String>,
    }

    impl Drop for LinuxTree {
        fn drop(&mut self) {
            for (_, mut val) in self.texts.drain() {
                wipe_string(&mut val);
            }
        }
    }

    async fn read_text_proxy(conn: &zbus::Connection, bus: &str, path: &str) -> zbus::Result<String> {
        const MOST: i32 = 4096;
        let field = TextProxy::builder(conn)
            .destination(bus.to_string())?
            .path(path.to_string())?
            .cache_properties(zbus::proxy::CacheProperties::No)
            .build()
            .await?;
        let count = field.character_count().await?;
        let text = if count > 0 {
            field.get_text(0, count.min(MOST)).await?
        } else {
            String::new()
        };
        Ok(if count > MOST {
            format!("{text}\0{count}")
        } else {
            text
        })
    }

    async fn read_document_url(conn: &zbus::Connection, bus: &str, path: &str) -> Option<String> {
        let doc = DocumentProxy::builder(conn)
            .destination(bus.to_string())
            .ok()?
            .path(path.to_string())
            .ok()?
            .cache_properties(zbus::proxy::CacheProperties::No)
            .build()
            .await
            .ok()?;
        if let Ok(url) = doc.get_attribute_value("DocURL").await {
            let trimmed = url.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
        let attrs = doc.get_attributes().await.ok()?;
        extract_document_url(&attrs)
    }

    async fn read_one_node(
        conn: &zbus::Connection,
        bus: &str,
        path: &str,
        parent: Option<usize>,
    ) -> Option<(RawAtspiNode, Vec<(String, String)>, Option<String>, Option<String>)> {
        let proxy = accessible(conn, bus, path).await.ok()?;
        let (role_res, role_name_res, states_res, ifaces_res, name_res, desc_res, help_res, id_res) =
            tokio::join!(
                proxy.get_role(),
                proxy.get_role_name(),
                proxy.get_state(),
                proxy.get_interfaces(),
                proxy.name(),
                proxy.description(),
                proxy.help_text(),
                proxy.accessible_id(),
            );
        let raw_role = role_res.ok()?;
        let states = states_res.ok()?;
        let mapped_role = map_role(raw_role);
        let role_name = role_name_res.ok();
        let name = name_res.as_ref().ok().cloned().unwrap_or_default();
        let description = desc_res.unwrap_or_default();
        let help = help_res.unwrap_or_default();
        let id = id_res.unwrap_or_default();

        let mut unread = ifaces_res.is_err();
        let interfaces = ifaces_res.unwrap_or_default();
        let showing = states.contains(State::Showing);
        let is_pwd_role = raw_role == Role::PasswordText
            || mapped_role == AtspiRole::PasswordText
            || role_name.as_deref().is_some_and(is_atspi_password_role);
        let candidate_names = [name.clone(), description.clone(), help.clone()];
        let password = is_pwd_role || is_password_control(mapped_role, role_name.as_deref(), &candidate_names);

        let (x, y, w, h) = if showing && interfaces.contains(Interface::Component) {
            let place = extents(conn, bus, path).await;
            unread |= place.is_err();
            place.unwrap_or_default()
        } else {
            (0, 0, 0, 0)
        };
        unread |= showing && name_res.is_err();

        // Never read text from password fields (Rule 2 & 4).
        let holds_text = matches!(
            mapped_role,
            AtspiRole::Entry | AtspiRole::Text | AtspiRole::SpinButton | AtspiRole::ComboBox
        );
        let text_value = if !password && showing && holds_text && interfaces.contains(Interface::Text) {
            read_text_proxy(conn, bus, path).await.ok()
        } else {
            None
        };

        // Read browser page origin ONLY from top-level DocumentWeb AT-SPI Document interface.
        let doc_url = if mapped_role == AtspiRole::DocumentWeb
            && showing
            && interfaces.contains(Interface::Document)
        {
            read_document_url(conn, bus, path).await
        } else {
            None
        };

        let children = if password || !showing {
            Vec::new()
        } else {
            proxy
                .get_children()
                .await
                .ok()?
                .iter()
                .filter(|child| !child.is_null())
                .filter_map(|child| {
                    Some((
                        child.name_as_str()?.to_string(),
                        child.path_as_str().to_string(),
                    ))
                })
                .collect()
        };

        let raw_text_copy = text_value.clone();
        let node = RawAtspiNode {
            key: node_key(bus, path),
            role: if is_pwd_role {
                AtspiRole::PasswordText
            } else {
                mapped_role
            },
            name,
            description,
            help,
            id,
            rect: Rect {
                x: f64::from(x),
                y: f64::from(y),
                w: f64::from(w),
                h: f64::from(h),
            },
            enabled: states.contains(State::Enabled) && states.contains(State::Sensitive),
            showing,
            focused: states.contains(State::Focused),
            checked: states.contains(State::Checked),
            selected: states.contains(State::Selected),
            indeterminate: states.contains(State::Indeterminate),
            password,
            parent,
            text_value,
            acts: interfaces.contains(Interface::Action),
            unread,
        };
        Some((node, children, raw_text_copy, doc_url))
    }

    async fn read_window_tree(
        conn: &zbus::Connection,
        bus: &str,
        path: &str,
        until: Instant,
        budget_nodes: &mut usize,
    ) -> (
        Vec<RawAtspiNode>,
        bool,
        HashMap<u64, (String, String)>,
        HashMap<u64, String>,
        Vec<String>,
    ) {
        let mut raw = Vec::new();
        let mut places = HashMap::new();
        let mut texts = HashMap::new();
        let mut doc_urls = Vec::new();
        let mut queue: VecDeque<(String, String, Option<usize>)> = VecDeque::new();
        queue.push_back((bus.to_string(), path.to_string(), None));
        let mut complete = true;
        while let Some((nbus, npath, parent)) = queue.pop_front() {
            let left = until.saturating_duration_since(Instant::now());
            if *budget_nodes >= MAX_NODES || left.is_zero() {
                complete = false;
                break;
            }
            *budget_nodes += 1;
            let Ok(Some((node, children, raw_text, doc_url))) =
                tokio::time::timeout(left.min(ONE_CONTROL), read_one_node(conn, &nbus, &npath, parent)).await
            else {
                complete = false;
                continue;
            };
            let idx = raw.len();
            if let Some(url) = doc_url {
                doc_urls.push(url);
            }
            if !node.password
                && let Some(text) = raw_text
            {
                texts.insert(node.key, text);
            }
            queue.extend(children.into_iter().map(|(cb, cp)| (cb, cp, Some(idx))));
            places.insert(node.key, (nbus, npath));
            raw.push(node);
        }
        (raw, complete, places, texts, doc_urls)
    }

    /// Reads all showing AT-SPI2 windows of `target` (active + modal dialogs).
    /// When `require_front` is true, verifies that `target.pid` remained frontmost during the read.
    fn read_linux_tree_for(
        target: &FrontApp,
        limit: Duration,
        require_front: bool,
    ) -> Result<Option<LinuxTree>, String> {
        let target_pid = target.pid;
        let x11_window = target.x11_window;
        let x11_title = target.x11_title.clone();
        let proc_name = target.proc_name.clone();
        let gtk_app_id = target.gtk_app_id.clone();
        let wm_class = target.wm_class.clone();

        let res = within(FIND + limit, async move {
            let Ok(a11y) = AccessibilityConnection::new().await else {
                return Err(tr!(
                    "Ułatwienia dostępu AT-SPI są wyłączone, więc Desk nie może odczytać okien.",
                    "AT-SPI accessibility is disabled, so Desk cannot read windows."
                )
                .to_string());
            };
            let conn = a11y.connection();
            let root = a11y
                .root_accessible_on_registry()
                .await
                .map_err(|e| format!("AT-SPI registry unavailable: {e}"))?;
            let apps = root
                .get_children()
                .await
                .map_err(|e| format!("AT-SPI get_children failed: {e}"))?;
            let self_pid = std::process::id();

            let mut matched_app_name = String::new();
            let mut showing_windows: Vec<(bool, bool, u64, String, String, String)> = Vec::new();
            for app_ref in apps {
                let Some(bus) = app_ref.name_as_str().filter(|_| !app_ref.is_null()) else {
                    continue;
                };
                let Some(pid) = bus_pid(conn, bus)
                    .await
                    .filter(|&p| p != 0 && p != self_pid && p == target_pid)
                else {
                    continue;
                };
                let _ = pid;
                let Ok(Ok(app_proxy)) =
                    tokio::time::timeout(ONE_PROGRAM, app_ref.as_accessible_proxy(conn)).await
                else {
                    continue;
                };
                matched_app_name = app_proxy.name().await.unwrap_or_default();
                let Ok(Ok(children)) =
                    tokio::time::timeout(ONE_PROGRAM, app_proxy.get_children()).await
                else {
                    continue;
                };
                for win_ref in children {
                    if win_ref.is_null() {
                        continue;
                    }
                    let Ok(win) = win_ref.as_accessible_proxy(conn).await else {
                        continue;
                    };
                    let Ok(states) = win.get_state().await else {
                        continue;
                    };
                    let active = states.contains(State::Active);
                    let modal = states.contains(State::Modal);
                    let showing = states.contains(State::Showing) || states.contains(State::Visible);
                    if !active && !modal && !showing {
                        continue;
                    }
                    let wbus = win_ref.name_as_str().unwrap_or(bus).to_string();
                    let wpath = win_ref.path_as_str().to_string();
                    let mut title = win.name().await.unwrap_or_default();
                    if title.trim().is_empty() && active {
                        title.clone_from(&x11_title);
                    }
                    let wkey = if active {
                        u64::from(x11_window)
                    } else {
                        node_key(&wbus, &wpath)
                    };
                    showing_windows.push((active, modal, wkey, title, wbus, wpath));
                }
                if !showing_windows.is_empty() {
                    break;
                }
            }
            if showing_windows.is_empty() {
                return Ok(None);
            }
            // Active non-modal window first, modal dialogs last (as `target::window` checks modal from end).
            showing_windows.sort_by_key(|(active, modal, _, _, _, _)| (*modal, !*active));

            let until = Instant::now() + limit;
            let mut budget_nodes = 0usize;
            let mut merged_inputs = Vec::with_capacity(showing_windows.len());
            let mut all_places = HashMap::new();
            let mut all_texts = HashMap::new();
            let mut all_web_urls = Vec::new();
            for (_active, modal, wkey, title, wbus, wpath) in showing_windows {
                let (raw, complete, places, texts, doc_urls) =
                    read_window_tree(conn, &wbus, &wpath, until, &mut budget_nodes).await;
                all_places.extend(places);
                all_texts.extend(texts);
                all_web_urls.extend(doc_urls);
                merged_inputs.push((wkey, title, modal, raw, complete));
            }
            let view = merge_window_views(merged_inputs);
            Ok(Some((
                matched_app_name,
                view,
                all_places,
                all_texts,
                all_web_urls,
            )))
        });

        let Some((atspi_name, view, places, texts, web_urls)) =
            res.unwrap_or_else(|| Err(linux::no_answer()))?
        else {
            return Ok(None);
        };

        // Guard against app switch during the AT-SPI read.
        if require_front && !x11::front_window_raw().is_ok_and(|(_, pid, _)| pid == target_pid) {
            return Ok(None);
        }
        let wm_pair = wm_class.as_ref().map(|(a, b)| (a.as_str(), b.as_str()));
        let app_id = canonical_app_id(gtk_app_id.as_deref(), wm_pair, &proc_name, &atspi_name);
        if is_forbidden_linux_app(&app_id, &proc_name, &atspi_name) {
            return Ok(None);
        }
        let has_web = view.things.iter().any(|t| t.web || t.role == "AXWebArea");
        let browser = is_linux_browser(&app_id, &atspi_name)
            || is_linux_browser(&proc_name, &atspi_name)
            || wm_pair.is_some_and(|(i, c)| is_linux_browser(i, c));
        let site = resolve_site(browser, view.complete, has_web, &[], &web_urls);

        Ok(Some(LinuxTree {
            app_id,
            app_name: if atspi_name.trim().is_empty() {
                proc_name.clone()
            } else {
                atspi_name
            },
            proc_name,
            pid: target_pid,
            x11_window,
            site,
            view,
            places,
            texts,
        }))
    }

    /// Reads all showing AT-SPI2 windows of the frontmost X11 application (active + modal dialogs).
    fn read_front_linux_tree(limit: Duration) -> Result<Option<LinuxTree>, String> {
        let Some(front) = front_app_info() else {
            return Ok(None);
        };
        read_linux_tree_for(&front, limit, true)
    }

    fn grab_atspi_focus(bus: &str, path: &str) -> bool {
        let bus = bus.to_string();
        let path = path.to_string();
        within(Duration::from_millis(800), async move {
            let a11y = AccessibilityConnection::new().await.ok()?;
            let comp = ComponentProxy::builder(a11y.connection())
                .destination(bus)
                .ok()?
                .path(path)
                .ok()?
                .cache_properties(zbus::proxy::CacheProperties::No)
                .build()
                .await
                .ok()?;
            comp.grab_focus().await.ok()
        })
        .flatten()
        .unwrap_or(false)
    }

    /// Sets text contents via AT-SPI2 `EditableText` after re-checking that the control is NOT a password field.
    fn set_atspi_text(bus: &str, path: &str, text: &str) -> Result<bool, String> {
        let bus = bus.to_string();
        let path = path.to_string();
        let value = text.to_string();
        within(Duration::from_millis(900), async move {
            let Ok(a11y) = AccessibilityConnection::new().await else {
                return Ok(false);
            };
            let conn = a11y.connection();
            let Ok(proxy) = accessible(conn, &bus, &path).await else {
                return Ok(false);
            };
            let (role, role_name, ifaces, name) = tokio::join!(
                proxy.get_role(),
                proxy.get_role_name(),
                proxy.get_interfaces(),
                proxy.name(),
            );
            let Ok(role) = role else {
                return Err(keys::refuse_unless_field(keys::Focus::Unknown).unwrap_err());
            };
            let names = name.map(|n| vec![n]).unwrap_or_default();
            if is_password_control(map_role(role), role_name.ok().as_deref(), &names) {
                return Err(keys::refuse_unless_field(keys::Focus::Secret).unwrap_err());
            }
            let Ok(ifaces) = ifaces else {
                return Ok(false);
            };
            if !ifaces.contains(Interface::EditableText) {
                return Ok(false);
            }
            let Ok(edit) = EditableTextProxy::builder(conn)
                .destination(bus)
                .map_err(|e| e.to_string())?
                .path(path)
                .map_err(|e| e.to_string())?
                .cache_properties(zbus::proxy::CacheProperties::No)
                .build()
                .await
            else {
                return Ok(false);
            };
            Ok(edit.set_text_contents(&value).await.unwrap_or(false))
        })
        .unwrap_or(Ok(false))
    }

    /// Searches standard XDG application directories for a `.desktop` file matching `app`.
    fn find_desktop_id(app: &str) -> Option<String> {
        let mut dirs = vec![
            PathBuf::from("/usr/share/applications"),
            PathBuf::from("/usr/local/share/applications"),
        ];
        if let Ok(home) = std::env::var("HOME") {
            dirs.push(PathBuf::from(home).join(".local/share/applications"));
        }
        for dir in dirs {
            let Ok(entries) = std::fs::read_dir(&dir) else {
                continue;
            };
            for entry in entries.flatten() {
                let path = entry.path();
                if path.extension().and_then(|e| e.to_str()) != Some("desktop") {
                    continue;
                }
                let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                    continue;
                };
                if match_linux_app_id(app, Some(stem), None, stem, None) {
                    return Some(stem.to_string());
                }
            }
        }
        None
    }

    // -----------------------------------------------------------------------
    // LinuxHands: real X11 + AT-SPI2 implementation of `play::Hands`
    // -----------------------------------------------------------------------

    pub(crate) struct LinuxHands<'a> {
        started: Instant,
        check: &'a dyn Fn() -> Result<(), String>,
        last_tree: Option<LinuxTree>,
        last_pointer: Option<(f64, f64)>,
    }

    impl<'a> LinuxHands<'a> {
        pub(crate) fn new(check: &'a dyn Fn() -> Result<(), String>) -> Result<Self, String> {
            ensure_x11_replay()?;
            require_unlocked_screen()?;
            if !atspi_available() {
                return Err(tr!(
                    "Włącz ułatwienia dostępu (AT-SPI) w ustawieniach systemu, aby Desk mógł odtwarzać powtórki.",
                    "Enable accessibility (AT-SPI) in system settings so Desk can run replays."
                )
                .into());
            }
            if !x11::xtest_available() {
                return Err(tr!(
                    "Serwer X11 nie udostępnia rozszerzenia XTest, więc Desk nie może odtwarzać powtórek.",
                    "The X11 server does not expose the XTest extension, so Desk cannot run replays."
                )
                .into());
            }
            let ptr = x11::cursor_pos().ok().map(|(x, y, _)| (x, y));
            Ok(Self {
                started: Instant::now(),
                check,
                last_tree: None,
                last_pointer: ptr,
            })
        }

        fn verify_pointer_still(&mut self) -> Result<(), String> {
            let Ok((x, y, _)) = x11::cursor_pos() else {
                return Ok(());
            };
            if let Some(prev) = self.last_pointer
                && frame::moved_away(prev, (x, y))
            {
                return Err(tr!(
                    "Mysz się poruszyła, więc powtórka została zatrzymana.",
                    "The mouse moved, so the replay stopped."
                )
                .into());
            }
            self.last_pointer = Some((x, y));
            Ok(())
        }

        fn sync_pointer(&mut self) {
            if let Ok((x, y, _)) = x11::cursor_pos() {
                self.last_pointer = Some((x, y));
            }
        }

        fn matching_node(&self, on: &Looked, i: usize) -> Result<(&LinuxTree, &judge::Thing, (String, String)), String> {
            let tree = self
                .last_tree
                .as_ref()
                .filter(|t| t.app_id == on.app)
                .ok_or_else(|| "Ekran się zmienił. Nic nie wykonano.".to_string())?;
            let expected_key = on.view.things.get(i).map(|t| t.key);
            let actual = tree.view.things.get(i);
            if expected_key.is_none() || actual.map(|t| t.key) != expected_key {
                return Err("Element zmienił się przed wykonaniem kroku.".into());
            }
            let thing = actual.ok_or_else(|| "Brak elementu dostępności.".to_string())?;
            let (_, cur_pid, _) = x11::front_window_raw()
                .map_err(|_| "Zmieniła się aktywna aplikacja. Nic nie wykonano.".to_string())?;
            if cur_pid != tree.pid {
                return Err("Zmieniła się aktywna aplikacja. Nic nie wykonano.".into());
            }
            check_pid_allowed(cur_pid)?;
            if is_forbidden_linux_app(&tree.app_id, &tree.proc_name, &tree.app_name) {
                return Err("Ta aplikacja jest wyłączona ze sterowania.".into());
            }
            let place = tree
                .places
                .get(&thing.key)
                .cloned()
                .ok_or_else(|| "Brak obiektu AT-SPI dla elementu.".to_string())?;
            Ok((tree, thing, place))
        }

        /// Reads the frontmost non-Desk window and controls via AT-SPI2.
        pub(crate) fn look(&mut self) -> Result<Option<Looked>, String> {
            ensure_x11_replay()?;
            require_unlocked_screen()?;
            self.verify_pointer_still()?;
            let Some(tree) = read_front_linux_tree(READ_LIMIT)? else {
                self.last_tree = None;
                return Ok(None);
            };
            let looked = Looked {
                app: tree.app_id.clone(),
                site: tree.site.clone(),
                view: tree.view.clone(),
            };
            self.last_tree = Some(tree);
            Ok(Some(looked))
        }

        /// Focuses an already open X11 window matching `app`. Returns `Ok(true)` if activated.
        pub(crate) fn focus_window(&mut self, app: &str) -> Result<bool, String> {
            ensure_x11_replay()?;
            require_unlocked_screen()?;
            if is_forbidden_linux_app(app, app, app) {
                return Err("Ta aplikacja jest wyłączona ze sterowania.".into());
            }
            let self_pid = std::process::id();
            for w in x11::list_client_windows()? {
                if !w.viewable || w.pid == 0 || w.pid == self_pid {
                    continue;
                }
                let proc_name = process_name(w.pid);
                let wm_pair = w.wm_class.as_ref().map(|(a, b)| (a.as_str(), b.as_str()));
                if !match_linux_app_id(app, w.gtk_app_id.as_deref(), wm_pair, &proc_name, None) {
                    continue;
                }
                if is_forbidden_linux_app(
                    w.gtk_app_id.as_deref().unwrap_or(""),
                    &proc_name,
                    "",
                ) {
                    return Err("Ta aplikacja jest wyłączona ze sterowania.".into());
                }
                check_pid_allowed(w.pid)?;
                x11::activate_window(w.window, w.pid)?;
                return Ok(true);
            }
            Ok(false)
        }

        /// Brings `app` to front if running, otherwise launches it via `gtk-launch` (using `crate::background::command`).
        pub(crate) fn open_app(&mut self, app: &str) -> Result<(), String> {
            ensure_x11_replay()?;
            require_unlocked_screen()?;
            self.verify_pointer_still()?;
            if is_forbidden_linux_app(app, app, app) {
                return Err("Ta aplikacja jest wyłączona ze sterowania.".into());
            }
            if self.focus_window(app)? {
                return Ok(());
            }
            validate_launch_id(app)?;
            let launch_id = find_desktop_id(app).unwrap_or_else(|| app.to_string());
            validate_launch_id(&launch_id)?;
            if is_forbidden_linux_app(&launch_id, &launch_id, &launch_id) {
                return Err("Ta aplikacja jest wyłączona ze sterowania.".into());
            }
            let status = crate::background::command("gtk-launch")
                .arg(&launch_id)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .map_err(|e| format!("Nie udało się uruchomić aplikacji „{app}”: {e}"))?;
            if status.success() {
                Ok(())
            } else {
                Err(format!("Nie udało się otworzyć aplikacji „{app}”."))
            }
        }

        /// Activates a control via AT-SPI2 Action (without taking the pointer) or safe X11 click fallback.
        pub(crate) fn click(&mut self, on: &Looked, i: usize) -> Result<(), String> {
            ensure_x11_replay()?;
            require_unlocked_screen()?;
            self.verify_pointer_still()?;
            let (pid, win_id, rect, is_field, bus, path) = {
                let (tree, thing, (bus, path)) = self.matching_node(on, i)?;
                if thing.secure || is_password_field_name(&thing.names) {
                    return Err(keys::refuse_unless_field(keys::Focus::Secret).unwrap_err());
                }
                (
                    tree.pid,
                    i64::from(tree.x11_window),
                    thing.rect,
                    judge::is_field(thing),
                    bus,
                    path,
                )
            };
            let center = (
                (rect.x + rect.w / 2.0).round(),
                (rect.y + rect.h / 2.0).round(),
            );
            if is_field {
                if grab_atspi_focus(&bus, &path) {
                    return Ok(());
                }
                let (rpid, rwin, _) = x11::receiver_at(center)?;
                if rpid as u32 != pid || rwin != win_id {
                    return Err("Nad tym polem leży inne okno. Nic nie kliknięto.".into());
                }
                x11::click(Some(center.0), Some(center.1), Button::Left, false, Some(win_id), self.check)?;
                self.sync_pointer();
                return Ok(());
            }
            let b = bus.clone();
            let p = path.clone();
            if within(PRESS_LIMIT, async move { atspi_invoke_at(&b, &p).await }).unwrap_or(Ok(false))? {
                return Ok(());
            }
            let (rpid, rwin, _) = x11::receiver_at(center)?;
            if rpid as u32 != pid || rwin != win_id {
                return Err("Nad tym elementem leży inne okno. Nic nie kliknięto.".into());
            }
            x11::click(Some(center.0), Some(center.1), Button::Left, false, Some(win_id), self.check)?;
            self.sync_pointer();
            Ok(())
        }

        /// Writes `text` into a non-password field via AT-SPI2 `EditableText` or focused X11 typing.
        pub(crate) fn type_text(&mut self, on: &Looked, i: usize, text: &str) -> Result<(), String> {
            ensure_x11_replay()?;
            require_unlocked_screen()?;
            self.verify_pointer_still()?;
            let (pid, win_id, rect, bus, path, had_text) = {
                let (tree, thing, (bus, path)) = self.matching_node(on, i)?;
                if !judge::is_field(thing) || thing.secure || is_password_field_name(&thing.names) {
                    return Err(keys::refuse_unless_field(keys::Focus::Secret).unwrap_err());
                }
                let had_text = !matches!(thing.value, Value::Field { len: 0, .. });
                (tree.pid, i64::from(tree.x11_window), thing.rect, bus, path, had_text)
            };
            // Focus the field first.
            if !grab_atspi_focus(&bus, &path) {
                let center = (
                    (rect.x + rect.w / 2.0).round(),
                    (rect.y + rect.h / 2.0).round(),
                );
                let (rpid, rwin, _) = x11::receiver_at(center)?;
                if rpid as u32 != pid || rwin != win_id {
                    return Err("Nad tym polem leży inne okno. Nic nie wpisano.".into());
                }
                x11::click(Some(center.0), Some(center.1), Button::Left, false, Some(win_id), self.check)?;
                self.sync_pointer();
            } else {
                std::thread::sleep(Duration::from_millis(50));
            }
            (self.check)()?;
            // Prefer AT-SPI EditableText (enforces password refusal inside `set_atspi_text`).
            if set_atspi_text(&bus, &path, text)? {
                return Ok(());
            }
            // Fallback: verify live AT-SPI focus is a non-password field before XTest typing.
            keys::refuse_unless_field(linux::focus(Some(pid), &mut None))?;
            if had_text {
                x11::press_key("ctrl+a", self.check)?;
                std::thread::sleep(Duration::from_millis(25));
                if text.is_empty() {
                    x11::press_key("backspace", self.check)?;
                    return Ok(());
                }
            }
            if !text.is_empty() {
                x11::type_text(text, self.check)?;
            }
            Ok(())
        }

        /// Presses a key combination on X11 after checking app and lock guards.
        pub(crate) fn press_key(&mut self, combo: &str) -> Result<(), String> {
            ensure_x11_replay()?;
            require_unlocked_screen()?;
            self.verify_pointer_still()?;
            let Some(_front) = front_app_info() else {
                return Err("Brak dozwolonej aktywnej aplikacji.".into());
            };
            x11::press_key(combo, self.check)
        }
    }

    impl Hands for LinuxHands<'_> {
        fn now(&self) -> Duration {
            self.started.elapsed()
        }

        fn wait(&mut self, time: Duration) {
            std::thread::sleep(time);
        }

        fn read(&mut self) -> Result<Option<Looked>, String> {
            self.look()
        }

        fn open(&mut self, app: &str) -> Result<(), String> {
            self.open_app(app)
        }

        fn press(&mut self, on: &Looked, i: usize) -> Result<(), String> {
            self.click(on, i)
        }

        fn holds(&mut self, on: &Looked, i: usize, text: &str) -> bool {
            let Ok((tree, thing, _)) = self.matching_node(on, i) else {
                return false;
            };
            if thing.secure || is_password_field_name(&thing.names) {
                return false;
            }
            tree.texts.get(&thing.key).is_some_and(|val| val == text)
        }

        fn write(&mut self, on: &Looked, i: usize, text: &str) -> Result<(), String> {
            self.type_text(on, i, text)
        }

        fn keys(&mut self, combo: &str) -> Result<(), String> {
            self.press_key(combo)
        }

        fn key_risk(&mut self, combo: &str) -> Result<Option<(Kind, String)>, String> {
            ensure_x11_replay()?;
            let (_, mods) = keys::parse_combo(combo)?;
            let name = keys::key_name(combo);
            let tree = match self.last_tree.as_ref() {
                Some(t) => t,
                None => {
                    let _ = self.look()?;
                    self.last_tree
                        .as_ref()
                        .ok_or("Brak aktywnej aplikacji.")?
                }
            };
            let view = &tree.view;
            let win_idx = judge::front_window(view);
            let around = if view.complete {
                let mut texts = view
                    .windows
                    .get(win_idx)
                    .map(|w| vec![w.title.clone()])
                    .unwrap_or_default();
                for t in view.things.iter().filter(|t| t.window == win_idx) {
                    if matches!(t.role.as_str(), "AXStaticText" | "AXHeading" | "AXImage") {
                        texts.extend(t.names.iter().cloned());
                    }
                }
                Some(texts)
            } else {
                None
            };
            let at = view.focused.filter(|&i| view.things[i].window == win_idx);
            let focused = at.map(|i| {
                let t = &view.things[i];
                Focused {
                    field: judge::is_field(t),
                    press: !judge::is_field(t),
                    names: t.names.clone(),
                    default_button: None,
                    around,
                    plain_return: false,
                    web: t.web,
                }
            });
            let kind = judge::risk_key(&name, keys::for_pc(mods).ctrl, mods.shift, focused.as_ref());
            let label = focused
                .and_then(|f| {
                    f.names
                        .iter()
                        .find(|n| judge::words_risk(n).is_some())
                        .or_else(|| f.names.first())
                        .cloned()
                })
                .unwrap_or_default();
            Ok(kind.map(|k| (k, label)))
        }
    }

    // -----------------------------------------------------------------------
    // Linux X11 live recording (XInput2 raw events -> AT-SPI2 worker)
    // -----------------------------------------------------------------------

    enum ControlMsg {
        Event(RawEvent),
        Finish {
            cancel: bool,
            reply: mpsc::Sender<RecordDraft>,
        },
        StopReason(StopReason),
    }

    struct ActiveSession {
        tx: SyncSender<ControlMsg>,
        stopping: Arc<AtomicBool>,
    }

    static SESSION: Mutex<Option<ActiveSession>> = Mutex::new(None);
    static LAST_STATUS: Mutex<Option<RecordStatus>> = Mutex::new(None);
    static PENDING_IMAGES: std::sync::LazyLock<Mutex<HashMap<usize, Vec<u8>>>> =
        std::sync::LazyLock::new(|| Mutex::new(HashMap::new()));

    pub(crate) fn current_status() -> RecordStatus {
        LAST_STATUS
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
            .unwrap_or(RecordStatus {
                active: false,
                step_count: 0,
                steps: Vec::new(),
                last_notice: None,
                stopped_reason: None,
            })
    }

    pub(crate) fn take_pending_images() -> HashMap<usize, Vec<u8>> {
        std::mem::take(&mut *PENDING_IMAGES.lock().unwrap_or_else(|e| e.into_inner()))
    }

    pub(crate) fn clear_pending_images() {
        let mut map = PENDING_IMAGES.lock().unwrap_or_else(|e| e.into_inner());
        for (_, mut png) in map.drain() {
            wipe_bytes(&mut png);
        }
    }

    fn emit_status(app: &AppHandle, status: &RecordStatus) {
        *LAST_STATUS.lock().unwrap_or_else(|e| e.into_inner()) = Some(status.clone());
        crate::freefall::emit_ui(app, "replay://state", status.clone());
    }

    /// Loads `keycode -> primary keysym` mapping from the X11 server.
    fn load_keycode_map(conn: &RustConnection) -> HashMap<u8, u32> {
        let min_kc = conn.setup().min_keycode;
        let max_kc = conn.setup().max_keycode;
        let count = max_kc.saturating_sub(min_kc).saturating_add(1);
        let Ok(cookie) = conn.get_keyboard_mapping(min_kc, count) else {
            return HashMap::new();
        };
        let Ok(map) = cookie.reply() else {
            return HashMap::new();
        };
        let per = map.keysyms_per_keycode as usize;
        if per == 0 {
            return HashMap::new();
        }
        let mut out = HashMap::with_capacity(usize::from(count));
        for (i, chunk) in map.keysyms.chunks(per).enumerate() {
            if let Some(&sym) = chunk.first()
                && sym != 0
            {
                out.insert(min_kc.saturating_add(i as u8), sym);
            }
        }
        out
    }

    fn modifiers_from_mask(mask: KeyButMask) -> LinuxModifiers {
        LinuxModifiers {
            ctrl: mask.contains(KeyButMask::CONTROL),
            alt: mask.contains(KeyButMask::MOD1),
            shift: mask.contains(KeyButMask::SHIFT),
            super_key: mask.contains(KeyButMask::MOD4),
            altgr: mask.contains(KeyButMask::MOD5),
        }
    }

    /// Queries X11 for XInput2 availability and opens a dedicated XInput2 raw event connection.
    fn setup_xinput2() -> Result<(RustConnection, xproto::Window, HashSet<u16>), String> {
        let (conn, _, root, _) = x11::connect()?;
        let ver = xinput::xi_query_version(&conn, 2, 0)
            .map_err(|e| format!("Rozszerzenie XInput2 jest niedostępne na serwerze X11: {e}"))?
            .reply()
            .map_err(|e| format!("Rozszerzenie XInput2 nie odpowiada: {e}"))?;
        if ver.major_version < 2 {
            return Err(tr!(
                "Serwer X11 nie obsługuje XInput2, więc Desk nie może nagrywać kroków.",
                "The X11 server does not support XInput2, so Desk cannot record steps."
            )
            .into());
        }
        let mut xtest_ids = HashSet::new();
        if let Ok(cookie) = xinput::xi_query_device(&conn, XiDevice::ALL)
            && let Ok(reply) = cookie.reply()
        {
            for info in reply.infos {
                let name = String::from_utf8_lossy(&info.name);
                if is_xtest_device_name(&name) {
                    xtest_ids.insert(info.deviceid);
                }
            }
        }
        let mask = XIEventMask::RAW_KEY_PRESS
            | XIEventMask::RAW_KEY_RELEASE
            | XIEventMask::RAW_BUTTON_PRESS
            | XIEventMask::RAW_BUTTON_RELEASE
            | XIEventMask::RAW_MOTION;
        xinput::xi_select_events(
            &conn,
            root,
            &[XiEventMask {
                deviceid: u16::from(XiDevice::ALL_MASTER),
                mask: vec![mask],
            }],
        )
        .map_err(|e| format!("Nie udało się zasubskrybować zdarzeń XInput2: {e}"))?;
        conn.flush().map_err(|e| e.to_string())?;
        Ok((conn, root, xtest_ids))
    }

    /// Dedicated XInput2 raw event listener thread.
    /// Rule 1: printable characters are dropped right here and NEVER leave this function.
    fn run_xinput2_listener(
        conn: RustConnection,
        root: xproto::Window,
        xtest_ids: HashSet<u16>,
        tx: SyncSender<ControlMsg>,
        stopping: Arc<AtomicBool>,
    ) {
        let mut keymap = load_keycode_map(&conn);
        let mut left_down = conn
            .query_pointer(root)
            .ok()
            .and_then(|c| c.reply().ok())
            .is_some_and(|r| r.mask.contains(KeyButMask::BUTTON1));
        let mut last_motion = Instant::now() - MOTION_THROTTLE;

        while !stopping.load(Ordering::Relaxed) {
            let mut got_any = false;
            loop {
                match conn.poll_for_event() {
                    Ok(Some(event)) => {
                        got_any = true;
                        match event {
                            X11Event::MappingNotify(_) | X11Event::XinputDeviceMappingNotify(_) => {
                                keymap = load_keycode_map(&conn);
                            }
                            X11Event::XinputRawButtonPress(ev) => {
                                // Only left mouse button (detail 1); wheel buttons 4..7 are ignored.
                                if ev.detail != 1
                                    || should_ignore_xinput_event(
                                        ev.sourceid,
                                        &xtest_ids,
                                        linux::may_be_desk(),
                                        false,
                                    )
                                {
                                    continue;
                                }
                                left_down = true;
                                if let Ok(c) = conn.query_pointer(root)
                                    && let Ok(ptr) = c.reply()
                                {
                                    let _ = tx.try_send(ControlMsg::Event(RawEvent::MouseDown {
                                        x: f64::from(ptr.root_x),
                                        y: f64::from(ptr.root_y),
                                    }));
                                }
                            }
                            X11Event::XinputRawButtonRelease(ev) => {
                                if ev.detail != 1
                                    || should_ignore_xinput_event(
                                        ev.sourceid,
                                        &xtest_ids,
                                        linux::may_be_desk(),
                                        false,
                                    )
                                {
                                    continue;
                                }
                                left_down = false;
                                if let Ok(c) = conn.query_pointer(root)
                                    && let Ok(ptr) = c.reply()
                                {
                                    let _ = tx.try_send(ControlMsg::Event(RawEvent::MouseUp {
                                        x: f64::from(ptr.root_x),
                                        y: f64::from(ptr.root_y),
                                    }));
                                }
                            }
                            X11Event::XinputRawMotion(ev) => {
                                if should_ignore_xinput_event(
                                    ev.sourceid,
                                    &xtest_ids,
                                    linux::may_be_desk(),
                                    false,
                                ) {
                                    continue;
                                }
                                if last_motion.elapsed() < MOTION_THROTTLE {
                                    continue;
                                }
                                last_motion = Instant::now();
                                if let Ok(c) = conn.query_pointer(root)
                                    && let Ok(ptr) = c.reply()
                                {
                                    let x = f64::from(ptr.root_x);
                                    let y = f64::from(ptr.root_y);
                                    let raw = if left_down || ptr.mask.contains(KeyButMask::BUTTON1) {
                                        RawEvent::MouseDragged { x, y }
                                    } else {
                                        RawEvent::PointerMoved { x, y }
                                    };
                                    let _ = tx.try_send(ControlMsg::Event(raw));
                                }
                            }
                            X11Event::XinputRawKeyPress(ev) => {
                                let is_repeat = (u32::from(ev.flags)
                                    & u32::from(KeyEventFlags::KEY_REPEAT))
                                    != 0;
                                if should_ignore_xinput_event(
                                    ev.sourceid,
                                    &xtest_ids,
                                    linux::may_be_desk(),
                                    is_repeat,
                                ) {
                                    continue;
                                }
                                let keysym = u8::try_from(ev.detail)
                                    .ok()
                                    .and_then(|kc| keymap.get(&kc).copied())
                                    .unwrap_or(0);
                                let mods = conn
                                    .query_pointer(root)
                                    .ok()
                                    .and_then(|c| c.reply().ok())
                                    .map(|r| modifiers_from_mask(r.mask))
                                    .unwrap_or_default();
                                match classify_x11_keysym(keysym, mods) {
                                    LinuxKeyClassification::Escape => {
                                        stopping.store(true, Ordering::SeqCst);
                                        let _ = tx.try_send(ControlMsg::StopReason(StopReason::Escape));
                                        return;
                                    }
                                    LinuxKeyClassification::ModifierOnly => {}
                                    LinuxKeyClassification::Action(KeyAction::Combo(combo)) => {
                                        let _ = tx.try_send(ControlMsg::Event(RawEvent::KeyCombo(combo)));
                                    }
                                    LinuxKeyClassification::Action(KeyAction::TypingActivity) => {
                                        let _ = tx.try_send(ControlMsg::Event(RawEvent::TypingActivity));
                                    }
                                    LinuxKeyClassification::Action(KeyAction::Ignored) => {}
                                }
                            }
                            X11Event::XinputRawKeyRelease(_) => {}
                            _ => {}
                        }
                    }
                    Ok(None) => break,
                    Err(_) => return,
                }
                if stopping.load(Ordering::Relaxed) {
                    return;
                }
            }
            if !got_any {
                std::thread::sleep(Duration::from_millis(8));
            }
        }
    }

    pub(crate) fn start_linux_recording(app: &AppHandle) -> Result<RecordStatus, String> {
        ensure_x11_replay()?;
        let epoch = app.state::<crate::lock::Lock>().begin_unlocked()?;
        require_unlocked_screen()?;
        if !atspi_available() {
            return Err(tr!(
                "Włącz ułatwienia dostępu (AT-SPI) w ustawieniach systemu, aby Desk mógł nagrywać kroki.",
                "Enable accessibility (AT-SPI) in system settings so Desk can record steps."
            )
            .into());
        }
        {
            let slot = SESSION.lock().unwrap_or_else(|e| e.into_inner());
            if slot.is_some() {
                return Err(tr!("Nagrywanie już trwa.", "Recording is already running.").into());
            }
        }
        let (xi_conn, xi_root, xtest_ids) = setup_xinput2()?;
        clear_pending_images();
        guard::set_recording(app, true)?;

        let (tx, rx) = mpsc::sync_channel::<ControlMsg>(128);
        let stopping = Arc::new(AtomicBool::new(false));
        {
            let mut slot = SESSION.lock().unwrap_or_else(|e| e.into_inner());
            *slot = Some(ActiveSession {
                tx: tx.clone(),
                stopping: stopping.clone(),
            });
        }
        let initial = RecordStatus {
            active: true,
            step_count: 0,
            steps: Vec::new(),
            last_notice: None,
            stopped_reason: None,
        };
        *LAST_STATUS.lock().unwrap_or_else(|e| e.into_inner()) = Some(initial.clone());
        emit_status(app, &initial);

        let handle = app.clone();
        let worker_stopping = stopping.clone();
        if let Err(e) = std::thread::Builder::new()
            .name("desk-replay-rec".into())
            .spawn(move || run_worker(handle, epoch, rx, worker_stopping))
        {
            stopping.store(true, Ordering::SeqCst);
            let _ = guard::set_recording(app, false);
            *SESSION.lock().unwrap_or_else(|e| e.into_inner()) = None;
            return Err(e.to_string());
        }

        let xi_stopping = stopping.clone();
        if let Err(e) = std::thread::Builder::new()
            .name("desk-x11-xi2".into())
            .spawn(move || run_xinput2_listener(xi_conn, xi_root, xtest_ids, tx, xi_stopping))
        {
            stopping.store(true, Ordering::SeqCst);
            stop_recording_with_reason(app, StopReason::Cancelled);
            return Err(e.to_string());
        }

        Ok(initial)
    }

    pub(crate) fn stop_linux_recording(app: &AppHandle, cancel: bool) -> Result<RecordDraft, String> {
        let session = SESSION.lock().unwrap_or_else(|e| e.into_inner()).take();
        let _ = guard::set_recording(app, false);
        let Some(session) = session else {
            if cancel {
                clear_pending_images();
            }
            return Ok(RecordDraft {
                steps: Vec::new(),
                stopped_reason: Some(if cancel {
                    StopReason::Cancelled
                } else {
                    StopReason::Finished
                }),
                last_notice: None,
            });
        };
        session.stopping.store(true, Ordering::SeqCst);
        let (reply_tx, reply_rx) = mpsc::channel();
        let _ = session.tx.send(ControlMsg::Finish {
            cancel,
            reply: reply_tx,
        });
        let draft = reply_rx
            .recv_timeout(Duration::from_secs(3))
            .unwrap_or_else(|_| RecordDraft {
                steps: Vec::new(),
                stopped_reason: Some(if cancel {
                    StopReason::Cancelled
                } else {
                    StopReason::Finished
                }),
                last_notice: None,
            });
        Ok(draft)
    }

    pub(crate) fn stop_recording_with_reason(app: &AppHandle, reason: StopReason) {
        let session = SESSION.lock().unwrap_or_else(|e| e.into_inner()).take();
        let _ = guard::set_recording(app, false);
        if matches!(
            reason,
            StopReason::Cancelled | StopReason::DeskLocked | StopReason::ScreenLocked
        ) {
            clear_pending_images();
        }
        if let Some(session) = session {
            session.stopping.store(true, Ordering::SeqCst);
            let _ = session.tx.try_send(ControlMsg::StopReason(reason));
        }
    }

    // -----------------------------------------------------------------------
    // AT-SPI2 worker handling hover pre-read, clicks, typing, shortcuts, crops
    // -----------------------------------------------------------------------

    struct ActiveFieldHandle {
        pid: u32,
        app_id: String,
        proc_name: String,
        bus: String,
        path: String,
    }

    struct ResolvedPoint {
        target: Option<Target>,
        is_field: bool,
        secret: bool,
        had_text: bool,
        initial_field: Option<(u64, usize)>,
        rect: Rect,
        place: Option<(String, String)>,
        reason: Option<String>,
    }

    struct PendingClick {
        at: (f64, f64),
        app_id: String,
        app_name: String,
        proc_name: String,
        pid: u32,
        pre: Option<ResolvedPoint>,
        before_view: Option<judge::View>,
        before_index: Option<usize>,
        rect: Option<Rect>,
    }

    fn inspect_point(
        target_app: &FrontApp,
        (x, y): (f64, f64),
        limit: Duration,
    ) -> Option<(LinuxTree, Option<usize>, ResolvedPoint)> {
        let tree = read_linux_tree_for(target_app, limit, false).ok()??;
        let idx = pick_thing_at_point(&tree.view, x, y);
        let Some(idx) = idx else {
            return Some((
                tree,
                None,
                ResolvedPoint {
                    target: None,
                    is_field: false,
                    secret: false,
                    had_text: false,
                    initial_field: None,
                    rect: Rect { x, y, w: 0.0, h: 0.0 },
                    place: None,
                    reason: Some(tr!("Pokaż cel jeszcze raz.", "Show the target again.").into()),
                },
            ));
        };
        let thing = &tree.view.things[idx];
        let is_field = judge::is_field(thing);
        let is_secret = thing.secure || (is_field && is_password_field_name(&thing.names));
        let looked = Looked {
            app: tree.app_id.clone(),
            site: tree.site.clone(),
            view: tree.view.clone(),
        };
        let target = if is_secret {
            Target::of_secret(&looked, idx)
        } else {
            Target::of(&looked, idx)
        };
        let reason = if target.is_none() {
            Some(
                if (thing.web || tree.view.windows[thing.window].modal) && !tree.site.known() {
                    tr!(
                        "Nie wiadomo, jaka to strona — pokaż cel jeszcze raz.",
                        "Unknown page — show target again."
                    )
                    .into()
                } else if thing.names.is_empty() {
                    tr!(
                        "Ten przycisk nie ma nazwy — nie powtórzę go bez wskazania.",
                        "This button has no name — cannot repeat without a target."
                    )
                    .into()
                } else {
                    tr!("Pokaż cel jeszcze raz.", "Show the target again.").into()
                },
            )
        } else {
            None
        };
        let (had_text, initial_field) = if is_field && !is_secret {
            match thing.value {
                Value::Field { hash, len } => (len > 0, Some((hash, len))),
                _ => (false, None),
            }
        } else {
            (false, None)
        };
        let rect = thing.rect;
        let place = (is_field && !is_secret)
            .then(|| tree.places.get(&thing.key).cloned())
            .flatten();
        Some((
            tree,
            Some(idx),
            ResolvedPoint {
                target,
                is_field,
                secret: is_secret,
                had_text,
                initial_field,
                rect,
                place,
                reason,
            },
        ))
    }

    fn inspect_focused_field() -> Option<(FocusInfo, Option<ActiveFieldHandle>)> {
        let tree = read_front_linux_tree(HOVER_READ_LIMIT).ok()??;
        let idx = tree.view.focused?;
        let thing = tree.view.things.get(idx)?;
        let is_field = judge::is_field(thing) || thing.secure;
        let is_secret = thing.secure || is_password_field_name(&thing.names);
        let looked = Looked {
            app: tree.app_id.clone(),
            site: tree.site.clone(),
            view: tree.view.clone(),
        };
        let target = if is_secret {
            Target::of_secret(&looked, idx)
        } else {
            Target::of(&looked, idx)
        };
        let (had_text, initial_field) = if is_field && !is_secret {
            match thing.value {
                Value::Field { hash, len } => (len > 0, Some((hash, len))),
                _ => (false, None),
            }
        } else {
            (false, None)
        };
        let handle = if is_field && !is_secret {
            tree.places.get(&thing.key).map(|(bus, path)| ActiveFieldHandle {
                pid: tree.pid,
                app_id: tree.app_id.clone(),
                proc_name: tree.proc_name.clone(),
                bus: bus.clone(),
                path: path.clone(),
            })
        } else {
            None
        };
        Some((
            FocusInfo {
                app: tree.app_id.clone(),
                app_name: tree.app_name.clone(),
                target,
                is_field,
                secret: is_secret,
                had_text,
                initial_field,
            },
            handle,
        ))
    }

    /// Checks whether a live AT-SPI field handle became a password field without reading its value.
    fn handle_is_password(handle: &ActiveFieldHandle) -> bool {
        if check_pid_privilege(handle.pid).is_err()
            || is_forbidden_linux_app(&handle.app_id, &handle.proc_name, "")
        {
            return true;
        }
        let bus = handle.bus.clone();
        let path = handle.path.clone();
        within(FIELD_READ_LIMIT, async move {
            let Ok(a11y) = AccessibilityConnection::new().await else {
                return true;
            };
            let Ok(proxy) = accessible(a11y.connection(), &bus, &path).await else {
                return true;
            };
            let (role, role_name, name) = tokio::join!(
                proxy.get_role(),
                proxy.get_role_name(),
                proxy.name(),
            );
            let Ok(role) = role else {
                return true;
            };
            let names = name.map(|n| vec![n]).unwrap_or_default();
            is_password_control(map_role(role), role_name.ok().as_deref(), &names)
        })
        .unwrap_or(true)
    }

    /// Reads field text ONLY when leaving a non-secret field; Rules 2-4 fail closed to `FieldRead::Secret`.
    fn read_leaving_field(
        handle: Option<ActiveFieldHandle>,
        already_secret: bool,
    ) -> Option<FieldRead> {
        if already_secret {
            return Some(FieldRead::Secret);
        }
        let handle = handle?;
        if check_pid_privilege(handle.pid).is_err()
            || is_forbidden_linux_app(&handle.app_id, &handle.proc_name, "")
        {
            return Some(FieldRead::Secret);
        }
        let bus = handle.bus;
        let path = handle.path;
        let read = within(FIELD_READ_LIMIT, async move {
            let Ok(a11y) = AccessibilityConnection::new().await else {
                return FieldRead::Secret;
            };
            let conn = a11y.connection();
            let Ok(proxy) = accessible(conn, &bus, &path).await else {
                return FieldRead::Secret;
            };
            let (role, role_name, ifaces, name, desc) = tokio::join!(
                proxy.get_role(),
                proxy.get_role_name(),
                proxy.get_interfaces(),
                proxy.name(),
                proxy.description(),
            );
            let Ok(role) = role else {
                return FieldRead::Secret;
            };
            let names = [name.unwrap_or_default(), desc.unwrap_or_default()];
            if is_password_control(map_role(role), role_name.ok().as_deref(), &names) {
                return FieldRead::Secret;
            }
            let Ok(ifaces) = ifaces else {
                return FieldRead::Secret;
            };
            if !ifaces.contains(Interface::Text) {
                return FieldRead::Secret;
            }
            // Rule 3: unreadable / error -> FieldRead::Secret (never empty!).
            match read_text_proxy(conn, &bus, &path).await {
                Ok(text) => FieldRead::Text(text),
                Err(_) => FieldRead::Secret,
            }
        });
        Some(read.unwrap_or(FieldRead::Secret))
    }

    /// Rule 7: optional cropped PNG ONLY for a non-field, non-secret button on X11 when no secret window is visible.
    fn capture_button_crop(rect: Rect) -> Option<Vec<u8>> {
        if rect.w < 4.0 || rect.h < 4.0 {
            return None;
        }
        if x11::has_visible_secret_window().unwrap_or(true) {
            return None;
        }
        let pad = 12.0;
        let x = (rect.x - pad).round() as i32;
        let y = (rect.y - pad).round() as i32;
        let w = (rect.w + pad * 2.0).round().max(4.0) as u32;
        let h = (rect.h + pad * 2.0).round().max(4.0) as u32;
        let (img, _) = x11::capture_region_rgba(x, y, w, h).ok()?;
        // Verify no password manager appeared during capture.
        if x11::has_visible_secret_window().unwrap_or(true) {
            return None;
        }
        let dyn_img = image::DynamicImage::ImageRgba8(img).thumbnail(320, 320);
        let mut buf = std::io::Cursor::new(Vec::new());
        dyn_img.write_to(&mut buf, image::ImageFormat::Png).ok()?;
        Some(buf.into_inner())
    }

    fn flush_active_field(
        rec: &mut Recorder,
        active_node: &mut Option<ActiveFieldHandle>,
        now: Duration,
    ) {
        if !rec.has_active_field() {
            *active_node = None;
            return;
        }
        let read = read_leaving_field(active_node.take(), rec.active_field_is_secret());
        rec.flush_field(read, now);
    }

    fn run_worker(
        app: AppHandle,
        epoch: u64,
        rx: mpsc::Receiver<ControlMsg>,
        stopping: Arc<AtomicBool>,
    ) {
        let started = Instant::now();
        let mut rec = Recorder::new();
        rec.start(Duration::ZERO);
        let mut active_node: Option<ActiveFieldHandle> = None;
        let mut pending_click: Option<PendingClick> = None;
        let mut last_pointer: Option<(f64, f64, Instant, bool)> = None;

        let finish_with = |rec: &mut Recorder,
                           active_node: &mut Option<ActiveFieldHandle>,
                           reason: StopReason,
                           started: Instant|
         -> RecordDraft {
            let now = started.elapsed();
            if matches!(
                reason,
                StopReason::Finished | StopReason::Escape | StopReason::IdleTimeout
            ) {
                flush_active_field(rec, active_node, now);
            } else {
                *active_node = None;
            }
            let draft = rec.stop(reason);
            if matches!(
                reason,
                StopReason::Finished | StopReason::Escape | StopReason::IdleTimeout
            ) {
                *PENDING_IMAGES.lock().unwrap_or_else(|e| e.into_inner()) = rec.take_images();
            } else {
                clear_pending_images();
            }
            let status = rec.status();
            rec.clear_and_wipe();
            emit_status(&app, &status);
            let _ = guard::set_recording(&app, false);
            *SESSION.lock().unwrap_or_else(|e| e.into_inner()) = None;
            stopping.store(true, Ordering::SeqCst);
            draft
        };

        loop {
            match rx.recv_timeout(WORKER_TICK) {
                Ok(ControlMsg::Finish { cancel, reply }) => {
                    let reason = if cancel {
                        StopReason::Cancelled
                    } else {
                        StopReason::Finished
                    };
                    let draft = finish_with(&mut rec, &mut active_node, reason, started);
                    let _ = reply.send(draft);
                    return;
                }
                Ok(ControlMsg::StopReason(reason)) => {
                    let _ = finish_with(&mut rec, &mut active_node, reason, started);
                    return;
                }
                Ok(ControlMsg::Event(event)) => {
                    if app.state::<crate::lock::Lock>().still_unlocked(epoch).is_err() {
                        let _ = finish_with(
                            &mut rec,
                            &mut active_node,
                            StopReason::DeskLocked,
                            started,
                        );
                        return;
                    }
                    if crate::screen::computer_locked() {
                        let _ = finish_with(
                            &mut rec,
                            &mut active_node,
                            StopReason::ScreenLocked,
                            started,
                        );
                        return;
                    }
                    let now = started.elapsed();
                    match event {
                        RawEvent::PointerMoved { x, y } => {
                            last_pointer = Some((x, y, Instant::now(), false));
                        }
                        RawEvent::MouseDown { x, y } => {
                            if point_in_desk_window((x, y)) {
                                pending_click = None;
                                continue;
                            }
                            let Some(front) = app_info_at((x, y)).or_else(front_app_info) else {
                                // Leaving an allowed app for Desk/forbidden app: flush active field safely.
                                flush_active_field(&mut rec, &mut active_node, now);
                                pending_click = None;
                                continue;
                            };
                            flush_active_field(&mut rec, &mut active_node, now);
                            rec.on_mouse_down(x, y);

                            let (pre, before_view, before_index, rect, app_id, app_name) =
                                if let Some(h) = rec.match_hover(&front.app_id, x, y, now) {
                                    let before = read_linux_tree_for(&front, HOVER_READ_LIMIT, false)
                                        .ok()
                                        .flatten()
                                        .map(|t| t.view.clone());
                                    let r = h.rect;
                                    let app_id = h.app.clone();
                                    let app_name = h.app_name.clone();
                                    (
                                        Some(ResolvedPoint {
                                            target: h.target,
                                            is_field: h.is_field,
                                            secret: h.secret,
                                            had_text: h.had_text,
                                            initial_field: h.initial_field,
                                            rect: r,
                                            place: None,
                                            reason: None,
                                        }),
                                        before,
                                        None,
                                        Some(r),
                                        app_id,
                                        app_name,
                                    )
                                } else if let Some((tree, idx, rp)) =
                                    inspect_point(&front, (x, y), HOVER_READ_LIMIT)
                                {
                                    let r = rp.rect;
                                    let app_id = tree.app_id.clone();
                                    let app_name = tree.app_name.clone();
                                    let view = tree.view.clone();
                                    (Some(rp), Some(view), idx, Some(r), app_id, app_name)
                                } else {
                                    (
                                        None,
                                        None,
                                        None,
                                        None,
                                        front.app_id.clone(),
                                        front.proc_name.clone(),
                                    )
                                };
                            pending_click = Some(PendingClick {
                                at: (x, y),
                                app_id,
                                app_name,
                                proc_name: front.proc_name,
                                pid: front.pid,
                                pre,
                                before_view,
                                before_index,
                                rect,
                            });
                        }
                        RawEvent::MouseDragged { x, y } => {
                            rec.on_mouse_dragged(x, y);
                        }
                        RawEvent::MouseUp { x, y } => {
                            let dragged = rec.finish_drag_check(x, y);
                            let Some(click) = pending_click.take() else {
                                if dragged {
                                    emit_status(&app, &rec.status());
                                }
                                continue;
                            };
                            if dragged {
                                emit_status(&app, &rec.status());
                                continue;
                            }
                            let mut pre = click.pre.unwrap_or(ResolvedPoint {
                                target: None,
                                is_field: false,
                                secret: false,
                                had_text: false,
                                initial_field: None,
                                rect: Rect {
                                    x: click.at.0,
                                    y: click.at.1,
                                    w: 0.0,
                                    h: 0.0,
                                },
                                place: None,
                                reason: Some(
                                    tr!("Pokaż cel jeszcze raz.", "Show the target again.").into(),
                                ),
                            });
                            // If a field was clicked via hover cache, capture its live AT-SPI handle after focus settles.
                            if pre.is_field && !pre.secret && pre.place.is_none() {
                                std::thread::sleep(Duration::from_millis(50));
                                if let Some((focus, handle)) = inspect_focused_field() {
                                    if focus.secret {
                                        pre.secret = true;
                                    } else if let Some(h) = handle {
                                        pre.place = Some((h.bus, h.path));
                                    }
                                }
                            }
                            let mut to = None;
                            let mut quiet = false;
                            if !pre.is_field && !pre.secret && pre.target.is_some() {
                                std::thread::sleep(CLICK_SETTLE);
                                if let Some(before) = click.before_view.as_ref()
                                    && let Ok(Some(after_tree)) =
                                        read_front_linux_tree(HOVER_READ_LIMIT)
                                {
                                    let after = &after_tree.view;
                                    let seen = judge::seen(
                                        before,
                                        after,
                                        click.before_index,
                                        &HashSet::new(),
                                    );
                                    quiet = !seen.effect
                                        && seen.dialog.is_none()
                                        && seen.problem.is_none();
                                    if let Some(t) = pre.target.as_ref()
                                        && matches!(
                                            t.role.as_str(),
                                            "AXCheckBox" | "AXSwitch" | "AXRadioButton" | "AXTab"
                                        )
                                        && let Some(now_thing) = after.things.iter().find(|x| {
                                            x.role == t.role && x.names.first() == t.names.first()
                                        })
                                        && let Value::State(state) = now_thing.value
                                    {
                                        to = Some(state);
                                    }
                                }
                            }
                            // Rule 7: button crop ONLY for non-field, non-secret buttons.
                            let button_png = if !pre.is_field && !pre.secret && pre.target.is_some()
                            {
                                click.rect.and_then(capture_button_crop)
                            } else {
                                None
                            };
                            if pre.is_field && !pre.secret {
                                active_node = pre.place.take().map(|(bus, path)| ActiveFieldHandle {
                                    pid: click.pid,
                                    app_id: click.app_id.clone(),
                                    proc_name: click.proc_name.clone(),
                                    bus,
                                    path,
                                });
                            }
                            rec.on_click_resolved(
                                ClickOutcome {
                                    app: click.app_id,
                                    app_name: click.app_name,
                                    target: pre.target,
                                    is_field: pre.is_field,
                                    secret: pre.secret,
                                    had_text: pre.had_text,
                                    initial_field: pre.initial_field,
                                    to,
                                    quiet,
                                    button_png,
                                    reason: pre.reason,
                                },
                                now,
                            );
                            emit_status(&app, &rec.status());
                        }
                        RawEvent::TypingActivity => {
                            let Some(front) = front_app_info() else {
                                continue;
                            };
                            if rec.has_active_field() {
                                if let Some(ref handle) = active_node
                                    && handle_is_password(handle)
                                {
                                    active_node = None;
                                    rec.on_typing(
                                        Some(FocusInfo {
                                            app: front.app_id,
                                            app_name: front.proc_name,
                                            target: None,
                                            is_field: true,
                                            secret: true,
                                            had_text: false,
                                            initial_field: None,
                                        }),
                                        now,
                                    );
                                    continue;
                                }
                            }
                            if let Some((focus, handle)) = inspect_focused_field() {
                                if active_node.is_none() {
                                    active_node = handle;
                                }
                                rec.on_typing(Some(focus), now);
                            }
                        }
                        RawEvent::KeyCombo(combo) => {
                            let Some(front) = front_app_info() else {
                                flush_active_field(&mut rec, &mut active_node, now);
                                continue;
                            };
                            let leaves_field =
                                matches!(combo.as_str(), "tab" | "shift+tab" | "return");
                            if leaves_field || rec.has_active_field() {
                                flush_active_field(&mut rec, &mut active_node, now);
                            }
                            let (app_id, app_name, target) =
                                match read_front_linux_tree(HOVER_READ_LIMIT).ok().flatten() {
                                    Some(tree) => {
                                        let looked = Looked {
                                            app: tree.app_id.clone(),
                                            site: tree.site.clone(),
                                            view: tree.view.clone(),
                                        };
                                        let tgt = Target::of_keys(&looked);
                                        (tree.app_id.clone(), tree.app_name.clone(), tgt)
                                    }
                                    None => (front.app_id, front.proc_name, None),
                                };
                            let quiet = matches!(
                                combo.as_str(),
                                "ctrl+c" | "ctrl+a" | "cmd+c" | "cmd+a" | "tab" | "shift+tab"
                            );
                            rec.on_key_combo(combo, &app_id, &app_name, target, quiet, now);
                            emit_status(&app, &rec.status());
                        }
                    }
                }
                Err(RecvTimeoutError::Timeout) => {
                    if app.state::<crate::lock::Lock>().still_unlocked(epoch).is_err() {
                        let _ = finish_with(
                            &mut rec,
                            &mut active_node,
                            StopReason::DeskLocked,
                            started,
                        );
                        return;
                    }
                    if crate::screen::computer_locked() {
                        let _ = finish_with(
                            &mut rec,
                            &mut active_node,
                            StopReason::ScreenLocked,
                            started,
                        );
                        return;
                    }
                    let now = started.elapsed();
                    if let Some(reason) = rec.check_timeout(now) {
                        let _ = finish_with(&mut rec, &mut active_node, reason, started);
                        return;
                    }
                    // Hover pre-read once pointer dwells over a control (disappearing dialog race).
                    if let Some((x, y, moved_at, read_done)) = last_pointer.as_mut()
                        && !*read_done
                        && moved_at.elapsed() >= HOVER_DWELL
                    {
                        *read_done = true;
                        let (hx, hy) = (*x, *y);
                        if !point_in_desk_window((hx, hy))
                            && let Some(hover_app) = app_info_at((hx, hy)).or_else(front_app_info)
                            && let Some((tree, _idx, rp)) =
                                inspect_point(&hover_app, (hx, hy), HOVER_READ_LIMIT)
                        {
                            rec.on_hover(HoveredControl {
                                app: tree.app_id.clone(),
                                app_name: tree.app_name.clone(),
                                rect: rp.rect,
                                target: rp.target,
                                is_field: rp.is_field,
                                secret: rp.secret,
                                had_text: rp.had_text,
                                initial_field: rp.initial_field,
                                at: started.elapsed(),
                            });
                        }
                    }
                }
                Err(RecvTimeoutError::Disconnected) => {
                    let _ = finish_with(&mut rec, &mut active_node, StopReason::Cancelled, started);
                    return;
                }
            }
        }
    }

    #[allow(dead_code)]
    fn _keep_wipe(s: &mut String, b: &mut Vec<u8>) {
        wipe_string(s);
        wipe_bytes(b);
    }
}

#[cfg(target_os = "linux")]
pub(crate) use imp::{
    LinuxHands, current_status, ensure_x11_replay, start_linux_recording, stop_linux_recording,
    stop_recording_with_reason, take_pending_images,
};

// ---------------------------------------------------------------------------
// Cross-platform unit tests (run on Linux, macOS, and Windows)
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::screen::{
        frame::Rect,
        linux_logic::{detect_session, map_atspi_role},
    };

    fn raw_node(
        key: u64,
        role: AtspiRole,
        name: &str,
        id: &str,
        rect: Rect,
        parent: Option<usize>,
    ) -> RawAtspiNode {
        RawAtspiNode {
            key,
            role,
            name: name.into(),
            description: String::new(),
            help: String::new(),
            id: id.into(),
            rect,
            enabled: true,
            showing: true,
            focused: false,
            checked: false,
            selected: false,
            indeterminate: false,
            password: role == AtspiRole::PasswordText,
            parent,
            text_value: None,
            acts: true,
            unread: false,
        }
    }

    #[test]
    fn wayland_is_honestly_refused_and_x11_is_accepted() {
        let wayland_gnome = detect_session(
            Some("wayland-0"),
            Some("wayland"),
            Some("ubuntu:GNOME"),
            Some(":0"),
        );
        let wayland_kde = detect_session(Some("wayland-0"), Some("wayland"), Some("KDE"), None);
        let wayland_other = detect_session(Some("wayland-1"), Some("wayland"), Some("sway"), None);
        let x11 = detect_session(None, Some("x11"), Some("XFCE"), Some(":0"));
        let unknown = detect_session(None, None, None, None);

        assert!(check_replay_session(x11).is_ok());
        for session in [wayland_gnome, wayland_kde, wayland_other] {
            let err = check_replay_session(session).unwrap_err();
            assert!(
                err.contains("X11") && (err.contains("Wayland") || err.contains("Waylandzie")),
                "expected clear Wayland/X11 refusal, got: {err}"
            );
        }
        assert!(check_replay_session(unknown).is_err());
    }

    #[test]
    fn atspi_role_mapping_and_password_text_detection_fail_closed() {
        assert_eq!(map_atspi_role(AtspiRole::Button), Some("AXButton"));
        assert_eq!(map_atspi_role(AtspiRole::PasswordText), Some("AXTextField"));
        assert_eq!(map_atspi_role(AtspiRole::PageTab), Some("AXTab"));
        assert_eq!(map_atspi_role(AtspiRole::DocumentWeb), Some("AXWebArea"));
        assert_eq!(map_atspi_role(AtspiRole::CheckBox), Some("AXCheckBox"));

        for role_name in [
            "password text",
            "Password Text",
            "password-text",
            "ROLE_PASSWORD_TEXT",
            "PasswordText",
        ] {
            assert!(is_atspi_password_role(role_name), "{role_name}");
            assert!(
                is_password_control(AtspiRole::Entry, Some(role_name), &[]),
                "{role_name}"
            );
        }
        assert!(!is_atspi_password_role("text"));
        assert!(!is_atspi_password_role("push button"));

        assert!(is_password_control(AtspiRole::PasswordText, None, &[]));
        assert!(is_password_control(
            AtspiRole::Entry,
            Some("text"),
            &["Hasło do poczty".into()]
        ));
        assert!(is_password_control(
            AtspiRole::Entry,
            Some("text"),
            &["Kod z SMS".into()]
        ));
        assert!(!is_password_control(
            AtspiRole::Entry,
            Some("text"),
            &["Adres e-mail".into()]
        ));
    }

    #[test]
    fn merge_windows_and_pick_thing_at_point_selects_deepest_control_including_password() {
        let main_nodes = vec![
            raw_node(
                1,
                AtspiRole::ScrollPane,
                "",
                "main-scroll",
                Rect { x: 0.0, y: 0.0, w: 600.0, h: 400.0 },
                None,
            ),
            raw_node(
                2,
                AtspiRole::Button,
                "Eksportuj CSV",
                "btn-export",
                Rect { x: 100.0, y: 100.0, w: 120.0, h: 32.0 },
                Some(0),
            ),
            raw_node(
                3,
                AtspiRole::PasswordText,
                "Hasło",
                "pwd-input",
                Rect { x: 100.0, y: 160.0, w: 200.0, h: 30.0 },
                Some(0),
            ),
        ];
        let view = merge_window_views(vec![(10, "Faktury".into(), false, main_nodes, true)]);
        assert!(view.complete);
        assert_eq!(view.windows.len(), 1);
        let btn_idx = pick_thing_at_point(&view, 150.0, 115.0).expect("button hit");
        assert_eq!(view.things[btn_idx].id, "btn-export");
        assert_eq!(view.things[btn_idx].role, "AXButton");

        let pwd_idx = pick_thing_at_point(&view, 150.0, 175.0).expect("password hit");
        assert!(view.things[pwd_idx].secure);
        assert_eq!(view.things[pwd_idx].id, "pwd-input");

        // Outside interactive controls (only inside ScrollPane container) returns None.
        assert_eq!(pick_thing_at_point(&view, 500.0, 350.0), None);

        // When a modal dialog is open, front_window switches to the dialog and clicks match inside it.
        let modal_nodes = vec![raw_node(
            99,
            AtspiRole::Button,
            "Zastąp",
            "modal-ok",
            Rect { x: 110.0, y: 105.0, w: 80.0, h: 28.0 },
            None,
        )];
        let with_modal = merge_window_views(vec![
            (
                10,
                "Faktury".into(),
                false,
                vec![raw_node(
                    2,
                    AtspiRole::Button,
                    "Eksportuj CSV",
                    "btn-export",
                    Rect { x: 100.0, y: 100.0, w: 120.0, h: 32.0 },
                    None,
                )],
                true,
            ),
            (20, "Plik istnieje".into(), true, modal_nodes, true),
        ]);
        let hit = pick_thing_at_point(&with_modal, 120.0, 115.0).expect("modal button hit");
        assert_eq!(with_modal.things[hit].id, "modal-ok");
        assert_eq!(with_modal.things[hit].window, 1);
    }

    #[test]
    fn xinput2_filters_xtest_injection_repeats_and_classifies_keys_safely() {
        assert!(is_xtest_device_name("Virtual core XTEST pointer"));
        assert!(is_xtest_device_name("Virtual core XTEST keyboard"));
        assert!(!is_xtest_device_name("Logitech USB Receiver"));

        let xtest_ids: HashSet<u16> = [4, 5].into_iter().collect();
        assert!(should_ignore_xinput_event(4, &xtest_ids, false, false));
        assert!(should_ignore_xinput_event(9, &xtest_ids, true, false));
        assert!(should_ignore_xinput_event(9, &xtest_ids, false, true));
        assert!(!should_ignore_xinput_event(9, &xtest_ids, false, false));

        // Escape stops recording immediately.
        assert_eq!(
            classify_x11_keysym(0xFF1B, LinuxModifiers::default()),
            LinuxKeyClassification::Escape
        );
        // Modifier keys alone produce no event.
        assert_eq!(
            classify_x11_keysym(0xFFE3, LinuxModifiers::default()),
            LinuxKeyClassification::ModifierOnly
        );
        assert_eq!(
            classify_x11_keysym(0xFE03, LinuxModifiers::default()),
            LinuxKeyClassification::ModifierOnly
        );
        // Plain characters, Shift+char, Space, Backspace, and Polish AltGr diacritics -> TypingActivity (Rule 1).
        for (sym, mods) in [
            (0x0061, LinuxModifiers::default()), // a
            (
                0x0041,
                LinuxModifiers { shift: true, ..Default::default() },
            ), // A
            (
                0x0061,
                LinuxModifiers { altgr: true, ..Default::default() },
            ), // AltGr+a = ą
            (0x01B1, LinuxModifiers::default()), // ą keysym directly
            (0x0020, LinuxModifiers::default()), // space
            (0xFF08, LinuxModifiers::default()), // backspace
        ] {
            assert_eq!(
                classify_x11_keysym(sym, mods),
                LinuxKeyClassification::Action(KeyAction::TypingActivity),
                "keysym {sym:#x} with {mods:?}"
            );
        }
        // Shortcuts and navigation keys pass cleanly.
        assert_eq!(
            classify_x11_keysym(0x0063, LinuxModifiers { ctrl: true, ..Default::default() }),
            LinuxKeyClassification::Action(KeyAction::Combo("ctrl+c".into()))
        );
        assert_eq!(
            classify_x11_keysym(0x0076, LinuxModifiers { ctrl: true, ..Default::default() }),
            LinuxKeyClassification::Action(KeyAction::Combo("ctrl+v".into()))
        );
        assert_eq!(
            classify_x11_keysym(
                0x0074,
                LinuxModifiers { ctrl: true, shift: true, ..Default::default() }
            ),
            LinuxKeyClassification::Action(KeyAction::Combo("ctrl+shift+t".into()))
        );
        assert_eq!(
            classify_x11_keysym(0xFF0D, LinuxModifiers::default()),
            LinuxKeyClassification::Action(KeyAction::Combo("return".into()))
        );
        assert_eq!(
            classify_x11_keysym(0xFE20, LinuxModifiers::default()),
            LinuxKeyClassification::Action(KeyAction::Combo("shift+tab".into()))
        );
        assert_eq!(
            classify_x11_keysym(0xFF51, LinuxModifiers { alt: true, ..Default::default() }),
            LinuxKeyClassification::Action(KeyAction::Combo("alt+left".into()))
        );
    }

    #[test]
    fn forbidden_linux_apps_browser_detection_and_launch_validation() {
        for (id, proc_name, atspi_name) in [
            ("org.keepassxc.KeePassXC", "keepassxc", "KeePassXC"),
            ("org.gnome.World.Secrets", "gnome-secrets", "Secrets"),
            ("", "gnome-terminal-server", "Terminal"),
            ("", "alacritty", "Alacritty"),
            ("", "polkit-gnome-authentication-agent-1", ""),
            ("local.desk2.app", "desk", "Desk 2"),
            ("", "", ""),
        ] {
            assert!(
                is_forbidden_linux_app(id, proc_name, atspi_name),
                "{id} / {proc_name} / {atspi_name}"
            );
        }
        assert!(!is_forbidden_linux_app("org.gnome.TextEditor", "gnome-text-editor", "Text Editor"));
        assert!(!is_forbidden_linux_app("firefox", "firefox", "Firefox"));

        assert!(is_linux_browser("org.mozilla.firefox", "Firefox"));
        assert!(is_linux_browser("google-chrome", "Chrome"));
        assert!(!is_linux_browser("org.gnome.TextEditor", "Text Editor"));

        assert_eq!(
            canonical_app_id(Some("org.gnome.TextEditor.desktop"), Some(("gedit", "Gedit")), "gnome-text-editor", "Text Editor"),
            "org.gnome.TextEditor"
        );
        assert_eq!(
            canonical_app_id(None, Some(("Navigator", "firefox")), "firefox", "Firefox"),
            "firefox"
        );

        assert!(validate_launch_id("org.gnome.TextEditor").is_ok());
        assert!(validate_launch_id("firefox").is_ok());
        for bad in ["", "-e", "/usr/bin/firefox", "../etc/passwd", "a\\b", "foo\nbar"] {
            assert!(validate_launch_id(bad).is_err(), "{bad}");
        }

        let mut attrs = HashMap::new();
        attrs.insert("DocURL".into(), "https://bank.example/panel?x=1".into());
        assert_eq!(
            extract_document_url(&attrs).as_deref(),
            Some("https://bank.example/panel?x=1")
        );
    }
}
