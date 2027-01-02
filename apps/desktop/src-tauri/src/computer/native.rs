//! Built-in adapter, no downloaded executable or additional agent privileges.
//! AX-first target binding follows the MIT reference documented in THIRD_PARTY_NOTICES.
use super::*;

/// Shows passwords: Claude does not get to see its windows either.
pub fn keeps_secrets(app: &str) -> bool {
    let id = app.to_ascii_lowercase();
    // Their helpers too, such as Passwords in the menu bar.
    ["com.apple.securityagent", "com.apple.keychainaccess", "com.apple.passwords"]
        .iter()
        .any(|own| id.strip_prefix(own).is_some_and(|rest| rest.is_empty() || rest.starts_with('.')))
        || ["1password", "bitwarden", "keepass", "lastpass", "dashlane"].iter().any(|s| id.contains(s))
}

/// Only container roles can scroll a page or panel; a tab (`AXRadioButton`) or button never does.
pub(crate) fn is_scrollable_role(role: &str) -> bool {
    matches!(role, "AXScrollArea" | "AXWebArea" | "AXTable" | "AXOutline" | "AXList")
}

/// Picks the best clipped element outside `viewport` `[x, y, w, h]` to scroll toward `direction`
/// via `AXScrollToVisible` (Chromium/Electron pages clip off-screen items to 0 height/width at the edge).
pub(crate) fn pick_scroll_anchor<T>(
    viewport: [f64; 4],
    direction: Direction,
    candidates: impl IntoIterator<Item = (T, [f64; 4])>,
) -> Option<T> {
    let [vx, vy, vw, vh] = viewport;
    let center_x = vx + vw / 2.;
    let center_y = vy + vh / 2.;
    let mut best: Option<(f64, T)> = None;
    for (item, [cx, cy, cw, ch]) in candidates {
        let score = match direction {
            Direction::Down => {
                if cw < 4. || cy < vy + vh - 4. {
                    continue;
                }
                if cx + cw <= vx || cx >= vx + vw {
                    continue;
                }
                let mid = cx + cw / 2.;
                // Prefer wider items near the horizontal center and closest to the bottom edge.
                (mid - center_x).abs() * 0.5 + (cy - (vy + vh)).max(0.) - cw.min(vw) * 0.5
            }
            Direction::Up => {
                if cw < 4. || cy + ch > vy + 4. {
                    continue;
                }
                if cx + cw <= vx || cx >= vx + vw {
                    continue;
                }
                let mid = cx + cw / 2.;
                // For Up, Chromium places all above-viewport items at `cy == vy`; take the last one in DOM order
                // (just above the current viewport) by breaking ties toward later items, weighted by center/width.
                (mid - center_x).abs() * 0.5 + (vy - (cy + ch)).max(0.) - cw.min(vw) * 0.5
            }
            Direction::Right => {
                if ch < 4. || cx < vx + vw - 4. {
                    continue;
                }
                if cy + ch <= vy || cy >= vy + vh {
                    continue;
                }
                let mid = cy + ch / 2.;
                (mid - center_y).abs() * 0.5 + (cx - (vx + vw)).max(0.) - ch.min(vh) * 0.5
            }
            Direction::Left => {
                if ch < 4. || cx + cw > vx + 4. {
                    continue;
                }
                if cy + ch <= vy || cy >= vy + vh {
                    continue;
                }
                let mid = cy + ch / 2.;
                (mid - center_y).abs() * 0.5 + (vx - (cx + cw)).max(0.) - ch.min(vh) * 0.5
            }
        };
        let replace = match &best {
            None => true,
            Some((best_score, _)) => match direction {
                // Above/left clipped items all stack at `vy`/`vx`; later DOM items are closer to the current top,
                // so `<=` within 8pt prefers the item one screen above instead of jumping all the way to the top.
                Direction::Up | Direction::Left => score <= *best_score + 8.,
                Direction::Down | Direction::Right => score < *best_score,
            },
        };
        if replace {
            best = Some((score, item));
        }
    }
    best.map(|(_, item)| item)
}

