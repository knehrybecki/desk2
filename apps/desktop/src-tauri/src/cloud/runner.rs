//! Cloud task lifecycle, provider boundary, and branch retrieval.
//!
//! No real cloud provider is wired yet: production creates an empty registry so
//! zero code or prompts can leave the computer until a provider passes a live test.
//! All state transitions, retry caps, and git branch handling are tested through
//! `Provider` stubs.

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
    /// Main repository folder (worktree resolved to its root).
    pub project_root: PathBuf,
    /// Folder from which the session was requested.
    pub work_dir: PathBuf,
    /// Committed base branch whose HEAD is sent to the cloud.
    pub base_branch: String,
    /// Target branch name where the cloud result will land (e.g. `chmura/...`).
    pub target_branch: String,
    pub service: Service,
    pub model: Option<String>,
    pub account: Option<String>,
    pub task: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteHandle {
    pub remote_id: String,
    pub service: Service,
}

/// How a provider hands back changes so Desk creates an isolated local branch without touching `main`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BranchArtifact {
    /// A git bundle containing a commit built on top of `base_branch`.
    Bundle(PathBuf),
    /// A unified git diff to apply cleanly onto `base_branch` in an isolated temporary worktree.
    Patch { diff: String, commit_message: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchStats {
    pub branch: String,
    pub files: usize,
    pub insertions: usize,
    pub deletions: usize,
}

#[derive(Debug, Clone, PartialEq)]
pub enum ProviderUpdate {
    Running {
        used_percent: Option<f32>,
        log_line: Option<String>,
    },
    Completed {
        artifact: BranchArtifact,
        summary: String,
        used_percent: Option<f32>,
    },
    Failed {
        message: String,
        used_percent: Option<f32>,
        retryable: bool,
    },
    LimitExhausted {
        resets_at: Option<u64>,
        message: String,
    },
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
            Self::Transient(m) | Self::Permanent(m) | Self::LimitExhausted { message: m, .. } => {
                f.write_str(m)
            }
        }
    }
}

/// Boundary implemented by each cloud provider (and by mocks/stubs in tests).
pub trait Provider: Send + Sync {
    fn service(&self) -> Service;
    fn start(&self, spec: &LaunchSpec) -> Result<RemoteHandle, ProviderError>;
    fn poll(&self, handle: &RemoteHandle) -> ProviderUpdate;
    fn cancel(&self, handle: &RemoteHandle) -> Result<(), String>;
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RunState {
    Running,
    ReadyToMerge {
        branch: String,
        files: usize,
        insertions: usize,
        deletions: usize,
        summary: String,
    },
    Merged {
        branch: String,
    },
    Discarded {
        branch: String,
    },
    Failed {
        message: String,
        used_percent: Option<f32>,
        attempts: u8,
        can_retry: bool,
    },
    LimitExhausted {
        resets_at: Option<u64>,
        message: String,
        waiting_resume: bool,
    },
    MovedLocal {
        branch: String,
    },
    Cancelled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Merge,
    Discard,
    Retry,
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
    pub logs: Vec<String>,
}

#[derive(Debug, Clone)]
pub(crate) struct RunRecord {
    pub id: String,
    pub slug: String,
    pub spec: LaunchSpec,
    pub handle: Option<RemoteHandle>,
    pub why: Why,
    pub started_at: u64,
    pub attempts: u8,
    pub used_percent: Option<f32>,
    pub before_usage: Vec<Window>,
    pub state: RunState,
    pub logs: Vec<String>,
}

impl RunRecord {
    pub fn view(&self, now_secs: u64) -> RunView {
        RunView {
            id: self.id.clone(),
            slug: self.slug.clone(),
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
            elapsed_secs: now_secs.saturating_sub(self.started_at),
            attempts: self.attempts,
            used_percent: self.used_percent,
            state: self.state.clone(),
            logs: self.logs.clone(),
        }
    }

