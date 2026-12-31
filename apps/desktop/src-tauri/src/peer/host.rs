//! Carries out what another computer asked for (`Ask`), through the same code as the window and the phone.
//! `remote.rs` has already checked the right, Desk's lock and that the computer is still paired.

use super::{Ask, When};
use crate::phone::Action;
use crate::phone_window::{self, Miss};
use crate::{chat, hooks, inbox, phone_host};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

/// How long the window may take, beside the seconds for which it may hold the answer.
const WINDOW: Duration = Duration::from_secs(20);
const LOOK: Duration = Duration::from_millis(500);
const COUNT: Duration = Duration::from_secs(3);

/// Whoever sits here sees who works with this computer, whatever that one says about itself (`src/peer/lookers.ts`): from
/// the beginning of what it asked for to its end, also when that fails or panics.
struct Seen<'a>(&'a AppHandle, &'a str);

impl<'a> Seen<'a> {
    fn begin(app: &'a AppHandle, node: &'a str) -> Self {
        let seen = Self(app, node);
        seen.tell(true);
        seen
    }
    fn tell(&self, busy: bool) {
        let _ = self.0.emit_to("main", "remote://acted", json!({ "node": self.1, "busy": busy }));
    }
}

impl Drop for Seen<'_> {
    fn drop(&mut self) {
        self.tell(false);
    }
}

/// `node`: the computer that asks. `alive`: false once it may not have the answer any more.
pub(crate) fn run(app: &AppHandle, node: &str, ask: Ask, alive: &dyn Fn() -> bool) -> Result<Value, String> {
    let _seen = ask.acts().then(|| Seen::begin(app, node));
    match ask {
        Ask::Notices { after, wait, talks } => Ok(notices(app, after.as_deref(), Duration::from_secs(wait.min(super::MAX_WAIT).into()), talks, alive)),
        Ask::NoticeAnswer { id, allow, text } => {
            inbox::act(app, inbox::Act::Answer { id, allow, text }, "computer").map_err(|e| if e == inbox::STALE { "stale".into() } else { e })?;
            Ok(json!({}))
        }
        Ask::NoticeSeen { chat } => {
            inbox::act(app, inbox::Act::Seen { chat }, "computer")?;
            Ok(json!({}))
        }
        Ask::Answer { slug, request, allow, always, answers, held } => {
            if allow {
                crate::brake::consent::from_computer(&request, &answers, held);
            }
            window(app, json!({ "kind": "peerAnswer", "slug": slug, "request": request, "allow": allow, "always": always, "answers": answers }), WINDOW)
        }
        Ask::Say { key, slug, text, files } => {
            phone_host::own_files(&files)?;
            let files = phone_host::picked(&files)?;
            // The window keeps the keys: a message that came twice is one message, also after the page was drawn anew.
            window(app, json!({ "kind": "peerSay", "key": format!("{node}:{key}"), "slug": slug, "text": text, "files": files }), WINDOW)
        }
        Ask::Interrupt { slug } => window(app, json!({ "kind": "interrupt", "slug": slug }), WINDOW),
        Ask::Queue { slug, id, mode } => match mode {
            When::Send => window(app, json!({ "kind": "peerQueueSend", "slug": slug, "id": id }), WINDOW),
            mode => window(app, json!({ "kind": "queue", "slug": slug, "id": id, "mode": mode }), WINDOW),
        },
        Ask::Open { key, project, agent, branch, account } => once(&format!("{node}:{key}"), || {
            let slug = phone_host::open_quietly(app, project, agent, branch, account)?;
            window(app, json!({ "kind": "peerOpened", "slug": slug }), WINDOW)?;
            Ok(json!({ "slug": slug }))
        }),
        Ask::NewTalk { key } => once(&format!("{node}:{key}"), || window(app, json!({ "kind": "peerNewTalk" }), WINDOW)),
        Ask::Talk { slug, act, project } => window(app, json!({ "kind": "peerTalk", "slug": slug, "act": act, "project": project }), WINDOW),
        Ask::Close { slug } => phone_host::run(app, node, Action::CloseSession { slug }),
        Ask::Upload { id, name, offset, data } => phone_host::run(app, node, Action::Upload { id, name, offset, data }),
        Ask::Picture { slug, path, width, offset } => phone_host::run(app, node, Action::Picture { slug, path, width, offset }),
        Ask::Board { .. } | Ask::Talks { .. } | Ask::Chats { .. } | Ask::Older { .. } | Ask::Configure { .. } | Ask::Catalog => {
            let mut what = json!(ask);
            let kind = match &ask {
                Ask::Board { .. } => "peerBoard",
                Ask::Talks { .. } => "peerTalks",
                Ask::Chats { .. } => "peerChats",
                Ask::Older { .. } => "peerOlder",
                Ask::Configure { .. } => "peerConfigure",
                _ => "peerCatalog",
            };
            // Whose request it is: a newer one of the same computer ends the one before.
            (what["kind"], what["wait"], what["from"]) = (json!(kind), json!(ask.wait()), json!(node));
            window(app, what, WINDOW + Duration::from_secs(ask.wait().into()))
        }
    }
}

