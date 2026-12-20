//! Chat view of a terminal session. The chat shows the tile's own agent
//! conversation, read live from the transcript Claude Code writes, and what the
//! owner types goes into the same tmux pane. Switching between Czat and Terminal
//! never starts another agent: both views are one conversation.

use crate::chat::ChatEvent;
use serde::Serialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};

/// Chat ids of tile chats; the slug follows the prefix.
pub const PREFIX: &str = "tile:";
/// Opening a chat shows this many of the last messages the owner wrote, with
/// everything the agent did after each.
const HISTORY_PROMPTS: usize = 40;
/// Tool output in the chat is a preview; the terminal keeps all of it.
const OUTPUT_CHARS: usize = 4000;
const POLL: Duration = Duration::from_millis(250);
/// A message sent from the chat that never showed up in the transcript stops
/// hiding the next equal one after this long.
const ECHO_TTL: Duration = Duration::from_secs(60);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Payload<'a> {
    chat_id: &'a str,
    #[serde(flatten)]
    event: ChatEvent,
}

/// What Desk's hook last recorded for a session (`state/<slug>.json`).
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct HookState {
    pub event: String,
    pub notification_type: Option<String>,
    pub message: Option<String>,
    pub session_id: Option<String>,
    pub transcript: Option<PathBuf>,
    pub ts: u64,
    /// The tool a permission prompt asks about (PermissionRequest hook payload).
    pub tool_name: Option<String>,
    pub tool_input: Option<Value>,
    pub tool_use_id: Option<String>,
}

impl HookState {
    pub fn is_permission(&self) -> bool {
        crate::hooks::is_permission_request(&self.event, self.notification_type.as_deref())
    }
}

pub fn read_hook_state(state_dir: &Path, slug: &str) -> Option<HookState> {
    let text = std::fs::read_to_string(state_dir.join(format!("{slug}.json"))).ok()?;
    parse_hook_state(&text)
}

pub fn parse_hook_state(text: &str) -> Option<HookState> {
    let v: Value = serde_json::from_str(text.trim()).ok()?;
    let p = &v["payload"];
    let s = |k: &str| p[k].as_str().filter(|x| !x.is_empty()).map(str::to_string);
    Some(HookState {
        event: s("hook_event_name").or_else(|| v["event"].as_str().map(str::to_string)).unwrap_or_default(),
        notification_type: s("notification_type"),
        message: s("message"),
        session_id: s("session_id").filter(|id| crate::conversations::is_session_id(id)),
        transcript: s("transcript_path").map(PathBuf::from),
        ts: v["ts"].as_u64().unwrap_or_default(),
        tool_name: s("tool_name"),
        tool_input: p.get("tool_input").filter(|x| !x.is_null()).cloned(),
        tool_use_id: s("tool_use_id"),
    })
}

fn clip(text: &str, max: usize) -> String {
    match text.char_indices().nth(max) {
        Some((end, _)) => format!("{}…", &text[..end]),
        None => text.to_string(),
    }
}

