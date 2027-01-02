//! Temporary loose conversations: unique folders, TTL cleanup, Keep.
//!
//! A temporary chat lives under `<support>/rozmowa-temp/<id>/`. Closing it, or
//! a restart after the TTL, deletes the folder, agent transcripts, remembered
//! worktrees and Desk log lines. Keep removes it from the registry and leaves
//! the files in place.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

pub const DEFAULT_TTL_MS: i64 = 24 * 60 * 60 * 1000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TempChat {
    pub id: String,
    pub cwd: String,
    pub created_ms: i64,
    #[serde(default)]
    pub worktrees: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatedTempChat {
    pub id: String,
    pub cwd: String,
}

fn registry_path(support: &Path) -> PathBuf {
    support.join("temp-chats.json")
}

fn temp_root(support: &Path) -> PathBuf {
    support.join("rozmowa-temp")
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn safe_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 120
        && !id.contains("..")
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

fn load(support: &Path) -> Vec<TempChat> {
    let Ok(text) = fs::read_to_string(registry_path(support)) else {
        return Vec::new();
    };
    serde_json::from_str(&text).unwrap_or_default()
}

fn save(support: &Path, items: &[TempChat]) -> Result<(), String> {
    fs::create_dir_all(support).map_err(|e| e.to_string())?;
    let text = serde_json::to_string_pretty(items).map_err(|e| e.to_string())?;
    crate::accounts::write_atomic(&registry_path(support), text.as_bytes())
}

pub fn is_temp(support: &Path, id: &str) -> bool {
    load(support).iter().any(|c| c.id == id)
}

pub fn list(support: &Path) -> Vec<TempChat> {
    load(support)
}

pub fn create(support: &Path, id: &str) -> Result<CreatedTempChat, String> {
    if !safe_id(id) {
        return Err("invalid temporary chat id".into());
    }
    let cwd = temp_root(support).join(id);
    fs::create_dir_all(&cwd).map_err(|e| e.to_string())?;
    let mut items = load(support);
    items.retain(|c| c.id != id);
    items.push(TempChat {
        id: id.to_string(),
        cwd: cwd.display().to_string(),
        created_ms: now_ms(),
        worktrees: Vec::new(),
    });
    save(support, &items)?;
    Ok(CreatedTempChat {
        id: id.to_string(),
        cwd: cwd.display().to_string(),
    })
}

pub fn keep(support: &Path, id: &str) -> Result<(), String> {
    let mut items = load(support);
    let before = items.len();
    items.retain(|c| c.id != id);
    if items.len() == before {
        return Err("not a temporary chat".into());
    }
    save(support, &items)
}

pub fn remember_worktree(support: &Path, id: &str, path: &Path) -> Result<(), String> {
    let mut items = load(support);
    let Some(chat) = items.iter_mut().find(|c| c.id == id) else {
        return Ok(());
    };
    let shown = path.display().to_string();
    if !chat.worktrees.iter().any(|p| p == &shown) {
        chat.worktrees.push(shown);
    }
    save(support, &items)
}

#[cfg(test)]
pub fn set_created_ms(support: &Path, id: &str, created_ms: i64) -> Result<(), String> {
    let mut items = load(support);
    let chat = items
        .iter_mut()
        .find(|c| c.id == id)
        .ok_or_else(|| "not a temporary chat".to_string())?;
    chat.created_ms = created_ms;
    save(support, &items)
}

pub fn close(support: &Path, home: &Path, id: &str) -> Result<(), String> {
    let items = load(support);
    let Some(chat) = items.iter().find(|c| c.id == id).cloned() else {
        return Ok(());
    };
    purge(support, home, &chat)?;
    let rest: Vec<_> = items.into_iter().filter(|c| c.id != id).collect();
    save(support, &rest)
}

pub fn sweep_expired(
    support: &Path,
    home: &Path,
    now_ms: i64,
    ttl_ms: i64,
) -> Result<Vec<String>, String> {
    let items = load(support);
    let mut kept = Vec::new();
    let mut swept = Vec::new();
    for chat in items {
        if now_ms.saturating_sub(chat.created_ms) > ttl_ms {
            purge(support, home, &chat)?;
            swept.push(chat.id);
        } else {
            kept.push(chat);
        }
    }
    save(support, &kept)?;
    Ok(swept)
}

fn purge(support: &Path, home: &Path, chat: &TempChat) -> Result<(), String> {
    let cwd = PathBuf::from(&chat.cwd);
    // Only what belongs to the folder made for this chat. A damaged entry with
    // an empty folder would otherwise name every transcript there is.
    if safe_id(&chat.id) && cwd == temp_root(support).join(&chat.id) {
        for account in crate::accounts::list(support, home) {
            let dir = Path::new(&account.dir);
            match account.agent.as_str() {
                "codex" => remove_codex_rollouts(&dir.join("sessions"), &cwd),
                "claude" => {
                    let _ = fs::remove_dir_all(crate::conversations::folder(&dir.join("projects"), &cwd));
                }
                _ => {}
            }
        }
        let _ = fs::remove_dir_all(&cwd);
    }
    for wt in &chat.worktrees {
        remove_worktree_if_clean(Path::new(wt));
    }
    let runtime = crate::env::runtime_dir(support);
    crate::conflicts::index::remove_session(&runtime, &chat.id);
    crate::conflicts::seen::clear_session(&runtime, &chat.id);
    scrub_mcp_log(support, &chat.id)?;
    Ok(())
}

fn remove_codex_rollouts(root: &Path, cwd: &Path) {
    if cwd.as_os_str().is_empty() || !root.is_dir() {
        return;
    }
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if meta.is_dir() {
                stack.push(path);
                continue;
            }
            if path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                continue;
            }
            if crate::mirror::codex_rollout_in_dir(&path, cwd) {
                let _ = fs::remove_file(&path);
            }
        }
    }
}

