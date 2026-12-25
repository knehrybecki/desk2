//! The real Desk behind the runs: agents in tmux sessions, code copies, and the
//! commands of the Workflow screen.
use super::def::{Definition, Role, Seat};
use super::prompt::has_no_tools;
use super::{brief, copies, limits};
use super::run::{BUSY, CopyRun, Event, Limit, Run, Turn, TurnState};
use super::runner::{AccountName, Flows, Host, Opened, chat_of};
use super::store::{FlowView, Store};
use super::tools;
use crate::mirror::turn::{Screen, Watch, screen, trust_key};
use crate::owner_events::{What, Word, flow_chat};
use crate::tmux::{ChatPane, Tmux};
use crate::{App, accounts, agents, layout, lock, tiles, unlocked};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};

pub const RUN_EVENT: &str = "flow://run";
pub const DRAFT_EVENT: &str = "flow://draft";
pub const PLAN_EVENT: &str = "flow://plan";
/// Lines of a session shown on the diagram.
const PEEK: usize = 14;

pub struct AppFlows(pub Arc<Flows>);

pub fn setup(app: &AppHandle, support: &Path) {
    let host = Arc::new(DeskHost { app: app.clone(), seen: Mutex::default() });
    let flows = Flows::new(host, Store::new(support.join("flows")));
    app.manage(AppFlows(flows.clone()));
    flows.watch();
}

struct Seen {
    watch: Watch,
    /// Desk may answer the question about trusting the folder. Not known yet for a
    /// session from before a restart of Desk.
    trusted: Option<bool>,
}

pub struct DeskHost {
    app: AppHandle,
    seen: Mutex<HashMap<String, Seen>>,
}

impl DeskHost {
    fn seen(&self) -> std::sync::MutexGuard<'_, HashMap<String, Seen>> {
        self.seen.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn layout(&self) -> layout::Layout {
        layout::load(&self.app.state::<App>().layout_path)
    }

    fn turn(&self, app: &App, tmux: &Tmux, slug: &str, now: i64) -> Turn {
        let gone = Turn { state: TurnState::Gone, mark: 0 };
        let mut seen = self.seen();
        if !seen.contains_key(slug) {
            // One failed look is not proof that the session is closed.
            let there = app.sessions.has(slug) || {
                std::thread::sleep(Duration::from_millis(200));
                app.sessions.has(slug)
            };
            if !there {
                return gone;
            }
        }
        let s = seen.entry(slug.into()).or_insert_with(|| Seen { watch: Watch::new(slug.into()), trusted: None });
        let turn = s.watch.poll(tmux, &crate::env::home(), &app.hooks.state_dir, now);
        if s.watch.asks_trust()
            && *s.trusted.get_or_insert_with(|| self.opened_trusted(slug))
            && let Some(pane) = s.watch.pane()
        {
            answer_trust(tmux, pane);
        }
        if turn.state == TurnState::Gone {
            seen.remove(slug);
        }
        turn
    }

    /// After a restart of Desk a session is not known before the first look at it.
    fn meet(&self, slug: &str) {
        if !self.seen().contains_key(slug) {
            self.turns(&[slug.to_string()]);
        }
    }

    /// Where, and on which account, a session of this run works.
    fn seat(&self, run: &Run, role: &Role) -> Result<OpensOn, String> {
        let (home, layout) = (crate::env::home(), self.layout());
        let agent = installed(&role.agent, &agents::list(&layout.agents))?;
        let account = account_of(agent, role.account.as_ref(), &run.project, &layout.project_accounts);
        let (_, env) = accounts::resolve_env(&crate::env::support_dir(), &home, agent, account.as_deref())?;
        Ok(OpensOn { agent, trusted: run.git && trusts(agent, &home, &env, Path::new(&run.project)), account })
    }

    /// The same question `open` asks, for a session it opened before Desk was closed.
    fn opened_trusted(&self, slug: &str) -> bool {
        let Some(flows) = self.app.try_state::<AppFlows>() else { return false };
        let of = |run: &Run| run.role_of(slug).and_then(|id| run.to_open(id));
        flows.0.runs().iter().find_map(|run| Some((run, of(run)?))).is_some_and(|(run, role)| self.seat(run, &role).is_ok_and(|s| s.trusted))
    }
}

