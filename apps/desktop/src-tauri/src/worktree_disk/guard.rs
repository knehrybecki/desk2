//! Watches the disk of the worktrees. When it goes away, the sessions on it stop before
//! they run into errors; when it is back, they go on in the same tiles, and the work that
//! waited for it starts.
use super::{Disks, Held, Known, Paused, Task, View, current, is_away};
use crate::flow::host::AppFlows;
use crate::flow::run::{Event, RunState};
use crate::owner_events::{What, Word};
use crate::{App, accounts, agents, backend, chat, layout, lock, phone_host, tiles, tmux};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

pub const EVENT: &str = "worktree-disk://state";
/// Known to `src/lib/childReports.ts`: written by Desk, not by the owner.
const HEADER_PL: &str = "[Desk: automatyczna wiadomość o dysku, nie od właściciela]";
const HEADER_EN: &str = "[Desk: an automatic message about the disk, not from the owner]";

/// The disk that the owner is letting go now: nothing on it starts again.
static LEAVING: Mutex<Option<String>> = Mutex::new(None);

fn leaving() -> std::sync::MutexGuard<'static, Option<String>> {
    LEAVING.lock().unwrap_or_else(|e| e.into_inner())
}

/// Starts looking, once everything it may stop and start is there.
pub fn watch(app: &AppHandle) {
    let Some(disks) = current() else { return };
    let app = app.clone();
    let asked = app.clone();
    disks.ask_lock(move || asked.state::<lock::Lock>().is_locked());
    let work = move || {
        let mut shown: Option<ViewKey> = None;
        let mut idle_streak = 0u32;
        loop {
            let look = std::panic::AssertUnwindSafe(|| tick(&app, &disks));
            if std::panic::catch_unwind(look).is_err() {
                eprintln!("worktree disk: a look panicked");
            }
            let view = disks.view(&crate::env::home());
            let now = ViewKey::from(&view);
            let changed = shown.as_ref() != Some(&now);
            if changed {
                shown = Some(now);
                let _ = app.emit_to("main", EVENT, view.clone());
            }
            let active = changed
                || !view.tasks.is_empty()
                || !view.paused.is_empty()
                || view.chosen.as_ref().is_some_and(|c| !c.present)
                || leaving().is_some();
            if active {
                idle_streak = 0;
                std::thread::sleep(Duration::from_secs(1));
            } else {
                idle_streak = idle_streak.saturating_add(1);
                std::thread::sleep(if idle_streak > 5 { Duration::from_secs(3) } else { Duration::from_secs(1) });
            }
        }
    };
    if let Err(e) = std::thread::Builder::new().name("worktree-disk".into()).spawn(work) {
        eprintln!("worktree disk: no thread: {e}");
    }
}

/// Typed change-detection key (avoids allocating & serializing JSON on every tick).
#[derive(PartialEq, Eq)]
struct ViewKey {
    chosen: Option<(String, String, bool, bool)>,
    mac_low: bool,
    tasks: Vec<Task>,
    paused: Vec<Paused>,
    disks: Vec<super::Disk>,
    locked: bool,
}

impl From<&View> for ViewKey {
    fn from(v: &View) -> Self {
        Self {
            chosen: v.chosen.as_ref().map(|c| (c.id.clone(), c.mount.clone(), c.present, c.space.low)),
            mac_low: v.mac.low,
            tasks: v.tasks.clone(),
            paused: v.paused.clone(),
            disks: v.disks.clone(),
            locked: v.locked,
        }
    }
}

pub fn tell(app: &AppHandle, disks: &Disks) {
    let _ = app.emit_to("main", EVENT, disks.view(&crate::env::home()));
}

fn tick(app: &AppHandle, disks: &Arc<Disks>) {
    disks.look_again();
    disks.follow_moved();
    for k in disks.known() {
        if disks.away(&k.mount).is_some() {
            if leaving().as_deref() == Some(&k.id) {
                *leaving() = None;
            }
            stop(app, disks, &k, true);
        } else if !disks.locked() && leaving().as_deref() != Some(&k.id) {
            go_on(app, disks, &k);
        }
    }
    if !disks.locked() {
        disks.serve(|t| make(app, t), |t, path| hand_over(app, t, path));
    }
}

