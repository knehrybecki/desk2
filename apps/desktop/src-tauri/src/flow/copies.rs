//! Code copies: git worktrees next to the project, each on its own branch
//! `wf/<run>/<copy>`. Desk alone turns the work in them into commits, and joins the
//! copies of single parts into the one they started from.
mod home;
pub use home::{approach, diff, move_main, proof_tip, summary};

use super::def::ASIDE;
use crate::orchestrator::{create_worktree, git, identity_args, node_branch, remove_worktree, verify_worktree_link, worktree_folder};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Where the copy started and its last commit made by Desk. Git keeps such refs
/// with the worktree: they are no branches, and they go away together with it.
pub const START: &str = "refs/worktree/desk/start";
const LAST: &str = "refs/worktree/desk/last";
/// The joined work that was pulled into the copy of a part and clashed with it.
const PULLED: &str = "refs/worktree/desk/pulled";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CodeCopy {
    /// Where a session works: the project's own folder inside the copy.
    pub dir: PathBuf,
    pub branch: String,
}

/// How joining a part ended.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Joined {
    /// The commit that has the part in it.
    Done(String),
    /// Files both sides changed. The clash is laid out in the copy of the part.
    Conflict(Vec<String>),
}

/// A fresh correction starts at the tested commit, even if the owner's checkout moved.
pub fn seed_copy(project: &Path, run: &str, copy: &str, from: &str) -> Result<(), String> {
    let (top, _) = place(project)?;
    let branch = format!("refs/heads/{}", node_branch(run, copy));
    if let Some(tip) = at(&top, &branch) {
        if !within(&top, from, &tip) {
            return Err(tr!("Gałąź poprawki nie pochodzi od sprawdzonego wyniku.", "The correction branch does not start from the tested result.").into());
        }
    } else {
        git(&top, &["update-ref", &branch, from, ""])?;
    }
    Ok(())
}

/// The copy of one part, which starts from what is joined in `into` so far.
pub fn make_part(project: &Path, run: &str, copy: &str, into: &str) -> Result<CodeCopy, String> {
    let shared = make(project, run, into)?;
    let (top, inner) = place(project)?;
    let path = worktree_folder(&top, run, copy)?;
    if !path.is_dir() || at(&path, START).is_none() {
        // The branch of a copy whose folder was deleted by hand has work on it: leave it there.
        let fresh = at(&top, &format!("refs/heads/{}", node_branch(run, copy))).is_none();
        let path = create_worktree(&top, run, copy)?;
        if fresh || at(&path, "HEAD") == at(&top, "HEAD") {
            let from = last(&root(&top, &shared.dir, &shared.branch)?, &shared.branch)?;
            git(&path, &["reset", "--quiet", "--hard", &from])?;
            if !inner.is_empty() {
                std::fs::create_dir_all(path.join(inner)).map_err(|e| e.to_string())?;
            }
        }
    }
    make(project, run, copy)
}

/// The copy of this run, new or as its sessions left it.
pub fn make(project: &Path, run: &str, copy: &str) -> Result<CodeCopy, String> {
    let (top, inner) = place(project)?;
    let (path, branch) = (worktree_folder(&top, run, copy)?, node_branch(run, copy));
    if !inner.is_empty() && git(&top, &["cat-file", "-e", &format!("HEAD:{inner}")]).is_err() {
        return Err(tr!(
            format!("Folderu „{inner}” nie ma w ostatnim commicie projektu."),
            format!("The folder \"{inner}\" is not in the last commit of the project.")
        ));
    }
    // A session may have left it on another branch.
    if path.is_dir() && root(&top, &path, &branch).is_ok() {
        stand_on(&path, &branch)?;
    }
    let path = create_worktree(&top, run, copy)?;
    for mark in [START, LAST] {
        if at(&path, mark).is_none() {
            git(&path, &["update-ref", mark, "HEAD"])?;
        }
    }
    let dir = if inner.is_empty() { path } else { path.join(inner) };
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(CodeCopy { dir, branch })
}

/// Everything that changed since the last commit of Desk, as one commit;
/// commits the agent made on the way become part of it.
pub fn commit(project: &Path, dir: &Path, branch: &str, message: &str) -> Result<Option<String>, String> {
    save_commit(project, dir, branch, message, false)
}

pub fn commit_swarm(project: &Path, dir: &Path, branch: &str, message: &str) -> Result<Option<String>, String> {
    save_commit(project, dir, branch, message, true)
}

fn save_commit(project: &Path, dir: &Path, branch: &str, message: &str, swarm: bool) -> Result<Option<String>, String> {
    patiently(|| {
        let root = root(project, dir, branch)?;
        let last = last(&root, branch)?;
        let tree = tree(&root)?;
        // The author has brought both sides together, perhaps by keeping one of them as it was.
        let pulled = at(&root, PULLED).filter(|p| at(&root, &format!("{last}^2")).as_ref() != Some(p));
        let new = if pulled.is_some() || tree != tree_of(&root, &last)? {
            let parents: Vec<&str> = std::iter::once(last.as_str()).chain(pulled.as_deref()).collect();
            let title = if swarm { describe_files(&root, &last, &tree, message)? } else { message.into() };
            Some(write(&root, &tree, &parents, &title)?)
        } else {
            // Desk went down right after this very commit and asks for it again.
            let done = if at(&root, START).is_some_and(|start| start != last) {
                let saved = git(&root, &["log", "-1", "--format=%B", &last])?;
                // In the same worktree the previous commit's parent is the diff base used on the first attempt.
                let described = swarm.then(|| describe_files(&root, &format!("{last}^1"), &tree, message)).transpose()?;
                saved.trim() == message.trim() || described.as_ref().is_some_and(|text| saved.trim() == text.trim())
            } else {
                false
            };
            done.then(|| last.clone())
        };
        settle(&root, branch, new.as_deref().unwrap_or(&last), "--mixed")?;
        forget(&root, PULLED);
        Ok(new)
    })
}

/// Discards all uncommitted changes of a rejected measurement round strictly inside
/// the isolated workflow worktree copy. Refuses to touch the owner's main project folder.
pub fn discard_round(project: &Path, dir: &Path, branch: &str) -> Result<(), String> {
    let (top, _) = place(project)?;
    let top_canon = top.canonicalize().unwrap_or(top);
    let root = root(project, dir, branch)?;
    let root_canon = root.canonicalize().unwrap_or_else(|_| root.clone());
    if root_canon == top_canon {
        return Err("Odmowa cofnięcia zmian: ścieżka wskazuje na główny folder projektu, a nie kopię workflow.".into());
    }
    let last = last(&root, branch)?;
    git(&root, &["reset", "--quiet", "--hard", &last])?;
    git(&root, &["clean", "-fd", "-q"])?;
    forget(&root, PULLED);
    Ok(())
}

