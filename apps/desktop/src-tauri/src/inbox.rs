//! The one list of what waits for the owner and what has finished. The cards and the bell of the window, the
//! notifications of this computer and the phones all show this list, so what is read or answered in one place is
//! gone in the others. `owner_events.rs` puts the events in; the list survives a restart of Desk.

use crate::layout::{self, Layout, Place};
use crate::mcp::plain_text;
use crate::owner_events::What;
use crate::{App, lock, mac_notices, remote, tiles};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, Runtime};

/// The list has changed: the window gets all of it.
pub const EVENT: &str = "inbox://changed";
/// The page keeps the layout in memory, so it writes what a phone or a notification changes in it.
pub const LAYOUT: &str = "inbox://layout";
/// An answer from a notification or a phone, for the chats of the page.
pub const ANSWER: &str = "inbox://answer";
/// The request was answered elsewhere, or a newer one took its place.
pub const STALE: &str = "stale";
/// A longer request is allowed only where all of it can be read (`detailTooLong` in attention.ts).
const SHOWN: usize = 400;
const SHOWN_LINES: usize = 6;
/// So many of the read and answered ones stay under "Earlier".
const KEEP_OLD: usize = 40;
const KEEP_ALL: usize = 200;
/// Longer texts are read in the conversation.
const TEXT: usize = 280;
const LEFT_UNDONE: &str = "brake:";
const COMMAND: usize = 2000;
/// Without a key or a move of the mouse for so long the owner is not at the computer.
pub const AWAY_SECS: u64 = 300;

/// Who takes the answer.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Via {
    /// Nobody from here: it is answered in the terminal.
    #[default]
    Terminal,
    /// The chat of the page.
    Chat,
    /// One of Desk's own tools (`mcp.rs`).
    Tool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    /// Names this one event.
    pub id: String,
    /// One-use reference for an iPhone notification. Neither the chat nor the entry id leaves Desk via Apple.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply: Option<String>,
    /// The conversation, as in `owner_events::News`.
    pub chat: String,
    pub kind: What,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub project: String,
    #[serde(default)]
    pub agent: String,
    /// A session that another one opened.
    #[serde(default)]
    pub child: bool,
    /// Unix seconds.
    pub at: u64,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub command: String,
    /// The ready answers of a question.
    #[serde(default)]
    pub answers: Vec<String>,
    /// The request that an answer has to name.
    #[serde(default)]
    pub request: String,
    #[serde(default)]
    pub via: Via,
    /// Not all of the request is here, so nobody may agree to it from here.
    #[serde(default)]
    pub cut: bool,
    /// Its card hangs.
    #[serde(default)]
    pub up: bool,
    /// Not seen yet: the dot on the lists.
    #[serde(default)]
    pub fresh: bool,
    /// How it ended. Empty: nobody knows, the request is just gone.
    #[serde(default)]
    pub done: Option<String>,
    /// A word beside the events of the conversation: neither takes the place of the other.
    #[serde(default)]
    pub note: bool,
    /// A failure that was only read: nothing has gone on since.
    #[serde(default)]
    pub stands: bool,
}