struct OpensOn {
    agent: &'static str,
    account: Option<String>,
    /// The owner trusts the project, so its copy too.
    trusted: bool,
}

/// Which start of this computer it is.
fn boot() -> String {
    #[cfg(target_os = "macos")]
    let id = std::process::Command::new("/usr/sbin/sysctl").args(["-n", "kern.bootsessionuuid"]).output().ok().map(|o| String::from_utf8_lossy(&o.stdout).into_owned());
    #[cfg(target_os = "linux")]
    let id = std::fs::read_to_string("/proc/sys/kernel/random/boot_id").ok();
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    let id: Option<String> = None;
    id.unwrap_or_default().trim().to_string()
}

/// One key towards "yes"; the next look sees where it led.
fn answer_trust(tmux: &Tmux, pane: &ChatPane) {
    let Some(key) = tmux.chat_screen(pane).ok().and_then(|(_, s)| trust_key(&s)) else { return };
    let same = |_: &str, now: &str| if trust_key(now) == Some(key) { Ok(()) } else { Err("the screen has changed".into()) };
    if let Err(e) = tmux.answer_chat_permission(pane, key, same) {
        eprintln!("workflow: the trust question was not answered: {e}");
    }
}

impl Host for DeskHost {
    fn now_ms(&self) -> i64 {
        chrono::Utc::now().timestamp_millis()
    }

    fn boot(&self) -> String {
        boot()
    }

    fn can_run(&self, def: &Definition) -> Result<(), String> {
        let tmux = self.app.state::<App>().sessions.chat_tmux().is_ok();
        can_hand_in(def, self.app.state::<crate::mcp::AppMcp>().0.status().running, tmux)
    }

    fn planned(&self) {
        let _ = self.app.emit_to("main", PLAN_EVENT, ());
    }

    fn keep_awake(&self, on: bool) {
        self.app.state::<crate::AppCoffee>().0.hold(crate::coffee::Holder::Flow, on);
    }

    fn battery(&self) -> Option<u8> {
        crate::coffee::on_battery()
    }

    fn asks(&self, agent: &str) -> bool {
        let layout = self.layout();
        installed(agent, &agents::list(&layout.agents)).is_ok_and(|id| !matches!(layout.perm_for(id), "auto" | "yolo"))
    }

    fn heard(&self, slug: &str, text: &str) -> Option<bool> {
        self.meet(slug);
        self.seen().get(slug)?.watch.heard(text)
    }

    fn brief(&self, slug: &str, dir: &Path) -> String {
        self.meet(slug);
        let said = self.seen().get(slug).map(|s| s.watch.said().to_string()).unwrap_or_default();
        brief::describe(dir, &said)
    }

    /// Only from what the agents themselves wrote on this Mac: nobody is asked and no sign-in is read.
    fn limits(&self, run: &Run) -> BTreeMap<String, Limit> {
        let (support, home, layout) = (crate::env::support_dir(), crate::env::home(), self.layout());
        let app = self.app.state::<App>();
        let (sessions, all) = (app.sessions.list(), accounts::list(&support, &home));
        let now_s = u64::try_from(self.now_ms() / 1000).unwrap_or_default();
        let seats: BTreeMap<String, Seat> = run.def.roles.iter().flat_map(Role::seats).map(|s| (s.key(), s)).collect();
        let read = |seat: &Seat| {
            let wanted = account_of(&seat.agent, seat.account.as_ref(), &run.project, &layout.project_accounts);
            let account = all.iter().find(|a| a.agent == seat.agent && wanted.as_ref().map_or(a.is_default, |id| a.id == *id))?;
            match seat.agent.as_str() {
                "claude" => {
                    let own = |s: &&crate::tmux::SessionInfo| s.agent == "claude" && (s.account == account.id || s.account.is_empty() && account.is_default);
                    let slugs: Vec<String> = sessions.iter().filter(own).map(|s| s.slug.clone()).collect();
                    limits::claude(&app.hooks.state_dir, &slugs, now_s)
                }
                "codex" => {
                    let windows = crate::usage::usage_for_account("codex", Path::new(&account.dir), account.builtin, &app.hooks.state_dir, &home)?;
                    limits::worst(&windows, now_s)
                }
                _ => None,
            }
        };
        seats.iter().filter_map(|(key, seat)| Some((key.clone(), read(seat)?))).collect()
    }

