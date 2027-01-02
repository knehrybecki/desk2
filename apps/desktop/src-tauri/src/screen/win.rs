//! Windows screen backend: UI Automation (`IUIAutomationCacheRequest`) for
//! reading controls and invoking patterns, plus Win32 `SendInput` for mouse
//! clicks and Unicode keyboard input across multi-monitor DPI layouts.
use super::{
    Activity, Button, Capabilities, Element, Front, Permissions, Snapshot,
    capture::{self, Capture},
    frame::{self, Rect},
    input_target::still_there,
    keys,
    platform::{Check, ScreenPlatform, WindowRead},
    programs,
    win_logic::{
        RawUiaNode, allowed_win_pid, bgra_to_rgba, build_view, check_password, crop_rect_within,
        lying, map_uia_role, refuse_elevated, resolve_win_app_alias, to_virtual_abs, win_vk,
    },
};
use std::{
    collections::VecDeque,
    ffi::c_void,
    hash::{DefaultHasher, Hash, Hasher},
    mem::size_of,
    path::Path,
    thread::sleep,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};
use windows::Win32::{
    Foundation::{CloseHandle, HANDLE, HWND, LPARAM, POINT, RECT, RPC_E_CHANGED_MODE, S_FALSE, S_OK, WPARAM},
    Graphics::Dwm::{DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS, DwmGetWindowAttribute},
    Graphics::Gdi::{
        BI_RGB, BITMAPINFO, BITMAPINFOHEADER, BitBlt, CreateCompatibleDC, CreateDIBSection,
        DIB_RGB_COLORS, DeleteDC, DeleteObject, EnumDisplayMonitors, GdiFlush, GetDC,
        GetMonitorInfoW, HBITMAP, HDC, HGDIOBJ, HMONITOR, MONITORINFO, ReleaseDC, SRCCOPY,
        SelectObject,
    },
    Security::{GetTokenInformation, TOKEN_ELEVATION, TOKEN_QUERY, TokenElevation},
    Storage::Xps::{PRINT_WINDOW_FLAGS, PrintWindow},
    System::{
        Com::{CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoUninitialize},
        StationsAndDesktops::{CloseDesktop, DESKTOP_CONTROL_FLAGS, DESKTOP_READOBJECTS, OpenInputDesktop},
        SystemInformation::GetTickCount,
        Threading::{
            AttachThreadInput, GetCurrentThreadId, OpenProcess, OpenProcessToken, PROCESS_NAME_WIN32,
            PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
        },
    },
    UI::{
        Accessibility::{
            CUIAutomation8, IUIAutomation, IUIAutomation2, IUIAutomationCacheRequest, IUIAutomationElement,
            IUIAutomationExpandCollapsePattern, IUIAutomationInvokePattern, IUIAutomationScrollPattern, IUIAutomationSelectionItemPattern,
            IUIAutomationTogglePattern, IUIAutomationValuePattern, ToggleState_Indeterminate,
            ToggleState_On, TreeScope_Element, TreeScope_Subtree, UIA_AutomationIdPropertyId, UIA_BoundingRectanglePropertyId,
            UIA_ControlTypePropertyId, UIA_ExpandCollapsePatternId, UIA_HasKeyboardFocusPropertyId, UIA_HelpTextPropertyId,
            UIA_InvokePatternId, UIA_IsControlElementPropertyId, UIA_IsEnabledPropertyId,
            UIA_IsOffscreenPropertyId, UIA_IsPasswordPropertyId, UIA_NamePropertyId,
            UIA_ProcessIdPropertyId, UIA_ScrollHorizontallyScrollablePropertyId,
            UIA_ScrollPatternId, UIA_ScrollVerticallyScrollablePropertyId,
            UIA_SelectionItemIsSelectedPropertyId,
            UIA_SelectionItemPatternId, UIA_TogglePatternId, UIA_ToggleToggleStatePropertyId,
            UIA_ValuePatternId, UIA_ValueIsReadOnlyPropertyId, UIA_ValueValuePropertyId,
        },
        Input::KeyboardAndMouse::{
            GetAsyncKeyState, GetKeyState, GetKeyboardLayout, GetLastInputInfo, HKL, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE,
            KEYBDINPUT, KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE, LASTINPUTINFO, MAPVK_VK_TO_VSC, MOUSEEVENTF_ABSOLUTE,
            MOUSEEVENTF_HWHEEL, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MOVE,
            MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_VIRTUALDESK, MOUSEEVENTF_WHEEL,
            MOUSEINPUT, MapVirtualKeyExW, SendInput, ToUnicodeEx, VIRTUAL_KEY, VK_CAPITAL,
            VK_LBUTTON, VK_LCONTROL, VK_LMENU, VK_LSHIFT, VK_MBUTTON, VK_RBUTTON, VkKeyScanExW,
        },
        Shell::ShellExecuteW,
        WindowsAndMessaging::{
            EnumChildWindows, EnumWindows, GA_ROOT, GWL_EXSTYLE, GetAncestor, GetClassNameW, GetCursorPos,
            GetForegroundWindow, GetSystemMetrics, GetWindowLongW, GetWindowRect, GetWindowTextLengthW, GetWindowTextW,
            GetWindowThreadProcessId, IsIconic, IsWindowVisible,
            SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_SWAPBUTTON, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
            SMTO_ABORTIFHUNG, SW_SHOWNORMAL, SendMessageTimeoutW, SetForegroundWindow, WM_NULL, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WindowFromPoint,
        },
    },
};
use windows::core::{BOOL, HSTRING, Interface, PWSTR, w};

pub(crate) struct WindowsPlatform;
pub(crate) static WINDOWS: WindowsPlatform = WindowsPlatform;

const MAX_NODES: usize = 6000;
const MAX_AX_ELEMENTS: usize = 150;
const MAX_TYPED: usize = 2000;
const STEPS: u32 = 12;
const STEP: Duration = Duration::from_millis(14);
const ARRIVED: Duration = Duration::from_millis(40);
const HELD: Duration = Duration::from_millis(30);
const BETWEEN_CLICKS: Duration = Duration::from_millis(60);
const MOVES_ON: Duration = Duration::from_millis(150);
const FOCUS_LIMIT: Duration = Duration::from_millis(700);
const PRESS_LIMIT: Duration = Duration::from_millis(1500);
/// How long a window may take to come to the front, and its caret to come back.
const FORWARD_LIMIT: Duration = Duration::from_millis(800);
/// How long a key stays down, and the pause after it. When the computer is busy, Notepad of Windows 11 loses keys that go
/// up in the moment they went down.
const BETWEEN_KEYS: Duration = Duration::from_millis(8);
/// In milliseconds.
const TAKES_KEYS: u32 = 300;
/// A character that no key gives. Notepad of Windows 11 keeps only the last of those that wait for it.
const BETWEEN_PACKETS: Duration = Duration::from_millis(80);
const HELD_KEYS: Duration = Duration::from_millis(1500);
const SETTLES: Duration = Duration::from_millis(150);

fn taken() -> String {
    tr!(
        "Mysz się poruszyła, więc nic nie kliknięto.",
        "The mouse moved, so nothing was clicked."
    )
    .into()
}

/// RAII guard for COM initialization on worker threads.
pub(crate) struct ComGuard(bool);
impl ComGuard {
    pub(crate) fn init() -> Result<Self, String> {
        let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        if hr == S_OK || hr == S_FALSE {
            Ok(Self(true))
        } else if hr == RPC_E_CHANGED_MODE {
            Ok(Self(false))
        } else {
            Err(format!("COM initialization failed: {hr:?}"))
        }
    }
}
impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.0 {
            unsafe { CoUninitialize() };
        }
    }
}

/// `limit`: how long a program may take to answer. By itself UI Automation waits 20 seconds for one that hangs.
pub(crate) fn create_uia(limit: Duration) -> Result<IUIAutomation, String> {
    let gone = |e: windows::core::Error| format!("UI Automation unavailable: {e}");
    let uia: IUIAutomation2 = unsafe { CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER) }.map_err(gone)?;
    let ms = limit.as_millis() as u32;
    unsafe {
        uia.SetConnectionTimeout(ms).map_err(gone)?;
        uia.SetTransactionTimeout(ms).map_err(gone)?;
    }
    uia.cast().map_err(gone)
}

