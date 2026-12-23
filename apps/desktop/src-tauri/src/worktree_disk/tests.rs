use super::*;
use crate::orchestrator::{create_worktree, create_worktree_for_branch_with_workflows, remove_worktree, worktree_folder};
use std::fs;
use volumes::Details;

const ID: &str = "AAAAAAAA-0000-4000-8000-000000000001";

/// Disks as the test wants them; a folder stands for each.
#[derive(Clone, Default)]
struct Plugged(Arc<Mutex<Vec<Mount>>>, Arc<Mutex<u64>>);

impl System for Plugged {
    fn mounted(&self) -> Vec<Mount> {
        lock(&self.0).clone()
    }
    fn details(&self, _: &Mount) -> Details {
        Details { kind: "SSD, USB".into(), encrypted: Some(false), ..Details::default() }
    }
    fn space(&self, _: &Path) -> Option<(u64, u64)> {
        Some((*lock(&self.1), 1_000_000_000_000))
    }
}

struct Desk {
    dir: tempfile::TempDir,
    root: PathBuf,
    project: PathBuf,
    plugged: Plugged,
    disks: Arc<Disks>,
}

impl Drop for Desk {
    fn drop(&mut self) {
        TEST.with(|t| *t.borrow_mut() = None);
    }
}

fn run(dir: &Path, args: &[&str]) -> String {
    git(dir, args).unwrap_or_else(|e| panic!("git {args:?}: {e}")).trim().to_string()
}

fn repo(at: &Path) {
    fs::create_dir_all(at).unwrap();
    run(at, &["init", "-q", "-b", "main"]);
    for (k, v) in [("user.name", "Test"), ("user.email", "test@example.com"), ("commit.gpgsign", "false")] {
        run(at, &["config", k, v]);
    }
    fs::write(at.join("a.txt"), "raz\n").unwrap();
    run(at, &["add", "."]);
    run(at, &["commit", "-qm", "start"]);
}

/// A project, and a chosen disk `agents` that is plugged in.
fn desk() -> Desk {
    let dir = tempfile::tempdir().unwrap();
    let root = crate::discovery::strip_verbatim_on_windows(dir.path().canonicalize().unwrap());
    let project = root.join("mac/sklep");
    repo(&project);
    let plugged = Plugged::default();
    *lock(&plugged.1) = 500_000_000_000;
    let disks = Arc::new(Disks::load(&root.join("support"), Box::new(plugged.clone())));
    TEST.with(|t| *t.borrow_mut() = Some(disks.clone()));
    let d = Desk { dir, root, project, plugged, disks };
    d.plug("agents");
    d.disks.choose(Some(ID), false).unwrap();
    d
}

impl Desk {
    fn disk(&self, name: &str) -> PathBuf {
        self.root.join("Volumes").join(name)
    }

    fn plug(&self, name: &str) -> PathBuf {
        let format = if cfg!(target_os = "macos") { "apfs" } else if cfg!(windows) { "NTFS" } else { "ext4" };
        let path = self.disk(name);
        fs::create_dir_all(&path).unwrap();
        *lock(&self.plugged.0) = vec![Mount { id: ID.into(), path: path.clone(), format: format.into(), read_only: false, hidden: false }];
        self.disks.look_again();
        path
    }

    /// Its files are out of reach, as they are without the disk.
    fn unplug(&self, name: &str) {
        fs::rename(self.disk(name), self.root.join("w-szufladzie")).unwrap();
        lock(&self.plugged.0).clear();
        self.disks.look_again();
    }

    fn plug_back(&self, name: &str) {
        fs::rename(self.root.join("w-szufladzie"), self.disk(name)).unwrap();
        self.plug(name);
    }

    fn on_mac(&self) -> PathBuf {
        self.root.join("mac/sklep-worktrees")
    }

    fn task(&self, kind: Kind, rel: &str, branch: &str) -> Task {
        Task { kind, by: (kind == Kind::Agent).then(|| "kierownik".into()), ..Task::step(&self.project, rel, branch) }
    }

    fn after_restart(&self) -> Disks {
        Disks::load(&self.root.join("support"), Box::new(self.plugged.clone()))
    }
}

