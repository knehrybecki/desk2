//! Smooth work: how many builds and test suites of the sessions run at once, so the computer stays quick for the person.
//!
//! The guard of thermal.rs is the only one that decides and slows; it keeps a `Work` and tells it when nobody may start
//! (too hot, "I need the power"). Here is what it needs for that:
//! - `classify`: which commands and processes are heavy work;
//! - `gate`: the hook that makes a command of Claude wait before it starts;
//! - `queue`: who may start now;
//! - `pace`: whether the computer has room for more or fewer, enough memory, and a person who works at it;
//! - `compilers`: the queue of all Rust compilers of the computer.
//!
//! Desk never stops or slows a program that it did not start; only compilers that Cargo itself sends to the queue wait.
//! On Windows there is no gate and no queue of compilers: only "I need the power" works there.

mod classify;
mod compilers;
pub mod gate;
pub mod pace;
mod queue;
pub mod shared;
pub mod shims;

use classify::Verdict;
use compilers::{Compilers, Goal as CompilerGoal};
use gate::Gate;
use pace::{Pace, Signs};
use queue::Queue;
pub use queue::Reason;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::time::{Duration, Instant};

/// "I need the power" ends by itself after this long.
pub const POWER: Duration = Duration::from_secs(3600);
/// Environment variable that caps parallel Vitest worker processes for agent sessions.
pub const VITEST_MAX_WORKERS: &str = "VITEST_MAX_WORKERS";
/// A look at the processes serves for so long.
const FRESH: Duration = Duration::from_millis(1500);
const PULSE: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Build,
    Test,
}

/// Options → Smooth work (layout `smooth`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Smooth {
    pub on: bool,
    /// "gentle", "balanced" or "full".
    pub mode: String,
    /// Limits of one's own; None: those of the mode.
    pub builds: Option<u32>,
    pub tests: Option<u32>,
    /// With little memory left nothing heavy starts.
    pub memory_guard: bool,
    /// The sessions go slower while the person works at an overloaded computer.
    pub you_first: bool,
    /// Clone clean Rust `target/` folders via APFS CoW for new worktrees (macOS).
    pub shared_build: bool,
    /// Maximum size of Desk's shared target template store, GB (20..=100).
    pub shared_limit_gb: u32,
    /// Sessions that were given their work go without rust-analyzer (macOS, `hooks::settings_for`).
    pub light_rust: bool,
}

