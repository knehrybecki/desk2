//! The one place where "it has finished / it waits / it asks / it failed" is born. Terminals (hooks), chats of the
//! page, bots, approvals of Desk's tools and mockups all come here, and from here one event goes once to each
//! phone (`remote_delivery.rs`), to the system notifications of this computer (`mac_notices.rs`) and to Desk's
//! window (`EVENT`), whatever that shows of it.

use crate::hooks::{Asks, SessionState, State as Hook};
use crate::remote_delivery::EventKind;
use crate::{App, layout, lock, mac_notices, remote, tiles};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, Runtime};

/// Every event the owner is told about, for the window of Desk.
pub const EVENT: &str = "owner://event";
/// The owner clicked a system notification: the window shows that conversation.
pub const OPEN: &str = "owner://open";
/// An older record of a hook is no news: Desk was off, or the file was only touched.
const FRESH_SECS: u64 = 120;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum What {
    Approval,
    Question,
    Mockup,
    Finished,
    Failed,
    BotReply,
    Call,
}

impl From<EventKind> for What {
    fn from(kind: EventKind) -> Self {
        match kind {
            EventKind::Approval => Self::Approval,
            EventKind::Finished => Self::Finished,
            EventKind::BotReply => Self::BotReply,
            EventKind::Call => Self::Call,
        }
    }
}

impl What {
    /// The switch in the notification settings that it belongs to.
    pub fn category(self) -> EventKind {
        match self {
            Self::Approval | Self::Question | Self::Mockup => EventKind::Approval,
            Self::Finished | Self::Failed => EventKind::Finished,
            Self::BotReply => EventKind::BotReply,
            Self::Call => EventKind::Call,
        }
    }
    /// For the lock screen of a phone: nothing about the session, its words or its tools.
    pub fn message(self) -> &'static str {
        match self {
            Self::Question => "Agent ma do Ciebie pytanie. Otwórz Desk i odpowiedz.",
            Self::Mockup => "Makieta czeka na Twoją ocenę. Otwórz Desk.",
            Self::Failed => "Praca agenta została przerwana. Szczegóły są w Desku.",
            _ => self.category().message(),
        }
    }
    pub fn english(self) -> &'static str {
        match self {
            Self::Question => "An agent has a question for you. Open Desk and answer.",
            Self::Mockup => "A mockup waits for your review. Open Desk.",
            Self::Failed => "The work of an agent was cut short. The details are in Desk.",
            _ => self.category().english(),
        }
    }
    /// A newer notice of the same group replaces the older one on the phone.
    pub fn group(self) -> &'static str {
        match self {
            Self::Question => "desk-question",
            Self::Mockup => "desk-mockup",
            Self::Failed => "desk-failed",
            _ => self.category().group(),
        }
    }
    /// Under the name of the agent and its folder, on this computer.
    fn on_mac(self) -> &'static str {
        match self {
            Self::Approval => tr!("Czeka na Twoją zgodę.", "Waits for your approval."),
            Self::Question => tr!("Ma do Ciebie pytanie.", "Has a question for you."),
            Self::Mockup => tr!("Ta makieta czeka na Twoją ocenę.", "This mockup is waiting for your review."),
            Self::Finished => tr!("Praca skończona.", "Finished."),
            Self::Failed => tr!("Praca przerwana: błąd albo limit konta.", "Cut short: an error or the limit of the account."),
            Self::BotReply => tr!("Nowa odpowiedź bota.", "A new reply from a bot."),
            Self::Call => tr!("Prosi o rozmowę.", "Asks for a call."),
        }
    }
    fn is_end(self) -> bool {
        matches!(self, Self::Finished | Self::Failed)
    }
}

pub struct News {
    /// Names this one event: a second one with the same id is dropped.
    pub id: String,
    pub what: What,
    /// The conversation as the phone knows it: a tile by its slug, `talk:<id>`, `bot:<id>`, or `mockup:<id>`.
    pub chat: String,
    /// Said instead of the agent and its folder.
    pub title: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Told<'a> {
    id: &'a str,
    what: What,
    chat: &'a str,
    at: u64,
}

/// What the main window has on screen, and the leads that will themselves speak of their sessions.
#[derive(Default)]
struct Seen {
    chats: HashSet<String>,
    leads: HashSet<String>,
}
static SEEN: Mutex<Option<Seen>> = Mutex::new(None);

