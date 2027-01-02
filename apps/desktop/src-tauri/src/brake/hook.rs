//! The brake as a hook of Claude Code: `desk --desk-brake <mode> <runtime folder>` before every tool call.
//!
//! The hook decides by itself, so an ordinary command never waits for Desk. It prints nothing for what may go on. When it
//! fails, crashes or takes too long, `onFailure: block` stops the command, and so does a hit while Desk is not running.
//!
//! Files in `desk2-runtime/brake`: `on` says that Desk runs, its language and whether the evening is quiet; `owners.json`
//! holds whose the repositories of the person are; `<id>.stopped` is a thing that was refused, for the list in Desk;
//! `<slug>.alone` is a terminal nobody follows. A forged `on` gives at most a question to the person. An agent can still
//! reach these files from a script, which the brake does not see.

use super::target::{self, Place, Repo, Trash};
use super::{Hit, Stop};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// The first start of a new Desk takes seconds, because macOS looks through the program; later ones take milliseconds.
const TIMEOUT: u64 = 30;
/// `on` is written every few seconds.
const FRESH: u64 = 60;
/// Before the hits in what the hook tells the chat, where Desk reads them.
const MARK: &str = "desk-brake:";
/// Every refusal that an agent reads begins with this (also in rules.rs). By it the meter of a run knows them.
pub const NAME: &str = "Desk's safety brake:";
/// Tells the hook of a bot which one it is.
pub const CHAT_ENV: &str = "DESK_BRAKE_CHAT";

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Mode {
    /// Desk gets the question over the channel of the chat and decides there.
    Chat,
    /// Claude asks in its window.
    Terminal,
    /// A bot or a workflow: nobody sits there to answer.
    Alone,
}

impl Mode {
    fn name(self) -> &'static str {
        match self {
            Self::Chat => "chat",
            Self::Terminal => "terminal",
            Self::Alone => "alone",
        }
    }

    fn from(name: &str) -> Option<Self> {
        [Self::Chat, Self::Terminal, Self::Alone].into_iter().find(|m| m.name() == name)
    }
}

#[derive(Serialize, Deserialize, Default, Debug)]
pub struct On {
    pub pid: u32,
    pub english: bool,
    pub quiet: bool,
}

/// Something that was refused because nobody could answer.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Stopped {
    pub hits: Vec<Hit>,
    /// Its place in the list of the owner: a slug, `talk:<id>` or `bot:<id>`. Empty for a step nobody can open.
    pub chat: String,
    pub conversation: String,
    pub cwd: String,
}

#[derive(Serialize, Deserialize, Default)]
struct Owners {
    /// The shared folder of a repository, and the owners of its remotes when Desk first saw it.
    projects: BTreeMap<String, Vec<String>>,
}

pub fn dir(runtime: &Path) -> PathBuf {
    runtime.join("brake")
}

/// The entry for `claude --settings`.
pub fn entry(exe: &Path, runtime: &Path, mode: Mode) -> Value {
    let (exe, runtime) = (exe.display().to_string(), runtime.display().to_string());
    let mut hook = if cfg!(windows) {
        json!({ "type": "command", "command": exe, "args": ["--desk-brake", mode.name(), runtime] })
    } else {
        json!({ "type": "command", "command": format!("{} --desk-brake {} {}", crate::tmux::shell_quote(&exe), mode.name(), crate::tmux::shell_quote(&runtime)) })
    };
    hook["timeout"] = json!(TIMEOUT);
    hook["onFailure"] = json!("block");
    json!({ "matcher": "*", "hooks": [hook] })
}

fn write(path: &Path, text: &str) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
    std::fs::write(&tmp, text)?;
    std::fs::rename(tmp, path)
}

/// Desk runs, and says how it is.
pub fn open(runtime: &Path, quiet: bool) {
    let on = On { pid: std::process::id(), english: crate::i18n::english(), quiet };
    let _ = write(&dir(runtime).join("on"), &json!(on).to_string());
}

pub fn close(runtime: &Path) {
    let _ = std::fs::remove_file(dir(runtime).join("on"));
}

/// What a running Desk says; `None` without one.
fn desk(runtime: &Path) -> Option<On> {
    let path = dir(runtime).join("on");
    let age = std::fs::metadata(&path).ok()?.modified().ok()?.elapsed().unwrap_or_default();
    let on: On = serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()?;
    (age.as_secs() <= FRESH && alive(on.pid)).then_some(on)
}

