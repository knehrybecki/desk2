//! The one place where "it has finished / it waits / it asks / it failed" is born. Terminals (hooks), chats of the
//! page, bots, approvals of Desk's tools and mockups all come here, and from here one event goes once to the list
//! of the owner (`inbox.rs`: the cards, the bell and the phones show it), to each phone (`remote_delivery.rs`) and
//! to the system notifications of this computer (`mac_notices.rs`).

use crate::hooks::{Asks, SessionState, State as Hook};
use crate::remote_delivery::{EventKind, Note, Open};
use crate::inbox::{self, Entry, Via};
use crate::layout::Place;
use crate::mac_notices::{Banner, Press};
use crate::evening::{self, By};
use crate::{App, lock, mac_notices, remote, tiles};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::{AppHandle, Emitter, Manager, Runtime};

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
    /// A lead tells how the work of its sessions has ended.
    Summary,
    /// The end of a piece of work that took a moment: the owner still sits and waits for it.
    Short,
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
    /// The eight kinds of the list and of its settings; a call rings in its own way.
    pub const LISTED: [Self; 8] = [Self::Approval, Self::Question, Self::Failed, Self::Mockup, Self::Finished, Self::BotReply, Self::Summary, Self::Short];
    /// As the cards call it (`KINDS` in notices.ts).
    fn label(self) -> &'static str {
        match self {
            Self::Approval => tr!("Prosi o zgodę", "Asks for approval"),
            Self::Question => tr!("Zadaje pytanie", "Asks a question"),
            Self::Failed => tr!("Praca stanęła", "Work has stopped"),
            Self::Mockup => tr!("Makieta do oceny", "A mockup to review"),
            Self::Finished => tr!("Skończone", "Finished"),
            Self::BotReply => tr!("Bot skończył", "A bot has finished"),
            Self::Summary => tr!("Podsumowanie Kierownika", "The Manager's summary"),
            Self::Short => tr!("Krótka odpowiedź", "A short answer"),
            Self::Call => tr!("Prosi o rozmowę", "Asks for a call"),
        }
    }
    /// The switch in the notification settings that it belongs to.
    pub fn category(self) -> EventKind {
        match self {
            Self::Approval | Self::Question | Self::Mockup => EventKind::Approval,
            Self::Finished | Self::Failed | Self::Summary | Self::Short => EventKind::Finished,
            Self::BotReply => EventKind::BotReply,
            Self::Call => EventKind::Call,
        }
    }
    /// As in the settings (`layout::Notices`) and in the window.
    pub fn name(self) -> &'static str {
        match self {
            Self::Approval => "approval",
            Self::Question => "question",
            Self::Mockup => "mockup",
            Self::Finished => "finished",
            Self::Failed => "failed",
            Self::BotReply => "botReply",
            Self::Summary => "summary",
            Self::Short => "short",
            Self::Call => "call",
        }
    }
    /// Nobody goes on without the owner.
    pub fn waits(self) -> bool {
        matches!(self, Self::Approval | Self::Question | Self::Failed | Self::Mockup)
    }
    /// Only an answer of the owner lets the agent go on.
    pub fn asks(self) -> bool {
        matches!(self, Self::Approval | Self::Question)
    }
    /// For the lock screen of a phone: nothing about the session, its words or its tools.
    pub fn message(self) -> &'static str {
        match self {
            Self::Question => "Agent ma do Ciebie pytanie. Otwórz Desk.",
            Self::Mockup => "Makieta czeka na Twoją ocenę. Otwórz Desk.",
            Self::Failed => "Praca agenta stanęła. Szczegóły są w Desku.",
            Self::Summary => "Kierownik ma dla Ciebie podsumowanie. Szczegóły są w Desku.",
            Self::Short => "Agent odpowiedział. Szczegóły są w Desku.",
            _ => self.category().message(),
        }
    }
    pub fn english(self) -> &'static str {
        match self {
            Self::Question => "An agent has a question for you. Open Desk.",
            Self::Mockup => "A mockup waits for your review. Open Desk.",
            Self::Failed => "The work of an agent has stopped. The details are in Desk.",
            Self::Summary => "The Manager has a summary for you. The details are in Desk.",
            Self::Short => "An agent has answered. The details are in Desk.",
            _ => self.category().english(),
        }
    }
    /// A newer notice of the same group replaces the older one on the phone.
    pub fn group(self) -> &'static str {
        match self {
            Self::Call => self.category().group(),
            _ if self.waits() => EventKind::Approval.group(),
            _ => EventKind::Finished.group(),
        }
    }
    /// When nothing is known of what the agent said.
    fn on_mac(self) -> &'static str {
        match self {
            Self::Approval => tr!("Czeka na Twoją zgodę.", "Waits for your approval."),
            Self::Question => tr!("Ma do Ciebie pytanie.", "Has a question for you."),
            Self::Mockup => tr!("Ta makieta czeka na Twoją ocenę.", "This mockup is waiting for your review."),
            Self::Finished => tr!("Praca skończona.", "Finished."),
            Self::Failed => tr!("Praca przerwana: błąd albo limit konta.", "Cut short: an error or the limit of the account."),
            Self::Summary => tr!("Podsumowanie jest gotowe.", "The summary is ready."),
            Self::Short => tr!("Odpowiedź jest gotowa.", "The answer is ready."),
            Self::BotReply => tr!("Nowa odpowiedź bota.", "A new reply from a bot."),
            Self::Call => tr!("Prosi o rozmowę.", "Asks for a call."),
        }
    }
    fn is_end(self) -> bool {
        matches!(self, Self::Finished | Self::Failed)
    }
}

