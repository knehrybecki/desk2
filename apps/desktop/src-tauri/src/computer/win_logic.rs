//! Platform-independent logic for Windows `computer_control`: app identifier
//! normalization, protected/admin/password-manager blocking, UIA tree ->
//! `computer::Element` projection, safe executable launch validation, DPI-safe
//! guide bounds, and scroll deltas. Unit-tested on every operating system.
use super::{Direction, Element};
use crate::screen::{
    programs,
    win_logic::{
        RawUiaNode, UIA_BUTTON, UIA_CHECKBOX, UIA_COMBOBOX, UIA_DATA_ITEM, UIA_DOCUMENT, UIA_EDIT,
        UIA_HYPERLINK, UIA_LIST, UIA_LIST_ITEM, UIA_MENU_ITEM, UIA_PANE, UIA_RADIO_BUTTON,
        UIA_SLIDER, UIA_SPLIT_BUTTON, UIA_TAB_ITEM, UIA_TEXT, UIA_TREE, UIA_WINDOW,
    },
};

const MAX_ELEMENTS: usize = 600;
const MAX_TITLE_CHARS: usize = 240;

/// Additional Windows administrative / security-sensitive binaries that
/// `computer_control` must never touch or launch.
const EXTRA_PROTECTED_STEMS: &[&str] = &[
    "smartscreen",
    "sethc",
    "utilman",
    "lsass",
    "csrss",
    "wininit",
    "services",
    "svchost",
    "msconfig",
    "gpedit",
    "secpol",
    "lusrmgr",
    "compmgmt",
    "diskmgmt",
    "devmgmt",
    "runas",
    "psexec",
    "psexec64",
    "taskmgr",
    "perfmon",
    "resmon",
    "eventvwr",
    "dcomcnfg",
    "certmgr",
    "netplwiz",
    "wscript",
    "cscript",
    "mshta",
    "rundll32",
    "msiexec",
    "schtasks",
    "icacls",
    "takeown",
    "bcdedit",
    "diskpart",
    "net",
    "net1",
    "sc",
    "reg",
];

/// Script, shortcut, installer, or library extensions that `open` must never execute.
const BLOCKED_OPEN_EXTS: &[&str] = &[
    "bat", "cmd", "ps1", "psm1", "psd1", "vbs", "vbe", "js", "jse", "wsf", "wsh", "hta", "scr",
    "msi", "msp", "mst", "msc", "cpl", "reg", "inf", "lnk", "com", "pif", "dll", "sys", "drv",
    "ocx", "jar", "py", "pyw", "rb", "sh",
];

/// Strips whitespace, lowercases, and removes a trailing `.exe` suffix.
pub(crate) fn normalize_app_stem(id: &str) -> String {
    let lower = id.trim().to_ascii_lowercase();
    lower.strip_suffix(".exe").unwrap_or(&lower).to_string()
}

/// True when `requested` (e.g. `notepad.exe`, `Notepad`, `msedge.exe`) matches
/// the running process stem (`notepad`, `msedge`).
pub(crate) fn matches_app_process(requested: &str, proc_name: &str) -> bool {
    let req = normalize_app_stem(requested);
    let proc = normalize_app_stem(proc_name);
    !req.is_empty() && !proc.is_empty() && req == proc
}

/// True when a Windows application identifier or process name is forbidden for
/// `computer_control` (Desk itself, password managers, UAC/lock/credential UI,
/// terminals, system settings, and admin/script tooling).
pub(crate) fn protected_win_app(app: &str) -> bool {
    let trimmed = app.trim();
    if trimmed.is_empty() {
        return true;
    }
    let stem = normalize_app_stem(trimmed);
    if stem.is_empty() {
        return true;
    }
    if super::native::keeps_secrets(trimmed)
        || super::native::keeps_secrets(&stem)
        || programs::closed(&stem)
        || programs::is_desk(&stem)
        || stem.contains("desk")
        || EXTRA_PROTECTED_STEMS.contains(&stem.as_str())
    {
        return true;
    }
    false
}