    fn accounts(&self) -> Vec<AccountName> {
        let all = accounts::list(&crate::env::support_dir(), &crate::env::home());
        all.into_iter().map(|a| AccountName { agent: a.agent, id: a.id, name: a.name, is_default: a.is_default }).collect()
    }

    fn turns(&self, slugs: &[String]) -> BTreeMap<String, Turn> {
        let app = self.app.state::<App>();
        let Ok(tmux) = app.sessions.chat_tmux() else { return BTreeMap::new() };
        let now = self.now_ms();
        let here = |slug: &&String| {
            // Stopped with its disk: nothing to see, and it is not closed either.
            let paused = crate::worktree_disk::current().is_some_and(|d| d.is_paused(slug));
            if paused {
                self.seen().remove(*slug);
            }
            !paused
        };
        slugs.iter().filter(here).map(|s| (s.clone(), self.turn(&app, tmux, s, now))).collect()
    }

    fn open(&self, run: &Run, role: &Role) -> Result<Opened, String> {
        let OpensOn { agent, account, trusted } = self.seat(run, role)?;
        let project = Path::new(&run.project);
        let (dir, branch) = if run.git {
            let c = copies::make(project, &run.id, &role.copy).inspect_err(|e| crate::worktree_disk::guard::flow_waits(project, &run.id, &role.copy, e))?;
            (c.dir, Some(c.branch))
        } else {
            (project.to_path_buf(), None)
        };
        let path = dir.to_string_lossy().into_owned();
        let slug = open_new(&self.app, &path, agent, account, role.model.clone(), role.effort.clone(), &arguments(agent, trusted, &path), lock::Permit::OwnersRun)?;
        self.seen().insert(slug.clone(), Seen { watch: Watch::new(slug.clone()), trusted: Some(trusted) });
        Ok(Opened { slug, dir: path, branch })
    }

    fn send(&self, slug: &str, text: &str) -> Result<(), String> {
        let pane = self.seen().get(slug).and_then(|s| s.watch.pane().cloned());
        send(&self.app, pane, slug, text)?;
        // Whatever the agent wrote before this prompt is no answer to it.
        if let Some(s) = self.seen().get_mut(slug) {
            s.watch.sent();
        }
        Ok(())
    }

    fn interrupt(&self, slug: &str) {
        self.meet(slug);
        let pane = self.seen().get(slug).and_then(|s| s.watch.pane().cloned());
        let app = self.app.state::<App>();
        if let (Some(pane), Ok(tmux)) = (pane, app.sessions.chat_tmux())
            && let Err(e) = tmux.interrupt_chat(&pane)
        {
            eprintln!("workflow: {slug} was not interrupted: {e}");
        }
    }

    fn commit(&self, project: &Path, copy: &CopyRun, message: &str) -> Result<Option<String>, String> {
        let (Some(dir), Some(branch)) = (&copy.path, &copy.branch) else { return Ok(None) };
        copies::commit(project, Path::new(dir), branch, message)
    }

    fn set_aside(&self, project: &Path, copy: &CopyRun, branch: &str, message: &str) -> Result<Option<String>, String> {
        let (Some(dir), Some(own)) = (&copy.path, &copy.branch) else { return Ok(None) };
        copies::set_aside(project, Path::new(dir), own, branch, message)
    }

    fn drop_empty_copy(&self, run: &Run, copy: &str) {
        if run.git
            && let Err(e) = copies::drop_empty(Path::new(&run.project), &run.id, copy)
        {
            eprintln!("workflow {}: the copy {copy} stays: {e}", run.id);
        }
    }

    fn notify(&self, word: Word, quiet: bool) {
        crate::owner_events::show(&self.app, word, !quiet && self.layout().notifications);
    }

    fn changed(&self, run: &Run) {
        let _ = self.app.emit_to("main", RUN_EVENT, run);
        // It goes on or has ended: what it stood for waits for nobody.
        if !run.stands() {
            crate::inbox::works(&self.app, &chat_of(run));
        }
    }

    fn answer(&self, slug: &str) -> Option<String> {
        self.seen().get_mut(slug)?.watch.take_answer()
    }

