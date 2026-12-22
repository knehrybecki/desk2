//! The pages in the panels of the bar, on macOS. A page is made in a hidden
//! Tauri window, which gives it the bridge to Rust, and then lives in a panel.
use super::shape::Size;
use objc2::{
    msg_send,
    rc::Retained,
    runtime::{AnyClass, Bool, MessageReceiver, NSObject, Sel},
    sel,
};
use objc2_app_kit::NSView;
use tauri::{
    AppHandle, Manager, WebviewUrl, WebviewWindowBuilder, utils::config::BackgroundThrottlingPolicy,
};

/// Makes the page once and keeps it, so it is there at once the next time.
/// `adopt` moves it to its panel.
pub fn make(
    app: &AppHandle,
    label: &str,
    file: &str,
    size: Size,
    adopt: fn(Retained<NSView>),
) -> Result<(), String> {
    if app.get_webview_window(label).is_some() {
        return Ok(());
    }
    let window = WebviewWindowBuilder::new(app, label, WebviewUrl::App(file.into()))
        .title("Desk")
        .inner_size(size.0, size.1)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .visible(false)
        .focused(false)
        .accept_first_mouse(true)
        .background_throttling(BackgroundThrottlingPolicy::Disabled)
        .build()
        .map_err(|e| e.to_string())?;
    window
        .with_webview(move |view| {
            // SAFETY: a live WKWebView, which is an NSView, on the main thread.
            if let Some(page) = unsafe { Retained::retain(view.inner().cast::<NSView>()) } {
                adopt(page);
            }
        })
        .map_err(|e| e.to_string())
}

/// Desk's own window does the work of the bar, mostly while nobody sees it. WebKit
/// would then run its timers once a second, too late to notice that the person has
/// taken the mouse. The `backgroundThrottling` of Tauri leaves timers as they are.
pub fn keep_time(app: &AppHandle) {
    let (Some(slow), Some(window)) = (slow_timers(), app.get_webview("main")) else { return };
    let _ = window.with_webview(move |view| {
        // SAFETY: a live WKWebView on the main thread, and a setter that its
        // preferences have and that takes a BOOL.
        unsafe {
            let view: &NSObject = &*view.inner().cast();
            let configuration: Retained<NSObject> = msg_send![view, configuration];
            let preferences: Retained<NSObject> = msg_send![&configuration, preferences];
            let _: () = MessageReceiver::send_message(&*preferences, slow, (Bool::NO,));
        }
    });
}

/// WebKit's switch for the slow timers of a page nobody sees, if this macOS has it.
fn slow_timers() -> Option<Sel> {
    let setter = sel!(_setHiddenPageDOMTimerThrottlingEnabled:);
    AnyClass::get(c"WKPreferences")?.instance_method(setter).map(|_| setter)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn this_macos_can_run_the_timers_of_an_unseen_page_at_full_speed() {
        assert!(slow_timers().is_some());
    }
}