impl Entry {
    pub fn new(id: String, chat: String, kind: What, at: u64) -> Self {
        Self {
            id, chat, kind, at, reply: None,
            name: String::new(), project: String::new(), agent: String::new(), child: false, text: String::new(), command: String::new(),
            answers: vec![], request: String::new(), via: Via::Terminal, cut: false, up: false, fresh: false, done: None, note: false, stands: false,
        }
    }
    /// It waits for the owner: nobody goes on without them.
    pub fn waits(&self) -> bool {
        self.kind.waits() && self.done.is_none()
    }
    pub fn finished(&self) -> bool {
        !self.kind.waits() && self.fresh
    }
    pub fn can_message(&self) -> bool {
        !self.chat.is_empty() && self.request.is_empty() && self.done.is_none() && !self.note
            && matches!(self.kind, What::Finished | What::Short | What::BotReply)
            && match self.chat.split_once(':') {
                Some(("bot", id)) => !id.is_empty(),
                Some(("talk", id)) => self.via == Via::Chat && !id.is_empty(),
                None => self.via == Via::Chat,
                _ => false,
            }
    }
    fn old(&self) -> bool {
        !self.waits() && !self.finished()
    }
    fn end(&mut self, how: &str) {
        self.done = Some(how.into());
        (self.up, self.fresh) = (false, false);
        // Nobody answers it any more, so its start is enough.
        if self.command.chars().count() > COMMAND + 1 {
            (self.command, self.cut) = (clip(&self.command, COMMAND), true);
        }
    }
    /// As it is shown everywhere, also in a system notification. Called before anybody sees it; a second time it
    /// changes nothing. What the owner agrees to keeps every character that would hide or reorder a part of it, written
    /// out, and what does not fit after that is `cut`.
    pub fn made_plain(mut self) -> Self {
        if self.kind.asks() {
            self.name = plain_text(&self.name);
            let text = plain_text(&self.text);
            // The request of a tool is all in `command`; its text only sums it up.
            self.cut |= self.via != Via::Tool && text.trim().chars().count() > TEXT;
            (self.text, self.command) = (clip(&text, TEXT), plain_text(&self.command));
            self.answers.retain(|a| plain_text(a) == *a);
        } else {
            self.text = clip(&plain(&self.text), TEXT);
        }
        // A request of a tool is answered on its card and nowhere else, so all of it has to be there.
        if self.via != Via::Tool && self.command.chars().count() > COMMAND {
            (self.command, self.cut) = (clip(&self.command, COMMAND), true);
        }
        self
    }
    /// Whether a yes may be given where only this entry is seen, in a system notification or on a phone: all of the
    /// request is there and short enough to be read at a glance.
    pub fn may_allow(&self) -> bool {
        // Blanks of any kind in the middle of a line could push the rest of it out of sight.
        let padded = |s: &str| s.lines().any(|l| {
            let mut run = 0;
            l.trim().chars().any(|c| { run = if c.is_whitespace() { run + 1 } else { 0 }; run >= 10 })
        });
        self.may_deny() && !self.cut && self.command.chars().count() <= SHOWN && self.command.lines().count() <= SHOWN_LINES && !padded(&self.command) && !padded(&self.text)
    }
    pub fn may_deny(&self) -> bool {
        self.kind == What::Approval && self.waits() && self.via != Via::Terminal && !self.request.is_empty()
    }
    /// One of the ready answers of a question.
    pub fn may_say(&self, text: &str) -> bool {
        self.kind == What::Question && self.waits() && !self.cut && self.via == Via::Chat &&!self.request.is_empty() && self.answers.iter().any(|a| a == text)
    }
    /// Something the safety brake refused while nobody could answer: the agent went on without it.
    fn left_undone(&self) -> bool {
        self.id.starts_with(LEFT_UNDONE)
    }
    /// Requests of Desk's tools stand on their own: an agent may wait for two at once and work meanwhile.
    fn stands_alone(&self) -> bool {
        self.via == Via::Tool && self.waits()
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Data {
    /// The newest first.
    entries: Vec<Entry>,
    /// Conversations with a dot and nothing in the list, and the lead of each ("" for none).
    dots: BTreeMap<String, String>,
}

impl Data {
    fn take_reply(&mut self, reply: &str, now: u64) -> Option<String> {
        let entry = self.entries.iter_mut().find(|e| e.reply.as_deref() == Some(reply))?;
        if !entry.can_message() || now.checked_sub(entry.at)? >= 1800 {
            return None;
        }
        entry.reply = None;
        Some(entry.chat.clone())
    }
    /// False when this very event is there already.
    fn add(&mut self, mut new: Entry, on_screen: bool) -> bool {
        if let Some(old) = self.entries.iter_mut().find(|e| e.id == new.id) {
            // Desk was started again, and the agent still waits for the same answer.
            if old.kind.waits() && old.done.as_deref() == Some("") {
                old.done = None;
            }
            return false;
        }
        new = new.made_plain();
        (new.up, new.fresh) = (!on_screen || new.stands_alone(), !on_screen);
        // Its session may be gone, or not found yet after a start of Desk: the list knows what it was called.
        if new.agent.is_empty() && let Some(old) = self.entries.iter().find(|e| e.chat == new.chat && !e.agent.is_empty()) {
            new.agent = old.agent.clone();
            for (to, from) in [(&mut new.name, &old.name), (&mut new.project, &old.project)] {
                if to.is_empty() {
                    to.clone_from(from);
                }
            }
        }
        self.dots.remove(&new.chat);
        self.entries.retain(|e| e.chat != new.chat || new.note || e.note || e.stands_alone());
        self.entries.insert(0, new);
        self.prune();
        true
    }
    fn left_undone(&mut self, mut entry: Entry, card: bool) {
        (entry.id, entry.note) = (format!("{LEFT_UNDONE}{}", entry.id), true);
        entry = entry.made_plain();
        if !self.entries.iter().any(|e| e.left_undone() && !e.old() && e.chat == entry.chat && e.text == entry.text) {
            self.add(entry, false);
            self.entries[0].up = card;
        }
    }
    fn prune(&mut self) {
        let mut old = 0;
        self.entries.retain(|e| {
            old += usize::from(e.old());
            !e.old() || old <= KEEP_OLD
        });
        self.entries.truncate(KEEP_ALL);
    }
    /// The owner has opened the conversation. What waits for an answer stays in the list without its card, and a request
    /// of a tool keeps it: the conversation has no place to answer it.
    fn seen(&mut self, chat: &str) {
        self.dots.retain(|slug, lead| slug != chat && lead != chat);
        for e in self.entries.iter_mut().filter(|e| e.chat == chat) {
            (e.up, e.fresh) = (e.up && e.stands_alone(), false);
            // There is nothing to answer: the owner knows now that the work stands.
            if (e.kind == What::Failed || e.left_undone()) && e.done.is_none() {
                (e.done, e.stands) = (Some(String::new()), e.kind == What::Failed);
            }
        }
    }
    /// The card is closed: what waits still counts, what has finished is read.
    fn close(&mut self, ids: &[String]) {
        for e in self.entries.iter_mut().filter(|e| ids.contains(&e.id)) {
            e.up = false;
            if !e.kind.waits() {
                e.fresh = false;
            }
        }
    }
    /// The card has left by itself; the dot stays.
    fn lower(&mut self, ids: &[String]) {
        self.entries.iter_mut().filter(|e| ids.contains(&e.id)).for_each(|e| e.up = false);
    }
    fn read_finished(&mut self) {
        self.entries.iter_mut().filter(|e| e.finished()).for_each(|e| (e.up, e.fresh) = (false, false));
    }
    fn unread(&mut self, chat: &str) {
        match self.entries.iter_mut().find(|e| e.chat == chat && e.done.is_none()) {
            Some(e) => e.fresh = true,
            None => { self.dots.insert(chat.into(), String::new()); }
        }
    }
    fn settle(&mut self, how: &str, which: impl Fn(&Entry) -> bool) {
        // The request may be gone a moment before anybody says how it ended.
        let open = |e: &Entry| e.waits() || (e.kind.waits() && e.done.as_deref() == Some("") && !how.is_empty());
        for e in self.entries.iter_mut().filter(|e| which(e)) {
            e.stands = false;
            if open(e) {
                e.end(how);
            }
        }
    }
    /// Nobody waits any more for what the last run of Desk asked, unless it asks again.
    fn after_restart(&mut self) {
        for e in self.entries.iter_mut().filter(|e| e.waits() && matches!(e.via, Via::Chat | Via::Tool) && !e.request.is_empty()) {
            e.done = Some(String::new());
        }
    }
    fn waiting(&self) -> usize {
        self.entries.iter().filter(|e| e.waits()).count()
    }
    /// Bots stand for themselves: they are started again at their hour.
    fn stuck_since(&self, from: u64) -> Option<u64> {
        let stands = |e: &&Entry| e.waits() && e.at >= from && (e.kind.asks() || e.kind == What::Failed) && !e.chat.starts_with("bot:") && !e.left_undone();
        self.entries.iter().filter(stands).map(|e| e.at).max()
    }
    /// What has finished since then, read or not, and what else nobody has read. The newest first.
    fn results(&self, from: u64) -> Vec<Entry> {
        self.entries.iter().filter(|e| e.finished() || (e.at >= from && !e.kind.waits())).cloned().collect()
    }
    fn finished(&self) -> usize {
        self.entries.iter().filter(|e| e.finished()).count()
    }
    /// What was not seen anywhere and may be told of in this place: what waits, and what has ended.
    fn unseen(&self, layout: &Layout, place: Place) -> (u32, u32) {
        let open = |waits: bool| self.entries.iter().filter(|e| e.fresh && e.done.is_none() && e.kind.waits() == waits && layout.tells(place, e.kind, &e.chat, &e.project)).count() as u32;
        (open(true), open(false))
    }
}

/// The words of an answer without the marks of Markdown: a card shows two lines of plain text.
fn plain(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let lines = text.lines().map(|l| l.trim().trim_start_matches(['#', '>']).trim_start()).filter(|l| !l.is_empty() && !l.starts_with("```"));
    let joined = lines.collect::<Vec<_>>().join(" ").replace("**", "").replace('`', "");
    let mut rest = joined.as_str();
    // `[words](address)` is its words.
    while let Some(open) = rest.find('[') {
        let link = rest[open..].find("](").and_then(|mid| rest[open + mid..].find(')').map(|end| (open + mid, open + mid + end)));
        match link {
            Some((mid, end)) if !rest[open + 1..mid].contains('[') => {
                out.push_str(&rest[..open]);
                out.push_str(&rest[open + 1..mid]);
                rest = &rest[end + 1..];
            }
            _ => {
                out.push_str(&rest[..=open]);
                rest = &rest[open + 1..];
            }
        }
    }
    out + rest
}

/// One paragraph, cut at a word when it is too long.
fn clip(text: &str, max: usize) -> String {
    let text = text.trim();
    let Some((end, _)) = text.char_indices().nth(max) else { return text.into() };
    let head = &text[..end];
    let end = head.rfind(char::is_whitespace).filter(|n| *n > end / 2).unwrap_or(end);
    format!("{}…", head[..end].trim_end())
}

pub struct Inbox {
    path: PathBuf,
    data: Mutex<Data>,
    away: Mutex<Away>,
}

/// Whether the owner sits at the computer, by its keys and its mouse.
#[derive(Clone, Debug, Default, PartialEq)]
struct Away {
    since: Option<u64>,
    /// The owner is back: when they left and came. Until they have read what came meanwhile.
    back: Option<(u64, u64)>,
}

impl Away {
    /// `idle`: seconds without a key or a move. True when the owner has just come back.
    fn look(&mut self, now: u64, idle: u64) -> bool {
        if idle >= AWAY_SECS {
            let since = now.saturating_sub(idle);
            self.since = Some(self.since.map_or(since, |s| s.min(since)));
            return false;
        }
        let Some(since) = self.since.take() else { return false };
        self.back = Some((since, now));
        true
    }
}

impl Inbox {
    pub fn new(path: PathBuf) -> Self {
        let mut data: Data = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        data.after_restart();
        Self { path, data: Mutex::new(data), away: Mutex::default() }
    }
    /// True when something has changed. A list that cannot be written is still right until Desk ends.
    fn edit(&self, change: impl FnOnce(&mut Data)) -> bool {
        let mut data = self.data.lock().unwrap_or_else(|e| e.into_inner());
        let before = data.clone();
        change(&mut data);
        if *data == before {
            return false;
        }
        if let Err(e) = persist(&self.path, &data) {
            eprintln!("inbox: {e}");
        }
        true
    }
    fn read<T>(&self, look: impl FnOnce(&Data) -> T) -> T {
        look(&self.data.lock().unwrap_or_else(|e| e.into_inner()))
    }
    fn away<T>(&self, look: impl FnOnce(&mut Away) -> T) -> T {
        look(&mut self.away.lock().unwrap_or_else(|e| e.into_inner()))
    }
}

fn persist(path: &Path, data: &Data) -> Result<(), String> {
    let dir = path.parent().filter(|d| !d.as_os_str().is_empty()).ok_or("no folder")?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    // Private (0600), and never half written.
    let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    tmp.write_all(&serde_json::to_vec(data).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    tmp.persist(path).map_err(|e| e.to_string())?;
    Ok(())
}

/// An entry as the window and the phones get it.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    #[serde(flatten)]
    entry: Entry,
    /// "waiting", "finished" or "earlier".
    part: &'static str,
    /// Desk shows its card.
    card: bool,
    muted: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    locked: bool,
    rows: Vec<Row>,
    /// Conversations with a dot, also those that are not in the list.
    dots: Vec<String>,
    /// When the owner left and came back, in seconds.
    #[serde(skip_serializing_if = "Option::is_none")]
    back: Option<(u64, u64)>,
}

impl View {
    fn of(data: &Data, layout: &Layout, back: Option<(u64, u64)>) -> Self {
        let rows: Vec<Row> = data.entries.iter().map(|e| Row {
            part: if e.waits() { "waiting" } else if e.finished() { "finished" } else { "earlier" },
            card: e.up && e.done.is_none() && layout.tells(Place::Desk, e.kind, &e.chat, &e.project),
            muted: layout.is_muted(&e.chat, &e.project),
            entry: e.clone(),
        }).collect();
        let mut dots: Vec<String> = data.dots.keys().cloned().chain(data.entries.iter().filter(|e| e.fresh).map(|e| e.chat.clone())).collect();
        dots.sort();
        dots.dedup();
        // One thing needs no summary.
        let back = back.filter(|(left, _)| rows.iter().filter(|r| r.card && r.entry.at >= *left).count() > 1);
        Self { locked: false, rows, dots, back }
    }
}

// ── Desk ────────────────────────────────────────────────────────────────────

fn inbox<R: Runtime>(app: &AppHandle<R>) -> Option<tauri::State<'_, Inbox>> {
    app.try_state::<Inbox>()
}

fn locked<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.try_state::<lock::Lock>().is_some_and(|l| l.is_locked())
}

