//! Moving a worktree nobody uses to another disk. `git worktree move` only renames, which
//! does not work between disks, so the files are copied, git is told the new place, the
//! copy is compared, and only then the old folder goes.
use super::{Disks, Entry, entries, unlock};
use crate::orchestrator::git;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

/// What must stay free on the target beside the files themselves.
const SPARE: u64 = 5_000_000_000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Movable {
    pub project: String,
    pub path: String,
    pub branch: String,
    pub bytes: u64,
    /// Why it has to stay where it is.
    pub busy: Option<String>,
}

/// Worktrees of the project that Desk made on the computer (`to_disk`) or on the chosen
/// disk. `used`: folders in which sessions and programs work.
pub fn list(disks: &Disks, project: &Path, to_disk: bool, used: &[PathBuf]) -> Vec<Movable> {
    let Some(k) = disks.chosen() else { return vec![] };
    let (Ok(near), far) = (super::beside(project), k.mount.join(k.folder(project))) else { return vec![] };
    let from = if to_disk { near } else { far };
    let all = entries(project).unwrap_or_default();
    all.into_iter()
        .skip(1)
        .filter(|e| e.path.starts_with(&from) && e.path.is_dir())
        // Beside a project that itself lies on the disk nothing is to be gained.
        .filter(|e| e.path.starts_with(&k.mount) != to_disk)
        .map(|e| Movable {
            project: project.display().to_string(),
            branch: e.branch.clone().unwrap_or_default(),
            bytes: size(&e.path),
            busy: stays(&e, used),
            path: e.path.display().to_string(),
        })
        .collect()
}

fn stays(e: &Entry, used: &[PathBuf]) -> Option<String> {
    if used.iter().any(|u| u.starts_with(&e.path)) {
        return Some(tr!("Pracuje w nim sesja albo program.", "A session or a program works in it.").into());
    }
    if e.lock.as_ref().is_some_and(|l| !l.starts_with(super::LOCK)) {
        return Some(tr!("Jest zablokowane w gicie (git worktree lock).", "It is locked in git (git worktree lock).").into());
    }
    let modules = git(&e.path, &["rev-parse", "--path-format=absolute", "--git-path", "modules"]);
    if modules.is_ok_and(|m| Path::new(m.trim()).is_dir()) {
        return Some(tr!("Ma podmoduły, a git nie umie przenieść takiego worktree.", "It has submodules, and git cannot move such a worktree.").into());
    }
    None
}

fn size(path: &Path) -> u64 {
    let out = crate::within::output(Command::new("du").arg("-sk").arg(path), Duration::from_secs(60)).map(|o| o.stdout).unwrap_or_default();
    String::from_utf8_lossy(&out).split_whitespace().next().and_then(|n| n.parse::<u64>().ok()).unwrap_or_default() * 1024
}

/// Folders in which programs of this user work.
pub fn working_folders() -> Vec<PathBuf> {
    let out = crate::within::output(Command::new("lsof").args(["-w", "-d", "cwd", "-F", "n"]), Duration::from_secs(20)).map(|o| o.stdout).unwrap_or_default();
    String::from_utf8_lossy(&out).lines().filter_map(|l| l.strip_prefix('n')).map(PathBuf::from).collect()
}

/// Moves one worktree. `used` is asked again right before the old folder goes.
pub fn go(disks: &Disks, project: &Path, path: &Path, to_disk: bool, used: impl Fn() -> Vec<PathBuf>) -> Result<PathBuf, String> {
    if cfg!(windows) {
        return Err(tr!("Na Windows Desk nie przenosi istniejących worktree. Nowe powstają na wybranym dysku.", "On Windows Desk does not move existing worktrees. New ones are made on the chosen disk.").into());
    }
    let found = list(disks, project, to_disk, &used()).into_iter().find(|m| Path::new(&m.path) == path);
    let found = found.ok_or_else(|| tr!("Tego worktree nie ma już na liście.", "This worktree is no longer on the list.").to_string())?;
    if let Some(why) = found.busy {
        return Err(why);
    }
    let k = disks.chosen().ok_or("no disk is chosen")?;
    let (near, far) = (super::beside(project)?, k.mount.join(k.folder(project)));
    let (from, to) = if to_disk { (near, far) } else { (far, near) };
    let target = to.join(path.strip_prefix(&from).map_err(|e| e.to_string())?);
    super::present(&target)?;
    if target.symlink_metadata().is_ok() {
        return Err(tr!(format!("W nowym miejscu coś już jest: {}", target.display()), format!("There is something in the new place already: {}", target.display())));
    }
    let above = target.parent().ok_or("no folder for the worktree")?;
    std::fs::create_dir_all(above).map_err(|e| e.to_string())?;
    let free = disks.system.space(above).unwrap_or_default().0;
    if free < found.bytes.saturating_add(SPARE) {
        return Err(tr!("Na docelowym dysku jest za mało miejsca.", "There is too little space on the target disk.").into());
    }
    let state = |at: &Path| -> Result<(String, String, String), String> {
        Ok((
            git(at, &["rev-parse", "HEAD"])?,
            git(at, &["status", "--porcelain", "-z", "--untracked-files=all"])?,
            git(at, &["diff", "HEAD", "--binary", "--no-ext-diff", "--no-textconv"])?,
        ))
    };
    let before = state(path)?;
    disks.claim(project, &target)?;
    let copied = || -> Result<(), String> {
        let out = crate::within::output(Command::new("cp").arg("-a").arg(path).arg(&target), Duration::from_secs(3600))?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
        }
        git(project, &["worktree", "repair", "--", &target.to_string_lossy()])?;
        crate::orchestrator::verify_worktree_link(project, &target)?;
        // The index knows the old files; without this every file looks changed for a moment.
        let _ = git(&target, &["update-index", "-q", "--refresh"]);
        let used = used();
        if state(&target)? != before || used.iter().any(|u| u.starts_with(path)) {
            return Err(tr!("Pliki zmieniły się w trakcie przenoszenia.", "The files changed while they were moved.").into());
        }
        Ok(())
    };
    if let Err(e) = copied() {
        // Git goes back to the old folder, which nothing has touched, and the copy goes.
        let _ = git(project, &["worktree", "repair", "--", &path.to_string_lossy()]);
        if crate::orchestrator::verify_worktree_link(project, path).is_ok() {
            let _ = std::fs::remove_dir_all(&target);
        }
        return Err(tr!(format!("Nie przeniesiono, worktree zostaje tam, gdzie było: {e}"), format!("Not moved, the worktree stays where it was: {e}")));
    }
    unlock(project, &target);
    super::made(project, &target);
    std::fs::remove_dir_all(path).map_err(|e| {
        tr!(format!("Worktree działa już w {}, ale starego folderu {} nie udało się usunąć w całości: {e}", target.display(), path.display()),
            format!("The worktree already works in {}, but the old folder {} was not removed in full: {e}", target.display(), path.display()))
    })?;
    // Groups that are empty now; a folder with anything in it stays.
    for folder in path.ancestors().skip(1).take_while(|f| f.starts_with(&from)) {
        if std::fs::remove_dir(folder).is_err() {
            break;
        }
    }
    Ok(target)
}
