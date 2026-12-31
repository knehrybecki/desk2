//! Shared compilation via APFS Copy-on-Write (`cp -cRp`) target cloning on macOS.
//!
//! When a new git worktree is created (or before the first Cargo command runs in a worktree without a `target/`),
//! Desk clones a clean, compatible `target/` from the same APFS volume. Shared blocks make the copy take ~1 s and
//! cost almost no extra disk space until Cargo rebuilds the changed crate; builds stay completely independent of Desk
//! and keep working if Desk is closed, removed or broken.
//!
//! Safety:
//! - Only on macOS APFS and on the same volume (`st_dev`), with at least `MIN_FREE_BYTES` free.
//! - Checks non-blocking `flock(LOCK_SH | LOCK_NB)` on `.cargo-lock` / `.cargo-build-lock` (read-only) so an active
//!   compilation is never disturbed and no half-written target is cloned.
//! - Clones to a temporary sibling directory and atomically renames into `target/`; any error cleans up and falls back
//!   to a normal build.
//! - Keeps an LRU template store per volume capped at `limit_gb`, which can be cleared from Options without touching
//!   any project or worktree `target/`.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// APFS Copy-on-Write cloning is available on macOS only.
pub const SUPPORTED: bool = cfg!(target_os = "macos");
pub const MIN_LIMIT_GB: u32 = 20;
pub const MAX_LIMIT_GB: u32 = 100;
pub const DEFAULT_LIMIT_GB: u32 = 40;
/// Do not clone when less free space than this remains on the destination volume.
const MIN_FREE_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const CLONE_TIMEOUT: Duration = Duration::from_secs(30);
/// Counting the space means looking at every file of every build (half a million on a busy Mac), so it happens only
/// while Options shows it: after a change of Desk's own, but not more often than this,
const COUNT_GAP: Duration = Duration::from_secs(60);
/// and without one after this long, because builds grow by themselves.
const COUNT_STALE: Duration = Duration::from_secs(600);
const STORE_SUBDIR: &str = "shared-targets";
const EXTERNAL_SUBDIR: &str = ".desk-shared-targets";
/// Hidden folder beside `.desk-shared-targets` / `shared-targets` holding per-worktree Rust build targets
/// (`<key>.noindex`), skipped by macOS Spotlight without changing worktree paths.
const WORKTREE_TARGETS_SUBDIR: &str = ".desk-targets";
const META_FILE: &str = "meta.json";
const MAX_SCAN_DEPTH: usize = 3;
#[cfg(unix)]
const GIT_EXCLUDE_COMMENT: &str = "# Desk: Spotlight-excluded Rust target symlink";

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedView {
    /// "on", "off" or "disk" (chosen external worktree disk is unplugged).
    pub state: String,
    pub limit_gb: u32,
    /// Times Desk cloned a target today.
    pub reused_today: u32,
}

/// The space taken, for Options. Only for the eyes: the limit is kept by `prune_store`, which counts for itself.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedUsage {
    /// Logical bytes of the templates and of the hidden worktree targets; null until they are counted.
    pub used_bytes: Option<u64>,
    /// Number of ready templates in Desk's store.
    pub templates: u32,
    /// Being counted right now; until then the numbers are the last ones.
    pub counting: bool,
}

/// When to count again. `changes` grows with every change Desk makes in the folders.
#[derive(Debug, Default)]
struct Meter {
    /// When it ended, which change it saw, the bytes and the templates.
    last: Option<(Instant, u64, u64, u32)>,
    /// Where it was counted; another disk is another number.
    places: Vec<PathBuf>,
    changes: u64,
    /// What was counted before this change says nothing any more.
    since: u64,
    counting: bool,
}

impl Meter {
    /// Somebody looks. Some: count now, and hand the number to `end`.
    fn begin(&mut self, places: &[PathBuf], now: Instant) -> Option<u64> {
        if self.places != places {
            self.places = places.to_vec();
            self.forget();
        }
        if self.counting {
            return None;
        }
        if let Some((at, seen, _, _)) = self.last {
            let wait = if seen == self.changes { COUNT_STALE } else { COUNT_GAP };
            if now.saturating_duration_since(at) < wait {
                return None;
            }
        }
        self.counting = true;
        Some(self.changes)
    }

    /// `found` None: the counting broke off.
    fn end(&mut self, seen: u64, found: Option<(u64, u32)>, now: Instant) {
        self.counting = false;
        if let Some((bytes, templates)) = found.filter(|_| seen >= self.since) {
            self.last = Some((now, seen, bytes, templates));
        }
    }

    /// The old number is wrong, not only old.
    fn forget(&mut self) {
        self.changes += 1;
        self.since = self.changes;
        self.last = None;
    }