pub(crate) fn layout_now<R: Runtime>(app: &AppHandle<R>) -> Layout {
    app.try_state::<App>().map(|s| layout::load(&s.layout_path)).unwrap_or_default()
}

/// While Desk is locked it names nothing.
fn view<R: Runtime>(app: &AppHandle<R>) -> View {
    let Some(inbox) = inbox(app) else { return View::default() };
    if locked(app) {
        return View { locked: true, ..View::default() };
    }
    let back = inbox.away(|a| a.back);
    let layout = layout_now(app);
    inbox.read(|d| View::of(d, &layout, back))
}

/// How much waits and how much has ended, of what this place is told of.
pub fn unseen<R: Runtime>(app: &AppHandle<R>, place: Place) -> (u32, u32) {
    let layout = layout_now(app);
    inbox(app).map_or((0, 0), |i| i.read(|d| d.unseen(&layout, place)))
}

/// Counts the changes, for whoever waits for the next one.
static CHANGES: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

pub fn changes() -> u64 {
    CHANGES.load(std::sync::atomic::Ordering::Relaxed)
}

/// Tells everybody who shows the list.
pub fn changed<R: Runtime>(app: &AppHandle<R>) {
    CHANGES.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let Some(inbox) = inbox(app) else { return };
    let _ = app.emit_to("main", EVENT, view(app));
    let (waiting, finished) = inbox.read(|d| (d.waiting(), d.finished()));
    if let Some(w) = crate::main_window(app) {
        let _ = w.set_badge_count(Some((waiting + finished) as i64).filter(|n| *n > 0));
    }
    // The lock screen of a phone counts what was not seen anywhere.
    let (waits, ended) = unseen(app, Place::Phone);
    if let Some(r) = app.try_state::<remote::RemoteState>() {
        r.push().open(waits, ended);
    }
}

fn edit<R: Runtime>(app: &AppHandle<R>, change: impl FnOnce(&mut Data)) {
    let Some(inbox) = inbox(app) else { return };
    if !inbox.edit(change) {
        return;
    }
    // What is not up any more hangs nowhere: neither here nor on the phones.
    let gone: Vec<String> = inbox.read(|d| d.entries.iter().filter(|e| !e.fresh && !d.entries.iter().any(|o| o.fresh && o.chat == e.chat)).map(|e| e.chat.clone()).collect());
    mac_notices::clear(gone.clone());
    if let Some(r) = app.try_state::<remote::RemoteState>() {
        r.push().withdraw(&gone);
    }
    changed(app);
}

/// A new event. `on_screen`: the owner looks at this conversation now, so it needs neither a card nor a dot. Only a
/// request of a tool has its card there too.
pub fn add<R: Runtime>(app: &AppHandle<R>, entry: Entry, on_screen: bool) {
    edit(app, |d| {
        d.add(entry, on_screen);
    });
}

/// Something the safety brake refused. An agent that tries it again adds nothing. `card`: it hangs as a card too.
pub fn left_undone<R: Runtime>(app: &AppHandle<R>, entry: Entry, card: bool) {
    edit(app, |d| d.left_undone(entry, card));
}

/// This one was asked to stay without a card.
pub fn card_down<R: Runtime>(app: &AppHandle<R>, id: &str) {
    edit(app, |d| d.lower(&[id.into()]));
}

/// A session of a lead has ended: the lead will tell. Only a dot on the lists.
pub fn dot<R: Runtime>(app: &AppHandle<R>, chat: &str, lead: &str) {
    edit(app, |d| {
        d.dots.insert(chat.into(), lead.into());
    });
}

