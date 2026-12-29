//! Commands of agents that work on this Mac, read from the processes: those of terminals and of agents that tell Desk
//! nothing, and what a finished command left behind (`server &`, `nohup`, a daemon). Claude in a chat tells about its own
//! commands (chat/background.rs); here is only the rest.
//!
//! Whose a process is, is known from the moment its agent starts it: the system tells at once, and Desk remembers the
//! group. That stays true when the shell is gone and the process has no parent any more. What is only guessed, from its
//! environment or its folder, is shown and cannot be stopped.
//!
//! A signal goes only to a group that began as a command of an agent, right after its number, its exact start, its user
//! and its group were read again. The window knows the id of a row, never the number of a process.

pub(crate) mod table;

use crate::chat::background::{Background, Kind, Stage, Task, View, program};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, OnceLock, mpsc};
use std::time::{Duration, Instant};
use table::{Births, Id, Proc};

const TICK: Duration = Duration::from_secs(2);
/// Nothing to follow: only a look whether an agent has come.
const IDLE: Duration = Duration::from_secs(5);
/// Asking tmux for its panes starts a program.
const ROOTS: Duration = Duration::from_secs(6);
/// A terminal has started something, which may be an agent: a look this soon after it.
const SOON: Duration = Duration::from_millis(300);
const SECOND: u64 = 1_000_000;
/// A quick command is over before anybody can read its row.
const YOUNG: u64 = 3 * SECOND;
/// The same for what Desk does not recognize.
const ODD: u64 = 10 * SECOND;
/// One that worked shorter leaves no row behind.
const WORTH: u64 = 60 * 1000;
const KEPT: u64 = 60 * 60 * 1000;
const MOST_ENDED: usize = 20;
/// How long after a polite request comes the hard one, and how long that may take.
const POLITE: Duration = Duration::from_secs(5);
const HARD: Duration = Duration::from_secs(2);
/// Session stop/sleep/close/switch cleanup grace before SIGKILL.
#[cfg_attr(not(unix), allow(dead_code))]
const SESSION_POLITE: Duration = Duration::from_secs(1);
#[cfg_attr(not(unix), allow(dead_code))]
const SESSION_HARD: Duration = Duration::from_millis(300);
/// The start of the id of every row from here.
const KEY: &str = "p:";
/// Desk cannot tell which session it comes from. No chat and no session has this id.
const NOBODY: &str = "?";
/// In the environment of an agent: the chat or the session it belongs to.
pub const CHAT_MARK: &str = "DESK_CHAT";
/// Unique per-launch token inherited by every child and orphan (ppid 1) of one session run.
pub const RUN_MARK: &str = "DESK_SESSION_RUN";
const MARKS: [&str; 2] = [CHAT_MARK, "DESK_SLUG"];

pub fn new_run_token() -> String {
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let seq = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    format!("{}-{seq}-{:016x}", std::process::id(), rand::random::<u64>())
}

/// Where a session or a chat begins.
struct Root {
    owner: String,
    pid: u32,
    /// The process is the agent, and whether that is Claude. In a terminal it is found below.
    agent: Option<bool>,
    /// The agent tells about its commands itself.
    told: bool,
}

/// An agent at work.
#[derive(Clone, Debug)]
struct Host {
    owner: String,
    group: u32,
    claude: bool,
    told: bool,
    /// Arguments of the host itself: before a forked child calls `exec`, it still carries these.
    args: Option<Vec<String>>,
}

/// A process group that a child of an agent began.
#[derive(Clone, Debug)]
struct Group {
    owner: String,
    leader: Id,
    claude: bool,
    /// It is a command of the agent, or began in one. Only such a one can be stopped.
    known: bool,
    command: Option<String>,
    host_args: Option<Vec<String>>,
}

#[derive(Clone, Debug)]
struct Row {
    key: String,
    owner: String,
    id: Id,
    known: bool,
    command: String,
    until: Option<u64>,
    stage: Stage,
    by_owner: bool,
    reason: Option<String>,
}

/// One process that has a row now.
struct Seen {
    id: Id,
    owner: String,
    known: bool,
    command: String,
    folder: Option<PathBuf>,
}

/// What is read of one process.
trait Read {
    fn args(&self, pid: u32) -> Option<Vec<String>>;
    fn fed(&self, pid: u32) -> bool;
    fn mark(&self, pid: u32) -> Option<String>;
    fn run_mark(&self, pid: u32) -> Option<String>;
    fn folder(&self, pid: u32) -> Option<PathBuf>;
    fn session(&self, pid: u32) -> Option<u32>;
}

struct System;

impl Read for System {
    fn args(&self, pid: u32) -> Option<Vec<String>> { table::args(pid) }
    fn fed(&self, pid: u32) -> bool { table::fed(pid) }
    fn mark(&self, pid: u32) -> Option<String> { table::mark(pid, &MARKS) }
    fn run_mark(&self, pid: u32) -> Option<String> { table::mark(pid, &[RUN_MARK]) }
    fn folder(&self, pid: u32) -> Option<PathBuf> { table::folder(pid) }
    fn session(&self, pid: u32) -> Option<u32> { table::session(pid) }
}

/// One process as it was when the system told about it. A moment later it may be gone.
struct Caught {
    parent: Option<u32>,
    p: Proc,
    args: Option<Vec<String>>,
    fed: bool,
}

impl Read for Caught {
    fn args(&self, _: u32) -> Option<Vec<String>> { self.args.clone() }
    fn fed(&self, _: u32) -> bool { self.fed }
    fn mark(&self, _: u32) -> Option<String> { None }
    fn run_mark(&self, _: u32) -> Option<String> { None }
    fn folder(&self, _: u32) -> Option<PathBuf> { None }
    fn session(&self, _: u32) -> Option<u32> { None }
}

enum News {
    Caught(Caught),
    /// This one has started something.
    Started(u32),
    Asked,
}

