//! Questions to the Claude CLI itself, not to the model: which commands it knows and what fills the context window.
//! They use no tokens. A running chat answers them between its messages, also in the middle of an answer; for a chat
//! without a process a CLI starts only for the answer.

use super::{Agent, Chat, Chats, Config, Permission, Shared, valid_session, write_line};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, State};

/// A CLI with many skills describes its commands in more than 100 KB, all in one line.
const LINE_LIMIT: usize = 2 * 1024 * 1024;
const TOTAL_LIMIT: usize = 8 * 1024 * 1024;

fn no_answer() -> String {
    tr!("CLI agenta zakończyło się bez odpowiedzi.", "The agent's CLI ended without an answer.").into()
}

fn too_slow() -> String {
    tr!("CLI agenta nie odpowiedziało na czas.", "The agent's CLI did not answer in time.").into()
}

fn not_known() -> String {
    tr!("Ta wersja CLI nie podaje tych danych. Zaktualizuj ją.", "This CLI version does not report this. Update it.").into()
}

struct OwnedChild(Child);

impl Drop for OwnedChild {
    fn drop(&mut self) {
        // SAFETY: process_group(0) made this unreaped child its group leader.
        #[cfg(unix)]
        unsafe {
            libc::killpg(self.0.id() as i32, libc::SIGKILL);
        }
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// A short talk with a CLI over its pipes, with one deadline for all of it. The process ends with this value.
pub(super) struct Talk {
    _child: OwnedChild,
    input: ChildStdin,
    lines: mpsc::Receiver<Result<Value, String>>,
    until: Instant,
}

impl Talk {
    pub fn start(mut command: Command, timeout: Duration) -> Result<Self, String> {
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }
        #[cfg(windows)]
        crate::background::configure(&mut command, 0);
        let child = command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()
            .map_err(|_| tr!("Nie można uruchomić CLI agenta.", "The agent's CLI cannot be started."))?;
        let mut child = OwnedChild(child);
        let input = child.0.stdin.take().ok_or_else(no_answer)?;
        let output = child.0.stdout.take().ok_or_else(no_answer)?;
        let (send, lines) = mpsc::sync_channel(64);
        std::thread::spawn(move || read_lines(output, &send));
        Ok(Self { _child: child, input, lines, until: Instant::now() + timeout })
    }

    pub fn send(&mut self, message: Value) -> Result<(), String> {
        writeln!(self.input, "{message}").and_then(|()| self.input.flush()).map_err(|_| no_answer())
    }

    /// The next message of the CLI.
    pub fn next(&mut self) -> Result<Value, String> {
        self.lines.recv_timeout(self.until.saturating_duration_since(Instant::now())).map_err(|e| match e {
            RecvTimeoutError::Timeout => too_slow(),
            RecvTimeoutError::Disconnected => no_answer(),
        })?
    }

    /// One question to the Claude CLI and its answer.
    pub fn ask(&mut self, subtype: &str) -> Result<Value, String> {
        self.send(question(subtype, subtype))?;
        loop {
            let mut message = self.next()?;
            if message["type"] == "control_response" && message["response"]["request_id"] == subtype {
                return answer(message["response"].take());
            }
        }
    }
}

fn read_lines(output: impl Read, lines: &mpsc::SyncSender<Result<Value, String>>) {
    let mut reader = BufReader::new(output);
    let mut total = 0;
    loop {
        let mut line = Vec::new();
        match Read::by_ref(&mut reader).take(LINE_LIMIT as u64 + 1).read_until(b'\n', &mut line) {
            Ok(0) | Err(_) => return,
            Ok(read) => total += read,
        }
        if line.len() > LINE_LIMIT || total > TOTAL_LIMIT {
            let _ = lines.send(Err(tr!("Odpowiedź CLI agenta jest za duża.", "The answer of the agent's CLI is too large.").into()));
            return;
        }
        if let Ok(message) = serde_json::from_slice(&line)
            && lines.send(Ok(message)).is_err()
        {
            return;
        }
    }
}

fn question(id: &str, subtype: &str) -> Value {
    json!({"type":"control_request","request_id":id,"request":{"subtype":subtype}})
}

fn answer(mut response: Value) -> Result<Value, String> {
    if response["subtype"] == "success" { Ok(response["response"].take()) } else { Err(not_known()) }
}

impl Chat {
    /// Asks the CLI of this chat. `None`: it has no process now.
    pub(super) fn ask(shared: &Shared, subtype: &str, wait: Duration) -> Result<Option<Value>, String> {
        Self::request(shared, json!({ "subtype": subtype }), wait)
    }