/// The owner has these conversations before their eyes.
pub fn seen<R: Runtime>(app: &AppHandle<R>, chats: &[String]) {
    edit(app, |d| chats.iter().for_each(|c| d.seen(c)));
}

/// The request was answered, here or anywhere else.
pub fn settled<R: Runtime>(app: &AppHandle<R>, chat: &str, request: &str, how: &str) {
    edit(app, |d| d.settle(how, |e| e.chat == chat && e.request == request && e.via != Via::Tool));
}

/// The conversation works again, so neither its request nor its failure waits for the owner.
pub fn works<R: Runtime>(app: &AppHandle<R>, chat: &str) {
    edit(app, |d| d.settle("", |e| e.chat == chat && e.via != Via::Tool && !e.left_undone()));
}

/// The conversation goes on under another slug: what is in the list leads there.
pub fn renamed<R: Runtime>(app: &AppHandle<R>, old: &str, new: &str) {
    edit(app, |d| d.entries.iter_mut().filter(|e| e.chat == old).for_each(|e| e.chat = new.into()));
}

/// These conversations are gone for good, with their bots: nothing in the list leads to them any more.
pub fn forget<R: Runtime>(app: &AppHandle<R>, gone: impl Fn(&str) -> bool) {
    let Some(inbox) = inbox(app) else { return };
    let mut chats: Vec<String> = inbox.read(|d| d.entries.iter().map(|e| &e.chat).chain(d.dots.keys()).filter(|c| gone(c)).cloned().collect());
    if chats.is_empty() {
        return;
    }
    chats.sort();
    chats.dedup();
    mac_notices::clear(chats.clone());
    if let Some(r) = app.try_state::<remote::RemoteState>() {
        r.push().withdraw(&chats);
    }
    edit(app, |d| {
        d.entries.retain(|e| !chats.contains(&e.chat));
        d.dots.retain(|chat, _| !chats.contains(chat));
    });
}

/// The program was closed: nobody waits for the answer, and a failure stays one.
pub fn closed<R: Runtime>(app: &AppHandle<R>, chat: &str) {
    edit(app, |d| {
        // A later session can reuse this slug.
        for e in d.entries.iter_mut().filter(|e| e.chat == chat) {
            e.reply = None;
        }
        d.settle("", |e| e.chat == chat && e.via != Via::Tool && e.kind != What::Failed && !e.left_undone());
    });
}

/// `pending`: the requests that Desk's tools still wait with.
pub fn tools_wait<R: Runtime>(app: &AppHandle<R>, pending: &[String]) {
    edit(app, |d| d.settle("", |e| e.via == Via::Tool && !pending.contains(&e.request)));
}

/// Before the tool goes on and its request is gone from the list.
pub fn tool_answered<R: Runtime>(app: &AppHandle<R>, request: &str, allow: bool) {
    edit(app, |d| d.settle(verdict(allow), |e| e.via == Via::Tool && e.request == request));
}

pub fn verdict(allow: bool) -> &'static str {
    if allow { tr!("Zezwolone", "Allowed") } else { tr!("Odrzucone", "Denied") }
}

/// `how`: none when the decision was taken back.
pub fn mockup<R: Runtime>(app: &AppHandle<R>, chat: &str, how: Option<&str>) {
    edit(app, |d| match how {
        Some(how) => d.entries.iter_mut().filter(|e| e.chat == chat && e.kind == What::Mockup).for_each(|e| e.end(how)),
        None => d.entries.iter_mut().filter(|e| e.chat == chat && e.kind == What::Mockup).for_each(|e| e.done = None),
    });
}

/// When the newest thing came, not before `from`, that a session, a workflow or a disk stands still for.
pub fn stuck_since<R: Runtime>(app: &AppHandle<R>, from: u64) -> Option<u64> {
    inbox(app)?.read(|d| d.stuck_since(from))
}

/// What has finished since `from`, for the page of the morning.
pub fn results<R: Runtime>(app: &AppHandle<R>, from: u64) -> Vec<Entry> {
    inbox(app).map_or_else(Vec::new, |i| i.read(|d| d.results(from)))
}

/// Claim under the inbox lock, before delivery. A repeated action cannot also send a message.
pub fn take_reply(app: &AppHandle, reply: &str) -> Option<String> {
    let mut chat = None;
    inbox(app)?.edit(|data| chat = data.take_reply(reply, crate::remote::now()));
    chat
}

/// Does something of this conversation wait for the owner already?
pub fn waits<R: Runtime>(app: &AppHandle<R>, chat: &str) -> bool {
    inbox(app).is_some_and(|i| i.read(|d| d.entries.iter().any(|e| e.chat == chat && e.waits())))
}

/// Called every few seconds: notices when the owner leaves the computer and when they are back.
pub fn look<R: Runtime>(app: &AppHandle<R>) {
    let Some(inbox) = inbox(app) else { return };
    if inbox.away(|a| a.look(remote::now(), idle_secs())) {
        changed(app);
    }
}

#[cfg(target_os = "macos")]
fn idle_secs() -> u64 {
    crate::screen::idle_secs()
}
#[cfg(not(target_os = "macos"))]
fn idle_secs() -> u64 {
    0
}
/// Whether the owner left the computer that long ago. Only a Mac can tell; elsewhere the work decides alone.
pub fn left_for(secs: u64) -> bool {
    !cfg!(target_os = "macos") || idle_secs() >= secs
}