// ── The disk went away ──────────────────────────────────────────────────────

fn on(k: &Known, path: &str) -> bool {
    Path::new(path).starts_with(&k.mount)
}

/// Sessions of Desk that work on the disk, those with a chat of their own too.
fn sessions_on(app: &AppHandle, k: &Known) -> Vec<tiles::Tile> {
    app.state::<App>().tiles(&app.state::<chat::Chats>()).into_iter().filter(|t| on(k, &t.info.path)).collect()
}

fn stop(app: &AppHandle, disks: &Disks, k: &Known, lost: bool) {
    let desk = app.state::<App>();
    let new: Vec<tiles::Tile> = sessions_on(app, k).into_iter().filter(|t| !disks.is_paused(&t.info.slug)).collect();
    if !new.is_empty() {
        let list: Vec<Paused> = new.iter().map(|t| describe(app, t, k)).collect();
        // Written down before anything stops: whoever looks at a session from now on
        // knows that it is not closed and did not fail.
        if let Err(e) = disks.pause(&list) {
            eprintln!("worktree disk: {e}");
        }
        hold_runs(app, disks, k);
        tell(app, disks);
        // The window lets go of its chats first, so that none of them reports an error.
        std::thread::sleep(Duration::from_millis(700));
        let chats = app.state::<chat::Chats>();
        for p in &list {
            for id in chat_ids(&p.slug) {
                chats.close(&id);
            }
            if let Some(tmux) = desk.sessions.active_tmux()
                && tmux.has_session(&p.slug)
                && let Err(e) = tmux.sleep(&p.slug, &reason(&k.name))
            {
                eprintln!("worktree disk: {} was not stopped: {e}", p.slug);
            }
        }
        report(app, k, &list, lost);
    } else {
        hold_runs(app, disks, k);
    }
}

/// The chat of a tile (`tileChatId` in the window) and the one that goes on with its terminal.
fn chat_ids(slug: &str) -> [String; 2] {
    [format!("seschat:{slug}"), format!("tile:{slug}")]
}

fn reason(disk: &str) -> String {
    tr!(format!("Wstrzymane: dysk „{disk}” jest odłączony. Sesja ruszy sama, gdy go podłączysz."), format!("Paused: the disk \"{disk}\" is not plugged in. The session goes on by itself once it is."))
}

/// What is needed to start the session again where it stopped.
fn describe(app: &AppHandle, tile: &tiles::Tile, k: &Known) -> Paused {
    let desk = app.state::<App>();
    let (info, chats) = (&tile.info, app.state::<chat::Chats>());
    let (mut resume, mut started) = (tiles::terminal_id(&desk.hooks.state_dir, info), String::new());
    if let Some(tmux) = desk.sessions.active_tmux() {
        started = tmux.started_with(&info.slug);
        if info.agent == "codex"
            && let Some(pid) = tmux.pane_pid(&info.slug)
        {
            resume = crate::restore::codex_thread(&crate::restore::open_files(pid)).or(resume);
        }
    }
    let hook = crate::hooks::read_state(&desk.hooks.state_dir.join(format!("{}.json", info.slug)));
    let in_terminal = hook.is_some_and(|h| h.state == crate::hooks::State::Working);
    let in_chat = chat_ids(&info.slug).iter().any(|id| chats.has_running_turn(id));
    Paused {
        slug: info.slug.clone(),
        path: info.path.clone(),
        moved_from: None,
        agent: info.agent.clone(),
        instance: info.instance,
        account: info.account.clone(),
        resume,
        model: argument(&started, "--model="),
        effort: argument(&started, "--effort=").or_else(|| argument(&started, "model_reasoning_effort=")),
        busy: in_terminal || in_chat,
        chat: in_chat,
        disk: k.id.clone(),
    }
}

/// The value of an option in the command a session was started with.
fn argument(command: &str, name: &str) -> Option<String> {
    let rest = &command[command.find(name)? + name.len()..];
    let value: String = rest.trim_start_matches(['"', '\\']).chars().take_while(|c| c.is_ascii_alphanumeric() || "-_./:[]".contains(*c)).collect();
    (!value.is_empty()).then_some(value)
}

