//! Chat view of a terminal session. The chat shows the tile's own agent
//! conversation, read live from the agent transcript, and what the
//! owner types goes into the same tmux pane. Switching between Czat and Terminal
//! never starts another agent: both views are one conversation.

mod dialog;
mod files;
pub(crate) mod launch;
mod stream;
mod tail;
pub(crate) mod turn;

pub(crate) use files::codex_rollout_in_dir;
use crate::chat::{ChatEvent, changes, short};
use crate::tmux::ChatPane;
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
/// What a command of the program printed is a preview; the terminal keeps all of it.
const SAID_CHARS: usize = 4000;
const POLL: Duration = Duration::from_millis(250);
const POLL_IDLE_MAX: Duration = Duration::from_millis(1500);

/// Adaptive polling interval: stays at 250 ms while output or hooks are active,
/// and backs off up to 1.5 s when idle (6x fewer wakeups & tmux calls).
fn next_poll(active: bool, idle_streak: &mut u32) -> Duration {
    if active {
        *idle_streak = 0;
        return POLL;
    }
    *idle_streak = idle_streak.saturating_add(1);
    match *idle_streak {
        0..=8 => POLL,
        9..=16 => Duration::from_millis(500),
        17..=24 => Duration::from_millis(1000),
        _ => POLL_IDLE_MAX,
    }
}
/// A message sent from the chat that never showed up in the transcript stops
/// hiding the next equal one after this long.
const ECHO_TTL: Duration = Duration::from_secs(60);
/// How Claude Code marks a note about a task that worked beside the conversation.
const TASK_NOTE: &str = "task-notification";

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
    /// Precise time of the same atomically written hook file, when reading from disk.
    pub written_at: Option<i64>,
    pub model: Option<String>,
    pub effort: Option<String>,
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

/// Claude's own quota notifications for this very session and a fresh timestamp; message prose is never parsed.
fn quota_notice(st: &HookState, session: Option<&str>) -> Option<crate::chat::ClaudeQuotaStatus> {
    use crate::chat::ClaudeQuotaStatus as Q;
    if st.event != "Notification" || session.is_none() || st.session_id.as_deref() != session {
        return None;
    }
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).ok()?.as_secs();
    if st.ts.abs_diff(now) > 300 {
        return None;
    }
    match st.notification_type.as_deref()? {
        "quota_auto_resume_disabled" => Some(Q::WaitEnded),
        "quota_auto_resume_fired" => Some(Q::CliResumed),
        "quota_auto_resume_stale" => Some(Q::ResetAwaitingUser),
        _ => None,
    }
}

pub fn read_hook_state(state_dir: &Path, slug: &str) -> Option<HookState> {
    let mut file = std::fs::File::open(state_dir.join(format!("{slug}.json"))).ok()?;
    let mut text = String::new();
    file.read_to_string(&mut text).ok()?;
    let mut state = parse_hook_state(&text)?;
    // Metadata from this open file, not a possibly newer path after atomic rename.
    state.written_at = file.metadata().ok()?.modified().ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|t| t.as_millis().min(i64::MAX as u128) as i64);
    Some(state)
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
        written_at: None,
        model: s("model").filter(|s| setting_token(s)),
        effort: p["effort"]["level"].as_str().or_else(|| p["effort"].as_str()).filter(|s| effort_value(s)).map(str::to_string),
        tool_name: s("tool_name"),
        tool_input: p.get("tool_input").filter(|x| !x.is_null()).cloned(),
        tool_use_id: s("tool_use_id"),
    })
}

/// What Claude Code stores between `<name>` and `</name>`.
fn tagged<'a>(text: &'a str, name: &str) -> Option<&'a str> {
    let open = format!("<{name}>");
    let start = text.find(&open)? + open.len();
    let end = text[start..].find(&format!("</{name}>"))? + start;
    Some(text[start..end].trim())
}

/// `/effort xhigh` from the `<command-name>` markup Claude Code stores for a slash command.
fn slash_command(text: &str) -> Option<String> {
    if !text.starts_with("<command-") { return None; }
    let name = tagged(text, "command-name")?;
    let args = tagged(text, "command-args").unwrap_or_default();
    Some(if args.is_empty() { name.into() } else { format!("{name} {args}") })
}

/// What a command printed that Claude Code answered by itself.
fn command_output(text: &str) -> Option<String> {
    let said = tagged(text, "local-command-stdout").or_else(|| tagged(text, "local-command-stderr"))?;
    Some(crate::chat::plain_lines(&crate::lenses::strip_output(said)))
}

/// Configuration is a single local command, never a compound prompt or tool input.
fn setting_token(value: &str) -> bool {
    !value.is_empty() && value.len() <= 200
        && value.chars().all(|c| c.is_ascii_alphanumeric() || "-_.:/[]".contains(c))
}

fn effort_value(value: &str) -> bool {
    matches!(value, "low" | "medium" | "high" | "xhigh" | "max" | "auto")
}

fn configuration_command(text: &str) -> Option<(Option<String>, Option<String>)> {
    let mut parts = text.split_whitespace();
    let command = parts.next()?;
    let value = parts.next()?;
    if parts.next().is_some() { return None; }
    match command {
        "/model" if setting_token(value) => Some((Some(value.to_string()), None)),
        "/effort" if effort_value(value) => Some((None, Some(value.to_string()))),
        _ => None,
    }
}

fn entry_time(v: &Value) -> i64 {
    v["timestamp"].as_str().and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
        .map(|t| t.timestamp_millis()).unwrap_or_default()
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
    /// The open turn is a slash command, and nothing came for it yet.
    command: bool,
    /// Tool calls without a result yet: id, name, the whole input.
    open_tools: Vec<(String, String, Value)>,
    agents: HashMap<String, String>,
    /// The permission request shown in the chat (its tool id).
    asked: Option<String>,
    seen: HashSet<String>,
    model: Option<(String, i64)>,
    effort: Option<(String, i64)>,
    transcript_at: i64,
}

impl Replay {
    pub fn new(session_id: Option<String>) -> Self {
        Self { session_id, ..Self::default() }
    }

    fn configuration(&mut self, model: Option<String>, effort: Option<String>, at: i64, out: &mut Vec<ChatEvent>) {
        fn update(current: &mut Option<(String, i64)>, next: Option<String>, at: i64) -> Option<String> {
            let next = next?;
            if current.as_ref().is_some_and(|(_, seen)| *seen > at) { return None; }
            let changed = current.as_ref().is_none_or(|(value, _)| value != &next);
            *current = Some((next.clone(), at));
            changed.then_some(next)
        }
        let model = update(&mut self.model, model, at);
        let effort = update(&mut self.effort, effort, at);
        if model.is_some() || effort.is_some() { out.push(ChatEvent::Configuration { model, effort }); }
    }

    fn end_turn(&mut self, interrupted: bool, out: &mut Vec<ChatEvent>) {
        if let Some(id) = self.asked.take() {
            out.push(ChatEvent::PermissionCancelled { id: perm_id(&id) });
        }
        self.running = false;
        self.command = false;
        self.open_tools.clear();
        out.push(ChatEvent::TurnEnd { session_id: self.session_id.clone(), interrupted });
    }