    fn drafted(&self, card: &FlowView) {
        let name = card.def.as_ref().map_or(card.id.as_str(), |d| d.name.as_str());
        let _ = self.app.emit_to("main", DRAFT_EVENT, json!({ "project": card.project, "id": card.id, "name": name, "author": card.author }));
        // The app says it inside its window; the owner may be looking at another one.
        let elsewhere = crate::main_window(&self.app).is_none_or(|w| !w.is_focused().unwrap_or(true));
        let word = Word {
            chat: &flow_chat(Path::new(&card.project), &card.id, "draft"),
            what: What::Finished,
            title: name,
            body: tr!("Ten workflow czeka na Twoje sprawdzenie.", "This workflow is waiting for you to check it."),
            project: &card.project,
        };
        self.notify(word, !elsewhere);
    }
}

/// The account a session is opened on. The project may have one of its own, and a
/// copy of the project is another folder, so the project itself is asked.
fn account_of<'a>(agent: &str, named: Option<&String>, project: &str, own: impl IntoIterator<Item = (&'a String, &'a String)>) -> Option<String> {
    match agent {
        "antigravity" => None,
        "claude" => named.or_else(|| own.into_iter().find(|(p, _)| *p == project).map(|(_, a)| a)).cloned(),
        _ => named.cloned(),
    }
}

/// The agent as this Mac has it. Google's one is Antigravity where that is installed:
/// the older command signs in no private accounts any more.
fn installed(agent: &str, all: &[agents::AgentInfo]) -> Result<&'static str, String> {
    let names: &[&'static str] = match agent {
        "claude" => &["claude"],
        "codex" => &["codex"],
        "gemini" => &["antigravity", "gemini"],
        _ => &[],
    };
    names.iter().copied().find(|n| all.iter().any(|a| a.id == *n && a.installed)).ok_or_else(|| {
        tr!(format!("Agent „{agent}” nie jest zainstalowany na tym komputerze."), format!("The agent \"{agent}\" is not installed on this computer."))
    })
}

/// What an agent needs so that no question stops it at night.
fn arguments(agent: &str, trusted: bool, dir: &str) -> Vec<String> {
    match agent {
        "codex" => vec!["-c".into(), "check_for_update_on_startup=false".into()],
        // For this session only; nothing is written to its settings.
        "antigravity" if trusted => vec!["--settings".into(), json!({ "trustedWorkspaces": [dir] }).to_string()],
        _ => vec![],
    }
}

/// The same for a session that another one, working in `lead`, gives a task to: `dir` is `lead` itself or a
/// worktree of its repository, so what the owner said about the project counts for it too.
pub(crate) fn delegated_arguments(agent: &str, home: &Path, env: &[(String, String)], lead: &Path, dir: &str) -> Vec<String> {
    // Windows: paths as git gives them, without `\\?\`.
    let real = |p: &Path| p.canonicalize().map(crate::discovery::strip_verbatim_on_windows).unwrap_or_else(|_| p.into());
    let (from, to) = (real(lead), real(Path::new(dir)));
    let own = from == to || crate::orchestrator::verify_worktree_link(&from, &to).is_ok();
    arguments(agent, own && trusts(agent, home, env, lead), dir)
}

/// Has the owner told this agent, on this account, to trust the project? Codex
/// carries that over to copies by itself, so for it there is nothing to answer.
fn trusts(agent: &str, home: &Path, env: &[(String, String)], project: &Path) -> bool {
    let read = |path: PathBuf| std::fs::read(path).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()).unwrap_or_default();
    let real = project.canonicalize().unwrap_or_else(|_| project.into());
    match agent {
        "claude" => {
            let own = env.iter().find(|(k, _)| k == "CLAUDE_CONFIG_DIR").map(|(_, dir)| PathBuf::from(dir));
            let settings = read(own.unwrap_or_else(|| home.into()).join(".claude.json"));
            // Claude itself lets a trusted folder count for what is inside it, but
            // asks again about every repository.
            let within = |p: &'_ Path| p.ancestors().scan(false, |past, a| (!std::mem::replace(past, a.join(".git").exists())).then(|| a.to_path_buf())).collect::<Vec<_>>();
            [project, &real].iter().flat_map(|p| within(p)).any(|p| settings["projects"][&*p.to_string_lossy()]["hasTrustDialogAccepted"] == json!(true))
        }
        "antigravity" => {
            let settings = read(home.join(".gemini/antigravity-cli/settings.json"));
            settings["trustedWorkspaces"].as_array().is_some_and(|all| all.iter().filter_map(Value::as_str).any(|w| [project, &real].contains(&Path::new(w))))
        }
        _ => false,
    }
}