#[test]
fn what_stopped_with_its_disk_has_neither_finished_nor_failed() {
    let d = desk();
    let copy = create_worktree(&d.project, "mcp", "nowe").unwrap();
    let away = |slug: &str, path: &Path| holds(slug, Some(path));
    assert!(!away("a-1", &copy) && !away("a-1", &d.project));
    // Pulled out, and nobody has looked since: the system knows it first.
    d.disks.mounts();
    lock(&d.plugged.0).clear();
    assert!(away("a-1", &copy) && !away("a-1", &d.project), "only what is on it");
    d.plug("agents");
    assert!(!away("a-1", &copy));
    // Let go by the owner: the disk is still there for a moment.
    let paused = Paused { slug: "a-1".into(), path: copy.display().to_string(), moved_from: None, agent: "claude".into(), instance: 0, account: String::new(), resume: None, model: None, effort: None, busy: true, chat: false, disk: ID.into() };
    d.disks.pause(&[paused]).unwrap();
    assert!(away("a-1", &copy) && holds("a-1", None) && !away("a-2", &copy));
    d.disks.unpause(&["a-1".into()]).unwrap();
    assert!(!away("a-1", &copy));
}

#[test]
fn new_worktrees_go_to_the_chosen_disk_and_old_ones_stay() {
    let d = desk();
    d.disks.choose(None, false).unwrap();
    let old = create_worktree(&d.project, "mcp", "stare").unwrap();
    assert_eq!(old, d.on_mac().join("mcp/stare"));
    d.disks.choose(Some(ID), false).unwrap();
    let new = create_worktree(&d.project, "mcp", "nowe").unwrap();
    assert_eq!(new, d.disk("agents").join("sklep-worktrees/mcp/nowe"));
    let session = create_worktree_for_branch_with_workflows(&d.project.to_string_lossy(), "feat/kasa", None, &[]).unwrap();
    assert_eq!(Path::new(&session.path), d.disk("agents").join("sklep-worktrees/session/feat/kasa"));
    // The old one is found where it was, also by those who only ask for its folder.
    assert_eq!(create_worktree(&d.project, "mcp", "stare").unwrap(), old);
    assert_eq!(worktree_folder(&d.project, "mcp", "stare").unwrap(), old);
    // Back to the computer: what is on the disk is still found there.
    d.disks.choose(None, false).unwrap();
    assert_eq!(worktree_folder(&d.project, "mcp", "nowe").unwrap(), new);
    assert_eq!(create_worktree(&d.project, "mcp", "inne").unwrap(), d.on_mac().join("mcp/inne"));
    remove_worktree(&d.project, "mcp", "nowe").unwrap();
    assert!(!new.exists() && entry(&d.project, &new).is_none(), "Desk's own lock does not stop Desk");
}

#[test]
fn two_projects_of_one_name_do_not_share_a_folder() {
    let d = desk();
    let other = d.root.join("mac/inny/sklep");
    repo(&other);
    let (a, b) = (create_worktree(&d.project, "mcp", "x").unwrap(), create_worktree(&other, "mcp", "x").unwrap());
    assert_eq!(a, d.disk("agents").join("sklep-worktrees/mcp/x"));
    assert_eq!(b, d.disk("agents").join("sklep-2-worktrees/mcp/x"));
    assert_eq!(d.after_restart().known()[0].folders.len(), 2, "kept across a restart");
}

#[test]
fn without_the_disk_nothing_is_made_on_the_computer() {
    let d = desk();
    let there = create_worktree(&d.project, "mcp", "jest").unwrap();
    d.unplug("agents");
    for name in ["jest", "nowe"] {
        let e = create_worktree(&d.project, "mcp", name).unwrap_err();
        assert!(is_away(&e) && e.contains("agents"), "{e}");
    }
    let e = create_worktree_for_branch_with_workflows(&d.project.to_string_lossy(), "feat/kasa", None, &[]).unwrap_err();
    assert!(is_away(&e), "{e}");
    assert!(!d.on_mac().exists() && !d.disk("agents").exists());
    // Another disk that took the path is not this one.
    fs::create_dir_all(d.disk("agents")).unwrap();
    lock(&d.plugged.0).push(Mount { id: "INNY".into(), path: d.disk("agents"), format: "apfs".into(), read_only: false, hidden: false });
    d.disks.look_again();
    assert!(is_away(&create_worktree(&d.project, "mcp", "nowe").unwrap_err()));
    assert_eq!(fs::read_dir(d.disk("agents")).unwrap().count(), 0);
    fs::remove_dir(d.disk("agents")).unwrap();
    d.plug_back("agents");
    assert_eq!(create_worktree(&d.project, "mcp", "jest").unwrap(), there);
    assert!(create_worktree(&d.project, "mcp", "nowe").unwrap().is_dir());
}

