//! The session history: every conversation held with Claude Code or Codex on
//! this computer, in any folder and on any account, to go back to one.
//!
//! Some transcripts have hundreds of megabytes, so a list reads only the
//! beginning and the end of a file, and only when the file changed since the
//! last time. Messages are counted on request, each file once.

use super::{HEAD_LINES, folder, is_session_id, message_text, typed};
use crate::accounts::Account;
use crate::chat::TILE_CHAT;
use crate::mirror::{Past, past};
use crate::tiles::{self, checkout};
use memchr::memmem;
use serde::Serialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::UNIX_EPOCH;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: String,
    /// "claude" or "codex".
    pub agent: String,
    /// The account it was held on: only that one can continue it.
    pub account: String,
    /// The folder it continues in.
    pub path: String,
    pub title: String,
    pub last: Option<Said>,
    pub model: Option<String>,
    pub branch: Option<String>,
    /// None: not counted yet.
    pub messages: Option<u32>,
    /// Last written, Unix milliseconds.
    pub modified_ms: u64,
    /// The terminal tile it runs in right now.
    pub tile: Option<String>,
    /// Manager mode was on in it.
    pub manager: bool,
    /// The conversation whose agent gave this one its task.
    pub lead: Option<String>,
    /// How many sessions it gave work to, as far as Desk knows.
    pub children: u32,
    /// Its folder is no longer there: it can be read, but not continued in that place.
    pub gone: bool,
    /// The project of a worktree that is gone.
    pub worktree_of: Option<String>,
    /// Held by voice with the assistant of Desk: it has a list of its own in Głos.
    pub voice: bool,
}

/// The last thing said, on one line.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Said {
    pub mine: bool,
    pub text: String,
}

const HEAD_BYTES: u64 = 1024 * 1024;
/// The end of a file read for the title and the last message; the longer one when a long tool answer hides them.
const TAILS: [u64; 2] = [256 * 1024, 4 * 1024 * 1024];
/// The end of a transcript shown when its conversation is opened again.
const SHOWN_BYTES: u64 = 8 * 1024 * 1024;
const TITLE_CHARS: usize = 120;
const SAID_CHARS: usize = 240;
const MAX_SESSIONS: usize = 1000;
const WORKERS: usize = 4;

struct Transcript {
    agent: &'static str,
    account: String,
    id: String,
    path: PathBuf,
    modified_ms: u64,
    size: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct Summary {
    path: String,
    /// Started by a program (`claude -p`, `codex exec`), as Desk's own chats are.
    program: bool,
    /// The person wrote more than once: a conversation, whoever started it.
    answered: bool,
    bot_run: bool,
    continued_run: bool,
    title: Option<String>,
    first: String,
    last: Option<Said>,
    model: Option<String>,
    branch: Option<String>,
    /// Manager mode was on at the beginning or at the end.
    manager: bool,
    /// It began as a voice conversation.
    voice: bool,
}

#[derive(Clone, Default)]
struct Known {
    /// Manager mode was on somewhere in the counted lines.
    manager: bool,
    modified_ms: u64,
    size: u64,
    summary: Option<Summary>,
    run_scan: RunScan,
    owner: Owner,
    /// Messages in the whole lines up to this byte.
    counted: Option<(u64, u32)>,
}

static KNOWN: LazyLock<Mutex<HashMap<PathBuf, Known>>> = LazyLock::new(Mutex::default);

/// The sessions of Desk's own chats, one line each: the session and the chat that held it.
const OWN: &str = "chat-sessions.txt";
/// How the chat of an answer beside the work is called ("Odpowiedz teraz", messageQueue.ts).
const SIDE_CHAT: &str = "side-";
/// A headless run, distinct from a conversation held on the Bots screen.
pub const BOT_RUN: &str = "bot-run:";

/// Session id → the chat of Desk that held it.
pub fn own(support: &Path) -> HashMap<String, String> {
    let text = fs::read_to_string(support.join(OWN)).unwrap_or_default();
    text.lines().filter_map(|line| line.split_once(' ')).map(|(id, chat)| (id.into(), chat.into())).collect()
}

static WRITING: Mutex<()> = Mutex::new(());

fn append(path: &Path, lines: &str) -> io::Result<()> {
    fs::OpenOptions::new().create(true).append(true).open(path)?.write_all(lines.as_bytes())
}

/// Keeps the session of a chat, once its agent has told the id. The chat of a tile can go on with one from another tile.
pub fn remember(support: &Path, id: &str, chat: &str) -> io::Result<()> {
    let _guard = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    let known = || if chat.starts_with(TILE_CHAT) { latest(support).get(chat).is_some_and(|last| last == id) } else { own(support).contains_key(id) };
    if !is_session_id(id) || known() {
        return Ok(());
    }
    append(&support.join(OWN), &format!("{id} {}\n", chat.replace(['\n', '\r'], "")))
}

/// In place of a session: the slug of the tile was given to a new one, which has no conversation yet.
const NO_SESSION: &str = "-";

/// The chat of a tile → the session it held last.
fn latest(support: &Path) -> HashMap<String, String> {
    let mut last = HashMap::new();
    for (id, chat) in fs::read_to_string(support.join(OWN)).unwrap_or_default().lines().filter_map(|line| line.split_once(' ')) {
        if id == NO_SESSION { last.remove(chat); } else { last.insert(chat.to_string(), id.to_string()); }
    }
    last
}

/// The session that `chat` held last, when `account` still has its transcript. None: any account of the agent.
pub fn held(support: &Path, accounts: &[Account], agent: &str, account: Option<&str>, chat: &str) -> Option<String> {
    let id = latest(support).remove(chat)?;
    let own: Vec<Account> = accounts.iter().filter(|a| a.agent == agent && account.is_none_or(|x| a.id == x)).cloned().collect();
    transcripts(&own).iter().any(|t| t.id == id).then_some(id)
}

/// A new session gets this slug: what the last one there said is not its conversation.
pub fn slug_reused(support: &Path, slug: &str) {
    let chat = format!("{TILE_CHAT}{slug}");
    let _guard = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    if latest(support).contains_key(&chat) {
        let _ = append(&support.join(OWN), &format!("{NO_SESSION} {chat}\n"));
    }
}

/// Which session gave which its task, one line each: the session that got it and the one that gave it.
const LEADS: &str = "session-leads.txt";

/// Session id → the session that gave it its task. The tree of the tiles knows it by slugs, which are used again, so
/// this is called before a tile closes or its slug gets a new session; what the tree tells now is added and kept.
pub fn keep_leads(support: &Path, state: &Path) -> HashMap<String, String> {
    let _guard = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    let text = fs::read_to_string(support.join(LEADS)).unwrap_or_default();
    let mut leads: HashMap<String, String> = text.lines().filter_map(|line| line.split_once(' ')).map(|(id, lead)| (id.into(), lead.into())).collect();
    let tree = tiles::parents(state);
    if tree.is_empty() {
        return leads;
    }
    let last = latest(support);
    let session = |slug: &str| last.get(&format!("{TILE_CHAT}{slug}")).cloned().or_else(|| tiles::conversation(state, slug)).filter(|id| is_session_id(id));
    let mut new = String::new();
    for (child, lead) in tree {
        let (Some(child), Some(lead)) = (session(&child), session(&lead)) else { continue };
        if child != lead && !leads.contains_key(&child) {
            new.push_str(&format!("{child} {lead}\n"));
            leads.insert(child, lead);
        }
    }
    if !new.is_empty() {
        let _ = append(&support.join(LEADS), &new);
    }
    leads
}

/// Tells the list whose sessions are whose.
pub fn add_leads(found: &mut [Session], leads: &HashMap<String, String>) {
    let mut children: HashMap<&str, u32> = HashMap::new();
    for lead in leads.values() {
        *children.entry(lead).or_default() += 1;
    }
    for session in found {
        session.lead = leads.get(&session.id).cloned();
        session.children = children.get(session.id.as_str()).copied().unwrap_or_default();
    }
}

/// Tells the list whose folders were removed, and which project they were a worktree of.
pub fn mark_gone(found: &mut [Session], state: &Path) {
    let mut folders: HashMap<String, (bool, Option<String>)> = HashMap::new();
    for session in found {
        let (gone, root) = folders.entry(session.path.clone()).or_insert_with(|| {
            let dir = Path::new(&session.path);
            let gone = checkout::missing(dir) == Ok(true);
            (gone, gone.then(|| checkout::saved(state, dir)).flatten().map(|c| c.root.display().to_string()))
        });
        session.gone = *gone;
        session.worktree_of = root.clone();
    }
}

/// Whether an agent can go on with this conversation. Of agents without transcripts that Desk reads it is not known: yes.
pub fn exists(accounts: &[Account], agent: &str, id: &str) -> bool {
    if !matches!(agent, "claude" | "codex") {
        return true;
    }
    let own: Vec<Account> = accounts.iter().filter(|a| a.agent == agent).cloned().collect();
    transcripts(&own).iter().any(|file| file.id == id)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Listing {
    pub sessions: Vec<Session>,
    pub bot_sessions: Vec<String>,
}

/// Whose a session is, by what Desk wrote down when it began.
#[derive(Clone, Copy, Default, PartialEq, Eq)]
enum Owner {
    /// From a terminal, or of a Desk that did not write it down yet: its first message may tell.
    #[default]
    Unknown,
    Bot,
    Person,
}

impl Owner {
    fn may_be_bot(self, run_prompt: bool) -> bool {
        self == Self::Bot || (self == Self::Unknown && run_prompt)
    }
}

fn bot_chat(chat: &str) -> bool {
    chat.starts_with("bot:") || chat.starts_with("bot-team:")
}

/// Newest first. The CLIs mark Desk's own chats as started by a program.
/// The folder of Rozmowy also contains old Desk chats with no recorded owner.
pub fn list(accounts: &[Account], own: &HashMap<String, String>, loose: &Path, count: bool) -> Listing {
    let files = transcripts(accounts);
    let names = codex_names(accounts);
    let folders = Mutex::new(HashMap::<String, bool>::new());
    let bots = Mutex::new(own.iter()
        .filter(|(_, chat)| bot_chat(chat) || chat.starts_with(BOT_RUN))
        .map(|(id, _)| id.clone()).collect::<HashSet<_>>());
    let continued = Mutex::new(HashSet::new());
    let mut found: Vec<Session> = each(&files, |file| {
        let chat = own.get(&file.id);
        if chat.is_some_and(|chat| bot_chat(chat) || chat.starts_with(SIDE_CHAT)) {
            return None;
        }
        let summary = summary_of(file, match chat {
            None => Owner::Unknown,
            Some(chat) if chat.starts_with(BOT_RUN) => Owner::Bot,
            Some(_) => Owner::Person,
        })?;
        if summary.bot_run {
            bots.lock().unwrap().insert(file.id.clone());
            return None;
        }
        if summary.continued_run {
            continued.lock().unwrap().insert(file.id.clone());
        }
        let mine = !summary.program || summary.answered || chat.is_some() || Path::new(&summary.path) == loose;
        // Desk keeps a tile's transcript readable even when its worktree is gone.
        // Unrelated transcripts still need a folder in which they can continue.
        let tile = chat.is_some_and(|id| id.starts_with(TILE_CHAT) || id.starts_with("tile:"));
        let exists = || {
            *folders.lock().unwrap().entry(summary.path.clone()).or_insert_with(|| Path::new(&summary.path).is_dir())
        };
        if !mine || (!tile && !exists()) {
            return None;
        }
        let messages = messages_of(file, count);
        let manager = summary.manager || KNOWN.lock().unwrap().get(&file.path).is_some_and(|k| k.manager);
        Some(Session {
            manager,
            lead: None,
            children: 0,
            gone: false,
            worktree_of: None,
            voice: summary.voice,
            id: file.id.clone(),
            agent: file.agent.into(),
            account: file.account.clone(),
            title: clip(names.get(&file.id).cloned().or(summary.title).as_deref().unwrap_or(&summary.first), TITLE_CHARS),
            path: summary.path,
            last: summary.last,
            model: summary.model,
            branch: summary.branch,
            messages,
            modified_ms: file.modified_ms,
            tile: None,
        })
    })
    .into_iter()
    .flatten()
    .collect();
    found.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms).then_with(|| a.id.cmp(&b.id)));
    let mut ids = HashSet::new();
    found.retain(|s| ids.insert(s.id.clone()));
    let bots = bots.into_inner().unwrap();
    let mut bot_sessions: Vec<String> = bots.difference(&continued.into_inner().unwrap()).cloned().collect();
    bot_sessions.sort_unstable();
    found.retain(|session| bot_sessions.binary_search(&session.id).is_err());
    found.truncate(MAX_SESSIONS);
    Listing { sessions: found, bot_sessions }
}

