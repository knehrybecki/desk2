//! A picture of one display without Desk's own bar and drawings. It uses
//! ScreenCaptureKit, loaded when needed: linking it would stop Desk from
//! starting on systems older than macOS 12.3. Screenshots need macOS 14.
use super::{desktop::Display, frame::Rect};
use block2::RcBlock;
use objc2::{
    AnyThread, msg_send,
    rc::{Allocated, Retained, autoreleasepool},
    runtime::{AnyClass, AnyObject},
};
use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImageCompressionFactor};
use objc2_core_graphics::CGImage;
use objc2_foundation::{NSArray, NSBundle, NSDictionary, NSError, NSNumber, NSPoint, NSRect, NSSize, NSString};
use std::{
    ffi::CStr,
    sync::{OnceLock, mpsc},
    time::Duration,
};

const WAIT: Duration = Duration::from_secs(5);

/// Moves a retained object from the framework's queue to the waiting thread.
struct Handed(Retained<AnyObject>);
// SAFETY: SCShareableContent is an immutable snapshot, and only one thread
// uses it at a time: the queue hands it over and never touches it again.
unsafe impl Send for Handed {}

struct Kit {
    content: &'static AnyClass,
    filter: &'static AnyClass,
    configuration: &'static AnyClass,
    manager: &'static AnyClass,
}

fn kit() -> Option<&'static Kit> {
    static KIT: OnceLock<Option<Kit>> = OnceLock::new();
    KIT.get_or_init(|| {
        let path = NSString::from_str("/System/Library/Frameworks/ScreenCaptureKit.framework");
        // SAFETY: a framework of the system, whose loading runs no code of others.
        if !unsafe { NSBundle::bundleWithPath(&path)?.load() } {
            return None;
        }
        let class = |name: &CStr| AnyClass::get(name);
        Some(Kit {
            content: class(c"SCShareableContent")?,
            filter: class(c"SCContentFilter")?,
            configuration: class(c"SCStreamConfiguration")?,
            manager: class(c"SCScreenshotManager")?,
        })
    })
    .as_ref()
}

fn shareable_content(kit: &Kit) -> Option<Retained<AnyObject>> {
    let (tx, rx) = mpsc::channel();
    let done = RcBlock::new(move |content: *mut AnyObject, _error: *mut NSError| {
        // SAFETY: the handler gets a valid object or nil.
        let _ = tx.send(unsafe { Retained::retain(content) }.map(Handed));
    });
    // SAFETY: selector and types as in SCShareableContent.h; the framework copies the block.
    let _: () = unsafe {
        msg_send![
            kit.content,
            getShareableContentExcludingDesktopWindows: false,
            onScreenWindowsOnly: true,
            completionHandler: &*done
        ]
    };
    rx.recv_timeout(WAIT).ok().flatten().map(|content| content.0)
}

/// PNG of `area` (global points) of `display`, `size` pixels large, without
/// the windows in `hidden`. None: not available here, use another way.
pub(super) fn take(display: &Display, area: Rect, size: (u32, u32), hidden: &[u32]) -> Option<Vec<u8>> {
    take_as(display, area, size, hidden, png)
}

/// The same as a JPEG with everything in it: small and quick enough to show the screen on a phone.
pub(super) fn take_jpeg(display: &Display, area: Rect, size: (u32, u32)) -> Option<Vec<u8>> {
    take_as(display, area, size, &[], jpeg)
}

fn take_as(display: &Display, area: Rect, size: (u32, u32), hidden: &[u32], encode: fn(&CGImage) -> Option<Vec<u8>>) -> Option<Vec<u8>> {
    let kit = kit()?;
    autoreleasepool(|_| {
        let content = shareable_content(kit)?;
        // SAFETY: selectors and types as in the headers of ScreenCaptureKit.
        let (filter, configuration) = unsafe {
            let displays: Retained<NSArray<AnyObject>> = msg_send![&content, displays];
            let shown = displays.iter().find(|one| {
                let id: u32 = msg_send![&**one, displayID];
                id == display.id
            })?;
            let windows: Retained<NSArray<AnyObject>> = msg_send![&content, windows];
            let own: Vec<_> = windows
                .iter()
                .filter(|one| {
                    let id: u32 = msg_send![&**one, windowID];
                    hidden.contains(&id)
                })
                .collect();
            let own = NSArray::from_retained_slice(&own);
            let filter: Allocated<AnyObject> = msg_send![kit.filter, alloc];
            let filter: Retained<AnyObject> =
                msg_send![filter, initWithDisplay: &*shown, excludingWindows: &*own];
            let configuration: Retained<AnyObject> = msg_send![kit.configuration, new];
            let _: () = msg_send![&configuration, setWidth: size.0 as usize];
            let _: () = msg_send![&configuration, setHeight: size.1 as usize];
            let source = NSRect::new(
                NSPoint::new(area.x - display.bounds.x, area.y - display.bounds.y),
                NSSize::new(area.w, area.h),
            );
            let _: () = msg_send![&configuration, setSourceRect: source];
            let _: () = msg_send![&configuration, setShowsCursor: false];
            (filter, configuration)
        };
        let (tx, rx) = mpsc::channel();
        let done = RcBlock::new(move |image: *mut CGImage, _error: *mut NSError| {
            // SAFETY: the handler gets a valid image or null, valid during the call.
            let _ = tx.send(unsafe { image.as_ref() }.and_then(encode));
        });
        // SAFETY: selector and types as in SCScreenshotManager.h; the framework copies the block.
        let _: () = unsafe {
            msg_send![
                kit.manager,
                captureImageWithFilter: &*filter,
                configuration: &*configuration,
                completionHandler: &*done
            ]
        };
        rx.recv_timeout(WAIT).ok().flatten()
    })
}

fn jpeg(image: &CGImage) -> Option<Vec<u8>> {
    let bitmap = NSBitmapImageRep::initWithCGImage(NSBitmapImageRep::alloc(), image);
    let quality: Retained<AnyObject> = NSNumber::new_f64(0.55).into();
    // SAFETY: the compression factor is a number, as AppKit wants it.
    unsafe {
        let properties = NSDictionary::from_slices(&[NSImageCompressionFactor], &[&*quality]);
        bitmap.representationUsingType_properties(NSBitmapImageFileType::JPEG, &properties)
    }
    .map(|data| data.to_vec())
}

fn png(image: &CGImage) -> Option<Vec<u8>> {
    let bitmap = NSBitmapImageRep::initWithCGImage(NSBitmapImageRep::alloc(), image);
    // SAFETY: no properties, so none can have a wrong type.
    unsafe { bitmap.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new()) }
        .map(|data| data.to_vec())
}