#[cfg(unix)]
fn alive(pid: u32) -> bool {
    // SAFETY: signal 0 only asks whether the process is there.
    i32::try_from(pid).is_ok_and(|pid| pid > 0 && unsafe { libc::kill(pid, 0) } == 0)
}

/// The age of the file has to do.
#[cfg(not(unix))]
fn alive(pid: u32) -> bool {
    pid > 0
}

/// Notes whose the repositories in `folders` are. A repository noted before stays as it was, so an agent that points a
/// remote elsewhere changes nothing.
pub fn remember(runtime: &Path, folders: &[PathBuf]) {
    let path = dir(runtime).join("owners.json");
    let mut all = owners(runtime);
    let home = crate::env::home();
    let before = all.projects.len();
    for folder in folders {
        let Some(repo) = Repo::find(folder, &home) else { continue };
        let owners = repo.remotes(&home).owners();
        if !owners.is_empty() {
            all.projects.entry(repo.key()).or_insert(owners);
        }
    }
    if all.projects.len() != before {
        let _ = write(&path, &json!(all).to_string());
    }
}

/// Whether the person follows the terminal `slug`; a workflow opens some that nobody does.
pub fn set_alone(runtime: &Path, slug: &str, alone: bool) {
    let mark = dir(runtime).join(format!("{slug}.alone"));
    if alone {
        let _ = write(&mark, "");
    } else {
        let _ = std::fs::remove_file(mark);
    }
}

fn is_alone(runtime: &Path, slug: &str) -> bool {
    dir(runtime).join(format!("{slug}.alone")).exists()
}