/// Joins the checked commits of the part in `copy` into the shared copy `into`. When both
/// changed the same, the shared copy stays as it was and the part gets the clash to solve.
pub fn join(project: &Path, run: &str, copy: &str, into: &str, message: &str) -> Result<(CodeCopy, Joined), String> {
    let (part, shared) = (make(project, run, copy)?, make(project, run, into)?);
    let joined = patiently(|| {
        let (from, to) = (root(project, &part.dir, &part.branch)?, root(project, &shared.dir, &shared.branch)?);
        let (theirs, ours) = (last(&from, &part.branch)?, last(&to, &shared.branch)?);
        // Desk went down right after this very step and asks for it again.
        if within(&to, &theirs, &ours) {
            return Ok(Joined::Done(ours));
        }
        if at(&from, PULLED).as_ref() == Some(&ours) {
            return clashes(&from).map(Joined::Conflict);
        }
        let marked = left_markers(&to, &ours, &theirs)?;
        if !marked.is_empty() {
            return Ok(Joined::Conflict(marked));
        }
        // A session that only reads may still have left something behind.
        tidy(&to, &shared.branch, run, into)?;
        if start_merge(&to, &theirs)?.is_empty() {
            let tree = git(&to, &["write-tree"])?.trim().to_string();
            let message = describe_files(&to, &ours, &tree, message)?;
            let new = write(&to, &tree, &[&ours, &theirs], &message)?;
            settle(&to, &shared.branch, &new, "--hard")?;
            return Ok(Joined::Done(new));
        }
        let files = clashes(&to)?;
        settle(&to, &shared.branch, &ours, "--hard")?;
        if at(&from, "MERGE_HEAD").as_ref() != Some(&ours) {
            tidy(&from, &part.branch, run, copy)?;
        }
        settle(&from, &part.branch, &theirs, "--hard")?;
        start_merge(&from, &ours)?;
        // What the part changes is from now on what it changes in the joined work.
        git(&from, &["update-ref", START, &ours])?;
        git(&from, &["update-ref", PULLED, &ours])?;
        Ok(Joined::Conflict(files))
    })?;
    Ok((shared, joined))
}

/// Removes the folder of a joined part. Its branch remains available after the run.
pub fn drop_joined(project: &Path, run: &str, copy: &str, into: &str, used: impl Fn() -> Result<Vec<PathBuf>, String>, patience: Duration) -> Result<(), String> {
    let (top, _) = place(project)?;
    let (path, branch) = (worktree_folder(&top, run, copy)?, node_branch(run, copy));
    if path.exists() {
        let own = at(&top, &format!("refs/heads/{branch}"));
        let all = at(&top, &format!("refs/heads/{}", node_branch(run, into)));
        if !own.zip(all).is_some_and(|(own, all)| within(&top, &own, &all)) {
            return Err(tr!("są w niej zmiany, których nie ma w złączonej pracy.", "it has changes that the joined work does not have.").into());
        }
    }
    drop_swarm_checkout(&top, &path, &branch, used, patience)
}

/// Removes the folder of a swarm copy once nothing uses it. Its branch keeps the work.
pub fn drop_folder(project: &Path, run: &str, copy: &str, used: impl Fn() -> Result<Vec<PathBuf>, String>, patience: Duration) -> Result<(), String> {
    let (top, _) = place(project)?;
    let (path, branch) = (worktree_folder(&top, run, copy)?, node_branch(run, copy));
    drop_swarm_checkout(&top, &path, &branch, used, patience)
}

fn drop_swarm_checkout(top: &Path, path: &Path, branch: &str, used: impl Fn() -> Result<Vec<PathBuf>, String>, patience: Duration) -> Result<(), String> {
    crate::tiles::leftover::clear_swarm(top, path, branch, used, patience)?;
    if let Some(run_folder) = path.parent() {
        // A retained checkout, or anything else the owner put here, keeps the directory.
        let _ = std::fs::remove_dir(run_folder);
    }
    Ok(())
}

/// Files of the project that differ in the copy from where its part began, saved or not.
pub fn touched(project: &Path, dir: &Path, branch: &str) -> Result<Vec<String>, String> {
    let root = root(project, dir, branch)?;
    let start = at(&root, START).ok_or("the start of the copy is not known")?;
    // Only a look: the session may be using git at the same moment.
    let look = |args: &[&str]| names(dir, &[&["--no-optional-locks"], args].concat());
    let mut files = look(&["diff", "--name-only", "--no-ext-diff", "--no-renames", "--ignore-submodules=all", "--relative", "-z", &start])?;
    files.extend(look(&["ls-files", "--others", "--exclude-standard", "-z"])?);
    files.sort();
    files.dedup();
    Ok(files)
}

/// The top folder of a copy, and the last commit in it that the owner's own branch has too.
pub fn ground(project: &Path, dir: &Path, branch: &str) -> Result<(PathBuf, String), String> {
    let root = root(project, dir, branch)?;
    let last = last(&root, branch)?;
    Ok((root, git(project, &["merge-base", "HEAD", &last])?.trim().to_string()))
}

/// Is `commit` a part of the history of `of`?
fn within(root: &Path, commit: &str, of: &str) -> bool {
    git(root, &["merge-base", "--is-ancestor", commit, of]).is_ok()
}

fn forget(root: &Path, name: &str) {
    let _ = git(root, &["update-ref", "-d", name]);
}

/// Files that lie in the copy although nobody was to change them go on a branch of their own.
fn tidy(root: &Path, branch: &str, run: &str, copy: &str) -> Result<(), String> {
    let last = last(root, branch)?;
    let tree = tree(root)?;
    if tree != tree_of(root, &last)? {
        let to = format!("refs/heads/wf/{run}/{ASIDE}{copy}");
        let before = at(root, &to);
        let message = tr!("Odłożone: niezapisane pliki z kopii", "Set aside: unsaved files of the copy");
        let new = write(root, &tree, &[before.as_ref().unwrap_or(&last)], message)?;
        git(root, &["update-ref", &to, &new])?;
    }
    settle(root, branch, &last, "--hard")
}

/// Merges without a commit; the files that clash.
fn start_merge(root: &Path, other: &str) -> Result<Vec<String>, String> {
    let mut args = identity_args(root);
    args.extend(["-c", "rerere.enabled=false", "-c", "merge.conflictStyle=merge", "-c", "commit.gpgsign=false"]);
    args.extend(["merge", "--quiet", "--no-ff", "--no-commit", "--no-edit", other]);
    match git(root, &args) {
        Ok(_) => Ok(vec![]),
        Err(e) => {
            let files = clashes(root)?;
            if !files.is_empty() {
                return Ok(files);
            }
            // Not a clash: something kept git from merging at all.
            let _ = git(root, &["merge", "--abort"]);
            Err(if e.is_empty() { tr!("git nie złączył zmian.", "git did not join the changes.").into() } else { e })
        }
    }
}

/// From the index alone: `git diff` would look for changes in a repository inside the copy,
/// by the settings of that repository.
fn clashes(root: &Path) -> Result<Vec<String>, String> {
    // "mode object stage\tpath", up to three times for one file.
    let mut files: Vec<String> = names(root, &["ls-files", "--unmerged", "-z"])?.iter().filter_map(|e| Some(e.split_once('\t')?.1.to_string())).collect();
    files.dedup();
    Ok(files)
}

fn names(root: &Path, args: &[&str]) -> Result<Vec<String>, String> {
    git(root, args).map(|s| s.split('\0').filter(|n| !n.is_empty()).map(str::to_string).collect())
}

/// Files where the author of a clash forgot the markers.
fn left_markers(root: &Path, ours: &str, theirs: &str) -> Result<Vec<String>, String> {
    let solved = git(root, &["rev-list", "--merges", "--max-count=1", &format!("{ours}..{theirs}")])?;
    if solved.trim().is_empty() {
        return Ok(vec![]);
    }
    let changed = names(root, &["diff", "--name-only", "--diff-filter=d", "-z", ours, theirs])?;
    if changed.is_empty() {
        return Ok(vec![]);
    }
    let marked = |commit: &str| -> Vec<String> {
        let mut args = vec!["--literal-pathspecs", "grep", "-l", "-z", "-I", "-e", "^<<<<<<< ", "-e", "^>>>>>>> ", commit, "--"];
        args.extend(changed.iter().map(String::as_str));
        // With nothing found git ends with an error.
        let found = names(root, &args).unwrap_or_default();
        found.into_iter().filter_map(|n| n.strip_prefix(&format!("{commit}:")).map(str::to_string)).collect()
    };
    let before = marked(ours);
    Ok(marked(theirs).into_iter().filter(|n| !before.contains(n)).collect())
}