/// What the owner does with the list, in the window, in a notification or on a phone.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "act", rename_all = "camelCase")]
pub enum Act {
    /// The conversation was opened.
    Seen { chat: String },
    /// The cards were closed.
    Close { ids: Vec<String> },
    /// The cards left by themselves.
    Lower { ids: Vec<String> },
    ReadFinished,
    Unread { chat: String },
    /// "While you were away" was read.
    Back,
    Mute { chat: String, on: bool },
    /// A switch of the settings: this kind on the phones.
    Phone { what: String, on: bool },
    /// Answers exactly the entry with this id: `allow` for an approval, `text` for one of the ready answers.
    Answer { id: String, #[serde(default)] allow: Option<bool>, #[serde(default)] text: Option<String> },
}

impl Act {
    /// Kept in the layout, which the page writes.
    fn in_layout(&self) -> bool {
        matches!(self, Self::Mute { .. } | Self::Phone { .. })
    }
    /// Whether a phone may send this: what it says goes into the settings of the owner.
    pub fn from_a_phone(&self) -> bool {
        let named = |s: &str| !s.is_empty() && s.len() <= 400;
        match self {
            Self::Seen { chat } | Self::Unread { chat } | Self::Mute { chat, .. } => named(chat),
            Self::Close { ids } | Self::Lower { ids } => ids.len() <= KEEP_ALL,
            Self::Phone { what, .. } => What::LISTED.iter().any(|w| w.name() == what),
            Self::Answer { id, text, .. } => named(id) && text.as_ref().is_none_or(|t| t.len() <= crate::phone::MAX_TEXT),
            Self::ReadFinished | Self::Back => true,
        }
    }
    fn done_in(&self, layout: &Layout) -> bool {
        match self {
            Self::Mute { chat, on } => layout.muted.contains(chat) == *on,
            Self::Phone { what, on } => layout.notices.phone_off.contains(what) != *on,
            _ => true,
        }
    }
}

/// Looks for up to `tenths` of a second until the page has done it.
fn page_did(tenths: u32, done: impl Fn() -> bool) -> Result<(), String> {
    for _ in 0..tenths * 2 {
        if done() {
            return Ok(());
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    Err(tr!("Okno Deska na komputerze nie odpowiada.", "The Desk window on the computer does not answer.").into())
}

/// The page writes the layout.
fn write_layout(app: &AppHandle, act: &Act) -> Result<(), String> {
    app.emit_to("main", LAYOUT, act).map_err(|e| e.to_string())?;
    page_did(15, || act.done_in(&layout_now(app)))
}

/// The switches from before there were eight kinds: one of them off keeps its kinds from the phones.
fn shut(events: &[crate::remote_delivery::EventKind]) -> impl Iterator<Item = What> {
    What::LISTED.into_iter().filter(|w| !events.contains(&w.category()))
}

/// Turns on a kind behind an old switch that is off: the other kinds behind it stay off.
fn open_category(app: &AppHandle, what: &str) -> Result<(), String> {
    let Some(r) = app.try_state::<remote::RemoteState>() else { return Ok(()) };
    let now = r.push().view();
    let Some(kind) = shut(&now.preferences.events).find(|w| w.name() == what) else { return Ok(()) };
    for other in What::LISTED.into_iter().filter(|w| *w != kind && w.category() == kind.category()) {
        write_layout(app, &Act::Phone { what: other.name().into(), on: false })?;
    }
    let mut preferences = now.preferences;
    preferences.events.push(kind.category());
    r.push().settings(crate::remote_delivery::SettingsInput { server: now.server, token: None, preferences })
}

/// `from`: "desktop" or "phone", for the log of Desk's tools.
fn answer(app: &AppHandle, id: &str, allow: Option<bool>, text: Option<&str>, from: &str) -> Result<(), String> {
    let find = || inbox(app).and_then(|i| i.read(|d| d.entries.iter().find(|e| e.id == id && e.waits()).cloned()));
    let entry = find().ok_or(STALE)?;
    let may = match (allow, text) {
        (Some(true), None) => entry.may_allow(),
        (Some(false), None) => entry.may_deny(),
        (None, Some(text)) => entry.may_say(text),
        _ => false,
    };
    if !may {
        return Err(tr!("Na to odpowiesz tylko w rozmowie.", "Answer this one in the conversation.").into());
    }
    if let (Via::Tool, Some(allow)) = (entry.via, allow) {
        let mcp = app.try_state::<crate::mcp::AppMcp>().ok_or(STALE)?;
        return crate::answer_tool(app, &mcp.0, &entry.request, allow, from).map_err(|e| if e == crate::mcp::NO_SUCH_APPROVAL { STALE.into() } else { e });
    }
    // The page holds the chat. It looks once more whether the chat still waits with this very request.
    app.emit_to("main", ANSWER, serde_json::json!({ "id": id, "request": entry.request, "allow": allow, "text": text })).map_err(|e| e.to_string())?;
    page_did(50, || find().is_none())
}

pub fn act(app: &AppHandle, act: Act, from: &str) -> Result<(), String> {
    if locked(app) {
        return Err(tr!("Desk jest zablokowany.", "Desk is locked.").into());
    }
    if act.in_layout() {
        if let Act::Phone { what, on: true } = &act {
            open_category(app, what)?;
        }
        write_layout(app, &act)?;
        // A phone shows what is muted and what is off.
        changed(app);
        return Ok(());
    }
    match act {
        Act::Answer { id, allow, text } => answer(app, &id, allow, text.as_deref(), from)?,
        Act::Seen { chat } => seen(app, &[chat]),
        Act::Close { ids } => edit(app, |d| d.close(&ids)),
        Act::Lower { ids } => edit(app, |d| d.lower(&ids)),
        Act::ReadFinished => edit(app, Data::read_finished),
        Act::Unread { chat } => edit(app, |d| d.unread(&chat)),
        Act::Back => {
            if let Some(inbox) = inbox(app) {
                inbox.away(|a| a.back = None);
                edit(app, |d| d.entries.iter_mut().for_each(|e| e.up = false));
                changed(app);
            }
        }
        Act::Mute { .. } | Act::Phone { .. } => {}
    }
    Ok(())
}

/// The list for a phone, with what its switches show.
pub fn for_phone<R: Runtime>(app: &AppHandle<R>) -> serde_json::Value {
    let layout = layout_now(app);
    let mut out = serde_json::to_value(view(app)).unwrap_or_default();
    let mut off: std::collections::BTreeSet<String> = layout.notices.phone_off.iter().cloned().collect();
    if let Some(r) = app.try_state::<remote::RemoteState>() {
        off.extend(shut(&r.push().view().preferences.events).map(|w| w.name().into()));
    }
    out["muted"] = serde_json::json!(layout.muted);
    out["off"] = serde_json::json!(off);
    out
}

#[tauri::command(async)]
pub fn inbox_view(app: AppHandle) -> View {
    view(&app)
}

#[tauri::command(async)]
pub fn inbox_act(app: AppHandle, what: Act) -> Result<(), String> {
    act(&app, what, "desktop")
}

/// The name that the owner gave to a session, under the keys of `sessionParity.ts`.
fn given_name(layout: &Layout, s: &crate::tmux::SessionInfo) -> Option<String> {
    let old = if s.agent == "claude" && s.instance == 0 { s.path.clone() } else { format!("{}#{}:{}", s.agent, s.instance, s.path) };
    let stored = if s.account.is_empty() || s.account == format!("{}-default", s.agent) {
        old.clone()
    } else {
        format!("account:{}", serde_json::to_string(&(&s.path, &s.agent, s.instance, &s.account)).unwrap_or_default())
    };
    [&s.slug, &stored, &old].into_iter().find_map(|key| layout.titles.get(key)).cloned()
}

/// The kind of the end of a piece of work. `took`: its seconds, when they are known.
pub fn end_of(chat: &str, lead: bool, busy: bool, took: Option<u64>, long_after: u32) -> What {
    // Sessions of the lead still work: it has only said something on the way.
    if lead {
        return if busy { What::Short } else { What::Summary };
    }
    if took.is_some_and(|t| t <= u64::from(long_after)) {
        return What::Short;
    }
    if chat.starts_with("bot:") { What::BotReply } else { What::Finished }
}

/// The name of the folder, as the lists show it.
pub fn folder(path: &str) -> String {
    Path::new(path).file_name().map(|f| f.to_string_lossy().into_owned()).unwrap_or_default()
}

/// What is known of the session behind a slug.
pub(crate) fn about(entry: &mut Entry, tile: Option<&tiles::Tile>, layout: &Layout) {
    let Some(tile) = tile else { return };
    if let Some(name) = given_name(layout, &tile.info) {
        entry.name = name;
    }
    if entry.agent.is_empty() {
        entry.agent = tile.info.agent.clone();
    }
    if entry.project.is_empty() {
        entry.project = tile.info.path.clone();
    }
    if entry.name.is_empty() {
        entry.name = tile.title.clone().unwrap_or_default();
    }
    entry.child |= tile.parent.is_some();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(id: &str, chat: &str, kind: What) -> Entry {
        Entry { request: format!("r-{id}"), via: Via::Chat, ..Entry::new(id.into(), chat.into(), kind, 100) }
    }
    fn with(entries: &[(&str, &str, What)]) -> Data {
        let mut d = Data::default();
        for (id, chat, kind) in entries {
            assert!(d.add(entry(id, chat, *kind), false));
        }
        d
    }
    fn view(d: &Data, layout: &Layout) -> View {
        View::of(d, layout, None)
    }
    fn part<'a>(v: &'a View, part: &str) -> Vec<&'a str> {
        v.rows.iter().filter(|r| r.part == part).map(|r| r.entry.id.as_str()).collect()
    }

    #[test]
    fn a_phone_reply_names_one_chat_once_and_never_a_permission_or_terminal() {
        let mut d = Data::default();
        for (chat, kind, via) in [("a", What::Finished, Via::Chat), ("b", What::Approval, Via::Chat),
            ("c", What::Short, Via::Terminal), ("bot:1", What::BotReply, Via::Terminal), ("talk:2", What::Finished, Via::Chat)] {
            d.add(Entry { via, reply: Some(format!("ref-{chat}")), ..Entry::new(chat.into(), chat.into(), kind, 100) }, false);
        }
        assert_eq!(d.take_reply("ref-a", 101).as_deref(), Some("a"));
        assert_eq!(d.take_reply("ref-a", 102), None);
        assert_eq!(d.take_reply("ref-b", 102), None);
        assert_eq!(d.take_reply("ref-c", 102), None);
        d.add(entry("new", "talk:2", What::Question), false);
        assert_eq!(d.take_reply("ref-talk:2", 102), None);
        assert_eq!(d.take_reply("ref-bot:1", 1900), None);
    }

    #[test]
    fn each_place_counts_only_what_it_is_told_of() {
        let mut d = with(&[("1", "a", What::Approval), ("2", "b", What::Finished), ("3", "c", What::Finished)]);
        let mut layout = Layout { notifications: true, ..Layout::default() };
        layout.notices.phone_off.push("finished".into());
        assert_eq!((d.unseen(&layout, Place::Mac), d.unseen(&layout, Place::Phone)), ((1, 2), (1, 0)));
        d.seen("b");
        assert_eq!(d.unseen(&layout, Place::Mac), (1, 1), "read already");
    }

    #[test]
    fn opening_ends_what_has_finished_and_keeps_what_waits_for_an_answer() {
        let mut d = with(&[("1", "a", What::Approval), ("2", "b", What::Finished), ("3", "c", What::Mockup), ("4", "d", What::Failed)]);
        assert_eq!((d.waiting(), d.finished()), (3, 1));
        ["a", "b", "c", "d"].iter().for_each(|c| d.seen(c));
        assert!(d.entries.iter().all(|e| !e.up && !e.fresh), "no card and no dot is left");
        let v = view(&d, &Layout::default());
        assert_eq!(part(&v, "waiting"), ["3", "1"], "a request and a mockup wait on; there is nothing to answer in a failure");
        assert_eq!(part(&v, "earlier"), ["4", "2"]);
    }

    #[test]
    fn a_failure_that_was_only_read_stands_until_its_work_goes_on() {
        let stands = |d: &Data| d.entries.iter().filter(|e| e.stands).map(|e| e.id.as_str()).collect::<Vec<_>>().join(" ");
        let mut d = with(&[("1", "a", What::Failed), ("2", "b", What::Failed), ("3", "c", What::Question)]);
        assert_eq!(stands(&d), "");
        ["a", "b", "c"].iter().for_each(|c| d.seen(c));
        assert_eq!((stands(&d).as_str(), d.waiting()), ("2 1", 1), "read, and nobody has gone on");
        d.settle("", |e| e.chat == "a");
        assert_eq!(stands(&d), "2");
        d.add(entry("4", "b", What::Finished), false);
        assert_eq!(stands(&d), "", "the newer event of the conversation says it all");
    }

    #[test]
    fn the_morning_has_what_ended_in_the_night_and_what_nobody_has_read() {
        let mut d = with(&[("1", "a", What::Finished), ("2", "b", What::Finished), ("3", "c", What::Failed), ("4", "d", What::BotReply)]);
        for (id, at) in [("1", 10), ("2", 10), ("3", 60), ("4", 60)] {
            d.entries.iter_mut().find(|e| e.id == id).unwrap().at = at;
        }
        ["b", "d"].iter().for_each(|c| d.seen(c));
        assert_eq!(d.results(50).iter().map(|e| e.id.as_str()).collect::<Vec<_>>(), ["4", "1"]);
    }

    #[test]
    fn a_closed_card_of_a_request_still_counts_and_a_finished_one_is_read() {
        let mut d = with(&[("1", "a", What::Question), ("2", "b", What::BotReply)]);
        d.close(&["1".into(), "2".into()]);
        assert_eq!((d.waiting(), d.finished()), (1, 0));
        assert!(d.entries.iter().all(|e| !e.up));
        assert!(d.entries[1].fresh, "the dot of what waits stays");
    }

    #[test]
    fn a_session_stands_still_for_a_question_or_a_failure_and_not_when_it_has_finished() {
        let since = |entries: &[(&str, &str, What)], from| with(entries).stuck_since(from);
        for what in [What::Approval, What::Question, What::Failed] {
            assert_eq!(since(&[("1", "a", what)], 100), Some(100), "{what:?}");
            assert_eq!(since(&[("1", "a", what)], 101), None, "from before the silence");
        }
        assert_eq!(since(&[("1", "a", What::Finished), ("2", "b", What::Mockup), ("3", "bot:x", What::Failed)], 0), None);
        let mut d = with(&[("1", "a", What::Question)]);
        d.settle("ok", |e| e.id == "1");
        assert_eq!(d.stuck_since(0), None, "answered");
    }

    #[test]
    fn a_short_answer_leaves_by_itself_and_keeps_its_dot() {
        let mut d = with(&[("1", "a", What::Short)]);
        d.lower(&["1".into()]);
        assert_eq!((d.entries[0].up, d.entries[0].fresh, d.finished()), (false, true, 1));
    }

    #[test]
    fn a_newer_event_takes_the_place_of_the_older_one_of_its_conversation() {
        let mut d = with(&[("1", "a", What::Approval), ("2", "a", What::Finished), ("3", "b", What::Finished)]);
        assert_eq!(d.entries.iter().map(|e| e.id.as_str()).collect::<Vec<_>>(), ["3", "2"]);
        assert!(!d.add(entry("3", "b", What::Finished), false), "the same event told twice");
        let tool = |id: &str| Entry { via: Via::Tool, ..entry(id, "a", What::Approval) };
        assert!(d.add(tool("t1"), false) && d.add(tool("t2"), false) && d.add(entry("4", "a", What::Finished), false));
        assert_eq!(d.waiting(), 2, "each request of a tool waits for its own answer");
        d.settle("", |e| e.request == "r-t1");
        assert_eq!(d.waiting(), 1);
        d.settle("ok", |e| e.request == "r-t1");
        assert_eq!(d.entries.iter().find(|e| e.id == "t1").unwrap().done.as_deref(), Some("ok"), "said a moment after it was gone");
    }

    #[test]
    fn a_word_beside_a_conversation_neither_replaces_its_question_nor_is_replaced() {
        let note = |id: &str, kind| Entry { note: true, ..entry(id, "a", kind) };
        let mut d = with(&[("1", "a", What::Question)]);
        assert!(d.add(note("n1", What::Finished), false) && d.add(note("n2", What::Failed), false));
        assert_eq!((d.waiting(), d.finished()), (2, 1), "the question still waits");
        assert!(d.add(entry("2", "a", What::Finished), false));
        assert_eq!(d.entries.iter().map(|e| e.id.as_str()).collect::<Vec<_>>(), ["2", "n2", "n1"], "only the event before it is gone");
        d.settle("", |e| e.chat == "a");
        assert_eq!((d.waiting(), d.finished()), (0, 2), "it works again");
        d.seen("a");
        assert_eq!(d.finished(), 0, "one look reads them all");
    }

    #[test]
    fn what_the_safety_brake_refused_waits_once_until_the_conversation_is_opened() {
        let mut d = Data::default();
        let refused = |id: &str, target: &str| Entry { text: format!("A release: {target}"), ..entry(id, "a", What::Approval) };
        d.left_undone(refused("1", "v1"), false);
        d.left_undone(refused("2", "v1"), false);
        d.left_undone(refused("3", "v2"), true);
        assert_eq!(d.entries.iter().map(|e| (e.id.as_str(), e.up)).collect::<Vec<_>>(), [("brake:3", true), ("brake:1", false)], "tried again at night: one thing");
        assert_eq!(d.stuck_since(0), None, "the agent went on, so nobody is woken");
        d.add(entry("4", "a", What::Finished), false);
        assert_eq!((d.waiting(), d.finished()), (2, 1), "it stays beside the end of the work");
        d.seen("a");
        assert_eq!(d.waiting(), 0);
        d.left_undone(refused("5", "v1"), true);
        assert_eq!(d.waiting(), 1, "tried again after the owner has read it");
    }

    #[test]
    fn a_list_from_before_the_notes_is_read_as_it_is() {
        let mut old = serde_json::to_value(entry("1", "a", What::Finished)).unwrap();
        old.as_object_mut().unwrap().remove("note");
        assert!(!serde_json::from_value::<Entry>(old).unwrap().note);
    }

    #[test]
    fn what_is_on_screen_gets_neither_a_card_nor_a_dot() {
        let mut d = Data::default();
        d.add(entry("1", "a", What::Finished), true);
        d.add(entry("2", "b", What::Approval), true);
        let v = view(&d, &Layout::default());
        assert!(v.rows.iter().all(|r| !r.card) && v.dots.is_empty());
        assert_eq!((part(&v, "earlier"), part(&v, "waiting")), (vec!["1"], vec!["2"]));
    }

    #[test]
    fn a_request_of_a_tool_has_its_card_also_over_its_own_conversation() {
        let mut d = Data::default();
        d.add(Entry { via: Via::Tool, ..entry("1", "a", What::Approval) }, true);
        let cards = |d: &Data| view(d, &Layout::default()).rows.iter().filter(|r| r.card).count();
        assert_eq!((cards(&d), d.entries[0].fresh), (1, false), "nothing in the conversation can answer it");
        d.seen("a");
        assert_eq!(cards(&d), 1, "looking at the conversation does not answer it");
        d.close(&["1".into()]);
        d.seen("a");
        assert_eq!((cards(&d), d.waiting()), (0, 1), "the owner put it away into the list");
        let mut d = Data::default();
        d.add(Entry { via: Via::Tool, ..entry("1", "a", What::Approval) }, true);
        d.settle("Zezwolone", |e| e.request == "r-1");
        assert_eq!(cards(&d), 0);
    }

    #[test]
    fn an_answer_ends_only_the_request_it_names() {
        let mut d = with(&[("1", "a", What::Approval)]);
        d.settle("x", |e| e.chat == "a" && e.request == "an older one");
        assert_eq!(d.waiting(), 1);
        d.settle("Zezwolone", |e| e.chat == "a" && e.request == "r-1");
        d.settle("Odrzucone", |e| e.chat == "a" && e.request == "r-1");
        d.settle("", |e| e.chat == "a");
        assert_eq!(d.entries[0].done.as_deref(), Some("Zezwolone"), "what is answered stays as it was answered");
    }

    #[test]
    fn the_dots_of_sub_sessions_go_when_their_lead_is_opened() {
        let mut d = Data::default();
        d.dots.insert("child".into(), "lead".into());
        d.dots.insert("other".into(), String::new());
        assert_eq!(view(&d, &Layout::default()).dots, ["child", "other"]);
        d.seen("lead");
        assert_eq!(view(&d, &Layout::default()).dots, ["other"]);
        d.unread("x");
        d.seen("x");
        assert_eq!(d.dots.len(), 1);
    }

    #[test]
    fn an_entry_of_a_session_that_is_not_found_keeps_what_it_was_called() {
        let mut d = Data::default();
        d.add(Entry { name: "Koszyk".into(), agent: "claude".into(), project: "/p".into(), ..entry("1", "a", What::Approval) }, false);
        d.add(entry("2", "b", What::Approval), false);
        d.add(entry("3", "a", What::Approval), false);
        let e = &d.entries[0];
        assert_eq!((e.id.as_str(), e.name.as_str(), e.agent.as_str(), e.project.as_str()), ("3", "Koszyk", "claude", "/p"));
        assert_eq!(d.entries[1].name, "", "another session gives it nothing");
    }

    #[test]
    fn the_list_outlives_a_restart_and_a_request_waits_again_only_when_it_is_asked_again() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("inbox.json");
        let first = Inbox::new(path.clone());
        assert!(first.edit(|d| *d = with(&[("1", "a", What::Approval), ("2", "b", What::Finished), ("3", "c", What::Mockup)])));
        assert!(!first.edit(|_| {}), "nothing to write");
        first.edit(|d| d.entries[0].request.clear());
        let second = Inbox::new(path);
        assert_eq!(second.read(|d| (d.waiting(), d.finished())), (1, 1), "the mockup and the finished work");
        assert!(!second.data.lock().unwrap().add(entry("1", "a", What::Approval), false));
        assert_eq!(second.read(Data::waiting), 2);
        assert!(second.read(|d| d.entries.iter().find(|e| e.id == "1").unwrap().up), "its card hangs as before");
    }

