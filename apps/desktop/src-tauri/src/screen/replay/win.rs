//! Windows backend for "Pokaż raz, Desk powtórzy":
//! - Platform-independent pure helpers (UIA role mapping, `IsPassword` fail-closed detection,
//!   browser origin extraction, Desk/UAC/forbidden-app filtering, Win32 VK classification with
//!   Polish AltGr protection, non-blocking hook queue, and key-risk assessment) tested on ALL OSes.
//! - `WinHands`: real `play::Hands` implementation over UI Automation + guarded Win32 input from
//!   `screen::win` and `screen::win_hand`.
//! - `start_win_recording` / `stop_win_recording`: dedicated Win32 `WH_MOUSE_LL` / `WH_KEYBOARD_LL`
//!   hook thread (strictly non-blocking — zero UIA inside hook callbacks!) feeding a bounded `mpsc`
//!   queue into a COM/UIA worker running `record::Recorder` and all 7 guards in `sensitive.rs`.

use super::{
    sensitive::{KeyAction, is_forbidden_app, is_password_field_name, resolve_site},
    target::Looked,
};
use crate::{
    computer::win_logic::{normalize_app_stem, protected_win_app},
    screen::{
        keys,
        quick::judge::{self, Focused, Kind, Thing, View},
        win_logic::{RawUiaNode, UIA_DOCUMENT, UIA_EDIT, build_view, map_uia_role},
    },
};
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
    mpsc::{SyncSender, TrySendError},
};

// ---------------------------------------------------------------------------
// Platform-independent Windows helpers (compiled & unit-tested on ALL OSes)
// ---------------------------------------------------------------------------

const WIN_BROWSERS: &[&str] = &[
    "msedge",
    "chrome",
    "brave",
    "firefox",
    "opera",
    "vivaldi",
    "arc",
    "chromium",
    "waterfox",
    "librewolf",
    "zen",
    "floorp",
    "iexplore",
];

/// True when a Windows process name (with or without `.exe`) is a known web browser.
pub(crate) fn is_win_browser(app: &str) -> bool {
    let stem = normalize_app_stem(app);
    WIN_BROWSERS.contains(&stem.as_str())
}

/// Maps a Windows UIA `ControlType` ID (plus read-only / password flags) to the canonical
/// `judge.rs` role string.
pub(crate) fn win_control_role(control_type: i32, read_only: bool, is_password: bool) -> Option<&'static str> {
    if is_password && control_type == UIA_EDIT {
        return Some("AXTextField");
    }
    if read_only && control_type == UIA_DOCUMENT {
        return Some("AXWebArea");
    }
    map_uia_role(control_type)
}

/// Controls that a person meaningfully clicks or types into during recording.
pub(crate) fn is_interactive_thing(thing: &Thing) -> bool {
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

/// Rule 2 & 3 (fail-closed): if UIA does not answer `IsPassword`, treat the control as a password.
pub(crate) fn is_password_from_uia(prop: Option<bool>) -> bool {
    prop.unwrap_or(true)
}

/// Rule 2, 3 & 4: true if UIA marked the control `IsPassword` or its label names a password/PIN/CVV/SMS/token.
pub(crate) fn is_secret_control(node_is_password: bool, is_field: bool, names: &[String]) -> bool {
    node_is_password || (is_field && is_password_field_name(names))
}

/// Rule 6 + UAC/self-window protection: skips Desk's own process, elevated/admin windows,
/// password managers, system consent/lock dialogs, and terminals.
pub(crate) fn is_desk_or_forbidden_window(
    own_pid: u32,
    window_pid: u32,
    program_pid: u32,
    app_name: &str,
    elevated: bool,
) -> bool {
    if window_pid == 0 || window_pid == own_pid || program_pid == 0 || program_pid == own_pid {
        return true;
    }
    if elevated {
        return true;
    }
    if app_name.trim().is_empty() {
        return true;
    }
    protected_win_app(app_name) || is_forbidden_app(app_name, app_name)
}

/// True only for genuine physical hardware events (never software-injected or Desk's own `LIVE_EVENT_TAG`).
pub(crate) fn is_physical_hook_event(
    flags: u32,
    injected_mask: u32,
    extra_info: usize,
    live_tag: usize,
) -> bool {
    (flags & injected_mask) == 0 && extra_info != live_tag
}

/// Bounded, strictly non-blocking event queue used inside `WH_KEYBOARD_LL` / `WH_MOUSE_LL` callbacks.
/// Never blocks the Windows hook thread: drops events immediately if full or stopping.
#[derive(Clone)]
pub(crate) struct HookQueue<T> {
    tx: SyncSender<T>,
    stopping: Arc<AtomicBool>,
}

impl<T> HookQueue<T> {
    pub(crate) fn new(tx: SyncSender<T>, stopping: Arc<AtomicBool>) -> Self {
        Self { tx, stopping }
    }

    /// Attempts to enqueue without blocking. Returns `false` if stopping, full, or disconnected.
    pub(crate) fn try_push(&self, item: T) -> bool {
        if self.stopping.load(Ordering::Relaxed) {
            return false;
        }
        match self.tx.try_send(item) {
            Ok(()) => true,
            Err(TrySendError::Full(_)) | Err(TrySendError::Disconnected(_)) => false,
        }
    }

    pub(crate) fn stop(&self) {
        self.stopping.store(true, Ordering::SeqCst);
    }
}

/// Maps a Windows Virtual-Key code (`KBDLLHOOKSTRUCT.vkCode`) to its `screen::keys` name.
pub(crate) fn win_vk_name(vk: u32) -> Option<&'static str> {
    Some(match vk {
        0x0D => "return",
        0x09 => "tab",
        0x20 => "space",
        0x08 => "backspace",
        0x2E => "delete",
        0x1B => "escape",
        0x25 => "left",
        0x26 => "up",
        0x27 => "right",
        0x28 => "down",
        0x24 => "home",
        0x23 => "end",
        0x21 => "pageup",
        0x22 => "pagedown",
        0x41 => "a",
        0x42 => "b",
        0x43 => "c",
        0x44 => "d",
        0x45 => "e",
        0x46 => "f",
        0x47 => "g",
        0x48 => "h",
        0x49 => "i",
        0x4A => "j",
        0x4B => "k",
        0x4C => "l",
        0x4D => "m",
        0x4E => "n",
        0x4F => "o",
        0x50 => "p",
        0x51 => "q",
        0x52 => "r",
        0x53 => "s",
        0x54 => "t",
        0x55 => "u",
        0x56 => "v",
        0x57 => "w",
        0x58 => "x",
        0x59 => "y",
        0x5A => "z",
        0x30 => "0",
        0x31 => "1",
        0x32 => "2",
        0x33 => "3",
        0x34 => "4",
        0x35 => "5",
        0x36 => "6",
        0x37 => "7",
        0x38 => "8",
        0x39 => "9",
        0xDB => "[",
        0xDD => "]",
        _ => return None,
    })
}

fn is_win_modifier_vk(vk: u32) -> bool {
    matches!(
        vk,
        0x10 | 0x11 | 0x12 | 0x14 | 0x5B | 0x5C | 0xA0 | 0xA1 | 0xA2 | 0xA3 | 0xA4 | 0xA5
    )
}

