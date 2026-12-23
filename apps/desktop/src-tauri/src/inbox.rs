//! The one list of what waits for the owner and what has finished. The cards and the bell of the window, the
//! notifications of this computer and the phones all show this list, so what is read or answered in one place is
//! gone in the others. `owner_events.rs` puts the events in; the list survives a restart of Desk.

use crate::layout::{self, Layout, Place};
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
/// So many of the read and answered ones stay under "Earlier".
const KEEP_OLD: usize = 40;
const KEEP_ALL: usize = 200;
/// Longer texts are read in the conversation.
const TEXT: usize = 280;
const COMMAND: usize = 2000;
/// Without a key or a move of the mouse for so long the owner is not at the computer.
const AWAY_SECS: u64 = 300;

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
}

impl Entry {
    pub fn new(id: String, chat: String, kind: What, at: u64) -> Self {
        Self {
            id, chat, kind, at,
            name: String::new(), project: String::new(), agent: String::new(), child: false, text: String::new(), command: String::new(),
            answers: vec![], request: String::new(), via: Via::Terminal, cut: false, up: false, fresh: false, done: None,
        }
    }
    /// It waits for the owner: nobody goes on without them.
    pub fn waits(&self) -> bool {
        self.kind.waits() && self.done.is_none()
    }
    pub fn finished(&self) -> bool {
        !self.kind.waits() && self.fresh
    }
    fn old(&self) -> bool {
        !self.waits() && !self.finished()
    }
    fn end(&mut self, how: &str) {
        self.done = Some(how.into());
        (self.up, self.fresh) = (false, false);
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
    /// False when this very event is there already.
    fn add(&mut self, mut new: Entry, on_screen: bool) -> bool {
        if let Some(old) = self.entries.iter_mut().find(|e| e.id == new.id) {
            // Desk was started again, and the agent still waits for the same answer.
            if old.kind.waits() && old.done.as_deref() == Some("") {
                old.done = None;
            }
            return false;
        }
        new.text = clip(&new.text, TEXT);
        if new.command.chars().count() > COMMAND {
            new.command = clip(&new.command, COMMAND);
            new.cut = true;
        }
        (new.up, new.fresh) = (!on_screen, !on_screen);
        self.dots.remove(&new.chat);
        self.entries.retain(|e| e.chat != new.chat || e.stands_alone());
        self.entries.insert(0, new);
        self.prune();
        true
    }
    fn prune(&mut self) {
        let mut old = 0;
        self.entries.retain(|e| {
            old += usize::from(e.old());
            !e.old() || old <= KEEP_OLD
        });
        self.entries.truncate(KEEP_ALL);
    }
    /// The owner has opened the conversation. What waits for an answer stays in the list without its card.
    fn seen(&mut self, chat: &str) {
        self.dots.retain(|slug, lead| slug != chat && lead != chat);
        for e in self.entries.iter_mut().filter(|e| e.chat == chat) {
            (e.up, e.fresh) = (false, false);
            // There is nothing to answer: the owner knows now that the work stands.
            if e.kind == What::Failed && e.done.is_none() {
                e.done = Some(String::new());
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
        self.entries.iter_mut().filter(|e| open(e) && which(e)).for_each(|e| e.end(how));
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
    fn finished(&self) -> usize {
        self.entries.iter().filter(|e| e.finished()).count()
    }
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

/// Tells everybody who shows the list.
pub fn changed<R: Runtime>(app: &AppHandle<R>) {
    let Some(inbox) = inbox(app) else { return };
    let _ = app.emit_to("main", EVENT, view(app));
    let (waiting, finished) = inbox.read(|d| (d.waiting(), d.finished()));
    if let Some(w) = crate::main_window(app) {
        let _ = w.set_badge_count(Some((waiting + finished) as i64).filter(|n| *n > 0));
    }
    // The lock screen of a phone counts what was not seen anywhere.
    let layout = layout_now(app);
    let (waits, ended) = inbox.read(|d| {
        let open = |waits: bool| d.entries.iter().filter(|e| e.fresh && e.done.is_none() && e.kind.waits() == waits && layout.tells(Place::Phone, e.kind, &e.chat, &e.project)).count() as u32;
        (open(true), open(false))
    });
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

/// A new event. `on_screen`: the owner looks at this conversation now, so it needs neither a card nor a dot.
pub fn add<R: Runtime>(app: &AppHandle<R>, entry: Entry, on_screen: bool) {
    edit(app, |d| {
        d.add(entry, on_screen);
    });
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
    edit(app, |d| d.settle("", |e| e.chat == chat && e.via != Via::Tool));
}

/// The program was closed: nobody waits for the answer, and a failure stays one.
pub fn closed<R: Runtime>(app: &AppHandle<R>, chat: &str) {
    edit(app, |d| d.settle("", |e| e.chat == chat && e.via != Via::Tool && e.kind != What::Failed));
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
}

impl Act {
    /// Kept in the layout, which the page writes.
    fn in_layout(&self) -> bool {
        matches!(self, Self::Mute { .. } | Self::Phone { .. })
    }
    fn done_in(&self, layout: &Layout) -> bool {
        match self {
            Self::Mute { chat, on } => layout.muted.contains(chat) == *on,
            Self::Phone { what, on } => layout.notices.phone_off.contains(what) != *on,
            _ => true,
        }
    }
}

pub fn act<R: Runtime>(app: &AppHandle<R>, act: Act) -> Result<(), String> {
    if locked(app) {
        return Err(tr!("Desk jest zablokowany.", "Desk is locked.").into());
    }
    if act.in_layout() {
        app.emit_to("main", LAYOUT, &act).map_err(|e| e.to_string())?;
        for _ in 0..30 {
            if act.done_in(&layout_now(app)) {
                return Ok(());
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        return Err(tr!("Okno Deska na komputerze nie odpowiada.", "The Desk window on the computer does not answer.").into());
    }
    match act {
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
    out["muted"] = serde_json::json!(layout.muted);
    out["off"] = serde_json::json!(layout.notices.phone_off);
    out
}

#[tauri::command(async)]
pub fn inbox_view(app: AppHandle) -> View {
    view(&app)
}

#[tauri::command(async)]
pub fn inbox_act(app: AppHandle, what: Act) -> Result<(), String> {
    act(&app, what)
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
pub(crate) fn about(entry: &mut Entry, tile: Option<&tiles::Tile>) {
    let Some(tile) = tile else { return };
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
    fn a_closed_card_of_a_request_still_counts_and_a_finished_one_is_read() {
        let mut d = with(&[("1", "a", What::Question), ("2", "b", What::BotReply)]);
        d.close(&["1".into(), "2".into()]);
        assert_eq!((d.waiting(), d.finished()), (1, 0));
        assert!(d.entries.iter().all(|e| !e.up));
        assert!(d.entries[1].fresh, "the dot of what waits stays");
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
    fn what_is_on_screen_gets_neither_a_card_nor_a_dot() {
        let mut d = Data::default();
        d.add(entry("1", "a", What::Finished), true);
        d.add(entry("2", "b", What::Approval), true);
        let v = view(&d, &Layout::default());
        assert!(v.rows.iter().all(|r| !r.card) && v.dots.is_empty());
        assert_eq!((part(&v, "earlier"), part(&v, "waiting")), (vec!["1"], vec!["2"]));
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
    }
}
