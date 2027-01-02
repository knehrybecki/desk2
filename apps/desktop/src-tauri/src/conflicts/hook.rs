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
use std::process::{Command, Stdio};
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

/// Run a targeted `git diff -U2 -- <rel_path>` in `other_worktree` with a strict 150 ms budget.
pub fn quick_git_diff(other_worktree: &Path, rel_path: &str) -> Option<String> {
    if !other_worktree.is_dir() || sanitize::is_sensitive_path(rel_path) {
        return None;
    }
    let mut cmd = Command::new("git");
    cmd.args(["-C"])
        .arg(other_worktree)
        .args(["diff", "-U2", "--no-color", "--", rel_path])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }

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
    let output = child.wait_with_output().ok()?;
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
    let rel = index::resolve_worktree_rel_path(&repo.top, raw_file)?;

    let session_id = payload["session_id"]
        .as_str()
        .filter(|s| !s.is_empty())
        .unwrap_or("unknown");
    let turn_id = payload["turn_id"]
        .as_str()
        .filter(|s| !s.is_empty())
        .unwrap_or("current");

    let target_ranges = estimate_target_ranges(&repo.top, &rel, tool_name, &payload["tool_input"]);
    let overlaps = index::find_overlaps_for_file(
        runtime,
        &repo.key(),
        &repo.top,
        session_id,
        &rel,
        &target_ranges,
    );
    let other = overlaps.into_iter().next()?;

    // One-shot per (turn_id, rel, other_session_id, other_hash)
    if seen::check_and_mark_seen(
        runtime,
        session_id,
        turn_id,
        &rel,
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
    let raw_diff = quick_git_diff(Path::new(&other.worktree_path), &rel);
    let reason = sanitize::format_agent_notice(
        &other.session_name,
        &rel,
        &lines_label,
        raw_diff.as_deref(),
    );

    // Persist notice for Desk UI pickup (mode: before_edit)
    let (diff_lines, diff_omitted_reason) = if sanitize::is_sensitive_path(&rel) {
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
        session_id: session_id.to_string(),
        turn_id: turn_id.to_string(),
        mode: ConflictMode::BeforeEdit,
        other_session_id: other.session_id,
        other_session_name: other.session_name,
        other_agent: other.agent,
        file_path: rel,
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