/// Validates and resolves an `Action::Open { app }` target on Windows.
/// Never permits paths, arguments, protected apps, or scripts/installers.
pub(crate) fn safe_open_target(app: &str) -> Result<String, String> {
    let trimmed = app.trim();
    if trimmed.is_empty()
        || trimmed.len() > 200
        || trimmed.contains("..")
        || !trimmed.starts_with(|c: char| c.is_ascii_alphanumeric())
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
    {
        return Err("Podaj identyfikator aplikacji, nie ścieżkę ani polecenie.".into());
    }
    if protected_win_app(trimmed) {
        return Err(
            "Ta aplikacja jest wyłączona ze sterowania (dane poufne, uprawnienia lub terminal)."
                .into(),
        );
    }
    if let Some((_, ext)) = trimmed.rsplit_once('.') {
        let ext_low = ext.to_ascii_lowercase();
        if ext_low != "exe" && BLOCKED_OPEN_EXTS.contains(&ext_low.as_str()) {
            return Err("Ten typ pliku nie może być uruchomiony przez sterowanie komputerem.".into());
        }
    }
    let lower = trimmed.to_ascii_lowercase();
    let mapped = match lower.as_str() {
        "notepad" | "notepad.exe" | "notatnik" => "notepad.exe".to_string(),
        "calc" | "calc.exe" | "calculator" | "kalkulator" => "calc.exe".to_string(),
        "edge" | "msedge" | "msedge.exe" => "msedge.exe".to_string(),
        "chrome" | "chrome.exe" => "chrome.exe".to_string(),
        "brave" | "brave.exe" => "brave.exe".to_string(),
        "firefox" | "firefox.exe" => "firefox.exe".to_string(),
        "paint" | "mspaint" | "mspaint.exe" => "mspaint.exe".to_string(),
        "word" | "winword" | "winword.exe" => "winword.exe".to_string(),
        "excel" | "excel.exe" => "excel.exe".to_string(),
        "explorer" | "explorer.exe" => "explorer.exe".to_string(),
        "code" | "code.exe" | "vscode" => "code.exe".to_string(),
        other if other.ends_with(".exe") => other.to_string(),
        other => format!("{other}.exe"),
    };
    if protected_win_app(&mapped) {
        return Err("Ta aplikacja jest wyłączona ze sterowania.".into());
    }
    Ok(mapped)
}

/// Maps a Windows UIA node to the canonical `computer_control` element role.
pub(crate) fn map_computer_role(node: &RawUiaNode) -> Option<&'static str> {
    match node.control_type {
        UIA_BUTTON | UIA_SPLIT_BUTTON => Some("AXButton"),
        UIA_HYPERLINK => Some("AXLink"),
        UIA_EDIT => Some("AXTextField"),
        UIA_DOCUMENT => {
            if node.read_only && node.scrollable {
                Some("AXScrollArea")
            } else {
                Some("AXTextArea")
            }
        }
        UIA_CHECKBOX => Some("AXCheckBox"),
        UIA_RADIO_BUTTON => Some("AXRadioButton"),
        UIA_MENU_ITEM => Some("AXMenuItem"),
        UIA_COMBOBOX => Some("AXComboBox"),
        UIA_TAB_ITEM => Some("AXTab"),
        UIA_SLIDER => Some("AXSlider"),
        UIA_LIST_ITEM | UIA_DATA_ITEM => Some("AXRow"),
        UIA_TEXT => Some("AXStaticText"),
        UIA_LIST | UIA_PANE | UIA_TREE | UIA_WINDOW if node.scrollable => Some("AXScrollArea"),
        _ if node.scrollable => Some("AXScrollArea"),
        _ => None,
    }
}