    pub(super) fn request(shared: &Shared, request: Value, wait: Duration) -> Result<Option<Value>, String> {
        static SERIAL: AtomicU64 = AtomicU64::new(0);
        let id = format!("ask-{}", SERIAL.fetch_add(1, Ordering::Relaxed));
        let (send, receive) = mpsc::sync_channel(1);
        let (input, generation) = {
            let mut chat = shared.lock().unwrap();
            if chat.config.agent != Agent::Claude {
                return Err(tr!("Ten agent nie podaje, co zajmuje jego kontekst.", "This agent does not report what fills its context.").into());
            }
            let running = chat.process.as_mut().and_then(|process| {
                if matches!(process.child.try_wait(), Ok(None)) { process.input.clone() } else { None }
            });
            let Some(input) = running else { return Ok(None) };
            chat.asked.insert(id.clone(), send);
            (input, chat.generation)
        };
        let line = json!({"type":"control_request","request_id":id,"request":request}).to_string();
        let response = write_line(shared, input, generation, line, false).and_then(|()| {
            receive.recv_timeout(wait).map_err(|e| match e {
                RecvTimeoutError::Timeout => too_slow(),
                RecvTimeoutError::Disconnected => no_answer(),
            })
        });
        shared.lock().unwrap().asked.remove(&id);
        answer(response?).map(Some)
    }

    /// Changes what a running Claude works with, also in the middle of an answer: its next step uses it. False: this
    /// agent, or this change, needs a new process.
    pub(super) fn adjust(shared: &Shared, model: Option<String>, effort: Option<String>, permission: Option<Permission>) -> Result<bool, String> {
        const WAIT: Duration = Duration::from_secs(5);
        {
            let chat = shared.lock().unwrap();
            // Without tools Claude runs with other flags, which no request changes.
            if chat.config.agent != Agent::Claude || permission.is_some() && [Some(chat.config.permission), permission].contains(&Some(Permission::Read)) {
                return Ok(false);
            }
        }
        if model.as_deref().is_some_and(|m| !super::valid_model(m)) || effort.as_deref().is_some_and(|e| !super::EFFORTS.contains(&e)) {
            return Err("Invalid model or effort".into());
        }
        let done = |request| matches!(Self::request(shared, request, WAIT), Ok(Some(_)));
        if let Some(permission) = permission {
            if !done(json!({"subtype": "set_permission_mode", "mode": live_mode(permission)})) {
                return Ok(false);
            }
            shared.lock().unwrap().config.permission = permission;
        }
        if let Some(model) = model {
            if !done(json!({"subtype": "set_model", "model": model})) {
                return Ok(false);
            }
            shared.lock().unwrap().config.model = Some(model);
        }
        if let Some(effort) = effort {
            if !done(json!({"subtype": "apply_flag_settings", "settings": {"effortLevel": effort}})) {
                return Ok(false);
            }
            shared.lock().unwrap().config.effort = Some(effort);
        }
        Ok(true)
    }