pub struct News {
    /// Its `id` names this one event: a second one with the same id is dropped. Its `chat` is the conversation as the
    /// phone knows it: a tile by its slug, `talk:<id>`, `bot:<id>`, or `mockup:<id>`.
    pub entry: Entry,
    /// How long the work took, in seconds, when that is known.
    pub took: Option<u64>,
}

impl News {
    pub fn new(id: String, what: What, chat: String) -> Self {
        Self { entry: Entry::new(id, chat, what, remote::now()), took: None }
    }
}

/// What the main window has on screen, the leads that will themselves speak of their sessions, and those of them
/// whose sessions still work.
#[derive(Default)]
struct Seen {
    chats: HashSet<String>,
    leads: HashSet<String>,
    busy: HashSet<String>,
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
pub fn owner_looks(app: AppHandle, chats: HashSet<String>, leads: HashSet<String>, busy: HashSet<String>) {
    seen(|s| *s = Seen { chats, leads, busy });
    looked(&app);
}

/// The page is gone, so nothing is on screen and no lead speaks.
pub fn page_gone() {
    seen(|s| *s = Seen::default());
}

/// What the owner now has before their eyes is read: here, on the phones and in the system notifications.
pub fn looked(app: &AppHandle) {
    if at_window(app) {
        let chats: Vec<String> = seen(|s| s.chats.iter().cloned().collect());
        mac_notices::clear(chats.clone());
        inbox::seen(app, &chats);
    }
}

/// Nobody has used the computer for a while. Where nobody can tell, somebody may have.
fn nobody_sits() -> bool {
    cfg!(target_os = "macos") && inbox::left_for(inbox::AWAY_SECS)
}

/// The owner works in Desk's window now.
pub fn is_at_desk<R: Runtime>(app: &AppHandle<R>) -> bool {
    at_window(app) && !nobody_sits()
}

/// Desk's window is the one the owner works in. In the silence of "Done for today" it may stay in front all night, and
/// what comes then is not read.
fn at_window<R: Runtime>(app: &AppHandle<R>) -> bool {
    !(evening::is_silent(app) && nobody_sits()) && !app.try_state::<lock::Lock>().is_some_and(|l| l.is_locked())
        && crate::main_window(app).is_some_and(|w| w.is_focused().unwrap_or(false) && w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(true))
}

/// The session behind a chat, when it is one.
pub(crate) fn tile_of<R: Runtime>(app: &AppHandle<R>, chat: &str) -> Option<tiles::Tile> {
    let (state, chats) = (app.try_state::<App>()?, app.try_state::<crate::chat::Chats>()?);
    if of_a_session(chat) { state.tiles(&chats).into_iter().find(|t| t.info.slug == chat) } else { None }
}

/// What the session is called, by the first of its slugs that is known.
pub fn about<R: Runtime>(app: &AppHandle<R>, slugs: &[&str]) -> Entry {
    let mut entry = Entry::new(String::new(), slugs.first().map(|s| s.to_string()).unwrap_or_default(), What::Finished, 0);
    inbox::about(&mut entry, slugs.iter().find_map(|s| tile_of(app, s)).as_ref(), &inbox::layout_now(app));
    entry
}

pub fn is_session<R: Runtime>(app: &AppHandle<R>, chat: &str) -> bool {
    tile_of(app, chat).is_some()
}

pub fn tell(app: &AppHandle, news: News) {
    tell_now(app, news);
}

fn tell_now(app: &AppHandle, news: News) {
    let News { mut entry, took } = news;
    let chat = entry.chat.clone();
    let tile = tile_of(app, &chat);
    let parent = app.try_state::<App>().filter(|_| !chat.contains(':')).and_then(|s| tiles::parent_of(&s.hooks.state_dir, &chat));
    inbox::about(&mut entry, tile.as_ref(), &inbox::layout_now(app));
    entry.child |= parent.is_some();
    let what = entry.kind;
    let here = at_window(app);
    let looks = here && seen(|s| s.chats.contains(&chat));
    if let Some(lead) = parent.as_deref().filter(|_| seen(|s| lead_tells(what, parent.as_deref(), &s.leads))) {
        inbox::works(app, &chat);
        if !looks {
            inbox::dot(app, &chat, lead);
        }
        return;
    }
    // The owner hears that the disk is away (`worktree_disk/guard.rs`), and the work goes on when it is back.
    if what.is_end() && crate::worktree_disk::holds(&chat, tile.as_ref().map(|t| Path::new(&t.info.path))) {
        return;
    }
    if what == What::Finished {
        let long_after = inbox::layout_now(app).notices.long_after;
        entry.kind = seen(|s| inbox::end_of(&chat, s.leads.contains(&chat), s.busy.contains(&chat), took, long_after));
    }
    // The queue of the phones also remembers what was told, across a restart of Desk.
    let first = app.try_state::<remote::RemoteState>().is_none_or(|r| r.push().told(&entry.id) != Ok(false));
    // An agent that still waits after a restart of Desk asks once more, only for the list.
    if first || entry.kind.asks() {
        spread(app, entry, Everywhere { here, looks, first, desk: true, mac: true, phone: true });
    }
}

/// Where an event goes, before the settings of the owner are asked.
struct Everywhere {
    /// The owner works in Desk's window, and has this conversation on it.
    here: bool,
    looks: bool,
    first: bool,
    desk: bool,
    mac: bool,
    phone: bool,
}

/// The phones ring for everything that is not on the screen of the owner, unless they want peace while they work here.
fn phone_rings(here: bool, looks: bool, while_here: bool) -> bool {
    !looks && (while_here || !here)
}

/// True when the phones may hear of it.
fn spread<R: Runtime>(app: &AppHandle<R>, mut entry: Entry, to: Everywhere) -> bool {
    let layout = inbox::layout_now(app);
    let (what, chat, project) = (entry.kind, entry.chat.clone(), entry.project.clone());
    if entry.text.trim().is_empty() {
        entry.text = what.on_mac().into();
    }
    // The notification of macOS says and allows the same as the list.
    let mut entry = entry.made_plain();
    let mac = to.first && to.mac && !to.here && layout.tells(Place::Mac, what, &chat, &project);
    let phone = to.first && to.phone && layout.tells(Place::Phone, what, &chat, &project) && phone_rings(to.here, to.looks, layout.notices.phone_while_here);
    let (id, at) = (entry.id.clone(), entry.at);
    if phone && entry.can_message() {
        entry.reply = Some(format!("{:032x}", rand::random::<u128>()));
    }
    // Before the phones: they say how many things wait.
    inbox::add(app, entry.clone(), to.looks);
    // After "Done for today" no pile of cards waits either: the list on Start has it all.
    if !to.desk || evening::is_silent(app) {
        inbox::card_down(app, &id);
    }
    if phone && let Some(r) = app.try_state::<remote::RemoteState>() {
        let _ = r.push().ring(&id, what, &chat, at, entry.reply.clone());
    }
    if mac {
        let title = if !entry.name.is_empty() { entry.name.clone() } else if !entry.agent.is_empty() { place(&entry.agent, &project) } else { tr!("Rozmowa", "Conversation").into() };
        let project = inbox::folder(&project);
        let subtitle = [what.label(), &project].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" · ");
        let allow = seen_in_banner(&entry);
        let body = if entry.command.is_empty() { entry.text.clone() } else { format!("{}\n{}", entry.text, entry.command) };
        banner(app, Banner {
            title, subtitle, body,
            chat,
            hidden: tr!(what.message(), what.english()).into(),
            waits: what.waits(),
            buttons: buttons(&entry, allow),
            entry: id,
        });
    }
    phone
}

