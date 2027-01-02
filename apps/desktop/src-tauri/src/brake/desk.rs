//! What a running Desk does for the brake: it says that it runs, notes whose the repositories are, and puts what was
//! refused on the list of the owner.

use super::Hit;
use super::hook::{self, Stopped};
use crate::inbox::{self, Entry};
use crate::owner_events::{self, What};
use crate::{evening, remote};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Manager, Runtime};

const BEAT: Duration = Duration::from_secs(3);
static APP: OnceLock<AppHandle> = OnceLock::new();

/// After "Done for today" nobody is asked.
pub fn is_quiet() -> bool {
    APP.get().is_some_and(evening::is_silent)
}

pub fn start(app: &AppHandle, support: &Path, saved: &crate::layout::Layout) {
    let _ = APP.set(app.clone());
    let runtime = crate::env::runtime_dir(support);
    hook::open(&runtime, false);
    let (app, extra) = (app.clone(), saved.extra_folders.iter().map(PathBuf::from).collect());
    std::thread::spawn(move || {
        // Only once: later an agent could have cloned a foreign repository. A new project is noted when it gets a session.
        if !hook::has_owners(&runtime) {
            let home = crate::env::home();
            let known = crate::discovery::discover(&crate::discovery::DiscoverOptions { claude_projects_dir: home.join(".claude/projects"), home, max_depth: 3, extra });
            hook::remember(&runtime, &known.into_iter().map(|p| PathBuf::from(p.path)).collect::<Vec<_>>());
        }
        loop {
            let quiet = is_quiet();
            hook::open(&runtime, quiet);
            // A card that already hung would hold its agent until the morning.
            if quiet && let Some(chats) = app.try_state::<crate::chat::Chats>() {
                chats.refuse_braked();
            }
            // The list is made a little later than this starts.
            if app.try_state::<inbox::Inbox>().is_some() {
                hook::take_stopped(&runtime).iter().for_each(|stopped| left_undone(&app, stopped));
            }
            crate::conflicts::drain_pending_notices(&app, &runtime);
            std::thread::sleep(BEAT);
        }
    });
}

fn left_undone<R: Runtime>(app: &AppHandle<R>, stopped: &Stopped) {
    for hit in &stopped.hits {
        let mut entry = entry(stopped, hit);
        inbox::about(&mut entry, owner_events::tile_of(app, &stopped.chat).as_ref(), &inbox::layout_now(app));
        if let Some(bot) = stopped.chat.strip_prefix("bot:")
            && let Some(bots) = app.try_state::<crate::automations::AppAutomations>()
            && let Some(bot) = bots.0.list().into_iter().find(|b| b.id == bot)
        {
            (entry.name, entry.agent) = (bot.spec.name, bot.spec.agent);
        }
        inbox::left_undone(app, entry, !evening::is_silent(app));
    }
}

fn entry(stopped: &Stopped, hit: &Hit) -> Entry {
    /// Two may come within one second.
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let at = remote::now();
    // Nobody can open a step of a workflow, so there it is only something to read.
    let step = stopped.chat.is_empty();
    let (chat, what) = if step { ("brake:", What::Finished) } else { (stopped.chat.as_str(), What::Approval) };
    let mut entry = Entry::new(format!("{at}:{}", NEXT.fetch_add(1, Ordering::Relaxed)), chat.into(), what, at);
    if step {
        entry.name = tr!("Krok workflow", "A step of a workflow").into();
    }
    entry.project = stopped.cwd.clone();
    entry.text = tr!(format!("Nie zrobione, czeka na Twoją zgodę. {}", hit.line()), format!("Not done, waits for your approval. {}", hit.line()));
    entry
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::brake::Kind;

    #[test]
    fn a_refused_thing_names_its_target_and_the_conversation_to_open() {
        let hit = Hit { kind: Kind::Publish, what: "A release".into(), target: "me/app v1".into(), named: vec![], rule_id: None, rule_name: None };
        let of = |chat: &str| entry(&Stopped { hits: vec![], chat: chat.into(), conversation: String::new(), cwd: "/app".into() }, &hit);
        let waits = of("app-1");
        assert!(waits.waits() && waits.text.ends_with("A release: me/app v1") && waits.chat == "app-1" && waits.project == "/app");
        assert!(!waits.may_allow(), "it is answered in the conversation");
        assert!(!of("").waits() && !of("").name.is_empty(), "nothing to open, so nothing that would wait for ever");
    }
}