fn base(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

/// Never to be stopped, whoever started it: the server of the terminals, and a Desk.
fn spared(args: &[String]) -> bool {
    args.first().is_some_and(|first| matches!(base(first).trim_start_matches('-').split(':').next(), Some("tmux" | "desk" | "desk-2" | "desk2" | "Desk 2")))
}

/// Runs for as long as its agent does, or waits with it, and is no work of it:
/// the watcher of files that Claude keeps for git, and the hook that holds a heavy command in the queue
/// (the row of the session already says that it waits).
fn helper(args: &[String]) -> bool {
    args.iter().any(|arg| arg == "fsmonitor--daemon") || (is_shell(args) && args.get(1).is_some_and(|script| base(script) == "desk-queue.sh"))
}

fn is_shell(args: &[String]) -> bool {
    args.first().is_some_and(|first| matches!(base(first).trim_start_matches('-'), "sh" | "bash" | "zsh" | "dash" | "fish"))
}

/// Some(true): Claude.
fn agent(args: &[String]) -> Option<bool> {
    let first = base(args.first()?);
    let script = matches!(first, "node" | "bun" | "deno") || first.to_ascii_lowercase().starts_with("python");
    let named = |name: &str| {
        let name = name.trim_start_matches('-');
        let name = name.strip_suffix(".js").or_else(|| name.strip_suffix(".mjs")).unwrap_or(name);
        crate::agent_catalog::CATALOG.iter().find(|entry| entry.cmd == name || entry.aliases.contains(&name)).map(|entry| entry.id == "claude")
    };
    named(first).or_else(|| args.get(1).filter(|_| script).and_then(|arg| named(base(arg))))
}

/// The command an agent gave to a shell. None: something else, such as a helper of the agent.
fn given(args: &[String], claude: bool) -> Option<String> {
    if !is_shell(args) { return None; }
    let flag = args.iter().skip(1).take(3).position(|arg| arg.starts_with('-') && !arg.starts_with("--") && arg.ends_with('c'))? + 1;
    let script = args.get(flag + 1)?;
    if !claude { return Some(script.trim().to_string()).filter(|script| !script.is_empty()); }
    // Claude starts helpers through a shell too. Its commands have its own frame around them.
    if !(script.contains("shell-snapshots/") || script.contains(" && pwd -P >| ")) { return None; }
    let inner = script.find("eval '").map(|at| unquoted(&script[at + 5..]));
    Some(inner.unwrap_or_else(|| script.clone())).filter(|command| !command.trim().is_empty())
}

/// The first word of a shell that begins with a single quote.
fn unquoted(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(inside) = rest.strip_prefix('\'') {
        let Some(end) = inside.find('\'') else { out.push_str(inside); break };
        out.push_str(&inside[..end]);
        rest = &inside[end + 1..];
        for quote in [r"\'", "\"'\""] {
            if let Some(after) = rest.strip_prefix(quote) {
                out.push('\'');
                rest = after;
                break;
            }
        }
    }
    out.trim().to_string()
}

/// A program with its arguments, for the screen.
fn spelled(args: &[String]) -> String {
    let mut words = args.iter().map(String::as_str);
    let first = words.next().map(base).unwrap_or_default();
    std::iter::once(first).chain(words).collect::<Vec<_>>().join(" ").trim().chars().take(2000).collect()
}

/// The command without where it runs, on one line. Only for the screen, as the command itself.
fn name_of(command: &str) -> String {
    let mut rest = command.trim();
    while let Some((_, after)) = rest.split_once("&&").filter(|(first, _)| first.trim_start().starts_with("cd ")) {
        rest = after.trim_start();
    }
    let line = if rest.is_empty() { command } else { rest }.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut name: String = line.chars().take(60).collect();
    if line.chars().count() > 60 { name.push('…'); }
    name
}

/// Whether a shell command explicitly detached or backgrounded its work (`&`, `nohup`, `setsid`, `disown`),
/// as opposed to a foreground command (`pnpm test`, `cd app && vitest run`, `cargo test 2>&1`) whose children
/// must be cleaned up when the session ends.
pub(crate) fn is_conscious_background_command(command: &str) -> bool {
    let mut single = false;
    let mut double = false;
    let mut escape = false;
    let mut word = String::new();
    let mut prev = '\0';
    let mut chars = command.chars().peekable();
    let check_word = |w: &str| matches!(base(w), "nohup" | "setsid" | "disown");
    while let Some(c) = chars.next() {
        if escape {
            escape = false;
            prev = c;
            continue;
        }
        if single {
            if c == '\'' { single = false; }
            prev = c;
            continue;
        }
        if double {
            match c {
                '\\' => escape = true,
                '"' => double = false,
                _ => {}
            }
            prev = c;
            continue;
        }
        match c {
            '\\' => escape = true,
            '\'' => single = true,
            '"' => double = true,
            '&' => {
                if check_word(&word) { return true; }
                word.clear();
                if chars.peek() == Some(&'&') || chars.peek() == Some(&'>') {
                    prev = chars.next().unwrap_or('&');
                    continue;
                }
                if prev != '>' && prev != '<' {
                    return true;
                }
            }
            c if c.is_whitespace() || matches!(c, ';' | '|' | '(' | ')') => {
                if check_word(&word) { return true; }
                word.clear();
            }
            c => word.push(c),
        }
        prev = c;
    }
    check_word(&word)
}

#[derive(Default)]
struct State {
    /// The agents of chats, from their start to their end.
    chats: Vec<(Root, Id)>,
    /// Per-launch `DESK_SESSION_RUN` tokens of open terminal sessions, by slug.
    session_runs: HashMap<String, String>,
    hosts: HashMap<u32, Host>,
    roots: HashSet<u32>,
    /// The processes were read at least once.
    looked: bool,
    /// The sessions and chats whose agent Desk has seen.
    owners: HashSet<String>,
    groups: HashMap<u32, Group>,
    rows: Vec<Row>,
    /// Whether a process is an agent, and what is guessed about one without a parent.
    agents: HashMap<Id, Option<bool>>,
    guesses: HashMap<Id, Option<(String, Option<PathBuf>)>>,
    /// Where the agents work.
    folders: HashSet<PathBuf>,
    /// What gets a signal now has no row of its own until that is over.
    stopping: HashSet<Id>,
    count: u64,
}

impl State {
    fn is_agent(&mut self, p: &Proc, now: u64, read: &dyn Read) -> Option<bool> {
        if let Some(known) = self.agents.get(&p.id) { return *known; }
        let found = read.args(p.id.pid).and_then(|args| agent(&args));
        // A young process may still become another program.
        if found.is_some() || now.saturating_sub(p.id.start) > YOUNG { self.agents.insert(p.id, found); }
        found
    }

    fn find_hosts(&mut self, terminals: &[Root], by: &BTreeMap<u32, Proc>, kids: &HashMap<u32, Vec<u32>>, now: u64, read: &dyn Read) {
        let mut hosts = HashMap::new();
        let mut chats = std::mem::take(&mut self.chats);
        // One that began after this reading is not in it, and that is no end.
        chats.retain(|(root, id)| id.start >= now || by.get(&root.pid).is_some_and(|p| p.id == *id));
        for (root, _) in &chats {
            if let Some(host) = self.hosts.get(&root.pid).filter(|_| !by.contains_key(&root.pid)) { hosts.insert(root.pid, host.clone()); }
        }
        for root in terminals.iter().chain(chats.iter().map(|(root, _)| root)) {
            let mut stack = vec![(root.pid, 0, None)];
            while let Some((pid, depth, above)) = stack.pop() {
                let Some(p) = by.get(&pid) else { continue };
                let agent = self.is_agent(p, now, read).or(root.agent.filter(|_| depth == 0));
                // Below an agent only its own second process counts (a launcher and the program). A command that runs
                // another agent is still a command.
                if above.is_some() && agent.is_none() { continue; }
                if let Some(claude) = agent {
                    hosts.entry(pid).or_insert_with(|| Host { owner: root.owner.clone(), group: p.group, claude, told: root.told, args: read.args(pid) });
                }
                if depth < 5 {
                    stack.extend(kids.get(&pid).into_iter().flatten().map(|kid| (*kid, depth + 1, agent.or(above))));
                }
            }
        }
        self.roots = terminals.iter().chain(chats.iter().map(|(root, _)| root)).map(|root| root.pid).collect();
        self.chats = chats;
        self.owners.extend(hosts.values().map(|host: &Host| host.owner.clone()));
        self.hosts = hosts;
    }

    /// A child of an agent: from now on its group belongs to that session.
    fn born(&mut self, parent: u32, child: &Proc, read: &dyn Read) {
        let Some(host) = self.hosts.get(&parent).filter(|_| !self.hosts.contains_key(&child.id.pid)) else { return };
        let make = || Group { owner: host.owner.clone(), leader: child.id, claude: host.claude, known: false, command: None, host_args: host.args.clone() };
        let group = self.groups.entry(child.id.pid).or_insert_with(make);
        if group.leader != child.id {
            *group = make();
        }
        self.recognize(child.id.pid, read, false);
    }

    fn caught(&mut self, caught: &Caught) {
        match caught.parent {
            Some(parent) => self.born(parent, &caught.p, caught),
            None if self.groups.get(&caught.p.id.pid).is_some_and(|group| group.leader == caught.p.id) => self.recognize(caught.p.id.pid, caught, true),
            None => {}
        }
    }

    /// Now that it may have become its program. `execed`: after `NOTE_EXEC`, so a real command replaces a wrapper.
    fn recognize(&mut self, leader: u32, read: &dyn Read, execed: bool) {
        let Some(group) = self.groups.get_mut(&leader).filter(|group| execed || !group.known) else { return };
        // Before it becomes its program it still has the arguments of the agent. An agent is no command.
        let Some(args) = read.args(leader) else { return };
        if agent(&args).is_some() || group.host_args.as_deref() == Some(args.as_slice()) { return; }
        let Some(command) = given(&args, group.claude) else { return };
        if group.claude || !read.fed(leader) {
            (group.known, group.command) = (true, Some(command));
        }
    }

    /// `now`: when the reading of `table` began.
    fn look(&mut self, roots: &[Root], table: &[Proc], now: u64, read: &dyn Read) {
        let by: BTreeMap<u32, Proc> = table.iter().map(|p| (p.id.pid, *p)).collect();
        let mut kids: HashMap<u32, Vec<u32>> = HashMap::new();
        for p in table { kids.entry(p.parent).or_default().push(p.id.pid); }
        self.find_hosts(roots, &by, &kids, now, read);
        let born: Vec<_> = self.hosts.keys().flat_map(|host| kids.get(host).into_iter().flatten().map(|kid| (*host, by[kid]))).filter(|(host, p)| p.group == p.id.pid || p.group == self.hosts[host].group).collect();
        for (host, child) in born {
            // One that Desk does not recognize after some time stays so.
            if !self.groups.get(&child.id.pid).is_some_and(|group| group.leader == child.id && now.saturating_sub(child.id.start) > ODD) {
                self.born(host, &child, read);
            }
        }
        // What a command starts in a group of its own (a daemon of Gradle) is still from that command.
        let mut by_start: Vec<_> = table.iter().filter(|p| p.own).collect();
        by_start.sort_by_key(|p| p.id.start);
        for p in &by_start {
            if self.groups.contains_key(&p.group) || self.hosts.contains_key(&p.id.pid) || self.roots.contains(&p.id.pid) { continue; }
            let Some(from) = by.get(&p.parent).and_then(|parent| self.groups.get(&parent.group)).filter(|group| group.known) else { continue };
            let known = !read.args(p.id.pid).is_none_or(|args| spared(&args));
            let group = Group { owner: from.owner.clone(), leader: p.id, claude: from.claude, known, command: None, host_args: None };
            self.groups.insert(p.group, group);
        }
        let mut members: HashMap<u32, Vec<&Proc>> = HashMap::new();
        for p in table { members.entry(p.group).or_default().push(p); }
        self.groups.retain(|id, group| {
            if group.leader.start >= now { return true; }
            // The number of a group that is gone can come back with another one.
            if let Some(p) = by.get(&group.leader.pid) { return p.id == group.leader; }
            members.get(id).is_some_and(|all| all.iter().any(|p| p.id.start >= group.leader.start))
        });
        self.agents.retain(|id, _| by.get(&id.pid).is_some_and(|p| p.id == *id));
        self.guesses.retain(|id, _| by.get(&id.pid).is_some_and(|p| p.id == *id));

        let mut seen = vec![];
        for (id, group) in &self.groups {
            let all: Vec<_> = members.get(id).into_iter().flatten().filter(|p| p.id.start >= group.leader.start).collect();
            for top in all.iter().filter(|p| !all.iter().any(|other| other.id.pid == p.parent)) {
                let mut wait = YOUNG;
                if let Some(host) = self.hosts.get(&top.parent) {
                    if group.known && host.told { continue; }
                    if !group.known {
                        if read.args(top.id.pid).is_some_and(|args| helper(&args)) { continue; }
                        // It talks with the agent through its input: a server of tools, a part of the agent.
                        if read.fed(top.id.pid) && !read.args(top.id.pid).is_some_and(|args| is_shell(&args)) { continue; }
                        wait = ODD;
                    }
                } else if by.get(&top.parent).is_some_and(|parent| self.groups.contains_key(&parent.group)) {
                    // A part of a command that has its own row.
                    continue;
                }
                if now.saturating_sub(top.id.start) < wait { continue; }
                let command = group.command.clone().filter(|_| top.id == group.leader).or_else(|| read.args(top.id.pid).map(|args| spelled(&args))).unwrap_or_default();
                seen.push(Seen { id: top.id, owner: group.owner.clone(), known: group.known && top.own, command, folder: None });
            }
        }
        // A command in the group of its agent: a signal for the one could reach the other, so it is only shown.
        for group in self.groups.values().filter(|group| group.known) {
            let Some(p) = by.get(&group.leader.pid).filter(|p| p.group != p.id.pid && now.saturating_sub(p.id.start) >= YOUNG) else { continue };
            if self.hosts.get(&p.parent).is_none_or(|host| host.told) { continue; }
            seen.push(Seen { id: p.id, owner: group.owner.clone(), known: false, command: group.command.clone().unwrap_or_default(), folder: None });
        }
        self.guess(table, now, read, &mut seen);
        self.looked = true;
        self.show(seen, now / 1000);
    }

    /// Processes without a parent that may come from a session: started before Desk, or too quick for it.
    fn guess(&mut self, table: &[Proc], now: u64, read: &dyn Read, seen: &mut Vec<Seen>) {
        let folders: HashSet<PathBuf> = self.hosts.keys().filter_map(|pid| read.folder(*pid)).collect();
        if folders != self.folders {
            self.guesses.retain(|_, guess| guess.is_some());
            self.folders = folders;
        }
        let folders = &self.folders;
        // A chat stands in the session of Desk itself, as every other chat.
        let own = read.session(std::process::id());
        let sessions: HashMap<u32, &str> = self.hosts.iter().filter_map(|(pid, host)| Some((read.session(*pid).filter(|session| Some(*session) != own)?, host.owner.as_str()))).collect();
        for p in table {
            let pid = p.id.pid;
            if p.parent != 1 || !p.own || self.groups.contains_key(&p.group) || self.hosts.contains_key(&pid) || self.roots.contains(&pid) || pid == std::process::id() { continue; }
            if now.saturating_sub(p.id.start) < ODD { continue; }
            let of_group = self.hosts.values().find(|host| host.group == p.group).map(|host| (host.owner.clone(), None));
            let guess = of_group.or_else(|| self.guesses.entry(p.id).or_insert_with(|| {
                if read.args(pid).is_none_or(|args| spared(&args) || helper(&args)) { return None; }
                let folder = read.folder(pid);
                let terminal = read.session(pid).and_then(|session| sessions.get(&session)).map(ToString::to_string);
                match terminal.or_else(|| read.mark(pid)) {
                    Some(owner) => Some((owner, folder)),
                    None => folder.filter(|at| folders.iter().any(|open| inside(at, open))).map(|at| (NOBODY.into(), Some(at))),
                }
            }).clone());
            let Some((owner, folder)) = guess else { continue };
            let owner = if self.owners.contains(&owner) { owner } else { NOBODY.into() };
            seen.push(Seen { id: p.id, owner, known: false, command: read.args(pid).map(|args| spelled(&args)).unwrap_or_default(), folder });
        }
    }

    fn show(&mut self, seen: Vec<Seen>, now: u64) {
        // How a stop went, its own thread says.
        for row in self.rows.iter_mut().filter(|row| row.until.is_none() && row.stage != Stage::Stopping) {
            if seen.iter().any(|seen| seen.id == row.id) { continue; }
            row.until = Some(now);
            (row.stage, row.reason) = (Stage::Ended, None);
        }
        for one in seen {
            let reason = one.folder.map(|folder| format!("{} {}", tr!("Folder:", "Folder:"), folder.display()));
            if let Some(row) = self.rows.iter_mut().find(|row| row.id == one.id && row.until.is_none()) {
                (row.owner, row.known) = (one.owner, one.known);
                if !one.command.is_empty() { row.command = one.command; }
                continue;
            }
            if self.stopping.contains(&one.id) { continue; }
            self.count += 1;
            self.rows.push(Row { key: format!("{KEY}{}", self.count), owner: one.owner, id: one.id, known: one.known, command: one.command, until: None, stage: Stage::Running, by_owner: false, reason });
        }
        self.rows.retain(|row| row.until.is_none_or(|until| until + KEPT > now && (row.by_owner || (row.known && until.saturating_sub(row.id.start / 1000) >= WORTH))));
        let ended = self.rows.iter().filter(|row| row.until.is_some()).count();
        let mut extra = ended.saturating_sub(MOST_ENDED);
        self.rows.retain(|row| row.until.is_none() || extra == 0 || { extra -= 1; false });
    }

    /// Whom a signal would reach now. Err: why there is none.
    fn target(&self, key: &str, table: &[Proc], read: &dyn Read) -> Result<Target, &'static str> {
        let doubt = tr!("Desk nie ma pewności, że to wciąż ten sam proces.", "Desk is not sure that it is still the same process.");
        let Some(row) = self.rows.iter().find(|row| row.key == key) else { return Err(doubt) };
        let Some(top) = table.iter().find(|p| p.id == row.id) else { return Ok(Target::Gone) };
        let ours = |group: &Group| group.known && row.known && group.owner == row.owner && top.id.start >= group.leader.start
            && table.iter().all(|p| p.id.pid != group.leader.pid || p.id == group.leader);
        if !self.groups.get(&top.group).is_some_and(ours) { return Err(doubt); }
        let all: Vec<_> = table.iter().filter(|p| p.group == top.group).collect();
        if !self.may(top.group, &all, read) {
            return Err(tr!("Razem z tym poleceniem działa coś, czego Desk nie zatrzymuje.", "Something works together with this command that Desk does not stop."));
        }
        let mut tree = vec![top.id];
        let mut at = 0;
        while at < tree.len() {
            let pid = tree[at].pid;
            tree.extend(all.iter().filter(|p| p.parent == pid).map(|p| p.id));
            at += 1;
        }
        // Two servers of one command stand in one group: then only the asked one goes.
        Ok(if tree.len() == all.len() { Target::Group(top.group, tree) } else { Target::Each(tree) })
    }

    /// Nobody in the group is an agent, a terminal, Desk or another user, and it is not their group.
    fn may(&self, group: u32, all: &[&Proc], read: &dyn Read) -> bool {
        let me = std::process::id();
        group > 1 && !self.hosts.values().any(|host| host.group == group) && all.iter().all(|p| {
            let pid = p.id.pid;
            p.own && pid > 1 && pid != me && !self.hosts.contains_key(&pid) && !self.roots.contains(&pid) && read.args(pid).is_some_and(|args| !spared(&args))
        })
    }

    /// Whom the hard signal reaches: the whole group again, with what it has started since, if that is still allowed.
    fn rest(&self, group: Option<u32>, left: Vec<Id>, table: &[Proc], read: &dyn Read) -> Target {
        let Some(group) = group else { return Target::Each(left) };
        let all: Vec<_> = table.iter().filter(|p| p.group == group).collect();
        if !left.iter().any(|id| all.iter().any(|p| p.id == *id)) || !self.may(group, &all, read) { return Target::Each(left); }
        Target::Group(group, all.iter().map(|p| p.id).collect())
    }

    /// Processes and process groups to terminate when a session stops, sleeps, closes or switches agent/account.
    /// Matches ONLY by descendant tree, tracked process groups, or exact `DESK_SESSION_RUN` token with verified
    /// `(pid, start)` identity — never by process name. Spares other sessions, human processes, Desk/tmux, and
    /// consciously backgrounded commands that Desk actively shows in "What works in the background".
    #[allow(clippy::too_many_arguments)]
    fn cleanup_plan(
        &self,
        owner: &str,
        root_pid: Option<u32>,
        run_token: Option<&str>,
        kill_root: bool,
        kept_bg: &[String],
        table: &[Proc],
        read: &dyn Read,
    ) -> CleanupPlan {
        let me = std::process::id();
        let by_pid: HashMap<u32, &Proc> = table.iter().map(|p| (p.id.pid, p)).collect();
        let mut kids: HashMap<u32, Vec<u32>> = HashMap::new();
        for p in table {
            if p.id.pid != p.parent {
                kids.entry(p.parent).or_default().push(p.id.pid);
            }
        }
        let my_group = by_pid.get(&me).map(|p| p.group);
        let root_group = root_pid.and_then(|rp| by_pid.get(&rp).map(|p| p.group));

        let mut owner_host_pids: HashSet<u32> = self.hosts.iter()
            .filter(|(_, host)| host.owner == owner)
            .map(|(pid, _)| *pid)
            .collect();
        if let Some(rp) = root_pid {
            owner_host_pids.insert(rp);
        }

        let mut other_pids: HashSet<u32> = HashSet::new();
        let mut other_groups: HashSet<u32> = HashSet::new();
        for (&pid, host) in &self.hosts {
            if host.owner != owner {
                other_pids.insert(pid);
                other_groups.insert(host.group);
            }
        }
        for &pid in &self.roots {
            if !owner_host_pids.contains(&pid) {
                other_pids.insert(pid);
                if let Some(p) = by_pid.get(&pid) {
                    other_groups.insert(p.group);
                }
            }
        }
        for (&pgid, group) in &self.groups {
            if group.owner != owner {
                other_groups.insert(pgid);
            }
        }

        // Consciously left background commands that Desk shows in "Co działa w tle" stay untouched.
        let mut spared_groups: HashSet<u32> = HashSet::new();
        if self.looked {
            for (&pgid, group) in &self.groups {
                if group.owner != owner || !group.known { continue; }
                if !table.iter().all(|p| p.id.pid != group.leader.pid || p.id == group.leader) { continue; }
                let conscious = if group.claude {
                    group.command.as_deref().is_some_and(|cmd| {
                        let cmd = cmd.trim();
                        kept_bg.iter().any(|k| k == cmd)
                    })
                } else {
                    let shell_gone = !table.iter().any(|p| p.id == group.leader);
                    let visible_row = self.rows.iter().any(|row| {
                        row.owner == owner && row.known && row.until.is_none()
                            && table.iter().any(|p| p.id == row.id && p.group == pgid)
                    });
                    group.command.as_deref().is_some_and(is_conscious_background_command)
                        && (shell_gone || visible_row)
                };
                if conscious {
                    spared_groups.insert(pgid);
                }
            }
        }
        // Protect every process in a spared group and any descendants it spawned.
        let mut spared_pids: HashSet<u32> = table.iter()
            .filter(|p| spared_groups.contains(&p.group))
            .map(|p| p.id.pid)
            .collect();
        let mut stack: Vec<u32> = spared_pids.iter().copied().collect();
        while let Some(pid) = stack.pop() {
            for &kid in kids.get(&pid).into_iter().flatten() {
                if spared_pids.insert(kid) {
                    if let Some(p) = by_pid.get(&kid)
                        && Some(p.group) != root_group
                        && p.group > 1
                    {
                        spared_groups.insert(p.group);
                    }
                    stack.push(kid);
                }
            }
        }

        let is_protected = |p: &Proc| -> bool {
            let pid = p.id.pid;
            if !p.own || pid <= 1 || pid == me || other_pids.contains(&pid) || spared_pids.contains(&pid) || spared_groups.contains(&p.group) {
                return true;
            }
            if read.args(pid).is_some_and(|args| spared(&args)) {
                return true;
            }
            if !kill_root {
                if owner_host_pids.contains(&pid) {
                    return true;
                }
                if root_pid.is_some_and(|rp| p.parent == rp) && read.fed(pid) && !read.args(pid).is_some_and(|args| is_shell(&args)) {
                    return true;
                }
            }
            false
        };

        let mut candidates: HashMap<u32, Id> = HashMap::new();
        let mut add_subtree = |start_pid: u32, include_self: bool| {
            let mut work = Vec::new();
            if include_self {
                work.push(start_pid);
            } else {
                work.extend(kids.get(&start_pid).into_iter().flatten().copied());
            }
            while let Some(pid) = work.pop() {
                if candidates.contains_key(&pid) { continue; }
                let Some(p) = by_pid.get(&pid) else { continue };
                if is_protected(p) { continue; }
                candidates.insert(pid, p.id);
                work.extend(kids.get(&pid).into_iter().flatten().copied());
            }
        };

        // 1. Live descendants of the session root.
        if let Some(rp) = root_pid {
            add_subtree(rp, kill_root);
        }

        // 2. Members of the session root's own process group (when ending the session process itself).
        if kill_root
            && let Some(rg) = root_group.filter(|&g| g > 1 && Some(g) != my_group && !other_groups.contains(&g) && !spared_groups.contains(&g))
        {
            for p in table.iter().filter(|p| p.group == rg) {
                add_subtree(p.id.pid, true);
            }
        }

        // 3. Process groups tracked by `shells` for this owner.
        for (&pgid, group) in &self.groups {
            if group.owner != owner || spared_groups.contains(&pgid) || other_groups.contains(&pgid) { continue; }
            if !kill_root && !group.known { continue; }
            if !table.iter().all(|p| p.id.pid != group.leader.pid || p.id == group.leader) { continue; }
            for p in table.iter().filter(|p| p.group == pgid && p.id.start >= group.leader.start) {
                add_subtree(p.id.pid, true);
            }
        }

        // 4. Processes carrying this exact launch's `DESK_SESSION_RUN` token (catches ppid 1 orphans and new PGIDs).
        if let Some(token) = run_token.filter(|t| !t.is_empty()) {
            for p in table {
                let pid = p.id.pid;
                if is_protected(p) { continue; }
                if !kill_root && p.parent != 1 && !self.groups.get(&p.group).is_some_and(|g| g.owner == owner && g.known) {
                    continue;
                }
                if read.run_mark(pid).as_deref() == Some(token) {
                    add_subtree(pid, true);
                }
            }
        }

        // Partition candidates into safe whole-group kills vs individual verified `(pid, start)` kills.
        let mut by_group: BTreeMap<u32, Vec<Id>> = BTreeMap::new();
        for (&pid, &id) in &candidates {
            if let Some(p) = by_pid.get(&pid) {
                by_group.entry(p.group).or_default().push(id);
            }
        }
        let mut plan = CleanupPlan::default();
        for (pgid, mut ids) in by_group {
            ids.sort_by_key(|id| id.pid);
            let group_members: Vec<&Proc> = table.iter().filter(|p| p.group == pgid).collect();
            let whole_group_safe = pgid > 1
                && Some(pgid) != my_group
                && !other_groups.contains(&pgid)
                && !spared_groups.contains(&pgid)
                && !group_members.is_empty()
                && group_members.iter().all(|p| candidates.contains_key(&p.id.pid) && !is_protected(p));
            if whole_group_safe {
                plan.groups.push((pgid, ids));
            } else {
                plan.each.extend(ids);
            }
        }
        plan.each.sort_by_key(|id| id.pid);
        plan
    }
}