    fn usage(&self) -> SharedUsage {
        SharedUsage { used_bytes: self.last.map(|l| l.2), templates: self.last.map_or(0, |l| l.3), counting: self.counting }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CloneOutcome {
    Cloned,
    Exists,
    NotApfs,
    DifferentVolume,
    LowSpace,
    Busy,
    NotBuilt,
    Failed(String),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TemplateMeta {
    project: String,
    rel: String,
    lock_hash: String,
    used_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorktreeTargetMeta {
    worktree: String,
    rel: String,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct DailyStats {
    day: u64,
    reused: u32,
}

struct Hub {
    /// APFS CoW template cloning enabled (Smooth work on + sharedBuild on + macOS).
    enabled: bool,
    /// Spotlight-excluded hidden target symlinks enabled (Smooth work on + macOS).
    spotlight_targets: bool,
    limit_gb: u32,
    support_dir: Option<PathBuf>,
    stats: DailyStats,
    meter: Meter,
}

impl Default for Hub {
    fn default() -> Self {
        Self {
            enabled: false,
            spotlight_targets: false,
            limit_gb: DEFAULT_LIMIT_GB,
            support_dir: None,
            stats: DailyStats::default(),
            meter: Meter::default(),
        }
    }
}

static HUB: OnceLock<Mutex<Hub>> = OnceLock::new();
static TEMP_SEQ: AtomicU64 = AtomicU64::new(1);

fn hub() -> &'static Mutex<Hub> {
    HUB.get_or_init(|| Mutex::new(Hub::default()))
}

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

fn today_day() -> u64 {
    now_secs() / 86_400
}

fn stats_path(support: &Path) -> PathBuf {
    support.join("desk2-shared-stats.json")
}

fn load_stats(support: &Path) -> DailyStats {
    let Ok(text) = std::fs::read_to_string(stats_path(support)) else {
        return DailyStats { day: today_day(), reused: 0 };
    };
    let mut s: DailyStats = serde_json::from_str(&text).unwrap_or_default();
    if s.day != today_day() {
        s = DailyStats { day: today_day(), reused: 0 };
    }
    s
}

fn save_stats(support: &Path, stats: &DailyStats) {
    if let Ok(text) = serde_json::to_string(stats) {
        let _ = std::fs::write(stats_path(support), text);
    }
}

/// Initializes the shared-compilation hub at Desk start.
pub fn init(support_dir: &Path, spotlight_targets: bool, enabled: bool, limit_gb: u32) {
    let mut g = hub().lock().unwrap_or_else(|e| e.into_inner());
    g.support_dir = Some(support_dir.to_path_buf());
    g.spotlight_targets = SUPPORTED && spotlight_targets;
    g.enabled = SUPPORTED && spotlight_targets && enabled;
    g.limit_gb = normalize_limit(limit_gb);
    g.stats = load_stats(support_dir);
    g.meter.forget();
}

/// Updates settings when Options or standby changes.
pub fn configure(spotlight_targets: bool, enabled: bool, limit_gb: u32) {
    let limit_gb = normalize_limit(limit_gb);
    let prune_stores = {
        let mut g = hub().lock().unwrap_or_else(|e| e.into_inner());
        let lowered = limit_gb < g.limit_gb;
        g.spotlight_targets = SUPPORTED && spotlight_targets;
        g.enabled = SUPPORTED && spotlight_targets && enabled;
        g.limit_gb = limit_gb;
        (lowered && g.support_dir.is_some()).then(|| stores_for(g.support_dir.as_deref()))
    };
    if let Some(stores) = prune_stores {
        std::thread::spawn(move || {
            for s in stores {
                prune_store(&s, limit_gb);
            }
            invalidate_usage();
        });
    }
}

pub fn normalize_limit(gb: u32) -> u32 {
    gb.clamp(MIN_LIMIT_GB, MAX_LIMIT_GB)
}

/// Desk changed something in the folders: the next look at Options counts again.
fn invalidate_usage() {
    hub().lock().unwrap_or_else(|e| e.into_inner()).meter.changes += 1;
}

/// The space taken, for the person who looks at it now. Answers at once with what is known and, when that is old,
/// counts again beside.
pub fn usage() -> SharedUsage {
    let support = hub().lock().unwrap_or_else(|e| e.into_inner()).support_dir.clone();
    let stores = stores_for(support.as_deref());
    let mut g = hub().lock().unwrap_or_else(|e| e.into_inner());
    if SUPPORTED && let Some(seen) = g.meter.begin(&stores, Instant::now()) {
        let work = move || {
            // Slower than the work of the person and of the agents.
            #[cfg(target_os = "macos")]
            // SAFETY: changes only the priority of this thread.
            unsafe {
                libc::pthread_set_qos_class_self_np(libc::qos_class_t::QOS_CLASS_UTILITY, 0);
            }
            let found = std::panic::catch_unwind(|| count(&stores)).ok();
            hub().lock().unwrap_or_else(|e| e.into_inner()).meter.end(seen, found, Instant::now());
        };
        if std::thread::Builder::new().name("shared-size".into()).spawn(work).is_err() {
            g.meter.end(seen, None, Instant::now());
        }
    }
    g.meter.usage()
}

fn count(stores: &[PathBuf]) -> (u64, u32) {
    let (mut bytes, mut templates) = (0u64, 0u32);
    for store in stores {
        let (b, n) = store_usage(store);
        bytes = bytes.saturating_add(b);
        templates = templates.saturating_add(n);
        if let Some(targets) = target_dir_for_store(store) {
            bytes = bytes.saturating_add(worktree_targets_usage(&targets));
        }
    }
    (bytes, templates)
}

fn record_reuse() {
    let mut g = hub().lock().unwrap_or_else(|e| e.into_inner());
    let day = today_day();
    if g.stats.day != day {
        g.stats = DailyStats { day, reused: 0 };
    }
    g.stats.reused = g.stats.reused.saturating_add(1);
    if let Some(dir) = &g.support_dir {
        save_stats(dir, &g.stats);
    }
}

/// Active template store directories (local support dir + mounted external worktree disk, if any).
fn stores_for(support: Option<&Path>) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Some(Ok(mount)) = crate::worktree_disk::chosen_mount() {
        out.push(mount.join(EXTERNAL_SUBDIR));
    }
    if let Some(dir) = support {
        out.push(dir.join(STORE_SUBDIR));
    }
    out
}

/// Hidden worktree-target directory sibling to `store` (e.g. `<mount>/.desk-targets` beside `.desk-shared-targets`,
/// or `<support>/.desk-targets` beside `shared-targets`).
fn target_dir_for_store(store: &Path) -> Option<PathBuf> {
    Some(store.parent()?.join(WORKTREE_TARGETS_SUBDIR))
}

fn target_dirs_for(support: Option<&Path>) -> Vec<PathBuf> {
    stores_for(support).into_iter().filter_map(|s| target_dir_for_store(&s)).collect()
}

/// Store directory on the same volume as `dst_parent`, if any.
fn store_on_volume(dst_parent: &Path, stores: &[PathBuf]) -> Option<PathBuf> {
    for store in stores {
        let probe = existing_ancestor(store)?;
        if same_volume(&probe, dst_parent) {
            return Some(store.clone());
        }
    }
    None
}

fn existing_ancestor(path: &Path) -> Option<PathBuf> {
    let mut cur = Some(path);
    while let Some(p) = cur {
        if p.exists() {
            return Some(p.to_path_buf());
        }
        cur = p.parent();
    }
    None
}

/// Current view for `Work::view`.
pub fn view(enabled: bool, limit_gb: u32) -> SharedView {
    let limit_gb = normalize_limit(limit_gb);
    let disk_away = matches!(crate::worktree_disk::chosen_mount(), Some(Err(_)));
    let state = if !enabled {
        "off"
    } else if disk_away {
        "disk"
    } else {
        "on"
    };
    let mut g = hub().lock().unwrap_or_else(|e| e.into_inner());
    if g.stats.day != today_day() {
        g.stats = DailyStats { day: today_day(), reused: 0 };
    }
    SharedView {
        state: state.into(),
        limit_gb,
        reused_today: g.stats.reused,
    }
}

/// Clears Desk's template stores and orphaned hidden worktree target folders (never touches active project or
/// worktree targets). Returns freed bytes.
pub fn clear() -> u64 {
    let support = hub().lock().unwrap_or_else(|e| e.into_inner()).support_dir.clone();
    let stores = stores_for(support.as_deref());
    let mut freed = 0u64;
    for s in &stores {
        freed = freed.saturating_add(clear_store(s));
        if let Some(tdir) = target_dir_for_store(s) {
            freed = freed.saturating_add(prune_orphaned_worktree_targets(&tdir));
        }
    }
    hub().lock().unwrap_or_else(|e| e.into_inner()).meter.forget();
    freed
}

fn clear_store(store: &Path) -> u64 {
    let (before, _) = store_usage(store);
    let Ok(entries) = std::fs::read_dir(store) else { return 0 };
    for entry in entries.flatten() {
        let _ = std::fs::remove_dir_all(entry.path());
    }
    before
}

/// Seeds Rust `target/` folders in a freshly created worktree using APFS CoW from compatible clean sources,
/// and places each worktree's `target` in a hidden `.noindex` folder beside Desk's target store so macOS Spotlight
/// skips indexing builds without changing worktree paths.
/// Never fails worktree creation: any incompatibility or busy source simply falls back to a normal build.
pub fn seed_worktree(project: &Path, worktree: &Path) {
    if !SUPPORTED {
        return;
    }
    let (spotlight, enabled, limit_gb, support) = {
        let g = hub().lock().unwrap_or_else(|e| e.into_inner());
        (g.spotlight_targets, g.enabled, g.limit_gb, g.support_dir.clone())
    };
    if (!spotlight && !enabled) || support.is_none() {
        return;
    }
    let stores = stores_for(support.as_deref());
    let peers = if enabled { peer_worktrees(project, worktree) } else { Vec::new() };
    let cloned = seed_worktree_with_mode(project, worktree, &peers, &stores, limit_gb, MIN_FREE_BYTES, enabled, spotlight);
    if cloned > 0 {
        for _ in 0..cloned {
            record_reuse();
        }
        invalidate_usage();
    }
}

/// Before the first Cargo build/test in a worktree (e.g. one created outside Desk, or after `cargo clean`),
/// prepares its Spotlight-excluded `target` symlink and seeds it via APFS CoW if missing.
pub fn seed_for_dir(cwd: &Path) {
    if !SUPPORTED {
        return;
    }
    let (spotlight, enabled, limit_gb, support) = {
        let g = hub().lock().unwrap_or_else(|e| e.into_inner());
        (g.spotlight_targets, g.enabled, g.limit_gb, g.support_dir.clone())
    };
    if (!spotlight && !enabled) || support.is_none() {
        return;
    }
    let stores = stores_for(support.as_deref());
    if let Some((crate_dir, worktree_root)) = find_crate_and_worktree(cwd) {
        if crate_dir.join("target").symlink_metadata().is_ok() {
            return;
        }
        let Some(project) = main_worktree(&worktree_root) else { return };
        let Ok(rel) = crate_dir.strip_prefix(&worktree_root) else { return };
        // Only link/seed in secondary worktrees, never rewrite the main repo's own `target/`.
        let is_worktree = project.canonicalize().ok() != worktree_root.canonicalize().ok();
        let peers = if enabled { peer_worktrees(&project, &worktree_root) } else { Vec::new() };
        if seed_one_crate_with_mode(&project, &worktree_root, rel, &peers, &stores, limit_gb, MIN_FREE_BYTES, enabled, spotlight && is_worktree) {
            record_reuse();
            invalidate_usage();
        }
        return;
    }
    // Monorepo root (such as Desk itself, where `Cargo.toml` sits under `apps/desktop/src-tauri`):
    // seed every standalone Rust crate in the worktree whose `target/` is still missing.
    let Ok(top) = crate::orchestrator::git(cwd, &["rev-parse", "--show-toplevel"]) else { return };
    let worktree_root = PathBuf::from(top.trim());
    if !worktree_root.is_dir() {
        return;
    }
    let Some(project) = main_worktree(&worktree_root) else { return };
    let is_worktree = project.canonicalize().ok() != worktree_root.canonicalize().ok();
    let peers = if enabled { peer_worktrees(&project, &worktree_root) } else { Vec::new() };
    let cloned = seed_worktree_with_mode(&project, &worktree_root, &peers, &stores, limit_gb, MIN_FREE_BYTES, enabled, spotlight && is_worktree);
    if cloned > 0 {
        for _ in 0..cloned {
            record_reuse();
        }
        invalidate_usage();
    }
}

/// Removes Desk's hidden Spotlight-excluded build folders (`.desk-targets/<key>.noindex`) belonging to `worktree`.
/// Called after a session closes / worktree is removed (pass the canonical path captured before deletion).
pub fn remove_worktree_targets(worktree: &Path) {
    let support = hub().lock().unwrap_or_else(|e| e.into_inner()).support_dir.clone();
    let dirs = target_dirs_for(support.as_deref());
    let mut removed = false;
    for dir in dirs {
        if remove_worktree_targets_in(&dir, worktree) > 0 {
            removed = true;
        }
    }
    if removed {
        invalidate_usage();
    }
}

fn remove_worktree_targets_in(targets_dir: &Path, worktree: &Path) -> u64 {
    let Ok(entries) = std::fs::read_dir(targets_dir) else { return 0 };
    let raw = worktree.to_string_lossy().into_owned();
    let canon = worktree.canonicalize().ok().map(|p| p.to_string_lossy().into_owned());
    let mut freed = 0u64;
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else { continue };
        let Some(key) = name.strip_suffix(".meta.json") else { continue };
        let Ok(meta) = std::fs::read_to_string(&path).ok().and_then(|t| serde_json::from_str::<WorktreeTargetMeta>(&t).ok()).ok_or(()) else {
            continue;
        };
        if meta.worktree == raw || canon.as_deref() == Some(meta.worktree.as_str()) {
            let noindex = targets_dir.join(format!("{key}.noindex"));
            freed = freed.saturating_add(dir_size(&noindex));
            let _ = std::fs::remove_dir_all(&noindex);
            let _ = std::fs::remove_file(&path);
        }
    }
    freed
}

fn prune_orphaned_worktree_targets(targets_dir: &Path) -> u64 {
    let Ok(entries) = std::fs::read_dir(targets_dir) else { return 0 };
    let mut freed = 0u64;
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else { continue };
        let Some(key) = name.strip_suffix(".meta.json") else { continue };
        let Ok(meta) = std::fs::read_to_string(&path).ok().and_then(|t| serde_json::from_str::<WorktreeTargetMeta>(&t).ok()).ok_or(()) else {
            continue;
        };
        let wt = Path::new(&meta.worktree);
        if wt.exists() {
            continue;
        }
        // Only delete if the worktree's volume is actually mounted (same volume as `targets_dir`).
        let Some(anc) = existing_ancestor(wt) else { continue };
        if !same_volume(&anc, targets_dir) {
            continue;
        }
        let noindex = targets_dir.join(format!("{key}.noindex"));
        freed = freed.saturating_add(dir_size(&noindex));
        let _ = std::fs::remove_dir_all(&noindex);
        let _ = std::fs::remove_file(&path);
    }
    freed
}

fn worktree_targets_usage(targets_dir: &Path) -> u64 {
    let Ok(entries) = std::fs::read_dir(targets_dir) else { return 0 };
    let mut bytes = 0u64;
    for entry in entries.flatten() {
        let path = entry.path();
        let is_noindex = path.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.ends_with(".noindex"));
        if is_noindex && path.is_dir() {
            bytes = bytes.saturating_add(dir_size(&path));
        }
    }
    bytes
}

