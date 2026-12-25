//! Failed tests on GitHub go back by themselves to the agent that wrote the code, at most three times, then they wait
//! for a person. Off until a person switches it on for a project. Desk only sends a message: it merges and pushes
//! nothing and leaves the permissions of the session as they are. `watch.rs` decides, `report.rs` reads the answer of
//! GitHub, `message.rs` writes, `desk.rs` is the real world.

mod desk;
mod message;
mod report;
mod watch;

use crate::{chat, discovery, git, hooks, lock, unlocked};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Manager, Runtime, State};
use watch::{View, Watch};

const LOOK_EVERY: Duration = Duration::from_secs(30);

pub struct CiReturn(Arc<Watch<desk::Desk>>);

pub fn start(app: &AppHandle, support: &Path) {
    let watch = Arc::new(Watch::new(desk::Desk { app: app.clone() }, support.join("ci-return.json")));
    app.manage(CiReturn(watch.clone()));
    let _ = std::thread::Builder::new().name("ci-return".into()).spawn(move || {
        loop {
            std::thread::sleep(LOOK_EVERY);
            watch.tick();
        }
    });
}

/// Something was written to a chat of the page. Desk's own messages do not count.
pub fn wrote<R: Runtime>(app: &AppHandle<R>, chat: &str, text: &str) {
    if let Some(slug) = ["tile:", chat::TILE_CHAT].iter().find_map(|kind| chat.strip_prefix(kind)) {
        person(app, slug, text);
    }
}

/// The same in a terminal, by the record of its hook.
pub fn terminal(app: &AppHandle, file: &Path, state: &hooks::SessionState) {
    if state.event != "UserPromptSubmit" {
        return;
    }
    let record = std::fs::read(file).ok().and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok()).unwrap_or_default();
    if record["event"] == "UserPromptSubmit" {
        person(app, &state.slug, record["payload"]["prompt"].as_str().unwrap_or_default());
    }
}

fn person<R: Runtime>(app: &AppHandle<R>, slug: &str, text: &str) {
    if let Some(ci) = app.try_state::<CiReturn>()
        && message::of_a_person(text)
    {
        ci.0.person_wrote(slug);
    }
}

/// How it stands with this branch, for the page of the morning (`evening.rs`).
pub fn state<R: Runtime>(app: &AppHandle<R>, project: &str, branch: &str) -> &'static str {
    app.try_state::<CiReturn>().map_or("none", |ci| ci.0.view(project, branch).state)
}

fn place(path: &str) -> (String, Option<String>) {
    let folder = Path::new(path);
    (discovery::project_of(folder).display().to_string(), git::branch(folder))
}

#[tauri::command(async)]
pub fn ci_return_view(lock: State<lock::Lock>, ci: State<CiReturn>, path: String) -> Result<View, String> {
    unlocked(&lock)?;
    let (project, branch) = place(&path);
    Ok(ci.0.view(&project, &branch.unwrap_or_default()))
}

#[tauri::command(async)]
pub fn ci_return_set(lock: State<lock::Lock>, ci: State<CiReturn>, path: String, on: bool) -> Result<(), String> {
    unlocked(&lock)?;
    ci.0.set(&place(&path).0, on)
}

/// Stops it for the branch of this folder, or lets it begin again with all tries.
#[tauri::command(async)]
pub fn ci_return_stop(lock: State<lock::Lock>, ci: State<CiReturn>, path: String, stop: bool) -> Result<(), String> {
    unlocked(&lock)?;
    let (project, branch) = place(&path);
    ci.0.stop(&project, &branch.ok_or(tr!("Ten folder nie jest na żadnej gałęzi.", "This folder is on no branch."))?, stop)
}