/// Runs that work on the disk stand still until it is back.
fn hold_runs(app: &AppHandle, disks: &Disks, k: &Known) {
    let hold = |flow, id: &str| {
        if let Err(e) = disks.hold(Held { flow, id: id.into(), disk: k.id.clone() }) {
            eprintln!("worktree disk: {e}");
        }
    };
    if let Some(orch) = app.try_state::<crate::orchestrator::AppOrchestrator>() {
        // A step that waits for a new worktree stands still already, and is on the list.
        let waits = |id: &str| disks.tasks().iter().any(|t| t.run() == id);
        for (id, paths) in orch.0.at_work_in_worktrees() {
            if paths.iter().any(|p| p.starts_with(&k.mount)) && !waits(&id) && orch.0.pause(&id).is_ok() {
                hold(false, &id);
            }
        }
    }
    let Some(flows) = app.try_state::<AppFlows>() else { return };
    for run in flows.0.runs() {
        if !run.active() || !run.copies.values().any(|c| c.path.as_deref().is_some_and(|p| on(k, p))) {
            continue;
        }
        let ours = match run.state {
            RunState::Running => flows.0.event(&run.id, Event::Pause).is_ok(),
            // It noticed the missing disk before this did, and stopped on its own.
            _ => run.has_unsaved(),
        };
        if ours {
            hold(true, &run.id);
        }
    }
}

/// A run could not make its copy of the code: it goes on when the disk is back.
pub fn flow_waits(project: &Path, run: &str, copy: &str, error: &str) {
    let (true, Some(disks)) = (is_away(error), current()) else { return };
    let Some(k) = disks.chosen() else { return };
    let rel = format!("{run}/{copy}");
    if !disks.tasks().iter().any(|t| t.rel == rel) {
        let _ = disks.wait(Task::step(project, &rel, &crate::orchestrator::node_branch(run, copy)));
    }
    if let Err(e) = disks.hold(Held { flow: true, id: run.into(), disk: k.id }) {
        eprintln!("worktree disk: {e}");
    }
}

/// One message for each session that gave work to those that stopped, and one for the owner.
fn report(app: &AppHandle, k: &Known, list: &[Paused], lost: bool) {
    let state = app.state::<App>().hooks.state_dir.clone();
    let mut by_lead: BTreeMap<String, Vec<&Paused>> = BTreeMap::new();
    for p in list {
        if let Some(lead) = tiles::parent_of(&state, &p.slug) {
            by_lead.entry(lead).or_default().push(p);
        }
    }
    for (lead, children) in by_lead {
        let (app, text) = (app.clone(), lead_message(&k.name, &children));
        // The window may take its time to answer, and the other sessions must not wait.
        std::thread::spawn(move || {
            if let Err(e) = phone_host::assign(&app, &lead, &text) {
                eprintln!("worktree disk: {lead} was not told: {e}");
            }
        });
    }
    if lost {
        let n = list.len();
        notify(app, &disk_chat(k), &tr!(format!("Dysk „{}” jest odłączony", k.name), format!("The disk \"{}\" is not plugged in", k.name)),
            &tr!(format!("Wstrzymane sesje: {n}. Ruszą same, gdy go podłączysz."), format!("Paused sessions: {n}. They go on by themselves once you plug it in.")));
    }
}

fn lead_message(disk: &str, children: &[&Paused]) -> String {
    let slugs = children.iter().map(|p| p.slug.as_str()).collect::<Vec<_>>().join(", ");
    tr!(
        format!("{HEADER_PL}\nDysk „{disk}” jest odłączony, więc te podsesje stoją: {slugs}. Nic nie zginęło: rozmowy zostają, a po podłączeniu dysku podsesje same ruszą i najpierw sprawdzą stan plików. Nie zlecaj ich pracy nikomu innemu, nie zamykaj ich i nie usuwaj ich worktree. Napisz właścicielowi jednym zdaniem, co czeka na dysk, i zajmij się resztą."),
        format!("{HEADER_EN}\nThe disk \"{disk}\" is not plugged in, so these sessions of yours stand still: {slugs}. Nothing is lost: the conversations stay, and once the disk is back they go on by themselves and first check the state of the files. Do not give their work to anybody else, do not close them and do not remove their worktrees. Tell the owner in one sentence what waits for the disk, and go on with the rest.")
    )
}