/// Projects cached Windows UIA nodes into `(Vec<(raw_index, Element)>, has_secure)`.
/// - Password fields are NEVER included and set `has_secure = true` so screenshots are blocked.
/// - Text field contents (`text_value`) are NEVER exposed in `Element.title`.
/// - Offscreen, disabled, and zero-sized controls are omitted.
pub(crate) fn build_computer_elements(raw: &[RawUiaNode]) -> (Vec<(usize, Element)>, bool) {
    let mut out = Vec::new();
    let mut has_secure = false;

    for (raw_idx, node) in raw.iter().enumerate() {
        if node.password {
            has_secure = true;
            continue;
        }
        if out.len() >= MAX_ELEMENTS {
            continue;
        }
        if !node.enabled || node.offscreen || node.rect.w <= 0.0 || node.rect.h <= 0.0 {
            continue;
        }
        if !node.rect.x.is_finite()
            || !node.rect.y.is_finite()
            || !node.rect.w.is_finite()
            || !node.rect.h.is_finite()
        {
            continue;
        }
        let Some(role) = map_computer_role(node) else {
            continue;
        };
        // Field contents are never collected; only accessible name / help label.
        let label = if !node.name.trim().is_empty() {
            node.name.trim()
        } else {
            node.help.trim()
        };
        let title: String = label.chars().take(MAX_TITLE_CHARS).collect();
        out.push((
            raw_idx,
            Element {
                id: format!("0.{raw_idx}"),
                role: role.to_string(),
                title,
                x: node.rect.x,
                y: node.rect.y,
                w: node.rect.w,
                h: node.rect.h,
            },
        ));
    }
    (out, has_secure)
}

/// True when `role` is a plain editable text control suitable for `Action::Type`.
pub(crate) fn is_typable_role(role: &str) -> bool {
    matches!(role, "AXTextField" | "AXTextArea" | "AXComboBox")
}

/// Returns `(horizontal, wheel_delta)` for Win32 `MOUSEEVENTF_WHEEL` / `MOUSEEVENTF_HWHEEL`.
/// `WHEEL_DELTA` is 120; 3 notches give one comfortable scroll step.
pub(crate) fn scroll_wheel_delta(direction: Direction) -> (bool, i32) {
    const NOTCHES: i32 = 3 * 120;
    match direction {
        Direction::Up => (false, NOTCHES),
        Direction::Down => (false, -NOTCHES),
        Direction::Right => (true, NOTCHES),
        Direction::Left => (true, -NOTCHES),
    }
}