pub(crate) fn window_title(hwnd: HWND) -> String {
    let len = unsafe { GetWindowTextLengthW(hwnd) };
    if len <= 0 {
        return String::new();
    }
    let mut buf = vec![0u16; (len as usize) + 1];
    let got = unsafe { GetWindowTextW(hwnd, &mut buf) };
    if got <= 0 {
        return String::new();
    }
    String::from_utf16_lossy(&buf[..got as usize])
}

pub(crate) fn window_pid(hwnd: HWND) -> u32 {
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    pid
}

pub(crate) fn process_name(pid: u32) -> String {
    let Ok(handle) = (unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }) else {
        return String::new();
    };
    let mut buf = vec![0u16; 1024];
    let mut size = buf.len() as u32;
    let ok = unsafe {
        QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut size)
    }
    .is_ok();
    let _ = unsafe { CloseHandle(handle) };
    if !ok || size == 0 {
        return String::new();
    }
    let full = String::from_utf16_lossy(&buf[..size as usize]);
    Path::new(&full)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string()
}

pub(super) fn is_handle_elevated(process: HANDLE) -> Option<bool> {
    let mut token = HANDLE::default();
    if unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) }.is_err() {
        return None;
    }
    let mut elev = TOKEN_ELEVATION::default();
    let mut ret_len = 0u32;
    let ok = unsafe {
        GetTokenInformation(
            token,
            TokenElevation,
            Some((&mut elev as *mut TOKEN_ELEVATION).cast::<c_void>()),
            size_of::<TOKEN_ELEVATION>() as u32,
            &mut ret_len,
        )
    }
    .is_ok();
    let _ = unsafe { CloseHandle(token) };
    ok.then_some(elev.TokenIsElevated != 0)
}

pub(crate) fn target_is_elevated(pid: u32) -> bool {
    let Ok(handle) = (unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }) else {
        // Access denied when opening a running process token indicates an elevated/protected target.
        return true;
    };
    let elevated = is_handle_elevated(handle).unwrap_or(true);
    let _ = unsafe { CloseHandle(handle) };
    elevated
}

struct Hosted {
    frame: u32,
    found: u32,
}
unsafe extern "system" fn find_hosted(hwnd: HWND, data: LPARAM) -> BOOL {
    // SAFETY: `program_pid` passes its own `Hosted`, alive for the whole call.
    let hosted = unsafe { &mut *(data.0 as *mut Hosted) };
    let pid = window_pid(hwnd);
    if pid != 0 && pid != hosted.frame {
        hosted.found = pid;
        return BOOL(0);
    }
    BOOL(1)
}

/// The program behind a window. A Store application, such as Settings, stands in a frame of another process.
pub(crate) fn program_pid(hwnd: HWND) -> u32 {
    let pid = window_pid(hwnd);
    if !process_name(pid).eq_ignore_ascii_case("ApplicationFrameHost") {
        return pid;
    }
    let mut hosted = Hosted { frame: pid, found: 0 };
    let _ = unsafe { EnumChildWindows(Some(hwnd), Some(find_hosted), LPARAM((&raw mut hosted) as isize)) };
    if hosted.found == 0 { pid } else { hosted.found }
}

/// The lock screen and the question of UAC stand on a desktop of their own, which no program of the person may open.
pub(crate) fn require_own_desktop() -> Result<(), String> {
    let desktop = unsafe { OpenInputDesktop(DESKTOP_CONTROL_FLAGS(0), false, DESKTOP_READOBJECTS) }.map_err(|_| -> String {
        tr!(
            "Ekran jest zablokowany albo Windows pyta o zgodę administratora. Desk nic nie wykonał.",
            "The screen is locked, or Windows asks for the consent of an administrator. Desk did nothing."
        )
        .into()
    })?;
    let _ = unsafe { CloseDesktop(desktop) };
    Ok(())
}

/// The process of a window that Desk may touch, and the name of its program.
pub(crate) fn verify_window(hwnd: HWND) -> Result<(u32, String), String> {
    require_own_desktop()?;
    let pid = allowed_win_pid(std::process::id(), window_pid(hwnd))?;
    let program = program_pid(hwnd);
    refuse_elevated(target_is_elevated(program))?;
    let name = process_name(program);
    programs::may_touch(&name)?;
    Ok((pid, name))
}

pub(crate) fn hwnd_id(hwnd: HWND) -> i64 {
    hwnd.0 as isize as i64
}

fn foreground_window() -> Result<(HWND, u32), String> {
    let hwnd = unsafe { GetForegroundWindow() };
    if hwnd.0.is_null() {
        return Err(tr!(
            "Nie można ustalić aktywnego okna. Nic nie wykonano.",
            "Cannot determine the active window. Nothing was done."
        )
        .into());
    }
    let (pid, _) = verify_window(hwnd)?;
    Ok((hwnd, pid))
}

pub(crate) fn is_ours(hwnd: HWND) -> bool {
    !hwnd.0.is_null() && window_pid(hwnd) == std::process::id()
}

struct Under {
    /// Desk's window in front, until the list has come to it.
    above: Option<HWND>,
    found: Option<HWND>,
}
unsafe extern "system" fn find_under(hwnd: HWND, data: LPARAM) -> BOOL {
    // SAFETY: `under` passes its own `Under`, alive for the whole call.
    let under = unsafe { &mut *(data.0 as *mut Under) };
    if let Some(above) = under.above {
        if above == hwnd {
            under.above = None;
        }
        return BOOL(1);
    }
    if is_ours(hwnd) || !could_be_in_front(hwnd) {
        return BOOL(1);
    }
    under.found = Some(hwnd);
    BOOL(0)
}

/// A window that a person works in: seen, and not a palette, a hidden Store application or the desktop with its bar.
pub(crate) fn could_be_in_front(hwnd: HWND) -> bool {
    if !unsafe { IsWindowVisible(hwnd) }.as_bool() || unsafe { IsIconic(hwnd) }.as_bool() || window_title(hwnd).is_empty() {
        return false;
    }
    let style = unsafe { GetWindowLongW(hwnd, GWL_EXSTYLE) } as u32;
    if style & (WS_EX_TOOLWINDOW.0 | WS_EX_NOACTIVATE.0) != 0 {
        return false;
    }
    let mut cloaked = 0u32;
    let told = unsafe { DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, (&raw mut cloaked).cast(), size_of::<u32>() as u32) };
    if told.is_ok() && cloaked != 0 {
        return false;
    }
    let mut class = [0u16; 64];
    let len = unsafe { GetClassNameW(hwnd, &mut class) }.max(0) as usize;
    !matches!(String::from_utf16_lossy(&class[..len]).as_str(), "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd")
}

/// The window right under Desk's window in front: the one the person has come from.
fn under(desk: HWND) -> Option<HWND> {
    let mut under = Under { above: Some(desk), found: None };
    let _ = unsafe { EnumWindows(Some(find_under), LPARAM((&raw mut under) as isize)) };
    under.found
}

/// Windows lets a program take the front only when the last input was its own. An empty movement of the mouse is enough;
/// without it the window library taps Alt, which opens the menu of the program that the person works in.
pub(super) fn may_take_front() {
    let _ = send_inputs(&[mouse_input(0, 0, Default::default())]);
}

pub(crate) fn receiver_at(at: (f64, f64)) -> Result<(i32, i64), String> {
    let pt = POINT {
        x: at.0.round() as i32,
        y: at.1.round() as i32,
    };
    let hit = unsafe { WindowFromPoint(pt) };
    if hit.0.is_null() {
        return Err(tr!(
            "Nie można ustalić okna docelowego. Nic nie wykonano.",
            "Cannot determine the target window. Nothing was done."
        )
        .into());
    }
    let root = unsafe { GetAncestor(hit, GA_ROOT) };
    let hwnd = if root.0.is_null() { hit } else { root };
    let (pid, _) = verify_window(hwnd)?;
    Ok((pid as i32, hwnd_id(hwnd)))
}

pub(super) fn cursor_pos() -> Result<(f64, f64), String> {
    let mut pt = POINT::default();
    unsafe { GetCursorPos(&mut pt) }.map_err(|e| format!("GetCursorPos failed: {e}"))?;
    Ok((f64::from(pt.x), f64::from(pt.y)))
}

fn virtual_metrics() -> ((i32, i32), (i32, i32)) {
    unsafe {
        (
            (GetSystemMetrics(SM_XVIRTUALSCREEN), GetSystemMetrics(SM_YVIRTUALSCREEN)),
            (GetSystemMetrics(SM_CXVIRTUALSCREEN), GetSystemMetrics(SM_CYVIRTUALSCREEN)),
        )
    }
}

