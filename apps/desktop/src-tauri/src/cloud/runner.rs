//! What a cloud task is, what a provider has to offer, and how its result becomes a branch.
//!
//! The result never touches what is checked out: the branch is built in an index of its own, from the commit
//! that was sent. Only the owner's click merges it.

use super::claude::git_env;
use super::{Service, Why};
use crate::usage::Window;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// After an error Desk retries at most once automatically (2 attempts total).
pub const MAX_AUTO_ATTEMPTS: u8 = 2;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchSpec {
    /// Main repository folder (worktree resolved to its root): the consent is for it.
    pub project_root: PathBuf,
    /// Folder from which the session was requested. Its HEAD is what goes to the cloud.
    pub work_dir: PathBuf,
    pub base_branch: String,
    pub base_commit: String,
    /// Target branch name where the cloud result will land (e.g. `chmura/...`).
    pub target_branch: String,
    pub service: Service,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub account: Option<String>,
    pub task: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteHandle {
    pub remote_id: String,
    pub service: Service,
    pub account: Option<String>,
    /// Where the owner can see the session and answer it.
    pub url: Option<String>,
    /// The files that were sent, to know that the changes are counted from them.
    pub base_tree: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Started {
    pub handle: RemoteHandle,
    pub notes: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchStats {
    pub branch: String,
    pub files: usize,
    pub insertions: usize,
    pub deletions: usize,
}

/// `lines`: what the agent said and did so far.
#[derive(Debug, Clone, PartialEq)]
pub enum ProviderUpdate {
    Running { lines: Vec<String> },
    /// The agent asked something and stands until it gets the answer.
    Waiting { lines: Vec<String>, question: String },
    /// `diff`: a git patch from the files that were sent.
    Completed { diff: Vec<u8>, lines: Vec<String>, summary: String },
    /// The agent ended and changed nothing.
    Empty { lines: Vec<String>, summary: String },
    /// The agent ended, but its changes did not come through.
    NotFetched { lines: Vec<String>, message: String },
    /// Nothing is known now; the agent works on.
    Unreachable { message: String },
    /// `gone`: there is no session to go back to.
    Failed { message: String, retryable: bool, gone: bool },
    LimitExhausted { resets_at: Option<u64>, message: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProviderError {
    Transient(String),
    Permanent(String),
    LimitExhausted { resets_at: Option<u64>, message: String },
}

impl std::fmt::Display for ProviderError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Transient(m) | Self::Permanent(m) | Self::LimitExhausted { message: m, .. } => f.write_str(m),
        }
    }
}

/// Boundary implemented by each cloud provider (and by a stub in tests). Every call may take minutes.
pub trait Provider: Send + Sync {
    fn service(&self) -> Service;
    /// Whether it would work on this computer now.
    fn ready(&self) -> bool;
    /// `allowed` is asked once more right before the code leaves the computer.
    fn start(&self, spec: &LaunchSpec, allowed: &dyn Fn() -> bool) -> Result<Started, ProviderError>;
    fn poll(&self, handle: &RemoteHandle) -> ProviderUpdate;
    /// Goes on in the same session after a limit or an error. Sends no code.
    fn resume(&self, handle: &RemoteHandle) -> Result<(), ProviderError>;
    fn cancel(&self, handle: &RemoteHandle) -> Result<(), String>;
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum RunState {
    /// The code is on its way.
    Starting,
    Running,
    Waiting { question: String },
    Empty { summary: String },
    ReadyToMerge { branch: String, files: usize, insertions: usize, deletions: usize, summary: String },
    Merged { branch: String },
    Discarded { branch: String },
    /// `can_fetch`: the session is still there, so its work can be looked for again.
    Failed { message: String, used_percent: Option<f32>, attempts: u8, can_retry: bool, can_fetch: bool },
    LimitExhausted { resets_at: Option<u64>, message: String, waiting_resume: bool },
    MovedLocal { branch: String },
    Cancelled,
}

impl RunState {
    /// An agent works in the cloud or is about to.
    pub fn is_active(&self) -> bool {
        matches!(self, Self::Starting | Self::Running | Self::Waiting { .. })
    }

    /// Nothing more to do or to show after a restart.
    fn is_over(&self) -> bool {
        matches!(self, Self::Merged { .. } | Self::Discarded { .. } | Self::MovedLocal { .. } | Self::Cancelled)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Merge,
    Discard,
    Retry,
    /// Look for the result again.
    Fetch,
    MoveLocal,
    WaitResume,
    Close,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunView {
    pub id: String,
    pub slug: String,
    pub project_root: PathBuf,
    pub work_dir: PathBuf,
    pub service: Service,
    pub model: Option<String>,
    pub account: Option<String>,
    pub task: String,
    pub base_branch: String,
    pub target_branch: String,
    pub why: Why,
    pub started_at: u64,
    pub elapsed_secs: u64,
    pub attempts: u8,
    pub used_percent: Option<f32>,
    pub state: RunState,
    /// The session on the provider's page.
    pub url: Option<String>,
    /// Why the state may be old: no connection, signed out.
    pub trouble: Option<String>,
    pub logs: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RunRecord {
    pub id: String,
    pub spec: LaunchSpec,
    #[serde(default)]
    pub handle: Option<RemoteHandle>,
    pub why: Why,
    pub started_at: u64,
    /// When the agent ended, so the clock stops.
    #[serde(default)]
    pub ended_at: Option<u64>,
    pub attempts: u8,
    #[serde(default)]
    pub used_percent: Option<f32>,
    #[serde(default)]
    pub before_usage: Vec<Window>,
    pub state: RunState,
    /// The commit Desk made, to know later that nobody added to the branch.
    #[serde(default)]
    pub tip: Option<String>,
    /// What was fetched last and what came of it: the same thing fetched again makes no second branch.
    #[serde(default)]
    pub received: Option<(String, RunState)>,
    /// What Desk did before the agent, what the agent did, and what Desk did then.
    #[serde(default)]
    pub before: Vec<String>,
    #[serde(default)]
    pub lines: Vec<String>,
    #[serde(default)]
    pub after: Vec<String>,
    #[serde(default)]
    pub trouble: Option<String>,
    /// Goes up with every change of course, so an answer to an old question is dropped.
    #[serde(skip)]
    pub turn: u64,
    #[serde(skip)]
    pub busy: bool,
    #[serde(skip)]
    pub next_at: u64,
    #[serde(skip)]
    pub misses: u32,
}

impl RunRecord {
    pub fn new(id: String, spec: LaunchSpec, why: Why, usage: &[Window]) -> Self {
        Self {
            id,
            spec,
            handle: None,
            why,
            started_at: unix_now(),
            ended_at: None,
            attempts: 1,
            used_percent: None,
            before_usage: usage.to_vec(),
            state: RunState::Starting,
            tip: None,
            received: None,
            before: Vec::new(),
            lines: Vec::new(),
            after: Vec::new(),
            trouble: None,
            turn: 0,
            busy: false,
            next_at: 0,
            misses: 0,
        }
    }

    pub fn slug(&self) -> String {
        format!("cloud:{}", self.id)
    }

    pub fn note(&mut self, text: String) {
        let list = if self.lines.is_empty() { &mut self.before } else { &mut self.after };
        list.push(text);
    }

    /// Changes the course: what is being asked about the old one does not count any more.
    pub fn turn_to(&mut self, state: RunState) {
        self.ended_at = if state.is_active() { None } else { self.ended_at.or_else(|| Some(unix_now())) };
        self.state = state;
        self.turn += 1;
        (self.trouble, self.misses, self.next_at) = (None, 0, 0);
    }

    pub fn view(&self) -> RunView {
        let until = self.ended_at.unwrap_or_else(unix_now);
        RunView {
            id: self.id.clone(),
            slug: self.slug(),
            project_root: self.spec.project_root.clone(),
            work_dir: self.spec.work_dir.clone(),
            service: self.spec.service,
            model: self.spec.model.clone(),
            account: self.spec.account.clone(),
            task: self.spec.task.clone(),
            base_branch: self.spec.base_branch.clone(),
            target_branch: self.spec.target_branch.clone(),
            why: self.why,
            started_at: self.started_at,
            elapsed_secs: until.saturating_sub(self.started_at),
            attempts: self.attempts,
            used_percent: self.used_percent,
            state: self.state.clone(),
            url: self.handle.as_ref().and_then(|h| h.url.clone()),
            trouble: self.trouble.clone(),
            logs: [&self.before[..], &self.lines, &self.after].concat(),
        }
    }
}

/// The runs, in `cloud-runs.json`: an agent in the cloud works on when Desk is closed.
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Store {
    seq: u64,
    runs: BTreeMap<String, RunRecord>,
    #[serde(skip)]
    file: PathBuf,
}

impl Store {
    pub fn load(file: PathBuf) -> Self {
        let mut read: Self = std::fs::read(&file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        read.file = file;
        read.runs.retain(|_, r| !r.state.is_over());
        for rec in read.runs.values_mut().filter(|r| matches!(r.state, RunState::Starting)) {
            let attempts = rec.attempts;
            rec.turn_to(RunState::Failed {
                message: tr!("Desk został zamknięty w trakcie wysyłania", "Desk was closed while it was sending").into(),
                used_percent: None,
                attempts,
                can_retry: true,
                can_fetch: false,
            });
        }
        read
    }

    /// Tells about a failure, but the work goes on: the same is tried with the next change.
    pub fn save(&self) {
        let saved = serde_json::to_vec_pretty(self).map_err(|e| e.to_string()).and_then(|b| crate::accounts::write_atomic(&self.file, &b));
        if let Err(e) = saved {
            eprintln!("cloud-runs.json: {e}");
        }
    }

    pub fn next_id(&mut self) -> String {
        self.seq += 1;
        self.seq.to_string()
    }

    pub(crate) fn insert(&mut self, rec: RunRecord) {
        self.runs.insert(rec.id.clone(), rec);
    }

    pub(crate) fn get(&self, id: &str) -> Option<&RunRecord> {
        self.runs.get(id)
    }

    pub(crate) fn get_mut(&mut self, id: &str) -> Option<&mut RunRecord> {
        self.runs.get_mut(id)
    }

    pub(crate) fn remove(&mut self, id: &str) {
        self.runs.remove(id);
    }

    pub(crate) fn all(&self) -> impl Iterator<Item = &RunRecord> {
        self.runs.values()
    }

    pub fn active_count(&self) -> usize {
        self.runs.values().filter(|r| r.state.is_active()).count()
    }

    pub fn views(&self) -> Vec<RunView> {
        self.runs.values().map(RunRecord::view).collect()
    }
}

pub(crate) fn unix_now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

/// Builds a safe cloud branch name such as `chmura/testy-koszyka`.
pub fn cloud_branch_name(hint: &str) -> String {
    let mut slug = String::new();
    for ch in hint.chars().flat_map(char::to_lowercase) {
        let plain = match ch {
            'ą' => 'a',
            'ć' => 'c',
            'ę' => 'e',
            'ł' => 'l',
            'ń' => 'n',
            'ó' => 'o',
            'ś' => 's',
            'ź' | 'ż' => 'z',
            c if c.is_ascii_alphanumeric() => c,
            _ => '-',
        };
        if plain != '-' || !(slug.is_empty() || slug.ends_with('-')) {
            slug.push(plain);
        }
        if slug.len() >= 40 {
            break;
        }
    }
    let trimmed = slug.trim_matches('-');
    format!("chmura/{}", if trimmed.is_empty() { "zadanie" } else { trimmed })
}

fn git(repo: &Path, args: &[&str]) -> Result<String, String> {
    git_env(repo, args, &[], &[]).map(|out| String::from_utf8_lossy(&out).trim().to_string())
}

/// The commit that is checked out in `folder`.
pub fn head_of(folder: &Path) -> Result<String, String> {
    git(folder, &["rev-parse", "--verify", "HEAD^{commit}"])
}

/// Makes the branch out of `base` and `diff`. What is checked out, uncommitted files and every branch that is
/// already there stay as they are: a taken name gets a number. Returns the branch and its commit.
pub fn receive_branch(repo: &Path, base: &str, target: &str, diff: &[u8], message: &str) -> Result<(BranchStats, String), String> {
    if !target.starts_with("chmura/") {
        return Err(tr!("Nazwa gałęzi z chmury musi zaczynać się od chmura/", "The name of a branch from the cloud has to start with chmura/").into());
    }
    let tmp = tempfile::tempdir().map_err(|e| e.to_string())?;
    let index = tmp.path().join("index");
    let env = [("GIT_INDEX_FILE", index.as_os_str())];
    git_env(repo, &["read-tree", base], &[], &env)?;
    git_env(repo, &["-c", "apply.ignoreWhitespace=no", "apply", "--cached", "--binary", "--whitespace=nowarn", "-"], diff, &env)?;
    let tree = git_env(repo, &["write-tree"], &[], &env)?;
    let tree = String::from_utf8_lossy(&tree).trim().to_string();
    let who = ["-c", "user.name=Desk Cloud", "-c", "user.email=cloud@desk.local"];
    let commit = git(repo, &[&who[..], &["commit-tree", &tree, "-p", base, "-m", message]].concat())?;
    let none = "0".repeat(commit.len());
    let mut last = String::new();
    for n in 1..100 {
        let name = if n == 1 { target.to_string() } else { format!("{target}-{n}") };
        // With the zeros git makes the branch only when there is none of this name.
        match git(repo, &["update-ref", &format!("refs/heads/{name}"), &commit, &none]) {
            Ok(_) => return Ok((diff_stats(repo, base, &commit, name)?, commit)),
            Err(e) => last = e,
        }
    }
    Err(last)
}

fn diff_stats(repo: &Path, base: &str, commit: &str, branch: String) -> Result<BranchStats, String> {
    let out = git(repo, &["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--numstat", base, commit])?;
    let count = |n: Option<&str>| n.and_then(|n| n.parse::<usize>().ok()).unwrap_or(0);
    let mut stats = BranchStats { branch, files: 0, insertions: 0, deletions: 0 };
    for line in out.lines().filter(|l| !l.is_empty()) {
        let mut parts = line.split('\t');
        stats.files += 1;
        stats.insertions += count(parts.next());
        stats.deletions += count(parts.next());
    }
    Ok(stats)
}

/// The owner's click. Only into the branch that is checked out and has nothing uncommitted: Desk switches nothing.
pub fn merge_branch(folder: &Path, branch: &str, base_branch: &str) -> Result<(), String> {
    let current = git(folder, &["symbolic-ref", "--short", "-q", "HEAD"]).unwrap_or_default();
    if current != base_branch {
        return Err(tr!(
            format!("W folderze projektu jest teraz gałąź „{current}”, a wynik ma trafić do „{base_branch}”. Przełącz ją i scal ponownie"),
            format!("The project folder is on the branch “{current}”, and the result goes to “{base_branch}”. Switch to it and merge again")
        ));
    }
    if !git(folder, &["status", "--porcelain"])?.is_empty() {
        return Err(tr!("Najpierw zatwierdź albo odłóż lokalne zmiany", "First commit or put away the local changes").into());
    }
    // An ordinary merge of the person's: with their name and hooks.
    let out = std::process::Command::new("git")
        .arg("-C")
        .arg(folder)
        .args(["merge", "--no-edit", &format!("refs/heads/{branch}")])
        .stdin(std::process::Stdio::null())
        .output()
        .map_err(|e| format!("git: {e}"))?;
    if out.status.success() {
        return Ok(());
    }
    let _ = git(folder, &["merge", "--abort"]);
    Err(tr!(
        format!("Nie da się scalić bez konfliktów. Nic się nie zmieniło, a wynik czeka na gałęzi {branch}"),
        format!("It cannot be merged without conflicts. Nothing changed, and the result waits on the branch {branch}")
    ))
}

/// Removes the branch only while it is still exactly what Desk made.
pub fn discard_branch(repo: &Path, branch: &str, tip: &str) -> Result<(), String> {
    let name = format!("refs/heads/{branch}");
    let Ok(now) = git(repo, &["rev-parse", "-q", "--verify", &name]) else { return Ok(()) };
    if now != tip {
        return Err(tr!(format!("Na gałęzi {branch} są już inne zmiany, więc zostaje"), format!("The branch {branch} has other changes by now, so it stays")));
    }
    // Refuses a branch that is checked out somewhere.
    git(repo, &["branch", "-D", "--end-of-options", branch]).map(drop)
}

/// Scripted in-memory provider for tests (zero network, zero CLI calls).
#[cfg(test)]
pub mod stub {
    use super::*;
    use std::collections::VecDeque;
    use std::sync::Mutex;

    pub struct StubProvider {
        service: Service,
        pub starts: Mutex<VecDeque<Result<String, ProviderError>>>,
        pub updates: Mutex<VecDeque<ProviderUpdate>>,
        pub started: Mutex<Vec<LaunchSpec>>,
        pub resumed: Mutex<Vec<String>>,
        pub cancelled: Mutex<Vec<String>>,
        pub offline: Mutex<bool>,
    }

    impl StubProvider {
        pub fn new(service: Service) -> Self {
            Self {
                service,
                starts: Mutex::default(),
                updates: Mutex::default(),
                started: Mutex::default(),
                resumed: Mutex::default(),
                cancelled: Mutex::default(),
                offline: Mutex::default(),
            }
        }

        pub fn push_start(&self, result: Result<&str, ProviderError>) {
            self.starts.lock().unwrap().push_back(result.map(String::from));
        }

        pub fn push_update(&self, update: ProviderUpdate) {
            self.updates.lock().unwrap().push_back(update);
        }
    }

    impl Provider for StubProvider {
        fn service(&self) -> Service {
            self.service
        }

        fn ready(&self) -> bool {
            true
        }

        fn start(&self, spec: &LaunchSpec, allowed: &dyn Fn() -> bool) -> Result<Started, ProviderError> {
            if !allowed() {
                return Err(ProviderError::Permanent("no consent".into()));
            }
            self.started.lock().unwrap().push(spec.clone());
            let n = self.started.lock().unwrap().len();
            let remote_id = self.starts.lock().unwrap().pop_front().unwrap_or_else(|| Ok(format!("stub-{n}")))?;
            let handle = RemoteHandle { remote_id, service: self.service, account: None, url: None, base_tree: None };
            Ok(Started { handle, notes: vec![] })
        }

        fn poll(&self, _handle: &RemoteHandle) -> ProviderUpdate {
            self.updates.lock().unwrap().pop_front().unwrap_or(ProviderUpdate::Running { lines: vec![] })
        }

        fn resume(&self, handle: &RemoteHandle) -> Result<(), ProviderError> {
            self.resumed.lock().unwrap().push(handle.remote_id.clone());
            Ok(())
        }

        fn cancel(&self, handle: &RemoteHandle) -> Result<(), String> {
            if *self.offline.lock().unwrap() {
                return Err("offline".into());
            }
            self.cancelled.lock().unwrap().push(handle.remote_id.clone());
            Ok(())
        }
    }
}