    /// Takes back a message the agent was given and has not read. False: it is too late, `MessageTaken` tells or told
    /// about it. An error leaves it unknown.
    pub(super) fn unsteer(shared: &Shared, id: &str) -> Result<bool, String> {
        if !shared.lock().unwrap().given.contains_key(id) {
            return Ok(false);
        }
        let request = json!({"subtype": "cancel_async_message", "message_uuid": id});
        let answer = Self::request(shared, request, Duration::from_secs(5))?.ok_or_else(no_answer)?;
        let back = answer["cancelled"] == true;
        if back {
            shared.lock().unwrap().given.remove(id);
        }
        Ok(back)
    }

    /// Takes the answer to `ask`. It may come between two turns, when every other line is skipped.
    pub(super) fn answered(&mut self, line: &str) -> bool {
        if !line.contains("control_response") {
            return false;
        }
        let Ok(mut message) = serde_json::from_str::<Value>(line) else { return false };
        if message["type"] != "control_response" {
            return false;
        }
        if let Some(waiting) = message["response"]["request_id"].as_str().and_then(|id| self.asked.remove(id)) {
            let _ = waiting.try_send(message["response"].take());
        }
        // Our replies can include configuration and OAuth URLs. Discard even late replies.
        else if !message["response"]["request_id"].as_str().is_some_and(|id| id.starts_with("ask-")) {
            return false;
        }
        true
    }
}

/// The CLI's name of a mode, the same that `claude_args` starts it with.
fn live_mode(permission: Permission) -> &'static str {
    match permission {
        Permission::Ask => "default",
        Permission::Edit => "acceptEdits",
        Permission::Yolo if crate::agents::claude_full().ends_with(" auto") => "auto",
        Permission::Yolo => "bypassPermissions",
        Permission::Read => "dontAsk",
    }
}

/// Changes the model, effort or permissions of a chat while its agent works. False: they wait for a new process.
#[tauri::command(async)]
pub fn chat_adjust(
    chats: State<Chats>,
    lock: State<crate::lock::Lock>,
    chat_id: String,
    model: Option<String>,
    effort: Option<String>,
    permission: Option<Permission>,
) -> Result<bool, String> {
    super::unlocked(&lock)?;
    Chat::adjust(&chats.get(&chat_id)?, model, effort, permission)
}

/// The Claude CLI as a chat with these settings starts it.
fn claude(cwd: PathBuf, account: Option<&str>, model: Option<String>, permission: Permission) -> Result<Config, String> {
    let name = Agent::Claude.program();
    let config = Config {
        agent: Agent::Claude,
        program: crate::agents::which(name).ok_or_else(|| crate::agents::missing::text(name, name, &cwd))?,
        cwd,
        model,
        effort: None,
        permission,
        env: crate::accounts::env_for(&crate::env::support_dir(), &crate::env::home(), "claude", account.filter(|id| !id.is_empty()))?,
        disabled_mcp: vec![],
        mcp: Default::default(),
        computer: None,
        acp: None,
    };
    config.validate()?;
    Ok(config)
}