unsafe extern "system" fn collect_monitor(
    hmon: HMONITOR,
    _hdc: HDC,
    _clip: *mut RECT,
    data: LPARAM,
) -> BOOL {
    let list = unsafe { &mut *(data.0 as *mut Vec<Rect>) };
    let mut info = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    if unsafe { GetMonitorInfoW(hmon, &mut info) }.as_bool() {
        let r = info.rcMonitor;
        list.push(Rect {
            x: f64::from(r.left),
            y: f64::from(r.top),
            w: f64::from(r.right - r.left),
            h: f64::from(r.bottom - r.top),
        });
    }
    BOOL(1)
}

pub(crate) fn displays() -> Vec<Rect> {
    let mut list = Vec::new();
    let ptr = (&mut list as *mut Vec<Rect>) as isize;
    let _ = unsafe { EnumDisplayMonitors(None, None, Some(collect_monitor), LPARAM(ptr)) };
    if list.is_empty() {
        let ((vx, vy), (vw, vh)) = virtual_metrics();
        if vw > 0 && vh > 0 {
            list.push(Rect {
                x: f64::from(vx),
                y: f64::from(vy),
                w: f64::from(vw),
                h: f64::from(vh),
            });
        }
    }
    list
}

pub(super) fn send_inputs(inputs: &[INPUT]) -> Result<(), String> {
    if inputs.is_empty() {
        return Ok(());
    }
    let sent = unsafe { SendInput(inputs, size_of::<INPUT>() as i32) };
    if sent as usize != inputs.len() {
        return Err(tr!(
            "Windows zablokował wysłanie zdarzenia wejścia (możliwe okno administratora).",
            "Windows blocked the input event (possibly an elevated administrator window)."
        )
        .into());
    }
    Ok(())
}

/// One step of the wheel: `delta` above zero is away from the person, or to the right.
pub(super) fn wheel_input(horizontal: bool, delta: i32) -> INPUT {
    let mut input = mouse_input(0, 0, if horizontal { MOUSEEVENTF_HWHEEL } else { MOUSEEVENTF_WHEEL });
    input.Anonymous.mi.mouseData = delta as u32;
    input
}

pub(super) fn mouse_input(dx: i32, dy: i32, flags: windows::Win32::UI::Input::KeyboardAndMouse::MOUSE_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx,
                dy,
                mouseData: 0,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: crate::computer::LIVE_EVENT_TAG as usize,
            },
        },
    }
}

fn key_input(vk: VIRTUAL_KEY, scan: u16, flags: windows::Win32::UI::Input::KeyboardAndMouse::KEYBD_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: vk,
                wScan: scan,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: crate::computer::LIVE_EVENT_TAG as usize,
            },
        },
    }
}

/// The two halves of a key: what goes down, and what goes up after `BETWEEN_KEYS`.
type Stroke = (Vec<INPUT>, Vec<INPUT>);

fn tap(vk: VIRTUAL_KEY) -> Stroke {
    (vec![key_input(vk, 0, Default::default())], vec![key_input(vk, 0, KEYEVENTF_KEYUP)])
}

/// Whatever went down goes up, also when only a part of it could be sent.
fn stroke((down, up): &Stroke) -> Result<(), String> {
    let pressed = send_inputs(down);
    sleep(BETWEEN_KEYS);
    let released = send_inputs(up).or_else(|_| send_inputs(up));
    sleep(BETWEEN_KEYS);
    pressed.and(released)
}

/// The keys of the person's layout that give a character, as if they typed it themselves.
pub(super) struct Layout {
    keys: HKL,
    caps: bool,
}
impl Layout {
    /// Of the thread that owns the window.
    pub(super) fn of(hwnd: HWND) -> Self {
        let thread = unsafe { GetWindowThreadProcessId(hwnd, None) };
        let own = unsafe { GetCurrentThreadId() };
        // Whether Caps Lock is on is known only together with a thread that gets the keys.
        let together = thread != own && unsafe { AttachThreadInput(own, thread, true) }.as_bool();
        let caps = unsafe { GetKeyState(i32::from(VK_CAPITAL.0)) } & 1 != 0;
        if together {
            let _ = unsafe { AttachThreadInput(own, thread, false) };
        }
        Self { keys: unsafe { GetKeyboardLayout(thread) }, caps }
    }

    /// What this key writes, with Shift or without. None for nothing, for more than one character and for a dead key,
    /// which would wait for the next one.
    fn writes(&self, vk: u16, scan: u16, shift: bool) -> Option<u16> {
        let mut state = [0u8; 256];
        for code in [0x10, 0xA0] {
            state[code] = if shift { 0x80 } else { 0 };
        }
        state[usize::from(VK_CAPITAL.0)] = u8::from(self.caps);
        let mut out = [0u16; 8];
        // Bit 2: the state of the keyboard stays as it is.
        let count = unsafe { ToUnicodeEx(u32::from(vk), u32::from(scan), &state, &mut out, 0x4, Some(self.keys)) };
        (count == 1).then_some(out[0])
    }

    fn keys_for(&self, unit: u16) -> Option<Stroke> {
        let found = unsafe { VkKeyScanExW(unit, self.keys) };
        if found == -1 {
            return None;
        }
        let vk = (found & 0xFF) as u16;
        let with = found >> 8;
        // Never Ctrl or Alt, not even together as AltGr: a busy Notepad has taken a Polish letter for Ctrl with that key
        // and opened "Save as". Ctrl+A and the next letter would erase the person's text.
        if with & !1 != 0 {
            return None;
        }
        let scan = unsafe { MapVirtualKeyExW(u32::from(vk), MAPVK_VK_TO_VSC, Some(self.keys)) } as u16;
        // With Caps Lock on, a letter needs Shift the other way round.
        let shift = [with & 1 != 0, with & 1 == 0].into_iter().find(|&shift| self.writes(vk, scan, shift) == Some(unit))?;
        let mut down = vec![key_input(VIRTUAL_KEY(vk), scan, Default::default())];
        let mut up = vec![key_input(VIRTUAL_KEY(vk), scan, KEYEVENTF_KEYUP)];
        if shift {
            down.insert(0, key_input(VK_LSHIFT, 0x2A, Default::default()));
            up.push(key_input(VK_LSHIFT, 0x2A, KEYEVENTF_KEYUP));
        }
        Some((down, up))
    }
}

/// With a Ctrl, Alt, Shift or Windows key in the person's hand a letter would be a shortcut.
fn wait_for_free_keys() -> Result<(), String> {
    let held = || [0x10, 0x11, 0x12, 0x5B, 0x5C].into_iter().any(|vk| unsafe { GetAsyncKeyState(vk) } < 0);
    let until = Instant::now() + HELD_KEYS;
    while held() {
        if Instant::now() > until {
            return Err(tr!("Trzymasz Ctrl, Alt, Shift albo klawisz Windows, więc Desk nie pisze.", "You hold Ctrl, Alt, Shift or the Windows key, so Desk does not type.").into());
        }
        sleep(BETWEEN_KEYS);
    }
    Ok(())
}

fn other(button: Button) -> Button {
    match button {
        Button::Left => Button::Right,
        Button::Right => Button::Left,
    }
}

pub(super) fn put_pointer(at: (f64, f64)) -> Result<(), String> {
    let (origin, size) = virtual_metrics();
    let (dx, dy) = to_virtual_abs(at.0, at.1, origin, size)?;
    let input = mouse_input(dx, dy, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK);
    send_inputs(&[input])
}

fn glide(to: (f64, f64), check: Check) -> Result<(), String> {
    let screens = displays();
    let mut placed = cursor_pos()?;
    for step in frame::path(placed, to, STEPS, &screens) {
        check()?;
        if frame::moved_away(placed, cursor_pos()?) {
            return Err(taken());
        }
        put_pointer(step)?;
        placed = step;
        sleep(STEP);
    }
    sleep(ARRIVED);
    Ok(())
}

