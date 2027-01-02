//! Automatic reconciliation of `plan.json` items against shipped production releases.
//!
//! Only closes `open` items when there is high-confidence evidence that they shipped:
//! 1. Explicit version reference (`Desk X.Y.Z:` / `Desk vX.Y.Z:` / line-start `vX.Y.Z:`)
//!    whose semver is `<=` the latest published stable release tag `vA.B.C`.
//! 2. Explicit plan item ID (`plan-...`) present in shipped commits (`main`/`master`/latest tag),
//!    `CHANGELOG.md`, or shipped `apps/desktop/src/whats-new/*.json`.
//! 3. Explicit `commit: <sha>` or `branch: <name>` (or `wf/<group>/<name>`) referenced in the
//!    item that is already an ancestor of the latest release tag or `main`/`master`
//!    (`git merge-base --is-ancestor`).
//!
//! Never closes an item based on loose keyword matching.

use super::{PlanItem, load_plan_items, now_ms, save_plan_items};
use crate::orchestrator;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

const CACHE_TTL: Duration = Duration::from_secs(30);
const MAX_COMMITS_TO_SCAN: usize = 200;
const MAX_CHANGELOG_BYTES: u64 = 2 * 1024 * 1024;

static RECONCILE_CACHE: OnceLock<Mutex<HashMap<PathBuf, Instant>>> = OnceLock::new();

fn cache() -> &'static Mutex<HashMap<PathBuf, Instant>> {
    RECONCILE_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct SemVer {
    major: u64,
    minor: u64,
    patch: u64,
}

impl SemVer {
    fn parse(raw: &str) -> Option<Self> {
        let s = raw.trim().strip_prefix('v').or_else(|| raw.trim().strip_prefix('V')).unwrap_or(raw.trim());
        // Ignore prerelease tags (e.g. 2.0.30-rc.1) so unstable tags are not treated as prod releases.
        if s.contains('-') || s.contains('+') {
            return None;
        }
        let mut parts = s.split('.');
        let major = parts.next()?.parse::<u64>().ok()?;
        let minor = parts.next()?.parse::<u64>().ok()?;
        let patch = parts.next()?.parse::<u64>().ok()?;
        if parts.next().is_some() {
            return None;
        }
        Some(Self { major, minor, patch })
    }
}

#[derive(Debug, Clone)]
struct ShippedMatch {
    shipped_version: Option<String>,
    shipped_commit: Option<String>,
    done_reason: String,
}

#[derive(Debug, Default)]
struct ReleaseSignals {
    latest_tag: Option<(SemVer, String)>,
    prod_refs: Vec<String>,
    /// `plan-...` -> (short_commit_sha_if_any, source_label)
    shipped_plan_ids: HashMap<String, (Option<String>, String)>,
}

fn git_output(project_path: &Path, args: &[&str]) -> Option<String> {
    let out = crate::background::command("git")
        .arg("-C")
        .arg(project_path)
        .args(args)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&out.stdout).into_owned())
}

fn git_success(project_path: &Path, args: &[&str]) -> bool {
    crate::background::command("git")
        .arg("-C")
        .arg(project_path)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

fn latest_release_tag(project_path: &Path) -> Option<(SemVer, String)> {
    let raw = git_output(project_path, &["tag", "--list", "--sort=-v:refname"])?;
    let mut best: Option<(SemVer, String)> = None;
    for line in raw.lines() {
        let tag = line.trim();
        if tag.is_empty() || !(tag.starts_with('v') || tag.starts_with('V')) {
            continue;
        }
        let Some(ver) = SemVer::parse(tag) else {
            continue;
        };
        if best.as_ref().is_none_or(|(cur, _)| ver > *cur) {
            best = Some((ver, tag.to_string()));
        }
    }
    best
}

fn resolve_prod_refs(project_path: &Path, latest_tag: Option<&str>) -> Vec<String> {
    let mut refs = Vec::new();
    let mut seen = HashSet::new();
    let mut push_if_valid = |r: &str| {
        if seen.insert(r.to_string()) && git_success(project_path, &["rev-parse", "--verify", "--quiet", r]) {
            refs.push(r.to_string());
        }
    };
    if let Some(tag) = latest_tag {
        push_if_valid(tag);
    }
    for candidate in ["refs/heads/main", "refs/heads/master", "refs/remotes/origin/main", "refs/remotes/origin/master"] {
        if git_success(project_path, &["rev-parse", "--verify", "--quiet", candidate]) {
            let short = candidate
                .strip_prefix("refs/heads/")
                .or_else(|| candidate.strip_prefix("refs/remotes/"))
                .unwrap_or(candidate);
            push_if_valid(short);
        }
    }
    refs
}

fn is_plan_id_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'-' || b == b'_'
}

