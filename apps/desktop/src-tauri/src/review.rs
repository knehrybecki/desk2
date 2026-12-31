//! Backend for the "Przegląd i git" screen: working tree status, unified diffs,
//! staging/discard/commit actions, recent history, and GitHub PR/CI queries via `gh`.
//!
//! Follows the conventions of `crate::git` (`--no-optional-locks`,
//! `core.fsmonitor=false`) and `crate::github` (non-interactive `gh` env).
//! Branch listing and switching already live in `crate::git::{branches, switch}`.
//! (`git::git` and `github::gh` are private, so this module keeps small local
//! command helpers with the same flags rather than touching those modules.)

use std::fmt;
use std::io::Write;
use std::path::{Component, Path};
use std::process::{Command, Stdio};

use serde::{Deserialize, Deserializer, Serialize};

pub mod journal;

const LOG_FORMAT: &str = "%H%x00%h%x00%an%x00%ae%x00%aI%x00%s%x00%b";
const PR_LIST_FIELDS: &str =
    "number,title,headRefName,author,isDraft,reviewDecision,statusCheckRollup,url";
const PR_CHECKS_FIELDS: &str =
    "name,state,bucket,workflow,description,link,startedAt,completedAt";
const WORKFLOW_LIST_FIELDS: &str = "id,name,path,state";
const RUN_LIST_FIELDS: &str =
    "databaseId,workflowName,displayTitle,status,conclusion,headBranch,event,url,createdAt";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GhWorkflow {
    pub id: u64,
    pub name: String,
    pub path: String,
    pub state: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GhWorkflowRun {
    pub database_id: u64,
    #[serde(default)]
    pub workflow_name: String,
    #[serde(default)]
    pub display_title: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub conclusion: Option<String>,
    #[serde(default)]
    pub head_branch: String,
    #[serde(default)]
    pub event: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub created_at: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FileState {
    Modified,
    Added,
    Deleted,
    Renamed,
    Copied,
    TypeChanged,
    Untracked,
    Conflicted,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusFile {
    pub path: String,
    /// Original path for renames and copies (`R` / `C` entries).
    pub orig_path: Option<String>,
    /// Index (staged) status letter from porcelain v2, when changed.
    pub index_status: Option<char>,
    /// Worktree (unstaged) status letter from porcelain v2, when changed.
    pub worktree_status: Option<char>,
    pub staged: bool,
    pub unstaged: bool,
    pub untracked: bool,
    pub conflicted: bool,
    pub state: FileState,
    /// Single-letter status badge (`M`, `A`, `D`, `R`, `C`, `T`, `?`, `U`).
    pub flag: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoStatus {
    /// Current branch name, or `None` when HEAD is detached.
    pub branch: Option<String>,
    /// Full HEAD commit OID, or `None` on an unborn initial branch.
    pub head_oid: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub files: Vec<StatusFile>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DiffFileStatus {
    Modified,
    Added,
    Deleted,
    Renamed,
    Copied,
    TypeChanged,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LineKind {
    Add,
    Del,
    Context,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffLine {
    pub kind: LineKind,
    pub old_line: Option<u32>,
    pub new_line: Option<u32>,
    pub content: String,
    /// True when followed by `\ No newline at end of file` in the diff.
    pub no_newline: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffHunk {
    pub header: String,
    pub old_start: u32,
    pub old_lines: u32,
    pub new_start: u32,
    pub new_lines: u32,
    pub lines: Vec<DiffLine>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffFile {
    pub path: String,
    /// Original path when renamed, copied, or differing from `path`.
    pub old_path: Option<String>,
    pub status: DiffFileStatus,
    pub is_binary: bool,
    pub added: usize,
    pub removed: usize,
    pub hunks: Vec<DiffHunk>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitInfo {
    pub hash: String,
    pub short_hash: String,
    pub author_name: String,
    pub author_email: String,
    pub date: String,
    pub subject: String,
    pub body: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphCommit {
    pub commit: CommitInfo,
    pub parents: Vec<String>,
    pub refs: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitDiff {
    pub body: String,
    pub files: Vec<DiffFile>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind", content = "message")]
pub enum GhError {
    /// The `gh` binary is not installed or not on `PATH`.
    Missing(String),
    /// `gh` is installed, but not logged in (`gh auth login`).
    NotAuthenticated(String),
    /// `gh` returned a non-auth failure (no remote, missing PR, network error, etc.).
    CommandFailed(String),
    /// `gh` output did not match the expected JSON schema.
    InvalidJson(String),
}

impl fmt::Display for GhError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            GhError::Missing(msg)
            | GhError::NotAuthenticated(msg)
            | GhError::CommandFailed(msg)
            | GhError::InvalidJson(msg) => f.write_str(msg),
        }
    }
}

impl std::error::Error for GhError {}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrAuthor {
    #[serde(default)]
    pub login: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default, alias = "is_bot")]
    pub is_bot: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckRollupItem {
    #[serde(default, rename(deserialize = "__typename"))]
    pub kind: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub context: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub conclusion: Option<String>,
    #[serde(default)]
    pub state: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub details_url: Option<String>,
    #[serde(default)]
    pub target_url: Option<String>,
    #[serde(default)]
    pub workflow_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullRequest {
    pub number: u64,
    pub title: String,
    pub head_ref_name: String,
    #[serde(default)]
    pub author: Option<PrAuthor>,
    #[serde(default)]
    pub is_draft: bool,
    #[serde(default)]
    pub review_decision: Option<String>,
    #[serde(default, deserialize_with = "null_as_default")]
    pub status_check_rollup: Vec<CheckRollupItem>,
    pub url: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrCheck {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub state: String,
    #[serde(default)]
    pub bucket: Option<String>,
    #[serde(default)]
    pub workflow: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub link: Option<String>,
    #[serde(default)]
    pub started_at: Option<String>,
    #[serde(default)]
    pub completed_at: Option<String>,
}

fn null_as_default<'de, D, T>(de: D) -> Result<T, D::Error>
where
    D: Deserializer<'de>,
    T: Default + Deserialize<'de>,
{
    Ok(Option::<T>::deserialize(de)?.unwrap_or_default())
}

// ---------------------------------------------------------------------------
// Git queries and actions
// ---------------------------------------------------------------------------

/// Working tree status for `work_tree` using `git status --porcelain=v2 --branch -z`.
pub fn status(work_tree: &Path) -> Result<RepoStatus, String> {
    let out = git(work_tree, &["status", "--porcelain=v2", "--branch", "-z"])?;
    Ok(parse_status(&out))
}

/// Unified diff for `work_tree` (`--cached` when `staged` is true), optionally
/// restricted to a single repository-relative `path`.
pub fn diff(work_tree: &Path, staged: bool, path: Option<&str>) -> Result<Vec<DiffFile>, String> {
    diff_with(git_cmd(work_tree), work_tree, staged, path)
}

fn diff_with(cmd: Command, work_tree: &Path, staged: bool, path: Option<&str>) -> Result<Vec<DiffFile>, String> {
    let mut args = vec!["diff", "--no-color", "--no-ext-diff", "--no-textconv", "-U3"];
    if staged {
        args.push("--cached");
    }
    if let Some(p) = path {
        validate_rel_path(p)?;
        ensure_not_dir(work_tree, p, staged)?;
        args.push("--");
        args.push(p);
    }
    let out = run_git(cmd, &args, None)?;
    Ok(parse_diff(&out))
}

/// What `branch` changes since it left the current one, read without touching the working tree.
pub fn branch_diff(work_tree: &Path, branch: &str) -> Result<Vec<DiffFile>, String> {
    let range = format!("HEAD...refs/heads/{branch}");
    let out = git(work_tree, &["diff", "--no-color", "--no-ext-diff", "--no-textconv", "-U3", &range, "--"])?;
    Ok(parse_diff(&out))
}

/// A new file has no index entry yet. Use the same line numbering as a Git
/// addition, without changing the index merely to display the file.
pub fn untracked_diff(root: &Path, path: &str) -> Result<Option<DiffFile>, String> {
    if !status(root)?.files.iter().any(|file| file.path == path && file.untracked) {
        return Ok(None);
    }
    let data = crate::file_panel::bytes(root, path)?;
    let text = if data.len() > 2 * 1024 * 1024 || data.contains(&0) {
        None
    } else {
        std::str::from_utf8(&data).ok()
    };
    let mut file = DiffFile {
        path: path.into(), old_path: None, status: DiffFileStatus::Added,
        is_binary: text.is_none(), added: 0, removed: 0, hunks: vec![],
    };
    if let Some(text) = text.filter(|text| !text.is_empty()) {
        let lines: Vec<_> = text.split_inclusive('\n').enumerate().map(|(i, line)| DiffLine {
            kind: LineKind::Add, old_line: None, new_line: Some(i as u32 + 1),
            content: line.strip_suffix('\n').unwrap_or(line).into(), no_newline: !line.ends_with('\n'),
        }).collect();
        file.added = lines.len();
        file.hunks.push(DiffHunk {
            header: format!("@@ -0,0 +1,{} @@", lines.len()),
            old_start: 0, old_lines: 0, new_start: 1, new_lines: lines.len() as u32, lines,
        });
    }
    Ok(Some(file))
}

/// Commits of the current branch, or of every branch and tag, in topological order. The screen draws the lines from `parents`.
pub fn graph(root: &Path, limit: u32, all: bool) -> Result<Vec<GraphCommit>, String> {
    let limit = limit.min(2000).to_string();
    let mut args = vec!["log", "--topo-order", "--decorate=short", "--no-color", "--no-show-signature", "-n", limit.as_str(),
        "--format=%H%x00%h%x00%an%x00%ae%x00%aI%x00%s%x00%x00%P%x00%D"];
    if git(root, &["rev-parse", "--verify", "-q", "HEAD"]).is_ok() {
        args.push("HEAD");
    } else if !all {
        git(root, &["rev-parse", "--git-dir"])?;
        return Ok(Vec::new());
    }
    if all {
        // Not `--all`: it also brings the stash and the private refs of tools.
        args.extend(["--branches", "--remotes", "--tags"]);
    }
    args.push("--");
    let out = git(root, &args)?;
    Ok(out.lines().filter_map(|row| {
        let (rest, refs) = row.rsplit_once('\0')?;
        let (commit, parents) = rest.rsplit_once('\0')?;
        Some(GraphCommit {
            commit: parse_commits(commit).pop()?,
            parents: parents.split_whitespace().map(Into::into).collect(),
            refs: refs.into(),
        })
    }).collect())
}

/// What one commit changed, a merge against its first parent. Lines come only for `file`:
/// a commit can bring a whole library, and the list needs just names and counts.
pub fn commit_diff(root: &Path, hash: &str, file: Option<&str>) -> Result<CommitDiff, String> {
    // Only a full hash: anything else could be an option of git.
    if !matches!(hash.len(), 40 | 64) || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(tr!("niepoprawny skrót commita", "invalid commit hash").into());
    }
    let body = git(root, &["show", "-s", "--no-show-signature", "--no-color", "--format=%b", hash, "--"])?;
    let out = git(root, &["show", "--format=", "-m", "--first-parent", "--no-show-signature", "--no-color",
        "--no-ext-diff", "--no-textconv", "-M", "-U3", hash, "--"])?;
    let mut files = parse_diff(&out);
    match file {
        Some(path) => files.retain(|f| f.path == path),
        None => files.iter_mut().for_each(|f| f.hunks.clear()),
    }
    Ok(CommitDiff { body: body.trim().into(), files })
}

/// Create a commit with `message` and return the short commit hash.
pub fn commit(work_tree: &Path, message: &str) -> Result<String, String> {
    let message = message.trim();
    if message.is_empty() {
        return Err(tr!("opis commita jest pusty", "commit message is empty").into());
    }
    // Pass message on stdin so leading dashes and multi-line messages stay intact,
    // and use `whitespace` cleanup so `#` lines (e.g. `#219`) are preserved.
    git_with_stdin(
        work_tree,
        &["commit", "--cleanup=whitespace", "-F", "-"],
        message.as_bytes(),
    )?;
    Ok(git(work_tree, &["rev-parse", "--short", "HEAD"])
        .map(|s| s.trim().to_string())
        .unwrap_or_default())
}

/// List up to `limit` most recent commits on HEAD (empty list on an unborn branch).
pub fn list_commits(work_tree: &Path, limit: usize) -> Result<Vec<CommitInfo>, String> {
    if limit == 0 {
        return Ok(Vec::new());
    }
    if git(work_tree, &["rev-parse", "--verify", "-q", "HEAD"]).is_err() {
        if git(work_tree, &["rev-parse", "--git-dir"]).is_ok() {
            return Ok(Vec::new());
        }
        return Err(tr!(
            "nie znaleziono repozytorium git",
            "git repository not found"
        )
        .into());
    }
    let n = limit.to_string();
    let fmt = format!("--format={LOG_FORMAT}");
    let out = git(work_tree, &["log", "-z", "-n", &n, &fmt])?;
    Ok(parse_commits(&out))
}

// ---------------------------------------------------------------------------
// GitHub via `gh` CLI
// ---------------------------------------------------------------------------

/// List open pull requests for the repository at `work_tree`.
pub fn list_prs(work_tree: &Path) -> Result<Vec<PullRequest>, GhError> {
    let out = gh_output(
        work_tree,
        &["pr", "list", "--state", "open", "--json", PR_LIST_FIELDS],
        None,
    )?;
    if !out.status.success() {
        return Err(classify_gh_failure(&String::from_utf8_lossy(&out.stderr)));
    }
    parse_prs(&String::from_utf8_lossy(&out.stdout))
}

/// Create a pull request via `gh pr create` and return the created PR URL.
pub fn create_pr(
    work_tree: &Path,
    title: &str,
    body: &str,
    base: Option<&str>,
    draft: bool,
) -> Result<String, GhError> {
    let title = title.trim();
    if title.is_empty() {
        return Err(GhError::CommandFailed(
            tr!("tytuł PR jest pusty", "PR title is empty").into(),
        ));
    }
    let mut args = vec![
        "pr".to_string(),
        "create".to_string(),
        format!("--title={title}"),
        "--body-file".to_string(),
        "-".to_string(),
    ];
    if let Some(b) = base.map(str::trim).filter(|s| !s.is_empty()) {
        if b.starts_with('-') {
            return Err(GhError::CommandFailed(tr!(
                format!("niepoprawny branch bazowy: {b}"),
                format!("invalid base branch: {b}")
            )));
        }
        args.push(format!("--base={b}"));
    }
    if draft {
        args.push("--draft".to_string());
    }
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let out = gh_output(work_tree, &arg_refs, Some(body.as_bytes()))?;
    if !out.status.success() {
        return Err(classify_gh_failure(&String::from_utf8_lossy(&out.stderr)));
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// Read CI checks for `pr` (or the current branch's PR when `pr` is `None`).
pub fn pr_checks(work_tree: &Path, pr: Option<u64>) -> Result<Vec<PrCheck>, GhError> {
    let mut args = vec!["pr".to_string(), "checks".to_string()];
    if let Some(number) = pr {
        args.push(number.to_string());
    }
    args.push("--json".to_string());
    args.push(PR_CHECKS_FIELDS.to_string());
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let out = gh_output(work_tree, &arg_refs, None)?;
    read_pr_checks(
        out.status.code(),
        &String::from_utf8_lossy(&out.stdout),
        &String::from_utf8_lossy(&out.stderr),
    )
}

fn read_pr_checks(code: Option<i32>, stdout: &str, stderr: &str) -> Result<Vec<PrCheck>, GhError> {
    if code == Some(0) {
        return parse_pr_checks(stdout);
    }
    // A repository without CI is not a failure, though `gh` exits 1 for it.
    if stderr.trim_start().starts_with("no checks reported") {
        return Ok(Vec::new());
    }
    let err = classify_gh_failure(stderr);
    if matches!(err, GhError::NotAuthenticated(_)) {
        return Err(err);
    }
    // `gh pr checks` exits 8 when checks are pending and 1 when checks fail,
    // while still writing the full JSON array to stdout.
    if matches!(code, Some(1 | 8)) && stdout.trim_start().starts_with('[') {
        return parse_pr_checks(stdout);
    }
    Err(err)
}

/// Changes a pull request brings, read from GitHub without touching the working tree.
pub fn pr_diff(work_tree: &Path, pr: u64) -> Result<Vec<DiffFile>, GhError> {
    let out = gh_output(work_tree, &["pr", "diff", &pr.to_string(), "--color=never"], None)?;
    if !out.status.success() {
        return Err(classify_gh_failure(&String::from_utf8_lossy(&out.stderr)));
    }
    Ok(parse_diff(&String::from_utf8_lossy(&out.stdout)))
}

/// List GitHub Actions workflows defined in the repository via `gh workflow list`.
pub fn list_workflows(work_tree: &Path) -> Result<Vec<GhWorkflow>, GhError> {
    let out = gh_output(
        work_tree,
        &["workflow", "list", "--all", "--json", WORKFLOW_LIST_FIELDS],
        None,
    )?;
    if !out.status.success() {
        return Err(classify_gh_failure(&String::from_utf8_lossy(&out.stderr)));
    }
    parse_workflows(&String::from_utf8_lossy(&out.stdout))
}

/// List recent GitHub Actions runs for the repository via `gh run list`.
pub fn list_runs(work_tree: &Path, limit: Option<u32>) -> Result<Vec<GhWorkflowRun>, GhError> {
    let lim = limit.unwrap_or(20).clamp(1, 50).to_string();
    let out = gh_output(
        work_tree,
        &["run", "list", "--limit", &lim, "--json", RUN_LIST_FIELDS],
        None,
    )?;
    if !out.status.success() {
        return Err(classify_gh_failure(&String::from_utf8_lossy(&out.stderr)));
    }
    parse_runs(&String::from_utf8_lossy(&out.stdout))
}

/// Trigger a manual `workflow_dispatch` run via `gh workflow run <workflow> [--ref <branch>]`.
pub fn dispatch_workflow(
    work_tree: &Path,
    workflow: &str,
    ref_name: Option<&str>,
) -> Result<(), GhError> {
    let wf = workflow.trim();
    if wf.is_empty() || wf.starts_with('-') || wf.contains(['\0', '\r', '\n']) {
        return Err(GhError::CommandFailed(
            tr!("niepoprawna nazwa workflow", "invalid workflow identifier").into(),
        ));
    }
    let mut args = vec!["workflow".to_string(), "run".to_string(), wf.to_string()];
    if let Some(r) = ref_name.map(str::trim).filter(|s| !s.is_empty()) {
        if r.starts_with('-') || r.contains(['\0', '\r', '\n']) {
            return Err(GhError::CommandFailed(
                tr!("niepoprawny branch docelowy", "invalid target ref").into(),
            ));
        }
        args.push("--ref".to_string());
        args.push(r.to_string());
    }
    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let out = gh_output(work_tree, &refs, None)?;
    if !out.status.success() {
        return Err(classify_gh_failure(&String::from_utf8_lossy(&out.stderr)));
    }
    Ok(())
}

/// Re-run an existing GitHub Actions run (`gh run rerun <id> [--failed]`).
pub fn rerun_workflow(work_tree: &Path, run_id: u64, failed_only: bool) -> Result<(), GhError> {
    let id_str = run_id.to_string();
    let mut args = vec!["run", "rerun", &id_str];
    if failed_only {
        args.push("--failed");
    }
    let out = gh_output(work_tree, &args, None)?;
    if !out.status.success() {
        return Err(classify_gh_failure(&String::from_utf8_lossy(&out.stderr)));
    }
    Ok(())
}

pub(crate) fn parse_workflows(json: &str) -> Result<Vec<GhWorkflow>, GhError> {
    serde_json::from_str(json).map_err(|e| GhError::CommandFailed(format!("gh workflow list: {e}")))
}

pub(crate) fn parse_runs(json: &str) -> Result<Vec<GhWorkflowRun>, GhError> {
    serde_json::from_str(json).map_err(|e| GhError::CommandFailed(format!("gh run list: {e}")))
}

// ---------------------------------------------------------------------------
// Pure parsers and patch builder
// ---------------------------------------------------------------------------

/// Parse `git status --porcelain=v2 --branch -z` output.
pub fn parse_status(out: &str) -> RepoStatus {
    let mut status = RepoStatus {
        branch: None,
        head_oid: None,
        upstream: None,
        ahead: 0,
        behind: 0,
        files: Vec::new(),
    };
    let mut entries = out.split('\0');
    while let Some(entry) = entries.next() {
        if entry.is_empty() {
            continue;
        }
        if let Some(header) = entry.strip_prefix("# ") {
            if let Some(oid) = header.strip_prefix("branch.oid ") {
                status.head_oid = (oid != "(initial)").then(|| oid.to_string());
            } else if let Some(head) = header.strip_prefix("branch.head ") {
                status.branch = (head != "(detached)").then(|| head.to_string());
            } else if let Some(upstream) = header.strip_prefix("branch.upstream ") {
                status.upstream = Some(upstream.to_string());
            } else if let Some(ab) = header.strip_prefix("branch.ab ")
                && let Some((a, b)) = ab.split_once(' ')
            {
                status.ahead = a.strip_prefix('+').and_then(|s| s.parse().ok()).unwrap_or(0);
                status.behind = b.strip_prefix('-').and_then(|s| s.parse().ok()).unwrap_or(0);
            }
            continue;
        }
        if let Some(path) = entry.strip_prefix("? ") {
            status.files.push(StatusFile {
                path: path.to_string(),
                orig_path: None,
                index_status: None,
                worktree_status: None,
                staged: false,
                unstaged: false,
                untracked: true,
                conflicted: false,
                state: FileState::Untracked,
                flag: "?".to_string(),
            });
            continue;
        }
        if entry.starts_with("1 ") {
            let parts: Vec<&str> = entry.splitn(9, ' ').collect();
            if parts.len() == 9 {
                let (index_status, worktree_status) = parse_xy(parts[1]);
                let primary = index_status.or(worktree_status).unwrap_or('M');
                status.files.push(StatusFile {
                    path: parts[8].to_string(),
                    orig_path: None,
                    index_status,
                    worktree_status,
                    staged: index_status.is_some(),
                    unstaged: worktree_status.is_some(),
                    untracked: false,
                    conflicted: false,
                    state: state_from_char(primary),
                    flag: primary.to_string(),
                });
            }
            continue;
        }
        if entry.starts_with("2 ") {
            let parts: Vec<&str> = entry.splitn(10, ' ').collect();
            if parts.len() == 10 {
                let orig_path = entries.next().filter(|s| !s.is_empty()).map(str::to_string);
                let (index_status, worktree_status) = parse_xy(parts[1]);
                let x_char = parts[8].chars().next();
                let primary = index_status.or(x_char).or(worktree_status).unwrap_or('R');
                status.files.push(StatusFile {
                    path: parts[9].to_string(),
                    orig_path,
                    index_status,
                    worktree_status,
                    staged: index_status.is_some(),
                    unstaged: worktree_status.is_some(),
                    untracked: false,
                    conflicted: false,
                    state: state_from_char(primary),
                    flag: primary.to_string(),
                });
            }
            continue;
        }
        if entry.starts_with("u ") {
            let parts: Vec<&str> = entry.splitn(11, ' ').collect();
            if parts.len() == 11 {
                let mut xy = parts[1].chars();
                status.files.push(StatusFile {
                    path: parts[10].to_string(),
                    orig_path: None,
                    index_status: xy.next(),
                    worktree_status: xy.next(),
                    staged: false,
                    unstaged: false,
                    untracked: false,
                    conflicted: true,
                    state: FileState::Conflicted,
                    flag: "U".to_string(),
                });
            }
        }
    }
    status
}

fn parse_xy(xy: &str) -> (Option<char>, Option<char>) {
    let mut chars = xy.chars();
    let x = chars.next().filter(|&c| c != '.');
    let y = chars.next().filter(|&c| c != '.');
    (x, y)
}

fn state_from_char(ch: char) -> FileState {
    match ch {
        'A' => FileState::Added,
        'D' => FileState::Deleted,
        'R' => FileState::Renamed,
        'C' => FileState::Copied,
        'T' => FileState::TypeChanged,
        '?' => FileState::Untracked,
        'U' => FileState::Conflicted,
        _ => FileState::Modified,
    }
}

struct HunkCursor {
    old_line: u32,
    new_line: u32,
    old_rem: u32,
    new_rem: u32,
}

struct DiffFileBuilder {
    old_path_hint: Option<String>,
    new_path: String,
    rename_old: Option<String>,
    status: DiffFileStatus,
    old_mode: Option<String>,
    new_mode: Option<String>,
    is_binary: bool,
    in_binary_patch: bool,
    added: usize,
    removed: usize,
    hunks: Vec<DiffHunk>,
}

impl DiffFileBuilder {
    fn from_header(rest: &str) -> Self {
        let (old_p, new_p) = parse_diff_git_header(rest);
        Self {
            old_path_hint: (!old_p.is_empty()).then_some(old_p),
            new_path: new_p,
            rename_old: None,
            status: DiffFileStatus::Modified,
            old_mode: None,
            new_mode: None,
            is_binary: false,
            in_binary_patch: false,
            added: 0,
            removed: 0,
            hunks: Vec::new(),
        }
    }

    fn finish(self) -> DiffFile {
        let status = match (
            self.status,
            self.old_mode.as_deref(),
            self.new_mode.as_deref(),
        ) {
            (DiffFileStatus::Modified, Some(om), Some(nm)) if om.get(..3) != nm.get(..3) => {
                DiffFileStatus::TypeChanged
            }
            (other, _, _) => other,
        };
        let path = if self.new_path.is_empty() {
            self.old_path_hint.clone().unwrap_or_default()
        } else {
            self.new_path
        };
        let old_path = match status {
            DiffFileStatus::Added | DiffFileStatus::Deleted => None,
            DiffFileStatus::Renamed | DiffFileStatus::Copied => self
                .rename_old
                .or(self.old_path_hint)
                .filter(|p| p != &path),
            _ => self.old_path_hint.filter(|p| p != &path),
        };
        DiffFile {
            path,
            old_path,
            status,
            is_binary: self.is_binary,
            added: self.added,
            removed: self.removed,
            hunks: self.hunks,
        }
    }
}

/// Parse `git diff --no-color --no-ext-diff -U3` (or `--cached`) output.
pub fn parse_diff(out: &str) -> Vec<DiffFile> {
    let mut files = Vec::new();
    let mut cur: Option<DiffFileBuilder> = None;
    let mut cursor: Option<HunkCursor> = None;

    // Split only on '\n' so CRLF hunk lines retain their trailing '\r'.
    for line in out.split_terminator('\n') {
        if let Some(ref mut c) = cursor {
            if c.old_rem > 0 || c.new_rem > 0 {
                if let Some(content) = line.strip_prefix('+') {
                    if let Some(file) = cur.as_mut()
                        && let Some(hunk) = file.hunks.last_mut()
                    {
                        hunk.lines.push(DiffLine {
                            kind: LineKind::Add,
                            old_line: None,
                            new_line: Some(c.new_line),
                            content: content.to_string(),
                            no_newline: false,
                        });
                        file.added += 1;
                    }
                    c.new_line += 1;
                    c.new_rem = c.new_rem.saturating_sub(1);
                    continue;
                } else if let Some(content) = line.strip_prefix('-') {
                    if let Some(file) = cur.as_mut()
                        && let Some(hunk) = file.hunks.last_mut()
                    {
                        hunk.lines.push(DiffLine {
                            kind: LineKind::Del,
                            old_line: Some(c.old_line),
                            new_line: None,
                            content: content.to_string(),
                            no_newline: false,
                        });
                        file.removed += 1;
                    }
                    c.old_line += 1;
                    c.old_rem = c.old_rem.saturating_sub(1);
                    continue;
                } else if let Some(content) = line.strip_prefix(' ') {
                    if let Some(file) = cur.as_mut()
                        && let Some(hunk) = file.hunks.last_mut()
                    {
                        hunk.lines.push(DiffLine {
                            kind: LineKind::Context,
                            old_line: Some(c.old_line),
                            new_line: Some(c.new_line),
                            content: content.to_string(),
                            no_newline: false,
                        });
                    }
                    c.old_line += 1;
                    c.new_line += 1;
                    c.old_rem = c.old_rem.saturating_sub(1);
                    c.new_rem = c.new_rem.saturating_sub(1);
                    continue;
                } else if line.starts_with('\\') {
                    mark_no_newline(cur.as_mut());
                    continue;
                }
                cursor = None;
            } else if line.starts_with('\\') {
                mark_no_newline(cur.as_mut());
                continue;
            } else {
                cursor = None;
            }
        }

        let line = line.strip_suffix('\r').unwrap_or(line);
        if let Some(rest) = line.strip_prefix("diff --git ") {
            if let Some(file) = cur.take() {
                files.push(file.finish());
            }
            cur = Some(DiffFileBuilder::from_header(rest));
            continue;
        }
        let Some(file) = cur.as_mut() else {
            continue;
        };
        if file.in_binary_patch {
            continue;
        }
        if let Some(mode) = line.strip_prefix("old mode ") {
            file.old_mode = Some(mode.trim().to_string());
        } else if let Some(mode) = line.strip_prefix("new mode ") {
            file.new_mode = Some(mode.trim().to_string());
        } else if line.starts_with("new file mode ") {
            file.status = DiffFileStatus::Added;
        } else if line.starts_with("deleted file mode ") {
            file.status = DiffFileStatus::Deleted;
        } else if let Some(p) = line.strip_prefix("rename from ") {
            file.status = DiffFileStatus::Renamed;
            file.rename_old = Some(decode_git_path(p));
        } else if let Some(p) = line.strip_prefix("rename to ") {
            file.status = DiffFileStatus::Renamed;
            file.new_path = decode_git_path(p);
        } else if let Some(p) = line.strip_prefix("copy from ") {
            file.status = DiffFileStatus::Copied;
            file.rename_old = Some(decode_git_path(p));
        } else if let Some(p) = line.strip_prefix("copy to ") {
            file.status = DiffFileStatus::Copied;
            file.new_path = decode_git_path(p);
        } else if let Some(inner) = line
            .strip_prefix("Binary files ")
            .and_then(|rest| rest.strip_suffix(" differ"))
        {
            file.is_binary = true;
            if file.status == DiffFileStatus::Modified {
                if inner.starts_with("/dev/null and ") {
                    file.status = DiffFileStatus::Added;
                } else if inner.ends_with(" and /dev/null") {
                    file.status = DiffFileStatus::Deleted;
                }
            }
        } else if line == "GIT binary patch" {
            file.is_binary = true;
            file.in_binary_patch = true;
        } else if let Some(p) = line.strip_prefix("--- ") {
            if let Some(decoded) = parse_header_path(p, "a/")
                && !matches!(file.status, DiffFileStatus::Renamed | DiffFileStatus::Copied)
            {
                file.old_path_hint = Some(decoded);
            }
        } else if let Some(p) = line.strip_prefix("+++ ") {
            if let Some(decoded) = parse_header_path(p, "b/")
                && !matches!(file.status, DiffFileStatus::Renamed | DiffFileStatus::Copied)
            {
                file.new_path = decoded;
            }
        } else if let Some((old_start, old_lines, new_start, new_lines)) = parse_hunk_header(line)
        {
            file.hunks.push(DiffHunk {
                header: line.to_string(),
                old_start,
                old_lines,
                new_start,
                new_lines,
                lines: Vec::new(),
            });
            cursor = Some(HunkCursor {
                old_line: old_start,
                new_line: new_start,
                old_rem: old_lines,
                new_rem: new_lines,
            });
        }
    }

    if let Some(file) = cur {
        files.push(file.finish());
    }
    files
}

fn mark_no_newline(file: Option<&mut DiffFileBuilder>) {
    if let Some(f) = file
        && let Some(hunk) = f.hunks.last_mut()
        && let Some(last) = hunk.lines.last_mut()
    {
        last.no_newline = true;
    }
}

fn parse_hunk_header(line: &str) -> Option<(u32, u32, u32, u32)> {
    let rest = line.strip_prefix("@@ -")?;
    let (ranges, _) = rest.split_once(" @@")?;
    let (old_s, new_s) = ranges.split_once(" +")?;
    let (old_start, old_lines) = parse_range(old_s)?;
    let (new_start, new_lines) = parse_range(new_s)?;
    Some((old_start, old_lines, new_start, new_lines))
}

fn parse_range(s: &str) -> Option<(u32, u32)> {
    if let Some((start, count)) = s.split_once(',') {
        Some((start.parse().ok()?, count.parse().ok()?))
    } else {
        Some((s.parse().ok()?, 1))
    }
}

fn parse_diff_git_header(rest: &str) -> (String, String) {
    if rest.starts_with('"') {
        let (first, rem) = split_quoted_token(rest);
        let old_p = strip_diff_prefix(&unescape_c_quoted(first), "a/");
        let rem = rem.strip_prefix(' ').unwrap_or(rem);
        let (second, _) = if rem.starts_with('"') {
            split_quoted_token(rem)
        } else {
            (rem, "")
        };
        let new_p = strip_diff_prefix(&decode_git_path(second), "b/");
        return (old_p, new_p);
    }
    if let Some((left, right)) = rest.split_once(" \"b/") {
        let old_p = strip_diff_prefix(left, "a/");
        let quoted = format!("\"b/{right}");
        let new_p = strip_diff_prefix(&decode_git_path(&quoted), "b/");
        return (old_p, new_p);
    }
    if let Some(after_a) = rest.strip_prefix("a/") {
        for (idx, _) in after_a.match_indices(" b/") {
            let left = &after_a[..idx];
            let right = &after_a[idx + 3..];
            if left == right {
                return (left.to_string(), right.to_string());
            }
        }
        if let Some((left, right)) = after_a.split_once(" b/") {
            return (left.to_string(), right.to_string());
        }
    }
    (String::new(), String::new())
}

fn split_quoted_token(s: &str) -> (&str, &str) {
    let bytes = s.as_bytes();
    let mut i = 1;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' => i += 2,
            b'"' => return (&s[..=i], &s[i + 1..]),
            _ => i += 1,
        }
    }
    (s, "")
}

fn parse_header_path(raw: &str, prefix: &str) -> Option<String> {
    let raw = raw.split('\t').next().unwrap_or(raw);
    if raw == "/dev/null" {
        return None;
    }
    Some(strip_diff_prefix(&decode_git_path(raw), prefix))
}

fn strip_diff_prefix(path: &str, prefix: &str) -> String {
    path.strip_prefix(prefix).unwrap_or(path).to_string()
}

fn decode_git_path(raw: &str) -> String {
    if raw.starts_with('"') && raw.ends_with('"') && raw.len() >= 2 {
        unescape_c_quoted(raw)
    } else {
        raw.to_string()
    }
}

fn unescape_c_quoted(quoted: &str) -> String {
    let inner = quoted
        .strip_prefix('"')
        .and_then(|s| s.strip_suffix('"'))
        .unwrap_or(quoted);
    let bytes = inner.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] != b'\\' || i + 1 >= bytes.len() {
            out.push(bytes[i]);
            i += 1;
            continue;
        }
        match bytes[i + 1] {
            b'\\' => {
                out.push(b'\\');
                i += 2;
            }
            b'"' => {
                out.push(b'"');
                i += 2;
            }
            b'a' => {
                out.push(0x07);
                i += 2;
            }
            b'b' => {
                out.push(0x08);
                i += 2;
            }
            b'f' => {
                out.push(0x0c);
                i += 2;
            }
            b'n' => {
                out.push(b'\n');
                i += 2;
            }
            b'r' => {
                out.push(b'\r');
                i += 2;
            }
            b't' => {
                out.push(b'\t');
                i += 2;
            }
            b'v' => {
                out.push(0x0b);
                i += 2;
            }
            d0 @ b'0'..=b'7'
                if i + 3 < bytes.len()
                    && (b'0'..=b'7').contains(&bytes[i + 2])
                    && (b'0'..=b'7').contains(&bytes[i + 3]) =>
            {
                let val = (u16::from(d0 - b'0') * 64)
                    + (u16::from(bytes[i + 2] - b'0') * 8)
                    + u16::from(bytes[i + 3] - b'0');
                if val <= u16::from(u8::MAX) {
                    out.push(val as u8);
                }
                i += 4;
            }
            other => {
                out.push(other);
                i += 2;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Build a unified patch for a single parsed hunk suitable for `git apply --cached`.
pub fn build_hunk_patch(path: &str, hunk: &DiffHunk) -> Result<String, String> {
    validate_rel_path(path)?;
    if hunk.lines.is_empty() {
        return Err(tr!("hunk nie zawiera żadnych linii", "hunk contains no lines").into());
    }
    let mut old_count = 0u32;
    let mut new_count = 0u32;
    for line in &hunk.lines {
        // Allow a single trailing '\r' so CRLF hunk lines round-trip with their original bytes.
        let body = line.content.strip_suffix('\r').unwrap_or(&line.content);
        if body.contains(['\r', '\n']) {
            return Err(tr!("linia hunka zawiera znak nowej linii", "hunk line contains a newline").into());
        }
        match line.kind {
            LineKind::Add => new_count += 1,
            LineKind::Del => old_count += 1,
            LineKind::Context => {
                old_count += 1;
                new_count += 1;
            }
        }
    }
    if old_count != hunk.old_lines || new_count != hunk.new_lines {
        return Err(tr!(
            format!(
                "niezgodna liczba linii w hunku: nagłówek -{}/+{}, treść -{old_count}/+{new_count}",
                hunk.old_lines, hunk.new_lines
            ),
            format!(
                "hunk line count mismatch: header -{}/+{}, body -{old_count}/+{new_count}",
                hunk.old_lines, hunk.new_lines
            )
        ));
    }
    let suffix = hunk
        .header
        .strip_prefix("@@ ")
        .and_then(|s| s.split_once("@@"))
        .map(|(_, after)| after)
        .unwrap_or("");
    if suffix.contains(['\r', '\n']) {
        return Err(tr!("niepoprawny nagłówek hunka", "invalid hunk header").into());
    }

    let mut patch = String::new();
    patch.push_str("--- ");
    patch.push_str(&format_diff_path("a/", path));
    patch.push('\n');
    patch.push_str("+++ ");
    patch.push_str(&format_diff_path("b/", path));
    patch.push('\n');
    patch.push_str(&format!(
        "@@ -{},{} +{},{} @@{suffix}\n",
        hunk.old_start, hunk.old_lines, hunk.new_start, hunk.new_lines
    ));
    for line in &hunk.lines {
        let sign = match line.kind {
            LineKind::Add => '+',
            LineKind::Del => '-',
            LineKind::Context => ' ',
        };
        patch.push(sign);
        patch.push_str(&line.content);
        patch.push('\n');
        if line.no_newline {
            patch.push_str("\\ No newline at end of file\n");
        }
    }
    Ok(patch)
}

fn format_diff_path(prefix: &str, path: &str) -> String {
    let full = format!("{prefix}{path}");
    if path.contains(['"', '\\', '\t']) {
        let mut out = String::with_capacity(full.len() + 4);
        out.push('"');
        for ch in full.chars() {
            match ch {
                '"' => out.push_str("\\\""),
                '\\' => out.push_str("\\\\"),
                '\t' => out.push_str("\\t"),
                _ => out.push(ch),
            }
        }
        out.push('"');
        out
    } else {
        full
    }
}

/// Parse `git log -z --format=%H%x00%h%x00%an%x00%ae%x00%aI%x00%s%x00%b` output.
pub fn parse_commits(out: &str) -> Vec<CommitInfo> {
    if out.is_empty() {
        return Vec::new();
    }
    let fields: Vec<&str> = out.split('\0').collect();
    fields
        .chunks_exact(7)
        .map(|c| CommitInfo {
            hash: c[0].to_string(),
            short_hash: c[1].to_string(),
            author_name: c[2].to_string(),
            author_email: c[3].to_string(),
            date: c[4].to_string(),
            subject: c[5].to_string(),
            body: c[6].trim_end().to_string(),
        })
        .collect()
}

/// Parse JSON returned by `gh pr list --json ...`.
pub fn parse_prs(json: &str) -> Result<Vec<PullRequest>, GhError> {
    let mut prs: Vec<PullRequest> = serde_json::from_str(json)
        .map_err(|e| GhError::InvalidJson(format!("gh pr list JSON: {e}")))?;
    for pr in &mut prs {
        if pr.review_decision.as_deref() == Some("") {
            pr.review_decision = None;
        }
    }
    Ok(prs)
}

/// Parse JSON returned by `gh pr checks --json ...`.
pub fn parse_pr_checks(json: &str) -> Result<Vec<PrCheck>, GhError> {
    serde_json::from_str(json).map_err(|e| GhError::InvalidJson(format!("gh pr checks JSON: {e}")))
}

/// Classify a non-zero `gh` invocation from its stderr text.
pub fn classify_gh_failure(stderr: &str) -> GhError {
    let trimmed = stderr.trim();
    let lower = trimmed.to_ascii_lowercase();
    let unauthenticated = [
        "gh auth login",
        "not logged into any github hosts",
        "authentication required",
        "to get started with github cli, please run",
        "bad credentials",
        "http 401",
        "try authenticating with",
    ]
    .iter()
    .any(|needle| lower.contains(needle));
    if unauthenticated {
        GhError::NotAuthenticated(
            tr!(
                "gh nie jest zalogowany: uruchom gh auth login",
                "gh is not logged in: run gh auth login"
            )
            .into(),
        )
    } else if trimmed.is_empty() {
        GhError::CommandFailed(tr!("polecenie gh nie powiodło się", "gh command failed").into())
    } else {
        GhError::CommandFailed(trimmed.to_string())
    }
}

fn map_gh_io_error(e: std::io::Error) -> GhError {
    if e.kind() == std::io::ErrorKind::NotFound {
        GhError::Missing(
            tr!(
                "brak GitHub CLI: zainstaluj gh (brew install gh) i zaloguj się: gh auth login",
                "no GitHub CLI: install gh (brew install gh) and log in: gh auth login"
            )
            .into(),
        )
    } else {
        GhError::CommandFailed(format!("gh: {e}"))
    }
}

fn validate_rel_path(path: &str) -> Result<(), String> {
    if path.is_empty() || path.contains(['\0', '\r', '\n']) {
        return Err(tr!(
            format!("niepoprawna ścieżka: {path}"),
            format!("invalid path: {path}")
        ));
    }
    let p = Path::new(path);
    if p.is_absolute()
        || p.components().any(|c| {
            matches!(
                c,
                Component::ParentDir | Component::RootDir | Component::Prefix(_)
            )
        })
    {
        return Err(tr!(
            format!("ścieżka wykracza poza projekt: {path}"),
            format!("path escapes the project: {path}")
        ));
    }
    if is_dir_only_path(path, p) {
        return Err(dir_path_err(path));
    }
    Ok(())
}

fn is_dir_only_path(path: &str, p: &Path) -> bool {
    if path.ends_with('/') || path.ends_with("/.") {
        return true;
    }
    if cfg!(windows) && (path.ends_with('\\') || path.ends_with("\\.")) {
        return true;
    }
    !p.components().any(|c| matches!(c, Component::Normal(_)))
}

fn dir_path_err(path: &str) -> String {
    tr!(
        format!("ścieżka jest folderem, podaj plik: {path}"),
        format!("path is a folder, specify a file: {path}")
    )
}

fn ensure_not_dir(work_tree: &Path, path: &str, check_head: bool) -> Result<(), String> {
    if std::fs::symlink_metadata(work_tree.join(path)).is_ok_and(|m| m.is_dir()) {
        return Err(dir_path_err(path));
    }
    if let Ok(listed) = git(work_tree, &["ls-files", "-z", "--", path]) {
        if has_child_entry(&listed, path) {
            return Err(dir_path_err(path));
        }
    }
    if check_head {
        if let Ok(listed) =
            git(work_tree, &["ls-tree", "-r", "--name-only", "-z", "HEAD", "--", path])
        {
            if has_child_entry(&listed, path) {
                return Err(dir_path_err(path));
            }
        }
    }
    Ok(())
}

fn has_child_entry(listed: &str, path: &str) -> bool {
    let depth = Path::new(path)
        .components()
        .filter(|c| !matches!(c, Component::CurDir))
        .count();
    listed.split('\0').filter(|s| !s.is_empty()).any(|entry| {
        Path::new(entry)
            .components()
            .filter(|c| !matches!(c, Component::CurDir))
            .count()
            > depth
    })
}

// ---------------------------------------------------------------------------
// Command runners
// ---------------------------------------------------------------------------

fn git_cmd(work_tree: &Path) -> Command {
    // Match git.rs: a repository's own config cannot start a program through
    // fsmonitor; core.quotepath=false keeps UTF-8 paths unescaped;
    // --literal-pathspecs stops glob/magic interpretation of single-file paths.
    let mut cmd = crate::background::command("git");
    cmd.arg("-C").arg(work_tree).args([
        "--no-optional-locks",
        "--literal-pathspecs",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.quotepath=false",
    ]);
    cmd
}

fn git(work_tree: &Path, args: &[&str]) -> Result<String, String> {
    run_git(git_cmd(work_tree), args, None)
}

fn git_with_stdin(work_tree: &Path, args: &[&str], input: &[u8]) -> Result<String, String> {
    run_git(git_cmd(work_tree), args, Some(input))
}

fn run_git(mut cmd: Command, args: &[&str], input: Option<&[u8]>) -> Result<String, String> {
    let mut child = cmd.args(args)
        .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("git: {e}"))?;
    let stdin = child.stdin.take();
    let out = std::thread::scope(|scope| {
        let write = stdin.zip(input).map(|(mut pipe, bytes)| scope.spawn(move || pipe.write_all(bytes)));
        let out = child.wait_with_output().map_err(|e| format!("git: {e}"))?;
        if let Some(write) = write
            && let Err(e) = write.join().map_err(|_| "git stdin".to_string())?
            && (out.status.success() || e.kind() != std::io::ErrorKind::BrokenPipe)
        {
            return Err(format!("git stdin: {e}"));
        }
        Ok::<_, String>(out)
    })?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

fn gh_output(
    work_tree: &Path,
    args: &[&str],
    stdin_data: Option<&[u8]>,
) -> Result<std::process::Output, GhError> {
    // Check before spawning so a missing folder is not misreported as GhError::Missing.
    if !work_tree.is_dir() {
        return Err(GhError::CommandFailed(tr!(
            format!("folder nie istnieje: {}", work_tree.display()),
            format!("folder does not exist: {}", work_tree.display())
        )));
    }
    let mut cmd = crate::background::command("gh");
    cmd.current_dir(work_tree)
        .env("GH_PROMPT_DISABLED", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(input) = stdin_data {
        let mut child = cmd
            .stdin(Stdio::piped())
            .spawn()
            .map_err(map_gh_io_error)?;
        let write_err = if let Some(mut stdin) = child.stdin.take() {
            stdin
                .write_all(input)
                .err()
                .filter(|e| e.kind() != std::io::ErrorKind::BrokenPipe)
        } else {
            None
        };
        if let Some(e) = write_err {
            let _ = child.wait();
            return Err(GhError::CommandFailed(format!("gh stdin: {e}")));
        }
        child.wait_with_output().map_err(map_gh_io_error)
    } else {
        cmd.stdin(Stdio::null())
            .output()
            .map_err(map_gh_io_error)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_status_v2_with_renames_copies_conflicts_and_spaces() {
        let sample = concat!(
            "# branch.oid 0123456789abcdef0123456789abcdef01234567\0",
            "# branch.head feat/webhook-retry\0",
            "# branch.upstream origin/feat/webhook-retry\0",
            "# branch.ab +3 -1\0",
            "1 M. N... 100644 100644 100644 aaaaaaa bbbbbbb src/api/webhook.ts\0",
            "1 MM N... 100644 100644 100644 aaaaaaa bbbbbbb src/lib/my retry.ts\0",
            "1 .D N... 100644 100644 000000 aaaaaaa 0000000 src/lib/legacy.ts\0",
            "2 R. N... 100644 100644 100644 aaaaaaa bbbbbbb R095 src/new name.ts\0src/old name.ts\0",
            "2 C. N... 100644 100644 100644 aaaaaaa bbbbbbb C100 src/copy.ts\0src/orig.ts\0",
            "u UU N... 100644 100644 100644 100644 aaaaaaa bbbbbbb ccccccc src/conflict.ts\0",
            "? tests/new file.test.ts\0",
            "! dist/bundle.js\0",
        );

        let st = parse_status(sample);
        assert_eq!(
            st.head_oid.as_deref(),
            Some("0123456789abcdef0123456789abcdef01234567")
        );
        assert_eq!(st.branch.as_deref(), Some("feat/webhook-retry"));
        assert_eq!(st.upstream.as_deref(), Some("origin/feat/webhook-retry"));
        assert_eq!(st.ahead, 3);
        assert_eq!(st.behind, 1);
        assert_eq!(st.files.len(), 7);

        assert_eq!(
            st.files[0],
            StatusFile {
                path: "src/api/webhook.ts".into(),
                orig_path: None,
                index_status: Some('M'),
                worktree_status: None,
                staged: true,
                unstaged: false,
                untracked: false,
                conflicted: false,
                state: FileState::Modified,
                flag: "M".into(),
            }
        );
        assert_eq!(st.files[1].path, "src/lib/my retry.ts");
        assert!(st.files[1].staged && st.files[1].unstaged);
        assert_eq!(st.files[2].state, FileState::Deleted);
        assert!(!st.files[2].staged && st.files[2].unstaged);

        assert_eq!(st.files[3].path, "src/new name.ts");
        assert_eq!(st.files[3].orig_path.as_deref(), Some("src/old name.ts"));
        assert_eq!(st.files[3].state, FileState::Renamed);
        assert_eq!(st.files[3].flag, "R");
        assert!(st.files[3].staged && !st.files[3].unstaged);

        assert_eq!(st.files[4].path, "src/copy.ts");
        assert_eq!(st.files[4].orig_path.as_deref(), Some("src/orig.ts"));
        assert_eq!(st.files[4].state, FileState::Copied);

        assert_eq!(st.files[5].path, "src/conflict.ts");
        assert!(st.files[5].conflicted);
        assert!(!st.files[5].staged && !st.files[5].unstaged && !st.files[5].untracked);
        assert_eq!(st.files[5].index_status, Some('U'));
        assert_eq!(st.files[5].worktree_status, Some('U'));
        assert_eq!(st.files[5].state, FileState::Conflicted);
        assert_eq!(st.files[5].flag, "U");

        assert_eq!(st.files[6].path, "tests/new file.test.ts");
        assert!(st.files[6].untracked);
        assert_eq!(st.files[6].state, FileState::Untracked);
        assert_eq!(st.files[6].flag, "?");
    }

    #[test]
    fn parses_status_v2_detached_and_initial_branch() {
        let detached = "# branch.oid deadbeef\0# branch.head (detached)\0";
        let st = parse_status(detached);
        assert_eq!(st.head_oid.as_deref(), Some("deadbeef"));
        assert_eq!(st.branch, None);
        assert_eq!(st.upstream, None);
        assert_eq!(st.ahead, 0);
        assert_eq!(st.behind, 0);
        assert!(st.files.is_empty());

        let initial = "# branch.oid (initial)\0# branch.head main\0? README.md\0";
        let st = parse_status(initial);
        assert_eq!(st.head_oid, None);
        assert_eq!(st.branch.as_deref(), Some("main"));
        assert_eq!(st.files.len(), 1);
    }

    #[test]
    fn parses_multi_hunk_diff_with_renames_adds_deletes_and_no_newline() {
        let sample = "\
diff --git a/src/lib/retry.ts b/src/lib/retry.ts
index 1111111..2222222 100644
--- a/src/lib/retry.ts
+++ b/src/lib/retry.ts
@@ -1,3 +1,4 @@
 // header
-const max = 2;
+const max = 3;
+const base = 500;
 export {};
@@ -10,4 +11,4 @@ function retry() {
   if (attempt > max) {
-    throw err;
+    throw err
\\ No newline at end of file
   }
 }
diff --git a/src/old.ts b/src/new.ts
similarity index 90%
rename from src/old.ts
rename to src/new.ts
index 3333333..4444444 100644
--- a/src/old.ts
+++ b/src/new.ts
@@ -1 +1 @@
-old();
+next();
diff --git a/tests/webhook.test.ts b/tests/webhook.test.ts
new file mode 100644
index 0000000..5555555
--- /dev/null
+++ b/tests/webhook.test.ts
@@ -0,0 +1,2 @@
+it('works', () => {});
+it('retries', () => {});
diff --git a/src/legacy.ts b/src/legacy.ts
deleted file mode 100644
index 6666666..0000000
--- a/src/legacy.ts
+++ /dev/null
@@ -1,2 +0,0 @@
-export const legacy = true;
-export const old = 1;
";

        let files = parse_diff(sample);
        assert_eq!(files.len(), 4);

        let f0 = &files[0];
        assert_eq!(f0.path, "src/lib/retry.ts");
        assert_eq!(f0.old_path, None);
        assert_eq!(f0.status, DiffFileStatus::Modified);
        assert!(!f0.is_binary);
        assert_eq!(f0.added, 3);
        assert_eq!(f0.removed, 2);
        assert_eq!(f0.hunks.len(), 2);

        let h0 = &f0.hunks[0];
        assert_eq!(h0.old_start, 1);
        assert_eq!(h0.old_lines, 3);
        assert_eq!(h0.new_start, 1);
        assert_eq!(h0.new_lines, 4);
        assert_eq!(h0.lines.len(), 5);
        assert_eq!(h0.lines[0].kind, LineKind::Context);
        assert_eq!(h0.lines[0].old_line, Some(1));
        assert_eq!(h0.lines[0].new_line, Some(1));
        assert_eq!(h0.lines[1].kind, LineKind::Del);
        assert_eq!(h0.lines[1].old_line, Some(2));
        assert_eq!(h0.lines[1].new_line, None);
        assert_eq!(h0.lines[2].kind, LineKind::Add);
        assert_eq!(h0.lines[2].old_line, None);
        assert_eq!(h0.lines[2].new_line, Some(2));
        assert_eq!(h0.lines[3].new_line, Some(3));
        assert_eq!(h0.lines[4].old_line, Some(3));
        assert_eq!(h0.lines[4].new_line, Some(4));

        let h1 = &f0.hunks[1];
        assert_eq!(h1.header, "@@ -10,4 +11,4 @@ function retry() {");
        assert_eq!(h1.lines[2].content, "    throw err");
        assert!(h1.lines[2].no_newline);

        let f1 = &files[1];
        assert_eq!(f1.path, "src/new.ts");
        assert_eq!(f1.old_path.as_deref(), Some("src/old.ts"));
        assert_eq!(f1.status, DiffFileStatus::Renamed);
        assert_eq!(f1.added, 1);
        assert_eq!(f1.removed, 1);
        assert_eq!(f1.hunks[0].old_lines, 1);
        assert_eq!(f1.hunks[0].new_lines, 1);

        let f2 = &files[2];
        assert_eq!(f2.path, "tests/webhook.test.ts");
        assert_eq!(f2.old_path, None);
        assert_eq!(f2.status, DiffFileStatus::Added);
        assert_eq!(f2.added, 2);
        assert_eq!(f2.removed, 0);
        assert_eq!(f2.hunks[0].lines[0].old_line, None);
        assert_eq!(f2.hunks[0].lines[0].new_line, Some(1));

        let f3 = &files[3];
        assert_eq!(f3.path, "src/legacy.ts");
        assert_eq!(f3.old_path, None);
        assert_eq!(f3.status, DiffFileStatus::Deleted);
        assert_eq!(f3.added, 0);
        assert_eq!(f3.removed, 2);
        assert_eq!(f3.hunks[0].lines[1].old_line, Some(2));
        assert_eq!(f3.hunks[0].lines[1].new_line, None);
    }

    #[test]
    fn parses_diff_containing_header_like_lines_inside_hunk() {
        let sample = "\
diff --git a/README.md b/README.md
index 1111111..2222222 100644
--- a/README.md
+++ b/README.md
@@ -1,2 +1,2 @@
--- heading
+diff --git a/fake b/fake
 context
";
        let files = parse_diff(sample);
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].removed, 1);
        assert_eq!(files[0].added, 1);
        assert_eq!(files[0].hunks[0].lines[0].content, "-- heading");
        assert_eq!(files[0].hunks[0].lines[1].content, "diff --git a/fake b/fake");
        assert_eq!(files[0].hunks[0].lines[2].content, "context");
    }

    #[test]
    fn parses_binary_diff_and_quoted_paths() {
        let sample = "\
diff --git a/assets/logo.png b/assets/logo.png
index 1234567..89abcdef 100644
Binary files a/assets/logo.png and b/assets/logo.png differ
diff --git a/assets/new.png b/assets/new.png
new file mode 100644
index 0000000..1111111
Binary files /dev/null and b/assets/new.png differ
diff --git \"a/src/przegl\\304\\205d.rs\" \"b/src/przegl\\304\\205d.rs\"
index 1111111..2222222 100644
--- \"a/src/przegl\\304\\205d.rs\"
+++ \"b/src/przegl\\304\\205d.rs\"
@@ -1 +1 @@
-let a = 1;
+let a = 2;
";
        let files = parse_diff(sample);
        assert_eq!(files.len(), 3);

        assert_eq!(files[0].path, "assets/logo.png");
        assert!(files[0].is_binary);
        assert_eq!(files[0].status, DiffFileStatus::Modified);
        assert_eq!(files[0].added, 0);
        assert_eq!(files[0].removed, 0);
        assert!(files[0].hunks.is_empty());

        assert_eq!(files[1].path, "assets/new.png");
        assert!(files[1].is_binary);
        assert_eq!(files[1].status, DiffFileStatus::Added);

        assert_eq!(files[2].path, "src/przegląd.rs");
        assert_eq!(files[2].old_path, None);
        assert!(!files[2].is_binary);
        assert_eq!(files[2].added, 1);
        assert_eq!(files[2].removed, 1);
    }

    #[test]
    fn builds_hunk_patch_and_rejects_invalid_inputs() {
        let hunk = DiffHunk {
            header: "@@ -10,2 +10,2 @@ fn retry()".into(),
            old_start: 10,
            old_lines: 2,
            new_start: 10,
            new_lines: 2,
            lines: vec![
                DiffLine {
                    kind: LineKind::Context,
                    old_line: Some(10),
                    new_line: Some(10),
                    content: "let x = 1;".into(),
                    no_newline: false,
                },
                DiffLine {
                    kind: LineKind::Del,
                    old_line: Some(11),
                    new_line: None,
                    content: "old".into(),
                    no_newline: false,
                },
                DiffLine {
                    kind: LineKind::Add,
                    old_line: None,
                    new_line: Some(11),
                    content: "new".into(),
                    no_newline: true,
                },
            ],
        };
        let patch = build_hunk_patch("src/lib/retry.rs", &hunk).unwrap();
        assert_eq!(
            patch,
            concat!(
                "--- a/src/lib/retry.rs\n",
                "+++ b/src/lib/retry.rs\n",
                "@@ -10,2 +10,2 @@ fn retry()\n",
                " let x = 1;\n",
                "-old\n",
                "+new\n",
                "\\ No newline at end of file\n",
            )
        );

        assert!(build_hunk_patch("../escape.rs", &hunk).is_err());
        assert!(build_hunk_patch("/abs/path.rs", &hunk).is_err());
        let mut bad_count = hunk.clone();
        bad_count.new_lines = 9;
        assert!(build_hunk_patch("src/lib/retry.rs", &bad_count).is_err());
        let mut injected = hunk;
        injected.lines[2].content = "new\n+++ b/evil.rs".into();
        assert!(build_hunk_patch("src/lib/retry.rs", &injected).is_err());
    }

    #[test]
    fn parses_nul_separated_commits() {
        let sample = concat!(
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\0",
            "aaaaaaa\0",
            "Adam\0",
            "adam@example.com\0",
            "2026-12-19T12:00:00+01:00\0",
            "fix(webhook): retry on 429\0",
            "Line 1\nLine 2\n\0",
            "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\0",
            "bbbbbbb\0",
            "Codex\0",
            "codex@example.com\0",
            "2026-12-19T11:30:00+01:00\0",
            "test(webhook): verify attempt limit\0",
            "\0",
        );
        let commits = parse_commits(sample);
        assert_eq!(commits.len(), 2);
        assert_eq!(commits[0].short_hash, "aaaaaaa");
        assert_eq!(commits[0].author_name, "Adam");
        assert_eq!(commits[0].subject, "fix(webhook): retry on 429");
        assert_eq!(commits[0].body, "Line 1\nLine 2");
        assert_eq!(commits[1].short_hash, "bbbbbbb");
        assert_eq!(commits[1].body, "");
        assert!(parse_commits("").is_empty());
    }

    #[test]
    fn parses_gh_prs_and_checks_json_and_classifies_errors() {
        let prs_json = r#"[
          {
            "number": 219,
            "title": "Ponawianie webhooków CRM",
            "headRefName": "feat/webhook-retry",
            "author": { "login": "adam", "name": "Adam", "is_bot": false },
            "isDraft": false,
            "reviewDecision": "",
            "statusCheckRollup": [
              {
                "__typename": "CheckRun",
                "name": "testy",
                "status": "COMPLETED",
                "conclusion": "FAILURE",
                "detailsUrl": "https://github.com/acme/repo/actions/runs/1",
                "workflowName": "CI"
              },
              {
                "__typename": "StatusContext",
                "context": "vercel/preview",
                "state": "SUCCESS",
                "description": "Ready",
                "targetUrl": "https://preview.example.com"
              }
            ],
            "url": "https://github.com/acme/repo/pull/219"
          },
          {
            "number": 220,
            "title": "Draft PR",
            "headRefName": "wip/docs",
            "author": null,
            "isDraft": true,
            "reviewDecision": "REVIEW_REQUIRED",
            "statusCheckRollup": null,
            "url": "https://github.com/acme/repo/pull/220"
          }
        ]"#;

        let prs = parse_prs(prs_json).unwrap();
        assert_eq!(prs.len(), 2);
        assert_eq!(prs[0].number, 219);
        assert_eq!(prs[0].head_ref_name, "feat/webhook-retry");
        assert_eq!(prs[0].author.as_ref().unwrap().login, "adam");
        assert!(!prs[0].author.as_ref().unwrap().is_bot);
        assert_eq!(prs[0].review_decision, None);
        assert_eq!(prs[0].status_check_rollup.len(), 2);
        assert_eq!(
            prs[0].status_check_rollup[0].kind.as_deref(),
            Some("CheckRun")
        );
        assert_eq!(
            prs[0].status_check_rollup[0].conclusion.as_deref(),
            Some("FAILURE")
        );
        assert_eq!(
            prs[0].status_check_rollup[1].context.as_deref(),
            Some("vercel/preview")
        );
        assert!(prs[1].is_draft);
        assert!(prs[1].author.is_none());
        assert_eq!(prs[1].review_decision.as_deref(), Some("REVIEW_REQUIRED"));
        assert!(prs[1].status_check_rollup.is_empty());

        let checks_json = r#"[
          {
            "name": "lint",
            "state": "SUCCESS",
            "bucket": "pass",
            "workflow": "CI",
            "description": "",
            "link": "https://github.com/acme/repo/actions/runs/1/job/1",
            "startedAt": "2026-12-19T12:00:00Z",
            "completedAt": "2026-12-19T12:00:30Z"
          },
          {
            "name": "testy",
            "state": "FAILURE",
            "bucket": "fail",
            "workflow": "CI",
            "description": "1 error",
            "link": "https://github.com/acme/repo/actions/runs/1/job/2",
            "startedAt": "2026-12-19T12:00:00Z",
            "completedAt": "2026-12-19T12:01:00Z"
          }
        ]"#;
        let checks = parse_pr_checks(checks_json).unwrap();
        assert_eq!(checks.len(), 2);
        assert_eq!(checks[0].name, "lint");
        assert_eq!(checks[0].bucket.as_deref(), Some("pass"));
        assert_eq!(checks[1].state, "FAILURE");
        assert_eq!(checks[1].description.as_deref(), Some("1 error"));

        assert!(matches!(
            parse_prs("not json"),
            Err(GhError::InvalidJson(_))
        ));
        assert!(matches!(
            classify_gh_failure("To get started with GitHub CLI, please run: gh auth login"),
            GhError::NotAuthenticated(_)
        ));
        assert!(matches!(
            classify_gh_failure("not logged into any GitHub hosts"),
            GhError::NotAuthenticated(_)
        ));
        assert!(matches!(
            classify_gh_failure("no pull requests found for branch \"main\""),
            GhError::CommandFailed(_)
        ));
        assert!(matches!(
            map_gh_io_error(std::io::Error::from(std::io::ErrorKind::NotFound)),
            GhError::Missing(_)
        ));
    }

    #[test]
    fn a_pr_without_checks_is_an_empty_list_and_real_failures_stay_errors() {
        let none = "no checks reported on the 'docs/fresh-base-worktrees' branch\n";
        assert_eq!(read_pr_checks(Some(1), "", none), Ok(vec![]));
        // Failed and pending checks also exit non-zero, but bring their list.
        let failed = r#"[{"name":"testy","state":"FAILURE","bucket":"fail"}]"#;
        assert_eq!(read_pr_checks(Some(1), failed, "").unwrap().len(), 1);
        assert_eq!(read_pr_checks(Some(8), failed, "").unwrap().len(), 1);
        assert!(matches!(
            read_pr_checks(Some(1), "", "error connecting to api.github.com"),
            Err(GhError::CommandFailed(_))
        ));
        assert!(matches!(
            read_pr_checks(Some(4), "", "run: gh auth login"),
            Err(GhError::NotAuthenticated(_))
        ));
    }

    #[test]
    fn serializes_ui_structs_in_camel_case() {
        let status = parse_status("# branch.oid abc\0# branch.head main\0");
        let val = serde_json::to_value(status).unwrap();
        assert!(val.get("headOid").is_some());

        let err = GhError::NotAuthenticated("login".into());
        let err_val = serde_json::to_value(err).unwrap();
        assert_eq!(err_val["kind"], "notAuthenticated");
        assert_eq!(err_val["message"], "login");
    }

    #[test]
    fn treats_paths_literally_and_rejects_directories() {
        let tmp = tempfile::tempdir().unwrap();
        let d = tmp.path();
        git(d, &["init", "-q", "-b", "main"]).unwrap();
        git(d, &["config", "user.name", "t"]).unwrap();
        git(d, &["config", "user.email", "t@t"]).unwrap();

        std::fs::create_dir_all(d.join("sub")).unwrap();
        std::fs::write(d.join("chat.rs"), "fn a() {}\n").unwrap();
        std::fs::write(d.join("sub/item.rs"), "fn s() {}\n").unwrap();
        git(d, &["add", "--", "chat.rs"]).unwrap();
        git(d, &["add", "--", "sub/item.rs"]).unwrap();
        git(d, &["commit", "-qm", "init"]).unwrap();

        std::fs::write(d.join("chat.rs"), "fn a() { 1; }\n").unwrap();

        assert!(diff(d, false, Some("ch[ae]t.rs")).unwrap().is_empty());
        assert_eq!(diff(d, false, Some("chat.rs")).unwrap().len(), 1);

        assert!(journal::stage(d, "ch[ae]t.rs").is_err());
        let st = status(d).unwrap();
        let chat = st.files.iter().find(|f| f.path == "chat.rs").unwrap();
        assert!(!chat.staged && chat.unstaged);

        journal::stage(d, "chat.rs").unwrap();
        assert!(diff(d, true, Some("ch[ae]t.rs")).unwrap().is_empty());
        let _ = journal::unstage(d, "ch[ae]t.rs");
        let st = status(d).unwrap();
        let chat = st.files.iter().find(|f| f.path == "chat.rs").unwrap();
        assert!(chat.staged);
        journal::unstage(d, "chat.rs").unwrap();

        assert!(journal::discard(d, "ch[ae]t.rs").is_err());
        assert_eq!(
            std::fs::read_to_string(d.join("chat.rs")).unwrap(),
            "fn a() { 1; }\n"
        );

        std::fs::write(d.join("ch[ae]t.rs"), "fn lit() {}\n").unwrap();
        journal::stage(d, "ch[ae]t.rs").unwrap();
        let st = status(d).unwrap();
        assert!(st.files.iter().any(|f| f.path == "ch[ae]t.rs" && f.staged));
        assert!(
            st.files
                .iter()
                .any(|f| f.path == "chat.rs" && !f.staged && f.unstaged)
        );

        let hunk = DiffHunk {
            header: "@@ -1,1 +1,1 @@".into(),
            old_start: 1,
            old_lines: 1,
            new_start: 1,
            new_lines: 1,
            lines: vec![
                DiffLine {
                    kind: LineKind::Del,
                    old_line: Some(1),
                    new_line: None,
                    content: "old".into(),
                    no_newline: false,
                },
                DiffLine {
                    kind: LineKind::Add,
                    old_line: None,
                    new_line: Some(1),
                    content: "new".into(),
                    no_newline: false,
                },
            ],
        };
        for dir_arg in [".", "./", "sub/", "sub/.", "sub"] {
            assert!(diff(d, false, Some(dir_arg)).is_err(), "diff {dir_arg}");
            assert!(
                diff(d, true, Some(dir_arg)).is_err(),
                "diff --cached {dir_arg}"
            );
            assert!(journal::stage(d, dir_arg).is_err(), "stage_path {dir_arg}");
            assert!(journal::unstage(d, dir_arg).is_err(), "unstage_path {dir_arg}");
            assert!(journal::discard(d, dir_arg).is_err(), "discard_path {dir_arg}");
            assert!(journal::stage_selection(d, dir_arg, &hunk, None).is_err(), "stage_hunk {dir_arg}");
        }

        #[cfg(windows)]
        {
            assert!(validate_rel_path("sub\\").is_err());
            assert!(validate_rel_path("sub\\.").is_err());
        }

        std::fs::remove_dir_all(d.join("sub")).unwrap();
        assert!(diff(d, false, Some("sub")).is_err());
        assert!(journal::stage(d, "sub").is_err());
        assert!(journal::unstage(d, "sub").is_err());
        assert!(journal::discard(d, "sub").is_err());

        git(d, &["rm", "--cached", "-q", "--", "sub/item.rs"]).unwrap();
        assert!(diff(d, true, Some("sub")).is_err());
        assert!(journal::unstage(d, "sub").is_err());
        let st = status(d).unwrap();
        assert!(
            st.files
                .iter()
                .any(|f| f.path == "sub/item.rs" && f.staged && f.state == FileState::Deleted)
        );
    }

    #[test]
    fn preserves_crlf_line_endings_in_diff_and_hunk_patch() {
        let sample = concat!(
            "diff --git a/win.txt b/win.txt\n",
            "index 1111111..2222222 100644\n",
            "--- a/win.txt\n",
            "+++ b/win.txt\n",
            "@@ -1,4 +1,4 @@ fn greet()\r\n",
            " line1\r\n",
            " \r\n",
            "-old\r\n",
            "+new\r\n",
            " lf_only\n",
        );
        let files = parse_diff(sample);
        assert_eq!(files.len(), 1);
        let hunk = &files[0].hunks[0];
        assert_eq!(hunk.header, "@@ -1,4 +1,4 @@ fn greet()");
        assert_eq!(hunk.lines.len(), 5);
        assert_eq!(hunk.lines[0].content, "line1\r");
        assert_eq!(hunk.lines[1].content, "\r");
        assert_eq!(hunk.lines[2].content, "old\r");
        assert_eq!(hunk.lines[3].content, "new\r");
        assert_eq!(hunk.lines[4].content, "lf_only");

        let patch = build_hunk_patch("win.txt", hunk).unwrap();
        assert_eq!(
            patch,
            concat!(
                "--- a/win.txt\n",
                "+++ b/win.txt\n",
                "@@ -1,4 +1,4 @@ fn greet()\n",
                " line1\r\n",
                " \r\n",
                "-old\r\n",
                "+new\r\n",
                " lf_only\n",
            )
        );

        let mut bad_crlf = hunk.clone();
        bad_crlf.lines[3].content = "new\r\n+++ b/evil.rs".into();
        assert!(build_hunk_patch("win.txt", &bad_crlf).is_err());
        let mut bad_cr = hunk.clone();
        bad_cr.lines[3].content = "new\r+++ b/evil.rs".into();
        assert!(build_hunk_patch("win.txt", &bad_cr).is_err());
        let mut bad_double_cr = hunk.clone();
        bad_double_cr.lines[3].content = "new\r\r".into();
        assert!(build_hunk_patch("win.txt", &bad_double_cr).is_err());
    }

    #[test]
    fn stages_single_hunk_in_crlf_file_without_losing_crlf() {
        let tmp = tempfile::tempdir().unwrap();
        let d = tmp.path();
        git(d, &["init", "-q", "-b", "main"]).unwrap();
        git(d, &["config", "user.name", "t"]).unwrap();
        git(d, &["config", "user.email", "t@t"]).unwrap();
        git(d, &["config", "core.autocrlf", "false"]).unwrap();

        let base = "one\r\ntwo\r\nthree\r\nfour\r\nfive\r\nsix\r\nseven\r\neight\r\nnine\r\nten\r\n";
        std::fs::write(d.join("win.txt"), base).unwrap();
        git(d, &["add", "--", "win.txt"]).unwrap();
        git(d, &["commit", "-qm", "init"]).unwrap();

        let modified =
            "ONE\r\ntwo\r\nthree\r\nfour\r\nfive\r\nsix\r\nseven\r\neight\r\nnine\r\nTEN\r\n";
        std::fs::write(d.join("win.txt"), modified).unwrap();

        let files = diff(d, false, Some("win.txt")).unwrap();
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].hunks.len(), 2);

        journal::stage_selection(d, "win.txt", &files[0].hunks[0], None).unwrap();
        let expected_index =
            "ONE\r\ntwo\r\nthree\r\nfour\r\nfive\r\nsix\r\nseven\r\neight\r\nnine\r\nten\r\n";
        assert_eq!(git(d, &["show", ":win.txt"]).unwrap(), expected_index);

        let remaining = diff(d, false, Some("win.txt")).unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].hunks.len(), 1);
    }
}