fn build_subtree_cache(uia: &IUIAutomation) -> Result<IUIAutomationCacheRequest, String> {
    let req = unsafe { uia.CreateCacheRequest() }.map_err(|e| format!("CreateCacheRequest: {e}"))?;
    unsafe {
        let cond = uia.CreateTrueCondition().map_err(|e| format!("CreateTrueCondition: {e}"))?;
        req.SetTreeFilter(&cond).map_err(|e| format!("SetTreeFilter: {e}"))?;
        req.SetTreeScope(TreeScope_Subtree).map_err(|e| format!("SetTreeScope: {e}"))?;
        for prop in [
            UIA_ControlTypePropertyId,
            UIA_NamePropertyId,
            UIA_HelpTextPropertyId,
            UIA_AutomationIdPropertyId,
            UIA_BoundingRectanglePropertyId,
            UIA_IsEnabledPropertyId,
            UIA_IsPasswordPropertyId,
            UIA_IsOffscreenPropertyId,
            UIA_HasKeyboardFocusPropertyId,
            UIA_ProcessIdPropertyId,
            UIA_IsControlElementPropertyId,
            UIA_ValueValuePropertyId,
            UIA_ValueIsReadOnlyPropertyId,
            UIA_ToggleToggleStatePropertyId,
            UIA_SelectionItemIsSelectedPropertyId,
            UIA_ScrollVerticallyScrollablePropertyId,
            UIA_ScrollHorizontallyScrollablePropertyId,
        ] {
            let _ = req.AddProperty(prop);
        }
        for pat in [
            UIA_ValuePatternId,
            UIA_TogglePatternId,
            UIA_SelectionItemPatternId,
            UIA_InvokePatternId,
            UIA_ExpandCollapsePatternId,
            UIA_ScrollPatternId,
        ] {
            // Without one of them a button could pass for a plain picture.
            req.AddPattern(pat).map_err(|e| format!("AddPattern: {e}"))?;
        }
    }
    Ok(req)
}

/// Without its place in the tree, so that `invoke_control` can tell that the element under the point is the one that was meant.
pub(super) fn element_key(control_type: i32, name: &str, rect: &Rect) -> u64 {
    let mut h = DefaultHasher::new();
    control_type.hash(&mut h);
    name.hash(&mut h);
    (rect.x.round() as i64).hash(&mut h);
    (rect.y.round() as i64).hash(&mut h);
    (rect.w.round() as i64, rect.h.round() as i64).hash(&mut h);
    h.finish()
}

/// The kind, the name and the place of an element, from its cache.
fn identity(el: &IUIAutomationElement) -> (i32, String, Rect) {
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

/// Windows answered well, and there is nothing: a null pointer.
fn is_nothing(e: &windows::core::Error) -> bool {
    e.code().is_ok()
}

fn extract_node(el: &IUIAutomationElement, parent: Option<usize>) -> RawUiaNode {
    let (control_type, name, rect) = identity(el);
    let help = unsafe { el.CachedHelpText() }.map(|b| b.to_string()).unwrap_or_default();
    let id = unsafe { el.CachedAutomationId() }.map(|b| b.to_string()).unwrap_or_default();
    let enabled = unsafe { el.CachedIsEnabled() }.map(|b| b.as_bool()).unwrap_or(true);
    let offscreen = unsafe { el.CachedIsOffscreen() }.map(|b| b.as_bool()).unwrap_or(false);
    // Not told: then it may be one.
    let password = unsafe { el.CachedIsPassword() }.map(|b| b.as_bool()).unwrap_or(true);
    let focused = unsafe { el.CachedHasKeyboardFocus() }.map(|b| b.as_bool()).unwrap_or(false);

    // Never inspect value patterns for password fields.
    let value = if password {
        None
    } else {
        unsafe { el.GetCachedPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId) }.ok()
    };
    let read_only = value.as_ref().and_then(|v| unsafe { v.CachedIsReadOnly() }.ok()).is_some_and(|b| b.as_bool());
    let text_value = value.and_then(|v| unsafe { v.CachedValue() }.ok()).map(|b| b.to_string());
    let scrollable = unsafe { el.GetCachedPatternAs::<IUIAutomationScrollPattern>(UIA_ScrollPatternId) }
        .ok()
        .is_some_and(|pat| {
            unsafe { pat.CachedVerticallyScrollable() }.is_ok_and(|b| b.as_bool())
                || unsafe { pat.CachedHorizontallyScrollable() }.is_ok_and(|b| b.as_bool())
        });

    let state = unsafe { el.GetCachedPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId) }
        .ok()
        .and_then(|pat| unsafe { pat.CachedToggleState() }.ok())
        .map(|s| {
            if s == ToggleState_On {
                1
            } else if s == ToggleState_Indeterminate {
                2
            } else {
                0
            }
        })
        .or_else(|| {
            unsafe {
                el.GetCachedPatternAs::<IUIAutomationSelectionItemPattern>(
                    UIA_SelectionItemPatternId,
                )
            }
            .ok()
            .and_then(|pat| unsafe { pat.CachedIsSelected() }.ok())
            .map(|b| i64::from(b.as_bool()))
        });

    // A pattern that it does not have comes back as nothing, which is not an error of Windows.
    let patterns = unsafe {
        [
            el.GetCachedPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId).map(drop),
            el.GetCachedPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId).map(drop),
            el.GetCachedPatternAs::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId).map(drop),
            el.GetCachedPatternAs::<IUIAutomationExpandCollapsePattern>(UIA_ExpandCollapsePatternId).map(drop),
        ]
    };
    let press = patterns.iter().any(Result::is_ok);
    let unread = patterns.iter().any(|one| one.as_ref().is_err_and(|e| !is_nothing(e)))
        || unsafe {
            el.CachedControlType().is_err()
                || el.CachedName().is_err()
                || el.CachedHelpText().is_err()
                || el.CachedBoundingRectangle().is_err()
                || el.CachedIsOffscreen().is_err()
        };
    let key = element_key(control_type, &name, &rect);
    RawUiaNode {
        key,
        control_type,
        name,
        help,
        id,
        rect,
        enabled,
        offscreen,
        password,
        focused,
        parent,
        state,
        read_only,
        scrollable,
        press,
        unread,
        text_value,
    }
}

/// Tells what has the keyboard; kept while a text is typed, so that it can be asked before every character.
struct FocusReader {
    uia: IUIAutomation,
    req: IUIAutomationCacheRequest,
    /// Last, because the two above must go before COM does.
    _com: ComGuard,
}
impl FocusReader {
    fn new() -> Result<Self, String> {
        let _com = ComGuard::init()?;
        let uia = create_uia(FOCUS_LIMIT)?;
        let req = unsafe { uia.CreateCacheRequest() }.map_err(|e| e.to_string())?;
        unsafe {
            req.SetTreeScope(TreeScope_Element).map_err(|e| e.to_string())?;
            req.AddProperty(UIA_IsPasswordPropertyId).map_err(|e| e.to_string())?;
        }
        Ok(Self { uia, req, _com })
    }

    /// A program that does not answer in time is `Unknown`.
    fn look(&self) -> keys::Focus {
        let password = unsafe { self.uia.GetFocusedElementBuildCache(&self.req) }.and_then(|focused| unsafe { focused.CachedIsPassword() });
        match password {
            Ok(password) if password.as_bool() => keys::Focus::Secret,
            Ok(_) => keys::Focus::Field,
            Err(_) => keys::Focus::Unknown,
        }
    }
}

pub(crate) fn focus() -> keys::Focus {
    FocusReader::new().map_or(keys::Focus::Unknown, |reader| reader.look())
}

pub(crate) fn read_window_nodes(hwnd: HWND, limit: Duration) -> Result<(Vec<RawUiaNode>, bool), String> {
    let _com = ComGuard::init()?;
    let uia = create_uia(limit)?;
    let req = build_subtree_cache(&uia)?;
    // The whole window comes in one answer. Without it nothing is known, which is not the same as an empty window.
    let Ok(root) = (unsafe { uia.ElementFromHandleBuildCache(hwnd, &req) }) else {
        return Ok((Vec::new(), false));
    };

    let until = Instant::now() + limit;
    let stopped = super::guard::stops_from_now();
    let mut raw = Vec::new();
    let mut queue: VecDeque<(IUIAutomationElement, Option<usize>)> = VecDeque::new();
    queue.push_back((root, None));
    let mut complete = true;
    let mut visited = 0usize;

    while let Some((el, parent)) = queue.pop_front() {
        visited += 1;
        if visited > MAX_NODES || Instant::now() > until || stopped() {
            complete = false;
            break;
        }
        let my_idx = raw.len();
        let node = extract_node(&el, parent);
        let skip_children = node.password;
        raw.push(node);
        if skip_children {
            continue;
        }
        match unsafe { el.GetCachedChildren() } {
            Ok(children) => {
                let count = unsafe { children.Length() };
                raw[my_idx].unread |= count.is_err();
                for i in 0..count.unwrap_or(0) {
                    match unsafe { children.GetElement(i) } {
                        Ok(child) => queue.push_back((child, Some(my_idx))),
                        Err(_) => raw[my_idx].unread = true,
                    }
                }
            }
            Err(e) => raw[my_idx].unread |= !is_nothing(&e),
        }
    }
    Ok((raw, complete))
}