#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct CleanupPlan {
    groups: Vec<(u32, Vec<Id>)>,
    each: Vec<Id>,
}

impl CleanupPlan {
    #[cfg_attr(not(unix), allow(dead_code))]
    fn ids(&self) -> Vec<Id> {
        let mut out: Vec<Id> = self.groups.iter().flat_map(|(_, ids)| ids.iter().copied()).chain(self.each.iter().copied()).collect();
        out.sort_by_key(|id| id.pid);
        out.dedup();
        out
    }

    #[cfg_attr(not(unix), allow(dead_code))]
    fn is_empty(&self) -> bool {
        self.groups.is_empty() && self.each.is_empty()
    }
}

fn inside(at: &Path, open: &Path) -> bool {
    let wide = open.parent().is_none() || open == crate::env::home() || crate::env::home().starts_with(open);
    !wide && at.starts_with(open)
}

#[derive(Debug, PartialEq)]
enum Target {
    Gone,
    Group(u32, Vec<Id>),
    Each(Vec<Id>),
}

/// The same process, still in the same group.
fn same(id: Id, group: Option<u32>) -> bool {
    table::one(id.pid).is_some_and(|p| p.id == id && p.own && group.is_none_or(|group| p.group == group))
}

fn send(target: &Target, signal: i32) -> Result<(), String> {
    match target {
        Target::Gone => Ok(()),
        Target::Group(group, ids) if ids.iter().any(|id| same(*id, Some(*group))) => table::signal(*group, true, signal),
        Target::Group(..) => Ok(()),
        Target::Each(ids) => ids.iter().filter(|id| same(**id, None)).try_for_each(|id| table::signal(id.pid, false, signal)),
    }
}