/// A banner of macOS shows a few lines, so a yes there is only for what fits into them.
fn seen_in_banner(entry: &Entry) -> bool {
    entry.may_allow() && entry.text.chars().count() + entry.command.chars().count() <= 160 && entry.command.lines().count() <= 2
}

fn buttons(entry: &Entry, allow: bool) -> Vec<(Press, String)> {
    let mut out = vec![];
    if allow {
        out.push((Press::Allow, tr!("Zezwól", "Allow").into()));
    }
    if entry.may_deny() {
        out.push((Press::Deny, tr!("Odrzuć", "Deny").into()));
    }
    out.extend(entry.answers.iter().filter(|a| entry.may_say(a)).take(4).map(|a| (Press::Say(a.clone()), a.clone())));
    // A routine that failed or was skipped can be started again from the notification itself.
    if entry.kind == What::Failed && entry.id.starts_with("bot:run-") {
        out.push((Press::Run, tr!("Uruchom teraz", "Run now").into()));
    }
    if entry.kind != What::Mockup || !out.is_empty() {
        out.push((Press::Open, tr!("Otwórz", "Open").into()));
    } else {
        out.push((Press::Open, tr!("Oceń", "Review").into()));
    }
    out
}

/// The owner pressed a button of a notification. An old or an answered request does nothing.
pub fn pressed(app: &AppHandle, chat: String, entry: String, press: Press) {
    let (allow, text) = match press {
        Press::Open => return open(app, &chat),
        Press::Run => {
            run_now(app, &chat, &entry);
            return open(app, &chat);
        }
        Press::Allow => (Some(true), None),
        Press::Deny => (Some(false), None),
        Press::Say(text) => (None, Some(text)),
    };
    let app = app.clone();
    // It waits for the page, and macOS calls on the main thread.
    std::thread::spawn(move || match inbox::act(&app, inbox::Act::Answer { id: entry, allow, text }, "desktop") {
        Err(e) if e != inbox::STALE => {
            eprintln!("notifications: {e}");
            open(&app, &chat);
        }
        _ => {}
    });
}

