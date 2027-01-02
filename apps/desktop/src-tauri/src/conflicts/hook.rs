//! Stage 2: Fast-path `PreToolUse` conflict check for Claude Code.
//!
//! Invoked from `brake/hook.rs` AFTER the safety brake has already passed (so the safety brake
//! ALWAYS has priority and is never weakened).
//!
//! Fast path:
//! - Only inspects `Edit`, `Write`, `MultiEdit`, `NotebookEdit`.
//! - O(1) lookup in `<runtime_dir>/conflicts/<repo-hash>.json`.
//! - On miss (99% of calls): returns `None` immediately without spawning `git`.
//! - On hit: runs a single `git diff -U2 -- <path>` in the *other* worktree (150 ms budget),
//!   returns a one-shot `deny` with sanitized data-only diff, and writes a pending notice file
//!   in `<runtime_dir>/conflicts/notices/` so Desk can surface `conflict_notice` (`before_edit`).

use super::{index, sanitize, seen, ConflictMode, ConflictNotice};
use serde_json::{json, Value};
use std::path::Path;
use std::process::Stdio;
use std::time::{Duration, Instant};

const GIT_DIFF_BUDGET: Duration = Duration::from_millis(150);

/// Extract the target file path from a Claude file-editing tool call.
fn target_file_path<'a>(tool_name: &str, input: &'a Value) -> Option<&'a str> {
    match tool_name {
        "Edit" | "Write" | "MultiEdit" => input["file_path"]
            .as_str()
            .or_else(|| input["path"].as_str()),
        "NotebookEdit" => input["notebook_path"]
            .as_str()
            .or_else(|| input["file_path"].as_str()),
        _ => None,
    }
}

/// Best-effort line range for an `Edit` call using `old_string`; empty vec means whole file.
fn estimate_target_ranges(worktree_root: &Path, rel_path: &str, tool_name: &str, input: &Value) -> Vec<(u32, u32)> {
    if tool_name != "Edit" {
        return Vec::new();
    }
    let Some(old_str) = input["old_string"].as_str().filter(|s| !s.is_empty()) else {
        return Vec::new();
    };
    let full = worktree_root.join(rel_path);
    let Ok(content) = std::fs::read_to_string(&full) else {
        return Vec::new();
    };
    let Some(byte_idx) = content.find(old_str) else {
        return Vec::new();
    };
    let start_line = (content[..byte_idx].bytes().filter(|&b| b == b'\n').count() + 1) as u32;
    let span = old_str.lines().count().max(1) as u32;
    vec![(start_line, start_line.saturating_add(span.saturating_sub(1)))]
}

fn run_git_with_budget(worktree: &Path, args: &[&str]) -> Option<std::process::Output> {
    let mut cmd = crate::background::command("git");
    cmd.args(["-C"])
        .arg(worktree)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());

    let mut child = cmd.spawn().ok()?;
    let deadline = Instant::now() + GIT_DIFF_BUDGET;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
                std::thread::sleep(Duration::from_millis(5));
            }
            Err(_) => return None,
        }
    }
    child.wait_with_output().ok()
}

/// Check whether `other_worktree` currently has real uncommitted changes (unstaged, staged, or untracked)
/// to `rel_path`.
/// - Returns `Some(false)` when the worktree is gone, invalid, or the file is clean (already committed/reverted).
/// - Returns `Some(true)` when `git status --porcelain -- <rel_path>` reports an uncommitted change.
/// - Returns `None` only when `other_worktree` is not a git repository/worktree at all (e.g. unit test temp dirs).
pub fn has_uncommitted_change(other_worktree: &Path, rel_path: &str) -> Option<bool> {
    if !other_worktree.is_dir() {
        return Some(false);
    }
    if !other_worktree.join(".git").exists() {
        return None;
    }
    let Some(output) = run_git_with_budget(other_worktree, &["status", "--porcelain", "--", rel_path]) else {
        // Timed out or failed to spawn: avoid false positives.
        return Some(false);
    };
    if !output.status.success() {
        return Some(false);
    }
    Some(!output.stdout.iter().all(|b| b.is_ascii_whitespace()))
}

