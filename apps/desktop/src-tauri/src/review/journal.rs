//! Reversible mutations made through the Git UI. Each worktree has its own
//! stack, and undo checks the state it would replace before consuming an entry.

use super::*;
use std::collections::VecDeque;
use std::fs::{self, File, FileTimes, OpenOptions, Permissions};
use std::io::{ErrorKind, Read};
use std::path::PathBuf;
use std::sync::Mutex;

const LIMIT: u64 = 20 * 1024 * 1024;
static JOURNAL: Mutex<VecDeque<(PathBuf, Undo)>> = Mutex::new(VecDeque::new());

#[derive(Clone, PartialEq, Eq)]
struct Head {
    reference: Option<String>,
    oid: Option<String>,
}

impl Head {
    fn read(root: &Path) -> Self {
        Self {
            reference: git(root, &["symbolic-ref", "-q", "HEAD"])
                .ok()
                .map(|s| s.trim().into()),
            oid: git(root, &["rev-parse", "--verify", "HEAD"])
                .ok()
                .map(|s| s.trim().into()),
        }
    }
}

struct Snapshot {
    bytes: Vec<u8>,
    permissions: Permissions,
    modified: std::time::SystemTime,
}

impl Snapshot {
    fn read(path: &Path) -> Result<Option<Self>, String> {
        let meta = match fs::symlink_metadata(path) {
            Ok(meta) if meta.is_file() => meta,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            _ => {
                return Err(tr!(
                    "Plik nie jest zwykłym plikiem.",
                    "Path is not a regular file."
                )
                .into());
            }
        };
        let mut bytes = Vec::new();
        File::open(path)
            .and_then(|f| f.take(LIMIT + 1).read_to_end(&mut bytes))
            .map_err(io)?;
        if bytes.len() as u64 > LIMIT {
            return Err(tr!(
                "Plik jest za duży, aby zapisać go do cofnięcia.",
                "File is too large to keep for undo."
            )
            .into());
        }
        Ok(Some(Self {
            bytes,
            permissions: meta.permissions(),
            modified: meta.modified().map_err(io)?,
        }))
    }
}

fn matches(a: &Option<Snapshot>, b: &Option<Snapshot>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(a), Some(b)) => a.bytes == b.bytes && a.permissions == b.permissions,
        _ => false,
    }
}

enum Undo {
    Index {
        head: Head,
        before: Option<Snapshot>,
        after: Option<Snapshot>,
    },
    Discard {
        head: Head,
        path: String,
        before: Option<Snapshot>,
        after: Option<Snapshot>,
    },
    Commit {
        before: Head,
        after: Head,
        index_before: Option<Snapshot>,
        index_after: Option<Snapshot>,
    },
    Switch {
        before: Head,
        after: Head,
    },
}

impl Undo {
    fn bytes(&self) -> usize {
        let pair = match self {
            Self::Index { before, after, .. }
            | Self::Discard { before, after, .. }
            | Self::Commit {
                index_before: before,
                index_after: after,
                ..
            } => [before, after],
            Self::Switch { .. } => return 0,
        };
        pair.into_iter()
            .flatten()
            .map(|snapshot| snapshot.bytes.len())
            .sum()
    }
}

fn remember(stack: &mut VecDeque<(PathBuf, Undo)>, root: &Path, entry: Undo) {
    stack.push_back((root.into(), entry));
    let mut bytes: usize = stack.iter().map(|(_, entry)| entry.bytes()).sum();
    while stack.len() > 40 || bytes > 64 * 1024 * 1024 {
        if let Some((_, entry)) = stack.pop_front() {
            bytes -= entry.bytes();
        }
    }
}

fn io(e: std::io::Error) -> String {
    e.to_string()
}

fn changed() -> String {
    tr!(
        "Repozytorium zmieniło się poza przeglądem. Odśwież zmiany.",
        "The repository changed outside Review. Refresh the changes."
    )
    .into()
}