    #[test]
    fn a_muted_session_is_silent_about_its_end_and_still_asks() {
        let d = with(&[("1", "a", What::Approval), ("2", "b", What::Finished), ("3", "c", What::Finished)]);
        let mut layout = Layout { muted: vec!["a".into(), "b".into()], ..Layout::default() };
        let cards = |l: &Layout| view(&d, l).rows.into_iter().filter(|r| r.card).map(|r| r.entry.id).collect::<Vec<_>>();
        assert_eq!(cards(&layout), ["3", "1"]);
        assert_eq!(part(&view(&d, &layout), "finished"), ["3", "2"], "it stays in the list");
        layout.notices.muted_asks = false;
        assert_eq!(cards(&layout), ["3"]);
        layout.notices.desk_off = vec!["finished".into()];
        assert!(cards(&layout).is_empty());
    }

    #[test]
    fn the_length_of_the_work_and_its_place_tell_the_kind() {
        assert_eq!(end_of("s", false, false, Some(120), 120), What::Short);
        assert_eq!(end_of("s", false, false, Some(121), 120), What::Finished);
        assert_eq!(end_of("s", false, false, None, 120), What::Finished, "an unknown time is no short one");
        assert_eq!(end_of("bot:1", false, false, Some(500), 120), What::BotReply);
        assert_eq!(end_of("s", true, false, Some(5), 120), What::Summary);
        assert_eq!(end_of("s", true, true, Some(500), 120), What::Short, "its sessions still work");
        assert_eq!(end_of("s", false, false, Some(3), 0), What::Finished, "everything hangs");
    }

