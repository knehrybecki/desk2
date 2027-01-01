//! Read a single frontmost window on a blocking worker. All retained AX
//! references stay on that worker and expire with this snapshot.
use super::{Element, Snapshot, frame::Rect, input, keys};
use core_foundation::{
    array::{CFArray, CFArrayRef},
    base::{CFType, CFTypeID, CFTypeRef, TCFType},
    boolean::CFBoolean,
    string::{CFString, CFStringRef},
};
use objc2::rc::autoreleasepool;
use objc2_app_kit::NSWorkspace;
use std::{
    ffi::c_void,
    ptr,
    time::{Duration, Instant},
};

#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXUIElementCreateApplication(pid: i32) -> CFTypeRef;
    fn AXUIElementGetTypeID() -> CFTypeID;
    fn AXUIElementGetPid(element: CFTypeRef, pid: *mut i32) -> i32;
    fn AXUIElementSetMessagingTimeout(element: CFTypeRef, seconds: f32) -> i32;
    fn AXUIElementCopyElementAtPosition(
        application: CFTypeRef,
        x: f32,
        y: f32,
        out: *mut CFTypeRef,
    ) -> i32;
    fn AXUIElementCopyAttributeValue(
        element: CFTypeRef,
        key: CFStringRef,
        out: *mut CFTypeRef,
    ) -> i32;
    fn AXUIElementCopyMultipleAttributeValues(
        element: CFTypeRef,
        keys: CFArrayRef,
        options: u32,
        out: *mut CFArrayRef,
    ) -> i32;
    fn AXUIElementPerformAction(element: CFTypeRef, action: CFStringRef) -> i32;
    fn AXUIElementSetAttributeValue(element: CFTypeRef, key: CFStringRef, value: CFTypeRef) -> i32;
    fn AXUIElementIsAttributeSettable(element: CFTypeRef, key: CFStringRef, settable: *mut u8) -> i32;
    fn AXUIElementCopyActionNames(element: CFTypeRef, out: *mut CFArrayRef) -> i32;
    fn AXValueCreate(kind: u32, data: *const c_void) -> CFTypeRef;
    fn AXValueGetTypeID() -> CFTypeID;
    fn AXValueGetValue(value: CFTypeRef, kind: u32, data: *mut c_void) -> u8;
}

pub(super) const POINT: u32 = 1;
pub(super) const SIZE: u32 = 2;
const RANGE: u32 = 4;
const NODE_LIMIT: usize = 4000;

// CGPoint and CGSize are both pairs of doubles on 64-bit macOS.
pub(super) fn pair(value: &CFType, kind: u32) -> Option<[f64; 2]> {
    let mut result = [0.0; 2];
    unsafe {
        (value.type_of() == AXValueGetTypeID()
            && AXValueGetValue(value.as_CFTypeRef(), kind, result.as_mut_ptr().cast()) != 0)
            .then_some(result)
    }
}
pub(super) fn string(v: &CFType) -> Option<String> {
    v.downcast::<CFString>()
        .map(|s| s.to_string())
        .filter(|s| !s.trim().is_empty())
}

#[derive(Clone, PartialEq)]
pub(super) struct Node(CFType);

