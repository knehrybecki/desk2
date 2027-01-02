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

/// Resolve a tool file path against `worktree_root` safely:
/// - Rejects UNC paths (`\\server\...`) without touching the filesystem
/// - Rejects paths or symlinks escaping `worktree_root`
/// - Returns the normalized relative path inside `worktree_root`.
pub fn resolve_worktree_rel_path(worktree_root: &Path, raw_path: &str) -> Option<String> {
    if raw_path.starts_with("\\\\") || raw_path.starts_with("//") {
        return None;
    }
    let candidate = Path::new(raw_path);
    let rel = if candidate.is_absolute() {
        candidate.strip_prefix(worktree_root).ok()?
    } else {
        // Reject parent traversal before touching filesystem
        if candidate.components().any(|c| matches!(c, Component::ParentDir)) {
            return None;
        }
        candidate
    };
    let joined = worktree_root.join(rel);
    // If the file or its parent exists, verify canonical path stays within worktree_root
    if let Ok(canon_root) = std::fs::canonicalize(worktree_root) {
        if let Ok(canon_target) = std::fs::canonicalize(&joined) {
            if !canon_target.starts_with(&canon_root) {
                return None;
            }
        } else if let Some(parent) = joined.parent() {
            if let Ok(canon_parent) = std::fs::canonicalize(parent) {
                if !canon_parent.starts_with(&canon_root) {
                    return None;
                }
            }
        }
    }
    normalize_rel_path(&rel.to_string_lossy(), platform_case_insensitive())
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
/// Returns any overlapping touches from OTHER open sessions.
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
    let wt_str = worktree_root.display().to_string();

    for change in changes {
        let Some(rel) = resolve_worktree_rel_path(worktree_root, &change.path) else {
            continue;
        };
        let ranges = ranges_from_change(change);
        let fingerprint = fnv1a_hex(&format!(
            "{}:{}:{}:{:?}",
            change.path, change.added, change.removed, ranges
        ));

        let entry = index.files.entry(rel.clone()).or_default();
        // Check overlaps with other sessions before updating our own entry
        for other in entry.iter() {
            if other.session_id == session_id || other.worktree_path == wt_str {
                continue;
            }
            // Skip detached worktree volumes gracefully
            if !Path::new(&other.worktree_path).is_dir() {
                continue;
            }
            if ranges_overlap(&ranges, &other.ranges) {
                overlaps.push((change.path.clone(), ranges.clone(), other.clone()));
            }
        }

        // Upsert our session's touch
        entry.retain(|t| t.session_id != session_id);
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

    let _ = save_index(runtime, &index);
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
    let wt_str = worktree_root.display().to_string();
    touches
        .iter()
        .filter(|other| {
            other.session_id != session_id
                && other.worktree_path != wt_str
                && Path::new(&other.worktree_path).is_dir()
                && ranges_overlap(target_ranges, &other.ranges)
        })
        .cloned()
        .collect()
}
