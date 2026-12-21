//! Watches `state/` (written by the hook script) and forwards session state
//! changes to the webview as `session-state` events.

use crate::hooks::{SessionState, read_state};
use notify::{RecursiveMode, Watcher};
use std::path::Path;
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

/// The returned watcher must be kept alive for events to keep coming.
pub fn watch(app: AppHandle, state_dir: &Path) -> notify::Result<notify::RecommendedWatcher> {
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        let Ok(event) = res else { return };
        for path in event.paths {
            crate::agent_calls::hook_event(&app, &path);
            if let Some(state) = read_state(&path) {
                if state.state == crate::hooks::State::Exited
                    && let Some(mcp) = app.try_state::<crate::mcp::AppMcp>()
                {
                    mcp.0.unregister_session(&state.slug);
                }
                if let Some(guardian) = app.try_state::<crate::guardian::AppGuardian>() {
                    guardian.0.submit_session_state(&state);
                }
                if let Some(remote) = app.try_state::<crate::remote::RemoteState>() {
                    let label = match state.state {
                        crate::hooks::State::Working => "working",
                        crate::hooks::State::Waiting => "waiting",
                        crate::hooks::State::Idle => "idle",
                        crate::hooks::State::Exited => "exited",
                    };
                    remote.push().observe_session(&state.slug, label, state.ts, crate::remote::now());
                }
                let _ = app.emit("session-state", state);
            }
        }
    })?;
    watcher.watch(state_dir, RecursiveMode::NonRecursive)?;
    Ok(watcher)
}