/// Run a targeted `git diff HEAD -U2 -- <rel_path>` (falling back to `git diff` for unborn HEAD)
/// in `other_worktree` with a strict 150 ms budget.
pub fn quick_git_diff(other_worktree: &Path, rel_path: &str) -> Option<String> {
    if !other_worktree.is_dir() || sanitize::is_sensitive_path(rel_path) {
        return None;
    }
    let output = run_git_with_budget(other_worktree, &["diff", "HEAD", "-U2", "--no-color", "--", rel_path])
        .filter(|o| o.status.success())
        .or_else(|| run_git_with_budget(other_worktree, &["diff", "-U2", "--no-color", "--", rel_path]))?;
    if !output.status.success() || output.stdout.is_empty() {
        return None;
    }
    String::from_utf8(output.stdout).ok()
}

/// Check for overlapping edits in other open worktrees of the same repository.
/// Called from `brake::hook::answer` ONLY after the safety brake has returned `None` (no safety hit).
pub fn check_pre_tool_use(runtime: &Path, root: &Path, payload: &Value) -> Option<Value> {
    let tool_name = payload["tool_name"].as_str()?;
    let raw_file = target_file_path(tool_name, &payload["tool_input"])?;

    let home = crate::env::home();
    let repo = crate::brake::target::Repo::find(root, &home)?;
    let (norm_rel, display_rel) = index::resolve_worktree_paths(&repo.top, raw_file)?;

    let session_id = std::env::var("DESK_CONFLICT_SESSION")
        .ok()
        .filter(|s| !s.is_empty())
        .or_else(|| std::env::var(crate::brake::hook::CHAT_ENV).ok().filter(|s| !s.is_empty()))
        .or_else(|| std::env::var("DESK_SLUG").ok().filter(|s| !s.is_empty()))
        .or_else(|| payload["session_id"].as_str().filter(|s| !s.is_empty()).map(str::to_string))
        .unwrap_or_else(|| "unknown".to_string());
    let turn_id = payload["turn_id"]
        .as_str()
        .filter(|s| !s.is_empty())
        .unwrap_or("current");

    let target_ranges = estimate_target_ranges(&repo.top, &display_rel, tool_name, &payload["tool_input"]);
    let overlaps = index::find_overlaps_for_file(
        runtime,
        &repo.key(),
        &repo.top,
        &session_id,
        &norm_rel,
        &target_ranges,
    );

    // Pick the first overlapping touch whose worktree still genuinely has uncommitted edits to this file.
    // Clean / committed / merged worktrees are pruned immediately so they never trigger false conflicts.
    let mut active_other = None;
    for candidate in overlaps {
        if has_uncommitted_change(Path::new(&candidate.worktree_path), &display_rel) == Some(false) {
            index::prune_touch(runtime, &repo.key(), &norm_rel, &candidate.session_id);
            continue;
        }
        active_other = Some(candidate);
        break;
    }
    let other = active_other?;

    // One-shot per (turn_id, norm_rel, other_session_id, other_hash)
    if seen::check_and_mark_seen(
        runtime,
        &session_id,
        turn_id,
        &norm_rel,
        &other.session_id,
        &other.content_hash,
    ) {
        return None;
    }

    let lines_label = super::format_lines_label(if target_ranges.is_empty() {
        &other.ranges
    } else {
        &target_ranges
    });
    let raw_diff = quick_git_diff(Path::new(&other.worktree_path), &display_rel);
    let reason = sanitize::format_agent_notice(
        &other.session_name,
        &display_rel,
        &lines_label,
        raw_diff.as_deref(),
    );

    // Persist notice for Desk UI pickup (mode: before_edit)
    let (diff_lines, diff_omitted_reason) = if sanitize::is_sensitive_path(&display_rel) {
        (Vec::new(), Some("Plik wrażliwy — podgląd treści ukryty.".to_string()))
    } else if let Some(ref d) = raw_diff {
        if sanitize::is_binary_content(d) {
            (Vec::new(), Some("Plik binarny — podgląd treści ukryty.".to_string()))
        } else {
            let (lines, _) = sanitize::sanitize_diff_lines(d);
            (lines, None)
        }
    } else {
        (Vec::new(), None)
    };
    let notice = ConflictNotice {
        session_id,
        turn_id: turn_id.to_string(),
        mode: ConflictMode::BeforeEdit,
        other_session_id: other.session_id,
        other_session_name: other.session_name,
        other_agent: other.agent,
        file_path: display_rel,
        lines_label,
        diff_lines,
        diff_omitted_reason,
    };
    let notice_path = runtime
        .join("conflicts")
        .join("notices")
        .join(format!("{}.json", sanitize::random_nonce()));
    let _ = index::atomic_write(&notice_path, &serde_json::to_string(&notice).unwrap_or_default());

    Some(json!({
        "hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "deny",
            "permissionDecisionReason": reason
        }
    }))
}