fn extract_plan_ids(text: &str) -> Vec<String> {
    let bytes = text.as_bytes();
    let needle = b"plan-";
    let mut out = Vec::new();
    let mut i = 0;
    while i + needle.len() < bytes.len() {
        if bytes[i..].starts_with(needle) {
            let prev_ok = i == 0 || !is_plan_id_char(bytes[i - 1]);
            if prev_ok {
                let start = i;
                let mut end = i + needle.len();
                while end < bytes.len() && is_plan_id_char(bytes[end]) {
                    end += 1;
                }
                let token = &text[start..end];
                // Require at least 3 chars after "plan-" and at least one digit so prose like "plan-based" is skipped.
                let suffix = &token[needle.len()..];
                if suffix.len() >= 3 && suffix.bytes().any(|b| b.is_ascii_digit()) {
                    out.push(token.to_string());
                }
                i = end;
                continue;
            }
        }
        i += 1;
    }
    out
}

fn collect_shipped_plan_ids_from_git(
    project_path: &Path,
    prod_refs: &[String],
    out: &mut HashMap<String, (Option<String>, String)>,
) {
    let limit = MAX_COMMITS_TO_SCAN.to_string();
    for r in prod_refs {
        let Some(log) = git_output(
            project_path,
            &["log", r, "-n", &limit, "--format=%h%x1f%B%x1e"],
        ) else {
            continue;
        };
        for record in log.split('\x1e') {
            let record = record.trim();
            if record.is_empty() {
                continue;
            }
            let Some((sha, msg)) = record.split_once('\x1f') else {
                continue;
            };
            let sha = sha.trim();
            if sha.is_empty() {
                continue;
            }
            for id in extract_plan_ids(msg) {
                out.entry(id).or_insert_with(|| (Some(sha.to_string()), r.clone()));
            }
        }
    }
}

fn collect_shipped_plan_ids_from_files(
    project_path: &Path,
    latest_tag: Option<(SemVer, &str)>,
    out: &mut HashMap<String, (Option<String>, String)>,
) {
    let changelog = project_path.join("CHANGELOG.md");
    if let Ok(meta) = std::fs::metadata(&changelog)
        && meta.len() <= MAX_CHANGELOG_BYTES
        && let Ok(text) = std::fs::read_to_string(&changelog)
    {
        for id in extract_plan_ids(&text) {
            out.entry(id)
                .or_insert_with(|| (None, "CHANGELOG.md".to_string()));
        }
    }

    let whats_new_dir = project_path.join("apps/desktop/src/whats-new");
    let Ok(entries) = std::fs::read_dir(&whats_new_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let Some(ver) = SemVer::parse(stem) else {
            continue;
        };
        // Only treat whats-new files for versions already released (<= latest_tag).
        if let Some((tag_ver, _)) = latest_tag
            && ver > tag_ver
        {
            continue;
        }
        if let Ok(text) = std::fs::read_to_string(&path) {
            let label = format!("whats-new/{stem}.json");
            for id in extract_plan_ids(&text) {
                out.entry(id).or_insert_with(|| (None, label.clone()));
            }
        }
    }
}