/// Opens a session next to the ones already there; never takes over one of them.
#[allow(clippy::too_many_arguments)]
fn open_new(app: &AppHandle, path: &str, agent: &str, account: Option<String>, model: Option<String>, effort: Option<String>, extra: &[String], permit: lock::Permit) -> Result<String, String> {
    let instance = crate::chat_mcp::next_instance(app, path, agent);
    let before = app.state::<App>().sessions.list();
    let slug = crate::open_session_selected(app, path.into(), agent.into(), instance, None, None, false, account, 0, tiles::View::Term, model, effort, extra, permit)?;
    if before.iter().any(|s| s.slug == slug) {
        return Err(tr!("W tym miejscu ktoś właśnie otworzył inną sesję.", "Someone has just opened another session in this place.").into());
    }
    crate::brake::hook::set_alone(&crate::env::runtime_dir(&crate::env::support_dir()), &slug, true);
    Ok(slug)
}

/// Types `text` into the session as one message, only into an empty input field.
pub(crate) fn send(app: &AppHandle, pane: Option<ChatPane>, slug: &str, text: &str) -> Result<(), String> {
    let state = app.state::<App>();
    let tmux = state.sessions.chat_tmux()?;
    let pane = match pane {
        Some(p) => p,
        None => tmux.chat_pane(slug, &crate::env::home())?,
    };
    if screen(&pane.agent, &tmux.chat_look(&pane)?) != (Screen::Ready { empty: true }) {
        return Err(BUSY.into());
    }
    tmux.paste_text(&pane, text)
}

/// The end of what is on the screen, without the empty rows under it and the
/// lines an agent draws across the whole terminal.
fn last_lines(screen: &str, count: usize) -> String {
    let drawn = |row: &str| !row.is_empty() && row.chars().all(|c| matches!(c, '─' | '━' | '═'));
    let rows: Vec<&str> = screen.trim_end().lines().filter(|r| !drawn(r.trim())).collect();
    rows[rows.len().saturating_sub(count)..].join("\n")
}

/// A workflow tool used by the session `slug`, which works in the folder `folder`.
pub fn tool(app: &AppHandle, slug: &str, folder: &str, tool: &str, args: &Value, known: impl Fn(&str) -> bool) -> Result<Value, String> {
    let flows = app.try_state::<AppFlows>().ok_or_else(|| tr!("Desk jeszcze się uruchamia. Spróbuj za chwilę.", "Desk is still starting. Try again in a moment.").to_string())?;
    let project = flows.0.project_of(slug, Path::new(folder));
    // A loose conversation has a folder of its own, which is no project.
    if tool == tools::DRAFT && !known(&project.to_string_lossy()) {
        return Err(tr!(
            "Workflow należy do projektu, a ta rozmowa nie ma projektu. Poproś właściciela, żeby otworzył sesję w projekcie.",
            "A workflow belongs to a project and this conversation has none. Ask the owner to open a session in a project."
        )
        .into());
    }
    tools::call(&flows.0, slug, Path::new(folder), tool, args)
}

fn act(lock: &lock::Lock, flows: &AppFlows, run: &str, ev: Event) -> Result<(), String> {
    unlocked(lock)?;
    flows.0.event(run, ev)
}

#[tauri::command(async)]
pub fn flow_list(app: AppHandle, lock: State<lock::Lock>, flows: State<AppFlows>) -> Result<Vec<FlowView>, String> {
    unlocked(&lock)?;
    let (home, layout_path, projects) = crate::call_project_sources(&app);
    Ok(flows.0.list(&crate::known_project_paths(&home, &layout_path, projects)))
}

#[tauri::command(async)]
pub fn flow_runs(lock: State<lock::Lock>, flows: State<AppFlows>) -> Result<Vec<Run>, String> {
    unlocked(&lock)?;
    Ok(flows.0.runs())
}