/// Starts the CLI only for questions: without hooks and MCP servers, and it saves nothing.
fn talk(config: &Config, resume: Option<&str>) -> Result<Talk, String> {
    let mut command = config.command(resume, &[]);
    command.args(["--strict-mcp-config", "--no-session-persistence", "--settings", r#"{"disableAllHooks":true}"#]);
    Talk::start(command, Duration::from_secs(12))
}

/// One line of at most `max` characters.
pub(super) fn line(value: &Value, max: usize) -> String {
    let text = value.as_str().unwrap_or_default().split_whitespace().collect::<Vec<_>>().join(" ");
    match text.char_indices().nth(max) {
        Some((end, _)) => format!("{}…", text[..end].trim_end()),
        None => text,
    }
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SlashCommand {
    name: String,
    /// Other names the CLI takes for it.
    aliases: Vec<String>,
    /// What it does and its arguments, in the CLI's words.
    text: String,
    hint: String,
    /// The CLI's own command. Every other one is a skill, or a command of a plugin or of the person.
    builtin: bool,
}

/// Desk has its own control for these, or they only change the look of a terminal.
const LEFT_OUT: &[&str] = &["clear", "color", "config", "effort", "fast", "focus", "heapdump", "model", "rename", "workflow-launch-exec"];

/// The same names the page takes for a command (`COMMAND` in chatStore.ts). It leaves out the internal `__` ones.
pub(super) fn command_name(name: &str) -> bool {
    (1..=200).contains(&name.len())
        && name.starts_with(|c: char| c.is_ascii_alphanumeric())
        && name.chars().all(|c| c.is_ascii_alphanumeric() || "_:.-".contains(c))
}

fn commands(answer: &Value) -> Vec<SlashCommand> {
    let rows = answer["commands"].as_array().map(Vec::as_slice).unwrap_or_default();
    rows.iter().take(1024).filter_map(|row| {
        let name = row["name"].as_str().filter(|name| command_name(name) && !LEFT_OUT.contains(name))?;
        let full = row["menuDescription"].as_str().or_else(|| row["description"].as_str()).unwrap_or_default();
        if full.starts_with("(removed)") || full.starts_with("Renamed to ") {
            return None;
        }
        // " (user)" after the text of a skill, "(plugin) " before that of a plugin: the name says it already.
        let text = row["descriptionEnding"].as_str().and_then(|end| full.strip_suffix(end)).unwrap_or(full);
        let plugin = name.split_once(':').map(|(plugin, _)| format!("({plugin}) "));
        let text = plugin.and_then(|start| text.strip_prefix(start.as_str())).unwrap_or(text);
        Some(SlashCommand {
            name: name.into(),
            aliases: row["aliases"].as_array().into_iter().flatten().filter_map(Value::as_str)
                .filter(|alias| command_name(alias) && !LEFT_OUT.contains(alias)).take(8).map(str::to_owned).collect(),
            text: line(&json!(text), 240),
            hint: line(&row["argumentHint"], 100),
            builtin: row["builtin"] == true,
        })
    }).collect()
}

/// The commands a chat with this account takes after "/". A project's own ones are not among them: Desk never loads
/// the settings of a project into a chat (`CLAUDE_USER_ONLY`).
#[tauri::command(async)]
pub fn chat_commands(handle: AppHandle, account: Option<String>) -> Result<Vec<SlashCommand>, String> {
    super::unlocked(&handle.state::<crate::lock::Lock>())?;
    let folder = tempfile::tempdir().map_err(|e| e.to_string())?;
    let config = claude(folder.path().to_owned(), account.as_deref(), None, Permission::Ask)?;
    Ok(commands(&talk(&config, None)?.ask("initialize")?))
}

const CONTEXT: &str = "get_context_usage";

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum PartKind {
    Used,
    /// Loaded only when the agent needs it, so it is not in the total.
    Deferred,
    /// Kept free for the summary of the conversation.
    Buffer,
    Free,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct ContextPart {
    id: String,
    /// The CLI's own name, for a part the page does not know.
    name: String,
    tokens: u64,
    kind: PartKind,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct ContextReport {
    used: u64,
    limit: u64,
    parts: Vec<ContextPart>,
    /// From the chat's own process. Otherwise MCP servers are not counted: they start with the next message.
    live: bool,
}

fn report(answer: &Value, live: bool) -> Result<ContextReport, String> {
    let limit = answer["maxTokens"].as_u64().filter(|limit| *limit > 0).ok_or_else(not_known)?;
    let rows = answer["categories"].as_array().map(Vec::as_slice).unwrap_or_default();
    let parts = rows.iter().take(40).filter_map(|row| {
        Some(ContextPart {
            id: line(&row["id"], 60),
            name: line(&row["name"], 60),
            tokens: row["tokens"].as_u64()?,
            kind: PartKind::deserialize(&row["kind"]).ok()?,
        })
    }).collect();
    Ok(ContextReport { used: answer["totalTokens"].as_u64().unwrap_or_default(), limit, parts, live })
}

/// What fills the context window of a chat. `session`: its conversation, for a chat whose process does not run
/// (a terminal's conversation too: the CLI only reads the transcript).
#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub fn chat_context(
    handle: AppHandle,
    chats: State<Chats>,
    chat_id: String,
    cwd: PathBuf,
    account: Option<String>,
    model: Option<String>,
    permission: Permission,
    session: Option<String>,
) -> Result<ContextReport, String> {
    super::unlocked(&handle.state::<crate::lock::Lock>())?;
    if let Ok(chat) = chats.get(&chat_id)
        && let Some(answer) = Chat::ask(&chat, CONTEXT, Duration::from_secs(5))?
    {
        return report(&answer, true);
    }
    let empty = tempfile::tempdir().map_err(|e| e.to_string())?;
    let folder = super::work_folder(cwd, permission, &crate::env::home())?;
    // A chat without a folder works in one of its own, which ends with its process, and so does its conversation.
    let (folder, session) = if folder.as_os_str().is_empty() { (empty.path().to_owned(), None) } else { (folder, session) };
    let config = claude(folder, account.as_deref(), model, permission)?;
    report(&talk(&config, session.as_deref().filter(|id| valid_session(id)))?.ask(CONTEXT)?, false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_menu_gets_the_commands_a_person_can_use_here() {
        let list = commands(&json!({"commands": [
            {"name": "compact", "description": "Free up context", "argumentHint": "<optional instructions>", "builtin": true},
            {"name": "code-review", "description": "A long text for the model.", "menuDescription": "Review the diff", "aliases": ["review", "-x"], "builtin": true},
            {"name": "model", "description": "Set the model", "builtin": true},
            {"name": "agents", "description": "(removed) Ask Claude instead", "builtin": true},
            {"name": "extra-usage", "description": "Renamed to /usage-credits", "builtin": true},
            {"name": "__remote-workflow", "description": "Internal", "builtin": true},
            {"name": "bad name", "description": "x"},
            {"name": "acme:invoice", "description": "(acme) Writes an\n  invoice", "source": "synced"},
            {"name": "shop", "description": format!("{} (user)", "ą".repeat(300)), "descriptionEnding": " (user)"},
            {"description": "no name"},
        ]}));
        let names: Vec<_> = list.iter().map(|c| (c.name.as_str(), c.builtin)).collect();
        assert_eq!(names, [("compact", true), ("code-review", true), ("acme:invoice", false), ("shop", false)]);
        assert_eq!((list[0].text.as_str(), list[0].hint.as_str()), ("Free up context", "<optional instructions>"));
        assert_eq!((list[1].text.as_str(), list[1].aliases.as_slice()), ("Review the diff", &["review".to_string()][..]));
        assert_eq!(list[2].text, "Writes an invoice");
        assert_eq!(list[3].text, format!("{}…", "ą".repeat(240)));
        assert!(commands(&json!({})).is_empty());
    }

    #[test]
    fn the_report_keeps_the_parts_and_needs_a_limit() {
        let answer = json!({"totalTokens": 65200, "maxTokens": 400000, "categories": [
            {"id": "messages", "name": "Messages", "tokens": 25000, "kind": "used"},
            {"id": "mcp_tools_deferred", "name": "MCP tools", "tokens": 535800, "kind": "deferred"},
            {"id": "autocompact_buffer", "name": "Autocompact buffer", "tokens": 33000, "kind": "buffer"},
            {"id": "free_space", "name": "Free space", "tokens": 301800, "kind": "free"},
            {"id": "later", "name": "A new kind", "tokens": 1, "kind": "unknown"},
            {"id": "broken", "name": "No number", "kind": "used"},
        ]});
        let got = report(&answer, true).unwrap();
        assert_eq!((got.used, got.limit, got.live), (65200, 400000, true));
        let parts: Vec<_> = got.parts.iter().map(|p| (p.id.as_str(), p.tokens, p.kind)).collect();
        assert_eq!(parts, [
            ("messages", 25000, PartKind::Used), ("mcp_tools_deferred", 535800, PartKind::Deferred),
            ("autocompact_buffer", 33000, PartKind::Buffer), ("free_space", 301800, PartKind::Free),
        ]);
        assert_eq!(serde_json::to_value(&got.parts[1]).unwrap()["kind"], "deferred");
        assert!(report(&json!({"totalTokens": 5}), false).is_err());
    }

    #[cfg(unix)]
    fn fake(dir: &std::path::Path, body: &str) -> Config {
        use std::os::unix::fs::PermissionsExt;
        let program = dir.join("fake");
        std::fs::write(&program, format!("#!/usr/bin/env python3\nimport json, sys, time\n{body}")).unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
        Config {
            agent: Agent::Claude, program, cwd: dir.into(), model: Some("example".into()), effort: None, permission: Permission::Ask,
            env: vec![], disabled_mcp: vec![], mcp: Default::default(), computer: None, acp: None,
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_cli_started_for_a_question_runs_no_hooks_and_saves_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let config = fake(dir.path(), r#"
args = sys.argv[1:]
assert "--no-session-persistence" in args and "--strict-mcp-config" in args and "--model=example" in args
assert json.loads(args[args.index("--settings") + 1]) == {"disableAllHooks": True}
assert args[args.index("--setting-sources") + 1] == "user" and "--resume=0197a3d8-d0e2" in args
print("not json", flush=True)
print(json.dumps({"type": "system", "subtype": "init"}), flush=True)
ask = json.loads(sys.stdin.readline())
assert ask["type"] == "control_request"
for request in ["other", ask["request_id"]]:
    print(json.dumps({"type": "control_response", "response": {"subtype": "success", "request_id": request, "response": {"for": request}}}), flush=True)
"#);
        let mut talk = talk(&config, Some("0197a3d8-d0e2")).unwrap();
        assert_eq!(talk.ask(CONTEXT).unwrap(), json!({"for": CONTEXT}));
    }

    #[test]
    #[ignore = "asks the Claude CLI of this computer; it uses no tokens"]
    fn the_installed_cli_tells_its_commands_and_its_context() {
        let dir = tempfile::tempdir().unwrap();
        for permission in [Permission::Ask, Permission::Read] {
            let config = claude(dir.path().into(), None, None, permission).unwrap();
            let mut talk = talk(&config, None).unwrap();
            let list = commands(&talk.ask("initialize").unwrap());
            let context = report(&talk.ask(CONTEXT).unwrap(), false).unwrap();
            println!("{permission:?}: {} commands, {} of them the CLI's own, {} parts", list.len(), list.iter().filter(|c| c.builtin).count(), context.parts.len());
            assert_eq!(list.iter().any(|c| c.name == "compact" && c.builtin), permission != Permission::Read);
            assert!(context.used > 0 && context.parts.iter().any(|part| part.kind == PartKind::Free));
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_refusal_an_early_end_and_silence_are_errors() {
        let refused = r#"
ask = json.loads(sys.stdin.readline())
print(json.dumps({"type": "control_response", "response": {"subtype": "error", "request_id": ask["request_id"], "error": "Unsupported"}}), flush=True)
time.sleep(5)
"#;
        for (body, message) in [(refused, not_known()), ("sys.exit(3)\n", no_answer())] {
            let dir = tempfile::tempdir().unwrap();
            assert_eq!(talk(&fake(dir.path(), body), None).unwrap().ask(CONTEXT), Err(message));
        }
        let dir = tempfile::tempdir().unwrap();
        let config = fake(dir.path(), "time.sleep(30)\n");
        let started = Instant::now();
        let mut silent = Talk::start(config.base_command(), Duration::from_millis(300)).unwrap();
        assert_eq!(silent.ask(CONTEXT), Err(too_slow()));
        drop(silent);
        assert!(started.elapsed() < Duration::from_secs(10), "the CLI ends with the talk");
    }
}