fn collect_release_signals(project_path: &Path) -> ReleaseSignals {
    if !project_path.exists() {
        return ReleaseSignals::default();
    }
    let latest_tag = latest_release_tag(project_path);
    let prod_refs = resolve_prod_refs(project_path, latest_tag.as_ref().map(|(_, t)| t.as_str()));
    let mut shipped_plan_ids = HashMap::new();
    collect_shipped_plan_ids_from_git(project_path, &prod_refs, &mut shipped_plan_ids);
    collect_shipped_plan_ids_from_files(
        project_path,
        latest_tag.as_ref().map(|(v, t)| (*v, t.as_str())),
        &mut shipped_plan_ids,
    );
    ReleaseSignals {
        latest_tag,
        prod_refs,
        shipped_plan_ids,
    }
}

/// Extract explicit product version references like `Desk 2.0.7:`, `Desk v2.0.7`, or line-start `v2.0.7:`.
/// Returns the highest referenced version so an item mentioning a future version is never closed early.
fn extract_explicit_version(title: &str, notes: &str) -> Option<SemVer> {
    let mut max_ver: Option<SemVer> = None;
    let mut consider = |ver: SemVer| {
        if max_ver.is_none_or(|cur| ver > cur) {
            max_ver = Some(ver);
        }
    };

    for text in [title, notes] {
        // 1. "Desk X.Y.Z" or "Desk vX.Y.Z" (case-insensitive word boundary before "desk").
        let lower = text.to_ascii_lowercase();
        let bytes = lower.as_bytes();
        let mut i = 0;
        while i + 5 < bytes.len() {
            if bytes[i..].starts_with(b"desk") {
                let prev_ok = i == 0 || !bytes[i - 1].is_ascii_alphanumeric();
                let next_ws = bytes.get(i + 4).is_some_and(|b| b.is_ascii_whitespace());
                if prev_ok && next_ws {
                    let mut j = i + 4;
                    while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                        j += 1;
                    }
                    if bytes.get(j) == Some(&b'v') {
                        j += 1;
                    }
                    let start = j;
                    while j < bytes.len() && (bytes[j].is_ascii_digit() || bytes[j] == b'.') {
                        j += 1;
                    }
                    let boundary_ok = bytes
                        .get(j)
                        .is_none_or(|b| !b.is_ascii_alphanumeric() && *b != b'-' && *b != b'+');
                    if boundary_ok && let Some(ver) = SemVer::parse(&text[start..j]) {
                        consider(ver);
                    }
                    i = j;
                    continue;
                }
            }
            i += 1;
        }

        // 2. Line-start "vX.Y.Z:" (e.g. "v2.0.29: fix ...").
        for line in text.lines() {
            let trimmed = line.trim_start();
            if let Some(rest) = trimmed.strip_prefix('v').or_else(|| trimmed.strip_prefix('V'))
                && let Some((ver_part, _)) = rest.split_once(':')
                && let Some(ver) = SemVer::parse(ver_part)
            {
                consider(ver);
            }
        }
    }

    max_ver
}