fn worktree_is_clean(path: &Path) -> bool {
    if !path.join(".git").exists() && !path.join(".git").is_file() {
        return true;
    }
    let out = crate::background::command("git")
        .args(["status", "--porcelain"])
        .current_dir(path)
        .output();
    match out {
        Ok(o) if o.status.success() => o.stdout.iter().all(|b| b.is_ascii_whitespace()),
        _ => false,
    }
}

fn remove_worktree_if_clean(path: &Path) {
    let shown = path.display().to_string();
    if !shown.contains("-worktrees") {
        return;
    }
    if !worktree_is_clean(path) {
        return;
    }
    let canon = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    let _ = fs::remove_dir_all(path);
    crate::heavy::shared::remove_worktree_targets(&canon);
    let support = crate::env::support_dir();
    crate::front::cleanup_removed_worktree(&support, path);
    crate::conflicts::worktree_removed(&crate::env::runtime_dir(&support), path);
}

fn scrub_mcp_log(support: &Path, chat_id: &str) -> Result<(), String> {
    let path = support.join("mcp-state.json");
    let Ok(text) = fs::read_to_string(&path) else {
        return Ok(());
    };
    let Ok(mut value) = serde_json::from_str::<serde_json::Value>(&text) else {
        return Ok(());
    };
    if let Some(log) = value.get_mut("actionLog").and_then(|v| v.as_array_mut()) {
        log.retain(|entry| entry.get("session").and_then(|s| s.as_str()) != Some(chat_id));
    }
    let text = serde_json::to_string_pretty(&value).map_err(|e| e.to_string())?;
    crate::accounts::write_atomic(&path, text.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::Path;

    fn write_claude_transcript(home: &Path, cwd: &Path, id: &str) {
        let dir = crate::conversations::folder(&home.join(".claude/projects"), cwd);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join(format!("{id}.jsonl")), "{\"type\":\"user\"}\n").unwrap();
    }

    fn write_codex_rollout(home: &Path, name: &str, cwd: &Path) -> PathBuf {
        let dir = home.join(".codex/sessions/2026/12/20");
        fs::create_dir_all(&dir).unwrap();
        let meta = serde_json::json!({"type": "session_meta", "payload": {"cwd": cwd}});
        let path = dir.join(name);
        fs::write(&path, format!("{meta}\n")).unwrap();
        path
    }

    #[test]
    fn closing_a_temporary_chat_leaves_no_files_log_or_worktree() {
        let tmp = tempfile::tempdir().unwrap();
        let support = tmp.path().join("support");
        let home = tmp.path().join("home");
        fs::create_dir_all(&support).unwrap();
        fs::create_dir_all(&home).unwrap();

        let created = create(&support, "chat-temp-1").unwrap();
        fs::write(Path::new(&created.cwd).join("note.txt"), "secret").unwrap();
        write_claude_transcript(&home, Path::new(&created.cwd), "sess-temp");
        let rollout = write_codex_rollout(&home, "rollout-temp.jsonl", Path::new(&created.cwd));
        let other_rollout = write_codex_rollout(
            &home,
            "rollout-other.jsonl",
            Path::new(&format!("{}-other", created.cwd)),
        );

        let worktree = tmp.path().join("proj-worktrees").join("mcp").join("scratch");
        fs::create_dir_all(&worktree).unwrap();
        fs::write(worktree.join("README.md"), "x").unwrap();
        remember_worktree(&support, "chat-temp-1", &worktree).unwrap();

        let log = support.join("mcp-state.json");
        fs::write(
            &log,
            r#"{"version":1,"dailyCounts":{},"readCounts":{},"actionLog":[{"id":"1","agent":"claude","session":"chat-temp-1","tool":"desk_state","argsSummary":"{}","decision":"approved","decidedBy":null,"tsMs":1,"ok":true,"result":"ok"}]}"#,
        )
        .unwrap();

        close(&support, &home, "chat-temp-1").unwrap();

        assert!(!Path::new(&created.cwd).exists(), "temp cwd must be gone");
        assert!(
            !crate::conversations::folder(&home.join(".claude/projects"), Path::new(&created.cwd)).exists(),
            "Claude transcript folder must be gone"
        );
        assert!(!rollout.exists(), "Codex rollout for the temp cwd must be gone");
        assert!(other_rollout.is_file(), "other Codex rollouts must stay");
        assert!(!worktree.exists(), "Desk-created worktree must be gone");
        let leftover = fs::read_to_string(&log).unwrap_or_default();
        assert!(
            !leftover.contains("chat-temp-1"),
            "Desk log must drop the temporary chat: {leftover}"
        );
        assert!(!is_temp(&support, "chat-temp-1"));
    }

    #[test]
    fn a_temporary_chat_leaves_no_transcript_on_any_account_and_a_damaged_entry_deletes_nothing() {
        let tmp = tempfile::tempdir().unwrap();
        let (support, home) = (tmp.path().join("support"), tmp.path().join("home"));
        fs::create_dir_all(&support).unwrap();
        fs::create_dir_all(home.join(".claude-work/projects")).unwrap();
        fs::write(home.join(".claude-work/.claude.json"), "{}").unwrap();
        let created = create(&support, "chat-temp-4").unwrap();
        let cwd = Path::new(&created.cwd);
        write_claude_transcript(&home, Path::new("/work/shop"), "sess-other");
        let on_work = crate::conversations::folder(&home.join(".claude-work/projects"), cwd);
        fs::create_dir_all(&on_work).unwrap();
        close(&support, &home, "chat-temp-4").unwrap();
        assert!(!on_work.exists(), "the transcript on the other account must be gone");

        let damaged = TempChat { id: "chat-temp-5".into(), cwd: String::new(), created_ms: 1, worktrees: vec![] };
        save(&support, &[damaged]).unwrap();
        close(&support, &home, "chat-temp-5").unwrap();
        assert!(home.join(".claude/projects/-work-shop/sess-other.jsonl").is_file());
    }

    #[test]
    fn keep_turns_a_temporary_chat_into_a_normal_one() {
        let tmp = tempfile::tempdir().unwrap();
        let support = tmp.path().join("support");
        let home = tmp.path().join("home");
        fs::create_dir_all(&support).unwrap();
        fs::create_dir_all(&home).unwrap();

        let created = create(&support, "chat-temp-2").unwrap();
        fs::write(Path::new(&created.cwd).join("keep.txt"), "stay").unwrap();
        write_claude_transcript(&home, Path::new(&created.cwd), "sess-keep");

        keep(&support, "chat-temp-2").unwrap();
        assert!(!is_temp(&support, "chat-temp-2"));

        close(&support, &home, "chat-temp-2").unwrap();
        assert!(Path::new(&created.cwd).join("keep.txt").is_file());
        assert!(
            crate::conversations::folder(&home.join(".claude/projects"), Path::new(&created.cwd))
                .join("sess-keep.jsonl")
                .is_file()
        );
    }

    #[test]
    fn restart_sweeps_temporary_chats_older_than_the_ttl() {
        let tmp = tempfile::tempdir().unwrap();
        let support = tmp.path().join("support");
        let home = tmp.path().join("home");
        fs::create_dir_all(&support).unwrap();
        fs::create_dir_all(&home).unwrap();

        let created = create(&support, "chat-temp-3").unwrap();
        set_created_ms(&support, "chat-temp-3", 1).unwrap();
        write_claude_transcript(&home, Path::new(&created.cwd), "sess-old");

        let swept = sweep_expired(&support, &home, 1 + DEFAULT_TTL_MS + 1, DEFAULT_TTL_MS).unwrap();
        assert_eq!(swept, vec!["chat-temp-3".to_string()]);
        assert!(!Path::new(&created.cwd).exists());
        assert!(!is_temp(&support, "chat-temp-3"));
    }
}