    pub fn is_running(&self) -> bool {
        matches!(self.state, RunState::Running)
    }
}

#[derive(Debug, Default)]
pub struct Store {
    seq: u64,
    runs: BTreeMap<String, RunRecord>,
}

impl Store {
    pub fn next_id(&mut self) -> String {
        self.seq += 1;
        format!("cloud-{}", self.seq)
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

    pub fn active_count(&self) -> usize {
        self.runs.values().filter(|r| r.is_running()).count()
    }

    pub fn views(&self) -> Vec<RunView> {
        let now = unix_now();
        self.runs.values().map(|r| r.view(now)).collect()
    }
}

pub(crate) fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

/// Builds a safe cloud branch name such as `chmura/testy-koszyka`.
pub fn cloud_branch_name(hint: &str) -> String {
    let mut slug = String::new();
    let mut prev_dash = false;
    for ch in hint.chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !slug.is_empty() {
            slug.push('-');
            prev_dash = true;
        }
        if slug.len() >= 40 {
            break;
        }
    }
    let trimmed = slug.trim_matches('-');
    if trimmed.is_empty() {
        "chmura/zadanie".into()
    } else {
        format!("chmura/{trimmed}")
    }
}

fn validate_cloud_branch(branch: &str) -> Result<(), String> {
    if !(branch.starts_with("chmura/") || branch.starts_with("cloud/")) {
        return Err("Nazwa gałęzi chmury musi zaczynać się od chmura/ albo cloud/.".into());
    }
    if branch.contains("..")
        || branch.starts_with('-')
        || branch.ends_with('/')
        || branch.ends_with('.')
        || branch.contains(['\\', '\0', ' ', '~', '^', ':', '?', '*', '['])
    {
        return Err(format!("Nieprawidłowa nazwa gałęzi: {branch}"));
    }
    Ok(())
}

fn git(repo: &Path, args: &[&str]) -> Result<String, String> {
    let out = std::process::Command::new("git")
        .arg("-C")
        .arg(repo)
        .args(["--no-optional-locks", "-c", "core.fsmonitor=false"])
        .args(args)
        .output()
        .map_err(|e| format!("git: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

/// Receives a cloud result as an isolated local git branch without modifying `base_branch` or the working tree.
pub fn receive_branch(
    repo: &Path,
    base_branch: &str,
    target_branch: &str,
    artifact: &BranchArtifact,
) -> Result<BranchStats, String> {
    validate_cloud_branch(target_branch)?;
    if base_branch.starts_with('-') || base_branch.is_empty() {
        return Err("Nieprawidłowa gałąź bazowa.".into());
    }
    match artifact {
        BranchArtifact::Bundle(bundle_path) => {
            let refspec = format!("HEAD:refs/heads/{target_branch}");
            let bundle_str = bundle_path
                .to_str()
                .ok_or("Nieprawidłowa ścieżka paczki git.")?;
            git(repo, &["fetch", "--no-tags", "-f", bundle_str, &refspec])?;
        }
        BranchArtifact::Patch { diff, commit_message } => {
            let tmp = tempfile::tempdir().map_err(|e| format!("tempdir: {e}"))?;
            let wt_dir = tmp.path().join("wt");
            let wt_str = wt_dir.to_str().ok_or("Nieprawidłowa ścieżka robocza.")?;
            // Isolated temporary worktree at base_branch: never touches the user's working tree.
            git(repo, &["worktree", "add", "--detach", wt_str, base_branch])?;
            let result = (|| -> Result<(), String> {
                if !diff.trim().is_empty() {
                    let patch_file = tmp.path().join("cloud.patch");
                    std::fs::write(&patch_file, diff).map_err(|e| format!("patch: {e}"))?;
                    let patch_str = patch_file.to_str().ok_or("Nieprawidłowa ścieżka patcha.")?;
                    git(&wt_dir, &["apply", "--index", patch_str])?;
                }
                git(
                    &wt_dir,
                    &[
                        "-c",
                        "user.name=Desk Cloud",
                        "-c",
                        "user.email=cloud@desk.local",
                        "commit",
                        "--allow-empty",
                        "-m",
                        commit_message,
                    ],
                )?;
                let head = git(&wt_dir, &["rev-parse", "HEAD"])?.trim().to_string();
                git(repo, &["branch", "-f", target_branch, &head])?;
                Ok(())
            })();
            let _ = git(repo, &["worktree", "remove", "--force", wt_str]);
            result?;
        }
    }
    diff_stats(repo, base_branch, target_branch)
}

pub fn diff_stats(repo: &Path, base_branch: &str, target_branch: &str) -> Result<BranchStats, String> {
    let range = format!("{base_branch}..{target_branch}");
    let out = git(repo, &["diff", "--numstat", &range])?;
    let (mut files, mut insertions, mut deletions) = (0usize, 0usize, 0usize);
    for line in out.lines().filter(|l| !l.trim().is_empty()) {
        let mut parts = line.split('\t');
        let added = parts.next().unwrap_or("0");
        let removed = parts.next().unwrap_or("0");
        files += 1;
        insertions += added.parse::<usize>().unwrap_or(0);
        deletions += removed.parse::<usize>().unwrap_or(0);
    }
    Ok(BranchStats { branch: target_branch.into(), files, insertions, deletions })
}

/// Merges a received cloud branch into `base_branch`, refusing if the working tree has uncommitted changes.
pub fn merge_branch(repo: &Path, branch: &str, base_branch: &str) -> Result<(), String> {
    validate_cloud_branch(branch)?;
    if !git(repo, &["status", "--porcelain"])?.trim().is_empty() {
        return Err("Najpierw zatwierdź albo odłóż lokalne zmiany przed scaleniem gałęzi z chmury.".into());
    }
    let current = git(repo, &["symbolic-ref", "--short", "-q", "HEAD"]).unwrap_or_default();
    if current.trim() != base_branch {
        git(repo, &["switch", "--end-of-options", base_branch])?;
    }
    git(repo, &["merge", "--no-edit", "--end-of-options", branch])?;
    Ok(())
}

/// Discards a cloud branch without touching `base_branch` or local work.
pub fn discard_branch(repo: &Path, branch: &str) -> Result<(), String> {
    validate_cloud_branch(branch)?;
    let current = git(repo, &["symbolic-ref", "--short", "-q", "HEAD"]).unwrap_or_default();
    if current.trim() == branch {
        return Err("Przełącz najpierw repozytorium na inną gałąź przed odrzuceniem wyniku.".into());
    }
    git(repo, &["branch", "-D", "--end-of-options", branch])?;
    Ok(())
}

/// Scripted in-memory provider for unit and integration tests (zero network, zero CLI calls).
#[cfg(test)]
pub mod stub {
    use super::*;
    use std::collections::VecDeque;
    use std::sync::Mutex;

    pub struct StubProvider {
        service: Service,
        starts: Mutex<VecDeque<Result<String, ProviderError>>>,
        updates: Mutex<VecDeque<ProviderUpdate>>,
        pub started_specs: Mutex<Vec<LaunchSpec>>,
        pub cancelled: Mutex<Vec<String>>,
    }

    impl StubProvider {
        pub fn new(service: Service) -> Self {
            Self {
                service,
                starts: Mutex::new(VecDeque::new()),
                updates: Mutex::new(VecDeque::new()),
                started_specs: Mutex::new(Vec::new()),
                cancelled: Mutex::new(Vec::new()),
            }
        }

        pub fn push_start(&self, result: Result<&str, ProviderError>) {
            self.starts
                .lock()
                .unwrap()
                .push_back(result.map(String::from));
        }

        pub fn push_update(&self, update: ProviderUpdate) {
            self.updates.lock().unwrap().push_back(update);
        }
    }

    impl Provider for StubProvider {
        fn service(&self) -> Service {
            self.service
        }

        fn start(&self, spec: &LaunchSpec) -> Result<RemoteHandle, ProviderError> {
            self.started_specs.lock().unwrap().push(spec.clone());
            let next = self
                .starts
                .lock()
                .unwrap()
                .pop_front()
                .unwrap_or_else(|| Ok(format!("stub-{}", self.started_specs.lock().unwrap().len())));
            next.map(|remote_id| RemoteHandle { remote_id, service: self.service })
        }

        fn poll(&self, _handle: &RemoteHandle) -> ProviderUpdate {
            self.updates
                .lock()
                .unwrap()
                .pop_front()
                .unwrap_or(ProviderUpdate::Running { used_percent: None, log_line: None })
        }

        fn cancel(&self, handle: &RemoteHandle) -> Result<(), String> {
            self.cancelled.lock().unwrap().push(handle.remote_id.clone());
            Ok(())
        }
    }
}