/// Extract explicit commit SHAs (`commit: <sha>`, `sha: <sha>`) and branch names
/// (`branch: <name>`, `gałąź: <name>`, `wf/<group>/<name>`) from item text.
fn extract_git_refs(title: &str, notes: &str) -> (Vec<String>, Vec<String>) {
    let mut commits = Vec::new();
    let mut branches = Vec::new();

    let push_unique = |list: &mut Vec<String>, val: String| {
        if !list.contains(&val) {
            list.push(val);
        }
    };

    for text in [title, notes] {
        for line in text.lines() {
            let trimmed = line.trim();
            let lower = trimmed.to_ascii_lowercase();
            for prefix in ["commit:", "sha:"] {
                if let Some(pos) = lower.find(prefix) {
                    let rest = trimmed[pos + prefix.len()..].trim_start();
                    let tok: String = rest
                        .chars()
                        .take_while(|c| c.is_ascii_hexdigit())
                        .collect();
                    if (7..=40).contains(&tok.len()) {
                        push_unique(&mut commits, tok);
                    }
                }
            }
            for prefix in ["branch:", "gałąź:", "galaz:"] {
                if let Some(pos) = lower.find(prefix) {
                    let rest = trimmed[pos + prefix.len()..].trim_start();
                    let tok: String = rest
                        .chars()
                        .take_while(|c| {
                            c.is_ascii_alphanumeric() || matches!(c, '/' | '-' | '_' | '.')
                        })
                        .collect();
                    let tok = tok.trim_end_matches('.').to_string();
                    if !tok.is_empty()
                        && !matches!(tok.as_str(), "main" | "master" | "HEAD")
                    {
                        push_unique(&mut branches, tok);
                    }
                }
            }
        }

        // Also detect explicit Desk worktree branch names (`wf/<group>/<name>`).
        let bytes = text.as_bytes();
        let mut i = 0;
        while i + 3 < bytes.len() {
            if bytes[i..].starts_with(b"wf/") {
                let prev_ok = i == 0
                    || !(bytes[i - 1].is_ascii_alphanumeric()
                        || matches!(bytes[i - 1], b'/' | b'-' | b'_'));
                if prev_ok {
                    let start = i;
                    let mut end = i + 3;
                    while end < bytes.len()
                        && (bytes[end].is_ascii_alphanumeric()
                            || matches!(bytes[end], b'/' | b'-' | b'_' | b'.'))
                    {
                        end += 1;
                    }
                    let tok = text[start..end].trim_end_matches('.');
                    if tok.matches('/').count() >= 2 && tok.len() >= 5 {
                        push_unique(&mut branches, tok.to_string());
                    }
                    i = end;
                    continue;
                }
            }
            i += 1;
        }
    }

    (commits, branches)
}

fn check_ancestor(project_path: &Path, candidate: &str, prod_refs: &[String]) -> Option<(String, String)> {
    let resolved = git_output(project_path, &["rev-parse", "--verify", "--quiet", candidate])?;
    let full_sha = resolved.trim();
    if full_sha.is_empty() {
        return None;
    }
    let short_sha = full_sha.chars().take(12).collect::<String>();
    for prod_ref in prod_refs {
        if git_success(project_path, &["merge-base", "--is-ancestor", full_sha, prod_ref]) {
            return Some((short_sha, prod_ref.clone()));
        }
    }
    None
}

fn match_shipped_item(
    project_path: &Path,
    item: &PlanItem,
    signals: &ReleaseSignals,
) -> Option<ShippedMatch> {
    let latest_tag_name = signals.latest_tag.as_ref().map(|(_, t)| t.clone());

    // 1. Explicit plan ID in shipped commits / CHANGELOG / whats-new.
    if let Some((commit, source)) = signals.shipped_plan_ids.get(&item.id) {
        let done_reason = match commit {
            Some(sha) => format!("wydane w {source} (commit {sha})"),
            None => format!("wydane ({source})"),
        };
        return Some(ShippedMatch {
            shipped_version: latest_tag_name,
            shipped_commit: commit.clone(),
            done_reason,
        });
    }

    // 2. Explicit version prefix <= latest stable release tag (e.g. "Desk 2.0.7:" <= v2.0.29).
    if let Some((latest_ver, tag_name)) = &signals.latest_tag
        && let Some(item_ver) = extract_explicit_version(&item.title, &item.notes)
        && item_ver <= *latest_ver
    {
        return Some(ShippedMatch {
            shipped_version: Some(tag_name.clone()),
            shipped_commit: None,
            done_reason: format!("wydane w {tag_name}"),
        });
    }

    // 3. Explicit commit or branch already merged into latest prod tag / main / master.
    if !signals.prod_refs.is_empty() {
        let (commits, branches) = extract_git_refs(&item.title, &item.notes);
        for sha in commits {
            if let Some((short_sha, prod_ref)) = check_ancestor(project_path, &sha, &signals.prod_refs) {
                return Some(ShippedMatch {
                    shipped_version: latest_tag_name,
                    shipped_commit: Some(short_sha),
                    done_reason: format!("wydane w {prod_ref} (commit {sha})"),
                });
            }
        }
        for branch in branches {
            if let Some((short_sha, prod_ref)) = check_ancestor(project_path, &branch, &signals.prod_refs) {
                return Some(ShippedMatch {
                    shipped_version: latest_tag_name,
                    shipped_commit: Some(short_sha),
                    done_reason: format!("scalone w {prod_ref} ({branch})"),
                });
            }
        }
    }

    None
}

