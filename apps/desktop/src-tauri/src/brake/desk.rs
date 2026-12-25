//! What a running Desk does for the brake: it says that it runs, and notes whose the repositories are.

use super::hook;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::AppHandle;

const BEAT: Duration = Duration::from_secs(3);

pub fn start(app: &AppHandle, support: &Path, saved: &crate::layout::Layout) {
    let runtime = crate::env::runtime_dir(support);
    hook::open(&runtime, false);
    let (app, extra) = (app.clone(), saved.extra_folders.iter().map(PathBuf::from).collect());
    std::thread::spawn(move || {
        let home = crate::env::home();
        let known = crate::discovery::discover(&crate::discovery::DiscoverOptions { claude_projects_dir: home.join(".claude/projects"), home, max_depth: 3, extra });
        hook::remember(&runtime, &known.into_iter().map(|p| PathBuf::from(p.path)).collect::<Vec<_>>());
        loop {
            hook::open(&runtime, crate::evening::is_silent(&app));
            std::thread::sleep(BEAT);
        }
    });
}