/// Before Desk removes a worktree, remembers its clean built `target/` folders as CoW templates on the same volume.
pub fn remember_worktree(project: &Path, worktree: &Path) {
    if !SUPPORTED {
        return;
    }
    let (enabled, limit_gb, support) = {
        let g = hub().lock().unwrap_or_else(|e| e.into_inner());
        (g.enabled, g.limit_gb, g.support_dir.clone())
    };
    if !enabled || support.is_none() {
        return;
    }
    let stores = stores_for(support.as_deref());
    let mut saved = false;
    for rel in rust_roots(worktree) {
        let crate_dir = worktree.join(&rel);
        let src_target = crate_dir.join("target");
        if !looks_built(&src_target) {
            continue;
        }
        if let Some(store) = store_on_volume(&crate_dir, &stores) {
            let lock = lock_hash(&crate_dir, worktree);
            if save_template(&store, project, &rel, &lock, &src_target, MIN_FREE_BYTES) {
                prune_store(&store, limit_gb);
                saved = true;
            }
        }
    }
    if saved {
        invalidate_usage();
    }
}

/// Core seeding logic, testable with explicit peer worktrees and store paths.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn seed_worktree_with(
    project: &Path,
    worktree: &Path,
    peers: &[PathBuf],
    stores: &[PathBuf],
    limit_gb: u32,
    min_free: u64,
) -> u32 {
    seed_worktree_with_mode(project, worktree, peers, stores, limit_gb, min_free, true, SUPPORTED)
}

fn seed_worktree_with_mode(
    project: &Path,
    worktree: &Path,
    peers: &[PathBuf],
    stores: &[PathBuf],
    limit_gb: u32,
    min_free: u64,
    clone_enabled: bool,
    spotlight_link: bool,
) -> u32 {
    let mut count = 0;
    for rel in rust_roots(worktree) {
        if seed_one_crate_with_mode(project, worktree, &rel, peers, stores, limit_gb, min_free, clone_enabled, spotlight_link) {
            count += 1;
        }
    }
    count
}

/// Returns `true` when the user or project explicitly configured a custom Cargo target directory
/// via `CARGO_TARGET_DIR` or `[build] target-dir` in a `.cargo/config(.toml)` file.
#[cfg_attr(test, allow(dead_code))]
pub(crate) fn has_custom_target_dir(crate_dir: &Path, worktree_root: &Path) -> bool {
    let env_target = std::env::var_os("CARGO_TARGET_DIR");
    let cargo_home = std::env::var_os("CARGO_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| crate::env::home().join(".cargo"));
    has_custom_target_dir_with(crate_dir, worktree_root, env_target.as_deref(), &cargo_home)
}

fn has_custom_target_dir_with(
    crate_dir: &Path,
    worktree_root: &Path,
    env_target_dir: Option<&std::ffi::OsStr>,
    cargo_home: &Path,
) -> bool {
    if env_target_dir.is_some_and(|v| !v.is_empty()) {
        return true;
    }
    let cargo_config_sets_target_dir = |dir: &Path| -> bool {
        for name in [".cargo/config.toml", ".cargo/config"] {
            let path = dir.join(name);
            let Ok(text) = std::fs::read_to_string(&path) else { continue };
            let Ok(doc) = text.parse::<toml_edit::DocumentMut>() else { continue };
            if doc.get("build").and_then(|b| b.get("target-dir")).is_some() {
                return true;
            }
        }
        false
    };
    let mut cur = Some(crate_dir);
    while let Some(dir) = cur {
        if cargo_config_sets_target_dir(dir) {
            return true;
        }
        if dir == worktree_root {
            break;
        }
        cur = dir.parent();
    }
    for name in ["config.toml", "config"] {
        let path = cargo_home.join(name);
        let Ok(text) = std::fs::read_to_string(&path) else { continue };
        let Ok(doc) = text.parse::<toml_edit::DocumentMut>() else { continue };
        if doc.get("build").and_then(|b| b.get("target-dir")).is_some() {
            return true;
        }
    }
    false
}

/// Returns the hidden `<targets_dir>/<key>.noindex` path if `path` is Desk's own Spotlight-excluded target symlink.
fn is_desk_noindex_link(path: &Path) -> Option<PathBuf> {
    let meta = std::fs::symlink_metadata(path).ok()?;
    if !meta.file_type().is_symlink() {
        return None;
    }
    let dest = std::fs::read_link(path).ok()?;
    let resolved = if dest.is_absolute() { dest } else { path.parent()?.join(dest) };
    let is_ours = resolved.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.ends_with(".noindex"))
        && resolved.parent().and_then(|p| p.file_name()).and_then(|n| n.to_str()) == Some(WORKTREE_TARGETS_SUBDIR);
    is_ours.then_some(resolved)
}