impl Node {
    pub(super) fn from(v: CFType) -> Option<Self> {
        (v.type_of() == unsafe { AXUIElementGetTypeID() }).then_some(Self(v))
    }
    pub(super) fn application(pid: i32) -> Option<Self> {
        // SAFETY: Create returns an owned AXUIElement for the process, or null.
        unsafe {
            let p = AXUIElementCreateApplication(pid);
            (!p.is_null()).then(|| Self(CFType::wrap_under_create_rule(p)))
        }
    }
    /// How long to wait for an application that does not answer.
    pub(super) fn answer_within(self, seconds: f32) -> Self {
        // SAFETY: a live AXUIElement.
        let _ = unsafe { AXUIElementSetMessagingTimeout(self.0.as_CFTypeRef(), seconds) };
        self
    }
    /// What this application has at a point of the desktop.
    pub(super) fn at(&self, x: f64, y: f64) -> Option<Self> {
        let mut out = ptr::null();
        // SAFETY: Copy returns an owned element or an error code.
        let found = unsafe {
            let code = AXUIElementCopyElementAtPosition(
                self.0.as_CFTypeRef(),
                x as f32,
                y as f32,
                &mut out,
            );
            (code == 0 && !out.is_null()).then(|| CFType::wrap_under_create_rule(out))
        };
        found.and_then(Self::from)
    }
    pub(super) fn get(&self, key: &str) -> Option<CFType> {
        self.read(key).ok().flatten()
    }
    /// An attribute the element does not have is Ok(None); an application that
    /// did not answer is an error, and nothing may be concluded from it.
    pub(super) fn read(&self, key: &str) -> Result<Option<CFType>, i32> {
        const UNSUPPORTED: i32 = -25205;
        const NOT_IMPLEMENTED: i32 = -25208;
        const NO_VALUE: i32 = -25212;
        let mut out = ptr::null();
        // SAFETY: Copy returns an owned value or an error code.
        unsafe {
            let code = AXUIElementCopyAttributeValue(
                self.0.as_CFTypeRef(),
                CFString::new(key).as_concrete_TypeRef(),
                &mut out,
            );
            match code {
                0 => Ok((!out.is_null()).then(|| CFType::wrap_under_create_rule(out))),
                UNSUPPORTED | NOT_IMPLEMENTED | NO_VALUE => Ok(None),
                _ => Err(code),
            }
        }
    }
    pub(super) fn attributes(&self, keys: &CFArray<CFString>) -> Option<CFArray<CFType>> {
        self.try_attributes(keys).ok()
    }
    /// The same with the error code, for whoever must know that something was not read.
    pub(super) fn try_attributes(&self, keys: &CFArray<CFString>) -> Result<CFArray<CFType>, i32> {
        let mut out = ptr::null();
        // Copy returns a retained array of CF objects, including AX errors for missing attributes.
        unsafe {
            let code = AXUIElementCopyMultipleAttributeValues(
                self.0.as_CFTypeRef(),
                keys.as_concrete_TypeRef(),
                0,
                &mut out,
            );
            if code == 0 && !out.is_null() { Ok(CFArray::wrap_under_create_rule(out)) } else { Err(code) }
        }
    }

