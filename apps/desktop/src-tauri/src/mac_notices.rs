//! System notifications of this computer. On macOS straight through `UNUserNotificationCenter`: the Tauri plugin
//! cannot take a notification back nor replace it, it has no buttons, and to hear of a click it keeps a thread for each
//! one. How long one stays on screen is not ours to say: "Persistent" is a choice of the owner in System Settings.

use tauri::AppHandle;

/// What a button of a notification does.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Press {
    Allow,
    Deny,
    /// A ready answer of a question.
    Say(String),
    Open,
    /// Start the bot whose run failed or was skipped.
    Run,
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
impl Press {
    fn id(&self) -> String {
        match self {
            Self::Allow => "allow".into(),
            Self::Deny => "deny".into(),
            Self::Open => "open".into(),
            Self::Run => "run".into(),
            Self::Say(text) => format!("say:{text}"),
        }
    }
    fn of(id: &str) -> Option<Self> {
        match id {
            "allow" => Some(Self::Allow),
            "deny" => Some(Self::Deny),
            "open" => Some(Self::Open),
            "run" => Some(Self::Run),
            _ =>id.strip_prefix("say:").map(|text| Self::Say(text.into())),
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub struct Banner {
    /// The conversation. A newer notification of the same one takes the place of the older one.
    pub chat: String,
    /// The entry of the list that the buttons answer.
    pub entry: String,
    pub title: String,
    pub subtitle: String,
    pub body: String,
    /// Shown instead when the owner told macOS to hide the content.
    pub hidden: String,
    /// macOS stacks what waits apart from what has finished.
    pub waits: bool,
    pub buttons: Vec<(Press, String)>,
}

#[cfg(target_os = "macos")]
mod center {
    use super::{Banner, Press};
    use block2::{DynBlock, RcBlock};
    use objc2::rc::Retained;
    use objc2::runtime::{Bool, NSObject, NSObjectProtocol, ProtocolObject};
    use objc2::{AnyThread, DefinedClass, define_class, msg_send};
    use objc2_foundation::{NSArray, NSError, NSSet, NSString};
    use objc2_user_notifications::{
        UNAuthorizationOptions, UNMutableNotificationContent, UNNotification, UNNotificationAction, UNNotificationActionOptions, UNNotificationCategory,
        UNNotificationCategoryOptions, UNNotificationDefaultActionIdentifier, UNNotificationPresentationOptions, UNNotificationRequest, UNNotificationResponse,
        UNNotificationSound, UNUserNotificationCenter, UNUserNotificationCenterDelegate,
    };
    use std::collections::VecDeque;
    use std::sync::{Mutex, OnceLock};
    use tauri::AppHandle;

    /// So many different rows of buttons are known to macOS at once: every question has its own.
    const KEEP: usize = 40;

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
                let action = response.actionIdentifier();
                // SAFETY: a constant string of the framework.
                let press = if *action == *unsafe { UNNotificationDefaultActionIdentifier } { Some(Press::Open) } else { Press::of(&action.to_string()) };
                if let Some(press) = press {
                    let request = response.notification().request();
                    let entry = request.content().targetContentIdentifier().map(|s| s.to_string()).unwrap_or_default();
                    crate::owner_events::pressed(&self.ivars().app, request.identifier().to_string(), entry, press);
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
        // The badge is the number on the icon in the Dock.
        center.requestAuthorizationWithOptions_completionHandler(UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound | UNAuthorizationOptions::Badge, &answered);
    }

    /// The rows of buttons that macOS knows, the newest last: what is hidden, and the buttons.
    type Row = (String, Vec<(Press, String)>);
    static ROWS: Mutex<VecDeque<Row>> = Mutex::new(VecDeque::new());

    fn name_of(row: &Row) -> String {
        serde_json::to_string(&(&row.0, row.1.iter().map(|(p, title)| (p.id(), title)).collect::<Vec<_>>())).unwrap_or_default()
    }

    fn category(row: &Row) -> Retained<UNNotificationCategory> {
        let actions: Vec<_> = row.1.iter().map(|(press, title)| {
            // An answer needs the owner of the computer, not only somebody at its lock screen.
            let options = if *press == Press::Open { UNNotificationActionOptions::Foreground } else { UNNotificationActionOptions::AuthenticationRequired };
            UNNotificationAction::actionWithIdentifier_title_options(&NSString::from_str(&press.id()), &NSString::from_str(title), options)
        }).collect();
        UNNotificationCategory::categoryWithIdentifier_actions_intentIdentifiers_hiddenPreviewsBodyPlaceholder_options(
            &NSString::from_str(&name_of(row)),
            &NSArray::from_retained_slice(&actions),
            &NSArray::new(),
            &NSString::from_str(&row.0),
            UNNotificationCategoryOptions::empty(),
        )
    }

    /// Makes the buttons known before the notification that has them; gives the name of their row.
    fn know(center: &UNUserNotificationCenter, row: Row) -> String {
        let name = name_of(&row);
        let mut rows = ROWS.lock().unwrap_or_else(|e| e.into_inner());
        let known = rows.contains(&row);
        rows.retain(|r| *r != row);
        rows.push_back(row);
        if !known {
            while rows.len() > KEEP {
                rows.pop_front();
            }
            let all: Vec<_> = rows.iter().map(category).collect();
            center.setNotificationCategories(&NSSet::from_retained_slice(&all));
        }
        name
    }

    pub fn show(new: Banner) {
        let center = UNUserNotificationCenter::currentNotificationCenter();
        let content = UNMutableNotificationContent::new();
        content.setTitle(&NSString::from_str(&new.title));
        content.setSubtitle(&NSString::from_str(&new.subtitle));
        content.setBody(&NSString::from_str(&new.body));
        content.setSound(Some(&UNNotificationSound::defaultSound()));
        content.setThreadIdentifier(&NSString::from_str(if new.waits { "waits" } else { "finished" }));
        content.setTargetContentIdentifier(Some(&NSString::from_str(&new.entry)));
        if !new.buttons.is_empty() || !new.hidden.is_empty() {
            content.setCategoryIdentifier(&NSString::from_str(&know(&center, (new.hidden, new.buttons))));
        }
        // The conversation is the identifier: what is newer in it replaces the older.
        let request = UNNotificationRequest::requestWithIdentifier_content_trigger(&NSString::from_str(&new.chat), &content, None);
        let sent = RcBlock::new(|error: *mut NSError| {
            // SAFETY: null or a valid error for the time of the call.
            if let Some(e) = unsafe { error.as_ref() } {
                eprintln!("notifications: {}", e.localizedDescription());
            }
        });
        center.addNotificationRequest_withCompletionHandler(&request, Some(&sent));
    }

    pub fn clear(chats: Vec<String>) {
        let ids: Vec<_> = chats.iter().map(|c| NSString::from_str(c)).collect();
        UNUserNotificationCenter::currentNotificationCenter().removeDeliveredNotificationsWithIdentifiers(&NSArray::from_retained_slice(&ids));
    }

    pub fn clear_all() {
        UNUserNotificationCenter::currentNotificationCenter().removeAllDeliveredNotifications();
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

/// A test keeps here what would be shown, so that nothing of it comes up on the screen.
#[cfg(test)]
#[derive(Default)]
pub struct Shown(pub std::sync::Mutex<Vec<Banner>>);

/// A click opens the conversation. Only macOS shows the buttons and what kind of a notice it is.
pub fn show<R: tauri::Runtime>(app: &AppHandle<R>, new: Banner) {
    #[cfg(test)]
    if let Some(shown) = tauri::Manager::try_state::<Shown>(app) {
        return shown.0.lock().unwrap().push(new);
    }
    #[cfg(target_os = "macos")]
    if has_center() {
        return center::show(new);
    }
    use tauri_plugin_notification::NotificationExt;
    let _ = app.notification().builder().title(new.title).body(new.body).show();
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

/// Desk was locked: what hangs already must not name anything either.
pub fn clear_all() {
    #[cfg(target_os = "macos")]
    if has_center() {
        center::clear_all();
    }
}

#[cfg(test)]
mod tests {
    use super::Press;

    #[test]
    fn a_button_is_known_by_its_name() {
        for press in [Press::Allow, Press::Deny, Press::Open, Press::Run, Press::Say("Tak: pokaż".into())] {
            assert_eq!(Press::of(&press.id()), Some(press));
        }
        // Closing a notification is no answer.
        assert_eq!(Press::of("com.apple.UNNotificationDismissActionIdentifier"), None);
    }
}
