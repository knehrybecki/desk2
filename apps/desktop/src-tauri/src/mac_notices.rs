//! System notifications of this computer. On macOS straight through `UNUserNotificationCenter`: the Tauri plugin
//! cannot take a notification back nor replace it, and to hear of a click it keeps a thread for each one.
//! How long one stays on screen is not ours to say: "Persistent" is a choice of the owner in System Settings.

use tauri::AppHandle;

#[cfg(target_os = "macos")]
mod center {
    use block2::{DynBlock, RcBlock};
    use objc2::rc::Retained;
    use objc2::runtime::{Bool, NSObject, NSObjectProtocol, ProtocolObject};
    use objc2::{AnyThread, DefinedClass, define_class, msg_send};
    use objc2_foundation::{NSArray, NSError, NSString};
    use objc2_user_notifications::{
        UNAuthorizationOptions, UNMutableNotificationContent, UNNotification, UNNotificationDefaultActionIdentifier, UNNotificationPresentationOptions,
        UNNotificationRequest, UNNotificationResponse, UNNotificationSound, UNUserNotificationCenter, UNUserNotificationCenterDelegate,
    };
    use std::sync::OnceLock;
    use tauri::AppHandle;

    pub struct Ivars {
        app: AppHandle,
    }

    define_class!(
        // SAFETY: NSObject has no requirements for subclasses and there is no Drop.
        #[unsafe(super(NSObject))]
        #[name = "DeskNoticeDelegate"]
        #[ivars = Ivars]
        struct Delegate;

        unsafe impl NSObjectProtocol for Delegate {}

        unsafe impl UNUserNotificationCenterDelegate for Delegate {
            /// Desk is in front, but the conversation is not (`owner_events::tell` has checked that).
            #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
            fn will_present(&self, _: &UNUserNotificationCenter, _: &UNNotification, done: &DynBlock<dyn Fn(UNNotificationPresentationOptions)>) {
                done.call((UNNotificationPresentationOptions::Banner | UNNotificationPresentationOptions::List | UNNotificationPresentationOptions::Sound,));
            }

            #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
            fn did_receive(&self, _: &UNUserNotificationCenter, response: &UNNotificationResponse, done: &DynBlock<dyn Fn()>) {
                // SAFETY: a constant string of the framework.
                if *response.actionIdentifier() == *unsafe { UNNotificationDefaultActionIdentifier } {
                    let chat = response.notification().request().identifier().to_string();
                    crate::owner_events::open(&self.ivars().app, &chat);
                }
                done.call(());
            }
        }
    );

    /// The center keeps only a weak link to its delegate.
    struct Kept(#[allow(dead_code)] Retained<Delegate>);
    // SAFETY: never touched again after it was given to the center.
    unsafe impl Send for Kept {}
    unsafe impl Sync for Kept {}
    static DELEGATE: OnceLock<Kept> = OnceLock::new();

    pub fn setup(app: &AppHandle) {
        let delegate = Delegate::alloc().set_ivars(Ivars { app: app.clone() });
        // SAFETY: the plain `init` of NSObject.
        let delegate: Retained<Delegate> = unsafe { msg_send![super(delegate), init] };
        let center = UNUserNotificationCenter::currentNotificationCenter();
        center.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        let _ = DELEGATE.set(Kept(delegate));
        let answered = RcBlock::new(|granted: Bool, error: *mut NSError| {
            if !granted.as_bool() {
                // SAFETY: null or a valid error for the time of the call.
                let why = unsafe { error.as_ref() }.map(|e| e.localizedDescription().to_string()).unwrap_or_default();
                eprintln!("notifications: not allowed by macOS {why}");
            }
        });
        center.requestAuthorizationWithOptions_completionHandler(UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound, &answered);
    }

    pub fn show(chat: &str, title: &str, body: &str) {
        let content = UNMutableNotificationContent::new();
        content.setTitle(&NSString::from_str(title));
        content.setBody(&NSString::from_str(body));
        content.setSound(Some(&UNNotificationSound::defaultSound()));
        // The conversation is the identifier: what is newer in it replaces the older.
        let request = UNNotificationRequest::requestWithIdentifier_content_trigger(&NSString::from_str(chat), &content, None);
        let sent = RcBlock::new(|error: *mut NSError| {
            // SAFETY: null or a valid error for the time of the call.
            if let Some(e) = unsafe { error.as_ref() } {
                eprintln!("notifications: {}", e.localizedDescription());
            }
        });
        UNUserNotificationCenter::currentNotificationCenter().addNotificationRequest_withCompletionHandler(&request, Some(&sent));
    }

    pub fn clear(chats: Vec<String>) {
        let ids: Vec<_> = chats.iter().map(|c| NSString::from_str(c)).collect();
        UNUserNotificationCenter::currentNotificationCenter().removeDeliveredNotificationsWithIdentifiers(&NSArray::from_retained_slice(&ids));
    }
}

/// The center of macOS ends a program that is not in an `.app`, such as `tauri dev` and the tests.
#[cfg(target_os = "macos")]
fn has_center() -> bool {
    crate::env::running_inside_app_bundle()
}

pub fn setup(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    if has_center() {
        center::setup(app);
    }
    let _ = app;
}

/// A newer one of the same conversation takes the place of the older one. A click opens the conversation.
pub fn show<R: tauri::Runtime>(app: &AppHandle<R>, chat: &str, title: &str, body: &str) {
    #[cfg(target_os = "macos")]
    if has_center() {
        return center::show(chat, title, body);
    }
    let _ = chat;
    use tauri_plugin_notification::NotificationExt;
    let _ = app.notification().builder().title(title).body(body).show();
}

/// The page of macOS where the owner chooses whether the notifications of Desk stay on the screen.
#[tauri::command]
pub fn open_notification_settings() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let done = std::process::Command::new("/usr/bin/open").arg("x-apple.systempreferences:com.apple.Notifications-Settings.extension").status();
        done.map_err(|e| e.to_string()).and_then(|s| if s.success() { Ok(()) } else { Err(s.to_string()) })
    }
    #[cfg(not(target_os = "macos"))]
    Err("macOS".into())
}

pub fn clear(chats: Vec<String>) {
    #[cfg(target_os = "macos")]
    if has_center() && !chats.is_empty() {
        center::clear(chats);
    }
    let _ = chats;
}
