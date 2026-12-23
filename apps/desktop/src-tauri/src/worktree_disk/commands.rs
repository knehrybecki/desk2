//! Commands of Options → Projects and of the notice about the disk.
use super::{Disks, Known, Task, View, current, guard, moving, volumes};
use crate::{App, lock, unlocked};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::{AppHandle, Manager, State};

fn disks() -> Result<Arc<Disks>, String> {
    current().ok_or_else(|| tr!("Desk jeszcze się uruchamia. Spróbuj za chwilę.", "Desk is still starting. Try again in a moment.").into())
}

fn chosen(disks: &Disks) -> Result<Known, String> {
    disks.chosen().ok_or_else(|| tr!("Nie wybrano dysku na worktree.", "No disk is chosen for worktrees.").into())
}

/// Disk images are only for a trial Desk with a support folder of its own.
fn images() -> bool {
    let set = |name| std::env::var_os(name).is_some_and(|v| !v.is_empty());
    set("DESK_WORKTREE_IMAGES") && set("DESK_SUPPORT_DIR")
}

/// A session on a new branch waits for the disk; it opens by itself.
pub(crate) fn queue_session(project: &str, branch: &str, base: Option<&str>, agent: &str, text: Option<String>) -> Result<Task, String> {
    let project = crate::orchestrator::normalize_project(project)?;
    let mut task = Task::step(Path::new(&project), &crate::orchestrator::session_rel(branch)?, branch);
    (task.kind, task.base, task.agent, task.text) = (super::Kind::Session, base.map(Into::into), Some(agent.into()), text);
    disks()?.wait(task)
}

/// The worktree an agent asked for; it hears about it when it is there.
pub(crate) fn queue_worktree(by: &str, project: &str, group: &str, name: &str) -> Result<Task, String> {
    let project = crate::orchestrator::normalize_project(project)?;
    let mut task = Task::step(Path::new(&project), &format!("{group}/{name}"), &crate::orchestrator::node_branch(group, name));
    (task.kind, task.by) = (super::Kind::Agent, Some(by.into()));
    disks()?.wait(task)
}

#[tauri::command(async)]
pub fn worktree_disk_state() -> Result<View, String> {
    Ok(disks()?.view(&crate::env::home()))
}

#[tauri::command(async)]
pub fn worktree_disk_volumes() -> Result<Vec<volumes::Volume>, String> {
    let disks = disks()?;
    disks.look_again();
    Ok(disks.volumes(images()))
}

/// `id`: the volume, or nothing for this computer.
#[tauri::command(async)]
pub fn worktree_disk_choose(app: AppHandle, lock: State<lock::Lock>, id: Option<String>) -> Result<View, String> {
    unlocked(&lock)?;
    let disks = disks()?;
    disks.choose(id.as_deref(), images())?;
    guard::tell(&app, &disks);
    worktree_disk_state()
}

/// "Do it on this computer", for one waiting task.
#[tauri::command(async)]
pub fn worktree_disk_here(app: AppHandle, lock: State<lock::Lock>, task: String) -> Result<Task, String> {
    unlocked(&lock)?;
    let disks = disks()?;
    let task = disks.do_here(&task)?;
    if task.kind == super::Kind::Step {
        guard::resume_runs(&app, disks.release_run(task.run()));
    }
    guard::tell(&app, &disks);
    Ok(task)
}

#[tauri::command(async)]
pub fn worktree_disk_drop(app: AppHandle, lock: State<lock::Lock>, task: String) -> Result<(), String> {
    unlocked(&lock)?;
    let disks = disks()?;
    disks.drop_task(&task)?;
    guard::tell(&app, &disks);
    Ok(())
}

#[tauri::command(async)]
pub fn worktree_disk_users(app: AppHandle, lock: State<lock::Lock>) -> Result<guard::Users, String> {
    unlocked(&lock)?;
    Ok(guard::users(&app, &chosen(&*disks()?)?))
}

#[tauri::command(async)]
pub fn worktree_disk_eject(app: AppHandle, lock: State<lock::Lock>, stop_sessions: bool) -> Result<(), String> {
    unlocked(&lock)?;
    let disks = disks()?;
    let done = guard::eject(&app, &disks, &chosen(&disks)?, stop_sessions);
    guard::tell(&app, &disks);
    done
}

fn used(app: &AppHandle) -> Vec<PathBuf> {
    let sessions = app.state::<App>().tiles(&app.state::<crate::chat::Chats>()).into_iter().map(|t| PathBuf::from(t.info.path));
    sessions.chain(moving::working_folders()).collect()
}

fn projects(app: &AppHandle) -> Vec<PathBuf> {
    let (home, layout_path, workflows) = crate::call_project_sources(app);
    let mut all: Vec<PathBuf> = crate::known_project_paths(&home, &layout_path, workflows)
        .into_iter()
        .filter_map(|p| p.canonicalize().ok())
        // A worktree has a file there; its project is on the list by itself.
        .filter(|p| p.join(".git").is_dir())
        .collect();
    all.sort();
    all.dedup();
    all
}

/// Worktrees that could be moved to the disk, or back to the computer. The biggest first.
#[tauri::command(async)]
pub fn worktree_disk_movable(app: AppHandle, lock: State<lock::Lock>, to_disk: bool) -> Result<Vec<moving::Movable>, String> {
    unlocked(&lock)?;
    let (disks, used) = (disks()?, used(&app));
    let mut all: Vec<_> = projects(&app).iter().flat_map(|p| moving::list(&disks, p, to_disk, &used)).collect();
    all.sort_by_key(|m| std::cmp::Reverse(m.bytes));
    Ok(all)
}

/// The owner agreed to this one worktree; returns its new folder.
#[tauri::command(async)]
pub fn worktree_disk_move(app: AppHandle, lock: State<lock::Lock>, project: String, path: String, to_disk: bool) -> Result<String, String> {
    unlocked(&lock)?;
    if !projects(&app).iter().any(|p| p == Path::new(&project)) {
        return Err(tr!("Tego projektu nie ma w Desku.", "Desk does not know this project.").into());
    }
    let moved = moving::go(&*disks()?, Path::new(&project), Path::new(&path), to_disk, || used(&app))?;
    Ok(moved.display().to_string())
}
