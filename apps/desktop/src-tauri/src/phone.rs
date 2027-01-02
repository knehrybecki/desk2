//! What a paired phone may do with this computer: the rights the owner chose when pairing
//! and the actions behind them. `remote.rs` checks the right, the lock and that the device
//! is still paired; this module only carries an action out.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

pub mod picture;

/// One switch per line of the phone's "full access" screen. All off unless the phone asked
/// for them with the one-time code that the owner showed it.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Rights {
    pub sessions: bool,
    pub approvals: bool,
    pub screen: bool,
    pub power: bool,
    /// Typing the password on the lock screen of the computer.
    pub unlock: bool,
    pub files: bool,
}

/// The password of the owner. It cannot be printed, so it cannot end up in a log.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Secret(pub String);

impl std::fmt::Debug for Secret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("***")
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Right {
    /// Any paired phone: what the computer is and whether it is awake.
    Paired,
    Sessions,
    Approvals,
    Screen,
    Power,
    Unlock,
    Files,
}

impl Rights {
    /// Only what both have.
    pub fn and(self, other: Self) -> Self {
        Self {
            sessions: self.sessions && other.sessions,
            approvals: self.approvals && other.approvals,
            screen: self.screen && other.screen,
            power: self.power && other.power,
            unlock: self.unlock && other.unlock,
            files: self.files && other.files,
        }
    }