/// Computes physical-pixel `(x, y, w, h)` for the `computer-guide` highlight overlay
/// around `element` on Windows, respecting negative multi-monitor coordinates.
pub(crate) fn physical_guide_rect(e: &Element) -> (i32, i32, u32, u32) {
    let x = (e.x - 8.0).round() as i32;
    let y = (e.y - 8.0).round() as i32;
    let w = (e.w.max(24.0) + 16.0).round().clamp(40.0, 16384.0) as u32;
    let h = (e.h.max(24.0) + 16.0).round().clamp(40.0, 16384.0) as u32;
    (x, y, w, h)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::screen::frame::Rect;

    fn raw_node(control_type: i32, name: &str) -> RawUiaNode {
        RawUiaNode {
            key: 1,
            control_type,
            name: name.into(),
            help: String::new(),
            id: String::new(),
            rect: Rect {
                x: 100.0,
                y: 200.0,
                w: 160.0,
                h: 48.0,
            },
            enabled: true,
            offscreen: false,
            password: false,
            focused: false,
            parent: None,
            read_only: false,
            scrollable: false,
            press: false,
            unread: false,
            state: None,
            text_value: None,
        }
    }

    #[test]
    fn protects_desk_password_managers_terminals_uac_and_admin_tools() {
        for blocked in [
            "desk",
            "Desk.exe",
            "desk-2.exe",
            "1Password.exe",
            "Bitwarden.exe",
            "KeePassXC.exe",
            "CredentialUIBroker.exe",
            "consent.exe",
            "LogonUI.exe",
            "LockApp.exe",
            "SystemSettings.exe",
            "WindowsTerminal.exe",
            "powershell.exe",
            "pwsh.exe",
            "cmd.exe",
            "regedit.exe",
            "Taskmgr.exe",
            "mmc.exe",
            "runas.exe",
            "",
        ] {
            assert!(protected_win_app(blocked), "must block {blocked}");
            assert!(safe_open_target(blocked).is_err(), "open must block {blocked}");
        }
        for allowed in ["notepad.exe", "notepad", "msedge.exe", "chrome.exe", "calc.exe", "WINWORD.EXE"] {
            assert!(!protected_win_app(allowed), "must allow {allowed}");
            assert!(safe_open_target(allowed).is_ok(), "open must allow {allowed}");
        }
    }

    #[test]
    fn open_rejects_paths_scripts_and_command_injection() {
        for bad in [
            "C:\\Windows\\notepad.exe",
            "../notepad.exe",
            "script.bat",
            "run.ps1",
            "evil.vbs",
            "installer.msi",
            "shortcut.lnk",
            "notepad.exe /c calc",
            "-flag",
        ] {
            assert!(safe_open_target(bad).is_err(), "must reject {bad}");
        }
        assert_eq!(safe_open_target("notepad").unwrap(), "notepad.exe");
        assert_eq!(safe_open_target("msedge.exe").unwrap(), "msedge.exe");
        assert_eq!(safe_open_target("calc").unwrap(), "calc.exe");
    }

    #[test]
    fn matches_process_names_case_insensitively_with_or_without_exe() {
        assert!(matches_app_process("notepad.exe", "Notepad"));
        assert!(matches_app_process("Notepad", "notepad"));
        assert!(matches_app_process("MSEdge.EXE", "msedge"));
        assert!(!matches_app_process("notepad.exe", "chrome"));
        assert!(!matches_app_process("", "notepad"));
    }

    #[test]
    fn computer_elements_exclude_passwords_flag_secure_and_hide_field_values() {
        let mut pwd = raw_node(UIA_EDIT, "Hasło");
        pwd.password = true;
        pwd.text_value = Some("SuperSecret!".into());

        let mut edit = raw_node(UIA_EDIT, "Tytuł");
        edit.text_value = Some("Prywatna notatka".into());

        let mut pane = raw_node(UIA_PANE, "Obszar dokumentu");
        pane.scrollable = true;

        let mut disabled = raw_node(UIA_BUTTON, "Wyłączony");
        disabled.enabled = false;

        let mut offscreen = raw_node(UIA_BUTTON, "Poza ekranem");
        offscreen.offscreen = true;

        let btn = raw_node(UIA_BUTTON, "Zapisz");

        let (els, has_secure) = build_computer_elements(&[btn, pwd, edit, pane, disabled, offscreen]);
        assert!(has_secure, "password node must mark window secure so screenshot is refused");
        assert_eq!(els.len(), 3);
        assert_eq!(els[0].1.role, "AXButton");
        assert_eq!(els[0].1.title, "Zapisz");
        assert_eq!(els[1].1.role, "AXTextField");
        assert_eq!(els[1].1.title, "Tytuł");
        assert!(!els[1].1.title.contains("Prywatna"), "field value must never be exposed");
        assert_eq!(els[2].1.role, "AXScrollArea");
    }

    #[test]
    fn scroll_deltas_and_physical_guide_rect_handle_dpi_and_negative_monitors() {
        assert_eq!(scroll_wheel_delta(Direction::Up), (false, 360));
        assert_eq!(scroll_wheel_delta(Direction::Down), (false, -360));
        assert_eq!(scroll_wheel_delta(Direction::Right), (true, 360));
        assert_eq!(scroll_wheel_delta(Direction::Left), (true, -360));

        // Button on a left-side 200% monitor with negative X coordinates.
        let el = Element {
            id: "0.1".into(),
            role: "AXButton".into(),
            title: "OK".into(),
            x: -1200.0,
            y: 400.0,
            w: 200.0,
            h: 64.0,
        };
        assert_eq!(physical_guide_rect(&el), (-1208, 392, 216, 80));
    }
}
