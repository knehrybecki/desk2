//! The bar's window on macOS: a panel that takes the keyboard without making
//! Desk the application in front.
//!
//! A window made by Tauri cannot do that. Focusing it activates Desk, and from
//! then on Desk sees, and would type into, itself instead of the application
//! the person works in. So the page is made in a hidden Tauri window, which
//! gives it the bridge to Rust, and then moved into this panel.
use super::{
    keys::{Edit, editing},
    shape::{Frame, PAGE, Size},
};
use objc2::{
    DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send,
    rc::Retained,
    runtime::{NSObject, NSObjectProtocol},
    sel,
};
use objc2_app_kit::{
    NSApplication, NSAutoresizingMaskOptions, NSBackingStoreType, NSColor, NSEvent,
    NSEventModifierFlags as Mods, NSEventType, NSPanel, NSResponder, NSScreen, NSView, NSWindow,
    NSWindowAnimationBehavior, NSWindowCollectionBehavior as Spaces, NSWindowStyleMask,
};
use objc2_foundation::{NSPoint, NSRect, NSSize};
use std::{
    cell::{Cell, OnceCell, RefCell},
    sync::atomic::{AtomicI64, Ordering},
};

/// Two above the menu bar, so the bar can grow out of the notch.
pub const LEVEL: isize = 26;

pub struct Ivars {
    /// What a click does while the bar is closed.
    call: Box<dyn Fn()>,
    closed: Cell<bool>,
}

define_class!(
    // SAFETY: NSPanel has no requirements for subclasses and there is no Drop.
    #[unsafe(super(NSPanel, NSWindow, NSResponder, NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "DeskBarPanel"]
    #[ivars = Ivars]
    struct BarPanel;

    impl BarPanel {
        /// Without a title bar a window gets no keyboard unless it says so. Closed,
        /// it must not say so: macOS would give it the keyboard when Desk starts,
        /// and what the person types elsewhere would be lost.
        #[unsafe(method(canBecomeKeyWindow))]
        fn can_become_key(&self) -> bool {
            !self.ivars().closed.get()
        }

        #[unsafe(method(canBecomeMainWindow))]
        fn can_become_main(&self) -> bool {
            false
        }

        /// The page has the first word.
        #[unsafe(method(performKeyEquivalent:))]
        fn key_equivalent(&self, event: &NSEvent) -> bool {
            // SAFETY: the same message, handed on to NSPanel.
            let done: bool = unsafe { msg_send![super(self), performKeyEquivalent: event] };
            done || self.command(event)
        }

        /// Closed, the panel is a clear place over the notch that opens the bar.
        #[unsafe(method(sendEvent:))]
        fn send_event(&self, event: &NSEvent) {
            if !self.ivars().closed.get() {
                // SAFETY: the same message, handed on to NSPanel.
                let _: () = unsafe { msg_send![super(self), sendEvent: event] };
            } else if event.r#type() == NSEventType::LeftMouseDown {
                (self.ivars().call)();
            }
        }
    }
);

impl BarPanel {
    /// What the page leaves would go to Desk's menu, so with Command it ends here.
    fn command(&self, event: &NSEvent) -> bool {
        let flags = event.modifierFlags();
        if !flags.contains(Mods::Command) {
            return false;
        }
        let key = event.charactersIgnoringModifiers().map(|c| c.to_string()).unwrap_or_default();
        let others = flags.intersects(Mods::Option | Mods::Control);
        if let Some(edit) = editing(&key, flags.contains(Mods::Shift), others) {
            let action = match edit {
                Edit::SelectAll => sel!(selectAll:),
                Edit::Copy => sel!(copy:),
                Edit::Cut => sel!(cut:),
                Edit::Paste => sel!(paste:),
                Edit::Undo => sel!(undo:),
                Edit::Redo => sel!(redo:),
            };
            let app = NSApplication::sharedApplication(self.mtm());
            // SAFETY: the standard editing actions, for whoever has the keyboard
            // in this panel; each takes its sender.
            unsafe { app.sendAction_to_from(action, None, Some(self)) };
        }
        true
    }
}

thread_local! {
    // AppKit's objects, touched on its thread only.
    static PANEL: OnceCell<Retained<BarPanel>> = const { OnceCell::new() };
    static PAGE_VIEW: RefCell<Option<Retained<NSView>>> = const { RefCell::new(None) };
}
/// The number of the panel's window; 0 before it is made.
static NUMBER: AtomicI64 = AtomicI64::new(0);

pub fn rect(frame: Frame) -> NSRect {
    NSRect::new(NSPoint::new(frame.x, frame.y), NSSize::new(frame.w, frame.h))
}

/// A clear window that stays above the others on every desktop, also over an
/// application that takes the whole screen.
pub fn float(panel: &NSPanel, level: isize) {
    // SAFETY: both panels live as long as Desk.
    unsafe { panel.setReleasedWhenClosed(false) };
    panel.setLevel(level);
    panel.setCollectionBehavior(
        Spaces::CanJoinAllSpaces
            | Spaces::FullScreenAuxiliary
            | Spaces::Stationary
            | Spaces::IgnoresCycle,
    );
    panel.setHidesOnDeactivate(false);
    panel.setCanHide(false);
    panel.setMovable(false);
    panel.setAnimationBehavior(NSWindowAnimationBehavior::None);
    panel.setOpaque(false);
    panel.setBackgroundColor(Some(&NSColor::clearColor()));
    panel.setHasShadow(false);
}