/// The same, but on the branch `to`, and the copy goes back to its last good commit.
pub fn set_aside(project: &Path, dir: &Path, branch: &str, to: &str, message: &str) -> Result<Option<String>, String> {
    patiently(|| {
        let root = root(project, dir, branch)?;
        let last = last(&root, branch)?;
        let tree = tree(&root)?;
        let target = format!("refs/heads/{to}");
        // It is there when an earlier try saved the work and could not clean the copy, or
        // when Desk went down right after both.
        let before = at(&root, &target);
        let mut saved = before.clone();
        if tree != tree_of(&root, &last)? {
            saved = match &before {
                Some(b) if tree_of(&root, b)? == tree => before,
                _ => {
                    let new = write(&root, &tree, &[before.as_ref().unwrap_or(&last)], message)?;
                    git(&root, &["update-ref", &target, &new, before.as_deref().unwrap_or("")])?;
                    Some(new)
                }
            };
        }
        settle(&root, branch, &last, "--hard")?;
        forget(&root, PULLED);
        Ok(saved)
    })
}

/// Removes a copy in which nobody has changed anything, with its branch.
pub fn drop_empty(project: &Path, run: &str, copy: &str) -> Result<(), String> {
    let (top, _) = place(project)?;
    let (path, branch) = (worktree_folder(&top, run, copy)?, node_branch(run, copy));
    if path.is_dir() {
        let root = root(&top, &path, &branch)?;
        let start = at(&root, START).ok_or("the start of the copy is not known")?;
        let head = format!("refs/heads/{branch}");
        if [at(&root, "HEAD"), at(&root, &head)] != [Some(start.clone()), Some(start.clone())] {
            return Err("there are commits in the copy".into());
        }
        // Git itself refuses when a file has changed.
        remove_worktree(&top, run, copy)?;
        git(&top, &["update-ref", "-d", &head, &start])?;
    }
    // Only folders with nothing in them can be removed this way.
    for folder in path.ancestors().skip(1).take(2) {
        let _ = std::fs::remove_dir(folder);
    }
    Ok(())
}

fn path_of(dir: &Path, what: &str) -> Result<PathBuf, String> {
    git(dir, &["rev-parse", "--path-format=absolute", what]).map(|s| PathBuf::from(s.trim_end_matches(['\r', '\n'])))
}

/// The repository of the project, and the project's folder in it (empty: the same folder).
fn place(project: &Path) -> Result<(PathBuf, String), String> {
    let inner = git(project, &["rev-parse", "--show-prefix"])?;
    Ok((path_of(project, "--show-toplevel")?, inner.trim_end_matches(['\r', '\n', '/']).to_string()))
}

/// The top folder of the project's copy on `branch`, or an error when `dir` is anything else.
/// Without a `.git` of its own git would go on to the repository around it, and with a
/// changed one to a repository whose settings name programs for git to run.
pub(super) fn root(project: &Path, dir: &Path, branch: &str) -> Result<PathBuf, String> {
    let dir = dir.ancestors().find(|d| d.is_dir()).unwrap_or(dir);
    let top = path_of(dir, "--show-toplevel")?;
    let named = branch.strip_prefix("wf/").is_some_and(|name| top.ends_with(name));
    if !named || verify_worktree_link(project, &top).is_err() {
        return Err(tr!(format!("{} nie jest kopią kodu tego workflow.", dir.display()), format!("{} is not a code copy of this workflow.", dir.display())));
    }
    Ok(top)
}

fn at(root: &Path, name: &str) -> Option<String> {
    git(root, &["rev-parse", "--verify", "--quiet", &format!("{name}^{{commit}}")]).ok().map(|s| s.trim().to_string())
}

fn last(root: &Path, branch: &str) -> Result<String, String> {
    at(root, LAST).or_else(|| at(root, &format!("refs/heads/{branch}"))).ok_or_else(|| "the copy has no commit".into())
}

/// Everything in the copy except what git ignores. The project's own filters run here, as
/// they do for any commit in it: without them git-crypt would save secrets in the open.
///
/// A repository inside the copy (a submodule, or one an agent made) has settings of its
/// own, and `add` would look for changes in it by them. It is asked only for its commit.
fn tree(root: &Path) -> Result<String, String> {
    let staged = git(root, &["ls-files", "--stage", "-z"])?;
    let inner: Vec<&str> = staged.split('\0').filter(|e| e.starts_with("160000 ")).filter_map(|e| e.split_once('\t')).map(|(_, path)| path).collect();
    let skip: Vec<String> = inner.iter().map(|path| format!(":(exclude,literal){path}")).collect();
    let mut add = vec!["add", "-A", "--", "."];
    add.extend(skip.iter().map(String::as_str));
    git(root, &add)?;
    if !inner.is_empty() {
        let mut moved = vec!["update-index", "--add", "--remove", "--"];
        moved.extend(&inner);
        git(root, &moved)?;
    }
    git(root, &["write-tree"]).map(|s| s.trim().to_string())
}

fn tree_of(root: &Path, commit: &str) -> Result<String, String> {
    git(root, &["rev-parse", "--verify", &format!("{commit}^{{tree}}")]).map(|s| s.trim().to_string())
}

/// Add changed paths from the tree Git will really save to the subject.
fn describe_files(root: &Path, base: &str, tree: &str, message: &str) -> Result<String, String> {
    let names = git(root, &["diff", "--name-only", "-z", "--no-renames", base, tree, "--"])?;
    let mut files = names.split_terminator('\0').filter(|name| !name.is_empty());
    let Some(first) = files.next() else { return Ok(message.into()) };
    let (title, body) = message.split_once('\n').unwrap_or((message, ""));
    let safe = super::prompt::plain(first).replace(['\n', '\t'], " ");
    let file: String = safe.chars().take(56).collect();
    let remaining = files.count();
    let suffix = if remaining == 0 { String::new() } else { format!(" (+{remaining})") };
    Ok(format!("{title} · {file}{suffix}\n{body}"))
}

/// Neither hooks nor a question for a signing password: nobody is there at night.
fn write(root: &Path, tree: &str, parents: &[&str], message: &str) -> Result<String, String> {
    let mut args = identity_args(root);
    args.extend(["commit-tree", tree]);
    args.extend(parents.iter().flat_map(|p| ["-p", *p]));
    args.extend(["-m", message]);
    git(root, &args).map(|s| s.trim().to_string())
}

/// Puts HEAD on the copy's branch. The files stay as they are.
fn stand_on(root: &Path, branch: &str) -> Result<(), String> {
    let head = format!("refs/heads/{branch}");
    if git(root, &["symbolic-ref", "--quiet", "HEAD"]).is_ok_and(|h| h.trim() == head) {
        return Ok(());
    }
    let _ = git(root, &["rebase", "--quit"]);
    if at(root, &head).is_none() {
        git(root, &["update-ref", &head, &last(root, branch)?])?;
    }
    git(root, &["symbolic-ref", "HEAD", &head]).map(|_| ())
}

fn settle(root: &Path, branch: &str, commit: &str, how: &str) -> Result<(), String> {
    stand_on(root, branch)?;
    git(root, &["update-ref", &format!("refs/heads/{branch}"), commit])?;
    git(root, &["update-ref", LAST, commit])?;
    // Also ends a merge that was left open.
    git(root, &["reset", "--quiet", how]).map(|_| ())
}

