//! What a session does right now, for a workflow that waits for its turn to end.
//! Claude says it through Desk's hooks; the others through the conversation file
//! that belongs to exactly this launch, or, before there is one, through the screen.
use super::{HookState, dialog, files, normalized, read_hook_state, read_new, shows_permission_dialog, stream, tail};
use crate::chat::ChatEvent;
use crate::flow::run::{Turn, TurnState};
use crate::hooks::{State, state_for};
use crate::tmux::{ChatLook, ChatPane, Tmux};
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

mod topic;

/// A working agent counts seconds on its screen. One that has not moved for this
/// long, with its input free, was interrupted, or its last hook got lost.
const STILL_MS: i64 = 30_000;
/// How often to look for the conversation file until it is there.
const SEARCH_MS: i64 = 4_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Screen {
    /// The input field is on the screen. `empty`: nobody has typed anything there.
    Ready { empty: bool },
    /// It asks whether to trust the folder.
    Trust,
    Bypass,
    /// Still coming up, or a question or a menu covers the input field.
    Busy,
}

pub(crate) fn screen(agent: &str, look: &ChatLook) -> Screen {
    fn strip_mark<'a>(agent: &str, row: &'a str) -> Option<&'a str> {
        match agent {
            "claude" => row.strip_prefix('❯').or_else(|| row.strip_prefix('>')),
            "codex" => row.strip_prefix('›'),
            _ => row.strip_prefix('>'),
        }
    }
    let rows: Vec<&str> = look.screen.lines().collect();
    let rule = |row: &str| row.trim().starts_with("────────");
    let field = rows.iter().enumerate().rev().find_map(|(i, row)| {
        let typed = strip_mark(agent, row.trim_start())?.trim();
        // A menu marks its choice the same way: "› 1. Update now".
        let menu = typed.split_once('.').is_some_and(|(n, _)| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()));
        let framed = i > 0 && rule(rows[i - 1]);
        // Codex also draws its field without a frame. Gemini's own CLI names it.
        (!menu && (framed || agent == "codex" || typed.contains("Type your message"))).then(|| (i, row.chars().take_while(|c| c.is_whitespace()).count()))
    });
    if let Some((row, indent)) = field {
        return Screen::Ready { empty: look.row == row && look.col <= indent + 2 };
    }
    let text = look.screen.to_lowercase();
    let declines = ["no, exit", "no, quit", "don’t trust", "don't trust"].iter().any(|no| text.contains(no));
    if agent == "claude" && text.contains("bypass permissions mode")
        && (text.contains("yes, i accept") || text.contains("yes, proceed")) && declines
    {
        Screen::Bypass
    } else if declines && ["trust this folder?", "trust this repository?", "do you trust the "].iter().any(|q| text.contains(q)) {
        Screen::Trust
    } else {
        Screen::Busy
    }
}

/// What a trust dialog asks about, with the folder: everything above the choices, without
/// spaces, because the agent may wrap a long folder anew. Claude names the folder under
/// the heading, the others above it.
pub(crate) fn trust_question(agent: &str, text: &str) -> String {
    let choice = |row: &str| ["Yes, ", "No, "].iter().any(|c| {
        let row = row.trim_start().trim_start_matches(['❯', '›', '>']).trim_start();
        row.strip_prefix("1. ").or_else(|| row.strip_prefix("2. ")).unwrap_or(row).starts_with(c)
    });
    text.lines().skip_while(|row| agent == "claude" && !trust_heading(row)).take_while(|row| !choice(row))
        .flat_map(str::split_whitespace).collect()
}

fn trust_heading(row: &str) -> bool {
    matches!(row.trim(),
        "Trust this folder?" | "Trust this repository?" | "Do you trust the contents of this project?"
        | "Do you trust the files in this folder?" | "Do you trust the contents of this directory?")
}

/// One key towards "yes", only for a trust dialog with two unambiguous choices.
pub(crate) fn trust_key(agent: &str, text: &str) -> Option<&'static str> {
    let look = ChatLook { screen: text.into(), ..Default::default() };
    if !matches!(agent, "claude" | "antigravity" | "codex") || screen(agent, &look) != Screen::Trust {
        return None;
    }
    let mut rows = text.lines();
    rows.find(|row| trust_heading(row))?;
    let mut choices = rows.enumerate().filter_map(|(i, row)| {
        let row = row.trim();
        let (selected, rest) = match agent {
            "claude" => row.strip_prefix('❯').or_else(|| row.strip_prefix('>')).map_or((false, row), |r| (true, r)),
            "codex" => row.strip_prefix('›').or_else(|| row.strip_prefix('>')).map_or((false, row), |r| (true, r)),
            _ => row.strip_prefix('>').map_or((false, row), |r| (true, r)),
        };
        let row = rest.trim_start();
        let label = row.strip_prefix("1. ").or_else(|| row.strip_prefix("2. ")).unwrap_or(row);
        let yes = match (agent, label) {
            ("codex", "Yes, continue") => true,
            ("codex", "No, quit") => false,
            ("claude" | "antigravity", "Yes, I trust this folder" | "Yes, I trust this repository") => true,
            ("claude" | "antigravity", "No, exit") => false,
            _ => return None,
        };
        Some((i, selected, yes))
    });
    let (first, second) = (choices.next()?, choices.next()?);
    if choices.next().is_some() || second.0 != first.0 + 1 || first.2 == second.2 {
        return None;
    }
    match (first.1, second.1) {
        (true, false) => Some(if first.2 { "Enter" } else { "Down" }),
        (false, true) => Some(if second.2 { "Enter" } else { "Up" }),
        _ => None,
    }
}

/// The screen without what Claude draws under its input field: the status line is the
/// owner's own program, and a clock in it would look like work.
fn above_status(screen: &str) -> &str {
    let rows: Vec<(usize, &str)> = screen.split_inclusive('\n').scan(0, |at, row| Some((std::mem::replace(at, *at + row.len()), row))).collect();
    let rules: Vec<usize> = (0..rows.len()).filter(|i| rows[*i].1.trim().starts_with("────────")).collect();
    match rules[..] {
        [.., top, bottom] if rows[top + 1].1.trim_start().starts_with(['❯', '>']) => &screen[..rows[bottom].0],
        _ => screen,
    }
}