/// The end of one conversation, to show it before the agent runs again.
pub fn read(accounts: &[Account], agent: &str, account: &str, id: &str) -> Result<Vec<Past>, String> {
    if !is_session_id(id) {
        return Err("Invalid agent session id".into());
    }
    let own: Vec<Account> = accounts.iter().filter(|a| a.agent == agent && a.id == account).cloned().collect();
    let gone = || tr!("Zapis tej rozmowy już nie istnieje.", "The transcript of this conversation no longer exists.").to_string();
    let file = transcripts(&own).into_iter().find(|t| t.id == id).ok_or_else(gone)?;
    let mut open = File::open(&file.path).map_err(|e| e.to_string())?;
    let (text, cut) = tail(&mut open, SHOWN_BYTES).map_err(|e| e.to_string())?;
    let text = if agent == "claude" { spoken(text) } else { text };
    Ok(past(agent, id, &text, cut))
}

/// How Claude Code marks the words of a call. They are no messages for it, so the replay of a transcript skips them.
const CALL_WORDS: &str = "\"voice_call_talk\"";

/// The words of a call as messages of both sides.
fn spoken(text: String) -> String {
    if !text.contains(CALL_WORDS) {
        return text;
    }
    let mut out = String::with_capacity(text.len());
    for line in text.lines() {
        match line.contains(CALL_WORDS).then(|| call_message(line)).flatten() {
            Some(message) => out.push_str(&message),
            None => out.push_str(line),
        }
        out.push('\n');
    }
    out
}

fn call_message(line: &str) -> Option<String> {
    use crate::claude_call::Said as Call;
    let (role, content, stop) = match crate::claude_call::said(line)? {
        Call::Person(words) => ("user", Value::from(words), Value::Null),
        Call::Claude(words) => ("assistant", serde_json::json!([{"type": "text", "text": words}]), Value::from("end_turn")),
        Call::Written(_) | Call::TurnEnd => return None,
    };
    let entry = serde_json::from_str::<Value>(line).ok()?;
    let message = serde_json::json!({"role": role, "content": content, "stop_reason": stop});
    Some(serde_json::json!({"type": role, "uuid": entry["uuid"], "timestamp": entry["timestamp"], "message": message}).to_string())
}

/// What Desk's voice assistant is told at the start (`TALK` in voice/live_start.rs); Codex writes it down in the rollout.
const VOICE_ASSISTANT: &str = "Jesteś asystentem głosowym Deska";

/// Whether Desk opened a call with this message. The key that mutes the call may have left its letter before the words.
fn opens_call(text: &str) -> bool {
    text.find(crate::claude_call::IN_POLISH).is_some_and(|at| at <= 2)
}

/// `/voice call` typed as a command: older calls began with nothing more.
fn starts_call(entry: &Value) -> bool {
    entry["type"] == "user"
        && message_text(entry).is_some_and(|raw| raw.contains("<command-name>/voice</command-name>") && raw.contains("<command-args>call</command-args>"))
}

/// Runs over the files on a few threads, results in order.
fn each<T: Sync, R: Send>(items: &[T], run: impl Fn(&T) -> R + Sync) -> Vec<R> {
    let next = AtomicUsize::new(0);
    let done = Mutex::new(Vec::with_capacity(items.len()));
    std::thread::scope(|scope| {
        for _ in 0..WORKERS.min(items.len()) {
            scope.spawn(|| {
                while let Some((at, item)) = Some(next.fetch_add(1, Ordering::Relaxed)).and_then(|i| Some((i, items.get(i)?))) {
                    let result = run(item);
                    done.lock().unwrap().push((at, result));
                }
            });
        }
    });
    let mut done = done.into_inner().unwrap();
    done.sort_unstable_by_key(|(at, _)| *at);
    done.into_iter().map(|(_, result)| result).collect()
}

fn entries(dir: &Path, dirs: bool) -> impl Iterator<Item = PathBuf> + use<> {
    fs::read_dir(dir).into_iter().flatten().flatten().filter_map(move |entry| {
        let kind = entry.file_type().ok()?;
        (if dirs { kind.is_dir() } else { kind.is_file() }).then(|| entry.path())
    })
}

fn transcripts(accounts: &[Account]) -> Vec<Transcript> {
    // Two accounts can share one folder: the first one keeps its sessions.
    let mut roots = HashSet::new();
    let mut found = Vec::new();
    for account in accounts {
        let (agent, folder) = match account.agent.as_str() {
            "claude" => ("claude", "projects"),
            "codex" => ("codex", "sessions"),
            _ => continue,
        };
        let Ok(root) = Path::new(&account.dir).join(folder).canonicalize() else { continue };
        if !roots.insert(root.clone()) {
            continue;
        }
        let depth = if agent == "claude" { 1 } else { 3 }; // year/month/day
        let mut dirs = vec![root];
        for _ in 0..depth {
            dirs = dirs.iter().flat_map(|dir| entries(dir, true)).collect();
        }
        for path in dirs.iter().flat_map(|dir| entries(dir, false)) {
            let Some(id) = session_of(agent, &path) else { continue };
            let Ok(meta) = path.metadata() else { continue };
            let modified_ms = meta.modified().ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map_or(0, |t| t.as_millis() as u64);
            found.push(Transcript { agent, account: account.id.clone(), id, path, modified_ms, size: meta.len() });
        }
    }
    found
}