fn wait_for(ids: &[Id], longest: Duration) -> Vec<Id> {
    let until = Instant::now() + longest;
    loop {
        let left: Vec<_> = ids.iter().copied().filter(|id| same(*id, None)).collect();
        if left.is_empty() || Instant::now() >= until { return left; }
        std::thread::sleep(Duration::from_millis(25));
    }
}

#[cfg_attr(not(unix), allow(dead_code))]
fn send_plan(plan: &CleanupPlan, signal: i32) {
    for (group, ids) in &plan.groups {
        if ids.iter().any(|id| same(*id, Some(*group))) {
            let _ = table::signal(*group, true, signal);
        }
    }
    for id in &plan.each {
        if same(*id, None) {
            let _ = table::signal(id.pid, false, signal);
        }
    }
}

fn now_us() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |time| time.as_micros() as u64)
}

/// Reads each new process at once and leaves the thinking to the other thread.
fn listen(births: &Births, tell: &mpsc::Sender<News>) {
    table::hurry();
    let mut met: HashSet<Id> = HashSet::new();
    loop {
        for event in births.wait(Duration::from_secs(3600)) {
            if event.pid == 0 {
                if tell.send(News::Asked).is_err() { return; }
                continue;
            }
            if event.forked {
                // Those that live the shortest are read first: the newest, and one thing of each before the next.
                let mut born: Vec<_> = table::children(event.pid).into_iter().filter_map(table::one).filter(|child| !met.contains(&child.id)).collect();
                born.sort_by_key(|child| std::cmp::Reverse(child.id.start));
                born.iter().for_each(|child| births.watch(child.id.pid));
                if met.len() > 4096 { met.clear(); }
                met.extend(born.iter().map(|child| child.id));
                let args: Vec<_> = born.iter().map(|child| table::args(child.id.pid)).collect();
                for (p, args) in born.into_iter().zip(args) {
                    let caught = Caught { parent: Some(event.pid), p, args, fed: table::fed(p.id.pid) };
                    if tell.send(News::Caught(caught)).is_err() { return; }
                }
                if tell.send(News::Started(event.pid)).is_err() { return; }
            }
            // It may have become its program.
            if let Some(p) = table::one(event.pid) && tell.send(News::Caught(Caught { parent: None, p, args: table::args(event.pid), fed: table::fed(event.pid) })).is_err() { return; }
        }
    }
}