    #[test]
    fn a_yes_from_afar_needs_the_whole_request_and_one_that_still_waits() {
        let asks = |command: &str| Entry { command: command.into(), ..entry("1", "a", What::Approval) };
        assert!(asks("ls").may_allow() && asks("ls").may_deny());
        for e in [asks(&"x".repeat(SHOWN + 1)), asks("a\nb\nc\nd\ne\nf\ng"), Entry { cut: true, ..asks("ls") }] {
            assert!(!e.may_allow() && e.may_deny(), "a no harms nobody");
        }
        for e in [Entry { via: Via::Terminal, ..asks("ls") }, Entry { request: String::new(), ..asks("ls") }, Entry { done: Some(String::new()), ..asks("ls") }, entry("1", "a", What::Question)] {
            assert!(!e.may_allow() && !e.may_deny());
        }
        let question = Entry { answers: vec!["Tak".into()], ..entry("2", "a", What::Question) };
        assert!(question.may_say("Tak") && !question.may_say("Nie") && !asks("ls").may_say("Tak"));
    }

    #[test]
    fn a_card_shows_words_without_the_marks_of_markdown() {
        assert_eq!(plain("## Gotowe\n\n- **Filtr** w `list.ts`, zob. [opis](https://x.pl/a) i tab[0]\n```ts"), "Gotowe - Filtr w list.ts, zob. opis i tab[0]");
        let mut d = Data::default();
        d.add(Entry { text: "Użyć **pg**?".into(), ..entry("1", "a", What::Question) }, false);
        assert_eq!(d.entries[0].text, "Użyć **pg**?", "a question is shown as it was asked");
    }