/// Without Desk's tools a session has no way to hand its work in: say it now, not at night.
fn can_hand_in(def: &Definition, tools: bool, tmux: bool) -> Result<(), String> {
    if !tmux {
        return Err(tr!(
            "Workflow działa tylko z tmuxem: bez niego Desk nie widzi, kiedy sesja skończyła.",
            "A workflow needs tmux: without it Desk cannot see when a session has finished."
        )
        .into());
    }
    if tools || def.roles.iter().all(has_no_tools) {
        return Ok(());
    }
    Err(tr!(
        "Sesje nie mogłyby oddać pracy: Serwer MCP „desk” jest wyłączony. Włącz go w Opcjach, w Orkiestracji.",
        "The sessions could not hand their work in: the \"desk\" MCP server is off. Turn it on in Options, under Orchestration."
    )
    .into())
}

#[tauri::command(async)]
pub fn flow_run(lock: State<lock::Lock>, flows: State<AppFlows>, project: String, id: String, hash: String) -> Result<String, String> {
    unlocked(&lock)?;
    flows.0.start(Path::new(&project), &id, &hash)
}

/// The owner confirms the hour now; the start itself also works under a locked Desk.
#[tauri::command(async)]
pub fn flow_plan(lock: State<lock::Lock>, flows: State<AppFlows>, project: String, id: String, hash: String, at: String, daily: bool) -> Result<(), String> {
    unlocked(&lock)?;
    flows.0.plan(Path::new(&project), &id, &hash, &at, daily)
}

#[tauri::command(async)]
pub fn flow_unplan(lock: State<lock::Lock>, flows: State<AppFlows>, project: String, id: String) -> Result<(), String> {
    unlocked(&lock)?;
    flows.0.unplan(Path::new(&project), &id)
}

#[tauri::command(async)]
pub fn flow_apply(lock: State<lock::Lock>, flows: State<AppFlows>, run: String, hash: String) -> Result<(), String> {
    unlocked(&lock)?;
    flows.0.apply(&run, &hash)
}

#[tauri::command(async)]
pub fn flow_pause(lock: State<lock::Lock>, flows: State<AppFlows>, run: String) -> Result<(), String> {
    act(&lock, &flows, &run, Event::Pause)
}

#[tauri::command(async)]
pub fn flow_resume(lock: State<lock::Lock>, flows: State<AppFlows>, run: String) -> Result<(), String> {
    act(&lock, &flows, &run, Event::Resume)
}

#[tauri::command(async)]
pub fn flow_stop(lock: State<lock::Lock>, flows: State<AppFlows>, run: String) -> Result<(), String> {
    act(&lock, &flows, &run, Event::Stop)
}

#[tauri::command(async)]
pub fn flow_say(lock: State<lock::Lock>, flows: State<AppFlows>, run: String, role: Option<String>, text: String) -> Result<(), String> {
    act(&lock, &flows, &run, Event::Say { role, text })
}

#[tauri::command(async)]
pub fn flow_answer(lock: State<lock::Lock>, flows: State<AppFlows>, run: String, question: u32, text: String) -> Result<(), String> {
    act(&lock, &flows, &run, Event::Answer { question, text })
}

/// The last lines of a session, for the live diagram.
#[tauri::command(async)]
pub fn flow_peek(app: AppHandle, lock: State<lock::Lock>, flows: State<AppFlows>, run: String, role: String) -> Result<String, String> {
    unlocked(&lock)?;
    let slug = flows.0.runs().into_iter().find(|r| r.id == run).and_then(|r| r.roles.get(&role)?.slug.clone());
    let Some(slug) = slug else { return Ok(String::new()) };
    app.state::<App>().sessions.capture(&slug, 0).map(|s| last_lines(&s, PEEK))
}

