//! The real Desk behind the runs: agents in tmux sessions, code copies, and the
//! commands of the Workflow screen.
use super::checks::{Checks, Queue, Wanted};
use super::def::{Definition, Role, Seat};
use super::prompt::has_no_tools;
use super::{brief, copies, limits};
use super::run::{BUSY, CopyRun, Event, Limit, Phase, Run, Tested, Turn, TurnState};
use super::runner::{AccountName, AvailableAgent, Flows, Host, Opened, SessionIdentity, StartOptions, borrowed_session, chat_of};
use super::store::{FlowView, Store};
use super::tools;
use crate::mirror::turn::{Screen, Watch, screen, trust_key, trust_question};
use crate::owner_events::{What, Word, flow_chat};
use crate::tmux::{ChatPane, Tmux};
use crate::{App, accounts, agents, layout, lock, tiles, unlocked};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};

pub const RUN_EVENT: &str = "flow://run";
pub const DRAFT_EVENT: &str = "flow://draft";
pub const PLAN_EVENT: &str = "flow://plan";
/// Lines of a session shown on the diagram.
const PEEK: usize = 14;

pub struct AppFlows(pub Arc<Flows>);

pub fn setup(app: &AppHandle, support: &Path) {
    let host = Arc::new(DeskHost { app: app.clone(), seen: Mutex::default(), checks: Checks::default(), queue: Arc::new(SmoothWork(app.clone())) });
    let flows = Flows::new(host, Store::new(support.join("flows")));
    app.manage(AppFlows(flows.clone()));
    flows.watch();
}

struct Seen {
    watch: Watch,
    trust: TrustReply,
}

impl Seen {
    fn new(slug: &str) -> Self {
        Self { watch: Watch::new(slug.into()), trust: TrustReply::default() }
    }
}

/// How long Desk tries before the question is left to the owner.
const TRUST_MS: i64 = 15_000;
/// A dialog that has not moved for this long did not take the key.
const TRUST_AGAIN_MS: i64 = 1_500;

/// Answers a trust dialog key by key. A dialog that has just been drawn may drop a key,
/// so an arrow is repeated while the same question stays on the screen. `Enter` goes once
/// and ends it: a second one could reach whatever the agent shows next.
#[derive(Default)]
struct TrustReply {
    until: Option<i64>,
    sent: Option<SentKey>,
}

struct SentKey {
    key: &'static str,
    at: i64,
    /// What the dialog asked about, with the folder.
    question: String,
}

impl TrustReply {
    /// `answer` gets the question answered so far and returns the one its key went to.
    fn pending(&mut self, now: i64, key: &'static str, trusted: impl FnOnce() -> bool, answer: impl FnOnce(Option<&str>) -> Option<String>) -> bool {
        if self.until.is_some_and(|until| now >= until) || !trusted() {
            return false;
        }
        self.until.get_or_insert(now + TRUST_MS);
        let waits = self.sent.as_ref().is_some_and(|s| s.key == "Enter" || s.key == key && now - s.at < TRUST_AGAIN_MS);
        if !waits && let Some(question) = answer(self.sent.as_ref().map(|s| s.question.as_str())) {
            self.sent = Some(SentKey { key, at: now, question });
        }
        true
    }
}

pub struct DeskHost {
    app: AppHandle,
    seen: Mutex<HashMap<String, Seen>>,
    checks: Checks,
    queue: Arc<dyn Queue>,
}

/// "Smooth work" says when the next heavy job of Desk may start.
struct SmoothWork(AppHandle);

impl Queue for SmoothWork {
    fn take(&self, id: &str, owner: &str) -> bool {
        self.0.try_state::<crate::thermal::Guard>().is_none_or(|g| g.try_take_desk_test(id, owner).is_ok())
    }

    fn release(&self, id: &str) {
        if let Some(g) = self.0.try_state::<crate::thermal::Guard>() {
            g.release_desk_test(id);
        }
    }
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
        let s = seen.entry(slug.into()).or_insert_with(|| Seen::new(slug));
        let home = crate::env::home();
        let mut turn = s.watch.poll(tmux, &home, &app.hooks.state_dir, now);
        if let (Some(key), Some(pane)) = (s.watch.asks_trust(), s.watch.pane())
            && s.trust.pending(now, key, || self.opened_trusted(slug, pane, &home), |before| answer_trust(tmux, pane, key, before))
        {
            turn.state = TurnState::Starting;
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
        let (account, env) = accounts::resolve_env(&crate::env::support_dir(), &home, agent, account.as_deref())?;
        let trusted = run.git && (run.trust_folder || trusts(agent, &home, &env, Path::new(&run.project)));
        Ok(OpensOn { agent, trusted, account })
    }

    /// The saved run identifies its copy after restart; the pane identifies the
    /// configuration it launched with, even if the default account has changed.
    fn opened_trusted(&self, slug: &str, pane: &ChatPane, home: &Path) -> bool {
        let Some(flows) = self.app.try_state::<AppFlows>() else { return false };
        let account = match pane.agent.as_str() {
            "antigravity" => None,
            "claude" | "codex" => (!pane.account.is_empty()).then_some(pane.account.as_str()),
            _ => return false,
        };
        let Ok((_, env)) = accounts::resolve_env(&crate::env::support_dir(), home, &pane.agent, account) else { return false };
        flows.0.runs().iter().any(|run| {
            opened_project(run, slug, &pane.cwd)
                .is_some_and(|project| run.trust_folder || trusts(&pane.agent, home, &env, project))
        })
    }
}