fn normalized_project(path: &Path) -> String {
    let raw = path.to_string_lossy();
    orchestrator::normalize_project(&raw).unwrap_or_else(|_| raw.into_owned())
}

fn item_belongs_to(item: &PlanItem, norm_project: &str) -> bool {
    let item_norm = orchestrator::normalize_project(&item.project_path)
        .unwrap_or_else(|_| item.project_path.clone());
    item_norm == norm_project
}

/// Inspect `project_path` for shipped releases and mark matching `open` items in `plan.json` as `done`.
/// Returns the number of items closed.
pub(crate) fn reconcile_shipped_plan_items(support: &Path, project_path: &Path) -> Result<usize, String> {
    reconcile_inner(None, support, project_path)
}

/// Same as `reconcile_shipped_plan_items`, synchronizing `plan.json` writes with `fs_lock`
/// while keeping git/filesystem inspection outside the lock.
pub(crate) fn reconcile_shipped_plan_items_locked(
    fs_lock: &Mutex<()>,
    support: &Path,
    project_path: &Path,
) -> Result<usize, String> {
    reconcile_inner(Some(fs_lock), support, project_path)
}

/// Cached variant for lightweight calls from `read_plan` / `plan_items`.
pub(crate) fn reconcile_shipped_plan_items_cached(
    fs_lock: &Mutex<()>,
    support: &Path,
    project_path: &Path,
) -> usize {
    let key = PathBuf::from(normalized_project(project_path));
    {
        let mut map = cache().lock().unwrap_or_else(|e| e.into_inner());
        let now = Instant::now();
        if map.get(&key).is_some_and(|at| now.duration_since(*at) < CACHE_TTL) {
            return 0;
        }
        map.insert(key, now);
    }
    reconcile_shipped_plan_items_locked(fs_lock, support, project_path).unwrap_or(0)
}

pub(crate) fn invalidate_cache(project_path: &Path) {
    let key = PathBuf::from(normalized_project(project_path));
    cache().lock().unwrap_or_else(|e| e.into_inner()).remove(&key);
}

fn reconcile_inner(
    fs_lock: Option<&Mutex<()>>,
    support: &Path,
    project_path: &Path,
) -> Result<usize, String> {
    let norm_project = normalized_project(project_path);

    // Quick snapshot: if there are no open items for this project, skip all git work.
    let open_candidates: Vec<PlanItem> = {
        let _guard = fs_lock.map(|m| m.lock().unwrap_or_else(|e| e.into_inner()));
        load_plan_items(support)
            .into_iter()
            .filter(|i| i.status == "open" && item_belongs_to(i, &norm_project))
            .collect()
    };
    if open_candidates.is_empty() {
        return Ok(0);
    }

    let signals = collect_release_signals(project_path);
    if signals.latest_tag.is_none() && signals.prod_refs.is_empty() && signals.shipped_plan_ids.is_empty() {
        return Ok(0);
    }

    let mut matches: BTreeMap<String, ShippedMatch> = BTreeMap::new();
    for item in &open_candidates {
        if let Some(m) = match_shipped_item(project_path, item, &signals) {
            matches.insert(item.id.clone(), m);
        }
    }
    if matches.is_empty() {
        return Ok(0);
    }

    let _guard = fs_lock.map(|m| m.lock().unwrap_or_else(|e| e.into_inner()));
    let mut items = load_plan_items(support);
    let now = u64::try_from(now_ms()).unwrap_or(0);
    let mut closed = 0usize;
    for item in &mut items {
        if item.status != "open" || !item_belongs_to(item, &norm_project) {
            continue;
        }
        if let Some(m) = matches.get(&item.id) {
            item.status = "done".into();
            item.done_at_ms = Some(now);
            item.shipped_version = m.shipped_version.clone();
            item.shipped_commit = m.shipped_commit.clone();
            item.done_reason = Some(m.done_reason.clone());
            closed += 1;
        }
    }
    if closed > 0 {
        save_plan_items(support, &items)?;
    }
    Ok(closed)
}