/// `<id>.jsonl` of Claude, `rollout-<time>-<id>.jsonl` of Codex.
fn session_of(agent: &str, path: &Path) -> Option<String> {
    let name = path.file_name()?.to_str()?.strip_suffix(".jsonl")?;
    let id = if agent == "codex" {
        name.strip_prefix("rollout-")?.get(name.len().checked_sub("rollout-".len() + 36)?..)?
    } else {
        name
    };
    is_session_id(id).then(|| id.to_string())
}

/// Names Codex gave its sessions. The file only grows: the last name counts.
fn codex_names(accounts: &[Account]) -> HashMap<String, String> {
    let mut names = HashMap::new();
    for account in accounts.iter().filter(|a| a.agent == "codex") {
        let Ok(file) = File::open(Path::new(&account.dir).join("session_index.jsonl")) else { continue };
        for line in BufReader::new(file.take(TAILS[1])).lines().map_while(Result::ok) {
            let Ok(row) = serde_json::from_str::<Value>(&line) else { continue };
            if let (Some(id), Some(name)) = (row["id"].as_str(), row["thread_name"].as_str().map(str::trim)) && !name.is_empty() {
                names.insert(id.to_string(), name.to_string());
            }
        }
    }
    names
}

fn summary_of(file: &Transcript, owner: Owner) -> Option<Summary> {
    let known = KNOWN.lock().unwrap().get(&file.path).cloned();
    if let Some(known) = known.as_ref().filter(|k| k.modified_ms == file.modified_ms && k.size == file.size && k.owner == owner) {
        return known.summary.clone();
    }
    let mut run_scan = known.filter(|k| k.size < file.size && k.owner == owner)
        .map_or_else(RunScan::default, |k| k.run_scan);
    let summary = File::open(&file.path).ok().and_then(|mut open| match file.agent {
        "codex" => codex(&mut open, file.size, &mut run_scan, owner),
        _ => claude(&mut open, file.size, &mut run_scan, owner, file.path.parent()?.file_name()?.to_str()?),
    });
    let mut all = KNOWN.lock().unwrap();
    let known = all.entry(file.path.clone()).or_default();
    // A concurrent request may already have seen a later write.
    if (known.modified_ms, known.size) <= (file.modified_ms, file.size) {
        if known.size >= file.size && known.modified_ms != file.modified_ms {
            (known.counted, known.manager) = (None, false);
        }
        known.modified_ms = file.modified_ms;
        known.size = file.size;
        known.summary = summary.clone();
        known.run_scan = run_scan;
        known.owner = owner;
    }
    summary
}

fn messages_of(file: &Transcript, count: bool) -> Option<u32> {
    let counted = KNOWN.lock().unwrap().get(&file.path).and_then(|k| k.counted);
    if !count {
        return counted.map(|(_, messages)| messages);
    }
    let (from, before) = counted.unwrap_or_default();
    if from >= file.size {
        return Some(before);
    }
    let (to, more, manager) = count_messages(&file.path, from, file.size, file.agent).ok()?;
    let total = before + more;
    if let Some(known) = KNOWN.lock().unwrap().get_mut(&file.path)
        && known.size >= file.size
        && known.counted.is_none_or(|(at, _)| at <= to)
    {
        known.counted = Some((to, total));
        known.manager |= manager;
    }
    Some(total)
}

