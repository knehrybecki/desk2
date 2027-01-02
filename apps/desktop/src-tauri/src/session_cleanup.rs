//! Safe session cleanup: preview and execution of closing clean, merged, idle sessions,
//! archiving finished swarms, and clearing stale `W tle: ?` background entries.

use crate::orchestrator::git;
use crate::tiles;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;
use std::time::Duration;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanupSessionInput {
    pub slug: String,
    pub title: String,
    pub project_path: String,
    pub project_name: String,
    #[serde(default)]
    pub worktree_path: Option<String>,
    #[serde(default)]
    pub branch: Option<String>,
    pub status: String,
    #[serde(default)]
    pub waiting_for_approval: bool,
    pub idle_minutes: u64,
    #[serde(default)]
    pub is_manager: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanupSwarmInput {
    pub id: String,
    pub title: String,
    pub project_path: String,
    pub project_name: String,
    pub finished: bool,
    pub idle_minutes: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanupPreviewRequest {
    pub sessions: Vec<CleanupSessionInput>,
    #[serde(default)]
    pub swarms: Vec<CleanupSwarmInput>,
    #[serde(default)]
    pub active_slug: Option<String>,
    #[serde(default = "default_min_idle")]
    pub min_idle_minutes: u64,
    #[serde(default = "default_keep_last")]
    pub keep_last_per_project: bool,
}

fn default_min_idle() -> u64 {
    30
}

fn default_keep_last() -> bool {
    true
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReadySession {
    pub slug: String,
    pub title: String,
    pub project_path: String,
    pub project_name: String,
    pub worktree_path: Option<String>,
    pub branch: Option<String>,
    pub idle_minutes: u64,
    pub reason: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KeptSession {
    pub slug: String,
    pub title: String,
    pub project_path: String,
    pub project_name: String,
    pub worktree_path: Option<String>,
    pub branch: Option<String>,
    pub reason: String,
    pub tone: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StaleSwarm {
    pub id: String,
    pub title: String,
    pub project_path: String,
    pub project_name: String,
    pub idle_minutes: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StaleBackground {
    pub chat_id: String,
    pub names: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CleanupPreview {
    pub ready: Vec<ReadySession>,
    pub kept: Vec<KeptSession>,
    pub stale_swarms: Vec<StaleSwarm>,
    pub stale_bg: Vec<StaleBackground>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanupRunRequest {
    pub sessions: Vec<CleanupSessionInput>,
    #[serde(default)]
    pub swarms: Vec<CleanupSwarmInput>,
    #[serde(default)]
    pub active_slug: Option<String>,
    #[serde(default = "default_min_idle")]
    pub min_idle_minutes: u64,
    #[serde(default = "default_keep_last")]
    pub keep_last_per_project: bool,
    #[serde(default)]
    pub selected_slugs: Vec<String>,
    #[serde(default)]
    pub selected_swarms: Vec<String>,
    #[serde(default)]
    pub clear_stale_bg: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CleanupRunResult {
    pub closed_slugs: Vec<String>,
    pub archived_swarms: Vec<String>,
    pub cleared_bg_chats: Vec<String>,
    pub skipped: Vec<KeptSession>,
    pub removed_worktrees: Vec<String>,
}

fn is_working_status(status: &str) -> bool {
    matches!(status, "working" | "thinking" | "running" | "background")
}

fn check_worktree_safety(project_path: &str, worktree_path: &str) -> Result<(), (String, String)> {
    let wt = Path::new(worktree_path);
    let proj = Path::new(project_path);
    if !wt.exists() {
        return Ok(());
    }
    let out = git(wt, &["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"]);
    if let Ok(status) = out {
        let dirty_count = status.lines().filter(|l| !l.trim().is_empty()).count();
        if dirty_count > 0 {
            let msg = if dirty_count == 1 {
                "1 niezapisana zmiana".to_string()
            } else {
                format!("{dirty_count} niezapisanych zmian")
            };
            return Err((msg, "amber".into()));
        }
    }
    if wt != proj && tiles::work_taken_over(wt, proj).is_err() {
        return Err(("Niescalone commity".into(), "amber".into()));
    }
    Ok(())
}

pub fn compute_preview(req: &CleanupPreviewRequest, stale_bg: Vec<StaleBackground>) -> CleanupPreview {
    let mut ready = Vec::new();
    let mut kept = Vec::new();

    for s in &req.sessions {
        let make_kept = |reason: String, tone: &str| KeptSession {
            slug: s.slug.clone(),
            title: s.title.clone(),
            project_path: s.project_path.clone(),
            project_name: s.project_name.clone(),
            worktree_path: s.worktree_path.clone(),
            branch: s.branch.clone(),
            reason,
            tone: tone.into(),
        };

        if req.active_slug.as_deref() == Some(s.slug.as_str()) {
            kept.push(make_kept("Aktywna".into(), "emerald"));
            continue;
        }
        if s.waiting_for_approval {
            kept.push(make_kept("Czeka na zgodę".into(), "amber"));
            continue;
        }
        if is_working_status(&s.status) {
            kept.push(make_kept("Pracuje".into(), "emerald"));
            continue;
        }
        if s.idle_minutes < req.min_idle_minutes {
            kept.push(make_kept("Niedawno aktywna".into(), "muted"));
            continue;
        }
        if let Some(wt) = s.worktree_path.as_deref().filter(|w| !w.is_empty() && *w != s.project_path) {
            if let Err((reason, tone)) = check_worktree_safety(&s.project_path, wt) {
                kept.push(make_kept(reason, &tone));
                continue;
            }
        }
        let reason = if s.worktree_path.as_deref().is_some_and(|w| !w.is_empty() && w != s.project_path) {
            "Czysty, scalony worktree".into()
        } else {
            "Czyste drzewo".into()
        };
        ready.push(ReadySession {
            slug: s.slug.clone(),
            title: s.title.clone(),
            project_path: s.project_path.clone(),
            project_name: s.project_name.clone(),
            worktree_path: s.worktree_path.clone(),
            branch: s.branch.clone(),
            idle_minutes: s.idle_minutes,
            reason,
        });
    }

    if req.keep_last_per_project {
        let mut kept_per_project: HashMap<String, usize> = HashMap::new();
        for k in &kept {
            *kept_per_project.entry(k.project_path.clone()).or_insert(0) += 1;
        }
        let mut ready_by_project: HashMap<String, Vec<usize>> = HashMap::new();
        for (idx, r) in ready.iter().enumerate() {
            ready_by_project.entry(r.project_path.clone()).or_default().push(idx);
        }
        let mut move_indices = Vec::new();
        for (proj, indices) in ready_by_project {
            if kept_per_project.get(&proj).copied().unwrap_or(0) == 0 && !indices.is_empty() {
                // Keep the most recently active session in this project.
                let newest = indices.into_iter().min_by_key(|&i| ready[i].idle_minutes).unwrap();
                move_indices.push(newest);
            }
        }
        move_indices.sort_unstable_by(|a, b| b.cmp(a));
        for idx in move_indices {
            let r = ready.remove(idx);
            kept.push(KeptSession {
                slug: r.slug,
                title: r.title,
                project_path: r.project_path,
                project_name: r.project_name,
                worktree_path: r.worktree_path,
                branch: r.branch,
                reason: "Ostatnia sesja projektu".into(),
                tone: "muted".into(),
            });
        }
    }

    let stale_swarms = req
        .swarms
        .iter()
        .filter(|sw| sw.finished && sw.idle_minutes >= req.min_idle_minutes)
        .map(|sw| StaleSwarm {
            id: sw.id.clone(),
            title: sw.title.clone(),
            project_path: sw.project_path.clone(),
            project_name: sw.project_name.clone(),
            idle_minutes: sw.idle_minutes,
        })
        .collect();

    CleanupPreview { ready, kept, stale_swarms, stale_bg }
}

#[tauri::command]
pub fn sessions_cleanup_preview(
    request: CleanupPreviewRequest,
    chats: tauri::State<'_, crate::chat::Chats>,
) -> Result<CleanupPreview, String> {
    let stale_bg: Vec<StaleBackground> = chats
        .background()
        .view()
        .into_iter()
        .filter(|v| !v.lost.is_empty())
        .map(|v| StaleBackground { chat_id: v.chat_id, names: v.lost })
        .collect();
    Ok(compute_preview(&request, stale_bg))
}

#[tauri::command]
pub fn sessions_cleanup_run(
    request: CleanupRunRequest,
    chats: tauri::State<'_, crate::chat::Chats>,
) -> Result<CleanupRunResult, String> {
    let preview_req = CleanupPreviewRequest {
        sessions: request.sessions,
        swarms: request.swarms,
        active_slug: request.active_slug,
        min_idle_minutes: request.min_idle_minutes,
        keep_last_per_project: request.keep_last_per_project,
    };
    let stale_bg: Vec<StaleBackground> = chats
        .background()
        .view()
        .into_iter()
        .filter(|v| !v.lost.is_empty())
        .map(|v| StaleBackground { chat_id: v.chat_id, names: v.lost })
        .collect();
    let preview = compute_preview(&preview_req, stale_bg);

    let selected: std::collections::HashSet<&str> = request.selected_slugs.iter().map(String::as_str).collect();
    let mut closed_slugs = Vec::new();
    let mut removed_worktrees = Vec::new();
    let state_dir = crate::env::support_dir();

    for r in &preview.ready {
        if !selected.contains(r.slug.as_str()) {
            continue;
        }
        closed_slugs.push(r.slug.clone());
        if let Some(wt) = r.worktree_path.as_deref().filter(|w| !w.is_empty() && *w != r.project_path) {
            let wt_path = Path::new(wt);
            let proj_path = Path::new(&r.project_path);
            if tiles::leftover::clear(&state_dir, proj_path, wt_path, || Ok(vec![]), Duration::from_secs(1)).is_ok() {
                removed_worktrees.push(wt.to_string());
            }
        }
    }

    let selected_swarms: std::collections::HashSet<&str> = request.selected_swarms.iter().map(String::as_str).collect();
    let mut archived_swarms = Vec::new();
    for sw in &preview.stale_swarms {
        if selected_swarms.contains(sw.id.as_str()) {
            archived_swarms.push(sw.id.clone());
        }
    }

    let cleared_bg_chats = if request.clear_stale_bg {
        let ids: Vec<String> = preview.stale_bg.iter().map(|b| b.chat_id.clone()).collect();
        chats.background().forget_many(&ids)
    } else {
        Vec::new()
    };

    Ok(CleanupRunResult {
        closed_slugs,
        archived_swarms,
        cleared_bg_chats,
        skipped: preview.kept,
        removed_worktrees,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sess(slug: &str, project: &str, wt: Option<&str>, status: &str, waiting: bool, idle: u64) -> CleanupSessionInput {
        CleanupSessionInput {
            slug: slug.into(),
            title: slug.into(),
            project_path: project.into(),
            project_name: "proj".into(),
            worktree_path: wt.map(String::from),
            branch: None,
            status: status.into(),
            waiting_for_approval: waiting,
            idle_minutes: idle,
            is_manager: false,
        }
    }

    #[test]
    fn keeps_active_waiting_working_and_last_per_project() {
        let req = CleanupPreviewRequest {
            sessions: vec![
                sess("active", "/p1", None, "idle", false, 120),
                sess("wait", "/p1", None, "idle", true, 120),
                sess("work", "/p1", None, "working", false, 120),
                sess("clean-1", "/p1", None, "idle", false, 120),
                sess("only-p2", "/p2", None, "idle", false, 200),
            ],
            swarms: vec![],
            active_slug: Some("active".into()),
            min_idle_minutes: 30,
            keep_last_per_project: true,
        };
        let preview = compute_preview(&req, vec![]);
        assert_eq!(preview.ready.len(), 1);
        assert_eq!(preview.ready[0].slug, "clean-1");
        assert!(preview.kept.iter().any(|k| k.slug == "active" && k.reason == "Aktywna"));
        assert!(preview.kept.iter().any(|k| k.slug == "wait" && k.reason == "Czeka na zgodę"));
        assert!(preview.kept.iter().any(|k| k.slug == "work" && k.reason == "Pracuje"));
        assert!(preview.kept.iter().any(|k| k.slug == "only-p2" && k.reason == "Ostatnia sesja projektu"));
    }

    #[test]
    fn keeps_dirty_and_unmerged_worktrees_and_marks_clean_merged_ready() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("repo");
        std::fs::create_dir(&root).unwrap();
        git(&root, &["init", "-q", "-b", "main"]).unwrap();
        for (k, v) in [("user.name", "t"), ("user.email", "t@t"), ("commit.gpgsign", "false")] {
            git(&root, &["config", k, v]).unwrap();
        }
        std::fs::write(root.join("a.txt"), "1").unwrap();
        git(&root, &["add", "-A"]).unwrap();
        git(&root, &["commit", "-qm", "init"]).unwrap();

        let dirty = tmp.path().join("wt-dirty");
        git(&root, &["worktree", "add", "-q", "-b", "wf/t/dirty", dirty.to_str().unwrap(), "main"]).unwrap();
        std::fs::write(dirty.join("untracked.txt"), "x").unwrap();

        let unmerged = tmp.path().join("wt-unmerged");
        git(&root, &["worktree", "add", "-q", "-b", "wf/t/unmerged", unmerged.to_str().unwrap(), "main"]).unwrap();
        std::fs::write(unmerged.join("b.txt"), "2").unwrap();
        git(&unmerged, &["add", "-A"]).unwrap();
        git(&unmerged, &["commit", "-qm", "side"]).unwrap();

        let clean = tmp.path().join("wt-clean");
        git(&root, &["worktree", "add", "-q", "-b", "wf/t/clean", clean.to_str().unwrap(), "main"]).unwrap();

        let p = root.to_str().unwrap();
        let req = CleanupPreviewRequest {
            sessions: vec![
                sess("dirty", p, Some(dirty.to_str().unwrap()), "idle", false, 180),
                sess("unmerged", p, Some(unmerged.to_str().unwrap()), "idle", false, 180),
                sess("clean", p, Some(clean.to_str().unwrap()), "idle", false, 180),
            ],
            swarms: vec![],
            active_slug: None,
            min_idle_minutes: 30,
            keep_last_per_project: false,
        };
        let preview = compute_preview(&req, vec![]);
        assert_eq!(preview.ready.len(), 1);
        assert_eq!(preview.ready[0].slug, "clean");
        assert!(preview.kept.iter().any(|k| k.slug == "dirty" && k.reason.contains("niezapisan")));
        assert!(preview.kept.iter().any(|k| k.slug == "unmerged" && k.reason == "Niescalone commity"));
    }
}