fn root(path: &Path) -> Result<PathBuf, String> {
    let path = crate::file_panel::root(path)?;
    let top = git(&path, &["rev-parse", "--show-toplevel"])?;
    if Path::new(top.trim_end_matches(['\r', '\n']))
        .canonicalize()
        .is_ok_and(|top| top == path)
        && crate::git::git_dir(&path).is_some()
    {
        Ok(path)
    } else {
        Err(tr!(
            "Wybierz główny katalog repozytorium.",
            "Select the repository root."
        )
        .into())
    }
}

fn index_path(root: &Path) -> Result<PathBuf, String> {
    Ok(git(
        root,
        &["rev-parse", "--path-format=absolute", "--git-path", "index"],
    )?
    .trim_end_matches(['\n', '\r'])
    .into())
}

/// Hold Git's real index lock while an operation runs against a private copy.
/// Git clients cannot stage between our read, write and journal entry.
struct IndexLock {
    path: PathBuf,
    lock_path: PathBuf,
    file: Option<File>,
    renamed: bool,
}

impl IndexLock {
    fn open(root: &Path) -> Result<Self, String> {
        let path = index_path(root)?;
        let mut name = path.as_os_str().to_os_string();
        name.push(".lock");
        let lock_path = PathBuf::from(name);
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&lock_path)
            .map_err(io)?;
        Ok(Self {
            path,
            lock_path,
            file: Some(file),
            renamed: false,
        })
    }

    fn replace(&mut self, snapshot: &Option<Snapshot>) -> Result<(), String> {
        if let Some(snapshot) = snapshot {
            let mut file = self.file.take().expect("index lock is used once");
            file.write_all(&snapshot.bytes).map_err(io)?;
            file.set_permissions(snapshot.permissions.clone())
                .map_err(io)?;
            file.set_times(FileTimes::new().set_modified(snapshot.modified))
                .map_err(io)?;
            file.sync_all().map_err(io)?;
            drop(file);
            fs::rename(&self.lock_path, &self.path).map_err(io)?;
            self.renamed = true;
        } else if let Err(e) = fs::remove_file(&self.path)
            && e.kind() != ErrorKind::NotFound
        {
            return Err(io(e));
        }
        Ok(())
    }
}

impl Drop for IndexLock {
    fn drop(&mut self) {
        self.file.take();
        if !self.renamed {
            let _ = fs::remove_file(&self.lock_path);
        }
    }
}

fn edit_index(
    path: &Path,
    action: impl FnOnce(&Path, &Path) -> Result<(), String>,
) -> Result<(), String> {
    let root = root(path)?;
    let mut stack = JOURNAL.lock().unwrap();
    let mut lock = IndexLock::open(&root)?;
    let head = Head::read(&root);
    let before = Snapshot::read(&lock.path)?;
    let scratch = tempfile::tempdir_in(lock.path.parent().ok_or_else(changed)?).map_err(io)?;
    let index = scratch.path().join("index");
    if let Some(before) = &before {
        let mut file = File::create(&index).map_err(io)?;
        file.write_all(&before.bytes).map_err(io)?;
        file.set_permissions(before.permissions.clone())
            .map_err(io)?;
        // Git uses the index mtime to detect potentially stale stat entries.
        // Copying it at the current time can mask a same-size worktree edit.
        file.set_times(FileTimes::new().set_modified(before.modified))
            .map_err(io)?;
    }
    action(&root, &index)?;
    let after = Snapshot::read(&index)?;
    if head != Head::read(&root) || !matches(&before, &Snapshot::read(&lock.path)?) {
        return Err(changed());
    }
    if !matches(&before, &after) {
        lock.replace(&after)?;
        remember(
            &mut stack,
            &root,
            Undo::Index {
                head,
                before,
                after,
            },
        );
    }
    Ok(())
}

