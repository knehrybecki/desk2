//! "External disk for worktrees": the disk the owner chose, where the worktrees of each
//! project lie on it, and the work that waits until it is plugged in.
//!
//! A disk is known by the id of its volume. While it is away nothing is made on the
//! computer instead, and nothing removes what git knows of the worktrees on it.
pub mod commands;
pub mod guard;
pub mod moving;
pub mod volumes;

use crate::orchestrator::git;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};
use volumes::{Mount, System};

/// Below this there is little space left; the warning goes away above `ENOUGH`.
pub const LOW: u64 = 20_000_000_000;
const ENOUGH: u64 = 25_000_000_000;
/// The question about mounted disks is quick, but one operation asks it many times.
const FRESH: Duration = Duration::from_millis(500);
/// Starts the reason of a lock that Desk itself put on a worktree.
const LOCK: &str = "Desk: ";

/// A disk that worktrees were made on, now or earlier.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Known {
    pub id: String,
    pub name: String,
    /// Where it was mounted last; git remembers the worktrees by this path.
    pub mount: PathBuf,
    /// Its earlier paths, which conversations may still name.
    pub was: Vec<PathBuf>,
    pub encrypted: Option<bool>,
    /// The folder of each project on it. Two projects may have the same name.
    pub folders: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    /// An agent asked for a worktree (`create_worktree`) and hears when it is there.
    Agent,
    /// The window "New worktree", here or on the phone: a session opens in it.
    Session,
    /// A step of a workflow or its gate. It waits by itself, this only shows it.
    Step,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TaskState {
    Waiting,
    /// The worktree is there, the one who waits for it does not know yet.
    Made,
    Failed,
}

/// Work that waits for the disk.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    pub kind: Kind,
    pub project: String,
    /// The place below the folder of worktrees: `<group>/<name>`.
    pub rel: String,
    pub branch: String,
    pub base: Option<String>,
    /// The disk it waits for.
    pub disk: String,
    /// The session that asked.
    pub by: Option<String>,
    pub agent: Option<String>,
    /// The first message of the session that opens.
    pub text: Option<String>,
    pub state: TaskState,
    pub path: Option<String>,
    pub error: Option<String>,
}

impl Task {
    /// The run a step belongs to.
    pub fn run(&self) -> &str {
        self.rel.split('/').next().unwrap_or(&self.rel)
    }

    fn step(project: &Path, rel: &str, branch: &str) -> Self {
        Task {
            id: new_id(),
            kind: Kind::Step,
            project: project.to_string_lossy().into_owned(),
            rel: rel.into(),
            branch: branch.into(),
            base: None,
            disk: String::new(),
            by: None,
            agent: None,
            text: None,
            state: TaskState::Waiting,
            path: None,
            error: None,
        }
    }
}

/// A session that was stopped because its folder went away with the disk.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Paused {
    pub slug: String,
    pub path: String,
    /// Its folder before the disk came back under another path.
    pub moved_from: Option<String>,
    pub agent: String,
    pub instance: u32,
    pub account: String,
    pub resume: Option<String>,
    pub model: Option<String>,
    pub effort: Option<String>,
    /// It was in the middle of its work, so it goes on by itself.
    pub busy: bool,
    /// The work went on in the chat of the tile, not in its terminal.
    pub chat: bool,
    pub disk: String,
}

/// A run that Desk itself held, not the owner.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Held {
    /// A workflow of one's own (`flow`) or a planned one (`workflow`).
    pub flow: bool,
    pub id: String,
    pub disk: String,
}

/// The owner's "Do it on this computer", for one worktree or a whole group of them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Here {
    project: String,
    rel: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Saved {
    chosen: Option<String>,
    known: Vec<Known>,
    here: Vec<Here>,
    tasks: Vec<Task>,
    paused: Vec<Paused>,
    held: Vec<Held>,
}

#[derive(Default)]
struct Live {
    mounts: Option<(Instant, Vec<Mount>)>,
    /// Steps that wait now; they are gone when Desk is.
    steps: Vec<Task>,
    low_mac: bool,
    low_disk: bool,
}