#[test]
fn nothing_removes_what_git_knows_while_the_disk_is_away() {
    let d = desk();
    let there = create_worktree(&d.project, "mcp", "jest").unwrap();
    let by_hand = create_worktree(&d.project, "mcp", "skasowane").unwrap();
    fs::remove_dir_all(&by_hand).unwrap();
    // On a disk that is there, only this one entry goes.
    remove_worktree(&d.project, "mcp", "skasowane").unwrap();
    assert!(entry(&d.project, &by_hand).is_none());
    d.unplug("agents");
    assert!(is_away(&remove_worktree(&d.project, "mcp", "jest").unwrap_err()));
    assert!(is_away(&forget_missing(&d.project, &there).unwrap_err()));
    // Neither does git itself, whoever asks it to: the worktree is locked.
    run(&d.project, &["worktree", "prune", "--expire", "now"]);
    run(&d.project, &["gc", "-q", "--prune=now"]);
    assert_eq!(entry(&d.project, &there).unwrap().branch.as_deref(), Some("wf/mcp/jest"));
    d.plug_back("agents");
    assert_eq!(run(&there, &["status", "--porcelain"]), "");
}

#[test]
fn the_same_disk_under_another_path_is_followed() {
    let d = desk();
    let there = create_worktree(&d.project, "mcp", "jest").unwrap();
    fs::write(there.join("a.txt"), "dwa\n").unwrap();
    d.disks.pause(&[Paused {
        slug: "jest-1".into(), path: there.display().to_string(), moved_from: None, agent: "claude".into(), instance: 0, account: String::new(),
        resume: None, model: None, effort: None, busy: true, chat: false, disk: ID.into(),
    }]).unwrap();
    d.unplug("agents");
    d.plug_back("agents 1");
    let moved = d.disk("agents 1").join("sklep-worktrees/mcp/jest");
    assert_eq!(create_worktree(&d.project, "mcp", "jest").unwrap(), moved);
    assert_eq!(entry(&d.project, &moved).unwrap().branch.as_deref(), Some("wf/mcp/jest"));
    assert_eq!(run(&moved, &["status", "--porcelain"]), "M a.txt", "the unsaved work is there");
    let p = &d.disks.paused()[0];
    assert_eq!((Path::new(&p.path), p.moved_from.as_deref().map(Path::new)), (&*moved, Some(&*there)));
    assert_eq!(d.disks.chosen().unwrap().mount, d.disk("agents 1"), "still the chosen one");
    assert!(create_worktree(&d.project, "mcp", "nowe").unwrap().starts_with(d.disk("agents 1")));
}

#[test]
fn waiting_work_survives_a_restart_and_starts_with_the_disk() {
    let d = desk();
    d.unplug("agents");
    let task = d.disks.wait(d.task(Kind::Agent, "mcp/nowe", "wf/mcp/nowe")).unwrap();
    assert_eq!(task.disk, "agents");
    assert_eq!(d.disks.wait(d.task(Kind::Agent, "mcp/nowe", "wf/mcp/nowe")).unwrap().id, task.id, "asked twice, waits once");
    let make = |t: &Task| {
        let (group, name) = t.rel.split_once('/').unwrap();
        create_worktree(Path::new(&t.project), group, name)
    };
    let told = Mutex::new(Vec::new());
    let hand = |t: &Task, p: &Path| {
        lock(&told).push((t.by.clone().unwrap(), p.to_path_buf()));
        Ok(())
    };
    let disks = Arc::new(d.after_restart());
    TEST.with(|t| *t.borrow_mut() = Some(disks.clone()));
    assert!(!disks.serve(make, hand), "the disk is still away");
    assert_eq!(disks.tasks().len(), 1);
    d.plug_back("agents");
    disks.look_again();
    assert!(disks.serve(make, hand));
    let path = d.disk("agents").join("sklep-worktrees/mcp/nowe");
    assert_eq!(*lock(&told), [("kierownik".to_string(), path.clone())]);
    assert!(path.is_dir() && disks.tasks().is_empty() && !disks.serve(make, hand));
}

#[test]
fn work_that_cannot_be_handed_over_stays_on_the_list_with_the_reason() {
    let d = desk();
    let task = d.disks.wait(d.task(Kind::Agent, "mcp/nowe", "wf/mcp/nowe")).unwrap();
    let path = d.root.join("gotowe");
    let tries = Mutex::new(0);
    let make = |_: &Task| Ok(path.clone());
    let hand = |_: &Task, _: &Path| {
        *lock(&tries) += 1;
        Err("sesja zamknięta".to_string())
    };
    assert!(d.disks.serve(make, hand) && !d.disks.serve(make, hand));
    assert_eq!(*lock(&tries), 1, "not again every second");
    let left = &d.disks.tasks()[0];
    assert_eq!((left.state, left.error.as_deref(), left.path.as_deref()), (TaskState::Failed, Some("sesja zamknięta"), path.to_str()));
    d.disks.drop_task(&task.id).unwrap();
    assert!(d.after_restart().tasks().is_empty());
}