fn index_command(root: &Path, index: &Path) -> Command {
    let mut command = git_cmd(root);
    command
        .env("GIT_INDEX_FILE", index)
        .args(["-c", "core.splitIndex=false"]);
    command
}

pub fn stage(path: &Path, file: &str) -> Result<(), String> {
    edit_index(path, |root, index| {
        validate_rel_path(file)?;
        ensure_not_dir(root, file, false)?;
        run_git(index_command(root, index), &["add", "--", file], None).map(|_| ())
    })
}

pub fn unstage(path: &Path, file: &str) -> Result<(), String> {
    edit_index(path, |root, index| {
        validate_rel_path(file)?;
        let has_head = Head::read(root).oid.is_some();
        ensure_not_dir(root, file, has_head)?;
        let args: &[&str] = if has_head {
            &["reset", "-q", "HEAD", "--", file]
        } else {
            &["rm", "--cached", "-f", "--", file]
        };
        run_git(index_command(root, index), args, None).map(|_| ())
    })
}

pub fn stage_selection(
    path: &Path,
    file: &str,
    shown: &DiffHunk,
    selection: Option<usize>,
) -> Result<(), String> {
    edit_index(path, |root, index| {
        validate_rel_path(file)?;
        ensure_not_dir(root, file, false)?;
        if status(root)?
            .files
            .iter()
            .any(|entry| entry.path == file && entry.untracked)
        {
            crate::file_panel::checked(root, file, false)?;
            run_git(index_command(root, index), &["add", "-N", "--", file], None)?;
        }
        let current = diff_with(index_command(root, index), root, false, Some(file))?;
        let source = current
            .into_iter()
            .find(|diff| diff.path == file && !diff.is_binary)
            .and_then(|diff| {
                diff.hunks.into_iter().find(|hunk| {
                    hunk.old_start == shown.old_start
                        && hunk.new_start == shown.new_start
                        && hunk.lines == shown.lines
                })
            })
            .ok_or_else(changed)?;
        let hunk = match selection {
            Some(line) => select_line(source, line)?,
            None => source,
        };
        let patch = build_hunk_patch(file, &hunk)?;
        run_git(
            index_command(root, index),
            &["apply", "--cached", "--whitespace=nowarn"],
            Some(patch.as_bytes()),
        )
        .map(|_| ())
    })
}

fn select_line(mut hunk: DiffHunk, selected: usize) -> Result<DiffHunk, String> {
    if !hunk
        .lines
        .get(selected)
        .is_some_and(|line| line.kind != LineKind::Context)
    {
        return Err(changed());
    }
    // Unselected removals still exist in the index. Unselected additions have
    // no counterpart there. Use both facts to form the new side of the patch.
    hunk.lines = hunk
        .lines
        .into_iter()
        .enumerate()
        .filter_map(|(i, mut line)| {
            if i != selected {
                match line.kind {
                    LineKind::Add => return None,
                    LineKind::Del => line.kind = LineKind::Context,
                    LineKind::Context => (),
                }
            }
            Some(line)
        })
        .collect();
    hunk.new_lines = hunk
        .lines
        .iter()
        .filter(|line| line.kind != LineKind::Del)
        .count() as u32;
    hunk.new_start = match (hunk.old_lines, hunk.new_lines) {
        (0, _) => hunk.old_start + 1,
        (_, 0) => hunk.old_start.saturating_sub(1),
        _ => hunk.old_start,
    };
    Ok(hunk)
}

fn worktree_snapshot(root: &Path, file: &str) -> Result<(PathBuf, Option<Snapshot>), String> {
    let path = crate::file_panel::checked(root, file, true)?;
    let snapshot = match fs::symlink_metadata(&path) {
        Ok(meta) if meta.is_file() => {
            let bytes = crate::project::read_regular(root, Path::new(file), LIMIT)?;
            Some(Snapshot {
                bytes,
                permissions: meta.permissions(),
                modified: meta.modified().map_err(io)?,
            })
        }
        Err(e) if e.kind() == ErrorKind::NotFound => None,
        _ => return Err(changed()),
    };
    Ok((path, snapshot))
}

