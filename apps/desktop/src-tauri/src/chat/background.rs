//! What Claude of a chat left working in the background: commands, watches and helpers; and the command its answer
//! waits for now. The CLI tells about them by
//! itself between its lines, and stops one when Desk asks (`stop_task`); Desk never signals a process here.
//! The list outlives the process of the agent. A command does too, but nobody watches it any more: it becomes `lost`,
//! which the window shows as "?" and never as nothing. What a command prints goes to the screen alone.

use super::control::{command_name, line};
use super::{Agent, Chat, Chats};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tauri::State;

/// How long a finished one stays on the list, in ms.
const KEPT: u64 = 60 * 60 * 1000;
/// Commands the agent has run lately: what a command is comes before its number.
const CALLS: usize = 64;
const MOST: usize = 200;
const MOST_LOST: usize = 20;
const LINES: usize = 5;
/// The commands of sessions that are closed. No chat has this id.
const CLOSED: &str = "closed";

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Command,
    /// It waits for something and wakes the agent up (`Monitor`).
    Watch,
    /// An agent of the agent. It lives in the process of the agent and ends with it.
    Helper,
    Other,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Stage {
    Running,
    Stopping,
    /// The person asked for the end and it still works.
    Refused,
    Done,
    Error,
    /// Not by the person.
    Stopped,
    Owner,
    /// The CLI did not say how.
    Ended,
}

impl Stage {
    fn open(self) -> bool {
        matches!(self, Self::Running | Self::Stopping | Self::Refused)
    }
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub(crate) id: String,
    /// The same helper can be woken up again under its old id.
    #[serde(skip)]
    pub(crate) run: String,
    pub(crate) name: String,
    /// Empty for a helper, or when Desk did not see it start.
    pub(crate) command: String,
    pub(crate) kind: Kind,
    /// In ms, like `until`.
    pub(crate) since: u64,
    pub(crate) until: Option<u64>,
    pub(crate) stage: Stage,
    /// The answer waits for it: it does not work in the background, and wakes nobody up.
    pub(crate) answer: bool,
    pub(crate) reason: Option<String>,
    /// The agent has read that the person stopped it.
    pub(crate) told: bool,
    #[serde(skip)]
    pub(crate) by_owner: bool,
    /// The agent gave this name. Else it may be the command itself, which goes no further than the screen.
    #[serde(skip)]
    pub(crate) sure: bool,
    /// Read from the processes (shells/), not from the agent.
    pub(crate) process: bool,
    /// Desk cannot tell what it is or whose it is: it is only shown.
    pub(crate) unsure: bool,
    /// Nobody tells the agent that the person stopped it.
    pub(crate) deaf: bool,
    /// The tool call that started it.
    pub(crate) call: Option<String>,
    /// Of a helper: its id, or the short name from its call. None: nobody has said it.
    pub(crate) model: Option<String>,
}

impl Task {
    /// The name for the disk and for the agent.
    fn plain(&self) -> String {
        if self.sure { self.name.clone() } else { self.id.clone() }
    }
}

/// One chat for the window.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub(crate) chat_id: String,
    pub(crate) tasks: Vec<Task>,
    /// Names of commands that may still work, but Desk no longer hears of them.
    pub(crate) lost: Vec<String>,
    #[serde(skip)]
    pub(crate) here: HashSet<String>,
    /// Desk sees the processes of the agent, so nothing on the list means that nothing works.
    pub(crate) seen: bool,
    /// When the agent wakes by itself, in ms. It is no work, so it holds back neither sleep nor a message.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) wakes_at: Option<u64>,
}

struct Call {
    tool: String,
    task: Option<String>,
    command: String,
    /// In the words of the agent, else the program alone.
    name: String,
    watch: bool,
    /// It starts an agent, which has no command and may have a `model`.
    helper: bool,
    model: Option<String>,
    at: u64,
}

#[derive(Default)]
struct Tasks {
    calls: VecDeque<Call>,
    list: Vec<Task>,
    lost: Vec<(String, u64)>,
    /// Those of them that were lost while this Desk works: where it sees processes, they are there if they still work.
    here: HashSet<String>,
    /// Stopped by the person, and the agent has not been told yet.
    untold: Vec<String>,
    /// When the agent wakes by itself, by the id of its cron; "" is `ScheduleWakeup`, of which there is one at a time.
    wakes: Vec<(String, u64)>,
    /// This process tells its list. An old CLI does not.
    listed: bool,
    /// A chat that leaves nothing on the disk, also after it is closed.
    temporary: bool,
}

/// A name also goes to the disk and to the agent, so it has no secret, and nothing of a command but its program.
pub(crate) fn name_of(description: &Value) -> String {
    line(&json!(crate::automations::redact(description.as_str().unwrap_or_default())), 80)
}

/// The name of a model as somebody said it. "inherit" and what Claude writes by itself name none.
fn model_name(said: &Value) -> Option<String> {
    let name = said.as_str()?.trim();
    (!name.is_empty() && name.len() <= 100 && name != "inherit" && !name.starts_with('<')).then(|| name.to_owned())
}

/// Empty when it is not surely a program: a part of a quoted text could be a secret.
pub(crate) fn program(command: &str) -> String {
    let end = command.find(['\'', '"', '`', '$', '\\', '(', '<', '#']);
    let mut plain = &command[..end.unwrap_or(command.len())];
    if end.is_some() {
        // The word with the quote in it is not whole.
        plain = plain.rfind([' ', '\t', '\n', '&', '|', ';']).map_or("", |at| &plain[..=at]);
    }
    let word = plain.split(['&', '|', ';', '\n'])
        .filter_map(|part| part.split_whitespace().find(|word| !word.contains('=')))
        .find(|word| *word != "cd")
        .and_then(|word| word.rsplit('/').next())
        .filter(|word| word.len() <= 40 && word.chars().all(|c| c.is_ascii_alphanumeric() || "._+-".contains(c)));
    name_of(&json!(word))
}

impl Tasks {
    fn call_of(&self, task: &str) -> Option<&Call> {
        self.calls.iter().find(|call| call.task.as_deref() == Some(task))
    }

    /// The call a row comes from. The row is there a moment before the CLI says so, but it has the same words.
    fn call_for(&self, id: &str, description: &Value) -> Option<&Call> {
        let said = line(description, 80);
        let start = said.trim_end_matches(['…', '.']);
        self.call_of(id).or_else(|| self.calls.iter().rev().find(|call| {
            !call.helper && call.task.is_none() && !start.is_empty() && (call.name == name_of(description) || line(&json!(call.command), 80).starts_with(start))
        }))
    }

    fn lose(&mut self, name: String, at: u64) {
        if self.lost.len() < MOST_LOST {
            self.lost.push((name, at));
        }
    }

    /// The whole list of what works now, in the words of the CLI. What is not on it has ended.
    fn list(&mut self, rows: &[Value], now: u64) {
        self.listed = true;
        for row in rows.iter().take(MOST) {
            let Some(id) = row["task_id"].as_str() else { continue };
            let run = row["run_id"].as_str().map_or_else(|| row["start_time"].to_string(), str::to_owned);
            let at = self.list.iter().position(|task| task.id == id);
            if let Some(task) = at.map(|at| &mut self.list[at]).filter(|task| task.run == run) {
                // It took long, so the answer went on without it.
                task.answer = false;
                continue;
            }
            // Two helpers can have the same words. Which call is whose comes a moment later, and until then its model is not known.
            let call = if row["task_type"] == "local_agent" { self.call_of(id) } else { self.call_for(id, &row["description"]) };
            // Woken up again, it is the same helper.
            let before = at.map(|at| &self.list[at]);
            let command = call.map(|call| call.command.clone()).unwrap_or_default();
            let kind = match row["task_type"].as_str() {
                Some("local_bash") if call.is_some_and(|call| call.watch) => Kind::Watch,
                Some("local_bash") => Kind::Command,
                Some("local_agent") => Kind::Helper,
                _ => Kind::Other,
            };
            // Without a description of the agent the CLI may give the command as one.
            let name = call.filter(|call| !call.helper).map_or_else(|| name_of(&row["description"]), |call| call.name.clone());
            let sure = call.is_some() || kind == Kind::Helper;
            let task = Task {
                id: id.into(),
                run,
                name: if name.is_empty() { id.into() } else { name },
                command,
                kind,
                since: row["start_time"].as_u64().unwrap_or(now),
                until: None,
                stage: Stage::Running,
                answer: false,
                reason: None,
                told: false,
                by_owner: false,
                sure,
                process: false,
                unsure: false,
                deaf: false,
                call: call.map(|call| call.tool.clone()).or_else(|| before?.call.clone()),
                model: call.and_then(|call| call.model.clone()).or_else(|| before?.model.clone()),
            };
            match at {
                Some(at) => self.list[at] = task,
                None => self.list.push(task),
            }
        }
        let gone: Vec<_> = self.list.iter()
            .filter(|task| task.stage.open() && !task.answer && !rows.iter().any(|row| row["task_id"] == task.id.as_str()))
            .map(|task| task.id.clone()).collect();
        for id in gone {
            self.end(&id, Stage::Ended, now);
        }
    }