#[derive(Clone, Default)]
pub struct Shells(Arc<Mutex<State>>, Arc<OnceLock<Births>>);

static HERE: LazyLock<Shells> = LazyLock::new(Shells::default);

/// Those of this Desk.
pub fn here() -> &'static Shells {
    &HERE
}

impl Shells {
    fn state(&self) -> MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// A chat has started its agent. Told at once: its first command can come before the next look.
    pub fn agent_started(&self, chat: &str, pid: u32, claude: bool, told: bool) {
        // Nobody looks, or there is nothing to see.
        let Some(births) = self.1.get() else { return };
        let Some(p) = table::one(pid) else { return };
        let mut state = self.state();
        state.chats.push((Root { owner: chat.into(), pid, agent: Some(claude), told }, p.id));
        state.owners.insert(chat.into());
        state.hosts.insert(pid, Host { owner: chat.into(), group: p.group, claude, told, args: table::args(pid) });
        births.watch(pid);
    }

    /// A terminal was opened.
    pub fn look_soon(&self) {
        if let Some(births) = self.1.get() { births.ask(); }
    }

    /// Remembers the `DESK_SESSION_RUN` token of a terminal session so closing or sleeping it can clean up orphans.
    pub fn session_started(&self, slug: &str, run_token: String) {
        self.state().session_runs.insert(slug.into(), run_token);
    }

