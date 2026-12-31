//! Watches `state/` (written by the hook script) and forwards session state
//! changes to the webview as `session-state` events.

use crate::hooks::{SessionState, read_state};
use notify::event::{AccessKind, AccessMode, EventKind};
use notify::{RecursiveMode, Watcher};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, Manager};

pub fn read_all(state_dir: &Path) -> Vec<SessionState> {
    let Ok(entries) = std::fs::read_dir(state_dir) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter_map(|e| read_state(&e.path()))
        .collect()
}

/// Somebody opened or read a file, and nothing in it changed. The end of a write is a change.
fn only_read(kind: &EventKind) -> bool {
    matches!(kind, EventKind::Access(access) if *access != AccessKind::Close(AccessMode::Write))
}

/// Calls `changed` for each file of `dir` that changed. Linux also reports every opening of a file, and `changed`
/// opens the file: without the filter each look would cause the next one, without end.
fn watch_changes(dir: &Path, mut changed: impl FnMut(PathBuf) + Send + 'static) -> notify::Result<notify::RecommendedWatcher> {
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        let Ok(event) = res else { return };
        if only_read(&event.kind) {
            return;
        }
        for path in event.paths {
            changed(path);
        }
    })?;
    watcher.watch(dir, RecursiveMode::NonRecursive)?;
    Ok(watcher)
}

/// The returned watcher must be kept alive for events to keep coming.
pub fn watch(app: AppHandle, state_dir: &Path) -> notify::Result<notify::RecommendedWatcher> {
    watch_changes(state_dir, move |path| {
        crate::agent_calls::hook_event(&app, &path);
        if let Some((slug, ts)) = crate::hooks::read_turn(&path) {
            crate::owner_events::turn(&app, &slug, ts);
        }
        if let Some(state) = read_state(&path) {
            if state.state == crate::hooks::State::Exited
                && let Some(mcp) = app.try_state::<crate::mcp::AppMcp>()
            {
                mcp.0.unregister_session(&state.slug);
            }
            if matches!(state.event.as_str(), "Stop" | "StopFailure" | "Notification") { crate::note_terminal_limit(&app, &state.slug); }
            crate::owner_events::terminal(&app, state.clone());
            crate::ci_return::terminal(&app, &path, &state);
            let _ = app.emit("session-state", state);
        }
    })
}

// Only Linux reports the opening of a file.
#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn reading_a_state_file_does_not_wake_the_watcher_again() {
        let dir = tempfile::tempdir().unwrap();
        let old = dir.path().join("old.json");
        std::fs::write(&old, "{}").unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let _watcher = watch_changes(dir.path(), move |path| {
            let _ = tx.send(path);
        })
        .unwrap();

        std::fs::read_to_string(&old).unwrap();
        // The system keeps the order: a sign of the read would come before the one of this write.
        let new = dir.path().join("new.json");
        std::fs::write(&new, "{}").unwrap();

        let first = rx.recv_timeout(Duration::from_secs(10)).expect("a write is reported");
        assert_eq!(first.file_name(), new.file_name(), "a read was reported as a change");
    }
}