/// Resolves a normal `target/` directory or Desk's own `.desk-targets/<key>.noindex` symlink to its real directory.
/// Foreign symlinks created by the user return `None` and are never disturbed.
fn resolve_target_dir(path: &Path) -> Option<PathBuf> {
    if let Some(dest) = is_desk_noindex_link(path) {
        return dest.is_dir().then_some(dest);
    }
    let meta = std::fs::symlink_metadata(path).ok()?;
    (meta.is_dir() && !meta.file_type().is_symlink()).then(|| path.to_path_buf())
}

fn worktree_target_paths(targets_dir: &Path, worktree: &Path, rel: &Path) -> (PathBuf, PathBuf, WorktreeTargetMeta) {
    let canon = worktree.canonicalize().unwrap_or_else(|_| worktree.to_path_buf());
    let wt_str = canon.to_string_lossy().into_owned();
    let rel_str = rel.to_string_lossy().into_owned();
    let key = short_sha(&format!("{wt_str}\0{rel_str}"));
    (
        targets_dir.join(format!("{key}.noindex")),
        targets_dir.join(format!("{key}.meta.json")),
        WorktreeTargetMeta { worktree: wt_str, rel: rel_str },
    )
}

/// Ensures git ignores Desk's `target` symlink when `.gitignore` only lists `target/` (trailing slash does not match
/// symlinks in git). Writes only to `<git-common-dir>/info/exclude`, never touching tracked `.gitignore` files.
#[cfg(unix)]
fn ensure_git_excludes_target_symlink(worktree: &Path, rel: &Path) {
    let rel_target = if rel.as_os_str().is_empty() {
        "target".to_string()
    } else {
        format!("{}/target", rel.to_string_lossy().replace('\\', "/").trim_matches('/'))
    };
    if crate::orchestrator::git(worktree, &["check-ignore", "-q", "--", &rel_target]).is_ok() {
        return;
    }
    let Ok(common) = crate::orchestrator::git(worktree, &["rev-parse", "--git-common-dir"]) else { return };
    let common = common.trim();
    if common.is_empty() {
        return;
    }
    let exclude_path = worktree.join(common).join("info").join("exclude");
    if let Some(parent) = exclude_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let pattern = format!("/{rel_target}");
    let existing = std::fs::read_to_string(&exclude_path).unwrap_or_default();
    if existing.lines().any(|l| l.trim() == pattern) {
        return;
    }
    let mut updated = existing;
    if !updated.is_empty() && !updated.ends_with('\n') {
        updated.push('\n');
    }
    if !updated.contains(GIT_EXCLUDE_COMMENT) {
        updated.push_str(GIT_EXCLUDE_COMMENT);
        updated.push('\n');
    }
    updated.push_str(&pattern);
    updated.push('\n');
    let _ = std::fs::write(&exclude_path, updated);
}

#[cfg(unix)]
fn link_target_dir(hidden_dir: &Path, dst_target: &Path, worktree: &Path, rel: &Path) -> bool {
    if dst_target.symlink_metadata().is_ok() {
        return false;
    }
    if std::os::unix::fs::symlink(hidden_dir, dst_target).is_err() {
        return false;
    }
    ensure_git_excludes_target_symlink(worktree, rel);
    true
}

#[cfg(not(unix))]
fn link_target_dir(_hidden_dir: &Path, _dst_target: &Path, _worktree: &Path, _rel: &Path) -> bool {
    false
}

fn seed_one_crate_with_mode(
    project: &Path,
    worktree: &Path,
    rel: &Path,
    peers: &[PathBuf],
    stores: &[PathBuf],
    limit_gb: u32,
    min_free: u64,
    clone_enabled: bool,
    spotlight_link: bool,
) -> bool {
    let dst_crate = worktree.join(rel);
    let dst_target = dst_crate.join("target");
    let custom_target = if cfg!(test) {
        has_custom_target_dir_with(&dst_crate, worktree, None, Path::new(""))
    } else {
        has_custom_target_dir(&dst_crate, worktree)
    };
    if dst_target.symlink_metadata().is_ok() || custom_target {
        return false;
    }
    let store = store_on_volume(&dst_crate, stores);
    let hidden_slot = if spotlight_link {
        store
            .as_deref()
            .and_then(target_dir_for_store)
            .filter(|tdir| existing_ancestor(tdir).is_some_and(|anc| same_volume(&anc, &dst_crate)))
            .map(|tdir| {
                let (noindex, meta_path, meta) = worktree_target_paths(&tdir, worktree, rel);
                (tdir, noindex, meta_path, meta)
            })
    } else {
        None
    };

    let finish_slot = |cloned_into_hidden: bool| -> bool {
        let Some((tdir, noindex, meta_path, meta)) = &hidden_slot else {
            return cloned_into_hidden;
        };
        if !cloned_into_hidden {
            if std::fs::create_dir_all(tdir).is_err() || std::fs::create_dir_all(noindex).is_err() {
                return false;
            }
        }
        if let Ok(text) = serde_json::to_string(meta) {
            let _ = std::fs::write(meta_path, text);
        }
        if !link_target_dir(noindex, &dst_target, worktree, rel) {
            if !cloned_into_hidden {
                let _ = std::fs::remove_dir_all(noindex);
                let _ = std::fs::remove_file(meta_path);
            }
            return false;
        }
        cloned_into_hidden
    };

    if !clone_enabled || !is_apfs(&dst_crate) {
        let _ = finish_slot(false);
        return false;
    }

    let lock = lock_hash(&dst_crate, worktree);
    let proj_key = project_key(project);
    let rel_str = rel.to_string_lossy().into_owned();

    // Build prioritized candidate list:
    // 1. Exact Cargo.lock template in store on same volume
    // 2. Peer worktrees / main project with exact Cargo.lock (newest mtime first)
    // 3. Any template for the same project+crate in store on same volume (newest used_at first)
    // 4. Peer worktrees / main project with any Cargo.lock (newest mtime first)
    let mut exact_store = Vec::new();
    let mut fallback_store = Vec::new();
    if let Some(s) = &store {
        for (dir, meta) in list_templates(s) {
            if meta.project != proj_key || meta.rel != rel_str {
                continue;
            }
            let target = dir.join("target");
            if meta.lock_hash == lock && !lock.is_empty() {
                exact_store.push((meta.used_at, dir, target));
            } else {
                fallback_store.push((meta.used_at, dir, target));
            }
        }
        exact_store.sort_by_key(|(at, _, _)| std::cmp::Reverse(*at));
        fallback_store.sort_by_key(|(at, _, _)| std::cmp::Reverse(*at));
    }

    let mut exact_peers = Vec::new();
    let mut fallback_peers = Vec::new();
    let mut seen_roots = HashSet::new();
    let dst_canon = worktree.canonicalize().unwrap_or_else(|_| worktree.to_path_buf());
    for root in std::iter::once(project).chain(peers.iter().map(PathBuf::as_path)) {
        let canon = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
        if canon == dst_canon || !seen_roots.insert(canon) {
            continue;
        }
        let src_crate = root.join(rel);
        let src_target = src_crate.join("target");
        let Some(real_src) = resolve_target_dir(&src_target) else { continue };
        if !looks_built(&real_src) || !same_volume(&real_src, &dst_crate) {
            continue;
        }
        let mtime = dir_mtime(&real_src);
        let peer_lock = lock_hash(&src_crate, root);
        if !lock.is_empty() && peer_lock == lock {
            exact_peers.push((mtime, real_src));
        } else {
            fallback_peers.push((mtime, real_src));
        }
    }
    exact_peers.sort_by_key(|(t, _)| std::cmp::Reverse(*t));
    fallback_peers.sort_by_key(|(t, _)| std::cmp::Reverse(*t));

    // When Spotlight exclusion is active, clone directly into `<targets_dir>/<key>.noindex` and link `target` to it.
    let clone_dest = if let Some((tdir, noindex, _, _)) = &hidden_slot {
        if std::fs::create_dir_all(tdir).is_ok() {
            // Reclaim a stale leftover dir for this exact (worktree, rel) if symlink was removed (e.g. `cargo clean`).
            let _ = std::fs::remove_dir_all(noindex);
            noindex.as_path()
        } else {
            dst_target.as_path()
        }
    } else {
        dst_target.as_path()
    };
    let into_hidden = hidden_slot.as_ref().is_some_and(|(_, noindex, _, _)| clone_dest == noindex.as_path());

    // Try exact store templates first.
    for (_, tmpl_dir, src_target) in &exact_store {
        if clone_target(src_target, clone_dest, min_free) == CloneOutcome::Cloned {
            touch_template(tmpl_dir);
            if into_hidden {
                return finish_slot(true);
            }
            return true;
        }
    }
    // Try exact peer targets; if one succeeds, also snapshot it into the store so future worktrees keep it.
    for (_, src_target) in &exact_peers {
        if clone_target(src_target, clone_dest, min_free) == CloneOutcome::Cloned {
            if let Some(s) = &store {
                if save_template(s, project, rel, &lock, clone_dest, min_free) {
                    prune_beside(s, limit_gb);
                }
            }
            if into_hidden {
                return finish_slot(true);
            }
            return true;
        }
    }
    // Fallback: store templates with an older Cargo.lock (Cargo will rebuild only changed deps).
    for (_, tmpl_dir, src_target) in &fallback_store {
        if clone_target(src_target, clone_dest, min_free) == CloneOutcome::Cloned {
            touch_template(tmpl_dir);
            if into_hidden {
                return finish_slot(true);
            }
            return true;
        }
    }
    // Fallback: peer targets with another Cargo.lock.
    for (_, src_target) in &fallback_peers {
        if clone_target(src_target, clone_dest, min_free) == CloneOutcome::Cloned {
            if into_hidden {
                return finish_slot(true);
            }
            return true;
        }
    }
    // No template/peer cloned, but still link an empty `.noindex` target dir so the first build skips Spotlight.
    let _ = finish_slot(false);
    false
}