/// The line every agent shows only while it works, near the input field.
fn says_working(screen: &str) -> bool {
    screen.lines().rev().filter(|l| !l.trim().is_empty()).take(12).any(|l| {
        let l = l.to_lowercase();
        l.contains("esc to interrupt") || l.contains("esc to cancel")
    })
}

/// An error about a used-up limit near the input field; the same words in the prompt are none.
fn says_spent(screen: &str, prompt: &str) -> bool {
    let prompt = normalized(prompt);
    screen.lines().rev().filter(|l| !l.trim().is_empty()).take(12).any(|l| {
        let words = l.to_lowercase();
        let error = ["exhausted your quota", "quota reached", "usage limit reached", "resource_exhausted"];
        error.iter().any(|e| words.contains(e)) && !prompt.contains(&normalized(l))
    })
}

/// Codex names the reason at the end of the turn.
fn codex_spent(line: &str) -> bool {
    line.contains("usage_limit_exceeded")
        && serde_json::from_str::<serde_json::Value>(line).is_ok_and(|v| {
            let p = &v["payload"];
            v["type"] == "event_msg" && [&p["error"]["codex_error_info"], &p["codex_error_info"]].iter().any(|i| **i == "usage_limit_exceeded")
        })
}

/// The conversation file of this launch, read as it grows.
struct Log {
    file: files::Transcript,
    stream: stream::Stream,
    pos: u64,
    partial: String,
    stamp: Option<(u64, Option<SystemTime>)>,
    running: bool,
    /// Rebuilt from the transcript, including turns before Desk restarted.
    topic: topic::Topic,
    /// The last message to the agent.
    prompt: String,
    /// What the agent has written since then.
    answer: String,
    /// The turn ended on the limit of the account.
    limit: bool,
}

impl Log {
    fn new(file: files::Transcript) -> Self {
        let stream = stream::Stream::new(file.id.clone());
        Self { file, stream, pos: 0, partial: String::new(), stamp: None, running: false, topic: topic::Topic::default(), prompt: String::new(), answer: String::new(), limit: false }
    }

    fn read(&mut self, agent: &str) {
        let mut out = Vec::new();
        let mut spent = false;
        let mut echo = |_: &str| false;
        if self.file.path.extension().is_some_and(|e| e == "json") {
            let stamp = std::fs::metadata(&self.file.path).ok().map(|m| (m.len(), m.modified().ok()));
            if stamp.is_some() && stamp != self.stamp {
                self.stamp = stamp;
                let text = std::fs::read_to_string(&self.file.path).unwrap_or_default();
                self.stream.document(agent, &text, &mut echo, &mut out);
            }
        } else {
            for line in read_new(&self.file.path, &mut self.pos, &mut self.partial) {
                let before = out.len();
                self.stream.line(agent, &line, &mut echo, &mut out);
                // A later message to the agent starts a turn of its own.
                spent &= !out[before..].iter().any(|e| matches!(e, ChatEvent::UserMessage { .. }));
                spent |= agent == "codex" && codex_spent(&line);
            }
        }
        for e in out {
            match e {
                ChatEvent::TurnStart => self.running = true,
                ChatEvent::TurnEnd { .. } => self.running = false,
                ChatEvent::UserMessage { text } => {
                    let (own, _) = crate::conversations::clean_owner_message(&text);
                    self.topic.update(&own, &self.answer);
                    (self.prompt, self.limit) = (text, false);
                    self.answer.clear();
                }
                ChatEvent::TextDelta { text } => {
                    if !self.answer.is_empty() {
                        self.answer.push_str("\n\n");
                    }
                    self.answer.push_str(&text);
                }
                _ => {}
            }
        }
        self.limit |= spent;
    }
}

/// The end of a Claude conversation, read again when it has grown.
#[derive(Default)]
struct End {
    file: PathBuf,
    len: u64,
    /// What came before Desk's last prompt says nothing about the turn after it.
    since: u64,
    looked_ms: i64,
    tail: tail::Tail,
}

impl End {
    fn look(&mut self, file: &Path, now_ms: i64) {
        if self.file != file {
            *self = Self { file: file.into(), ..Self::default() };
        }
        let len = std::fs::metadata(file).map_or(0, |m| m.len());
        if len != self.len && now_ms - self.looked_ms >= SEARCH_MS {
            (self.len, self.looked_ms) = (len, now_ms);
            let woke = self.tail.woke;
            self.tail = tail::read(file, self.since, tail::END).unwrap_or_default();
            // The same turn, only so long that its beginning was not read any more.
            self.tail.woke |= woke && self.tail.prompt.is_empty() && !self.tail.limit;
        }
    }
}

/// One session a workflow opened, watched until it is closed.
pub(crate) struct Watch {
    slug: String,
    pane: Option<ChatPane>,
    /// The agent itself was seen running in the pane.
    ran: bool,
    ready: bool,
    asks_trust: Option<&'static str>,
    at_trust: bool,
    missing: u32,
    log: Option<Log>,
    end: End,
    /// The answer that was taken last.
    taken: String,
    searched_ms: i64,
    mark: u64,
    moved_ms: i64,
    state: TurnState,
}

impl Watch {
    pub fn new(slug: String) -> Self {
        Self {
            slug,
            pane: None,
            ran: false,
            ready: false,
            asks_trust: None,
            at_trust: false,
            missing: 0,
            log: None,
            end: End::default(),
            taken: String::new(),
            searched_ms: 0,
            mark: 0,
            moved_ms: 0,
            state: TurnState::Starting,
        }
    }

    /// The pane this session was first seen in.
    pub fn pane(&self) -> Option<&ChatPane> {
        self.pane.as_ref()
    }

    pub(crate) fn transcript(&self) -> Option<&Path> {
        self.log.as_ref().map(|log| log.file.path.as_path())
            .or_else(|| (!self.end.file.as_os_str().is_empty()).then_some(self.end.file.as_path()))
    }