fn format_win_combo(name: &str, ctrl: bool, alt: bool, shift: bool) -> String {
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

/// Rule 1 key classifier called directly inside `WH_KEYBOARD_LL` on Windows.
/// - Printable characters AND Polish AltGr diacritics (where Windows reports Right Alt + Left Ctrl)
///   are dropped immediately as `KeyAction::TypingActivity` with ZERO character payload.
/// - Bare `Escape` is ignored (handled by the `Esc Esc` stop guard).
/// - Bare modifier keys and Win-key OS chords are ignored.
pub(crate) fn classify_win_key(
    vk: u32,
    ctrl: bool,
    alt: bool,
    altgr: bool,
    shift: bool,
    win_key: bool,
) -> KeyAction {
    if is_win_modifier_vk(vk) || win_key {
        return KeyAction::Ignored;
    }
    // Bare Escape is reserved for Esc Esc stop, never recorded as a step.
    if vk == 0x1B && !ctrl {
        return KeyAction::Ignored;
    }
    // On Polish (and other European) Windows layouts, AltGr types diacritics like ą, ć, ę, ł, ń, ó, ś, ź, ż.
    // Never misclassify AltGr+letter as a Ctrl+Alt shortcut or leak the typed character!
    if altgr {
        return KeyAction::TypingActivity;
    }
    let Some(name) = win_vk_name(vk) else {
        return if ctrl || alt {
            KeyAction::Ignored
        } else {
            KeyAction::TypingActivity
        };
    };
    let nav_or_submit = matches!(
        name,
        "return" | "tab" | "left" | "right" | "down" | "up" | "home" | "end" | "pageup" | "pagedown"
    );
    // Plain backspace/delete edits text inside fields (and could leak password edits): treat as typing.
    if matches!(name, "backspace" | "delete") && !ctrl && !alt {
        return KeyAction::TypingActivity;
    }
    if ctrl {
        let combo = format_win_combo(name, true, alt, shift);
        return if keys::parse_combo(&combo).is_ok() {
            KeyAction::Combo(combo)
        } else {
            KeyAction::Ignored
        };
    }
    if nav_or_submit || (alt && matches!(name, "backspace" | "delete")) {
        let combo = format_win_combo(name, false, alt, shift);
        return if keys::parse_combo(&combo).is_ok() {
            KeyAction::Combo(combo)
        } else {
            KeyAction::Ignored
        };
    }
    // Plain letters, digits, space, Shift+char, Alt+char -> dropped immediately as TypingActivity.
    KeyAction::TypingActivity
}

/// Converts cached Windows `RawUiaNode`s into a replay `Looked` (with verified browser `Site`)
/// and a parallel `Vec<Option<String>>` of readable non-secret field values aligned with `view.things`.
///
/// Security invariants:
/// - Password nodes (`node.password`) and password-named fields NEVER expose `text_value`.
/// - Browser page URLs come ONLY from top-level read-only `UIA_DOCUMENT` (`AXWebArea`) `ValuePattern`
///   (never from page text or address bar edits); disagreement or missing URL fails closed to `Site::Unknown`.
/// - Native desktop editors (e.g. Notepad/Word with editable `UIA_DOCUMENT`, `read_only == false`)
///   are not misclassified as web pages when no `AXWebArea` exists.
pub(crate) fn replay_view_from_raw(
    window_key: u64,
    window_title: String,
    modal: bool,
    app: &str,
    raw: &[RawUiaNode],
    complete: bool,
    extra_urls: &[String],
) -> (Looked, Vec<Option<String>>) {
    let mut view = build_view(window_key, window_title, modal, raw, complete);

    let mut in_web_doc = vec![false; raw.len()];
    let mut doc_urls: Vec<String> = Vec::new();
    for (idx, node) in raw.iter().enumerate() {
        let parent_web = node.parent.is_some_and(|p| in_web_doc.get(p) == Some(&true));
        let is_web_doc = node.control_type == UIA_DOCUMENT && node.read_only;
        in_web_doc[idx] = is_web_doc || parent_web;
        if is_web_doc && !parent_web && !node.password {
            if let Some(url) = node.text_value.as_ref().filter(|u| !u.trim().is_empty()) {
                doc_urls.push(url.clone());
            }
        }
    }
    let has_web = in_web_doc.iter().any(|&b| b);
    if !has_web && !is_win_browser(app) {
        for thing in &mut view.things {
            thing.web = false;
        }
    }
    let site = resolve_site(is_win_browser(app), view.complete, has_web, &doc_urls, extra_urls);

    // Build parallel non-secret field text vector aligned 1:1 with `view.things`.
    let mut texts = Vec::with_capacity(view.things.len());
    for node in raw {
        if node.offscreen || node.rect.w <= 0.0 || node.rect.h <= 0.0 {
            continue;
        }
        let Some(role) = win_control_role(node.control_type, node.read_only, node.password) else {
            continue;
        };
        let is_field = matches!(role, "AXTextField" | "AXTextArea" | "AXComboBox");
        let idx = texts.len();
        let names = view.things.get(idx).map(|t| t.names.as_slice()).unwrap_or(&[]);
        let text = if is_field && !is_secret_control(node.password, true, names) {
            node.text_value.clone()
        } else {
            None
        };
        texts.push(text);
    }

    (
        Looked {
            app: app.to_string(),
            site,
            view,
        },
        texts,
    )
}

fn window_texts(view: &View, win_idx: usize) -> Option<Vec<String>> {
    if !view.complete {
        return None;
    }
    let mut out = vec![view.windows.get(win_idx)?.title.clone()];
    for t in view.things.iter().filter(|t| t.window == win_idx) {
        if matches!(t.role.as_str(), "AXStaticText" | "AXHeading" | "AXImage") {
            out.extend(t.names.iter().cloned());
        }
    }
    Some(out)
}

/// Evaluates whether pressing `combo` on `view` requires a safety-brake confirmation.
pub(crate) fn assess_win_key_risk(view: &View, combo: &str) -> Result<Option<(Kind, String)>, String> {
    let (_, mods) = keys::parse_combo(combo)?;
    let key_name = keys::key_name(combo);
    let window = judge::front_window(view);
    let at = view.focused.filter(|&i| view.things[i].window == window);
    let around = window_texts(view, window);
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
    let kind = judge::risk_key(&key_name, keys::for_pc(mods).ctrl, mods.shift, focused.as_ref());
    Ok(kind.map(|k| {
        let label = focused
            .as_ref()
            .and_then(|f| {
                f.names
                    .iter()
                    .find(|n| judge::words_risk(n).is_some())
                    .or_else(|| f.names.first())
                    .cloned()
            })
            .unwrap_or_default();
        (k, label)
    }))
}

// ---------------------------------------------------------------------------
// Windows-only implementation (`WinHands` + LL hooks + UIA recording worker)
// ---------------------------------------------------------------------------

#[cfg(target_os = "windows")]
mod imp {
    use super::{
        HookQueue, assess_win_key_risk, classify_win_key, is_desk_or_forbidden_window,
        is_interactive_thing, is_password_from_uia, is_physical_hook_event, is_secret_control,
        is_win_browser, replay_view_from_raw,
    };
    use crate::{
        computer::win_logic::{matches_app_process, protected_win_app},
        screen::{
            Button,
            frame::{self, Rect},
            guard, keys,
            quick::judge::{self, Kind, Value, View},
            replay::{
                play::Hands,
                record::{
                    ClickOutcome, FieldRead, FocusInfo, HoveredControl, RawEvent, RecordDraft,
                    RecordStatus, Recorder, StopReason,
                },
                sensitive::{KeyAction, is_forbidden_app, is_password_field_name, wipe_bytes, wipe_string},
                target::{Looked, Target},
            },
            win::{self, ComGuard, DibCanvas},
            win_hand,
            win_logic::{UIA_COMBOBOX, UIA_DOCUMENT, UIA_EDIT, UIA_WINDOW, check_password},
        },
    };
    use std::{
        collections::{HashMap, HashSet},
        sync::{
            Arc, Mutex,
            atomic::{AtomicBool, AtomicU32, Ordering},
            mpsc::{self, RecvTimeoutError},
        },
        time::{Duration, Instant},
    };
    use tauri::{AppHandle, Manager};
    use windows::Win32::{
        Foundation::{HWND, LPARAM, LRESULT, POINT, WPARAM},
        Graphics::Gdi::{BitBlt, SRCCOPY},
        System::Threading::GetCurrentThreadId,
        UI::{
            Accessibility::{
                IUIAutomation, IUIAutomationCacheRequest, IUIAutomationElement,
                IUIAutomationInvokePattern, IUIAutomationSelectionItemPattern,
                IUIAutomationTogglePattern, IUIAutomationValuePattern, TreeScope_Element,
                UIA_AutomationIdPropertyId, UIA_BoundingRectanglePropertyId,
                UIA_ControlTypePropertyId, UIA_InvokePatternId, UIA_IsEnabledPropertyId,
                UIA_IsPasswordPropertyId, UIA_NamePropertyId, UIA_SelectionItemPatternId,
                UIA_TogglePatternId, UIA_ValueIsReadOnlyPropertyId, UIA_ValuePatternId,
                UIA_ValueValuePropertyId,
            },
            Input::KeyboardAndMouse::{
                GetAsyncKeyState, IsWindowEnabled, VK_CONTROL, VK_ESCAPE, VK_LCONTROL, VK_LMENU,
                VK_LWIN, VK_RCONTROL, VK_RMENU, VK_RWIN, VK_SHIFT,
            },
            WindowsAndMessaging::{
                CallNextHookEx, DispatchMessageW, EnumWindows, GA_ROOT, GW_OWNER, GetAncestor,
                GetClassNameW, GetForegroundWindow, GetMessageW, GetWindow, IsIconic,
                IsWindowVisible, KBDLLHOOKSTRUCT, LLKHF_INJECTED, MSG, MSLLHOOKSTRUCT, PM_NOREMOVE,
                PeekMessageW, PostThreadMessageW, SW_RESTORE, SetWindowsHookExW, ShowWindow,
                TranslateMessage, UnhookWindowsHookEx, WH_KEYBOARD_LL, WH_MOUSE_LL, WM_KEYDOWN,
                WM_KEYUP, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSEMOVE, WM_QUIT, WM_SYSKEYDOWN,
                WM_SYSKEYUP, WindowFromPoint,
            },
        },
    };
    use windows::core::{BOOL, BSTR};

    const READ_LIMIT: Duration = Duration::from_millis(1500);
    const HOVER_READ_LIMIT: Duration = Duration::from_millis(600);
    const OWNER_URL_LIMIT: Duration = Duration::from_millis(400);
    const PRESS_LIMIT: Duration = Duration::from_millis(1200);
    const HOVER_DWELL: Duration = Duration::from_millis(120);
    const WORKER_TICK: Duration = Duration::from_millis(120);
    const CLICK_SETTLE: Duration = Duration::from_millis(140);

    const LLMHF_ANY_INJECTED: u32 = 0x1 | 0x2;
    const LLKHF_ANY_INJECTED: u32 = LLKHF_INJECTED.0 | 0x2;

    fn is_window_modal(hwnd: HWND) -> bool {
        let Ok(owner) = (unsafe { GetWindow(hwnd, GW_OWNER) }) else {
            return false;
        };
        if owner.0.is_null() {
            return false;
        }
        if !unsafe { IsWindowEnabled(owner) }.as_bool() {
            return true;
        }
        let mut class = [0u16; 32];
        let len = unsafe { GetClassNameW(hwnd, &mut class) }.max(0) as usize;
        String::from_utf16_lossy(&class[..len]) == "#32770"
    }

    fn owner_browser_urls(hwnd: HWND, prog_pid: u32) -> Vec<String> {
        let Ok(owner) = (unsafe { GetWindow(hwnd, GW_OWNER) }) else {
            return Vec::new();
        };
        if owner.0.is_null() || win::is_ours(owner) {
            return Vec::new();
        }
        let owner_prog = win::program_pid(owner);
        if owner_prog != prog_pid || win::target_is_elevated(owner_prog) {
            return Vec::new();
        }
        let Ok((raw, _)) = win::read_window_nodes(owner, OWNER_URL_LIMIT) else {
            return Vec::new();
        };
        let mut in_web = vec![false; raw.len()];
        let mut urls = Vec::new();
        for (idx, node) in raw.iter().enumerate() {
            let parent_web = node.parent.is_some_and(|p| in_web.get(p) == Some(&true));
            let is_doc = node.control_type == UIA_DOCUMENT && node.read_only;
            in_web[idx] = is_doc || parent_web;
            if is_doc && !parent_web && !node.password {
                if let Some(url) = node.text_value.as_ref().filter(|u| !u.trim().is_empty()) {
                    urls.push(url.clone());
                }
            }
        }
        urls
    }

    fn read_window_looked(hwnd: HWND, app: &str, prog_pid: u32, limit: Duration) -> Result<(Looked, Vec<Option<String>>), String> {
        let title = win::window_title(hwnd);
        let modal = is_window_modal(hwnd);
        let (raw, complete) = win::read_window_nodes(hwnd, limit)?;
        let extra_urls = if modal && is_win_browser(app) {
            owner_browser_urls(hwnd, prog_pid)
        } else {
            Vec::new()
        };
        Ok(replay_view_from_raw(
            win::hwnd_id(hwnd) as u64,
            title,
            modal,
            app,
            &raw,
            complete,
            &extra_urls,
        ))
    }

    fn element_identity(el: &IUIAutomationElement) -> (i32, String, Rect) {
        let control_type = unsafe { el.CachedControlType() }.map(|c| c.0).unwrap_or(0);
        let name = unsafe { el.CachedName() }.map(|b| b.to_string()).unwrap_or_default();
        let r = unsafe { el.CachedBoundingRectangle() }.unwrap_or_default();
        let rect = Rect {
            x: f64::from(r.left),
            y: f64::from(r.top),
            w: f64::from(r.right - r.left),
            h: f64::from(r.bottom - r.top),
        };
        (control_type, name, rect)
    }

    fn build_point_cache(uia: &IUIAutomation) -> Result<IUIAutomationCacheRequest, String> {
        let req = unsafe { uia.CreateCacheRequest() }.map_err(|e| format!("CreateCacheRequest: {e}"))?;
        unsafe {
            req.SetTreeScope(TreeScope_Element)
                .map_err(|e| format!("SetTreeScope: {e}"))?;
            for prop in [
                UIA_ControlTypePropertyId,
                UIA_NamePropertyId,
                UIA_AutomationIdPropertyId,
                UIA_BoundingRectanglePropertyId,
                UIA_IsEnabledPropertyId,
                UIA_IsPasswordPropertyId,
                UIA_ValueIsReadOnlyPropertyId,
                UIA_ValueValuePropertyId,
            ] {
                let _ = req.AddProperty(prop);
            }
            for pat in [
                UIA_InvokePatternId,
                UIA_TogglePatternId,
                UIA_SelectionItemPatternId,
                UIA_ValuePatternId,
            ] {
                let _ = req.AddPattern(pat);
            }
        }
        Ok(req)
    }

    /// Finds the UIA element matching `expected_key` at `center`, walking up parent controls
    /// (e.g. a label inside a button). Returns `None` if no matching element exists there.
    fn find_element_matching_key(
        uia: &IUIAutomation,
        req: &IUIAutomationCacheRequest,
        center: (f64, f64),
        expected_key: u64,
    ) -> Option<IUIAutomationElement> {
        let pt = POINT {
            x: center.0.round() as i32,
            y: center.1.round() as i32,
        };
        let mut current = unsafe { uia.ElementFromPointBuildCache(pt, req) }.ok()?;
        let walker = unsafe { uia.ControlViewWalker() }.ok();
        for _ in 0..8 {
            let (ct, name, rect) = element_identity(&current);
            if win::element_key(ct, &name, &rect) == expected_key {
                return Some(current);
            }
            if ct == UIA_WINDOW {
                break;
            }
            let Some(ref w) = walker else { break };
            let Ok(parent) = (unsafe { w.GetParentElementBuildCache(&current, req) }) else {
                break;
            };
            current = parent;
        }
        None
    }

    struct AppWindowSearch<'a> {
        app: &'a str,
        visible: Option<HWND>,
        minimized: Option<HWND>,
    }

    unsafe extern "system" fn find_app_window_cb(hwnd: HWND, data: LPARAM) -> BOOL {
        // SAFETY: `find_open_app_window` passes its own `AppWindowSearch`, alive for the whole call.
        let search = unsafe { &mut *(data.0 as *mut AppWindowSearch<'_>) };
        if win::is_ours(hwnd) || !unsafe { IsWindowVisible(hwnd) }.as_bool() {
            return BOOL(1);
        }
        let raw_pid = win::window_pid(hwnd);
        if raw_pid == 0 || raw_pid == std::process::id() {
            return BOOL(1);
        }
        let prog_pid = win::program_pid(hwnd);
        let name = win::process_name(prog_pid);
        if !matches_app_process(search.app, &name) || win::target_is_elevated(prog_pid) {
            return BOOL(1);
        }
        if win::could_be_in_front(hwnd) {
            search.visible = Some(hwnd);
            return BOOL(0);
        }
        if unsafe { IsIconic(hwnd) }.as_bool()
            && !win::window_title(hwnd).is_empty()
            && search.minimized.is_none()
        {
            search.minimized = Some(hwnd);
        }
        BOOL(1)
    }

    fn find_open_app_window(app: &str) -> Option<HWND> {
        let mut search = AppWindowSearch {
            app,
            visible: None,
            minimized: None,
        };
        let _ = unsafe { EnumWindows(Some(find_app_window_cb), LPARAM((&raw mut search) as isize)) };
        search.visible.or(search.minimized)
    }

    // -----------------------------------------------------------------------
    // `WinHands` implementing `play::Hands`
    // -----------------------------------------------------------------------

    struct CachedRead {
        app: String,
        hwnd: HWND,
        pid: u32,
        view: View,
        texts: Vec<Option<String>>,
    }

    /// Real Windows `Hands` driving `replay::play::Play`.
    pub(crate) struct WinHands<'a> {
        started: Instant,
        check: &'a dyn Fn() -> Result<(), String>,
        last_read: Option<CachedRead>,
        last_pointer: Option<(f64, f64)>,
    }

    impl<'a> WinHands<'a> {
        pub(crate) fn new(check: &'a dyn Fn() -> Result<(), String>) -> Self {
            Self {
                started: Instant::now(),
                check,
                last_read: None,
                last_pointer: win::cursor_pos().ok(),
            }
        }

        fn verify_pointer_still(&mut self) -> Result<(), String> {
            let Ok(now) = win::cursor_pos() else {
                return Ok(());
            };
            if let Some(prev) = self.last_pointer
                && frame::moved_away(prev, now)
            {
                return Err(
                    tr!(
                        "Mysz się poruszyła, więc powtórka została zatrzymana.",
                        "The mouse moved, so the replay stopped."
                    )
                    .into(),
                );
            }
            self.last_pointer = Some(now);
            Ok(())
        }

        /// Reads the active (foreground) non-Desk, non-elevated, non-forbidden window via UIA.
        pub(crate) fn look(&mut self) -> Result<Option<Looked>, String> {
            win::require_own_desktop()?;
            if win_hand::locked() {
                return Err(
                    tr!(
                        "Ekran jest zablokowany. Powtórka zatrzymana.",
                        "Screen is locked. Replay stopped."
                    )
                    .into(),
                );
            }
            self.verify_pointer_still()?;
            let hwnd = unsafe { GetForegroundWindow() };
            if hwnd.0.is_null() {
                self.last_read = None;
                return Ok(None);
            }
            self.look_window(hwnd)
        }

        /// Reads a specific `HWND` via UIA while enforcing Desk/UAC/forbidden-app rules.
        pub(crate) fn look_window(&mut self, hwnd: HWND) -> Result<Option<Looked>, String> {
            let raw_pid = win::window_pid(hwnd);
            let prog_pid = win::program_pid(hwnd);
            let app = win::process_name(prog_pid);
            let elevated = win::target_is_elevated(prog_pid);
            if is_desk_or_forbidden_window(std::process::id(), raw_pid, prog_pid, &app, elevated) {
                self.last_read = None;
                return Ok(None);
            }
            let (looked, texts) = read_window_looked(hwnd, &app, prog_pid, READ_LIMIT)?;
            // Guard against foreground switch while UIA was reading.
            if unsafe { GetForegroundWindow() } != hwnd {
                self.last_read = None;
                return Ok(None);
            }
            self.last_read = Some(CachedRead {
                app,
                hwnd,
                pid: raw_pid,
                view: looked.view.clone(),
                texts,
            });
            Ok(Some(looked))
        }

        fn matching_read(&self, on: &Looked, i: usize) -> Result<&CachedRead, String> {
            let cached = self
                .last_read
                .as_ref()
                .filter(|c| c.app == on.app)
                .ok_or_else(|| "Ekran się zmienił. Nic nie wykonano.".to_string())?;
            let expected_key = on.view.things.get(i).map(|t| t.key);
            let actual_key = cached.view.things.get(i).map(|t| t.key);
            if expected_key.is_none() || expected_key != actual_key {
                return Err("Element zmienił się przed wykonaniem kroku.".into());
            }
            if unsafe { GetForegroundWindow() } != cached.hwnd {
                return Err("Zmieniło się aktywne okno. Nic nie wykonano.".into());
            }
            let (_, app_now) = win::verify_window(cached.hwnd)?;
            if app_now != cached.app || protected_win_app(&app_now) || is_forbidden_app(&app_now, &app_now) {
                return Err("Ta aplikacja jest wyłączona ze sterowania.".into());
            }
            Ok(cached)
        }

        pub(crate) fn focus_window(&mut self, hwnd: HWND) -> Result<(), String> {
            if unsafe { IsIconic(hwnd) }.as_bool() {
                let _ = unsafe { ShowWindow(hwnd, SW_RESTORE) };
            }
            win::bring_window_front(hwnd, self.check)
        }

        pub(crate) fn open_app(&mut self, app: &str) -> Result<(), String> {
            if protected_win_app(app) || is_forbidden_app(app, app) {
                return Err("Ta aplikacja jest wyłączona ze sterowania.".into());
            }
            self.verify_pointer_still()?;
            if let Some(existing) = find_open_app_window(app) {
                if self.focus_window(existing).is_ok() {
                    return Ok(());
                }
            }
            win::open_app(app).map(|_| ())
        }

        pub(crate) fn click(&mut self, on: &Looked, i: usize) -> Result<(), String> {
            self.verify_pointer_still()?;
            let (hwnd, pid, key, rect, is_field, is_secret) = {
                let cached = self.matching_read(on, i)?;
                let thing = &cached.view.things[i];
                let secret = thing.secure || is_password_field_name(&thing.names);
                (cached.hwnd, cached.pid, thing.key, thing.rect, judge::is_field(thing), secret)
            };
            if is_secret {
                return check_password(true);
            }
            let center = ((rect.x + rect.w / 2.0).round(), (rect.y + rect.h / 2.0).round());
            let agreed = win::hwnd_id(hwnd);

            // Try UIA pattern first so playback does not hijack the mouse when the app supports it.
            let invoked = {
                let _com = ComGuard::init()?;
                let uia = win::create_uia(PRESS_LIMIT)?;
                let req = build_point_cache(&uia)?;
                let meant = win::receiver_at(center)?;
                if meant.0 as u32 != pid || meant.1 != agreed {
                    return Err(
                        tr!(
                            "W tym miejscu pojawiło się inne okno. Desk go nie kliknął.",
                            "Another window has appeared there. Desk did not click it."
                        )
                        .into(),
                    );
                }
                if let Some(el) = find_element_matching_key(&uia, &req, center, key) {
                    let pwd = is_password_from_uia(unsafe { el.CachedIsPassword() }.ok().map(|b| b.as_bool()));
                    check_password(pwd)?;
                    if !unsafe { el.CachedIsEnabled() }.map(|b| b.as_bool()).unwrap_or(true) {
                        return Err("Ten element jest nieaktywny.".into());
                    }
                    (self.check)()?;
                    if is_field {
                        unsafe { el.SetFocus() }.is_ok()
                    } else if let Ok(pat) =
                        unsafe { el.GetCachedPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId) }
                    {
                        let _ = unsafe { pat.Invoke() };
                        true
                    } else if let Ok(pat) =
                        unsafe { el.GetCachedPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId) }
                    {
                        let _ = unsafe { pat.Toggle() };
                        true
                    } else if let Ok(pat) = unsafe {
                        el.GetCachedPatternAs::<IUIAutomationSelectionItemPattern>(
                            UIA_SelectionItemPatternId,
                        )
                    } {
                        let _ = unsafe { pat.Select() };
                        true
                    } else {
                        false
                    }
                } else {
                    false
                }
            };
            if invoked {
                return Ok(());
            }
            win::click_point(center, Button::Left, false, agreed, self.check)?;
            self.last_pointer = win::cursor_pos().ok();
            Ok(())
        }

        pub(crate) fn type_text(&mut self, on: &Looked, i: usize, text: &str) -> Result<(), String> {
            self.verify_pointer_still()?;
            let (hwnd, pid, key, rect, is_field, is_secret) = {
                let cached = self.matching_read(on, i)?;
                let thing = &cached.view.things[i];
                let secret = thing.secure || is_password_field_name(&thing.names);
                (cached.hwnd, cached.pid, thing.key, thing.rect, judge::is_field(thing), secret)
            };
            if !is_field || is_secret {
                return check_password(true);
            }
            let center = ((rect.x + rect.w / 2.0).round(), (rect.y + rect.h / 2.0).round());
            let agreed = win::hwnd_id(hwnd);

            // 1. Try UIA ValuePattern::SetValue directly (atomic replace, no cursor movement).
            let mut focused_via_uia = false;
            let set_via_uia = {
                let _com = ComGuard::init()?;
                let uia = win::create_uia(PRESS_LIMIT)?;
                let req = build_point_cache(&uia)?;
                if let Some(el) = find_element_matching_key(&uia, &req, center, key) {
                    let cached_pwd = is_password_from_uia(unsafe { el.CachedIsPassword() }.ok().map(|b| b.as_bool()));
                    let current_pwd = is_password_from_uia(unsafe { el.CurrentIsPassword() }.ok().map(|b| b.as_bool()));
                    check_password(cached_pwd || current_pwd)?;
                    (self.check)()?;
                    focused_via_uia = unsafe { el.SetFocus() }.is_ok();
                    if let Ok(pat) =
                        unsafe { el.GetCachedPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId) }
                    {
                        let ro = unsafe { pat.CachedIsReadOnly() }
                            .map(|b| b.as_bool())
                            .unwrap_or(true);
                        if !ro {
                            // Re-verify IsPassword right before writing.
                            let pwd_now = is_password_from_uia(
                                unsafe { el.CurrentIsPassword() }.ok().map(|b| b.as_bool()),
                            );
                            check_password(pwd_now)?;
                            let bstr = BSTR::from(text);
                            if unsafe { pat.SetValue(&bstr) }.is_ok()
                                && unsafe { pat.CurrentValue() }.ok().map(|b| b.to_string()).as_deref() == Some(text)
                            {
                                true
                            } else {
                                false
                            }
                        } else {
                            false
                        }
                    } else {
                        false
                    }
                } else {
                    false
                }
            };
            if set_via_uia {
                return Ok(());
            }

            // 2. Fallback: focus the field, verify IsPassword, select all, and type with per-char IsPassword checks.
            if !focused_via_uia {
                win::click_point(center, Button::Left, false, agreed, self.check)?;
                self.last_pointer = win::cursor_pos().ok();
            } else if win::focus() == keys::Focus::Unknown {
                // Give UIA SetFocus a brief settle tick before re-verifying focus (Secret still refuses immediately).
                std::thread::sleep(Duration::from_millis(40));
            }
            keys::refuse_unless_field(win::focus())?;
            win::press_key_in_window(hwnd, pid, "ctrl+a", self.check)?;
            if text.is_empty() {
                win::press_key_in_window(hwnd, pid, "backspace", self.check)?;
            } else {
                win::type_text_in_window(hwnd, text, self.check)?;
            }
            Ok(())
        }

        pub(crate) fn press_key(&mut self, combo: &str) -> Result<(), String> {
            self.verify_pointer_still()?;
            let hwnd = unsafe { GetForegroundWindow() };
            if hwnd.0.is_null() {
                return Err("Brak aktywnego okna.".into());
            }
            let (pid, app) = win::verify_window(hwnd)?;
            if protected_win_app(&app) || is_forbidden_app(&app, &app) {
                return Err("Ta aplikacja jest wyłączona ze sterowania.".into());
            }
            win::press_key_in_window(hwnd, pid, combo, self.check)
        }
    }

    impl Hands for WinHands<'_> {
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
            let Ok(cached) = self.matching_read(on, i) else {
                return false;
            };
            let Some(thing) = cached.view.things.get(i) else {
                return false;
            };
            if thing.secure || is_password_field_name(&thing.names) {
                return false;
            }
            cached.texts.get(i).and_then(|t| t.as_deref()) == Some(text)
        }

        fn write(&mut self, on: &Looked, i: usize, text: &str) -> Result<(), String> {
            self.type_text(on, i, text)
        }

        fn keys(&mut self, combo: &str) -> Result<(), String> {
            self.press_key(combo)
        }

        fn key_risk(&mut self, combo: &str) -> Result<Option<(Kind, String)>, String> {
            let hwnd = unsafe { GetForegroundWindow() };
            if hwnd.0.is_null() {
                return Err("Brak aktywnej aplikacji.".into());
            }
            let (_, app) = win::verify_window(hwnd)?;
            if protected_win_app(&app) || is_forbidden_app(&app, &app) {
                return Err("Ta aplikacja jest wyłączona ze sterowania.".into());
            }
            let view = if let Some(cached) = self.last_read.as_ref().filter(|c| c.hwnd == hwnd) {
                cached.view.clone()
            } else if let Some(looked) = self.look_window(hwnd)? {
                looked.view
            } else {
                return Err("Nie udało się odczytać okna.".into());
            };
            assess_win_key_risk(&view, combo)
        }
    }

    // -----------------------------------------------------------------------
    // Windows live recording: dedicated LL hook thread + COM/UIA worker thread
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
        tx: mpsc::SyncSender<ControlMsg>,
        stopping: Arc<AtomicBool>,
        hook_tid: u32,
    }

    static SESSION: Mutex<Option<ActiveSession>> = Mutex::new(None);
    /// Separate lock touched ONLY at recording start/stop; hook callbacks use `try_lock()` so they NEVER block!
    static HOOK_QUEUE: Mutex<Option<HookQueue<ControlMsg>>> = Mutex::new(None);
    static MOUSE_LEFT_DOWN: AtomicBool = AtomicBool::new(false);
    static LAST_DOWN_VK: AtomicU32 = AtomicU32::new(0);

    static LAST_STATUS: Mutex<Option<RecordStatus>> = Mutex::new(None);
    static PENDING_IMAGES: std::sync::LazyLock<Mutex<HashMap<usize, Vec<u8>>>> =
        std::sync::LazyLock::new(|| Mutex::new(HashMap::new()));

    fn push_hook_event(event: RawEvent) {
        if let Ok(guard) = HOOK_QUEUE.try_lock()
            && let Some(queue) = guard.as_ref()
        {
            let _ = queue.try_push(ControlMsg::Event(event));
        }
    }

    fn stop_hook_thread(hook_tid: u32) {
        if let Ok(mut guard) = HOOK_QUEUE.lock()
            && let Some(queue) = guard.take()
        {
            queue.stop();
        }
        MOUSE_LEFT_DOWN.store(false, Ordering::Relaxed);
        LAST_DOWN_VK.store(0, Ordering::Relaxed);
        if hook_tid != 0 {
            let _ = unsafe { PostThreadMessageW(hook_tid, WM_QUIT, WPARAM(0), LPARAM(0)) };
        }
    }

    /// Low-level keyboard hook callback: strictly non-blocking, ZERO UIA calls.
    /// Rule 1 drops printable characters and Polish AltGr diacritics right here.
    unsafe extern "system" fn rec_keyboard_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code >= 0 {
            // SAFETY: Windows guarantees `lparam` points to a valid `KBDLLHOOKSTRUCT` when `code >= 0`.
            let info = unsafe { &*(lparam.0 as *const KBDLLHOOKSTRUCT) };
            let msg = wparam.0 as u32;
            let vk = info.vkCode;
            let physical = is_physical_hook_event(
                info.flags.0,
                LLKHF_ANY_INJECTED,
                info.dwExtraInfo,
                crate::computer::LIVE_EVENT_TAG as usize,
            );
            if matches!(msg, WM_KEYUP | WM_SYSKEYUP) {
                if LAST_DOWN_VK.load(Ordering::Relaxed) == vk {
                    LAST_DOWN_VK.store(0, Ordering::Relaxed);
                }
            } else if physical && matches!(msg, WM_KEYDOWN | WM_SYSKEYDOWN) && vk != u32::from(VK_ESCAPE.0) {
                let is_repeat = LAST_DOWN_VK.swap(vk, Ordering::Relaxed) == vk;
                let ralt = unsafe { GetAsyncKeyState(i32::from(VK_RMENU.0)) } < 0;
                let lalt = unsafe { GetAsyncKeyState(i32::from(VK_LMENU.0)) } < 0;
                let altgr = ralt && !lalt;
                let ctrl = if altgr {
                    unsafe { GetAsyncKeyState(i32::from(VK_RCONTROL.0)) < 0 }
                } else {
                    unsafe {
                        GetAsyncKeyState(i32::from(VK_CONTROL.0)) < 0
                            || GetAsyncKeyState(i32::from(VK_LCONTROL.0)) < 0
                            || GetAsyncKeyState(i32::from(VK_RCONTROL.0)) < 0
                    }
                };
                let alt = lalt;
                let shift = unsafe { GetAsyncKeyState(i32::from(VK_SHIFT.0)) } < 0;
                let win_key = unsafe { GetAsyncKeyState(i32::from(VK_LWIN.0)) } < 0
                    || unsafe { GetAsyncKeyState(i32::from(VK_RWIN.0)) } < 0;

                match classify_win_key(vk, ctrl, alt, altgr, shift, win_key) {
                    KeyAction::Combo(combo) => {
                        let repeatable = matches!(
                            combo.as_str(),
                            "left" | "right" | "up" | "down" | "pageup" | "pagedown"
                        );
                        if !is_repeat || repeatable {
                            push_hook_event(RawEvent::KeyCombo(combo));
                        }
                    }
                    KeyAction::TypingActivity => {
                        push_hook_event(RawEvent::TypingActivity);
                    }
                    KeyAction::Ignored => {}
                }
            }
        }
        unsafe { CallNextHookEx(None, code, wparam, lparam) }
    }

    /// Low-level mouse hook callback: strictly non-blocking, ZERO UIA calls.
    unsafe extern "system" fn rec_mouse_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code >= 0 {
            let msg = wparam.0 as u32;
            if matches!(msg, WM_MOUSEMOVE | WM_LBUTTONDOWN | WM_LBUTTONUP) {
                // SAFETY: Windows guarantees `lparam` points to a valid `MSLLHOOKSTRUCT` when `code >= 0`.
                let info = unsafe { &*(lparam.0 as *const MSLLHOOKSTRUCT) };
                if is_physical_hook_event(
                    info.flags,
                    LLMHF_ANY_INJECTED,
                    info.dwExtraInfo,
                    crate::computer::LIVE_EVENT_TAG as usize,
                ) {
                    let x = f64::from(info.pt.x);
                    let y = f64::from(info.pt.y);
                    match msg {
                        WM_LBUTTONDOWN => {
                            MOUSE_LEFT_DOWN.store(true, Ordering::Relaxed);
                            push_hook_event(RawEvent::MouseDown { x, y });
                        }
                        WM_LBUTTONUP => {
                            MOUSE_LEFT_DOWN.store(false, Ordering::Relaxed);
                            push_hook_event(RawEvent::MouseUp { x, y });
                        }
                        WM_MOUSEMOVE => {
                            if MOUSE_LEFT_DOWN.load(Ordering::Relaxed) {
                                push_hook_event(RawEvent::MouseDragged { x, y });
                            } else {
                                push_hook_event(RawEvent::PointerMoved { x, y });
                            }
                        }
                        _ => {}
                    }
                }
            }
        }
        unsafe { CallNextHookEx(None, code, wparam, lparam) }
    }

    fn spawn_hook_thread() -> Result<u32, String> {
        let (ready_tx, ready_rx) = mpsc::channel::<Result<u32, String>>();
        std::thread::Builder::new()
            .name("desk-replay-win-hook".into())
            .spawn(move || {
                // Ensure this thread's Win32 message queue exists before sharing its TID for WM_QUIT.
                let mut msg = MSG::default();
                let _ = unsafe { PeekMessageW(&mut msg, None, 0, 0, PM_NOREMOVE) };
                let tid = unsafe { GetCurrentThreadId() };
                let kb = unsafe { SetWindowsHookExW(WH_KEYBOARD_LL, Some(rec_keyboard_proc), None, 0) };
                let ms = unsafe { SetWindowsHookExW(WH_MOUSE_LL, Some(rec_mouse_proc), None, 0) };
                match (kb, ms) {
                    (Ok(kb_hook), Ok(ms_hook)) => {
                        let _ = ready_tx.send(Ok(tid));
                        loop {
                            let res = unsafe { GetMessageW(&mut msg, None, 0, 0) };
                            // 0 = WM_QUIT, -1 = error.
                            if res.0 <= 0 {
                                break;
                            }
                            let _ = unsafe { TranslateMessage(&msg) };
                            unsafe { DispatchMessageW(&msg) };
                        }
                        let _ = unsafe { UnhookWindowsHookEx(kb_hook) };
                        let _ = unsafe { UnhookWindowsHookEx(ms_hook) };
                    }
                    (kb_res, ms_res) => {
                        if let Ok(h) = kb_res {
                            let _ = unsafe { UnhookWindowsHookEx(h) };
                        }
                        if let Ok(h) = ms_res {
                            let _ = unsafe { UnhookWindowsHookEx(h) };
                        }
                        let _ = ready_tx.send(Err(
                            tr!(
                                "Nie udało się uruchomić nasłuchiwania myszy i klawiatury w Windows.",
                                "Failed to start mouse and keyboard hooks on Windows."
                            )
                            .into(),
                        ));
                    }
                }
            })
            .map_err(|e| e.to_string())?;

        ready_rx
            .recv_timeout(Duration::from_secs(2))
            .map_err(|_| "Timeout uruchamiania haka Windows.".to_string())?
    }

    pub(crate) fn start_win_recording(app: &AppHandle) -> Result<RecordStatus, String> {
        let epoch = app.state::<crate::lock::Lock>().begin_unlocked()?;
        win::require_own_desktop()?;
        if win_hand::locked() {
            return Err(
                tr!(
                    "Ekran jest zablokowany. Odblokuj komputer przed nagrywaniem.",
                    "Screen is locked. Unlock the computer before recording."
                )
                .into(),
            );
        }
        {
            let slot = SESSION.lock().unwrap_or_else(|e| e.into_inner());
            if slot.is_some() {
                return Err(tr!("Nagrywanie już trwa.", "Recording is already running.").into());
            }
        }
        clear_pending_images();
        guard::set_recording(app, true)?;

        let (tx, rx) = mpsc::sync_channel::<ControlMsg>(128);
        let stopping = Arc::new(AtomicBool::new(false));
        *HOOK_QUEUE.lock().unwrap_or_else(|e| e.into_inner()) =
            Some(HookQueue::new(tx.clone(), stopping.clone()));
        MOUSE_LEFT_DOWN.store(false, Ordering::Relaxed);
        LAST_DOWN_VK.store(0, Ordering::Relaxed);

        let hook_tid = match spawn_hook_thread() {
            Ok(tid) => tid,
            Err(err) => {
                stop_hook_thread(0);
                let _ = guard::set_recording(app, false);
                return Err(err);
            }
        };

        {
            let mut slot = SESSION.lock().unwrap_or_else(|e| e.into_inner());
            *slot = Some(ActiveSession {
                tx,
                stopping: stopping.clone(),
                hook_tid,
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
        std::thread::Builder::new()
            .name("desk-replay-win-rec".into())
            .spawn(move || run_worker(handle, epoch, rx, stopping, hook_tid))
            .map_err(|e| {
                stop_hook_thread(hook_tid);
                let _ = guard::set_recording(app, false);
                *SESSION.lock().unwrap_or_else(|e| e.into_inner()) = None;
                e.to_string()
            })?;

        Ok(initial)
    }

    pub(crate) fn stop_win_recording(app: &AppHandle, cancel: bool) -> Result<RecordDraft, String> {
        let session = SESSION.lock().unwrap_or_else(|e| e.into_inner()).take();
        let _ = guard::set_recording(app, false);
        let Some(session) = session else {
            stop_hook_thread(0);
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
        stop_hook_thread(session.hook_tid);
        let (reply_tx, reply_rx) = mpsc::channel();
        let _ = session.tx.send(ControlMsg::Finish { cancel, reply: reply_tx });
        let draft = reply_rx.recv_timeout(Duration::from_secs(3)).unwrap_or_else(|_| RecordDraft {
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
            stop_hook_thread(session.hook_tid);
            let _ = session.tx.try_send(ControlMsg::StopReason(reason));
        } else {
            stop_hook_thread(0);
        }
    }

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

    // -----------------------------------------------------------------------
    // Worker-thread UIA inspection & state-machine driver
    // -----------------------------------------------------------------------

    struct ActiveFieldHandle {
        app: String,
        el: IUIAutomationElement,
    }

    struct PendingClick {
        at: (f64, f64),
        app: String,
        hwnd: HWND,
        prog_pid: u32,
        pre: Option<ResolvedPoint>,
        before_view: Option<View>,
        before_index: Option<usize>,
        rect: Option<Rect>,
    }

    struct ResolvedPoint {
        target: Option<Target>,
        is_field: bool,
        secret: bool,
        had_text: bool,
        initial_field: Option<(u64, usize)>,
        rect: Rect,
        el: Option<IUIAutomationElement>,
        reason: Option<String>,
    }

    fn root_window_at((x, y): (f64, f64)) -> Option<HWND> {
        let pt = POINT {
            x: x.round() as i32,
            y: y.round() as i32,
        };
        let hit = unsafe { WindowFromPoint(pt) };
        if hit.0.is_null() {
            return None;
        }
        let root = unsafe { GetAncestor(hit, GA_ROOT) };
        Some(if root.0.is_null() { hit } else { root })
    }

    fn point_in_desk((x, y): (f64, f64)) -> bool {
        let Some(hwnd) = root_window_at((x, y)) else {
            return true;
        };
        win::is_ours(hwnd)
    }

    fn window_info(hwnd: HWND) -> Option<(u32, u32, String)> {
        if hwnd.0.is_null() {
            return None;
        }
        let raw_pid = win::window_pid(hwnd);
        let prog_pid = win::program_pid(hwnd);
        let app = win::process_name(prog_pid);
        let elevated = win::target_is_elevated(prog_pid);
        if is_desk_or_forbidden_window(std::process::id(), raw_pid, prog_pid, &app, elevated) {
            return None;
        }
        Some((raw_pid, prog_pid, app))
    }

    fn inspect_point(
        uia: &IUIAutomation,
        point_req: &IUIAutomationCacheRequest,
        hwnd: HWND,
        prog_pid: u32,
        app: &str,
        (x, y): (f64, f64),
        limit: Duration,
    ) -> Option<(Looked, Option<usize>, ResolvedPoint)> {
        let pt = POINT {
            x: x.round() as i32,
            y: y.round() as i32,
        };
        let mut hit_keys: Vec<(u64, IUIAutomationElement, bool)> = Vec::with_capacity(10);
        if let Ok(mut cur) = unsafe { uia.ElementFromPointBuildCache(pt, point_req) } {
            let walker = unsafe { uia.ControlViewWalker() }.ok();
            for _ in 0..10 {
                let (ct, name, rect) = element_identity(&cur);
                let key = win::element_key(ct, &name, &rect);
                let pwd = is_password_from_uia(unsafe { cur.CachedIsPassword() }.ok().map(|b| b.as_bool()));
                let next_parent = if ct == UIA_WINDOW {
                    None
                } else {
                    walker
                        .as_ref()
                        .and_then(|w| unsafe { w.GetParentElementBuildCache(&cur, point_req) }.ok())
                };
                hit_keys.push((key, cur, pwd));
                match next_parent {
                    Some(p) => cur = p,
                    None => break,
                }
            }
        }

        let (looked, _texts) = read_window_looked(hwnd, app, prog_pid, limit).ok()?;
        let found = hit_keys.into_iter().find_map(|(k, el, pwd)| {
            looked
                .view
                .things
                .iter()
                .position(|t| t.key == k && is_interactive_thing(t))
                .map(|idx| (idx, el, pwd))
        });
        let Some((idx, hit_el, hit_pwd)) = found else {
            return Some((
                looked,
                None,
                ResolvedPoint {
                    target: None,
                    is_field: false,
                    secret: false,
                    had_text: false,
                    initial_field: None,
                    rect: Rect { x, y, w: 0.0, h: 0.0 },
                    el: None,
                    reason: Some(tr!("Pokaż cel jeszcze raz.", "Show the target again.").into()),
                },
            ));
        };

        let thing = &looked.view.things[idx];
        let is_field = judge::is_field(thing);
        let is_secret = is_secret_control(thing.secure || hit_pwd, is_field, &thing.names);
        let target = if is_secret {
            Target::of_secret(&looked, idx)
        } else {
            Target::of(&looked, idx)
        };
        let reason = if target.is_none() {
            Some(if (thing.web || looked.view.windows[thing.window].modal) && !looked.site.known() {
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
            })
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
        let held_el = (is_field && !is_secret).then_some(hit_el);

        Some((
            looked,
            Some(idx),
            ResolvedPoint {
                target,
                is_field,
                secret: is_secret,
                had_text,
                initial_field,
                rect,
                el: held_el,
                reason,
            },
        ))
    }

    fn inspect_focused_field(
        uia: &IUIAutomation,
        point_req: &IUIAutomationCacheRequest,
        hwnd: HWND,
        prog_pid: u32,
        app: &str,
    ) -> Option<(FocusInfo, Option<ActiveFieldHandle>)> {
        if protected_win_app(app) || is_forbidden_app(app, app) {
            return None;
        }
        let focused = unsafe { uia.GetFocusedElementBuildCache(point_req) }.ok()?;
        let (ct, name, rect) = element_identity(&focused);
        let read_only = unsafe { focused.GetCachedPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId) }
            .ok()
            .and_then(|v| unsafe { v.CachedIsReadOnly() }.ok())
            .is_some_and(|b| b.as_bool());
        let is_field = matches!(ct, UIA_EDIT | UIA_COMBOBOX) || (ct == UIA_DOCUMENT && !read_only);
        let node_pwd = is_password_from_uia(unsafe { focused.CachedIsPassword() }.ok().map(|b| b.as_bool()));

        let (looked, _texts) = read_window_looked(hwnd, app, prog_pid, HOVER_READ_LIMIT).ok()?;
        let key = win::element_key(ct, &name, &rect);
        let idx = looked
            .view
            .focused
            .or_else(|| looked.view.things.iter().position(|t| t.key == key));
        let thing_secret = idx
            .and_then(|i| looked.view.things.get(i))
            .is_some_and(|t| is_secret_control(t.secure, judge::is_field(t), &t.names));
        let is_secret = node_pwd || thing_secret || is_password_field_name(&[name]);

        let target = idx.and_then(|i| {
            if is_secret {
                Target::of_secret(&looked, i)
            } else {
                Target::of(&looked, i)
            }
        });
        let (had_text, initial_field) = if is_field && !is_secret {
            match idx.and_then(|i| looked.view.things.get(i)).map(|t| &t.value) {
                Some(Value::Field { hash, len }) => (*len > 0, Some((*hash, *len))),
                _ => (false, None),
            }
        } else {
            (false, None)
        };
        let handle = (is_field && !is_secret).then(|| ActiveFieldHandle {
            app: app.to_string(),
            el: focused,
        });
        Some((
            FocusInfo {
                app: app.to_string(),
                app_name: app.to_string(),
                target,
                is_field,
                secret: is_secret,
                had_text,
                initial_field,
            },
            handle,
        ))
    }

    /// Reads the field's text ONLY when leaving a non-secret field; Rules 2-4 fail closed to `FieldRead::Secret`.
    fn read_leaving_field(handle: Option<ActiveFieldHandle>, already_secret: bool) -> Option<FieldRead> {
        if already_secret {
            return Some(FieldRead::Secret);
        }
        let handle = handle?;
        if protected_win_app(&handle.app) || is_forbidden_app(&handle.app, &handle.app) {
            return Some(FieldRead::Secret);
        }
        // Rule 2 & 3: if CurrentIsPassword fails or returns true, fail closed as Secret.
        let pwd = is_password_from_uia(unsafe { handle.el.CurrentIsPassword() }.ok().map(|b| b.as_bool()));
        if pwd {
            return Some(FieldRead::Secret);
        }
        // Rule 3: no ValuePattern / unreadable -> FieldRead::Secret (never empty!).
        let Ok(pat) = (unsafe {
            handle
                .el
                .GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
        }) else {
            return Some(FieldRead::Secret);
        };
        match unsafe { pat.CurrentValue() } {
            Ok(bstr) => Some(FieldRead::Text(bstr.to_string())),
            Err(_) => Some(FieldRead::Secret),
        }
    }

    /// Rule 7: optional cropped PNG ONLY for a non-field, non-secret button when no password manager is visible.
    fn capture_button_crop(rect: Rect) -> Option<Vec<u8>> {
        if rect.w < 4.0 || rect.h < 4.0 {
            return None;
        }
        if win::require_own_desktop().is_err() || win::any_secret_window_visible() {
            return None;
        }
        let pad = 12.0;
        let padded = Rect {
            x: rect.x - pad,
            y: rect.y - pad,
            w: rect.w + pad * 2.0,
            h: rect.h + pad * 2.0,
        };
        let displays = win::displays();
        let cx = rect.x + rect.w / 2.0;
        let cy = rect.y + rect.h / 2.0;
        let display = displays.iter().find(|d| {
            cx >= d.x && cx < d.x + d.w && cy >= d.y && cy < d.y + d.h
        })?;
        let x1 = padded.x.max(display.x);
        let y1 = padded.y.max(display.y);
        let x2 = (padded.x + padded.w).min(display.x + display.w);
        let y2 = (padded.y + padded.h).min(display.y + display.h);
        let w = (x2 - x1).round() as i32;
        let h = (y2 - y1).round() as i32;
        if w < 4 || h < 4 || w > 1200 || h > 1200 {
            return None;
        }
        let canvas = DibCanvas::new(w, h).ok()?;
        unsafe {
            BitBlt(
                canvas.mem_dc,
                0,
                0,
                w,
                h,
                Some(canvas.screen_dc),
                x1.round() as i32,
                y1.round() as i32,
                SRCCOPY,
            )
        }
        .ok()?;
        // Verify neither lock screen nor any password manager appeared during capture.
        if win::require_own_desktop().is_err() || win::any_secret_window_visible() {
            return None;
        }
        let rgba = canvas.rgba().ok()?;
        let dyn_img = image::DynamicImage::ImageRgba8(rgba);
        let resized = if dyn_img.width() > 320 || dyn_img.height() > 320 {
            dyn_img.thumbnail(320, 320)
        } else {
            dyn_img
        };
        let mut out = std::io::Cursor::new(Vec::new());
        if resized.write_to(&mut out, image::ImageFormat::Png).is_err() {
            let mut bytes = out.into_inner();
            wipe_bytes(&mut bytes);
            return None;
        }
        let mut bytes = out.into_inner();
        if win::any_secret_window_visible() {
            wipe_bytes(&mut bytes);
            return None;
        }
        Some(bytes)
    }

    fn flush_active_field(
        rec: &mut Recorder,
        active_field: &mut Option<ActiveFieldHandle>,
        now: Duration,
    ) {
        if !rec.has_active_field() {
            *active_field = None;
            return;
        }
        let read = read_leaving_field(active_field.take(), rec.active_field_is_secret());
        rec.flush_field(read, now);
    }

    fn run_worker(
        app: AppHandle,
        epoch: u64,
        rx: mpsc::Receiver<ControlMsg>,
        stopping: Arc<AtomicBool>,
        hook_tid: u32,
    ) {
        // Initialize COM once on this worker thread; `_com` drops LAST when the worker exits.
        let _com = match ComGuard::init() {
            Ok(g) => g,
            Err(_) => {
                stop_hook_thread(hook_tid);
                let _ = guard::set_recording(&app, false);
                *SESSION.lock().unwrap_or_else(|e| e.into_inner()) = None;
                stopping.store(true, Ordering::SeqCst);
                return;
            }
        };
        let uia = match win::create_uia(HOVER_READ_LIMIT) {
            Ok(u) => u,
            Err(_) => {
                stop_hook_thread(hook_tid);
                let _ = guard::set_recording(&app, false);
                *SESSION.lock().unwrap_or_else(|e| e.into_inner()) = None;
                stopping.store(true, Ordering::SeqCst);
                return;
            }
        };
        let point_req = match build_point_cache(&uia) {
            Ok(r) => r,
            Err(_) => {
                stop_hook_thread(hook_tid);
                let _ = guard::set_recording(&app, false);
                *SESSION.lock().unwrap_or_else(|e| e.into_inner()) = None;
                stopping.store(true, Ordering::SeqCst);
                return;
            }
        };

        let started = Instant::now();
        let mut rec = Recorder::new();
        rec.start(Duration::ZERO);
        let mut active_field: Option<ActiveFieldHandle> = None;
        let mut pending_click: Option<PendingClick> = None;
        let mut last_pointer: Option<(f64, f64, Instant, bool)> = None;

        let finish_with = |rec: &mut Recorder,
                           active_field: &mut Option<ActiveFieldHandle>,
                           reason: StopReason,
                           started: Instant|
         -> RecordDraft {
            let now = started.elapsed();
            if matches!(
                reason,
                StopReason::Finished | StopReason::Escape | StopReason::IdleTimeout
            ) {
                flush_active_field(rec, active_field, now);
            } else {
                *active_field = None;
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
            stop_hook_thread(hook_tid);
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
                    let draft = finish_with(&mut rec, &mut active_field, reason, started);
                    let _ = reply.send(draft);
                    return;
                }
                Ok(ControlMsg::StopReason(reason)) => {
                    let _ = finish_with(&mut rec, &mut active_field, reason, started);
                    return;
                }
                Ok(ControlMsg::Event(event)) => {
                    if app.state::<crate::lock::Lock>().still_unlocked(epoch).is_err() {
                        let _ = finish_with(&mut rec, &mut active_field, StopReason::DeskLocked, started);
                        return;
                    }
                    if win_hand::locked() || win::require_own_desktop().is_err() {
                        let _ = finish_with(&mut rec, &mut active_field, StopReason::ScreenLocked, started);
                        return;
                    }
                    let now = started.elapsed();
                    match event {
                        RawEvent::PointerMoved { x, y } => {
                            last_pointer = Some((x, y, Instant::now(), false));
                        }
                        RawEvent::MouseDown { x, y } => {
                            if point_in_desk((x, y)) {
                                pending_click = None;
                                continue;
                            }
                            let Some(hwnd) = root_window_at((x, y)) else {
                                pending_click = None;
                                continue;
                            };
                            let Some((_, prog_pid, app_name)) = window_info(hwnd) else {
                                // Leaving an allowed app for a forbidden/elevated one: flush safely first.
                                flush_active_field(&mut rec, &mut active_field, now);
                                pending_click = None;
                                continue;
                            };
                            flush_active_field(&mut rec, &mut active_field, now);
                            rec.on_mouse_down(x, y);

                            let (pre, before_view, before_index, rect) =
                                if let Some(h) = rec.match_hover(&app_name, x, y, now) {
                                    let before = read_window_looked(hwnd, &app_name, prog_pid, HOVER_READ_LIMIT)
                                        .ok()
                                        .map(|(l, _)| l.view);
                                    (
                                        Some(ResolvedPoint {
                                            target: h.target,
                                            is_field: h.is_field,
                                            secret: h.secret,
                                            had_text: h.had_text,
                                            initial_field: h.initial_field,
                                            rect: h.rect,
                                            el: None,
                                            reason: None,
                                        }),
                                        before,
                                        None,
                                        Some(h.rect),
                                    )
                                } else if let Some((looked, idx, rp)) =
                                    inspect_point(&uia, &point_req, hwnd, prog_pid, &app_name, (x, y), HOVER_READ_LIMIT)
                                {
                                    let r = rp.rect;
                                    (Some(rp), Some(looked.view), idx, Some(r))
                                } else {
                                    (None, None, None, None)
                                };

                            pending_click = Some(PendingClick {
                                at: (x, y),
                                app: app_name,
                                hwnd,
                                prog_pid,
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
                                el: None,
                                reason: Some(tr!("Pokaż cel jeszcze raz.", "Show the target again.").into()),
                            });
                            // If a field was clicked via hover cache, grab its live focused element now.
                            if pre.is_field && !pre.secret && pre.el.is_none() {
                                if let Ok(focused) = unsafe { uia.GetFocusedElementBuildCache(&point_req) } {
                                    let pwd = is_password_from_uia(
                                        unsafe { focused.CachedIsPassword() }.ok().map(|b| b.as_bool()),
                                    );
                                    if pwd {
                                        pre.secret = true;
                                    } else {
                                        pre.el = Some(focused);
                                    }
                                }
                            }
                            let mut to = None;
                            let mut quiet = false;
                            if !pre.is_field && !pre.secret && pre.target.is_some() {
                                std::thread::sleep(CLICK_SETTLE);
                                if let Some(before) = click.before_view.as_ref()
                                    && let Ok((after_looked, _)) = read_window_looked(
                                        click.hwnd,
                                        &click.app,
                                        click.prog_pid,
                                        HOVER_READ_LIMIT,
                                    )
                                {
                                    let after = after_looked.view;
                                    let seen = judge::seen(before, &after, click.before_index, &HashSet::new());
                                    quiet = !seen.effect && seen.dialog.is_none() && seen.problem.is_none();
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
                            let button_png = if !pre.is_field && !pre.secret && pre.target.is_some() {
                                click.rect.and_then(capture_button_crop)
                            } else {
                                None
                            };
                            if pre.is_field {
                                active_field = pre.el.take().map(|el| ActiveFieldHandle {
                                    app: click.app.clone(),
                                    el,
                                });
                            }
                            rec.on_click_resolved(
                                ClickOutcome {
                                    app: click.app.clone(),
                                    app_name: click.app,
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
                            let hwnd = unsafe { GetForegroundWindow() };
                            let Some((_, prog_pid, app_name)) = window_info(hwnd) else {
                                continue;
                            };
                            if rec.has_active_field() {
                                // Still in the same field: check IsPassword without reading Value!
                                if let Some(ref handle) = active_field {
                                    let pwd = is_password_from_uia(
                                        unsafe { handle.el.CurrentIsPassword() }.ok().map(|b| b.as_bool()),
                                    );
                                    if pwd {
                                        active_field = None;
                                        rec.on_typing(
                                            Some(FocusInfo {
                                                app: app_name.clone(),
                                                app_name,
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
                            }
                            if let Some((focus, handle)) =
                                inspect_focused_field(&uia, &point_req, hwnd, prog_pid, &app_name)
                            {
                                if active_field.is_none() {
                                    active_field = handle;
                                }
                                rec.on_typing(Some(focus), now);
                            }
                        }
                        RawEvent::KeyCombo(combo) => {
                            let hwnd = unsafe { GetForegroundWindow() };
                            let Some((_, prog_pid, app_name)) = window_info(hwnd) else {
                                flush_active_field(&mut rec, &mut active_field, now);
                                continue;
                            };
                            let leaves_field = matches!(combo.as_str(), "tab" | "shift+tab" | "return");
                            if leaves_field || rec.has_active_field() {
                                flush_active_field(&mut rec, &mut active_field, now);
                            }
                            let target = read_window_looked(hwnd, &app_name, prog_pid, HOVER_READ_LIMIT)
                                .ok()
                                .and_then(|(looked, _)| Target::of_keys(&looked));
                            let quiet = matches!(
                                combo.as_str(),
                                "ctrl+c" | "ctrl+a" | "tab" | "shift+tab"
                            );
                            rec.on_key_combo(combo, &app_name, &app_name, target, quiet, now);
                            emit_status(&app, &rec.status());
                        }
                    }
                }
                Err(RecvTimeoutError::Timeout) => {
                    if app.state::<crate::lock::Lock>().still_unlocked(epoch).is_err() {
                        let _ = finish_with(&mut rec, &mut active_field, StopReason::DeskLocked, started);
                        return;
                    }
                    if win_hand::locked() || win::require_own_desktop().is_err() {
                        let _ = finish_with(&mut rec, &mut active_field, StopReason::ScreenLocked, started);
                        return;
                    }
                    let now = started.elapsed();
                    if let Some(reason) = rec.check_timeout(now) {
                        let _ = finish_with(&mut rec, &mut active_field, reason, started);
                        return;
                    }
                    // Hover pre-read when the pointer slows down over a control (disappearing dialog race).
                    if let Some((x, y, moved_at, read_done)) = last_pointer.as_mut()
                        && !*read_done
                        && moved_at.elapsed() >= HOVER_DWELL
                    {
                        *read_done = true;
                        let (hx, hy) = (*x, *y);
                        if !point_in_desk((hx, hy))
                            && let Some(hwnd) = root_window_at((hx, hy))
                            && let Some((_, prog_pid, app_name)) = window_info(hwnd)
                            && let Some((_looked, _idx, rp)) = inspect_point(
                                &uia,
                                &point_req,
                                hwnd,
                                prog_pid,
                                &app_name,
                                (hx, hy),
                                HOVER_READ_LIMIT,
                            )
                        {
                            rec.on_hover(HoveredControl {
                                app: app_name.clone(),
                                app_name,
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
                    let _ = finish_with(&mut rec, &mut active_field, StopReason::Cancelled, started);
                    return;
                }
            }
        }
    }

    #[allow(dead_code)]
    fn _keep_wipe(s: &mut String) {
        wipe_string(s);
    }
}

#[cfg(target_os = "windows")]
pub(crate) use imp::{
    WinHands, current_status, start_win_recording, stop_recording_with_reason, stop_win_recording,
    take_pending_images,
};

// ---------------------------------------------------------------------------
// Platform-independent unit tests (run on macOS, Linux and Windows!)
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::screen::{
        frame::Rect,
        quick::judge::{Value, Window},
        replay::{record::RawEvent, target::Site},
        win_logic::{
            UIA_BUTTON, UIA_CHECKBOX, UIA_COMBOBOX, UIA_DATA_ITEM, UIA_HYPERLINK, UIA_LIST_ITEM,
            UIA_MENU_ITEM, UIA_RADIO_BUTTON, UIA_SPLIT_BUTTON, UIA_TAB_ITEM, UIA_TEXT,
        },
    };
    use std::sync::mpsc;

    fn raw_node(key: u64, control_type: i32, name: &str, x: f64, y: f64) -> RawUiaNode {
        RawUiaNode {
            key,
            control_type,
            name: name.into(),
            help: String::new(),
            id: String::new(),
            rect: Rect { x, y, w: 120.0, h: 32.0 },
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
    fn uia_role_mapping_and_site_resolution_separate_browsers_from_native_editors() {
        assert_eq!(win_control_role(UIA_BUTTON, false, false), Some("AXButton"));
        assert_eq!(win_control_role(UIA_SPLIT_BUTTON, false, false), Some("AXButton"));
        assert_eq!(win_control_role(UIA_HYPERLINK, false, false), Some("AXLink"));
        assert_eq!(win_control_role(UIA_MENU_ITEM, false, false), Some("AXMenuItem"));
        assert_eq!(win_control_role(UIA_CHECKBOX, false, false), Some("AXCheckBox"));
        assert_eq!(win_control_role(UIA_RADIO_BUTTON, false, false), Some("AXRadioButton"));
        assert_eq!(win_control_role(UIA_TAB_ITEM, false, false), Some("AXTab"));
        assert_eq!(win_control_role(UIA_EDIT, false, false), Some("AXTextField"));
        assert_eq!(win_control_role(UIA_EDIT, false, true), Some("AXTextField"));
        assert_eq!(win_control_role(UIA_COMBOBOX, false, false), Some("AXComboBox"));
        assert_eq!(win_control_role(UIA_DOCUMENT, false, false), Some("AXTextArea"));
        assert_eq!(win_control_role(UIA_DOCUMENT, true, false), Some("AXWebArea"));
        assert_eq!(win_control_role(UIA_LIST_ITEM, false, false), Some("AXRow"));
        assert_eq!(win_control_role(UIA_DATA_ITEM, false, false), Some("AXRow"));
        assert_eq!(win_control_role(UIA_TEXT, false, false), Some("AXStaticText"));

        // Windows 11 Notepad has an editable UIA_DOCUMENT (read_only == false): must resolve to Site::Nowhere, not Unknown!
        let mut notepad_doc = raw_node(1, UIA_DOCUMENT, "Edytor tekstu", 0.0, 0.0);
        notepad_doc.read_only = false;
        notepad_doc.text_value = Some("Notatka robocza".into());
        let (looked, texts) = replay_view_from_raw(10, "Bez tytułu — Notatnik".into(), false, "notepad", &[notepad_doc], true, &[]);
        assert_eq!(looked.site, Site::Nowhere);
        assert_eq!(looked.view.things[0].role, "AXTextArea");
        assert!(!looked.view.things[0].web, "native editor must not be marked web");
        assert_eq!(texts, vec![Some("Notatka robocza".into())]);

        // Edge with read-only Document carrying origin URL -> Site::At(origin) with path/query stripped.
        let mut web_doc = raw_node(2, UIA_DOCUMENT, "Bank", 0.0, 0.0);
        web_doc.read_only = true;
        web_doc.text_value = Some("https://bank.example/panel?tab=transfers".into());
        let mut btn = raw_node(3, UIA_BUTTON, "Eksportuj", 10.0, 40.0);
        btn.parent = Some(0);
        btn.id = "exportBtn".into();
        let (web_looked, _) = replay_view_from_raw(20, "Bank — Edge".into(), false, "msedge", &[web_doc.clone(), btn.clone()], true, &[]);
        assert_eq!(web_looked.site, Site::At("https://bank.example".into()));
        assert_eq!(web_looked.view.things[0].role, "AXWebArea");
        assert!(web_looked.view.things[1].web);
        assert_eq!(web_looked.view.things[1].id, "exportBtn");
        assert!(is_interactive_thing(&web_looked.view.things[1]));

        // Browser without URL fails closed to Site::Unknown.
        web_doc.text_value = None;
        let (unknown_looked, _) = replay_view_from_raw(21, "Edge".into(), false, "chrome", &[web_doc, btn], true, &[]);
        assert_eq!(unknown_looked.site, Site::Unknown);
    }

    #[test]
    fn is_password_fails_closed_and_hides_secret_values_in_replay_view() {
        // Rule 3: missing/unreadable IsPassword property defaults to true (password!).
        assert!(is_password_from_uia(None));
        assert!(is_password_from_uia(Some(true)));
        assert!(!is_password_from_uia(Some(false)));

        // Rule 4: password/PIN/CVV/SMS/token field names are treated as secrets even when IsPassword == false.
        assert!(is_secret_control(true, true, &["Login".into()]));
        assert!(is_secret_control(false, true, &["Hasło".into()]));
        assert!(is_secret_control(false, true, &["Kod z SMS".into()]));
        assert!(is_secret_control(false, true, &["CVV".into()]));
        assert!(!is_secret_control(false, true, &["Miesiąc".into()]));
        assert!(!is_secret_control(false, false, &["Zmień hasło".into()]));

        // Password field text MUST NEVER enter either `View` or parallel `texts`.
        let mut pwd = raw_node(1, UIA_EDIT, "Hasło", 0.0, 0.0);
        pwd.password = true;
        pwd.text_value = Some("SuperTajneHaslo!".into());

        let mut pin = raw_node(2, UIA_EDIT, "Kod PIN", 0.0, 40.0);
        pin.password = false;
        pin.text_value = Some("9876".into());

        let mut ok_field = raw_node(3, UIA_EDIT, "Miesiąc", 0.0, 80.0);
        ok_field.text_value = Some("styczeń 2027".into());

        let (looked, texts) = replay_view_from_raw(1, "Logowanie".into(), false, "enova365", &[pwd, pin, ok_field], true, &[]);
        assert!(looked.view.things[0].secure);
        assert_eq!(looked.view.things[0].value, Value::None);
        assert_eq!(texts[0], None, "IsPassword field text must never be exposed");
        assert_eq!(texts[1], None, "PIN-named field text must never be exposed");
        assert_eq!(texts[2].as_deref(), Some("styczeń 2027"));
    }

    #[test]
    fn hook_queue_never_blocks_when_full_or_stopped_and_filters_injected_events() {
        let (tx, rx) = mpsc::sync_channel::<RawEvent>(2);
        let stopping = Arc::new(AtomicBool::new(false));
        let queue = HookQueue::new(tx, stopping);

        assert!(queue.try_push(RawEvent::MouseDown { x: 10.0, y: 20.0 }));
        assert!(queue.try_push(RawEvent::MouseUp { x: 10.0, y: 20.0 }));
        // Channel capacity is 2: third push MUST return false immediately without blocking the Win32 hook!
        assert!(!queue.try_push(RawEvent::PointerMoved { x: 11.0, y: 21.0 }));

        assert_eq!(rx.try_recv().unwrap(), RawEvent::MouseDown { x: 10.0, y: 20.0 });
        assert_eq!(rx.try_recv().unwrap(), RawEvent::MouseUp { x: 10.0, y: 20.0 });

        // Once stopped, all subsequent pushes drop immediately.
        queue.stop();
        assert!(!queue.try_push(RawEvent::TypingActivity));
        assert!(rx.try_recv().is_err());

        // Injected events and Desk's own LIVE_EVENT_TAG are rejected.
        let tag = crate::computer::LIVE_EVENT_TAG as usize;
        assert!(is_physical_hook_event(0, 0x1 | 0x2, 0, tag));
        assert!(!is_physical_hook_event(0x1, 0x1 | 0x2, 0, tag), "injected flag must be rejected");
        assert!(!is_physical_hook_event(0x2, 0x1 | 0x2, 0, tag), "lower-IL injected flag must be rejected");
        assert!(!is_physical_hook_event(0, 0x1 | 0x2, tag, tag), "Desk own LIVE_EVENT_TAG must be rejected");
    }

    #[test]
    fn filters_desk_own_windows_elevated_uac_and_forbidden_apps() {
        let own_pid = 4242;
        // Desk's own window or frame PID -> skipped.
        assert!(is_desk_or_forbidden_window(own_pid, own_pid, own_pid, "desk", false));
        assert!(is_desk_or_forbidden_window(own_pid, own_pid, 9999, "notepad", false));
        assert!(is_desk_or_forbidden_window(own_pid, 9999, own_pid, "notepad", false));
        assert!(is_desk_or_forbidden_window(own_pid, 0, 9999, "notepad", false));
        // Elevated / UAC administrator window -> skipped.
        assert!(is_desk_or_forbidden_window(own_pid, 1000, 1000, "notepad", true));
        // Password managers, terminals, consent/lock UI, Desk name -> skipped.
        for forbidden in [
            "1Password",
            "Bitwarden",
            "KeePassXC",
            "CredentialUIBroker",
            "consent",
            "LogonUI",
            "WindowsTerminal",
            "powershell",
            "cmd",
            "SystemSettings",
            "desk",
            "Desk 2",
            "",
        ] {
            assert!(
                is_desk_or_forbidden_window(own_pid, 1000, 1000, forbidden, false),
                "must filter {forbidden}"
            );
        }
        // Normal user apps -> allowed.
        for allowed in ["notepad", "excel", "msedge", "chrome", "enova365", "WINWORD"] {
            assert!(
                !is_desk_or_forbidden_window(own_pid, 1000, 1000, allowed, false),
                "must allow {allowed}"
            );
        }
    }

    #[test]
    fn win_key_classifier_drops_chars_and_polish_altgr_diacritics_immediately() {
        // Plain letters, digits, Shift+letter, space, backspace, delete -> TypingActivity (zero payload!).
        assert_eq!(classify_win_key(0x41, false, false, false, false, false), KeyAction::TypingActivity); // a
        assert_eq!(classify_win_key(0x41, false, false, false, true, false), KeyAction::TypingActivity);  // A
        assert_eq!(classify_win_key(0x31, false, false, false, false, false), KeyAction::TypingActivity); // 1
        assert_eq!(classify_win_key(0x20, false, false, false, false, false), KeyAction::TypingActivity); // space
        assert_eq!(classify_win_key(0x08, false, false, false, false, false), KeyAction::TypingActivity); // backspace
        assert_eq!(classify_win_key(0x2E, false, false, false, false, false), KeyAction::TypingActivity); // delete
        // Polish diacritics on Windows use AltGr (Right Alt, which Windows pairs with Left Ctrl):
        // MUST drop as TypingActivity, NEVER record as ctrl+alt+a / ctrl+alt+e!
        assert_eq!(classify_win_key(0x41, false, false, true, false, false), KeyAction::TypingActivity);  // AltGr+a = ą
        assert_eq!(classify_win_key(0x45, true, true, true, false, false), KeyAction::TypingActivity);    // AltGr+e = ę
        assert_eq!(classify_win_key(0x4C, false, false, true, true, false), KeyAction::TypingActivity);   // AltGr+Shift+l = Ł
        // Bare modifiers, Escape, and Win-key OS shortcuts are ignored.
        assert_eq!(classify_win_key(0x10, false, false, false, true, false), KeyAction::Ignored);         // Shift
        assert_eq!(classify_win_key(0x11, true, false, false, false, false), KeyAction::Ignored);         // Ctrl
        assert_eq!(classify_win_key(0x1B, false, false, false, false, false), KeyAction::Ignored);        // Escape
        assert_eq!(classify_win_key(0x4C, false, false, false, false, true), KeyAction::Ignored);         // Win+L
        // Shortcuts and navigation/submit keys pass cleanly.
        assert_eq!(classify_win_key(0x43, true, false, false, false, false), KeyAction::Combo("ctrl+c".into()));
        assert_eq!(classify_win_key(0x56, true, false, false, false, false), KeyAction::Combo("ctrl+v".into()));
        assert_eq!(classify_win_key(0x54, true, false, false, true, false), KeyAction::Combo("ctrl+shift+t".into()));
        assert_eq!(classify_win_key(0x0D, false, false, false, false, false), KeyAction::Combo("return".into()));
        assert_eq!(classify_win_key(0x09, false, false, false, true, false), KeyAction::Combo("shift+tab".into()));
        assert_eq!(classify_win_key(0x28, false, false, false, false, false), KeyAction::Combo("down".into()));
    }

    #[test]
    fn key_risk_uses_pc_ctrl_mapping_and_detects_risky_return() {
        let mut view = View {
            windows: vec![Window { key: 1, title: "Wiadomość".into(), modal: false }],
            things: vec![Thing {
                key: 10,
                role: "AXButton".into(),
                subrole: String::new(),
                names: vec!["Wyślij".into()],
                id: String::new(),
                value: Value::None,
                rect: Rect { x: 0.0, y: 0.0, w: 80.0, h: 28.0 },
                enabled: true,
                secure: false,
                window: 0,
                parent: None,
                web: false,
            }],
            focused: Some(0),
            complete: true,
        };
        assert_eq!(assess_win_key_risk(&view, "return").unwrap(), Some((Kind::Send, "Wyślij".into())));
        // Ctrl+Return in a text area also triggers Send risk (same as Cmd+Return on macOS).
        view.things[0].role = "AXTextArea".into();
        view.things[0].names = vec!["Treść".into()];
        assert!(matches!(assess_win_key_risk(&view, "ctrl+return").unwrap(), Some((Kind::Send, _))));
        assert_eq!(assess_win_key_risk(&view, "ctrl+c").unwrap(), None);
    }
}