/// Clones `src_target` to `dst_target` using APFS Copy-on-Write (`cp -cRp`).
pub fn clone_target(src_target: &Path, dst_target: &Path, min_free: u64) -> CloneOutcome {
    if dst_target.symlink_metadata().is_ok() {
        return CloneOutcome::Exists;
    }
    let Some(real_src) = resolve_target_dir(src_target) else {
        return CloneOutcome::NotBuilt;
    };
    if !looks_built(&real_src) {
        return CloneOutcome::NotBuilt;
    }
    let Some(dst_parent) = dst_target.parent() else {
        return CloneOutcome::Failed("missing parent".into());
    };
    if !is_apfs(&real_src) || !is_apfs(dst_parent) {
        return CloneOutcome::NotApfs;
    }
    if !same_volume(&real_src, dst_parent) {
        return CloneOutcome::DifferentVolume;
    }
    if !has_free_space(dst_parent, min_free) {
        return CloneOutcome::LowSpace;
    }
    let Some(_lock) = TargetLock::try_shared(&real_src) else {
        return CloneOutcome::Busy;
    };
    let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = dst_parent.join(format!(".desk-target-clone.{}.{seq}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    let mut cmd = crate::background::command("/bin/cp");
    cmd.args(["-cRp"]).arg(&real_src).arg(&tmp);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // SAFETY: `setpriority` is async-signal-safe.
        unsafe {
            cmd.pre_exec(|| {
                let _ = libc::setpriority(libc::PRIO_PROCESS, 0, super::compilers::WORK_NICE);
                Ok(())
            });
        }
    }
    match crate::within::output(&mut cmd, CLONE_TIMEOUT) {
        Ok(out) if out.status.success() => match std::fs::rename(&tmp, dst_target) {
            Ok(()) => CloneOutcome::Cloned,
            Err(e) => {
                let _ = std::fs::remove_dir_all(&tmp);
                if dst_target.exists() { CloneOutcome::Exists } else { CloneOutcome::Failed(e.to_string()) }
            }
        },
        Ok(out) => {
            let _ = std::fs::remove_dir_all(&tmp);
            CloneOutcome::Failed(String::from_utf8_lossy(&out.stderr).trim().to_string())
        }
        Err(e) => {
            let _ = std::fs::remove_dir_all(&tmp);
            CloneOutcome::Failed(e)
        }
    }
}

fn save_template(store: &Path, project: &Path, rel: &Path, lock: &str, src_target: &Path, min_free: u64) -> bool {
    if std::fs::create_dir_all(store).is_err() {
        return false;
    }
    let proj_key = project_key(project);
    let rel_str = rel.to_string_lossy().into_owned();
    let entry_key = short_sha(&format!("{proj_key}\0{rel_str}\0{lock}"));
    let entry_dir = store.join(&entry_key);
    if entry_dir.join("target").exists() {
        touch_template(&entry_dir);
        return false;
    }
    let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let staging = store.join(format!(".staging.{}.{seq}", std::process::id()));
    if std::fs::create_dir_all(&staging).is_err() {
        return false;
    }
    let ok = clone_target(src_target, &staging.join("target"), min_free) == CloneOutcome::Cloned;
    if !ok {
        let _ = std::fs::remove_dir_all(&staging);
        return false;
    }
    let meta = TemplateMeta { project: proj_key, rel: rel_str, lock_hash: lock.into(), used_at: now_secs() };
    let written = serde_json::to_string(&meta).ok().is_some_and(|s| std::fs::write(staging.join(META_FILE), s).is_ok());
    if !written || std::fs::rename(&staging, &entry_dir).is_err() {
        let _ = std::fs::remove_dir_all(&staging);
        return false;
    }
    true
}

fn touch_template(dir: &Path) {
    let path = dir.join(META_FILE);
    let Ok(text) = std::fs::read_to_string(&path) else { return };
    let Ok(mut meta) = serde_json::from_str::<TemplateMeta>(&text) else { return };
    meta.used_at = now_secs();
    if let Ok(text) = serde_json::to_string(&meta) {
        let _ = std::fs::write(path, text);
    }
}

fn list_templates(store: &Path) -> Vec<(PathBuf, TemplateMeta)> {
    let Ok(entries) = std::fs::read_dir(store) else { return Vec::new() };
    entries
        .flatten()
        .filter_map(|e| {
            let path = e.path();
            if path.file_name()?.to_str()?.starts_with('.') || !path.is_dir() {
                return None;
            }
            let meta: TemplateMeta = serde_json::from_str(&std::fs::read_to_string(path.join(META_FILE)).ok()?).ok()?;
            looks_built(&path.join("target")).then_some((path, meta))
        })
        .collect()
}

fn store_usage(store: &Path) -> (u64, u32) {
    let mut bytes = 0u64;
    let mut count = 0u32;
    for (dir, _) in list_templates(store) {
        bytes = bytes.saturating_add(dir_size(&dir));
        count = count.saturating_add(1);
    }
    (bytes, count)
}

/// `prune_store` for a caller that must not wait: the queue of heavy work stands while a target is prepared.
fn prune_beside(store: &Path, limit_gb: u32) {
    let store = store.to_path_buf();
    std::thread::spawn(move || {
        prune_store(&store, limit_gb);
        invalidate_usage();
    });
}

/// Removes orphaned hidden worktree targets and least-recently-used templates while combined Desk build storage
/// (`templates + active worktree targets`) exceeds `limit_gb`. Active worktree targets are never deleted here.
fn prune_store(store: &Path, limit_gb: u32) {
    let cap = u64::from(limit_gb) * 1_000_000_000;
    let targets_bytes = target_dir_for_store(store).map_or(0, |tdir| {
        let _ = prune_orphaned_worktree_targets(&tdir);
        worktree_targets_usage(&tdir)
    });
    prune_store_bytes(store, cap.saturating_sub(targets_bytes));
}

fn prune_store_bytes(store: &Path, cap_bytes: u64) {
    let mut items: Vec<(u64, u64, PathBuf)> = list_templates(store)
        .into_iter()
        .map(|(dir, meta)| (meta.used_at, dir_size(&dir), dir))
        .collect();
    let mut total: u64 = items.iter().map(|(_, sz, _)| *sz).sum();
    if total <= cap_bytes {
        return;
    }
    // Oldest used first.
    items.sort_by_key(|(used_at, _, _)| *used_at);
    for (_, sz, dir) in items {
        if total <= cap_bytes {
            break;
        }
        if std::fs::remove_dir_all(&dir).is_ok() {
            total = total.saturating_sub(sz);
        }
    }
}

fn dir_size(root: &Path) -> u64 {
    let mut total = 0u64;
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for e in entries.flatten() {
            let Ok(meta) = e.metadata() else { continue };
            if meta.is_symlink() {
                continue;
            }
            if meta.is_dir() {
                stack.push(e.path());
            } else if meta.is_file() {
                total = total.saturating_add(meta.len());
            }
        }
    }
    total
}