/// Messages of the person and answers of the agent in the whole lines after `from`, where the last of them ends, and
/// whether Manager mode was on in one. Lines are only searched, not parsed: a long history has gigabytes.
fn count_messages(path: &Path, from: u64, size: u64, agent: &str) -> io::Result<(u64, u32, bool)> {
    let mut file = File::open(path)?;
    file.seek(SeekFrom::Start(from))?;
    let mut lines = BufReader::with_capacity(1024 * 1024, file.take(size.saturating_sub(from)));
    let has = |needle: &'static [u8]| {
        let finder = memmem::Finder::new(needle);
        move |line: &[u8]| finder.find(line).is_some()
    };
    let (user, assistant, text) = if agent == "codex" {
        (has(br#""role":"user""#), has(br#""role":"assistant""#), has(br#""type":"message""#))
    } else {
        (has(br#""type":"user""#), has(br#""type":"assistant""#), has(br#""type":"text""#))
    };
    let aside = [
        has(br#""isSidechain":true"#), has(br#""isMeta":true"#), has(br#""isCompactSummary":true"#), has(br#""tool_use_id""#),
        // Commands, their output and reminders come as <tags>. What Desk adds is a tag too, but the person's words follow it.
        has(br#""content":"<"#), has(br#""text":"<"#), has(br##""text":"# AGENTS.md"##), has(b"[Request interrupted by user"),
    ];
    let note = has(super::NOTE_START.as_bytes());
    // Only what a message begins with is Desk's own note; elsewhere it is quoted.
    let (own_note, in_note) = (has(br#"":"<desk-note>"#), has(MANAGER.as_bytes()));
    let mut manager = false;
    let (mut at, mut messages, mut line) = (from, 0, Vec::new());
    loop {
        line.clear();
        let read = lines.read_until(b'\n', &mut line)?;
        if line.last() != Some(&b'\n') {
            return Ok((at, messages, manager)); // the end, or a line still being written
        }
        at += read as u64;
        manager = manager || (user(&line) && own_note(&line) && in_note(&line));
        let said = if user(&line) {
            (agent != "codex" || text(&line)) && (note(&line) || !aside.iter().any(|has| has(&line)))
        } else {
            assistant(&line) && text(&line) && !aside[0](&line)
        };
        messages += u32::from(said);
    }
}

/// The last `bytes` of a file, from the first whole line. The flag tells that something came before.
pub(crate) fn tail(file: &mut File, bytes: u64) -> io::Result<(String, bool)> {
    let size = file.metadata()?.len();
    let start = size.saturating_sub(bytes);
    file.seek(SeekFrom::Start(start))?;
    let mut end = Vec::new();
    file.take(size - start).read_to_end(&mut end)?;
    let from = if start == 0 { 0 } else { memchr::memchr(b'\n', &end).map_or(end.len(), |i| i + 1) };
    Ok((String::from_utf8_lossy(&end[from..]).into_owned(), start > 0))
}

fn clip(text: &str, max: usize) -> String {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    match line.char_indices().nth(max) {
        Some((end, _)) => format!("{}…", line[..end].trim_end()),
        None => line,
    }
}

/// How the note of Manager mode begins (`deskNotes` in chatStore.ts).
const MANAGER: &str = "[Tryb Kierownika";
/// How a message begins that Desk wrote to a lead about its sessions (childReports.ts).
const REPORT: &str = "[Desk: automatyczna wiadomość";

/// Whether Desk added the note of Manager mode to this message.
fn has_manager_note(text: &str) -> bool {
    text.trim().strip_prefix(super::NOTE_START).and_then(|rest| rest.split_once(super::NOTE_END)).is_some_and(|(note, _)| note.contains(MANAGER))
}

/// A task without the line that tells where it came from and Desk's trailing delegated-task rule:
/// both are the same in all of them.
fn topic(text: &str) -> &str {
    let text = text.trim();
    let text = crate::agents::DELEGATED_TASK_HEADS.iter().find_map(|head| text.strip_prefix(head)).map_or(text, str::trim_start);
    if let Some((head, tail)) = text.rsplit_once("\n\n")
        && (tail.starts_with(crate::agents::DELEGATED_TASK_RULE_PREFIX_PL)
            || tail.starts_with(crate::agents::DELEGATED_TASK_RULE_PREFIX_EN))
    {
        head.trim_end()
    } else {
        text
    }
}

/// Whether a message can name its conversation: "hej" and what Desk wrote do not tell what it is about.
fn tells(text: &str) -> bool {
    !text.starts_with(REPORT) && text.split_whitespace().nth(2).is_some()
}

fn said(mine: bool, text: &str) -> Option<Said> {
    if mine && text.starts_with(REPORT) {
        return None;
    }
    let text = clip(if mine { topic(text) } else { text }, SAID_CHARS);
    (!text.is_empty()).then_some(Said { mine, text })
}

/// A message the person typed in Claude Code.
fn claude_typed(entry: &Value) -> Option<String> {
    let flag = |key: &str| entry[key] == true;
    if entry["type"] != "user" || flag("isMeta") || flag("isSidechain") || flag("isCompactSummary") {
        return None;
    }
    message_text(entry).as_deref().and_then(typed).map(str::to_string)
}

/// A run with a recognized Desk prompt may have been resumed by a person.
/// Keep the position of the last complete line so a live log is only scanned once.
#[derive(Clone, Default)]
struct RunScan {
    at: u64,
    continued: bool,
    first: Option<Arc<str>>,
}

impl RunScan {
    fn bot_only(
        &mut self,
        file: &mut File,
        size: u64,
        candidate: impl Fn(&[u8]) -> bool,
        user_text: impl Fn(&Value) -> Option<String>,
    ) -> io::Result<bool> {
        if self.continued {
            return Ok(false);
        }
        file.seek(SeekFrom::Start(self.at))?;
        let mut lines = BufReader::with_capacity(256 * 1024, file.take(size.saturating_sub(self.at)));
        let mut line = Vec::new();
        loop {
            line.clear();
            let read = lines.read_until(b'\n', &mut line)?;
            if line.last() != Some(&b'\n') {
                return Ok(true);
            }
            if candidate(&line) {
                let entry = serde_json::from_slice::<Value>(&line)?;
                if let Some(text) = user_text(&entry).filter(|text| !text.starts_with(REPORT)) {
                    match self.first.as_deref() {
                        None => self.first = Some(text.into()),
                        Some(first) if first != text && !crate::automations::is_run_prompt(&text) => {
                            self.continued = true;
                            self.first = None;
                            return Ok(false);
                        }
                        Some(_) => {}
                    }
                }
            }
            self.at += read as u64;
        }
    }
}

fn claude_user_candidate(line: &[u8]) -> bool {
    memmem::find(line, br#""user""#).is_some()
        && (!has_tool_result(line) || memmem::find(line, br#""text""#).is_some())
}

fn has_tool_result(line: &[u8]) -> bool {
    memmem::find(line, br#""type":"tool_result""#).is_some()
        || memmem::find(line, br#""type": "tool_result""#).is_some()
}

fn claude(file: &mut File, size: u64, scan: &mut RunScan, owner: Owner, dir: &str) -> Option<Summary> {
    let mut found = Summary::default();
    // Claude keeps a transcript in the folder named after the one the session belongs to, which an agent can leave.
    let mut places: Vec<String> = Vec::new();
    let mut first_id = None;
    let mut run_prompt = false;
    for line in BufReader::new(Read::by_ref(file).take(HEAD_BYTES)).lines().take(HEAD_LINES) {
        let Ok(line) = line else { continue };
        let Ok(entry) = serde_json::from_str::<Value>(&line) else { continue };
        places.extend(entry["cwd"].as_str().map(str::to_string));
        found.voice |= found.first.is_empty() && starts_call(&entry);
        // A call is named after what the person said first, not after what Desk wrote to begin it.
        if found.voice && let Some(crate::claude_call::Said::Person(words)) = crate::claude_call::said(&line) {
            found.first = words;
            break;
        }
        if let Some(text) = claude_typed(&entry) {
            let text = topic(&text);
            found.manager |= message_text(&entry).is_some_and(|raw| has_manager_note(&raw));
            let opening = opens_call(text);
            found.voice |= found.first.is_empty() && opening;
            if found.first.is_empty() {
                found.program = entry["entrypoint"].as_str().is_some_and(|e| e.starts_with("sdk"));
                run_prompt = found.program && crate::automations::is_run_prompt(text);
                found.branch = branch(&entry["gitBranch"]);
                first_id = entry["uuid"].as_str().map(str::to_string);
            }
            if found.first.is_empty() || (tells(text) && !opening) {
                found.first = text.into();
            }
            if tells(text) && !opening {
                break;
            }
        }
    }
    if owner.may_be_bot(run_prompt) {
        found.bot_run = scan.bot_only(file, size, claude_user_candidate, claude_typed).unwrap_or(owner == Owner::Bot);
        found.continued_run = scan.continued;
        if found.bot_run {
            return Some(found);
        }
    }
    for bytes in TAILS {
        let (text, cut) = tail(file, bytes).ok()?;
        let (mut custom, mut ai, mut moved, mut typed_before) = (None, None, None, None);
        let mut prompts = HashSet::new();
        let (mut last, mut model, mut on) = (None, None, None);
        for line in text.lines().rev() {
            let kinds = [r#""type":"assistant""#, r#""type":"user""#, r#"-title""#, r#""last-prompt""#, r#""relocated""#];
            if !kinds.iter().any(|kind| line.contains(kind))
                || (line.contains(r#""type":"user""#) && !claude_user_candidate(line.as_bytes()))
            {
                continue;
            }
            let Ok(entry) = serde_json::from_str::<Value>(line) else { continue };
            let field = |key: &str| entry[key].as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
            match entry["type"].as_str() {
                Some("custom-title") if custom.is_none() => custom = field("customTitle"),
                Some("ai-title") if ai.is_none() => ai = field("aiTitle"),
                Some("last-prompt") if typed_before.is_none() => typed_before = field("lastPrompt"),
                Some("relocated") if moved.is_none() => moved = field("relocatedCwd"),
                Some("assistant") if entry["isSidechain"] != true => {
                    let message = &entry["message"];
                    model = model.or_else(|| message["model"].as_str().filter(|m| !m.starts_with('<')).map(str::to_string));
                    last = last.or_else(|| said(false, &message_text(&entry)?));
                    places.extend(field("cwd"));
                    on = on.or_else(|| branch(&entry["gitBranch"]));
                }
                Some("user") => {
                    if let Some(text) = claude_typed(&entry) {
                        found.manager |= message_text(&entry).is_some_and(|raw| has_manager_note(&raw));
                        prompts.insert(entry["uuid"].as_str().map(str::to_string));
                        last = last.or_else(|| said(true, &text));
                        on = on.or_else(|| branch(&entry["gitBranch"]));
                    }
                }
                _ => {}
            }
        }
        if last.is_none() && cut && bytes != TAILS[1] {
            continue;
        }
        if found.first.is_empty() {
            found.first = typed_before.as_deref().and_then(typed).unwrap_or_default().into();
        }
        prompts.insert(first_id);
        found.answered = scan.continued || prompts.len() > 1;
        // Claude names a call after the words with which Desk began it ("Rozmowa wyłącznie po polsku").
        found.title = custom.or(ai.filter(|_| !found.voice));
        found.last = last;
        found.model = model;
        found.branch = on.or(found.branch);
        places.splice(0..0, moved);
        break;
    }
    if found.first.is_empty() && found.title.is_none() {
        return None; // opened and left with nothing typed
    }
    found.path = places.into_iter().find(|place| folder(Path::new(""), Path::new(place)) == Path::new(dir))?;
    Some(found)
}

fn branch(value: &Value) -> Option<String> {
    value.as_str().filter(|b| !b.is_empty() && *b != "HEAD").map(str::to_string)
}

/// A message of a Codex rollout: whose and what.
fn codex_message(entry: &Value) -> Option<(bool, String)> {
    let text = codex_text(entry)?;
    match entry["payload"]["role"].as_str()? {
        "assistant" => Some((false, text)),
        "user" => typed(&text).filter(|t| !t.starts_with("# AGENTS.md")).map(|t| (true, t.to_string())),
        _ => None,
    }
}

/// The whole text of a message of a Codex rollout, with what Desk added.
fn codex_text(entry: &Value) -> Option<String> {
    let item = &entry["payload"];
    if entry["type"] != "response_item" || item["type"] != "message" {
        return None;
    }
    let texts: Vec<&str> = item["content"].as_array()?.iter().filter_map(|part| part["text"].as_str()).collect();
    Some(texts.join(" "))
}

fn codex(file: &mut File, size: u64, scan: &mut RunScan, owner: Owner) -> Option<Summary> {
    let mut lines = BufReader::new(Read::by_ref(file).take(TAILS[1])).lines();
    let head: Value = serde_json::from_str(&lines.next()?.ok()?).ok()?;
    let meta = &head["payload"];
    // A sub-agent's rollout belongs to the session that started it.
    if head["type"] != "session_meta" || !meta["source"].is_string() || !meta["parent_thread_id"].is_null() || !meta["agent_path"].is_null() {
        return None;
    }
    let mut found = Summary {
        path: meta["cwd"].as_str()?.into(),
        program: meta["source"] == "exec",
        branch: branch(&meta["git"]["branch"]),
        ..Summary::default()
    };
    let mut run_prompt = false;
    for line in lines.take(HEAD_LINES) {
        let Some(entry) = line.ok().and_then(|line| serde_json::from_str::<Value>(&line).ok()) else { continue };
        found.voice |= found.first.is_empty() && entry["payload"]["role"] == "developer"
            && codex_text(&entry).is_some_and(|text| text.contains(VOICE_ASSISTANT));
        if let Some((true, text)) = codex_message(&entry) {
            found.manager |= codex_text(&entry).is_some_and(|raw| has_manager_note(&raw));
            let text = topic(&text);
            if found.first.is_empty() {
                run_prompt = found.program && crate::automations::is_run_prompt(text);
            }
            if found.first.is_empty() || tells(text) {
                found.first = text.into();
            }
            if tells(text) {
                break;
            }
        }
    }
    if found.first.is_empty() {
        return None;
    }
    if owner.may_be_bot(run_prompt) {
        found.bot_run = scan.bot_only(file, size,
            |line| memmem::find(line, br#""user""#).is_some() && memmem::find(line, br#""response_item""#).is_some(),
            |entry| codex_message(entry).and_then(|(mine, text)| mine.then_some(text)),
        ).unwrap_or(owner == Owner::Bot);
        found.continued_run = scan.continued;
        if found.bot_run {
            return Some(found);
        }
    }
    for bytes in TAILS {
        let (text, cut) = tail(file, bytes).ok()?;
        let mut prompts = 0;
        for line in text.lines().rev() {
            if !line.contains(r#""type":"message""#) && !line.contains(r#""turn_context""#) {
                continue;
            }
            let Ok(entry) = serde_json::from_str::<Value>(line) else { continue };
            if entry["type"] == "turn_context" {
                found.model = found.model.or_else(|| entry["payload"]["model"].as_str().map(str::to_string));
            } else if let Some((mine, text)) = codex_message(&entry) {
                found.manager |= mine && codex_text(&entry).is_some_and(|raw| has_manager_note(&raw));
                prompts += u32::from(mine);
                found.last = found.last.or_else(|| said(mine, &text));
            }
        }
        if found.last.is_some() || !cut {
            found.answered = scan.continued || prompts > 1;
            break;
        }
    }
    Some(found)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::time::{Duration, SystemTime};

    const A: &str = "0f096eef-0a11-4750-93d4-7f09562dc824";
    const B: &str = "18f4a809-bf1a-49c3-b7a3-ccbc13fbcd9f";
    const C: &str = "e873f5be-20e1-435c-b644-bacf67a3fb73";
    const D: &str = "a0000000-0000-4000-8000-00000000000d";

    struct Desk {
        temp: tempfile::TempDir,
    }

    impl Desk {
        fn new() -> Self {
            Self { temp: tempfile::tempdir().unwrap() }
        }

        fn folder(&self, name: &str) -> PathBuf {
            let dir = self.temp.path().canonicalize().unwrap().join(name);
            fs::create_dir_all(&dir).unwrap();
            dir
        }

        fn account(&self, agent: &str, id: &str) -> Account {
            let dir = self.folder(&format!("accounts/{id}"));
            Account {
                id: id.into(), agent: agent.into(), name: id.into(), dir: dir.display().to_string(),
                builtin: false, is_default: false, api_provider: None, api_model: None,
            }
        }

        /// `chats`: Desk's own, the session and the chat.
        fn list(&self, accounts: &[Account], chats: &[(&str, &str)], count: bool) -> Vec<Session> {
            let support = self.folder("support");
            for (id, chat) in chats {
                remember(&support, id, chat).unwrap();
            }
            list(accounts, &own(&support), &self.folder("rozmowa"), count).sessions
        }
    }

    fn write(path: &Path, seconds: u64, lines: &[Value]) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let mut file = File::create(path).unwrap();
        for line in lines {
            writeln!(file, "{line}").unwrap();
        }
        file.set_modified(SystemTime::UNIX_EPOCH + Duration::from_secs(seconds)).unwrap();
    }

    fn claude_file(account: &Account, cwd: &Path, id: &str) -> PathBuf {
        folder(&Path::new(&account.dir).join("projects"), cwd).join(format!("{id}.jsonl"))
    }

    fn typed_line(n: u32, cwd: &Path, entrypoint: &str, text: &str) -> Value {
        json!({"type": "user", "uuid": format!("u{n}"), "cwd": cwd, "entrypoint": entrypoint, "gitBranch": "main",
               "timestamp": format!("2026-12-22T10:00:{n:02}Z"), "message": {"role": "user", "content": text}})
    }

    fn answer(n: u32, cwd: &Path, text: &str) -> Value {
        json!({"type": "assistant", "uuid": format!("a{n}"), "cwd": cwd, "gitBranch": "feat/x", "timestamp": format!("2026-12-22T10:00:{n:02}Z"),
               "message": {"model": "claude-opus-5-6", "stop_reason": "end_turn", "content": [{"type": "text", "text": text}]}})
    }

    #[test]
    fn lists_sessions_of_every_folder_and_account_newest_first() {
        let desk = Desk::new();
        let (work, home) = (desk.account("claude", "claude-work"), desk.account("claude", "claude-home"));
        let (shop, crm) = (desk.folder("shop.app"), desk.folder("crm"));
        write(&claude_file(&work, &shop, A), 10, &[
            typed_line(1, &shop, "cli", "<command-name>/clear</command-name>"),
            typed_line(2, &shop, "cli", "dodaj\n  koszyk"),
            answer(3, &shop, "Koszyk **działa**."),
            json!({"type": "ai-title", "aiTitle": "Koszyk w sklepie"}),
        ]);
        write(&claude_file(&home, &crm, B), 20, &[typed_line(1, &crm, "cli", "napraw logowanie")]);
        let found = desk.list(&[work, home], &[], false);
        assert_eq!(found, [
            Session {
                id: B.into(), agent: "claude".into(), account: "claude-home".into(), path: crm.display().to_string(), title: "napraw logowanie".into(),
                last: Some(Said { mine: true, text: "napraw logowanie".into() }), model: None, branch: Some("main".into()), messages: None, modified_ms: 20_000,
                tile: None, manager: false, lead: None, children: 0, gone: false, worktree_of: None, voice: false,
            },
            Session {
                id: A.into(), agent: "claude".into(), account: "claude-work".into(), path: shop.display().to_string(), title: "Koszyk w sklepie".into(),
                last: Some(Said { mine: false, text: "Koszyk **działa**.".into() }), model: Some("claude-opus-5-6".into()), branch: Some("feat/x".into()),
                messages: None, modified_ms: 10_000, tile: None, manager: false, lead: None, children: 0, gone: false, worktree_of: None, voice: false,
            },
        ]);
    }

    #[test]
    fn a_call_is_marked_named_after_the_first_words_and_read_with_them() {
        let desk = Desk::new();
        let (claude, codex) = (desk.account("claude", "claude-default"), desk.account("codex", "codex-default"));
        let app = desk.folder("app");
        let talk = |n: u32, words: &str| json!({"type": "system", "subtype": "voice_call_talk", "uuid": format!("t{n}"), "cwd": app, "isMeta": true,
            "timestamp": format!("2026-12-22T10:00:{n:02}Z"), "origin": {"kind": "voice-call"}, "content": format!("[TALK FROM A VOICE CALL - NOT USER INPUT]\n{words}")});
        let begin = typed_line(1, &app, "cli", "<command-name>/voice</command-name>\n<command-message>voice</command-message>\n<command-args>call</command-args>");
        let polish = crate::claude_call::IN_POLISH;
        write(&claude_file(&claude, &app, A), 4, &[
            begin.clone(), typed_line(2, &app, "cli", &format!("m{polish}")), answer(3, &app, "OK"),
            talk(4, "User (voice): Otwórz przeglądarkę"), talk(5, "Claude (voice): Otwieram."),
            json!({"type": "ai-title", "aiTitle": "Rozmowa wyłącznie po polsku"}),
        ]);
        write(&claude_file(&claude, &app, B), 3, &[begin, talk(2, "User (voice): Która godzina")]);
        // A task that only quotes these words is not a call.
        write(&claude_file(&claude, &app, C), 2, &[typed_line(1, &app, "cli", &format!("Popraw tekst w kodzie: {polish}")), answer(2, &app, "Gotowe.")]);
        let accounts = [claude, codex];
        let found = desk.list(&accounts, &[], false);
        assert_eq!(found.iter().map(|s| (s.id.as_str(), s.voice)).collect::<Vec<_>>(), [(A, true), (B, true), (C, false)]);
        assert_eq!((found[0].title.as_str(), found[1].title.as_str()), ("Otwórz przeglądarkę", "Która godzina"));

        let said = read(&accounts, "claude", "claude-default", A).unwrap();
        let texts: Vec<String> = said.iter().filter_map(|p| serde_json::to_value(p).unwrap()["text"].as_str().map(str::to_string)).collect();
        assert!(texts.ends_with(&["Otwórz przeglądarkę".into(), "Otwieram.".into()]), "{texts:?}");
    }

    #[test]
    fn runs_of_programs_are_left_out_but_not_the_chats_of_desk() {
        let desk = Desk::new();
        let account = desk.account("claude", "claude-default");
        let (app, loose) = (desk.folder("app"), desk.folder("rozmowa"));
        write(&claude_file(&account, &app, A), 1, &[typed_line(1, &app, "sdk-cli", "summarize"), answer(2, &app, "ok")]);
        write(&claude_file(&account, &app, B), 2, &[typed_line(1, &app, "sdk-cli", "hej"), answer(2, &app, "cześć"), typed_line(3, &app, "sdk-cli", "a teraz testy")]);
        write(&claude_file(&account, &loose, C), 3, &[typed_line(1, &loose, "sdk-cli", "co słychać")]);
        write(&claude_file(&account, &loose, D), 4, &[typed_line(1, &loose, "sdk-cli", "raport"), typed_line(2, &loose, "sdk-cli", "raport")]);
        let ids = |chats: &[(&str, &str)]| desk.list(std::slice::from_ref(&account), chats, false).into_iter().map(|s| s.id).collect::<Vec<_>>();
        // B: someone answered. C: the folder of Rozmowy.
        assert_eq!(ids(&[]), [D, C, B]);
        // A was a chat of Desk. D is a bot's: it is on the screen of the bot. Neither is written down twice.
        assert_eq!(ids(&[(A, "seschat:app-claude-1"), (D, "bot:reports")]), [C, B, A]);
        assert_eq!(ids(&[(A, "c2"), ("not a session", "c3")]), [C, B, A]);
        assert_eq!(fs::read_to_string(desk.folder("support").join(OWN)).unwrap(), format!("{A} seschat:app-claude-1\n{D} bot:reports\n"));
    }

    #[test]
    fn recognized_bot_runs_are_hidden_even_in_rozmowy_and_do_not_hide_older_chats() {
        let desk = Desk::new();
        let claude = desk.account("claude", "claude-default");
        let codex = desk.account("codex", "codex-default");
        let (loose, project) = (desk.folder("rozmowa"), desk.folder("project"));
        let prompt = format!("Write a report.\n\n(Triggered by: schedule){}", crate::automations::REPORT_SHAPE_EN);
        write(&claude_file(&claude, &loose, A), 1, &[typed_line(1, &loose, "sdk-cli", &prompt), answer(2, &loose, "Ready.")]);
        write(&claude_file(&claude, &loose, B), 2, &[typed_line(1, &loose, "sdk-cli", "Old Desk chat without an owner record")]);
        write(&claude_file(&claude, &loose, C), 3, &[typed_line(1, &loose, "cli", "Question from the terminal")]);
        rollout(&codex, D, 4, &project, json!("exec"), &[("user", &prompt), ("assistant", "Ready.")]);
        let found = list(&[claude, codex], &HashMap::new(), &loose, false);
        assert_eq!(found.bot_sessions, [A, D]);
        assert_eq!(found.sessions.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), [C, B]);
    }

    #[test]
    fn runs_from_before_the_report_shape_are_hidden_and_a_chat_of_the_person_never_is() {
        let desk = Desk::new();
        let claude = desk.account("claude", "claude-default");
        let loose = desk.folder("rozmowa");
        let old = "Watch the prices.\n\n(Triggered by: schedule)";
        write(&claude_file(&claude, &loose, A), 1, &[typed_line(1, &loose, "sdk-cli", old), answer(2, &loose, "Ready.")]);
        write(&claude_file(&claude, &loose, B), 2, &[typed_line(1, &loose, "sdk-cli", old), answer(2, &loose, "Ready.")]);
        write(&claude_file(&claude, &loose, C), 3, &[typed_line(1, &loose, "sdk-cli", "What does \"(Triggered by: schedule)\" mean?"), answer(2, &loose, "It is a note.")]);
        write(&claude_file(&claude, &loose, D), 4, &[typed_line(1, &loose, "cli", old), answer(2, &loose, "Pasted in a terminal.")]);
        let own = HashMap::from([(B.to_string(), "talk".to_string())]);
        let found = list(&[claude], &own, &loose, false);
        assert_eq!(found.bot_sessions, [A]);
        assert_eq!(found.sessions.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), [D, C, B]);
    }

    #[test]
    fn a_person_can_continue_a_bot_run_even_if_the_message_is_behind_a_long_tool_result() {
        let desk = Desk::new();
        let claude = desk.account("claude", "claude-default");
        let project = desk.folder("project");
        let path = claude_file(&claude, &project, A);
        let prompt = format!("Write a report.\n\n(Triggered by: manual){}", crate::automations::REPORT_SHAPE_EN);
        write(&path, 1, &[typed_line(1, &project, "sdk-cli", &prompt), answer(2, &project, "Ready.")]);
        let accounts = [claude];
        let tracked = HashMap::from([(A.into(), format!("{BOT_RUN}reports"))]);
        let loose = desk.folder("rozmowa");
        assert_eq!(list(&accounts, &HashMap::new(), &loose, false).bot_sessions, [A]);
        assert_eq!(list(&accounts, &tracked, &loose, false).bot_sessions, [A]);

        let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
        let follow_up = typed_line(3, &project, "cli", "Please explain the result.").to_string();
        write!(file, "{follow_up}").unwrap();
        assert_eq!(list(&accounts, &tracked, &loose, false).bot_sessions, [A]);
        writeln!(file).unwrap();
        let tool = json!({"type": "user", "message": {"content": [{"type": "tool_result", "content": "x".repeat(256 * 1024)}]}});
        for _ in 0..18 {
            writeln!(file, "{tool}").unwrap();
        }
        writeln!(file, "{}", answer(4, &project, "Explanation.")).unwrap();
        for own in [&tracked, &HashMap::new()] {
            let found = list(&accounts, own, &loose, false);
            assert!(found.bot_sessions.is_empty());
            assert_eq!(found.sessions[0].id, A);
        }
    }

    #[test]
    fn tracked_runs_do_not_depend_on_the_prompt_or_folder() {
        let desk = Desk::new();
        let codex = desk.account("codex", "codex-default");
        let (loose, project) = (desk.folder("rozmowa"), desk.folder("project"));
        rollout(&codex, A, 1, &loose, json!("exec"), &[("user", "Write a report.")]);
        rollout(&codex, B, 2, &project, json!("exec"), &[("user", "Write a report."), ("user", "What did you find?")]);
        let known = HashMap::from([(A.into(), "bot-run:reports".into()), (B.into(), "bot-run:reports".into())]);
        let found = list(&[codex], &known, &loose, true);
        assert_eq!(found.bot_sessions, [A]);
        assert_eq!(found.sessions[0].id, B);
    }

    #[test]
    fn an_answer_beside_the_work_is_not_a_conversation_of_the_person() {
        let desk = Desk::new();
        let account = desk.account("claude", "claude-default");
        let (app, loose) = (desk.folder("app"), desk.folder("rozmowa"));
        let prompt = "Another copy of you is working on the conversation below and keeps working.";
        write(&claude_file(&account, &app, A), 1, &[typed_line(1, &app, "sdk-cli", prompt), answer(2, &app, "ok")]);
        write(&claude_file(&account, &loose, B), 2, &[typed_line(1, &loose, "sdk-cli", prompt), answer(2, &loose, "ok")]);
        write(&claude_file(&account, &app, C), 3, &[typed_line(1, &app, "sdk-cli", "dodaj koszyk"), answer(2, &app, "ok")]);
        let found = desk.list(&[account], &[(A, "side-mjo1-1"), (B, "side-mjo1-2"), (C, "seschat:app-claude-1")], false);
        assert_eq!(found.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), [C]);
    }

    #[test]
    fn what_desk_adds_to_a_message_is_not_shown() {
        let desk = Desk::new();
        let account = desk.account("claude", "claude-default");
        let app = desk.folder("app");
        let text = format!("{}\n[Tryb Fast]\n{}\n\nzrób przycisk", crate::conversations::NOTE_START, crate::conversations::NOTE_END);
        write(&claude_file(&account, &app, A), 1, &[typed_line(1, &app, "sdk-cli", &text)]);
        let found = desk.list(std::slice::from_ref(&account), &[(A, "c1")], true);
        assert_eq!((found[0].title.as_str(), found[0].messages), ("zrób przycisk", Some(1)));
        let shown = read(&[account], "claude", "claude-default", A).unwrap();
        assert!(matches!(&shown[0].event, crate::chat::ChatEvent::UserMessage { text } if text == "zrób przycisk"), "{shown:?}");
    }

    fn noted(note: &str, text: &str) -> String {
        format!("{}\n{note}\n{}\n\n{text}", crate::conversations::NOTE_START, crate::conversations::NOTE_END)
    }

    #[test]
    fn a_manager_is_known_by_the_note_desk_gave_it() {
        let desk = Desk::new();
        let account = desk.account("claude", "claude-default");
        let app = desk.folder("app");
        let mode = noted("[Tryb Kierownika: jesteś modelem prowadzącym.]", "rozdziel to na zadania");
        write(&claude_file(&account, &app, A), 1, &[typed_line(1, &app, "sdk-cli", &mode), answer(2, &app, "ok")]);
        // Only spoken about.
        write(&claude_file(&account, &app, B), 2, &[typed_line(1, &app, "cli", "co znaczy <desk-note>[Tryb Kierownika: x]</desk-note>?")]);
        // Turned on and off in the middle of a long conversation: known once the messages are counted.
        let noise = json!({"type": "assistant", "uuid": "n", "message": {"content": [{"type": "text", "text": "x".repeat(10_000)}]}});
        let mut long = vec![typed_line(1, &app, "cli", "to jest długa rozmowa")];
        long.extend(std::iter::repeat_n(noise.clone(), 60));
        long.push(typed_line(2, &app, "cli", &mode));
        long.extend(std::iter::repeat_n(noise, 60));
        write(&claude_file(&account, &app, C), 3, &long);
        let managers = |count| desk.list(std::slice::from_ref(&account), &[(A, "seschat:a")], count).into_iter().map(|s| (s.id, s.manager)).collect::<Vec<_>>();
        assert_eq!(managers(false), [(C.into(), false), (B.into(), false), (A.into(), true)]);
        assert_eq!(managers(true), [(C.into(), true), (B.into(), false), (A.into(), true)]);
        let codex = desk.account("codex", "codex-default");
        rollout(&codex, D, 4, &app, json!("vscode"), &[("user", &mode), ("assistant", "ok")]);
        assert!(desk.list(&[codex], &[], false)[0].manager);
    }

    #[test]
    fn a_title_tells_what_the_conversation_is_about() {
        let desk = Desk::new();
        let account = desk.account("claude", "claude-default");
        let app = desk.folder("app");
        let report = "[Desk: automatyczna wiadomość o podsesjach, nie od właściciela]\n- app-1: skończyła.";
        write(&claude_file(&account, &app, A), 2, &[typed_line(1, &app, "cli", &crate::agents::task_text("Dodaj filtr zamówień")), answer(2, &app, "Gotowe.")]);
        write(&claude_file(&account, &app, B), 1, &[
            typed_line(1, &app, "cli", "hej"), typed_line(2, &app, "cli", report), typed_line(3, &app, "cli", "popraw koszyk w sklepie"), typed_line(4, &app, "cli", report),
        ]);
        let found = desk.list(&[account], &[], false);
        assert_eq!(found.iter().map(|s| s.title.as_str()).collect::<Vec<_>>(), ["Dodaj filtr zamówień", "popraw koszyk w sklepie"]);
        assert_eq!(found[1].last.as_ref().unwrap().text, "popraw koszyk w sklepie");
    }

    #[test]
    fn whose_session_it_was_is_known_after_its_slug_is_used_again() {
        let desk = Desk::new();
        let (support, state) = (desk.folder("support"), desk.folder("state"));
        for (id, chat) in [(A, "seschat:lead"), (B, "seschat:kid")] {
            remember(&support, id, chat).unwrap();
        }
        tiles::remember_parent(&state, "kid", Some("lead")).unwrap();
        assert_eq!(keep_leads(&support, &state), HashMap::from([(B.into(), A.into())]));
        // The slug of the child gets a new session, given by another lead: until it says something, nothing is known of it.
        slug_reused(&support, "kid");
        remember(&support, D, "seschat:lead-2").unwrap();
        tiles::remember_parent(&state, "kid", Some("lead-2")).unwrap();
        assert_eq!(keep_leads(&support, &state).len(), 1);
        remember(&support, C, "seschat:kid").unwrap();
        let leads = keep_leads(&support, &state);
        assert_eq!(leads, HashMap::from([(B.into(), A.into()), (C.into(), D.into())]));
        tiles::remember_parent(&state, "kid", None).unwrap();
        assert_eq!(keep_leads(&support, &state), leads);

        let account = desk.account("claude", "claude-default");
        let app = desk.folder("app");
        for (id, seconds) in [(A, 1), (B, 2)] {
            write(&claude_file(&account, &app, id), seconds, &[typed_line(1, &app, "cli", "napraw logowanie w aplikacji")]);
        }
        let mut found = desk.list(std::slice::from_ref(&account), &[], false);
        add_leads(&mut found, &leads);
        assert_eq!(found.iter().map(|s| (s.lead.as_deref(), s.children)).collect::<Vec<_>>(), [(Some(A), 0), (None, 1)]);
        assert!(exists(std::slice::from_ref(&account), "claude", A) && !exists(&[account], "claude", D));
    }

    #[test]
    fn a_closed_tile_keeps_its_transcript_after_worktree_removal() {
        let desk = Desk::new();
        let account = desk.account("claude", "claude-default");
        let tree = desk.folder("project-worktrees/topic");
        let support = desk.folder("support");
        for (id, chat) in [(A, "seschat:kid"), (B, "tile:terminal"), (C, "bot:test")] {
            write(&claude_file(&account, &tree, id), 1, &[typed_line(1, &tree, "sdk-cli", "test"), answer(2, &tree, "done")]);
            remember(&support, id, chat).unwrap();
        }
        fs::remove_dir(&tree).unwrap();
        slug_reused(&support, "kid");
        let found = desk.list(std::slice::from_ref(&account), &[], true);
        assert_eq!(found.len(), 2);
        for id in [A, B] {
            assert!(found.iter().any(|s| s.id == id && s.messages == Some(2)));
            assert!(!read(std::slice::from_ref(&account), "claude", "claude-default", id).unwrap().is_empty());
        }
    }

    #[test]
    fn a_conversation_of_a_removed_worktree_says_so_and_names_its_project() {
        use crate::orchestrator::git;
        let desk = Desk::new();
        let account = desk.account("claude", "claude-default");
        // Git for Windows makes no worktree at a path that begins with `\\?\`.
        let (state, app) = (desk.folder("state"), crate::discovery::strip_verbatim_on_windows(desk.folder("app")));
        let tree = app.with_file_name("app-worktrees").join("mcp/task");
        git(&app, &["init", "-q", "-b", "main"]).unwrap();
        git(&app, &["-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-qm", "x"]).unwrap();
        git(&app, &["worktree", "add", "-q", "-b", "wf/mcp/task", tree.to_str().unwrap()]).unwrap();
        for (id, dir) in [(A, &tree), (B, &app)] {
            write(&claude_file(&account, dir, id), 1, &[typed_line(1, dir, "cli", "test"), answer(2, dir, "done")]);
        }
        checkout::observe(&state, &tree);
        let marked = || {
            let mut found = desk.list(std::slice::from_ref(&account), &[(A, "seschat:kid")], false);
            mark_gone(&mut found, &state);
            found.into_iter().map(|s| (s.id, s.gone, s.worktree_of)).collect::<HashSet<_>>()
        };
        assert_eq!(marked(), HashSet::from([(A.into(), false, None), (B.into(), false, None)]));
        git(&app, &["worktree", "remove", tree.to_str().unwrap()]).unwrap();
        assert_eq!(marked(), HashSet::from([(A.into(), true, Some(app.display().to_string())), (B.into(), false, None)]));
    }

    #[test]
    fn a_session_continues_in_the_folder_its_transcript_belongs_to() {
        let desk = Desk::new();
        let account = desk.account("claude", "claude-default");
        let (app, tree, gone) = (desk.folder("app"), desk.folder("app-worktrees/login"), desk.temp.path().join("gone"));
        // Moved into a worktree after it was started; the agent then went into a subfolder.
        write(&claude_file(&account, &tree, A), 1, &[
            typed_line(1, &app, "cli", "popraw logowanie"),
            json!({"type": "relocated", "relocatedCwd": tree}),
            answer(2, &tree.join("src"), "gotowe"),
        ]);
        write(&claude_file(&account, &gone, B), 2, &[typed_line(1, &gone, "cli", "usunięty folder")]);
        write(&claude_file(&account, &app, C), 3, &[json!({"type": "summary"})]);
        let found = desk.list(&[account], &[], false);
        assert_eq!(found.iter().map(|s| (s.id.as_str(), s.path.as_str())).collect::<Vec<_>>(), [(A, tree.to_str().unwrap())]);
    }

    #[test]
    fn a_long_tool_answer_does_not_hide_the_last_message() {
        let desk = Desk::new();
        let account = desk.account("claude", "claude-default");
        let app = desk.folder("app");
        let noise = json!({"type": "user", "uuid": "r", "message": {"content": [{"type": "tool_result", "tool_use_id": "t", "content": "x".repeat(1000)}]}});
        let mut lines = vec![typed_line(1, &app, "cli", "początek"), answer(2, &app, "Czytam plik.")];
        lines.extend(std::iter::repeat_n(noise, 600));
        write(&claude_file(&account, &app, A), 1, &lines);
        let found = desk.list(&[account], &[], true);
        assert_eq!(found[0].last, Some(Said { mine: false, text: "Czytam plik.".into() }));
        assert_eq!(found[0].messages, Some(2));
    }

    #[test]
    fn messages_are_counted_once_and_only_new_lines_after_that() {
        let desk = Desk::new();
        let account = desk.account("claude", "claude-default");
        let app = desk.folder("app");
        let path = claude_file(&account, &app, A);
        write(&path, 1, &[
            typed_line(1, &app, "cli", "raz"),
            json!({"type": "user", "isMeta": true, "message": {"content": "reminder"}}),
            answer(2, &app, "dwa"),
            json!({"type": "assistant", "isSidechain": true, "message": {"content": [{"type": "text", "text": "pomocnik"}]}}),
        ]);
        let count = |count| desk.list(std::slice::from_ref(&account), &[], count)[0].messages;
        assert_eq!(count(false), None);
        assert_eq!(count(true), Some(2));
        assert_eq!(count(false), Some(2));
        let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
        write!(file, "{}\n{}", typed_line(3, &app, "cli", "trzy"), &answer(4, &app, "cztery").to_string()[..40]).unwrap();
        // The answer is still being written.
        assert_eq!(count(true), Some(3));
        writeln!(file, "{}", &answer(4, &app, "cztery").to_string()[40..]).unwrap();
        assert_eq!(count(true), Some(4));
    }

    fn rollout(account: &Account, id: &str, seconds: u64, cwd: &Path, source: Value, says: &[(&str, &str)]) {
        let mut lines = vec![json!({"type": "session_meta", "payload": {"id": id, "cwd": cwd, "source": source, "git": {"branch": "dev"}}})];
        lines.push(json!({"type": "turn_context", "payload": {"model": "gpt-6.3-astra"}}));
        for (role, text) in says {
            lines.push(json!({"type": "response_item", "timestamp": "2026-12-22T10:00:00Z", "payload": {"type": "message", "role": role, "content": [{"type": "input_text", "text": text}]}}));
        }
        write(&Path::new(&account.dir).join(format!("sessions/2026/12/22/rollout-2026-12-22T10-00-00-{id}.jsonl")), seconds, &lines);
    }

    #[test]
    fn codex_sessions_have_the_name_codex_gave_them() {
        let desk = Desk::new();
        let account = desk.account("codex", "codex-default");
        let app = desk.folder("app");
        let talk = [("user", "<environment_context>cwd</environment_context>"), ("user", "napisz test"), ("assistant", "Gotowe.")];
        rollout(&account, A, 1, &app, json!("cli"), &talk);
        rollout(&account, B, 2, &app, json!("vscode"), &talk);
        rollout(&account, C, 3, &app, json!("exec"), &talk);
        rollout(&account, D, 4, &app, json!({"subagent": "review"}), &talk);
        fs::write(Path::new(&account.dir).join("session_index.jsonl"), format!("{}\n", json!({"id": A, "thread_name": "Test koszyka"}))).unwrap();
        let found = desk.list(std::slice::from_ref(&account), &[], true);
        assert_eq!(found.iter().map(|s| (s.id.as_str(), s.title.as_str())).collect::<Vec<_>>(), [(B, "napisz test"), (A, "Test koszyka")]);
        assert_eq!(found[0].last, Some(Said { mine: false, text: "Gotowe.".into() }));
        assert_eq!((found[0].model.as_deref(), found[0].branch.as_deref(), found[0].messages), (Some("gpt-6.3-astra"), Some("dev"), Some(2)));
        let shown = read(&[account], "codex", "codex-default", A).unwrap();
        assert!(matches!(&shown[0].event, crate::chat::ChatEvent::UserMessage { text } if text == "napisz test"), "{shown:?}");
    }

    #[test]
    fn a_transcript_is_read_back_as_a_finished_conversation() {
        let desk = Desk::new();
        let account = desk.account("claude", "claude-default");
        let app = desk.folder("app");
        // The app was closed while the agent was still working on the second message.
        write(&claude_file(&account, &app, A), 1, &[typed_line(1, &app, "cli", "raz"), answer(2, &app, "dwa"), typed_line(3, &app, "cli", "trzy")]);
        use crate::chat::ChatEvent::*;
        let shown = read(std::slice::from_ref(&account), "claude", "claude-default", A).unwrap();
        let events: Vec<_> = shown.iter().map(|p| p.event.clone()).filter(|e| !matches!(e, Configuration { .. })).collect();
        assert!(matches!(events.as_slice(), [
            UserMessage { .. }, TurnStart, TextDelta { .. }, TurnEnd { interrupted: false, .. },
            UserMessage { .. }, TurnStart, TurnEnd { interrupted: true, .. },
        ]), "{events:?}");
        assert_eq!(shown[0].at, 1_797_933_601_000);
        assert!(read(std::slice::from_ref(&account), "claude", "claude-default", B).is_err());
        assert!(read(std::slice::from_ref(&account), "claude", "claude-default", "../../etc/passwd").is_err());
        assert!(read(&[account], "claude", "someone-else", A).is_err());
    }

    #[test]
    #[ignore = "synthetic history timing, run with --ignored --nocapture"]
    fn synthetic_history_timing() {
        let desk = Desk::new();
        let account = desk.account("claude", "claude-default");
        let cwd = desk.folder("rozmowa");
        let report = format!("Check the queue.\n\n(Triggered by: schedule){}", crate::automations::REPORT_SHAPE_EN);
        let mut growing = Vec::new();
        let noise = format!("{}\n", json!({"type": "user", "message": {"content": [
            {"type": "tool_result", "tool_use_id": "read", "content": "x".repeat(256 * 1024)}
        ]}}));
        for n in 0..400 {
            let id = format!("a0000000-0000-4000-8000-{n:012}");
            let path = claude_file(&account, &cwd, &id);
            if n < 6 {
                write(&path, n + 1, &[typed_line(1, &cwd, "sdk-cli", &report), answer(2, &cwd, "Working.")]);
                let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
                for _ in 0..(160 + (n % 3) * 80) {
                    file.write_all(noise.as_bytes()).unwrap();
                }
                growing.push(file);
            } else {
                write(&path, n + 1, &[typed_line(1, &cwd, "cli", "A human conversation."), answer(2, &cwd, "Ready.")]);
            }
        }
        let scanning = std::sync::Barrier::new(2);
        let writing = std::sync::atomic::AtomicBool::new(true);
        std::thread::scope(|scope| {
            scope.spawn(|| {
                scanning.wait();
                while writing.load(Ordering::Relaxed) {
                    for file in &mut growing {
                        file.write_all(noise.as_bytes()).unwrap();
                    }
                    std::thread::park_timeout(Duration::from_millis(10));
                }
            });
            scanning.wait();
            for count in [false, false, false, true, true] {
                let start = std::time::Instant::now();
                let sessions = desk.list(std::slice::from_ref(&account), &[], count);
                println!("count={count} sessions={} elapsed={:?}", sessions.len(), start.elapsed());
            }
            writing.store(false, Ordering::Relaxed);
        });
    }

    /// Prints only numbers: how long the list of this Mac takes.
    #[test]
    #[ignore = "reads the transcripts of this computer"]
    fn lists_this_mac() {
        let home = crate::env::home();
        let accounts = crate::accounts::list(&home.join("Library/Application Support/desk-dev"), &home);
        for count in [false, false, true, true] {
            let started = std::time::Instant::now();
            let found = list(&accounts, &HashMap::new(), Path::new("/"), count).sessions;
            let counted: u32 = found.iter().filter_map(|s| s.messages).sum();
            println!("{} sessions, {counted} messages, {:?}", found.len(), started.elapsed());
        }
    }

    #[test]
    fn a_chat_that_lost_its_session_gets_back_the_last_one_that_its_account_can_continue() {
        let desk = Desk::new();
        let support = desk.folder("support");
        let (home, firm) = (desk.account("claude", "claude-default"), desk.account("claude", "firma2"));
        for (account, id) in [(&firm, A), (&home, B)] {
            let dir = Path::new(&account.dir).join("projects/-x");
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join(format!("{id}.jsonl")), "{}\n").unwrap();
        }
        let accounts = [home, firm];
        let held = |account: Option<&str>, chat: &str| held(&support, &accounts, "claude", account, chat);
        assert_eq!(held(None, "seschat:lead"), None);
        remember(&support, A, "seschat:lead").unwrap();
        remember(&support, B, "seschat:lead").unwrap();
        assert_eq!(held(Some("claude-default"), "seschat:lead").as_deref(), Some(B));
        assert_eq!(held(None, "seschat:lead").as_deref(), Some(B));
        // The owner moved the chat to another account, which does not have this conversation.
        assert_eq!(held(Some("firma2"), "seschat:lead"), None);
        remember(&support, C, "chat-1").unwrap();
        assert_eq!(held(None, "chat-1"), None, "its transcript is gone");
        slug_reused(&support, "lead");
        assert_eq!(held(None, "seschat:lead"), None);
    }
}