    /// The process the element belongs to.
    pub(super) fn pid(&self) -> Option<i32> {
        let mut pid = 0;
        // SAFETY: a live element and room for one number.
        (unsafe { AXUIElementGetPid(self.0.as_CFTypeRef(), &mut pid) } == 0).then_some(pid)
    }
    pub(super) fn key(&self) -> u64 {
        // SAFETY: a live CF object.
        unsafe { core_foundation::base::CFHash(self.0.as_CFTypeRef()) as u64 }
    }
    pub(super) fn text(&self, key: &str) -> String {
        self.get(key).as_ref().and_then(string).unwrap_or_default()
    }
    pub(super) fn node(&self, key: &str) -> Option<Self> {
        self.get(key).and_then(Self::from)
    }
    /// The elements in an array that an attribute gave.
    pub(super) fn all(value: &CFType) -> Vec<Self> {
        let Some(array) = value.downcast::<CFArray>() else { return Vec::new() };
        array
            .iter()
            // SAFETY: the array retains its CF objects; each gets a reference of its own.
            .filter_map(|item| Self::from(unsafe { CFType::wrap_under_get_rule(*item) }))
            .collect()
    }
    pub(super) fn list(&self, key: &str) -> Vec<Self> {
        self.get(key).as_ref().map(Self::all).unwrap_or_default()
    }
    pub(super) fn rect(&self) -> Option<Rect> {
        let [x, y] = pair(&self.get("AXPosition")?, POINT)?;
        let [w, h] = pair(&self.get("AXSize")?, SIZE)?;
        Some(Rect { x, y, w, h })
    }
    /// A password: its contents are never read and never written.
    pub(super) fn secret(&self) -> bool {
        self.text("AXSubrole") == "AXSecureTextField"
            || self.text("AXRole") == "AXSecureTextField"
            || self.get("AXProtectedContent").and_then(|v| v.downcast::<CFBoolean>()).is_some_and(bool::from)
    }
    pub(super) fn set(&self, key: &str, value: CFType) -> bool {
        let key = CFString::new(key);
        let mut settable = 0;
        // SAFETY: live CF objects; the call keeps none of them.
        unsafe {
            AXUIElementIsAttributeSettable(self.0.as_CFTypeRef(), key.as_concrete_TypeRef(), &mut settable) == 0
                && settable != 0
                && AXUIElementSetAttributeValue(self.0.as_CFTypeRef(), key.as_concrete_TypeRef(), value.as_CFTypeRef()) == 0
        }
    }
    /// Takes a window out of full screen or of the Dock; true when it was there.
    pub(super) fn full_screen(&self, on: bool) -> bool {
        self.turn("AXFullScreen", on)
    }
    pub(super) fn minimised(&self, on: bool) -> bool {
        self.turn("AXMinimized", on)
    }
    /// Sets a yes or no; true when it was the other one and could be set.
    fn turn(&self, key: &str, on: bool) -> bool {
        let now = self.get(key).and_then(|v| v.downcast::<CFBoolean>()).map(bool::from);
        now == Some(!on) && self.set(key, CFBoolean::from(on).as_CFType())
    }
    /// Puts a window there. A size is only taken where it fits, so the place is set before and after it.
    pub(super) fn place(&self, rect: Rect) -> bool {
        let value = |kind: u32, pair: [f64; 2]| {
            // SAFETY: a CGPoint and a CGSize are two doubles; Create returns an owned value or null.
            unsafe {
                let made = AXValueCreate(kind, pair.as_ptr().cast());
                (!made.is_null()).then(|| CFType::wrap_under_create_rule(made))
            }
        };
        let (Some(at), Some(size)) = (value(POINT, [rect.x, rect.y]), value(SIZE, [rect.w, rect.h])) else { return false };
        self.set("AXPosition", at.clone());
        let sized = self.set("AXSize", size);
        self.set("AXPosition", at) && sized
    }
    pub(super) fn selection(&self) -> Option<(usize, usize)> {
        let value = self.get("AXSelectedTextRange")?;
        let mut range = [0isize; 2];
        // SAFETY: the type is checked; a CFRange is a pair of CFIndex.
        let known = unsafe {
            value.type_of() == AXValueGetTypeID() && AXValueGetValue(value.as_CFTypeRef(), RANGE, range.as_mut_ptr().cast()) != 0
        };
        (known && range.iter().all(|n| *n >= 0)).then(|| (range[0] as usize, range[1] as usize))
    }
    pub(super) fn select(&self, (start, length): (usize, usize)) -> bool {
        let range = [start as isize, length as isize];
        // SAFETY: a CFRange is a pair of CFIndex; Create returns an owned value or null.
        let value = unsafe {
            let made = AXValueCreate(RANGE, range.as_ptr().cast());
            if made.is_null() {
                return false;
            }
            CFType::wrap_under_create_rule(made)
        };
        self.set("AXSelectedTextRange", value)
    }
    pub(super) fn can_press(&self) -> bool {
        self.takes_press().unwrap_or(false)
    }
    /// None when the application did not answer.
    pub(super) fn takes_press(&self) -> Option<bool> {
        /// It has no actions: unsupported (an attribute, an action), not implemented, no value. Any other code, such as of
        /// an application that is busy, tells nothing.
        const NONE: [i32; 4] = [-25205, -25206, -25208, -25212];
        let mut out = ptr::null();
        // SAFETY: Copy returns an owned array of strings or an error code.
        let names = unsafe {
            let code = AXUIElementCopyActionNames(self.0.as_CFTypeRef(), &mut out);
            if code != 0 || out.is_null() {
                return NONE.contains(&code).then_some(false);
            }
            CFArray::<CFString>::wrap_under_create_rule(out)
        };
        Some(names.iter().any(|name| *name == "AXPress"))
    }
    /// False: the control has refused. An application that is busy with the
    /// window it has just opened does not answer in time, and that is no refusal.
    pub(super) fn press(&self) -> bool {
        const CANNOT_COMPLETE: i32 = -25204;
        // SAFETY: a live element and a constant name.
        let code = unsafe { AXUIElementPerformAction(self.0.as_CFTypeRef(), CFString::new("AXPress").as_concrete_TypeRef()) };
        code == 0 || code == CANNOT_COMPLETE
    }
}

fn frontmost_window() -> Result<(String, String, Node, i32), String> {
    input::require_access()?;
    let (app, pid) = autoreleasepool(|_| {
        let front = NSWorkspace::sharedWorkspace().frontmostApplication()?;
        let name = front
            .localizedName()
            .map(|s| s.to_string())
            .unwrap_or_default();
        Some((name, front.processIdentifier()))
    })
    .ok_or("No frontmost application")?;

    let root = Node::application(pid)
        .ok_or("Cannot read the frontmost application")?
        .answer_within(0.5);
    let focused = ["AXFocusedWindow", "AXMainWindow"]
        .iter()
        .find_map(|k| root.get(k).and_then(Node::from))
        .ok_or("The frontmost app has no accessible window")?;
    let window = focused
        .get("AXTitle")
        .as_ref()
        .and_then(string)
        .unwrap_or_default();
    Ok((app, window, focused, pid))
}

/// Where the keyboard goes in this application.
pub(super) fn focus(pid: i32) -> keys::Focus {
    let node = Node::application(pid)
        .and_then(|app| app.answer_within(0.3).node("AXFocusedUIElement"))
        .map(|node| node.answer_within(0.3));
    match node {
        Some(node) if node.secret() => keys::Focus::Secret,
        Some(node) if matches!(node.text("AXRole").as_str(), "AXTextField" | "AXTextArea" | "AXComboBox" | "AXSearchField") => {
            keys::Focus::Field
        }
        _ => keys::Focus::Unknown,
    }
}