    #[test]
    fn nothing_in_a_request_can_hide_the_rest_of_it() {
        let shown = |command: &str| {
            let mut d = Data::default();
            d.add(Entry { command: command.into(), ..entry("1", "a", What::Approval) }, false);
            d.entries.remove(0)
        };
        assert_eq!(shown("ls\rrm -rf x").command, "ls\\u{000d}rm -rf x");
        assert_eq!(shown("ls\u{2028}rm \u{202E}x\u{200B}").command, "ls\\u{2028}rm \\u{202e}x\\u{200b}");
        for gap in [" ".repeat(60), "\u{A0}".repeat(12), "\u{3000}".repeat(12), " \u{2003}".repeat(6)] {
            assert!(!shown(&format!("ls{gap}; rm -rf x")).may_allow(), "{gap:?}");
        }
        // Written out it no longer fits: what is not there cannot be agreed to, nor answered.
        let long = |kind| Entry { text: "\u{202E}".repeat(TEXT / 2), answers: vec!["Tak".into()], ..entry("3", "a", kind) }.made_plain();
        assert!(long(What::Approval).cut && !long(What::Approval).may_allow() && !long(What::Question).may_say("Tak"));
        let tool = Entry { via: Via::Tool, command: "ls".into(), text: "x".repeat(TEXT * 2), ..entry("4", "a", What::Approval) }.made_plain();
        assert!(!tool.cut && tool.may_allow());
        assert_eq!(tool.clone().made_plain(), tool);
        assert_eq!(long(What::Approval).made_plain(), long(What::Approval));
        assert!(shown("if a\n            b").may_allow(), "an indented line hides nothing");
        let mut d = Data::default();
        d.add(Entry { answers: vec!["Tak".into(), "Nie\u{202E}".into()], ..entry("2", "a", What::Question) }, false);
        assert_eq!(d.entries[0].answers, ["Tak"]);
    }

    #[test]
    fn a_session_goes_by_the_name_that_the_owner_gave_it() {
        let s = |instance, account: &str| crate::tmux::SessionInfo { slug: "crm".into(), path: "/p".into(), agent: "claude".into(), instance, account: account.into() };
        let layout = |key: &str| Layout { titles: BTreeMap::from([(key.to_string(), "Faktury".to_string())]), ..Layout::default() };
        for (key, session) in [("crm", s(0, "")), ("/p", s(0, "claude-default")), ("claude#2:/p", s(2, "")), (r#"account:["/p","claude",0,"claude-work"]"#, s(0, "claude-work"))] {
            assert_eq!(given_name(&layout(key), &session).as_deref(), Some("Faktury"), "{key}");
        }
        assert_eq!(given_name(&layout("/other"), &s(0, "")), None);
    }

    #[test]
    fn an_old_switch_that_is_off_keeps_all_its_kinds_from_the_phones() {
        use crate::remote_delivery::EventKind::{Approval, BotReply, Finished};
        assert_eq!(shut(&[Approval, Finished, BotReply]).count(), 0);
        assert_eq!(shut(&[Finished, BotReply]).map(What::name).collect::<Vec<_>>(), ["approval", "question", "mockup"]);
    }

    #[test]
    fn a_summary_waits_for_an_owner_who_was_away() {
        let mut away = Away::default();
        assert!(!away.look(1000, 10));
        assert!(!away.look(1400, 300) && !away.look(2000, 900));
        assert!(away.look(2005, 1));
        assert_eq!(away.back, Some((1100, 2005)));
        assert!(!away.look(2010, 1), "only once");
        let mut d = with(&[("1", "a", What::Finished), ("2", "b", What::Finished)]);
        d.entries.iter_mut().for_each(|e| e.at = 1500);
        let back = |d: &Data| View::of(d, &Layout::default(), away.back).back;
        assert!(back(&d).is_some());
        d.entries[0].at = 900;
        assert!(back(&d).is_none(), "one thing needs no summary");
    }

    #[test]
    fn the_list_does_not_grow_without_end() {
        let mut d = Data::default();
        for n in 0..300 {
            d.add(entry(&n.to_string(), &format!("c{n}"), What::Finished), n % 2 == 0);
        }
        assert_eq!(d.entries.iter().filter(|e| e.old()).count(), KEEP_OLD);
        assert!(d.entries.len() <= KEEP_ALL);
        assert!(clip(&"słowo ".repeat(100), TEXT).chars().count() <= TEXT + 1);
        let mut long = entry("x", "x", What::Approval);
        long.command = "a".repeat(COMMAND + 1);
        d.add(long, false);
        assert!(d.entries[0].cut, "nobody may agree to what they cannot read");
        d.add(Entry { id: "t".into(), via: Via::Tool, command: "b".repeat(COMMAND * 3), cut: false, ..d.entries[0].clone() }, false);
        assert_eq!((d.entries[0].command.len(), d.entries[0].cut), (COMMAND * 3, false), "the card of a tool shows all that a yes covers");
        d.settle("", |e| e.id == "t");
        assert!(d.entries[0].command.len() < COMMAND * 2);
    }
}