/// Since the last input of anyone; what Desk sends counts too.
fn idle_ms() -> Option<u32> {
    let mut info = LASTINPUTINFO {
        cbSize: size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    unsafe { GetLastInputInfo(&mut info) }.as_bool().then(|| unsafe { GetTickCount() }.wrapping_sub(info.dwTime))
}

impl ScreenPlatform for WindowsPlatform {
    fn supported(&self) -> bool {
        true
    }

    fn permissions(&self) -> Permissions {
        Permissions {
            supported: true,
            accessibility: true,
            screen_recording: true,
            input_monitoring: true,
            reason: None,
            platform: Some("windows"),
            session: Some("win32"),
            capabilities: Some(Capabilities {
                read: true,
                click: true,
                stop: true,
            }),
        }
    }

    fn require_access(&self) -> Result<(), String> {
        Ok(())
    }

    fn front(&self) -> Result<Front, String> {
        let (hwnd, _) = foreground_window()?;
        Ok(Front {
            app: process_name(program_pid(hwnd)),
            window: window_title(hwnd),
            id: Some(hwnd_id(hwnd)),
        })
    }

    fn window_box(&self, window: i64) -> Result<Option<Rect>, String> {
        Ok(window_visible_rect(HWND(window as isize as *mut _)))
    }

    fn window_at(&self, _app: &AppHandle, x: f64, y: f64) -> Result<Front, String> {
        let screens = displays();
        let at = frame::on_desktop(x, y, &screens)?;
        let pt = POINT {
            x: at.0.round() as i32,
            y: at.1.round() as i32,
        };
        let hit = unsafe { WindowFromPoint(pt) };
        if hit.0.is_null() {
            return Err(tr!(
                "Nie można ustalić okna docelowego. Nic nie wykonano.",
                "Cannot determine the target window. Nothing was done."
            )
            .into());
        }
        let root = unsafe { GetAncestor(hit, GA_ROOT) };
        let hwnd = if root.0.is_null() { hit } else { root };
        let (_, app) = verify_window(hwnd)?;
        Ok(Front {
            app,
            window: window_title(hwnd),
            id: Some(hwnd_id(hwnd)),
        })
    }

    fn read_front_window(
        &self,
        limit: Duration,
        skip_app: Option<&str>,
    ) -> Result<Option<WindowRead>, String> {
        let mut hwnd = unsafe { GetForegroundWindow() };
        if is_ours(hwnd) {
            let Some(below) = under(hwnd) else { return Ok(None) };
            hwnd = below;
        }
        if hwnd.0.is_null() || !unsafe { IsWindowVisible(hwnd) }.as_bool() {
            return Ok(None);
        }
        let raw_pid = window_pid(hwnd);
        if raw_pid == 0 || raw_pid == std::process::id() {
            return Ok(None);
        }
        let program = program_pid(hwnd);
        refuse_elevated(target_is_elevated(program))?;
        let app_name = process_name(program);
        if programs::closed(&app_name) {
            return Ok(None);
        }
        if skip_app == Some(app_name.as_str()) {
            return Ok(None);
        }
        let title = window_title(hwnd);
        let (raw, complete) = read_window_nodes(hwnd, limit)?;
        let view = build_view(hwnd_id(hwnd) as u64, title, false, &raw, complete);
        Ok(Some(WindowRead {
            app: app_name,
            view,
            lying: complete.then(|| lying(&raw)).flatten(),
        }))
    }

    fn bring_forward(&self, window: Option<u64>) -> Result<bool, String> {
        let desk = unsafe { GetForegroundWindow() };
        if !is_ours(desk) {
            return Ok(false);
        }
        let hwnd = match window {
            Some(id) => HWND(id as usize as *mut c_void),
            None => match under(desk) {
                Some(hwnd) => hwnd,
                None => return Ok(false),
            },
        };
        // A window that has gone has no process, which is refused too.
        verify_window(hwnd)?;
        if !could_be_in_front(hwnd) {
            return Ok(false);
        }
        let _ = unsafe { SetForegroundWindow(hwnd) };
        let until = Instant::now() + FORWARD_LIMIT;
        while unsafe { GetForegroundWindow() } != hwnd {
            if Instant::now() > until {
                return Ok(false);
            }
            sleep(STEP);
        }
        sleep(SETTLES);
        Ok(unsafe { GetForegroundWindow() } == hwnd)
    }

    fn ax_snapshot(&self) -> Result<Snapshot, String> {
        let (hwnd, _) = foreground_window()?;
        let app_name = process_name(program_pid(hwnd));
        let title = window_title(hwnd);
        let (raw, _) = read_window_nodes(hwnd, Duration::from_secs(2))?;
        let mut elements = Vec::new();
        for (i, node) in raw.iter().enumerate() {
            if elements.len() >= MAX_AX_ELEMENTS {
                break;
            }
            if node.offscreen || node.rect.w <= 0.0 || node.rect.h <= 0.0 || node.password {
                continue;
            }
            let Some(role) = map_uia_role(node.control_type).filter(|role| *role != "AXTabGroup") else {
                continue;
            };
            elements.push(Element {
                id: format!("e{}", i + 1),
                role: role.to_string(),
                title: node.name.trim().to_string(),
                x: node.rect.x,
                y: node.rect.y,
                w: node.rect.w,
                h: node.rect.h,
            });
        }
        Ok(Snapshot {
            app: app_name,
            window: title,
            elements,
        })
    }

    fn move_to(&self, x: f64, y: f64, check: Check) -> Result<(), String> {
        let screens = displays();
        let to = frame::on_desktop(x, y, &screens)?;
        glide(to, check)
    }

    fn click(
        &self,
        _app: &AppHandle,
        x: Option<f64>,
        y: Option<f64>,
        button: Button,
        double: bool,
        agreed: Option<i64>,
        check: Check,
    ) -> Result<(), String> {
        let screens = displays();
        let at = match (x, y) {
            (Some(x), Some(y)) => frame::on_desktop(x, y, &screens)?,
            (None, None) => cursor_pos()?,
            _ => return Err("Specify both x and y, or neither".into()),
        };
        let meant = receiver_at(at)?;
        glide(at, check)?;
        let (origin, size) = virtual_metrics();
        let (dx, dy) = to_virtual_abs(at.0, at.1, origin, size)?;
        // SendInput presses the button of the device: for a left-handed person Windows swaps them afterwards.
        let swapped = unsafe { GetSystemMetrics(SM_SWAPBUTTON) } != 0;
        let (down_flag, up_flag) = match if swapped { other(button) } else { button } {
            Button::Left => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
            Button::Right => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
        };
        let base = MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
        for _ in 0..if double { 2 } else { 1 } {
            check()?;
            if frame::moved_away(at, cursor_pos()?) {
                return Err(taken());
            }
            still_there(meant, agreed, receiver_at(at)?)?;
            send_inputs(&[mouse_input(dx, dy, base | down_flag)])?;
            sleep(HELD);
            let up = mouse_input(dx, dy, base | up_flag);
            send_inputs(&[up]).or_else(|_| send_inputs(&[up]))?;
            sleep(BETWEEN_CLICKS);
        }
        Ok(())
    }

    fn invoke_control(
        &self,
        _app: &AppHandle,
        key: u64,
        center: (f64, f64),
        check: Check,
    ) -> Result<bool, String> {
        check()?;
        let (hwnd, pid) = foreground_window()?;
        let meant = receiver_at(center)?;
        if meant.0 as u32 != pid || meant.1 != hwnd_id(hwnd) {
            return Err(tr!(
                "W tym miejscu pojawiło się inne okno. Desk go nie kliknął.",
                "Another window has appeared there. Desk did not click it."
            )
            .into());
        }
        let _com = ComGuard::init()?;
        let uia = create_uia(PRESS_LIMIT)?;
        let req = unsafe { uia.CreateCacheRequest() }.map_err(|e| format!("CreateCacheRequest: {e}"))?;
        unsafe {
            req.SetTreeScope(TreeScope_Element).map_err(|e| format!("SetTreeScope: {e}"))?;
            let _ = req.AddProperty(UIA_ControlTypePropertyId);
            let _ = req.AddProperty(UIA_NamePropertyId);
            let _ = req.AddProperty(UIA_BoundingRectanglePropertyId);
            let _ = req.AddProperty(UIA_IsPasswordPropertyId);
            let _ = req.AddProperty(UIA_IsEnabledPropertyId);
            let _ = req.AddPattern(UIA_InvokePatternId);
            let _ = req.AddPattern(UIA_TogglePatternId);
            let _ = req.AddPattern(UIA_SelectionItemPatternId);
        }
        let pt = POINT {
            x: center.0.round() as i32,
            y: center.1.round() as i32,
        };
        let Ok(el) = (unsafe { uia.ElementFromPointBuildCache(pt, &req) }) else {
            return Ok(false);
        };
        // Something else lies there, often only the text of the button: a real click decides who gets it.
        let (control_type, name, rect) = identity(&el);
        if element_key(control_type, &name, &rect) != key {
            return Ok(false);
        }
        if unsafe { el.CachedIsPassword() }.map(|b| b.as_bool()).unwrap_or(true) {
            return check_password(true).map(|()| false);
        }
        if !unsafe { el.CachedIsEnabled() }.map(|b| b.as_bool()).unwrap_or(true) {
            return Ok(false);
        }
        check()?;
        // One try, whatever it answers: a button that opens a question answers only after the question, so an error or a
        // timeout may come after the press. A second way of pressing would do the same thing twice.
        if let Ok(pat) = unsafe { el.GetCachedPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId) } {
            let _ = unsafe { pat.Invoke() };
            return Ok(true);
        }
        if let Ok(pat) = unsafe { el.GetCachedPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId) } {
            let _ = unsafe { pat.Toggle() };
            return Ok(true);
        }
        if let Ok(pat) = unsafe {
            el.GetCachedPatternAs::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId)
        } {
            let _ = unsafe { pat.Select() };
            return Ok(true);
        }
        Ok(false)
    }

    fn type_text(&self, text: &str, check: Check) -> Result<(), String> {
        let (hwnd, _) = foreground_window()?;
        type_text_in_window(hwnd, text, check)
    }

    fn press_key(&self, combo: &str, check: Check) -> Result<(), String> {
        let (hwnd, pid) = foreground_window()?;
        press_key_in_window(hwnd, pid, combo, check)
    }

    fn desk_is_frontmost(&self) -> bool {
        is_ours(unsafe { GetForegroundWindow() })
    }

    fn activity(&self) -> Result<Activity, String> {
        let (x, y) = cursor_pos()?;
        // In milliseconds: a second rounded down looks like a hand that has just moved.
        let idle = idle_ms().map_or(0.0, |ms| f64::from(ms) / 1000.0);
        let held = [VK_LBUTTON, VK_RBUTTON, VK_MBUTTON]
            .into_iter()
            .any(|vk| unsafe { GetAsyncKeyState(i32::from(vk.0)) } < 0);
        Ok(Activity {
            x,
            y,
            key_idle_secs: idle,
            click_idle_secs: idle,
            scroll_idle_secs: idle,
            held,
        })
    }

    fn idle_secs(&self) -> u64 {
        idle_ms().map_or(0, |ms| u64::from(ms) / 1000)
    }
}

