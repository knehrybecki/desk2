//! Windows `computer_control` backend: UI Automation (`IUIAutomationCacheRequest`),
//! DPI-aware window screenshots (`PrintWindow` + DWM crop), and guarded Win32 input.
//! Reuses all security checks from `screen::win`, `screen::programs`, `screen::keys`,
//! and `computer::win_logic`.
use super::{
    Action, Direction, Element, Permissions, Plan, Target,
    win_logic::{
        build_computer_elements, is_typable_role, matches_app_process, protected_win_app,
        safe_open_target, scroll_wheel_delta,
    },
};
use crate::screen::{
    Button,
    frame::Rect,
    keys,
    programs,
    win::{
        self, ComGuard, bring_window_front, capture_window_png, click_point, could_be_in_front,
        create_uia, hwnd_id, is_ours, launch_exe, press_key_in_window, process_name, program_pid,
        require_own_desktop, scroll_at, target_is_elevated, type_text_in_window, verify_window,
        window_pid, window_title,
    },
    win_logic::{RawUiaNode, allowed_win_pid, check_password, refuse_elevated},
};
use serde_json::{Value, json};
use std::{
    collections::{VecDeque, hash_map::DefaultHasher},
    hash::{Hash, Hasher},
    time::{Duration, Instant},
};
use windows::Win32::{
    Foundation::{HWND, LPARAM},
    UI::{
        Accessibility::{
            IUIAutomation, IUIAutomationCacheRequest, IUIAutomationElement,
            IUIAutomationInvokePattern, IUIAutomationScrollPattern,
            IUIAutomationSelectionItemPattern, IUIAutomationTogglePattern,
            IUIAutomationValuePattern, ScrollAmount_LargeDecrement, ScrollAmount_LargeIncrement,
            ScrollAmount_NoAmount, ToggleState_Indeterminate, ToggleState_On, TreeScope_Subtree,
            UIA_BoundingRectanglePropertyId, UIA_ControlTypePropertyId,
            UIA_HasKeyboardFocusPropertyId, UIA_HelpTextPropertyId, UIA_InvokePatternId,
            UIA_IsControlElementPropertyId, UIA_IsEnabledPropertyId, UIA_IsOffscreenPropertyId,
            UIA_IsPasswordPropertyId, UIA_NamePropertyId, UIA_ProcessIdPropertyId,
            UIA_ScrollHorizontallyScrollablePropertyId, UIA_ScrollPatternId,
            UIA_ScrollVerticallyScrollablePropertyId, UIA_SelectionItemIsSelectedPropertyId,
            UIA_SelectionItemPatternId, UIA_TogglePatternId, UIA_ToggleToggleStatePropertyId,
            UIA_ValueIsReadOnlyPropertyId, UIA_ValuePatternId, UIA_ValueValuePropertyId,
        },
        WindowsAndMessaging::{EnumWindows, IsIconic, IsWindowVisible},
    },
};
use windows::core::BOOL;

const OBSERVE_LIMIT: Duration = Duration::from_secs(3);
const MAX_TREE_NODES: usize = 6000;

pub fn permissions() -> Permissions {
    Permissions {
        supported: true,
        accessibility: true,
        screen_recording: true,
    }
}

struct WindowSearch<'a> {
    requested: &'a str,
    target_pid: Option<u32>,
    visible: Option<(HWND, u32, String, String)>,
    minimized: Option<(HWND, u32, String, String)>,
    elevated_match: bool,
}