impl Default for Smooth {
    fn default() -> Self {
        Self {
            on: true,
            mode: "balanced".into(),
            builds: None,
            tests: None,
            memory_guard: true,
            you_first: true,
            shared_build: true,
            shared_limit_gb: shared::DEFAULT_LIMIT_GB,
            light_rust: true,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    pub builds: u32,
    pub tests: u32,
}

impl Limits {
    pub fn of(self, kind: Kind) -> u32 {
        match kind {
            Kind::Build => self.builds,
            Kind::Test => self.tests,
        }
    }
}

const MOST: u32 = 8;

impl Smooth {
    /// Whatever a file holds, as Options would write it.
    pub fn normalized(mut self) -> Self {
        if !matches!(self.mode.as_str(), "gentle" | "balanced" | "full") {
            self.mode = Self::default().mode;
        }
        for limit in [&mut self.builds, &mut self.tests] {
            *limit = limit.map(|n| n.clamp(1, MOST));
        }
        self.shared_limit_gb = shared::normalize_limit(self.shared_limit_gb);
        self
    }

    pub fn limits(&self) -> Limits {
        let both = match self.mode.as_str() {
            "gentle" => 1,
            "full" => 4,
            _ => 2,
        };
        Limits { builds: self.builds.unwrap_or(both), tests: self.tests.unwrap_or(both) }
    }
}

/// Parallel Vitest worker limit for agents launched by Desk, derived from Options → Smooth work (`smooth.tests`).
/// Returns `None` when Smooth work is turned off. Default (`balanced`, `tests = 2`): 3 on >= 12 cores, 2 otherwise.
pub fn vitest_max_workers(smooth: &Smooth, cores: u32) -> Option<u32> {
    let smooth = smooth.clone().normalized();
    if !smooth.on {
        return None;
    }
    let cores = cores.max(1);
    let base = if cores >= 12 { 3 } else { 2 };
    let tests = smooth.limits().tests;
    let cap = (cores / 2).max(base);
    let workers = match tests {
        1 => (base - 1).max(1),
        2 => base,
        n => ((base * n) / 2).clamp(base, cap),
    };
    Some(workers.min(cores))
}

fn vitest_env_with(
    smooth: &Smooth,
    cores: u32,
    os_value: Option<&std::ffi::OsStr>,
    existing: &[(&str, &str)],
) -> Option<(&'static str, String)> {
    if os_value.is_some_and(|v| !v.is_empty()) {
        return None;
    }
    if existing.iter().any(|(k, v)| *k == VITEST_MAX_WORKERS && !v.is_empty()) {
        return None;
    }
    vitest_max_workers(smooth, cores).map(|n| (VITEST_MAX_WORKERS, n.to_string()))
}

/// Returns `("VITEST_MAX_WORKERS", value)` for an agent's environment when Smooth work is on
/// and the variable is not already set in the OS environment or `existing`.
pub fn vitest_env<K: AsRef<str>, V: AsRef<str>>(smooth: &Smooth, existing: &[(K, V)]) -> Option<(&'static str, String)> {
    let cores = std::thread::available_parallelism().map_or(4, |n| n.get() as u32);
    let os_value = std::env::var_os(VITEST_MAX_WORKERS);
    let pairs: Vec<(&str, &str)> = existing.iter().map(|(k, v)| (k.as_ref(), v.as_ref())).collect();
    vitest_env_with(smooth, cores, os_value.as_deref(), &pairs)
}

/// Applies `VITEST_MAX_WORKERS` to an agent `Command` when Smooth work is on and it is not already set.
pub fn apply_vitest_env<K: AsRef<str>, V: AsRef<str>>(cmd: &mut std::process::Command, smooth: &Smooth, existing: &[(K, V)]) {
    if let Some((key, value)) = vitest_env(smooth, existing) {
        cmd.env(key, value);
    }
}

/// Active non-tile/non-chat agent roots (e.g. CLI bots) registered while running so Smooth work recognizes their
/// process trees, queues their heavy commands, shows them in the Work panel, and applies `nice`.
static EXTRA_ROOTS: OnceLock<Mutex<Vec<(u64, String, u32)>>> = OnceLock::new();
static NEXT_ROOT_ID: AtomicU64 = AtomicU64::new(1);

fn extra_roots() -> &'static Mutex<Vec<(u64, String, u32)>> {
    EXTRA_ROOTS.get_or_init(|| Mutex::new(Vec::new()))
}

pub struct TrackedRoot {
    id: u64,
}

impl Drop for TrackedRoot {
    fn drop(&mut self) {
        if let Ok(mut list) = extra_roots().lock() {
            list.retain(|(id, _, _)| *id != self.id);
        }
    }
}

pub fn track_root(owner: String, pid: u32) -> TrackedRoot {
    let id = NEXT_ROOT_ID.fetch_add(1, Ordering::Relaxed);
    if let Ok(mut list) = extra_roots().lock() {
        list.push((id, owner, pid));
    }
    TrackedRoot { id }
}

pub fn tracked_roots() -> Vec<(String, u32)> {
    extra_roots()
        .lock()
        .map(|list| list.iter().map(|(_, owner, pid)| (owner.clone(), *pid)).collect())
        .unwrap_or_default()
}

/// Heavy work that runs in a tile or a chat.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Task {
    pub kind: Kind,
    /// The tile or the chat, as in cpu.rs.
    pub owner: String,
    pub secs: u64,
    /// Canonical main project root (shared across git worktrees), used internally to serialize full test runs per project.
    #[serde(skip)]
    pub project: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Waiting {
    pub kind: Kind,
    pub owner: String,
    pub secs: u64,
    pub reason: Reason,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Counted {
    pub running: u32,
    pub limit: u32,
}

/// For the status bar, the panel, the session tree and Options.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub on: bool,
    /// Commands can wait here (not on Windows).
    pub queue: bool,
    /// There are Rust compilers whose number Desk can set.
    pub compilers: Option<Counted>,
    pub running: Vec<Task>,
    pub waiting: Vec<Waiting>,
    /// The kinds of which a new task would have to wait now; exact only when asked for with `fresh`.
    pub full: Vec<Kind>,
    /// Seconds until "I need the power" ends; None: it is off.
    pub power: Option<u64>,
    /// Processes slowed now, for the heat or for the person.
    pub slowed: usize,
    /// They are slowed because the person works at an overloaded computer.
    pub you: bool,
    /// Fewer may run than the limit says: the computer is overloaded.
    pub lowered: bool,
    /// Desk can tell here that a person is at the computer.
    pub sees_person: bool,
    /// How busy the processor is, %.
    pub cpu: Option<f32>,
    pub memory: Option<crate::memory::Memory>,
    /// Shared Rust compilation (APFS CoW on macOS); None without Rust or outside macOS.
    pub shared: Option<shared::SharedView>,
}

struct Proc {
    pid: u32,
    parent: u32,
    secs: u64,
    args: Vec<String>,
}

/// `ps -A -o pid=,ppid=,etime=,args=`.
fn parse_ps(out: &str) -> Vec<Proc> {
    out.lines()
        .filter_map(|line| {
            let mut words = line.split_whitespace();
            let (pid, parent) = (words.next()?.parse().ok()?, words.next()?.parse().ok()?);
            let secs = elapsed(words.next()?)?;
            Some(Proc { pid, parent, secs, args: words.map(String::from).collect() })
        })
        .collect()
}

/// "[[days-]hours:]minutes:seconds".
fn elapsed(text: &str) -> Option<u64> {
    let (days, clock) = text.split_once('-').map_or(Some((0, text)), |(d, clock)| Some((d.parse::<u64>().ok()?, clock)))?;
    let secs = clock.split(':').try_fold(0, |sum, part| Some(sum * 60 + part.parse::<u64>().ok()?))?;
    Some(days * 86_400 + secs)
}

fn processes() -> Vec<Proc> {
    if cfg!(windows) {
        return Vec::new();
    }
    crate::background::command("ps")
        .args(["-A", "-o", "pid=,ppid=,etime=,args="])
        .output()
        .map(|o| parse_ps(&String::from_utf8_lossy(&o.stdout)))
        .unwrap_or_default()
}

fn is_compiler(p: &Proc) -> bool {
    p.args.first().is_some_and(|a| matches!(classify::program(a).as_str(), "rustc" | "clippy-driver" | "rustdoc")) && p.args.iter().any(|a| a == "--crate-name")
}

/// Canonical project root for a working directory: git worktrees resolve to their shared main repository root
/// so two sessions on different worktrees of the same project count as the same project.
fn resolve_project_root(cwd: &Path) -> String {
    if let Ok(common) = crate::orchestrator::git(cwd, &["rev-parse", "--git-common-dir"]) {
        let common = common.trim();
        if !common.is_empty() {
            let git_dir = cwd.join(common);
            let canonical = git_dir.canonicalize().unwrap_or(git_dir);
            if let Some(root) = canonical.parent() {
                return root.to_string_lossy().into_owned();
            }
        }
    }
    cwd.canonicalize()
        .unwrap_or_else(|_| cwd.to_path_buf())
        .to_string_lossy()
        .into_owned()
}

fn project_cached(cache: &mut HashMap<PathBuf, String>, cwd: &Path) -> String {
    if let Some(found) = cache.get(cwd) {
        return found.clone();
    }
    if cache.len() >= 256 {
        cache.clear();
    }
    let root = resolve_project_root(cwd);
    cache.insert(cwd.to_path_buf(), root.clone());
    root
}

/// The heavy work under each root. What such work starts itself (`pnpm test` starts vitest) belongs to it.
fn tasks(roots: &[(String, u32)], table: &[Proc], mut project_for_pid: impl FnMut(u32) -> Option<String>) -> Vec<Task> {
    let by_pid: HashMap<u32, &Proc> = table.iter().map(|p| (p.pid, p)).collect();
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    for p in table {
        children.entry(p.parent).or_default().push(p.pid);
    }
    let compiles = |pid: u32| {
        let (mut stack, mut seen) = (vec![pid], HashSet::new());
        while let Some(pid) = stack.pop() {
            if seen.insert(pid) {
                if by_pid.get(&pid).is_some_and(|p| is_compiler(p)) {
                    return true;
                }
                stack.extend(children.get(&pid).into_iter().flatten());
            }
        }
        false
    };
    let mut found = Vec::new();
    let mut seen = HashSet::new();
    let mut stack: Vec<(&str, u32)> = roots.iter().rev().map(|(owner, pid)| (owner.as_str(), *pid)).collect();
    while let Some((owner, pid)) = stack.pop() {
        let Some(p) = by_pid.get(&pid).filter(|_| seen.insert(pid)) else { continue };
        let kind = match classify::process(&p.args) {
            Some(Verdict::Heavy(kind)) => Some(kind),
            Some(Verdict::WhileCompiling) if compiles(pid) => Some(Kind::Build),
            Some(_) => continue,
            None => None,
        };
        match kind {
            Some(kind) => {
                let project = (kind == Kind::Test).then(|| project_for_pid(pid)).flatten();
                found.push(Task { kind, owner: owner.into(), secs: p.secs, project });
            }
            None => stack.extend(children.get(&pid).into_iter().flatten().map(|c| (owner, *c))),
        }
    }
    found.sort_by_key(|t| std::cmp::Reverse(t.secs));
    found
}

/// Build, test (including targeted single-file tests) and compiler processes under Desk's sessions,
/// together with all their descendants (such as vitest workers), excluding session roots and Desk itself.
fn work_pids(roots: &[(String, u32)], table: &[Proc]) -> Vec<u32> {
    let me = std::process::id();
    let root_pids: HashSet<u32> = roots.iter().map(|(_, pid)| *pid).collect();
    let by_pid: HashMap<u32, &Proc> = table.iter().map(|p| (p.pid, p)).collect();
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    for p in table {
        if p.pid != p.parent {
            children.entry(p.parent).or_default().push(p.pid);
        }
    }
    let compiles = |pid: u32| {
        let (mut stack, mut seen) = (vec![pid], HashSet::new());
        while let Some(pid) = stack.pop() {
            if seen.insert(pid) {
                if by_pid.get(&pid).is_some_and(|p| is_compiler(p)) {
                    return true;
                }
                stack.extend(children.get(&pid).into_iter().flatten());
            }
        }
        false
    };
    let mut matched = HashSet::new();
    let mut visited = HashSet::new();
    let mut stack: Vec<(u32, bool)> = roots.iter().map(|(_, pid)| (*pid, false)).collect();
    while let Some((pid, under_work)) = stack.pop() {
        let Some(p) = by_pid.get(&pid).filter(|_| visited.insert(pid)) else { continue };
        let is_work = under_work
            || (!root_pids.contains(&pid)
                && (is_compiler(p)
                    || matches!(classify::process(&p.args), Some(Verdict::Heavy(_) | Verdict::Light))
                    || (classify::process(&p.args) == Some(Verdict::WhileCompiling) && compiles(pid))));
        if is_work && pid > 1 && pid != me && !root_pids.contains(&pid) {
            matched.insert(pid);
        }
        stack.extend(children.get(&pid).into_iter().flatten().map(|&c| (c, is_work)));
    }
    let mut out: Vec<u32> = matched.into_iter().collect();
    out.sort_unstable();
    out
}

/// Lowers CPU priority (`nice`) of agent build/test processes on Unix without ever raising an already-niced process.
#[cfg(unix)]
fn apply_nice(pids: &[u32], already: &mut HashSet<u32>) {
    let alive: HashSet<u32> = pids.iter().copied().collect();
    already.retain(|pid| alive.contains(pid));
    for &pid in pids {
        if already.contains(&pid) {
            continue;
        }
        // SAFETY: plain POSIX priority syscalls on a single pid; gone or foreign processes fail harmlessly.
        unsafe {
            let cur = libc::getpriority(libc::PRIO_PROCESS, pid as libc::id_t);
            if cur < compilers::WORK_NICE {
                let _ = libc::setpriority(libc::PRIO_PROCESS, pid as libc::id_t, compilers::WORK_NICE);
            }
        }
        already.insert(pid);
    }
}

#[cfg(not(unix))]
fn apply_nice(_pids: &[u32], _already: &mut HashSet<u32>) {}

/// The tile or the chat that a process runs in.
fn owner_of(mut pid: u32, roots: &[(String, u32)], table: &[Proc]) -> Option<String> {
    let parents: HashMap<u32, u32> = table.iter().map(|p| (p.pid, p.parent)).collect();
    // Process trees are flatter than this; reused numbers could make a circle.
    for _ in 0..64 {
        if let Some((owner, _)) = roots.iter().find(|(_, root)| *root == pid) {
            return Some(owner.clone());
        }
        pid = *parents.get(&pid)?;
    }
    None
}

/// Decision of an external test-result cache (such as `feat/desk2-fast-tests`'s `desk-check`) consulted before a heavy
/// test command waits in the queue. Desk does not keep a second cache of its own.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TestReuse {
    /// Not cached: queue the command as usual.
    Run,
    /// Already passed on the same code: let the command start without waiting, optionally telling the agent.
    SkipQueue { note: Option<String> },
}