/// Frontmost application name and focused window title, without scanning the element tree.
pub(crate) fn active_window() -> Option<(String, String)> {
    let (app, window, _focused, _pid) = frontmost_window().ok()?;
    Some((app, window))
}

pub(super) fn snapshot() -> Result<Snapshot, String> {
    let (app, window, focused, pid) = frontmost_window()?;
    Ok(Snapshot {
        app,
        window,
        elements: scan(focused, pid),
    })
}

/// What the application has at a point: the thing itself first, then what it
/// lies in. As much as it tells in a moment: a person waits for the answer.
pub(super) fn chain_at(pid: i32, (x, y): (f64, f64)) -> Vec<(String, Rect)> {
    let deadline = Instant::now() + Duration::from_millis(300);
    let keys = ["AXRole", "AXPosition", "AXSize", "AXParent"].map(CFString::new);
    let keys = CFArray::from_CFTypes(&keys);
    let mut chain = Vec::new();
    let mut next = Node::application(pid).and_then(|app| app.answer_within(0.2).at(x, y));
    for _ in 0..6 {
        let Some(node) = next.take().filter(|_| Instant::now() < deadline) else { break };
        let Some(attrs) = node.answer_within(0.1).attributes(&keys) else { break };
        let role = attrs.get(0).and_then(|v| string(&v));
        let position = attrs.get(1).and_then(|v| pair(&v, POINT));
        let size = attrs.get(2).and_then(|v| pair(&v, SIZE));
        if let (Some(role), Some([x, y]), Some([w, h])) = (role, position, size) {
            chain.push((role, Rect { x, y, w, h }));
        }
        next = attrs.get(3).and_then(|v| Node::from(v.clone()));
    }
    chain
}

fn readable(role: &str) -> bool {
    matches!(
        role,
        "AXButton"
            | "AXLink"
            | "AXTextField"
            | "AXTextArea"
            | "AXComboBox"
            | "AXMenuItem"
            | "AXCheckBox"
            | "AXRadioButton"
            | "AXTab"
            | "AXPopUpButton"
            | "AXMenuButton"
            | "AXSwitch"
            | "AXStaticText"
            | "AXHeading"
    )
}

fn scan(root: Node, pid: i32) -> Vec<Element> {
    let keys = CFArray::from_CFTypes(
        &[
            "AXRole",
            "AXTitle",
            "AXDescription",
            "AXHelp",
            "AXPosition",
            "AXSize",
            "AXChildren",
            "AXEnabled",
            "AXHidden",
        ]
        .map(CFString::new),
    );
    let mut stack = vec![root];
    let mut found = Vec::new();
    let deadline = Instant::now() + Duration::from_secs(3);
    for index in 0..NODE_LIMIT {
        let Some(node) = stack.pop() else { break };
        if Instant::now() > deadline {
            break;
        }
        let Some(attrs) = node.attributes(&keys) else {
            continue;
        };
        let boolean = |i| attrs.get(i)?.downcast::<CFBoolean>().map(bool::from);
        if boolean(8) == Some(true) {
            continue;
        }
        if let Some(children) = attrs.get(6).and_then(|v| v.downcast::<CFArray>()) {
            let count = (children.len() as usize).min(NODE_LIMIT - index - 1 - stack.len());
            for i in (0..count).rev() {
                let Some(child) = children.get(i as _) else {
                    continue;
                };
                // SAFETY: AXChildren retains its CF objects. Take our own reference
                // while the array is still alive and verify the element's type.
                if let Some(child) = Node::from(unsafe { CFType::wrap_under_get_rule(*child) }) {
                    stack.push(child);
                }
            }
        }
        let Some(role) = attrs.get(0).and_then(|s| string(&s)) else {
            continue;
        };
        if !readable(&role) || boolean(7) == Some(false) {
            continue;
        }
        let Some([x, y]) = attrs.get(4).and_then(|s| pair(&s, POINT)) else {
            continue;
        };
        let Some([w, h]) = attrs.get(5).and_then(|s| pair(&s, SIZE)) else {
            continue;
        };
        if w <= 0. || h <= 0. {
            continue;
        }
        let title = (1..=3)
            .find_map(|i| attrs.get(i).and_then(|v| string(&v)))
            // Only static text may supply its value. Never read a text field's contents.
            .or_else(|| {
                (role == "AXStaticText")
                    .then(|| node.get("AXValue"))
                    .flatten()
                    .as_ref()
                    .and_then(string)
            })
            .unwrap_or_default();
        found.push(Element {
            id: format!("{pid}-{index}"),
            role,
            title,
            x,
            y,
            w,
            h,
        });
    }
    found.sort_by(|a, b| a.y.total_cmp(&b.y).then(a.x.total_cmp(&b.x)));
    found.truncate(150);
    found
}
