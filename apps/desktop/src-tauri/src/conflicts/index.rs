//! Lightweight per-repository dirty-file index (`<runtime_dir>/conflicts/<repo-hash>.json`).
//!
//! Enables O(1) conflict lookup by normalized relative path without scanning the whole repo
//! or invoking `git` on every tool call.

use crate::chat::changes::FileChange;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct SessionTouch {
    pub session_id: String,
    pub session_name: String,
    pub agent: String,
    pub worktree_path: String,
    /// Inclusive 1-based line ranges `(start, end)` touched in this file. Empty means whole file.
    pub ranges: Vec<(u32, u32)>,
    /// Short content/change fingerprint so a new edit by the other session re-triggers once.
    pub content_hash: String,
    pub updated_at: u64,
}

#[derive(Serialize, Deserialize, Default, Clone, Debug)]
pub struct RepoIndex {
    pub repo_key: String,
    /// Map from normalized relative path (case-folded on macOS/Windows) -> touches from open sessions.
    pub files: BTreeMap<String, Vec<SessionTouch>>,
}

/// FNV-1a 64-bit hash for stable, dependency-free repo keys and content fingerprints.
pub fn fnv1a_hex(input: &str) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for b in input.as_bytes() {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}

/// Normalize a relative path inside a worktree.
/// - Converts `\` to `/`
/// - Rejects UNC paths (`\\server\...`), absolute paths, and `..` traversal
/// - Case-folds on macOS and Windows (case-insensitive filesystems), preserves case on Linux.
pub fn normalize_rel_path(path: &str, case_insensitive: bool) -> Option<String> {
    if path.starts_with("\\\\") || path.starts_with("//") {
        return None;
    }
    let replaced = path.replace('\\', "/");
    let mut parts: Vec<&str> = Vec::new();
    for seg in replaced.split('/') {
        match seg {
            "" | "." => continue,
            ".." => return None,
            other => parts.push(other),
        }
    }
    if parts.is_empty() {
        return None;
    }
    let joined = parts.join("/");
    if case_insensitive {
        Some(joined.to_ascii_lowercase())
    } else {
        Some(joined)
    }
}

pub fn platform_case_insensitive() -> bool {
    cfg!(any(target_os = "macos", target_os = "windows"))
}

/// Normalize a Desk session/chat identifier so `seschat:<slug>`, `tile:<slug>`, and `<slug>`
/// all refer to the same logical session across chat events, hooks, and session-close cleanup.
pub fn canonical_session_id(id: &str) -> &str {
    id.strip_prefix("seschat:")
        .or_else(|| id.strip_prefix("tile:"))
        .unwrap_or(id)
}

/// Canonicalize a worktree path best-effort for stable cross-call comparison (e.g. macOS `/var` vs `/private/var`).
pub fn canonical_path_str(path: &Path) -> String {
    std::fs::canonicalize(path)
        .unwrap_or_else(|_| path.to_path_buf())
        .display()
        .to_string()
}

/// Resolve a tool file path against `worktree_root` safely:
/// - Rejects UNC paths (`\\server\...`) without touching the filesystem
/// - Rejects paths or symlinks escaping `worktree_root`
/// - Returns `(normalized_lookup_key, display_relative_path)` inside `worktree_root`.
pub fn resolve_worktree_paths(worktree_root: &Path, raw_path: &str) -> Option<(String, String)> {
    if raw_path.starts_with("\\\\") || raw_path.starts_with("//") {
        return None;
    }
    let candidate = Path::new(raw_path);
    let rel_buf: PathBuf = if candidate.is_absolute() {
        if let Ok(r) = candidate.strip_prefix(worktree_root) {
            r.to_path_buf()
        } else {
            let canon_root = std::fs::canonicalize(worktree_root).ok()?;
            let canon_cand = std::fs::canonicalize(candidate).ok()?;
            canon_cand.strip_prefix(&canon_root).ok()?.to_path_buf()
        }
    } else {
        // Reject parent traversal before touching filesystem
        if candidate.components().any(|c| matches!(c, Component::ParentDir)) {
            return None;
        }
        candidate.to_path_buf()
    };
    let joined = worktree_root.join(&rel_buf);
    // If the file or its parent exists, verify canonical path stays within worktree_root
    if let Ok(canon_root) = std::fs::canonicalize(worktree_root) {
        if let Ok(canon_target) = std::fs::canonicalize(&joined) {
            if !canon_target.starts_with(&canon_root) {
                return None;
            }
        } else if let Some(parent) = joined.parent()
            && let Ok(canon_parent) = std::fs::canonicalize(parent)
            && !canon_parent.starts_with(&canon_root)
        {
            return None;
        }
    }
    let rel_lossy = rel_buf.to_string_lossy();
    let display = normalize_rel_path(&rel_lossy, false)?;
    let norm = normalize_rel_path(&rel_lossy, platform_case_insensitive())?;
    Some((norm, display))
}