fn dir_mtime(path: &Path) -> u64 {
    path.metadata()
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_secs())
}

/// Relative paths of standalone Cargo roots (workspace roots or non-member crates) in `repo`.
pub fn rust_roots(repo: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let mut workspaces = Vec::new();
    let mut stack = vec![(PathBuf::new(), 0usize)];
    while let Some((rel, depth)) = stack.pop() {
        let dir = repo.join(&rel);
        let toml = dir.join("Cargo.toml");
        if toml.is_file() {
            let text = std::fs::read_to_string(&toml).unwrap_or_default();
            if text.contains("[workspace]") {
                workspaces.push(rel.clone());
            }
            found.push(rel.clone());
        }
        if depth >= MAX_SCAN_DEPTH {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(s) = name.to_str() else { continue };
            if s.starts_with('.') || matches!(s, "target" | "node_modules" | "dist" | "build" | "vendor" | "Pods") {
                continue;
            }
            if entry.file_type().is_ok_and(|t| t.is_dir()) {
                stack.push((rel.join(s), depth + 1));
            }
        }
    }
    // Drop crates inside an enclosing workspace (unless they have their own Cargo.lock).
    found.retain(|rel| {
        let inside_ws = workspaces.iter().any(|ws| ws != rel && (ws.as_os_str().is_empty() || rel.starts_with(ws)));
        !inside_ws || repo.join(rel).join("Cargo.lock").is_file()
    });
    found.sort();
    found
}

fn looks_built(target: &Path) -> bool {
    let Some(real) = resolve_target_dir(target) else { return false };
    // Since Rust 1.100 everything is in `build`, before that the compiled crates were in `deps`.
    ["debug/deps", "release/deps", "debug/build", "release/build"].iter().any(|sub| {
        std::fs::read_dir(real.join(sub))
            .ok()
            .is_some_and(|mut it| it.next().is_some())
    })
}

fn lock_hash(crate_dir: &Path, repo_root: &Path) -> String {
    let mut cur = Some(crate_dir);
    while let Some(dir) = cur {
        let lock = dir.join("Cargo.lock");
        if let Ok(bytes) = std::fs::read(&lock) {
            return short_sha_bytes(&bytes);
        }
        if dir == repo_root {
            break;
        }
        cur = dir.parent();
    }
    String::new()
}

fn project_key(project: &Path) -> String {
    let canon = project.canonicalize().unwrap_or_else(|_| project.to_path_buf());
    short_sha(&canon.to_string_lossy())
}

fn short_sha(text: &str) -> String {
    short_sha_bytes(text.as_bytes())
}

fn short_sha_bytes(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().take(8).map(|b| format!("{b:02x}")).collect()
}

fn peer_worktrees(project: &Path, exclude: &Path) -> Vec<PathBuf> {
    let Ok(out) = crate::orchestrator::git(project, &["worktree", "list", "--porcelain"]) else {
        return Vec::new();
    };
    let excl = exclude.canonicalize().unwrap_or_else(|_| exclude.to_path_buf());
    out.lines()
        .filter_map(|l| l.strip_prefix("worktree ").map(PathBuf::from))
        .filter(|p| p.is_dir() && p.canonicalize().unwrap_or_else(|_| p.clone()) != excl)
        .collect()
}

fn find_crate_and_worktree(cwd: &Path) -> Option<(PathBuf, PathBuf)> {
    let top = crate::orchestrator::git(cwd, &["rev-parse", "--show-toplevel"]).ok()?;
    let worktree = PathBuf::from(top.trim());
    if !worktree.is_dir() {
        return None;
    }
    let mut cur = Some(cwd);
    let mut found = None;
    while let Some(dir) = cur {
        if dir.join("Cargo.toml").is_file() {
            found = Some(dir.to_path_buf());
            if dir.join("Cargo.lock").is_file() {
                break;
            }
        }
        if dir == worktree {
            break;
        }
        cur = dir.parent();
    }
    Some((found?, worktree))
}

fn main_worktree(worktree: &Path) -> Option<PathBuf> {
    let out = crate::orchestrator::git(worktree, &["worktree", "list", "--porcelain"]).ok()?;
    out.lines().find_map(|l| l.strip_prefix("worktree ").map(PathBuf::from)).filter(|p| p.is_dir())
}

fn has_free_space(dir: &Path, min_bytes: u64) -> bool {
    crate::worktree_disk::volumes::space(dir).is_some_and(|(free, _)| free >= min_bytes)
}

/// Whether `path` sits on an APFS file system (macOS only).
#[cfg(target_os = "macos")]
pub fn is_apfs(path: &Path) -> bool {
    use std::ffi::{CStr, CString};
    use std::os::unix::ffi::OsStrExt;
    let Ok(cpath) = CString::new(path.as_os_str().as_bytes()) else { return false };
    // SAFETY: `statfs` writes into our zeroed `libc::statfs` struct.
    let mut st: libc::statfs = unsafe { std::mem::zeroed() };
    let ok = unsafe { libc::statfs(cpath.as_ptr(), &raw mut st) } == 0;
    if !ok {
        return false;
    }
    // SAFETY: kernel NUL-terminates `f_fstypename`.
    let fs = unsafe { CStr::from_ptr(st.f_fstypename.as_ptr()) };
    fs.to_str().is_ok_and(|s| s.eq_ignore_ascii_case("apfs"))
}

#[cfg(not(target_os = "macos"))]
pub fn is_apfs(_path: &Path) -> bool {
    false
}

#[cfg(unix)]
fn same_volume(a: &Path, b: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    let (Ok(ma), Ok(mb)) = (std::fs::metadata(a), std::fs::metadata(b)) else { return false };
    ma.dev() == mb.dev()
}

#[cfg(not(unix))]
fn same_volume(_a: &Path, _b: &Path) -> bool {
    false
}