    /// The key suggested by the last look, only before the session's first input field.
    pub fn asks_trust(&self) -> Option<&'static str> {
        self.asks_trust
    }

    /// The agent asked in the last look whether to trust the folder, also where Desk knows no key for the answer.
    pub fn at_trust(&self) -> bool {
        self.at_trust
    }

    /// What the agent has written since the last message to it.
    pub fn said(&self) -> &str {
        self.log.as_ref().map_or(&self.end.tail.answer, |l| &l.answer)
    }

    /// Current subject, empty while its file is not known. Claude names its own.
    pub fn asked(&self) -> &str {
        self.log.as_ref().map_or("", |l| &l.topic.title)
    }

    /// What `said` gives, once the turn has ended, and only once.
    pub fn take_answer(&mut self) -> Option<String> {
        if self.log.as_ref().is_some_and(|l| l.running) || self.said().is_empty() || self.said() == self.taken {
            return None;
        }
        self.taken = self.said().to_string();
        Some(self.taken.clone())
    }

    /// Desk has just typed a prompt: whatever was written before is no answer to it.
    pub fn sent(&mut self) {
        self.taken.clear();
        if let Some(log) = &mut self.log {
            log.answer.clear();
            log.limit = false;
        }
        self.end.since = std::fs::metadata(&self.end.file).map_or(0, |m| m.len());
        (self.end.len, self.end.tail) = (self.end.since, tail::Tail::default());
    }

    /// Is `text` the last message in the conversation? `None`: the conversation is not known.
    pub fn heard(&self, text: &str) -> Option<bool> {
        let prompt = match &self.log {
            Some(log) => log.prompt.clone(),
            None => tail::read(&self.end.file, 0, tail::LONG)?.prompt,
        };
        Some(normalized(&prompt).contains(&normalized(text)))
    }

    pub fn poll(&mut self, tmux: &Tmux, home: &Path, state_dir: &Path, now_ms: i64) -> Turn {
        let hook = read_hook_state(state_dir, &self.slug);
        let look = match &self.pane {
            Some(p) => tmux.chat_look(p),
            None => tmux.chat_pane(&self.slug, home).and_then(|p| tmux.chat_look(self.pane.insert(p))),
        };
        self.see(look.ok(), hook, now_ms)
    }

    fn see(&mut self, look: Option<ChatLook>, hook: Option<HookState>, now_ms: i64) -> Turn {
        match (look, self.pane.clone()) {
            (Some(look), Some(pane)) if look.runs || !self.ran => {
                (self.missing, self.ran) = (0, self.ran || look.runs);
                self.state = self.judge(&pane, &look, hook, now_ms);
            }
            // tmux may fail once; twice in a row the session is closed.
            _ => {
                self.missing += 1;
                if self.missing >= 2 {
                    self.state = TurnState::Gone;
                    self.asks_trust = None;
                }
            }
        }
        Turn { state: self.state, mark: self.mark }
    }

    fn judge(&mut self, pane: &ChatPane, look: &ChatLook, hook: Option<HookState>, now_ms: i64) -> TurnState {
        // The state file may be left by an earlier session of the same name.
        let hook = hook.filter(|h| h.ts as i64 >= pane.created);
        if pane.agent != "claude" {
            self.follow(pane, look, hook.as_ref(), now_ms);
        } else if let Some(file) = hook.as_ref().and_then(|h| h.transcript.as_ref()) {
            self.end.look(file, now_ms);
        }
        let mut sum = std::hash::DefaultHasher::new();
        let shown = if pane.agent == "claude" { above_status(&look.screen) } else { &look.screen };
        (shown, hook.as_ref().map(|h| (h.ts, &h.event)), self.log.as_ref().map(|l| (l.pos, l.stamp))).hash(&mut sum);
        if self.mark != sum.finish() {
            (self.mark, self.moved_ms) = (sum.finish(), now_ms);
        }

        let field = screen(&pane.agent, look);
        // Work has begun before: a question covers the field now, after Desk was opened again.
        let begun = match &self.log {
            Some(l) => !l.prompt.is_empty(),
            None => pane.agent == "claude" && hook.as_ref().is_some_and(|h| !matches!(h.event.as_str(), "SessionStart" | "SessionEnd")),
        };
        self.ready |= begun || matches!(field, Screen::Ready { .. });
        self.asks_trust = None;
        self.at_trust = !self.ready && matches!(field, Screen::Trust | Screen::Bypass);
        if !self.ready {
            if field == Screen::Trust && look.runs {
                self.asks_trust = trust_key(&pane.agent, &look.screen);
            }
            return if matches!(field, Screen::Trust | Screen::Bypass) { TurnState::Approval } else { TurnState::Starting };
        }
        let state = if pane.agent == "claude" { self.claude(look, hook.as_ref()) } else { self.other(pane, look) };
        let still = now_ms - self.moved_ms >= STILL_MS && matches!(field, Screen::Ready { .. }) && !says_working(&look.screen);
        let state = if state == TurnState::Working && still { TurnState::Idle } else { state };
        match state {
            TurnState::Approval => state,
            _ if self.out_of_limit(pane, look, state) => TurnState::Limit,
            TurnState::Working if self.end.tail.woke => TurnState::Woke,
            _ => state,
        }
    }

    /// The turn broke off because the account has used up its limit.
    fn out_of_limit(&self, pane: &ChatPane, look: &ChatLook, state: TurnState) -> bool {
        let Some(log) = &self.log else { return self.end.tail.limit };
        // Google's agents say it only on the screen, in place of an answer.
        let silent = matches!(pane.agent.as_str(), "gemini" | "antigravity") && state == TurnState::Idle && !log.prompt.is_empty() && log.answer.is_empty();
        log.limit || silent && says_spent(&look.screen, &log.prompt)
    }

    fn claude(&self, look: &ChatLook, hook: Option<&HookState>) -> TurnState {
        let Some(h) = hook else {
            return if says_working(&look.screen) { TurnState::Working } else { TurnState::Idle };
        };
        // Told in the same way as a question, but nobody is asked for anything.
        match h.notification_type.as_deref() {
            Some("quota_auto_resume_fired") => return TurnState::Working,
            Some("quota_auto_resume_stale" | "quota_auto_resume_disabled") => return TurnState::Idle,
            _ => {}
        }
        match state_for(&h.event, h.notification_type.as_deref()) {
            // Answered: the tool runs now, and the next hook comes only after it.
            Some(State::Waiting) if h.is_permission() && !shows_permission_dialog(&look.screen) => TurnState::Working,
            Some(State::Waiting) => TurnState::Approval,
            // Shortening a long conversation starts a new one in the middle of the turn.
            Some(State::Idle) if h.event == "SessionStart" && self.state == TurnState::Working => TurnState::Working,
            Some(State::Idle) => TurnState::Idle,
            // /clear, or the agent is just closing: the pane tells which.
            Some(State::Exited) => self.state,
            Some(State::Working) | None => TurnState::Working,
        }
    }

    fn other(&self, pane: &ChatPane, look: &ChatLook) -> TurnState {
        if dialog::Dialog::read(&pane.agent, &look.title, &look.screen).is_some() {
            return TurnState::Approval;
        }
        let working = self.log.as_ref().map_or_else(|| says_working(&look.screen), |l| l.running);
        if working { TurnState::Working } else { TurnState::Idle }
    }

    /// Finds the conversation file of this launch, never a guess, and reads what is new in it.
    fn follow(&mut self, pane: &ChatPane, look: &ChatLook, hook: Option<&HookState>, now_ms: i64) {
        let selector = files::Selector::for_pane(pane, &look.title, hook);
        let other = self.log.as_ref().is_some_and(|l| matches!(&selector, files::Selector::Id(id) if !l.file.id.starts_with(id.as_str())));
        if (self.log.is_none() || other) && now_ms - self.searched_ms >= SEARCH_MS {
            self.searched_ms = now_ms;
            if let Ok(Some(file)) = files::find(pane, &selector) {
                self.log = Some(Log::new(file));
            }
        }
        if let Some(log) = &mut self.log {
            log.read(&pane.agent);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};
    use std::path::PathBuf;

    // Screens of real sessions (22.12.2026), without the folder names.
    const RULE: &str = "────────────────────────────────────────────────────────────";
    const CLAUDE_TRUST: &str = " Trust this folder?\n /tmp/pusty\n Files here can run code without asking. Learn more\n\n ❯ No, exit\n   Yes, I trust this folder\n\n enter to confirm · esc to cancel";
    const CODEX_UPDATE: &str = "  Update available · 0.177.1 → 0.179.0\n\n  Release notes: https://github.com/openai/codex/releases/latest\n\n› 1. Update now (runs `npm install -g @openai/codex`)\n  2. Skip\n  3. Skip until next version\n\n  enter continue · esc skip";
    const AGY_TRUST: &str = "Accessing workspace:\n/tmp/pusty\n\nDo you trust the contents of this project?\n\nAntigravity CLI requires permission to read, edit, and execute files here.\n\n> Yes, I trust this folder\n  No, exit\n\n  ↑/↓ Navigate · enter Confirm";
    const GEMINI_TRUST: &str = " │ Do you trust the files in this folder?          │\n │ ● 1. Trust folder (empty)                       │\n │   2. Trust parent folder (screens)              │\n │   3. Don't trust                                │";

    fn claude_idle() -> String {
        format!(
            " ▐▛███▛█   Claude Code v2.1.354\n  ~/projekt\n\n{RULE}\n❯\u{a0}Try \"how do I log an error?\"\n{RULE}\n  Opus 5.6 | projekt | main\n  ⏵⏵ auto mode on (shift+tab to cycle)"
        )
    }

    fn codex_idle() -> String {
        format!("{RULE}\n› Ask Codex to do anything\n{RULE}\n  GPT-6.3-Astra low · ~/projekt\n  ← for agents · ? for shortcuts")
    }

    fn agy_idle() -> String {
        format!("{RULE}\n>\n{RULE}\n? for shortcuts                  auto · Gemini Neon · xhigh")
    }

    fn look(text: &str) -> ChatLook {
        // The cursor stands where the first line with an input mark begins.
        let row = text.lines().position(|l| l.starts_with(['❯', '›', '>'])).unwrap_or(0);
        ChatLook { title: String::new(), screen: text.into(), row, col: 2, runs: true }
    }

    fn hook(event: &str, ts: u64) -> Option<HookState> {
        Some(HookState { event: event.into(), ts, ..Default::default() })
    }

    const CREATED: i64 = 1_000;

    fn watch(agent: &str) -> Watch {
        let mut w = Watch::new("s".into());
        w.pane = Some(ChatPane { agent: agent.into(), created: CREATED, ..Default::default() });
        w
    }

    /// Two seconds pass and the session is looked at again.
    struct Eye {
        w: Watch,
        now: i64,
    }

    impl Eye {
        fn new(agent: &str) -> Self {
            Self { w: watch(agent), now: CREATED * 1000 }
        }
        fn see(&mut self, text: &str, hook: Option<HookState>) -> TurnState {
            self.now += 2000;
            self.w.see(Some(look(text)), hook, self.now).state
        }
    }

    #[test]
    fn the_input_field_is_found_on_real_screens() {
        assert_eq!(screen("claude", &look(&claude_idle())), Screen::Ready { empty: true });
        assert_eq!(screen("codex", &look(&codex_idle())), Screen::Ready { empty: true });
        assert_eq!(screen("antigravity", &look(&agy_idle())), Screen::Ready { empty: true });
        assert_eq!(screen("claude", &look("$ claude")), Screen::Busy);
    }

    #[test]
    fn a_half_written_message_of_the_owner_is_noticed() {
        let mut l = look(&claude_idle().replace("Try \"how do I log an error?\"", "poczekaj chwil"));
        l.col = 16;
        assert_eq!(screen("claude", &l), Screen::Ready { empty: false });
        // The second line of a longer message.
        let two = format!("{RULE}\n❯ pierwsza linia\n  druga\n{RULE}\n  stopka");
        let l = ChatLook { row: 2, col: 2, ..look(&two) };
        assert_eq!(screen("claude", &l), Screen::Ready { empty: false });
    }

    #[test]
    fn the_trust_question_is_recognised() {
        assert_eq!(screen("claude", &look(CLAUDE_TRUST)), Screen::Trust);
        assert_eq!(screen("antigravity", &look(AGY_TRUST)), Screen::Trust);
        assert_eq!(screen("gemini", &look(GEMINI_TRUST)), Screen::Trust);
        assert_eq!(screen("codex", &look("Do you trust the contents of this directory?\n› 1. Yes, continue\n  2. No, quit")), Screen::Trust);
    }

    /// An agent may print the same words while it works on something about them.
    #[test]
    fn the_trust_question_in_a_conversation_does_not_cover_the_input_field() {
        for (agent, idle) in [("claude", claude_idle()), ("codex", codex_idle()), ("antigravity", agy_idle())] {
            let text = format!("⏺ The dialog asks \"Do you trust the files in this folder?\" and offers \"No, exit\".\n\n{idle}");
            assert_eq!(screen(agent, &look(&text)), Screen::Ready { empty: true }, "{agent}");
        }
    }

    #[test]
    fn yes_to_the_trust_question_takes_one_key_at_a_time() {
        assert_eq!(trust_key("claude", CLAUDE_TRUST), Some("Down"));
        let moved = CLAUDE_TRUST.replace("❯ No, exit", "  No, exit").replace("  Yes, I trust", "❯ Yes, I trust");
        assert_eq!(trust_key("claude", &moved), Some("Enter"));
        let repository = CLAUDE_TRUST.replace("folder", "repository").replace("No, exit", "1. No, exit")
            .replace("Yes, I trust", "2. Yes, I trust");
        assert_eq!(trust_key("claude", &repository), Some("Down"));
        let ascii_claude = CLAUDE_TRUST.replace('❯', ">").replace("folder", "repository");
        assert_eq!(trust_key("claude", &ascii_claude), Some("Down"));
        assert_eq!(trust_key("codex", "Do you trust the contents of this directory?\n› 1. Yes, continue\n  2. No, quit"), Some("Enter"));
        assert_eq!(trust_key("codex", "Do you trust the contents of this directory?\n  1. Yes, continue\n› 2. No, quit"), Some("Up"));
        assert_eq!(trust_key("antigravity", AGY_TRUST), Some("Enter"));
        let moved = AGY_TRUST.replace("> Yes", "  Yes").replace("  No, exit", "> No, exit");
        assert_eq!(trust_key("antigravity", &moved), Some("Up"));
        assert_eq!(trust_key("gemini", GEMINI_TRUST), None);
        assert_eq!(trust_key("claude", &claude_idle()), None);
        assert_eq!(trust_key("claude", "Yes, I trust this folder\n❯ "), None);
        let ambiguous = CLAUDE_TRUST.replace("   Yes", " ❯ Yes");
        assert_eq!(trust_key("claude", &ambiguous), None);
        let separated = CLAUDE_TRUST.replace("   Yes", "   A different choice\n   Yes");
        assert_eq!(trust_key("claude", &separated), None);
    }

    #[test]
    fn a_trust_question_is_the_same_only_about_the_same_folder() {
        for (agent, text) in [("claude", CLAUDE_TRUST), ("antigravity", AGY_TRUST)] {
            let question = trust_question(agent, text);
            assert!(question.contains("/tmp/pusty") && !question.contains("Yes,"), "{agent}: {question}");
            assert_ne!(question, trust_question(agent, &text.replace("/tmp/pusty", "/tmp/inny")), "{agent}");
        }
        let moved = CLAUDE_TRUST.replace("❯ No, exit", "  No, exit").replace("  Yes, I trust", "❯ Yes, I trust");
        assert_eq!(trust_question("claude", CLAUDE_TRUST), trust_question("claude", &moved));
        assert_eq!(trust_question("claude", CLAUDE_TRUST), trust_question("claude", &CLAUDE_TRUST.replace("/tmp/pusty", "/tmp/pu\n sty")));
    }

    #[test]
    fn trust_can_only_be_answered_before_the_first_input_field() {
        let mut claude = Eye::new("claude");
        assert_eq!(claude.see(CLAUDE_TRUST, None), TurnState::Approval);
        assert_eq!(claude.w.asks_trust(), Some("Down"));
        claude.see(&claude_idle(), None);
        claude.see(CLAUDE_TRUST, None);
        assert_eq!(claude.w.asks_trust(), None);

        let mut restarted = Eye::new("claude");
        restarted.see(CLAUDE_TRUST, hook("UserPromptSubmit", 1_003));
        assert_eq!(restarted.w.asks_trust(), None);
    }

    #[test]
    fn startup_questions_wait_for_the_owner_without_becoming_a_work_turn() {
        let mut claude = Eye::new("claude");
        let bypass = "WARNING: Claude Code is running in Bypass Permissions mode.\n❯ 1. No, exit\n  2. Yes, I accept\nEnter to confirm";
        assert_eq!(claude.see(&CLAUDE_TRUST.replace("folder?", "repository?"), None), TurnState::Approval);
        assert_eq!(claude.see(bypass, None), TurnState::Approval);
        assert_eq!(claude.w.asks_trust(), None);
        assert_eq!(trust_key("claude", &format!("{CLAUDE_TRUST}\n{bypass}")), None);
        assert_eq!(claude.see(&claude_idle(), None), TurnState::Idle);
        let mut codex = Eye::new("codex");
        let trust = "Do you trust the contents of this directory?\n› 1. Yes, continue\n  2. No, quit";
        assert_eq!(codex.see(trust, None), TurnState::Approval);
        assert_eq!(codex.see(&codex_idle(), None), TurnState::Idle);
    }

    /// A pasted prompt ends with Enter: here it would start an update.
    #[test]
    fn a_menu_is_not_an_input_field() {
        assert_eq!(screen("codex", &look(CODEX_UPDATE)), Screen::Busy);
        assert_eq!(screen("antigravity", &look(&format!("{RULE}\n> 1. Yes, run command\n  2. No\n{RULE}\n↑/↓ enter select"))), Screen::Busy);
    }

    #[test]
    fn a_new_session_is_starting_until_the_prompt_shows() {
        let mut e = Eye::new("claude");
        assert_eq!(e.see("", None), TurnState::Starting);
        assert_eq!(e.see(CLAUDE_TRUST, None), TurnState::Approval);
        assert_eq!(e.see("", hook("SessionStart", 1_002)), TurnState::Starting, "the hook comes before the field");
        assert_eq!(e.see(&claude_idle(), hook("SessionStart", 1_002)), TurnState::Idle);
    }

    #[test]
    fn claude_stop_after_a_prompt_is_idle() {
        let mut e = Eye::new("claude");
        let s = claude_idle();
        assert_eq!(e.see(&s, hook("SessionStart", 1_001)), TurnState::Idle);
        assert_eq!(e.see(&s, hook("UserPromptSubmit", 1_003)), TurnState::Working);
        assert_eq!(e.see(&s, hook("PostToolUse", 1_004)), TurnState::Working);
        assert_eq!(e.see(&s, hook("Stop", 1_005)), TurnState::Idle);
    }

    #[test]
    fn claude_permission_is_approval() {
        let mut e = Eye::new("claude");
        e.see(&claude_idle(), hook("UserPromptSubmit", 1_003));
        let asks = format!("{RULE}\n Bash command\n   rm -rf build\n Do you want to proceed?\n ❯ 1. Yes\n   2. No");
        assert_eq!(e.see(&asks, hook("PermissionRequest", 1_004)), TurnState::Approval);
        // Allowed: the command runs, and the next hook comes only after it.
        assert_eq!(e.see(&claude_idle(), hook("PermissionRequest", 1_004)), TurnState::Working);
    }

    /// Desk was closed and opened again: its first look finds the question over the input field.
    #[test]
    fn a_question_that_was_there_before_desk_is_approval() {
        let mut e = Eye::new("claude");
        let asks = format!("{RULE}\n Bash command\n   npm test\n Do you want to proceed?\n ❯ 1. Yes\n   2. No");
        assert_eq!(e.see(&asks, hook("PermissionRequest", 1_004)), TurnState::Approval);

        let (_t, mut e, file) = with_file("codex");
        write(&file, &[json!({"type":"event_msg","payload":{"type":"user_message","message":"Napraw błąd"}})]);
        let asks = "Would you like to run the following command?\n $ pwd\n› 1. Yes, proceed (y)\n  2. Yes, always\n 3. No, and tell Codex what to do differently (esc)\n Press enter to confirm or esc to cancel";
        assert_eq!(e.titled(asks), TurnState::Approval);
        // Before any work the same place on the screen belongs to the questions of the start.
        assert_eq!(Eye::new("codex").see(CODEX_UPDATE, None), TurnState::Starting);
    }

    /// Claude tells about its wait for the limit in the same way it asks for a permission.
    #[test]
    fn a_notice_about_the_limit_is_no_question() {
        let notice = |kind: &str| Some(HookState { notification_type: Some(kind.into()), ..hook("Notification", 1_004).unwrap() });
        for (kind, state) in [
            ("quota_auto_resume_fired", TurnState::Working),
            ("quota_auto_resume_stale", TurnState::Idle),
            ("quota_auto_resume_disabled", TurnState::Idle),
            ("permission_prompt", TurnState::Working),
            ("elicitation_dialog", TurnState::Approval),
        ] {
            assert_eq!(Eye::new("claude").see(&claude_idle(), notice(kind)), state, "{kind}");
        }
    }

    /// The note that Claude went on by itself lies far back after a long turn.
    #[test]
    fn a_long_turn_after_the_reset_is_still_claudes_own() {
        let t = tempfile::NamedTempFile::new().unwrap();
        let asked = json!({"type":"user","origin":{"kind":"human"},"message":{"content":"Napraw VAT"}});
        let goes_on = json!({"type":"user","isMeta":true,"origin":{"kind":"auto-continuation"},"message":{"content":"Continue."}});
        let start = format!("{asked}\n{goes_on}\n");
        std::fs::write(t.path(), &start).unwrap();
        let mut end = End::default();
        end.look(t.path(), 10_000);
        assert!(end.tail.woke);
        let says = json!({"type":"assistant","message":{"content":[{"type":"text","text":"x".repeat(1000)}]}}).to_string() + "\n";
        let long = start + &says.repeat(600);
        std::fs::write(t.path(), &long).unwrap();
        end.look(t.path(), 20_000);
        assert!(end.tail.prompt.is_empty() && end.tail.woke);
        // The next message starts a turn that somebody asked for.
        std::fs::write(t.path(), format!("{long}{asked}\n")).unwrap();
        end.look(t.path(), 30_000);
        assert!(!end.tail.woke);
    }

    #[test]
    fn hooks_of_an_earlier_launch_do_not_count() {
        let mut e = Eye::new("claude");
        assert_eq!(e.see(&claude_idle(), hook("UserPromptSubmit", 999)), TurnState::Idle);
    }

    /// Claude shortens a long conversation in the middle of a turn and starts a "new" session.
    #[test]
    fn a_shortened_conversation_does_not_end_the_turn() {
        let mut e = Eye::new("claude");
        e.see(&claude_idle(), hook("SessionStart", 1_001));
        e.see(&claude_idle(), hook("PostToolUse", 1_003));
        assert_eq!(e.see(&claude_idle(), hook("SessionStart", 1_009)), TurnState::Working);
        assert_eq!(e.see(&claude_idle(), hook("Stop", 1_010)), TurnState::Idle);
    }

    #[test]
    fn an_interrupted_turn_is_over_once_the_screen_stands_still() {
        let mut e = Eye::new("claude");
        for n in 0..40 {
            assert_eq!(e.see(&format!("✻ Myślę… ({n}s)\n{}", claude_idle()), hook("UserPromptSubmit", 1_003)), TurnState::Working);
        }
        let states: Vec<_> = (0..16).map(|_| e.see(&claude_idle(), hook("UserPromptSubmit", 1_003))).collect();
        assert_eq!((states[14], states[15]), (TurnState::Working, TurnState::Idle));
        assert_eq!(e.see(&claude_idle(), hook("UserPromptSubmit", 1_090)), TurnState::Working, "a new prompt is a new turn");
    }

    /// The owner's own status line may count seconds: that is no work.
    #[test]
    fn a_clock_in_the_status_line_does_not_keep_a_turn_going() {
        let mut e = Eye::new("claude");
        let screen = |n: u32| format!("  Interrupted · What should Claude do instead?\n{RULE}\n❯ \n{RULE}\n  Sonnet 5.6 | sklep | cache 58:{n:02}\n  ⏵⏵ auto mode on (shift+tab to cycle)");
        let states: Vec<_> = (0..17).map(|n| e.see(&screen(59 - n), hook("PreToolUse", 1_003))).collect();
        assert_eq!((states[14], states[16]), (TurnState::Working, TurnState::Idle));
        let mark = e.w.mark;
        e.see(&screen(10), hook("PreToolUse", 1_003));
        assert_eq!(e.w.mark, mark, "nothing has moved");
        e.see(&screen(9).replace("❯ ", "❯ poczekaj"), hook("PreToolUse", 1_003));
        assert_ne!(e.w.mark, mark, "the owner types");
    }

    #[test]
    fn a_still_screen_that_says_it_works_is_no_end_of_the_turn() {
        let mut e = Eye::new("claude");
        let screen = format!("⏺ Bash(cargo build)\n{} · esc to interrupt", claude_idle());
        for _ in 0..60 {
            assert_eq!(e.see(&screen, hook("PreToolUse", 1_003)), TurnState::Working);
        }
    }

    const ID: &str = "019b0000-0000-7000-8000-00000000000a";

    /// Appends lines to the conversation file, as the agent does.
    fn write(path: &Path, lines: &[Value]) {
        use std::io::Write;
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let mut f = std::fs::OpenOptions::new().create(true).append(true).open(path).unwrap();
        for l in lines {
            writeln!(f, "{l}").unwrap();
        }
    }

    fn with_file(agent: &str) -> (tempfile::TempDir, Eye, PathBuf) {
        let t = tempfile::tempdir().unwrap();
        let cwd = t.path().join("projekt");
        std::fs::create_dir(&cwd).unwrap();
        let root = t.path().join("zapisy");
        let file = if agent == "codex" {
            let file = root.join(format!("2026/12/22/rollout-2026-12-22T10-00-00-{ID}.jsonl"));
            write(&file, &[json!({"type":"session_meta","payload":{"id":ID,"cwd":cwd,"timestamp":"2026-12-22T10:00:00Z","source":"cli"}})]);
            file
        } else {
            root.join(ID).join(".system_generated/logs/transcript.jsonl")
        };
        let mut e = Eye::new(agent);
        let pane = e.w.pane.as_mut().unwrap();
        (pane.root, pane.cwd, pane.selector) = (root, cwd, "title".into());
        (t, e, file)
    }

    impl Eye {
        fn titled(&mut self, text: &str) -> TurnState {
            self.now += 5000;
            self.w.see(Some(ChatLook { title: ID.into(), ..look(text) }), None, self.now).state
        }
    }

    #[test]
    fn codex_task_complete_is_idle() {
        let (_t, mut e, file) = with_file("codex");
        assert_eq!(e.titled(&codex_idle()), TurnState::Idle);
        write(&file, &[json!({"type":"event_msg","payload":{"type":"user_message","message":"Napraw błąd"}})]);
        assert_eq!(e.titled(&codex_idle()), TurnState::Working);
        assert_eq!(e.w.asked(), "Napraw błąd");
        write(&file, &[json!({"type":"event_msg","payload":{"type":"task_complete","last_agent_message":"Gotowe"}})]);
        assert_eq!(e.titled(&codex_idle()), TurnState::Idle);
        write(&file, &[
            json!({"type":"event_msg","payload":{"type":"user_message","message":"Jeszcze test"}}),
            json!({"type":"event_msg","payload":{"type":"turn_aborted"}}),
        ]);
        assert_eq!(e.titled(&codex_idle()), TurnState::Idle);
        assert_eq!(e.w.asked(), "Napraw błąd");
    }

    #[test]
    fn gemini_answer_without_tools_is_idle() {
        let (_t, mut e, file) = with_file("antigravity");
        assert_eq!(e.titled(&agy_idle()), TurnState::Idle, "no conversation yet");
        write(&file, &[
            json!({"step_index":0,"type":"USER_INPUT","content":"Sprawdź"}),
            json!({"step_index":1,"type":"PLANNER_RESPONSE","content":"Czytam","tool_calls":[{"name":"view_file","args":{}}]}),
        ]);
        assert_eq!(e.titled(&agy_idle()), TurnState::Working);
        assert_eq!(e.w.take_answer(), None, "the turn goes on");
        write(&file, &[json!({"step_index":2,"type":"VIEW_FILE","content":"…"}), json!({"step_index":3,"type":"PLANNER_RESPONSE","content":"W porządku"})]);
        assert_eq!(e.titled(&agy_idle()), TurnState::Idle);
        assert!(e.w.take_answer().unwrap().ends_with("W porządku"));
        assert_eq!(e.w.take_answer(), None, "once");
        // The next turn starts with nothing from the one before it.
        write(&file, &[
            json!({"step_index":4,"type":"PLANNER_RESPONSE","content":"Dopisek"}),
            json!({"step_index":5,"type":"USER_INPUT","content":"Dalej"}),
            json!({"step_index":6,"type":"PLANNER_RESPONSE","content":"Zrobione"}),
        ]);
        e.titled(&agy_idle());
        assert_eq!(e.w.take_answer().as_deref(), Some("Zrobione"));
    }

    #[test]
    fn without_a_conversation_file_the_screen_tells() {
        let mut e = Eye::new("codex");
        assert_eq!(e.see(&codex_idle(), None), TurnState::Idle);
        assert_eq!(e.see(&format!("• Working (5s • esc to interrupt)\n\n{}", codex_idle()), None), TurnState::Working);
        assert_eq!(e.see(&codex_idle(), None), TurnState::Idle);
    }

    #[test]
    fn codex_asking_for_permission_is_approval() {
        let mut e = Eye::new("codex");
        e.see(&codex_idle(), None);
        let asks = "Would you like to run the following command?\n $ pwd\n› 1. Yes, proceed (y)\n  2. Yes, always\n 3. No, and tell Codex what to do differently (esc)\n Press enter to confirm or esc to cancel";
        assert_eq!(e.see(asks, None), TurnState::Approval);
    }

    /// A conversation file of Claude and the hook that names it.
    fn claude_file() -> (tempfile::TempDir, PathBuf, impl Fn(&str, u64) -> Option<HookState>) {
        let t = tempfile::tempdir().unwrap();
        let file = t.path().join("rozmowa.jsonl");
        let path = file.clone();
        (t, file, move |event: &str, ts: u64| Some(HookState { transcript: Some(path.clone()), ..hook(event, ts).unwrap() }))
    }

    fn asked(text: &str) -> Value {
        json!({"type":"user","origin":{"kind":"human"},"message":{"content":text}})
    }

    fn spent() -> Value {
        json!({"type":"assistant","error":"rate_limit","isApiErrorMessage":true,
            "message":{"content":[{"type":"text","text":"You've hit your 5-hour limit · resets 8am (Europe/Warsaw)"}]}})
    }

    /// No hook tells about it, and the waiting screen says "esc to cancel" like one at work.
    #[test]
    fn claude_out_of_its_limit_is_told_from_the_conversation() {
        let (_t, file, hook) = claude_file();
        let mut e = Eye::new("claude");
        write(&file, &[asked("Napraw VAT")]);
        assert_eq!(e.see(&claude_idle(), hook("PostToolUse", 1_003)), TurnState::Working);
        write(&file, &[spent()]);
        let waits = format!("{}\nUsage limit reached · limit resets 3:45pm\nContinuing automatically at 3:45pm · esc to cancel", claude_idle());
        for _ in 0..3 {
            e.see(&waits, hook("PostToolUse", 1_003));
        }
        assert_eq!(e.w.state, TurnState::Limit);
        // Desk pastes the case again: the old error is not about this turn.
        e.w.sent();
        for _ in 0..3 {
            assert_eq!(e.see(&claude_idle(), hook("UserPromptSubmit", 1_100)), TurnState::Working);
        }
        write(&file, &[asked("Dokończ VAT")]);
        for _ in 0..3 {
            assert_eq!(e.see(&claude_idle(), hook("UserPromptSubmit", 1_100)), TurnState::Working);
        }
        assert_eq!((e.w.heard("Dokończ  VAT"), e.w.heard("Napraw VAT")), (Some(true), Some(false)));
    }

    #[test]
    fn claude_going_on_by_itself_is_noticed() {
        let (_t, file, hook) = claude_file();
        let mut e = Eye::new("claude");
        write(&file, &[asked("Napraw VAT"), spent(), json!({"type":"user","isMeta":true,"origin":{"kind":"auto-continuation"},"message":{"content":"Go on."}})]);
        e.see(&claude_idle(), hook("UserPromptSubmit", 1_003));
        assert_eq!(e.see(&claude_idle(), hook("UserPromptSubmit", 1_003)), TurnState::Woke);
        assert_eq!(e.see(&claude_idle(), hook("Stop", 1_009)), TurnState::Idle);
    }

    #[test]
    fn the_answer_of_claude_is_taken_once() {
        let (_t, file, hook) = claude_file();
        let mut e = Eye::new("claude");
        write(&file, &[asked("Napraw VAT"), json!({"type":"assistant","message":{"content":[{"type":"text","text":"Zrobione."}]}})]);
        e.see(&claude_idle(), hook("Stop", 1_003));
        assert_eq!((e.w.said().to_string(), e.w.take_answer().as_deref(), e.w.take_answer()), ("Zrobione.".into(), Some("Zrobione."), None));
    }

    #[test]
    fn codex_out_of_its_limit_is_told_from_the_conversation() {
        let (_t, mut e, file) = with_file("codex");
        e.titled(&codex_idle());
        write(&file, &[
            json!({"type":"event_msg","payload":{"type":"user_message","message":"Napraw błąd"}}),
            json!({"type":"event_msg","payload":{"type":"task_complete","last_agent_message":null,
                "error":{"message":"You’ve hit your usage limit.","codex_error_info":"usage_limit_exceeded"}}}),
        ]);
        assert_eq!(e.titled(&codex_idle()), TurnState::Limit);
        assert_eq!(e.w.heard("Napraw błąd"), Some(true));
        e.w.sent();
        assert_eq!(e.titled(&codex_idle()), TurnState::Idle);
    }

    #[test]
    fn antigravity_out_of_its_quota_is_told_from_the_screen() {
        let (_t, mut e, file) = with_file("antigravity");
        write(&file, &[json!({"step_index":0,"type":"USER_INPUT","content":"Popraw napis: usage limit reached"})]);
        let same_words = format!("Popraw napis: usage limit reached\n{}", agy_idle());
        for _ in 0..12 {
            e.titled(&same_words);
        }
        assert_eq!(e.w.state, TurnState::Idle, "the words of the prompt are no error");
        for _ in 0..12 {
            e.titled(&format!("You have exhausted your quota on this model.\n{}", agy_idle()));
        }
        assert_eq!(e.w.state, TurnState::Limit);
    }

    #[test]
    fn words_about_a_limit_are_not_a_limit() {
        let (_t, mut e, file) = with_file("codex");
        e.titled(&codex_idle());
        write(&file, &[
            json!({"type":"event_msg","payload":{"type":"user_message","message":"Opisz błąd"}}),
            json!({"type":"event_msg","payload":{"type":"task_complete","last_agent_message":"usage limit reached, codex_error_info: usage_limit_exceeded"}}),
        ]);
        assert_eq!(e.titled(&codex_idle()), TurnState::Idle);
        let (_t, mut e, file) = with_file("antigravity");
        write(&file, &[
            json!({"step_index":0,"type":"USER_INPUT","content":"Opisz błąd"}),
            json!({"step_index":1,"type":"PLANNER_RESPONSE","content":"usage limit reached"}),
        ]);
        assert_eq!(e.titled(&format!("usage limit reached\n{}", agy_idle())), TurnState::Idle);
    }

    #[test]
    fn a_closed_session_or_an_agent_that_left_is_gone() {
        let mut e = Eye::new("claude");
        e.see(&claude_idle(), hook("SessionStart", 1_001));
        // One failed look proves nothing.
        assert_eq!(e.w.see(None, None, e.now + 1).state, TurnState::Idle);
        assert_eq!(e.w.see(None, None, e.now + 2).state, TurnState::Gone);

        let mut e = Eye::new("claude");
        let shell = || Some(ChatLook { runs: false, ..look("$ ") });
        assert_eq!(e.w.see(shell(), None, 1).state, TurnState::Starting, "not started yet");
        assert_eq!(e.w.see(shell(), None, 2).state, TurnState::Starting);
        e.see(&claude_idle(), hook("SessionStart", 1_001));
        e.w.see(shell(), None, 3);
        assert_eq!(e.w.see(shell(), None, 4).state, TurnState::Gone);
    }

    #[test]
    fn every_sign_of_life_changes_the_mark() {
        let mut w = watch("claude");
        let mut at = |text: &str, ts: u64| w.see(Some(look(text)), hook("PostToolUse", ts), 2_000_000).mark;
        let first = at(&claude_idle(), 1_001);
        assert_eq!(at(&claude_idle(), 1_001), first);
        let hooked = at(&claude_idle(), 1_002);
        assert_ne!(hooked, first);
        assert_ne!(at(&format!("nowa linia\n{}", claude_idle()), 1_002), hooked);
    }
}