fn seen<T>(look: impl FnOnce(&mut Seen) -> T) -> T {
    look(SEEN.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_default())
}

/// The end of a session is told by its lead, in one message for all of them. Its questions only the owner answers.
fn lead_tells(what: What, parent: Option<&str>, leads: &HashSet<String>) -> bool {
    what.is_end() && parent.is_some_and(|p| leads.contains(p))
}

/// The page tells what it shows after every change.
#[tauri::command(async)]
pub fn owner_looks(app: AppHandle, chats: HashSet<String>, leads: HashSet<String>) {
    seen(|s| *s = Seen { chats, leads });
    looked(&app);
}

/// The page is gone, so nothing is on screen and no lead speaks.
pub fn page_gone() {
    seen(|s| *s = Seen::default());
}

/// Takes the notifications of the conversations that the owner now has before their eyes off the screen.
pub fn looked(app: &AppHandle) {
    if at_window(app) {
        mac_notices::clear(seen(|s| s.chats.iter().cloned().collect()));
    }
}

/// Desk's window is the one the owner works in.
fn at_window<R: Runtime>(app: &AppHandle<R>) -> bool {
    !app.try_state::<lock::Lock>().is_some_and(|l| l.is_locked())
        && crate::main_window(app).is_some_and(|w| w.is_focused().unwrap_or(false) && w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(true))
}

pub fn tell(app: &AppHandle, news: News) {
    let News { id, what, chat, title } = news;
    let tile = match (app.try_state::<App>(), app.try_state::<crate::chat::Chats>()) {
        (Some(state), Some(chats)) if !chat.contains(':') => state.tiles(&chats).into_iter().find(|t| t.info.slug == chat),
        _ => None,
    };
    let parent = app.try_state::<App>().filter(|_| !chat.contains(':')).and_then(|s| tiles::parent_of(&s.hooks.state_dir, &chat));
    if seen(|s| lead_tells(what, parent.as_deref(), &s.leads)) {
        return;
    }
    // The owner hears that the disk is away (`worktree_disk/guard.rs`), and the work goes on when it is back.
    if what.is_end() && crate::worktree_disk::holds(&chat, tile.as_ref().map(|t| Path::new(&t.info.path))) {
        return;
    }
    let at = remote::now();
    // The queue of the phones also remembers what was told, across a restart of Desk.
    if app.try_state::<remote::RemoteState>().is_some_and(|r| r.push().tell(&id, what, &chat, at) == Ok(false)) {
        return;
    }
    let _ = app.emit_to("main", EVENT, Told { id: &id, what, chat: &chat, at });
    let info = tile.as_ref().map(|t| &t.info);
    let allowed = app.try_state::<App>().is_some_and(|s| layout::notifications_allowed(&layout::load(&s.layout_path), &chat, info.map(|i| i.path.as_str())));
    if allowed {
        let title = title.or_else(|| info.map(|i| place(&i.agent, &i.path)));
        show(app, &chat, title.as_deref().unwrap_or(tr!("Rozmowa", "Conversation")), what.on_mac());
    }
}

/// The end of a bot's run, for the window alone: the bot itself says where else its owner wants to hear of it.
pub fn bot_ended<R: Runtime>(app: &AppHandle<R>, run: &str, bot: &str, failed: bool) {
    let what = if failed { What::Failed } else { What::BotReply };
    let _ = app.emit_to("main", EVENT, Told { id: &format!("bot:{run}"), what, chat: &format!("bot:{bot}"), at: remote::now() });
}

/// A system notification on this computer, unless the owner has that conversation before their eyes.
/// While Desk is locked it names nothing.
pub fn show<R: Runtime>(app: &AppHandle<R>, chat: &str, title: &str, body: &str) {
    // The owner may be at the window and still not see this conversation.
    if at_window(app) && seen(|s| s.chats.contains(chat)) {
        return;
    }
    if app.try_state::<lock::Lock>().is_some_and(|l| l.is_locked()) {
        mac_notices::show(app, chat, "Desk", tr!("Coś czeka na Ciebie. Odblokuj Desk.", "Something waits for you. Unlock Desk."));
    } else {
        mac_notices::show(app, chat, title, body);
    }
}