/// The session to change a workflow in: the one that wrote it, or a new one that is told about it.
#[tauri::command(async)]
pub fn flow_edit(app: AppHandle, lock: State<lock::Lock>, flows: State<AppFlows>, project: String, id: String) -> Result<String, String> {
    unlocked(&lock)?;
    let folder = Path::new(&project);
    let def = flows.0.store.load(folder, &id)?;
    if let Some(author) = flows.0.store.author(folder, &id).filter(|slug| app.state::<App>().sessions.has(slug)) {
        return Ok(author);
    }
    let all = agents::list(&layout::load(&app.state::<App>().layout_path).agents);
    let agent = installed("claude", &all).or_else(|_| installed("codex", &all))?;
    let slug = open_new(&app, &project, agent, None, None, None, &[], lock::Permit::Unlocked)?;
    let text = tr!(
        format!("W pliku .desk/workflows/{id}.json jest workflow „{}”, a ja chcę go zmienić. Przeczytaj ten plik i wywołaj narzędzie Desk `workflow_guide`. Niczego jeszcze nie zmieniaj: potwierdź jednym zdaniem, a ja napiszę, co poprawić. Poprawioną wersję wyślij przez `workflow_draft` z tym samym id.", def.name),
        format!("The file .desk/workflows/{id}.json holds the workflow \"{}\" and I want to change it. Read that file and call the Desk tool `workflow_guide`. Change nothing yet: confirm in one sentence and I will write what to correct. Send the corrected version through `workflow_draft` with the same id.", def.name)
    );
    let (app, to) = (app.clone(), slug.clone());
    std::thread::spawn(move || {
        // It may ask about trust first: the owner is right there and answers.
        let until = Instant::now() + Duration::from_secs(120);
        let locked = || app.state::<lock::Lock>().is_locked();
        while Instant::now() < until && (locked() || send(&app, None, &to, &text).is_err()) {
            std::thread::sleep(Duration::from_millis(500));
        }
    });
    Ok(slug)
}

#[cfg(test)]
mod tests {
    use super::super::def::parse;
    use super::*;
    use std::fs;

    #[test]
    fn trust_is_inherited_only_from_a_trusted_project() {
        let t = tempfile::tempdir().unwrap();
        let home = t.path().canonicalize().unwrap();
        let (yes, inside, no) = (home.join("zaufany"), home.join("zaufany/app"), home.join("obcy"));
        for d in [&inside, &no, &home.join("biuro"), &home.join(".gemini/antigravity-cli")] {
            fs::create_dir_all(d).unwrap();
        }
        let mut projects = serde_json::Map::new();
        projects.insert(yes.display().to_string(), json!({ "hasTrustDialogAccepted": true }));
        projects.insert(no.display().to_string(), json!({ "hasTrustDialogAccepted": false }));
        fs::write(home.join(".claude.json"), json!({ "projects": projects }).to_string()).unwrap();
        fs::write(home.join(".gemini/antigravity-cli/settings.json"), json!({ "trustedWorkspaces": [yes] }).to_string()).unwrap();

        assert!(trusts("claude", &home, &[], &yes) && trusts("claude", &home, &[], &inside));
        assert!(!trusts("claude", &home, &[], &no));
        // A repository of its own is a question of its own, wherever it lies.
        let (cloned, part) = (yes.join("sklonowane"), yes.join("sklonowane/app"));
        fs::create_dir_all(&part).unwrap();
        fs::create_dir_all(cloned.join(".git")).unwrap();
        assert!(!trusts("claude", &home, &[], &cloned) && !trusts("claude", &home, &[], &part));
        // In a repository the owner trusts, every folder of it is trusted.
        fs::create_dir_all(yes.join(".git")).unwrap();
        assert!(trusts("claude", &home, &[], &yes) && trusts("claude", &home, &[], &inside));
        // Another account has said nothing about this project yet.
        let office = [("CLAUDE_CONFIG_DIR".to_string(), home.join("biuro").display().to_string())];
        assert!(!trusts("claude", &home, &office, &yes));
        fs::write(home.join("biuro/.claude.json"), json!({ "projects": { yes.to_str().unwrap(): { "hasTrustDialogAccepted": true } } }).to_string()).unwrap();
        assert!(trusts("claude", &home, &office, &yes));

        assert!(trusts("antigravity", &home, &[], &yes));
        assert!(!trusts("antigravity", &home, &[], &inside) && !trusts("antigravity", &home, &[], &no));
        assert!(!trusts("codex", &home, &[], &yes) && !trusts("claude", &home.join("pusty"), &[], &yes));
    }