type TestReuseHook = Box<dyn Fn(&gate::Question) -> TestReuse + Send>;

/// What the guard keeps about heavy work.
pub struct Work {
    smooth: Smooth,
    queue: Queue,
    gate: Option<Gate>,
    compilers: Option<Compilers>,
    /// Hook for an external shared test-result cache (no second cache inside Desk).
    test_reuse: TestReuseHook,
    /// The compiler goal last given to `compilers`, and the limit it answered with.
    limited: Option<(Option<CompilerGoal>, Option<u32>)>,
    /// Working directory of queued Cargo commands so APFS target seeding runs even after waiting in the queue.
    queued_cargo: HashMap<String, PathBuf>,
    /// Build/test PIDs already lowered to `WORK_NICE`.
    niced: HashSet<u32>,
    /// Cached `cwd -> canonical main project root` for per-project test serialization.
    projects: HashMap<PathBuf, String>,
    /// Queued request IDs that came from PATH shims (plain stderr `.wait` + empty `.go` instead of Claude hook JSON).
    shim_reqs: HashSet<String>,
    compiling: u32,
    looked: Option<Instant>,
    power: Option<Instant>,
    pace: Pace,
    /// When the last command was let in.
    let_in: Option<Instant>,
    /// More run than the limit, because there was room.
    extra: bool,
    /// As last told to `step`.
    hot: bool,
    standby: bool,
    /// Desk quits: nobody waits any more.
    ended: bool,
    /// Screen checks currently run by Desk itself, counted against the test limit.
    desk_tests: HashMap<String, (String, Instant)>,
}

impl Work {
    pub fn new(smooth: Smooth, support: &Path) -> Self {
        let compilers = Compilers::of_this_computer(support);
        if let Some(c) = &compilers {
            c.tidy();
        }
        shared::init(support, smooth.on, smooth.shared_build, smooth.shared_limit_gb);
        let _ = shims::ensure(support);
        Self {
            smooth,
            queue: Queue::default(),
            gate: (!cfg!(windows)).then(|| Gate::new(&crate::env::runtime_dir(support))),
            compilers,
            test_reuse: Box::new(|_| TestReuse::Run),
            limited: None,
            queued_cargo: HashMap::new(),
            niced: HashSet::new(),
            projects: HashMap::new(),
            shim_reqs: HashSet::new(),
            compiling: 0,
            looked: None,
            power: None,
            pace: Pace::default(),
            let_in: None,
            extra: false,
            hot: false,
            standby: false,
            ended: false,
            desk_tests: HashMap::new(),
        }
    }

    /// Plugs in a lookup into a shared test-result cache (e.g. `feat/desk2-fast-tests`) so already-passing test runs
    /// do not wait in the queue.
    pub fn set_test_reuse(&mut self, hook: impl Fn(&gate::Question) -> TestReuse + Send + 'static) {
        self.test_reuse = Box::new(hook);
    }