    pub fn allows(&self, right: Right) -> bool {
        match right {
            Right::Paired => true,
            Right::Sessions => self.sessions,
            Right::Approvals => self.approvals,
            Right::Screen => self.screen,
            Right::Power => self.power,
            Right::Unlock => self.unlock,
            Right::Files => self.files,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PowerAct {
    ScreenOn,
    Lock,
    Sleep,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Input {
    /// Points on the desktop, relative to where the pointer is.
    Move { dx: f64, dy: f64 },
    Click { #[serde(default)] right: bool, #[serde(default)] double: bool },
    /// Holds or lets go of the left button, to drag.
    Hold { down: bool },
    Scroll { dx: f64, dy: f64 },
    Type { text: String },
    /// `escape`, `cmd+t`, ...
    Keys { combo: String },
}

/// What an agent may do without a question.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Permission {
    Read,
    Ask,
    Yolo,
}

/// What the owner does to a swarm (`flow`), as `SwarmAct` in `packages/protocol/src/swarmPhone.ts`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "do", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum SwarmAct {
    Pause,
    Resume,
    Stop,
    StopRole { role: String },
    ResumeRole { role: String },
    Say { #[serde(default, skip_serializing_if = "Option::is_none")] role: Option<String>, text: String },
    Answer { question: u32, text: String },
    /// Into the main branch, and back out of it.
    Merge,
    Unmerge,
    Fix { text: String },
}

/// When a waiting message goes to the agent; `Remove` takes it out and answers its text.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum When {
    Now,
    During,
    After,
    Later,
    Remove,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Action {
    /// Name, battery, temperature, awake, and which rights this phone has.
    Computer,
    /// Sessions with the title and the last words of each.
    Overview,
    /// Only the window knows which agent sessions it cannot see and which row it showed.
    Background,
    StopBackground { token: String },
    /// The conversation of a session. `after`: the revision the phone already shows.
    /// `slug` with a ":" is a conversation without a terminal: `talk:`, `bot:`, `team:`, `dot:` (see `in_window`).
    /// `have`: the turns that the phone keeps (`only_new`); none from an older phone, which gets them all.
    /// `cards`: true when the phone renders `desk-karta` blocks natively; false/absent strips them to plain text.
    Chat {
        slug: String, #[serde(default)] after: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")] have: Option<Vec<String>>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")] cards: bool,
    },
    /// What the command `id` wrote in the turn that began at `turn`.
    Step { slug: String, turn: i64, id: String },
    /// One piece of a picture from an answer, for a screen of this width. A `path` from the root of the disk, or from
    /// the folder of the session.
    /// `artifact:<id>`: one that an agent had made.
    Picture { slug: String, path: String, width: u32, #[serde(default)] offset: usize },
    /// Copies a picture that an agent had made into the project of the session.
    SavePicture { slug: String, id: String },
    /// A message to the agent, pasted as one piece also when it has many lines.
    /// `files`: what `Upload` put on the computer. `quote`: the text is a bot's own report, not an order.
    /// `client_message_id`: stable idempotency key from the phone's offline queue, deduplicated per peer.
    Say {
        slug: String,
        text: String,
        #[serde(default)]
        files: Vec<String>,
        #[serde(default)]
        quote: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        client_message_id: Option<String>,
    },
    /// A message to the conversation behind this one iPhone notification.
    ReplyToNotice { reply: String, text: String },
    Interrupt { slug: String },
    /// A key of the terminal: `Escape`, `Tab`, `Up`, `C-c`, ...
    Key { slug: String, key: String },
    CloseSession { slug: String },
    AdoptSession { slug: String, manager_slug: String, #[serde(default)] summary: Option<String> },
    DetachSession { slug: String, manager_slug: String },
    /// What a new session can be: projects and agents.
    Choices,
    NewSession {
        project: String, agent: String, #[serde(default)] branch: Option<String>, #[serde(default)] task: Option<String>,
        /// A Claude account; none: the one of the project.
        #[serde(default)] account: Option<String>,
    },
    /// Which account a Claude conversation works on, and another one for it.
    ChatAccount { slug: String },
    SetChatAccount { slug: String, account: String },
    /// What the agent in a chat asks: yes or no, or the answers to its questions.
    /// `always`: also the next requests of this kind, where the agent offers that.
    Answer { slug: String, request: String, allow: bool, #[serde(default)] always: bool, #[serde(default)] answers: BTreeMap<String, String> },
    SetPermission { slug: String, permission: Permission },
    Queue { slug: String, id: String, mode: When },
    /// The models that a conversation can change to.
    Models { slug: String },
    SetModel { slug: String, agent: String, model: String, effort: String },
    /// Manager mode of a conversation: its agent gives the work to others.
    SetManager { slug: String, on: bool },
    /// Conversations without a project (Rozmowy). `voice`: also those held by voice, which have a list of their own.
    /// A phone asks for them only while it shows them; an older Desk leaves the word out and answers without that list.
    Talks { #[serde(default, skip_serializing_if = "std::ops::Not::not")] voice: bool },
    NewTalk {
        text: String, #[serde(default)] files: Vec<String>,
        #[serde(default)] agent: String, #[serde(default)] model: String, #[serde(default)] effort: String,
        /// None: as the owner set it for new conversations.
        #[serde(default, skip_serializing_if = "Option::is_none")] permission: Option<Permission>,
        #[serde(default, skip_serializing_if = "Option::is_none")] account: Option<String>,
    },
    RenameTalk { id: String, title: String },
    MoveTalk { id: String, project: String },
    DeleteTalk { id: String },
    Bots,
    RunBot { id: String },
    /// What a bot can be made of: agents, models, accounts, projects, templates.
    BotChoices,
    /// `bot`: the fields of the form (`src/phone/bots.ts` reads them). No `id`: a new bot.
    SaveBot { #[serde(default)] id: Option<String>, bot: Value },
    DeleteBot { id: String },
    PauseBot { id: String, paused: bool },
    /// The last run of a bot, whole.
    BotRun { id: String },
    BotMemory { id: String },
    SaveBotMemory { id: String, text: String },
    Usage,
    /// The mockups of the agents, from the last changed.
    Mockups,
    /// One piece of a version as a page. `offset`: the `next` of the piece before.
    Mockup { id: String, version: u32, #[serde(default)] offset: usize },
    /// The owner's decision about the newest version; none takes it back.
    DecideMockup { id: String, version: u32, verdict: Option<crate::artifacts::Verdict>, #[serde(default)] note: String },
    Power { act: PowerAct },
    /// Types the password on the lock screen of the computer, and only there.
    Unlock { password: Secret },
    /// "Always available": the computer does not fall asleep by itself.
    KeepAwake { on: bool },
    /// "Done for today" (`evening.rs`). `Computer` tells whether it is on.
    Evening { act: crate::evening::Act },
    /// A picture of the display the pointer is on. `after`: the picture the phone shows.
    Screen { width: u32, #[serde(default)] after: Option<String> },
    Input { events: Vec<Input> },
    Clipboard,
    SetClipboard { text: String },
    /// Folders and files of a known project.
    Files { path: String },
    ReadFile { path: String },
    /// One piece of a file from the phone, base64.
    Upload { id: String, name: String, offset: u64, data: String },
    /// Tworzy lokalny sekret na komputerze (wartość nie trafia do historii ani z powrotem na telefon).
    #[serde(rename = "secret_create")]
    SecretCreate {
        label: String,
        value: String,
        #[serde(default, rename = "conversationId")]
        conversation_id: Option<String>,
    },
    /// Natychmiast usuwa plik sekretu z dysku komputera.
    #[serde(rename = "secret_revoke")]
    SecretRevoke { id: String },
    /// The owner's list (`inbox.rs`), after `act` when there is one.
    Inbox { #[serde(default, skip_serializing_if = "Option::is_none")] act: Option<crate::inbox::Act> },
    /// Frontend screen check state for a known project (no steps, file paths, or server logs),
    /// or ordered event batches since `after_seq` for the phone watching this project.
    FrontState {
        path: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        dir: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        after_seq: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        epoch: Option<String>,
    },
    /// Small view screenshot (by validated `name`) or cropped problem image (by `problem_id`).
    FrontShot {
        path: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        dir: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        name: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        problem_id: Option<String>,
        width: u32,
        #[serde(default)]
        offset: usize,
    },
    /// Dispatch a fix task for one or more frontend problems in a known project.
    FrontFix {
        path: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        dir: Option<String>,
        problem_ids: Vec<String>,
    },
    /// Mark a frontend problem as intentional ("to celowe") or undo it.
    FrontKeep {
        path: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        dir: Option<String>,
        problem_id: String,
        kept: bool,
    },
    /// Swarms of agents: the list, one of them, a plan before its start.
    Swarms,
    Swarm { run: String, #[serde(default, skip_serializing_if = "Option::is_none")] after: Option<u64> },
    SwarmPlan { project: String, id: String },
    /// `hash`: of the plan that the phone showed.
    StartSwarm { project: String, id: String, hash: String, max_sessions: u32, end_at: String },
    SwarmAct { run: String, act: SwarmAct },
}

/// Longest list of movements in one request.
pub const MAX_EVENTS: usize = 64;
pub const MAX_TEXT: usize = 8 * 1024;
const MAX_CLIPBOARD: usize = 128 * 1024;
const MAX_BOT: usize = 32 * 1024;
const MAX_FILES: usize = 10;

impl Action {
    /// Only the page can do it: there is no terminal and no engine behind it.
    pub fn in_window(&self) -> bool {
        match self {
            Self::Chat { slug, .. } | Self::Step { slug, .. } | Self::Say { slug, .. } | Self::Interrupt { slug } => slug.contains(':'),
            Self::Background | Self::StopBackground { .. } => true,
            Self::Answer { .. } | Self::SetPermission { .. } | Self::Queue { .. } | Self::Models { .. } | Self::SetModel { .. } | Self::SetManager { .. } | Self::Talks { .. } | Self::NewTalk { .. } | Self::RenameTalk { .. }
            | Self::MoveTalk { .. } | Self::DeleteTalk { .. } | Self::Bots | Self::BotChoices | Self::SaveBot { .. } | Self::DeleteBot { .. }
            | Self::PauseBot { .. } | Self::BotRun { .. } | Self::BotMemory { .. } | Self::SaveBotMemory { .. } | Self::ChatAccount { .. } | Self::SetChatAccount { .. }
            | Self::Swarms | Self::Swarm { .. } | Self::SwarmPlan { .. } | Self::StartSwarm { .. } | Self::SwarmAct { .. } => true,
            _ => false,
        }
    }

    /// Takes out of the answer what this phone may not see. The list holds both what the sessions do and what
    /// they ask permission for, and each of the two is a right of its own (`Overview`, `ListPermissions`).
    pub fn keep_within(rights: Rights, data: &mut Value) {
        let asks = |row: &Value| row["kind"] == "approval";
        if !rights.sessions {
            if let Some(rows) = data["rows"].as_array_mut() {
                rows.retain(|r| asks(r) && r["part"] == "waiting");
            }
            (data["dots"], data["muted"]) = (json!([]), json!([]));
        }
        if !rights.approvals {
            for row in data["rows"].as_array_mut().into_iter().flatten().filter(|r| asks(r)) {
                (row["text"], row["command"], row["request"], row["answers"]) = (json!(""), json!(""), json!(""), json!([]));
            }
        }
    }

    pub fn right(&self) -> Right {
        match self {
            Self::Computer => Right::Paired,
            Self::Background | Self::StopBackground { .. } => Right::Sessions,
            // An agent that never asks has every approval given in advance.
            Self::NewTalk { permission: Some(Permission::Yolo), .. } => Right::Approvals,
            Self::SaveBot { bot, .. } if !matches!(bot["permission"].as_str(), Some("read" | "ask")) => Right::Approvals,
            Self::Overview | Self::Chat { .. } | Self::Step { .. } | Self::Say { .. } | Self::ReplyToNotice { .. } | Self::Interrupt { .. } | Self::Key { .. } | Self::CloseSession { .. } | Self::AdoptSession { .. } | Self::DetachSession { .. }
            | Self::Choices | Self::NewSession { .. } | Self::Bots | Self::RunBot { .. } | Self::Usage | Self::Models { .. } | Self::SetModel { .. }
            | Self::SetManager { .. } | Self::Talks { .. } | Self::NewTalk { .. } | Self::RenameTalk { .. } | Self::MoveTalk { .. } | Self::DeleteTalk { .. }
            | Self::BotChoices | Self::SaveBot { .. } | Self::DeleteBot { .. } | Self::PauseBot { .. } | Self::BotRun { .. } | Self::BotMemory { .. }
            | Self::SaveBotMemory { .. } | Self::Queue { .. } | Self::Mockups | Self::Mockup { .. } | Self::ChatAccount { .. } | Self::SetChatAccount { .. } => Right::Sessions,
            Self::Answer { .. } | Self::SetPermission { .. } | Self::DecideMockup { .. } => Right::Approvals,
            Self::Power { .. } | Self::KeepAwake { .. } | Self::Evening { .. } => Right::Power,
            Self::Unlock { .. } => Right::Unlock,
            Self::Screen { .. } | Self::Input { .. } => Right::Screen,
            Self::Clipboard | Self::SetClipboard { .. } | Self::Files { .. } | Self::ReadFile { .. }
            | Self::Picture { .. } | Self::SavePicture { .. } | Self::Upload { .. }
            | Self::SecretCreate { .. } | Self::SecretRevoke { .. } => Right::Files,
            Self::Inbox { act: Some(crate::inbox::Act::Answer { .. }) } => Right::Approvals,
            // Its agents work without asking, and what goes into the main branch is the owner's decision.
            Self::StartSwarm { .. } => Right::Approvals,
            // Every action by its name: a new one must not get the weaker right unnoticed. Resuming only takes back a stop.
            Self::SwarmAct { act, .. } => match act {
                SwarmAct::Answer { .. } | SwarmAct::Merge | SwarmAct::Unmerge | SwarmAct::Fix { .. } => Right::Approvals,
                SwarmAct::Pause | SwarmAct::Resume | SwarmAct::Stop | SwarmAct::StopRole { .. } | SwarmAct::ResumeRole { .. } | SwarmAct::Say { .. } => Right::Sessions,
            },
            Self::Inbox { .. }
            | Self::Swarms
            | Self::Swarm { .. }
            | Self::SwarmPlan { .. }
            | Self::FrontState { .. }
            | Self::FrontShot { .. }
            | Self::FrontFix { .. }
            | Self::FrontKeep { .. } => Right::Sessions,
        }
    }

    /// Desk's own lock guards sessions, screen and files. Whether the computer is awake is no secret,
    /// and turning the screen on, locking it or putting it to sleep opens nothing. Unlocking the
    /// computer leaves Desk locked.
    pub fn while_locked(&self) -> bool {
        matches!(self, Self::Computer | Self::Power { .. } | Self::Unlock { .. })
    }

    /// Refused before anything is done.
    pub fn check(&self) -> Result<(), &'static str> {
        let long = match self {
            Self::Input { events } => events.len() > MAX_EVENTS
                || events.iter().any(|e| match e {
                    Input::Type { text } => text.len() > MAX_TEXT,
                    Input::Keys { combo } => combo.len() > 40,
                    Input::Move { dx, dy } | Input::Scroll { dx, dy } => !dx.is_finite() || !dy.is_finite(),
                    _ => false,
                }),
            Self::Chat { have: Some(have), .. } => have.len() > MAX_TURNS || have.iter().any(|rev| rev.len() > 16),
            Self::Step { id, .. } => id.is_empty() || id.len() > 200,
            Self::AdoptSession { slug, manager_slug, summary } => {
                slug.trim().is_empty()
                    || manager_slug.trim().is_empty()
                    || slug == manager_slug
                    || slug.len() > 200
                    || manager_slug.len() > 200
                    || summary.as_ref().is_some_and(|s| s.len() > 400)
            }
            Self::DetachSession { slug, manager_slug } => {
                slug.trim().is_empty()
                    || manager_slug.trim().is_empty()
                    || slug.len() > 200
                    || manager_slug.len() > 200
            }
            Self::StopBackground { token } => token.len() != 32 || !token.bytes().all(|b| b.is_ascii_hexdigit()),
            Self::Picture { path, width, .. } => path.is_empty() || path.len() > 4096 || !picture::WIDTHS.contains(width),
            Self::SavePicture { id, .. } => id.is_empty() || id.len() > 80,
            Self::NewSession { task, .. } => task.as_ref().is_some_and(|t| t.len() > MAX_TEXT),
            Self::ReplyToNotice { reply, text } => reply.len() != 32 || !reply.bytes().all(|b| b.is_ascii_hexdigit())
                || text.trim().is_empty() || text.trim_start().starts_with('/') || text.len() > MAX_TEXT,
            Self::Say { text, files, client_message_id, .. } => {
                (text.trim().is_empty() && files.is_empty())
                    || text.len() > MAX_TEXT
                    || files.len() > MAX_FILES
                    || client_message_id.as_deref().is_some_and(|id| !valid_client_message_id(id))
            }
            Self::NewTalk { text, files, .. } => {
                (text.trim().is_empty() && files.is_empty()) || text.len() > MAX_TEXT || files.len() > MAX_FILES
            }
            Self::Answer { answers, .. } => answers.iter().map(|(k, v)| k.len() + v.len()).sum::<usize>() > MAX_BOT,
            Self::DecideMockup { note, .. } => note.len() > MAX_TEXT,
            Self::RenameTalk { title, .. } => title.trim().is_empty() || title.len() > 400,
            Self::SaveBot { bot, .. } => !bot.is_object() || bot.to_string().len() > MAX_BOT,
            Self::SaveBotMemory { text, .. } => text.len() > MAX_CLIPBOARD,
            Self::Upload { id, .. } => id.len() != 32 || !id.bytes().all(|b| b.is_ascii_hexdigit()),
            Self::SecretCreate { label, value, .. } => label.trim().is_empty() || value.trim().is_empty(),
            Self::SecretRevoke { id } => id.len() != 32 || !id.bytes().all(|b| b.is_ascii_hexdigit()),
            Self::SetClipboard { text } => text.len() > MAX_CLIPBOARD,
            // Enter in the middle would send half of it.
            Self::Unlock { password: Secret(p) } => p.is_empty() || p.len() > 256 || p.chars().any(char::is_control),
            Self::Key { key, .. } => !terminal_key(key),
            Self::Inbox { act: Some(act) } => !act.from_a_phone(),
            Self::FrontState { path, .. } => path.is_empty() || path.len() > 4096,
            Self::FrontShot { path, name, problem_id, width, .. } => {
                path.is_empty()
                    || path.len() > 4096
                    || !picture::WIDTHS.contains(width)
                    || (name.as_deref().is_none_or(str::is_empty)
                        && problem_id.as_deref().is_none_or(str::is_empty))
            }
            Self::FrontFix { path, problem_ids, .. } => {
                path.is_empty()
                    || path.len() > 4096
                    || problem_ids.is_empty()
                    || problem_ids.len() > 50
                    || problem_ids.iter().any(|id| id.is_empty() || id.len() > 200)
            }
            Self::FrontKeep { path, problem_id, .. } => {
                path.is_empty() || path.len() > 4096 || problem_id.is_empty() || problem_id.len() > 200
            }
            Self::Swarm { run, .. } => run.is_empty() || run.len() > 200,
            Self::SwarmPlan { project, id } => project.is_empty() || project.len() > 4096 || id.is_empty() || id.len() > 200,
            Self::StartSwarm { project, id, hash, max_sessions, end_at } => {
                project.is_empty() || project.len() > 4096 || id.is_empty() || id.len() > 200 || hash.is_empty() || hash.len() > 200
                    || !(1..=12).contains(max_sessions) || end_at.len() != 5
            }
            Self::SwarmAct { run, act } => run.is_empty() || run.len() > 200 || match act {
                SwarmAct::StopRole { role } | SwarmAct::ResumeRole { role } => role.is_empty() || role.len() > 200,
                SwarmAct::Say { role, text } => role.as_ref().is_some_and(|r| r.is_empty() || r.len() > 200) || text.trim().is_empty() || text.len() > MAX_TEXT,
                SwarmAct::Answer { text, .. } | SwarmAct::Fix { text } => text.trim().is_empty() || text.len() > MAX_TEXT,
                _ => false,
            },
            _ => false,
        };
        if long { Err("not a valid request") } else { Ok(()) }
    }
}

/// The keys the phone shows under the terminal, and Ctrl with one letter. Nothing else reaches tmux as a key.
pub fn terminal_key(key: &str) -> bool {
    matches!(key, "Escape" | "Tab" | "Enter" | "Up" | "Down" | "Left" | "Right" | "BSpace")
        || key.strip_prefix("C-").is_some_and(|c| c.len() == 1 && c.as_bytes()[0].is_ascii_lowercase())
}

// ------------------------------------------------------------ conversation ----

/// One message of the owner and all that the agent did about it.
#[derive(Debug, Default, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Turn {
    pub user: String,
    /// Unix ms.
    pub started: i64,
    pub ended: i64,
    pub blocks: Vec<Block>,
    pub files: Vec<File>,
    /// The steps that the agent works by, as it last wrote them.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub plan: Vec<crate::chat::PlanStep>,
}

/// Replaces fenced `desk-karta` blocks with their plain-text fallback for older phone clients.
pub fn strip_chat_cards_text(text: &str) -> String {
    if !text.contains("desk-karta") {
        return text.to_string();
    }
    let mut out = String::with_capacity(text.len());
    let mut lines = text.lines().peekable();
    while let Some(line) = lines.next() {
        let trimmed = line.trim_start();
        let fence_len = trimmed.bytes().take_while(|b| *b == b'`').count();
        let rest = if fence_len >= 3 { trimmed[fence_len..].trim() } else { "" };
        if fence_len >= 3 && rest == "desk-karta" {
            let mut body = String::new();
            for inner in lines.by_ref() {
                let inner_trim = inner.trim_start();
                let close_len = inner_trim.bytes().take_while(|b| *b == b'`').count();
                if close_len >= fence_len && inner_trim[close_len..].trim().is_empty() {
                    break;
                }
                body.push_str(inner);
                body.push('\n');
            }
            let fallback = serde_json::from_str::<Value>(body.trim()).ok().and_then(|v| {
                v.get("tekst").and_then(Value::as_str).map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
                    .or_else(|| {
                        let title = v.get("tytul").and_then(Value::as_str).unwrap_or("").trim();
                        (!title.is_empty()).then(|| title.to_string())
                    })
            });
            out.push_str(&fallback.unwrap_or_else(|| body.trim().to_string()));
            out.push('\n');
            continue;
        }
        out.push_str(line);
        if lines.peek().is_some() {
            out.push('\n');
        }
    }
    out
}

/// Strips `desk-karta` blocks across every text block of a serialized `PhoneChat` response.
pub fn strip_chat_cards(chat: &mut Value) {
    let Some(turns) = chat.get_mut("turns").and_then(Value::as_array_mut) else { return };
    for turn in turns {
        let Some(blocks) = turn.get_mut("blocks").and_then(Value::as_array_mut) else { continue };
        for block in blocks {
            if block.get("kind").and_then(Value::as_str) == Some("text")
                && let Some(text) = block.get("text").and_then(Value::as_str)
                && text.contains("desk-karta")
            {
                block["text"] = Value::String(strip_chat_cards_text(text));
            }
        }
    }
}

/// Of the turns in `chat` leaves only those that the phone does not keep, and says how all of them follow each other.
/// While an answer is being written only its own turn changes, and the phone asks every two seconds.
pub fn only_new(chat: &mut Value, have: Option<&Vec<String>>) {
    use std::hash::{Hash, Hasher};
    let (Some(have), Some(turns)) = (have, chat.get_mut("turns").and_then(Value::as_array_mut)) else { return };
    let revs: Vec<String> = turns.iter().map(|turn| {
        let mut hash = std::hash::DefaultHasher::new();
        turn.to_string().hash(&mut hash);
        format!("{:016x}", hash.finish())
    }).collect();
    let mut rev = revs.iter();
    turns.retain(|_| rev.next().is_some_and(|rev| !have.contains(rev)));
    chat["revs"] = json!(revs);
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Block {
    Text { text: String },
    /// Of a command also how it went and how long it took; of any other step only that it failed.
    Step {
        name: String,
        detail: String,
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        command: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        state: Option<&'static str>,
        #[serde(skip_serializing_if = "Option::is_none")]
        ms: Option<u64>,
        /// The command wrote something, which `Action::Step` gives.
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<String>,
    },
    /// A message between two sessions. `who`: the other one; empty when its name is not known.
    Peer { sent: bool, who: String, text: String },
    /// A picture that the agent had made; `state`: drawing, made or failed (then `text` says why).
    Picture {
        state: &'static str,
        shape: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        name: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        from: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        left: Option<u64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        text: Option<String>,
    },
}

/// The place of a picture that is being made, as `pictureStep` in src/lib/madePicture.ts. Codex calls tools from inside
/// a script, so there the name stands in the code.
fn drawing(name: &str, input: &str) -> Option<Block> {
    let tool = crate::pictures::TOOL;
    if !(if name == "exec" { input.contains(tool) } else { name.ends_with(tool) }) {
        return None;
    }
    let shape = crate::pictures::SHAPES.iter().find(|s| input.contains(**s)).unwrap_or(&crate::pictures::SHAPES[0]);
    Some(Block::Picture { state: "drawing", shape: shape.to_string(), id: None, name: None, from: None, left: None, text: None })
}

/// How that ended, from the answer of the tool, which can be wrapped in other JSON.
fn drawn(shape: &str, ok: bool, output: &str) -> Block {
    let find = |output: &str| {
        output.char_indices().filter(|(_, c)| *c == '{').find_map(|(at, _)| {
            let first = serde_json::Deserializer::from_str(&output[at..]).into_iter::<Value>().next()?.ok()?;
            first["picture"].is_string().then_some(first)
        })
    };
    // Inside other JSON its quotes are escaped.
    let answer = find(output).or_else(|| find(&output.replace("\\\"", "\"")));
    let word = |key: &str| answer.as_ref().and_then(|a| a[key].as_str()).map(str::to_string);
    let failed = !ok || answer.is_none();
    Block::Picture {
        state: if failed { "failed" } else { "made" },
        shape: shape.into(),
        id: word("picture"),
        name: word("name"),
        from: word("from"),
        left: answer.as_ref().and_then(|a| a["leftInChat"].as_u64()),
        // The first line is for the person, the next one tells the agent what to do.
        text: (!ok).then(|| head(output.lines().next().unwrap_or_default().trim().trim_start_matches("Error: "), 400)),
    }
}

/// The tools that run a command, as in `TOOL_KINDS` (src/lib/chatModel.ts).
fn runs_command(name: &str) -> bool {
    ["bash", "shell", "command_execution", "commandexecution", "exec_command", "run_shell_command", "run_command", "exec"].contains(&name.to_ascii_lowercase().as_str())
}

/// What a session wrote to another one with Claude's own tool.
fn sent(name: &str, input: &str) -> Option<Block> {
    let input: Value = (name == "SendMessage").then(|| serde_json::from_str(input).ok())??;
    let to = input["to"].as_str()?;
    // An address says nothing to a person.
    let who = if to.contains(":/") { "" } else { to };
    Some(Block::Peer { sent: true, who: who.into(), text: input["message"].as_str()?.into() })
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct File {
    pub path: String,
    pub added: usize,
    pub removed: usize,
    pub lines: Vec<String>,
    pub parts: Vec<Part>,
}

/// Where a changed part begins: in `File::lines`, and in the file before and after.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Part {
    pub from: usize,
    pub old: usize,
    pub new: usize,
}

/// A conversation on a phone: the newest turns that fit one answer.
const MAX_TURNS: usize = 30;
const MAX_BYTES: usize = 600 * 1024;
const MAX_FILE_LINES: usize = 200;
const MAX_STEPS: usize = 50;

fn head(text: &str, max: usize) -> String {
    match text.char_indices().nth(max) {
        Some((end, _)) => format!("{}…", &text[..end]),
        None => text.to_string(),
    }
}

pub fn one_line(text: &str, max: usize) -> String {
    head(&text.split_whitespace().collect::<Vec<_>>().join(" "), max)
}

/// What the agent calls its conversation, without its status mark. None while it only shows its own name.
pub fn title(pane: &str) -> Option<String> {
    let text = pane.trim_start_matches(|c: char| !c.is_alphanumeric()).trim();
    let own = matches!(text.to_lowercase().as_str(), "" | "claude" | "claude code" | "codex" | "gemini" | "agy" | "antigravity" | "opencode");
    let id = text.split_whitespace().any(crate::conversations::is_session_id);
    // tmux puts the name of the computer there until the agent sets something.
    let host = !text.contains(' ') && text.ends_with(".local");
    (!own && !id && !host).then(|| text.to_string())
}

/// What a step was about, in one line: the file, the command or the words it looked for.
fn step_detail(input: &str, files: &[String]) -> String {
    if let Some(file) = files.first() {
        return file.rsplit(['/', '\\']).next().unwrap_or(file).to_string();
    }
    let value: Value = serde_json::from_str(input).unwrap_or_default();
    let named = ["command", "cmd", "file_path", "path", "pattern", "query", "url", "description"]
        .iter()
        .find_map(|k| value[*k].as_str());
    let text = named.unwrap_or(if value.is_object() { "" } else { input });
    head(text.lines().next().unwrap_or_default().trim(), 160)
}

pub fn turns(past: Vec<crate::mirror::Past>) -> (Vec<Turn>, Option<String>, Option<String>) {
    use crate::chat::ChatEvent as E;
    let mut out: Vec<Turn> = Vec::new();
    let (mut model, mut effort) = (None, None);
    let mut paragraph = false;
    // Where each running command is, and since when.
    let mut running: BTreeMap<String, (usize, usize, i64)> = BTreeMap::new();
    for crate::mirror::Past { at, event } in past {
        if let E::ToolResult { id, ok, ms, output, .. } = &event
            && let Some((turn, block, since)) = running.remove(id)
            && let Some(block) = out.get_mut(turn).and_then(|t| t.blocks.get_mut(block))
        {
            match block {
                Block::Step { state, ms: took, id: written, .. } => {
                    if state.is_some() {
                        *took = ms.or_else(|| u64::try_from(at - since).ok());
                        *written = (!output.trim().is_empty()).then(|| id.clone());
                    }
                    *state = if !ok { Some("failed") } else { state.map(|_| "done") };
                }
                Block::Picture { shape, .. } => *block = drawn(shape, *ok, output),
                _ => {}
            }
        }
        if let E::UserMessage { text } = event {
            out.push(Turn { user: text, started: at, ended: at, ..Turn::default() });
            paragraph = false;
            continue;
        }
        if let E::Configuration { model: m, effort: e } = event {
            model = m.or(model);
            effort = e.or(effort);
            continue;
        }
        // The tail of a long conversation can begin in the middle of an answer.
        if out.is_empty() {
            out.push(Turn { started: at, ended: at, ..Turn::default() });
        }
        let this = out.len() - 1;
        let turn = &mut out[this];
        match event {
            E::TextDelta { text } => {
                turn.ended = at;
                match turn.blocks.last_mut() {
                    Some(Block::Text { text: before }) if paragraph => before.push_str(&text),
                    _ if text.trim().is_empty() => {}
                    _ => turn.blocks.push(Block::Text { text }),
                }
                paragraph = true;
            }
            E::ToolCall { id, name, input, file_paths, parent: None, .. } => {
                turn.ended = at;
                paragraph = false;
                let command = runs_command(&name);
                running.insert(id, (this, turn.blocks.len(), at));
                turn.blocks.push(sent(&name, &input).or_else(|| drawing(&name, &input)).unwrap_or_else(|| Block::Step {
                    detail: step_detail(&input, &file_paths), name, command, state: command.then_some("running"), ms: None, id: None,
                }));
            }
            E::PeerMessage { from, text, .. } => {
                turn.ended = at;
                paragraph = false;
                turn.blocks.push(Block::Peer { sent: false, who: from, text });
            }
            E::ToolResult { ok: true, changes, .. } => {
                turn.ended = at;
                for change in changes {
                    let known = turn.files.iter().position(|f| f.path == change.path).unwrap_or_else(|| {
                        turn.files.push(File { path: change.path, added: 0, removed: 0, lines: vec![], parts: vec![] });
                        turn.files.len() - 1
                    });
                    let file = &mut turn.files[known];
                    file.added += change.added;
                    file.removed += change.removed;
                    for hunk in change.hunks {
                        file.parts.push(Part { from: file.lines.len(), old: hunk.old, new: hunk.new });
                        file.lines.extend(hunk.lines);
                    }
                }
            }
            E::Plan { steps } => {
                turn.plan = steps.into_iter().take(MAX_STEPS).map(|step| crate::chat::PlanStep { text: one_line(&step.text, 160), ..step }).collect();
            }
            _ => {}
        }
    }
    // The agent went on without the result of these: they do not run any more.
    let last = out.len().saturating_sub(1);
    for (turn, block, _) in running.into_values().filter(|(turn, ..)| *turn < last) {
        match out[turn].blocks.get_mut(block) {
            Some(Block::Step { state, .. }) => *state = None,
            Some(Block::Picture { state, text, .. }) => {
                *state = "failed";
                *text = Some(tr!("Przerwano rysowanie obrazka.", "The picture was stopped.").into());
            }
            _ => {}
        }
    }
    for file in out.iter_mut().flat_map(|t| &mut t.files) {
        file.lines.truncate(MAX_FILE_LINES);
        file.parts.retain(|part| part.from < MAX_FILE_LINES);
        for line in &mut file.lines {
            *line = head(line, 400);
        }
    }
    // The newest turns are kept; the phone says that there is more on the computer.
    let mut size = 0;
    let keep = out.iter().rev().take(MAX_TURNS).take_while(|turn| {
        size += serde_json::to_string(turn).map_or(0, |s| s.len());
        size <= MAX_BYTES
    }).count().max(1).min(out.len());
    (out.split_off(out.len() - keep), model, effort)
}

/// As `ending` in src/phone/phoneChat.ts.
const OUTPUT_LINES: usize = 200;
const OUTPUT_CHARS: usize = 60_000;

/// The end of what the command `id` wrote in the turn that `turns` gives as begun at `started`. Codex uses the same
/// ids again in later turns, so an id alone is not enough. Empty when it is not there any more.
pub fn output(past: &[crate::mirror::Past], started: i64, id: &str) -> Value {
    use crate::chat::ChatEvent as E;
    let (mut begun, mut called) = (None, false);
    for crate::mirror::Past { at, event } in past {
        match event {
            E::Configuration { .. } => continue,
            E::UserMessage { .. } => begun = Some(*at),
            _ => _ = begun.get_or_insert(*at),
        }
        match event {
            // Never what another tool gave, such as a file that the agent read.
            E::ToolCall { id: this, name, .. } if this == id => called = begun == Some(started) && runs_command(name),
            // It belongs to the turn that started the command, also when it ends later.
            E::ToolResult { id: this, output, .. } if this == id && called => return ending(output),
            _ => {}
        }
    }
    ending("")
}

fn ending(output: &str) -> Value {
    let lines: Vec<&str> = output.trim_end().split('\n').collect();
    let text = lines[lines.len().saturating_sub(OUTPUT_LINES)..].join("\n");
    let from = text.char_indices().rev().nth(OUTPUT_CHARS - 1).map_or(0, |(at, _)| at);
    json!({ "text": text[from..], "cut": lines.len() > OUTPUT_LINES || from > 0 })
}

// ------------------------------------------------------------------- files ----

const MAX_FILE: u64 = 400 * 1024;
const MAX_ENTRIES: usize = 500;

/// Hidden names that every repository has and that hold no secrets.
const OPEN_HIDDEN: [&str; 6] = [".github", ".gitignore", ".gitattributes", ".editorconfig", ".nvmrc", ".worktrees"];
const SECRET_ENDS: [&str; 8] = [".pem", ".p12", ".pfx", ".key", ".p8", ".keystore", ".jks", ".kdbx"];
const SECRET_STARTS: [&str; 5] = ["id_rsa", "id_ed25519", "id_ecdsa", "credentials", "secrets"];

/// Keys, passwords and hidden files: neither listed nor read.
fn secret(name: &str) -> bool {
    let name = name.to_lowercase();
    (name.starts_with('.') && !OPEN_HIDDEN.contains(&name.as_str()))
        || name == "auth.json"
        || SECRET_ENDS.iter().any(|end| name.ends_with(end))
        || SECRET_STARTS.iter().any(|start| name.starts_with(start))
}

/// Whether something on the way to this file is hidden or keeps keys, as `.ssh` or `.aws`. Outside of the home folder only
/// its own name counts.
pub fn secret_place(path: &std::path::Path, home: &std::path::Path) -> bool {
    let home = home.canonicalize().unwrap_or_else(|_| home.into());
    let own = path.strip_prefix(&home).ok().or_else(|| path.file_name().map(std::path::Path::new)).unwrap_or(path);
    own.iter().any(|part| secret(&part.to_string_lossy()))
}

/// `path` with links resolved, only when it lies in one of `roots`. The phone reads projects:
/// a session opened in the home folder (or above it) does not make the whole account one.
pub fn allowed_path(path: &str, roots: &[std::path::PathBuf], home: &std::path::Path) -> Result<std::path::PathBuf, String> {
    // Before the disk is touched: on Windows only looking at `\\host\share` sends the password hash of the owner there.
    if !crate::preview::local_path(std::path::Path::new(path)) {
        return Err("this folder is not a project in Desk".into());
    }
    let real = std::path::Path::new(path).canonicalize().map_err(|e| e.to_string())?;
    let home = home.canonicalize().map_err(|e| e.to_string())?;
    let inside: Vec<_> = roots.iter().filter_map(|r| r.canonicalize().ok()).filter(|r| !home.starts_with(r))
        .filter_map(|r| real.strip_prefix(r).ok().map(std::path::Path::to_path_buf)).collect();
    if inside.is_empty() {
        return Err("this folder is not a project in Desk".into());
    }
    if inside.iter().all(|rest| rest.iter().any(|part| secret(&part.to_string_lossy()))) {
        return Err("Desk does not send keys and passwords to the phone".into());
    }
    Ok(real)
}

pub fn list_files(path: &std::path::Path) -> Result<Value, String> {
    let mut entries: Vec<(bool, String, u64)> = std::fs::read_dir(path).map_err(|e| e.to_string())?.flatten()
        .filter_map(|e| {
            let name = e.file_name().into_string().ok()?;
            let kind = e.file_type().ok()?;
            (!secret(&name)).then(|| (kind.is_dir(), name, e.metadata().map_or(0, |m| m.len())))
        })
        .collect();
    entries.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.to_lowercase().cmp(&b.1.to_lowercase())));
    let cut = entries.len() > MAX_ENTRIES;
    entries.truncate(MAX_ENTRIES);
    Ok(json!({
        "path": path,
        "cut": cut,
        "entries": entries.into_iter().map(|(folder, name, size)| json!({ "name": name, "folder": folder, "size": size })).collect::<Vec<_>>(),
    }))
}

pub fn read_file(path: &std::path::Path) -> Result<Value, String> {
    use std::io::Read;
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let size = file.metadata().map_err(|e| e.to_string())?.len();
    let mut bytes = Vec::new();
    file.take(MAX_FILE).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    if bytes.contains(&0) {
        return Ok(json!({ "path": path, "size": size, "binary": true, "text": "" }));
    }
    Ok(json!({ "path": path, "size": size, "cut": size > MAX_FILE, "text": String::from_utf8_lossy(&bytes) }))
}

/// Stable idempotency key generated by a phone for offline-queued messages (16–64 ASCII `[0-9a-zA-Z_-]`).
pub fn valid_client_message_id(id: &str) -> bool {
    (16..=64).contains(&id.len())
        && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// How long a completed `clientMessageId` is remembered to suppress duplicate retries.
pub const DEDUP_TTL_SECS: u64 = 24 * 60 * 60;
/// Maximum remembered completed IDs per paired phone.
pub const DEDUP_MAX_PER_PEER: usize = 500;

#[derive(Debug, Clone, PartialEq)]
pub enum DedupBegin {
    Proceed,
    InFlight,
    Done(Value),
}

#[derive(Debug, Clone)]
enum DedupEntry {
    InFlight,
    Done { result: Value, at: u64 },
}

#[derive(Debug, Serialize, Deserialize)]
struct PersistedDedupEntry {
    peer: String,
    id: String,
    result: Value,
    at: u64,
}

/// Per-peer idempotency registry for phone `Action::Say` requests with `clientMessageId`.
pub struct MessageDedup {
    entries: HashMap<(String, String), DedupEntry>,
    path: Option<PathBuf>,
}

impl MessageDedup {
    pub fn in_memory() -> Self {
        Self { entries: HashMap::new(), path: None }
    }

    pub fn open(path: PathBuf) -> Self {
        let mut entries = HashMap::new();
        if let Ok(raw) = std::fs::read_to_string(&path)
            && let Ok(list) = serde_json::from_str::<Vec<PersistedDedupEntry>>(&raw)
        {
            for item in list {
                entries.insert((item.peer, item.id), DedupEntry::Done { result: item.result, at: item.at });
            }
        }
        Self { entries, path: Some(path) }
    }

    fn prune_expired(&mut self, now: u64) {
        self.entries.retain(|_, v| match v {
            DedupEntry::InFlight => true,
            DedupEntry::Done { at, .. } => now.saturating_sub(*at) <= DEDUP_TTL_SECS,
        });
    }

    pub fn begin(&mut self, peer: &str, id: &str, now: u64) -> DedupBegin {
        self.prune_expired(now);
        let key = (peer.to_string(), id.to_string());
        match self.entries.get(&key) {
            Some(DedupEntry::InFlight) => DedupBegin::InFlight,
            Some(DedupEntry::Done { result, .. }) => DedupBegin::Done(result.clone()),
            None => {
                self.entries.insert(key, DedupEntry::InFlight);
                DedupBegin::Proceed
            }
        }
    }

    pub fn finish(&mut self, peer: &str, id: &str, result: Value, now: u64) {
        self.prune_expired(now);
        self.entries.insert((peer.to_string(), id.to_string()), DedupEntry::Done { result, at: now });
        // Cap per-peer completed entries by dropping the oldest ones.
        let mut mine: Vec<(String, u64)> = self
            .entries
            .iter()
            .filter_map(|((p, k), v)| match v {
                DedupEntry::Done { at, .. } if p == peer => Some((k.clone(), *at)),
                _ => None,
            })
            .collect();
        if mine.len() > DEDUP_MAX_PER_PEER {
            mine.sort_by_key(|(_, at)| *at);
            let drop_count = mine.len() - DEDUP_MAX_PER_PEER;
            for (old_id, _) in mine.into_iter().take(drop_count) {
                self.entries.remove(&(peer.to_string(), old_id));
            }
        }
        if let Some(ref path) = self.path {
            self.persist(path);
        }
    }

    pub fn abort(&mut self, peer: &str, id: &str) {
        let key = (peer.to_string(), id.to_string());
        if matches!(self.entries.get(&key), Some(DedupEntry::InFlight)) {
            self.entries.remove(&key);
        }
    }

    fn persist(&self, path: &Path) {
        let list: Vec<PersistedDedupEntry> = self
            .entries
            .iter()
            .filter_map(|((peer, id), v)| match v {
                DedupEntry::Done { result, at } => Some(PersistedDedupEntry {
                    peer: peer.clone(),
                    id: id.clone(),
                    result: result.clone(),
                    at: *at,
                }),
                DedupEntry::InFlight => None,
            })
            .collect();
        let Ok(bytes) = serde_json::to_vec(&list) else { return };
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let tmp = path.with_extension("json.tmp");
        if std::fs::write(&tmp, bytes).is_ok() {
            let _ = std::fs::rename(&tmp, path);
        }
    }
}

/// Largest file from a phone.
const MAX_UPLOAD: u64 = 40 * 1024 * 1024;

/// Appends one piece to the file `id`. Pieces come in order; anything else is refused.
pub fn upload(dir: &std::path::Path, id: &str, name: &str, offset: u64, data: &[u8]) -> Result<std::path::PathBuf, String> {
    use std::io::Write;
    // Only the last part of the name and only plain characters: it becomes a path.
    let name: String = name.rsplit(['/', '\\']).next().unwrap_or_default().chars()
        .map(|c| if c.is_alphanumeric() || "._- ".contains(c) { c } else { '_' }).take(80).collect();
    let name = name.trim_matches(['.', ' ']);
    let folder = dir.join(id);
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let path = folder.join(if name.is_empty() { "plik" } else { name });
    let mut open = std::fs::OpenOptions::new();
    open.append(true);
    // The first piece makes the file and never writes into one that is there.
    let mut file = if offset == 0 { open.create_new(true) } else { &mut open }.open(&path).map_err(|e| e.to_string())?;
    let size = file.metadata().map_err(|e| e.to_string())?.len();
    if size != offset || size + data.len() as u64 > MAX_UPLOAD {
        return Err("the file came in the wrong order or is too large".into());
    }
    file.write_all(data).map_err(|e| e.to_string())?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{chat::ChatEvent as E, mirror::Past};

    #[test]
    fn every_action_needs_its_own_right() {
        let only = |f: fn(&mut Rights)| { let mut r = Rights::default(); f(&mut r); r };
        let screen = Action::Screen { width: 800, after: None };
        let sleep = Action::Power { act: PowerAct::Sleep };
        let chat = Action::Chat { slug: "a".into(), after: None, have: None, cards: false };
        assert!(only(|r| r.screen = true).allows(screen.right()));
        assert!(!only(|r| r.sessions = true).allows(screen.right()));
        assert!(!only(|r| r.screen = true).allows(sleep.right()));
        assert!(!only(|r| r.power = true).allows(chat.right()));
        assert!(!only(|r| r.sessions = true).allows(Action::Clipboard.right()));
        // Saying yes to an agent is not the same as writing to it.
        let answer = Action::Answer { slug: "a".into(), request: "1".into(), allow: true, always: false, answers: BTreeMap::new() };
        assert!(!only(|r| r.sessions = true).allows(answer.right()) && only(|r| r.approvals = true).allows(answer.right()));
        assert!(!answer.while_locked());
        let inbox = |act: Value| serde_json::from_value::<Action>(json!({ "kind": "inbox", "act": act })).unwrap();
        let (list, yes) = (inbox(Value::Null), inbox(json!({ "act": "answer", "id": "1", "allow": true })));
        assert!(only(|r| r.sessions = true).allows(list.right()) && !only(|r| r.sessions = true).allows(yes.right()));
        assert!(only(|r| r.approvals = true).allows(yes.right()) && !list.while_locked() && !yes.while_locked());
        assert!(list.check().is_ok() && yes.check().is_ok() && inbox(json!({ "act": "seen", "chat": "a" })).check().is_ok());
        for wrong in [json!({ "act": "phone", "what": "call", "on": false }), json!({ "act": "mute", "chat": "", "on": true }), json!({ "act": "mute", "chat": "a".repeat(2000), "on": true })] {
            assert!(inbox(wrong).check().is_err(), "it would be written into the settings of the owner");
        }
        let row = |kind: &str, part: &str| json!({ "kind": kind, "part": part, "text": "t", "command": "rm x", "request": "r", "answers": ["Tak"] });
        let whole = json!({ "rows": [row("approval", "waiting"), row("approval", "earlier"), row("question", "waiting"), row("finished", "finished")], "dots": ["a"], "muted": ["b"] });
        let seen = |r: Rights| { let mut data = whole.clone(); Action::keep_within(r, &mut data); data };
        assert_eq!(seen(Rights { sessions: true, approvals: true, ..Default::default() }), whole);
        assert_eq!(seen(only(|r| r.approvals = true)), json!({ "rows": [row("approval", "waiting")], "dots": [], "muted": [] }));
        let sessions = seen(only(|r| r.sessions = true));
        assert_eq!(sessions["rows"][0], json!({ "kind": "approval", "part": "waiting", "text": "", "command": "", "request": "", "answers": [] }));
        assert_eq!((&sessions["rows"][2], &sessions["dots"]), (&whole["rows"][2], &whole["dots"]));
        assert!(Rights::default().allows(Action::Computer.right()));
        assert!(!chat.while_locked() && !screen.while_locked() && sleep.while_locked());
        // "Always available" changes a setting of the owner.
        assert!(!Action::KeepAwake { on: true }.while_locked());
        for act in [json!({ "act": "start", "hour": 7 }), json!({ "act": "end" })] {
            let evening = serde_json::from_value::<Action>(json!({ "kind": "evening", "act": act })).unwrap();
            assert!(only(|r| r.power = true).allows(evening.right()) && !only(|r| r.sessions = true).allows(evening.right()));
            assert!(!evening.while_locked() && !evening.in_window());
        }
    }

    #[test]
    fn actions_read_the_json_of_the_phone() {
        let read = |v: Value| serde_json::from_value::<Action>(v).unwrap();
        assert_eq!(read(json!({ "kind": "power", "act": "screenOn" })), Action::Power { act: PowerAct::ScreenOn });
        assert_eq!(
            read(json!({ "kind": "input", "events": [{ "kind": "move", "dx": 1.5, "dy": -2 }, { "kind": "click" }] })),
            Action::Input { events: vec![Input::Move { dx: 1.5, dy: -2. }, Input::Click { right: false, double: false }] }
        );
        use crate::evening::{Act, AwayMode};
        assert_eq!(read(json!({ "kind": "evening", "act": { "act": "start", "hour": 7 } })), Action::Evening { act: Act::Start { hour: Some(7), lid: None, mode: None, duration_min: None } });
        assert_eq!(read(json!({ "kind": "evening", "act": { "act": "start", "hour": 8, "lid": false } })), Action::Evening { act: Act::Start { hour: Some(8), lid: Some(false), mode: None, duration_min: None } });
        assert_eq!(read(json!({ "kind": "evening", "act": { "act": "start", "mode": "hour", "durationMin": 60 } })), Action::Evening { act: Act::Start { hour: None, lid: None, mode: Some(AwayMode::Hour), duration_min: Some(60) } });
        assert_eq!(read(json!({ "kind": "evening", "act": { "act": "end" } })), Action::Evening { act: Act::End });
        assert!(serde_json::from_value::<Action>(json!({ "kind": "shell", "command": "ls" })).is_err());
        for ask in [json!({ "kind": "background" }), json!({ "kind": "stopBackground", "token": "a".repeat(32) })] {
            let action = read(ask.clone());
            assert!(action.in_window() && action.right() == Right::Sessions && !action.while_locked() && action.check().is_ok());
            assert_eq!(json!(action), ask);
        }
        assert!(read(json!({ "kind": "stopBackground", "token": "p:1" })).check().is_err());
        // The window learns that the words of a message are a bot's report, not an order of the owner.
        let quoted = read(json!({ "kind": "say", "slug": "bot:b1", "text": "x", "quote": true }));
        assert_eq!(serde_json::to_value(quoted).unwrap()["quote"], json!(true));
    }

    #[test]
    fn unlocking_needs_a_right_of_its_own_and_its_password_is_never_printed() {
        let action = serde_json::from_value::<Action>(json!({ "kind": "unlock", "password": "tajne" })).unwrap();
        assert!(!format!("{action:?}").contains("tajne"));
        let rest = Rights { sessions: true, approvals: true, screen: true, power: true, unlock: false, files: true };
        assert!(!rest.allows(action.right()));
        assert!(Rights { unlock: true, ..rest }.allows(action.right()));
        // A phone paired before this right existed does not have it.
        let old: Rights = serde_json::from_value(json!({ "sessions": true, "power": true })).unwrap();
        assert!(!old.unlock);
        let ok = |p: &str| Action::Unlock { password: Secret(p.into()) }.check().is_ok();
        assert!(ok("zażółć 1!"));
        assert!(!ok("") && !ok("a\nb") && !ok(&"a".repeat(257)));
    }

    #[test]
    fn the_window_chooses_accounts_and_an_older_phone_names_none() {
        let read = |v: Value| serde_json::from_value::<Action>(v).unwrap();
        for action in [read(json!({ "kind": "chatAccount", "slug": "desk-claude-1" })), read(json!({ "kind": "setChatAccount", "slug": "talk:c1", "account": "claude-biuro" }))] {
            assert!(action.in_window() && matches!(action.right(), Right::Sessions) && !action.while_locked());
        }
        let old = read(json!({ "kind": "newSession", "project": "/p", "agent": "claude" }));
        assert!(matches!(old, Action::NewSession { account: None, .. }));
        // The window gets the action as it was read, the account too.
        let talk = read(json!({ "kind": "newTalk", "text": "Hej", "account": "claude-biuro" }));
        assert_eq!(json!(talk)["account"], "claude-biuro");
        assert!(json!(read(json!({ "kind": "newTalk", "text": "Hej" }))).get("account").is_none());
    }

    #[test]
    fn a_conversation_without_a_terminal_belongs_to_the_window() {
        let read = |v: Value| serde_json::from_value::<Action>(v).unwrap();
        assert!(read(json!({ "kind": "chat", "slug": "talk:chat-1" })).in_window());
        assert!(!read(json!({ "kind": "chat", "slug": "desk-claude-1" })).in_window());
        let lead = read(json!({ "kind": "setManager", "slug": "desk-claude-1", "on": true }));
        assert!(lead.in_window() && matches!(lead.right(), Right::Sessions));
        let talk = read(json!({ "kind": "newTalk", "text": "cześć" }));
        assert!(talk.in_window() && talk.check().is_ok());
        assert!(read(json!({ "kind": "newTalk", "text": " " })).check().is_err());
        assert!(read(json!({ "kind": "saveBot", "bot": { "name": "A" } })).check().is_ok());
        assert!(read(json!({ "kind": "saveBot", "bot": "A" })).check().is_err());
        // An older phone does not ask for the conversations held by voice; the window hears when a newer one does.
        assert_eq!(json!(read(json!({ "kind": "talks" }))), json!({ "kind": "talks" }));
        let voice = read(json!({ "kind": "talks", "voice": true }));
        assert_eq!(json!(voice), json!({ "kind": "talks", "voice": true }));
        assert!(voice.in_window() && voice.right() == Right::Sessions && !voice.while_locked());
    }

    #[test]
    fn a_swarm_is_led_from_the_phone_through_the_window() {
        let read = |v: Value| serde_json::from_value::<Action>(v).unwrap();
        let act = |act: Value| read(json!({ "kind": "swarmAct", "run": "r1", "act": act }));
        for action in [read(json!({ "kind": "swarms" })), read(json!({ "kind": "swarm", "run": "r1", "after": 7 })), act(json!({ "do": "stopRole", "role": "robi~2" })), act(json!({ "do": "resumeRole", "role": "robi~2" })), act(json!({ "do": "pause" })), act(json!({ "do": "resume" })), act(json!({ "do": "stop" })), act(json!({ "do": "say", "text": "Hej" }))] {
            assert!(action.in_window() && action.right() == Right::Sessions && !action.while_locked() && action.check().is_ok());
        }
        // Starting work that asks nobody, a decision of the owner and the main branch need the right to approve.
        let start = json!({ "kind": "startSwarm", "project": "/p", "id": "zwroty", "hash": "h1", "maxSessions": 5, "endAt": "18:00" });
        for action in [read(start.clone()), act(json!({ "do": "answer", "question": 1, "text": "Tak" })), act(json!({ "do": "merge" })), act(json!({ "do": "unmerge" })), act(json!({ "do": "fix", "text": "Popraw odstęp" }))] {
            assert!(action.in_window() && action.right() == Right::Approvals && !action.while_locked() && action.check().is_ok());
        }
        let mut many = start;
        many["maxSessions"] = json!(13);
        assert!(read(many).check().is_err());
        assert!(act(json!({ "do": "say", "text": " " })).check().is_err() && act(json!({ "do": "fix", "text": "a".repeat(MAX_TEXT + 1) })).check().is_err());
        // The window reads the same words as the phone wrote.
        assert_eq!(json!(act(json!({ "do": "answer", "question": 1, "text": "Tak" }))), json!({ "kind": "swarmAct", "run": "r1", "act": { "do": "answer", "question": 1, "text": "Tak" } }));
        assert_eq!(json!(act(json!({ "do": "say", "text": "Hej" })))["act"], json!({ "do": "say", "text": "Hej" }));
    }

    #[test]
    fn odd_keys_and_floods_are_refused() {
        let key = |key: &str| Action::Key { slug: "s".into(), key: key.into() }.check().is_ok();
        assert!(key("Escape") && key("C-c"));
        assert!(!key("C-C") && !key("; kill-server") && !key("C-"));
        let click = Input::Click { right: false, double: false };
        assert!(Action::Input { events: vec![click.clone(); MAX_EVENTS] }.check().is_ok());
        assert!(Action::Input { events: vec![click; MAX_EVENTS + 1] }.check().is_err());
    }

    #[test]
    fn a_turn_keeps_its_steps_text_and_files() {
        let call = |id: &str, name: &str, input: &str| E::ToolCall {
            id: id.into(), name: name.into(), input: input.into(), file_paths: vec![], recorded_at: None, parent: None, changes: vec![],
        };
        let past = [
            (1, E::UserMessage { text: "napraw".into() }),
            (2, E::TextDelta { text: "Patrzę.".into() }),
            (3, call("1", "Bash", r#"{"command":"pnpm test\nls"}"#)),
            (7, E::ToolResult { id: "1".into(), ok: false, output: String::new(), file_paths: vec![], changes: vec![], ms: None }),
            (8, call("2", "Read", r#"{"file_path":"/a/b.ts"}"#)),
            (9, E::TextDelta { text: "Go".into() }),
            (9, E::TextDelta { text: "towe".into() }),
            (9, E::ToolResult { id: "2".into(), ok: true, output: String::new(), file_paths: vec![], changes: vec![], ms: None }),
        ];
        let (turns, ..) = turns(past.into_iter().map(|(at, event)| Past { at, event }).collect());
        assert_eq!(turns.len(), 1);
        assert_eq!((turns[0].user.as_str(), turns[0].started, turns[0].ended), ("napraw", 1, 9));
        assert_eq!(turns[0].blocks, vec![
            Block::Text { text: "Patrzę.".into() },
            Block::Step { name: "Bash".into(), detail: "pnpm test".into(), command: true, state: Some("failed"), ms: Some(4), id: None },
            Block::Step { name: "Read".into(), detail: "/a/b.ts".into(), command: false, state: None, ms: None, id: None },
            Block::Text { text: "Gotowe".into() },
        ]);
        assert_eq!(json!(turns[0].blocks[2]), json!({ "kind": "step", "name": "Read", "detail": "/a/b.ts" }));
    }

    #[test]
    fn a_turn_tells_the_plan_what_failed_and_where_the_changes_are() {
        use crate::chat::{PlanStep, StepStatus, changes::{ChangeKind, FileChange, Hunk}};
        let edit = |id: &str| E::ToolCall {
            id: id.into(), name: "Edit".into(), input: "{}".into(), file_paths: vec!["/a/b.ts".into()], recorded_at: None, parent: None, changes: vec![],
        };
        let result = |id: &str, ok: bool, hunks: Vec<Hunk>| E::ToolResult {
            id: id.into(), ok, output: String::new(), file_paths: vec![], ms: None,
            changes: vec![FileChange { path: "/a/b.ts".into(), kind: ChangeKind::Update, moved: None, added: 1, removed: 0, hunks, cut: false }],
        };
        let hunk = |old: usize, new: usize, lines: usize| Hunk { old, new, lines: vec!["+x".into(); lines] };
        let step = |text: &str, status| PlanStep { text: text.into(), status };
        let past = [
            E::Plan { steps: vec![step("Stary", StepStatus::Running)] },
            edit("1"), result("1", true, vec![hunk(3, 3, 2), hunk(9, 11, 1)]),
            edit("2"), result("2", false, vec![hunk(1, 1, 1)]),
            edit("3"), result("3", true, vec![hunk(40, 43, MAX_FILE_LINES), hunk(90, 93, 1)]),
            E::Plan { steps: vec![step("Znaleźć\nbłąd", StepStatus::Done), step("Testy", StepStatus::Pending)] },
        ];
        let (turns, ..) = turns(past.into_iter().map(|event| Past { at: 1, event }).collect());
        let turn = json!(turns[0]);
        assert_eq!(turn["plan"], json!([{ "text": "Znaleźć błąd", "status": "done" }, { "text": "Testy", "status": "pending" }]));
        let states: Vec<&Value> = turn["blocks"].as_array().unwrap().iter().map(|b| &b["state"]).collect();
        assert_eq!(states, [&Value::Null, &json!("failed"), &Value::Null]);
        let file = &turn["files"][0];
        assert_eq!(file["parts"], json!([{ "from": 0, "old": 3, "new": 3 }, { "from": 2, "old": 9, "new": 11 }, { "from": 3, "old": 40, "new": 43 }]));
        assert_eq!((file["added"].as_u64(), file["lines"].as_array().unwrap().len()), (Some(2), MAX_FILE_LINES));
    }

    #[test]
    fn a_picture_that_the_agent_had_made_is_a_block_of_its_own() {
        let call = |id: &str, name: &str, input: &str| E::ToolCall {
            id: id.into(), name: name.into(), input: input.into(), file_paths: vec![], recorded_at: None, parent: None, changes: vec![],
        };
        let result = |id: &str, ok: bool, output: &str| E::ToolResult { id: id.into(), ok, output: output.into(), file_paths: vec![], changes: vec![], ms: None };
        let ask = r#"{"description":"Latawiec","shape":"4:3"}"#;
        let answer = r#"{"picture":"p1","version":1,"name":"Latawiec","shape":"4:3","from":"Antigravity","leftInChat":4,"next":"x"}"#;
        let past = [
            call("1", "mcp__desk__make_picture", ask), result("1", true, answer),
            call("2", "exec", "await tools.mcp__desk__make_picture({shape: '1:1'})"),
            result("2", true, &format!("Script completed\nOutput:\n{}", json!([{ "type": "text", "text": answer }]))),
            call("3", "mcp__desk__make_picture", ask), result("3", false, "Error: Limit się skończył.\nDraw a card instead."),
            call("4", "mcp__desk__make_picture", ask),
            E::UserMessage { text: "dalej".into() },
            call("5", "mcp__desk__make_picture", "{}"),
        ];
        let (turns, ..) = turns(past.into_iter().map(|event| Past { at: 1, event }).collect());
        let blocks = json!(turns.iter().flat_map(|t| &t.blocks).collect::<Vec<_>>());
        assert_eq!(blocks[0], json!({ "kind": "picture", "state": "made", "shape": "4:3", "id": "p1", "name": "Latawiec", "from": "Antigravity", "left": 4 }));
        assert_eq!((&blocks[1]["state"], &blocks[1]["shape"], &blocks[1]["id"]), (&json!("made"), &json!("1:1"), &json!("p1")));
        assert_eq!(blocks[2], json!({ "kind": "picture", "state": "failed", "shape": "4:3", "text": "Limit się skończył." }));
        assert_eq!(blocks[3]["state"], "failed", "nothing draws it any more");
        assert_eq!(blocks[4], json!({ "kind": "picture", "state": "drawing", "shape": "16:9" }));

        let save = serde_json::from_value::<Action>(json!({ "kind": "savePicture", "slug": "a", "id": "p1" })).unwrap();
        assert!(save.right() == Right::Files && !save.while_locked() && !save.in_window() && save.check().is_ok());
        assert!(Action::SavePicture { slug: "a".into(), id: String::new() }.check().is_err());
    }

    #[test]
    fn a_phone_gets_only_the_turns_that_it_does_not_keep() {
        let whole = json!({ "rev": "1", "turns": [{ "user": "a" }, { "user": "b" }, { "user": "a" }] });
        let read = |have: Option<Vec<String>>| { let mut chat = whole.clone(); only_new(&mut chat, have.as_ref()); chat };
        assert_eq!(read(None), whole, "an older phone reads it all");
        let first = read(Some(vec![]));
        assert_eq!((&first["turns"], &first["rev"]), (&whole["turns"], &whole["rev"]));
        let revs: Vec<String> = serde_json::from_value(first["revs"].clone()).unwrap();
        assert!(revs.len() == 3 && revs[0] == revs[2] && revs[0] != revs[1]);
        let next = read(Some(revs[..1].to_vec()));
        assert_eq!((&next["turns"], &next["revs"]), (&json!([{ "user": "b" }]), &first["revs"]));
        // The same conversation needs no answer with turns, and one without them is left as it is.
        let mut same = json!({ "rev": "1", "same": true });
        only_new(&mut same, Some(&revs));
        assert_eq!(same, json!({ "rev": "1", "same": true }));
        let ask = |have: Vec<String>| Action::Chat { slug: "a".into(), after: None, have: Some(have), cards: false }.check();
        assert!(ask(revs.clone()).is_ok() && ask(vec!["a".repeat(17)]).is_err() && ask(vec![String::new(); MAX_TURNS + 1]).is_err());
        assert_eq!(json!(Action::Chat { slug: "a".into(), after: None, have: None, cards: false }), json!({ "kind": "chat", "slug": "a", "after": null }));
    }

    #[test]
    fn older_phones_get_plain_text_instead_of_desk_karta_blocks() {
        let mut payload = json!({
            "turns": [{
                "blocks": [{
                    "kind": "text",
                    "text": "Krótki wstęp.\n\n```desk-karta\n{\"karta\":\"prace\",\"tytul\":\"Stan prac\",\"tekst\":\"2 gotowe, 1 stoi\"}\n```\n\nKoniec."
                }]
            }]
        });
        strip_chat_cards(&mut payload);
        let text = payload["turns"][0]["blocks"][0]["text"].as_str().unwrap();
        assert!(!text.contains("desk-karta"));
        assert!(text.contains("Krótki wstęp."));
        assert!(text.contains("2 gotowe, 1 stoi"));
        assert!(text.contains("Koniec."));
    }

    #[test]
    fn a_command_gives_the_end_of_what_it_wrote_in_its_own_turn() {
        let call = |id: &str, name: &str| E::ToolCall {
            id: id.into(), name: name.into(), input: "{}".into(), file_paths: vec![], recorded_at: None, parent: None, changes: vec![],
        };
        let wrote = |id: &str, output: &str| E::ToolResult { id: id.into(), ok: true, output: output.into(), file_paths: vec![], changes: vec![], ms: None };
        let long = (0..300).map(|n| format!("linia {n}\n")).collect::<String>();
        let past: Vec<Past> = [
            (1, E::UserMessage { text: "a".into() }), (2, call("item_1", "exec")), (3, wrote("item_1", "pierwszy\n")), (4, call("r", "Read")), (5, wrote("r", "tajny plik")),
            (6, E::UserMessage { text: "b".into() }), (7, call("item_1", "exec")), (8, wrote("item_1", &long)), (9, call("item_2", "exec")), (9, wrote("item_2", " \n")),
        ].into_iter().map(|(at, event)| Past { at, event }).collect();
        assert_eq!(output(&past, 1, "item_1"), json!({ "text": "pierwszy", "cut": false }));
        let second = output(&past, 6, "item_1");
        let text = second["text"].as_str().unwrap();
        assert!(second["cut"] == true && text.starts_with("linia 100\n") && text.ends_with("linia 299"));
        for (turn, id) in [(5, "item_1"), (1, "r"), (1, "item_2")] {
            assert_eq!(output(&past, turn, id), json!({ "text": "", "cut": false }));
        }
        let wide = ending(&"ż".repeat(OUTPUT_CHARS + 5));
        assert!(wide["cut"] == true && wide["text"].as_str().unwrap().chars().count() == OUTPUT_CHARS);
        assert_eq!(ending(&"x".repeat(OUTPUT_CHARS))["cut"], false);
        // Only a command that wrote something can be opened.
        let (turns, ..) = turns(past);
        let ids: Vec<Value> = turns.iter().flat_map(|t| &t.blocks).map(|b| json!(b)["id"].clone()).collect();
        assert_eq!(ids, [json!("item_1"), Value::Null, json!("item_1"), Value::Null]);
    }

    #[test]
    fn a_picture_needs_the_right_to_files_and_what_a_command_wrote_the_one_to_sessions() {
        let read = |v: Value| serde_json::from_value::<Action>(v).unwrap();
        let picture = |path: &str, width: u32| read(json!({ "kind": "picture", "slug": "a", "path": path, "width": width, "offset": 0 }));
        assert!(picture("a.png", 1080).right() == Right::Files && !picture("a.png", 1080).while_locked() && !picture("a.png", 1080).in_window());
        assert!(picture("a.png", 1080).check().is_ok());
        assert!(picture("", 1080).check().is_err() && picture("a.png", 0).check().is_err() && picture("a.png", 60_000).check().is_err());
        assert!(picture(&"a".repeat(5000), 1080).check().is_err());
        let step = |slug: &str, id: &str| read(json!({ "kind": "step", "slug": slug, "turn": 1, "id": id }));
        assert!(step("a", "1").right() == Right::Sessions && !step("a", "1").while_locked() && step("talk:1", "1").in_window() && !step("a", "1").in_window());
        assert!(step("a", "1").check().is_ok() && step("a", "").check().is_err() && step("a", &"1".repeat(201)).check().is_err());
        assert_eq!(json!(step("a", "1")), json!({ "kind": "step", "slug": "a", "turn": 1, "id": "1" }), "the window reads the same words");
    }

    #[test]
    fn only_the_last_answer_can_still_run_a_command() {
        let call = |id: &str| E::ToolCall {
            id: id.into(), name: "exec_command".into(), input: "ls".into(), file_paths: vec![], recorded_at: None, parent: None, changes: vec![],
        };
        let past = [E::UserMessage { text: "a".into() }, call("1"), E::UserMessage { text: "b".into() }, call("2")];
        let (turns, ..) = turns(past.into_iter().map(|event| Past { at: 1, event }).collect());
        let state = |turn: usize| match &turns[turn].blocks[0] { Block::Step { state, .. } => *state, other => panic!("{other:?}") };
        assert_eq!((state(0), state(1)), (None, Some("running")));
    }

    #[test]
    fn what_lets_an_agent_work_without_asking_needs_the_right_to_approve() {
        let read = |v: Value| serde_json::from_value::<Action>(v).unwrap();
        let talk = |permission: &str| read(json!({ "kind": "newTalk", "text": "cześć", "permission": permission })).right();
        assert_eq!((talk("yolo"), talk("read")), (Right::Approvals, Right::Sessions));
        assert_eq!(read(json!({ "kind": "newTalk", "text": "cześć" })).right(), Right::Sessions);
        let bot = |permission: &str| read(json!({ "kind": "saveBot", "id": "1", "bot": { "name": "A", "permission": permission } })).right();
        assert_eq!((bot("yolo"), bot("ask")), (Right::Approvals, Right::Sessions));
        let run = read(json!({ "kind": "botRun", "id": "1" }));
        assert!(run.in_window() && run.right() == Right::Sessions && !run.while_locked());
        let shield = read(json!({ "kind": "setPermission", "slug": "a", "permission": "ask" }));
        assert!(shield.in_window() && shield.right() == Right::Approvals && !shield.while_locked());
        assert!(serde_json::from_value::<Action>(json!({ "kind": "setPermission", "slug": "a", "permission": "root" })).is_err());
        let queue = read(json!({ "kind": "queue", "slug": "a", "id": "q1", "mode": "remove" }));
        assert!(queue.in_window() && queue.right() == Right::Sessions);
        assert_eq!(json!(queue), json!({ "kind": "queue", "slug": "a", "id": "q1", "mode": "remove" }), "the window reads the same words");
        // Looking at a mockup is reading; a decision lets the agent build.
        let look = read(json!({ "kind": "mockup", "id": "m", "version": 1, "offset": 0 }));
        let decide = read(json!({ "kind": "decideMockup", "id": "m", "version": 1, "verdict": "changes", "note": "x" }));
        assert!(!look.in_window() && look.right() == Right::Sessions && decide.right() == Right::Approvals);
        assert!(!look.while_locked() && !decide.while_locked());
    }

    #[test]
    fn messages_between_sessions_are_no_steps() {
        let send = |to: &str| E::ToolCall {
            id: "1".into(), name: "SendMessage".into(), input: json!({"to": to, "message": "Gotowe?"}).to_string(),
            file_paths: vec![], recorded_at: None, parent: None, changes: vec![],
        };
        let past = [
            E::PeerMessage { from: "Worker A".into(), address: "uds:/tmp/a.sock".into(), text: "Mam wynik".into() },
            send("Worker A"), send("uds:/tmp/a.sock"),
        ];
        let (turns, ..) = turns(past.into_iter().map(|event| Past { at: 1, event }).collect());
        let peer = |sent, who: &str, text: &str| Block::Peer { sent, who: who.into(), text: text.into() };
        assert_eq!(turns[0].blocks, vec![peer(false, "Worker A", "Mam wynik"), peer(true, "Worker A", "Gotowe?"), peer(true, "", "Gotowe?")]);
    }

    #[test]
    fn an_upload_grows_in_order_and_stays_in_its_folder() {
        let dir = tempfile::tempdir().unwrap();
        let path = upload(dir.path(), "a1", "../../.ssh/zdjęcie 1.jpg", 0, b"ab").unwrap();
        assert_eq!(path, dir.path().join("a1").join("zdjęcie 1.jpg"));
        assert_eq!(upload(dir.path(), "a1", "zdjęcie 1.jpg", 2, b"cd").unwrap(), path);
        assert_eq!(std::fs::read(&path).unwrap(), b"abcd");
        assert!(upload(dir.path(), "a1", "zdjęcie 1.jpg", 9, b"x").is_err());
        assert!(upload(dir.path(), "a1", "zdjęcie 1.jpg", 0, b"x").is_err());
    }

    #[test]
    fn files_stay_inside_projects_and_away_from_secrets() {
        let tmp = tempfile::tempdir().unwrap();
        let (project, other) = (tmp.path().join("project"), tmp.path().join("other"));
        std::fs::create_dir_all(&project).unwrap();
        std::fs::create_dir_all(&other).unwrap();
        let secrets = [".env.local", ".npmrc", "id_ed25519", "Credentials.json", "app.keystore"];
        for file in secrets.iter().map(|s| project.join(s)).chain([project.join("a.txt"), project.join(".gitignore"), other.join("b.txt")]) {
            std::fs::write(file, "x").unwrap();
        }
        let roots = [project.clone()];
        let ok = |p: &std::path::Path| allowed_path(p.to_str().unwrap(), &roots, &other).is_ok();
        assert!(ok(&project) && ok(&project.join("a.txt")) && ok(&project.join(".gitignore")));
        assert!(secrets.iter().all(|s| !ok(&project.join(s))));
        assert!(!ok(&project.join("../other/b.txt")));
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(other.join("b.txt"), project.join("link.png")).unwrap();
            assert!(!ok(&project.join("link.png")), "a link leads out of the project");
            std::fs::remove_file(project.join("link.png")).unwrap();
        }
        let listed = list_files(&project).unwrap()["entries"].as_array().unwrap().len();
        assert_eq!(listed, 2);
    }

    #[test]
    fn a_place_on_another_computer_is_refused_before_it_is_touched() {
        let tmp = tempfile::tempdir().unwrap();
        let refused = |path: &str| allowed_path(path, &[tmp.path().to_path_buf()], tmp.path()).is_err_and(|e| e == "this folder is not a project in Desk");
        assert!(refused("//host.invalid/share/a.png"));
        #[cfg(windows)]
        for path in [r"\\host.invalid\share\a.png", r"\\?\UNC\host.invalid\share\a.png", r"\\.\pipe\a", r"\\.\PhysicalDrive0"] {
            assert!(refused(path), "{path}");
        }
    }

    #[test]
    fn a_session_in_the_home_folder_does_not_open_the_account() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("me");
        let project = home.join("project");
        std::fs::create_dir_all(&project).unwrap();
        std::fs::write(home.join("notes.txt"), "x").unwrap();
        let roots = [tmp.path().to_path_buf(), home.clone(), project.clone()];
        let ok = |p: &std::path::Path| allowed_path(p.to_str().unwrap(), &roots, &home).is_ok();
        assert!(ok(&project));
        assert!(!ok(&home) && !ok(&home.join("notes.txt")));
    }

    #[test]
    fn secret_actions_parse_and_validate() {
        let create: Action = serde_json::from_str(
            r#"{"kind":"secret_create","label":"STRIPE_KEY","value":"sk_test_123456","conversationId":"c1"}"#,
        )
        .unwrap();
        assert!(create.check().is_ok());

        let empty_create: Action = serde_json::from_str(
            r#"{"kind":"secret_create","label":" ","value":"sk_test_123456"}"#,
        )
        .unwrap();
        assert!(empty_create.check().is_err());

        let bad_revoke: Action =
            serde_json::from_str(r#"{"kind":"secret_revoke","id":"../bad"}"#).unwrap();
        assert!(bad_revoke.check().is_err());
    }

    #[test]
    fn adopt_and_detach_actions_parse_and_validate() {
        let adopt: Action = serde_json::from_str(
            r#"{"kind":"adoptSession","slug":"sess-1","managerSlug":"mgr-1","summary":"Refaktor cache"}"#,
        )
        .unwrap();
        assert!(adopt.check().is_ok());

        let same_slug: Action = serde_json::from_str(
            r#"{"kind":"adoptSession","slug":"mgr-1","managerSlug":"mgr-1"}"#,
        )
        .unwrap();
        assert!(same_slug.check().is_err());

        let detach: Action = serde_json::from_str(
            r#"{"kind":"detachSession","slug":"sess-1","managerSlug":"mgr-1"}"#,
        )
        .unwrap();
        assert!(detach.check().is_ok());
    }

    #[test]
    fn say_client_message_id_validates_and_deduplicates_per_peer() {
        let ok: Action = serde_json::from_str(
            r#"{"kind":"say","slug":"s1","text":"hej","clientMessageId":"a1b2c3d4e5f6a7b8c9d0"}"#,
        )
        .unwrap();
        assert!(ok.check().is_ok());

        let too_short: Action = serde_json::from_str(
            r#"{"kind":"say","slug":"s1","text":"hej","clientMessageId":"short"}"#,
        )
        .unwrap();
        assert!(too_short.check().is_err());

        let bad_chars: Action = serde_json::from_str(
            r#"{"kind":"say","slug":"s1","text":"hej","clientMessageId":"../../etc/passwd1234"}"#,
        )
        .unwrap();
        assert!(bad_chars.check().is_err());

        let mut dedup = MessageDedup::in_memory();
        assert_eq!(dedup.begin("phone-a", "msg-0000000000000001", 100), DedupBegin::Proceed);
        assert_eq!(dedup.begin("phone-a", "msg-0000000000000001", 101), DedupBegin::InFlight);
        // Another paired phone with the same ID is isolated.
        assert_eq!(dedup.begin("phone-b", "msg-0000000000000001", 101), DedupBegin::Proceed);
        dedup.finish("phone-a", "msg-0000000000000001", json!({}), 102);
        assert_eq!(dedup.begin("phone-a", "msg-0000000000000001", 103), DedupBegin::Done(json!({})));
        // Aborted in-flight entry can be retried.
        dedup.abort("phone-b", "msg-0000000000000001");
        assert_eq!(dedup.begin("phone-b", "msg-0000000000000001", 104), DedupBegin::Proceed);
        // Expired entry after TTL is pruned.
        assert_eq!(
            dedup.begin("phone-a", "msg-0000000000000001", 102 + DEDUP_TTL_SECS + 1),
            DedupBegin::Proceed
        );
    }
}