fn place(agent: &str, path: &str) -> String {
    let mut letters = agent.chars();
    let agent = letters.next().map(|c| c.to_uppercase().chain(letters).collect::<String>()).unwrap_or_default();
    match Path::new(path).file_name() {
        Some(folder) => format!("{agent} · {}", folder.to_string_lossy()),
        None => agent,
    }
}

/// The owner clicked the notification of this conversation.
pub fn open(app: &AppHandle, chat: &str) {
    if let Some(w) = crate::main_window(app) {
        let _ = (w.unminimize(), w.show(), w.set_focus());
    }
    let _ = app.emit_to("main", OPEN, chat);
}

/// A chat of the page asks something, has finished or failed: no hook tells that, unlike for a terminal.
/// `path`: its folder, which this side does not know for a conversation without a tile.
#[tauri::command(async)]
pub fn owner_event(app: AppHandle, id: String, what: What, chat: String, path: Option<String>) {
    let held = what.is_end() && crate::worktree_disk::holds(&chat, path.as_deref().map(Path::new));
    // The rest is told by this side itself.
    if !held && matches!(what, What::Approval | What::Question | What::Finished | What::Failed) {
        tell(&app, News { id, what, chat, title: None });
    }
}

/// Approvals that Desk's own tools wait for, as soon as they do.
pub fn approvals(app: &AppHandle, pending: &[crate::mcp::PendingApproval]) {
    for p in pending {
        let chat = if p.conversation.is_empty() { p.session_slug.clone() } else { p.conversation.clone() };
        tell(app, News { id: approval_id(&p.id, p.ts), what: What::Approval, chat, title: None });
    }
}

pub fn approval_id(id: &str, ts: u64) -> String {
    format!("permission:{id}:{ts}")
}

/// What the terminals said last, by slug.
static TERMINALS: Mutex<Option<HashMap<String, SessionState>>> = Mutex::new(None);

fn same(before: Option<&SessionState>, now: &SessionState) -> bool {
    before.is_some_and(|b| b.ts == now.ts && b.event == now.event)
}

/// Claude repeats an unanswered request as a notification after a few seconds.
fn repeats(before: Option<&SessionState>, now: &SessionState) -> bool {
    now.event == "Notification" && before.is_some_and(|b| b.state == Hook::Waiting)
}

/// What the newest record of a hook means, after the one before it.
fn news_of(before: Option<&SessionState>, now: &SessionState, clock: u64) -> Option<What> {
    if clock.saturating_sub(now.ts) > FRESH_SECS || same(before, now) || repeats(before, now) {
        return None;
    }
    match now.event.as_str() {
        "Stop" => Some(What::Finished),
        "StopFailure" => Some(What::Failed),
        _ => now.asks.map(|a| if a == Asks::Question { What::Question } else { What::Approval }),
    }
}

/// A record of a hook, from the watcher or read again by the slow loop: the same one tells once.
pub fn terminal(app: &AppHandle, state: SessionState) {
    let (what, again, id) = {
        let mut known = TERMINALS.lock().unwrap_or_else(|e| e.into_inner());
        let known = known.get_or_insert_default();
        let before = known.get(&state.slug);
        // Read before the newer one was written.
        if before.is_some_and(|b| b.ts > state.ts) {
            return;
        }
        let what = news_of(before, &state, remote::now());
        let again = repeats(before, &state) && !same(before, &state);
        let id = format!("{}:{}:{}", state.event, state.slug, state.ts);
        known.insert(state.slug.clone(), state.clone());
        (what, again, id)
    };
    // After a restart of Desk the repeat is all that is left of the request: it must not look like a new one.
    if again && let Some(r) = app.try_state::<remote::RemoteState>() {
        let _ = r.push().told(&id);
    }
    if let Some(what) = what {
        tell(app, News { id, what, chat: state.slug, title: None });
    }
}

/// Codex has no hooks, only a word at the end of its turn (`hooks::record_thread`).
pub fn turn(app: &AppHandle, slug: &str, ts: u64) {
    if remote::now().saturating_sub(ts) <= FRESH_SECS {
        tell(app, News { id: format!("turn:{slug}:{ts}"), what: What::Finished, chat: slug.into(), title: None });
    }
}

