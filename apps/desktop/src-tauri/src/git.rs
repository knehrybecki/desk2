//! Current git branch read straight from `.git/HEAD` (no `git` process per poll),
//! and switching branches from a tile (`git switch`, which never drops changes).

use std::path::{Path, PathBuf};

/// The git directory for a work tree: `.git` itself, or the target of a
/// `gitdir:` file in a linked worktree.
pub fn git_dir(work_tree: &Path) -> Option<PathBuf> {
    let dot_git = work_tree.join(".git");
    let meta = std::fs::symlink_metadata(&dot_git).ok()?;
    if meta.is_dir() {
        return Some(dot_git);
    }
    let text = std::fs::read_to_string(&dot_git).ok()?;
    let target = text.lines().find_map(|l| l.strip_prefix("gitdir:"))?.trim();
    let target = Path::new(target);
    Some(if target.is_absolute() {
        target.to_path_buf()
    } else {
        work_tree.join(target)
    })
}

pub fn branch(work_tree: &Path) -> Option<String> {
    let head = std::fs::read_to_string(git_dir(work_tree)?.join("HEAD")).ok()?;
    parse_head(&head)
}

/// How much of the end of git's own journal is read: about 300 moves of the branch.
const JOURNAL: u64 = 64 * 1024;

/// When the newest commit was made in this work tree, in unix seconds. Read from the journal of git (`logs/HEAD`),
/// so a pull or another branch is none. `None` also when git keeps no journal here.
pub fn last_commit(folder: &Path) -> Option<u64> {
    use std::io::{Read, Seek, SeekFrom};
    let journal = folder.ancestors().find_map(git_dir)?.join("logs/HEAD");
    let mut file = std::fs::File::open(journal).ok()?;
    let from = file.metadata().ok()?.len().saturating_sub(JOURNAL);
    file.seek(SeekFrom::Start(from)).ok()?;
    let mut end = Vec::new();
    file.take(JOURNAL).read_to_end(&mut end).ok()?;
    newest_commit(&String::from_utf8_lossy(&end))
}

/// A line: `<before> <after> <name> <<mail>> <seconds> <zone>\t<what git did>`.
fn newest_commit(journal: &str) -> Option<u64> {
    journal.lines().rev().find_map(|line| {
        let (who, what) = line.split_once('\t')?;
        // The same work once more is no new work.
        let made = what.starts_with("commit") && !what.starts_with("commit (amend)")
            || what.starts_with("revert")
            || what.starts_with("cherry-pick") && what != "cherry-pick: fast-forward"
            || what.starts_with("merge") && what.contains("Merge made by");
        made.then(|| who.rsplit(' ').nth(1)?.parse().ok()).flatten()
    })
}

/// Number of entries in `git status --porcelain=v1`, or `None` outside a git repository.
pub fn dirty_count(work_tree: &Path) -> Option<u32> {
    git_dir(work_tree)?;
    let out = git(work_tree, &["status", "--porcelain=v1", "--untracked-files=all"]).ok()?;
    let count = out.lines().filter(|l| !l.is_empty()).count();
    u32::try_from(count).ok().or(Some(u32::MAX))
}

pub fn parse_head(head: &str) -> Option<String> {
    let head = head.trim();
    if let Some(r) = head.strip_prefix("ref:") {
        let r = r.trim();
        return Some(r.strip_prefix("refs/heads/").unwrap_or(r).to_string());
    }
    (head.len() >= 7 && head.chars().all(|c| c.is_ascii_hexdigit())).then(|| head[..7].to_string())
}

/// Branches to switch to: local ones, most recent commit first, then remote
/// ones without a local branch (`git switch x` creates x tracking origin/x).
pub fn branches(work_tree: &Path) -> Result<Vec<String>, String> {
    let out = git(
        work_tree,
        &[
            "for-each-ref",
            "--sort=-committerdate",
            "--format=%(refname)",
            "refs/heads",
            "refs/remotes",
        ],
    )?;
    Ok(parse_refs(&out))
}

pub fn parse_refs(out: &str) -> Vec<String> {
    let mut local = Vec::new();
    let mut remote = Vec::new();
    for r in out.lines().map(str::trim) {
        if let Some(b) = r.strip_prefix("refs/heads/") {
            local.push(b.to_string());
        } else if let Some((_, b)) = r
            .strip_prefix("refs/remotes/")
            .and_then(|x| x.split_once('/'))
            && b != "HEAD"
        {
            remote.push(b.to_string());
        }
    }
    for b in remote {
        if !local.contains(&b) {
            local.push(b);
        }
    }
    local
}