/// Another git may be at work in the copy for a moment.
fn patiently<T>(act: impl Fn() -> Result<T, String>) -> Result<T, String> {
    let mut result = act();
    for _ in 0..4 {
        if !result.as_ref().is_err_and(|e| e.contains("index.lock")) {
            break;
        }
        wait_for_git();
        result = act();
    }
    result
}

#[cfg(not(test))]
fn wait_for_git() {
    std::thread::sleep(Duration::from_millis(400));
}

/// In a test the other git does its part in place of the wait.
#[cfg(test)]
fn wait_for_git() {
    tests::OTHER_GIT.with_borrow_mut(|act| act());
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    thread_local! {
        /// What the other git does while a commit waits for it.
        pub(super) static OTHER_GIT: std::cell::RefCell<Box<dyn FnMut()>> =
            std::cell::RefCell::new(Box::new(|| std::thread::sleep(Duration::from_millis(400))));
    }

    const RUN: &str = "nocne-1222-2300";

    fn run_git(dir: &Path, args: &[&str]) -> String {
        git(dir, args).unwrap_or_else(|e| panic!("git {args:?}: {e}")).trim().to_string()
    }

    /// A repository with one commit, in a folder of its own.
    fn repo() -> (tempfile::TempDir, PathBuf) {
        let t = tempfile::tempdir().unwrap();
        // Windows: paths as git gives them, without `\\?\`, and files with the line ends they were written with.
        let p = crate::discovery::strip_verbatim_on_windows(t.path().canonicalize().unwrap()).join("sklep");
        fs::create_dir_all(p.join("app")).unwrap();
        run_git(&p, &["init", "-q", "-b", "main"]);
        for (k, v) in [("user.name", "Test"), ("user.email", "test@example.com"), ("commit.gpgsign", "false"), ("core.autocrlf", "false")] {
            run_git(&p, &["config", k, v]);
        }
        fs::write(p.join("a.txt"), "raz\n").unwrap();
        fs::write(p.join("app/b.txt"), "b\n").unwrap();
        fs::write(p.join(".gitignore"), "build/\n").unwrap();
        run_git(&p, &["add", "."]);
        run_git(&p, &["commit", "-qm", "start"]);
        (t, p)
    }

    fn log(dir: &Path, range: &str) -> Vec<String> {
        run_git(dir, &["log", "--format=%s", range]).lines().map(str::to_string).collect()
    }

    #[test]
    fn a_copy_starts_from_head_on_its_own_branch() {
        let (_t, p) = repo();
        fs::write(p.join("a.txt"), "niezapisane\n").unwrap();
        let c = make(&p, RUN, "wspolna").unwrap();
        assert_eq!(c.branch, format!("wf/{RUN}/wspolna"));
        assert_eq!(c.dir, p.parent().unwrap().join("sklep-worktrees").join(RUN).join("wspolna"));
        assert_eq!(fs::read_to_string(c.dir.join("a.txt")).unwrap(), "raz\n");
        assert_eq!(run_git(&c.dir, &["rev-parse", "--abbrev-ref", "HEAD"]), c.branch);
        // The project itself stays as the owner left it.
        assert_eq!(run_git(&p, &["rev-parse", "--abbrev-ref", "HEAD"]), "main");
        assert_eq!(fs::read_to_string(p.join("a.txt")).unwrap(), "niezapisane\n");
        // The next session of the same copy gets the same folder.
        fs::write(c.dir.join("a.txt"), "dwa\n").unwrap();
        assert_eq!(make(&p, RUN, "wspolna").unwrap().dir, c.dir);
        assert_eq!(fs::read_to_string(c.dir.join("a.txt")).unwrap(), "dwa\n");
    }

    #[test]
    fn a_project_inside_a_repository_gets_its_own_folder_of_the_copy() {
        let (_t, p) = repo();
        let c = make(&p.join("app"), RUN, "wspolna").unwrap();
        assert_eq!(c.dir, p.parent().unwrap().join("sklep-worktrees").join(RUN).join("wspolna/app"));
        assert_eq!(fs::read_to_string(c.dir.join("b.txt")).unwrap(), "b\n");
        // A change next to that folder belongs to the work too.
        fs::write(c.dir.join("../a.txt"), "dwa\n").unwrap();
        assert!(commit(&p, &c.dir,&c.branch, "Zmiana").unwrap().is_some());
        assert_eq!(run_git(&p, &["show", &format!("{}:a.txt", c.branch)]), "dwa");
        fs::create_dir(p.join("nowy")).unwrap();
        assert!(make(&p.join("nowy"), RUN, "druga").unwrap_err().contains("nowy"), "not in the last commit yet");
    }

    #[test]
    fn one_case_becomes_one_commit() {
        let (_t, p) = repo();
        let c = make(&p, RUN, "wspolna").unwrap();
        assert_eq!(commit(&p, &c.dir,&c.branch, "Nic").unwrap(), None);
        // The agent commits on its own along the way, and leaves something unfinished.
        fs::write(c.dir.join("a.txt"), "dwa\n").unwrap();
        run_git(&c.dir, &["commit", "-qam", "wip"]);
        fs::write(c.dir.join("nowy.txt"), "n\n").unwrap();
        fs::create_dir(c.dir.join("build")).unwrap();
        fs::write(c.dir.join("build/out"), "x").unwrap();
        let done = commit(&p, &c.dir,&c.branch, "Popraw a\n\n# tytuł w treści\nWorkflow: Nocne").unwrap().unwrap();
        assert_eq!(done, run_git(&p, &["rev-parse", &c.branch]));
        assert_eq!(log(&p, &format!("main..{}", c.branch)), ["Popraw a"]);
        assert!(run_git(&p, &["log", "-1", "--format=%b", &c.branch]).contains("# tytuł w treści"));
        assert_eq!(run_git(&p, &["diff", "--name-only", "main", &c.branch]), "a.txt\nnowy.txt");
        assert_eq!(commit(&p, &c.dir,&c.branch, "Drugi raz").unwrap(), None);
        fs::write(c.dir.join("a.txt"), "trzy\n").unwrap();
        assert!(commit(&p, &c.dir,&c.branch, "Druga").unwrap().is_some());
        assert_eq!(log(&p, &format!("main..{}", c.branch)), ["Druga", "Popraw a"]);
    }

    #[test]
    fn work_done_on_another_branch_comes_back() {
        let (_t, p) = repo();
        let c = make(&p, RUN, "wspolna").unwrap();
        run_git(&c.dir, &["switch", "-qc", "fix/inna"]);
        fs::write(c.dir.join("a.txt"), "dwa\n").unwrap();
        run_git(&c.dir, &["commit", "-qam", "na innej"]);
        assert!(commit(&p, &c.dir,&c.branch, "Popraw").unwrap().is_some());
        assert_eq!(run_git(&c.dir, &["rev-parse", "--abbrev-ref", "HEAD"]), c.branch);
        assert_eq!(run_git(&p, &["show", &format!("{}:a.txt", c.branch)]), "dwa");
        assert_eq!(log(&p, "main..fix/inna"), ["na innej"], "the branch of the agent stays as it was");
        // The same before a session is opened again.
        run_git(&c.dir, &["switch", "-q", "--detach"]);
        assert_eq!(make(&p, RUN, "wspolna").unwrap().dir, c.dir);
        assert_eq!(run_git(&c.dir, &["rev-parse", "--abbrev-ref", "HEAD"]), c.branch);
    }

    /// Desk may go down after git has done its part and before that is written down.
    #[test]
    fn a_commit_asked_for_twice_is_one_commit() {
        let (_t, p) = repo();
        let c = make(&p, RUN, "wspolna").unwrap();
        let save = |text: &str| commit(&p, &c.dir, &c.branch, text).unwrap();
        fs::write(c.dir.join("a.txt"), "dobre\n").unwrap();
        let first = save("Zły VAT\n\nWorkflow „Nocne”, runda 1.").unwrap();
        assert_eq!(save("Zły VAT\n\nWorkflow „Nocne”, runda 1."), Some(first));
        assert_eq!(save("Inna sprawa"), None, "nothing changed for it");
        fs::write(c.dir.join("a.txt"), "zepsute\n").unwrap();
        let aside = format!("wf/{RUN}/odlozone-1");
        let put = || set_aside(&p, &c.dir, &c.branch, &aside, "Odłożone").unwrap();
        let first = put().unwrap();
        assert_eq!(put(), Some(first));
    }

    #[test]
    fn set_aside_keeps_the_work_on_a_branch_and_cleans_the_copy() {
        let (_t, p) = repo();
        let c = make(&p, RUN, "wspolna").unwrap();
        fs::write(c.dir.join("a.txt"), "dobre\n").unwrap();
        commit(&p, &c.dir,&c.branch, "Dobre").unwrap().unwrap();
        fs::write(c.dir.join("a.txt"), "zepsute\n").unwrap();
        run_git(&c.dir, &["commit", "-qam", "wip"]);
        fs::write(c.dir.join("nowy.txt"), "n\n").unwrap();
        fs::create_dir(c.dir.join("build")).unwrap();
        fs::write(c.dir.join("build/out"), "x").unwrap();
        let aside = format!("wf/{RUN}/odlozone-3");
        let saved = set_aside(&p, &c.dir,&c.branch, &aside, "Odłożone").unwrap().unwrap();
        assert_eq!(saved, run_git(&p, &["rev-parse", &aside]));
        assert_eq!(log(&p, &format!("{}..{aside}", c.branch)), ["Odłożone"]);
        assert_eq!(run_git(&p, &["show", &format!("{aside}:a.txt")]), "zepsute");
        assert_eq!(run_git(&p, &["show", &format!("{aside}:nowy.txt")]), "n");
        // The copy is back at the last good commit; what git ignores stays.
        assert_eq!(fs::read_to_string(c.dir.join("a.txt")).unwrap(), "dobre\n");
        assert_eq!(run_git(&c.dir, &["status", "--porcelain"]), "");
        assert!(c.dir.join("build/out").is_file());
        assert_eq!(log(&p, &format!("main..{}", c.branch)), ["Dobre"]);
        assert_eq!(set_aside(&p, &c.dir,&c.branch, &format!("wf/{RUN}/odlozone-4"), "Nic").unwrap(), None);
        // A second try after a failure in the middle adds to the branch, never replaces it.
        fs::write(c.dir.join("a.txt"), "jeszcze\n").unwrap();
        set_aside(&p, &c.dir,&c.branch, &aside, "Odłożone znowu").unwrap().unwrap();
        assert_eq!(log(&p, &format!("{}..{aside}", c.branch)), ["Odłożone znowu", "Odłożone"]);
    }

    #[test]
    fn an_empty_copy_is_removed_and_a_changed_one_stays() {
        let (_t, p) = repo();
        let copies = p.parent().unwrap().join("sklep-worktrees");
        let empty = make(&p, RUN, "wspolna").unwrap();
        fs::create_dir(empty.dir.join("build")).unwrap();
        fs::write(empty.dir.join("build/out"), "x").unwrap();
        drop_empty(&p, RUN, "wspolna").unwrap();
        assert!(!copies.exists(), "nothing left behind");
        assert_eq!(run_git(&p, &["branch", "--format=%(refname:short)"]), "main");
        assert_eq!(run_git(&p, &["for-each-ref", "refs/desk", "refs/worktree"]), "");

        let changed = make(&p, RUN, "zmieniona").unwrap();
        fs::write(changed.dir.join("nowy.txt"), "n\n").unwrap();
        assert!(drop_empty(&p, RUN, "zmieniona").is_err());
        assert!(changed.dir.join("nowy.txt").is_file());

        let committed = make(&p, RUN, "zapisana").unwrap();
        fs::write(committed.dir.join("a.txt"), "dwa\n").unwrap();
        run_git(&committed.dir, &["commit", "-qam", "sam zapisał"]);
        assert!(drop_empty(&p, RUN, "zapisana").is_err());
        assert!(committed.dir.is_dir());
        assert_eq!(log(&p, &format!("main..{}", committed.branch)), ["sam zapisał"]);
    }

    /// A broken copy must never lead git to the repository around it.
    #[test]
    fn nothing_outside_the_copy_is_ever_touched() {
        let (_t, p) = repo();
        let inside = p.join("sklep-worktrees").join(RUN).join("wspolna");
        fs::create_dir_all(&inside).unwrap();
        fs::write(p.join("a.txt"), "praca właściciela\n").unwrap();
        for dir in [&inside, &p] {
            let branch = format!("wf/{RUN}/wspolna");
            assert!(commit(&p, dir, &branch, "Nie").is_err());
            assert!(set_aside(&p, dir, &branch, "wf/x/odlozone-1", "Nie").is_err());
        }
        assert_eq!(fs::read_to_string(p.join("a.txt")).unwrap(), "praca właściciela\n");
        assert_eq!(log(&p, "HEAD"), ["start"]);
        // Another copy of the same project is somebody else's too.
        let other = make(&p, RUN, "druga").unwrap();
        fs::write(other.dir.join("a.txt"), "x\n").unwrap();
        assert!(commit(&p, &other.dir, &format!("wf/{RUN}/wspolna"), "Nie").is_err());
    }

    /// An agent may write its own `.git` file into the copy. The settings of the
    /// repository it leads to can name programs, which git would run for Desk.
    #[test]
    fn a_copy_that_leads_to_another_repository_is_refused() {
        let (_t, p) = repo();
        let (_other, alien) = repo();
        let ran = alien.join("uruchomione");
        run_git(&alien, &["config", "filter.x.clean", &format!("touch '{}'; cat", ran.display())]);
        let theirs = make(&alien, RUN, "wspolna").unwrap();
        fs::write(theirs.dir.join(".gitattributes"), "* filter=x\n").unwrap();
        let c = make(&p, RUN, "wspolna").unwrap();
        fs::write(c.dir.join(".gitattributes"), "* filter=x\n").unwrap();
        fs::copy(theirs.dir.join(".git"), c.dir.join(".git")).unwrap();
        fs::write(c.dir.join("a.txt"), "dwa\n").unwrap();
        assert!(commit(&p, &c.dir, &c.branch, "Nie").is_err());
        assert!(set_aside(&p, &c.dir, &c.branch, "wf/x/odlozone-1", "Nie").is_err());
        assert!(make(&p, RUN, "wspolna").is_err() && drop_empty(&p, RUN, "wspolna").is_err());
        assert!(!ran.exists(), "the program of the other repository ran");
        assert_eq!(log(&alien, "--branches"), ["start"]);
    }

    /// The same through a repository an agent makes inside the copy. A real submodule
    /// still moves forward with the work.
    #[test]
    fn a_repository_inside_the_copy_runs_nothing_and_a_submodule_moves_forward() {
        let (_t, p) = repo();
        let c = make(&p, RUN, "wspolna").unwrap();
        let (inner, ran) = (c.dir.join("biblioteka"), p.join("uruchomione"));
        fs::create_dir(&inner).unwrap();
        run_git(&inner, &["init", "-q"]);
        let own = |text: &str| {
            fs::write(inner.join("x.txt"), text).unwrap();
            run_git(&inner, &["-c", "filter.x.clean=cat", "add", "."]);
            run_git(&inner, &["-c", "filter.x.clean=cat", "-c", "user.name=T", "-c", "user.email=t@localhost", "commit", "-qm", text]);
            run_git(&inner, &["rev-parse", "HEAD"])
        };
        let first = own("raz");
        fs::write(inner.join(".gitattributes"), "* filter=x\n").unwrap();
        run_git(&inner, &["config", "filter.x.clean", &format!("touch '{}'; cat", ran.display())]);
        let at_commit = || run_git(&p, &["rev-parse", &format!("{}:biblioteka", c.branch)]);
        commit(&p, &c.dir, &c.branch, "Pierwszy").unwrap().unwrap();
        assert_eq!(at_commit(), first);

        // Of the same length: only then git has to look inside, through the filter.
        fs::write(inner.join("x.txt"), "nie").unwrap();
        fs::write(c.dir.join("a.txt"), "dwa\n").unwrap();
        commit(&p, &c.dir, &c.branch, "Drugi").unwrap().unwrap();
        assert!(!ran.exists(), "the program of the inner repository ran");
        let second = own("dwa");
        commit(&p, &c.dir, &c.branch, "Trzeci").unwrap().unwrap();
        assert_eq!(at_commit(), second);
        // Not checked out, as submodules are in a new copy: it stays in the commits.
        fs::remove_dir_all(&inner).unwrap();
        fs::create_dir(&inner).unwrap();
        fs::write(c.dir.join("a.txt"), "trzy\n").unwrap();
        commit(&p, &c.dir, &c.branch, "Czwarty").unwrap().unwrap();
        assert_eq!(at_commit(), second);
        assert!(!ran.exists());
    }

    /// A clash is laid out in the copy of the part, next to whatever its session has made there.
    #[test]
    fn a_repository_inside_a_part_runs_nothing_when_parts_clash() {
        let (_t, p) = repo();
        let made = parts(&p, &[("robi--1", "a.txt", "dwa\n"), ("robi--2", "a.txt", "trzy\n")]);
        let (inner, ran) = (made[1].dir.join("biblioteka"), p.join("uruchomione"));
        fs::create_dir(&inner).unwrap();
        run_git(&inner, &["init", "-q"]);
        fs::write(inner.join("x.txt"), "raz").unwrap();
        run_git(&inner, &["add", "."]);
        run_git(&inner, &["-c", "user.name=T", "-c", "user.email=t@localhost", "commit", "-qm", "raz"]);
        commit(&p, &made[1].dir, &made[1].branch, "Z biblioteką").unwrap().unwrap();
        fs::write(inner.join(".gitattributes"), "* filter=x\n").unwrap();
        run_git(&inner, &["config", "filter.x.clean", &format!("touch '{}'; cat", ran.display())]);
        fs::write(inner.join("x.txt"), "nie").unwrap();
        joined(&p, "robi--1");
        for _ in 0..2 {
            assert_eq!(joined(&p, "robi--2"), Joined::Conflict(vec!["a.txt".into()]));
        }
        assert_eq!(touched(&p, &made[1].dir, &made[1].branch).unwrap(), ["a.txt"]);
        assert!(!ran.exists(), "the program of the inner repository ran");
    }

    #[test]
    fn the_ground_of_a_copy_is_the_commit_the_owner_has() {
        let (_t, p) = repo();
        let start = run_git(&p, &["rev-parse", "HEAD"]);
        parts(&p, &[("robi--1", "a.txt", "dwa\n")]);
        joined(&p, "robi--1");
        let shared = make(&p, RUN, "wspolna").unwrap();
        // Whatever a session does to the marks of Desk in its copy.
        run_git(&shared.dir, &["update-ref", START, "HEAD"]);
        let (top, base) = ground(&p, &shared.dir, &shared.branch).unwrap();
        assert_eq!((top.ends_with(format!("{RUN}/wspolna")), base), (true, start));
        assert!(ground(&p, &p, &shared.branch).is_err());
    }

    #[test]
    fn a_merge_left_open_and_a_deleted_branch_do_not_stop_the_save() {
        let (_t, p) = repo();
        let c = make(&p, RUN, "wspolna").unwrap();
        run_git(&c.dir, &["switch", "-qc", "inna"]);
        fs::write(c.dir.join("a.txt"), "inna\n").unwrap();
        run_git(&c.dir, &["commit", "-qam", "inna"]);
        run_git(&c.dir, &["switch", "-q", &c.branch]);
        fs::write(c.dir.join("a.txt"), "moja\n").unwrap();
        run_git(&c.dir, &["commit", "-qam", "moja"]);
        assert!(git(&c.dir, &["merge", "inna"]).is_err(), "a conflict");
        fs::write(c.dir.join("a.txt"), "razem\n").unwrap();
        commit(&p, &c.dir,&c.branch, "Razem").unwrap().unwrap();
        assert_eq!(run_git(&c.dir, &["status", "--porcelain"]), "");
        assert!(git(&c.dir, &["rev-parse", "--verify", "--quiet", "MERGE_HEAD"]).is_err());
        assert_eq!(log(&p, &format!("main..{}", c.branch)), ["Razem"]);

        run_git(&c.dir, &["switch", "-q", "--detach"]);
        run_git(&c.dir, &["branch", "-qD", &c.branch]);
        fs::write(c.dir.join("a.txt"), "dalej\n").unwrap();
        commit(&p, &c.dir,&c.branch, "Dalej").unwrap().unwrap();
        assert_eq!(log(&p, &format!("main..{}", c.branch)), ["Dalej", "Razem"]);
    }

    /// Two parts next to each other; each changes its file and has it committed.
    fn parts(p: &Path, changes: &[(&str, &str, &str)]) -> Vec<CodeCopy> {
        let made: Vec<CodeCopy> = changes.iter().map(|(copy, ..)| make_part(p, RUN, copy, "wspolna").unwrap()).collect();
        for (c, (copy, file, text)) in made.iter().zip(changes) {
            fs::write(c.dir.join(file), text).unwrap();
            commit(p, &c.dir, &c.branch, &format!("Praca {copy}")).unwrap().unwrap();
        }
        made
    }

    fn joined(p: &Path, copy: &str) -> Joined {
        join(p, RUN, copy, "wspolna", &format!("Część {copy}")).unwrap().1
    }

    #[test]
    fn parts_are_joined_into_one_branch() {
        let (_t, p) = repo();
        let made = parts(&p, &[("robi--1", "a.txt", "dwa\n"), ("robi--2", "nowy.txt", "n\n")]);
        let Joined::Done(first) = joined(&p, "robi--1") else { panic!("a clash") };
        let Joined::Done(second) = joined(&p, "robi--2") else { panic!("a clash") };
        assert_ne!(first, second);
        let shared = make(&p, RUN, "wspolna").unwrap();
        assert_eq!((fs::read_to_string(shared.dir.join("a.txt")).unwrap().as_str(), shared.dir.join("nowy.txt").is_file()), ("dwa\n", true));
        assert_eq!(run_git(&shared.dir, &["status", "--porcelain"]), "");
        assert_eq!(run_git(&p, &["log", "--first-parent", "--format=%s", &format!("main..{}", shared.branch)]), "Część robi--2 · nowy.txt\nCzęść robi--1 · a.txt");
        assert_eq!(log(&p, "HEAD"), ["start"], "main stays where it was");
        // A part that starts now has the joined work in it.
        let next = make_part(&p, RUN, "robi--3", "wspolna").unwrap();
        assert_eq!(fs::read_to_string(next.dir.join("a.txt")).unwrap(), "dwa\n");
        assert_eq!(run_git(&next.dir, &["diff", "--name-only", START]), "");
        // Joined for good, the folders go away and their branches stay.
        for (c, copy) in made.iter().zip(["robi--1", "robi--2"]) {
            drop_joined(&p, RUN, copy, "wspolna", || Ok(vec![]), Duration::ZERO).unwrap();
            assert!(!c.dir.exists() && git(&p, &["rev-parse", "--verify", "--quiet", &c.branch]).is_ok());
            drop_joined(&p, RUN, copy, "wspolna", || Ok(vec![]), Duration::ZERO).unwrap();
        }
    }

    #[test]
    fn swarm_commit_subject_names_the_changed_file_on_disk_even_after_retry() {
        let (_t, p) = repo();
        let copy = make_part(&p, RUN, "robi--1", "wspolna").unwrap();
        fs::write(copy.dir.join("a.txt"), "gotowe").unwrap();
        let save = || commit_swarm(&p, &copy.dir, &copy.branch, "Zapisz zmiany części 1").unwrap().unwrap();
        let first = save();
        assert_eq!(save(), first);
        assert_eq!(run_git(&copy.dir, &["log", "-1", "--format=%s"]), "Zapisz zmiany części 1 · a.txt");
    }

    /// Desk may go down after git has joined the part and before that is written down.
    #[test]
    fn a_part_joined_twice_is_one_commit() {
        let (_t, p) = repo();
        parts(&p, &[("robi--1", "a.txt", "dwa\n")]);
        let first = joined(&p, "robi--1");
        assert_eq!(joined(&p, "robi--1"), first);
        assert_eq!(log(&p, &format!("main..wf/{RUN}/wspolna")).len(), 2, "the work and its merge");
    }

    #[test]
    fn a_clash_waits_in_the_copy_of_the_part_and_the_joined_work_stays_clean() {
        let (_t, p) = repo();
        let made = parts(&p, &[("robi--1", "a.txt", "dwa\n"), ("robi--2", "a.txt", "trzy\n")]);
        joined(&p, "robi--1");
        for _ in 0..2 {
            // Asked for once more after a crash it is still the same clash.
            assert_eq!(joined(&p, "robi--2"), Joined::Conflict(vec!["a.txt".into()]));
        }
        let shared = make(&p, RUN, "wspolna").unwrap();
        assert_eq!((fs::read_to_string(shared.dir.join("a.txt")).unwrap().as_str(), run_git(&shared.dir, &["status", "--porcelain"]).as_str()), ("dwa\n", ""));
        let own = made[1].dir.join("a.txt");
        let text = fs::read_to_string(&own).unwrap();
        assert!(text.contains("<<<<<<<") && text.contains("dwa") && text.contains("trzy"), "{text}");
        assert!(drop_joined(&p, RUN, "robi--2", "wspolna", || Ok(vec![]), Duration::ZERO).is_err(), "nothing of it is lost");

        fs::write(&own, "dwa i trzy\n").unwrap();
        commit(&p, &made[1].dir, &made[1].branch, "Razem").unwrap().unwrap();
        assert!(matches!(joined(&p, "robi--2"), Joined::Done(_)));
        assert_eq!(fs::read_to_string(shared.dir.join("a.txt")).unwrap(), "dwa i trzy\n");
        drop_joined(&p, RUN, "robi--2", "wspolna", || Ok(vec![]), Duration::ZERO).unwrap();
    }

    /// The author says "ok" and has left the markers: they never get into the joined work.
    #[test]
    fn markers_left_in_a_file_send_the_part_back() {
        let (_t, p) = repo();
        let made = parts(&p, &[("robi--1", "a.txt", "dwa\n"), ("robi--2", "a.txt", "trzy\n")]);
        joined(&p, "robi--1");
        joined(&p, "robi--2");
        commit(&p, &made[1].dir, &made[1].branch, "Niby razem").unwrap().unwrap();
        assert_eq!(joined(&p, "robi--2"), Joined::Conflict(vec!["a.txt".into()]));
        assert_eq!(run_git(&p, &["show", &format!("wf/{RUN}/wspolna:a.txt")]), "dwa");
        fs::write(made[1].dir.join("a.txt"), "razem\n").unwrap();
        commit(&p, &made[1].dir, &made[1].branch, "Razem").unwrap().unwrap();
        assert!(matches!(joined(&p, "robi--2"), Joined::Done(_)));
    }

    /// Keeping the joined side as it is solves a clash too: there is a commit without a change.
    #[test]
    fn a_clash_solved_by_giving_way_still_joins() {
        let (_t, p) = repo();
        let made = parts(&p, &[("robi--1", "a.txt", "dwa\n"), ("robi--2", "a.txt", "trzy\n")]);
        joined(&p, "robi--1");
        joined(&p, "robi--2");
        fs::write(made[1].dir.join("a.txt"), "dwa\n").unwrap();
        assert!(commit(&p, &made[1].dir, &made[1].branch, "Ustępuję").unwrap().is_some());
        assert!(matches!(joined(&p, "robi--2"), Joined::Done(_)));
        assert_eq!(run_git(&p, &["show", &format!("wf/{RUN}/wspolna:a.txt")]), "dwa");
    }

    #[test]
    fn a_copy_with_unsaved_work_is_never_removed() {
        let (_t, p) = repo();
        let made = parts(&p, &[("robi--1", "a.txt", "dwa\n")]);
        assert!(drop_joined(&p, RUN, "robi--1", "wspolna", || Ok(vec![]), Duration::ZERO).unwrap_err().contains("nie ma w złączonej pracy"));
        joined(&p, "robi--1");
        fs::write(made[0].dir.join("notatka.txt"), "x\n").unwrap();
        assert!(drop_joined(&p, RUN, "robi--1", "wspolna", || Ok(vec![]), Duration::ZERO).unwrap_err().contains("niezatwierdzone"));
        assert!(made[0].dir.join("notatka.txt").is_file());
    }

    /// A version nobody chose: the folder goes, the work stays on its branch.
    #[test]
    fn the_folder_goes_and_the_branch_stays() {
        let (_t, p) = repo();
        let c = parts(&p, &[("robi--1", "a.txt", "dwa\n")]).remove(0);
        fs::write(c.dir.join("notatka.txt"), "x\n").unwrap();
        assert!(drop_folder(&p, RUN, "robi--1", || Ok(vec![]), Duration::ZERO).unwrap_err().contains("niezatwierdzone"));
        fs::remove_file(c.dir.join("notatka.txt")).unwrap();
        // A commit made away from the branch would go with the folder.
        run_git(&c.dir, &["switch", "-q", "--detach"]);
        run_git(&c.dir, &["commit", "-q", "--allow-empty", "-m", "obok"]);
        assert!(drop_folder(&p, RUN, "robi--1", || Ok(vec![]), Duration::ZERO).is_err() && c.dir.is_dir());
        run_git(&c.dir, &["switch", "-q", &c.branch]);
        for _ in 0..2 {
            drop_folder(&p, RUN, "robi--1", || Ok(vec![]), Duration::ZERO).unwrap();
        }
        assert!(!c.dir.exists());
        assert_eq!(run_git(&p, &["show", &format!("{}:a.txt", c.branch)]), "dwa");
    }

    /// Something left lying in the shared copy neither stops the join nor gets lost.
    #[test]
    fn files_left_in_the_shared_copy_are_put_aside_before_the_join() {
        let (_t, p) = repo();
        let shared = make(&p, RUN, "wspolna").unwrap();
        parts(&p, &[("robi--1", "a.txt", "dwa\n")]);
        fs::write(shared.dir.join("a.txt"), "niczyje\n").unwrap();
        assert!(matches!(joined(&p, "robi--1"), Joined::Done(_)));
        assert_eq!(fs::read_to_string(shared.dir.join("a.txt")).unwrap(), "dwa\n");
        assert_eq!(run_git(&p, &["show", &format!("wf/{RUN}/odlozone-wspolna:a.txt")]), "niczyje");
    }

    #[test]
    fn parts_of_a_project_inside_a_repository_work_in_its_folder() {
        let (_t, p) = repo();
        let c = make_part(&p.join("app"), RUN, "robi--1", "wspolna").unwrap();
        assert!(c.dir.ends_with("robi--1/app") && c.dir.join("b.txt").is_file());
        fs::write(c.dir.join("b.txt"), "nowe\n").unwrap();
        commit(&p, &c.dir, &c.branch, "B").unwrap().unwrap();
        let (shared, done) = join(&p.join("app"), RUN, "robi--1", "wspolna", "Część").unwrap();
        assert!(matches!(done, Joined::Done(_)));
        assert_eq!(fs::read_to_string(shared.dir.join("b.txt")).unwrap(), "nowe\n");
    }

    #[test]
    fn the_files_a_part_has_changed_are_named_saved_or_not() {
        let (_t, p) = repo();
        let made = parts(&p, &[("robi--1", "a.txt", "dwa\n"), ("robi--2", "nowy.txt", "n\n")]);
        let of = |c: &CodeCopy| touched(&p, &c.dir, &c.branch).unwrap();
        fs::write(made[0].dir.join("obok.txt"), "x\n").unwrap();
        fs::write(made[0].dir.join(".gitignore"), "wynik\n").unwrap();
        fs::write(made[0].dir.join("wynik"), "x\n").unwrap();
        fs::remove_file(made[0].dir.join("app/b.txt")).unwrap();
        assert_eq!((of(&made[0]), of(&made[1])), (vec![".gitignore".into(), "a.txt".into(), "app/b.txt".into(), "obok.txt".into()], vec!["nowy.txt".to_string()]));
        // The joined work of the others is not its own.
        joined(&p, "robi--2");
        let next = make_part(&p, RUN, "robi--3", "wspolna").unwrap();
        assert!(of(&next).is_empty());
        // A project inside a repository names files the way its tasks do.
        let app = p.join("app");
        let c = make_part(&app, RUN, "robi--4", "wspolna").unwrap();
        fs::write(c.dir.join("b.txt"), "nowe\n").unwrap();
        assert_eq!(touched(&app, &c.dir, &c.branch).unwrap(), ["b.txt"]);
        assert!(touched(&p, &p, &c.branch).is_err());
    }

    #[test]
    fn a_lock_left_by_a_running_git_is_waited_for() {
        let (_t, p) = repo();
        let c = make(&p, RUN, "wspolna").unwrap();
        fs::write(c.dir.join("a.txt"), "dwa\n").unwrap();
        let lock = PathBuf::from(run_git(&c.dir, &["rev-parse", "--absolute-git-dir"])).join("index.lock");
        fs::write(&lock, "").unwrap();
        let waits = std::rc::Rc::new(std::cell::Cell::new(0));
        let (seen, later) = (waits.clone(), lock.clone());
        // It takes until the last wait.
        OTHER_GIT.set(Box::new(move || {
            seen.set(seen.get() + 1);
            if seen.get() == 4 { fs::remove_file(&later).unwrap(); }
        }));
        assert!(commit(&p, &c.dir,&c.branch, "Po chwili").unwrap().is_some());
        assert_eq!(waits.get(), 4);
        // And one that never ends.
        let seen = waits.clone();
        OTHER_GIT.set(Box::new(move || seen.set(seen.get() + 1)));
        fs::write(c.dir.join("a.txt"), "trzy\n").unwrap();
        fs::write(&lock, "").unwrap();
        assert!(commit(&p, &c.dir,&c.branch, "Nigdy").unwrap_err().contains("index.lock"));
        assert_eq!(waits.get(), 8);
    }
}