/// "Run now" of a notification, by the rule of the button in the app: a locked Desk starts nothing.
fn run_now(app: &AppHandle, chat: &str, entry: &str) {
    if app.try_state::<crate::lock::Lock>().is_some_and(|l| l.is_locked()) {
        return;
    }
    let (Some(bot), Some(automations)) = (chat.strip_prefix("bot:"), app.try_state::<crate::automations::AppAutomations>()) else { return };
    let (engine, bot, run) = (automations.0.clone(), bot.to_string(), entry.strip_prefix("bot:").map(String::from));
    std::thread::spawn(move || {
        if let Err(err) = engine.run_now(&bot, run) {
            eprintln!("notifications: run {bot}: {err}");
        }
    });
}

/// The end of a run of a bot.
pub struct BotEnd<'a> {
    pub run: &'a str,
    pub bot: &'a str,
    pub name: &'a str,
    pub agent: &'a str,
    pub project: &'a str,
    pub text: &'a str,
    pub failed: bool,
    /// Where the bot itself was told to speak.
    pub desk: bool,
    pub mac: bool,
    pub phone: bool,
}

/// True when the phones may hear of it.
pub fn bot_ended<R: Runtime>(app: &AppHandle<R>, end: BotEnd) -> bool {
    let what = if end.failed { What::Failed } else { What::BotReply };
    let chat = format!("bot:{}", end.bot);
    let entry = Entry {
        name: end.name.into(),
        agent: end.agent.into(),
        project: end.project.into(),
        text: end.text.into(),
        ..Entry::new(format!("bot:{}", end.run), chat.clone(), what, remote::now())
    };
    let first = app.try_state::<remote::RemoteState>().is_none_or(|r| r.push().told(&entry.id) != Ok(false));
    let here = at_window(app);
    let looks = here && seen(|s| s.chats.contains(&chat));
    first && spread(app, entry, Everywhere { here, looks, first, desk: end.desk, mac: end.mac, phone: end.phone })
}

/// Records a missed incoming call in the owner's inbox and queues a persistent phone notification
/// (who called + general reason, never the result text), so tapping opens the right conversation.
#[allow(clippy::too_many_arguments)]
pub fn missed_call<R: Runtime>(
    app: &AppHandle<R>,
    id: &str,
    chat: &str,
    agent: &str,
    caller: &str,
    generic_caller: &str,
    pl: &str,
    en: &str,
    is_bot: bool,
    to_phone: bool,
) {
    if evening::is_silent(app) {
        return;
    }
    let at = remote::now();
    let what = if is_bot { What::BotReply } else { What::Finished };
    let mut entry = Entry::new(format!("missed-call:{id}"), chat.into(), what, at);
    entry.name = caller.into();
    entry.agent = agent.into();
    entry.text = tr!(format!("Nieodebrane połączenie — {pl}"), format!("Missed call — {en}"));
    entry.note = true;
    inbox::add(app, entry, false);
    if to_phone && let Some(r) = app.try_state::<remote::RemoteState>() {
        let kind = if is_bot { EventKind::BotReply } else { EventKind::Finished };
        let _ = r.push().missed_call(
            &format!("missed-call:{id}"),
            kind,
            chat,
            crate::remote_delivery::MissedCall {
                caller: caller.into(),
                generic_caller: generic_caller.into(),
                pl: pl.into(),
                en: en.into(),
            },
            at,
        );
    }
}