/// `git switch --no-overwrite-ignore <branch>`: git refuses when local changes
/// or ignored/untracked files (such as `.env`) would be overwritten, so nothing
/// is lost. Only names from `branches` are accepted.
pub fn switch(work_tree: &Path, branch: &str) -> Result<(), String> {
    if branch.starts_with('-') || !branches(work_tree)?.iter().any(|b| b == branch) {
        return Err(tr!(format!("nie ma brancha {branch}"), format!("no branch {branch}")));
    }
    git(
        work_tree,
        &["switch", "--no-overwrite-ignore", "--end-of-options", branch],
    )
    .map(|_| ())
    .map_err(translate_switch_error)
}

/// `git switch --no-overwrite-ignore --detach <oid>`: detaches HEAD at `oid`
/// without overwriting local changes or ignored/untracked files.
pub fn switch_detach(work_tree: &Path, oid: &str) -> Result<(), String> {
    git(
        work_tree,
        &[
            "switch",
            "--no-overwrite-ignore",
            "--detach",
            "--end-of-options",
            oid,
        ],
    )
    .map(|_| ())
    .map_err(translate_switch_error)
}

fn translate_switch_error(stderr: String) -> String {
    let marker = "The following untracked working tree files would be overwritten by checkout:";
    if let Some((_, rest)) = stderr.split_once(marker) {
        let files: Vec<&str> = rest
            .lines()
            .skip(1)
            .take_while(|line| line.starts_with('\t'))
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .take(8)
            .collect();
        if !files.is_empty() {
            let list = files.join(", ");
            return tr!(
                format!(
                    "Nie można przełączyć gałęzi, ponieważ lokalne pliki zostałyby nadpisane: {list}. Przenieś je, zapisz kopię lub usuń przed przełączeniem."
                ),
                format!(
                    "Cannot switch branches because local files would be overwritten: {list}. Move, back up, or remove them before switching."
                )
            );
        }
    }
    stderr
}