/// The place of a disk in the list of the owner.
fn disk_chat(k: &Known) -> String {
    format!("disk:{}", k.id)
}

/// The work stands. A click opens the session, or all of them.
fn notify(app: &AppHandle, chat: &str, title: &str, body: &str) {
    let word = Word { chat, what: What::Failed, title, body, project: "" };
    crate::owner_events::show(app, word, layout::load(&app.state::<App>().layout_path).notifications);
}

// ── The disk is back ────────────────────────────────────────────────────────

fn go_on(app: &AppHandle, disks: &Disks, k: &Known) {
    let list: Vec<Paused> = disks.paused().into_iter().filter(|p| p.disk == k.id).collect();
    if !list.is_empty() {
        let live: BTreeSet<String> = app.state::<App>().tiles(&app.state::<chat::Chats>()).into_iter().map(|t| t.info.slug).collect();
        for p in list.iter().filter(|p| live.contains(&p.slug)) {
            if let Err(e) = lock::Permit::Unlocked.check(&app.state::<lock::Lock>()).and_then(|()| wake(app, k, p)) {
                if disks.locked() {
                    // Locked meanwhile: all of them stay paused until the owner is back.
                    return;
                }
                eprintln!("worktree disk: {} did not start again: {e}", p.slug);
                notify(app, &p.slug, &p.slug, &tr!(format!("Sesja nie ruszyła po powrocie dysku: {e}"), format!("The session did not start after the disk came back: {e}")));
            }
        }
        // Also the ones closed meanwhile, and the ones that would only fail again.
        if let Err(e) = disks.unpause(&list.iter().map(|p| p.slug.clone()).collect::<Vec<_>>()) {
            eprintln!("worktree disk: {e}");
        }
        tell(app, disks);
        for p in list.into_iter().filter(|p| p.busy && live.contains(&p.slug) && (p.chat || !takes_words(p))) {
            let (app, text) = (app.clone(), continue_message(k, &p));
            std::thread::spawn(move || {
                // Locked just now: it is told once the owner is back.
                while current().is_some_and(|d| d.locked()) {
                    std::thread::sleep(Duration::from_secs(1));
                }
                if let Err(e) = phone_host::assign(&app, &p.slug, &text) {
                    eprintln!("worktree disk: {} was not told to go on: {e}", p.slug);
                }
            });
        }
    }
    if !disks.locked() {
        resume_runs(app, disks.release(&k.id));
        crate::inbox::works(app, &disk_chat(k));
    }
}

pub fn resume_runs(app: &AppHandle, runs: Vec<Held>) {
    for held in runs {
        let again = if held.flow {
            app.try_state::<AppFlows>().map(|f| f.0.event(&held.id, Event::Resume))
        } else {
            app.try_state::<crate::orchestrator::AppOrchestrator>().map(|o| o.0.run(&held.id))
        };
        if let Some(Err(e)) = again {
            eprintln!("worktree disk: the run {} was not resumed: {e}", held.id);
        }
    }
}

/// These get their first words as an argument, so that they cannot be lost while they start.
fn takes_words(p: &Paused) -> bool {
    matches!(p.agent.as_str(), "claude" | "codex") && p.resume.is_some()
}

fn continue_message(k: &Known, p: &Paused) -> String {
    let (disk, path) = (&k.name, &p.path);
    let moved = p.moved_from.is_some();
    let place = if !moved { String::new() } else { tr!(format!(" Teraz ma inną ścieżkę i Twój folder to {path}."), format!(" It has another path now, and your folder is {path}.")) };
    tr!(
        format!("{HEADER_PL}\nDysk „{disk}” był odłączony i ta sesja stała. Jest znów podłączony.{place} Najpierw sprawdź stan plików (git status, git diff) i to, czy ostatnia zmiana zapisała się w całości. Potem dokończ to, nad czym pracujesz."),
        format!("{HEADER_EN}\nThe disk \"{disk}\" was not plugged in and this session stood still. It is back.{place} First check the state of the files (git status, git diff) and whether your last change was written in full. Then finish what you were working on.")
    )
}

