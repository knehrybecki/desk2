//! An update or restart ends Desk, and the agents of its headless chats end with it, in the middle of their answers.
//! The page continuously checkpoints working/queued conversations and also writes a final snapshot on quit/update
//! (`updateResume.ts`), so the next launch resumes every interrupted agent once while leaving idle chats alone.

use crate::chat::{Chats, unlocked};
use crate::inbox::{self, Entry};
use crate::owner_events::What;
use crate::{accounts, env, lock, remote};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};

/// The page is asked to write its conversations down.
const LEAVING: &str = "update://leaving";
/// A page that hangs does not hold the update up.
const WAIT: Duration = Duration::from_secs(5);
/// Shorter grace window for an ordinary quit so closing Desk stays snappy.
const QUIT_WAIT: Duration = Duration::from_secs(2);

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Plan {
    /// The version that was being installed (or the running version on an ordinary restart).
    version: String,
    /// `"update"` or `"restart"` (absent in older files -> treated as `"update"`).
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<String>,
    /// The process that wrote it: the plan is for the next one.
    pid: u32,
    /// The page's own records, each with a `chatId`.
    items: Vec<Value>,
    /// Conversations that stood, with the reason, for the notice.
    left: Vec<Value>,
    /// Leads that stood: they hear that the addresses of their sessions have changed.
    leads: Vec<String>,
}

fn id_of(item: &Value) -> &str {
    item["chatId"].as_str().unwrap_or_default()
}

/// One file, and one writer at a time.
pub struct Store {
    path: PathBuf,
    lock: Mutex<()>,
}

impl Store {
    pub fn new(support: &Path) -> Self {
        Self { path: support.join("resume-after-update.json"), lock: Mutex::new(()) }
    }

    fn read(&self) -> Option<Plan> {
        serde_json::from_slice(&std::fs::read(&self.path).ok()?).ok()
    }

    fn write(&self, plan: &Plan) -> Result<(), String> {
        accounts::write_atomic(&self.path, &serde_json::to_vec(plan).map_err(|e| e.to_string())?)
    }

    /// What an earlier update left undone (Desk stayed locked) is not lost.
    fn save(&self, mut plan: Plan) -> Result<(), String> {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(old) = self.read()
            && old.pid != plan.pid
        {
            for item in old.items {
                if !plan.items.iter().any(|i| id_of(i) == id_of(&item)) {
                    plan.items.push(item);
                }
            }
        }
        if plan.items.is_empty() && plan.left.is_empty() && plan.leads.is_empty() {
            if self.read().is_some_and(|old| old.pid == plan.pid) {
                let _ = std::fs::remove_file(&self.path);
            }
            return Ok(());
        }
        self.write(&plan)
    }

    /// Live crash-safe checkpoint for the current process. Never clobbers an unconsumed
    /// plan written by an earlier process, and clears its own file once nothing is active.
    fn checkpoint(&self, mut plan: Plan) -> Result<(), String> {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(old) = self.read()
            && old.pid != plan.pid
        {
            // Previous launch's plan has not been consumed yet; never overwrite it.
            return Ok(());
        }
        if plan.items.is_empty() && plan.left.is_empty() && plan.leads.is_empty() {
            let _ = std::fs::remove_file(&self.path);
            return Ok(());
        }
        if plan.reason.is_none() {
            plan.reason = Some("restart".into());
        }
        self.write(&plan)
    }

    /// Final fallback on `RunEvent::Exit` before `Chats::shutdown()`: ensures any still-running
    /// headless chat processes are recorded even if the window was already closed or killed.
    fn record_running_on_exit(&self, running: &[(String, Option<String>)], version: &str, pid: u32) -> Result<(), String> {
        if running.is_empty() {
            return Ok(());
        }
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let existing = self.read();
        if existing.as_ref().is_some_and(|old| old.pid != pid) {
            return Ok(());
        }
        let mut plan = existing.unwrap_or_else(|| Plan {
            version: version.into(),
            reason: Some("restart".into()),
            pid,
            ..Plan::default()
        });
        plan.version = version.into();
        plan.pid = pid;
        if plan.reason.is_none() {
            plan.reason = Some("restart".into());
        }
        for (chat, session) in running {
            match plan.items.iter_mut().find(|i| id_of(i) == chat) {
                Some(item) if item["sessionId"].is_null() => item["sessionId"] = json!(session),
                Some(_) => {}
                None => plan.items.push(json!({ "chatId": chat, "sessionId": session, "worked": true })),
            }
        }
        self.write(&plan)
    }