/// Only a session opened by the swarm in a linked worktree of its project.
fn opened_project<'a>(run: &'a Run, slug: &str, cwd: &Path) -> Option<&'a Path> {
    if !run.active() || !run.def.is_swarm() || !run.git || run.borrowed.contains(slug) {
        return None;
    }
    let id = run.role_of(slug)?;
    let role = run.roles.get(id)?;
    let copy = run.copies.get(&role.copy)?;
    if role.phase != Phase::Opening || run.def.role(id)?.session.is_some() || Path::new(copy.path.as_deref()?) != cwd {
        return None;
    }
    let project = Path::new(&run.project);
    copies::root(project, cwd, copy.branch.as_deref()?).ok()?;
    Some(project)
}

/// One key, after verifying the pinned pane still shows the same choice.
fn answer_trust(tmux: &Tmux, pane: &ChatPane, key: &'static str, before: Option<&str>) -> Option<String> {
    let mut question = None;
    tmux.answer_chat_permission(pane, key, |_, text| {
        question = Some(key_fits(&pane.agent, text, key, before).ok_or("the screen has changed")?);
        Ok(())
    }).ok()?;
    question
}

/// The question on a fresh screen, when `key` still leads to "yes" there and it is about
/// the same folder as `before`. `Enter` fits only with "yes" selected.
fn key_fits(agent: &str, text: &str, key: &str, before: Option<&str>) -> Option<String> {
    let question = trust_question(agent, text);
    (trust_key(agent, text) == Some(key) && before.is_none_or(|b| b == question)).then_some(question)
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
    let id = crate::background::command("/usr/sbin/sysctl").args(["-n", "kern.bootsessionuuid"]).output().ok().map(|o| String::from_utf8_lossy(&o.stdout).into_owned());
    #[cfg(target_os = "linux")]
    let id = std::fs::read_to_string("/proc/sys/kernel/random/boot_id").ok();
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    let id: Option<String> = None;
    id.unwrap_or_default().trim().to_string()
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

    fn needs_trust(&self, project: &Path, def: &Definition) -> bool {
        if !def.is_swarm() {
            return false;
        }
        let home = crate::env::home();
        let layout = self.layout();
        let all_agents = agents::list(&layout.agents);
        let project_name = project.to_string_lossy();
        def.roles.iter().filter(|r| r.session.is_none()).flat_map(Role::seats).any(|s| {
            let Ok(id) = installed(&s.agent, &all_agents) else { return false };
            if !matches!(id, "claude" | "codex" | "antigravity") {
                return false;
            }
            let account = account_of(id, s.account.as_ref(), &project_name, &layout.project_accounts);
            accounts::resolve_env(&crate::env::support_dir(), &home, id, account.as_deref())
                .is_ok_and(|(_, env)| !trusts(id, &home, &env, project))
        })
    }

    fn startup_warning(&self, _project: &Path, def: &Definition) -> Option<String> {
        if !def.is_swarm() {
            return None;
        }
        let layout = self.layout();
        let seats = || def.roles.iter().filter(|r| r.session.is_none()).flat_map(Role::seats);
        let bypass = seats().any(|s| s.agent == "claude" && layout.perm_for("claude") == "yolo");
        // Folder trust is asked directly on the swarm card before Start (`needs_trust`).
        startup_question_warning(false, bypass)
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

    fn available_agents(&self) -> Vec<AvailableAgent> {
        let (support, home, layout) = (crate::env::support_dir(), crate::env::home(), self.layout());
        let all_agents = agents::list(&layout.agents);
        let all_accounts = accounts::list(&support, &home);
        super::def::AGENTS
            .iter()
            .map(|agent| {
                let resolved = installed(agent, &all_agents).ok();
                let signed_in = resolved.is_some_and(|id| is_signed_in(id, &home, &all_accounts));
                AvailableAgent { agent: (*agent).into(), installed: resolved.is_some(), signed_in }
            })
            .collect()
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
        slugs.iter().filter(here).map(|s| (s.clone(), self.turn(&app, &tmux, s, now))).collect()
    }

    fn spent(&self, slug: &str) -> Option<u64> {
        self.meet(slug);
        let (agent, file) = {
            let seen = self.seen();
            let watch = &seen.get(slug)?.watch;
            (watch.pane()?.agent.clone(), watch.transcript()?.to_path_buf())
        };
        super::spent::read(&agent, &file)
    }

    fn session(&self, slug: &str) -> Option<SessionIdentity> {
        let there = self.app.state::<App>().sessions.list().into_iter().find(|s| s.slug == slug)?;
        let default = accounts::list(&crate::env::support_dir(), &crate::env::home()).iter().any(|a| a.id == there.account && a.is_default);
        let agent = if there.agent == "antigravity" { "gemini".into() } else { there.agent };
        Some(SessionIdentity {
            folder: there.path.into(),
            seat: Seat { agent, model: None, effort: None, account: Some(there.account).filter(|a| !a.is_empty() && !default) },
        })
    }

    fn open(&self, run: &Run, role: &Role) -> Result<Opened, String> {
        let project = Path::new(&run.project);
        let on = match &role.session {
            Some(slug) => {
                borrowed_session(self, project, role, slug)?;
                None
            }
            None => Some(self.seat(run, role)?),
        };
        let (dir, branch) = if run.git {
            let made = match run.copies.get(&role.copy).and_then(|c| c.into.as_ref()) {
                Some(into) => {
                    if let Some(from) = run.copies.get(into).and_then(|c| c.start_from.as_deref()) {
                        copies::seed_copy(project, &run.id, into, from)?;
                    }
                    copies::make_part(project, &run.id, &role.copy, into)
                }
                None => copies::make(project, &run.id, &role.copy),
            };
            let c = made.inspect_err(|e| crate::worktree_disk::guard::flow_waits(project, &run.id, &role.copy, e))?;
            (c.dir, Some(c.branch))
        } else {
            (project.to_path_buf(), None)
        };
        let path = dir.to_string_lossy().into_owned();
        let Some(OpensOn { agent, account, trusted }) = on else {
            let slug = role.session.clone().unwrap_or_default();
            // Its questions are the owner's to answer.
            self.seen().insert(slug.clone(), Seen::new(&slug));
            return Ok(Opened { slug, dir: path, branch });
        };
        let swarm_member = run.def.is_swarm();
        let permission = (swarm_member && run.auto_approve && !matches!(self.layout().perm_for(agent), "auto" | "yolo")).then_some("auto");
        let slug = open_new(
            &self.app,
            &path,
            agent,
            account,
            role.model.clone(),
            role.effort.clone(),
            &arguments(agent, trusted, &path, swarm_member),
            permission,
            swarm_member,
            lock::Permit::OwnersRun,
        )?;
        self.seen().insert(slug.clone(), Seen::new(&slug));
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

    fn commit(&self, project: &Path, copy: &CopyRun, message: &str, swarm: bool) -> Result<Option<String>, String> {
        let (Some(dir), Some(branch)) = (&copy.path, &copy.branch) else { return Ok(None) };
        let save = if swarm { copies::commit_swarm } else { copies::commit };
        save(project, Path::new(dir), branch, message)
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

    fn join(&self, run: &Run, copy: &str, into: &str, message: &str) -> Result<(copies::CodeCopy, copies::Joined), String> {
        copies::join(Path::new(&run.project), &run.id, copy, into, message)
    }

    fn close(&self, slug: &str) {
        self.seen().remove(slug);
        if self.app.state::<App>().sessions.has(slug)
            && let Err(e) = crate::close_outside_window(&self.app, slug)
        {
            eprintln!("workflow: {slug} was not closed: {e}");
        }
    }

    fn close_finished(&self, run: &Run) {
        let project = Path::new(&run.project);
        let owns = |info: &crate::tmux::SessionInfo| {
            let slugs = run.slugs();
            if run.borrowed.contains(&info.slug) || !(slugs.contains(&info.slug) || run.sessions.contains_key(&info.slug)) {
                return false;
            }
            let real = |p: &str| Path::new(p).canonicalize().ok();
            let Some(folder) = real(&info.path) else { return false };
            run.copies.values().any(|c| {
                let Some((dir, branch)) = c.path.as_deref().zip(c.branch.as_deref()) else { return false };
                real(dir).as_ref() == Some(&folder) && copies::ground(project, &folder, branch).is_ok()
            })
        };
        let slugs: Vec<String> = self.app.state::<App>().sessions.list().into_iter()
            .filter(owns).map(|s| s.slug).collect();
        let turns = self.turns(&slugs);
        for slug in slugs {
            if turns.get(&slug).is_some_and(|t| matches!(t.state, TurnState::Idle | TurnState::Limit)) {
                self.close(&slug);
            }
        }
    }

    fn drop_joined(&self, run: &Run, copy: &str, into: &str) -> Result<(), String> {
        copies::drop_joined(Path::new(&run.project), &run.id, copy, into, || crate::folders_in_use(&self.app), tiles::leftover::PATIENCE)
    }

    fn drop_folder(&self, run: &Run, copy: &str) -> Result<(), String> {
        copies::drop_folder(Path::new(&run.project), &run.id, copy, || crate::folders_in_use(&self.app), tiles::leftover::PATIENCE)
    }

    fn touched(&self, project: &Path, copy: &CopyRun) -> Option<Vec<String>> {
        copies::touched(project, Path::new(copy.path.as_ref()?), copy.branch.as_ref()?).ok()
    }

    fn test(&self, wanted: Vec<Wanted>) -> Vec<(String, String, Tested)> {
        self.checks.keep(wanted, &crate::env::support_dir(), &self.queue)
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
        let swarm = card.def.as_ref().is_some_and(Definition::is_swarm);
        let word = Word {
            chat: &flow_chat(Path::new(&card.project), &card.id, "draft"),
            what: What::Finished,
            title: name,
            body: if swarm {
                tr!("Ten rój czeka na Twoje sprawdzenie.", "This swarm is waiting for you to check it.")
            } else {
                tr!("Ten workflow czeka na Twoje sprawdzenie.", "This workflow is waiting for you to check it.")
            },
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

/// Non-blocking local check of whether an installed CLI has a sign-in or API key.
fn is_signed_in(id: &str, home: &Path, all: &[accounts::Account]) -> bool {
    let has_env = |name: &str| std::env::var_os(name).is_some_and(|v| !v.is_empty());
    let keychain_has = |service: &str| -> bool {
        if !cfg!(target_os = "macos") || cfg!(test) {
            return false;
        }
        crate::background::command("/usr/bin/security")
            .args(["find-generic-password", "-s", service])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
    };
    let json_has = |path: PathBuf, key: &str| -> bool {
        std::fs::read(path)
            .ok()
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
            .and_then(|v| v.get(key).cloned())
            .is_some_and(|v| !v.is_null())
    };
    match id {
        "claude" => {
            has_env("ANTHROPIC_API_KEY")
                || all.iter().filter(|a| a.agent == "claude").any(|a| {
                    if a.api_provider.is_some() {
                        return true;
                    }
                    let dir = Path::new(&a.dir);
                    if json_has(dir.join(".credentials.json"), "claudeAiOauth")
                        || json_has(dir.join(".claude.json"), "oauthAccount")
                        || (a.builtin && json_has(home.join(".claude.json"), "oauthAccount"))
                    {
                        return true;
                    }
                    let custom = if a.builtin {
                        std::env::var_os("CLAUDE_CONFIG_DIR").filter(|v| !v.is_empty()).map(PathBuf::from)
                    } else {
                        Some(dir.to_path_buf())
                    };
                    keychain_has(&crate::usage::keychain_service(custom.as_deref()))
                })
        }
        "codex" => {
            has_env("OPENAI_API_KEY")
                || all.iter().filter(|a| a.agent == "codex").any(|a| a.api_provider.is_some() || Path::new(&a.dir).join("auth.json").is_file())
                || keychain_has("Codex Auth")
        }
        "antigravity" => home.join(".gemini/antigravity-cli/antigravity-oauth-token").is_file(),
        "gemini" => {
            has_env("GEMINI_API_KEY")
                || all.iter().filter(|a| a.agent == "gemini").any(|a| {
                    a.api_provider.is_some()
                        || Path::new(&a.dir).join(".gemini/oauth_creds.json").is_file()
                        || Path::new(&a.dir).join(".gemini/google_accounts.json").is_file()
                })
        }
        _ => false,
    }
}

/// What an agent needs so that no question stops it at night.
fn arguments(agent: &str, trusted: bool, dir: &str, swarm_member: bool) -> Vec<String> {
    match agent {
        // Swarm members hand their work in via Desk's workflow_report tool; allow only that tool silently.
        "claude" if swarm_member => vec![format!("--allowedTools=mcp__desk__{}", super::tools::REPORT)],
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
    arguments(agent, own && trusts(agent, home, env, lead), dir, false)
}

fn startup_question_warning(trust: bool, bypass: bool) -> Option<String> {
    let warning = match (trust, bypass) {
        (true, true) => tr!(
            "Przy otwarciu sesji agent może zapytać o zaufanie do folderu lub tryb uprawnień.",
            "When opening a session, an agent may ask about folder trust or permission mode."
        ),
        (true, false) => tr!(
            "Przy otwarciu sesji agent może zapytać o zaufanie do folderu.",
            "When opening a session, an agent may ask about folder trust."
        ),
        (false, true) => tr!(
            "Przy otwarciu sesji Claude może zapytać o zgodę na tryb Bypass.",
            "When opening a session, Claude may ask you to accept Bypass Permissions mode."
        ),
        (false, false) => return None,
    };
    Some(format!("{warning} {}", tr!(
        "Rój poczeka na Twoją odpowiedź w tej sesji.",
        "The swarm will wait for your answer in that session."
    )))
}

/// Has the owner told this agent, on this account, to trust the project? Codex
/// carries that over to copies by itself, so for it there is nothing to answer.
fn trusts(agent: &str, home: &Path, env: &[(String, String)], project: &Path) -> bool {
    let read = |path: PathBuf| std::fs::read(path).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()).unwrap_or_default();
    let real = project.canonicalize().map(crate::discovery::strip_verbatim_on_windows).unwrap_or_else(|_| project.into());
    let config_dir = |key| env.iter().find(|(k, _)| k == key).map(|(_, dir)| PathBuf::from(dir));
    match agent {
        "claude" => {
            let settings = read(config_dir("CLAUDE_CONFIG_DIR").unwrap_or_else(|| home.into()).join(".claude.json"));
            // Claude itself lets a trusted folder count for what is inside it, but
            // asks again about every repository.
            let within = |p: &'_ Path| p.ancestors().scan(false, |past, a| (!std::mem::replace(past, a.join(".git").exists())).then(|| a.to_path_buf())).collect::<Vec<_>>();
            [project, &real].iter().flat_map(|p| within(p)).any(|p| settings["projects"][&*p.to_string_lossy()]["hasTrustDialogAccepted"] == json!(true))
        }
        "codex" => {
            let dir = config_dir("CODEX_HOME").unwrap_or_else(|| home.join(".codex"));
            let Some(config) = std::fs::read_to_string(dir.join("config.toml")).ok()
                .and_then(|s| toml::from_str::<toml::Value>(&s).ok()) else { return false };
            let Some(projects) = config.get("projects") else { return false };
            [project, &real].iter().find_map(|p| projects.get(&*p.to_string_lossy()))
                .and_then(|entry| entry.get("trust_level")).and_then(toml::Value::as_str) == Some("trusted")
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
fn open_new(
    app: &AppHandle,
    path: &str,
    agent: &str,
    account: Option<String>,
    model: Option<String>,
    effort: Option<String>,
    extra: &[String],
    permission: Option<&str>,
    approve_workflow_report: bool,
    permit: lock::Permit,
) -> Result<String, String> {
    let instance = crate::chat_mcp::next_instance(app, path, agent);
    let before = app.state::<App>().sessions.list();
    let slug = crate::open_session_selected(
        app,
        path.into(),
        agent.into(),
        instance,
        None,
        None,
        false,
        account,
        0,
        tiles::View::Term,
        model,
        effort,
        extra,
        permission,
        approve_workflow_report,
        true,
        permit,
    )?;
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
    let flows = app.try_state::<AppFlows>().ok_or_else(starting)?;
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

/// A swarm that a session has just made and asks to start itself.
#[derive(Debug, Clone, Default)]
pub struct DraftedSwarm {
    pub project: PathBuf,
    pub seats: Vec<DraftedSeat>,
    /// Why the card waits for the owner whoever asks.
    pub waits: Option<String>,
}

/// Who would pay for a part of it.
#[derive(Debug, Clone)]
pub struct DraftedSeat {
    pub agent: String,
    /// `None`: the default account of the agent.
    pub account: Option<String>,
    /// The plan names the account; otherwise it is the project's own.
    pub named: bool,
}

pub fn drafted(app: &AppHandle, slug: &str, folder: &str, id: &str, hash: &str) -> Result<DraftedSwarm, String> {
    let flows = app.try_state::<AppFlows>().ok_or_else(starting)?;
    let (project, def, waits) = flows.0.own_draft(slug, Path::new(folder), id, hash)?;
    let own = layout::load(&app.state::<App>().layout_path).project_accounts;
    let folder = project.to_string_lossy();
    let seats = def.roles.iter().flat_map(Role::seats).map(|s| DraftedSeat {
        named: s.account.is_some(),
        account: account_of(&s.agent, s.account.as_ref(), &folder, &own),
        agent: s.agent,
    }).collect();
    Ok(DraftedSwarm { seats, waits, project })
}

/// The Manager in the tile `lead` starts it: the same way, with the same checks, as the owner's click in `flow_run`.
pub fn start_for(app: &AppHandle, lead: &str, project: &Path, id: &str, hash: &str) -> Result<String, String> {
    unlocked(&app.state::<lock::Lock>())?;
    let flows = app.try_state::<AppFlows>().ok_or_else(starting)?;
    let run = flows.0.start_by(project, id, hash, StartOptions::default(), Some(lead))?;
    // Nobody has to check the plan any more.
    crate::inbox::works(app, &flow_chat(project, id, "draft"));
    Ok(run)
}

fn starting() -> String {
    tr!("Desk jeszcze się uruchamia. Spróbuj za chwilę.", "Desk is still starting. Try again in a moment.").into()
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
        return Err(if def.is_swarm() {
            tr!(
                "Rój działa tylko z tmuxem: bez niego Desk nie widzi, kiedy sesja skończyła.",
                "A swarm needs tmux: without it Desk cannot see when a session has finished."
            )
        } else {
            tr!(
                "Workflow działa tylko z tmuxem: bez niego Desk nie widzi, kiedy sesja skończyła.",
                "A workflow needs tmux: without it Desk cannot see when a session has finished."
            )
        }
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
pub fn flow_run(lock: State<lock::Lock>, flows: State<AppFlows>, project: String, id: String, hash: String, options: Option<StartOptions>) -> Result<String, String> {
    unlocked(&lock)?;
    flows.0.start_with(Path::new(&project), &id, &hash, options.unwrap_or_default())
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

/// One session of a run; its name alone means all sessions of that kind.
#[tauri::command(async)]
pub fn flow_stop_session(lock: State<lock::Lock>, flows: State<AppFlows>, run: String, role: String) -> Result<(), String> {
    act(&lock, &flows, &run, Event::StopRole { role })
}

#[tauri::command(async)]
pub fn flow_resume_session(lock: State<lock::Lock>, flows: State<AppFlows>, run: String, role: String) -> Result<(), String> {
    act(&lock, &flows, &run, Event::ResumeRole { role })
}

#[tauri::command(async)]
pub fn flow_merge(lock: State<lock::Lock>, flows: State<AppFlows>, run: String) -> Result<(), String> {
    act(&lock, &flows, &run, Event::MergeHome)
}

#[tauri::command(async)]
pub fn flow_unmerge(lock: State<lock::Lock>, flows: State<AppFlows>, run: String) -> Result<(), String> {
    act(&lock, &flows, &run, Event::UnmergeHome)
}

#[tauri::command(async)]
pub fn flow_fix(lock: State<lock::Lock>, flows: State<AppFlows>, run: String, text: String) -> Result<(), String> {
    act(&lock, &flows, &run, Event::Fix { text })
}

#[tauri::command(async)]
pub fn flow_diff(lock: State<lock::Lock>, flows: State<AppFlows>, run: String, path: Option<String>) -> Result<String, String> {
    unlocked(&lock)?;
    let run = flows.0.runs().into_iter().find(|r| r.id == run).ok_or_else(super::runner::no_such_run)?;
    copies::diff(&run, path.as_deref())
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

/// A pending permission request Desk knows in full and can let the owner approve/deny on the Swarm screen (N-15).
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowApproval {
    pub role: String,
    pub slug: String,
    pub request_id: String,
    pub tool: String,
    pub input: String,
    pub can_allow: bool,
}

fn dialog_request_id(agent: &str, body: &str) -> String {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    agent.hash(&mut h);
    body.hash(&mut h);
    format!("dialog:{:016x}", h.finish())
}

fn read_approval(app: &App, tmux: &Tmux, role: &str, slug: &str) -> Option<FlowApproval> {
    let now_s = u64::try_from(chrono::Utc::now().timestamp()).unwrap_or_default();
    if let Some(ev) = crate::hooks::read_pending_requests(&app.hooks.state_dir, now_s)
        .into_iter()
        .find(|e| e.slug == slug)
    {
        let can_allow = ev.tool.is_some() && ev.input.is_some() && !ev.input_truncated;
        let input = ev.input.or(ev.message).unwrap_or_default();
        if !input.is_empty() || ev.tool.is_some() {
            return Some(FlowApproval {
                role: role.into(),
                slug: slug.into(),
                request_id: format!("hook:{}", ev.id),
                tool: ev.tool.unwrap_or_default(),
                input,
                can_allow,
            });
        }
    }
    let home = crate::env::home();
    let pane = tmux.chat_pane(slug, &home).ok()?;
    let (title, screen) = tmux.chat_screen(&pane).ok()?;
    if pane.agent == "claude" {
        let ev = crate::hooks::read_permission_request(&app.hooks.state_dir.join(format!("{slug}.json")))?;
        if !crate::mirror::shows_permission_dialog(&screen) {
            return None;
        }
        let can_allow = ev.tool.is_some()
            && ev.input.is_some()
            && !ev.input_truncated
            && crate::mirror::selected_permission_is_once(&screen);
        let input = ev.input.or(ev.message).unwrap_or_default();
        if input.is_empty() && ev.tool.is_none() {
            return None;
        }
        return Some(FlowApproval {
            role: role.into(),
            slug: slug.into(),
            request_id: format!("term:{}", ev.id),
            tool: ev.tool.unwrap_or_default(),
            input,
            can_allow,
        });
    }
    let dialog = crate::mirror::dialog::Dialog::read(&pane.agent, &title, &screen)?;
    Some(FlowApproval {
        role: role.into(),
        slug: slug.into(),
        request_id: dialog_request_id(&pane.agent, dialog.body()),
        tool: pane.agent,
        input: dialog.body().to_string(),
        can_allow: dialog.allows_once(),
    })
}

/// Pending permission prompts Desk can show in full on the Swarm screen.
#[tauri::command(async)]
pub fn flow_approvals(app: AppHandle, lock: State<lock::Lock>, flows: State<AppFlows>, run: String) -> Result<Vec<FlowApproval>, String> {
    unlocked(&lock)?;
    let Some(run) = flows.0.runs().into_iter().find(|r| r.id == run) else {
        return Ok(Vec::new());
    };
    let state = app.state::<App>();
    let Ok(tmux) = state.sessions.chat_tmux() else {
        return Ok(Vec::new());
    };
    let mut out = Vec::new();
    for (role_id, r) in &run.roles {
        let waiting = r.phase == Phase::Approval || (r.phase == Phase::Opening && r.turn == TurnState::Approval);
        if waiting
            && let Some(slug) = &r.slug
            && let Some(item) = read_approval(&state, &tmux, role_id, slug)
        {
            out.push(item);
        }
    }
    Ok(out)
}

/// Resolves a waiting swarm agent's permission prompt directly from the Swarm screen (only on explicit human click).
#[tauri::command(async)]
pub fn flow_approve(app: AppHandle, lock: State<lock::Lock>, flows: State<AppFlows>, run: String, role: String, request_id: String, allow: bool) -> Result<(), String> {
    unlocked(&lock)?;
    let expired = || -> String {
        tr!(
            "To pytanie o zgodę nie jest już aktualne. Otwórz sesję, żeby sprawdzić jej stan.",
            "This permission prompt is no longer active. Open the session to check its state."
        )
        .into()
    };
    let slug = flows
        .0
        .runs()
        .into_iter()
        .find(|r| r.id == run)
        .and_then(|r| {
            let entry = r.roles.get(&role)?;
            let waiting = entry.phase == Phase::Approval || (entry.phase == Phase::Opening && entry.turn == TurnState::Approval);
            waiting.then(|| entry.slug.clone()).flatten()
        })
        .ok_or_else(expired)?;
    let state = app.state::<App>();
    if let Some(id) = request_id.strip_prefix("hook:") {
        let now_s = u64::try_from(chrono::Utc::now().timestamp()).unwrap_or_default();
        if !crate::hooks::read_pending_requests(&state.hooks.state_dir, now_s)
            .iter()
            .any(|e| e.id == id && e.slug == slug)
        {
            return Err(expired());
        }
        return crate::hooks::answer_request(&state.hooks.state_dir, id, allow, now_s);
    }
    let tmux = state.sessions.chat_tmux()?;
    let pane = tmux.chat_pane(&slug, &crate::env::home())?;
    if let Some(req_id) = request_id.strip_prefix("term:") {
        let hook_file = state.hooks.state_dir.join(format!("{slug}.json"));
        let current = crate::hooks::read_permission_request(&hook_file).ok_or_else(expired)?;
        if current.id != req_id {
            return Err(expired());
        }
        if allow && (current.tool.is_none() || current.input.is_none() || current.input_truncated) {
            return Err(tr!("Pełna treść pytania nie jest znana. Odpowiedz w sesji.", "The full prompt is not shown. Answer in the session.").into());
        }
        return tmux.answer_chat_permission(&pane, if allow { "Enter" } else { "Escape" }, |_, screen| {
            let live = crate::hooks::read_permission_request(&hook_file).ok_or_else(expired)?;
            if live.id != req_id
                || !crate::mirror::shows_permission_dialog(screen)
                || (allow && !crate::mirror::selected_permission_is_once(screen))
            {
                return Err(expired());
            }
            Ok(())
        });
    }
    if request_id.starts_with("dialog:") {
        let (title, screen) = tmux.chat_screen(&pane)?;
        let dialog = crate::mirror::dialog::Dialog::read(&pane.agent, &title, &screen).ok_or_else(expired)?;
        if dialog_request_id(&pane.agent, dialog.body()) != request_id {
            return Err(expired());
        }
        let key = dialog.key(&pane.agent, allow).ok_or_else(|| {
            tr!("Ten wybór nie jest jednorazowy. Odpowiedz w Terminalu.", "This choice is not a one-time approval. Answer in Terminal.").to_string()
        })?;
        return tmux.answer_chat_permission(&pane, key, |t, s| {
            if crate::mirror::dialog::Dialog::read(&pane.agent, t, s).as_ref() == Some(&dialog) {
                Ok(())
            } else {
                Err(expired())
            }
        });
    }
    Err(expired())
}

/// Legacy process-scoped MCP chat slug (`chat-<32hex>`) that cannot be reopened as a chat.
fn is_ephemeral_chat_slug(s: &str) -> bool {
    s.strip_prefix("chat-").is_some_and(|hex| hex.len() == 32 && hex.bytes().all(|b| b.is_ascii_hexdigit()))
}

/// The chat or session to change a workflow in: the one that wrote it, or empty so the UI opens a new chat.
#[tauri::command(async)]
pub fn flow_edit(app: AppHandle, lock: State<lock::Lock>, flows: State<AppFlows>, project: String, id: String) -> Result<String, String> {
    unlocked(&lock)?;
    let folder = Path::new(&project);
    let _def = flows.0.store.load(folder, &id)?;
    if let Some(author) = flows.0.store.author(folder, &id) {
        if author.starts_with("seschat:") {
            return Ok(author);
        }
        if !author.is_empty() && !is_ephemeral_chat_slug(&author) {
            if app.state::<App>().sessions.has(&author) {
                return Ok(author);
            }
            return Ok(format!("chat:{author}"));
        }
    }
    Ok(String::new())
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
    fn codex_card_checks_trust_on_the_selected_account() {
        let t = tempfile::tempdir().unwrap();
        let home = t.path();
        let project = home.join("project");
        fs::create_dir(&project).unwrap();
        fs::create_dir(home.join(".codex")).unwrap();
        let office = home.join("office");
        fs::create_dir(&office).unwrap();
        let env = [("CODEX_HOME".into(), office.display().to_string())];
        let config = |level| format!("[projects.{}]\ntrust_level = \"{level}\"\n", json!(project));
        fs::write(home.join(".codex/config.toml"), config("trusted")).unwrap();
        let warning = |env| startup_question_warning(!trusts("codex", home, env, &project), false);
        assert!(warning(&[]).is_none());
        assert!(warning(&env).is_some());
        fs::write(office.join("config.toml"), config("untrusted")).unwrap();
        assert!(warning(&env).is_some());
        fs::write(office.join("config.toml"), config("trusted")).unwrap();
        assert!(warning(&env).is_none());
        let bypass = startup_question_warning(false, true).unwrap();
        assert!(bypass.contains("Bypass") && !bypass.contains("zaufanie") && !bypass.contains("trust"));
    }

    #[test]
    fn only_the_swarms_own_opening_copy_inherits_trust_also_after_restart() {
        let t = tempfile::tempdir().unwrap();
        let home = crate::discovery::strip_verbatim_on_windows(t.path().canonicalize().unwrap());
        let project = home.join("project");
        let copy = home.join("copy");
        fs::create_dir_all(project.join("app")).unwrap();
        fs::write(project.join("app/README"), "test").unwrap();
        let git = |args: &[&str]| {
            assert!(crate::background::command("git").arg("-C").arg(&project)
                .args(["-c", "user.name=t", "-c", "user.email=t@example.invalid"])
                .args(args).output().unwrap().status.success());
        };
        git(&["init", "-q"]);
        git(&["add", "app"]);
        git(&["commit", "-q", "-m", "a"]);
        git(&["worktree", "add", "-q", "-b", "wf/copy", copy.to_str().unwrap()]);
        let (project, copy) = (project.join("app"), copy.join("app"));

        let def = parse(&json!({
            "name": "Rój",
            "roles": [{"id": "lead", "agent": "claude", "task": "Podziel."},
                      {"id": "part", "agent": "claude", "task": "Zrób.", "forEach": true}],
            "links": [{"from": "lead", "to": "part"}]
        })).unwrap();
        let mut run = Run::new("run".into(), project.display().to_string(), def, "hash".into(), 1, None, true);
        run.boot = "same-boot".into();
        run.roles.get_mut("lead").unwrap().phase = Phase::Opening;
        run.on(Event::Opened { role: "lead".into(), slug: "own".into(), dir: copy.display().to_string(), branch: Some("wf/copy".into()) }, 2).unwrap();

        let inherits = |run: &Run| opened_project(run, "own", &copy)
            .is_some_and(|p| trusts("claude", &home, &[], p));
        assert!(!inherits(&run));
        // The owner accepts in Claude while the swarm is running.
        fs::write(home.join(".claude.json"), json!({ "projects": {
            project.to_str().unwrap(): { "hasTrustDialogAccepted": true }
        }}).to_string()).unwrap();
        assert!(inherits(&run));

        let mut restored: Run = serde_json::from_slice(&serde_json::to_vec(&run).unwrap()).unwrap();
        restored.reattach("same-boot", 3);
        assert!(inherits(&restored));
        assert!(opened_project(&restored, "other", &copy).is_none());
        assert!(opened_project(&restored, "own", &project).is_none());
        restored.borrowed.insert("own".into());
        assert!(!inherits(&restored));
        restored.borrowed.clear();
        restored.roles.get_mut("lead").unwrap().phase = Phase::Working;
        assert!(!inherits(&restored));
    }

    /// A Claude that asks about `folder`, with "yes" selected or not.
    fn asks(folder: &str, yes: bool) -> String {
        let (no, yes) = if yes { (" ", "❯") } else { ("❯", " ") };
        format!(" Trust this repository?\n {folder}\n Opened from …/robi--2\n\n {no} No, exit\n {yes} Yes, I trust this repository\n\n enter to confirm · esc to cancel")
    }

    #[test]
    fn a_trust_key_the_dialog_dropped_is_sent_again() {
        let (no, yes) = (asks("/p/sklep", false), asks("/p/sklep", true));
        let mut reply = TrustReply::default();
        let mut keys = Vec::new();
        // The screen seen by the poll, and the fresh one just before the key.
        let mut poll = |now, seen: &str, fresh: &str| {
            let key = trust_key("claude", seen).unwrap();
            reply.pending(now, key, || true, |before| {
                let question = key_fits("claude", fresh, key, before)?;
                keys.push((now, key));
                Some(question)
            })
        };
        assert!(poll(0, &no, &no));
        // Too early to say that the key was lost.
        assert!(poll(1_000, &no, &no));
        assert!(poll(2_000, &no, &no));
        // Enter never goes to "No, exit", nor to a question about another folder.
        assert!(poll(4_000, &yes, &no));
        assert!(poll(6_000, &yes, &asks("/p/inny", true)));
        assert!(poll(8_000, &no, &asks("/p/inny", false)));
        assert!(poll(10_000, &yes, &yes));
        // No key after Enter, then the question is left to the owner.
        assert!(poll(12_000, &yes, &yes));
        assert!(poll(14_000, &no, &no));
        assert!(!poll(15_000, &yes, &yes));
        assert_eq!(keys, [(0, "Down"), (2_000, "Down"), (10_000, "Enter")]);
    }

    #[test]
    fn without_consent_a_trust_question_gets_no_key() {
        let mut reply = TrustReply::default();
        for now in [0, 2_000, 4_000] {
            assert!(!reply.pending(now, "Down", || false, |_| panic!("untrusted project got a key")));
        }
        // Consent withdrawn between the keys stops the next one.
        assert!(reply.pending(6_000, "Down", || true, |_| Some("q".into())));
        assert!(!reply.pending(8_000, "Down", || false, |_| panic!("untrusted project got a key")));
    }

    #[test]
    fn only_a_trusted_copy_is_opened_without_a_question() {
        assert_eq!(arguments("antigravity", true, "/k \"x\"", false), ["--settings", r#"{"trustedWorkspaces":["/k \"x\""]}"#]);
        assert!(arguments("antigravity", false, "/k", false).is_empty() && arguments("claude", true, "/k", false).is_empty());
        assert_eq!(arguments("claude", false, "/k", true), ["--allowedTools=mcp__desk__workflow_report"]);
        assert_eq!(arguments("codex", false, "/k", false), ["-c", "check_for_update_on_startup=false"]);
    }

    #[test]
    fn delegated_work_is_trusted_only_in_a_worktree_of_the_trusted_project() {
        let t = tempfile::tempdir().unwrap();
        let home = crate::discovery::strip_verbatim_on_windows(t.path().canonicalize().unwrap());
        let (lead, copy, other) = (home.join("lead"), home.join("copy"), home.join("other"));
        fs::create_dir_all(home.join(".gemini/antigravity-cli")).unwrap();
        let git = |dir: &Path, args: &[&str]| {
            let id = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
            assert!(crate::background::command("git").arg("-C").arg(dir).args(id).args(args).output().unwrap().status.success());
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
