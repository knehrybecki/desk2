//! Code copies: git worktrees next to the project, each on its own branch
//! `wf/<run>/<copy>`. Desk alone turns the work in them into commits.
use crate::orchestrator::{create_worktree, git, identity_args, node_branch, remove_worktree, verify_worktree_link, worktree_folder};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Where the copy started and its last commit made by Desk. Git keeps such refs
/// with the worktree: they are no branches, and they go away together with it.
const START: &str = "refs/worktree/desk/start";
const LAST: &str = "refs/worktree/desk/last";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CodeCopy {
    /// Where a session works: the project's own folder inside the copy.
    pub dir: PathBuf,
    pub branch: String,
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
    patiently(|| {
        let root = root(project, dir, branch)?;
        let last = last(&root, branch)?;
        let tree = tree(&root)?;
        let new = if tree != tree_of(&root, &last)? {
            Some(write(&root, &tree, &last, message)?)
        } else {
            // Desk went down right after this very commit and asks for it again.
            let done = at(&root, START).is_some_and(|start| start != last) && git(&root, &["log", "-1", "--format=%B", &last])?.trim() == message.trim();
            done.then(|| last.clone())
        };
        settle(&root, branch, new.as_deref().unwrap_or(&last), "--mixed")?;
        Ok(new)
    })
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
                    let new = write(&root, &tree, before.as_ref().unwrap_or(&last), message)?;
                    git(&root, &["update-ref", &target, &new, before.as_deref().unwrap_or("")])?;
                    Some(new)
                }
            };
        }
        settle(&root, branch, &last, "--hard")?;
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
fn root(project: &Path, dir: &Path, branch: &str) -> Result<PathBuf, String> {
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

/// Neither hooks nor a question for a signing password: nobody is there at night.
fn write(root: &Path, tree: &str, parent: &str, message: &str) -> Result<String, String> {
    let mut args = identity_args(root);
    args.extend(["commit-tree", tree, "-p", parent, "-m", message]);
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