/// Starts the agent again in the same tile, on the same conversation.
fn wake(app: &AppHandle, k: &Known, p: &Paused) -> Result<(), String> {
    let desk = app.state::<App>();
    if !Path::new(&p.path).is_dir() {
        return Err(tr!(format!("na dysku nie ma już folderu {}", p.path), format!("the folder {} is no longer on the disk", p.path)));
    }
    if let Some(tile) = desk.owners().chats.get_mut(&p.slug) {
        tile.info.path.clone_from(&p.path);
    }
    if let Some(old) = &p.moved_from {
        // The chat of a tile may use another account than its terminal.
        for projects in claude_projects() {
            carry_conversations(&projects, Path::new(old), Path::new(&p.path))?;
        }
    }
    let Some(tmux) = desk.sessions.active_tmux() else { return Ok(()) };
    if !tmux.is_asleep(&p.slug) {
        return Ok(());
    }
    let info = tmux::SessionInfo { slug: p.slug.clone(), path: p.path.clone(), agent: p.agent.clone(), instance: p.instance, account: p.account.clone() };
    let Some(id) = p.resume.as_deref().filter(|_| takes_words(p)) else {
        // A shell, a command of the project, another agent: what ran there runs again.
        return tmux.wake(&p.slug, Path::new(&p.path), &[]);
    };
    let account = (!p.account.is_empty()).then_some(p.account.as_str());
    let env = accounts::env_for(&crate::env::support_dir(), &crate::env::home(), &p.agent, account)?;
    let command = agents::restore_command(&p.agent, Some(id))?.ok_or("no command")?;
    let command = agents::selected_command(&p.agent, &command, p.model.as_deref(), p.effort.as_deref()).unwrap_or(command);
    let words: Vec<String> = (p.busy && !p.chat).then(|| continue_message(k, p)).into_iter().collect();
    let depth = tiles::depth(&desk.hooks.state_dir, &p.slug);
    let layout = layout::load(&desk.layout_path);
    let swarm = app.try_state::<crate::flow::host::AppFlows>().is_some_and(|f| f.0.is_swarm_session(&p.slug));
    crate::start_terminal(app, &desk, &info, command, &words, &env, depth, layout.perm_for(&p.agent), swarm, swarm, lock::Permit::Unlocked, agents::Absent::Say)
}

/// Where each Claude account keeps its conversations.
fn claude_projects() -> BTreeSet<PathBuf> {
    let (support, home) = (crate::env::support_dir(), crate::env::home());
    let named = accounts::list(&support, &home).into_iter().filter(|a| a.agent == "claude").map(|a| PathBuf::from(a.dir));
    named.chain([home.join(".claude")]).map(|dir| dir.join("projects")).collect()
}

/// Claude keeps a conversation under the path of its folder: after the path changed, it
/// would not find it. The old copies stay, and nothing newer is replaced.
pub fn carry_conversations(projects: &Path, old: &Path, new: &Path) -> Result<(), String> {
    let (from, to) = (crate::conversations::folder(projects, old), crate::conversations::folder(projects, new));
    let Ok(files) = std::fs::read_dir(&from) else { return Ok(()) };
    let copy = |from: &Path, to: &Path| std::fs::create_dir_all(to.parent()?).and_then(|()| std::fs::copy(from, to)).err();
    for file in files.flatten().map(|f| f.path()).filter(|f| f.extension().is_some_and(|e| e == "jsonl") && f.is_file()) {
        let Some(target) = file.file_name().map(|n| to.join(n)) else { continue };
        if !target.exists()
            && let Some(e) = copy(&file, &target)
        {
            return Err(e.to_string());
        }
    }
    Ok(())
}

// ── Work that waited ────────────────────────────────────────────────────────