    fn end(&mut self, id: &str, stage: Stage, at: u64) {
        let Some(task) = self.list.iter_mut().find(|task| task.id == id && (task.stage.open() || task.stage == Stage::Ended)) else { return };
        let owner = task.by_owner && matches!(stage, Stage::Stopped | Stage::Ended);
        (task.stage, task.until, task.reason) = (if owner { Stage::Owner } else { stage }, Some(at), None);
        if owner && task.answer {
            // The CLI has said so in the answer.
            task.told = true;
        } else if owner {
            let name = task.plain();
            self.untold.push(name);
        } else if task.answer {
            // The conversation shows how it went.
            self.list.retain(|task| task.id != id);
        }
    }

    /// The answer waits for this command or helper. The CLI says so after a few seconds, so a quick one is never here.
    fn waits(&mut self, message: &Value, now: u64) {
        let (Some(id), Some(tool)) = (message["task_id"].as_str(), message["tool_use_id"].as_str()) else { return };
        let Some(call) = self.calls.iter().find(|call| call.tool == tool) else { return };
        if self.list.len() >= MOST || self.list.iter().any(|task| task.id == id) { return; }
        self.list.push(Task {
            id: id.into(),
            run: message["run_id"].as_str().unwrap_or_default().into(),
            name: if call.name.is_empty() { id.into() } else { call.name.clone() },
            command: call.command.clone(),
            kind: if call.helper { Kind::Helper } else if call.watch { Kind::Watch } else { Kind::Command },
            since: call.at,
            until: None,
            stage: Stage::Running,
            answer: true,
            reason: None,
            told: false,
            by_owner: false,
            sure: true,
            process: false,
            unsure: false,
            deaf: false,
            call: Some(tool.into()),
            model: call.model.clone(),
        });
        self.list.iter_mut().filter(|task| task.id == id).for_each(|task| task.since = task.since.min(now));
    }

    /// The answer goes on. `tools`: the calls that have their result; None: all of them.
    fn answered(&mut self, tools: Option<&[Value]>, now: u64) {
        let ids: Vec<_> = self.list.iter().filter(|task| task.answer && task.stage.open()).filter(|task| tools.is_none_or(|tools| {
            tools.iter().any(|part| part["tool_use_id"].as_str().is_some_and(|id| Some(id) == task.call.as_deref()))
        })).map(|task| task.id.clone()).collect();
        for id in ids {
            self.end(&id, Stage::Ended, now);
        }
    }

    /// One of them may have ended.
    fn waiting(&self) -> bool {
        self.list.iter().any(|task| task.answer && task.stage.open())
    }

    /// What a command is becomes known when it starts, a moment after it is on the list.
    fn started(&mut self, tool: &str, id: &str) {
        let Some(call) = self.calls.iter_mut().find(|call| call.tool == tool) else { return };
        call.task = Some(id.into());
        let Some(task) = self.list.iter_mut().find(|task| task.id == id) else { return };
        task.call = Some(tool.into());
        if task.kind == Kind::Helper {
            task.model = call.model.clone().or(task.model.take());
            return;
        }
        if task.command.is_empty() {
            task.command = call.command.clone();
        }
        if call.watch && task.kind == Kind::Command {
            task.kind = Kind::Watch;
        }
        if !task.sure {
            task.name = if call.name.is_empty() { id.into() } else { call.name.clone() };
            task.sure = true;
        }
    }

    /// The helper itself, or the start of it, tells its model. That is more certain than what the call asked for.
    fn works_on(&mut self, tool: &Value, model: &Value) {
        let (Some(tool), Some(model)) = (tool.as_str(), model_name(model)) else { return };
        for call in self.calls.iter_mut().filter(|call| call.helper && call.tool == tool) {
            call.model = Some(model.clone());
        }
        for task in self.list.iter_mut().filter(|task| task.kind == Kind::Helper && task.call.as_deref() == Some(tool)) {
            task.model = Some(model.clone());
        }
    }

    fn hear(&mut self, message: &Value, now: u64) {
        match (message["type"].as_str(), message["subtype"].as_str()) {
            (Some("assistant"), _) => {
                self.works_on(&message["parent_tool_use_id"], &message["message"]["model"]);
                for part in message["message"]["content"].as_array().into_iter().flatten() {
                    let watch = part["name"] == "Monitor";
                    let helper = part["name"] == "Agent" || part["name"] == "Task";
                    if part["type"] != "tool_use" || !(watch || helper || part["name"] == "Bash") { continue; }
                    let command = if helper { Some("") } else { part["input"]["command"].as_str() };
                    let (Some(tool), Some(command)) = (part["id"].as_str(), command) else { continue };
                    if self.calls.len() >= CALLS {
                        self.calls.pop_front();
                    }
                    let name = Some(name_of(&part["input"]["description"])).filter(|name| !name.is_empty()).unwrap_or_else(|| program(command));
                    self.calls.push_back(Call { tool: tool.into(), task: None, command: command.trim().chars().take(2000).collect(), name, watch, helper,
                        model: model_name(&part["input"]["model"]).filter(|_| helper), at: now });
                }
            }
            (Some("result"), _) => self.answered(None, now),
            (Some("user"), _) => {
                self.schedules(&message["tool_use_result"]);
                self.works_on(&message["message"]["content"][0]["tool_use_id"], &message["tool_use_result"]["resolvedModel"]);
                let Some(id) = message["tool_use_result"]["backgroundTaskId"].as_str() else {
                    return self.answered(Some(message["message"]["content"].as_array().map_or(&[], Vec::as_slice)), now);
                };
                let tool = message["message"]["content"][0]["tool_use_id"].as_str().unwrap_or_default();
                self.started(tool, id);
                if !self.listed {
                    let name = self.call_of(id).map(|call| call.name.clone()).filter(|name| !name.is_empty());
                    self.lose(name.unwrap_or_else(|| id.into()), now);
                }
            }
            (Some("system"), Some("background_tasks_changed")) => {
                if let Some(rows) = message["tasks"].as_array() {
                    self.list(rows, now);
                }
            }
            (Some("system"), Some(subtype @ ("task_started" | "task_updated" | "task_notification"))) => {
                let Some(id) = message["task_id"].as_str() else { return };
                if subtype == "task_started" {
                    self.started(message["tool_use_id"].as_str().unwrap_or_default(), id);
                    if message["is_backgrounded"] == false && (message["task_type"] == "local_bash" || message["task_type"] == "local_agent") {
                        self.waits(message, now);
                    }
                    return;
                }
                let status = message["status"].as_str().or_else(|| message["patch"]["status"].as_str());
                let stage = match status {
                    Some("completed") => Stage::Done,
                    Some("failed") => Stage::Error,
                    Some("killed" | "stopped") => Stage::Stopped,
                    _ => return,
                };
                self.end(id, stage, message["patch"]["end_time"].as_u64().unwrap_or(now));
            }
            _ => {}
        }
    }

    /// The result of `ScheduleWakeup`, `CronCreate` or `CronDelete`. One that repeats has no end to wait for, so it is
    /// left out. The time can have a fraction, and it is 0 when the wakeup is called off.
    fn schedules(&mut self, result: &Value) {
        let (id, at) = match (&result["scheduledFor"], result["id"].as_str()) {
            (Value::Null, Some(id)) => (id, result["nextFireAt"].as_f64().filter(|_| result["recurring"] == false)),
            (at, _) if at.is_number() => ("", at.as_f64()),
            _ => return,
        };
        self.wakes.retain(|(known, _)| known != id);
        if let Some(at) = at.filter(|at| *at > 0.0) {
            self.wakes.push((id.into(), at as u64));
        }
    }

    fn agent_gone(&mut self, now: u64) {
        self.listed = false;
        // They live in its process.
        self.wakes.clear();
        self.calls.clear();
        for task in std::mem::take(&mut self.list) {
            if !task.stage.open() {
                self.list.push(task);
            } else if task.kind == Kind::Helper {
                self.list.push(Task { stage: Stage::Stopped, until: Some(now), reason: None, ..task });
            } else {
                if task.kind != Kind::Other { self.here.insert(task.plain()); }
                self.lose(task.plain(), now);
            }
        }
    }

    fn forget_old(&mut self, now: u64) {
        const LOST_KEPT: u64 = 30 * 60 * 1000;
        self.list.retain(|task| task.until.is_none_or(|until| until + KEPT > now));
        self.lost.retain(|(name, at)| *at + LOST_KEPT > now || self.here.contains(name));
    }
}

/// What is kept on the disk: names alone, for the case that Desk or the computer stops.
#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Kept {
    running: Vec<String>,
    lost: Vec<String>,
    lost_at: Vec<u64>,
    untold: Vec<String>,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct File {
    boot: Option<String>,
    chats: std::collections::BTreeMap<String, Kept>,
}

#[derive(Default)]
struct Store {
    file: Option<PathBuf>,
    boot: Option<String>,
    saved: Vec<u8>,
    chats: HashMap<String, Tasks>,
    /// The chats that are open now, of every agent.
    open: HashSet<String>,
}

impl Store {
    fn of(&mut self, chat: &str) -> &mut Tasks {
        let temporary = chat.starts_with("freefall-")
            || self.file.as_ref().and_then(|file| file.parent()).is_some_and(|support| crate::temp_chat::is_temp(support, chat));
        let tasks = self.chats.entry(chat.into()).or_default();
        // It stays one when it is closed: then it is off the list of temporary chats.
        tasks.temporary |= temporary;
        tasks
    }