fn git(work_tree: &Path, args: &[&str]) -> Result<String, String> {
    // A repository's own config cannot start a program through fsmonitor;
    // its hooks still run, as with `git switch` in a terminal.
    let out = crate::background::command("git")
        .env("LC_MESSAGES", "C")
        .env("LANGUAGE", "C")
        .arg("-C")
        .arg(work_tree)
        .args(["--no-optional-locks", "-c", "core.fsmonitor=false"])
        .args(args)
        .output()
        .map_err(|e| format!("git: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_local_then_remote_only_branches() {
        let out = "refs/heads/main\nrefs/heads/feat/x\nrefs/remotes/origin/HEAD\nrefs/remotes/origin/main\nrefs/remotes/origin/fix/y\n";
        assert_eq!(parse_refs(out), vec!["main", "feat/x", "fix/y"]);
    }

    #[test]
    fn switches_without_losing_changes() {
        let tmp = tempfile::tempdir().unwrap();
        let d = tmp.path();
        let run = |args: &[&str]| git(d, args).unwrap();
        run(&["init", "-q", "-b", "main"]);
        std::fs::write(d.join("a.txt"), "1").unwrap();
        run(&["add", "."]);
        run(&[
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@t",
            "commit",
            "-qm",
            "1",
        ]);
        run(&["branch", "other"]);
        assert_eq!(branches(d).unwrap().len(), 2);
        switch(d, "other").unwrap();
        assert_eq!(branch(d).as_deref(), Some("other"));
        assert!(switch(d, "--orphan").is_err(), "only listed branches");
        run(&["config", "core.fsmonitor", "touch fsmonitor-ran"]);
        switch(d, "main").unwrap();
        switch(d, "other").unwrap();
        assert!(
            !d.join("fsmonitor-ran").exists(),
            "repo config ran a program"
        );

        // A change that the other branch would overwrite: git refuses.
        std::fs::write(d.join("a.txt"), "2").unwrap();
        run(&[
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@t",
            "commit",
            "-qam",
            "2",
        ]);
        std::fs::write(d.join("a.txt"), "dirty").unwrap();
        assert!(switch(d, "main").is_err());
        assert_eq!(std::fs::read_to_string(d.join("a.txt")).unwrap(), "dirty");
    }

    #[test]
    fn refuses_to_overwrite_ignored_file_on_switch() {
        let tmp = tempfile::tempdir().unwrap();
        let d = tmp.path();
        let run = |args: &[&str]| git(d, args).unwrap();
        run(&["init", "-q", "-b", "a"]);
        run(&["config", "user.name", "t"]);
        run(&["config", "user.email", "t@t"]);
        run(&["config", "commit.gpgsign", "false"]);
        std::fs::write(d.join(".gitignore"), ".env\n").unwrap();
        run(&["add", ".gitignore"]);
        run(&["commit", "-qm", "ignore env on a"]);

        run(&["switch", "-qc", "b"]);
        std::fs::remove_file(d.join(".gitignore")).unwrap();
        std::fs::write(d.join(".env"), "tracked-on-b").unwrap();
        run(&["add", "-A"]);
        run(&["commit", "-qm", "track env on b"]);

        run(&["switch", "-q", "a"]);
        std::fs::write(d.join(".env"), "secret-local-env").unwrap();

        let err = switch(d, "b").unwrap_err();
        assert!(err.contains(".env"), "{err}");
        assert!(!err.contains("would be overwritten by checkout"), "{err}");
        assert_eq!(branch(d).as_deref(), Some("a"));
        assert_eq!(
            std::fs::read_to_string(d.join(".env")).unwrap(),
            "secret-local-env"
        );
    }

    #[test]
    fn knows_when_a_commit_was_made_here() {
        let tmp = tempfile::tempdir().unwrap();
        let d = tmp.path();
        assert_eq!(last_commit(d), None, "no repository");
        let run = |folder: &Path, args: &[&str]| git(folder, &[&["-c", "user.name=t t", "-c", "user.email=t@t"], args].concat()).unwrap();
        run(d, &["init", "-q", "-b", "main"]);
        assert_eq!(last_commit(d), None);
        run(d, &["commit", "-q", "--allow-empty", "-m", "1"]);
        let first = last_commit(d).unwrap();
        assert!(chrono::Utc::now().timestamp() as u64 - first < 60);
        std::fs::create_dir(d.join("inside")).unwrap();
        assert_eq!(last_commit(&d.join("inside")), Some(first));
        // A new work tree starts with none of its own.
        let other = d.join("other");
        run(d, &["worktree", "add", "-q", "-b", "other", other.to_str().unwrap()]);
        assert_eq!(last_commit(&other), None);
        run(&other, &["commit", "-q", "--allow-empty", "-m", "2"]);
        assert!(last_commit(&other) >= Some(first));
    }

    #[test]
    fn takes_only_new_work_for_a_commit() {
        let line = |at: u64, what: &str| format!("aa bb Jan Test <j@t> {at} +0100\t{what}\n");
        let commit = line(5, "commit: a");
        for (what, at) in [
            ("commit (merge): b", 9), ("commit (initial): b", 9), ("cherry-pick: b", 9), ("revert: b", 9), ("merge x: Merge made by the 'ort' strategy.", 9),
            ("commit (amend): b", 5), ("checkout: moving from commit to b", 5), ("pull: Fast-forward", 5), ("merge x: Fast-forward", 5),
            ("reset: moving to HEAD~1", 5), ("rebase (finish): returning to refs/heads/b", 5), ("cherry-pick: fast-forward", 5),
        ] {
            assert_eq!(newest_commit(&format!("{commit}{}", line(9, what))), Some(at), "{what}");
        }
        assert_eq!(newest_commit("cut off line\n"), None);
    }

    #[test]
    fn parses_branch_and_detached_head() {
        assert_eq!(
            parse_head("ref: refs/heads/etap-0\n").as_deref(),
            Some("etap-0")
        );
        assert_eq!(
            parse_head("ref: refs/heads/feat/x").as_deref(),
            Some("feat/x")
        );
        assert_eq!(
            parse_head("0123456789abcdef0123456789abcdef01234567\n").as_deref(),
            Some("0123456")
        );
        assert_eq!(parse_head("garbage"), None);
    }

    #[test]
    fn reads_repo_and_worktree() {
        let tmp = tempfile::tempdir().unwrap();
        let main = tmp.path().join("main");
        std::fs::create_dir_all(main.join(".git/worktrees/wt")).unwrap();
        std::fs::write(main.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        std::fs::write(
            main.join(".git/worktrees/wt/HEAD"),
            "ref: refs/heads/feature\n",
        )
        .unwrap();
        let wt = tmp.path().join("wt");
        std::fs::create_dir_all(&wt).unwrap();
        std::fs::write(
            wt.join(".git"),
            format!("gitdir: {}\n", main.join(".git/worktrees/wt").display()),
        )
        .unwrap();

        assert_eq!(branch(&main).as_deref(), Some("main"));
        assert_eq!(branch(&wt).as_deref(), Some("feature"));
        assert_eq!(branch(tmp.path()), None);
    }

    #[test]
    fn reports_dirty_count_only_for_git_repos() {
        let tmp = tempfile::tempdir().unwrap();
        let d = tmp.path();
        assert_eq!(dirty_count(d), None);

        let run = |args: &[&str]| git(d, args).unwrap();
        run(&["init", "-q", "-b", "main"]);
        std::fs::write(d.join("a.txt"), "1").unwrap();
        run(&["add", "."]);
        run(&["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "1"]);
        assert_eq!(dirty_count(d), Some(0));

        std::fs::write(d.join("a.txt"), "2").unwrap();
        std::fs::write(d.join("b.txt"), "new").unwrap();
        assert_eq!(dirty_count(d), Some(2));

        std::fs::create_dir(d.join("new-files")).unwrap();
        std::fs::write(d.join("new-files/c.txt"), "new").unwrap();
        std::fs::write(d.join("new-files/d.txt"), "new").unwrap();
        assert_eq!(dirty_count(d), Some(4));
    }
}