pub struct Disks {
    file: PathBuf,
    system: Box<dyn System>,
    saved: Mutex<Saved>,
    live: Mutex<Live>,
    /// One at a time gives git the new paths of a disk.
    follow: Mutex<()>,
    /// Whether Desk is locked: then nothing that waited starts, because somebody else may
    /// have plugged in a disk with the same id.
    lock: OnceLock<Box<dyn Fn() -> bool + Send + Sync>>,
}

/// What the screen shows without asking the system anything slow.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub chosen: Option<Chosen>,
    pub mac: Space,
    pub tasks: Vec<Task>,
    pub paused: Vec<Paused>,
    pub disks: Vec<Disk>,
    /// Desk is locked: what stands still goes on only after it is unlocked.
    pub locked: bool,
}

/// A disk with worktrees, chosen now or earlier.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Disk {
    pub id: String,
    pub name: String,
    pub mount: PathBuf,
    pub was: Vec<PathBuf>,
    pub present: bool,
    /// The folder of worktrees by project.
    pub folders: BTreeMap<String, PathBuf>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Space {
    pub free: u64,
    pub total: u64,
    pub low: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Chosen {
    pub id: String,
    pub name: String,
    pub mount: String,
    pub present: bool,
    pub encrypted: Option<bool>,
    pub space: Space,
}

static DISKS: OnceLock<Arc<Disks>> = OnceLock::new();

#[cfg(test)]
thread_local! {
    /// Tests share one process, and most of them know no disks at all.
    pub(crate) static TEST: std::cell::RefCell<Option<Arc<Disks>>> = const { std::cell::RefCell::new(None) };
}

pub fn init(support: &Path) -> Arc<Disks> {
    DISKS.get_or_init(|| Arc::new(Disks::load(support, Box::new(volumes::Real)))).clone()
}

pub fn current() -> Option<Arc<Disks>> {
    #[cfg(test)]
    if let Some(disks) = TEST.with(|t| t.borrow().clone()) {
        return Some(disks);
    }
    DISKS.get().cloned()
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// The message of everything that cannot go on without the disk; see [`is_away`].
fn waits_for(name: &str) -> String {
    tr!(format!("Czeka na dysk „{name}”. Podłącz go albo wybierz „Zrób na tym komputerze”."), format!("Waiting for the disk \"{name}\". Plug it in, or choose \"Do it on this computer\"."))
}

pub fn is_away(error: &str) -> bool {
    error.contains("Czeka na dysk „") || error.contains("Waiting for the disk \"")
}

/// `<project parent>/<project name>-worktrees`: where they are without a disk.
fn beside(project: &Path) -> Result<PathBuf, String> {
    let name = project.file_name().ok_or_else(|| format!("invalid project path: {}", project.display()))?;
    let parent = project.parent().ok_or("project has no parent folder")?;
    Ok(parent.join(format!("{}-worktrees", name.to_string_lossy())))
}

/// The folder of one worktree. One that is there already stays where it is, on any disk;
/// a new one goes to the chosen disk. `project` is the real path.
pub fn place(project: &Path, rel: &Path) -> Result<PathBuf, String> {
    let near = beside(project)?.join(rel);
    let Some(disks) = current() else { return Ok(near) };
    if near.symlink_metadata().is_ok() {
        return Ok(near);
    }
    disks.place(project, rel, near)
}

/// Chosen external worktree disk: None when none is configured, `Some(Ok(mount))` when plugged in,
/// `Some(Err(name))` when away.
pub fn chosen_mount() -> Option<Result<PathBuf, String>> {
    let disks = current()?;
    let chosen = disks.chosen()?;
    match disks.mounted(&chosen.id) {
        Some(m) => Some(Ok(m.path)),
        None => Some(Err(chosen.name)),
    }
}

/// Every folder that may hold worktrees of the project.
pub fn roots(project: &Path) -> Vec<PathBuf> {
    let mut all: Vec<PathBuf> = beside(project).into_iter().collect();
    if let Some(disks) = current() {
        disks.follow_moved();
        all.extend(disks.known().iter().map(|k| k.mount.join(k.folder(project))));
    }
    all
}

/// An error when the path lies on a disk that is not plugged in now.
pub fn present(path: &Path) -> Result<(), String> {
    match current().and_then(|d| d.away(path)) {
        Some(name) => Err(waits_for(&name)),
        None => Ok(()),
    }
}

/// The disk holds this session still, or its folder has just gone with the disk: that it stopped
/// or ran into an error is no end of its work. Asks the system anew, as `guard` looks only once a second.
pub fn holds(slug: &str, path: Option<&Path>) -> bool {
    current().is_some_and(|d| {
        d.is_paused(slug)
            || path.is_some_and(|p| {
                d.holding(p).is_some() && {
                    d.look_again();
                    d.away(p).is_some()
                }
            })
    })
}

/// Before a worktree is made there: its disk is plugged in, the project keeps its folder
/// on it, and git no longer holds the place for a folder that was deleted by hand.
pub fn prepare(project: &Path, rel: &Path, path: &Path) -> Result<(), String> {
    present(path)?;
    for old in [beside(project)?.join(rel), path.to_path_buf()] {
        forget_missing(project, &old)?;
    }
    if let Some(disks) = current() {
        disks.claim(project, path)?;
    }
    Ok(())
}

/// Git itself then leaves the entry alone while the disk is away, also when another
/// program runs `git worktree prune` or `git gc`.
pub fn made(project: &Path, path: &Path) {
    let Some(name) = current().and_then(|d| d.holding(path)).map(|k| k.name) else { return };
    let reason = format!("{LOCK}{}", tr!(format!("leży na dysku „{name}”"), format!("it is on the disk \"{name}\"")));
    if let Err(e) = git(project, &["worktree", "lock", "--reason", &reason, "--", &path.to_string_lossy()]) {
        eprintln!("worktree disk: {} is not locked: {e}", path.display());
    }
}

/// Takes Desk's own lock off, before Desk itself removes or moves the worktree.
pub fn unlock(project: &Path, path: &Path) {
    if entry(project, path).is_some_and(|e| e.lock.is_some_and(|l| l.starts_with(LOCK))) {
        let _ = git(project, &["worktree", "unlock", "--", &path.to_string_lossy()]);
    }
}

/// Removes the entry of this one worktree whose folder is gone. Never `git worktree
/// prune`: it would take every worktree on a disk that is away along with it.
pub fn forget_missing(project: &Path, path: &Path) -> Result<(), String> {
    present(path)?;
    if path.symlink_metadata().is_ok() || entry(project, path).is_none() {
        return Ok(());
    }
    unlock(project, path);
    git(project, &["worktree", "remove", "--", &path.to_string_lossy()]).map(drop)
}

/// One worktree as git lists it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    pub path: PathBuf,
    pub branch: Option<String>,
    pub lock: Option<String>,
}

/// All worktrees of the repository; the first is the project itself.
pub fn entries(project: &Path) -> Result<Vec<Entry>, String> {
    let text = git(project, &["worktree", "list", "--porcelain", "-z"])?;
    let one = |record: &str| {
        let mut e = Entry { path: record.split('\0').next()?.strip_prefix("worktree ")?.into(), branch: None, lock: None };
        for field in record.split('\0').skip(1) {
            match field.split_once(' ').unwrap_or((field, "")) {
                ("branch", b) => e.branch = Some(b.strip_prefix("refs/heads/").unwrap_or(b).into()),
                ("locked", why) => e.lock = Some(why.into()),
                _ => {}
            }
        }
        Some(e)
    };
    Ok(text.split("\0\0").filter_map(one).collect())
}

fn entry(project: &Path, path: &Path) -> Option<Entry> {
    // Git writes real paths. The folder itself may be gone, those above it are not.
    let real = path.ancestors().find_map(|a| Some(a.canonicalize().ok()?.join(path.strip_prefix(a).ok()?)));
    entries(project).ok()?.into_iter().find(|e| e.path == path || Some(&e.path) == real.as_ref())
}

impl Known {
    /// The project's folder of worktrees on this disk, or the one it will get.
    fn folder(&self, project: &Path) -> String {
        if let Some(folder) = self.folders.get(&*project.to_string_lossy()) {
            return folder.clone();
        }
        let name = project.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let numbered = (2..).map(|n| format!("{name}-{n}-worktrees"));
        std::iter::once(format!("{name}-worktrees")).chain(numbered).find(|f| !self.folders.values().any(|o| o.eq_ignore_ascii_case(f))).unwrap_or_default()
    }
}

impl Disks {
    pub fn load(support: &Path, system: Box<dyn System>) -> Self {
        let file = support.join("worktree-disk.json");
        let saved = match std::fs::read_to_string(&file) {
            Ok(text) => serde_json::from_str(&text).unwrap_or_else(|e| {
                // A choice that cannot be read must not send new worktrees to the computer unnoticed.
                eprintln!("worktree disk: {} is damaged: {e}", file.display());
                let _ = std::fs::rename(&file, file.with_extension("json.damaged"));
                Saved::default()
            }),
            Err(_) => Saved::default(),
        };
        Self { file, system, saved: Mutex::new(saved), live: Mutex::default(), follow: Mutex::default(), lock: OnceLock::new() }
    }

    /// Changes what is kept, and writes it down. An error leaves everything as it was.
    fn change<T>(&self, f: impl FnOnce(&mut Saved) -> T) -> Result<T, String> {
        let mut saved = lock(&self.saved);
        let mut new = saved.clone();
        let out = f(&mut new);
        let text = serde_json::to_string_pretty(&new).map_err(|e| e.to_string())?;
        let dir = self.file.parent().ok_or("no folder for the settings")?;
        let write = || -> std::io::Result<()> {
            std::fs::create_dir_all(dir)?;
            let tmp = tempfile::NamedTempFile::new_in(dir)?;
            std::fs::write(tmp.path(), text)?;
            tmp.persist(&self.file)?;
            Ok(())
        };
        write().map_err(|e| tr!(format!("Nie zapisano ustawienia dysku: {e}"), format!("The disk setting was not saved: {e}")))?;
        *saved = new;
        Ok(out)
    }

    pub fn mounts(&self) -> Vec<Mount> {
        if let Some((at, mounts)) = &lock(&self.live).mounts
            && at.elapsed() < FRESH
        {
            return mounts.clone();
        }
        let mounts = self.system.mounted();
        lock(&self.live).mounts = Some((Instant::now(), mounts.clone()));
        mounts
    }

    /// Asks the system again: something was just plugged in or let go.
    pub fn look_again(&self) {
        lock(&self.live).mounts = None;
    }

    pub fn ask_lock(&self, is_locked: impl Fn() -> bool + Send + Sync + 'static) {
        let _ = self.lock.set(Box::new(is_locked));
    }

    pub fn locked(&self) -> bool {
        self.lock.get().is_some_and(|is_locked| is_locked())
    }

    pub fn mounted(&self, id: &str) -> Option<Mount> {
        self.mounts().into_iter().find(|m| m.id == id)
    }

    pub fn known(&self) -> Vec<Known> {
        lock(&self.saved).known.clone()
    }

    pub fn chosen(&self) -> Option<Known> {
        let saved = lock(&self.saved);
        saved.known.iter().find(|k| Some(&k.id) == saved.chosen.as_ref()).cloned()
    }

    pub fn volumes(&self, images: bool) -> Vec<volumes::Volume> {
        volumes::list(&*self.system, images)
    }

    /// The disk for new worktrees; `None` is this computer.
    pub fn choose(&self, id: Option<&str>, images: bool) -> Result<(), String> {
        let Some(id) = id else {
            return self.change(|s| s.chosen = None);
        };
        self.look_again();
        let Some(volume) = self.volumes(images).into_iter().find(|v| v.id == id) else {
            return Err(tr!("Tego dysku nie ma już na liście. Podłącz go i wybierz jeszcze raz.", "This disk is no longer on the list. Plug it in and choose it again.").into());
        };
        if let Some(problem) = volume.problem {
            return Err(problem);
        }
        volumes::try_out(Path::new(&volume.mount))?;
        self.change(|s| {
            s.chosen = Some(volume.id.clone());
            match s.known.iter_mut().find(|k| k.id == volume.id) {
                // Its path is changed only together with what git knows, in `follow_moved`.
                Some(k) => (k.name, k.encrypted) = (volume.name.clone(), volume.encrypted),
                None => s.known.push(Known { id: volume.id.clone(), name: volume.name.clone(), mount: volume.mount.clone().into(), encrypted: volume.encrypted, ..Known::default() }),
            }
        })?;
        self.follow_moved();
        Ok(())
    }

    /// The known disk that holds this path.
    pub fn holding(&self, path: &Path) -> Option<Known> {
        self.known().into_iter().filter(|k| path.starts_with(&k.mount)).max_by_key(|k| k.mount.as_os_str().len())
    }

    /// The name of the disk this path is on, when that disk is not plugged in.
    pub fn away(&self, path: &Path) -> Option<String> {
        let k = self.holding(path)?;
        // Mounted, and really there: another disk may have taken the path meanwhile.
        (!self.mounted(&k.id).is_some_and(|m| m.path == k.mount)).then_some(k.name)
    }

    fn place(&self, project: &Path, rel: &Path, near: PathBuf) -> Result<PathBuf, String> {
        self.follow_moved();
        let chosen = self.chosen();
        for k in self.known() {
            let path = k.mount.join(k.folder(project)).join(rel);
            let there = if self.away(&path).is_some() { entry(project, &path).is_some() } else { path.symlink_metadata().is_ok() };
            if there {
                return Ok(path);
            }
        }
        match chosen {
            Some(k) if !self.is_here(project, rel) => Ok(k.mount.join(k.folder(project)).join(rel)),
            _ => Ok(near),
        }
    }

    fn is_here(&self, project: &Path, rel: &Path) -> bool {
        lock(&self.saved).here.iter().any(|h| Path::new(&h.project) == project && rel.starts_with(&h.rel))
    }

    /// The project keeps the folder it got on the disk, whatever other projects come.
    fn claim(&self, project: &Path, path: &Path) -> Result<(), String> {
        let Some(k) = self.holding(path) else { return Ok(()) };
        let (project_key, folder) = (project.to_string_lossy().into_owned(), k.folder(project));
        // A project on the disk itself has its worktrees beside it.
        if k.folders.contains_key(&project_key) || !path.starts_with(k.mount.join(&folder)) {
            return Ok(());
        }
        self.change(|s| {
            if let Some(k) = s.known.iter_mut().find(|o| o.id == k.id) {
                k.folders.insert(project_key, folder);
            }
        })
    }

    /// The same disk under another path (macOS adds a number to a name that is taken):
    /// git gets the new paths of the worktrees on it. Returns the old path and the new one.
    pub fn follow_moved(&self) -> Vec<(PathBuf, PathBuf)> {
        let moved = |k: &Known| self.mounted(&k.id).map(|m| m.path).filter(|p| *p != k.mount);
        if !self.known().iter().any(|k| moved(k).is_some()) {
            return vec![];
        }
        let _one = lock(&self.follow);
        let mut done = Vec::new();
        for k in self.known() {
            let Some(new) = moved(&k) else { continue };
            for project in k.folders.keys() {
                repair(Path::new(project), &k.mount, &new);
            }
            let saved = self.change(|s| {
                if let Some(k) = s.known.iter_mut().find(|o| o.id == k.id) {
                    let old = std::mem::replace(&mut k.mount, new.clone());
                    k.was.retain(|w| *w != old && *w != new);
                    k.was.push(old);
                }
                for p in s.paused.iter_mut().filter(|p| p.disk == k.id) {
                    if let Ok(rest) = Path::new(&p.path).strip_prefix(&k.mount) {
                        let path = new.join(rest).display().to_string();
                        let old = std::mem::replace(&mut p.path, path);
                        p.moved_from.get_or_insert(old);
                    }
                }
            });
            if let Err(e) = saved {
                eprintln!("worktree disk: {e}");
            }
            done.push((k.mount, new));
        }
        done
    }

    // ── Work that waits ─────────────────────────────────────────────────────

    /// Writes down that somebody waits; the same work asked for twice waits once.
    pub fn wait(&self, mut task: Task) -> Result<Task, String> {
        let chosen = self.chosen();
        task.disk = self.holding(&self.place_of(&task)?).or(chosen).map(|k| k.name).unwrap_or_default();
        if task.kind == Kind::Step {
            lock(&self.live).steps.push(task.clone());
            return Ok(task);
        }
        self.change(|s| {
            let same = |t: &&Task| (&t.project, &t.rel, t.kind, &t.by, t.state) == (&task.project, &task.rel, task.kind, &task.by, TaskState::Waiting);
            if let Some(t) = s.tasks.iter().find(same) {
                return t.clone();
            }
            s.tasks.push(task.clone());
            task
        })
    }

    fn place_of(&self, task: &Task) -> Result<PathBuf, String> {
        let (project, rel) = (Path::new(&task.project), Path::new(&task.rel));
        self.place(project, rel, beside(project)?.join(rel))
    }

    pub fn tasks(&self) -> Vec<Task> {
        let mut all = lock(&self.saved).tasks.clone();
        all.extend(lock(&self.live).steps.iter().cloned());
        all
    }

    /// The one who waited is served, or does not want it any more.
    pub fn drop_task(&self, id: &str) -> Result<(), String> {
        lock(&self.live).steps.retain(|t| t.id != id);
        if lock(&self.saved).tasks.iter().any(|t| t.id == id) {
            self.change(|s| s.tasks.retain(|t| t.id != id))?;
        }
        Ok(())
    }

    /// "Do it on this computer": a step takes the other steps of its run along.
    pub fn do_here(&self, id: &str) -> Result<Task, String> {
        let task = self.tasks().into_iter().find(|t| t.id == id).ok_or_else(|| tr!("To zadanie już nie czeka.", "This task is not waiting any more.").to_string())?;
        let rel = match task.kind {
            Kind::Step => task.run().to_string(),
            _ => task.rel.clone(),
        };
        self.change(|s| {
            let here = Here { project: task.project.clone(), rel };
            if !s.here.contains(&here) {
                s.here.push(here);
            }
            for t in s.tasks.iter_mut().filter(|t| t.id == id) {
                (t.state, t.error) = (TaskState::Waiting, None);
            }
        })?;
        Ok(task)
    }

    /// Makes what can be made now, and hands it to the one who waits. What cannot be handed
    /// over stays on the list with its path and the reason, and is not tried again. When Desk
    /// is locked in the middle of it, the rest waits as it is until the owner is back.
    pub fn serve(&self, make: impl Fn(&Task) -> Result<PathBuf, String>, hand: impl Fn(&Task, &Path) -> Result<(), String>) -> bool {
        let mut any = false;
        let waiting: Vec<Task> = lock(&self.saved).tasks.iter().filter(|t| t.state != TaskState::Failed).cloned().collect();
        for task in waiting {
            let put = |state, path: Option<&Path>, error: Option<String>| {
                let saved = self.change(|s| {
                    for t in s.tasks.iter_mut().filter(|t| t.id == task.id) {
                        (t.state, t.path, t.error) = (state, path.map(|p| p.display().to_string()), error.clone());
                    }
                });
                saved.is_ok()
            };
            let path = match (&task.state, &task.path) {
                (TaskState::Made, Some(path)) => PathBuf::from(path),
                _ => {
                    if self.locked() || !self.place_of(&task).is_ok_and(|p| self.away(&p).is_none()) {
                        continue;
                    }
                    match make(&task) {
                        Ok(path) => path,
                        Err(e) if is_away(&e) => continue,
                        Err(e) => {
                            any = true;
                            put(TaskState::Failed, None, Some(e));
                            continue;
                        }
                    }
                }
            };
            any = true;
            // Written down first: after a restart it is only handed over, not made again.
            if !put(TaskState::Made, Some(&path), None) || self.locked() {
                continue;
            }
            match hand(&task, &path) {
                Ok(()) => drop(self.drop_task(&task.id)),
                Err(_) if self.locked() => {}
                Err(e) => drop(put(TaskState::Failed, Some(&path), Some(e))),
            }
        }
        any
    }

    // ── What the disk took with it ──────────────────────────────────────────

    pub fn paused(&self) -> Vec<Paused> {
        lock(&self.saved).paused.clone()
    }

    pub fn is_paused(&self, slug: &str) -> bool {
        lock(&self.saved).paused.iter().any(|p| p.slug == slug)
    }

    pub fn pause(&self, more: &[Paused]) -> Result<(), String> {
        self.change(|s| {
            for p in more {
                s.paused.retain(|o| o.slug != p.slug);
                s.paused.push(p.clone());
            }
        })
    }

    pub fn unpause(&self, slugs: &[String]) -> Result<(), String> {
        self.change(|s| s.paused.retain(|p| !slugs.contains(&p.slug)))
    }

    pub fn hold(&self, run: Held) -> Result<(), String> {
        if lock(&self.saved).held.contains(&run) {
            return Ok(());
        }
        self.change(|s| {
            if !s.held.contains(&run) {
                s.held.push(run);
            }
        })
    }

    /// The runs that Desk held for this disk; they are not held by it any more.
    pub fn release(&self, disk: &str) -> Vec<Held> {
        if !lock(&self.saved).held.iter().any(|h| h.disk == disk) {
            return vec![];
        }
        self.take_held(|h| h.disk == disk)
    }

    /// The owner chose this computer for the run, so it no longer waits.
    pub fn release_run(&self, id: &str) -> Vec<Held> {
        self.take_held(|h| h.id == id)
    }

    fn take_held(&self, which: impl Fn(&Held) -> bool) -> Vec<Held> {
        let taken: Vec<Held> = self
            .change(|s| {
                let (mine, rest) = std::mem::take(&mut s.held).into_iter().partition(&which);
                s.held = rest;
                mine
            })
            .unwrap_or_default();
        lock(&self.live).steps.retain(|t| !taken.iter().any(|h| h.flow && t.run() == h.id));
        taken
    }

    // ── The screen ──────────────────────────────────────────────────────────

    pub fn view(&self, home: &Path) -> View {
        let space = |path: &Path, was: bool| {
            let (free, total) = self.system.space(path).unwrap_or_default();
            // A disk smaller than twice the limit would always be "nearly full".
            let part = |limit: u64| limit.min(total / 10);
            Space { free, total, low: total > 0 && free < part(if was { ENOUGH } else { LOW }) }
        };
        let (was_mac, was_disk) = {
            let live = lock(&self.live);
            (live.low_mac, live.low_disk)
        };
        let mac = space(home, was_mac);
        let known = self.known();
        let chosen = self.chosen().map(|k| {
            let present = self.away(&k.mount).is_none();
            let space = if present { space(&k.mount, was_disk) } else { Space::default() };
            Chosen { id: k.id, name: k.name, mount: k.mount.display().to_string(), present, encrypted: k.encrypted, space }
        });
        {
            let mut live = lock(&self.live);
            (live.low_mac, live.low_disk) = (mac.low, chosen.as_ref().is_some_and(|c| c.space.low));
        }
        let disk = |k: Known| Disk {
            present: self.away(&k.mount).is_none(),
            folders: k.folders.into_iter().map(|(project, folder)| (project, k.mount.join(folder))).collect(),
            id: k.id,
            name: k.name,
            mount: k.mount,
            was: k.was,
        };
        View {
            chosen,
            mac,
            tasks: self.tasks(),
            paused: self.paused(),
            disks: known.into_iter().map(disk).collect(),
            locked: self.locked(),
        }
    }
}

/// Tells git where the worktrees of the project are, after their disk changed its path.
fn repair(project: &Path, old: &Path, new: &Path) {
    for e in entries(project).unwrap_or_default() {
        let Ok(rest) = e.path.strip_prefix(old) else { continue };
        let path = new.join(rest);
        if path.join(".git").is_file()
            && let Err(e) = git(project, &["worktree", "repair", "--", &path.to_string_lossy()])
        {
            eprintln!("worktree disk: {} was not repaired: {e}", path.display());
        }
    }
}

/// Does `work`, and while its disk is away shows it as waiting and tries again.
/// `wanted` is asked in between: nobody may need it any more.
pub fn patiently<T>(project: &Path, rel: &str, branch: &str, wanted: impl Fn() -> bool, work: impl Fn() -> Result<T, String>) -> Result<T, String> {
    let mut result = work();
    let (Some(disks), true) = (current(), result.as_ref().is_err_and(|e| is_away(e))) else { return result };
    let task = disks.wait(Task::step(project, rel, branch))?;
    while result.as_ref().is_err_and(|e| is_away(e)) {
        std::thread::sleep(if cfg!(test) { Duration::from_millis(20) } else { Duration::from_secs(1) });
        if !wanted() || !disks.tasks().iter().any(|t| t.id == task.id) {
            break;
        }
        if !disks.locked() {
            result = work();
        }
    }
    let _ = disks.drop_task(&task.id);
    result
}

pub fn new_id() -> String {
    format!("{:016x}", rand::random::<u64>())
}

#[cfg(test)]
mod tests;