/// Shared typing helper: layout keys without Ctrl/Alt (never AltGr), Unicode fallback with hold+pause,
/// WM_NULL message sync, and password/focus/window/stop verification before EVERY character.
pub(crate) fn type_text_in_window(hwnd: HWND, text: &str, check: Check) -> Result<(), String> {
    if text.chars().count() > MAX_TYPED {
        return Err("Text is too long".into());
    }
    verify_window(hwnd)?;
    let reader = FocusReader::new()?;
    let layout = Layout::of(hwnd);
    for character in text.chars() {
        wait_for_free_keys()?;
        // The caret may go to another field between any two characters, and a stop holds at once.
        keys::refuse_unless_field(reader.look())?;
        check()?;
        if unsafe { GetForegroundWindow() } != hwnd {
            return Err(tr!(
                "Aktywne okno się zmieniło. Nic więcej nie wpisano.",
                "The active window changed. Nothing more was typed."
            )
            .into());
        }
        send_character(hwnd, &layout, character)?;
    }
    Ok(())
}

/// One character as the person would type it: a key of their layout, or else the character itself.
pub(super) fn send_character(hwnd: HWND, layout: &Layout, character: char) -> Result<(), String> {
    let mut units = [0u16; 2];
    let units = character.encode_utf16(&mut units);
    let known = match *units {
        [0x000D | 0x000A] => Some(tap(VIRTUAL_KEY(0x0D))),
        [0x0009] => Some(tap(VIRTUAL_KEY(0x09))),
        [unit] => layout.keys_for(unit),
        _ => None,
    };
    if let Some(keys) = known {
        stroke(&keys)?;
    } else {
        let both = |flags| units.iter().map(|&unit| key_input(VIRTUAL_KEY(0), unit, flags)).collect::<Vec<_>>();
        stroke(&(both(KEYEVENTF_UNICODE), both(KEYEVENTF_UNICODE | KEYEVENTF_KEYUP)))?;
        sleep(BETWEEN_PACKETS);
    }
    // Answers once the program has come to its messages; a busy one gets the next key later.
    let _ = unsafe { SendMessageTimeoutW(hwnd, WM_NULL, WPARAM(0), LPARAM(0), SMTO_ABORTIFHUNG, TAKES_KEYS, None) };
    if matches!(character, '\t' | '\n' | '\r') {
        sleep(MOVES_ON);
    }
    Ok(())
}

/// Shared key-combo helper used by both `screen` and `computer_control`.
pub(crate) fn press_key_in_window(hwnd: HWND, pid: u32, combo: &str, check: Check) -> Result<(), String> {
    let (code, mods) = keys::parse_combo(combo)?;
    let mods = keys::for_pc(mods);
    let name = keys::key_name(combo);
    keys::refuse_stop_key(&name)?;
    let vk = win_vk(&name).ok_or_else(|| format!("Unknown key: {name}"))?;
    verify_window(hwnd)?;
    check()?;
    let (now_hwnd, now_pid) = foreground_window()?;
    if now_hwnd != hwnd || now_pid != pid {
        return Err(tr!(
            "Aktywne okno się zmieniło. Nic nie wykonano.",
            "The active window changed. Nothing was done."
        )
        .into());
    }
    let writes_paste = mods.ctrl && name == "v";
    if keys::writes(code, mods) || writes_paste {
        keys::refuse_unless_field(focus())?;
    }
    send_combo(vk, mods)
}

/// Presses a key with its modifiers, and lets all of them go.
pub(super) fn send_combo(vk: u16, mods: keys::Modifiers) -> Result<(), String> {
    let mut mod_keys = Vec::new();
    if mods.ctrl {
        mod_keys.push(VK_LCONTROL);
    }
    if mods.shift {
        mod_keys.push(VK_LSHIFT);
    }
    if mods.alt {
        mod_keys.push(VK_LMENU);
    }
    // Arrows, Home, End, Page Up, Page Down and Delete: without the mark they are the keys of the number pad.
    let extended = if matches!(vk, 0x21..=0x28 | 0x2E) { KEYEVENTF_EXTENDEDKEY } else { Default::default() };
    let mut down: Vec<INPUT> = mod_keys.iter().map(|&m| key_input(m, 0, Default::default())).collect();
    down.push(key_input(VIRTUAL_KEY(vk), 0, extended));
    let mut up = vec![key_input(VIRTUAL_KEY(vk), 0, extended | KEYEVENTF_KEYUP)];
    up.extend(mod_keys.iter().rev().map(|&m| key_input(m, 0, KEYEVENTF_KEYUP)));
    // Not in one go: a program that takes the key late must not find the modifier already let go.
    stroke(&(down, up))
}

/// Brings a verified non-Desk, non-elevated window to the foreground, checking `check` throughout.
pub(crate) fn bring_window_front(hwnd: HWND, check: Check) -> Result<(), String> {
    check()?;
    verify_window(hwnd)?;
    if !could_be_in_front(hwnd) {
        return Err(tr!(
            "Okno aplikacji nie jest widoczne. Nic nie wykonano.",
            "The application window is not visible. Nothing was done."
        )
        .into());
    }
    if unsafe { GetForegroundWindow() } == hwnd {
        return Ok(());
    }
    may_take_front();
    let _ = unsafe { SetForegroundWindow(hwnd) };
    let until = Instant::now() + FORWARD_LIMIT;
    while unsafe { GetForegroundWindow() } != hwnd {
        check()?;
        if Instant::now() > until {
            return Err(tr!(
                "Nie udało się przenieść okna aplikacji na wierzch. Nic nie wykonano.",
                "Could not bring the application window to the front. Nothing was done."
            )
            .into());
        }
        sleep(STEP);
    }
    sleep(SETTLES);
    check()?;
    if unsafe { GetForegroundWindow() } != hwnd {
        return Err(tr!(
            "Aktywne okno się zmieniło. Nic nie wykonano.",
            "The active window changed. Nothing was done."
        )
        .into());
    }
    Ok(())
}