    #[cfg_attr(not(unix), allow(dead_code))]
    pub fn session_run(&self, slug: &str) -> Option<String> {
        self.state().session_runs.get(slug).cloned()
    }

    #[cfg_attr(not(unix), allow(dead_code))]
    pub fn take_session_run(&self, slug: &str) -> Option<String> {
        self.state().session_runs.remove(slug)
    }

    /// Captures the safe process-tree and orphan cleanup plan before the session root exits.
    #[cfg_attr(not(unix), allow(dead_code))]
    pub(crate) fn prepare_cleanup(
        &self,
        owner: &str,
        root_pid: Option<u32>,
        run_token: Option<&str>,
        kill_root: bool,
        kept_bg: &[String],
    ) -> CleanupPlan {
        let processes = table::all();
        if processes.is_empty() {
            return CleanupPlan::default();
        }
        self.state().cleanup_plan(owner, root_pid, run_token, kill_root, kept_bg, &processes, &System)
    }

    /// Terminates everything in `plan` (plus any newly orphaned processes of `run_token`), escalating SIGTERM -> SIGKILL
    /// while re-checking `(pid, start)` identity before every signal.
    #[cfg_attr(not(unix), allow(dead_code))]
    pub(crate) fn finish_cleanup(
        &self,
        plan: CleanupPlan,
        owner: &str,
        run_token: Option<&str>,
        kill_root: bool,
        kept_bg: &[String],
    ) {
        let mut all_ids = plan.ids();
        if !plan.is_empty() {
            send_plan(&plan, table::TERM);
        }
        // Catch anything that forked or became an orphan (ppid 1) while the session root exited.
        let extra = self.prepare_cleanup(owner, None, run_token, kill_root, kept_bg);
        if !extra.is_empty() {
            let extra_ids = extra.ids();
            let has_new = extra_ids.iter().any(|id| !all_ids.contains(id));
            if has_new {
                send_plan(&extra, table::TERM);
                for id in extra_ids {
                    if !all_ids.contains(&id) {
                        all_ids.push(id);
                    }
                }
            }
        }
        if all_ids.is_empty() {
            return;
        }
        let left = wait_for(&all_ids, SESSION_POLITE);
        let survivors = self.prepare_cleanup(owner, None, run_token, kill_root, kept_bg);
        if left.is_empty() && survivors.is_empty() {
            return;
        }
        if !survivors.is_empty() {
            send_plan(&survivors, table::KILL);
        }
        for id in &left {
            if same(*id, None) {
                let _ = table::signal(id.pid, false, table::KILL);
            }
        }
        let mut hard_ids = left;
        for id in survivors.ids() {
            if !hard_ids.contains(&id) {
                hard_ids.push(id);
            }
        }
        let _ = wait_for(&hard_ids, SESSION_HARD);
    }