    pub fn configure(&mut self, smooth: Smooth) {
        if !smooth.on {
            self.power = None;
        }
        if smooth != self.smooth {
            // What was found out under the old settings no longer counts.
            (self.pace, self.extra) = (Pace::default(), false);
        }
        shared::configure(smooth.on && !self.standby, smooth.shared_build, smooth.shared_limit_gb);
        self.smooth = smooth;
    }

    pub fn clear_shared(&mut self) -> u64 {
        shared::clear()
    }

    /// The work in the sessions should go slower, for the person.
    pub fn eases(&self) -> bool {
        self.powered() || self.pace.you()
    }

    /// The limits in force now.
    fn limits(&self) -> Limits {
        let Limits { builds, tests } = self.smooth.limits();
        let fewer = |n: u32| n.saturating_sub(self.pace.lowered()).max(1);
        Limits { builds: fewer(builds), tests: fewer(tests) }
    }

    pub fn need_power(&mut self, on: bool) {
        self.power = (on && self.smooth.on).then(|| Instant::now() + POWER);
    }

    /// The person needs the computer now.
    pub fn powered(&self) -> bool {
        self.power.is_some_and(|until| Instant::now() < until)
    }

    fn look(&mut self, roots: &[(String, u32)], now: Instant) -> Vec<Proc> {
        let table = processes();
        let projects = &mut self.projects;
        let running = tasks(roots, &table, |pid| {
            crate::shells::table::folder(pid).map(|dir| project_cached(projects, &dir))
        });
        self.queue.saw(running, now);
        self.compiling = table.iter().filter(|p| is_compiler(p)).count() as u32;
        self.looked = Some(now);
        table
    }

    /// Answers the commands that wait and sets the limit of the compilers. `standby`: the classic Desk is in charge.
    pub fn step(&mut self, hot: bool, standby: bool, signs: &Signs, roots: impl Fn() -> Vec<(String, u32)>) {
        if self.ended {
            return;
        }
        (self.hot, self.standby) = (hot, standby);
        let on = self.smooth.on && !standby;
        shared::configure(on, self.smooth.shared_build, self.smooth.shared_limit_gb);
        if on {
            self.pace.step(signs, &self.smooth, Instant::now());
        } else {
            (self.pace, self.extra) = (Pace::default(), false);
        }
        self.answer(on, hot, roots);
        let (limits, powered) = (self.limits(), self.powered());
        let custom = self.smooth.builds.is_some();
        let nice = self.smooth.mode != "full";
        // Only in Full power mode does extra headroom raise the compiler limit above the mode's build count;
        // default mode stays within ~1/4 of cores even if several sessions start compiling together.
        let builds = if self.extra && self.smooth.mode == "full" {
            limits.builds.max(self.queue.used(Kind::Build))
        } else {
            limits.builds
        };
        self.limit_compilers(on.then_some(CompilerGoal { builds, custom, eased: powered, nice }));
    }

    fn answer(&mut self, on: bool, hot: bool, roots: impl Fn() -> Vec<(String, u32)>) {
        let (limits, powered) = (self.limits(), self.powered());
        if !on {
            if let Some(gate) = &self.gate {
                gate.close();
            }
            self.queue.keep(|_| false);
            self.queued_cargo.clear();
            self.shim_reqs.clear();
            self.niced.clear();
            return;
        }
        let now = Instant::now();
        let ids = match &self.gate {
            Some(gate) => {
                gate.open();
                gate.sweep();
                gate.ids()
            }
            None => return,
        };
        self.queue.keep(|a| ids.contains(&a.id));
        self.queued_cargo.retain(|id, _| ids.contains(id));
        self.shim_reqs.retain(|id| ids.contains(id));
        let new: Vec<_> = ids.iter().filter(|id| !self.queue.waiting().iter().any(|a| a.id == **id)).filter_map(|id| self.gate.as_ref()?.read(id)).collect();
        let mut reused: HashMap<String, String> = HashMap::new();
        for q in &new {
            if q.kind == Some(Kind::Test)
                && let TestReuse::SkipQueue { note } = (self.test_reuse)(q)
            {
                let reply = match q.source {
                    gate::Source::Hook => note.as_deref().map(gate::note).unwrap_or_default(),
                    gate::Source::Shim => note.as_deref().map(gate::plain_note).unwrap_or_default(),
                };
                reused.insert(q.id.clone(), reply);
            }
        }
        let heavy = new.iter().any(|q| q.kind.is_some() && !reused.contains_key(&q.id));
        let should_nice = self.smooth.mode != "full";
        let need_nice_scan = should_nice && self.looked.is_none_or(|at| now.duration_since(at) >= FRESH);
        // Also until those over the limit have ended, or periodically to nice non-Claude agent builds/tests.
        if heavy || self.extra || !self.queue.waiting().is_empty() || need_nice_scan {
            let roots = roots();
            if heavy || self.extra || !self.queue.waiting().is_empty() || !roots.is_empty() {
                let table = self.look(&roots, now);
                if should_nice && !roots.is_empty() {
                    apply_nice(&work_pids(&roots, &table), &mut self.niced);
                }
                for q in new.iter().filter(|q| !reused.contains_key(&q.id)) {
                    // Not from a tile or a chat of this Desk: not its business.
                    if let Some((kind, owner)) = q.kind.zip(owner_of(q.agent, &roots, &table)) {
                        if q.command.contains("cargo")
                            && let Some(cwd) = &q.cwd
                        {
                            self.queued_cargo.insert(q.id.clone(), cwd.clone());
                        }
                        if q.source == gate::Source::Shim {
                            self.shim_reqs.insert(q.id.clone());
                        }
                        let project = (kind == Kind::Test)
                            .then(|| q.cwd.as_deref().map(|dir| project_cached(&mut self.projects, dir)))
                            .flatten();
                        self.queue.ask(q.id.clone(), owner, kind, project, now);
                    }
                }
            }
        }
        let Some(gate) = &self.gate else { return };
        for q in new.iter().filter(|q| !self.queue.waiting().iter().any(|a| a.id == q.id)) {
            gate.answer(&q.id, reused.get(&q.id).map_or("", String::as_str));
        }
        let held = if powered {
            Some(Reason::Power)
        } else if hot {
            Some(Reason::Hot)
        } else {
            self.pace.low().then_some(Reason::Memory)
        };
        let mut go = self.queue.decide(held, Some(limits), now);
        if go.is_empty() && held.is_none() && self.pace.room(self.let_in, now) {
            go.extend(self.queue.one_more(now));
            self.extra |= !go.is_empty();
        }
        if !go.is_empty() {
            self.let_in = Some(now);
        }
        for ask in go {
            // Before the first Cargo build/test in a worktree without `target/`, seed it via APFS CoW if possible
            // (also when the command waited in the queue across earlier ticks).
            if self.smooth.shared_build
                && let Some(cwd) = self.queued_cargo.remove(&ask.id)
            {
                shared::seed_for_dir(&cwd);
            }
            if self.shim_reqs.remove(&ask.id) {
                gate.answer(&ask.id, "");
            } else {
                gate.answer(&ask.id, &gate::told(ask.kind, now.duration_since(ask.since), ask.reason));
            }
        }
        for ask in self.queue.waiting() {
            if self.shim_reqs.contains(&ask.id)
                && let Some(reason) = ask.reason
            {
                gate.wait(&ask.id, &gate::waiting_line(ask.kind, reason));
            }
        }
        self.extra &= self.pace.lowered() == 0 && (self.queue.used(Kind::Build) > limits.builds || self.queue.used(Kind::Test) > limits.tests);
    }