fn owners(runtime: &Path) -> Owners {
    std::fs::read_to_string(dir(runtime).join("owners.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

/// Whether Desk has noted repositories before.
pub fn has_owners(runtime: &Path) -> bool {
    dir(runtime).join("owners.json").exists()
}

pub fn place(runtime: &Path, root: &Path, cwd: &Path) -> Place {
    let (home, noted) = (crate::env::home(), owners(runtime).projects);
    let of_project = Repo::find(root, &home).and_then(|repo| noted.get(&repo.key()));
    let hosts = of_project.into_iter().flatten().filter_map(|o| o.split('/').next().map(String::from)).collect();
    Place {
        cwd: cwd.into(),
        root: root.into(),
        home,
        hosts,
        owners: noted.into_values().flatten().collect(),
        guarded: vec![runtime.into()],
        temporary: target::temporary(),
        trash: Trash::here(),
        project_rules: crate::project_rules::load_snapshot(runtime, root),
    }
}

/// `desk --desk-brake …`; the number is the exit code. 2 stops the command and shows the agent what stands on stderr.
pub fn run(args: &[String]) -> i32 {
    let unread = || {
        eprintln!("Desk's safety brake could not read this tool call, so it was not started.");
        2
    };
    let (Some(mode), Some(runtime)) = (args.first().and_then(|m| Mode::from(m)), args.get(1).map(Path::new)) else { return unread() };
    let Some(payload) = std::io::read_to_string(std::io::stdin()).ok().and_then(|text| serde_json::from_str::<Value>(&text).ok()) else { return unread() };
    let alone = || std::env::var("DESK_SLUG").is_ok_and(|slug| is_alone(runtime, &slug));
    let mode = if mode == Mode::Terminal && alone() { Mode::Alone } else { mode };
    let root = std::env::var_os("CLAUDE_PROJECT_DIR").map(PathBuf::from);
    if let Some(answer) = answer(mode, runtime, root, &payload) {
        println!("{answer}");
    }
    0
}

fn answer(mode: Mode, runtime: &Path, root: Option<PathBuf>, payload: &Value) -> Option<Value> {
    let text = |key: &str| payload[key].as_str().unwrap_or_default();
    let cwd = PathBuf::from(text("cwd"));
    let root = root.filter(|r| r.is_absolute()).unwrap_or_else(|| cwd.clone());
    let desk = desk(runtime);
    if let Some(on) = &desk {
        crate::i18n::set(if on.english { "en" } else { "pl" });
    }
    let reply = |decision: &str, reason: String| {
        Some(json!({ "hookSpecificOutput": { "hookEventName": "PreToolUse", "permissionDecision": decision, "permissionDecisionReason": reason } }))
    };
    let hits = match super::check(text("tool_name"), &payload["tool_input"], &place(runtime, &root, &cwd)) {
        Some(Stop::Refuse(why)) => return reply("deny", why),
        Some(Stop::Ask(hits)) => hits,
        None => return crate::conflicts::hook::check_pre_tool_use(runtime, &root, payload),
    };
    match (mode, desk) {
        (Mode::Chat, _) => reply("ask", format!("{MARK}{}", json!(hits))),
        (Mode::Terminal, Some(on)) if !on.quiet => reply("ask", asked(&hits)),
        (_, desk) => {
            let chat = [CHAT_ENV, "DESK_SLUG"].iter().find_map(|name| std::env::var(name).ok()).unwrap_or_default();
            let stopped = Stopped { hits, chat, conversation: text("session_id").into(), cwd: text("cwd").into() };
            note(runtime, &stopped);
            reply("deny", refused(&stopped.hits, mode, desk.is_some()))
        }
    }
}

/// What the person reads in the window of Claude.
fn asked(hits: &[Hit]) -> String {
    let lines = hits.iter().map(Hit::line).collect::<Vec<_>>().join("; ");
    tr!(format!("Hamulec Deska. {lines}"), format!("Desk's safety brake. {lines}"))
}

/// What the agent reads when nobody can answer.
pub fn refused(hits: &[Hit], mode: Mode, desk: bool) -> String {
    let why = match (mode, desk) {
        (Mode::Alone, _) => "Nobody follows this session, so nobody can allow it now.",
        (_, true) => "The owner is done for today, so this waits until the morning.",
        (_, false) => "Desk is not running, so nobody can allow it now.",
    };
    format!("{NAME} not done. {}. {why} Do the rest of the task, do not try this another way, and say at the end that it was left undone.", hits.iter().map(Hit::line).collect::<Vec<_>>().join("; "))
}

/// The hits the hook gave to the chat with its question, `None` when the question is of somebody else.
pub fn hits_of(reason: &str) -> Option<Vec<Hit>> {
    let text = reason.split_once(MARK)?.1;
    // Whatever stands after the list does not matter; a list that cannot be read is still a hit.
    let hits = serde_json::Deserializer::from_str(text).into_iter::<Vec<Hit>>().next().and_then(Result::ok);
    Some(hits.filter(|h| !h.is_empty()).unwrap_or_else(|| vec![Hit { kind: super::Kind::Send, what: tr!("Czynność zatrzymana przez hamulec", "Something the safety brake stopped").into(), target: String::new(), named: Vec::new(), rule_id: None, rule_name: None }]))
}

pub fn note(runtime: &Path, stopped: &Stopped) {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    let _ = write(&dir(runtime).join(format!("{now}-{}.stopped", std::process::id())), &json!(stopped).to_string());
}

/// Takes the notes of refused things, the oldest first.
pub fn take_stopped(runtime: &Path) -> Vec<Stopped> {
    let Ok(files) = std::fs::read_dir(dir(runtime)) else { return Vec::new() };
    let mut paths: Vec<PathBuf> = files.flatten().map(|f| f.path()).filter(|p| p.extension().is_some_and(|e| e == "stopped")).collect();
    paths.sort();
    paths
        .iter()
        .filter_map(|path| {
            let text = std::fs::read_to_string(path);
            let _ = std::fs::remove_file(path);
            serde_json::from_str(&text.ok()?).ok()
        })
        .collect()
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::brake::Kind;

    fn call(command: &str) -> Value {
        json!({ "tool_name": "Bash", "tool_input": { "command": command }, "cwd": "/nowhere/app", "session_id": "s-1" })
    }

    fn decision(answer: &Option<Value>) -> &str {
        answer.as_ref().map_or("", |a| a["hookSpecificOutput"]["permissionDecision"].as_str().unwrap())
    }

    fn reason(answer: &Option<Value>) -> &str {
        answer.as_ref().map_or("", |a| a["hookSpecificOutput"]["permissionDecisionReason"].as_str().unwrap())
    }

    #[test]
    fn ordinary_commands_get_no_answer_with_or_without_desk() {
        let dir = tempfile::tempdir().unwrap();
        for mode in [Mode::Chat, Mode::Terminal, Mode::Alone] {
            assert_eq!(answer(mode, dir.path(), None, &call("git commit -m 'rm -rf ~/x' && ls")), None);
        }
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0, "nothing is asked or written");
    }

    #[test]
    fn a_hit_is_asked_where_somebody_can_answer() {
        let dir = tempfile::tempdir().unwrap();
        let release = call("gh release create v1.2");
        let chat = answer(Mode::Chat, dir.path(), None, &release);
        assert_eq!(decision(&chat), "ask");
        let hits = hits_of(reason(&chat)).unwrap();
        assert_eq!((hits[0].kind, hits[0].target.as_str()), (Kind::Publish, "v1.2"));
        assert_eq!(hits_of("a question of somebody else"), None);
        assert_eq!(hits_of("desk-brake:broken").unwrap().len(), 1, "it stays a hit");

        // The terminal: without Desk, with it, in the quiet of the evening, after a crash.
        assert_eq!(decision(&answer(Mode::Terminal, dir.path(), None, &release)), "deny");
        open(dir.path(), false);
        let asked = answer(Mode::Terminal, dir.path(), None, &release);
        assert_eq!(decision(&asked), "ask");
        assert!(reason(&asked).contains("v1.2"));
        assert_eq!(decision(&answer(Mode::Alone, dir.path(), None, &release)), "deny");
        open(dir.path(), true);
        let quiet = answer(Mode::Terminal, dir.path(), None, &release);
        assert!(decision(&quiet) == "deny" && reason(&quiet).contains("until the morning"));
        std::fs::write(super::dir(dir.path()).join("on"), r#"{"pid":99999999,"english":true,"quiet":false}"#).unwrap();
        assert_eq!(decision(&answer(Mode::Terminal, dir.path(), None, &release)), "deny");
        close(dir.path());

        let stopped = take_stopped(dir.path());
        assert_eq!(stopped.len(), 4);
        assert_eq!((stopped[0].conversation.as_str(), stopped[0].hits[0].target.as_str()), ("s-1", "v1.2"));
        assert!(take_stopped(dir.path()).is_empty());
    }

    #[test]
    fn deleting_outside_is_refused_everywhere_with_another_way() {
        let dir = tempfile::tempdir().unwrap();
        open(dir.path(), false);
        for mode in [Mode::Chat, Mode::Terminal, Mode::Alone] {
            assert_eq!(decision(&answer(mode, dir.path(), None, &call("rm -rf /nowhere/else"))), if Trash::here().is_some() { "deny" } else if mode == Mode::Alone { "deny" } else { "ask" });
        }
    }

    #[test]
    fn a_remote_that_changed_later_is_not_the_one_desk_noted() {
        let dir = tempfile::tempdir().unwrap();
        let (runtime, repo) = (dir.path().join("runtime"), dir.path().join("app"));
        std::fs::create_dir_all(repo.join(".git")).unwrap();
        let config = |owner: &str| std::fs::write(repo.join(".git/config"), format!("[remote \"origin\"]\nurl = https://github.com/{owner}/app\n")).unwrap();
        config("me");
        remember(&runtime, std::slice::from_ref(&repo));
        let push = json!({ "tool_name": "Bash", "tool_input": { "command": "git push origin feature" }, "cwd": repo });
        assert_eq!(answer(Mode::Chat, &runtime, None, &push), None);
        config("other");
        remember(&runtime, std::slice::from_ref(&repo));
        let hits = answer(Mode::Chat, &runtime, None, &push);
        assert_eq!(hits_of(reason(&hits)).unwrap()[0].target, "https://github.com/other/app feature");
    }

    #[test]
    fn the_entry_stops_the_command_when_the_hook_fails() {
        let entry = entry(Path::new("/A pp/desk"), Path::new("/x y"), Mode::Alone);
        let hook = &entry["hooks"][0];
        assert_eq!((hook["onFailure"].as_str(), entry["matcher"].as_str()), (Some("block"), Some("*")));
        assert_eq!(hook["command"], "'/A pp/desk' --desk-brake alone '/x y'");
        assert_eq!(run(&["alone".into()]), 2);
    }
}