    /// Ends all non-backgrounded child processes and orphans of a session that is closing, sleeping, or switching.
    #[cfg_attr(not(unix), allow(dead_code))]
    pub fn cleanup_session(&self, owner: &str, root_pid: Option<u32>, run_token: Option<&str>, kept_bg: &[String]) {
        let plan = self.prepare_cleanup(owner, root_pid, run_token, true, kept_bg);
        self.finish_cleanup(plan, owner, run_token, true, kept_bg);
    }

    /// Ends non-backgrounded command groups and orphans after a turn was interrupted while the agent stays alive.
    #[cfg_attr(not(unix), allow(dead_code))]
    pub fn cleanup_turn(&self, owner: &str, root_pid: u32, run_token: &str, kept_bg: &[String]) {
        let plan = self.prepare_cleanup(owner, Some(root_pid), Some(run_token), false, kept_bg);
        self.finish_cleanup(plan, owner, Some(run_token), false, kept_bg);
    }

    /// Looks for as long as Desk runs. `terminals`: the sessions and the first process of each.
    pub fn follow(&self, terminals: impl Fn() -> Vec<(String, u32)> + Send + 'static) {
        let Some(births) = Births::new() else { return };
        if self.1.set(births).is_err() { return; }
        let (tell, news) = mpsc::channel();
        let all = self.clone();
        let catch = move || {
            if let Some(births) = all.1.get() { listen(births, &tell); }
        };
        let all = self.clone();
        let run = move || {
            let Some(births) = all.1.get() else { return };
            let (mut found, mut asked): (Vec<Root>, Option<Instant>) = (vec![], None);
            let mut watched = HashSet::new();
            let mut next = Instant::now();
            loop {
                match news.recv_timeout(next.saturating_duration_since(Instant::now())) {
                    Ok(News::Asked) => { asked = None; next = next.min(Instant::now() + SOON); }
                    Ok(News::Started(pid)) => {
                        let state = all.state();
                        // A terminal: it may be an agent.
                        if state.roots.contains(&pid) && !state.hosts.contains_key(&pid) { next = next.min(Instant::now() + SOON); }
                    }
                    Ok(News::Caught(caught)) => all.state().caught(&caught),
                    Err(mpsc::RecvTimeoutError::Timeout) => {}
                    Err(mpsc::RecvTimeoutError::Disconnected) => return,
                }
                if Instant::now() < next { continue; }
                if asked.is_none_or(|at| at.elapsed() >= ROOTS) {
                    found = terminals().into_iter().map(|(owner, pid)| Root { owner, pid, agent: None, told: false }).collect();
                    asked = Some(Instant::now());
                }
                let (began, processes) = (now_us(), table::all());
                let mut state = all.state();
                // What was caught before this reading may have left something behind that stands in it.
                for one in news.try_iter() {
                    match one {
                        News::Caught(caught) => state.caught(&caught),
                        News::Asked => asked = None,
                        News::Started(_) => {}
                    }
                }
                state.look(&found, &processes, began, &System);
                let known: HashSet<u32> = state.hosts.keys().chain(&state.roots).copied().collect();
                next = Instant::now() + if state.hosts.is_empty() { IDLE } else { TICK };
                drop(state);
                known.difference(&watched).for_each(|pid| births.watch(*pid));
                watched = known;
            }
        };
        let start = |name: &str, work: Box<dyn FnOnce() + Send>| {
            if let Err(e) = std::thread::Builder::new().name(name.into()).spawn(work) { eprintln!("{name}: {e}"); }
        };
        start("shell-births", Box::new(catch));
        start("shells", Box::new(run));
    }