#[test]
fn a_lock_in_the_middle_leaves_the_rest_waiting() {
    let d = desk();
    let locked = Arc::new(Mutex::new(false));
    let asked = locked.clone();
    d.disks.ask_lock(move || *lock(&asked));
    for name in ["raz", "dwa"] {
        d.disks.wait(d.task(Kind::Agent, &format!("mcp/{name}"), name)).unwrap();
    }
    let states = || d.disks.tasks().iter().map(|t| t.state).collect::<Vec<_>>();
    let told = Mutex::new(0);
    let hand = |_: &Task, _: &Path| {
        *lock(&told) += 1;
        Ok(())
    };
    // The owner locks Desk while the first worktree is being made.
    let make = |t: &Task| {
        *lock(&locked) = true;
        Ok(d.root.join(&t.rel))
    };
    d.disks.serve(make, hand);
    assert_eq!((states(), *lock(&told)), (vec![TaskState::Made, TaskState::Waiting], 0));
    *lock(&locked) = false;
    d.disks.serve(|t| Ok(d.root.join(&t.rel)), hand);
    assert_eq!((states(), *lock(&told)), (vec![], 2));
}

#[test]
fn the_owner_can_have_it_done_on_this_computer() {
    let d = desk();
    d.unplug("agents");
    let task = d.disks.wait(d.task(Kind::Session, "session/_/kasa", "kasa")).unwrap();
    d.disks.do_here(&task.id).unwrap();
    let make = |t: &Task| create_worktree_for_branch_with_workflows(&t.project, &t.branch, None, &[]).map(|w| PathBuf::from(w.path));
    assert!(d.disks.serve(make, |_, _| Ok(())));
    assert!(d.on_mac().join("session/_/kasa").is_dir());
    // Only this one: everything else still waits.
    assert!(is_away(&create_worktree(&d.project, "mcp", "inne").unwrap_err()));
}

#[test]
fn a_step_of_a_workflow_waits_by_itself() {
    let d = desk();
    let wait = |disks: Arc<Disks>, project: PathBuf, node: &'static str, wanted: Arc<Mutex<bool>>| {
        std::thread::spawn(move || {
            TEST.with(|t| *t.borrow_mut() = Some(disks));
            patiently(&project, &format!("noc/{node}"), "b", || *lock(&wanted), || create_worktree(&project, "noc", node))
        })
    };
    let until = |what: &dyn Fn() -> bool| {
        let start = Instant::now();
        while !what() {
            assert!(start.elapsed().as_secs() < 10, "never happened");
            std::thread::sleep(Duration::from_millis(5));
        }
    };
    let yes = Arc::new(Mutex::new(true));
    let locked = Arc::new(Mutex::new(true));
    let asked = locked.clone();
    d.disks.ask_lock(move || *lock(&asked));
    d.unplug("agents");
    let step = wait(d.disks.clone(), d.project.clone(), "krok", yes.clone());
    until(&|| d.disks.tasks().len() == 1);
    d.plug_back("agents");
    // While Desk is locked it waits on, also with the disk there.
    std::thread::sleep(Duration::from_millis(300));
    assert!(!step.is_finished() && d.disks.tasks().len() == 1 && d.disks.view(&d.project).locked);
    *lock(&locked) = false;
    assert_eq!(step.join().unwrap().unwrap(), d.disk("agents").join("sklep-worktrees/noc/krok"));
    assert!(d.disks.tasks().is_empty());

    // Stopped by the owner: it ends with the reason and leaves no trace.
    d.unplug("agents");
    let step = wait(d.disks.clone(), d.project.clone(), "drugi", yes.clone());
    until(&|| d.disks.tasks().len() == 1);
    *lock(&yes) = false;
    assert!(is_away(&step.join().unwrap().unwrap_err()));
    assert!(d.disks.tasks().is_empty() && !d.on_mac().exists());

    // "Do it on this computer" takes the whole run.
    *lock(&yes) = true;
    let step = wait(d.disks.clone(), d.project.clone(), "trzeci", yes);
    until(&|| d.disks.tasks().len() == 1);
    d.disks.do_here(&d.disks.tasks()[0].id).unwrap();
    assert_eq!(step.join().unwrap().unwrap(), d.on_mac().join("noc/trzeci"));
    assert!(create_worktree(&d.project, "noc", "czwarty").unwrap().starts_with(d.on_mac()));
}