/// What a workflow, a disk, Guardian or an agent with a word for the owner says: no event of a conversation.
pub struct Word<'a> {
    /// A conversation, `flow:<...>` (`flow_chat`), `disk:<id>` or `guardian:`.
    pub chat: &'a str,
    pub what: What,
    pub title: &'a str,
    pub body: &'a str,
    /// The path of its project; empty when it has none, and for a session, which is known by its slug.
    pub project: &'a str,
}

/// The place in the list of one run of a workflow, or of another thing that is told of it (`which`). The window reads
/// the workflow out of it.
pub fn flow_chat(project: &Path, flow: &str, which: &str) -> String {
    format!("flow:{}\n{flow}\n{which}", project.display())
}

/// A system notification on this computer, unless the owner has that conversation before their eyes. While Desk is
/// locked it names nothing. After "Done for today" it waits in the list instead, whatever the settings say.
/// `mac`: the settings allow the notification.
pub fn show<R: Runtime>(app: &AppHandle<R>, word: Word, mac: bool) {
    if evening::is_silent(app) {
        keep(app, word);
    } else if mac {
        banner(app, Banner { chat: word.chat.into(), title: word.title.into(), body: word.body.into(), hidden: "Desk".into(), ..Banner::default() });
    }
}

fn keep<R: Runtime>(app: &AppHandle<R>, word: Word) {
    /// Two words may come within one second.
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let Word { chat, what, title, body, project } = word;
    let at = remote::now();
    let mut entry = Entry::new(format!("word:{at}:{}", NEXT.fetch_add(1, Ordering::Relaxed)), chat.into(), what, at);
    entry.project = project.into();
    if of_a_session(chat) || ["talk:", "bot:"].iter().any(|kind| chat.starts_with(kind)) {
        // The conversation has a name of its own.
        inbox::about(&mut entry, tile_of(app, chat).as_ref(), &inbox::layout_now(app));
        entry.text = [title, body].into_iter().filter(|t| !t.trim().is_empty() && *t != chat).collect::<Vec<_>>().join(": ");
    } else {
        (entry.name, entry.text) = (title.into(), body.into());
    }
    // A run or a disk has one state; the rest stands beside what else is told of the conversation.
    entry.note = !["flow:", "disk:"].iter().any(|kind| chat.starts_with(kind));
    let id = entry.id.clone();
    inbox::add(app, entry, false);
    inbox::card_down(app, &id);
}

fn of_a_session(chat: &str) -> bool {
    !chat.contains(':')
}

/// The owner is here: Desk's window is in front. When the clock or a phone has ended the silence, it may have been in
/// front all night, so somebody must have used the computer too.
fn is_here(window: bool, by: By, left: impl FnOnce() -> bool) -> bool {
    window && (by == By::Window || !left())
}

/// A word of "Done for today" itself, to the phones and to this computer. It says nothing of any session, so also
/// while Desk is locked. The phone on which the owner has just ended the silence hears nothing.
pub fn say<R: Runtime>(app: &AppHandle<R>, note: Note, id: &str, by: By) {
    let here = is_here(at_window(app), by, || inbox::left_for(inbox::AWAY_SECS));
    if let Some(r) = app.try_state::<remote::RemoteState>()
        && (note.is_alarm() || phone_rings(here, false, inbox::layout_now(app).notices.phone_while_here))
        && let Err(e) = r.push().note(id, note, if let By::Phone(node) = by { Some(node) } else { None }, remote::now())
    {
        eprintln!("evening: {e}");
    }
    let (waiting, finished) = inbox::unseen(app, Place::Mac);
    let open = Open { waiting, finished };
    // In the window Start shows the same counts.
    if (note.is_alarm() || !here) && let Some(body) = note.words(crate::i18n::english(), open) {
        mac_notices::show(app, Banner { chat: "evening:".into(), title: "Desk".into(), body: body.clone(), hidden: body, ..Banner::default() });
    }
}

/// The owner may be at the window and still not see this conversation.
fn may_ring<R: Runtime>(app: &AppHandle<R>, chat: &str) -> bool {
    !evening::is_silent(app) && !(at_window(app) && seen(|s| s.chats.contains(chat)))
}