    /// Puts the rows into the list of the chats and the sessions, and says whose agents Desk sees.
    pub(crate) fn add(&self, views: &mut Vec<View>, background: &Background) {
        let state = self.state();
        if !state.looked { return; }
        for view in views.iter_mut() {
            view.lost.retain(|name| !view.here.contains(name));
        }
        // NOBODY is always there: Desk reads processes on this computer.
        let mut own: BTreeMap<&str, Vec<Task>> = state.owners.iter().map(String::as_str).chain([NOBODY]).map(|owner| (owner, vec![])).collect();
        for row in &state.rows {
            let chat = background.has(&row.owner);
            own.entry(&row.owner).or_default().push(Task {
                id: row.key.clone(),
                run: String::new(),
                name: name_of(&row.command),
                command: row.command.clone(),
                kind: Kind::Command,
                since: row.id.start / 1000,
                until: row.until,
                stage: row.stage,
                answer: false,
                reason: row.reason.clone(),
                told: chat && !background.is_untold(&row.owner, &plain(&row.command)),
                by_owner: row.by_owner,
                sure: false,
                process: true,
                unsure: !row.known,
                deaf: !chat,
                call: None,
                model: None,
            });
        }
        for (owner, mut tasks) in own {
            tasks.sort_by_key(|task| (task.until.is_some(), task.until.map_or(task.since, |until| u64::MAX - until)));
            match views.iter_mut().find(|view| view.chat_id == owner) {
                Some(view) => { view.tasks.extend(tasks); view.seen = true; }
                None => views.push(View { chat_id: owner.into(), tasks, lost: vec![], here: HashSet::new(), seen: true, wakes_at: None }),
            }
        }
    }

    pub fn is_row(id: &str) -> bool {
        id.starts_with(KEY)
    }

    /// Marks what can be stopped and stops it, each in its own time.
    pub(crate) fn stop(&self, keys: &[String], background: &Background) {
        for key in keys {
            let mut state = self.state();
            let Some(row) = state.rows.iter_mut().find(|row| row.key == *key && row.known && matches!(row.stage, Stage::Running | Stage::Refused)) else { continue };
            (row.stage, row.reason, row.by_owner) = (Stage::Stopping, None, true);
            let (owner, name) = (row.owner.clone(), plain(&row.command));
            drop(state);
            let (all, background, key) = (self.clone(), background.clone(), key.clone());
            std::thread::spawn(move || {
                let end = all.end(&key);
                if end == Ok(true) { background.owner_stopped(&owner, name); }
                let mut state = all.state();
                let Some(row) = state.rows.iter_mut().find(|row| row.key == key) else { return };
                match end {
                    Ok(stopped) => {
                        // It may have ended by itself a moment before.
                        (row.stage, row.by_owner) = (if stopped { Stage::Owner } else { Stage::Ended }, stopped);
                        row.until = Some(now_us() / 1000);
                    }
                    Err(why) => (row.stage, row.reason, row.by_owner) = (Stage::Refused, Some(why), false),
                }
            });
        }
    }

    /// Ok(false): there was nothing to stop any more.
    fn end(&self, key: &str) -> Result<bool, String> {
        let target = self.state().target(key, &table::all(), &System)?;
        let ids = match &target {
            Target::Gone => return Ok(false),
            Target::Group(_, ids) | Target::Each(ids) => ids.clone(),
        };
        self.state().stopping.extend(&ids);
        let end = self.signal(target, &ids);
        self.state().stopping.retain(|id| !ids.contains(id));
        end.map(|()| true)
    }

    fn signal(&self, target: Target, ids: &[Id]) -> Result<(), String> {
        let refused = |e: String| format!("{} {e}", tr!("System odmówił:", "The system refused:"));
        let group = if let Target::Group(group, _) = target { Some(group) } else { None };
        send(&target, table::TERM).map_err(refused)?;
        let left = wait_for(ids, POLITE);
        if left.is_empty() { return Ok(()); }
        let hard = self.state().rest(group, left.clone(), &table::all(), &System);
        send(&hard, table::KILL).map_err(refused)?;
        if wait_for(&left, HARD).is_empty() { return Ok(()); }
        Err(tr!("Proces nadal działa.", "The process still works.").into())
    }
}

/// The program alone: this goes to the agent and to the disk.
fn plain(command: &str) -> String {
    let name = program(command);
    if name.is_empty() { tr!("polecenie", "a command").into() } else { name }
}

#[cfg(test)]
mod tests;