unsafe extern "system" fn find_matching_window(hwnd: HWND, data: LPARAM) -> BOOL {
    let search = unsafe { &mut *(data.0 as *mut WindowSearch<'_>) };
    if is_ours(hwnd) || !unsafe { IsWindowVisible(hwnd) }.as_bool() {
        return BOOL(1);
    }
    let raw_pid = window_pid(hwnd);
    if raw_pid == 0 || raw_pid == std::process::id() {
        return BOOL(1);
    }
    let program = program_pid(hwnd);
    let proc_name = process_name(program);
    let matched = match search.target_pid {
        Some(pid) => program == pid || raw_pid == pid,
        None => matches_app_process(search.requested, &proc_name),
    };
    if !matched {
        return BOOL(1);
    }
    if target_is_elevated(program) {
        search.elevated_match = true;
        return BOOL(1);
    }
    let title = window_title(hwnd);
    if could_be_in_front(hwnd) {
        if search.visible.is_none() {
            search.visible = Some((hwnd, program, proc_name, title));
            return BOOL(0);
        }
    } else if unsafe { IsIconic(hwnd) }.as_bool() && !title.is_empty() && search.minimized.is_none() {
        search.minimized = Some((hwnd, program, proc_name, title));
    }
    BOOL(1)
}

fn find_window(requested: &str, pid: Option<u32>) -> Result<(HWND, u32, String, String), String> {
    require_own_desktop()?;
    if protected_win_app(requested) {
        return Err(
            "Ta aplikacja jest wyłączona ze sterowania (dane poufne, uprawnienia lub terminal)."
                .into(),
        );
    }
    let mut search = WindowSearch {
        requested,
        target_pid: pid,
        visible: None,
        minimized: None,
        elevated_match: false,
    };
    let _ = unsafe {
        EnumWindows(
            Some(find_matching_window),
            LPARAM((&raw mut search) as isize),
        )
    };
    if let Some((hwnd, program, proc_name, title)) = search.visible.or(search.minimized) {
        let _ = allowed_win_pid(std::process::id(), window_pid(hwnd))?;
        refuse_elevated(target_is_elevated(program))?;
        programs::may_touch(&proc_name)?;
        if protected_win_app(&proc_name) {
            return Err("Ta aplikacja jest wyłączona ze sterowania.".into());
        }
        return Ok((hwnd, program, proc_name, title));
    }
    if search.elevated_match {
        refuse_elevated(true)?;
    }
    Err("Aplikacja nie jest otwarta. Poproś o akcję open z jej identyfikatorem.".into())
}

pub fn target(id: &str) -> Result<Target, String> {
    let (_, program, proc_name, title) = find_window(id, None)?;
    let name = if title.is_empty() { proc_name } else { title };
    Ok(Target {
        app: id.into(),
        name,
        pid: program as i32,
    })
}

/// Holds cached UIA elements alongside their COM initialization guard.
/// Field order matters: `nodes` drop BEFORE `_com`.
struct UiaTree {
    nodes: Vec<(IUIAutomationElement, RawUiaNode)>,
    _com: ComGuard,
}

fn build_cache(uia: &IUIAutomation) -> Result<IUIAutomationCacheRequest, String> {
    let req = unsafe { uia.CreateCacheRequest() }.map_err(|e| format!("CreateCacheRequest: {e}"))?;
    unsafe {
        let cond = uia
            .CreateTrueCondition()
            .map_err(|e| format!("CreateTrueCondition: {e}"))?;
        req.SetTreeFilter(&cond)
            .map_err(|e| format!("SetTreeFilter: {e}"))?;
        req.SetTreeScope(TreeScope_Subtree)
            .map_err(|e| format!("SetTreeScope: {e}"))?;
        for prop in [
            UIA_ControlTypePropertyId,
            UIA_NamePropertyId,
            UIA_HelpTextPropertyId,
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
            UIA_ScrollPatternId,
        ] {
            let _ = req.AddPattern(pat);
        }
    }
    Ok(req)
}

fn node_key(control_type: i32, name: &str, rect: &Rect) -> u64 {
    let mut h = DefaultHasher::new();
    control_type.hash(&mut h);
    name.hash(&mut h);
    (rect.x.round() as i64).hash(&mut h);
    (rect.y.round() as i64).hash(&mut h);
    (rect.w.round() as i64, rect.h.round() as i64).hash(&mut h);
    h.finish()
}

fn extract_raw(el: &IUIAutomationElement, parent: Option<usize>) -> RawUiaNode {
    let control_type = unsafe { el.CachedControlType() }.map(|c| c.0).unwrap_or(0);
    let name = unsafe { el.CachedName() }
        .map(|b| b.to_string())
        .unwrap_or_default();
    let r = unsafe { el.CachedBoundingRectangle() }.unwrap_or_default();
    let rect = Rect {
        x: f64::from(r.left),
        y: f64::from(r.top),
        w: f64::from(r.right - r.left),
        h: f64::from(r.bottom - r.top),
    };
    let help = unsafe { el.CachedHelpText() }
        .map(|b| b.to_string())
        .unwrap_or_default();
    let enabled = unsafe { el.CachedIsEnabled() }
        .map(|b| b.as_bool())
        .unwrap_or(true);
    let offscreen = unsafe { el.CachedIsOffscreen() }
        .map(|b| b.as_bool())
        .unwrap_or(false);
    // Conservative default: if password property cannot be read, treat as password.
    let password = unsafe { el.CachedIsPassword() }
        .map(|b| b.as_bool())
        .unwrap_or(true);
    let focused = unsafe { el.CachedHasKeyboardFocus() }
        .map(|b| b.as_bool())
        .unwrap_or(false);

    let value = if password {
        None
    } else {
        unsafe { el.GetCachedPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId) }.ok()
    };
    let read_only = value
        .as_ref()
        .and_then(|v| unsafe { v.CachedIsReadOnly() }.ok())
        .is_some_and(|b| b.as_bool());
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

    RawUiaNode {
        key: node_key(control_type, &name, &rect),
        control_type,
        name,
        help,
        // Only for recorded steps, which do not read through this.
        id: String::new(),
        rect,
        enabled,
        offscreen,
        password,
        focused,
        parent,
        read_only,
        scrollable,
        // Only for drawings, which read the window themselves.
        press: false,
        unread: false,
        state,
        text_value: None,
    }
}

fn read_tree(hwnd: HWND, check: &dyn Fn() -> Result<(), String>) -> Result<UiaTree, String> {
    check()?;
    verify_window(hwnd)?;
    let _com = ComGuard::init()?;
    let uia = create_uia(OBSERVE_LIMIT)?;
    let req = build_cache(&uia)?;
    let root = unsafe { uia.ElementFromHandleBuildCache(hwnd, &req) }
        .map_err(|_| "Aplikacja nie udostępnia okna przez UI Automation.".to_string())?;
    let until = Instant::now() + OBSERVE_LIMIT;
    let mut nodes = Vec::new();
    let mut queue: VecDeque<(IUIAutomationElement, Option<usize>)> = VecDeque::new();
    queue.push_back((root, None));
    let mut visited = 0usize;

    while let Some((el, parent)) = queue.pop_front() {
        visited += 1;
        if visited % 64 == 0 {
            check()?;
        }
        if visited > MAX_TREE_NODES || Instant::now() > until {
            break;
        }
        let my_idx = nodes.len();
        let raw = extract_raw(&el, parent);
        let skip_children = raw.password;
        if !skip_children
            && let Ok(children) = unsafe { el.GetCachedChildren() }
        {
            let count = unsafe { children.Length() }.unwrap_or(0);
            for i in 0..count {
                if let Ok(child) = unsafe { children.GetElement(i) } {
                    queue.push_back((child, Some(my_idx)));
                }
            }
        }
        nodes.push((el, raw));
    }
    Ok(UiaTree { nodes, _com })
}

fn resolve_target_hwnd(target: &Target) -> Result<HWND, String> {
    if target.pid <= 0 {
        return Err("Aplikacja zmieniła się. Odczytaj ją ponownie.".into());
    }
    let (hwnd, program, _, _) = find_window(&target.app, Some(target.pid as u32))?;
    if program as i32 != target.pid {
        return Err("Aplikacja zmieniła się. Odczytaj ją ponownie.".into());
    }
    verify_window(hwnd)?;
    Ok(hwnd)
}

pub fn observe(
    target: &Target,
    screenshot: bool,
    check: &dyn Fn() -> Result<(), String>,
) -> Result<(Vec<Element>, Option<String>), String> {
    check()?;
    let hwnd = resolve_target_hwnd(target)?;
    let tree = read_tree(hwnd, check)?;
    check()?;
    let raw_nodes: Vec<RawUiaNode> = tree.nodes.iter().map(|(_, r)| r.clone()).collect();
    let (indexed, has_secure) = build_computer_elements(&raw_nodes);
    let elements: Vec<Element> = indexed.into_iter().map(|(_, e)| e).collect();
    // Drop COM objects before optional GDI screenshot.
    drop(tree);
    let image = if screenshot {
        if has_secure {
            return Err("Okno zawiera pole chronione. Zrzut jest zablokowany.".into());
        }
        Some(capture_window_png(hwnd, check)?)
    } else {
        None
    };
    check()?;
    Ok((elements, image))
}

fn center_of(e: &Element) -> (f64, f64) {
    ((e.x + e.w / 2.0).round(), (e.y + e.h / 2.0).round())
}

pub fn act(plan: &Plan, check: &dyn Fn() -> Result<(), String>) -> Result<Value, String> {
    check()?;
    require_own_desktop()?;
    if let Action::Open { app } = &plan.action {
        let safe = safe_open_target(app)?;
        check()?;
        launch_exe(&safe)?;
        return Ok(json!({"ok": true, "via": "open", "app": safe}));
    }

    let hwnd = resolve_target_hwnd(&plan.target)?;
    let expected = plan.element.as_ref().ok_or("Brak elementu.")?;
    let tree = read_tree(hwnd, check)?;
    let raw_nodes: Vec<RawUiaNode> = tree.nodes.iter().map(|(_, r)| r.clone()).collect();
    let (indexed, _) = build_computer_elements(&raw_nodes);
    let (raw_idx, matched) = indexed
        .into_iter()
        .find(|(_, e)| e == expected)
        .ok_or("Element zmienił się. Odczytaj aplikację ponownie.")?;
    let (el, raw) = &tree.nodes[raw_idx];
    check_password(raw.password)?;
    if !raw.enabled {
        return Err("Ten element jest nieaktywny.".into());
    }
    let center = center_of(&matched);
    let agreed = hwnd_id(hwnd);
    check()?;

    match &plan.action {
        Action::Click { .. } => {
            // Try background UIA patterns first (no cursor hijack).
            if let Ok(pat) =
                unsafe { el.GetCachedPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId) }
            {
                if unsafe { pat.Invoke() }.is_ok() {
                    return Ok(json!({"ok": true, "via": "uia", "app": plan.target.app}));
                }
            } else if let Ok(pat) =
                unsafe { el.GetCachedPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId) }
            {
                if unsafe { pat.Toggle() }.is_ok() {
                    return Ok(json!({"ok": true, "via": "uia", "app": plan.target.app}));
                }
            } else if let Ok(pat) = unsafe {
                el.GetCachedPatternAs::<IUIAutomationSelectionItemPattern>(
                    UIA_SelectionItemPatternId,
                )
            } && unsafe { pat.Select() }.is_ok()
            {
                return Ok(json!({"ok": true, "via": "uia", "app": plan.target.app}));
            }
            drop(tree);
            bring_window_front(hwnd, check)?;
            click_point(center, Button::Left, false, agreed, check)?;
            Ok(json!({"ok": true, "via": "input", "app": plan.target.app}))
        }
        Action::DoubleClick { .. } => {
            drop(tree);
            bring_window_front(hwnd, check)?;
            click_point(center, Button::Left, true, agreed, check)?;
            Ok(json!({"ok": true, "via": "input", "app": plan.target.app}))
        }
        Action::RightClick { .. } => {
            drop(tree);
            bring_window_front(hwnd, check)?;
            click_point(center, Button::Right, false, agreed, check)?;
            Ok(json!({"ok": true, "via": "input", "app": plan.target.app}))
        }
        Action::Focus { .. } => {
            let set_focus = unsafe { el.SetFocus() }.is_ok();
            drop(tree);
            bring_window_front(hwnd, check)?;
            if !set_focus {
                click_point(center, Button::Left, false, agreed, check)?;
            }
            Ok(json!({"ok": true, "via": "focus", "app": plan.target.app}))
        }
        Action::Type { text, .. } => {
            if !is_typable_role(&matched.role) || raw.password {
                return Err("To nie jest zwykłe pole tekstowe.".into());
            }
            let focused_via_uia = unsafe { el.SetFocus() }.is_ok();
            drop(tree);
            bring_window_front(hwnd, check)?;
            if !focused_via_uia {
                click_point(center, Button::Left, false, agreed, check)?;
            }
            keys::refuse_unless_field(win::focus())?;
            type_text_in_window(hwnd, text, check)?;
            Ok(json!({"ok": true, "via": "input", "app": plan.target.app}))
        }
        Action::Key { key, .. } => {
            let _ = unsafe { el.SetFocus() };
            drop(tree);
            bring_window_front(hwnd, check)?;
            let pid = window_pid(hwnd);
            press_key_in_window(hwnd, pid, key, check)?;
            Ok(json!({"ok": true, "via": "input", "app": plan.target.app}))
        }
        Action::Scroll { direction, .. } => {
            if let Ok(pat) =
                unsafe { el.GetCachedPatternAs::<IUIAutomationScrollPattern>(UIA_ScrollPatternId) }
            {
                let (h_amt, v_amt) = match direction {
                    Direction::Up => (ScrollAmount_NoAmount, ScrollAmount_LargeDecrement),
                    Direction::Down => (ScrollAmount_NoAmount, ScrollAmount_LargeIncrement),
                    Direction::Left => (ScrollAmount_LargeDecrement, ScrollAmount_NoAmount),
                    Direction::Right => (ScrollAmount_LargeIncrement, ScrollAmount_NoAmount),
                };
                if unsafe { pat.Scroll(h_amt, v_amt) }.is_ok() {
                    return Ok(json!({"ok": true, "via": "uia", "app": plan.target.app}));
                }
            }
            drop(tree);
            bring_window_front(hwnd, check)?;
            let (horizontal, delta) = scroll_wheel_delta(*direction);
            scroll_at(center, horizontal, delta, agreed, check)?;
            Ok(json!({"ok": true, "via": "input", "app": plan.target.app}))
        }
        Action::Observe { .. } | Action::Open { .. } => Err("Nieobsługiwana czynność.".into()),
    }
}