pub fn discard(path: &Path, file: &str) -> Result<(), String> {
    let root = root(path)?;
    let mut stack = JOURNAL.lock().unwrap();
    let index = IndexLock::open(&root)?;
    let head = Head::read(&root);
    let (_, before) = worktree_snapshot(&root, file)?;
    let scratch = tempfile::tempdir_in(index.path.parent().ok_or_else(changed)?).map_err(io)?;
    let prefix = format!("--prefix={}/", scratch.path().to_str().ok_or_else(changed)?);
    // Materialize the replacement in private storage first. If checkout or
    // snapshotting fails, the user's file is still intact.
    git(&root, &["checkout-index", &prefix, "--", file])?;
    let after = Snapshot::read(&scratch.path().join(file))?;
    if after.is_none() || head != Head::read(&root) {
        return Err(changed());
    }
    if !matches(&before, &after) {
        restore_file(&root, file, &after, &before)?;
        remember(
            &mut stack,
            &root,
            Undo::Discard {
                head,
                path: file.into(),
                before,
                after,
            },
        );
    }
    Ok(())
}

fn in_progress(root: &Path) -> bool {
    crate::git::git_dir(root).is_some_and(|git| {
        [
            "MERGE_HEAD",
            "CHERRY_PICK_HEAD",
            "REVERT_HEAD",
            "rebase-merge",
            "rebase-apply",
        ]
        .iter()
        .any(|name| git.join(name).exists())
    })
}

pub fn commit(path: &Path, message: &str) -> Result<String, String> {
    let root = root(path)?;
    let mut stack = JOURNAL.lock().unwrap();
    let before = Head::read(&root);
    let index_before = Snapshot::read(&index_path(&root)?)?;
    let in_progress = in_progress(&root);
    let hash = super::commit(&root, message)?;
    let after = Head::read(&root);
    // Rewinding an ordinary commit can restore its index. A merge/rebase has
    // other Git state that cannot be reconstructed by moving HEAD.
    let parents = git(&root, &["rev-list", "--parents", "-1", "HEAD"]).unwrap_or_default();
    let mut ids = parents.split_whitespace();
    if !in_progress
        && after.oid.is_some()
        && ids.next() == after.oid.as_deref()
        && ids.next() == before.oid.as_deref()
        && ids.next().is_none()
        && before.reference == after.reference
        && let Ok(index_after) = Snapshot::read(&index_path(&root)?)
    {
        remember(
            &mut stack,
            &root,
            Undo::Commit {
                before,
                after,
                index_before,
                index_after,
            },
        );
    } else {
        stack.retain(|(repo, _)| repo != &root);
    }
    Ok(hash)
}

pub fn switch(path: &Path, branch: &str) -> Result<(), String> {
    let root = root(path)?;
    let mut stack = JOURNAL.lock().unwrap();
    let before = Head::read(&root);
    crate::git::switch(&root, branch)?;
    let after = Head::read(&root);
    if before != after && before.oid.is_some() {
        remember(&mut stack, &root, Undo::Switch { before, after });
    }
    Ok(())
}

fn restore_file(
    root: &Path,
    file: &str,
    before: &Option<Snapshot>,
    after: &Option<Snapshot>,
) -> Result<(), String> {
    let (path, current) = worktree_snapshot(root, file)?;
    if !matches(after, &current) {
        return Err(changed());
    }
    if let Some(snapshot) = before {
        let mut tmp =
            tempfile::NamedTempFile::new_in(path.parent().ok_or_else(changed)?).map_err(io)?;
        tmp.write_all(&snapshot.bytes).map_err(io)?;
        tmp.as_file()
            .set_permissions(snapshot.permissions.clone())
            .map_err(io)?;
        if !matches(after, &worktree_snapshot(root, file)?.1) {
            return Err(changed());
        }
        tmp.persist(path).map_err(|e| io(e.error))?;
    } else {
        fs::remove_file(path).map_err(io)?;
    }
    Ok(())
}

