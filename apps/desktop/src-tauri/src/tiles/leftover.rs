//! The worktree of a session that its lead has closed. Desk made the folder for that session, so it goes too, but only
//! when nothing in it can be lost. Git itself removes it, never by force, and the branch stays.
use super::{checkout, work_taken_over};
use crate::orchestrator::{self, git};
use crate::{discovery, worktree_disk};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// The group that `create_worktree` takes when nobody names one. No workflow has it.
const GROUP: &str = "mcp";
/// What the agent and its servers get to end after the session is closed.
pub(crate) const PATIENCE: Duration = Duration::from_secs(4);
/// Ignored folders that an install or a build makes again.
const MADE_AGAIN: &[&str] = &[
    "node_modules", "target", "dist", "build", "coverage", ".next", ".nuxt", ".output", ".svelte-kit", ".turbo", ".vite", ".expo",
    ".parcel-cache", ".gradle", "DerivedData", "Pods", "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".venv", "venv",
];
/// Of those, the ones full of other people's files, where a key is an example and not the owner's.
const PACKAGES: &[&str] = &["node_modules", "target", "Pods", ".venv", "venv"];
const KEYS: &[&str] = &["pem", "key", "p12", "pfx", "jks", "keystore", "mobileprovision"];

/// What became of the folder of a closed session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Folder {
    pub path: PathBuf,
    /// Why it is still there.
    pub kept: Option<String>,
}

fn made_again(file: &str) -> bool {
    let clean = file.trim_start_matches("./");
    if matches!(clean, ".desk/artifacts/.gitignore" | ".desk/.gitignore" | ".desk/artifacts/README.md") {
        return true;
    }
    let name = clean.trim_end_matches('/').rsplit('/').next().unwrap_or_default();
    let inside = |folders: &[&str]| clean.split('/').any(|part| folders.contains(&part));
    let end = Path::new(name).extension().and_then(|e| e.to_str()).unwrap_or_default();
    if (name.starts_with(".env") || KEYS.contains(&end)) && !inside(PACKAGES) {
        return false;
    }
    inside(MADE_AGAIN) || matches!(name, ".DS_Store" | "Thumbs.db" | ".eslintcache") || matches!(end, "tsbuildinfo" | "pyc")
}

/// Removes the worktree `child`. An error says why it stays. `used`: the folders in which sessions and programs work now.
pub(crate) fn clear(state: &Path, lead: &Path, child: &Path, used: impl Fn() -> Result<Vec<PathBuf>, String>, patience: Duration) -> Result<(), String> {
    let real = |p: &Path| p.canonicalize().map(discovery::strip_verbatim_on_windows);
    let foreign = || tr!("to nie jest worktree, który Desk założył dla podsesji", "it is not a worktree that Desk made for a session").to_string();
    worktree_disk::present(child)?;
    let path = real(child).map_err(|_| tr!("tego katalogu już nie ma", "the folder is already gone").to_string())?;
    if real(lead).is_ok_and(|lead| lead.starts_with(&path)) {
        return Err(tr!("to katalog, w którym pracuje sesja prowadząca", "it is the folder of the leading session").into());
    }
    let project = discovery::project_of(&path);
    let entry = worktree_disk::entries(&project)?.into_iter().skip(1).find(|e| real(&e.path).is_ok_and(|p| p == path)).ok_or_else(foreign)?;
    let (group, name) = worktree_disk::roots(&project).iter().find_map(|root| {
        let rel = path.strip_prefix(real(root).ok()?).ok()?;
        let (group, name) = rel.to_str()?.split_once(std::path::MAIN_SEPARATOR)?;
        (orchestrator::safe_id(group) && orchestrator::safe_id(name)).then(|| (group.to_string(), name.to_string()))
    }).ok_or_else(foreign)?;
    if group != GROUP && !checkout::was_made(state, &path) {
        return Err(foreign());
    }
    let branch = orchestrator::node_branch(&group, &name);
    if entry.branch.as_ref() != Some(&branch) {
        return Err(tr!(format!("nie stoi już na swojej gałęzi {branch}"), format!("it is no longer on its branch {branch}")));
    }
    work_taken_over(&path, lead)?;
    clear_checkout(&project, &entry, &branch, used, patience, false)?;
    checkout::forget_made(state, &path);
    Ok(())
}

/// The caller resolves the exact folder and branch from the swarm's run and copy IDs.
pub(crate) fn clear_swarm(project: &Path, path: &Path, branch: &str, used: impl Fn() -> Result<Vec<PathBuf>, String>, patience: Duration) -> Result<(), String> {
    worktree_disk::present(path)?;
    if !path.exists() {
        return Ok(());
    }
    let entry = worktree_disk::entry(project, path).ok_or("worktree is not registered")?;
    crate::orchestrator::verify_worktree_link(project, &entry.path)?;
    clear_checkout(project, &entry, branch, used, patience, true)
}