    fn would_wait(&self, kind: Kind) -> bool {
        if self.gate.is_none() || !self.smooth.on || self.standby || self.ended {
            return false;
        }
        let desk_used = if kind == Kind::Test { self.desk_tests.len() as u32 } else { 0 };
        let full = self.queue.used(kind) + desk_used >= self.limits().of(kind) && !self.pace.room(self.let_in, Instant::now());
        let held = self.hot || self.powered() || self.pace.low() && !self.queue.idle();
        held || full || self.queue.waiting().iter().any(|a| a.kind == kind)
    }

    /// Tries to reserve one slot of the test limit for a check run by Desk itself.
    /// Respects "Smooth work", "I need the power", thermal guard, and low-memory guard.
    pub fn try_take_desk_test(&mut self, id: &str, owner: &str) -> Result<(), Reason> {
        if self.desk_tests.contains_key(id) {
            return Ok(());
        }
        if !self.smooth.on || self.standby || self.ended {
            self.desk_tests.insert(id.into(), (owner.into(), Instant::now()));
            return Ok(());
        }
        if self.powered() {
            return Err(Reason::Power);
        }
        if self.hot {
            return Err(Reason::Hot);
        }
        let used = self.queue.used(Kind::Test) + self.desk_tests.len() as u32;
        if self.pace.low() && (!self.queue.idle() || !self.desk_tests.is_empty()) {
            return Err(Reason::Memory);
        }
        let limit = self.limits().tests;
        if used >= limit {
            return Err(Reason::Full { used, limit: limit.max(used) });
        }
        self.desk_tests.insert(id.into(), (owner.into(), Instant::now()));
        Ok(())
    }

    pub fn release_desk_test(&mut self, id: &str) {
        self.desk_tests.remove(id);
    }

    fn limit_compilers(&mut self, want: Option<CompilerGoal>) {
        let Some(compilers) = &self.compilers else { return };
        match want {
            // Asked again when there was nothing to limit: Rust may have come since.
            Some(goal) if self.limited.is_none_or(|(had, limit)| had != Some(goal) || limit.is_none()) => {
                self.limited = Some((Some(goal), compilers.set(goal)));
            }
            Some(_) => {}
            None => {
                if self.limited != Some((None, None)) {
                    compilers.undo();
                    self.limited = Some((None, None));
                }
            }
        }
    }

    /// `fresh`: also what runs now, for the open panel.
    pub fn view(&mut self, fresh: bool, slowed: usize, cpu: Option<f32>, roots: impl Fn() -> Vec<(String, u32)>) -> View {
        let now = Instant::now();
        if fresh && self.looked.is_none_or(|at| now.duration_since(at) > FRESH) {
            self.look(&roots(), now);
        }
        // Turned off there is no limit in force, but Options still offers one.
        let limit = self.limited.and_then(|(_, limit)| limit);
        let can = limit.is_some() || self.compilers.as_ref().is_some_and(Compilers::can_limit);
        View {
            on: self.smooth.on,
            queue: self.gate.is_some(),
            compilers: can.then(|| Counted { running: self.compiling, limit: limit.unwrap_or(0) }),
            running: self.queue.running().to_vec(),
            waiting: self
                .queue
                .waiting()
                .iter()
                .filter_map(|a| Some(Waiting { kind: a.kind, owner: a.owner.clone(), secs: now.duration_since(a.since).as_secs(), reason: a.reason? }))
                .collect(),
            full: [Kind::Build, Kind::Test].into_iter().filter(|k| self.would_wait(*k)).collect(),
            power: self.power.and_then(|until| until.checked_duration_since(now)).map(|left| left.as_secs()),
            slowed,
            you: slowed > 0 && self.pace.you(),
            lowered: self.pace.lowered() > 0,
            sees_person: pace::SEES_PERSON,
            cpu,
            memory: crate::memory::read(),
            shared: (can && shared::SUPPORTED).then(|| shared::view(self.smooth.on && self.smooth.shared_build, self.smooth.shared_limit_gb)),
        }
    }

    /// Desk quits: whoever waits may go, and the compilers get their usual limit.
    pub fn end(&mut self) {
        self.ended = true;
        self.power = None;
        if let Some(gate) = &self.gate {
            gate.close();
        }
        if self.smooth.on && self.limited.is_some_and(|(had, _)| had.is_some_and(|g| g.eased)) {
            self.limit_compilers(Some(CompilerGoal {
                builds: self.smooth.limits().builds,
                custom: self.smooth.builds.is_some(),
                eased: false,
                nice: self.smooth.mode != "full",
            }));
        }
    }

    fn folder(&self) -> Option<std::path::PathBuf> {
        Some(self.gate.as_ref()?.dir().into())
    }
}

/// Wakes the thread of the queue: something changed that may let someone in.
#[derive(Default)]
pub struct Bell(OnceLock<Sender<()>>);

impl Bell {
    pub fn ring(&self) {
        if let Some(bell) = self.0.get() {
            let _ = bell.send(());
        }
    }

    fn hang(&self) -> Receiver<()> {
        let (tx, rx) = channel();
        let _ = self.0.set(tx);
        rx
    }
}

/// Runs `step` at each question of a hook and every few seconds. `waits`: whether somebody waits.
pub fn spawn(bell: &Bell, folder: impl FnOnce() -> Option<std::path::PathBuf> + Send + 'static, mut step: impl FnMut() -> bool + Send + 'static) {
    use notify::Watcher;
    let rx = bell.hang();
    let tx = bell.0.get().cloned();
    std::thread::spawn(move || {
        let watcher = folder().zip(tx).and_then(|(dir, tx)| {
            std::fs::create_dir_all(&dir).ok()?;
            let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
                // Only questions: Desk's own files must not wake it.
                if event.is_ok_and(|e| e.paths.iter().any(|p| p.extension().is_some_and(|e| e == "req")) && !matches!(e.kind, notify::EventKind::Access(_))) {
                    let _ = tx.send(());
                }
            })
            .ok()?;
            watcher.watch(&dir, notify::RecursiveMode::NonRecursive).ok()?;
            Some(watcher)
        });
        loop {
            let somebody = step();
            match rx.recv_timeout(if somebody { Duration::from_secs(1) } else { PULSE }) {
                Ok(()) => while rx.try_recv().is_ok() {},
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => break,
            }
        }
        drop(watcher);
    });
}