fn make(app: &AppHandle, task: &Task) -> Result<PathBuf, String> {
    let project = Path::new(&task.project);
    if task.kind == super::Kind::Agent {
        let (group, name) = task.rel.split_once('/').ok_or("invalid place of the worktree")?;
        return crate::make_session_worktree(app, project, group, name);
    }
    let workflows = app.state::<crate::orchestrator::AppOrchestrator>().0.workflows_snapshot();
    crate::orchestrator::create_worktree_for_branch_with_workflows(&task.project, &task.branch, task.base.as_deref(), &workflows).map(|w| w.path.into())
}

fn hand_over(app: &AppHandle, task: &Task, path: &Path) -> Result<(), String> {
    let path = path.display().to_string();
    let Some(asked) = &task.by else {
        let agent = task.agent.clone().unwrap_or_else(|| "shell".into());
        return phone_host::start_in(app, path, agent, task.text.clone(), None).map(drop);
    };
    let there = app.state::<App>().tiles(&app.state::<chat::Chats>()).iter().any(|t| t.info.slug == *asked);
    if !there {
        return Err(tr!("Worktree jest gotowe, ale sesja, która o nie prosiła, jest już zamknięta.", "The worktree is ready, but the session that asked for it is closed.").into());
    }
    let (branch, project) = (&task.branch, &task.project);
    let text = tr!(
        format!("{HEADER_PL}\nWorktree, na które czekasz, jest gotowe: {path} (gałąź {branch}, projekt {project}). Dokończ teraz to, do czego było potrzebne, zgodnie z wcześniejszym poleceniem właściciela."),
        format!("{HEADER_EN}\nThe worktree you are waiting for is ready: {path} (branch {branch}, project {project}). Now finish what you needed it for, as the owner asked earlier.")
    );
    phone_host::assign(app, asked, &text).map(drop)
}

// ── Letting the disk go ─────────────────────────────────────────────────────

/// Who works on the disk now.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Users {
    pub sessions: Vec<String>,
    /// Other programs, as `name (pid)`.
    pub programs: Vec<String>,
}

pub fn users(app: &AppHandle, k: &Known) -> Users {
    let disks = current();
    let paused = |slug: &str| disks.as_ref().is_some_and(|d| d.is_paused(slug));
    let sessions: Vec<String> = sessions_on(app, k).into_iter().map(|t| t.info.slug).filter(|s| !paused(s)).collect();
    // What the sessions started themselves stops with them.
    let ps = crate::within::output(crate::background::command("ps").args(["-axo", "pid=,ppid="]), Duration::from_secs(10)).map(|o| o.stdout).unwrap_or_default();
    let ps = String::from_utf8_lossy(&ps);
    let mut own: Vec<u32> = vec![std::process::id()];
    let started = app.state::<App>().sessions.pids().into_iter().filter(|(slug, _)| sessions.contains(slug)).map(|(_, pid)| pid);
    let chats = app.state::<chat::Chats>().pids().into_iter().filter(|(id, _)| sessions.iter().any(|s| chat_ids(s).contains(id))).map(|(_, pid)| pid);
    for pid in started.chain(chats) {
        own.extend(crate::restore::descendants(&ps, pid));
    }
    Users { programs: programs_on(&k.mount).into_iter().filter(|(pid, _)| !own.contains(pid)).map(|(pid, name)| format!("{name} ({pid})")).collect(), sessions }
}

/// Programs with an open file or their folder on the disk mounted there.
pub fn programs_on(mount: &Path) -> Vec<(u32, String)> {
    let out = crate::within::output(crate::background::command("lsof").args(["-w", "-F", "pc", "+f", "--"]).arg(mount), Duration::from_secs(20));
    parse_lsof(&out.map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default())
}

fn parse_lsof(text: &str) -> Vec<(u32, String)> {
    let mut all: Vec<(u32, String)> = Vec::new();
    for line in text.lines() {
        match line.split_at_checked(1) {
            Some(("p", pid)) => all.extend(pid.parse().ok().map(|pid| (pid, String::new()))),
            Some(("c", name)) => {
                if let Some(last) = all.last_mut() {
                    last.1 = name.into();
                }
            }
            _ => {}
        }
    }
    all
}