/// Resolve a tool file path against `worktree_root` and return its normalized lookup key.
pub fn resolve_worktree_rel_path(worktree_root: &Path, raw_path: &str) -> Option<String> {
    resolve_worktree_paths(worktree_root, raw_path).map(|(norm, _)| norm)
}

/// Check if two lists of inclusive line ranges overlap.
/// An empty list represents "whole file" and overlaps with anything.
pub fn ranges_overlap(a: &[(u32, u32)], b: &[(u32, u32)]) -> bool {
    if a.is_empty() || b.is_empty() {
        return true;
    }
    for &(a_start, a_end) in a {
        for &(b_start, b_end) in b {
            if a_start <= b_end && b_start <= a_end {
                return true;
            }
        }
    }
    false
}

/// Extract touched line ranges from a `FileChange`.
pub fn ranges_from_change(change: &FileChange) -> Vec<(u32, u32)> {
    let mut ranges = Vec::new();
    for hunk in &change.hunks {
        let start = if hunk.old > 0 { hunk.old as u32 } else { hunk.new.max(1) as u32 };
        let span = hunk.lines.len().max(1) as u32;
        ranges.push((start, start.saturating_add(span.saturating_sub(1))));
    }
    ranges
}

pub fn index_path(runtime: &Path, repo_key: &str) -> PathBuf {
    runtime
        .join("conflicts")
        .join(format!("{}.json", fnv1a_hex(repo_key)))
}

/// Atomic write (`tmp` + `rename`) with short retry on Windows for AV/indexer file locks.
pub fn atomic_write(path: &Path, text: &str) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
    std::fs::write(&tmp, text)?;
    #[cfg(windows)]
    {
        for attempt in 0..3 {
            match std::fs::rename(&tmp, path) {
                Ok(()) => return Ok(()),
                Err(_) if attempt < 2 => {
                    std::thread::sleep(std::time::Duration::from_millis(10));
                }
                Err(e) => {
                    let _ = std::fs::remove_file(&tmp);
                    return Err(e);
                }
            }
        }
    }
    #[cfg(not(windows))]
    {
        std::fs::rename(&tmp, path)?;
    }
    Ok(())
}

pub fn load_index(runtime: &Path, repo_key: &str) -> RepoIndex {
    let path = index_path(runtime, repo_key);
    std::fs::read_to_string(&path)
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_else(|| RepoIndex {
            repo_key: repo_key.to_string(),
            files: BTreeMap::new(),
        })
}

