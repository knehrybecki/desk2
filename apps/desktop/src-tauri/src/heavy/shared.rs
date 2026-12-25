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
/// Cached size of the template store is reused for this long so `work_status` stays cheap.
const USAGE_TTL: Duration = Duration::from_secs(30);
const STORE_SUBDIR: &str = "shared-targets";
const EXTERNAL_SUBDIR: &str = ".desk-shared-targets";
const META_FILE: &str = "meta.json";
const MAX_SCAN_DEPTH: usize = 3;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedView {
    /// "on", "off" or "disk" (chosen external worktree disk is unplugged).
    pub state: String,
    /// Logical bytes kept in Desk's template store.
    pub used_bytes: u64,
    pub limit_gb: u32,
    /// Number of ready templates in Desk's store.
    pub templates: u32,
    /// Times Desk cloned a target today.
    pub reused_today: u32,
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

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct DailyStats {
    day: u64,
    reused: u32,
}

struct Hub {
    enabled: bool,
    limit_gb: u32,
    support_dir: Option<PathBuf>,
    stats: DailyStats,
    /// `(measured_at, used_bytes, templates)`
    usage: Option<(Instant, u64, u32)>,
}

impl Default for Hub {
    fn default() -> Self {
        Self {
            enabled: false,
            limit_gb: DEFAULT_LIMIT_GB,
            support_dir: None,
            stats: DailyStats::default(),
            usage: None,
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
pub fn init(support_dir: &Path, enabled: bool, limit_gb: u32) {
    let mut g = hub().lock().unwrap_or_else(|e| e.into_inner());
    g.support_dir = Some(support_dir.to_path_buf());
    g.enabled = SUPPORTED && enabled;
    g.limit_gb = normalize_limit(limit_gb);
    g.stats = load_stats(support_dir);
    g.usage = None;
}

/// Updates settings when Options or standby changes.
pub fn configure(enabled: bool, limit_gb: u32) {
    let limit_gb = normalize_limit(limit_gb);
    let prune_stores = {
        let mut g = hub().lock().unwrap_or_else(|e| e.into_inner());
        let lowered = limit_gb < g.limit_gb;
        g.enabled = SUPPORTED && enabled;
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

fn invalidate_usage() {
    if let Ok(mut g) = hub().lock() {
        g.usage = None;
    }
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
    let (reused_today, cached, support) = {
        let mut g = hub().lock().unwrap_or_else(|e| e.into_inner());
        if g.stats.day != today_day() {
            g.stats = DailyStats { day: today_day(), reused: 0 };
        }
        let fresh = g.usage.filter(|(at, _, _)| at.elapsed() < USAGE_TTL).map(|(_, b, t)| (b, t));
        (g.stats.reused, fresh, g.support_dir.clone())
    };
    let (used_bytes, templates) = match cached {
        Some(pair) => pair,
        None => {
            let stores = stores_for(support.as_deref());
            let mut bytes = 0u64;
            let mut count = 0u32;
            for store in &stores {
                let (b, c) = store_usage(store);
                bytes = bytes.saturating_add(b);
                count = count.saturating_add(c);
            }
            if let Ok(mut g) = hub().lock() {
                g.usage = Some((Instant::now(), bytes, count));
            }
            (bytes, count)
        }
    };
    SharedView {
        state: state.into(),
        used_bytes,
        limit_gb,
        templates,
        reused_today,
    }
}

/// Clears Desk's template stores (never touches project or worktree `target/` folders). Returns freed bytes.
pub fn clear() -> u64 {
    let support = hub().lock().unwrap_or_else(|e| e.into_inner()).support_dir.clone();
    let stores = stores_for(support.as_deref());
    let freed: u64 = stores.iter().map(|s| clear_store(s)).sum();
    if let Ok(mut g) = hub().lock() {
        g.usage = Some((Instant::now(), 0, 0));
    }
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

/// Seeds Rust `target/` folders in a freshly created worktree using APFS CoW from compatible clean sources.
/// Never fails worktree creation: any incompatibility or busy source simply falls back to a normal build.
pub fn seed_worktree(project: &Path, worktree: &Path) {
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
    let peers = peer_worktrees(project, worktree);
    let cloned = seed_worktree_with(project, worktree, &peers, &stores, limit_gb, MIN_FREE_BYTES);
    if cloned > 0 {
        for _ in 0..cloned {
            record_reuse();
        }
        invalidate_usage();
    }
}

/// Before the first Cargo build/test in a worktree (e.g. one created outside Desk), seeds its `target/` if missing.
pub fn seed_for_dir(cwd: &Path) {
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
    let Some((crate_dir, worktree_root)) = find_crate_and_worktree(cwd) else { return };
    if crate_dir.join("target").exists() {
        return;
    }
    let Some(project) = main_worktree(&worktree_root) else { return };
    let Ok(rel) = crate_dir.strip_prefix(&worktree_root) else { return };
    let stores = stores_for(support.as_deref());
    let peers = peer_worktrees(&project, &worktree_root);
    if seed_one_crate(&project, &worktree_root, rel, &peers, &stores, limit_gb, MIN_FREE_BYTES) {
        record_reuse();
        invalidate_usage();
    }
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
fn seed_worktree_with(
    project: &Path,
    worktree: &Path,
    peers: &[PathBuf],
    stores: &[PathBuf],
    limit_gb: u32,
    min_free: u64,
) -> u32 {
    let mut count = 0;
    for rel in rust_roots(worktree) {
        if seed_one_crate(project, worktree, &rel, peers, stores, limit_gb, min_free) {
            count += 1;
        }
    }
    count
}

fn seed_one_crate(
    project: &Path,
    worktree: &Path,
    rel: &Path,
    peers: &[PathBuf],
    stores: &[PathBuf],
    limit_gb: u32,
    min_free: u64,
) -> bool {
    let dst_crate = worktree.join(rel);
    let dst_target = dst_crate.join("target");
    if dst_target.exists() || !is_apfs(&dst_crate) {
        return false;
    }
    let lock = lock_hash(&dst_crate, worktree);
    let proj_key = project_key(project);
    let rel_str = rel.to_string_lossy().into_owned();
    let store = store_on_volume(&dst_crate, stores);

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
        if !looks_built(&src_target) || !same_volume(&src_target, &dst_crate) {
            continue;
        }
        let mtime = dir_mtime(&src_target);
        let peer_lock = lock_hash(&src_crate, root);
        if !lock.is_empty() && peer_lock == lock {
            exact_peers.push((mtime, src_target));
        } else {
            fallback_peers.push((mtime, src_target));
        }
    }
    exact_peers.sort_by_key(|(t, _)| std::cmp::Reverse(*t));
    fallback_peers.sort_by_key(|(t, _)| std::cmp::Reverse(*t));

    // Try exact store templates first.
    for (_, tmpl_dir, src_target) in &exact_store {
        if clone_target(src_target, &dst_target, min_free) == CloneOutcome::Cloned {
            touch_template(tmpl_dir);
            return true;
        }
    }
    // Try exact peer targets; if one succeeds, also snapshot it into the store so future worktrees keep it.
    for (_, src_target) in &exact_peers {
        if clone_target(src_target, &dst_target, min_free) == CloneOutcome::Cloned {
            if let Some(s) = &store {
                if save_template(s, project, rel, &lock, &dst_target, min_free) {
                    prune_store(s, limit_gb);
                }
            }
            return true;
        }
    }
    // Fallback: store templates with an older Cargo.lock (Cargo will rebuild only changed deps).
    for (_, tmpl_dir, src_target) in &fallback_store {
        if clone_target(src_target, &dst_target, min_free) == CloneOutcome::Cloned {
            touch_template(tmpl_dir);
            return true;
        }
    }
    // Fallback: peer targets with another Cargo.lock.
    for (_, src_target) in &fallback_peers {
        if clone_target(src_target, &dst_target, min_free) == CloneOutcome::Cloned {
            return true;
        }
    }
    false
}

/// Clones `src_target` to `dst_target` using APFS Copy-on-Write (`cp -cRp`).
pub fn clone_target(src_target: &Path, dst_target: &Path, min_free: u64) -> CloneOutcome {
    if dst_target.exists() {
        return CloneOutcome::Exists;
    }
    if !looks_built(src_target) {
        return CloneOutcome::NotBuilt;
    }
    let Some(dst_parent) = dst_target.parent() else {
        return CloneOutcome::Failed("missing parent".into());
    };
    if !is_apfs(src_target) || !is_apfs(dst_parent) {
        return CloneOutcome::NotApfs;
    }
    if !same_volume(src_target, dst_parent) {
        return CloneOutcome::DifferentVolume;
    }
    if !has_free_space(dst_parent, min_free) {
        return CloneOutcome::LowSpace;
    }
    let Some(_lock) = TargetLock::try_shared(src_target) else {
        return CloneOutcome::Busy;
    };
    let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = dst_parent.join(format!(".desk-target-clone.{}.{seq}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    let mut cmd = std::process::Command::new("/bin/cp");
    cmd.args(["-cRp"]).arg(src_target).arg(&tmp);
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

/// Removes least-recently-used templates while the store exceeds `limit_gb`.
fn prune_store(store: &Path, limit_gb: u32) {
    let cap = u64::from(limit_gb) * 1_000_000_000;
    prune_store_bytes(store, cap);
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
    let Ok(meta) = std::fs::symlink_metadata(target) else { return false };
    if !meta.is_dir() || meta.file_type().is_symlink() {
        return false;
    }
    // Since Rust 1.100 everything is in `build`, before that the compiled crates were in `deps`.
    ["debug/deps", "release/deps", "debug/build", "release/build"].iter().any(|sub| {
        std::fs::read_dir(target.join(sub))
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
        for path in ["", "debug", "release"].iter().flat_map(|dir| names.map(|name| target.join(dir).join(name))) {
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
            let mut cmd = std::process::Command::new(&cargo);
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
}