    /// Claude Code answered the command by itself: no model works on it and no Stop hook will come.
    fn command_done(&mut self, said: &str, out: &mut Vec<ChatEvent>) {
        if !(self.running && self.command) { return; }
        if !said.is_empty() { out.push(ChatEvent::TextDelta { text: short::clip(said, SAID_CHARS) }); }
        self.end_turn(false, out);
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
        self.transcript_at = self.transcript_at.max(entry_time(&v));
        if let Some(id) = v["sessionId"].as_str() {
            self.session_id = Some(id.to_string());
        }
        match v["type"].as_str() {
            Some("user") => self.user(&v, echo, out),
            Some("attachment") if v["attachment"]["type"] == "queued_command" => self.queued(&v["attachment"], echo, out),
            Some("assistant") => self.assistant(&v, out),
            Some("system") if v["subtype"] == "compact_boundary" => out.push(ChatEvent::compacted(&v["compactMetadata"])),
            Some("system") if v["subtype"] == "local_command" => {
                if let Some(said) = v["content"].as_str().and_then(command_output) { self.command_done(&said, out); }
            }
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
                let ok = b["is_error"] != true;
                let told = &v["toolUseResult"];
                // An agent that works beside the conversation has only just begun: a note tells later that it is done.
                let begun = told["isAsync"] == true;
                self.open_tools.retain(|(t, _, _)| *t != id);
                out.push(ChatEvent::ToolResult {
                    id: id.clone(),
                    ok,
                    output: if begun { String::new() } else { short::answer(&b["content"]) },
                    file_paths: Vec::new(),
                    changes: if ok { changes::claude(told) } else { Vec::new() },
                    ms: None,
                });
                if !begun && let Some(agent) = self.agents.remove(&id) {
                    out.push(ChatEvent::SubagentEnd { parent_tool_id: id, agent });
                }
            }
            return;
        }
        if let Some(message) = ChatEvent::from_peer(&v["origin"]) {
            return self.peer(message, out);
        }
        let text = short::text(content);
        let trimmed = crate::conversations::without_note(&text);
        if trimmed.starts_with("[Request interrupted by user") {
            if self.running {
                self.end_turn(true, out);
            }
            return;
        }
        if v["isMeta"] == true || v["isCompactSummary"] == true {
            return;
        }
        if let Some(said) = command_output(trimmed) {
            return self.command_done(&said, out);
        }
        let origin = v["origin"]["kind"].as_str();
        if origin == Some(TASK_NOTE) {
            return self.task_done(trimmed, out);
        }
        let command = slash_command(trimmed);
        let is_command = command.is_some();
        let shown = match origin {
            Some("human") | None if is_command => command,
            Some("human") => Some(trimmed.to_string()),
            None if !trimmed.starts_with('<') && !trimmed.is_empty() => Some(trimmed.to_string()),
            _ => None, // messages of other sessions, system reminders
        };
        let Some(text) = shown.filter(|t| !t.is_empty()) else { return };
        if text.starts_with("/mcp enable ") || text.starts_with("/mcp disable ") {
            return;
        }
        // They only close the program or began this conversation.
        if is_command && matches!(text.as_str(), "/exit" | "/quit" | "/clear") {
            echo(&text);
            if self.running { self.end_turn(false, out); }
            return;
        }
        if let Some((model, effort)) = configuration_command(&text) {
            // Local commands do not call the model and need no later Stop hook.
            if !self.running && !echo(&text) { out.push(ChatEvent::UserMessage { text }); }
            self.configuration(model, effort, entry_time(v), out);
            if !self.running { self.end_turn(false, out); }
            return;
        }
        self.prompt(text, is_command, echo, out);
    }

    fn prompt(&mut self, text: String, command: bool, echo: &mut dyn FnMut(&str) -> bool, out: &mut Vec<ChatEvent>) {
        if self.running {
            // A new prompt while a turn ran (queued message): close the old one.
            self.end_turn(false, out);
        }
        self.running = true;
        self.command = command;
        if !echo(&text) {
            out.push(ChatEvent::UserMessage { text });
        }
        out.push(ChatEvent::TurnStart);
    }

    /// Another session wrote: Claude answers it like a prompt, or reads it in the middle of its work.
    fn peer(&mut self, message: ChatEvent, out: &mut Vec<ChatEvent>) {
        self.command = false;
        if !self.running {
            self.running = true;
            out.push(ChatEvent::TurnStart);
        }
        out.push(message);
    }

    /// What came while Claude worked and what it read between two steps, without a new turn.
    fn queued(&mut self, item: &Value, echo: &mut dyn FnMut(&str) -> bool, out: &mut Vec<ChatEvent>) {
        if let Some(message) = ChatEvent::from_peer(&item["origin"]) {
            return self.peer(message, out);
        }
        let text = short::text(&item["prompt"]);
        let text = crate::conversations::without_note(&text);
        match (item["commandMode"].as_str(), item["origin"]["kind"].as_str()) {
            (Some(TASK_NOTE), _) => self.task_done(text, out),
            (Some("prompt"), Some("human") | None) if item["isMeta"] != true && !text.is_empty() && !text.starts_with('<') => {
                self.prompt(text.to_string(), false, echo, out);
            }
            _ => {}
        }
    }

    /// The note Claude gets when something that worked beside the conversation is done. Other notes only tell how it goes.
    fn task_done(&mut self, note: &str, out: &mut Vec<ChatEvent>) {
        let (Some(id), Some(_)) = (tagged(note, "tool-use-id"), tagged(note, "status")) else { return };
        let Some(agent) = self.agents.remove(id) else { return };
        if let Some(said) = tagged(note, "result").filter(|said| !said.is_empty()) {
            out.push(ChatEvent::SubagentText { parent_tool_id: id.into(), text: said.into() });
        }
        out.push(ChatEvent::SubagentEnd { parent_tool_id: id.into(), agent });
    }

    fn assistant(&mut self, v: &Value, out: &mut Vec<ChatEvent>) {
        self.command = false;
        let message = &v["message"];
        let model = message["model"].as_str().filter(|s| setting_token(s)).map(str::to_string);
        self.configuration(model, None, entry_time(v), out);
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
                // Mostly without a text: it still marks when the agent stopped thinking.
                Some("thinking" | "redacted_thinking") => {
                    out.extend(ChatEvent::thought(b["thinking"].as_str().unwrap_or_default().trim().to_string()));
                }
                Some("tool_use") => {
                    let id = b["id"].as_str().unwrap_or_default().to_string();
                    let name = b["name"].as_str().unwrap_or_default().to_string();
                    self.open_tools.push((id.clone(), name.clone(), b["input"].clone()));
                    let file_paths = crate::file_panel::tool_paths(&name, &b["input"]);
                    let recorded_at = if file_paths.is_empty() { None } else {
                        v["timestamp"].as_str()
                            .and_then(|at| chrono::DateTime::parse_from_rfc3339(at).ok())
                            .and_then(|at| at.timestamp_millis().try_into().ok())
                    };
                    out.push(ChatEvent::ToolCall {
                        id: id.clone(),
                        name: name.clone(),
                        input: short::input(&b["input"]),
                        file_paths,
                        recorded_at,
                        parent: None,
                        changes: changes::asked(&name, &b["input"], ""),
                    });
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
        if usage["input_tokens"].is_number() && message["model"] != crate::chat::SYNTHETIC {
            let n = |k: &str| usage[k].as_u64().unwrap_or_default();
            let input = n("input_tokens") + n("cache_read_input_tokens") + n("cache_creation_input_tokens");
            out.push(ChatEvent::Usage {
                input_tokens: input,
                output_tokens: n("output_tokens"),
                context_used: Some(input + n("output_tokens")),
                context_limit: None,
                cost_usd: None,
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
        if let Some(status) = quota_notice(st, self.session_id.as_deref()) {
            out.push(ChatEvent::ClaudeQuota { status, resets_at: None });
            return;
        }
        let at = st.written_at.unwrap_or_else(|| st.ts.saturating_mul(1000).min(i64::MAX as u64) as i64);
        self.configuration(st.model.clone(), st.effort.clone(), at, out);
        if st.event == "UserPromptSubmit" && at >= self.transcript_at && !self.running {
            self.running = true;
        }
        if st.is_permission() {
            let open = self.open_tools.last().cloned();
            let input = st.tool_input.clone();
            let (key, tool, input) = match (&st.tool_name, &st.tool_use_id) {
                (Some(name), Some(id)) => (id.clone(), name.clone(), input),
                (Some(name), None) => {
                    // Same tool as the last open call: that call is what the dialog is about.
                    match open.filter(|(_, n, _)| n == name) {
                        Some((id, _, asked)) => (id, name.clone(), input.or(Some(asked))),
                        None => (format!("{}-{}", st.ts, name), name.clone(), input),
                    }
                }
                // Notification without tool details: keep a request already shown.
                (None, _) if self.asked.is_some() => return,
                (None, _) => match open {
                    Some((id, name, asked)) => (id, name, Some(asked)),
                    None => return,
                },
            };
            // Whole, never shortened: it is what the person agrees to.
            let summary = input.map(|input| input.as_str().map_or_else(|| input.to_string(), str::to_owned)).unwrap_or_default();
            if self.asked.as_deref() == Some(key.as_str()) {
                return;
            }
            if let Some(old) = self.asked.replace(key.clone()) {
                out.push(ChatEvent::PermissionCancelled { id: perm_id(&old) });
            }
            out.push(ChatEvent::PermissionRequest { id: perm_id(&key), tool, summary, cwd: None, always_rule: None, brake: Vec::new() });
            return;
        }
        if let Some(old) = self.asked.take() {
            // Answered in the terminal (or the dialog went away).
            out.push(ChatEvent::PermissionCancelled { id: perm_id(&old) });
        }
        if matches!(st.event.as_str(), "Stop" | "SessionEnd") && self.running && at >= self.transcript_at {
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
        let mut model = None;
        let mut effort = None;
        for event in out.drain(..starts[starts.len() - HISTORY_PROMPTS]) {
            if let ChatEvent::Configuration { model: m, effort: e } = event {
                if m.is_some() { model = m; }
                if e.is_some() { effort = e; }
            }
        }
        if model.is_some() || effort.is_some() { out.insert(0, ChatEvent::Configuration { model, effort }); }
    }
    out
}

/// One event of a conversation read back from its transcript, and when it happened (Unix ms).
#[derive(Clone, Debug, Serialize)]
pub struct Past {
    pub at: i64,
    #[serde(flatten)]
    pub event: ChatEvent,
}

/// The end of a transcript as the events the chat shows, for a conversation nobody has open. `cut`: `text` begins
/// somewhere inside it, so what comes before the owner's first message is an answer without its beginning.
pub fn past(agent: &str, id: &str, text: &str, cut: bool) -> Vec<Past> {
    let (mut events, mut times, mut at) = (Vec::new(), Vec::new(), 0);
    let mut no_echo = |_: &str| false;
    let mut claude = Replay::new(Some(id.into()));
    let mut other = stream::Stream::new(id.into());
    for line in text.lines() {
        if agent == "claude" { claude.line(line, &mut no_echo, &mut events) } else { other.line(agent, line, &mut no_echo, &mut events) }
        if events.len() > times.len() {
            at = line_time(line).unwrap_or(at);
            times.resize(events.len(), at);
        }
    }
    // The agent was stopped in the middle of an answer, or its app was closed.
    if claude.running { claude.end_turn(true, &mut events); }
    other.end(true, &mut events);
    times.resize(events.len(), at);
    let prompts: Vec<usize> = events.iter().enumerate()
        .filter(|(_, event)| matches!(event, ChatEvent::UserMessage { .. })).map(|(i, _)| i).collect();
    let from = match prompts.len().saturating_sub(HISTORY_PROMPTS) {
        0 if !cut => 0,
        skipped => prompts.get(skipped).copied().unwrap_or_default(),
    };
    times.into_iter().zip(events).skip(from).map(|(at, event)| Past { at, event }).collect()
}

/// A live session read for a phone.
pub(crate) struct Conversation {
    pub agent: String,
    pub title: String,
    /// Changes whenever the transcript or the state of the session does.
    pub rev: String,
    pub found: bool,
    pub cut: bool,
    pub model: Option<String>,
    pub effort: Option<String>,
    /// None: nothing new since `after`.
    pub past: Option<Vec<Past>>,
}

/// What Claude in a terminal said about the limit that ended its last turn, and when (Unix ms).
pub(crate) fn limit_said(state_dir: &Path, slug: &str) -> Option<(String, i64)> {
    let end = tail::read(&read_hook_state(state_dir, slug)?.transcript?, 0, tail::END)?;
    Some((end.limit_said, end.limit_at?)).filter(|_| end.limit)
}

/// What a session in a terminal has done since it got its first message.
#[derive(Debug, PartialEq)]
pub(crate) enum FirstWords {
    None,
    Works,
    Limit { said: String, at_ms: i64 },
}

pub(crate) fn first_words(state_dir: &Path, slug: &str, since_ms: i64) -> FirstWords {
    // The state file may be left by an earlier session of the same name.
    let Some(hook) = read_hook_state(state_dir, slug).filter(|h| h.ts as i64 >= since_ms / 1000) else { return FirstWords::None };
    if matches!(hook.event.as_str(), "PostToolUse" | "PostToolUseFailure" | "PermissionRequest" | "Stop") && limit_said(state_dir, slug).is_none() {
        return FirstWords::Works;
    }
    let Some(end) = hook.transcript.and_then(|path| tail::read(&path, 0, tail::END)) else { return FirstWords::None };
    match end.limit_at {
        _ if !end.answer.is_empty() => FirstWords::Works,
        Some(at_ms) if end.limit && at_ms >= since_ms => FirstWords::Limit { said: end.limit_said, at_ms },
        _ => FirstWords::None,
    }
}

/// The last `bytes` of the conversation in a session, from exactly its own transcript.
pub(crate) fn conversation(tmux: &crate::tmux::Tmux, state_dir: &Path, slug: &str, after: Option<&str>, bytes: u64) -> Result<Conversation, String> {
    let pane = tmux.chat_pane(slug, &crate::env::home())?;
    let (title, _) = tmux.chat_screen(&pane)?;
    let hook = read_hook_state(state_dir, slug);
    let file = if pane.agent == "claude" {
        hook.as_ref().filter(|h| h.ts >= pane.created as u64)
            .and_then(|h| Some(files::Transcript { path: h.transcript.clone()?, id: h.session_id.clone()? }))
    } else {
        files::find(&pane, &files::Selector::for_pane(&pane, &title, hook.as_ref())).ok().flatten()
    };
    let mut open = file.as_ref().and_then(|t| std::fs::File::open(&t.path).ok());
    let stamp = open.as_ref().and_then(|f| f.metadata().ok()).map(|m| {
        let at = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis());
        format!("{}-{at}", m.len())
    });
    let rev = format!(
        "{}/{}/{}/{title}",
        file.as_ref().map_or("", |t| t.id.as_str()),
        stamp.unwrap_or_default(),
        hook.as_ref().map_or(String::new(), |h| format!("{}{}", h.ts, h.event)),
    );
    let mut talk = Conversation {
        agent: pane.agent.clone(),
        title,
        found: open.is_some(),
        cut: false,
        model: hook.as_ref().and_then(|h| h.model.clone()),
        effort: hook.as_ref().and_then(|h| h.effort.clone()),
        past: None,
        rev,
    };
    if after == Some(talk.rev.as_str()) {
        return Ok(talk);
    }
    talk.past = Some(Vec::new());
    if let (Some(t), Some(file)) = (&file, &mut open) {
        let (text, cut) = crate::conversations::history::tail(file, bytes).map_err(|e| e.to_string())?;
        talk.cut = cut;
        talk.past = Some(past(&pane.agent, &t.id, &text, cut));
    }
    Ok(talk)
}

/// The time of a transcript line, from its own field and not one inside a tool's answer.
fn line_time(line: &str) -> Option<i64> {
    #[derive(serde::Deserialize)]
    struct Stamped {
        timestamp: Option<String>,
        /// Antigravity.
        created_at: Option<String>,
    }
    let line = serde_json::from_str::<Stamped>(line).ok()?;
    let at = line.timestamp.or(line.created_at)?;
    Some(chrono::DateTime::parse_from_rfc3339(&at).ok()?.timestamp_millis())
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
    /// The tmux pane of this launch; every key and paste goes only there.
    pane: ChatPane,
    /// Approval prompt of Codex, Gemini or Antigravity the chat shows now.
    dialog: Mutex<dialog::Pending>,
    stop: AtomicBool,
    echoes: Mutex<VecDeque<Echo>>,
    /// The permission request the chat shows now (kept by the follower thread).
    asked: Mutex<Option<DisplayedPermission>>,
    busy: AtomicBool,
    observed_hook: Mutex<Option<HookState>>,
}

impl Mirror {
    fn can_configure(&self, current: Option<&HookState>) -> bool {
        if self.stop.load(Ordering::Relaxed) || self.busy.load(Ordering::Relaxed) { return false; }
        // Catch a new prompt/permission hook even before the next follower poll.
        let observed = self.observed_hook.lock().unwrap_or_else(|e| e.into_inner());
        !current.is_some_and(|st| Some(st) != observed.as_ref() && (
            st.is_permission() || matches!(st.event.as_str(), "UserPromptSubmit" | "PreToolUse" | "PostToolUse" | "PostToolUseFailure")
        ))
    }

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
    let mut idle_streak = 0u32;
    while !m.stop.load(Ordering::Relaxed) {
        let mut activity = false;
        let st = read_hook_state(&state_dir, &slug);
        let path = st.as_ref().and_then(|s| s.transcript.clone()).filter(|p| p.is_file());
        if path != transcript {
            activity = true;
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
                activity = true;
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
        if let Some(st) = st.as_ref()
            && last_hook.as_ref() != Some(st)
        {
            activity = true;
            let mut out = Vec::new();
            replay.hook(st, &mut out);
            m.record_permissions(&out, Some(st));
            emit(&app, &chat_id, out);
            last_hook = Some(st.clone());
        }
        let working = replay.running || replay.asked.is_some();
        m.busy.store(working, Ordering::Relaxed);
        *m.observed_hook.lock().unwrap_or_else(|e| e.into_inner()) = st;
        std::thread::sleep(next_poll(activity || working, &mut idle_streak));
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
    // "mirror-unavailable" (native backend, unknown agent): the tile stays a terminal.
    let pane = app_state(&app).sessions.chat_tmux()?.chat_pane(&slug, &crate::env::home())?;
    let claude = pane.agent == "claude";
    let m = Arc::new(Mirror {
        pane,
        dialog: Mutex::new(dialog::Pending::default()),
        stop: AtomicBool::new(false),
        echoes: Mutex::new(VecDeque::new()),
        asked: Mutex::new(None),
        busy: AtomicBool::new(true),
        observed_hook: Mutex::new(None),
    });
    if let Some(old) = mirrors.0.lock().unwrap_or_else(|e| e.into_inner()).insert(slug.clone(), m.clone()) {
        old.stop.store(true, Ordering::Relaxed);
    }
    std::thread::Builder::new()
        .name(format!("mirror-{slug}"))
        .spawn(move || {
            if claude { follow(app, chat_id, slug, state_dir, m) } else { follow_agent(app, chat_id, slug, state_dir, m) }
        })
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// The open mirror's pinned pane, else the pane running in the tile now.
fn pane_of(app: &AppHandle, mirrors: &Mirrors, slug: &str) -> Result<(Option<Arc<Mirror>>, ChatPane), String> {
    let m = mirrors.0.lock().unwrap_or_else(|e| e.into_inner()).get(slug).cloned();
    let pane = match &m {
        Some(m) => m.pane.clone(),
        None => app_state(app).sessions.chat_tmux()?.chat_pane(slug, &crate::env::home())?,
    };
    Ok((m, pane))
}

/// Codex, Gemini and Antigravity: the transcript file of exactly this launch
/// (files.rs never guesses), and approval prompts read from the visible pane.
fn follow_agent(app: AppHandle, chat_id: String, slug: String, state_dir: PathBuf, m: Arc<Mirror>) {
    let pane = m.pane.clone();
    let agent = pane.agent.clone();
    let mut current: Option<files::Transcript> = None;
    let mut last_selector: Option<files::Selector> = None;
    let mut stream = stream::Stream::default();
    let (mut pos, mut partial) = (0u64, String::new());
    let mut document: Option<(u64, Option<std::time::SystemTime>)> = None;
    let mut told = "";
    let tell = |app: &AppHandle, key: &'static str, message: String, told: &mut &'static str| {
        if *told != key {
            *told = key;
            emit(app, &chat_id, vec![ChatEvent::Reset, ChatEvent::Error { message }]);
        }
    };
    let mut searched = Instant::now() - Duration::from_secs(10);
    let mut idle_streak = 0u32;
    while !m.stop.load(Ordering::Relaxed) {
        let state = app_state(&app);
        let Ok(tmux) = state.sessions.chat_tmux() else { break };
        let Ok((title, screen)) = tmux.chat_screen(&pane) else {
            tell(&app, "gone", tr!(
                "Agent w tym kafelku zakończył pracę. Przejdź do Terminala.",
                "The agent in this tile has finished. Switch to Terminal."
            ).into(), &mut told);
            std::thread::sleep(POLL * 4);
            continue;
        };
        let selector = files::Selector::for_pane(&pane, &title, read_hook_state(&state_dir, &slug).as_ref());
        // /new or /resume changes the id in the title: look again. Otherwise
        // search at most every 2 s while nothing is found yet.
        if last_selector.as_ref() != Some(&selector) || (current.is_none() && searched.elapsed() > Duration::from_secs(2)) {
            searched = Instant::now();
            last_selector = Some(selector.clone());
            match files::find(&pane, &selector) {
                Ok(Some(t)) if current.as_ref() != Some(&t) => {
                    stream = stream::Stream::new(t.id.clone());
                    (pos, partial, document) = (0, String::new(), None);
                    *m.dialog.lock().unwrap_or_else(|e| e.into_inner()) = dialog::Pending::default();
                    emit(&app, &chat_id, vec![ChatEvent::Reset]);
                    current = Some(t);
                    told = "";
                }
                Ok(Some(_)) => {}
                Ok(None) if current.is_none() => tell(&app, "waiting", tr!(
                    "Czat pokaże rozmowę, gdy agent w tym kafelku zacznie pracę. Napisz pierwszą wiadomość tutaj albo w terminalu.",
                    "The chat shows the conversation once the agent in this tile starts. Write the first message here or in the terminal."
                ).into(), &mut told),
                Ok(None) => {}
                Err(()) => {
                    current = None;
                    tell(&app, "unavailable", tr!(
                        "Czat niedostępny dla tego agenta: nie da się jednoznacznie wskazać zapisu tej rozmowy. Użyj Terminala.",
                        "Chat unavailable for this agent: this conversation's transcript cannot be identified for certain. Use Terminal."
                    ).into(), &mut told);
                }
            }
        }
        let mut out = Vec::new();
        if let Some(t) = &current {
            let mut echo = |text: &str| {
                let mut q = m.echoes.lock().unwrap_or_else(|e| e.into_inner());
                q.retain(|e| e.at.elapsed() < ECHO_TTL);
                let n = normalized(text);
                q.iter().position(|e| e.text == n).map(|i| q.remove(i)).is_some()
            };
            if t.path.extension().is_some_and(|e| e == "json") {
                let meta = std::fs::metadata(&t.path).ok();
                let stamp = meta.map(|m| (m.len(), m.modified().ok()));
                if stamp.is_some() && stamp != document {
                    document = stamp;
                    let text = std::fs::read_to_string(&t.path).unwrap_or_default();
                    stream.document(&agent, &text, &mut echo, &mut out);
                }
            } else {
                for line in read_new(&t.path, &mut pos, &mut partial) {
                    stream.line(&agent, &line, &mut echo, &mut out);
                }
            }
        }
        let shown = dialog::Dialog::read(&agent, &title, &screen);
        let has_dialog = shown.is_some();
        m.dialog.lock().unwrap_or_else(|e| e.into_inner()).update(&pane, shown, &mut out);
        let active = !out.is_empty() || has_dialog;
        emit(&app, &chat_id, out);
        drop(state);
        std::thread::sleep(next_poll(active, &mut idle_streak));
    }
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

fn review_prompt_available(agent: &str, title: &str, screen: &str, hook: Option<&HookState>) -> bool {
    if hook.is_some_and(|state| matches!(
        crate::hooks::state_for(&state.event, state.notification_type.as_deref()),
        Some(crate::hooks::State::Waiting | crate::hooks::State::Working | crate::hooks::State::Exited)
    )) {
        return false;
    }
    !shows_permission_dialog(screen) && dialog::Dialog::read(agent, title, screen).is_none()
}

/// Claude's empty or written input line: it stands under a rule, which no line of its questions does.
fn shows_input(screen: &str) -> bool {
    let lines: Vec<&str> = screen.lines().map(str::trim).filter(|line| !line.is_empty()).collect();
    lines.windows(2).rev().take(40).any(|pair| pair[0].starts_with("──") && pair[1].starts_with('❯'))
}

/// Claude asks once more before it changes the model of a conversation that it has in its cache.
fn asks_about_model(screen: &str) -> bool {
    let tail: Vec<&str> = screen.lines().rev().take(20).map(str::trim).collect();
    tail.contains(&"Switch model?") && tail.iter().any(|line| line.starts_with("❯ 1. Yes, switch"))
}

/// The person chose the model in Desk already, so that question gets its yes. Without one there is nothing to do.
fn confirm_model(tmux: &crate::tmux::Tmux, pane: &ChatPane) {
    for _ in 0..12 {
        std::thread::sleep(Duration::from_millis(125));
        let Ok((_, screen)) = tmux.chat_screen(pane) else { return };
        if asks_about_model(&screen) {
            let _ = tmux.answer_chat_permission(pane, "Enter", |_, screen| {
                if asks_about_model(screen) { Ok(()) } else { Err("expired".into()) }
            });
            return;
        }
    }
}

/// `/model` and `/effort` work also while Claude answers. Not while it asks: the text would land in its question.
fn takes_choice(agent: &str, current: Option<&HookState>, title: &str, screen: &str) -> bool {
    !current.is_some_and(HookState::is_permission)
        && !shows_permission_dialog(screen)
        && dialog::Dialog::read(agent, title, screen).is_none()
        && shows_input(screen)
}

fn is_choice(message: &str) -> bool {
    matches!(message.split_whitespace().next(), Some("/model" | "/effort"))
}

/// Types a `/model` or `/effort` command. `open`: whether the chat that sends it still follows this terminal.
fn choose(state: &crate::App, pane: &ChatPane, slug: &str, message: &str, open: impl Fn() -> bool) -> Result<(), String> {
    let tmux = state.sessions.chat_tmux()?;
    tmux.paste_text_checked(pane, message, || {
        let current = read_hook_state(&state.hooks.state_dir, slug);
        let (title, screen) = tmux.chat_screen(pane)?;
        if !open() || !takes_choice(&pane.agent, current.as_ref(), &title, &screen) {
            return Err(tr!(
                "mirror_busy: Terminal czeka na Twoją odpowiedź",
                "mirror_busy: The terminal waits for your answer"
            ).into());
        }
        Ok(())
    })?;
    if message.starts_with("/model") {
        confirm_model(tmux, pane);
    }
    Ok(())
}

/// A message from the phone to a terminal that no chat of the window follows.
pub(crate) fn say(state: &crate::App, slug: &str, message: &str) -> Result<(), String> {
    if is_choice(message) {
        let pane = state.sessions.chat_tmux()?.chat_pane(slug, &crate::env::home())?;
        if pane.agent == "claude" {
            return choose(state, &pane, slug, message, || true).map_err(|e| e.trim_start_matches("mirror_busy: ").into());
        }
    }
    state.sessions.paste_text(slug, message)
}

/// Types the message into the tile's pane, exactly as if written in the terminal.
#[tauri::command(async)]
pub fn mirror_send(
    app: AppHandle,
    mirrors: State<Mirrors>,
    lock: State<crate::lock::Lock>,
    chat_id: String,
    text: String,
    attachments: Vec<String>,
    review_path: Option<String>,
) -> Result<(), String> {
    crate::unlocked(&lock)?;
    let slug = slug_of(&chat_id)?;
    let message = compose(&text, &attachments);
    if message.is_empty() {
        return Ok(());
    }
    let (m, pane) = pane_of(&app, &mirrors, slug)?;
    if let Some(path) = review_path.as_deref() {
        let expected = crate::file_panel::root(Path::new(path))?;
        if pane.cwd.canonicalize().ok().as_ref() != Some(&expected) {
            return Err(tr!("Sesja zmieniła katalog.", "The session changed folders.").into());
        }
    }
    if let Some(m) = &m {
        m.echoes
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .push_back(Echo { text: normalized(&message), at: Instant::now() });
    }
    let state = app_state(&app);
    let tmux = state.sessions.chat_tmux()?;
    let sent = if review_path.is_some() {
        tmux.paste_text_checked(&pane, &message, || {
            crate::unlocked(&lock)?;
            let hook = read_hook_state(&state.hooks.state_dir, slug);
            let (title, screen) = tmux.chat_screen(&pane)?;
            if !review_prompt_available(&pane.agent, &title, &screen, hook.as_ref()) {
                return Err("mirror_busy".into());
            }
            Ok(())
        })
    } else if is_choice(&message) {
        choose(&state, &pane, slug, &message, || m.as_ref().is_some_and(|m| !m.stop.load(Ordering::Relaxed)))
    } else { tmux.paste_text(&pane, &message) };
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

fn mcp_command(name: &str, enabled: bool) -> Result<String, String> {
    if !crate::chat::connectors::valid_name(name) || name.eq_ignore_ascii_case("all") {
        return Err("Nieprawidłowa nazwa pojedynczego serwera MCP.".into());
    }
    let action = if enabled { "enable" } else { "disable" };
    Ok(format!("/mcp {action} {name}"))
}

fn mcp_confirmed(line: &str, name: &str, enabled: bool) -> bool {
    let status = if enabled { "enabled" } else { "disabled" };
    let power = if enabled { "on" } else { "off" };
    let line = line.trim().trim_start_matches(['⎿', '✓']).trim().trim_end_matches('.');
    let name_matches = |candidate: &str| candidate.trim().trim_matches(['"', '\'', '`']) == name;
    if line.strip_prefix(&format!("Turned {power} MCP server ")).is_some_and(name_matches) {
        return true;
    }
    if line.strip_prefix("MCP server ").and_then(|line| line.strip_suffix(&format!(" is already {power}")))
        .is_some_and(name_matches)
    {
        return true;
    }
    let (state, target) = line.split_once(' ').unwrap_or_default();
    let target = target.strip_prefix("MCP server ").unwrap_or(target);
    if state.eq_ignore_ascii_case(status) && name_matches(target) {
        return true;
    }
    let line = line.strip_prefix("MCP server ").unwrap_or(line);
    [" is ", " is now ", " was "].iter().any(|link| {
        line.split_once(link).is_some_and(|(target, state)| name_matches(target) && state == status)
    })
}

#[tauri::command(async)]
pub fn mirror_set_mcp(
    app: AppHandle,
    mirrors: State<Mirrors>,
    lock: State<crate::lock::Lock>,
    chat_id: String,
    name: String,
    enabled: bool,
) -> Result<(), String> {
    crate::unlocked(&lock)?;
    let slug = slug_of(&chat_id)?;
    let command = mcp_command(&name, enabled)?;
    let app = app_state(&app);
    let mirror = mirrors.0.lock().unwrap_or_else(|e| e.into_inner()).get(slug).cloned()
        .filter(|mirror| mirror.pane.agent == "claude")
        .ok_or("Czat terminala Claude nie jest otwarty.")?;
    let idle = || {
        let hook = read_hook_state(&app.hooks.state_dir, slug);
        if mirror.can_configure(hook.as_ref())
            && hook.is_some_and(|state| matches!(state.event.as_str(), "SessionStart" | "Stop"))
        {
            Ok(())
        } else {
            Err("Poczekaj, aż agent skończy odpowiedź.".into())
        }
    };
    app.sessions.chat_tmux()?.submit_chat_command(&mirror.pane, &command, idle, |line| {
        mcp_confirmed(line, &name, enabled)
    })
}

/// Esc in the pane: Claude stops the running turn.
#[tauri::command]
pub fn mirror_interrupt(app: AppHandle, mirrors: State<Mirrors>, lock: State<crate::lock::Lock>, chat_id: String) -> Result<(), String> {
    crate::unlocked(&lock)?;
    let slug = slug_of(&chat_id)?;
    let (_, pane) = pane_of(&app, &mirrors, slug)?;
    app_state(&app).sessions.chat_tmux()?.interrupt_chat(&pane)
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
    let state = app_state(&app);
    let tmux = state.sessions.chat_tmux()?;
    if m.pane.agent != "claude" {
        // Codex, Gemini, Antigravity: the same visible prompt, once, and only
        // the one-time choice; a persistent choice stays in the terminal.
        let shown = m.dialog.lock().unwrap_or_else(|e| e.into_inner()).consume(&request_id).cloned().ok_or_else(expired)?;
        let key = shown.key(&m.pane.agent, allow).ok_or_else(|| -> String {
            tr!(
                "Ten wybór nie jest jednorazowy. Odpowiedz w Terminalu.",
                "This choice is not a one-time approval. Answer in Terminal."
            ).into()
        })?;
        return tmux.answer_chat_permission(&m.pane, key, |title, screen| {
            if dialog::Dialog::read(&m.pane.agent, title, screen).as_ref() == Some(&shown) { Ok(()) } else { Err(expired()) }
        });
    }
    // Consume this displayed consent once, also when a late answer is refused.
    let mut pending = m.asked.lock().unwrap_or_else(|e| e.into_inner());
    let shown = pending.take().ok_or_else(expired)?;
    let state = &state.hooks.state_dir;
    if !shown.matches(&request_id, read_hook_state(state, slug).as_ref()) {
        return Err(expired());
    }
    tmux.answer_chat_permission(&m.pane, if allow { "Enter" } else { "Escape" }, |_title, screen| {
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

    #[test]
    fn mcp_switch_targets_one_server_and_requires_a_result_for_that_server() {
        assert_eq!(mcp_command("docs-1", false).unwrap(), "/mcp disable docs-1");
        assert_eq!(mcp_command("docs-1", true).unwrap(), "/mcp enable docs-1");
        assert!(mcp_command("all", false).is_err());
        assert!(mcp_command("docs\n/exit", true).is_err());
        assert!(mcp_confirmed("⎿  Disabled MCP server \"docs-1\".", "docs-1", false));
        assert!(mcp_confirmed("MCP server docs-1 is now enabled.", "docs-1", true));
        assert!(mcp_confirmed("⎿  Turned off MCP server \"docs-1\"", "docs-1", false));
        assert!(mcp_confirmed("⎿  MCP server \"docs-1\" is already on", "docs-1", true));
        assert!(!mcp_confirmed("❯ /mcp disable docs-1", "docs-1", false));
        assert!(!mcp_confirmed("Disabled MCP server docs-12.", "docs-1", false));
        assert!(!mcp_confirmed("Failed to enable docs-1", "docs-1", true));
    }

    fn run(lines: &[Value]) -> Vec<ChatEvent> {
        let mut r = Replay::new(None);
        let text = lines.iter().map(|l| l.to_string()).collect::<Vec<_>>().join("\n");
        replay_history(&mut r, &text)
    }

    fn human(text: &str, uuid: &str) -> Value {
        serde_json::json!({"type":"user","uuid":uuid,"origin":{"kind":"human"},"message":{"role":"user","content":text},"sessionId":"s1"})
    }

    #[test]
    fn a_terminal_session_that_the_limit_stops_at_once_is_told_from_one_that_works() {
        let dir = tempfile::tempdir().unwrap();
        let transcript = dir.path().join("t.jsonl");
        let since = 1_798_023_000_000;
        let iso = |ms: i64| chrono::DateTime::from_timestamp_millis(ms).unwrap().to_rfc3339();
        let limit = |ms: i64| serde_json::json!({"type":"assistant","error":"rate_limit","isApiErrorMessage":true,"timestamp":iso(ms),
            "message":{"content":[{"type":"text","text":"You've hit your weekly limit · resets Dec 25 at 11pm"}]}});
        let says = serde_json::json!({"type":"assistant","message":{"content":[{"type":"text","text":"Czytam kod."}]}});
        let look = |event: &str, ts: i64, lines: &[Value]| {
            std::fs::write(&transcript, lines.iter().map(|l| format!("{l}\n")).collect::<String>()).unwrap();
            let state = serde_json::json!({"ts": ts / 1000, "payload": {"hook_event_name": event, "session_id": "s1", "transcript_path": transcript}});
            std::fs::write(dir.path().join("a.json"), state.to_string()).unwrap();
            first_words(dir.path(), "a", since)
        };
        assert_eq!(first_words(dir.path(), "a", since), FirstWords::None, "no hook has run yet");
        let task = human("Napraw VAT", "u1");
        assert_eq!(look("UserPromptSubmit", since + 1000, &[task.clone()]), FirstWords::None);
        let stopped = FirstWords::Limit { said: "You've hit your weekly limit · resets Dec 25 at 11pm".into(), at_ms: since + 2000 };
        assert_eq!(look("Stop", since + 2000, &[task.clone(), limit(since + 2000)]), stopped);
        assert_eq!(limit_said(dir.path(), "a").unwrap().1, since + 2000);
        assert_eq!(look("Stop", since + 2000, &[task.clone(), says.clone(), limit(since + 2000)]), FirstWords::Works, "it has begun");
        assert_eq!(look("PostToolUse", since + 2000, &[task.clone()]), FirstWords::Works);
        assert_eq!(look("Stop", since - 5000, &[task, limit(since - 5000)]), FirstWords::None, "left by an earlier session of this name");
    }

    #[test]
    fn line_review_waits_for_an_agent_prompt() {
        let working = HookState { event: "UserPromptSubmit".into(), ..HookState::default() };
        assert!(!review_prompt_available("claude", "", "", Some(&working)));
        assert!(!review_prompt_available("claude", "", "Do you want to proceed?\n❯ 1. Yes", None));
        let idle = HookState { event: "Stop".into(), ..HookState::default() };
        assert!(review_prompt_available("claude", "", "❯", Some(&idle)));
    }

    #[test]
    fn fresh_prompt_hook_blocks_configuration_before_transcript_arrives() {
        let mut replay = Replay::default();
        let mut out = Vec::new();
        replay.hook(&HookState { event: "UserPromptSubmit".into(), ts: 10, ..HookState::default() }, &mut out);
        assert!(replay.running);
        assert!(!out.iter().any(|e| matches!(e, ChatEvent::TurnStart)), "a hook must not invent an empty assistant turn");
        replay.hook(&HookState { event: "Stop".into(), ts: 11, ..HookState::default() }, &mut out);
        assert!(!replay.running);
        let assistant = serde_json::json!({"type":"assistant","timestamp":"2026-12-20T12:00:02.500Z","message":{"content":[],"stop_reason":"end_turn"}});
        replay.line(&assistant.to_string(), &mut |_| false, &mut out);
        replay.hook(&HookState { event: "UserPromptSubmit".into(), ts: 10, ..HookState::default() }, &mut out);
        assert!(!replay.running, "an old hook must not reopen an already finished transcript turn");
    }

    #[test]
    fn stale_stop_does_not_make_an_active_transcript_configurable() {
        let mut replay = Replay::default();
        let mut out = Vec::new();
        let line = serde_json::json!({"type":"user","timestamp":"2026-12-20T12:00:02.500Z","message":{"content":"work"}});
        replay.line(&line.to_string(), &mut |_| false, &mut out);
        replay.hook(&HookState { event: "Stop".into(), ts: 1, ..HookState::default() }, &mut out);
        assert!(replay.running);
    }

    #[test]
    fn a_choice_goes_in_while_claude_works_but_never_into_its_question() {
        let takes = |hook: Option<&HookState>, screen: &str| takes_choice("claude", hook, "", screen);
        let working = "❯ Run bash\n\n  Sleeping\n\n✳ Hatching… (3s)\n\n────────\n❯ \n────────\n  Haiku 5.5 | desk\n  esc to interrupt";
        let prompt = HookState { event: "PreToolUse".into(), ts: 1, ..HookState::default() };
        assert!(takes(Some(&prompt), working));
        assert!(takes(None, &working.replace("❯ \n", "❯ /effort high\n")));
        let permission = HookState { event: "PermissionRequest".into(), ts: 2, ..HookState::default() };
        assert!(!takes(Some(&permission), working));
        assert!(!takes(None, "Do you want to proceed?\n❯ 1. Yes\n  2. No"));
        let switch = "▔▔▔▔\n  Switch model?\n  Your next response will be slower\n\n  ❯ 1. Yes, switch to Sonnet 5.6\n    2. No, go back\n\n  enter to confirm · esc to cancel";
        assert!(!takes(None, switch));
        assert!(asks_about_model(switch));
        assert!(!asks_about_model(&switch.replace("  ❯ 1.", "    1.").replace("    2.", "  ❯ 2.")));
        assert!(!asks_about_model(working));
        assert!(is_choice("/model sonnet") && is_choice("/effort high") && !is_choice("/models") && !is_choice("zmień /model"));
    }

    #[test]
    fn configuration_guard_blocks_active_turns_and_fresh_hooks() {
        let m = Mirror { pane: ChatPane::default(), dialog: Mutex::default(), stop: AtomicBool::new(false), echoes: Mutex::default(), asked: Mutex::new(None), busy: AtomicBool::new(false), observed_hook: Mutex::new(None) };
        assert!(m.can_configure(None));
        m.busy.store(true, Ordering::Relaxed);
        assert!(!m.can_configure(None));
        m.busy.store(false, Ordering::Relaxed);
        let prompt = HookState { event: "UserPromptSubmit".into(), ts: 1, ..HookState::default() };
        assert!(!m.can_configure(Some(&prompt)));
        // An old prompt hook is not still busy after the transcript has ended.
        *m.observed_hook.lock().unwrap() = Some(prompt.clone());
        assert!(m.can_configure(Some(&prompt)));
        let permission = HookState { event: "PermissionRequest".into(), ts: 2, ..HookState::default() };
        assert!(!m.can_configure(Some(&permission)));
        m.stop.store(true, Ordering::Relaxed);
        assert!(!m.can_configure(None));
    }

    #[test]
    fn configuration_commands_report_terminal_values_without_a_model_turn() {
        let ev = run(&[
            human("/model sonnet", "model"),
            serde_json::json!({"type":"user","uuid":"effort","message":{"content":"<command-name>/effort</command-name><command-args>xhigh</command-args>"}}),
        ]);
        let settings: Vec<Value> = ev.iter().map(|e| serde_json::to_value(e).unwrap()).filter(|e| e["type"] == "configuration").collect();
        assert_eq!(settings.len(), 2);
        assert_eq!(settings[0]["model"], "sonnet");
        assert_eq!(settings[1]["effort"], "xhigh");
        assert!(!ev.iter().any(|e| matches!(e, ChatEvent::TurnStart)));
        assert!(matches!(ev.last(), Some(ChatEvent::TurnEnd { .. })));
    }

    #[test]
    fn assistant_model_and_hook_effort_are_observed_not_guessed() {
        let ev = run(&[serde_json::json!({"type":"assistant","message":{"model":"claude-opus-5-5","content":[],"stop_reason":"end_turn"}})]);
        assert!(ev.iter().any(|e| serde_json::to_value(e).unwrap()["model"] == "claude-opus-5-5"));
        let mut replay = Replay::default();
        let st = parse_hook_state(r#"{"ts":5,"payload":{"hook_event_name":"Stop","model":"claude-sonnet-5-5","effort":{"level":"max"}}}"#).unwrap();
        let mut out = Vec::new();
        replay.hook(&st, &mut out);
        assert!(out.iter().any(|e| { let e = serde_json::to_value(e).unwrap(); e["model"] == "claude-sonnet-5-5" && e["effort"] == "max" }));
    }

    #[test]
    fn old_hook_does_not_replace_a_newer_terminal_selection() {
        let mut replay = Replay::default();
        let mut out = Vec::new();
        let mut no = |_: &str| false;
        let line = serde_json::json!({"type":"user","timestamp":"2026-12-20T12:00:02.500Z","message":{"content":"<command-name>/effort</command-name><command-args>low</command-args>"}});
        replay.line(&line.to_string(), &mut no, &mut out);
        out.clear();
        let st = parse_hook_state(r#"{"ts":1797768001,"payload":{"hook_event_name":"Stop","effort":{"level":"max"}}}"#).unwrap();
        replay.hook(&st, &mut out);
        assert!(!out.iter().any(|e| serde_json::to_value(e).unwrap()["effort"] == "max"));
    }

    #[test]
    fn terminal_configuration_survives_history_trimming() {
        let mut lines = vec![human("/model sonnet", "model")];
        lines.extend((0..HISTORY_PROMPTS + 5).map(|i| human(&format!("p{i}"), &format!("u{i}"))));
        let ev = run(&lines);
        assert!(ev.iter().any(|e| serde_json::to_value(e).unwrap()["model"] == "sonnet"));
    }

    #[test]
    fn quota_tile_reports_documented_notice_but_not_prose_or_stale_session() {
        const SESSION: &str = "11111111-2222-4333-8444-555555555555";
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs();
        let notice = |kind: &str, session: &str, ts: u64| parse_hook_state(&serde_json::json!({
            "event": "Notification", "ts": ts, "payload": {
                "hook_event_name":"Notification", "notification_type":kind,
                "session_id":session, "message":"quota_auto_resume_stale / HTTP 429"
            }
        }).to_string()).unwrap();
        let mut replay = Replay::new(Some(SESSION.into()));
        let mut out = Vec::new();
        replay.hook(&notice("plugin_notification", SESSION, now), &mut out);
        replay.hook(&notice("quota_auto_resume_stale", "22222222-3333-4444-8555-666666666666", now), &mut out);
        replay.hook(&notice("quota_auto_resume_stale", SESSION, now.saturating_sub(600)), &mut out);
        replay.hook(&notice("quota_auto_resume_stale", SESSION, now.saturating_add(600)), &mut out);
        assert!(out.is_empty());
        for (kind, status) in [
            ("quota_auto_resume_disabled", "wait_ended"),
            ("quota_auto_resume_fired", "cli_resumed"),
            ("quota_auto_resume_stale", "reset_awaiting_user"),
        ] {
            replay.hook(&notice(kind, SESSION, now), &mut out);
            assert_eq!(out.drain(..).map(|event| serde_json::to_value(event).unwrap()).collect::<Vec<_>>(),
                [serde_json::json!({"type":"claude_quota","status":status})]);
        }
    }

    #[test]
    fn permission_approval_requires_the_one_time_choice_to_be_selected() {
        assert!(selected_permission_is_once("Do you want to proceed?\n❯ 1. Yes\n  2. Yes, always"));
        assert!(!selected_permission_is_once("Do you want to proceed?\n  1. Yes\n❯ 2. Yes, always"));
        assert!(!selected_permission_is_once("Do you want to proceed?\n  1. Yes\n  2. Yes, always"));
    }

    #[test]
    fn permission_snapshot_tracks_only_detailed_displayed_requests() {
        let mirror = Mirror { pane: ChatPane::default(), dialog: Mutex::default(), stop: AtomicBool::new(false), echoes: Mutex::default(), asked: Mutex::new(None), busy: AtomicBool::new(false), observed_hook: Mutex::new(None) };
        let request = || ChatEvent::PermissionRequest {
            id: "perm:read-1".into(), tool: "Read".into(), summary: "notes.txt".into(), cwd: None, always_rule: None, brake: Vec::new(),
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
        // The second one, without a text, ends the thought.
        assert_eq!(kinds, ["user", "start", "think", "think", "call", "result", "text", "usage", "end"]);
        assert!(matches!(&ev[8], ChatEvent::TurnEnd { session_id: Some(s), interrupted: false } if s == "s1"));
    }

    #[test]
    fn a_message_of_another_session_begins_an_answer_or_comes_in_the_middle_of_one() {
        // Shapes of real records of Claude 2.1.355.
        let origin = serde_json::json!({"kind":"peer","from":"uds:/tmp/cc-socks/1.sock","name":"Worker A","msg_id":"m","fromMode":"prompting","body":"Gotowe?"});
        let idle = serde_json::json!({"type":"user","uuid":"p1","isMeta":true,"origin":origin,"message":{"role":"user","content":"Another Claude session sent a message:\n<cross-session-message>…"}});
        let busy = serde_json::json!({"type":"attachment","uuid":"p2","attachment":{"type":"queued_command","commandMode":"prompt","isMeta":true,"origin":origin,"prompt":"<cross-session-message>…"}});
        let ev = run(&[idle, busy]);
        let message = ChatEvent::PeerMessage { from: "Worker A".into(), address: "uds:/tmp/cc-socks/1.sock".into(), text: "Gotowe?".into() };
        assert_eq!(ev, [ChatEvent::TurnStart, message.clone(), message]);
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
    fn a_command_claude_answers_by_itself_is_a_finished_turn_with_its_output() {
        let command = |name: &str, id: &str| serde_json::json!({"type":"user","uuid":id,"message":{"content":format!("<command-name>/{name}</command-name>\n<command-message>{name}</command-message>\n<command-args></command-args>")}});
        let ev = run(&[
            command("cost", "c1"),
            serde_json::json!({"type":"system","subtype":"local_command","uuid":"o1","content":"<local-command-stdout>\u{1b}[1mSession\u{1b}[22m 52%\nWeek 24%</local-command-stdout>"}),
            // The output of a command that ran beside the agent's work does not end that work.
            human("napraw testy", "u1"),
            serde_json::json!({"type":"user","uuid":"o2","message":{"content":"<local-command-stdout>later</local-command-stdout>"}}),
            serde_json::json!({"type":"assistant","uuid":"a1","message":{"content":[{"type":"text","text":"Gotowe."}],"stop_reason":"end_turn"}}),
            // Closing the program is not a part of the conversation.
            command("exit", "c2"),
            serde_json::json!({"type":"user","uuid":"o3","message":{"content":"<local-command-stdout>See ya!</local-command-stdout>"}}),
        ]);
        let end = || ChatEvent::TurnEnd { session_id: Some("s1".into()), interrupted: false };
        assert_eq!(ev.iter().map(|e| serde_json::to_value(e).unwrap()).collect::<Vec<_>>(), [
            ChatEvent::UserMessage { text: "/cost".into() }, ChatEvent::TurnStart,
            ChatEvent::TextDelta { text: "Session 52%  \nWeek 24%".into() }, ChatEvent::TurnEnd { session_id: None, interrupted: false },
            ChatEvent::UserMessage { text: "napraw testy".into() }, ChatEvent::TurnStart, ChatEvent::TextDelta { text: "Gotowe.".into() }, end(),
        ].iter().map(|e| serde_json::to_value(e).unwrap()).collect::<Vec<_>>());

        // A skill is typed the same way, but the agent works on it.
        let mut skill = command("code-review", "c3");
        skill["origin"] = serde_json::json!({"kind":"human"});
        let ev = run(&[skill]);
        assert!(matches!(ev.as_slice(), [ChatEvent::UserMessage { text }, ChatEvent::TurnStart] if text == "/code-review"), "{ev:?}");
    }

    #[test]
    fn a_condensed_conversation_is_marked_where_it_happened_and_keeps_its_summary_hidden() {
        let ev = run(&[
            human("długie zadanie", "u1"),
            serde_json::json!({"type":"system","subtype":"compact_boundary","uuid":"b1","content":"Conversation compacted","compactMetadata":{"trigger":"auto","preTokens":967000,"postTokens":21000}}),
            serde_json::json!({"type":"user","uuid":"m1","isCompactSummary":true,"message":{"content":"Only for the model."}}),
            serde_json::json!({"type":"assistant","uuid":"a1","message":{"model":"<synthetic>","content":[{"type":"text","text":"Dalej."}],"stop_reason":"end_turn","usage":{"input_tokens":0,"output_tokens":0}}}),
        ]);
        assert_eq!(serde_json::to_value(&ev[2]).unwrap(), serde_json::json!({"type":"compaction","state":"done","before":967000,"after":21000}));
        assert!(!ev.iter().any(|e| matches!(e, ChatEvent::Usage { .. })), "words of the program itself use nothing");
        assert_eq!(ev.len(), 5, "{ev:?}");
    }

    /// Lines of Claude 2.1.354. What the person writes while it works is never a "user" line.
    #[test]
    fn a_message_written_during_the_work_stands_where_claude_read_it() {
        let queued = |mode: &str, origin: &str, text: &str| serde_json::json!({"type":"attachment","uuid":text,"attachment":{"type":"queued_command","commandMode":mode,"origin":{"kind":origin},"prompt":text}});
        let ev = run(&[
            human("napraw testy", "u1"),
            serde_json::json!({"type":"assistant","uuid":"a1","message":{"content":[{"type":"text","text":"Patrzę."}],"stop_reason":"tool_use"}}),
            queued("prompt", "human", "tylko te od czatu"),
            queued("prompt", "peer", "a message of another session"),
            queued("task-notification", "task-notification", "<task-notification>\n<status>completed</status>\n</task-notification>"),
            serde_json::json!({"type":"assistant","uuid":"a2","message":{"content":[{"type":"text","text":"Gotowe."}],"stop_reason":"end_turn"}}),
        ]);
        assert!(matches!(ev.as_slice(), [
            ChatEvent::UserMessage { .. }, ChatEvent::TurnStart, ChatEvent::TextDelta { .. }, ChatEvent::TurnEnd { interrupted: false, .. },
            ChatEvent::UserMessage { text }, ChatEvent::TurnStart, ChatEvent::TextDelta { .. }, ChatEvent::TurnEnd { .. },
        ] if text == "tylko te od czatu"), "{ev:?}");
    }

    #[test]
    fn an_agent_beside_the_conversation_ends_with_the_note_about_it() {
        let note = |status: &str| format!("<task-notification>\n<task-id>x</task-id>\n<tool-use-id>t1</tool-use-id>\n{status}<summary>Agent \"Notes\"</summary>\n<result>The note is ready.</result>\n</task-notification>");
        let from_task = |id: &str, text: String| serde_json::json!({"type":"user","uuid":id,"origin":{"kind":"task-notification"},"message":{"content":text}});
        let ev = run(&[
            human("notatka", "u1"),
            serde_json::json!({"type":"assistant","uuid":"a1","message":{"content":[{"type":"tool_use","id":"t1","name":"Agent","input":{"prompt":"Write it","subagent_type":"Explore"}}],"stop_reason":"tool_use"}}),
            serde_json::json!({"type":"user","uuid":"r1","toolUseResult":{"isAsync":true,"agentId":"x"},"message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"Async agent launched."}]}}),
            serde_json::json!({"type":"assistant","uuid":"a2","message":{"content":[{"type":"text","text":"Pracuje."}],"stop_reason":"end_turn"}}),
            from_task("n1", note("")),
            from_task("n2", note("<status>completed</status>\n")),
            from_task("n3", note("<status>completed</status>\n")),
        ]);
        let end = ev.iter().position(|e| matches!(e, ChatEvent::TurnEnd { .. })).unwrap();
        assert!(ev[..end].iter().any(|e| matches!(e, ChatEvent::ToolResult { output, .. } if output.is_empty())), "{ev:?}");
        assert!(matches!(&ev[end + 1..], [ChatEvent::SubagentText { text, .. }, ChatEvent::SubagentEnd { parent_tool_id, .. }]
            if text == "The note is ready." && parent_tool_id == "t1"), "{ev:?}");
    }

    /// The transcript tells what Edit did beside its answer.
    #[test]
    fn a_step_read_back_tells_its_change_and_an_approval_shows_all_of_it() {
        let long = "x".repeat(20_000);
        let mut r = Replay::new(None);
        let (mut out, mut no) = (Vec::new(), |_: &str| false);
        for line in [
            human("zmień", "u1"),
            serde_json::json!({"type":"assistant","uuid":"a1","message":{"content":[{"type":"tool_use","id":"t1","name":"Edit","input":{"file_path":"/app/a.ts","old_string":"a","new_string":long}}],"stop_reason":"tool_use"}}),
        ] {
            r.line(&line.to_string(), &mut no, &mut out);
        }
        assert!(matches!(out.last(), Some(ChatEvent::ToolCall { changes, input, .. }) if changes[0].added == 1 && input.len() < 10_000), "{out:?}");
        out.clear();
        r.hook(&HookState { event: "PermissionRequest".into(), tool_name: Some("Edit".into()), ..HookState::default() }, &mut out);
        assert!(matches!(&out[0], ChatEvent::PermissionRequest { summary, .. } if summary.contains(&long)), "never shortened: the person agrees to it");
        r.line(&serde_json::json!({"type":"user","uuid":"r1","toolUseResult":{"filePath":"/app/a.ts","structuredPatch":[{"oldStart":5,"oldLines":1,"newStart":5,"newLines":1,"lines":["-a","+b"]}]},
            "message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"updated"}]}}).to_string(), &mut no, &mut out);
        assert!(matches!(out.last(), Some(ChatEvent::ToolResult { changes, .. }) if changes[0].hunks[0].old == 5), "{out:?}");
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

    #[test]
    fn adaptive_poll_stays_fast_when_active_and_backs_off_when_idle() {
        let mut streak = 0;
        assert_eq!(next_poll(true, &mut streak), POLL);
        assert_eq!(streak, 0);
        for _ in 0..8 {
            assert_eq!(next_poll(false, &mut streak), POLL);
        }
        assert_eq!(next_poll(false, &mut streak), Duration::from_millis(500));
        for _ in 0..8 {
            let _ = next_poll(false, &mut streak);
        }
        assert_eq!(next_poll(false, &mut streak), Duration::from_millis(1000));
        for _ in 0..10 {
            let _ = next_poll(false, &mut streak);
        }
        assert_eq!(next_poll(false, &mut streak), POLL_IDLE_MAX);
        // Any activity snaps immediately back to 250 ms.
        assert_eq!(next_poll(true, &mut streak), POLL);
        assert_eq!(streak, 0);
    }
}