pub fn save_index(runtime: &Path, index: &RepoIndex) -> std::io::Result<()> {
    let path = index_path(runtime, &index.repo_key);
    atomic_write(&path, &serde_json::to_string(index).unwrap_or_default())
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Update the per-repo index from `chat::changes::FileChange` events (zero git cost).
/// Returns any overlapping touches from OTHER open sessions, using clean project-relative paths.
pub fn record_changes_and_find_overlaps(
    runtime: &Path,
    repo_key: &str,
    worktree_root: &Path,
    session_id: &str,
    session_name: &str,
    agent: &str,
    changes: &[FileChange],
) -> Vec<(String, Vec<(u32, u32)>, SessionTouch)> {
    if changes.is_empty() || !worktree_root.is_dir() {
        return Vec::new();
    }
    let mut index = load_index(runtime, repo_key);
    let mut overlaps = Vec::new();
    let ts = now_secs();
    let wt_str = canonical_path_str(worktree_root);
    let self_canon = canonical_session_id(session_id);

    for change in changes {
        let Some((rel, display_rel)) = resolve_worktree_paths(worktree_root, &change.path) else {
            continue;
        };
        let ranges = ranges_from_change(change);
        let fingerprint = fnv1a_hex(&format!(
            "{}:{}:{}:{:?}",
            rel, change.added, change.removed, ranges
        ));

        let entry = index.files.entry(rel.clone()).or_default();
        // Drop touches belonging to deleted/removed worktrees right away
        entry.retain(|t| Path::new(&t.worktree_path).is_dir());

        // Check overlaps with other sessions before updating our own entry
        for other in entry.iter() {
            if canonical_session_id(&other.session_id) == self_canon {
                continue;
            }
            let other_wt = canonical_path_str(Path::new(&other.worktree_path));
            if other.worktree_path == wt_str || other_wt == wt_str {
                continue;
            }
            if ranges_overlap(&ranges, &other.ranges) {
                overlaps.push((display_rel.clone(), ranges.clone(), other.clone()));
            }
        }

        // Upsert our session's touch
        entry.retain(|t| {
            canonical_session_id(&t.session_id) != self_canon && t.worktree_path != wt_str
        });
        entry.push(SessionTouch {
            session_id: session_id.to_string(),
            session_name: session_name.to_string(),
            agent: agent.to_string(),
            worktree_path: wt_str.clone(),
            ranges,
            content_hash: fingerprint,
            updated_at: ts,
        });
    }

    index.files.retain(|_, touches| !touches.is_empty());
    let _ = save_index(runtime, &index);
    overlaps.sort_by(|a, b| b.2.updated_at.cmp(&a.2.updated_at));
    overlaps
}

/// Fast O(1) lookup used by the `PreToolUse` hook.
pub fn find_overlaps_for_file(
    runtime: &Path,
    repo_key: &str,
    worktree_root: &Path,
    session_id: &str,
    rel_path: &str,
    target_ranges: &[(u32, u32)],
) -> Vec<SessionTouch> {
    let index = load_index(runtime, repo_key);
    let Some(touches) = index.files.get(rel_path) else {
        return Vec::new();
    };
    let wt_str = canonical_path_str(worktree_root);
    let self_canon = canonical_session_id(session_id);
    let mut found: Vec<SessionTouch> = touches
        .iter()
        .filter(|other| {
            if canonical_session_id(&other.session_id) == self_canon {
                return false;
            }
            if !Path::new(&other.worktree_path).is_dir() {
                return false;
            }
            let other_wt = canonical_path_str(Path::new(&other.worktree_path));
            if other.worktree_path == wt_str || other_wt == wt_str {
                return false;
            }
            ranges_overlap(target_ranges, &other.ranges)
        })
        .cloned()
        .collect();
    found.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    found
}

/// Remove a single stale touch (e.g. when `git status` confirms the file is already committed/clean).
pub fn prune_touch(runtime: &Path, repo_key: &str, norm_rel: &str, other_session_id: &str) {
    let mut index = load_index(runtime, repo_key);
    let target = canonical_session_id(other_session_id);
    let (changed, is_empty) = {
        let Some(touches) = index.files.get_mut(norm_rel) else {
            return;
        };
        let before = touches.len();
        touches.retain(|t| canonical_session_id(&t.session_id) != target);
        (touches.len() != before, touches.is_empty())
    };
    if changed {
        if is_empty {
            index.files.remove(norm_rel);
        }
        let _ = save_index(runtime, &index);
    }
}

/// Remove all index touches belonging to a closed/deleted session across every repo index.
pub fn remove_session(runtime: &Path, session_id: &str) {
    let dir = runtime.join("conflicts");
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return;
    };
    let target = canonical_session_id(session_id);
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        if path
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.starts_with("seen-"))
        {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(&path) else {
            continue;
        };
        let Ok(mut index) = serde_json::from_str::<RepoIndex>(&text) else {
            continue;
        };
        let mut changed = false;
        for touches in index.files.values_mut() {
            let before = touches.len();
            touches.retain(|t| canonical_session_id(&t.session_id) != target);
            if touches.len() != before {
                changed = true;
            }
        }
        if changed {
            index.files.retain(|_, touches| !touches.is_empty());
            let _ = atomic_write(&path, &serde_json::to_string(&index).unwrap_or_default());
        }
    }
}

/// Remove all index touches belonging to a removed/deleted worktree directory across every repo index.
pub fn remove_worktree(runtime: &Path, worktree_path: &Path) {
    let dir = runtime.join("conflicts");
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return;
    };
    let raw_str = worktree_path.display().to_string();
    let canon_str = canonical_path_str(worktree_path);
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        if path
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.starts_with("seen-"))
        {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(&path) else {
            continue;
        };
        let Ok(mut index) = serde_json::from_str::<RepoIndex>(&text) else {
            continue;
        };
        let mut changed = false;
        for touches in index.files.values_mut() {
            let before = touches.len();
            touches.retain(|t| {
                t.worktree_path != raw_str
                    && t.worktree_path != canon_str
                    && canonical_path_str(Path::new(&t.worktree_path)) != canon_str
            });
            if touches.len() != before {
                changed = true;
            }
        }
        if changed {
            index.files.retain(|_, touches| !touches.is_empty());
            let _ = atomic_write(&path, &serde_json::to_string(&index).unwrap_or_default());
        }
    }
}