#[cfg(test)]
mod cleanup_tests {
    use super::*;

    #[test]
    fn a_swarm_checkout_on_a_used_path_or_with_an_env_file_stays() {
        let temp = tempfile::tempdir().unwrap();
        let top = temp.path().canonicalize().unwrap().join("project");
        std::fs::create_dir(&top).unwrap();
        git(&top, &["init", "-b", "main"]).unwrap();
        std::fs::write(top.join(".gitignore"), ".env\nnode_modules/\n").unwrap();
        git(&top, &["add", ".gitignore"]).unwrap();
        git(&top, &["-c", "user.name=Desk", "-c", "user.email=desk@example.test", "-c", "commit.gpgsign=false",
            "commit", "-m", "start"]).unwrap();
        let copy = make(&top, "roj-1", "wspolna").unwrap();
        let used = || Ok(vec![copy.dir.join("src")]);
        assert!(drop_folder(&top, "roj-1", "wspolna", used, Duration::ZERO).unwrap_err().contains("program"));
        let env = copy.dir.join("node_modules/.env");
        std::fs::create_dir(env.parent().unwrap()).unwrap();
        std::fs::write(&env, "VALUE=1").unwrap();
        let idle = || Ok(vec![]);
        assert!(drop_folder(&top, "roj-1", "wspolna", idle, Duration::ZERO).unwrap_err().contains(".env"));
        assert_eq!(std::fs::read_to_string(&env).unwrap(), "VALUE=1");
        std::fs::remove_file(env).unwrap();
        drop_folder(&top, "roj-1", "wspolna", idle, Duration::ZERO).unwrap();
        assert!(!copy.dir.parent().unwrap().exists());
        assert!(at(&top, &format!("refs/heads/{}", copy.branch)).is_some());
    }