/// Stops the sessions on the disk, if the owner agreed to it, and lets the disk go.
/// Nothing is ever forced: a program that uses the disk keeps it.
pub fn eject(app: &AppHandle, disks: &Disks, k: &Known, stop_sessions: bool) -> Result<(), String> {
    let mount = disks.mounted(&k.id).ok_or_else(|| tr!("Ten dysk nie jest podłączony.", "This disk is not plugged in.").to_string())?;
    let now = users(app, k);
    if !now.sessions.is_empty() && !stop_sessions {
        return Err(in_use(&now));
    }
    *leaving() = Some(k.id.clone());
    if !now.sessions.is_empty() {
        stop(app, disks, k, false);
    }
    let left = users(app, k);
    let done = if left == Users::default() { super::volumes::eject(&mount) } else { Err(in_use(&left)) };
    disks.look_again();
    if done.is_err() {
        // The sessions start again with the next look.
        *leaving() = None;
    }
    done
}

fn in_use(u: &Users) -> String {
    let list = u.sessions.iter().chain(&u.programs).cloned().collect::<Vec<_>>().join(", ");
    tr!(format!("Dysku nie wysunięto, bo korzystają z niego: {list}."), format!("The disk was not ejected, because it is in use by: {list}."))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_model_and_effort_of_a_session_are_read_from_its_command() {
        let claude = r#""/bin/zsh -lc \"claude '--model=claude-opus-5-6[1m]' --effort=high --settings /a\"""#;
        assert_eq!(argument(claude, "--model=").as_deref(), Some("claude-opus-5-6[1m]"));
        assert_eq!(argument(claude, "--effort=").as_deref(), Some("high"));
        let codex = r#"codex '--model=gpt-6.3' -c 'model_reasoning_effort=\"xhigh\"'"#;
        assert_eq!(argument(codex, "model_reasoning_effort=").as_deref(), Some("xhigh"));
        assert_eq!(argument("claude", "--model="), None);
    }

    #[test]
    fn programs_are_read_from_lsof() {
        assert_eq!(parse_lsof("p12\ncnode\nfcwd\np40\ncmds\n"), [(12, "node".to_string()), (40, "mds".into())]);
        assert!(parse_lsof("").is_empty());
    }

    #[test]
    fn messages_are_marked_as_not_the_owners() {
        let k = Known { name: "agents".into(), ..Known::default() };
        let mut p = Paused { slug: "a-1".into(), path: "/Volumes/agents 1/x".into(), moved_from: None, agent: "claude".into(), instance: 0, account: String::new(), resume: None, model: None, effort: None, busy: true, chat: false, disk: "A".into() };
        let text = continue_message(&k, &p);
        assert!(text.starts_with("[Desk:") && text.contains("git status") && !text.contains(&p.path));
        p.moved_from = Some("/Volumes/agents/x".into());
        assert!(continue_message(&k, &p).contains("/Volumes/agents 1/x"));
        assert!(lead_message("agents", &[&p]).contains("a-1"));
    }

    #[test]
    fn a_conversation_follows_its_folder_to_the_new_path() {
        let dir = tempfile::tempdir().unwrap();
        let (old, new, id) = (Path::new("/Volumes/agents/x"), Path::new("/Volumes/agents 1/x"), "0b8f3c1e-1111-4222-8333-444455556666");
        let from = crate::conversations::folder(dir.path(), old);
        std::fs::create_dir_all(&from).unwrap();
        std::fs::write(from.join(format!("{id}.jsonl")), "raz\n").unwrap();
        carry_conversations(dir.path(), old, new).unwrap();
        let to = crate::conversations::folder(dir.path(), new).join(format!("{id}.jsonl"));
        assert_eq!(std::fs::read_to_string(&to).unwrap(), "raz\n");
        // What was written there since is never replaced.
        std::fs::write(&to, "raz\ndwa\n").unwrap();
        carry_conversations(dir.path(), old, new).unwrap();
        assert_eq!(std::fs::read_to_string(&to).unwrap(), "raz\ndwa\n");
        // A folder without conversations is not an error.
        carry_conversations(dir.path(), Path::new("/Volumes/agents/y"), new).unwrap();
    }
}