    /// Only for the Desk that the update started: a page that is loaded again has its agents still at work.
    fn plan(&self, pid: u32) -> Option<Plan> {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        self.read().filter(|p| p.pid != pid)
    }

    /// Takes a conversation out of the plan before its agent starts: whatever happens then, it is not started again.
    fn claim(&self, pid: u32, chat: &str) -> Result<Option<Value>, String> {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let Some(mut plan) = self.read().filter(|p| p.pid != pid) else { return Ok(None) };
        let Some(at) = plan.items.iter().position(|i| id_of(i) == chat) else { return Ok(None) };
        let item = plan.items.remove(at);
        // Read again only when Desk ended before it was through with the plan: the owner hears of this one too.
        plan.left.push(json!({ "chatId": chat, "title": item["meta"]["title"].as_str().unwrap_or_default(), "why": "crashed" }));
        self.write(&plan)?;
        Ok(Some(item))
    }

    fn done(&self, pid: u32) {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        if self.read().is_some_and(|p| p.pid != pid) {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

pub struct AfterUpdate {
    store: Store,
    /// The plan of the page, once it has come.
    said: Mutex<Option<Plan>>,
    came: Condvar,
}

impl Default for AfterUpdate {
    fn default() -> Self {
        Self { store: Store::new(&env::support_dir()), said: Mutex::default(), came: Condvar::new() }
    }
}

/// The page knows the settings and the queue, the core knows what runs and in which conversation.
fn completed(said: Option<Plan>, running: &[(String, Option<String>)], version: &str, pid: u32) -> Plan {
    let known = said.is_some();
    let mut plan = said.unwrap_or_default();
    (plan.version, plan.pid) = (version.into(), pid);
    for (chat, session) in running {
        match plan.items.iter_mut().find(|i| id_of(i) == chat) {
            Some(item) if item["sessionId"].is_null() => item["sessionId"] = json!(session),
            Some(_) => {}
            // A page that did not answer: its own record of the conversation has the settings.
            None if !known => plan.items.push(json!({ "chatId": chat, "sessionId": session, "worked": true })),
            None => {}
        }
    }
    plan
}

/// Called when the new version is in place and Desk is about to start again.
pub fn prepare(app: &AppHandle, version: &str) {
    let state = app.state::<AfterUpdate>();
    *state.said.lock().unwrap_or_else(|e| e.into_inner()) = None;
    let _ = app.emit_to("main", LEAVING, ());
    let said = state.came
        .wait_timeout_while(state.said.lock().unwrap_or_else(|e| e.into_inner()), WAIT, |said| said.is_none())
        .map(|(mut said, _)| said.take())
        .unwrap_or_default();
    let mut plan = completed(said, &app.state::<Chats>().running(), version, std::process::id());
    plan.reason = Some("update".into());
    if let Err(e) = state.store.save(plan) {
        eprintln!("update: the working conversations were not written down: {e}");
    }
}

/// Called on an ordinary Desk quit so every working or queued chat resumes on next launch.
pub fn prepare_restart(app: &AppHandle) {
    let state = app.state::<AfterUpdate>();
    *state.said.lock().unwrap_or_else(|e| e.into_inner()) = None;
    let _ = app.emit_to("main", LEAVING, ());
    let said = state.came
        .wait_timeout_while(state.said.lock().unwrap_or_else(|e| e.into_inner()), QUIT_WAIT, |said| said.is_none())
        .map(|(mut said, _)| said.take())
        .unwrap_or_default();
    let mut plan = completed(said, &app.state::<Chats>().running(), env!("CARGO_PKG_VERSION"), std::process::id());
    plan.reason = Some("restart".into());
    if let Err(e) = state.store.save(plan) {
        eprintln!("restart: the working conversations were not written down: {e}");
    }
}

/// Fallback invoked right before `Chats::shutdown()` in `RunEvent::Exit`.
pub fn record_running_on_exit(app: &AppHandle) {
    let Some(state) = app.try_state::<AfterUpdate>() else { return };
    let Some(chats) = app.try_state::<Chats>() else { return };
    if let Err(e) = state.store.record_running_on_exit(&chats.running(), env!("CARGO_PKG_VERSION"), std::process::id()) {
        eprintln!("restart: exit fallback failed: {e}");
    }
}

/// Also while Desk is locked: it only writes, and the update does not wait for the owner.
#[tauri::command(async)]
pub fn update_resume_save(state: State<AfterUpdate>, items: Vec<Value>, left: Vec<Value>, leads: Vec<String>) {
    *state.said.lock().unwrap_or_else(|e| e.into_inner()) = Some(Plan { items, left, leads, ..Plan::default() });
    state.came.notify_all();
}

/// Periodic / state-change checkpoint while Desk runs so crashes and unexpected restarts
/// resume every agent that was actively working or queued.
#[tauri::command(async)]
pub fn update_resume_checkpoint(
    state: State<AfterUpdate>,
    chats: State<Chats>,
    items: Vec<Value>,
    left: Vec<Value>,
    leads: Vec<String>,
) -> Result<(), String> {
    let said = Some(Plan { items, left, leads, ..Plan::default() });
    let mut plan = completed(said, &chats.running(), env!("CARGO_PKG_VERSION"), std::process::id());
    plan.reason = Some("restart".into());
    state.store.checkpoint(plan)
}

/// The conversations that the update or restart interrupted; null when nothing was interrupted.
#[tauri::command(async)]
pub fn update_resume_plan(lock: State<lock::Lock>, state: State<AfterUpdate>) -> Result<Option<Plan>, String> {
    unlocked(&lock)?;
    Ok(state.store.plan(std::process::id()))
}

#[tauri::command(async)]
pub fn update_resume_claim(lock: State<lock::Lock>, state: State<AfterUpdate>, chat_id: String) -> Result<Option<Value>, String> {
    unlocked(&lock)?;
    state.store.claim(std::process::id(), &chat_id)
}

/// All of them had their turn. `text`: what went on, what did not and why, for the list of notices.
#[tauri::command(async)]
pub fn update_resume_done(app: AppHandle, state: State<AfterUpdate>, version: String, text: String, reason: Option<String>) {
    state.store.done(std::process::id());
    if text.trim().is_empty() {
        return;
    }
    let at = remote::now();
    let is_restart = reason.as_deref() == Some("restart");
    let group = if is_restart { format!("restart:{at}") } else { format!("update:{version}") };
    let mut entry = Entry::new(format!("{group}:{at}"), group, What::Finished, at);
    entry.name = if is_restart {
        tr!("Po restarcie Deska", "After Desk restarted").into()
    } else {
        tr!(format!("Po aktualizacji do {version}"), format!("After the update to {version}"))
    };
    entry.text = text;
    inbox::add(&app, entry, false);
}

/// A development build cannot update in place. With `DESK_REHEARSE_UPDATE` set, a file with this name in its data folder
/// does all that follows an installation.
#[cfg(debug_assertions)]
pub fn rehearse(app: &AppHandle) {
    if !env::is_dev() || std::env::var_os("DESK_REHEARSE_UPDATE").is_none() {
        return;
    }
    let (app, file) = (app.clone(), env::support_dir().join("rehearse-update"));
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(300));
        if std::fs::remove_file(&file).is_ok() {
            crate::update::restart(&app, env!("CARGO_PKG_VERSION"));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plan(pid: u32, chats: &[&str]) -> Plan {
        Plan { version: "2.0.9".into(), pid, items: chats.iter().map(|c| json!({ "chatId": c, "sessionId": null })).collect(), ..Plan::default() }
    }
    fn chats(plan: Option<Plan>) -> Vec<String> {
        plan.map(|p| p.items.iter().map(|i| id_of(i).to_string()).collect()).unwrap_or_default()
    }

    #[test]
    fn each_conversation_goes_on_once_also_when_desk_falls_over_in_between() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::new(dir.path());
        assert_eq!(store.plan(2), None, "an ordinary start has no plan");
        store.save(plan(1, &["a", "b"])).unwrap();
        assert_eq!(chats(store.plan(2)), ["a", "b"]);
        assert_eq!(id_of(&store.claim(2, "a").unwrap().unwrap()), "a");
        assert_eq!(store.claim(2, "a").unwrap(), None);
        // Desk crashed with "a" and starts again.
        let store = Store::new(dir.path());
        assert_eq!(chats(store.plan(3)), ["b"]);
        assert_eq!(store.plan(3).unwrap().left, [json!({ "chatId": "a", "title": "", "why": "crashed" })]);
        assert!(store.claim(3, "b").unwrap().is_some());
        store.done(3);
        assert_eq!(store.plan(4), None);
        assert!(!store.path.exists());
    }

    #[test]
    fn the_desk_that_wrote_the_plan_does_not_run_it() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::new(dir.path());
        store.save(plan(1, &["a"])).unwrap();
        assert_eq!(store.plan(1), None);
        assert_eq!(store.claim(1, "a").unwrap(), None);
        store.done(1);
        assert_eq!(chats(store.plan(2)), ["a"]);
    }

    #[test]
    fn a_second_update_keeps_what_still_waits_and_an_empty_one_writes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::new(dir.path());
        store.save(plan(1, &[])).unwrap();
        assert!(!store.path.exists());
        store.save(plan(1, &["a", "b"])).unwrap();
        store.save(plan(2, &["b", "c"])).unwrap();
        assert_eq!(chats(store.plan(3)), ["b", "c", "a"]);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&store.path).unwrap().permissions().mode() & 0o777, 0o600, "it holds conversations");
        }
    }

    #[test]
    fn the_core_adds_the_conversation_and_stands_in_for_a_silent_page() {
        let running = [("a".to_string(), Some("s-a".to_string())), ("x".to_string(), None)];
        let full = completed(Some(plan(0, &["a"])), &running, "2.0.9", 7);
        assert_eq!((full.pid, full.version.as_str()), (7, "2.0.9"));
        assert_eq!(full.items, [json!({ "chatId": "a", "sessionId": "s-a" })], "the page knows that x is stopping");
        let alone = completed(None, &running, "2.0.9", 7);
        assert_eq!(alone.items[0], json!({ "chatId": "a", "sessionId": "s-a", "worked": true }));
        assert_eq!(alone.items.len(), 2);
    }

    #[test]
    fn checkpoint_preserves_running_work_clears_when_idle_and_never_clobbers_previous_pid() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::new(dir.path());
        // Live checkpoint from pid 10 writes active chat with reason = restart.
        store.checkpoint(plan(10, &["seschat:a"])).unwrap();
        let read = store.plan(11).unwrap();
        assert_eq!(chats(Some(read.clone())), ["seschat:a"]);
        assert_eq!(read.reason.as_deref(), Some("restart"));

        // While pid 10's unconsumed plan waits, pid 11's empty checkpoint must NOT wipe it.
        store.checkpoint(plan(11, &[])).unwrap();
        assert_eq!(chats(store.plan(11)), ["seschat:a"]);

        // Same pid going idle clears its own checkpoint file cleanly.
        store.checkpoint(plan(10, &[])).unwrap();
        assert!(!store.path.exists());
        assert_eq!(store.plan(11), None);
    }

    #[test]
    fn record_running_on_exit_merges_live_chats_without_dropping_checkpoint_metadata() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::new(dir.path());
        store.checkpoint(Plan {
            version: "2.0.11".into(),
            reason: Some("restart".into()),
            pid: 42,
            items: vec![json!({ "chatId": "seschat:a", "sessionId": null, "worked": true, "meta": { "title": "Praca A" } })],
            ..Plan::default()
        }).unwrap();
        store.record_running_on_exit(
            &[("seschat:a".into(), Some("sess-a".into())), ("chat-b".into(), Some("sess-b".into()))],
            "2.0.11",
            42,
        ).unwrap();
        let next = store.plan(43).unwrap();
        assert_eq!(next.reason.as_deref(), Some("restart"));
        assert_eq!(chats(Some(next.clone())), ["seschat:a", "chat-b"]);
        assert_eq!(next.items[0]["sessionId"], "sess-a");
        assert_eq!(next.items[0]["meta"]["title"], "Praca A");
        assert_eq!(next.items[1]["sessionId"], "sess-b");
    }
}