    #[test]
    fn only_a_trusted_copy_is_opened_without_a_question() {
        assert_eq!(arguments("antigravity", true, "/k \"x\""), ["--settings", r#"{"trustedWorkspaces":["/k \"x\""]}"#]);
        assert!(arguments("antigravity", false, "/k").is_empty() && arguments("claude", true, "/k").is_empty());
        assert_eq!(arguments("codex", false, "/k"), ["-c", "check_for_update_on_startup=false"]);
    }

    #[test]
    fn delegated_work_is_trusted_only_in_a_worktree_of_the_trusted_project() {
        let t = tempfile::tempdir().unwrap();
        let home = crate::discovery::strip_verbatim_on_windows(t.path().canonicalize().unwrap());
        let (lead, copy, other) = (home.join("lead"), home.join("copy"), home.join("other"));
        fs::create_dir_all(home.join(".gemini/antigravity-cli")).unwrap();
        let git = |dir: &Path, args: &[&str]| {
            let id = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
            assert!(std::process::Command::new("git").arg("-C").arg(dir).args(id).args(args).output().unwrap().status.success());
        };
        for d in [&lead, &other] {
            fs::create_dir(d).unwrap();
            git(d, &["init", "-q"]);
            git(d, &["commit", "-q", "--allow-empty", "-m", "a"]);
        }
        git(&lead, &["worktree", "add", "-q", copy.to_str().unwrap(), "-b", "work"]);
        let given = |dir: &Path| !delegated_arguments("antigravity", &home, &[], &lead, dir.to_str().unwrap()).is_empty();
        assert!(!given(&lead) && !given(&copy));
        fs::write(home.join(".gemini/antigravity-cli/settings.json"), json!({ "trustedWorkspaces": [lead] }).to_string()).unwrap();
        assert!(given(&lead) && given(&copy) && !given(&other) && !given(&home));
    }

    #[test]
    fn a_workflow_whose_sessions_could_not_hand_work_in_does_not_start() {
        let def = |agent: &str| parse(&json!({ "name": "Nocne", "roles": [{ "id": "a", "agent": agent, "task": "Szukaj." }], "links": [] })).unwrap();
        assert!(can_hand_in(&def("claude"), true, true).is_ok() && can_hand_in(&def("gemini"), false, true).is_ok());
        assert!(can_hand_in(&def("claude"), false, true).unwrap_err().contains("Serwer MCP „desk”"));
        // Without tmux Desk cannot see when a session has finished: the run would stand still.
        assert!(can_hand_in(&def("gemini"), true, false).unwrap_err().contains("tmux"));
    }

    /// Its limit is read from the same account the session is opened on.
    #[test]
    fn a_project_with_its_own_claude_account_uses_it() {
        let own = HashMap::from([("/sklep".to_string(), "firma2".to_string())]);
        let named = "k3".to_string();
        assert_eq!(account_of("claude", None, "/sklep", &own).as_deref(), Some("firma2"));
        assert_eq!(account_of("claude", Some(&named), "/sklep", &own).as_deref(), Some("k3"));
        assert_eq!(account_of("claude", None, "/inny", &own), None);
        assert_eq!(account_of("codex", None, "/sklep", &own), None);
        assert_eq!(account_of("antigravity", Some(&named), "/sklep", &own), None);
    }

    #[test]
    fn a_missing_agent_is_named() {
        let all = |ids: &[&str]| -> Vec<agents::AgentInfo> {
            let mut all = agents::list(&[]);
            all.iter_mut().for_each(|a| a.installed = ids.contains(&a.id.as_str()));
            all
        };
        assert_eq!(installed("gemini", &all(&["gemini", "antigravity"])), Ok("antigravity"));
        assert_eq!(installed("gemini", &all(&["gemini"])), Ok("gemini"));
        assert!(installed("codex", &all(&["claude"])).unwrap_err().contains("codex"));
    }

    #[test]
    fn a_peek_shows_the_last_lines_without_the_empty_rows() {
        assert_eq!(last_lines("a\nb\n\nc\n\n  \n", 2), "\nc");
        assert_eq!(last_lines("a\nb", 14), "a\nb");
        assert_eq!(last_lines("\n\n", 14), "");
        // A line drawn across a wide terminal would fill the small one with itself.
        assert_eq!(last_lines("gotowe\n────────\n❯ \n━━━━━━━━\nauto\n", 3), "gotowe\n❯ \nauto");
        assert_eq!(last_lines("│ a │\n- - -", 3), "│ a │\n- - -");
    }
}