/// Clicks a verified point inside an expected window (`agreed_hwnd`), respecting `SM_SWAPBUTTON` and DPI.
pub(crate) fn click_point(
    at: (f64, f64),
    button: Button,
    double: bool,
    agreed_hwnd: i64,
    check: Check,
) -> Result<(), String> {
    let screens = displays();
    let at = frame::on_desktop(at.0, at.1, &screens)?;
    let meant = receiver_at(at)?;
    if meant.1 != agreed_hwnd {
        return Err(tr!(
            "W tym miejscu pojawiło się inne okno. Desk go nie kliknął.",
            "Another window has appeared there. Desk did not click it."
        )
        .into());
    }
    glide(at, check)?;
    let (origin, size) = virtual_metrics();
    let (dx, dy) = to_virtual_abs(at.0, at.1, origin, size)?;
    let swapped = unsafe { GetSystemMetrics(SM_SWAPBUTTON) } != 0;
    let (down_flag, up_flag) = match if swapped { other(button) } else { button } {
        Button::Left => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
        Button::Right => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
    };
    let base = MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
    for _ in 0..if double { 2 } else { 1 } {
        check()?;
        if frame::moved_away(at, cursor_pos()?) {
            return Err(taken());
        }
        still_there(meant, Some(agreed_hwnd), receiver_at(at)?)?;
        send_inputs(&[mouse_input(dx, dy, base | down_flag)])?;
        sleep(HELD);
        let up = mouse_input(dx, dy, base | up_flag);
        send_inputs(&[up]).or_else(|_| send_inputs(&[up]))?;
        sleep(BETWEEN_CLICKS);
    }
    Ok(())
}

/// Sends a guarded mouse wheel scroll at `at` inside `agreed_hwnd`.
pub(crate) fn scroll_at(
    at: (f64, f64),
    horizontal: bool,
    delta: i32,
    agreed_hwnd: i64,
    check: Check,
) -> Result<(), String> {
    let screens = displays();
    let at = frame::on_desktop(at.0, at.1, &screens)?;
    let meant = receiver_at(at)?;
    if meant.1 != agreed_hwnd {
        return Err(tr!(
            "W tym miejscu pojawiło się inne okno. Nic nie przewinięto.",
            "Another window has appeared there. Nothing was scrolled."
        )
        .into());
    }
    glide(at, check)?;
    check()?;
    if frame::moved_away(at, cursor_pos()?) {
        return Err(taken());
    }
    still_there(meant, Some(agreed_hwnd), receiver_at(at)?)?;
    send_inputs(&[wheel_input(horizontal, delta)])
}

unsafe extern "system" fn check_secret_window(hwnd: HWND, data: LPARAM) -> BOOL {
    let found = unsafe { &mut *(data.0 as *mut bool) };
    if !unsafe { IsWindowVisible(hwnd) }.as_bool() || unsafe { IsIconic(hwnd) }.as_bool() {
        return BOOL(1);
    }
    let mut cloaked = 0u32;
    let told = unsafe {
        DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, (&raw mut cloaked).cast(), size_of::<u32>() as u32)
    };
    if told.is_ok() && cloaked != 0 {
        return BOOL(1);
    }
    let program = program_pid(hwnd);
    if program != 0 && programs::keeps_secrets(&process_name(program)) {
        *found = true;
        return BOOL(0);
    }
    BOOL(1)
}

/// True when any visible, non-cloaked top-level window belongs to a password manager or system secret prompt.
pub(crate) fn any_secret_window_visible() -> bool {
    let mut found = false;
    let _ = unsafe { EnumWindows(Some(check_secret_window), LPARAM((&raw mut found) as isize)) };
    found
}

/// RAII cleanup for GDI screen DC, memory DC, and DIBSection bitmap.
pub(super) struct DibCanvas {
    pub(super) screen_dc: HDC,
    pub(super) mem_dc: HDC,
    bitmap: HBITMAP,
    old: HGDIOBJ,
    bits: *const u8,
    width: i32,
    height: i32,
}

impl DibCanvas {
    pub(super) fn new(width: i32, height: i32) -> Result<Self, String> {
        if width <= 0 || height <= 0 || width > 16384 || height > 16384 {
            return Err("Nieprawidłowe wymiary obrazu.".into());
        }
        let screen_dc = unsafe { GetDC(None) };
        if screen_dc.0.is_null() {
            return Err("Nie można pobrać kontekstu ekranu (GetDC).".into());
        }
        let mem_dc = unsafe { CreateCompatibleDC(Some(screen_dc)) };
        if mem_dc.0.is_null() {
            let _ = unsafe { ReleaseDC(None, screen_dc) };
            return Err("Nie można utworzyć bufora graficznego (CreateCompatibleDC).".into());
        }
        let bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                // Negative height requests a top-down DIB matching image::RgbaImage row order.
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut bits: *mut c_void = std::ptr::null_mut();
        let bitmap = match unsafe { CreateDIBSection(Some(mem_dc), &bmi, DIB_RGB_COLORS, &mut bits, None, 0) } {
            Ok(bmp) if !bmp.0.is_null() && !bits.is_null() => bmp,
            _ => {
                let _ = unsafe { DeleteDC(mem_dc) };
                let _ = unsafe { ReleaseDC(None, screen_dc) };
                return Err("Nie można utworzyć bitmapy zrzutu (CreateDIBSection).".into());
            }
        };
        let old = unsafe { SelectObject(mem_dc, HGDIOBJ(bitmap.0)) };
        Ok(Self {
            screen_dc,
            mem_dc,
            bitmap,
            old,
            bits: bits.cast::<u8>(),
            width,
            height,
        })
    }

    pub(super) fn rgba(&self) -> Result<image::RgbaImage, String> {
        let _ = unsafe { GdiFlush() };
        let len = (self.width as usize)
            .checked_mul(self.height as usize)
            .and_then(|px| px.checked_mul(4))
            .ok_or("Zbyt duży zrzut ekranu.")?;
        // SAFETY: `CreateDIBSection` allocated `width * height * 4` bytes valid until `bitmap` is deleted in Drop.
        let bgra = unsafe { std::slice::from_raw_parts(self.bits, len) };
        let rgba = bgra_to_rgba(bgra);
        image::RgbaImage::from_raw(self.width as u32, self.height as u32, rgba)
            .ok_or_else(|| "Nie udało się złożyć obrazu zrzutu.".into())
    }
}

impl Drop for DibCanvas {
    fn drop(&mut self) {
        unsafe {
            let _ = SelectObject(self.mem_dc, self.old);
            let _ = DeleteObject(HGDIOBJ(self.bitmap.0));
            let _ = DeleteDC(self.mem_dc);
            let _ = ReleaseDC(None, self.screen_dc);
        }
    }
}

fn rect_to_frame(r: RECT) -> Rect {
    Rect {
        x: f64::from(r.left),
        y: f64::from(r.top),
        w: f64::from(r.right - r.left),
        h: f64::from(r.bottom - r.top),
    }
}

fn window_visible_rect(hwnd: HWND) -> Option<Rect> {
    let mut ext = RECT::default();
    let ok = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            (&raw mut ext).cast(),
            size_of::<RECT>() as u32,
        )
    }
    .is_ok();
    if ok && ext.right > ext.left && ext.bottom > ext.top {
        return Some(rect_to_frame(ext));
    }
    let mut raw = RECT::default();
    unsafe { GetWindowRect(hwnd, &mut raw) }.ok()?;
    (raw.right > raw.left && raw.bottom > raw.top).then(|| rect_to_frame(raw))
}

fn encode_png_capped(img: image::DynamicImage, max_edge: u32) -> Result<(Vec<u8>, u32, u32), String> {
    let resized = if img.width() > max_edge || img.height() > max_edge {
        img.thumbnail(max_edge, max_edge)
    } else {
        img
    };
    let (w, h) = (resized.width(), resized.height());
    let mut out = std::io::Cursor::new(Vec::new());
    resized
        .write_to(&mut out, image::ImageFormat::Png)
        .map_err(|e| format!("Kodowanie PNG nie powiodło się: {e}"))?;
    let bytes = out.into_inner();
    if bytes.len() > 16 * 1024 * 1024 {
        return Err("Obraz okna jest za duży.".into());
    }
    Ok((bytes, w, h))
}