fn clear_checkout(project: &Path, entry: &worktree_disk::Entry, branch: &str, used: impl Fn() -> Result<Vec<PathBuf>, String>, patience: Duration, swarm: bool) -> Result<(), String> {
    let path = &entry.path;
    let real = |p: &Path| p.canonicalize().map(discovery::strip_verbatim_on_windows);
    if entry.branch.as_deref() != Some(branch) {
        return Err(tr!(format!("nie stoi już na swojej gałęzi {branch}"), format!("it is no longer on its branch {branch}")));
    }
    if let Some(why) = entry.lock.as_ref().filter(|why| !worktree_disk::is_own_lock(why)) {
        let why = if why.is_empty() { String::new() } else { format!(": {why}") };
        return Err(tr!(format!("ktoś zablokował go w gicie (git worktree lock){why}"), format!("somebody locked it in git (git worktree lock){why}")));
    }
    // Whatever the owner's git is set to show.
    if !git(path, &["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"])?.trim().is_empty() {
        return Err(tr!("są w nim niezatwierdzone zmiany albo nowe pliki", "it has uncommitted changes or new files").into());
    }
    let ignored = git(path, &["ls-files", "--others", "--ignored", "--exclude-standard", "-z"])?;
    let env = |file: &str| file.rsplit('/').next().is_some_and(|n| n.starts_with(".env"));
    let tracked = if swarm { git(path, &["ls-files", "-z"])? } else { String::new() };
    let mut only_here = ignored.split('\0').filter(|file| !file.is_empty() && (!made_again(file) || swarm && env(file)))
        .chain(tracked.split('\0').filter(|file| env(file)));
    if let Some(first) = only_here.next() {
        let more = only_here.count();
        let list = if more > 0 { tr!(format!("{first} i {more} innych"), format!("{first} and {more} more")) } else { first.to_string() };
        return Err(tr!(format!("są w nim pliki, które git pomija i których nie ma nigdzie indziej: {list}"), format!("it has files that git ignores and that are nowhere else: {list}")));
    }
    let until = Instant::now() + patience;
    while used()?.iter().any(|folder| real(folder).unwrap_or_else(|_| folder.clone()).starts_with(path)) {
        if Instant::now() >= until {
            return Err(tr!("pracuje w nim inna sesja albo program", "another session or a program works in it").into());
        }
        std::thread::sleep(Duration::from_millis(300).min(patience));
    }
    orchestrator::remove_made_worktree(project, path, branch)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Desk {
        _tmp: tempfile::TempDir,
        root: PathBuf,
        state: PathBuf,
    }

    impl Desk {
        fn new() -> Self {
            let tmp = tempfile::tempdir().unwrap();
            let base = discovery::strip_verbatim_on_windows(tmp.path().canonicalize().unwrap());
            let (root, state) = (base.join("shop"), base.join("state"));
            for dir in [&root, &state] { std::fs::create_dir(dir).unwrap(); }
            git(&root, &["init", "-q", "-b", "main"]).unwrap();
            for (key, value) in [("user.name", "t"), ("user.email", "t@example.test"), ("commit.gpgsign", "false"), ("core.excludesFile", "")] {
                git(&root, &["config", key, value]).unwrap();
            }
            std::fs::write(root.join(".gitignore"), "node_modules/\ndist/\n.env\nresults/\n*.pem\n").unwrap();
            git(&root, &["add", "-A"]).unwrap();
            git(&root, &["commit", "-qm", "start"]).unwrap();
            Self { _tmp: tmp, root, state }
        }

        /// A worktree with one commit, which `main` has too.
        fn merged(&self, name: &str) -> PathBuf {
            let path = orchestrator::create_worktree(&self.root, GROUP, name).unwrap();
            self.commit(&path);
            git(&self.root, &["merge", "-q", "--ff-only", &format!("wf/{GROUP}/{name}")]).unwrap();
            path
        }

        fn commit(&self, at: &Path) { git(at, &["commit", "--allow-empty", "-qm", "work"]).unwrap(); }

        fn clear_when(&self, child: &Path, used: Vec<PathBuf>) -> Result<(), String> {
            clear(&self.state, &self.root, child, || Ok(used.clone()), Duration::ZERO)
        }

        fn clear(&self, child: &Path) -> Result<(), String> { self.clear_when(child, vec![self.root.clone()]) }

        /// It stays with everything in it, and git still knows it.
        fn stays(&self, child: &Path, why: &str) {
            let said = self.clear(child).unwrap_err();
            assert!(said.contains(why), "{said}");
            assert!(child.join(".git").exists() && worktree_disk::entry(&self.root, child).is_some());
        }
    }

    #[test]
    fn a_finished_worktree_goes_and_its_branch_stays() {
        let d = Desk::new();
        let path = d.merged("a");
        for file in ["node_modules/x/index.js", "node_modules/x/test/key.pem", "dist/app.js"] {
            std::fs::create_dir_all(path.join(file).parent().unwrap()).unwrap();
            std::fs::write(path.join(file), "x").unwrap();
        }
        d.clear(&path).unwrap();
        assert!(!path.exists());
        assert!(worktree_disk::entry(&d.root, &path).is_none());
        assert!(git(&d.root, &["rev-parse", "--verify", "refs/heads/wf/mcp/a"]).is_ok());
        assert!(d.clear(&path).unwrap_err().contains("już nie ma"));
    }

    #[test]
    fn nothing_that_could_be_lost_goes() {
        let d = Desk::new();
        // Not committed, also when git is set not to show new files.
        let path = d.merged("new");
        std::fs::write(path.join("notes.txt"), "x").unwrap();
        git(&d.root, &["config", "status.showUntrackedFiles", "no"]).unwrap();
        d.stays(&path, "niezatwierdzone");
        let path = d.merged("changed");
        std::fs::write(path.join(".gitignore"), "").unwrap();
        d.stays(&path, "niezatwierdzone");
        // Commits that only its own branch has.
        let path = d.merged("ahead");
        d.commit(&path);
        d.stays(&path, "wf/mcp/ahead");
        // Ignored files that nothing makes again.
        for (name, file) in [("env", ".env"), ("results", "results/run.csv"), ("key", "dist/sign.pem"), ("built-env", "dist/.env")] {
            let path = d.merged(name);
            std::fs::create_dir_all(path.join(file).parent().unwrap()).unwrap();
            std::fs::write(path.join(file), "x").unwrap();
            d.stays(&path, file);
        }
    }

    #[test]
    fn a_folder_that_somebody_uses_or_locked_stays() {
        let d = Desk::new();
        let path = d.merged("used");
        std::fs::create_dir(path.join("app")).unwrap();
        assert!(d.clear_when(&path, vec![path.join("app")]).unwrap_err().contains("inna sesja albo program"));
        // Who works there is not known.
        assert!(clear(&d.state, &d.root, &path, || Err("lsof".into()), Duration::ZERO).is_err());
        // A folder whose name only begins the same is another one.
        let other = d.merged("used-2");
        git(&d.root, &["worktree", "lock", "--reason", "mine", path.to_str().unwrap()]).unwrap();
        d.stays(&path, "mine");
        git(&d.root, &["worktree", "unlock", path.to_str().unwrap()]).unwrap();
        // The lock that Desk itself puts on a worktree on another disk.
        git(&d.root, &["worktree", "lock", "--reason", "Desk: leży na dysku „agents”", path.to_str().unwrap()]).unwrap();
        d.clear_when(&path, vec![other.clone()]).unwrap();
        assert!(!path.exists() && other.exists());
    }

    #[test]
    fn only_a_worktree_that_desk_made_for_a_session_goes() {
        let d = Desk::new();
        assert!(d.clear(&d.root).is_err());
        let own = d.root.with_file_name("own");
        git(&d.root, &["worktree", "add", "-q", "-b", "own", own.to_str().unwrap(), "main"]).unwrap();
        git(&d.root, &["branch", "copy", "own"]).unwrap();
        d.stays(&own, "nie jest worktree");
        // The same place in the tree as a step of a workflow, unless the tool made it.
        let step = orchestrator::create_worktree(&d.root, "flow", "step").unwrap();
        d.stays(&step, "nie jest worktree");
        checkout::made(&d.state, &step);
        // The agent went over to another branch there.
        git(&step, &["switch", "-q", "-c", "elsewhere"]).unwrap();
        d.stays(&step, "wf/flow/step");
        git(&step, &["switch", "-q", "wf/flow/step"]).unwrap();
        // The lead itself works in it.
        assert!(clear(&d.state, &step, &step, || Ok(vec![]), Duration::ZERO).unwrap_err().contains("prowadząca"));
        d.clear(&step).unwrap();
        assert!(!step.exists() && !checkout::was_made(&d.state, &step));
        // A folder without a repository.
        assert!(d.clear(&d.state).is_err() && d.state.exists());
    }

    #[test]
    fn desk_artifacts_gitignore_does_not_block_cleanup() {
        let d = Desk::new();
        std::fs::write(d.root.join(".gitignore"), "node_modules/\ndist/\n.env\n.desk/\n").unwrap();
        git(&d.root, &["add", ".gitignore"]).unwrap();
        git(&d.root, &["commit", "-qm", "ignore desk"]).unwrap();

        let path = d.merged("desk-meta");
        std::fs::create_dir_all(path.join(".desk/artifacts")).unwrap();
        std::fs::write(path.join(".desk/artifacts/.gitignore"), "*\n").unwrap();
        d.clear(&path).unwrap();
        assert!(!path.exists());

        // User file inside .desk/artifacts/ is still protected.
        let kept = d.merged("desk-user");
        std::fs::create_dir_all(kept.join(".desk/artifacts")).unwrap();
        std::fs::write(kept.join(".desk/artifacts/notes.txt"), "important").unwrap();
        d.stays(&kept, ".desk/artifacts/notes.txt");
    }
}