/// True when the visible content inside `viewport` `[x, y, w, h]` moved or changed between `before` and `after`.
pub(crate) fn scroll_changed(viewport: [f64; 4], before: &[Element], after: &[Element]) -> bool {
    fn snap<'a>(list: &'a [Element], [vx, vy, vw, vh]: [f64; 4]) -> Vec<(&'a str, &'a str, i64, i64)> {
        list.iter()
            .filter(|e| {
                let cx = e.x + e.w / 2.;
                let cy = e.y + e.h / 2.;
                e.role != "AXScrollArea"
                    && e.role != "AXWebArea"
                    && cx >= vx
                    && cx <= vx + vw
                    && cy >= vy
                    && cy <= vy + vh
            })
            .map(|e| (e.role.as_str(), e.title.as_str(), e.x.round() as i64, e.y.round() as i64))
            .collect()
    }
    let b = snap(before, viewport);
    let a = snap(after, viewport);
    if b != a {
        return true;
    }
    // Fallback when a native container exposes no inner controls in `observe`: check any element move.
    b.is_empty()
        && before.len() != after.len()
}

pub fn protected_app(app: &str) -> bool {
    #[cfg(target_os = "windows")]
    if super::win_logic::protected_win_app(app) {
        return true;
    }
    let id = app.to_ascii_lowercase();
    keeps_secrets(&id) || [
        "com.apple.systempreferences",
        "com.apple.loginwindow",
        "com.apple.terminal",
        "com.googlecode.iterm2",
    ]
    .contains(&id.as_str())
        || id.contains("desk")
}

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use core_foundation::{
        array::{CFArray, CFArrayRef},
        base::{CFType, CFTypeID, CFTypeRef, TCFType},
        boolean::CFBoolean,
        dictionary::CFDictionary,
        number::CFNumber,
        string::{CFString, CFStringRef},
    };
    use objc2::rc::autoreleasepool;
    use objc2_app_kit::NSWorkspace;
    use std::{collections::VecDeque, ffi::c_void, ptr};
    #[link(name = "ApplicationServices", kind = "framework")]
    unsafe extern "C" {
        fn AXIsProcessTrusted() -> bool;
        fn AXUIElementCreateApplication(pid: i32) -> CFTypeRef;
        fn AXUIElementGetTypeID() -> CFTypeID;
        fn AXUIElementCopyAttributeValue(
            node: CFTypeRef,
            key: CFStringRef,
            out: *mut CFTypeRef,
        ) -> i32;
        fn AXUIElementCopyActionNames(node: CFTypeRef, out: *mut CFArrayRef) -> i32;
        fn AXUIElementSetMessagingTimeout(node: CFTypeRef, seconds: f32) -> i32;
        fn AXUIElementPerformAction(node: CFTypeRef, action: CFStringRef) -> i32;
        fn AXUIElementSetAttributeValue(node: CFTypeRef, key: CFStringRef, value: CFTypeRef)
        -> i32;
        fn AXUIElementIsAttributeSettable(
            node: CFTypeRef,
            key: CFStringRef,
            settable: *mut u8,
        ) -> i32;
        fn AXValueGetTypeID() -> CFTypeID;
        fn AXValueGetValue(value: CFTypeRef, kind: u32, data: *mut c_void) -> u8;
    }
    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGPreflightScreenCaptureAccess() -> bool;
        fn CGWindowListCopyWindowInfo(options: u32, relative: u32) -> CFArrayRef;
    }
    #[derive(Clone, PartialEq)]
    struct Node(CFType);
    impl Node {
        fn get(&self, key: &str) -> Option<CFType> {
            let mut out = ptr::null();
            // SAFETY: AX owns returned references; Copy transfers one retain.
            unsafe {
                (AXUIElementCopyAttributeValue(
                    self.0.as_CFTypeRef(),
                    CFString::new(key).as_concrete_TypeRef(),
                    &mut out,
                ) == 0
                    && !out.is_null())
                .then(|| CFType::wrap_under_create_rule(out))
            }
        }
        fn text(&self, key: &str) -> String {
            self.get(key)
                .and_then(|v| v.downcast::<CFString>())
                .map(|v| v.to_string())
                .unwrap_or_default()
        }
        fn node(&self, key: &str) -> Option<Node> {
            self.get(key)
                .filter(|v| v.type_of() == unsafe { AXUIElementGetTypeID() })
                .map(Node)
        }
        fn secure(&self) -> bool {
            self.text("AXRole") == "AXSecureTextField"
                || self.text("AXSubrole") == "AXSecureTextField"
                || self
                    .get("AXProtectedContent")
                    .and_then(|v| v.downcast::<CFBoolean>())
                    .is_some_and(bool::from)
        }
        fn frame(&self) -> Option<[f64; 4]> {
            let mut frame: [f64; 4] = [0.; 4];
            for (name, kind, offset) in [("AXPosition", 1, 0), ("AXSize", 2, 2)] {
                let value = self.get(name)?;
                // SAFETY: runtime type checked; CGPoint/CGSize are two f64s.
                unsafe {
                    if value.type_of() != AXValueGetTypeID()
                        || AXValueGetValue(
                            value.as_CFTypeRef(),
                            kind,
                            frame[offset..].as_mut_ptr().cast(),
                        ) == 0
                    {
                        return None;
                    }
                }
            }
            frame.iter().all(|v| v.is_finite()).then_some(frame)
        }
        fn supports_action(&self, wanted: &str) -> bool {
            let mut out = ptr::null();
            unsafe {
                if AXUIElementCopyActionNames(self.0.as_CFTypeRef(), &mut out) != 0 || out.is_null()
                {
                    return false;
                }
                let names = CFArray::<CFString>::wrap_under_create_rule(out);
                names.iter().any(|name| *name == wanted)
            }
        }
    }
    pub fn permissions() -> Permissions {
        Permissions {
            supported: true,
            accessibility: unsafe { AXIsProcessTrusted() },
            screen_recording: unsafe { CGPreflightScreenCaptureAccess() },
        }
    }
    pub fn target(id: &str) -> Result<Target, String> {
        if protected_app(id) {
            return Err("Ta aplikacja jest wyłączona ze sterowania (dane poufne, uprawnienia lub terminal).".into());
        }
        autoreleasepool(|_| {
            NSWorkspace::sharedWorkspace()
                .runningApplications()
                .iter()
                .find_map(|app| {
                    (app.bundleIdentifier()?.to_string() == id).then(|| Target {
                        app: id.into(),
                        name: app
                            .localizedName()
                            .map(|n| n.to_string())
                            .unwrap_or_else(|| id.into()),
                        pid: app.processIdentifier(),
                    })
                })
                .ok_or_else(|| {
                    "Aplikacja nie jest otwarta. Poproś o akcję open z jej identyfikatorem.".into()
                })
        })
    }
    const MAX_TREE_NODES: usize = 1200;
    const MAX_TREE_DEPTH: usize = 24;
    const MAX_RETURNED_ELEMENTS: usize = 300;
    fn is_browser_bundle(id: &str) -> bool {
        let lower = id.to_ascii_lowercase();
        [
            "com.brave.browser",
            "com.google.chrome",
            "org.chromium.chromium",
            "com.microsoft.edgemac",
            "com.vivaldi.vivaldi",
            "company.thebrowser.browser",
            "company.thebrowser.dia",
            "com.operasoftware.opera",
            "org.mozilla.firefox",
            "app.zen-browser.zen",
        ]
        .iter()
        .any(|prefix| {
            lower
                .strip_prefix(prefix)
                .is_some_and(|rest| rest.is_empty() || rest.starts_with('.'))
        })
    }
    fn request_web_accessibility(root: &Node) {
        let t = CFBoolean::true_value();
        for attr in ["AXManualAccessibility", "AXEnhancedUserInterface"] {
            let already = root
                .get(attr)
                .and_then(|v| v.downcast::<CFBoolean>())
                .is_some_and(bool::from);
            if !already {
                unsafe {
                    let _ = AXUIElementSetAttributeValue(
                        root.0.as_CFTypeRef(),
                        CFString::new(attr).as_concrete_TypeRef(),
                        t.as_CFTypeRef(),
                    );
                }
            }
        }
    }
    fn scan_window(window: &Node) -> Result<(Vec<(Node, Element)>, bool, bool), String> {
        let mut queue = VecDeque::new();
        queue.push_back((window.clone(), "0".to_string(), 0usize));
        let mut elements = Vec::new();
        let mut secure = false;
        let mut has_web = false;
        let mut count = 0usize;
        let until = Instant::now() + Duration::from_secs(3);
        while let Some((node, id, depth)) = queue.pop_front() {
            count += 1;
            if count > MAX_TREE_NODES || Instant::now() > until {
                break;
            }
            if node.secure() {
                secure = true;
                continue;
            }
            let role = node.text("AXRole");
            if role == "AXWebArea" {
                has_web = true;
            }
            let enabled = !node
                .get("AXEnabled")
                .and_then(|v| v.downcast::<CFBoolean>())
                .is_some_and(|v| !bool::from(v));
            if enabled
                && elements.len() < MAX_RETURNED_ELEMENTS
                && matches!(
                    role.as_str(),
                    "AXButton"
                        | "AXLink"
                        | "AXTextField"
                        | "AXTextArea"
                        | "AXCheckBox"
                        | "AXRadioButton"
                        | "AXMenuItem"
                        | "AXPopUpButton"
                        | "AXScrollArea"
                        | "AXWebArea"
                        | "AXStaticText"
                        | "AXHeading"
                )
            {
                if let Some([x, y, w, h]) = node.frame().filter(|r| r[2] > 0. && r[3] > 0.) {
                    let mut title = node.text("AXTitle");
                    if title.is_empty() {
                        title = node.text("AXDescription");
                    }
                    // Field contents are not collected. A static text node is a label, not a field.
                    if title.is_empty() && role == "AXStaticText" {
                        title = node.text("AXValue");
                    }
                    elements.push((
                        node.clone(),
                        Element {
                            id: id.clone(),
                            role: role.clone(),
                            title: title.chars().take(240).collect(),
                            x,
                            y,
                            w,
                            h,
                        },
                    ));
                }
            }
            if depth < MAX_TREE_DEPTH
                && !matches!(role.as_str(), "AXStaticText" | "AXTextField" | "AXTextArea" | "AXScrollBar")
                && let Some(children) = node.get("AXChildren").and_then(|v| v.downcast::<CFArray>())
            {
                for (i, p) in children.iter().enumerate().take(200) {
                    let child = unsafe { CFType::wrap_under_get_rule(*p) };
                    if child.type_of() == unsafe { AXUIElementGetTypeID() } {
                        queue.push_back((Node(child), format!("{id}.{i}"), depth + 1));
                    }
                }
            }
        }
        Ok((elements, secure, has_web))
    }
    fn tree_with_check(
        target: &Target,
        wait_for_web: bool,
        check: &dyn Fn() -> Result<(), String>,
    ) -> Result<(Node, Vec<(Node, Element)>, bool), String> {
        if self::target(&target.app)? != *target {
            return Err("Aplikacja zmieniła się. Odczytaj ją ponownie.".into());
        }
        let ptr = unsafe { AXUIElementCreateApplication(target.pid) };
        if ptr.is_null() {
            return Err("Nie można odczytać aplikacji.".into());
        }
        let root = Node(unsafe { CFType::wrap_under_create_rule(ptr) });
        unsafe {
            AXUIElementSetMessagingTimeout(ptr, 0.25);
        }
        // Chromium/Electron apps build the page AXWebArea lazily after AXEnhancedUserInterface / AXManualAccessibility.
        let browser = is_browser_bundle(&target.app);
        request_web_accessibility(&root);
        let read_window = || {
            root.node("AXFocusedWindow")
                .or_else(|| root.node("AXMainWindow"))
                .or_else(|| {
                    root.get("AXWindows")
                        .and_then(|v| v.downcast::<CFArray>())
                        .and_then(|arr| arr.get(0).map(|item| unsafe { CFType::wrap_under_get_rule(*item) }))
                        .filter(|v| v.type_of() == unsafe { AXUIElementGetTypeID() })
                        .map(Node)
                })
                .ok_or_else(|| "Aplikacja nie udostępnia okna przez Dostępność.".to_string())
        };
        let mut window = read_window()?;
        let (mut elements, mut secure, mut has_web) = scan_window(&window)?;
        if wait_for_web && browser && !has_web {
            let deadline = Instant::now() + Duration::from_millis(2400);
            while Instant::now() < deadline {
                check()?;
                std::thread::sleep(Duration::from_millis(120));
                request_web_accessibility(&root);
                window = read_window()?;
                (elements, secure, has_web) = scan_window(&window)?;
                if has_web {
                    break;
                }
            }
        }
        Ok((window, elements, secure))
    }
    fn find_web_scroll_anchor(
        container: &Node,
        viewport: [f64; 4],
        direction: Direction,
    ) -> Option<Node> {
        let mut queue = VecDeque::new();
        queue.push_back((container.clone(), 0usize));
        let mut candidates = Vec::new();
        let mut visited = 0usize;
        let until = Instant::now() + Duration::from_millis(1500);
        while let Some((node, depth)) = queue.pop_front() {
            visited += 1;
            if visited > 2500 || Instant::now() > until {
                break;
            }
            if node.secure() {
                continue;
            }
            let role = node.text("AXRole");
            if depth > 0
                && !matches!(role.as_str(), "AXScrollArea" | "AXWebArea" | "AXWindow")
                && let Some(frame) = node.frame()
                && !matches!(role.as_str(), "AXGroup" | "AXGenericElement" | "AXList")
            {
                candidates.push((node.clone(), frame));
            }
            if depth < 28
                && !matches!(role.as_str(), "AXStaticText" | "AXTextField" | "AXTextArea" | "AXScrollBar")
                && let Some(children) = node.get("AXChildren").and_then(|v| v.downcast::<CFArray>())
            {
                for p in children.iter().take(200) {
                    let child = unsafe { CFType::wrap_under_get_rule(*p) };
                    if child.type_of() == unsafe { AXUIElementGetTypeID() } {
                        queue.push_back((Node(child), depth + 1));
                    }
                }
            }
        }
        pick_scroll_anchor(viewport, direction, candidates)
    }
    fn scroll_via_scrollbar(container: &Node, direction: Direction) -> bool {
        let (bar_key, delta_sign) = match direction {
            Direction::Down => ("AXVerticalScrollBar", 1.0_f64),
            Direction::Up => ("AXVerticalScrollBar", -1.0_f64),
            Direction::Right => ("AXHorizontalScrollBar", 1.0_f64),
            Direction::Left => ("AXHorizontalScrollBar", -1.0_f64),
        };
        let Some(bar) = container.node(bar_key) else {
            return false;
        };
        let Some(current) = bar
            .get("AXValue")
            .and_then(|v| v.downcast::<CFNumber>())
            .and_then(|n| n.to_f64())
        else {
            return false;
        };
        let Some([_, _, vw, vh]) = container.frame() else {
            return false;
        };
        let content_span = container
            .get("AXChildren")
            .and_then(|v| v.downcast::<CFArray>())
            .map(|children| {
                children
                    .iter()
                    .filter_map(|p| {
                        let child = Node(unsafe { CFType::wrap_under_get_rule(*p) });
                        (child.text("AXRole") != "AXScrollBar")
                            .then(|| child.frame())
                            .flatten()
                    })
                    .map(|r| {
                        if matches!(direction, Direction::Up | Direction::Down) {
                            r[3]
                        } else {
                            r[2]
                        }
                    })
                    .fold(0.0_f64, f64::max)
            })
            .unwrap_or(0.0);
        let page = if matches!(direction, Direction::Up | Direction::Down) {
            vh
        } else {
            vw
        };
        let max_offset = content_span - page;
        let step = if max_offset > 2. {
            (page * 0.85 / max_offset).clamp(0.05, 1.0)
        } else {
            0.25
        };
        let next = (current + delta_sign * step).clamp(0.0, 1.0);
        if (next - current).abs() < 1e-4 {
            return false;
        }
        let key = CFString::new("AXValue");
        let mut settable = 0;
        unsafe {
            if AXUIElementIsAttributeSettable(
                bar.0.as_CFTypeRef(),
                key.as_concrete_TypeRef(),
                &mut settable,
            ) != 0
                || settable == 0
            {
                return false;
            }
            if AXUIElementSetAttributeValue(
                bar.0.as_CFTypeRef(),
                key.as_concrete_TypeRef(),
                CFNumber::from(next).as_CFTypeRef(),
            ) != 0
            {
                return false;
            }
        }
        bar.get("AXValue")
            .and_then(|v| v.downcast::<CFNumber>())
            .and_then(|n| n.to_f64())
            .is_some_and(|after| (after - current).abs() > 1e-4)
    }
    fn capture(
        target: &Target,
        window: &Node,
        check: &dyn Fn() -> Result<(), String>,
    ) -> Result<String, String> {
        let [x, y, w, h] = window.frame().ok_or("Okno nie ma wymiarów.")?;
        // Select an on-screen window belonging to exactly this process. Never capture the desktop.
        let ptr = unsafe { CGWindowListCopyWindowInfo(1, 0) };
        if ptr.is_null() {
            return Err("Nie można znaleźć okna.".into());
        }
        let list = unsafe { CFArray::<CFType>::wrap_under_create_rule(ptr) };
        let mut ids = Vec::new();
        for item in list.iter() {
            if item.type_of() != CFDictionary::<*const c_void, *const c_void>::type_id() {
                continue;
            }
            let dict = unsafe {
                CFDictionary::<CFString, CFType>::wrap_under_get_rule(item.as_CFTypeRef().cast())
            };
            let num = |key: &str| {
                dict.find(&CFString::new(key))
                    .and_then(|v| v.downcast::<CFNumber>())
                    .and_then(|v| v.to_i64())
            };
            if num("kCGWindowOwnerPID") != Some(target.pid as i64)
                || num("kCGWindowLayer") != Some(0)
            {
                continue;
            }
            let Some(raw) = dict.find(&CFString::new("kCGWindowBounds")) else {
                continue;
            };
            if raw.type_of() != CFDictionary::<*const c_void, *const c_void>::type_id() {
                continue;
            }
            let bounds = unsafe {
                CFDictionary::<CFString, CFType>::wrap_under_get_rule(raw.as_CFTypeRef().cast())
            };
            let val = |key: &str| {
                bounds
                    .find(&CFString::new(key))
                    .and_then(|v| v.downcast::<CFNumber>())
                    .and_then(|v| v.to_f64())
            };
            if [("X", x), ("Y", y), ("Width", w), ("Height", h)]
                .iter()
                .all(|(k, n)| val(k).is_some_and(|v| (v - n).abs() < 2.))
            {
                if let Some(id) = num("kCGWindowNumber") {
                    ids.push(id);
                }
            }
        }
        if ids.len() != 1 {
            return Err("Nie można jednoznacznie wskazać okna do zrzutu.".into());
        }
        let file = tempfile::Builder::new()
            .suffix(".png")
            .tempfile()
            .map_err(|e| e.to_string())?;
        check()?;
        let status = crate::background::command("/usr/sbin/screencapture")
            .args(["-x", "-o", "-l", &ids[0].to_string()])
            .arg(file.path())
            .status()
            .map_err(|e| e.to_string())?;
        check()?;
        if !status.success() {
            return Err("Nie udało się odczytać obrazu okna.".into());
        }
        let bytes = std::fs::read(file.path()).map_err(|e| e.to_string())?;
        if bytes.len() > 16 * 1024 * 1024 {
            return Err("Obraz okna jest za duży.".into());
        }
        let image = image::load_from_memory(&bytes)
            .map_err(|e| e.to_string())?
            .thumbnail(1568, 1568);
        let mut out = std::io::Cursor::new(Vec::new());
        image
            .write_to(&mut out, image::ImageFormat::Png)
            .map_err(|e| e.to_string())?;
        use base64::Engine;
        Ok(base64::engine::general_purpose::STANDARD.encode(out.into_inner()))
    }
    pub fn observe(
        target: &Target,
        screenshot: bool,
        check: &dyn Fn() -> Result<(), String>,
    ) -> Result<(Vec<Element>, Option<String>), String> {
        check()?;
        let (window, items, secure) = tree_with_check(target, true, check)?;
        check()?;
        let image = if screenshot {
            if secure {
                return Err("Okno zawiera pole chronione. Zrzut jest zablokowany.".into());
            }
            Some(capture(target, &window, check)?)
        } else {
            None
        };
        check()?;
        Ok((items.into_iter().map(|(_, e)| e).collect(), image))
    }
    pub fn act(plan: &Plan, check: &dyn Fn() -> Result<(), String>) -> Result<Value, String> {
        check()?;
        if let Action::Open { app } = &plan.action {
            if protected_app(app) {
                return Err("Ta aplikacja jest wyłączona ze sterowania.".into());
            }
            let status = crate::background::command("/usr/bin/open")
                .args(["-b", app])
                .status()
                .map_err(|e| e.to_string())?;
            return if status.success() {
                Ok(json!({"ok":true,"via":"open"}))
            } else {
                Err("Nie można otworzyć aplikacji.".into())
            };
        }
        let (_, items, _) = tree_with_check(&plan.target, false, check)?;
        let expected = plan.element.as_ref().ok_or("Brak elementu.")?;
        let before_elements: Vec<Element> = items.iter().map(|(_, e)| e.clone()).collect();
        let (node, _) = items
            .into_iter()
            .find(|(_, e)| e == expected)
            .ok_or("Element zmienił się. Odczytaj aplikację ponownie.")?;
        check()?;
        match &plan.action {
            Action::Click { .. } => {
                let code = unsafe {
                    AXUIElementPerformAction(
                        node.0.as_CFTypeRef(),
                        CFString::new("AXPress").as_concrete_TypeRef(),
                    )
                };
                if code != 0 {
                    return Err(format!(
                        "Aplikacja nie potwierdziła czynności (AX_{code}). Sprawdź stan przed ponowieniem. Kursor nie został przejęty."
                    ));
                }
            }
            Action::Type { text, .. } => {
                if !matches!(expected.role.as_str(), "AXTextField" | "AXTextArea") || node.secure()
                {
                    return Err("To nie jest zwykłe pole tekstowe.".into());
                }
                let key = CFString::new("AXValue");
                let mut settable = 0;
                unsafe {
                    if AXUIElementIsAttributeSettable(
                        node.0.as_CFTypeRef(),
                        key.as_concrete_TypeRef(),
                        &mut settable,
                    ) != 0
                        || settable == 0
                    {
                        return Err("Aplikacja nie obsługuje wpisywania w tle w tym polu.".into());
                    }
                }
                check()?;
                let code = unsafe {
                    AXUIElementSetAttributeValue(
                        node.0.as_CFTypeRef(),
                        key.as_concrete_TypeRef(),
                        CFString::new(text).as_CFTypeRef(),
                    )
                };
                if code != 0 {
                    return Err(format!(
                        "Aplikacja nie potwierdziła czynności (AX_{code}). Sprawdź stan przed ponowieniem. Kursor nie został przejęty."
                    ));
                }
            }
            Action::Scroll { direction, .. } => {
                if !is_scrollable_role(&expected.role) {
                    return Err(format!(
                        "Element {} nie jest obszarem przewijania. Wskaż element treści strony lub obszaru przewijania (AXWebArea lub AXScrollArea).",
                        expected.role
                    ));
                }
                let viewport = [expected.x, expected.y, expected.w, expected.h];
                let action_name = match direction {
                    Direction::Up => "AXScrollUpByPage",
                    Direction::Down => "AXScrollDownByPage",
                    Direction::Left => "AXScrollLeftByPage",
                    Direction::Right => "AXScrollRightByPage",
                };
                let moved_since = |before: &[Element]| -> Result<bool, String> {
                    let deadline = Instant::now() + Duration::from_millis(450);
                    loop {
                        check()?;
                        std::thread::sleep(Duration::from_millis(90));
                        let (_, after_items, _) = tree_with_check(&plan.target, false, check)?;
                        let after_elements: Vec<Element> =
                            after_items.into_iter().map(|(_, e)| e).collect();
                        if scroll_changed(viewport, before, &after_elements) {
                            return Ok(true);
                        }
                        if Instant::now() >= deadline {
                            return Ok(false);
                        }
                    }
                };
                let mut moved = false;
                if node.supports_action(action_name) {
                    let code = unsafe {
                        AXUIElementPerformAction(
                            node.0.as_CFTypeRef(),
                            CFString::new(action_name).as_concrete_TypeRef(),
                        )
                    };
                    if code == 0 {
                        moved = moved_since(&before_elements)?;
                    }
                }
                if !moved && scroll_via_scrollbar(&node, *direction) {
                    moved = true;
                }
                if !moved
                    && let Some(anchor) = find_web_scroll_anchor(&node, viewport, *direction)
                {
                    check()?;
                    let code = unsafe {
                        AXUIElementPerformAction(
                            anchor.0.as_CFTypeRef(),
                            CFString::new("AXScrollToVisible").as_concrete_TypeRef(),
                        )
                    };
                    if code == 0 {
                        moved = moved_since(&before_elements)?;
                    }
                }
                if !moved {
                    return Err(
                        "Widok nie przesunął się (to już koniec strony albo element nie reaguje na przewijanie)."
                            .into(),
                    );
                }
            }
            _ => return Err("Nieobsługiwana czynność.".into()),
        }
        Ok(json!({"ok":true,"via":"accessibility","app":plan.target.app}))
    }
}
#[cfg(target_os = "macos")]
pub use mac::*;
#[cfg(target_os = "linux")]
pub use super::linux::*;
#[cfg(target_os = "windows")]
pub use super::win::*;
#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
pub fn permissions() -> Permissions {
    Permissions {
        supported: false,
        accessibility: false,
        screen_recording: false,
    }
}
#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
pub fn target(_: &str) -> Result<Target, String> {
    Err("Sterowanie komputerem nie jest dostępne na tym systemie.".into())
}
#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
pub fn observe(
    _: &Target,
    _: bool,
    _: &dyn Fn() -> Result<(), String>,
) -> Result<(Vec<Element>, Option<String>), String> {
    Err("Sterowanie komputerem nie jest dostępne na tym systemie.".into())
}
#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
pub fn act(_: &Plan, _: &dyn Fn() -> Result<(), String>) -> Result<Value, String> {
    Err("Sterowanie komputerem nie jest dostępne na tym systemie.".into())
}