fn banner<R: Runtime>(app: &AppHandle<R>, new: Banner) {
    if !may_ring(app, &new.chat) {
        return;
    }
    let locked = || app.try_state::<lock::Lock>().is_some_and(|l| l.is_locked());
    if locked() {
        let body = tr!("Coś czeka na Ciebie. Odblokuj Desk.", "Something waits for you. Unlock Desk.");
        return mac_notices::show(app, Banner { chat: new.chat, title: "Desk".into(), body: body.into(), ..Banner::default() });
    }
    mac_notices::show(app, new);
    // Desk was locked in that very moment.
    if locked() {
        mac_notices::clear_all();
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
pub fn owner_event(app: AppHandle, id: String, what: What, chat: String, path: Option<String>, said: Option<Said>) {
    let held = what.is_end() && crate::worktree_disk::holds(&chat, path.as_deref().map(Path::new));
    // The rest is told by this side itself.
    if !held && matches!(what, What::Approval | What::Question | What::Finished | What::Failed) {
        let mut news = News::new(id, what, chat);
        if let Some(s) = said {
            news.took = s.took;
            news.entry = Entry {
                name: s.name, project: s.project, agent: s.agent, text: s.text, command: s.command, answers: s.answers, request: s.request, cut: s.cut,
                via: Via::Chat, ..news.entry
            };
        }
        tell(&app, news);
    }
}

/// What the page knows of an event in one of its chats.
#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Said {
    name: String,
    project: String,
    agent: String,
    text: String,
    command: String,
    answers: Vec<String>,
    request: String,
    cut: bool,
    took: Option<u64>,
}

/// A chat of the page asks no more: `allow` or `answer` say how it ended, neither: the request is only gone.
/// Without `request` the chat works again.
#[tauri::command(async)]
pub fn owner_settled(app: AppHandle, chat: String, request: Option<String>, allow: Option<bool>, answer: Option<String>) {
    let Some(request) = request else { return inbox::works(&app, &chat) };
    let how = match (answer.filter(|a| !a.trim().is_empty()), allow) {
        (Some(a), _) => tr!(format!("Odpowiedź: {}", a.trim()), format!("Answer: {}", a.trim())),
        (None, Some(allow)) => inbox::verdict(allow).to_string(),
        (None, None) => String::new(),
    };
    inbox::settled(&app, &chat, &request, &how);
}

/// Approvals that Desk's own tools wait for, as soon as they do.
pub fn approvals(app: &AppHandle, pending: &[crate::mcp::PendingApproval]) {
    for p in pending {
        let chat = if p.conversation.is_empty() { p.session_slug.clone() } else { p.conversation.clone() };
        let mut news = News::new(approval_id(&p.id, p.ts), What::Approval, chat);
        news.entry = Entry {
            agent: p.agent.clone(),
            text: if p.summary.trim().is_empty() { p.title.clone() } else { p.summary.clone() },
            command: p.details.clone(),
            request: p.id.clone(),
            via: Via::Tool,
            cut: p.input_truncated,
            ..news.entry
        };
        tell(app, news);
    }
    inbox::tools_wait(app, &pending.iter().map(|p| p.id.clone()).collect::<Vec<_>>());
}

pub fn approval_id(id: &str, ts: u64) -> String {
    format!("permission:{id}:{ts}")
}

/// When the work of a terminal began, by slug.
static STARTED: Mutex<Option<HashMap<String, u64>>> = Mutex::new(None);

/// Remembers when a piece of work began; its length once it has ended.
fn took(slug: &str, event: &str, ts: u64) -> Option<u64> {
    let mut started = STARTED.lock().unwrap_or_else(|e| e.into_inner());
    let started = started.get_or_insert_default();
    match event {
        // Written while the agent works, it belongs to the same piece of work.
        "UserPromptSubmit" => {
            started.entry(slug.into()).or_insert(ts);
            None
        }
        "Stop" | "StopFailure" => started.remove(slug).map(|from| ts.saturating_sub(from)),
        _ => None,
    }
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
    let (what, again, id, new, first) = {
        let mut known = TERMINALS.lock().unwrap_or_else(|e| e.into_inner());
        let known = known.get_or_insert_default();
        let before = known.get(&state.slug);
        // Read before the newer one was written.
        if before.is_some_and(|b| b.ts > state.ts) {
            return;
        }
        let first = before.is_none();
        let what = news_of(before, &state, remote::now());
        let again = repeats(before, &state) && !same(before, &state);
        let id = format!("{}:{}:{}", state.event, state.slug, state.ts);
        let new = !same(before, &state);
        known.insert(state.slug.clone(), state.clone());
        (what, again, id, new, first)
    };
    if !new {
        return;
    }
    let took = took(&state.slug, &state.event, state.ts);
    match state.state {
        Hook::Exited => inbox::closed(app, &state.slug),
        Hook::Waiting => {}
        // An older end says nothing of the failure that is on the list.
        _ if what.is_none() && state.event == "StopFailure" => {}
        _ => inbox::works(app, &state.slug),
    }
    // After a restart of Desk the repeat is all that is left of the request: it must not look like a new one.
    if again && let Some(r) = app.try_state::<remote::RemoteState>() {
        let _ = r.push().told(&id);
    }
    // The list has outlived the restart, and its entry says what is asked. The repeat does not.
    if first && state.event == "Notification" && inbox::waits(app, &state.slug)
        && app.try_state::<remote::RemoteState>().is_some_and(|r| r.push().knows(&id))
    {
        return;
    }
    if let Some(what) = what {
        let mut news = News::new(id, what, state.slug.clone());
        news.took = took;
        let file = app.try_state::<App>().map(|s| s.hooks.state_dir.join(format!("{}.json", state.slug)));
        // The file may hold a newer record already: those words belong to another event.
        if let Some((ts, words)) = file.and_then(|f| std::fs::read_to_string(f).ok()).and_then(|t| crate::hooks::words_of(&t)) && ts == state.ts {
            news.entry = Entry { text: words.text, command: words.command, answers: words.answers, cut: words.cut, ..news.entry };
        }
        tell(app, news);
    }
}

/// Codex has no hooks, only a word at the end of its turn (`hooks::record_thread`).
pub fn turn(app: &AppHandle, slug: &str, ts: u64) {
    if remote::now().saturating_sub(ts) <= FRESH_SECS {
        tell(app, News::new(format!("turn:{slug}:{ts}"), What::Finished, slug.into()));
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
    fn the_phones_are_silent_only_for_what_is_on_the_screen() {
        assert!(phone_rings(false, false, true) && phone_rings(true, false, true));
        assert!(!phone_rings(true, true, true));
        assert!(!phone_rings(true, false, false) && phone_rings(false, false, false), "peace while the owner works in Desk");
    }

    #[test]
    fn in_the_morning_a_window_in_front_is_not_enough() {
        let morning = |left: bool| is_here(true, By::Clock, || left);
        let back = |left: bool| is_here(true, By::Window, || left);
        let on_a_phone = |left: bool| is_here(true, By::Phone("a"), || left);
        // The phones and this computer are told unless the owner is here.
        assert!(!morning(true) && phone_rings(morning(true), false, false), "nobody has used the computer");
        assert!(morning(false) && !phone_rings(morning(false), false, false), "somebody sits at it");
        assert!(back(true) && back(false), "\"I'm back\" was pressed in this window");
        assert!(!on_a_phone(true) && on_a_phone(false), "it was pressed on a phone, so the window alone says nothing");
        assert!(!is_here(false, By::Clock, || false) && !is_here(false, By::Window, || false), "another program is in front");
    }

    fn rows(app: &AppHandle<tauri::test::MockRuntime>) -> Vec<serde_json::Value> {
        inbox::for_phone(app)["rows"].as_array().cloned().unwrap_or_default()
    }

    #[test]
    fn in_the_silence_no_notification_is_shown_and_every_word_is_kept() {
        let (dir, app) = (tempfile::tempdir().unwrap(), tauri::test::mock_app());
        let app = app.handle();
        app.manage(inbox::Inbox::new(dir.path().join("inbox.json")));
        app.manage(mac_notices::Shown::default());
        let shown = || app.state::<mac_notices::Shown>().0.lock().unwrap().len();
        let word = |chat: &str, what, title: &str, body: &str| show(app, Word { chat, what, title, body, project: "" }, true);
        word("s1", What::Finished, "Build", "It is ready.");
        assert_eq!((shown(), rows(app).len()), (1, 0), "outside the silence this computer says it");
        app.manage(evening::Evening::silent(dir.path(), remote::now() + 3600));

        let shop = |flow: &str, run: &str| flow_chat(Path::new("/p/shop"), flow, run);
        inbox::add(app, Entry { text: "Which one?".into(), ..Entry::new("q".into(), "s1".into(), What::Question, 1) }, false);
        word("s1", What::Finished, "Build", "It is ready.");
        word("s1", What::Finished, "Tests", "They pass.");
        word(&shop("night", "r1"), What::Finished, "Night errors", "No errors left.");
        word(&shop("prices", "r2"), What::Failed, "Prices", "Could not save.");
        word("disk:d1", What::Failed, "The disk is not plugged in", "Paused sessions: 2.");
        word("guardian:", What::Finished, "Guardian", "The limit is near.");
        word("guardian:", What::Finished, "Guardian", "Tests fail.");
        banner(app, Banner { chat: "s2".into(), ..Banner::default() });
        assert_eq!(shown(), 1, "nothing more on the screen");

        let all = rows(app);
        let of = |chat: &str| all.iter().filter(|r| r["chat"] == chat).map(|r| r["text"].as_str().unwrap()).collect::<Vec<_>>();
        assert_eq!(of("s1"), ["Tests: They pass.", "Build: It is ready.", "Which one?"], "the question still waits");
        assert_eq!((of(&shop("night", "r1")), of(&shop("prices", "r2"))), (vec!["No errors left."], vec!["Could not save."]));
        assert_eq!((of("disk:d1").len(), of("guardian:").len()), (1, 2));
        assert!(all.iter().filter(|r| r["id"] != "q").all(|r| r["card"] == false && r["fresh"] == true), "in the list, without a card");
        let part = |name: &str| all.iter().filter(|r| r["part"] == name).count();
        assert_eq!((part("waiting"), part("finished")), (3, 5));

        // The same run goes on and ends: one state, not two.
        word(&shop("prices", "r2"), What::Finished, "Prices", "Done.");
        assert_eq!(rows(app).iter().filter(|r| r["name"] == "Prices").map(|r| r["part"].as_str().unwrap()).collect::<Vec<_>>(), ["finished"]);
        // A click reads the entry, a chat without a session too.
        inbox::seen(app, &["disk:d1".into()]);
        assert_eq!(rows(app).iter().find(|r| r["chat"] == "disk:d1").unwrap()["part"], "earlier");
    }

    #[test]
    fn a_notification_allows_only_what_fits_into_it() {
        let asks = |command: &str| Entry { text: "Chce uruchomić polecenie.".into(), command: command.into(), request: "r".into(), via: Via::Chat, ..Entry::new("1".into(), "a".into(), What::Approval, 1) };
        let pressed = |e: &Entry| buttons(e, seen_in_banner(e)).into_iter().map(|(p, _)| p).collect::<Vec<_>>();
        assert_eq!(pressed(&asks("pnpm test")), [Press::Allow, Press::Deny, Press::Open]);
        for long in ["x".repeat(160), "a\nb\nc".into()] {
            assert_eq!(pressed(&asks(&long)), [Press::Deny, Press::Open]);
        }
        assert_eq!(pressed(&Entry { via: Via::Terminal, ..asks("ls") }), [Press::Open]);
        let question = Entry { kind: What::Question, answers: vec!["Tak".into(), "Nie".into()], ..asks("") };
        assert_eq!(pressed(&question), [Press::Say("Tak".into()), Press::Say("Nie".into()), Press::Open]);
        let failed = |id: &str| Entry::new(id.into(), "bot:bot-1".into(), What::Failed, 1);
        assert_eq!(pressed(&failed("bot:run-1")), [Press::Run, Press::Open]);
        assert_eq!(pressed(&failed("chat-1")), [Press::Open]);
    }

    #[test]
    fn the_work_of_a_terminal_is_measured_from_its_first_message() {
        assert_eq!(took("t-measure", "Stop", 5), None);
        assert_eq!(took("t-measure", "UserPromptSubmit", 10), None);
        took("t-measure", "UserPromptSubmit", 60);
        took("t-measure", "PostToolUse", 70);
        assert_eq!(took("t-measure", "Stop", 200), Some(190));
        assert_eq!(took("t-measure", "Stop", 210), None);
    }

    #[test]
    fn the_words_of_a_hook_say_what_the_agent_wants() {
        let words = |payload: serde_json::Value| crate::hooks::words_of(&serde_json::json!({ "event": "x", "ts": 7, "payload": payload }).to_string()).unwrap().1;
        let run = words(serde_json::json!({ "tool_name": "Bash", "tool_input": { "command": "ls\npwd", "description": "Lists files" } }));
        assert_eq!((run.text.as_str(), run.command.as_str(), run.cut), ("Lists files", "ls\npwd", false));
        let asks = words(serde_json::json!({ "tool_name": "AskUserQuestion", "tool_input": { "questions": [{ "question": "Which?", "options": [{ "label": "A" }, { "label": "B" }] }] } }));
        assert_eq!((asks.text.as_str(), asks.answers), ("Which?", vec!["A".to_string(), "B".to_string()]));
        assert_eq!(words(serde_json::json!({ "last_assistant_message": " Done. " })).text, "Done.");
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
        let all = [
            What::Approval, What::Question, What::Mockup, What::Finished, What::Failed, What::BotReply, What::Summary, What::Short, What::Call,
        ];
        for text in [What::message, What::english, What::name] {
            assert_eq!(all.map(text).iter().collect::<HashSet<_>>().len(), all.len(), "each says something else");
        }
        assert_eq!(all.map(What::group).iter().collect::<HashSet<_>>().len(), 3, "what waits, what has finished, and calls");
        for what in all {
            assert_eq!(serde_json::to_value(what).unwrap(), what.name());
        }
        assert_eq!(place("claude", "/Users/x/projekty/sklep"), "Claude · sklep");
    }
}
