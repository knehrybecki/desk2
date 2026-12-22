//! `<link rel="preconnect">` and `<link rel="dns-prefetch">` load nothing, so the policy of a
//! page does not cover them; still, they reach a server and look up a name, and a name can
//! carry text out. WebKit counts both as pings and asks its content rules about them, also in
//! frames the page makes. Desk sends no pings itself, so its windows block them all.
use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, NSObject};
use objc2::msg_send;
use objc2_foundation::{NSError, NSString, NSURL};
use std::path::Path;
use tauri::{Runtime, Webview};

const RULES: &str = r#"[{"trigger":{"url-filter":".*","resource-type":["ping"]},"action":{"type":"block"}}]"#;

/// `dir` is where WebKit keeps the compiled rule.
pub fn block<R: Runtime>(webview: &Webview<R>, dir: &Path) {
    let dir = dir.to_path_buf();
    let done = webview.with_webview(move |view| {
        // SAFETY: a live WKWebView on the main thread; the types are those of WebKit's headers.
        let content = unsafe {
            let view: &NSObject = &*view.inner().cast();
            let configuration: Retained<NSObject> = msg_send![view, configuration];
            let content: Retained<NSObject> = msg_send![&configuration, userContentController];
            content
        };
        compile(&dir, move |rules| match rules {
            // SAFETY: a method of WKUserContentController that takes a WKContentRuleList.
            Ok(rules) => unsafe { msg_send![&content, addContentRuleList: rules] },
            Err(e) => eprintln!("artifacts: connection hints stay open: {e}"),
        });
    });
    if let Err(e) = done {
        eprintln!("artifacts: connection hints stay open: {e}");
    }
}

/// On the main thread, which also gets the answer.
fn compile(dir: &Path, then: impl Fn(Result<&NSObject, String>) + 'static) {
    if let Err(e) = std::fs::create_dir_all(dir) {
        return then(Err(e.to_string()));
    }
    let Some(class) = AnyClass::get(c"WKContentRuleListStore") else { return then(Err("no content rules in this WebKit".into())) };
    let url = NSURL::fileURLWithPath(&NSString::from_str(&dir.to_string_lossy()));
    let answer = RcBlock::new(move |rules: *mut NSObject, error: *mut NSError| {
        // SAFETY: WebKit hands over a live object or null.
        match unsafe { (rules.as_ref(), error.as_ref()) } {
            (Some(rules), _) => then(Ok(rules)),
            (None, error) => then(Err(error.map(|e| e.localizedDescription().to_string()).unwrap_or_default())),
        }
    });
    // SAFETY: the types are those of WebKit's headers; the store may be missing.
    unsafe {
        let store: Option<Retained<NSObject>> = msg_send![class, storeWithURL: &*url];
        if let Some(store) = store {
            let _: () = msg_send![
                &store,
                compileContentRuleListForIdentifier: &*NSString::from_str("no-connection-hints"),
                encodedContentRuleList: &*NSString::from_str(RULES),
                completionHandler: &*answer
            ];
        } else {
            eprintln!("artifacts: connection hints stay open: no store in {}", dir.display());
        }
    }
}
