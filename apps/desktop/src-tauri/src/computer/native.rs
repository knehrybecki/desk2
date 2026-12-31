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
    use std::{ffi::c_void, ptr};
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
    fn tree(target: &Target) -> Result<(Node, Vec<(Node, Element)>, bool), String> {
        if self::target(&target.app)? != *target {
            return Err("Aplikacja zmieniła się. Odczytaj ją ponownie.".into());
        }
        let ptr = unsafe { AXUIElementCreateApplication(target.pid) };
        if ptr.is_null() {
            return Err("Nie można odczytać aplikacji.".into());
        }
        let root = Node(unsafe { CFType::wrap_under_create_rule(ptr) });
        unsafe {
            AXUIElementSetMessagingTimeout(ptr, 0.2);
        }
        let window = root
            .node("AXFocusedWindow")
            .or_else(|| root.node("AXMainWindow"))
            .ok_or("Aplikacja nie udostępnia okna przez Dostępność.")?;
        let mut stack = vec![(window.clone(), "0".to_string(), 0)];
        let mut elements = Vec::new();
        let mut secure = false;
        let mut count = 0;
        let until = Instant::now() + Duration::from_secs(3);
        while let Some((node, id, depth)) = stack.pop() {
            count += 1;
            if count > 600 || Instant::now() > until {
                return Err("Odczyt aplikacji trwa zbyt długo. Spróbuj ponownie.".into());
            }
            if node.secure() {
                secure = true;
                continue;
            }
            let role = node.text("AXRole");
            let enabled = !node
                .get("AXEnabled")
                .and_then(|v| v.downcast::<CFBoolean>())
                .is_some_and(|v| !bool::from(v));
            if enabled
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
                        | "AXStaticText"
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
                            role,
                            title: title.chars().take(240).collect(),
                            x,
                            y,
                            w,
                            h,
                        },
                    ));
                }
            }
            if depth < 16
                && let Some(children) = node.get("AXChildren").and_then(|v| v.downcast::<CFArray>())
            {
                for (i, p) in children
                    .iter()
                    .enumerate()
                    .take(200)
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                {
                    let child = unsafe { CFType::wrap_under_get_rule(*p) };
                    if child.type_of() == unsafe { AXUIElementGetTypeID() } {
                        stack.push((Node(child), format!("{id}.{i}"), depth + 1));
                    }
                }
            }
        }
        Ok((window, elements, secure))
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
        let (window, items, secure) = tree(target)?;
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
        let (_, items, _) = tree(&plan.target)?;
        let expected = plan.element.as_ref().ok_or("Brak elementu.")?;
        let (node, _) = items
            .into_iter()
            .find(|(_, e)| e == expected)
            .ok_or("Element zmienił się. Odczytaj aplikację ponownie.")?;
        check()?;
        let code = match &plan.action {
            Action::Click { .. } => unsafe {
                AXUIElementPerformAction(
                    node.0.as_CFTypeRef(),
                    CFString::new("AXPress").as_concrete_TypeRef(),
                )
            },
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
                unsafe {
                    AXUIElementSetAttributeValue(
                        node.0.as_CFTypeRef(),
                        key.as_concrete_TypeRef(),
                        CFString::new(text).as_CFTypeRef(),
                    )
                }
            }
            Action::Scroll { direction, .. } => {
                let name = match direction {
                    Direction::Up => "AXScrollUpByPage",
                    Direction::Down => "AXScrollDownByPage",
                    Direction::Left => "AXScrollLeftByPage",
                    Direction::Right => "AXScrollRightByPage",
                };
                unsafe {
                    AXUIElementPerformAction(
                        node.0.as_CFTypeRef(),
                        CFString::new(name).as_concrete_TypeRef(),
                    )
                }
            }
            _ => return Err("Nieobsługiwana czynność.".into()),
        };
        if code != 0 {
            return Err(format!(
                "Aplikacja nie potwierdziła czynności (AX_{code}). Sprawdź stan przed ponowieniem. Kursor nie został przejęty."
            ));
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