pub fn available(path: &Path) -> Result<bool, String> {
    let root = root(path)?;
    Ok(JOURNAL
        .lock()
        .unwrap()
        .iter()
        .any(|(repo, _)| repo == &root))
}

pub fn undo(path: &Path) -> Result<bool, String> {
    let root = root(path)?;
    let mut stack = JOURNAL.lock().unwrap();
    let Some(i) = stack.iter().rposition(|(repo, _)| repo == &root) else {
        return Ok(false);
    };
    match &stack[i].1 {
        Undo::Index {
            head,
            before,
            after,
        } => {
            let mut index = IndexLock::open(&root)?;
            if &Head::read(&root) != head || !matches(after, &Snapshot::read(&index.path)?) {
                return Err(changed());
            }
            index.replace(before)?;
        }
        Undo::Discard {
            head,
            path,
            before,
            after,
        } => {
            if &Head::read(&root) != head {
                return Err(changed());
            }
            restore_file(&root, path, before, after)?;
        }
        Undo::Commit {
            before,
            after,
            index_before,
            index_after,
        } => {
            let mut index = IndexLock::open(&root)?;
            if in_progress(&root)
                || &Head::read(&root) != after
                || !matches(index_after, &Snapshot::read(&index.path)?)
            {
                return Err(changed());
            }
            let reference = after.reference.as_deref().unwrap_or("HEAD");
            let oid = after.oid.as_deref().ok_or_else(changed)?;
            let previous = before.oid.as_deref();
            if let Some(previous) = previous {
                git(
                    &root,
                    &[
                        "update-ref",
                        "--no-deref",
                        "-m",
                        "Desk: undo commit",
                        reference,
                        previous,
                        oid,
                    ],
                )?;
            } else {
                git(&root, &["update-ref", "--no-deref", "-d", reference, oid])?;
            }
            if !matches(index_before, index_after)
                && let Err(error) = index.replace(index_before)
            {
                let old = previous
                    .map(str::to_string)
                    .unwrap_or_else(|| "0".repeat(oid.len()));
                git(&root, &["update-ref", "--no-deref", reference, oid, &old])?;
                return Err(error);
            }
        }
        Undo::Switch { before, after } => {
            if &Head::read(&root) != after {
                return Err(changed());
            }
            let oid = before.oid.as_deref().ok_or_else(changed)?;
            if let Some(reference) = before.reference.as_deref() {
                if git(&root, &["rev-parse", "--verify", reference])?.trim() != oid {
                    return Err(changed());
                }
                crate::git::switch(
                    &root,
                    reference.strip_prefix("refs/heads/").ok_or_else(changed)?,
                )?;
            } else {
                crate::git::switch_detach(&root, oid)?;
            }
        }
    }
    stack.remove(i);
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repo() -> tempfile::TempDir {
        let temp = tempfile::tempdir().unwrap();
        let d = temp.path();
        git(d, &["init", "-q", "-b", "main"]).unwrap();
        git(d, &["config", "user.name", "Test"]).unwrap();
        git(d, &["config", "user.email", "test@example.test"]).unwrap();
        fs::write(d.join("a.txt"), "a\nb\nc\nd\n").unwrap();
        git(d, &["add", "a.txt"]).unwrap();
        git(d, &["commit", "-qm", "Base"]).unwrap();
        temp
    }

    #[test]
    fn one_line_is_staged_and_undo_preserves_worktree_edits() {
        let temp = repo();
        let d = temp.path();
        let edited = "a\nB\nc\nD\n";
        fs::write(d.join("a.txt"), edited).unwrap();
        let shown = super::super::diff(d, false, Some("a.txt"))
            .unwrap()
            .remove(0)
            .hunks
            .remove(0);
        let line = shown
            .lines
            .iter()
            .position(|line| line.content == "D")
            .unwrap();
        stage_selection(d, "a.txt", &shown, Some(line)).unwrap();
        assert_eq!(git(d, &["show", ":a.txt"]).unwrap(), "a\nb\nc\nd\nD\n");
        assert!(stage_selection(d, "a.txt", &shown, Some(line)).is_err());
        assert!(undo(d).unwrap());
        assert!(!undo(d).unwrap());
        assert_eq!(git(d, &["show", ":a.txt"]).unwrap(), "a\nb\nc\nd\n");
        assert_eq!(fs::read_to_string(d.join("a.txt")).unwrap(), edited);
    }

    #[test]
    fn untracked_file_can_be_staged_one_line_at_a_time() {
        let temp = repo();
        let d = temp.path();
        fs::write(d.join("new.md"), "first\nsecond\nthird").unwrap();
        let shown = untracked_diff(d, "new.md")
            .unwrap()
            .unwrap()
            .hunks
            .remove(0);
        stage_selection(d, "new.md", &shown, Some(1)).unwrap();
        assert_eq!(git(d, &["show", ":new.md"]).unwrap(), "second\n");
        assert!(undo(d).unwrap());
        assert!(
            status(d)
                .unwrap()
                .files
                .iter()
                .any(|f| f.path == "new.md" && f.untracked)
        );
    }

    #[test]
    fn a_git_lock_and_external_index_writes_win_over_undo() {
        let temp = repo();
        let d = temp.path();
        fs::write(d.join("a.txt"), "new").unwrap();
        {
            let _lock = IndexLock::open(d).unwrap();
            assert!(stage(d, "a.txt").is_err());
        }
        stage(d, "a.txt").unwrap();
        fs::write(d.join("b.txt"), "external").unwrap();
        git(d, &["add", "b.txt"]).unwrap();
        assert!(undo(d).is_err());
        assert_eq!(git(d, &["show", ":b.txt"]).unwrap(), "external");
        assert_eq!(git(d, &["show", ":a.txt"]).unwrap(), "new");
    }

    #[test]
    fn undo_discard_checks_the_worktree_and_restores_exact_bytes() {
        let temp = repo();
        let d = temp.path();
        git(d, &["config", "core.autocrlf", "true"]).unwrap();
        let checkout = b"a\r\nb\r\nc\r\nd\r\n";
        let binary = [0, 0xff, 13];
        fs::write(d.join("a.txt"), binary).unwrap();
        discard(d, "a.txt").unwrap();
        assert_eq!(fs::read(d.join("a.txt")).unwrap(), checkout);
        fs::write(d.join("a.txt"), "later edit").unwrap();
        assert!(undo(d).is_err());
        assert_eq!(fs::read(d.join("a.txt")).unwrap(), b"later edit");
        fs::write(d.join("a.txt"), checkout).unwrap();
        assert!(undo(d).unwrap());
        assert_eq!(fs::read(d.join("a.txt")).unwrap(), binary);
        fs::remove_file(d.join("a.txt")).unwrap();
        discard(d, "a.txt").unwrap();
        assert!(undo(d).unwrap());
        assert!(!d.join("a.txt").exists());
    }

    #[test]
    fn undo_switch_commit_and_stage_in_order() {
        let temp = repo();
        let d = temp.path();
        let base = Head::read(d);
        fs::write(d.join("a.txt"), "new").unwrap();
        stage(d, "a.txt").unwrap();
        commit(d, "Edit").unwrap();
        git(d, &["branch", "other"]).unwrap();
        switch(d, "other").unwrap();
        assert!(undo(d).unwrap());
        assert_eq!(Head::read(d).reference, base.reference);
        assert!(undo(d).unwrap());
        assert_eq!(Head::read(d).oid, base.oid);
        assert_eq!(git(d, &["show", ":a.txt"]).unwrap(), "new");
        assert!(undo(d).unwrap());
        assert_eq!(git(d, &["show", ":a.txt"]).unwrap(), "a\nb\nc\nd\n");
        assert_eq!(fs::read_to_string(d.join("a.txt")).unwrap(), "new");
    }

    #[test]
    fn undo_switch_refuses_to_overwrite_ignored_file() {
        let temp = repo();
        let d = temp.path();
        git(d, &["config", "commit.gpgsign", "false"]).unwrap();
        fs::write(d.join(".env"), "tracked-on-main").unwrap();
        git(d, &["add", ".env"]).unwrap();
        git(d, &["commit", "-qm", "Track env on main"]).unwrap();

        git(d, &["switch", "-qc", "other"]).unwrap();
        git(d, &["rm", "-q", ".env"]).unwrap();
        fs::write(d.join(".gitignore"), ".env\n").unwrap();
        git(d, &["add", ".gitignore"]).unwrap();
        git(d, &["commit", "-qm", "Ignore env on other"]).unwrap();

        // Undo back to a named branch.
        git(d, &["switch", "-q", "main"]).unwrap();
        switch(d, "other").unwrap();
        fs::write(d.join(".env"), "secret-local-env").unwrap();
        let err = undo(d).unwrap_err();
        assert!(err.contains(".env"), "{err}");
        assert!(!err.contains("would be overwritten by checkout"), "{err}");
        assert_eq!(fs::read_to_string(d.join(".env")).unwrap(), "secret-local-env");
        assert_eq!(Head::read(d).reference.as_deref(), Some("refs/heads/other"));

        // Undo back to a detached HEAD.
        fs::remove_file(d.join(".env")).unwrap();
        assert!(undo(d).unwrap());
        let main_oid = git(d, &["rev-parse", "main"]).unwrap().trim().to_string();
        git(d, &["switch", "-q", "--detach", &main_oid]).unwrap();
        switch(d, "other").unwrap();
        fs::write(d.join(".env"), "secret-detached-env").unwrap();
        let err = undo(d).unwrap_err();
        assert!(err.contains(".env"), "{err}");
        assert!(!err.contains("would be overwritten by checkout"), "{err}");
        assert_eq!(
            fs::read_to_string(d.join(".env")).unwrap(),
            "secret-detached-env"
        );
        assert_eq!(Head::read(d).reference.as_deref(), Some("refs/heads/other"));
    }

    #[test]
    fn graph_includes_side_branches_refs_and_merge_connectors() {
        let temp = repo();
        let d = temp.path();
        git(d, &["switch", "-qc", "side"]).unwrap();
        git(
            d,
            &[
                "commit",
                "--allow-empty",
                "-qm",
                "Side commit",
                "-m",
                "Multiline body",
            ],
        )
        .unwrap();
        git(d, &["switch", "main"]).unwrap();
        git(d, &["commit", "--allow-empty", "-qm", "Main commit"]).unwrap();
        git(d, &["merge", "--no-ff", "-m", "Merge", "side"]).unwrap();
        git(d, &["branch", "unmerged", "HEAD^2"]).unwrap();
        let rows = graph(d, 40, true).unwrap();
        assert_eq!(rows.len(), 4);
        assert!(rows.iter().any(|row| row.commit.subject == "Merge" && row.parents.len() == 2));
        assert!(rows.iter().any(|row| row.refs.contains("unmerged") && row.commit.subject == "Side commit"));
        assert_eq!(graph(d, 40, false).unwrap().len(), 4);
        assert!(commit_diff(d, &rows[0].commit.hash, None).is_ok());
        // An option of git in place of a hash would write a file.
        assert!(commit_diff(d, "--output=stolen", None).is_err());
        assert!(!d.join("stolen").exists());
    }
}