/// The watcher may lose a change of a file.
pub fn look_again(app: &AppHandle, state_dir: &Path) {
    for state in crate::state_watch::read_all(state_dir) {
        terminal(app, state);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hooks::parse_state;

    fn hook(event: &str, ts: u64, payload: serde_json::Value) -> SessionState {
        parse_state("s", &serde_json::json!({ "event": event, "ts": ts, "payload": payload }).to_string()).unwrap()
    }
    fn plain(event: &str, ts: u64) -> SessionState {
        hook(event, ts, serde_json::json!({}))
    }

    #[test]
    fn a_terminal_that_finished_is_told_whatever_was_before() {
        for before in [None, Some(plain("UserPromptSubmit", 5)), Some(plain("PermissionRequest", 5)), Some(plain("Stop", 5))] {
            assert_eq!(news_of(before.as_ref(), &plain("Stop", 9), 10), Some(What::Finished));
        }
        assert_eq!(news_of(Some(&plain("Stop", 9)), &plain("Stop", 9), 10), None, "the same record read twice");
        assert_eq!(news_of(None, &plain("Stop", 9), 9 + FRESH_SECS + 1), None, "from before Desk was started");
        for quiet in ["SessionStart", "UserPromptSubmit", "PostToolUse", "SessionEnd"] {
            assert_eq!(news_of(Some(&plain("UserPromptSubmit", 5)), &plain(quiet, 9), 10), None, "{quiet}");
        }
    }

    #[test]
    fn a_limit_or_an_error_in_a_terminal_is_a_failure() {
        assert_eq!(news_of(Some(&plain("UserPromptSubmit", 5)), &plain("StopFailure", 9), 10), Some(What::Failed));
    }

    #[test]
    fn a_terminal_that_waits_is_told_once_and_a_question_is_not_an_approval() {
        let asks = hook("PermissionRequest", 9, serde_json::json!({ "tool_name": "Bash" }));
        let repeat = hook("Notification", 15, serde_json::json!({ "notification_type": "permission_prompt" }));
        assert_eq!(news_of(Some(&plain("UserPromptSubmit", 5)), &asks, 10), Some(What::Approval));
        assert_eq!(news_of(Some(&asks), &repeat, 16), None);
        assert!(repeats(Some(&asks), &repeat) && !same(Some(&asks), &repeat), "so it is written down as told");
        assert!(same(Some(&repeat), &repeat), "and only once");
        assert_eq!(news_of(None, &repeat, 16), Some(What::Approval), "the request itself was missed");
        let next = hook("PermissionRequest", 20, serde_json::json!({ "tool_name": "Edit" }));
        assert_eq!(news_of(Some(&asks), &next, 21), Some(What::Approval), "the next request after an answer");
        let question = hook("PermissionRequest", 9, serde_json::json!({ "tool_name": "AskUserQuestion" }));
        assert_eq!(news_of(None, &question, 10), Some(What::Question));
        for quiet in ["idle_prompt", "auth_success"] {
            assert_eq!(news_of(None, &hook("Notification", 9, serde_json::json!({ "notification_type": quiet })), 10), None, "{quiet}");
        }
    }

    #[test]
    fn a_lead_speaks_of_the_end_of_its_sessions_and_never_for_their_questions() {
        let leads = HashSet::from(["lead".to_string()]);
        for what in [What::Finished, What::Failed] {
            assert!(lead_tells(what, Some("lead"), &leads));
            assert!(!lead_tells(what, Some("other"), &leads), "opened by a session that is no lead, or one that has stopped");
            assert!(!lead_tells(what, None, &leads));
        }
        for what in [What::Approval, What::Question, What::Mockup] {
            assert!(!lead_tells(what, Some("lead"), &leads));
        }
    }

    #[test]
    fn a_failure_follows_the_switch_of_finished_work_and_a_question_that_of_approvals() {
        assert_eq!(What::Failed.category(), EventKind::Finished);
        assert_eq!((What::Question.category(), What::Mockup.category()), (EventKind::Approval, EventKind::Approval));
        let all = [What::Approval, What::Question, What::Mockup, What::Finished, What::Failed, What::BotReply, What::Call];
        for text in [What::message, What::english, What::group] {
            assert_eq!(all.map(text).iter().collect::<HashSet<_>>().len(), all.len(), "each says something else");
        }
        assert_eq!(place("claude", "/Users/x/projekty/sklep"), "Claude · sklep");
    }
}
