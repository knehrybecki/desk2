//! Files dropped on the window or pasted into it, by path.
//!
//! The main webview handles drag and drop itself (`dragDropEnabled: false`, so
//! tiles can be dragged between lanes), and WebKit hides where a dropped or
//! pasted file lives: the page gets its bytes, not its path. macOS keeps the
//! last drag on the drag pasteboard and copied files on the general one, so the
//! page asks for the paths from its `drop` and `paste` handlers.

/// Paths of the files in the last drag; empty when there were none (or off macOS).
pub fn paths() -> Vec<String> {
    #[cfg(target_os = "macos")]
    {
        mac::paths(mac::dragged())
    }
    #[cfg(not(target_os = "macos"))]
    {
        Vec::new()
    }
}

/// Paths of the copied files; empty when something else is on the clipboard (or off macOS).
pub fn copied() -> Vec<String> {
    #[cfg(target_os = "macos")]
    {
        mac::paths(objc2_app_kit::NSPasteboard::generalPasteboard())
    }
    #[cfg(not(target_os = "macos"))]
    {
        Vec::new()
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use objc2::{ClassType, rc::Retained};
    use objc2_app_kit::{NSPasteboard, NSPasteboardNameDrag};
    use objc2_foundation::{NSArray, NSURL};

    pub fn dragged() -> Retained<NSPasteboard> {
        NSPasteboard::pasteboardWithName(unsafe { NSPasteboardNameDrag })
    }

    pub fn paths(pb: Retained<NSPasteboard>) -> Vec<String> {
        let classes = NSArray::from_slice(&[NSURL::class()]);
        // SAFETY: an array of classes and no options is what the method takes.
        let Some(items) = (unsafe { pb.readObjectsForClasses_options(&classes, None) }) else {
            return Vec::new();
        };
        items
            .iter()
            .filter_map(|item| {
                let url = item.downcast_ref::<NSURL>().filter(|u| u.isFileURL())?;
                // A file reference (file:///.file/id=...) becomes a path here. The system splits "ż" into
                // a letter and a mark; the page and the agents compare names with the usual "ż".
                let path = url.filePathURL()?.path()?;
                Some(path.precomposedStringWithCanonicalMapping().to_string())
            })
            .collect()
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use objc2::runtime::ProtocolObject;
        use objc2_foundation::NSString;

        #[test]
        fn reads_files_but_not_text_or_web_addresses() {
            let pb = NSPasteboard::pasteboardWithUniqueName();
            pb.clearContents();
            pb.writeObjects(&NSArray::from_retained_slice(&[ProtocolObject::from_retained(NSString::from_str("tekst"))]));
            assert!(paths(pb.clone()).is_empty());

            let file = tempfile::Builder::new().prefix("umowa żółta ").suffix(".pdf").tempfile().unwrap();
            let path = file.path().canonicalize().unwrap().to_string_lossy().into_owned();
            pb.clearContents();
            pb.writeObjects(&NSArray::from_retained_slice(&[
                ProtocolObject::from_retained(NSURL::fileURLWithPath(&NSString::from_str(&path))),
                ProtocolObject::from_retained(NSURL::URLWithString(&NSString::from_str("https://example.com/a.png")).unwrap()),
            ]));
            assert_eq!(paths(pb.clone()), [path]);
            // SAFETY: takes no arguments and returns nothing; the test's own pasteboard is not used again.
            let _: () = unsafe { objc2::msg_send![&*pb, releaseGlobally] };
        }
    }
}
