//! Per-session one-shot conflict warning state (`seen-<session-id>.json`).
//!
//! Ensures an agent is warned at most ONCE per `(turn_id, relative_path, other_session_id, other_hash)`,
//! and supports the owner clicking "Ignoruj w tej turze" ("Ignore in this turn").

use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

#[derive(Serialize, Deserialize, Default, Clone, Debug)]
struct SeenFile {
    /// Keys of the form `turn_id\0rel_path\0other_session_id\0other_hash`
    keys: BTreeSet<String>,
    /// Turn-wide ignores for `(turn_id, rel_path)` triggered by the owner ("Ignoruj w tej turze").
    ignored_paths: BTreeSet<String>,
}

fn sanitize_id(id: &str) -> String {
    id.chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .take(96)
        .collect()
}

fn seen_path(runtime: &Path, session_id: &str) -> PathBuf {
    let canonical = super::index::canonical_session_id(session_id);
    runtime
        .join("conflicts")
        .join(format!("seen-{}.json", sanitize_id(canonical)))
}

fn legacy_seen_path(runtime: &Path, session_id: &str) -> PathBuf {
    runtime
        .join("conflicts")
        .join(format!("seen-{}.json", sanitize_id(session_id)))
}

fn make_key(turn_id: &str, rel_path: &str, other_session_id: &str, other_hash: &str) -> String {
    format!("{turn_id}\0{rel_path}\0{other_session_id}\0{other_hash}")
}

fn make_ignore_key(turn_id: &str, rel_path: &str) -> String {
    format!("{turn_id}\0{rel_path}")
}

fn is_path_ignored_in_data(data: &SeenFile, turn_id: &str, rel_path: &str) -> bool {
    if data.ignored_paths.contains(&make_ignore_key(turn_id, rel_path)) {
        return true;
    }
    if data.ignored_paths.contains(&make_ignore_key("current", rel_path)) {
        return true;
    }
    if turn_id == "current" {
        let suffix = format!("\0{rel_path}");
        if data.ignored_paths.iter().any(|k| k.ends_with(&suffix)) {
            return true;
        }
    }
    false
}

fn load(path: &Path) -> SeenFile {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

fn save(path: &Path, data: &SeenFile) -> std::io::Result<()> {
    super::index::atomic_write(path, &serde_json::to_string(data).unwrap_or_default())
}

/// Returns `true` if the owner has already ignored `(turn_id, rel_path)` in this session.
pub fn is_ignored(runtime: &Path, session_id: &str, turn_id: &str, rel_path: &str) -> bool {
    let path = seen_path(runtime, session_id);
    let data = load(&path);
    is_path_ignored_in_data(&data, turn_id, rel_path)
}

/// Returns `true` if this exact conflict was already warned about (or ignored) in this turn.
/// If not yet seen, records it so the next retry in the same turn will pass.
pub fn check_and_mark_seen(
    runtime: &Path,
    session_id: &str,
    turn_id: &str,
    rel_path: &str,
    other_session_id: &str,
    other_hash: &str,
) -> bool {
    let path = seen_path(runtime, session_id);
    let mut data = load(&path);
    if is_path_ignored_in_data(&data, turn_id, rel_path) {
        return true;
    }
    let key = make_key(turn_id, rel_path, other_session_id, other_hash);
    if data.keys.contains(&key) {
        return true;
    }
    // Cap size to keep file small across long sessions
    if data.keys.len() > 256 {
        data.keys.clear();
    }
    data.keys.insert(key);
    let _ = save(&path, &data);
    false
}

/// Mark `(turn_id, rel_path)` as ignored for this turn (called by the UI "Ignoruj w tej turze" action).
pub fn mark_ignored_in_turn(
    runtime: &Path,
    session_id: &str,
    turn_id: &str,
    rel_path: &str,
) -> std::io::Result<()> {
    let path = seen_path(runtime, session_id);
    let mut data = load(&path);
    if data.ignored_paths.len() > 256 {
        data.ignored_paths.clear();
    }
    data.ignored_paths.insert(make_ignore_key(turn_id, rel_path));
    save(&path, &data)
}

/// Remove persisted per-session seen/ignored state (called when a session closes or starts a new turn).
pub fn clear_session(runtime: &Path, session_id: &str) {
    let primary = seen_path(runtime, session_id);
    let _ = std::fs::remove_file(&primary);
    let legacy = legacy_seen_path(runtime, session_id);
    if legacy != primary {
        let _ = std::fs::remove_file(&legacy);
    }
}

/// Reset per-turn seen/ignored state when a new turn begins in `session_id`.
pub fn reset_for_new_turn(runtime: &Path, session_id: &str) {
    clear_session(runtime, session_id);
}