impl Work {
    /// Does a build or a whole test suite run under these roots, or wait for its turn? Also with smooth work turned off.
    pub fn goes_on(&mut self, roots: &[(String, u32)]) -> bool {
        self.look(roots, Instant::now());
        !self.queue.running().is_empty() || !self.desk_tests.is_empty() || self.somebody_waits()
    }

    pub fn somebody_waits(&self) -> bool {
        !self.queue.waiting().is_empty()
    }

    pub fn watched(&self) -> Option<std::path::PathBuf> {
        self.folder()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn modes_and_own_limits() {
        let mode = |mode: &str| Smooth { mode: mode.into(), ..Smooth::default() }.normalized().limits();
        assert_eq!(mode("gentle"), Limits { builds: 1, tests: 1 });
        assert_eq!(mode("full"), Limits { builds: 4, tests: 4 });
        assert_eq!(mode("what"), Limits { builds: 2, tests: 2 });
        let own: Smooth = serde_json::from_str(r#"{"builds":0,"tests":99}"#).unwrap();
        assert_eq!(own.normalized().limits(), Limits { builds: 1, tests: 8 });
    }

    #[test]
    fn vitest_max_workers_follows_smooth_tests_cores_and_preserves_existing_env() {
        let balanced = Smooth::default();
        assert_eq!(vitest_max_workers(&balanced, 18), Some(3));
        assert_eq!(vitest_max_workers(&balanced, 12), Some(3));
        assert_eq!(vitest_max_workers(&balanced, 10), Some(2));
        assert_eq!(vitest_max_workers(&balanced, 8), Some(2));
        assert_eq!(vitest_max_workers(&balanced, 1), Some(1));
        // Follows smooth.tests and modes.
        let gentle = Smooth { mode: "gentle".into(), ..Smooth::default() };
        assert_eq!(vitest_max_workers(&gentle, 18), Some(2));
        assert_eq!(vitest_max_workers(&gentle, 8), Some(1));
        let full = Smooth { mode: "full".into(), ..Smooth::default() };
        assert_eq!(vitest_max_workers(&full, 18), Some(6));
        assert_eq!(vitest_max_workers(&full, 8), Some(4));
        let custom = Smooth { tests: Some(3), ..Smooth::default() };
        assert_eq!(vitest_max_workers(&custom, 18), Some(4));
        assert_eq!(vitest_max_workers(&custom, 8), Some(3));
        // Smooth work off -> Desk adds nothing.
        let off = Smooth { on: false, ..Smooth::default() };
        assert_eq!(vitest_max_workers(&off, 18), None);
        assert_eq!(vitest_env_with(&off, 18, None, &[]), None);
        // Existing OS or session env wins.
        assert_eq!(vitest_env_with(&balanced, 18, Some(std::ffi::OsStr::new("6")), &[]), None);
        assert_eq!(vitest_env_with(&balanced, 18, None, &[(VITEST_MAX_WORKERS, "5")]), None);
        // Empty env value does not block setting the default.
        assert_eq!(vitest_env_with(&balanced, 18, Some(std::ffi::OsStr::new("")), &[]), Some((VITEST_MAX_WORKERS, "3".into())));
        assert_eq!(vitest_env_with(&balanced, 8, None, &[]), Some((VITEST_MAX_WORKERS, "2".into())));
    }

    #[test]
    fn finds_the_heavy_work_of_each_session() {
        let table = parse_ps(
            "  1 0 10-00:00:00 /sbin/launchd\n\
             100 1 02:00:00 -zsh\n\
             110 100 01:00:00 claude --settings x\n\
             120 110 05:10 /bin/zsh -c cargo build\n\
             121 120 05:09 cargo build\n\
             122 121 00:03 /t/bin/rustc --crate-name a\n\
             130 110 01:01 node /n/pnpm test\n\
             131 130 01:00 node (vitest)\n\
             132 131 00:59 node (vitest 1)\n\
             140 110 00:09 cargo test one_name\n\
             141 140 00:08 /t/bin/rustc --crate-name b\n\
             200 1 00:50 claude -p\n\
             210 200 00:40 cargo run\n\
             220 200 00:30 cargo run\n\
             221 220 00:02 rustc --crate-name c\n\
             300 1 00:20 cargo build\n\
             301 300 00:20 rustc -vV\nbad line\n",
        );
        let roots = [("shop".to_string(), 100), ("chat".to_string(), 200)];
        let found: Vec<_> = tasks(&roots, &table, |_| None).into_iter().map(|t| (t.kind, t.owner, t.secs)).collect();
        assert_eq!(found, [
            (Kind::Build, "shop".into(), 309),
            (Kind::Test, "shop".into(), 60),
            (Kind::Build, "chat".to_string(), 30),
        ]);
        assert_eq!(table.iter().filter(|p| is_compiler(p)).count(), 3);
        assert_eq!(owner_of(110, &roots, &table).as_deref(), Some("shop"));
        assert_eq!(owner_of(200, &roots, &table).as_deref(), Some("chat"));
        assert_eq!(owner_of(300, &roots, &table), None);
        assert_eq!(elapsed("1-02:03:04"), Some(93_784));
        // Builds, tests (including targeted `cargo test one_name`) and their workers get niced;
        // session roots, agents, shells, non-compiling `cargo run`, and foreign processes stay untouched.
        assert_eq!(work_pids(&roots, &table), [121, 122, 131, 132, 140, 141, 220, 221]);
    }

    #[cfg(unix)]
    #[test]
    fn apply_nice_lowers_priority_of_session_work_process() {
        let mut child = crate::background::command("sleep").arg("60").spawn().unwrap();
        let pid = child.id();
        let mut already = HashSet::new();
        apply_nice(&[pid], &mut already);
        // SAFETY: plain POSIX query on our own child.
        let prio = unsafe { libc::getpriority(libc::PRIO_PROCESS, pid as libc::id_t) };
        assert!(prio >= compilers::WORK_NICE, "expected nice >= {}, got {prio}", compilers::WORK_NICE);
        assert!(already.contains(&pid));
        child.kill().unwrap();
        child.wait().unwrap();
    }

    /// An agent that has ended its answer and waits for its build has no other sign of work.
    #[cfg(unix)]
    #[test]
    fn a_build_left_running_is_work_also_with_smooth_work_off() {
        use std::os::unix::process::CommandExt;
        let dir = tempfile::tempdir().unwrap();
        let mut work = Work { compilers: None, ..Work::new(Smooth { on: false, ..Smooth::default() }, dir.path()) };
        // A shell that goes by the name of cargo and reads the script "build".
        std::fs::write(dir.path().join("build"), "read x\n").unwrap();
        let mut build = crate::background::command("/bin/sh").arg0("cargo").arg("build").current_dir(dir.path()).stdin(std::process::Stdio::piped()).spawn().unwrap();
        let roots = [("shop".to_string(), build.id())];
        assert!(work.goes_on(&roots));
        assert!(!work.goes_on(&[]), "not from a session of Desk");
        build.kill().unwrap();
        build.wait().unwrap();
        assert!(!work.goes_on(&roots));
    }

    #[cfg(unix)]
    #[test]
    fn says_which_kind_would_wait() {
        let dir = tempfile::tempdir().unwrap();
        let gentle = Smooth { mode: "gentle".into(), ..Smooth::default() };
        let mut work = Work { compilers: None, ..Work::new(gentle.clone(), dir.path()) };
        let full = |work: &mut Work| work.view(false, 0, None, Vec::new).full;
        assert!(full(&mut work).is_empty());
        // Let in a moment ago, with no process yet: its place is taken.
        let now = Instant::now();
        work.queue.ask("t".into(), "a".into(), Kind::Test, None, now);
        assert_eq!(work.queue.decide(None, Some(gentle.limits()), now).len(), 1);
        assert_eq!(full(&mut work), [Kind::Test]);
        work.need_power(true);
        assert_eq!(full(&mut work), [Kind::Build, Kind::Test]);
        work.configure(Smooth { on: false, ..gentle });
        assert!(full(&mut work).is_empty());
    }

    /// Questions as the hook leaves them, with the signs of the computer given by the test.
    #[cfg(unix)]
    #[test]
    fn the_signs_of_the_computer_hold_let_in_and_ease() {
        let dir = tempfile::tempdir().unwrap();
        let mut work = Work { compilers: None, ..Work::new(Smooth::default(), dir.path()) };
        let queue = work.watched().unwrap();
        // An agent of its own: under this process other tests run builds.
        let mut agent = crate::background::command("sleep").arg("600").spawn().unwrap();
        let pid = agent.id();
        let roots = || vec![("shop".to_string(), pid)];
        let calm = Signs { busy: Some(60.0), load: Some(0.5), ..Signs::default() };
        work.step(false, false, &calm, roots);
        let ask = |id: &str| std::fs::write(queue.join(format!("{id}.req")), format!("{pid}\n{}", serde_json::json!({ "tool_input": { "command": "cargo build" } }))).unwrap();
        let let_in = |id: &str| queue.join(format!("{id}.go")).exists();
        let full = Signs { memory: Some(crate::memory::Memory { used: 97, total: 100 }), ..calm };
        ask("1");
        ask("2");
        work.step(false, false, &full, roots);
        assert!(let_in("1") && !let_in("2"));
        assert_eq!(work.view(false, 0, None, roots).waiting[0].reason, Reason::Memory);
        assert_eq!(work.view(false, 0, None, roots).full, [Kind::Build, Kind::Test]);
        work.step(false, false, &calm, roots);
        assert!(let_in("2"));
        // Both places are taken; a processor with room lets in one more, but not right after the last.
        ask("3");
        let free = Signs { busy: Some(10.0), ..calm };
        work.step(false, false, &free, roots);
        assert!(!let_in("3") && !work.extra);
        work.let_in = Instant::now().checked_sub(Duration::from_secs(16));
        work.step(false, false, &free, roots);
        assert!(let_in("3") && work.extra);
        // The person works at an overloaded computer: eases priority, does not hold new work.
        let over = Signs { busy: Some(99.0), load: Some(3.0), idle: Some(Duration::from_secs(1)), ..Signs::default() };
        work.step(false, false, &over, roots);
        assert!(work.eases() && work.view(false, 5, None, roots).you);
        // A test still starts while "you first" is on (it has a free place, unlike "I need the power").
        std::fs::write(queue.join("4.req"), format!("{pid}\n{}", serde_json::json!({ "tool_input": { "command": "pnpm test" } }))).unwrap();
        work.step(false, false, &over, roots);
        assert!(let_in("4"));
        work.step(false, true, &over, roots);
        assert!(!work.eases());
        work.step(false, false, &over, roots);
        work.configure(Smooth { you_first: false, ..Smooth::default() });
        assert!(!work.eases());
        agent.kill().unwrap();
        agent.wait().unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn external_test_reuse_hook_skips_the_queue_when_cached() {
        let dir = tempfile::tempdir().unwrap();
        let mut work = Work { compilers: None, ..Work::new(Smooth { mode: "gentle".into(), ..Smooth::default() }, dir.path()) };
        work.set_test_reuse(|q| {
            if q.command.contains("pnpm check") {
                TestReuse::SkipQueue { note: Some("Cached test result from desk-check.".into()) }
            } else {
                TestReuse::Run
            }
        });
        let queue = work.watched().unwrap();
        let mut agent = crate::background::command("sleep").arg("600").spawn().unwrap();
        let pid = agent.id();
        let roots = || vec![("shop".to_string(), pid)];
        let calm = Signs { busy: Some(60.0), load: Some(0.5), ..Signs::default() };
        work.step(false, false, &calm, roots);
        // Fill the single test slot in gentle mode, then ask with a cached command.
        std::fs::write(queue.join("1.req"), format!("{pid}\n{}", serde_json::json!({ "tool_input": { "command": "pnpm test" } }))).unwrap();
        std::fs::write(queue.join("2.req"), format!("{pid}\n{}", serde_json::json!({ "tool_input": { "command": "pnpm check --full && pnpm test" } }))).unwrap();
        std::fs::write(queue.join("3.req"), format!("{pid}\n{}", serde_json::json!({ "tool_input": { "command": "pnpm test" } }))).unwrap();
        work.step(false, false, &calm, roots);
        assert!(queue.join("1.go").exists());
        assert!(queue.join("2.go").exists());
        assert!(!queue.join("3.go").exists());
        let answered: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(queue.join("2.go")).unwrap()).unwrap();
        assert_eq!(answered["hookSpecificOutput"]["additionalContext"], "Cached test result from desk-check.");
        // A second step while `.req` files are still on disk does not re-queue 1 or 2.
        work.step(false, false, &calm, roots);
        assert_eq!(work.view(false, 0, None, roots).waiting.len(), 1);
        agent.kill().unwrap();
        agent.wait().unwrap();
    }

    /// The whole way: the hook of a real process under this test asks, waits and goes.
    #[cfg(unix)]
    #[test]
    fn a_command_waits_while_the_person_needs_the_power() {
        use std::io::Write;
        use std::os::unix::fs::PermissionsExt;
        use std::process::Stdio;
        let dir = tempfile::tempdir().unwrap();
        let mut work = Work { compilers: None, ..Work::new(Smooth::default(), dir.path()) };
        let runtime = crate::env::runtime_dir(dir.path());
        std::fs::create_dir_all(&runtime).unwrap();
        let script = runtime.join("desk-queue.sh");
        std::fs::write(&script, gate::SCRIPT).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        let roots = || vec![("shop".to_string(), std::process::id())];
        work.need_power(true);
        work.step(false, false, &Signs::default(), roots);
        let ask = |command: &str| {
            let mut child = crate::background::command(&script).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
            let payload = serde_json::json!({ "tool_input": { "command": command } }).to_string();
            // After Desk has quit the hook ends at once and may not read the question.
            let _ = child.stdin.take().unwrap().write_all(payload.as_bytes());
            child
        };
        let mut heavy = ask("cargo build");
        let mut light = ask("cargo test --test api");
        // A light one goes at once, whatever holds the heavy ones.
        for _ in 0..100 {
            work.step(false, false, &Signs::default(), roots);
            if work.somebody_waits() && light.try_wait().unwrap().is_some() {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(light.wait().unwrap().success());
        let view = work.view(false, 0, None, roots);
        assert_eq!((view.waiting.len(), view.waiting[0].owner.as_str(), view.waiting[0].reason), (1, "shop", Reason::Power));
        assert!(view.power.is_some_and(|left| left > 3_500));
        assert!(heavy.try_wait().unwrap().is_none());
        work.need_power(false);
        // Asked again and again, as Desk does: what other tests run under this process may fill the limit for a moment.
        for _ in 0..600 {
            work.step(false, false, &Signs::default(), roots);
            if !work.somebody_waits() {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(!work.somebody_waits());
        assert!(heavy.wait().unwrap().success());
        // Quitting: the next one does not wait at all.
        work.end();
        assert!(ask("cargo build").wait().unwrap().success());
    }

    #[cfg(unix)]
    #[test]
    fn full_test_suites_serialize_per_project_across_worktrees_while_single_files_proceed() {
        let dir = tempfile::tempdir().unwrap();
        let shop = dir.path().join("shop");
        let wt = dir.path().join("shop-wt");
        let other = dir.path().join("other");
        std::fs::create_dir_all(&shop).unwrap();
        std::fs::create_dir_all(&other).unwrap();
        let git = |cwd: &Path, args: &[&str]| {
            let out = crate::background::command("git")
                .current_dir(cwd)
                .args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"])
                .args(args)
                .output()
                .unwrap();
            assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
        };
        git(&shop, &["init", "-q"]);
        git(&shop, &["commit", "-q", "--allow-empty", "-m", "init"]);
        git(&shop, &["worktree", "add", "-q", "-b", "feat-a", &wt.display().to_string()]);
        // Main repo and its worktree resolve to the exact same canonical project root.
        assert_eq!(resolve_project_root(&shop), resolve_project_root(&wt));
        assert_ne!(resolve_project_root(&shop), resolve_project_root(&other));

        let mut work = Work { compilers: None, ..Work::new(Smooth::default(), dir.path()) };
        let queue = work.watched().unwrap();
        struct KillOnDrop(std::process::Child);
        impl Drop for KillOnDrop {
            fn drop(&mut self) {
                let _ = self.0.kill();
                let _ = self.0.wait();
            }
        }
        let agent = KillOnDrop(crate::background::command("sleep").arg("600").spawn().unwrap());
        let pid = agent.0.id();
        let roots = || vec![("s1".to_string(), pid)];
        let calm = Signs { busy: Some(30.0), load: Some(0.5), ..Signs::default() };
        work.step(false, false, &calm, roots);

        let ask = |id: &str, cwd: &Path, cmd: &str| {
            std::fs::write(
                queue.join(format!("{id}.req")),
                format!("{pid}\n{}", serde_json::json!({ "cwd": cwd, "tool_input": { "command": cmd } })),
            ).unwrap();
        };
        let let_in = |id: &str| queue.join(format!("{id}.go")).exists();

        // Full test suite in main repo and another in its worktree -> second waits with Reason::Project;
        // single-file / related run in the same worktree AND full suite in another project start at once.
        ask("1", &shop, "pnpm test");
        ask("2", &wt, "npx vitest run");
        ask("3", &wt, "npx vitest related --run src/cart.ts");
        ask("4", &other, "npx jest");
        work.step(false, false, &calm, roots);
        assert!(let_in("1"), "first full suite in shop starts");
        assert!(!let_in("2"), "second full suite in shop worktree waits");
        assert!(let_in("3"), "targeted related test never waits");
        assert!(let_in("4"), "full suite in another project starts concurrently");
        assert_eq!(work.view(false, 0, None, roots).waiting[0].reason, Reason::Project);
    }

    #[cfg(unix)]
    #[test]
    fn shim_heavy_command_queues_in_work_view_and_prints_reason_for_non_claude_agent() {
        use std::os::unix::fs::PermissionsExt;
        use std::process::Stdio;
        let dir = tempfile::tempdir().unwrap();
        let real_bin = dir.path().join("real-bin");
        std::fs::create_dir_all(&real_bin).unwrap();
        let real_pnpm = real_bin.join("pnpm");
        std::fs::write(&real_pnpm, "#!/bin/sh\nprintf 'ran:%s' \"$*\"\nexit 7\n").unwrap();
        std::fs::set_permissions(&real_pnpm, std::fs::Permissions::from_mode(0o755)).unwrap();

        let mut work = Work { compilers: None, ..Work::new(Smooth::default(), dir.path()) };
        let shims_dir = shims::bin_dir(dir.path());
        let roots = || vec![("codex-tile".to_string(), std::process::id())];
        work.need_power(true);
        work.step(false, false, &Signs::default(), roots);

        let mut child = crate::background::command(shims_dir.join("pnpm"))
            .arg("test")
            .current_dir(dir.path())
            .env("PATH", format!("{}:{}:/usr/bin:/bin", shims_dir.display(), real_bin.display()))
            .env_remove(shims::IN_ENV)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();

        for _ in 0..100 {
            work.step(false, false, &Signs::default(), roots);
            if work.somebody_waits() {
                break;
            }
            std::thread::sleep(Duration::from_millis(30));
        }
        let view = work.view(false, 0, None, roots);
        assert_eq!(view.waiting.len(), 1);
        assert_eq!((view.waiting[0].owner.as_str(), view.waiting[0].kind, view.waiting[0].reason), ("codex-tile", Kind::Test, Reason::Power));
        assert!(child.try_wait().unwrap().is_none());
        // The shim looks every 0.1 s: let it say why it waits before the queue lets it go.
        let mut stderr = std::io::BufReader::new(child.stderr.take().unwrap());
        let mut reason = String::new();
        std::io::BufRead::read_line(&mut stderr, &mut reason).unwrap();
        assert!(reason.contains("Desk:"), "{reason:?}");

        work.need_power(false);
        for _ in 0..200 {
            work.step(false, false, &Signs::default(), roots);
            if !work.somebody_waits() {
                break;
            }
            std::thread::sleep(Duration::from_millis(30));
        }
        let out = child.wait_with_output().unwrap();
        assert_eq!(out.status.code(), Some(7));
        assert_eq!(String::from_utf8_lossy(&out.stdout), "ran:test");
        let mut rest = String::new();
        std::io::Read::read_to_string(&mut stderr, &mut rest).unwrap();
        assert_eq!(rest, "", "one line only");
    }
}