/// Only the window has the conversations. Its `null` says that the session is open as a terminal there, and `{ stale: true }`
/// that somebody was faster.
fn window(app: &AppHandle, ask: Value, time: Duration) -> Result<Value, String> {
    let answer = phone_window::ask(app, &ask, time).map_err(|miss| match miss {
        Miss::Silent => tr!("Okno Deska na tamtym komputerze nie odpowiada.", "The Desk window on that computer does not answer.").to_string(),
        Miss::Failed(why) => why,
    })?;
    if answer["stale"] == true {
        return Err("stale".into());
    }
    Ok(if answer.is_null() { json!({ "terminal": true }) } else { answer })
}

/// Whether the other computer can show this conversation: it is told of nothing that it could not open. Bots and mockups
/// have no screen there yet, and Rozmowy only where the Desk is new enough to ask for them.
fn shown_there(chat: &str, talks: bool) -> bool {
    !chat.is_empty() && (!chat.contains(':') || (talks && chat.strip_prefix("talk:").is_some_and(|id| !id.is_empty() && !id.contains(':'))))
}

/// What waits for the owner here and what has ended, of sessions and conversations. Held until something changes.
fn notices(app: &AppHandle, after: Option<&str>, wait: Duration, talks: bool, alive: &dyn Fn() -> bool) -> Value {
    let until = Instant::now() + wait;
    let (mut seen, mut counted) = (inbox::changes(), Instant::now());
    loop {
        let mut view = inbox::for_phone(app);
        let shown = |chat: &Value| chat.as_str().is_some_and(|c| shown_there(c, talks));
        for (key, of) in [("rows", Some("chat")), ("dots", None)] {
            if let Some(all) = view[key].as_array_mut() {
                all.retain(|row| shown(of.map_or(row, |of| &row[of])));
            }
        }
        let body = json!({ "working": working(app, talks), "rows": view["rows"], "dots": view["dots"] });
        let rev = rev_of(&body);
        if after != Some(rev.as_str()) || Instant::now() >= until || !alive() {
            let same = after == Some(rev.as_str());
            return if same { json!({ "rev": rev, "same": true }) } else { with_rev(body, &rev) };
        }
        // The list is read again only when it changed, the count of those that work every few seconds.
        while Instant::now() < until && alive() && inbox::changes() == seen && counted.elapsed() < COUNT {
            std::thread::sleep(LOOK);
        }
        (seen, counted) = (inbox::changes(), Instant::now());
    }
}