/// Captures ONLY the target window as a DPI-aware PNG (base64-encoded, max edge 1568px).
/// Uses `PrintWindow(PW_RENDERFULLCONTENT)` first so background/occluded windows capture cleanly without
/// leaking desktop contents; falls back to guarded foreground `BitBlt` only if no secret window is visible.
pub(crate) fn capture_window_png(hwnd: HWND, check: Check) -> Result<String, String> {
    check()?;
    verify_window(hwnd)?;
    if unsafe { IsIconic(hwnd) }.as_bool() || !unsafe { IsWindowVisible(hwnd) }.as_bool() {
        return Err("Okno aplikacji jest zminimalizowane lub ukryte.".into());
    }
    let mut win_rect = RECT::default();
    unsafe { GetWindowRect(hwnd, &mut win_rect) }
        .map_err(|_| "Nie można odczytać wymiarów okna.".to_string())?;
    let outer = rect_to_frame(win_rect);
    let w = (win_rect.right - win_rect.left).max(0);
    let h = (win_rect.bottom - win_rect.top).max(0);
    if w <= 0 || h <= 0 {
        return Err("Okno nie ma wymiarów.".into());
    }

    let canvas = DibCanvas::new(w, h)?;
    // PW_RENDERFULLCONTENT (2) renders DWM/DirectComposition windows (Edge, WinUI 3 Notepad, Electron).
    let printed = unsafe { PrintWindow(hwnd, canvas.mem_dc, PRINT_WINDOW_FLAGS(2)) }.as_bool();
    let mut rgba = if printed { Some(canvas.rgba()?) } else { None };
    // Some GPU windows return an all-black buffer from PrintWindow; detect that before accepting.
    let all_black = rgba
        .as_ref()
        .is_some_and(|img| img.pixels().step_by(64).all(|p| p[0] == 0 && p[1] == 0 && p[2] == 0));

    let img = if !printed || all_black {
        // Guarded fallback: only capture directly from screen DC when this exact window is foreground
        // and no password manager / secret window is visible anywhere on screen.
        if unsafe { GetForegroundWindow() } != hwnd || any_secret_window_visible() {
            return Err("Nie udało się odczytać obrazu okna.".into());
        }
        let vis = window_visible_rect(hwnd).unwrap_or(outer);
        let fw = vis.w.round() as i32;
        let fh = vis.h.round() as i32;
        let fb = DibCanvas::new(fw, fh)?;
        unsafe {
            BitBlt(
                fb.mem_dc,
                0,
                0,
                fw,
                fh,
                Some(fb.screen_dc),
                vis.x.round() as i32,
                vis.y.round() as i32,
                SRCCOPY,
            )
        }
        .map_err(|_| "Nie udało się odczytać obrazu okna.".to_string())?;
        require_own_desktop()?;
        if any_secret_window_visible() || unsafe { GetForegroundWindow() } != hwnd {
            return Err("Okno zmieniło się podczas zrzutu ekranu.".into());
        }
        image::DynamicImage::ImageRgba8(fb.rgba()?)
    } else {
        let mut dyn_img = image::DynamicImage::ImageRgba8(rgba.take().unwrap());
        if let Some(vis) = window_visible_rect(hwnd)
            && let Some((cx, cy, cw, ch)) = crop_rect_within(outer, vis)
            && (cw < dyn_img.width() || ch < dyn_img.height())
        {
            dyn_img = dyn_img.crop_imm(cx, cy, cw, ch);
        }
        dyn_img
    };

    check()?;
    verify_window(hwnd)?;
    let (png, _, _) = encode_png_capped(img, 1568)?;
    use base64::Engine;
    Ok(base64::engine::general_purpose::STANDARD.encode(png))
}

/// Captures the active monitor for `screen_capture` / `look_at_screen` on Windows.
/// Refuses on lock screen / UAC or whenever any password manager window is visible.
pub(crate) fn capture_screen(app: &AppHandle, whole: bool, epoch: u64) -> Result<Capture, String> {
    let check_unlocked = || app.state::<crate::lock::Lock>().still_unlocked(epoch);
    require_own_desktop()?;
    if any_secret_window_visible() {
        return Err(tr!(
            "Na ekranie jest menedżer haseł, więc Desk nie robi zdjęcia.",
            "A password manager is on the screen, so Desk takes no picture."
        )
        .into());
    }
    let edge: f64 = if whole { 2000.0 } else { 1568.0 };
    let pick: fn(Option<Rect>, &[Rect]) -> Option<(usize, Rect)> =
        if whole { frame::whole } else { frame::view };

    capture::run_capture_with_fence(&crate::env::support_dir(), &check_unlocked, |path| {
        require_own_desktop()?;
        if any_secret_window_visible() {
            return Err(tr!(
                "Na ekranie jest menedżer haseł, więc Desk nie robi zdjęcia.",
                "A password manager is on the screen, so Desk takes no picture."
            )
            .into());
        }
        let mut fg = unsafe { GetForegroundWindow() };
        if is_ours(fg) {
            if let Some(below) = under(fg) {
                fg = below;
            }
        }
        let fg_rect = (!fg.0.is_null() && !is_ours(fg)).then(|| window_visible_rect(fg)).flatten();
        let screens = displays();
        let (_, area) = pick(fg_rect, &screens)
            .ok_or_else(|| "Nie można odczytać ekranu Windows.".to_string())?;
        let w = area.w.round() as i32;
        let h = area.h.round() as i32;
        let canvas = DibCanvas::new(w, h)?;
        unsafe {
            BitBlt(
                canvas.mem_dc,
                0,
                0,
                w,
                h,
                Some(canvas.screen_dc),
                area.x.round() as i32,
                area.y.round() as i32,
                SRCCOPY,
            )
        }
        .map_err(|e| format!("Nie udało się zrobić zrzutu ekranu: {e}"))?;
        require_own_desktop()?;
        if any_secret_window_visible() {
            return Err(tr!(
                "Na ekranie jest menedżer haseł, więc Desk nie robi zdjęcia.",
                "A password manager is on the screen, so Desk takes no picture."
            )
            .into());
        }
        let (target_w, target_h) = frame::picture_size(area, 1.0, edge);
        let dyn_img = image::DynamicImage::ImageRgba8(canvas.rgba()?);
        let resized = if target_w < dyn_img.width() || target_h < dyn_img.height() {
            dyn_img.thumbnail(target_w.max(1), target_h.max(1))
        } else {
            dyn_img
        };
        let (png, width, height) = encode_png_capped(resized, edge as u32)?;
        std::fs::write(path, &png).map_err(|e| e.to_string())?;

        let (target_app, target_window, target_id) = if !fg.0.is_null() && !is_ours(fg) {
            let program = program_pid(fg);
            let name = process_name(program);
            if !name.is_empty() && !programs::keeps_secrets(&name) {
                (Some(name), Some(window_title(fg)), Some(hwnd_id(fg)))
            } else {
                (None, None, None)
            }
        } else {
            (None, None, None)
        };

        use base64::Engine;
        Ok(Capture {
            path: path.display().to_string(),
            width,
            height,
            screen_x: area.x,
            screen_y: area.y,
            screen_width: area.w,
            screen_height: area.h,
            png_base64: base64::engine::general_purpose::STANDARD.encode(&png),
            target_app,
            target_window,
            target_id,
        })
    })
}

/// Safely launches an allowed Windows executable (no shell interpolation, never protected apps or scripts).
pub(crate) fn launch_exe(exe: &str) -> Result<(), String> {
    require_own_desktop()?;
    let file = HSTRING::from(exe);
    let res = unsafe { ShellExecuteW(None, w!("open"), &file, None, None, SW_SHOWNORMAL) };
    if (res.0 as isize) > 32 {
        Ok(())
    } else {
        Err(format!("Nie można otworzyć aplikacji „{exe}”."))
    }
}

/// Opens a desktop app by alias for `screen_open_app` on Windows.
pub(crate) fn open_app(raw: &str) -> Result<String, String> {
    let resolved = resolve_win_app_alias(raw)
        .ok_or_else(|| format!("Nieprawidłowa lub zablokowana nazwa aplikacji: {raw}"))?;
    let safe = crate::computer::win_logic::safe_open_target(&resolved)?;
    launch_exe(&safe)?;
    Ok(safe)
}