/// Non-blocking shared lock on Cargo's lock files so an active build is never cloned mid-write.
/// Cargo keeps them in the folder of the profile.
struct TargetLock(#[allow(dead_code)] Vec<std::fs::File>);

impl TargetLock {
    #[cfg(unix)]
    fn try_shared(target: &Path) -> Option<Self> {
        use std::os::fd::AsRawFd;
        let mut held = Vec::new();
        let names = [".cargo-lock", ".cargo-build-lock", ".cargo-artifact-lock"];
        let mut dirs = vec![target.to_path_buf(), target.join("debug"), target.join("release")];
        // Also check target-triple profiles (e.g. `target/aarch64-apple-darwin/release` during a Mac release build).
        if let Ok(entries) = std::fs::read_dir(target) {
            for entry in entries.flatten() {
                let name = entry.file_name();
                let Some(s) = name.to_str() else { continue };
                if matches!(s, "debug" | "release" | "doc" | "tmp") || s.starts_with('.') {
                    continue;
                }
                if entry.file_type().is_ok_and(|t| t.is_dir()) {
                    let sub = entry.path();
                    dirs.push(sub.clone());
                    dirs.push(sub.join("debug"));
                    dirs.push(sub.join("release"));
                }
            }
        }
        for path in dirs.iter().flat_map(|dir| names.map(|name| dir.join(name))) {
            let Ok(file) = std::fs::File::open(&path) else { continue };
            // SAFETY: non-blocking shared flock on a valid file descriptor we own.
            let rc = unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_SH | libc::LOCK_NB) };
            if rc != 0 {
                return None;
            }
            held.push(file);
        }
        Some(Self(held))
    }

    #[cfg(not(unix))]
    fn try_shared(_target: &Path) -> Option<Self> {
        Some(Self(Vec::new()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fake_crate(dir: &Path, lock: &str, with_target: bool) {
        std::fs::create_dir_all(dir.join("src")).unwrap();
        std::fs::write(dir.join("Cargo.toml"), "[package]\nname = \"demo\"\nversion = \"0.1.0\"\nedition = \"2021\"\n").unwrap();
        std::fs::write(dir.join("src/main.rs"), "fn main() {}\n").unwrap();
        if !lock.is_empty() {
            std::fs::write(dir.join("Cargo.lock"), lock).unwrap();
        }
        if with_target {
            std::fs::create_dir_all(dir.join("target/debug/deps")).unwrap();
            std::fs::write(dir.join("target/debug/deps/libfoo.rlib"), format!("built-for-{lock}")).unwrap();
            std::fs::write(dir.join("target/debug/.cargo-lock"), "").unwrap();
        }
    }

    #[test]
    fn knows_a_build_in_the_old_and_in_the_new_layout_of_cargo() {
        for (inside, built) in [("debug/deps/a.rlib", true), ("release/build/a/1f/out/a.rlib", true), ("debug/examples/a", false)] {
            let dir = tempfile::tempdir().unwrap();
            let file = dir.path().join(inside);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, "").unwrap();
            assert_eq!(looks_built(dir.path()), built, "{inside}");
        }
    }

    #[test]
    fn finds_rust_crates_and_skips_workspace_members_and_target() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::write(root.join("Cargo.toml"), "[workspace]\nmembers = [\"a\"]\n").unwrap();
        std::fs::create_dir_all(root.join("a")).unwrap();
        std::fs::write(root.join("a/Cargo.toml"), "[package]\nname = \"a\"\n").unwrap();
        std::fs::create_dir_all(root.join("apps/desktop/src-tauri")).unwrap();
        std::fs::write(root.join("apps/desktop/src-tauri/Cargo.toml"), "[package]\nname = \"desk\"\n").unwrap();
        std::fs::write(root.join("apps/desktop/src-tauri/Cargo.lock"), "v1").unwrap();
        std::fs::create_dir_all(root.join("target/nested")).unwrap();
        std::fs::write(root.join("target/nested/Cargo.toml"), "[package]\nname = \"ignored\"\n").unwrap();
        let found = rust_roots(root);
        assert_eq!(found, vec![PathBuf::from(""), PathBuf::from("apps/desktop/src-tauri")]);
    }

    #[test]
    fn counts_the_space_only_for_a_reason_and_never_twice_at_once() {
        let (disk, other) = ([PathBuf::from("/a")], [PathBuf::from("/b")]);
        let start = Instant::now();
        let at = |secs: u64| start + Duration::from_secs(secs);
        let mut m = Meter::default();
        let seen = m.begin(&disk, at(0)).expect("nothing is known yet");
        assert_eq!(m.begin(&disk, at(3)), None, "one at a time");
        assert_eq!(m.usage(), SharedUsage { used_bytes: None, templates: 0, counting: true });
        m.end(seen, Some((70, 2)), at(12));
        // Somebody looks for minutes and nothing changes.
        assert!((13..600).all(|s| m.begin(&disk, at(s)).is_none()));
        // Many changes one after another: one more counting, after the gap, and the old number stays until then.
        (0..20).for_each(|_| m.changes += 1);
        let mut m2 = Meter { last: Some((at(100), 0, 70, 2)), changes: 20, places: disk.to_vec(), ..Meter::default() };
        assert_eq!(m2.begin(&disk, at(159)), None);
        let seen = m2.begin(&disk, at(160)).unwrap();
        assert_eq!(m2.usage().used_bytes, Some(70));
        // Cleared while it is being counted: what was found is of the time before.
        m2.forget();
        m2.end(seen, Some((70, 2)), at(170));
        assert_eq!(m2.usage(), SharedUsage::default());
        let seen = m2.begin(&disk, at(171)).expect("after clearing at once");
        m2.end(seen, Some((5, 0)), at(172));
        // Another disk is another number, and a counting that broke off may be tried again.
        let seen = m2.begin(&other, at(173)).unwrap();
        m2.end(seen, None, at(174));
        assert!(m2.begin(&other, at(175)).is_some());
        // Builds grow by themselves.
        assert!(m.begin(&disk, at(612)).is_some());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn clones_target_with_apfs_cow_and_prefers_matching_cargo_lock() {
        let dir = tempfile::tempdir().unwrap();
        if !is_apfs(dir.path()) {
            return;
        }
        let project = dir.path().join("proj");
        let peer_old = dir.path().join("wt-old");
        let peer_match = dir.path().join("wt-match");
        let fresh = dir.path().join("wt-new");
        let store = dir.path().join("store");
        fake_crate(&project, "lock-a", true);
        fake_crate(&peer_old, "lock-b", true);
        fake_crate(&peer_match, "lock-c", true);
        fake_crate(&fresh, "lock-c", false);

        let cloned = seed_worktree_with(&project, &fresh, &[peer_old, peer_match], &[store.clone()], DEFAULT_LIMIT_GB, 1);
        assert_eq!(cloned, 1);
        assert_eq!(std::fs::read_to_string(fresh.join("target/debug/deps/libfoo.rlib")).unwrap(), "built-for-lock-c");
        // Snapshot was also saved into the template store.
        let (bytes, count) = store_usage(&store);
        assert!(bytes > 0 && count == 1);
        // Existing target is never overwritten.
        assert_eq!(clone_target(&project.join("target"), &fresh.join("target"), 1), CloneOutcome::Exists);
        // Low space gracefully skips.
        let low = dir.path().join("wt-low");
        fake_crate(&low, "lock-c", false);
        assert_eq!(clone_target(&project.join("target"), &low.join("target"), u64::MAX), CloneOutcome::LowSpace);
        assert!(!low.join("target").exists());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn skips_busy_target_held_by_cargo_lock_and_falls_back_to_next() {
        use std::os::fd::AsRawFd;
        let dir = tempfile::tempdir().unwrap();
        if !is_apfs(dir.path()) {
            return;
        }
        let busy = dir.path().join("wt-busy");
        let clean = dir.path().join("wt-clean");
        let fresh = dir.path().join("wt-new");
        let store = dir.path().join("store");
        fake_crate(&busy, "same-lock", true);
        fake_crate(&clean, "same-lock", true);
        std::fs::write(clean.join("target/debug/deps/libfoo.rlib"), "from-clean").unwrap();
        fake_crate(&fresh, "same-lock", false);

        // Hold an exclusive flock just like a running Cargo build.
        let lock_file = std::fs::OpenOptions::new().read(true).write(true).open(busy.join("target/debug/.cargo-lock")).unwrap();
        assert_eq!(unsafe { libc::flock(lock_file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) }, 0);
        assert_eq!(clone_target(&busy.join("target"), &fresh.join("target"), 1), CloneOutcome::Busy);

        // Seeding skips the busy source without blocking and clones the clean one instead.
        let cloned = seed_worktree_with(&busy, &fresh, &[clean], &[store], DEFAULT_LIMIT_GB, 1);
        assert_eq!(cloned, 1);
        assert_eq!(std::fs::read_to_string(fresh.join("target/debug/deps/libfoo.rlib")).unwrap(), "from-clean");
        drop(lock_file);

        // A target-triple release lock (e.g. `aarch64-apple-darwin/release/.cargo-lock`) also reports Busy without blocking.
        let release_triple = busy.join("target/aarch64-apple-darwin/release");
        std::fs::create_dir_all(&release_triple).unwrap();
        let triple_lock_path = release_triple.join(".cargo-lock");
        std::fs::write(&triple_lock_path, "").unwrap();
        let triple_lock = std::fs::OpenOptions::new().read(true).write(true).open(&triple_lock_path).unwrap();
        assert_eq!(unsafe { libc::flock(triple_lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) }, 0);
        let fresh2 = dir.path().join("wt-new-2");
        fake_crate(&fresh2, "same-lock", false);
        assert_eq!(clone_target(&busy.join("target"), &fresh2.join("target"), 1), CloneOutcome::Busy);
        drop(triple_lock);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn prunes_oldest_templates_over_limit_and_clears_safely() {
        let dir = tempfile::tempdir().unwrap();
        if !is_apfs(dir.path()) {
            return;
        }
        let store = dir.path().join("store");
        let proj = dir.path().join("proj");
        fake_crate(&proj, "lock-1", true);
        std::fs::write(proj.join("target/debug/deps/blob.bin"), vec![b'x'; 2000]).unwrap();
        assert!(save_template(&store, &proj, Path::new(""), "lock-1", &proj.join("target"), 1));
        // Make lock-1 older, then save lock-2.
        let old_dir = list_templates(&store)[0].0.clone();
        let meta_path = old_dir.join(META_FILE);
        let mut meta: TemplateMeta = serde_json::from_str(&std::fs::read_to_string(&meta_path).unwrap()).unwrap();
        meta.used_at = 100;
        std::fs::write(&meta_path, serde_json::to_string(&meta).unwrap()).unwrap();

        assert!(save_template(&store, &proj, Path::new(""), "lock-2", &proj.join("target"), 1));
        assert_eq!(store_usage(&store).1, 2);
        // Cap so only one fits -> oldest (lock-1) goes, newest (lock-2) stays.
        prune_store_bytes(&store, 2500);
        let left = list_templates(&store);
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].1.lock_hash, "lock-2");
        // Clearing empties the store and leaves the project's target untouched.
        assert!(clear_store(&store) > 0);
        assert_eq!(store_usage(&store), (0, 0));
        assert!(proj.join("target/debug/deps/blob.bin").exists());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn cloned_target_builds_with_real_cargo_without_desk() {
        let dir = tempfile::tempdir().unwrap();
        if !is_apfs(dir.path()) {
            return;
        }
        let cargo_home = dir.path().join("cargo-home");
        std::fs::create_dir_all(&cargo_home).unwrap();
        let src = dir.path().join("proj-a");
        let dst = dir.path().join("proj-b");
        fake_crate(&src, "", false);
        fake_crate(&dst, "", false);
        let cargo = std::env::var("CARGO").unwrap_or_else(|_| "cargo".into());
        let build = |where_dir: &Path| {
            let mut cmd = crate::background::command(&cargo);
            cmd.args(["build", "--offline", "-j", "1"]).current_dir(where_dir).env("CARGO_HOME", &cargo_home);
            for name in ["RUSTC_WRAPPER", "RUSTC_WORKSPACE_WRAPPER", "CARGO_BUILD_RUSTC_WRAPPER", "CARGO_TARGET_DIR"] {
                cmd.env_remove(name);
            }
            let out = cmd.output().unwrap();
            assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        };
        build(&src);
        // Copy Cargo.lock to dst as git worktree would have it.
        if src.join("Cargo.lock").is_file() {
            std::fs::copy(src.join("Cargo.lock"), dst.join("Cargo.lock")).unwrap();
        }
        assert_eq!(clone_target(&src.join("target"), &dst.join("target"), 1), CloneOutcome::Cloned);
        // Remove source completely — cloned target in dst is independent and builds cleanly.
        std::fs::remove_dir_all(&src).unwrap();
        build(&dst);
        assert!(dst.join("target/debug/demo").exists());
    }

    #[cfg(unix)]
    #[test]
    fn spotlight_noindex_target_symlink_preserves_git_status_respects_custom_target_dir_counts_space_and_cleans_up() {
        let dir = tempfile::tempdir().unwrap();
        let store = dir.path().join("shared-targets");
        let targets_dir = target_dir_for_store(&store).unwrap();
        let repo = dir.path().join("shop");
        let wt = dir.path().join("shop-worktrees/mcp/feat");
        std::fs::create_dir_all(&repo).unwrap();
        std::fs::create_dir_all(wt.parent().unwrap()).unwrap();
        fake_crate(&repo, "lock-1", false);
        // Trailing slash in .gitignore does NOT match symlinks unless Desk adds /target to .git/info/exclude.
        std::fs::write(repo.join(".gitignore"), "target/\n").unwrap();
        let git = |cwd: &Path, args: &[&str]| {
            let out = crate::background::command("git")
                .current_dir(cwd)
                .args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"])
                .args(args)
                .output()
                .unwrap();
            assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
            String::from_utf8_lossy(&out.stdout).into_owned()
        };
        git(&repo, &["init", "-q", "-b", "main"]);
        git(&repo, &["add", "-A"]);
        git(&repo, &["commit", "-qm", "init"]);
        git(&repo, &["worktree", "add", "-q", "-b", "wf/mcp/feat", &wt.display().to_string()]);

        // First build with no template yet still creates hidden `.desk-targets/<key>.noindex` + `target` symlink.
        seed_worktree_with_mode(&repo, &wt, &[], &[store.clone()], DEFAULT_LIMIT_GB, 1, false, true);
        let link = wt.join("target");
        assert!(link.symlink_metadata().unwrap().file_type().is_symlink());
        let hidden = is_desk_noindex_link(&link).expect("target must point into .desk-targets/*.noindex");
        assert!(hidden.is_dir());
        assert_eq!(git(&wt, &["status", "--porcelain", "--untracked-files=all"]).trim(), "");
        // Writing build output through ./target lands inside the hidden .noindex dir and is counted in usage.
        std::fs::create_dir_all(link.join("debug/deps")).unwrap();
        std::fs::write(link.join("debug/deps/libdemo.rlib"), vec![b'a'; 4096]).unwrap();
        assert!(looks_built(&link));
        assert!(worktree_targets_usage(&targets_dir) >= 4096);

        // Project with custom `[build] target-dir` (or CARGO_TARGET_DIR env) is left completely untouched.
        assert!(has_custom_target_dir_with(&wt, &wt, Some(std::ffi::OsStr::new("/tmp/my-target")), dir.path()));
        let custom_wt = dir.path().join("shop-worktrees/mcp/custom");
        git(&repo, &["worktree", "add", "-q", "-b", "wf/mcp/custom", &custom_wt.display().to_string()]);
        std::fs::create_dir_all(custom_wt.join(".cargo")).unwrap();
        std::fs::write(custom_wt.join(".cargo/config.toml"), "[build]\ntarget-dir = \"my-target\"\n").unwrap();
        assert!(has_custom_target_dir_with(&custom_wt, &custom_wt, None, dir.path()));
        seed_worktree_with_mode(&repo, &custom_wt, &[], &[store.clone()], DEFAULT_LIMIT_GB, 1, false, true);
        assert!(custom_wt.join("target").symlink_metadata().is_err());

        // Removing the worktree + calling remove_worktree_targets_in removes the hidden build folder and frees space.
        let wt_canon = wt.canonicalize().unwrap();
        git(&repo, &["worktree", "remove", "--", &wt.display().to_string()]);
        assert!(!wt.exists());
        assert!(remove_worktree_targets_in(&targets_dir, &wt_canon) >= 4096);
        assert!(!hidden.exists());
        assert_eq!(worktree_targets_usage(&targets_dir), 0);

        // Orphaned hidden target dir (worktree deleted externally) is cleaned up by prune_orphaned_worktree_targets.
        let ghost_wt = dir.path().join("shop-worktrees/mcp/ghost");
        git(&repo, &["worktree", "add", "-q", "-b", "wf/mcp/ghost", &ghost_wt.display().to_string()]);
        seed_worktree_with_mode(&repo, &ghost_wt, &[], &[store], DEFAULT_LIMIT_GB, 1, false, true);
        let ghost_hidden = is_desk_noindex_link(&ghost_wt.join("target")).unwrap();
        std::fs::write(ghost_hidden.join("blob"), vec![b'z'; 1024]).unwrap();
        git(&repo, &["worktree", "remove", "--", &ghost_wt.display().to_string()]);
        assert!(prune_orphaned_worktree_targets(&targets_dir) >= 1024);
        assert!(!ghost_hidden.exists());
    }
}