fn working(app: &AppHandle, talks: bool) -> usize {
    let chats = app.state::<chat::Chats>();
    let answers = chats.running().iter().filter(|(id, _)| id.starts_with("seschat:") || (talks && id.starts_with("chat-"))).count();
    answers + app.state::<crate::App>().states(&chats).iter().filter(|s| s.state == hooks::State::Working).count()
}

fn with_rev(mut body: Value, rev: &str) -> Value {
    body["rev"] = json!(rev);
    body
}

fn rev_of(body: &Value) -> String {
    use std::hash::{Hash, Hasher};
    let mut hash = std::hash::DefaultHasher::new();
    body.to_string().hash(&mut hash);
    format!("{:016x}", hash.finish())
}

/// `None`: on its way.
static DONE: Mutex<Option<HashMap<String, (Instant, Option<Value>)>>> = Mutex::new(None);
static READY: Condvar = Condvar::new();

/// Does the work of this key only once. Asked again, for example after the connection was lost on the way back, it answers
/// the same. What failed may be tried again.
fn once(key: &str, work: impl FnOnce() -> Result<Value, String>) -> Result<Value, String> {
    let (mut all, late) = READY
        .wait_timeout_while(DONE.lock().unwrap_or_else(|e| e.into_inner()), WINDOW, |all| all.as_ref().and_then(|a| a.get(key)).is_some_and(|(_, done)| done.is_none()))
        .unwrap_or_else(|e| e.into_inner());
    let known = all.get_or_insert_default();
    known.retain(|_, (at, done)| done.is_none() || at.elapsed() < Duration::from_secs(60 * 60));
    match known.get(key) {
        Some((_, Some(done))) => return Ok(done.clone()),
        Some(_) if late.timed_out() => return Err(tr!("To jeszcze trwa.", "This is still going on.").into()),
        _ => known.insert(key.into(), (Instant::now(), None)),
    };
    drop(all);
    // Also when the work panics: the key must not stay taken.
    struct Free<'a>(&'a str, Option<Value>);
    impl Drop for Free<'_> {
        fn drop(&mut self) {
            let mut all = DONE.lock().unwrap_or_else(|e| e.into_inner());
            let known = all.get_or_insert_default();
            match self.1.take() {
                Some(done) => known.insert(self.0.into(), (Instant::now(), Some(done))),
                None => known.remove(self.0),
            };
            READY.notify_all();
        }
    }
    let mut free = Free(key, None);
    let done = work();
    free.1 = done.as_ref().ok().cloned();
    done
}

/// Whether a file from another computer may be named in a message: only what that computer itself has sent.
pub(crate) fn sent_here(file: &str, folder: &Path) -> bool {
    Path::new(file).starts_with(folder) && !file.contains("..")
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A Desk from before Rozmowy would open a session of that name, which is not there.
    #[test]
    fn an_older_desk_is_told_only_of_sessions() {
        assert!(shown_there("shop-claude-1", false) && shown_there("shop-claude-1", true));
        assert!(!shown_there("talk:chat-1", false) && shown_there("talk:chat-1", true));
        for other in ["", "bot:b1", "mockup:m1", "talk:", "talk:session:x"] {
            assert!(!shown_there(other, true), "{other}");
        }
    }

    /// A reply lost on the way makes the other side ask again: that must not open a second session.
    #[test]
    fn the_same_key_does_the_work_once_and_a_failure_can_be_tried_again() {
        let times = std::sync::atomic::AtomicUsize::new(0);
        let work = || {
            times.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            std::thread::sleep(Duration::from_millis(50));
            Ok(json!({ "slug": "a" }))
        };
        std::thread::scope(|s| {
            for _ in 0..3 {
                s.spawn(|| assert_eq!(once("t:1", work), Ok(json!({ "slug": "a" }))));
            }
        });
        assert_eq!(times.load(std::sync::atomic::Ordering::SeqCst), 1);
        assert!(once("t:2", || Err("no disk".into())).is_err());
        assert_eq!(once("t:2", || Ok(json!(1))), Ok(json!(1)));
    }
}