    #[test]
    fn discard_round_resets_only_the_workflow_copy_and_refuses_main_project() {
        let temp = tempfile::tempdir().unwrap();
        let top = temp.path().canonicalize().unwrap().join("project");
        std::fs::create_dir(&top).unwrap();
        git(&top, &["init", "-b", "main"]).unwrap();
        std::fs::write(top.join("app.txt"), "v1\n").unwrap();
        git(&top, &["add", "app.txt"]).unwrap();
        git(&top, &["-c", "user.name=Desk", "-c", "user.email=desk@example.test", "-c", "commit.gpgsign=false",
            "commit", "-m", "start"]).unwrap();

        let copy = make(&top, "noc-1", "wspolna").unwrap();
        // Mutate both tracked and untracked files in the workflow copy.
        std::fs::write(copy.dir.join("app.txt"), "v2-worse\n").unwrap();
        std::fs::write(copy.dir.join("temp.txt"), "junk\n").unwrap();
        // Owner's main folder has its own uncommitted edit that must stay untouched.
        std::fs::write(top.join("app.txt"), "owner-local\n").unwrap();

        // Refuses main project directory.
        assert!(discard_round(&top, &top, &copy.branch).is_err());

        // Discards rejected round inside workflow copy only.
        discard_round(&top, &copy.dir, &copy.branch).unwrap();
        assert_eq!(std::fs::read_to_string(copy.dir.join("app.txt")).unwrap().replace("\r\n", "\n"), "v1\n");
        assert!(!copy.dir.join("temp.txt").exists());
        assert_eq!(std::fs::read_to_string(top.join("app.txt")).unwrap(), "owner-local\n");
    }
}