fn new_panel(call: Box<dyn Fn()>, main: MainThreadMarker) -> Retained<BarPanel> {
    let this = BarPanel::alloc(main).set_ivars(Ivars { call, closed: Cell::new(true) });
    // SAFETY: NSPanel's designated initializer. The style has to be given here:
    // set later, macOS would still activate Desk on a click.
    let panel: Retained<BarPanel> = unsafe {
        msg_send![
            super(this),
            initWithContentRect: rect(Frame { w: PAGE.0, h: PAGE.1, ..Frame::default() }),
            styleMask: NSWindowStyleMask::Borderless | NSWindowStyleMask::NonactivatingPanel,
            backing: NSBackingStoreType::Buffered,
            defer: false,
        ]
    };
    float(&panel, LEVEL);
    // Said aloud, it makes the clear parts catch clicks too.
    panel.setIgnoresMouseEvents(false);
    panel
}

fn with_panel<T>(work: impl FnOnce(&BarPanel) -> T) -> Option<T> {
    PANEL.with(|panel| panel.get().map(|panel| work(panel)))
}

/// Makes the panel once. `call` runs when the person clicks it while closed.
pub fn create(main: MainThreadMarker, call: impl Fn() + 'static) {
    PANEL.with(|slot| {
        let panel = slot.get_or_init(|| new_panel(Box::new(call), main));
        NUMBER.store(panel.windowNumber() as i64, Ordering::SeqCst);
    });
}

pub fn number() -> i64 {
    NUMBER.load(Ordering::SeqCst)
}

/// Moves the page out of its Tauri window into the panel.
pub fn adopt(page: Retained<NSView>) {
    with_panel(|panel| {
        let Some(content) = panel.contentView() else { return };
        page.setAutoresizingMask(NSAutoresizingMaskOptions::empty());
        page.setFrameSize(NSSize::new(PAGE.0, PAGE.1));
        content.addSubview(&page);
        PAGE_VIEW.replace(Some(page));
    });
}

/// The bar is drawn in the top middle of the page, so that is what stays put.
pub fn place(frame: Frame) {
    with_panel(|panel| panel.setFrame_display(rect(frame), false));
    PAGE_VIEW.with_borrow(|page| {
        if let Some(page) = page {
            page.setFrameOrigin(NSPoint::new((frame.w - PAGE.0) / 2., frame.h - PAGE.1));
        }
    });
}

/// Shows the open bar; `keyboard`: with the keyboard in it.
pub fn show(keyboard: bool) {
    with_panel(|panel| {
        panel.ivars().closed.set(false);
        if !keyboard {
            panel.orderFrontRegardless();
            return;
        }
        panel.makeKeyAndOrderFront(None);
        PAGE_VIEW.with_borrow(|page| {
            panel.makeFirstResponder(page.as_ref().map(|page| -> &NSResponder { page }));
        });
    });
}

/// Closed, the bar waits for a click over the notch, or not at all.
pub fn rest(over_the_notch: Option<Frame>) {
    with_panel(|panel| panel.ivars().closed.set(true));
    match over_the_notch {
        Some(frame) => {
            place(frame);
            with_panel(|panel| panel.orderFrontRegardless());
        }
        None => {
            with_panel(|panel| panel.orderOut(None));
        }
    }
}

/// Gives the keyboard back to the application in front; the bar stays visible.
/// True if the bar had it.
pub fn release_keyboard() -> bool {
    with_panel(|panel| {
        let had = panel.isKeyWindow();
        if had {
            panel.orderOut(None);
            panel.orderFrontRegardless();
        }
        had
    })
    .unwrap_or(false)
}

/// Desk's own clicks pass through the bar to what is below it.
pub fn let_clicks_through(on: bool) {
    with_panel(|panel| panel.setIgnoresMouseEvents(on));
}

/// Whether the panel stands over this point, in AppKit points.
pub fn covers(x: f64, y: f64) -> bool {
    with_panel(|panel| {
        let NSRect { origin, size } = panel.frame();
        let (x, y) = (x - origin.x, y - origin.y);
        panel.isVisible() && x >= 0. && x <= size.width && y >= 0. && y <= size.height
    })
    .unwrap_or(false)
}

/// The displays, the main one first.
pub fn displays(main: MainThreadMarker) -> Vec<(Frame, Option<Size>)> {
    NSScreen::screens(main)
        .iter()
        .map(|screen| {
            let NSRect { origin, size } = screen.frame();
            let frame = Frame { x: origin.x, y: origin.y, w: size.width, h: size.height };
            (frame, notch(&screen))
        })
        .collect()
}

fn notch(screen: &NSScreen) -> Option<Size> {
    // Macs with a notch have macOS 12 or newer.
    if !screen.respondsToSelector(sel!(safeAreaInsets)) {
        return None;
    }
    let height = screen.safeAreaInsets().top;
    let beside = screen.auxiliaryTopLeftArea().size.width + screen.auxiliaryTopRightArea().size.width;
    (height > 0. && beside > 0.).then(|| (screen.frame().size.width - beside, height))
}

pub fn pointer() -> (f64, f64) {
    let at = NSEvent::mouseLocation();
    (at.x, at.y)
}