#[test]
fn held_runs_are_given_back_once() {
    let d = desk();
    let held = Held { flow: true, id: "noc".into(), disk: ID.into() };
    d.disks.hold(held.clone()).unwrap();
    d.disks.hold(held.clone()).unwrap();
    assert!(d.disks.release("INNY").is_empty());
    assert_eq!(d.after_restart().release(ID), std::slice::from_ref(&held));
    assert_eq!(d.disks.release(ID), [held]);
    assert!(d.disks.release(ID).is_empty());
}

#[test]
fn little_space_is_said_once_and_not_on_and_off() {
    let d = desk();
    let low = |free: u64| {
        *lock(&d.plugged.1) = free;
        let v = d.disks.view(&d.project);
        assert_eq!(v.mac.low, v.chosen.as_ref().unwrap().space.low);
        v.mac.low
    };
    assert!(!low(21_000_000_000));
    assert!(low(19_000_000_000));
    assert!(low(24_000_000_000), "a little more is not enough yet");
    assert!(!low(26_000_000_000) && !low(24_000_000_000));
    d.unplug("agents");
    let v = d.disks.view(&d.project);
    assert!(!v.chosen.unwrap().present);
    assert!(v.disks[0].name == "agents" && !v.disks[0].present);
}

#[test]
fn a_damaged_file_is_kept_aside() {
    let d = desk();
    let file = d.root.join("support/worktree-disk.json");
    fs::write(&file, "{").unwrap();
    assert!(d.after_restart().chosen().is_none());
    assert!(file.with_extension("json.damaged").is_file() && !file.exists());
}

#[cfg(unix)]
#[test]
fn an_unused_worktree_moves_with_its_unsaved_work_and_a_used_one_stays() {
    let d = desk();
    d.disks.choose(None, false).unwrap();
    let old = create_worktree(&d.project, "mcp", "stare").unwrap();
    d.disks.choose(Some(ID), false).unwrap();
    fs::write(old.join("a.txt"), "dwa\n").unwrap();
    fs::write(old.join("nowy.txt"), "n\n").unwrap();
    std::os::unix::fs::symlink("a.txt", old.join("skrot")).unwrap();
    fs::create_dir(old.join("target")).unwrap();
    fs::write(old.join("target/out"), "x").unwrap();
    let status = run(&old, &["status", "--porcelain"]);

    let busy = vec![old.join("target")];
    assert!(moving::list(&d.disks, &d.project, true, &busy)[0].busy.is_some());
    assert!(moving::go(&d.disks, &d.project, &old, true, || busy.clone()).is_err());
    assert!(old.is_dir());

    let new = moving::go(&d.disks, &d.project, &old, true, Vec::new).unwrap();
    assert_eq!(new, d.disk("agents").join("sklep-worktrees/mcp/stare"));
    assert!(!old.exists() && !d.on_mac().exists(), "nothing stays on the computer");
    assert_eq!(run(&new, &["status", "--porcelain"]), status);
    assert!(new.join("target/out").is_file() && new.join("skrot").symlink_metadata().unwrap().is_symlink());
    assert!(entry(&d.project, &new).unwrap().lock.unwrap().starts_with(LOCK));
    assert_eq!(create_worktree(&d.project, "mcp", "stare").unwrap(), new);
    // And back.
    assert_eq!(moving::list(&d.disks, &d.project, false, &[]).len(), 1);
    assert_eq!(moving::go(&d.disks, &d.project, &new, false, Vec::new).unwrap(), old);
    assert_eq!(run(&old, &["status", "--porcelain"]), status);
    assert!(entry(&d.project, &old).unwrap().lock.is_none());
}

#[cfg(unix)]
#[test]
fn a_move_that_somebody_disturbs_leaves_everything_where_it_was() {
    let d = desk();
    d.disks.choose(None, false).unwrap();
    let old = create_worktree(&d.project, "mcp", "stare").unwrap();
    d.disks.choose(Some(ID), false).unwrap();
    // Free when asked first, and in use once the files are copied.
    let asked = Mutex::new(0);
    let used = || {
        *lock(&asked) += 1;
        if *lock(&asked) > 1 { vec![old.clone()] } else { vec![] }
    };
    assert!(moving::go(&d.disks, &d.project, &old, true, used).is_err());
    assert_eq!(run(&old, &["status", "--porcelain"]), "");
    assert!(entry(&d.project, &old).is_some());
    assert!(!d.disk("agents").join("sklep-worktrees/mcp/stare").exists());
    // Too little space is noticed before anything is copied.
    *lock(&d.plugged.1) = 1_000_000;
    assert!(moving::go(&d.disks, &d.project, &old, true, Vec::new).is_err());
    assert!(d.dir.path().is_dir() && old.is_dir());
}