fn content_text(content: &Value) -> String {
    match content {
        Value::String(s) => s.clone(),
        Value::Array(items) => items
            .iter()
            .filter_map(|b| match b["type"].as_str() {
                Some("text") => b["text"].as_str().map(str::to_string),
                Some("image") => Some("[obraz]".to_string()),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("\n"),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

fn tool_input(input: &Value) -> String {
    match input {
        Value::String(s) => clip(s, 500),
        _ => clip(&input.to_string(), 500),
    }
}

/// `/effort xhigh` from the `<command-name>` markup Claude Code stores for a slash command.
fn slash_command(text: &str) -> Option<String> {
    let tag = |name: &str| {
        let open = format!("<{name}>");
        let close = format!("</{name}>");
        let start = text.find(&open)? + open.len();
        let end = text[start..].find(&close)? + start;
        Some(text[start..end].trim().to_string())
    };
    let name = tag("command-name")?;
    let args = tag("command-args").unwrap_or_default();
    Some(if args.is_empty() { name } else { format!("{name} {args}") })
}

/// Collapse whitespace so a pasted message matches the transcript's copy of it.
fn normalized(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Folds Claude Code transcript lines into chat events.
#[derive(Default)]
pub struct Replay {
    session_id: Option<String>,
    /// A turn is open: the owner wrote and the agent has not finished.
    running: bool,
    /// Tool calls without a result yet: id -> (name, input).
    open_tools: Vec<(String, String, String)>,
    agents: HashMap<String, String>,
    /// The permission request shown in the chat (its tool id).
    asked: Option<String>,
    seen: HashSet<String>,
}

impl Replay {
    pub fn new(session_id: Option<String>) -> Self {
        Self { session_id, ..Self::default() }
    }

    fn end_turn(&mut self, interrupted: bool, out: &mut Vec<ChatEvent>) {
        if let Some(id) = self.asked.take() {
            out.push(ChatEvent::PermissionCancelled { id: perm_id(&id) });
        }
        self.running = false;
        self.open_tools.clear();
        out.push(ChatEvent::TurnEnd { session_id: self.session_id.clone(), interrupted });
    }

    /// One transcript line. `echo` hides a message the chat already showed.
    pub fn line(&mut self, line: &str, echo: &mut dyn FnMut(&str) -> bool, out: &mut Vec<ChatEvent>) {
        let Ok(v) = serde_json::from_str::<Value>(line) else { return };
        if v["isSidechain"] == true {
            return; // sub-agents keep their own transcript
        }
        // The same entry can be written twice (resume, compaction rewrites).
        if let Some(uuid) = v["uuid"].as_str()
            && !self.seen.insert(uuid.to_string())
        {
            return;
        }
        if let Some(id) = v["sessionId"].as_str() {
            self.session_id = Some(id.to_string());
        }
        match v["type"].as_str() {
            Some("user") => self.user(&v, echo, out),
            Some("assistant") => self.assistant(&v, out),
            _ => {}
        }
    }

    fn user(&mut self, v: &Value, echo: &mut dyn FnMut(&str) -> bool, out: &mut Vec<ChatEvent>) {
        let content = &v["message"]["content"];
        if let Some(items) = content.as_array()
            && items.iter().any(|b| b["type"] == "tool_result")
        {
            for b in items.iter().filter(|b| b["type"] == "tool_result") {
                let id = b["tool_use_id"].as_str().unwrap_or_default().to_string();
                if self.asked.as_deref() == Some(id.as_str()) {
                    self.asked = None;
                    out.push(ChatEvent::PermissionCancelled { id: perm_id(&id) });
                }
                self.open_tools.retain(|(t, _, _)| *t != id);
                out.push(ChatEvent::ToolResult {
                    id: id.clone(),
                    ok: b["is_error"] != true,
                    output: clip(&content_text(&b["content"]), OUTPUT_CHARS),
                });
                if let Some(agent) = self.agents.remove(&id) {
                    out.push(ChatEvent::SubagentEnd { parent_tool_id: id, agent });
                }
            }
            return;
        }
        let text = content_text(content);
        let trimmed = text.trim();
        if trimmed.starts_with("[Request interrupted by user") {
            if self.running {
                self.end_turn(true, out);
            }
            return;
        }
        if v["isMeta"] == true || v["isCompactSummary"] == true {
            return;
        }
        let origin = v["origin"]["kind"].as_str();
        let shown = match origin {
            Some("human") => Some(trimmed.to_string()),
            None if trimmed.contains("<command-name>") => slash_command(trimmed),
            None if !trimmed.starts_with('<') && !trimmed.is_empty() => Some(trimmed.to_string()),
            _ => None, // task notifications, local command output, system reminders
        };
        let Some(text) = shown.filter(|t| !t.is_empty()) else { return };
        if self.running {
            // A new prompt while a turn ran (queued message): close the old one.
            self.end_turn(false, out);
        }
        self.running = true;
        if !echo(&text) {
            out.push(ChatEvent::UserMessage { text });
        }
        out.push(ChatEvent::TurnStart);
    }

    fn assistant(&mut self, v: &Value, out: &mut Vec<ChatEvent>) {
        let message = &v["message"];
        if !self.running {
            self.running = true;
            out.push(ChatEvent::TurnStart);
        }
        for b in message["content"].as_array().map(Vec::as_slice).unwrap_or_default() {
            match b["type"].as_str() {
                Some("text") => {
                    let text = b["text"].as_str().unwrap_or_default();
                    if !text.trim().is_empty() {
                        out.push(ChatEvent::TextDelta { text: text.to_string() });
                    }
                }
                Some("thinking") => {
                    let text = b["thinking"].as_str().unwrap_or_default();
                    if !text.trim().is_empty() {
                        out.push(ChatEvent::ThinkingDelta { text: text.to_string() });
                    }
                }
                Some("tool_use") => {
                    let id = b["id"].as_str().unwrap_or_default().to_string();
                    let name = b["name"].as_str().unwrap_or_default().to_string();
                    let input = tool_input(&b["input"]);
                    self.open_tools.push((id.clone(), name.clone(), input.clone()));
                    out.push(ChatEvent::ToolCall { id: id.clone(), name: name.clone(), input });
                    if matches!(name.as_str(), "Task" | "Agent") {
                        let agent = b["input"]["subagent_type"]
                            .as_str()
                            .or_else(|| b["input"]["name"].as_str())
                            .unwrap_or("general-purpose")
                            .to_string();
                        self.agents.insert(id.clone(), agent.clone());
                        out.push(ChatEvent::SubagentStart { parent_tool_id: id, agent });
                    }
                }
                _ => {}
            }
        }
        let usage = &message["usage"];
        if usage["input_tokens"].is_number() {
            let n = |k: &str| usage[k].as_u64().unwrap_or_default();
            let input = n("input_tokens") + n("cache_read_input_tokens") + n("cache_creation_input_tokens");
            out.push(ChatEvent::Usage {
                input_tokens: input,
                output_tokens: n("output_tokens"),
                context_used: Some(input + n("output_tokens")),
                context_limit: None,
            });
        }
        if matches!(message["stop_reason"].as_str(), Some("end_turn" | "stop_sequence")) {
            self.end_turn(false, out);
        }
    }

    /// The hook state changed: a permission prompt is up, or the agent stopped.
    /// The request shown in the chat is the one the hook reports (its tool and
    /// input), so an answer from the chat can only ever be about that dialog.
    pub fn hook(&mut self, st: &HookState, out: &mut Vec<ChatEvent>) {
        if st.is_permission() {
            let open = self.open_tools.last().cloned();
            let (key, tool, summary) = match (&st.tool_name, &st.tool_use_id) {
                (Some(name), Some(id)) => (id.clone(), name.clone(), st.tool_input.as_ref().map(tool_input).unwrap_or_default()),
                (Some(name), None) => {
                    // Same tool as the last open call: that call is what the dialog is about.
                    match open.filter(|(_, n, _)| n == name) {
                        Some((id, _, input)) => (id, name.clone(), st.tool_input.as_ref().map(tool_input).unwrap_or(input)),
                        None => (format!("{}-{}", st.ts, name), name.clone(), st.tool_input.as_ref().map(tool_input).unwrap_or_default()),
                    }
                }
                // Notification without tool details: keep a request already shown.
                (None, _) if self.asked.is_some() => return,
                (None, _) => match open {
                    Some((id, name, input)) => (id, name, input),
                    None => return,
                },
            };
            if self.asked.as_deref() == Some(key.as_str()) {
                return;
            }
            if let Some(old) = self.asked.replace(key.clone()) {
                out.push(ChatEvent::PermissionCancelled { id: perm_id(&old) });
            }
            out.push(ChatEvent::PermissionRequest { id: perm_id(&key), tool, summary, cwd: None, always_rule: None });
            return;
        }
        if let Some(old) = self.asked.take() {
            // Answered in the terminal (or the dialog went away).
            out.push(ChatEvent::PermissionCancelled { id: perm_id(&old) });
        }
        if matches!(st.event.as_str(), "Stop" | "SessionEnd") && self.running {
            self.end_turn(false, out);
        }
    }

    /// Chat id of the permission request on screen, if any.
    #[cfg(test)]
    pub fn asked(&self) -> Option<String> {
        self.asked.as_deref().map(perm_id)
    }
}

fn perm_id(tool_id: &str) -> String {
    format!("perm:{tool_id}")
}

/// Events for a whole transcript, cut to the last `HISTORY_PROMPTS` prompts.
pub fn replay_history(replay: &mut Replay, text: &str) -> Vec<ChatEvent> {
    let mut out = Vec::new();
    let mut no_echo = |_: &str| false;
    for line in text.lines() {
        replay.line(line, &mut no_echo, &mut out);
    }
    let starts: Vec<usize> = out
        .iter()
        .enumerate()
        .filter(|(_, e)| matches!(e, ChatEvent::UserMessage { .. }))
        .map(|(i, _)| i)
        .collect();
    if starts.len() > HISTORY_PROMPTS {
        out.drain(..starts[starts.len() - HISTORY_PROMPTS]);
    }
    out
}

struct Echo {
    text: String,
    at: Instant,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct DisplayedPermission {
    id: String,
    state: HookState,
}

impl DisplayedPermission {
    fn matches(&self, request_id: &str, current: Option<&HookState>) -> bool {
        self.id == request_id
            && self.state.tool_name.is_some()
            && self.state.tool_input.is_some()
            && current.is_some_and(|state| state.is_permission() && state == &self.state)
    }
}

struct Mirror {
    stop: AtomicBool,
    echoes: Mutex<VecDeque<Echo>>,
    /// The permission request the chat shows now (kept by the follower thread).
    asked: Mutex<Option<DisplayedPermission>>,
}

impl Mirror {
    fn record_permissions(&self, events: &[ChatEvent], state: Option<&HookState>) {
        let mut shown = self.asked.lock().unwrap_or_else(|e| e.into_inner());
        for event in events {
            match event {
                ChatEvent::Reset => *shown = None,
                ChatEvent::PermissionCancelled { id } if shown.as_ref().is_some_and(|p| &p.id == id) => {
                    *shown = None;
                }
                ChatEvent::PermissionRequest { id, .. } => {
                    // A generic notification is not sufficient evidence for a
                    // terminal answer. The owner can still answer in Terminal.
                    *shown = state.filter(|s| s.is_permission() && s.tool_name.is_some() && s.tool_input.is_some())
                        .map(|s| DisplayedPermission { id: id.clone(), state: s.clone() });
                }
                _ => {}
            }
        }
    }
}

/// Open tile chats, by slug.
#[derive(Default)]
pub struct Mirrors(Mutex<HashMap<String, Arc<Mirror>>>);

fn slug_of(chat_id: &str) -> Result<&str, String> {
    let slug = chat_id.strip_prefix(PREFIX).ok_or("not a tile chat")?;
    if slug.is_empty() || !slug.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c)) {
        return Err("bad session".into());
    }
    Ok(slug)
}

fn emit(app: &AppHandle, chat_id: &str, events: Vec<ChatEvent>) {
    for event in events {
        let _ = app.emit_to("main", "chat://event", Payload { chat_id, event });
    }
}

/// Reads what was appended to the transcript since `pos`, whole lines only.
fn read_new(path: &Path, pos: &mut u64, partial: &mut String) -> Vec<String> {
    let Ok(mut f) = std::fs::File::open(path) else { return Vec::new() };
    let len = f.metadata().map(|m| m.len()).unwrap_or(0);
    if len < *pos {
        *pos = 0; // rewritten
        partial.clear();
    }
    if len == *pos || f.seek(SeekFrom::Start(*pos)).is_err() {
        return Vec::new();
    }
    let mut buf = Vec::new();
    if f.take(len - *pos).read_to_end(&mut buf).is_err() {
        return Vec::new();
    }
    *pos += buf.len() as u64;
    partial.push_str(&String::from_utf8_lossy(&buf));
    let Some(cut) = partial.rfind('\n') else { return Vec::new() };
    let done: String = partial.drain(..=cut).collect();
    done.lines().map(str::to_string).collect()
}

fn follow(app: AppHandle, chat_id: String, slug: String, state_dir: PathBuf, m: Arc<Mirror>) {
    let mut transcript: Option<PathBuf> = None;
    let mut replay = Replay::default();
    let mut pos = 0u64;
    let mut partial = String::new();
    let mut last_hook: Option<HookState> = None;
    let mut waiting_told = false;
    while !m.stop.load(Ordering::Relaxed) {
        let st = read_hook_state(&state_dir, &slug);
        let path = st.as_ref().and_then(|s| s.transcript.clone()).filter(|p| p.is_file());
        if path != transcript {
            if let Some(p) = &path {
                // New conversation in the pane (first prompt, /clear, resume): start over.
                transcript = Some(p.clone());
                replay = Replay::new(st.as_ref().and_then(|s| s.session_id.clone()));
                let text = std::fs::read_to_string(p).unwrap_or_default();
                pos = text.len() as u64;
                partial = match text.rfind('\n') {
                    Some(i) => text[i + 1..].to_string(),
                    None => text.clone(),
                };
                let mut events = vec![ChatEvent::Reset];
                events.extend(replay_history(&mut replay, &text[..text.len() - partial.len()]));
                m.record_permissions(&events, None);
                emit(&app, &chat_id, events);
                waiting_told = false;
            } else if !waiting_told {
                waiting_told = true;
                *m.asked.lock().unwrap_or_else(|e| e.into_inner()) = None;
                emit(
                    &app,
                    &chat_id,
                    vec![ChatEvent::Reset, ChatEvent::Error {
                        message: tr!(
                            "Czat pokaże rozmowę, gdy Claude w tym kafelku zacznie pracę. Napisz pierwszą wiadomość tutaj albo w terminalu.",
                            "The chat shows the conversation once Claude in this tile starts. Write the first message here or in the terminal."
                        )
                        .into(),
                    }],
                );
            }
        }
        if let Some(p) = &transcript {
            let lines = read_new(p, &mut pos, &mut partial);
            if !lines.is_empty() {
                let mut out = Vec::new();
                let mut echo = |text: &str| {
                    let mut q = m.echoes.lock().unwrap_or_else(|e| e.into_inner());
                    q.retain(|e| e.at.elapsed() < ECHO_TTL);
                    let n = normalized(text);
                    match q.iter().position(|e| e.text == n) {
                        Some(i) => {
                            q.remove(i);
                            true
                        }
                        None => false,
                    }
                };
                for line in &lines {
                    replay.line(line, &mut echo, &mut out);
                }
                m.record_permissions(&out, None);
                emit(&app, &chat_id, out);
            }
        }
        if let Some(st) = st
            && last_hook.as_ref() != Some(&st)
        {
            let mut out = Vec::new();
            replay.hook(&st, &mut out);
            m.record_permissions(&out, Some(&st));
            emit(&app, &chat_id, out);
            last_hook = Some(st);
        }
        std::thread::sleep(POLL);
    }
}

fn app_state(app: &AppHandle) -> tauri::State<'_, crate::App> {
    app.state::<crate::App>()
}

/// Shows the tile's conversation in its chat view and follows it.
#[tauri::command]
pub fn mirror_open(
    app: AppHandle,
    mirrors: State<Mirrors>,
    lock: State<crate::lock::Lock>,
    chat_id: String,
) -> Result<(), String> {
    crate::unlocked(&lock)?;
    let slug = slug_of(&chat_id)?.to_string();
    let state_dir = app_state(&app).hooks.state_dir.clone();
    let m = Arc::new(Mirror { stop: AtomicBool::new(false), echoes: Mutex::new(VecDeque::new()), asked: Mutex::new(None) });
    if let Some(old) = mirrors.0.lock().unwrap_or_else(|e| e.into_inner()).insert(slug.clone(), m.clone()) {
        old.stop.store(true, Ordering::Relaxed);
    }
    std::thread::Builder::new()
        .name(format!("mirror-{slug}"))
        .spawn(move || follow(app, chat_id, slug, state_dir, m))
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn mirror_close(mirrors: State<Mirrors>, chat_id: String) -> Result<(), String> {
    let slug = slug_of(&chat_id)?;
    if let Some(m) = mirrors.0.lock().unwrap_or_else(|e| e.into_inner()).remove(slug) {
        m.stop.store(true, Ordering::Relaxed);
    }
    Ok(())
}

/// Text safe to paste into a terminal: no control characters except newline
/// and tab, so nothing in a message can act as a key (Esc, bracketed-paste
/// markers, Ctrl+C, carriage return) in the agent's input.
pub fn sanitize(text: &str) -> String {
    text.replace("\r\n", "\n")
        .chars()
        .filter(|c| *c == '\n' || *c == '\t' || !c.is_control())
        .collect()
}

/// The message as typed into the terminal: text, then attached paths, each
/// quoted so spaces or quotes in a name stay one path.
pub fn compose(text: &str, attachments: &[String]) -> String {
    let mut out = sanitize(text).trim().to_string();
    for p in attachments {
        let p = sanitize(p).replace('\n', " ");
        if p.trim().is_empty() {
            continue;
        }
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(&serde_json::Value::String(p).to_string());
    }
    out
}

/// Types the message into the tile's pane, exactly as if written in the terminal.
#[tauri::command]
pub fn mirror_send(
    app: AppHandle,
    mirrors: State<Mirrors>,
    lock: State<crate::lock::Lock>,
    chat_id: String,
    text: String,
    attachments: Vec<String>,
) -> Result<(), String> {
    crate::unlocked(&lock)?;
    let slug = slug_of(&chat_id)?;
    let message = compose(&text, &attachments);
    if message.is_empty() {
        return Ok(());
    }
    let m = mirrors.0.lock().unwrap_or_else(|e| e.into_inner()).get(slug).cloned();
    if let Some(m) = &m {
        m.echoes
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .push_back(Echo { text: normalized(&message), at: Instant::now() });
    }
    let sent = app_state(&app).sessions.paste_text(slug, &message);
    if sent.is_err()
        && let Some(m) = &m
    {
        let n = normalized(&message);
        let mut q = m.echoes.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(i) = q.iter().rposition(|e| e.text == n) {
            q.remove(i);
        }
    }
    sent
}

/// Esc in the pane: Claude stops the running turn.
#[tauri::command]
pub fn mirror_interrupt(app: AppHandle, lock: State<crate::lock::Lock>, chat_id: String) -> Result<(), String> {
    crate::unlocked(&lock)?;
    let slug = slug_of(&chat_id)?;
    app_state(&app).sessions.send_key(slug, "Escape")
}

/// The terminal shows Claude's permission dialog.
pub fn shows_permission_dialog(screen: &str) -> bool {
    let tail: Vec<&str> = screen.lines().rev().take(40).collect();
    tail.iter().any(|l| l.contains("Do you want")) && tail.iter().any(|l| l.contains("1.") && l.contains("Yes"))
}

fn selected_permission_is_once(screen: &str) -> bool {
    shows_permission_dialog(screen) && screen.lines().rev().take(40).any(|line| {
        let line = line.trim();
        line.strip_prefix('❯').or_else(|| line.strip_prefix('>'))
            .is_some_and(|choice| choice.trim() == "1. Yes")
    })
}

/// Answers the permission dialog in the pane: Enter takes "Yes", Esc says no.
/// Only for the request the chat shows (`request_id`), while the hook still
/// reports that prompt and the pane shows the dialog; otherwise refused, so a
/// key never lands in the wrong dialog or in the prompt.
#[tauri::command]
pub fn mirror_answer(
    app: AppHandle,
    mirrors: State<Mirrors>,
    lock: State<crate::lock::Lock>,
    chat_id: String,
    request_id: String,
    allow: bool,
) -> Result<(), String> {
    crate::unlocked(&lock)?;
    let slug = slug_of(&chat_id)?;
    let expired = || -> String {
        tr!(
            "expired: terminal nie pokazuje już tego pytania o zgodę",
            "expired: the terminal no longer shows this permission question"
        )
        .into()
    };
    let m = mirrors.0.lock().unwrap_or_else(|e| e.into_inner()).get(slug).cloned().ok_or_else(expired)?;
    // Consume this displayed consent once, also when a late answer is refused.
    let mut pending = m.asked.lock().unwrap_or_else(|e| e.into_inner());
    let shown = pending.take().ok_or_else(expired)?;
    let state = &app_state(&app).hooks.state_dir;
    if !shown.matches(&request_id, read_hook_state(state, slug).as_ref()) {
        return Err(expired());
    }
    app_state(&app).sessions.answer_chat_permission(slug, if allow { "Enter" } else { "Escape" }, |screen| {
        if !shown.matches(&request_id, read_hook_state(state, slug).as_ref())
            || !shows_permission_dialog(screen)
            || (allow && !selected_permission_is_once(screen))
        {
            return Err(expired());
        }
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(lines: &[Value]) -> Vec<ChatEvent> {
        let mut r = Replay::new(None);
        let text = lines.iter().map(|l| l.to_string()).collect::<Vec<_>>().join("\n");
        replay_history(&mut r, &text)
    }

    fn human(text: &str, uuid: &str) -> Value {
        serde_json::json!({"type":"user","uuid":uuid,"origin":{"kind":"human"},"message":{"role":"user","content":text},"sessionId":"s1"})
    }

    #[test]
    fn permission_approval_requires_the_one_time_choice_to_be_selected() {
        assert!(selected_permission_is_once("Do you want to proceed?\n❯ 1. Yes\n  2. Yes, always"));
        assert!(!selected_permission_is_once("Do you want to proceed?\n  1. Yes\n❯ 2. Yes, always"));
        assert!(!selected_permission_is_once("Do you want to proceed?\n  1. Yes\n  2. Yes, always"));
    }

    #[test]
    fn permission_snapshot_tracks_only_detailed_displayed_requests() {
        let mirror = Mirror { stop: AtomicBool::new(false), echoes: Mutex::default(), asked: Mutex::new(None) };
        let request = || ChatEvent::PermissionRequest {
            id: "perm:read-1".into(), tool: "Read".into(), summary: "notes.txt".into(), cwd: None, always_rule: None,
        };
        let state = HookState {
            event: "PermissionRequest".into(),
            tool_name: Some("Read".into()),
            tool_input: Some(serde_json::json!({"file_path":"notes.txt"})),
            ..HookState::default()
        };
        mirror.record_permissions(&[request()], Some(&state));
        assert!(mirror.asked.lock().unwrap().as_ref().unwrap().matches("perm:read-1", Some(&state)));
        mirror.record_permissions(&[ChatEvent::PermissionCancelled { id: "perm:read-1".into() }], None);
        assert!(mirror.asked.lock().unwrap().is_none());
        let generic = HookState { tool_name: None, tool_input: None, ..state };
        mirror.record_permissions(&[request()], Some(&generic));
        assert!(mirror.asked.lock().unwrap().is_none());
    }

    #[test]
    fn permission_identity_rejects_replaced_hook_before_the_next_poll() {
        let first = HookState {
            event: "PermissionRequest".into(),
            tool_name: Some("Read".into()),
            tool_use_id: Some("read-1".into()),
            tool_input: Some(serde_json::json!({"file_path":"notes.txt"})),
            session_id: Some("session-1".into()),
            ts: 1,
            ..HookState::default()
        };
        let shown = DisplayedPermission { id: "perm:read-1".into(), state: first.clone() };
        assert!(shown.matches("perm:read-1", Some(&first)));
        assert!(!shown.matches("perm:other", Some(&first)));
        assert!(!shown.matches("perm:read-1", None));
        let next = HookState { tool_use_id: Some("read-2".into()), ts: 2, ..first.clone() };
        assert!(!shown.matches("perm:read-1", Some(&next)), "a different prompt is not the displayed consent");
        let changed = HookState {
            tool_input: Some(serde_json::json!({"file_path":"different.txt"})),
            ..first.clone()
        };
        assert!(!shown.matches("perm:read-1", Some(&changed)));
        let another_session = HookState { session_id: Some("session-2".into()), ..first.clone() };
        assert!(!shown.matches("perm:read-1", Some(&another_session)));
        let repeated = HookState { ts: 2, ..first };
        assert!(!shown.matches("perm:read-1", Some(&repeated)));
    }

    #[test]
    fn prompt_tools_and_answer_become_one_turn() {
        let ev = run(&[
            human("napraw testy", "u1"),
            serde_json::json!({"type":"assistant","uuid":"a1","message":{"content":[{"type":"thinking","thinking":"hmm"}],"stop_reason":"tool_use"}}),
            serde_json::json!({"type":"assistant","uuid":"a2","message":{"content":[{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"pnpm test"}}],"stop_reason":"tool_use"}}),
            serde_json::json!({"type":"user","uuid":"u2","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"ok","is_error":false}]}}),
            serde_json::json!({"type":"assistant","uuid":"a3","message":{"content":[{"type":"text","text":"Gotowe."}],"stop_reason":"end_turn","usage":{"input_tokens":10,"output_tokens":5}}}),
        ]);
        let kinds: Vec<&str> = ev
            .iter()
            .map(|e| match e {
                ChatEvent::UserMessage { .. } => "user",
                ChatEvent::TurnStart => "start",
                ChatEvent::ThinkingDelta { .. } => "think",
                ChatEvent::ToolCall { .. } => "call",
                ChatEvent::ToolResult { .. } => "result",
                ChatEvent::TextDelta { .. } => "text",
                ChatEvent::Usage { .. } => "usage",
                ChatEvent::TurnEnd { .. } => "end",
                _ => "other",
            })
            .collect();
        assert_eq!(kinds, ["user", "start", "think", "call", "result", "text", "usage", "end"]);
        assert!(matches!(&ev[7], ChatEvent::TurnEnd { session_id: Some(s), interrupted: false } if s == "s1"));
    }

    #[test]
    fn system_entries_are_not_shown_as_owner_messages() {
        let ev = run(&[
            serde_json::json!({"type":"user","uuid":"m1","isMeta":true,"message":{"content":"<system-reminder>x</system-reminder>"}}),
            serde_json::json!({"type":"user","uuid":"m2","origin":{"kind":"task-notification"},"message":{"content":"<task-notification>x"}}),
            serde_json::json!({"type":"user","uuid":"m3","message":{"content":"<local-command-stdout>Set effort</local-command-stdout>"}}),
            serde_json::json!({"type":"user","uuid":"m4","isCompactSummary":true,"message":{"content":"summary"}}),
        ]);
        assert!(ev.is_empty(), "{ev:?}");
    }

    #[test]
    fn slash_commands_show_as_typed() {
        let ev = run(&[serde_json::json!({"type":"user","uuid":"c1","message":{"content":"<command-name>/effort</command-name>\n<command-message>effort</command-message>\n<command-args>xhigh</command-args>"}})]);
        assert!(matches!(&ev[0], ChatEvent::UserMessage { text } if text == "/effort xhigh"));
    }

    #[test]
    fn interrupt_ends_the_turn_as_interrupted() {
        let ev = run(&[
            human("długie zadanie", "u1"),
            serde_json::json!({"type":"assistant","uuid":"a1","message":{"content":[{"type":"text","text":"Zaczynam"}],"stop_reason":null}}),
            serde_json::json!({"type":"user","uuid":"u2","message":{"content":[{"type":"text","text":"[Request interrupted by user]"}]}}),
        ]);
        assert!(matches!(ev.last(), Some(ChatEvent::TurnEnd { interrupted: true, .. })));
    }

    #[test]
    fn sidechain_and_duplicate_entries_are_skipped() {
        let ev = run(&[
            human("raz", "u1"),
            human("raz", "u1"),
            serde_json::json!({"type":"assistant","uuid":"x","isSidechain":true,"message":{"content":[{"type":"text","text":"sub"}]}}),
        ]);
        assert_eq!(ev.iter().filter(|e| matches!(e, ChatEvent::UserMessage { .. })).count(), 1);
        assert!(!ev.iter().any(|e| matches!(e, ChatEvent::TextDelta { .. })));
    }

    #[test]
    fn a_message_sent_from_the_chat_is_not_shown_twice() {
        let mut r = Replay::new(None);
        let mut out = Vec::new();
        let mut echo = |t: &str| t == "z czatu";
        r.line(&human("z czatu", "u1").to_string(), &mut echo, &mut out);
        assert!(!out.iter().any(|e| matches!(e, ChatEvent::UserMessage { .. })));
        assert!(matches!(out[0], ChatEvent::TurnStart));
    }

    #[test]
    fn permission_prompt_asks_about_the_open_tool_and_terminal_answer_clears_it() {
        let mut r = Replay::new(None);
        let mut out = Vec::new();
        let mut no = |_: &str| false;
        r.line(&human("usuń plik", "u1").to_string(), &mut no, &mut out);
        r.line(
            &serde_json::json!({"type":"assistant","uuid":"a1","message":{"content":[{"type":"tool_use","id":"t9","name":"Bash","input":{"command":"rm x"}}],"stop_reason":"tool_use"}}).to_string(),
            &mut no,
            &mut out,
        );
        out.clear();
        let ask = HookState { event: "PermissionRequest".into(), tool_name: Some("Bash".into()), ..HookState::default() };
        r.hook(&ask, &mut out);
        assert!(matches!(&out[0], ChatEvent::PermissionRequest { id, tool, .. } if id == "perm:t9" && tool == "Bash"));
        out.clear();
        r.hook(&ask, &mut out);
        assert!(out.is_empty(), "same prompt is not asked twice");
        r.hook(&HookState { event: "PostToolUse".into(), ..HookState::default() }, &mut out);
        assert!(matches!(&out[0], ChatEvent::PermissionCancelled { id } if id == "perm:t9"));
    }

    #[test]
    fn permission_request_comes_from_the_hook_not_the_last_tool() {
        let mut r = Replay::new(None);
        let mut out = Vec::new();
        let mut no = |_: &str| false;
        r.line(&human("zrób", "u1").to_string(), &mut no, &mut out);
        r.line(
            &serde_json::json!({"type":"assistant","uuid":"a1","message":{"content":[{"type":"tool_use","id":"t1","name":"Read","input":{"file_path":"a"}}],"stop_reason":"tool_use"}}).to_string(),
            &mut no,
            &mut out,
        );
        out.clear();
        let st = HookState {
            event: "PermissionRequest".into(),
            tool_name: Some("Bash".into()),
            tool_input: Some(serde_json::json!({"command":"rm -rf build"})),
            tool_use_id: Some("t2".into()),
            ..HookState::default()
        };
        r.hook(&st, &mut out);
        assert!(matches!(&out[0], ChatEvent::PermissionRequest { id, tool, summary, .. } if id == "perm:t2" && tool == "Bash" && summary.contains("rm -rf build")));
        assert_eq!(r.asked().as_deref(), Some("perm:t2"));
        out.clear();
        // The follow-up notification for the same dialog does not replace it.
        r.hook(&HookState { event: "Notification".into(), notification_type: Some("permission_prompt".into()), ts: 9, ..HookState::default() }, &mut out);
        assert!(out.is_empty());
    }

    #[test]
    fn stop_hook_closes_an_open_turn() {
        let mut r = Replay::new(None);
        let mut out = Vec::new();
        let mut no = |_: &str| false;
        r.line(&human("hej", "u1").to_string(), &mut no, &mut out);
        out.clear();
        r.hook(&HookState { event: "Stop".into(), ..HookState::default() }, &mut out);
        assert!(matches!(out.last(), Some(ChatEvent::TurnEnd { interrupted: false, .. })));
        out.clear();
        r.hook(&HookState { event: "Stop".into(), ts: 2, ..HookState::default() }, &mut out);
        assert!(out.is_empty(), "no second end for a closed turn");
    }

    #[test]
    fn history_keeps_the_last_prompts() {
        let lines: Vec<Value> = (0..HISTORY_PROMPTS + 5).map(|i| human(&format!("p{i}"), &format!("u{i}"))).collect();
        let ev = run(&lines);
        let first = ev.iter().find_map(|e| match e {
            ChatEvent::UserMessage { text } => Some(text.clone()),
            _ => None,
        });
        assert_eq!(first.as_deref(), Some("p5"));
    }

    #[test]
    fn hook_state_and_dialog_detection() {
        let st = parse_hook_state(r#"{"event":"x","ts":5,"payload":{"hook_event_name":"Stop","session_id":"8d4c2a10-0000-4000-8000-000000000000","transcript_path":"/t/a.jsonl"}}"#).unwrap();
        assert_eq!(st.event, "Stop");
        assert_eq!(st.transcript.as_deref(), Some(Path::new("/t/a.jsonl")));
        assert!(shows_permission_dialog("Bash command\n rm x\nDo you want to proceed?\n❯ 1. Yes\n  2. No"));
        assert!(!shows_permission_dialog("> napisz coś\n"));
        assert_eq!(slug_of("tile:proj-claude-1").unwrap(), "proj-claude-1");
        assert!(slug_of("tile:../x").is_err());
        assert!(slug_of("chat-1").is_err());
        assert_eq!(compose(" hej ", &["/a b.png".into()]), "hej \"/a b.png\"");
        assert_eq!(compose("a\u{1b}[201~b\r\nc\u{3}", &["/x\u{1b}.png".into()]), "a[201~b\nc \"/x.png\"");
        assert_eq!(normalized("a\n  b"), "a b");
    }

    #[test]
    fn appended_lines_are_read_whole() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("t.jsonl");
        std::fs::write(&p, "one\ntw").unwrap();
        let (mut pos, mut partial) = (0, String::new());
        assert_eq!(read_new(&p, &mut pos, &mut partial), ["one"]);
        std::fs::write(&p, "one\ntwo\n").unwrap();
        assert_eq!(read_new(&p, &mut pos, &mut partial), ["two"]);
        assert!(read_new(&p, &mut pos, &mut partial).is_empty());
    }
}