    fn save(&mut self) {
        let Some(path) = &self.file else { return };
        let mut file = File { boot: self.boot.clone(), ..Default::default() };
        for (id, tasks) in &self.chats {
            let running: Vec<_> = tasks.list.iter().filter(|task| task.stage.open() && task.kind != Kind::Helper).map(Task::plain).collect();
            if tasks.temporary || (running.is_empty() && tasks.lost.is_empty() && tasks.untold.is_empty()) { continue; }
            let lost: Vec<String> = tasks.lost.iter().map(|(n, _)| n.clone()).collect();
            let lost_at: Vec<u64> = tasks.lost.iter().map(|(_, t)| *t).collect();
            file.chats.insert(id.clone(), Kept { running, lost, lost_at, untold: tasks.untold.clone() });
        }
        let Ok(bytes) = serde_json::to_vec(&file) else { return };
        if bytes == self.saved { return; }
        match crate::accounts::write_atomic(path, &bytes) {
            Ok(()) => self.saved = bytes,
            Err(e) => eprintln!("background: {e}"),
        }
    }
}

/// What works in the background of every chat.
#[derive(Clone, Default)]
pub(crate) struct Background(Arc<Mutex<Store>>);

impl Background {
    /// What worked when Desk stopped is lost, unless the computer has started again since.
    pub fn load(support: &Path) -> Self {
        Self::load_at(support, boot())
    }

    fn load_at(support: &Path, boot: Option<String>) -> Self {
        let path = support.join("background.json");
        let saved = std::fs::read(&path).unwrap_or_default();
        let file: File = serde_json::from_slice(&saved).unwrap_or_default();
        let restarted = boot.is_some() && file.boot.is_some() && boot != file.boot;
        let loaded_at = now();
        let chats = file.chats.into_iter().map(|(id, kept)| {
            let mut tasks = Tasks { untold: kept.untold, ..Default::default() };
            if !restarted {
                for (idx, name) in kept.lost.into_iter().enumerate() {
                    let at = kept.lost_at.get(idx).copied().unwrap_or(loaded_at);
                    tasks.lose(name, at);
                }
                for name in kept.running {
                    tasks.lose(name, loaded_at);
                }
            }
            (id, tasks)
        }).collect();
        let mut store = Store { file: Some(path), boot, saved, chats, open: HashSet::new() };
        if !store.chats.is_empty() {
            store.save();
        }
        Self(Arc::new(Mutex::new(store)))
    }

    fn store(&self) -> MutexGuard<'_, Store> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// A line of the CLI. It is only read: the chat takes the same line for itself.
    fn see(&self, chat: &str, text: &str) {
        let stream_event = text.contains(r#""type":"stream_event""#);
        let news = ["background_tasks_changed", "task_started", "task_updated", "task_notification", "backgroundTaskId", "scheduledFor", "nextFireAt"].iter().any(|sign| text.contains(sign));
        let call = !stream_event && text.contains("tool_use") && ["command", r#""name":"Agent""#, r#""name":"Task""#].iter().any(|sign| text.contains(sign));
        // A word of a helper, or its start: both name its model.
        let model = !stream_event && (text.contains("resolvedModel") || (text.contains(r#""parent_tool_use_id":""#) && text.contains(r#""type":"assistant""#)));
        let answer = !stream_event && !news && !call && (text.contains("tool_result") || text.contains(r#""type":"result""#));
        if !news && !call && !answer && !model { return; }
        // A result can be long, and mostly nothing waits for it here. It can also call a wakeup off.
        if answer && !model && !self.store().chats.get(chat).is_some_and(|tasks| tasks.waiting() || !tasks.wakes.is_empty()) { return; }
        let Ok(message) = serde_json::from_str(text) else { return };
        let mut store = self.store();
        let tasks = store.of(chat);
        tasks.hear(&message, now());
        if news || answer {
            store.save();
        }
    }

    fn agent_gone(&self, chat: &str) {
        let mut store = self.store();
        if let Some(tasks) = store.chats.get_mut(chat) {
            tasks.agent_gone(now());
            store.save();
        }
    }

    /// The session is closed. Its commands may work on, so their names stay for the list of all sessions.
    fn closed(&self, chat: &str) {
        let mut store = self.store();
        store.open.remove(chat);
        // The names of a temporary chat stay where they are, off the disk.
        if store.chats.get(chat).is_some_and(|tasks| tasks.temporary) { return; }
        let Some(tasks) = store.chats.remove(chat) else { return };
        if !tasks.lost.is_empty() {
            let left = store.chats.entry(CLOSED.into()).or_default();
            left.here.extend(tasks.here);
            tasks.lost.into_iter().for_each(|(name, at)| left.lose(name, at));
        }
        store.save();
    }

    /// The person keeps a temporary chat.
    fn kept(&self, chat: &str) {
        let mut store = self.store();
        if let Some(tasks) = store.chats.get_mut(chat) {
            tasks.temporary = false;
            store.save();
        }
    }

    fn forget(&self, chat: &str) {
        let mut store = self.store();
        if let Some(tasks) = store.chats.get_mut(chat) {
            tasks.lost.clear();
            tasks.here.clear();
            store.save();
        }
    }

    pub fn forget_many(&self, chats: &[String]) -> Vec<String> {
        let mut store = self.store();
        let mut cleared = Vec::new();
        for chat in chats {
            if let Some(tasks) = store.chats.get_mut(chat) {
                if !tasks.lost.is_empty() {
                    tasks.lost.clear();
                    tasks.here.clear();
                    cleared.push(chat.clone());
                }
            }
        }
        if !cleared.is_empty() {
            store.save();
        }
        cleared
    }

    pub fn view(&self) -> Vec<View> {
        let now = now();
        let mut views: Vec<_> = self.store().chats.iter_mut().filter_map(|(id, chat)| {
            chat.forget_old(now);
            let mut tasks = chat.list.clone();
            // What works the longest comes first, then what has ended just now.
            tasks.sort_by_key(|task| (task.until.is_some(), task.until.map_or(task.since, |until| u64::MAX - until)));
            chat.wakes.retain(|(_, at)| *at > now);
            let wakes_at = chat.wakes.iter().map(|(_, at)| *at).min();
            let lost: Vec<String> = chat.lost.iter().map(|(name, _)| name.clone()).collect();
            (!tasks.is_empty() || !lost.is_empty() || wakes_at.is_some()).then(|| View { chat_id: id.clone(), tasks, lost, here: chat.here.clone(), seen: false, wakes_at })
        }).collect();
        views.sort_by(|a, b| a.chat_id.cmp(&b.chat_id));
        views
    }

    fn busy(&self) -> Vec<String> {
        self.store().chats.iter().filter(|(_, tasks)| tasks.list.iter().any(|task| task.stage.open() && !task.answer)).map(|(id, _)| id.clone()).collect()
    }

    fn set(&self, chat: &str, id: &str, stage: Stage, reason: Option<String>) -> bool {
        let mut store = self.store();
        let Some(task) = store.chats.get_mut(chat).and_then(|tasks| tasks.list.iter_mut().find(|task| task.id == id)) else { return false };
        // The end may have come first.
        if !task.stage.open() || task.stage == stage { return false; }
        (task.stage, task.reason) = (stage, reason);
        task.by_owner = true;
        true
    }

    fn stopping(&self, chat: &str, id: &str) -> bool {
        self.store().chats.get(chat).is_some_and(|tasks| tasks.list.iter().any(|task| task.id == id && task.stage == Stage::Stopping))
    }

    /// Only what is on the list and prints something.
    fn printing(&self, chat: &str, ids: &[String]) -> Vec<String> {
        let store = self.store();
        let Some(tasks) = store.chats.get(chat) else { return vec![] };
        ids.iter().filter(|id| tasks.list.iter().any(|task| task.id == **id && task.kind != Kind::Helper)).take(30).cloned().collect()
    }

    /// A chat, so a note of Desk can go with its next message.
    pub(crate) fn has(&self, chat: &str) -> bool {
        self.store().open.contains(chat)
    }

    /// The person stopped something that the agent does not follow.
    pub(crate) fn owner_stopped(&self, chat: &str, name: String) {
        let mut store = self.store();
        if !store.open.contains(chat) { return; }
        store.of(chat).untold.push(name);
        store.save();
    }

    pub(crate) fn is_untold(&self, chat: &str, name: &str) -> bool {
        self.store().chats.get(chat).is_some_and(|tasks| tasks.untold.iter().any(|untold| untold == name))
    }

    /// Commands the agent explicitly started in the background (not foreground turn commands or helpers).
    #[cfg_attr(not(unix), allow(dead_code))]
    pub(crate) fn kept_commands(&self, chat: &str) -> Vec<String> {
        let store = self.store();
        let Some(tasks) = store.chats.get(chat) else { return Vec::new() };
        tasks.list.iter()
            .filter(|task| task.stage.open() && !task.answer && matches!(task.kind, Kind::Command | Kind::Watch))
            .map(|task| task.command.trim().to_string())
            .filter(|cmd| !cmd.is_empty())
            .collect()
    }

    fn untold(&self, chat: &str) -> Vec<String> {
        self.store().chats.get(chat).map(|tasks| tasks.untold.clone()).unwrap_or_default()
    }

    fn told(&self, chat: &str, names: &[String]) {
        if names.is_empty() { return; }
        let mut store = self.store();
        let Some(tasks) = store.chats.get_mut(chat) else { return };
        for name in names {
            if let Some(at) = tasks.untold.iter().position(|untold| untold == name) {
                tasks.untold.remove(at);
            }
            if let Some(task) = tasks.list.iter_mut().find(|task| task.stage == Stage::Owner && !task.told && task.plain() == *name) {
                task.told = true;
            }
        }
        store.save();
    }
}

/// What a chat has of it.
pub(super) struct Own {
    all: Background,
    chat: String,
    /// Names in a message that the working agent has not read yet, by the id of the message.
    carried: HashMap<String, Vec<String>>,
}

impl Own {
    pub fn new(all: Background, chat: String) -> Self {
        all.store().open.insert(chat.clone());
        Self { all, chat, carried: HashMap::new() }
    }

    pub fn see(&self, line: &str) {
        self.all.see(&self.chat, line);
    }

    pub fn id(&self) -> &str {
        &self.chat
    }

    pub fn background(&self) -> Background {
        self.all.clone()
    }

    /// Something of it works beside the answers.
    pub fn works(&self) -> bool {
        self.all.busy().contains(&self.chat)
    }

    /// Held by the process of the agent.
    pub fn run(&self) -> Run {
        Run(self.all.clone(), self.chat.clone())
    }

    /// The message with what the person stopped, and the names in it. A command of the CLI goes as it is.
    pub fn note(&self, text: String) -> (String, Vec<String>) {
        let names = self.all.untold(&self.chat);
        if names.is_empty() || is_command(&text) { return (text, vec![]); }
        (noted(&text, &names), names)
    }

    pub fn told(&self) -> impl Fn(&[String]) + use<> {
        let (all, chat) = (self.all.clone(), self.chat.clone());
        move |names| all.told(&chat, names)
    }

    pub fn carry(&mut self, message: &str, names: Vec<String>) {
        if !names.is_empty() {
            self.carried.insert(message.into(), names);
        }
    }

    pub fn read(&mut self, message: &str) {
        if let Some(names) = self.carried.remove(message) {
            self.all.told(&self.chat, &names);
        }
    }
}

/// A command of the CLI: it is one only at the very start of a message.
pub(super) fn is_command(text: &str) -> bool {
    text.trim_start().strip_prefix('/').is_some_and(|rest| command_name(rest.split_whitespace().next().unwrap_or_default()))
}

/// Ends with the process of the agent, however that ends.
pub(super) struct Run(Background, String);

impl Drop for Run {
    fn drop(&mut self) {
        self.0.agent_gone(&self.1);
    }
}

fn noted(text: &str, names: &[String]) -> String {
    let names = names.iter().map(|name| format!("„{}”", name.replace('<', "‹").replace('>', "›"))).collect::<Vec<_>>().join(", ");
    let note = format!("{} {names}. {}",
        tr!("Właściciel zatrzymał w Desku to, co działało w tle:", "The owner stopped in Desk what worked in the background:"),
        tr!("Nie uruchamiaj tego ponownie bez pytania.", "Do not start it again without asking."));
    crate::conversations::noted(&note, text)
}

/// The last lines of what a command has printed.
fn last_lines(output: &str) -> Vec<String> {
    let plain = crate::lenses::strip_output(output);
    let mut lines: Vec<String> = plain.lines().map(str::trim_end).filter(|line| !line.trim().is_empty()).map(|line| line.chars().take(400).collect()).collect();
    // The CLI adds how it ended, in its own words. The row says it already.
    if lines.last().is_some_and(|line| line == "[killed]") {
        lines.pop();
    }
    if let Some(code) = lines.last().and_then(|line| line.strip_prefix("[exited with code ")?.strip_suffix(']')?.parse::<i32>().ok()) {
        lines.pop();
        if code != 0 {
            lines.push(format!("{} {code}", tr!("kod wyjścia", "exit code")));
        }
    }
    lines.split_off(lines.len().saturating_sub(LINES))
}

fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |time| time.as_millis() as u64)
}

/// Another one after each start of the computer. None: this system does not tell.
fn boot() -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        let mut id = [0_u8; 64];
        let mut len = id.len();
        // SAFETY: `len` is the size of `id`; the system writes at most that much.
        let ok = unsafe { libc::sysctlbyname(c"kern.bootsessionuuid".as_ptr(), id.as_mut_ptr().cast(), &mut len, std::ptr::null_mut(), 0) } == 0;
        ok.then(|| String::from_utf8_lossy(&id[..len.min(64)]).trim_end_matches('\0').to_string()).filter(|id| !id.is_empty())
    }
    #[cfg(target_os = "linux")]
    {
        std::fs::read_to_string("/proc/sys/kernel/random/boot_id").ok().map(|id| id.trim().to_string()).filter(|id| !id.is_empty())
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    None
}

/// How long Claude has to answer, and then to say that the thing has ended.
const ANSWER: Duration = Duration::from_secs(5);
const END: Duration = Duration::from_secs(10);

impl Chats {
    /// With the background of the last launch. `support`: where it is kept.
    pub(crate) fn load(support: &Path) -> Self {
        Self(Default::default(), Background::load(support), Default::default())
    }

    pub(crate) fn background(&self) -> &Background {
        &self.1
    }

    pub(crate) fn background_kept(&self, chat: &str) {
        self.1.kept(chat);
    }

    pub(super) fn background_closed(&self, chat: &str) {
        self.1.closed(chat);
    }

    /// Marks them at once and gives back those it took. The rest is not on the list or has ended.
    fn mark_stopping(&self, chat: &str, ids: &[String]) -> Vec<String> {
        ids.iter().filter(|id| self.1.set(chat, id, Stage::Stopping, None)).cloned().collect()
    }

    fn stop_marked(&self, chat: &str, ids: &[String], answer: Duration, end: Duration) {
        let refuse = |id: &str, why: &str| self.1.set(chat, id, Stage::Refused, Some(why.into()));
        let silent = tr!("Agent nie odpowiedział.", "The agent did not answer.");
        let mut asked = true;
        for id in ids {
            let shared = self.get(chat).ok().filter(|_| asked);
            asked = shared.is_some_and(|shared| matches!(Chat::request(&shared, json!({"subtype": "stop_task", "task_id": id}), answer), Ok(Some(_))));
            if !asked {
                refuse(id, silent);
            }
        }
        // Claude says yes also to an id it does not know: only its own word about the end counts.
        let until = Instant::now() + end;
        while Instant::now() < until && ids.iter().any(|id| self.1.stopping(chat, id)) {
            std::thread::sleep(Duration::from_millis(50));
        }
        for id in ids.iter().filter(|id| self.1.stopping(chat, id)) {
            refuse(id, tr!("Agent nie potwierdził końca.", "The agent did not confirm the end."));
        }
    }

    fn background_output(&self, chat: &str, ids: &[String], wait: Duration) -> HashMap<String, Vec<String>> {
        let mut lines = HashMap::new();
        let Ok(shared) = self.get(chat) else { return lines };
        if shared.lock().unwrap().config.agent != Agent::Claude { return lines; }
        for id in self.1.printing(chat, ids) {
            let started = Instant::now();
            match Chat::request(&shared, json!({"subtype": "get_task_output", "task_id": id}), wait) {
                Ok(Some(answer)) => {
                    if let Some(output) = answer["output"].as_str() {
                        lines.insert(id, last_lines(output));
                    }
                }
                Ok(None) => break,
                Err(_) if started.elapsed() >= wait => break,
                Err(_) => {}
            }
        }
        lines
    }
}

/// Everything that works in the background: what Claude in a chat tells, and the rest from the processes (shells/). A
/// session without `seen` is one that Desk knows nothing about, and the window says so.
#[tauri::command(async)]
pub fn background_view(chats: State<Chats>, lock: State<crate::lock::Lock>) -> Result<Vec<View>, String> {
    super::unlocked(&lock)?;
    let mut views = chats.1.view();
    crate::shells::here().add(&mut views, &chats.1);
    Ok(views)
}

/// The chats whose agent must not be put to sleep: its commands would be left without a watch. Ids alone, so also
/// while Desk is locked.
#[tauri::command(async)]
pub fn background_busy(chats: State<Chats>) -> Vec<String> {
    chats.1.busy()
}

/// The last lines of the commands an open panel shows.
#[tauri::command(async)]
pub fn background_lines(chats: State<Chats>, lock: State<crate::lock::Lock>, chat_id: String, ids: Vec<String>) -> Result<HashMap<String, Vec<String>>, String> {
    super::unlocked(&lock)?;
    Ok(chats.background_output(&chat_id, &ids, Duration::from_secs(2)))
}

/// Only by the ids of rows on the list. The answer comes at once; how it went is in the list.
#[tauri::command(async)]
pub fn background_stop(handle: tauri::AppHandle, chats: State<Chats>, lock: State<crate::lock::Lock>, chat_id: String, ids: Vec<String>) -> Result<(), String> {
    super::unlocked(&lock)?;
    let (rows, ids): (Vec<_>, Vec<_>) = ids.into_iter().partition(|id| crate::shells::Shells::is_row(id));
    crate::shells::here().stop(&rows, &chats.1);
    let marked = chats.mark_stopping(&chat_id, &ids);
    if !marked.is_empty() {
        std::thread::spawn(move || {
            use tauri::Manager;
            handle.state::<Chats>().stop_marked(&chat_id, &marked, ANSWER, END);
        });
    }
    Ok(())
}

/// The person has read that Desk no longer knows about these.
#[tauri::command(async)]
pub fn background_forget(chats: State<Chats>, lock: State<crate::lock::Lock>, chat_id: String) -> Result<(), String> {
    super::unlocked(&lock)?;
    chats.1.forget(&chat_id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::conversations::{NOTE_END, NOTE_START};

    fn tile(slug: &str) -> String {
        format!("{}{slug}", crate::chat::TILE_CHAT)
    }

    fn row(id: &str, name: &str, since: u64) -> Value {
        json!({"task_id": id, "run_id": format!("run-{id}"), "task_type": "local_bash", "description": name, "start_time": since})
    }

    fn changed(rows: &[Value]) -> String {
        json!({"type": "system", "subtype": "background_tasks_changed", "tasks": rows}).to_string()
    }

    fn call(tool: &str, name: &str, command: &str) -> String {
        described(tool, name, command, "")
    }

    fn described(tool: &str, name: &str, command: &str, description: &str) -> String {
        json!({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": tool, "name": name, "input": {"command": command, "description": description, "run_in_background": true}}]}}).to_string()
    }

    /// Commands with a description, as Claude tells about them.
    fn begin(all: &Background, chat: &str, rows: &[Value]) {
        for row in rows {
            let tool = format!("of-{}", row["task_id"]);
            all.see(chat, &described(&tool, "Bash", "run", row["description"].as_str().unwrap()));
        }
        all.see(chat, &changed(rows));
        for row in rows {
            all.see(chat, &started(row["task_id"].as_str().unwrap(), &format!("of-{}", row["task_id"])));
        }
    }

    fn started(id: &str, tool: &str) -> String {
        json!({"type": "system", "subtype": "task_started", "task_id": id, "tool_use_id": tool, "is_backgrounded": true}).to_string()
    }

    fn ended(id: &str, status: &str) -> String {
        json!({"type": "system", "subtype": "task_updated", "task_id": id, "patch": {"status": status, "end_time": now()}}).to_string()
    }

    fn stages(all: &Background, chat: &str) -> Vec<(String, Stage)> {
        all.view().into_iter().filter(|view| view.chat_id == chat).flat_map(|view| view.tasks).map(|task| (task.id, task.stage)).collect()
    }

    fn lost(all: &Background, chat: &str) -> Vec<String> {
        all.view().into_iter().filter(|view| view.chat_id == chat).flat_map(|view| view.lost).collect()
    }

    #[test]
    fn the_list_follows_what_claude_tells() {
        let all = Background::default();
        all.see("a", &described("t1", "Bash", "pnpm dev --port 3000", "Shop preview"));
        all.see("a", &described("t2", "Monitor", "gh run watch", "Watches the tests"));
        all.see("a", &changed(&[row("b1", "Shop preview", 1_000)]));
        all.see("a", &started("b1", "t1"));
        let helper = json!({"task_id": "h", "run_id": "r1", "task_type": "local_agent", "description": "Reads the docs", "start_time": 3_000});
        all.see("a", &changed(&[row("b1", "Shop preview", 1_000), row("b2", "Watches the tests", 2_000), helper.clone()]));
        all.see("a", &started("b2", "t2"));
        let view = all.view();
        let tasks: Vec<_> = view[0].tasks.iter().map(|t| (t.name.as_str(), t.command.as_str(), t.kind, t.since, t.stage)).collect();
        assert_eq!(tasks, [
            ("Shop preview", "pnpm dev --port 3000", Kind::Command, 1_000, Stage::Running),
            ("Watches the tests", "gh run watch", Kind::Watch, 2_000, Stage::Running),
            ("Reads the docs", "", Kind::Helper, 3_000, Stage::Running),
        ]);
        assert_eq!(all.busy(), ["a"]);
        // It ends with a result, then it is gone from the list of the CLI.
        all.see("a", &ended("b2", "failed"));
        all.see("a", &changed(&[helper]));
        assert_eq!(stages(&all, "a"), [("h".into(), Stage::Running), ("b1".into(), Stage::Ended), ("b2".into(), Stage::Error)]);
        // The result may also come after.
        all.see("a", &ended("b1", "completed"));
        assert!(stages(&all, "a").contains(&("b1".into(), Stage::Done)));
        // A helper that ended and is woken up works again; a late list with its old run changes nothing.
        all.see("a", &ended("h", "completed"));
        let woken = |run: &str| json!({"task_id": "h", "run_id": run, "task_type": "local_agent", "description": "Reads the docs"});
        all.see("a", &changed(&[woken("r1")]));
        assert_eq!(all.busy(), Vec::<String>::new());
        all.see("a", &changed(&[woken("r2")]));
        assert_eq!(all.busy(), ["a"]);
    }

    /// A session that was reported as finished while its build still worked: its call and ids, in the lines that
    /// Claude Code 2.1.358 sends.
    #[test]
    fn a_build_left_in_the_background_still_works_after_the_answer_has_ended() {
        let all = Background::default();
        let chat = tile("desk2-claude3-6281feec");
        let (tool, id, about) = ("toolu_01D7cLCNm6JUVWWFUuoHU8gk", "bprq4o185", "Build Desk Dev in release mode");
        for line in [
            described(tool, "Bash", "nice node scripts/tauri.mjs build --config src-tauri/tauri.dev.conf.json --bundles app", about),
            changed(&[row(id, about, 1_000)]),
            json!({"type": "system", "subtype": "task_started", "task_id": id, "run_id": format!("run-{id}"), "tool_use_id": tool, "description": about, "is_backgrounded": true, "task_type": "local_bash"}).to_string(),
            json!({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": tool, "content": format!("Command running in background with ID: {id}.")}]}, "tool_use_result": {"stdout": "", "backgroundTaskId": id}}).to_string(),
            json!({"type": "assistant", "message": {"content": [{"type": "text", "text": "Budowanie trwa w tle."}]}}).to_string(),
            json!({"type": "result", "subtype": "success", "terminal_reason": "completed"}).to_string(),
        ] {
            all.see(&chat, &line);
        }
        let view = all.view();
        let tasks: Vec<_> = view[0].tasks.iter().map(|t| (t.name.as_str(), t.kind, t.stage, t.answer, t.unsure)).collect();
        assert_eq!(tasks, [(about, Kind::Command, Stage::Running, false, false)]);
        assert_eq!((view[0].chat_id.as_str(), all.busy()), (chat.as_str(), vec![chat.clone()]));
    }

    /// The results of `ScheduleWakeup`, `CronCreate` and `CronDelete` in the lines that Claude Code 2.1.358 sends. Only the
    /// times are of the test.
    #[test]
    fn a_chat_says_when_its_agent_wakes_by_itself() {
        let all = Background::default();
        let hear = |result: Value| all.see("a", &json!({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "t", "content": "ok"}]}, "tool_use_result": result}).to_string());
        let wakes = || all.view().first().map_or(Value::Null, |view| serde_json::to_value(view).unwrap()["wakesAt"].clone());
        let wakeup = |at: u64| json!({"scheduledFor": at, "clampedDelaySeconds": 60, "wasClamped": false, "endsTurnWhenAlone": false, "outsideLoop": true});
        let cron = |id: &str, recurring: bool, at: f64| json!({"id": id, "humanSchedule": "18 21 26 12 *", "recurring": recurring, "durable": false, "nextFireAt": at});
        let soon = now() + 600_000;
        hear(cron("da6b4d93", true, soon as f64 + 0.8328));
        assert!(wakes().is_null(), "one that repeats never ends");
        hear(wakeup(soon + 5_000));
        assert_eq!(wakes(), soon + 5_000);
        // There is one of these at a time: the new one takes the place of the old one.
        hear(wakeup(soon + 9_000));
        assert_eq!(wakes(), soon + 9_000);
        hear(cron("47401637", false, soon as f64));
        assert_eq!(wakes(), soon, "the next one");
        hear(json!({"id": "da6b4d93"}));
        assert_eq!(wakes(), soon);
        hear(json!({"id": "47401637"}));
        assert_eq!(wakes(), soon + 9_000);
        hear(json!({"scheduledFor": 0, "clampedDelaySeconds": 0, "wasClamped": false, "stopped": true, "cancelledWakeups": 1, "outsideLoop": true}));
        assert!(wakes().is_null(), "called off");
        // It has come.
        hear(wakeup(now() - 1));
        assert!(wakes().is_null());
        // It lives in the process of the agent. It does not keep that process from being put to sleep.
        hear(wakeup(soon));
        assert!(wakes() == soon && all.busy().is_empty());
        all.agent_gone("a");
        assert!(wakes().is_null());
    }

    #[test]
    fn a_command_in_the_foreground_and_words_in_a_message_are_not_a_task() {
        let all = Background::default();
        all.see("a", &call("t1", "Bash", "sleep 1"));
        all.see("a", &json!({"type": "system", "subtype": "task_started", "task_id": "b1", "tool_use_id": "t1", "is_backgrounded": false}).to_string());
        all.see("a", &json!({"type": "user", "message": {"content": "background_tasks_changed"}}).to_string());
        all.see("a", &json!({"type": "control_response", "response": {"response": {"output": changed(&[row("b9", "x", 1)])}}}).to_string());
        all.see("a", "background_tasks_changed, but not JSON");
        assert!(all.view().is_empty());
        // Sent to the background later: it has its command.
        all.see("a", &changed(&[row("b1", "", 5)]));
        assert_eq!((all.view()[0].tasks[0].name.as_str(), all.view()[0].tasks[0].command.as_str()), ("sleep", "sleep 1"));
    }

    #[test]
    fn a_command_the_answer_waits_for_is_on_the_list_until_it_ends() {
        let all = Background::default();
        let waits = |id: &str, tool: &str| json!({"type": "system", "subtype": "task_started", "task_id": id, "run_id": format!("run-{id}"), "tool_use_id": tool, "is_backgrounded": false, "task_type": "local_bash"}).to_string();
        let result = |tool: &str| json!({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": tool, "content": "ok"}]}, "tool_use_result": {"stdout": "ok"}}).to_string();
        for (id, tool) in [("b1", "t1"), ("b2", "t2"), ("b3", "t3")] {
            all.see("a", &described(tool, "Bash", &format!("cargo test {id}"), &format!("Tests {id}")));
            all.see("a", &waits(id, tool));
        }
        let task = all.view()[0].tasks[0].clone();
        assert_eq!((task.name.as_str(), task.command.as_str(), task.answer, task.stage), ("Tests b1", "cargo test b1", true, Stage::Running));
        assert!(now() - task.since < 5_000);
        assert!(all.busy().is_empty(), "it wakes nobody up");
        // The list of the background does not have it, and that is no end.
        all.see("a", &changed(&[row("b9", "Preview", 1)]));
        assert_eq!(stages(&all, "a").len(), 4);
        // One ends by itself, one is stopped by the person, one goes on in the background.
        all.see("a", &result("t1"));
        assert!(all.set("a", "b2", Stage::Stopping, None));
        all.see("a", &ended("b2", "killed"));
        all.see("a", &result("t2"));
        all.see("a", &changed(&[row("b9", "Preview", 1), row("b3", "Tests b3", 1)]));
        all.see("a", &json!({"type": "result", "subtype": "success"}).to_string());
        let mut left: Vec<_> = all.view()[0].tasks.iter().map(|t| (t.id.clone(), t.stage, t.answer, t.told)).collect();
        left.sort_by(|a, b| a.0.cmp(&b.0));
        assert_eq!(left, [("b2".into(), Stage::Owner, true, true), ("b3".into(), Stage::Running, false, false), ("b9".into(), Stage::Running, false, false)]);
        assert!(all.untold("a").is_empty(), "the agent has read it in the answer");
        // The answer was interrupted.
        all.see("b", &described("t1", "Bash", "sleep 9", ""));
        all.see("b", &waits("b1", "t1"));
        assert_eq!(all.view().len(), 2);
        all.see("b", &json!({"type": "result", "subtype": "error_during_execution"}).to_string());
        assert_eq!(all.view().len(), 1);
    }

    #[test]
    fn payloads_mentioning_stream_event_are_not_dropped() {
        let all = Background::default();
        let waits = |id: &str, tool: &str, kind: &str| json!({"type": "system", "subtype": "task_started", "task_id": id, "run_id": format!("run-{id}"), "tool_use_id": tool, "is_backgrounded": false, "task_type": kind}).to_string();
        // Command and tool_result mentioning `stream_event` must still be tracked and ended.
        all.see("a", &described("t1", "Bash", "rg stream_event src/", "Search stream_event"));
        all.see("a", &waits("b1", "t1", "local_bash"));
        assert_eq!(all.view()[0].tasks[0].command, "rg stream_event src/");
        all.see("a", &json!({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "t1", "content": "found stream_event"}]}, "tool_use_result": {"stdout": "found stream_event"}}).to_string());
        assert!(all.view().is_empty());
        // Helper assistant message mentioning `stream_event` must still report its model.
        all.see("a", &gives("t2", "Audit stream_event", None));
        all.see("a", &waits("h1", "t2", "local_agent"));
        all.see("a", &json!({"type": "assistant", "parent_tool_use_id": "t2", "message": {"model": "claude-sonnet-4-6", "content": [{"type": "text", "text": "Checking stream_event"}]}}).to_string());
        assert_eq!(models(&all, "a"), [("h1".into(), Some("claude-sonnet-4-6".into()))]);
    }

    fn helper(id: &str, description: &str) -> Value {
        json!({"task_id": id, "run_id": format!("run-{id}"), "task_type": "local_agent", "description": description, "start_time": 1})
    }

    /// The call that starts a helper, as Claude sends it.
    fn gives(tool: &str, description: &str, model: Option<&str>) -> String {
        let mut input = json!({"description": description, "prompt": "Read it all", "subagent_type": "Explore"});
        if let Some(model) = model { input["model"] = json!(model); }
        json!({"type": "assistant", "parent_tool_use_id": null, "message": {"model": "claude-of-the-chat", "content": [{"type": "tool_use", "id": tool, "name": "Agent", "input": input}]}}).to_string()
    }

    /// A word of the helper itself.
    fn says(tool: &str, model: &str) -> String {
        json!({"type": "assistant", "parent_tool_use_id": tool, "message": {"model": model, "content": [{"type": "text", "text": "I read."}]}}).to_string()
    }

    fn models(all: &Background, chat: &str) -> Vec<(String, Option<String>)> {
        let mut models: Vec<_> = all.view().into_iter().filter(|view| view.chat_id == chat).flat_map(|view| view.tasks).map(|task| (task.id, task.model)).collect();
        models.sort();
        models
    }

    #[test]
    fn a_helper_has_the_model_of_its_call_until_it_names_its_own() {
        let all = Background::default();
        let model = |id: &str| models(&all, "a").into_iter().find(|(task, _)| task == id).unwrap().1;
        all.see("a", &gives("t1", "Reads the docs", Some("opus")));
        all.see("a", &gives("t2", "Reads the docs", Some("fable")));
        all.see("a", &gives("t3", "Looks around", None));
        all.see("a", &gives("t4", "Goes on", Some("inherit")));
        all.see("a", &changed(&[helper("h1", "Reads the docs"), helper("h2", "Reads the docs"), helper("h3", "Looks around"), helper("h4", "Goes on")]));
        assert_eq!(model("h1"), None, "two calls have the same words, and Desk does not guess");
        for n in 1..=4 {
            all.see("a", &started(&format!("h{n}"), &format!("t{n}")));
        }
        assert_eq!([model("h1"), model("h2"), model("h3"), model("h4")], [Some("opus".into()), Some("fable".into()), None, None]);
        assert_eq!(all.view()[0].tasks.iter().find(|task| task.id == "h2").unwrap().call.as_deref(), Some("t2"));
        // The start of one in the background tells the model, also when the call did not.
        all.see("a", &json!({"type": "user", "parent_tool_use_id": null, "message": {"content": [{"type": "tool_result", "tool_use_id": "t3", "content": "ok"}]},
            "tool_use_result": {"isAsync": true, "status": "async_launched", "agentId": "h3", "resolvedModel": "claude-fable-5-2"}}).to_string());
        assert_eq!(model("h3").as_deref(), Some("claude-fable-5-2"));
        all.see("a", &says("t1", "claude-opus-5-6"));
        all.see("a", &says("t2", "<synthetic>"));
        assert_eq!([model("h1"), model("h2")], [Some("claude-opus-5-6".into()), Some("fable".into())]);
        // Many commands later its call is forgotten, and its own words still count.
        for n in 0..=CALLS {
            all.see("a", &call(&format!("c{n}"), "Bash", "ls"));
        }
        all.see("a", &says("t2", "claude-fable-5-2"));
        assert_eq!(model("h2").as_deref(), Some("claude-fable-5-2"));
        // Woken up again under its old id.
        all.see("a", &changed(&[json!({"task_id": "h2", "run_id": "again", "task_type": "local_agent", "description": "Reads the docs"})]));
        assert_eq!(model("h2").as_deref(), Some("claude-fable-5-2"));
    }

    #[test]
    fn a_command_has_no_model_and_words_about_one_are_not_heard() {
        let all = Background::default();
        begin(&all, "a", &[row("b1", "Reads the docs", 1)]);
        all.see("a", &gives("t1", "Reads the docs", Some("fable")));
        all.see("a", &says("of-b1", "claude-fable-5-2"));
        assert_eq!(models(&all, "a"), [("b1".into(), None)]);
        all.see("b", &says("t1", "claude-fable-5-2"));
        assert!(!all.view().iter().any(|view| view.chat_id == "b"));
    }

    #[test]
    fn a_helper_the_answer_waits_for_is_on_the_list_and_wakes_nobody_up() {
        let all = Background::default();
        let waits = json!({"type": "system", "subtype": "task_started", "task_id": "h1", "run_id": "run-h1", "tool_use_id": "t1", "is_backgrounded": false, "task_type": "local_agent", "description": "Reads the docs"}).to_string();
        let result = json!({"type": "user", "parent_tool_use_id": null, "message": {"content": [{"type": "tool_result", "tool_use_id": "t1", "content": "ok"}]}, "tool_use_result": {"status": "completed"}}).to_string();
        for chat in ["a", "b"] {
            all.see(chat, &gives("t1", "Reads the docs", Some("fable")));
            all.see(chat, &waits);
            let task = all.view().into_iter().find(|view| view.chat_id == chat).unwrap().tasks[0].clone();
            assert_eq!((task.name.as_str(), task.command.as_str(), task.kind, task.answer, task.model.as_deref()), ("Reads the docs", "", Kind::Helper, true, Some("fable")));
            assert!(all.busy().is_empty());
            // It works for long, and its own commands push its call out.
            for n in 0..=CALLS {
                all.see(chat, &call(&format!("c{n}"), "Bash", "ls"));
            }
        }
        all.see("a", &result);
        assert!(stages(&all, "a").is_empty(), "the conversation shows how it went");
        // The person sent it to the background: the answer goes on without it.
        all.see("b", &changed(&[helper("h1", "Reads the docs")]));
        all.see("b", &json!({"type": "result", "subtype": "success"}).to_string());
        assert_eq!((stages(&all, "b"), all.busy()), (vec![("h1".into(), Stage::Running)], vec!["b".to_string()]));
        assert_eq!(models(&all, "b"), [("h1".into(), Some("fable".into()))]);
    }

    #[test]
    fn an_ended_agent_leaves_a_question_mark_and_not_nothing() {
        let all = Background::default();
        let own = Own::new(all.clone(), "a".into());
        let run = own.run();
        let helper = json!({"task_id": "h", "task_type": "local_agent", "description": "Reads", "start_time": 3});
        begin(&all, "a", &[row("b1", "Shop preview", 1), helper]);
        drop(run);
        assert_eq!(lost(&all, "a"), ["Shop preview"]);
        assert_eq!(stages(&all, "a"), [("h".into(), Stage::Stopped)], "a helper lives in the process of the agent");
        assert!(all.busy().is_empty());
        // The next process knows nothing about it, and its empty list is no proof.
        own.see(&changed(&[]));
        assert_eq!(lost(&all, "a"), ["Shop preview"]);
        all.forget("a");
        assert!(lost(&all, "a").is_empty());
    }

    #[test]
    fn a_cli_that_tells_no_list_leaves_a_question_mark() {
        let all = Background::default();
        let result = json!({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "t1"}]}, "tool_use_result": {"backgroundTaskId": "b1"}}).to_string();
        all.see("old", &call("t1", "Bash", "pnpm dev"));
        all.see("old", &result);
        assert_eq!(lost(&all, "old"), ["pnpm"]);
        all.see("new", &call("t1", "Bash", "pnpm dev"));
        all.see("new", &changed(&[row("b1", "Preview", 1)]));
        all.see("new", &result);
        assert!(lost(&all, "new").is_empty());
    }

    #[test]
    fn a_restart_of_desk_keeps_the_doubt_and_a_restart_of_the_computer_ends_it() {
        let dir = tempfile::tempdir().unwrap();
        let load = |boot: &str| Background::load_at(dir.path(), Some(boot.into()));
        let all = load("one");
        begin(&all, "a", &[row("b1", "Shop preview", 1), row("b2", "Tests", 2)]);
        all.see("a", &call("t1", "Bash", "run --token secret-in-command"));
        all.see("a", &changed(&[row("b1", "Shop preview", 1), row("b2", "Tests", 2), row("b3", "", 3)]));
        all.see("a", &started("b3", "t1"));
        all.see("a", &ended("b3", "completed"));
        assert!(all.set("a", "b2", Stage::Stopping, None));
        all.see("a", &ended("b2", "killed"));
        let kept = std::fs::read_to_string(dir.path().join("background.json")).unwrap();
        assert!(kept.contains("Shop preview") && !kept.contains("secret-in-command"), "{kept}");
        // Desk was killed: nobody told the store that the agent ended.
        drop(all);
        let all = load("one");
        assert_eq!((lost(&all, "a"), all.untold("a")), (vec!["Shop preview".into()], vec!["Tests".to_string()]));
        drop(all);
        assert_eq!(lost(&load("one"), "a"), ["Shop preview"], "and it is not counted twice");
        let all = load("two");
        assert_eq!((lost(&all, "a"), all.untold("a")), (vec![], vec!["Tests".to_string()]));
        std::fs::write(dir.path().join("background.json"), "broken").unwrap();
        assert!(load("two").view().is_empty());
    }

    #[test]
    fn a_name_has_no_secret_of_the_command() {
        assert_eq!(program("cd /work && TOKEN=abc /usr/bin/curl -H 'Authorization: abc' x"), "curl");
        for command in ["A=1", "echo 'x;hunter2'", "TOKEN='a hunter2' curl", "hunter2$x", "a\\ hunter2", "\"my tool\" hunter2", "@hunter2"] {
            assert!(!program(command).contains("hunter2"), "{command}: {}", program(command));
        }
        assert_eq!((program("A=1").as_str(), program("pnpm dev --name 'x y'").as_str()), ("", "pnpm"));
        let dir = tempfile::tempdir().unwrap();
        let all = Background::load_at(dir.path(), Some("one".into()));
        all.see("a", &call("t1", "Bash", "deploy --password hunter2hunter2"));
        all.see("a", &changed(&[row("b1", "", 1), row("b2", "Runs with password=hunter2hunter2", 2)]));
        all.see("a", &started("b1", "t1"));
        let kept = std::fs::read_to_string(dir.path().join("background.json")).unwrap();
        assert!(kept.contains("deploy") && kept.contains("b2") && !kept.contains("hunter2"), "{kept}");
        // Without a description the CLI may give the command as one, also cut, and before Desk can tell whose it is.
        all.see("b", &call("t1", "Bash", "deploy   --key hunter2hunter2 --to shop"));
        all.see("b", &changed(&[row("b1", "deploy --key hunter2hunter2 --t…", 1), row("b2", "curl hunter2hunter2", 2)]));
        assert!(all.set("b", "b2", Stage::Stopping, None));
        all.see("b", &ended("b2", "killed"));
        assert_eq!(all.untold("b"), ["b2"]);
        all.agent_gone("b");
        assert_eq!(lost(&all, "b"), ["deploy"]);
        // A password in an address, cut before the sign that tells it is one, and a row that comes before its call is known.
        let address = format!("psql postgres://shop:hunter2{}@db/shop", "x".repeat(80));
        all.see("c", &call("t1", "Bash", &address));
        all.see("c", &changed(&[row("b1", &address[..60], 1), row("b2", "", 2)]));
        all.see("c", &call("t2", "Bash", "curl hunter2"));
        all.see("c", &changed(&[row("b1", &address[..60], 1), row("b2", "", 2), row("b3", "something else hunter2", 3)]));
        all.see("c", &started("b3", "t2"));
        assert_eq!(all.view().into_iter().find(|view| view.chat_id == "c").unwrap().tasks.iter().map(|task| task.name.clone()).collect::<Vec<_>>(), ["psql", "b2", "curl"]);
        assert!(!std::fs::read_to_string(dir.path().join("background.json")).unwrap().contains("hunter2"));
    }

    #[test]
    fn a_temporary_chat_leaves_nothing_on_the_disk() {
        let dir = tempfile::tempdir().unwrap();
        let all = Background::load_at(dir.path(), Some("one".into()));
        let kept = || std::fs::read_to_string(dir.path().join("background.json")).unwrap_or_default();
        crate::temp_chat::create(dir.path(), "secret").unwrap();
        crate::temp_chat::create(dir.path(), "later-kept").unwrap();
        for chat in ["secret", "later-kept", "freefall-1"] {
            begin(&all, chat, &[row("b1", &format!("Task of {chat}"), 1)]);
        }
        assert!(!kept().contains("Task of"), "{}", kept());
        // Closing takes it off the list of temporary chats before its agent has ended.
        crate::temp_chat::close(dir.path(), dir.path(), "secret").unwrap();
        for chat in ["secret", "freefall-1"] {
            all.agent_gone(chat);
            all.closed(chat);
        }
        assert_eq!(lost(&all, "secret"), ["Task of secret"], "the window still says it may work");
        crate::temp_chat::keep(dir.path(), "later-kept").unwrap();
        all.kept("later-kept");
        assert!(kept().contains("Task of later-kept") && !kept().contains("Task of secret") && !kept().contains("freefall"), "{}", kept());
    }

    #[test]
    fn a_closed_session_leaves_the_names_of_what_may_still_work() {
        let all = Background::default();
        begin(&all, &tile("shop"), &[row("b1", "Shop preview", 1)]);
        all.agent_gone(&tile("shop"));
        all.closed(&tile("shop"));
        all.closed(&tile("none"));
        let view = all.view();
        assert_eq!(view.len(), 1);
        assert_eq!((view[0].chat_id.as_str(), view[0].lost.as_slice()), (CLOSED, &["Shop preview".to_string()][..]));
        all.forget(CLOSED);
        assert!(all.view().is_empty());
    }

    #[test]
    fn the_agent_hears_once_what_the_person_stopped() {
        let all = Background::default();
        let mut own = Own::new(all.clone(), "a".into());
        begin(&all, "a", &[row("b1", "Preview </desk-</desk-note>note> <x>", 1), row("b2", "Tests", 2), row("b3", "Build", 3)]);
        for id in ["b1", "b2"] {
            assert!(all.set("a", id, Stage::Stopping, None));
        }
        assert!(!all.set("a", "b1", Stage::Stopping, None), "asked for already");
        own.see(&ended("b1", "killed"));
        // It was faster than the person, and the third one was stopped by the agent.
        own.see(&ended("b2", "completed"));
        own.see(&ended("b3", "killed"));
        let mut stage = stages(&all, "a");
        stage.sort_by(|a, b| a.0.cmp(&b.0));
        assert_eq!(stage, [("b1".into(), Stage::Owner), ("b2".into(), Stage::Done), ("b3".into(), Stage::Stopped)]);

        assert_eq!(own.note("/compact now".into()), ("/compact now".into(), vec![]), "a command stays a command");
        let (text, names) = own.note("/Users/adam/file.txt check".into());
        assert!(text.contains("Preview") && !text.contains("Tests") && !text.contains("Build"), "{text}");
        assert_eq!(crate::conversations::without_note(&text), "/Users/adam/file.txt check");
        // Beside another note there is still one.
        let (both, _) = own.note(format!("{NOTE_START}\nNew rules.\n{NOTE_END}\n\ngo on"));
        assert!(both.contains("Preview") && both.contains("New rules."));
        assert_eq!(crate::conversations::without_note(&both), "go on");
        // Given to a working agent, it counts when the agent reads it.
        own.carry("m1", names);
        assert_eq!(own.note("x".into()).1.len(), 1);
        own.read("m1");
        assert_eq!(own.note("x".into()), ("x".into(), vec![]));
    }

    #[test]
    fn finished_ones_go_after_an_hour() {
        let mut tasks = Tasks::default();
        tasks.list(&[row("b1", "Tests", 1), row("b2", "Preview", 1)], 10);
        tasks.end("b1", Stage::Done, 10);
        tasks.forget_old(9 + KEPT);
        assert_eq!(tasks.list.len(), 2);
        tasks.forget_old(10 + KEPT);
        assert_eq!(tasks.list.iter().map(|task| task.id.as_str()).collect::<Vec<_>>(), ["b2"]);
    }

    #[test]
    fn the_last_lines_are_plain_text() {
        assert_eq!(last_lines("1\n2\n3\n\n4\n\x1b[32m5\x1b[0m\n10%\r20%\n\n[exited with code 0]\n"), ["2", "3", "4", "5", "20%"]);
        assert_eq!(last_lines("a\n[exited with code 3]\n").len(), 2);
        assert!(last_lines("a\n[exited with code 3]\n")[1].ends_with(" 3"));
        assert_eq!(last_lines("a\n[killed]\n"), ["a"]);
        assert!(last_lines("").is_empty());
    }

    #[test]
    fn this_computer_tells_when_it_started() {
        assert_eq!(boot(), boot());
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        assert!(boot().is_some());
    }

    #[cfg(unix)]
    mod live {
        use super::*;
        use crate::chat::{ChatEvent, Config, Permission};
        use std::os::unix::fs::PermissionsExt;
        use std::sync::mpsc::{self, Receiver};

        /// Plays Claude: starts two commands with the first message, stops "b1" when asked and never "b2".
        const CLAUDE: &str = r#"#!/usr/bin/env python3
import json, sys
def send(**m): print(json.dumps(m), flush=True)
def rows(ids): send(type="system", subtype="background_tasks_changed", tasks=[{"task_id": i, "run_id": i, "task_type": "local_bash", "description": "Task " + i, "start_time": 1} for i in ids])
alive = []
for line in sys.stdin:
    m = json.loads(line)
    if m["type"] == "user":
        with open("heard", "a") as f: f.write(json.dumps(m["message"]["content"], ensure_ascii=False) + "\n")
        send(type="system", subtype="init", session_id="0197a3d8-d0e2-7107-831b-a43876e3ef18")
        if not alive:
            alive = ["b1", "b2"]
            send(type="assistant", message={"content": [{"type": "tool_use", "id": "of-" + i, "name": "Bash", "input": {"command": "run", "description": "Task " + i}} for i in alive]})
            rows(alive)
        send(type="result", subtype="success")
        continue
    ask = m["request"]
    if ask["subtype"] == "stop_task":
        if ask["task_id"] == "b1":
            alive.remove("b1")
            send(type="system", subtype="task_updated", task_id="b1", patch={"status": "killed", "end_time": 9999999999999})
            rows(alive)
        send(type="control_response", response={"subtype": "success", "request_id": m["request_id"], "response": {}})
    elif ask["subtype"] == "get_task_output":
        send(type="control_response", response={"subtype": "success", "request_id": m["request_id"], "response": {"output": "one\ntwo " + ask["task_id"] + "\n"}})
"#;

        fn open(chats: &Chats, dir: &Path) -> Receiver<ChatEvent> {
            let program = dir.join("claude");
            std::fs::write(&program, CLAUDE).unwrap();
            std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
            let config = Config {
                agent: Agent::Claude, program, cwd: dir.into(), model: None, effort: None, permission: Permission::Ask,
                env: vec![], disabled_mcp: vec![], mcp: Default::default(), computer: None, acp: None,
            };
            let (tx, rx) = mpsc::channel();
            chats.start(tile("shop"), config, None, move |event| { let _ = tx.send(event); }).unwrap();
            rx
        }

        fn say(chats: &Chats, rx: &Receiver<ChatEvent>, text: &str) {
            chats.send_text(&tile("shop"), text.into()).unwrap();
            while !matches!(rx.recv_timeout(Duration::from_secs(10)).unwrap(), ChatEvent::TurnEnd { .. }) {}
        }

        #[test]
        fn stopping_goes_through_claude_and_the_agent_hears_of_it() {
            let dir = tempfile::tempdir().unwrap();
            let chats = Chats::default();
            let rx = open(&chats, dir.path());
            let id = tile("shop");
            say(&chats, &rx, "start");
            assert_eq!(stages(&chats.1, &id), [("b1".into(), Stage::Running), ("b2".into(), Stage::Running)]);
            let ids = ["b1", "b2", "not-on-the-list"].map(String::from);
            let second = Duration::from_secs(5);
            let lines = chats.background_output(&id, &ids, second);
            assert_eq!((lines.len(), lines["b1"].as_slice()), (2, &["one".to_string(), "two b1".into()][..]));

            let marked = chats.mark_stopping(&id, &ids);
            assert_eq!(marked, ["b1", "b2"]);
            assert!(chats.mark_stopping(&id, &ids).is_empty(), "a second click asks for nothing");
            chats.stop_marked(&id, &marked, second, Duration::from_millis(300));
            assert_eq!(stages(&chats.1, &id), [("b2".into(), Stage::Refused), ("b1".into(), Stage::Owner)]);
            assert!(chats.1.view()[0].tasks[0].reason.is_some());

            say(&chats, &rx, "go on");
            say(&chats, &rx, "and on");
            let heard = std::fs::read_to_string(dir.path().join("heard")).unwrap();
            let heard: Vec<_> = heard.lines().collect();
            assert!(heard[1].contains("Task b1") && !heard[1].contains("Task b2") && heard[1].contains("go on"), "{heard:?}");
            assert!(!heard[2].contains("Task b1"), "told once: {heard:?}");
            assert_eq!(chats.1.view()[0].tasks.iter().map(|task| task.told).collect::<Vec<_>>(), [false, true]);

            // With the session closed, what did not stop may still work.
            chats.close_tile("shop");
            assert_eq!((lost(&chats.1, &id), lost(&chats.1, CLOSED)), (vec![], vec!["Task b2".to_string()]));
            assert!(chats.background_output(&id, &ids, second).is_empty());
        }

        #[test]
        fn without_its_agent_nothing_is_said_to_be_stopped() {
            let dir = tempfile::tempdir().unwrap();
            let chats = Chats::default();
            let rx = open(&chats, dir.path());
            let id = tile("shop");
            say(&chats, &rx, "start");
            let marked = chats.mark_stopping(&id, &["b1".into()]);
            chats.close(&id);
            chats.stop_marked(&id, &marked, Duration::from_millis(100), Duration::from_millis(100));
            assert_eq!(lost(&chats.1, &id), ["Task b1", "Task b2"]);
            assert!(stages(&chats.1, &id).is_empty());
            chats.shutdown();
        }

        #[test]
        fn lost_entries_expire_after_30_minutes_and_forget_many_clears_them() {
            let mut tasks = Tasks::default();
            tasks.lose("Old preview".into(), 1_000);
            tasks.lose("Fresh task".into(), 31 * 60 * 1000);
            tasks.forget_old(32 * 60 * 1000);
            assert_eq!(tasks.lost.len(), 1);
            assert_eq!(tasks.lost[0].0, "Fresh task");

            // Legacy background.json without lost_at deserializes cleanly.
            let legacy: Kept = serde_json::from_str(r#"{"running":[],"lost":["Legacy"],"untold":[]}"#).unwrap();
            assert_eq!(legacy.lost, ["Legacy"]);
            assert!(legacy.lost_at.is_empty());

            let bg = Background::default();
            {
                let mut store = bg.store();
                store.of("s1").lose("Stale 1".into(), now());
                store.of("s2").lose("Stale 2".into(), now());
            }
            let cleared = bg.forget_many(&["s1".into(), "s2".into()]);
            assert_eq!(cleared.len(), 2);
            assert!(lost(&bg, "s1").is_empty() && lost(&bg, "s2").is_empty());
        }
    }
}
