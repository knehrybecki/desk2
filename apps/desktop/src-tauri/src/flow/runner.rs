//! Keeps the runs, gives them the time and the state of their sessions, and does
//! what they ask for through a [`Host`].
use super::checks::Wanted;
use super::copies::{self, CodeCopy, Joined};
use super::def::{Definition, End, MAX_SESSIONS, Role, Seat, Stuck, Task, base, slug as slug_of};
use super::plans::{Due, Plan, due, next};
use super::prompt::{no_post, no_tasks, writes_results};
use super::run::{BUSY, BusKind, CopyRun, Effect, Event, Limit, Phase, Post, Run, RunState, Tested, Turn, TurnState};
use super::store::{FlowView, Store, has_commits, too_old};
use super::tools::{Handed, posted, written};
use crate::owner_events::{What, Word, flow_chat};
use chrono::{Local, TimeZone};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

pub const TICK: Duration = Duration::from_secs(2);
/// Idle cadence when no workflow runs are active and no scheduled start is imminent.
/// Any `start()`, `event()`, or `plan()` still wakes the watcher immediately via `wake`.
const IDLE_TICK: Duration = Duration::from_secs(30);
/// How often the limits of the accounts are read.
const LIMITS_MS: i64 = 60_000;
/// How often the copies of the parts are asked what has changed in them.
const FILES_MS: i64 = 30_000;

/// The place of a run in the list of the owner.
pub fn chat_of(run: &Run) -> String {
    flow_chat(Path::new(&run.project), &run.flow_id, &run.id)
}

/// What the owner changed on the card before the start. It counts for this run only: the
/// workflow itself, and its fingerprint, stay as they are.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct StartOptions {
    pub max_sessions: Option<u8>,
    /// The latest hour it ends at, instead of the one in the workflow.
    pub end_at: Option<String>,
    /// Enable auto-approval (Claude: `auto` mode) for this single run only.
    pub auto_approve: bool,
    /// Confirm folder trust for this single run and its working copies.
    pub trust_folder: bool,
}

impl StartOptions {
    fn set(self, mut def: Definition) -> Result<Definition, String> {
        if let Some(n) = self.max_sessions {
            if !(1..=MAX_SESSIONS).contains(&n) {
                return Err(tr!(format!("Naraz może pracować od 1 do {MAX_SESSIONS} sesji."), format!("From 1 to {MAX_SESSIONS} sessions can work at a time.")));
            }
            def.max_sessions = n;
        }
        if let Some(at) = self.end_at {
            next(&at, 0).ok_or_else(|| bad_hour(&at))?;
            (def.end.at, def.end.hours) = (Some(at), None);
        }
        Ok(def)
    }
}

fn bad_hour(at: &str) -> String {
    tr!(format!("Godzina „{at}” jest nieprawidłowa. Podaj ją jako GG:MM."), format!("The hour \"{at}\" is not valid. Write it as HH:MM."))
}

/// A session that has just been opened.
#[derive(Debug, Clone)]
pub struct Opened {
    pub slug: String,
    pub dir: String,
    pub branch: Option<String>,
}

/// An account a session can work on, as Desk's settings name it.
#[derive(Debug, Clone)]
pub struct AccountName {
    pub agent: String,
    pub id: String,
    pub name: String,
    pub is_default: bool,
}

/// Whether a workflow agent (`claude`, `codex`, `gemini`) is installed and signed in on this Desk.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AvailableAgent {
    pub agent: String,
    pub installed: bool,
    pub signed_in: bool,
}

#[derive(Clone)]
pub struct SessionIdentity {
    pub seat: Seat,
    pub folder: PathBuf,
}

pub trait Host: Send + Sync + 'static {
    fn now_ms(&self) -> i64;
    fn accounts(&self) -> Vec<AccountName>;
    /// Which workflow agents are installed and signed in on this Desk.
    fn available_agents(&self) -> Vec<AvailableAgent> {
        super::def::AGENTS
            .iter()
            .map(|a| AvailableAgent { agent: (*a).into(), installed: true, signed_in: true })
            .collect()
    }
    /// What is known about the limits of the accounts of this run, by `Seat::key`.
    fn limits(&self, run: &Run) -> BTreeMap<String, Limit>;
    /// Account limit readings for an agent before a planned workflow starts.
    fn agent_limits(&self, _agent: &str) -> Vec<(String, Option<Limit>)> {
        vec![]
    }
    fn turns(&self, slugs: &[String]) -> BTreeMap<String, Turn>;
    fn open(&self, run: &Run, role: &Role) -> Result<Opened, String>;
    /// The agent and account of a session that is open on this computer.
    fn spent(&self, _slug: &str) -> Option<u64> { None }
    fn session(&self, slug: &str) -> Option<SessionIdentity>;
    /// `Err(run::BUSY)`: someone writes there right now.
    fn send(&self, slug: &str, text: &str) -> Result<(), String>;
    fn interrupt(&self, slug: &str);
    /// One commit with everything that changed in the copy; `None` when nothing did.
    fn commit(&self, project: &Path, copy: &CopyRun, message: &str, _swarm: bool) -> Result<Option<String>, String>;
    /// The same on a branch of its own, and the copy is clean again.
    fn set_aside(&self, project: &Path, copy: &CopyRun, branch: &str, message: &str) -> Result<Option<String>, String>;
    /// Removes a copy nobody uses and that has no work in it.
    fn drop_empty_copy(&self, run: &Run, copy: &str);
    /// Joins the finished part in `copy` with the work in `into`; that copy comes back too.
    fn join(&self, run: &Run, copy: &str, into: &str, message: &str) -> Result<(CodeCopy, Joined), String>;
    /// Closes a session nobody needs any more.
    fn close(&self, slug: &str);
    /// After a merge, close only idle sessions that still sit in the swarm's own copies.
    fn close_finished(&self, _run: &Run) {}
    /// Removes the copy of a joined part, or says why it stays.
    fn drop_joined(&self, run: &Run, copy: &str, into: &str) -> Result<(), String>;
    /// Removes only the folder of a copy; its branch keeps the work.
    fn drop_folder(&self, run: &Run, copy: &str) -> Result<(), String>;
    /// Files the part in this copy has changed so far; `None` when that cannot be said.
    fn touched(&self, project: &Path, copy: &CopyRun) -> Option<Vec<String>>;
    /// Runs these tests in the background and stops all others. What has ended, by run and copy.
    fn test(&self, wanted: Vec<Wanted>) -> Vec<(String, String, Tested)>;
    /// `quiet`: only for a silence, which keeps it for the morning.
    fn notify(&self, word: Word, quiet: bool);
    fn changed(&self, run: &Run);
    /// What the session wrote in the turn that has ended, once: the next call finds nothing.
    fn answer(&self, slug: &str) -> Option<String>;
    /// Why these sessions could not hand their work in, said before they start.
    fn can_run(&self, def: &Definition) -> Result<(), String>;
    /// The hours of planned starts have changed.
    fn planned(&self);
    /// Holds the computer awake, whatever the owner set for it.
    fn keep_awake(&self, on: bool);
    /// How full the battery is, when the computer runs on it.
    fn battery(&self) -> Option<u8>;
    /// Will this agent stop to ask for permission before it runs a command?
    fn asks(&self, agent: &str) -> bool;
    /// Whether at least one swarm agent has not yet trusted `project`.
    fn needs_trust(&self, _project: &Path, _def: &Definition) -> bool { false }
    fn startup_warning(&self, _project: &Path, _def: &Definition) -> Option<String> { None }
    /// Which start of the computer this is; empty when that is not known.
    fn boot(&self) -> String;
    /// Is `text` the last message the session got? `None`: its conversation is not known.
    fn heard(&self, slug: &str, text: &str) -> Option<bool>;
    /// What the session did so far, put together from its conversation and its folder.
    fn brief(&self, slug: &str, dir: &Path) -> String;
    /// A session wrote or corrected a workflow: its card goes to the owner.
    fn drafted(&self, card: &FlowView);
}

fn session_project(project: &Path, identity: &SessionIdentity, slug: &str) -> Result<(), String> {
    if !crate::orchestrator::same_project(project, &identity.folder) {
        return Err(tr!(
            format!("Sesja „{slug}” należy do innego projektu."),
            format!("The session \"{slug}\" belongs to another project.")
        ));
    }
    Ok(())
}

pub(super) fn borrowed_session(host: &dyn Host, project: &Path, role: &Role, slug: &str) -> Result<(), String> {
    let identity = host.session(slug).ok_or_else(|| not_open(slug))?;
    session_project(project, &identity, slug)?;
    let normalize = |account: &Option<String>| account.clone().filter(|id| {
        !host.accounts().iter().any(|a| a.agent == role.agent && a.id == *id && a.is_default)
    });
    if identity.seat.agent != role.agent || normalize(&identity.seat.account) != normalize(&role.account) {
        return Err(tr!(
            format!("Sesja „{slug}” działa na innym agencie lub koncie niż na karcie. Popraw workflow."),
            format!("The session \"{slug}\" uses a different agent or account from the card. Correct the workflow.")
        ));
    }
    Ok(())
}

struct Slot {
    run: Run,
    /// The run as it was last written down.
    saved: String,
}

impl Slot {
    fn on(&mut self, ev: Event, now: i64) -> Result<(), String> {
        let before = self.run.state;
        let effects = self.run.on(ev, now)?;
        self.run.pending.extend(effects);
        let Run { state, name, reason, .. } = &self.run;
        let ends = match state {
            _ if before == *state => None,
            RunState::Done => Some(Effect::notify(What::Finished, name, reason)),
            // With "ask" its questions have been told one by one.
            RunState::Waiting if self.run.def.stuck != Stuck::Zapytaj => Some(Effect::quiet(What::Question, name, reason)),
            _ => None,
        };
        self.run.pending.extend(ends);
        Ok(())
    }

    /// Writes the run down if anything in it is new.
    fn keep(&mut self, store: &Store) -> bool {
        let text = |r: &Run| serde_json::to_string(r).unwrap_or_default();
        if text(&self.run) == self.saved {
            return false;
        }
        self.run.seq += 1;
        self.saved = text(&self.run);
        if let Err(e) = store.save_run(&self.run) {
            eprintln!("workflow: run {} not saved: {e}", self.run.id);
        }
        true
    }
}

pub struct Flows {
    pub host: Arc<dyn Host>,
    pub store: Store,
    slots: Mutex<Vec<Slot>>,
    /// A run asked for something between two looks.
    news: Mutex<bool>,
    wake: Condvar,
    /// When the limits were last read, for each run.
    limits_ms: Mutex<BTreeMap<String, i64>>,
    /// The same for the files its parts have changed.
    files_ms: Mutex<BTreeMap<String, i64>>,
    /// The computer is being held awake.
    awake: Mutex<bool>,
    plans: Mutex<Vec<Plan>>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Why no Manager may start another swarm in this project now: one that a Manager started has not ended.
fn led_by_manager(slots: &[Slot], project: &Path) -> Option<String> {
    let run = slots.iter().map(|s| &s.run).filter(|r| r.active() && r.manager.is_some())
        .find(|r| crate::orchestrator::same_project(project, Path::new(&r.project)))?;
    let name = &run.name;
    Some(tr!(
        format!("w tym projekcie działa już rój „{name}”, który uruchomił Kierownik"),
        format!("the swarm \"{name}\", which a Manager started, still works in this project")
    ))
}

impl Flows {
    pub fn new(host: Arc<dyn Host>, store: Store) -> Arc<Self> {
        let (now, boot) = (host.now_ms(), host.boot());
        let slots = store
            .load_runs()
            .into_iter()
            .map(|mut run| {
                let saved = serde_json::to_string(&run).unwrap_or_default();
                run.reattach(&boot, now);
                let mut slot = Slot { run, saved };
                if slot.run.state == RunState::Done && slot.run.def.is_swarm() && slot.run.outcome.is_none() {
                    let _ = slot.on(Event::Tick(BTreeMap::new()), now);
                }
                slot.keep(&store);
                slot
            })
            .collect();
        Arc::new(Self {
            host,
            plans: Mutex::new(store.load_plans()),
            store,
            slots: Mutex::new(slots),
            news: Mutex::default(),
            wake: Condvar::new(),
            limits_ms: Mutex::default(),
            files_ms: Mutex::default(),
            awake: Mutex::default(),
        })
    }

    /// How long `watch()` may sleep before the next tick: 2 s while any run is active or
    /// has pending work, otherwise up to 30 s bounded by the nearest scheduled plan.
    fn next_wait(&self) -> Duration {
        let active = lock(&self.slots)
            .iter()
            .any(|s| s.run.active() || !s.run.pending.is_empty() || s.run.proving_main().is_some());
        if active {
            return TICK;
        }
        let now = self.host.now_ms();
        let soonest = lock(&self.plans)
            .iter()
            .filter_map(|p| p.next_ms)
            .min();
        match soonest {
            Some(at) if at <= now => TICK,
            Some(at) => Duration::from_millis((at - now) as u64).clamp(TICK, IDLE_TICK),
            None => IDLE_TICK,
        }
    }

    /// The thread that keeps every run going.
    pub fn watch(self: &Arc<Self>) {
        let flows = self.clone();
        let work = move || {
            flows.drop_empty_copies();
            loop {
                let one = std::panic::AssertUnwindSafe(|| flows.tick());
                if std::panic::catch_unwind(one).is_err() {
                    eprintln!("workflow: a step panicked");
                }
                let wait = flows.next_wait();
                let until = Instant::now() + wait;
                loop {
                    let left = until.saturating_duration_since(Instant::now());
                    let (mut news, _) = flows.wake.wait_timeout_while(lock(&flows.news), left, |n| !*n).unwrap_or_else(|e| e.into_inner());
                    if !std::mem::take(&mut *news) {
                        break;
                    }
                    drop(news);
                    let one = std::panic::AssertUnwindSafe(|| flows.do_queued());
                    let _ = std::panic::catch_unwind(one);
                    // When waking from the long idle wait, recompute next_wait() immediately.
                    if wait > TICK {
                        break;
                    }
                }
            }
        };
        if let Err(e) = std::thread::Builder::new().name("flows".into()).spawn(work) {
            eprintln!("workflow: no thread: {e}");
        }
    }

    /// The definition as it is on the disk, if it is still the one the owner was shown.
    fn shown(&self, project: &Path, id: &str, hash: &str) -> Result<Definition, String> {
        let def = self.store.load(project, id)?;
        if def.hash() == hash {
            return Ok(def);
        }
        Err(if def.is_swarm() {
            tr!(
                "Rój zmienił się od czasu pokazania karty. Sprawdź nową wersję i kliknij jeszcze raz.",
                "The swarm has changed since the card was shown. Check the new version and click again."
            )
        } else {
            tr!(
                "Workflow zmienił się od czasu pokazania karty. Sprawdź nową wersję i kliknij jeszcze raz.",
                "The workflow has changed since the card was shown. Check the new version and click again."
            )
        }
        .into())
    }

    /// Only the owner's click leads here, now or on an hour they confirmed. A Manager comes in by `start_by`.
    pub fn start(&self, project: &Path, id: &str, hash: &str) -> Result<String, String> {
        self.start_with(project, id, hash, StartOptions::default())
    }

    /// Whether `slug` is an open session belonging to a running swarm.
    pub fn is_swarm_session(&self, slug: &str) -> bool {
        lock(&self.slots).iter().any(|s| {
            s.run.active()
                && s.run.def.is_swarm()
                && (s.run.roles.values().any(|r| r.slug.as_deref() == Some(slug))
                    || s.run.sessions.contains_key(slug))
        })
    }

    /// The same with what the owner has changed on the card.
    pub fn start_with(&self, project: &Path, id: &str, hash: &str, options: StartOptions) -> Result<String, String> {
        self.start_by(project, id, hash, options, None)
    }

    /// What the session `slug` has just made and wants to start itself: its project, the definition, and why the card
    /// has to wait for the owner whoever asks. Whether this session may start anything is not decided here
    /// (`mcp/manager.rs`).
    pub fn own_draft(&self, slug: &str, folder: &Path, id: &str, hash: &str) -> Result<(PathBuf, Definition, Option<String>), String> {
        let project = self.project_of(slug, folder);
        let def = self.store.load(&project, id)?;
        let why = if self.store.author(&project, id).as_deref() != Some(slug) {
            Some(tr!("ten plan nie powstał przed chwilą w tej rozmowie", "this plan was not made just now in this conversation").to_string())
        } else if def.hash() != hash {
            Some(tr!("plan zmienił się od czasu pokazania karty", "the plan has changed since the card was shown").into())
        } else if !def.is_swarm() {
            Some(tr!("to nie jest rój", "this is not a swarm").into())
        } else if def.roles.iter().any(|r| r.session.is_some()) {
            Some(tr!("plan używa otwartej już sesji właściciela", "the plan uses a session that the owner has open").into())
        } else if def.start_at.is_some() {
            Some(tr!("plan ma godzinę startu, a tę potwierdza właściciel", "the plan has an hour to start at, and the owner confirms that").into())
        } else {
            led_by_manager(&lock(&self.slots), &project)
        };
        Ok((project, def, why))
    }

    /// `manager`: the tile of the Manager that starts it by itself. Everything else is the same as for a click.
    pub fn start_by(&self, project: &Path, id: &str, hash: &str, options: StartOptions, manager: Option<&str>) -> Result<String, String> {
        let (auto_approve, trust_folder) = (options.auto_approve, options.trust_folder);
        let def = options.set(self.shown(project, id, hash)?)?;
        self.host.can_run(&def)?;
        let (now, git) = (self.host.now_ms(), has_commits(project));
        if def.is_swarm() && !git {
            return Err(tr!(
                "Agenci mają tu pracować obok siebie, każdy w swojej kopii kodu. Do tego projekt musi mieć gita i choć jeden commit.",
                "The agents are to work side by side here, each in its own code copy. For that the project needs git and at least one commit."
            )
            .into());
        }
        let folder = project.to_string_lossy().into_owned();
        let run_id = {
            let mut slots = lock(&self.slots);
            if slots.iter().any(|s| s.run.active() && s.run.flow_id == def.id && s.run.project == folder) {
                return Err(if def.is_swarm() {
                    tr!("Ten rój już działa.", "This swarm is already running.")
                } else {
                    tr!("Ten workflow już działa.", "This workflow is already running.")
                }
                .into());
            }
            // Asked again under the lock: two starts at once must not both pass.
            if let Some(why) = manager.and_then(|_| led_by_manager(&slots, project)) {
                return Err(why);
            }
            if let Some(other) = slots.iter().find(|s| !git && s.run.active() && s.run.project == folder) {
                let name = &other.run.name;
                return Err(tr!(
                    format!("W tym folderze pracuje już workflow „{name}”. Bez gita sesje nie mają osobnych kopii, więc poczekaj, aż skończy, albo go zatrzymaj."),
                    format!("The workflow \"{name}\" is already working in this folder. Without git the sessions have no copies of their own, so wait until it ends or stop it.")
                ));
            }
            self.open_already(&slots, project, &def, None)?;
            let run_id = new_id(&def.id, now, |id| slots.iter().any(|s| s.run.id == id));
            let end = end_at(&def.end, now, now);
            let mut run = Run::new(run_id.clone(), folder, def, hash.into(), now, end, git);
            run.boot = self.host.boot();
            run.manager = manager.map(Into::into);
            // Only the checked Manager path supplies a lead. Its approval is scoped to this run.
            run.auto_approve = auto_approve || manager.is_some();
            run.trust_folder = trust_folder;
            slots.push(Slot { run, saved: String::new() });
            let runs: Vec<Run> = slots.iter().map(|s| s.run.clone()).collect();
            for old in too_old(&runs) {
                self.store.forget_run(&old);
                slots.retain(|s| s.run.id != old);
            }
            run_id
        };
        self.drop_empty_copies();
        self.event(&run_id, Event::Tick(BTreeMap::new()))?;
        Ok(run_id)
    }

    /// The owner's own sessions the workflow counts on are there and work in no other one.
    fn open_already(&self, slots: &[Slot], project: &Path, def: &Definition, current: Option<&str>) -> Result<(), String> {
        for role in &def.roles {
            let Some(slug) = &role.session else { continue };
            if let Some(other) = slots.iter().find(|s| {
                Some(s.run.id.as_str()) != current && s.run.active()
                    && (s.run.slugs().contains(slug) || s.run.def.roles.iter().any(|r| r.session.as_ref() == Some(slug)))
            }) {
                let name = &other.run.name;
                return Err(tr!(
                    format!("Sesja „{slug}” pracuje już w workflow „{name}”. Poczekaj, aż skończy."),
                    format!("The session \"{slug}\" already works in the workflow \"{name}\". Wait until it ends.")
                ));
            }
            borrowed_session(self.host.as_ref(), project, role, slug)?;
        }
        Ok(())
    }

    /// Gives a running workflow the version the owner was just shown.
    pub fn apply(&self, run: &str, hash: &str) -> Result<(), String> {
        let found = lock(&self.slots).iter().find(|s| s.run.id == run).map(|s| (s.run.project.clone(), s.run.flow_id.clone(), s.run.started_ms));
        let (project, id, started) = found.ok_or_else(no_such_run)?;
        let def = self.shown(Path::new(&project), &id, hash)?;
        let end_at_ms = end_at(&def.end, started, self.host.now_ms());
        self.event(run, Event::Apply { def: Box::new(def), end_at_ms })
    }

    pub fn event(&self, run: &str, ev: Event) -> Result<(), String> {
        let mut slots = lock(&self.slots);
        if matches!(&ev, Event::Apply { .. } | Event::Fix { .. }) {
            let current = &slots.iter().find(|s| s.run.id == run).ok_or_else(no_such_run)?.run;
            let def = match &ev {
                Event::Apply { def, .. } => def.as_ref(),
                _ => &current.def,
            };
            self.open_already(&slots, Path::new(&current.project), def, Some(run))?;
        }
        count_others(&mut slots, run);
        slots.iter_mut().find(|s| s.run.id == run).ok_or_else(no_such_run)?.on(ev, self.host.now_ms())?;
        self.keep(slots, Some(run));
        *lock(&self.news) = true;
        self.wake.notify_all();
        Ok(())
    }

    /// The project a session works on. One of a run sits in a copy of it.
    pub fn project_of(&self, slug: &str, folder: &Path) -> PathBuf {
        let own = |s: &&Slot| !s.run.borrowed.contains(slug) && s.run.slugs().iter().any(|s| s == slug);
        let of_run = lock(&self.slots).iter().rev().find(own).map(|s| s.run.project.clone().into());
        of_run.unwrap_or_else(|| folder.into())
    }

    /// Writes a workflow down and shows its card; true when the workflow is running now.
    pub fn draft(&self, slug: &str, folder: &Path, def: &Definition) -> Result<(FlowView, bool), String> {
        let project = self.project_of(slug, folder);
        let foreign = self.store.load(&project, &def.id).is_ok() && self.store.author(&project, &def.id).as_deref() != Some(slug);
        let mut def = def.clone();
        for role in &mut def.roles {
            let Some(session) = &mut role.session else { continue };
            if session == "self" {
                *session = slug.into();
            }
            // Whatever the agent assumed: the card shows what really runs there.
            let identity = self.host.session(session).ok_or_else(|| not_open(session))?;
            session_project(&project, &identity, session)?;
            let seat = identity.seat;
            (role.agent, role.account, role.model, role.effort) = (seat.agent, seat.account, None, None);
        }
        let def = &def;
        let mut card = self.store.save_draft(&project, def, slug)?;
        self.host.drafted(&card);
        if foreign {
            card.warnings.push(tr!(
                format!("Zastąpiono workflow „{}”, ułożony w innej sesji. Jeśli to miał być osobny workflow, wyślij go z innym id i przywróć tamten.", def.id),
                format!("This replaced the workflow \"{}\", made in another session. If it was meant to be a separate one, send it with another id and restore that one.", def.id)
            ));
        }
        let runs = lock(&self.slots).iter().any(|s| s.run.active() && s.run.flow_id == card.id && s.run.project == card.project);
        Ok((card, runs))
    }

    /// Results that sessions without Desk's tools wrote at the end of their answer.
    fn read_answers(&self, run: &str, turns: &BTreeMap<String, Turn>) {
        let idle = |slug: &String| turns.get(slug).is_some_and(|t| t.state == TurnState::Idle);
        let writes = |s: &Slot, id: &str| s.run.to_open(id).is_some_and(|role| writes_results(&s.run, &role));
        let waiting: Vec<String> = lock(&self.slots)
            .iter()
            .filter(|s| s.run.id == run)
            .flat_map(|s| s.run.roles.iter().filter(|(id, r)| matches!(r.phase, Phase::Working | Phase::Handing) && writes(s, id)))
            .filter_map(|(_, r)| r.slug.clone().filter(idle))
            .collect();
        for slug in waiting {
            let Some(answer) = self.host.answer(&slug) else { continue };
            self.read_posts(run, &slug, &answer);
            // What does not fit is not an answer: the session gets a reminder, as for none at all.
            let Some(handed) = written(&answer) else { continue };
            // The answer stays there after its tasks have been taken.
            let known = |t: &[Task]| lock(&self.slots).iter().any(|s| s.run.id == run && s.run.has_tasks(t));
            if matches!(&handed, Ok(Handed::Tasks(t)) if known(t)) {
                continue;
            }
            let gives = matches!(handed, Err(_) | Ok(Handed::Tasks(_)));
            if let Err(why) = handed.and_then(|h| self.hand_in(&slug, h)) {
                eprintln!("workflow {run}: what {slug} wrote was not taken: {why}");
                if gives {
                    self.refuse(run, &slug, no_tasks(&why));
                }
            }
        }
    }

    /// What a session without tools has for the board.
    fn read_posts(&self, run: &str, slug: &str, answer: &str) {
        for post in posted(answer) {
            let again = |p: &Post| {
                let slots = lock(&self.slots);
                let found = slots.iter().find(|s| s.run.id == run).and_then(|s| Some((&s.run, s.run.role_of(slug)?)));
                found.zip(p.text.as_ref()).is_some_and(|((run, role), text)| run.has_posted(role, text))
            };
            if post.as_ref().is_ok_and(again) {
                continue;
            }
            if let Err(why) = post.and_then(|p| self.board(slug, p, false)) {
                eprintln!("workflow {run}: the post of {slug} was not taken: {why}");
                self.refuse(run, slug, no_post(&why));
            }
        }
    }

    fn refuse(&self, run: &str, slug: &str, why: String) {
        let role = lock(&self.slots).iter().find(|s| s.run.id == run).and_then(|s| s.run.role_of(slug).map(str::to_string));
        if let Some(role) = role {
            let _ = self.event(run, Event::Refused { role, why });
        }
    }

    /// The run a session has a role in, and that role.
    fn place_of(&self, slug: &str) -> Option<(String, String)> {
        lock(&self.slots).iter().filter(|s| s.run.active()).find_map(|s| Some((s.run.id.clone(), s.run.role_of(slug)?.to_string())))
    }

    /// One call of the shared board. `sees`: the answer gets to the session, which has then
    /// read what is in it.
    pub fn board(&self, slug: &str, post: Post, sees: bool) -> Result<Value, String> {
        let (run, role) = self.place_of(slug).ok_or_else(|| tr!("Ta sesja nie należy do żadnego działającego workflow.", "This session belongs to no running workflow.").to_string())?;
        let look = |slots: &[Slot]| slots.iter().find(|s| s.run.id == run).map(|s| s.run.board(&role, &post));
        let shown = look(&lock(&self.slots)).ok_or_else(no_such_run)?;
        let read = if sees { shown.read } else { 0 };
        self.event(&run, Event::Board { role: role.clone(), text: post.text.clone(), wait: post.wait, read })?;
        let note = lock(&self.slots).iter().find(|s| s.run.id == run).map(|s| s.run.about_board(&role, &post, &shown));
        Ok(json!({ "messages": shown.posts, "next": shown.next, "note": note }))
    }

    /// What a session handed in through `workflow_report`; the answer is for that session.
    pub fn hand_in(&self, slug: &str, handed: Handed) -> Result<String, String> {
        let (run, role) = self.place_of(slug).ok_or_else(|| tr!("Ta sesja nie ma teraz sprawy do oddania.", "This session has nothing to hand in right now.").to_string())?;
        let report = match handed {
            Handed::Result(report) => report,
            Handed::Description(text) => {
                self.event(&run, Event::HandedOff { role, text })?;
                return Ok(tr!("Opis przyjęty. Zakończ turę, sprawę dokończy następna sesja.", "The description is in. End your turn, the next session finishes the case.").into());
            }
            Handed::Tasks(tasks) => {
                let new = tasks.len();
                self.event(&run, Event::Tasks { role, tasks })?;
                let slots = lock(&self.slots);
                let (all, max) = slots.iter().find(|s| s.run.id == run).map_or((new, new), |s| (s.run.tasks().count(), s.run.def.max_tasks as usize));
                let (first, left) = (all + 1 - new.min(all), max.saturating_sub(all));
                return Ok(tr!(
                    format!("Zadania dodane, numery {first}–{all}. Możesz dodać jeszcze {left}. Zakończ turę bez oddawania wyniku: Desk obudzi Cię, gdy się skończą."),
                    format!("The tasks are in, numbers {first}–{all}. You can add {left} more. End your turn without handing in a result: Desk wakes you when they are done.")
                ));
            }
        };
        let (asks, result) = (report.question.is_some(), slug_of(&report.result));
        self.event(&run, Event::Reported { role: role.clone(), report })?;
        if asks {
            return Ok(tr!("Pytanie zapisane. Zakończ turę, sprawa wróci razem z odpowiedzią.", "The question is written down. End your turn, the case comes back with the answer.").into());
        }
        let mut next: Vec<String> = Vec::new();
        if let Some(s) = lock(&self.slots).iter().find(|s| s.run.id == run) {
            for l in s.run.def.links.iter().filter(|l| l.from == base(&role) && l.on == result) {
                let name = format!("„{}”", s.run.role_name(&l.to));
                if !next.contains(&name) {
                    next.push(name);
                }
            }
        }
        Ok(if next.is_empty() {
            tr!("Wynik przyjęty. Zakończ turę.", "The result is in. End your turn.").into()
        } else {
            let next = next.join(", ");
            tr!(format!("Przekazane do {next}. Zakończ turę."), format!("Handed over to {next}. End your turn."))
        })
    }

    pub fn tick(&self) {
        self.start_planned();
        self.do_queued();
        self.look();
        self.do_queued();
        self.hold_mac();
    }

    /// The owner's click on an hour is their consent to that one version.
    pub fn plan(&self, project: &Path, id: &str, hash: &str, at: &str, daily: bool) -> Result<(), String> {
        self.host.can_run(&self.shown(project, id, hash)?)?;
        let next_ms = next(at, self.host.now_ms()).ok_or_else(|| bad_hour(at))?;
        let plan = Plan { project: project.into(), id: id.into(), hash: hash.into(), at: at.into(), daily, next_ms: Some(next_ms), why: None, min_limit_reserve_pct: 30, stop_after_empty_runs: true, consecutive_empty_runs: 0 };
        self.change_plans(|all| {
            all.retain(|p| !p.of(project, id));
            all.push(plan);
        })
    }

    pub fn unplan(&self, project: &Path, id: &str) -> Result<(), String> {
        self.change_plans(|all| all.retain(|p| !p.of(project, id)))
    }

    /// Nothing changes unless it could be written down.
    fn change_plans(&self, change: impl FnOnce(&mut Vec<Plan>)) -> Result<(), String> {
        let mut plans = lock(&self.plans);
        let mut new = plans.clone();
        change(&mut new);
        self.store.save_plans(&new)?;
        *plans = new;
        drop(plans);
        *lock(&self.news) = true;
        self.wake.notify_all();
        self.host.planned();
        Ok(())
    }

    /// Starts what the owner has set for this hour, or says why it did not start.
    fn start_planned(&self) {
        let now = self.host.now_ms();
        let ready: Vec<Plan> = lock(&self.plans).iter().filter(|p| due(p, now) != Due::No).cloned().collect();
        for plan in ready {
            let def = self.store.load(&plan.project, &plan.id);
            let changed = def.as_ref().is_ok_and(|d| d.hash() != plan.hash);
            let why = if due(&plan, now) == Due::Missed {
                let at = &plan.at;
                Some(tr!(
                    format!("Nie ruszył o {at}, bo Mac spał albo Desk był zamknięty."),
                    format!("It did not start at {at}: the Mac was asleep or Desk was closed.")
                ))
            } else if changed {
                Some(
                    tr!(
                        "Workflow zmienił się od czasu ustawienia godziny. Sprawdź go i potwierdź godzinę jeszcze raz.",
                        "The workflow has changed since the hour was set. Check it and confirm the hour again."
                    )
                    .into(),
                )
            } else {
                let reserve_why = if plan.min_limit_reserve_pct > 0 {
                    let agent = def
                        .as_ref()
                        .ok()
                        .and_then(|d| d.roles.first().map(|r| r.agent.as_str()))
                        .unwrap_or("claude");
                    let readings = self.host.agent_limits(agent);
                    match super::limits::check_reserve(plan.min_limit_reserve_pct, None, true, &readings) {
                        super::limits::ReserveDecision::Wait { left_pct, required_pct, .. } => Some(tr!(
                            format!("Czeka na zapas limitu: zostało {left_pct}%, wymagane {required_pct}%."),
                            format!("Waiting for limit reserve: {left_pct}% left, {required_pct}% required.")
                        )),
                        super::limits::ReserveDecision::Allow { .. } | super::limits::ReserveDecision::Unknown => None,
                    }
                } else {
                    None
                };
                reserve_why.or_else(|| self.start(&plan.project, &plan.id, &plan.hash).err())
            };
            let saved = self.change_plans(|all| {
                // The owner may have set another hour in the meantime.
                let Some(i) = all.iter().position(|p| *p == plan) else { return };
                if why.is_none() && !plan.daily {
                    all.remove(i);
                } else {
                    all[i].go_on(why.clone(), now);
                    if changed {
                        all[i].next_ms = None;
                    }
                }
            });
            if let Err(e) = saved {
                eprintln!("workflow: the planned starts were not saved: {e}");
                // Not once more every two seconds.
                lock(&self.plans).retain(|p| *p != plan);
            }
            if let Some(why) = why {
                let title = def.as_ref().map_or(&plan.id, |d| &d.name);
                // Beside the run that may still go on.
                let chat = flow_chat(&plan.project, &plan.id, "start");
                self.host.notify(Word { chat: &chat, what: What::Failed, title, body: &why, project: &plan.project.to_string_lossy() }, false);
            }
        }
    }

    /// Records whether a scheduled workflow run produced any result; pauses the schedule after 3 empty runs in a row.
    pub fn record_plan_outcome(&self, project: &Path, id: &str, empty: bool) {
        let _ = self.change_plans(|all| {
            let Some(plan) = all.iter_mut().find(|p| p.of(project, id)) else { return };
            if empty {
                plan.consecutive_empty_runs = plan.consecutive_empty_runs.saturating_add(1);
                if plan.stop_after_empty_runs && plan.consecutive_empty_runs >= 3 {
                    plan.next_ms = None;
                    plan.why = Some(
                        tr!(
                            "Wstrzymany: 3 puste przebiegi z rzędu.",
                            "Paused: 3 empty runs in a row."
                        )
                        .into(),
                    );
                }
            } else {
                plan.consecutive_empty_runs = 0;
            }
        });
    }

    /// Does a workflow go on by itself now?
    pub fn works(&self) -> bool {
        lock(&self.slots).iter().any(|s| s.run.works())
    }

    /// Is there work that sleep would break off, or a start it would miss?
    pub fn needs_mac(&self) -> bool {
        let work = lock(&self.slots).iter().any(|s| s.run.works() || !s.run.pending.is_empty());
        work || lock(&self.plans).iter().any(|p| p.next_ms.is_some())
    }

    fn hold_mac(&self) {
        let (needs, mut awake) = (self.needs_mac(), lock(&self.awake));
        if *awake != needs {
            *awake = needs;
            self.host.keep_awake(needs);
        }
    }

    /// Looks at the sessions of every run; what follows from it waits in `pending`.
    fn look(&self) {
        let active: Vec<_> = lock(&self.slots).iter().filter(|s| s.run.active()).map(|s| (s.run.id.clone(), s.run.slugs())).collect();
        for (run, slugs) in active {
            self.read_limits(&run);
            let turns = self.host.turns(&slugs);
            self.read_answers(&run, &turns);
            let _ = self.event(&run, Event::Tick(turns));
            self.read_files(&run);
        }
        self.run_tests();
    }

    /// Which files the parts of a swarm have changed: two of them may meet in the same one.
    fn read_files(&self, id: &str) {
        let now = self.host.now_ms();
        let run = lock(&self.slots).iter().find(|s| s.run.id == id && s.run.def.is_swarm()).map(|s| s.run.clone());
        let Some(run) = run.filter(|_| lock(&self.files_ms).get(id).is_none_or(|last| now - last >= FILES_MS)) else { return };
        lock(&self.files_ms).insert(id.into(), now);
        let parts = run.copies.iter().filter(|(_, c)| c.into.is_some() && !c.over && c.path.is_some());
        let touched: BTreeMap<String, Vec<String>> = parts.filter_map(|(name, c)| Some((name.clone(), self.host.touched(Path::new(&run.project), c)?))).collect();
        if touched.values().any(|files| !files.is_empty()) {
            let _ = self.event(id, Event::Touched(touched));
        }
    }

    /// After a restart of Desk they start from the beginning: nobody saw how they ended.
    fn run_tests(&self) {
        let of = |run: &Run| -> Vec<Wanted> {
            let running = run.copies.iter().filter(|(name, c)| !c.retired && run.testing(name));
            let one = |(name, c): (&String, &CopyRun)| {
                Some(Wanted {
                    run: run.id.clone(),
                    copy: name.clone(),
                    since_ms: c.tests.as_ref()?.since_ms,
                    project: (&run.project).into(),
                    dir: c.path.as_ref()?.into(),
                    branch: c.branch.clone()?,
                    commands: run.def.tests.clone(),
                    allowed: c.tests.as_ref()?.allowed.clone(),
                    revision: run.main.as_ref().filter(|_| run.proving_main() == Some(name)).map(|m| m.tip.clone()),
                })
            };
            running.filter_map(one).collect()
        };
        let wanted = lock(&self.slots).iter().filter(|s| s.run.active() || s.run.proving_main().is_some()).flat_map(|s| of(&s.run)).collect();
        for (run, copy, result) in self.host.test(wanted) {
            let _ = self.event(&run, Event::Tested { copy, result });
        }
    }

    fn read_limits(&self, id: &str) {
        let now = self.host.now_ms();
        if lock(&self.limits_ms).get(id).is_some_and(|last| now - last < LIMITS_MS) {
            return;
        }
        lock(&self.limits_ms).insert(id.into(), now);
        let run = lock(&self.slots).iter().find(|s| s.run.id == id).map(|s| s.run.clone());
        let Some(run) = run else { return };
        let limits = self.host.limits(&run);
        let tokens: BTreeMap<String, u64> = run.sessions.iter().filter(|(_, s)| s.closed_ms.is_none())
            .filter_map(|(slug, _)| Some((slug.clone(), self.host.spent(slug)?))).collect();
        if !tokens.is_empty() {
            let _ = self.event(id, Event::Usage(tokens));
        }
        if !limits.is_empty() {
            let _ = self.event(id, Event::Limits(limits));
        }
    }

    fn do_queued(&self) {
        while self.do_one() {}
    }

    /// Does the first thing some run waits for. It leaves `pending` in the same save as
    /// what came of it, so Desk may go down at any moment. False: nothing is waiting.
    fn do_one(&self) -> bool {
        let (run, effect, again) = {
            let mut slots = lock(&self.slots);
            let Some(slot) = slots.iter_mut().find(|s| !s.run.pending.is_empty()) else { return false };
            let Some(effect) = slot.run.pending.front().cloned() else { return false };
            if !slot.run.wants(&effect) {
                slot.run.pending.pop_front();
                slot.run.doing = false;
                self.keep(slots, None);
                return true;
            }
            let again = slot.run.doing;
            slot.run.doing = effect.reaches_a_session();
            let run = slot.run.clone();
            let id = run.id.clone();
            if matches!(effect, Effect::Forward { .. } | Effect::Back { .. })
                && let Err(why) = self.store.save_run(&run)
            {
                eprintln!("workflow {id}: main cannot move before the run is saved: {why}");
                return false;
            }
            self.keep(slots, Some(&id));
            (run, effect, again)
        };
        let tokens = match &effect {
            Effect::Close { slug } => self.host.spent(slug).map(|total| (slug.clone(), total)),
            _ => None,
        };
        let baseline = match (&effect, run.def.is_swarm()) {
            (Effect::Open { role }, true) => run.to_open(role).and_then(|r| r.session).and_then(|slug| {
                self.host.spent(&slug).map(|total| (slug, total))
            }),
            _ => None,
        };
        let answer = self.perform(&run, effect, again);
        let mut slots = lock(&self.slots);
        count_others(&mut slots, &run.id);
        if let Some(slot) = slots.iter_mut().find(|s| s.run.id == run.id) {
            slot.run.pending.pop_front();
            slot.run.doing = false;
            if let Some((slug, total)) = tokens {
                let _ = slot.on(Event::Usage(BTreeMap::from([(slug, total)])), self.host.now_ms());
            }
            if let Some(ev) = answer
                && let Err(e) = slot.on(ev, self.host.now_ms())
            {
                eprintln!("workflow {}: {e}", run.id);
            }
            if let Some((slug, total)) = baseline {
                let _ = slot.on(Event::Usage(BTreeMap::from([(slug, total)])), self.host.now_ms());
            }
        }
        self.keep(slots, Some(&run.id));
        true
    }

    /// Writes down what is new, in one run or in all, and tells the screens.
    fn keep(&self, mut slots: MutexGuard<'_, Vec<Slot>>, id: Option<&str>) {
        let of = |s: &&mut Slot| id.is_none_or(|id| s.run.id == id);
        let changed: Vec<Run> = slots.iter_mut().filter(of).filter_map(|s| s.keep(&self.store).then(|| s.run.clone())).collect();
        drop(slots);
        for run in changed {
            self.host.changed(&run);
        }
    }

    /// Desk went down while it did this. Did it still get to the session?
    fn already_done(&self, effect: &Effect) -> Option<Option<Event>> {
        let state = |slug: &String| self.host.turns(std::slice::from_ref(slug)).get(slug).map(|t| t.state);
        match effect {
            Effect::Send { role, slug, text } => {
                let working = matches!(state(slug), Some(TurnState::Working | TurnState::Approval));
                self.host.heard(slug, text).unwrap_or(working).then(|| Some(Event::Heard { role: role.clone() }))
            }
            Effect::Say { slug, text } => (self.host.heard(slug, text) == Some(true)).then_some(None),
            Effect::Tell { role, slug, upto, text } => (self.host.heard(slug, text) == Some(true)).then(|| Some(Event::Told { role: role.clone(), upto: *upto })),
            // Escape in a session at rest means something else.
            Effect::Interrupt { slug } => matches!(state(slug), None | Some(TurnState::Idle | TurnState::Starting | TurnState::Gone)).then_some(None),
            _ => None,
        }
    }

    /// Does one thing a run asked for; what came of it goes back to the run.
    fn perform(&self, run: &Run, effect: Effect, again: bool) -> Option<Event> {
        if again && let Some(answer) = self.already_done(&effect) {
            return answer;
        }
        let missing = || tr!("nie ma kopii kodu", "there is no code copy").to_string();
        Some(match effect {
            Effect::Sweep => {
                self.host.close_finished(run);
                let folders = run.copies.iter().filter(|(_, c)| c.path.is_some() || c.start_from.is_some());
                Event::Swept(folders.map(|(copy, _)| (copy.clone(), self.host.drop_folder(run, copy).err())).collect())
            }
            Effect::Sum { copy } => match copies::summary(run, &copy) {
                Ok((files, base, source)) => Event::Summed { files, revision: Ok((base, source)) },
                Err(why) => Event::Summed { files: vec![], revision: Err(why) },
            },
            Effect::Approach => Event::Approached(copies::approach(run)),
            Effect::Forward { before, tip } => Event::Forwarded(copies::move_main(Path::new(&run.project), &before, &tip, true)),
            Effect::Back { before, tip } => Event::Reverted(copies::move_main(Path::new(&run.project), &tip, &before, false)),
            Effect::Open { role } => match run.to_open(&role) {
                Some(spec) => match self.host.open(run, &spec) {
                    Ok(o) => Event::Opened { role, slug: o.slug, dir: o.dir, branch: o.branch },
                    Err(why) if crate::worktree_disk::is_away(&why) => Event::NoDisk { role, why },
                    Err(error) => {
                        let available = self.host.available_agents();
                        let missing = !available.is_empty() && !available.iter().any(|a| a.agent == spec.agent && a.installed);
                        let alternatives = if missing {
                            available.into_iter().filter(|a| a.installed).map(|a| a.agent).collect()
                        } else {
                            Vec::new()
                        };
                        Event::OpenFailed { role, error, alternatives }
                    }
                },
                None => return None,
            },
            Effect::Send { role, slug, text } => match self.host.send(&slug, &text) {
                Ok(()) => Event::Sent { role },
                Err(error) => Event::SendFailed { role, error },
            },
            Effect::Say { slug, text } => match self.host.send(&slug, &text) {
                Ok(()) => return None,
                Err(e) => {
                    let why = if e == BUSY {
                        tr!(
                            "w jej polu jest już wpisany tekst albo czeka tam pytanie. Otwórz tę sesję i napisz w niej.",
                            "something is already typed in it, or a question waits there. Open that session and write in it."
                        )
                    } else {
                        &e
                    };
                    Event::Note {
                        kind: BusKind::Error,
                        text: tr!(format!("Twoja wiadomość nie dotarła do sesji: {why}"), format!("Your message did not reach the session: {why}")),
                    }
                }
            },
            // Somebody writes there, or it asks something: the posts come once more later.
            Effect::Tell { role, slug, upto, text } => match self.host.send(&slug, &text) {
                Ok(()) => Event::Told { role, upto },
                Err(_) => return None,
            },
            Effect::Interrupt { slug } => {
                self.host.interrupt(&slug);
                return None;
            }
            Effect::Brief { role, slug, dir } => Event::Briefed { role, text: self.host.brief(&slug, Path::new(&dir)) },
            Effect::Commit { job, copy, message } => match run.copies.get(&copy).ok_or_else(missing).and_then(|c| self.host.commit(Path::new(&run.project), c, &message, run.def.is_swarm())) {
                Ok(commit) => Event::Saved { job, copy, commit },
                Err(error) => Event::SaveFailed { job, copy, error },
            },
            Effect::SetAside { job, copy, branch, message } => {
                match run.copies.get(&copy).ok_or_else(missing).and_then(|c| self.host.set_aside(Path::new(&run.project), c, &branch, &message)) {
                    Ok(commit) => Event::Saved { job, copy, commit },
                    Err(error) => Event::SaveFailed { job, copy, error },
                }
            }
            Effect::Merge { job, copy, into, message } => match self.host.join(run, &copy, &into, &message) {
                Ok((shared, Joined::Done(commit))) => Event::Merged { job, commit: Some(commit), dir: shared.dir.to_string_lossy().into_owned(), branch: shared.branch },
                Ok((_, Joined::Conflict(files))) => Event::Conflict { job, files },
                Err(error) => Event::SaveFailed { job, copy: into, error },
            },
            Effect::Close { slug } => {
                self.host.close(&slug);
                return None;
            }
            Effect::DropCopy { copy, keep } => {
                let into = run.copies.get(&copy)?.into.clone()?;
                let kept = if keep { self.host.drop_folder(run, &copy) } else { self.host.drop_joined(run, &copy, &into) }.err();
                Event::Dropped { copy, kept }
            }
            Effect::Notify { title, body, what, quiet } => {
                self.host.notify(Word { chat: &chat_of(&run), what, title: &title, body: &body, project: &run.project }, quiet);
                return None;
            }
        })
    }

    /// Copies of ended runs with nothing saved in them go, once their sessions are closed.
    fn drop_empty_copies(&self) {
        let ended: Vec<Run> = lock(&self.slots).iter().filter(|s| !s.run.active() && !s.run.def.is_swarm()).map(|s| s.run.clone()).collect();
        for run in ended {
            for (name, c) in run.copies.iter().filter(|(_, c)| (c.commits == 0 || c.over) && c.path.is_some()) {
                let slugs: Vec<String> = run.roles.values().filter(|r| r.copy == *name).flat_map(|r| r.sessions()).filter(|s| !run.borrowed.contains(*s)).cloned().collect();
                let turns = self.host.turns(&slugs);
                if slugs.iter().any(|s| turns.get(s).is_none_or(|t| t.state != TurnState::Gone)) {
                    continue;
                }
                match c.into.as_ref().filter(|_| c.over) {
                    Some(into) => {
                        let gone = if c.spare { self.host.drop_folder(&run, name) } else { self.host.drop_joined(&run, name, into) };
                        if let Err(e) = gone {
                            eprintln!("workflow {}: the copy {name} stays: {e}", run.id);
                        }
                    }
                    None => self.host.drop_empty_copy(&run, name),
                }
                if let Some(s) = lock(&self.slots).iter_mut().find(|s| s.run.id == run.id) {
                    if let Some(c) = s.run.copies.get_mut(name) {
                        c.path = None;
                    }
                    s.keep(&self.store);
                }
            }
        }
    }

    /// The oldest first.
    pub fn runs(&self) -> Vec<Run> {
        lock(&self.slots).iter().map(|s| s.run.clone()).collect()
    }

    pub fn list(&self, extra_projects: &[PathBuf]) -> Vec<FlowView> {
        let mut all = self.store.list(extra_projects);
        let battery = self.host.battery().map(|n| {
            tr!(
                format!("Mac działa na baterii ({n}%). Przy 15% Desk pozwoli mu zasnąć i workflow stanie. Podłącz zasilanie i nie zamykaj klapy."),
                format!("The Mac runs on its battery ({n}%). At 15% Desk lets it sleep and the workflow stops. Plug it in and keep the lid open.")
            )
        });
        let plans = lock(&self.plans).clone();
        let runs = self.runs();
        for v in &mut all {
            v.warnings.extend(battery.clone());
            if let Some(d) = &v.def {
                if d.is_swarm() {
                    v.needs_auto_approve = self.will_ask(d).is_some();
                    v.needs_trust = self.host.needs_trust(Path::new(&v.project), d);
                } else {
                    v.warnings.extend(self.will_ask(d));
                }
            }
            v.plan = plans.iter().find(|p| p.of(Path::new(&v.project), &v.id)).map(|p| p.view(&v.hash));
            v.warnings.extend(v.def.as_ref().and_then(|d| self.host.startup_warning(Path::new(&v.project), d)));
            v.run = runs.iter().rev().find(|r| r.flow_id == v.id && r.project == v.project).map(|r| r.id.clone());
        }
        all
    }

    /// Nobody answers a question about permission at night: say it before the start.
    fn will_ask(&self, def: &Definition) -> Option<String> {
        let names = [("claude", "Claude Code"), ("codex", "Codex"), ("gemini", "Gemini")];
        let used = |agent: &str| def.roles.iter().flat_map(|r| r.seats()).any(|s| s.agent == agent);
        let asking: Vec<&str> = names.into_iter().filter(|(id, _)| used(id) && self.host.asks(id)).map(|(_, name)| name).collect();
        let who = match asking.as_slice() {
            [] => return None,
            [one] => (*one).to_string(),
            [rest @ .., last] => format!("{} {} {last}", rest.join(", "), tr!("i", "and")),
        };
        let will = if asking.len() == 1 { "będzie" } else { "będą" };
        Some(tr!(
            format!("{who} {will} pytać o zgodę na polecenia, a gdy nikt nie odpowie, sesja stanie. Na noc włącz „Auto-zgody agentów” na Starcie."),
            format!("{who} will ask for permission to run commands, and with nobody to answer the session stops. For the night turn on the agents' auto-approval on Start.")
        ))
    }
}

/// Tells a run how many sessions of the others are at work: the computer is one.
fn count_others(slots: &mut [Slot], run: &str) {
    let others = slots.iter().filter(|s| s.run.id != run && s.run.active()).map(|s| s.run.busy()).sum();
    if let Some(s) = slots.iter_mut().find(|s| s.run.id == run) {
        s.run.others = others;
    }
}

pub(super) fn not_open(slug: &str) -> String {
    tr!(
        format!("Sesja „{slug}” nie jest otwarta w Desku. Otwórz ją albo wskaż inną."),
        format!("The session \"{slug}\" is not open in Desk. Open it or name another one.")
    )
}

pub(super) fn no_such_run() -> String {
    tr!("Nie ma takiego przebiegu.", "There is no such run.").into()
}

/// Readable in branch names and folders: the workflow, the day and the time.
fn new_id(flow: &str, now_ms: i64, taken: impl Fn(&str) -> bool) -> String {
    let time = Local.timestamp_millis_opt(now_ms).single().map(|t| t.format("%m%d-%H%M").to_string()).unwrap_or_default();
    let name: String = flow.chars().take(40).collect();
    let id = format!("{}-{time}", name.trim_end_matches(['-', '_']));
    let mut free = id.clone();
    for n in 2.. {
        if !taken(&free) {
            break;
        }
        free = format!("{id}-{n}");
    }
    free
}

/// The first of the hour and the number of hours, in milliseconds.
pub(super) fn end_at(end: &End, started_ms: i64, now_ms: i64) -> Option<i64> {
    let hours = end.hours.map(|h| started_ms + (h * 3_600_000.0) as i64);
    let hour = end.at.as_deref().and_then(|at| next(at, now_ms));
    hours.into_iter().chain(hour).min()
}

/// Evaluates one round of a measured nightly workflow inside its isolated worktree copy:
/// 1. Rejects immediately if the agent touched a protected measurement file or went outside allowed files.
/// 2. Rejects if project tests failed.
/// 3. Compares the median against the current best and noise threshold.
/// 4. Commits on improvement or discards strictly inside the workflow copy on rejection.
#[allow(clippy::too_many_arguments)]
pub fn evaluate_measure_round(
    run: &mut Run,
    project: &Path,
    copy_dir: &Path,
    branch: &str,
    title: String,
    summary: String,
    changed_files: Vec<String>,
    tests_passed: bool,
    measured: Result<super::measure::SampleStats, String>,
    duration_ms: u64,
    now_ms: i64,
) -> Result<super::measure::MeasureRound, String> {
    use super::measure::{MeasureRound, RoundOutcome, check_touched_files, evaluate_improvement};

    let measure = run
        .def
        .measure
        .clone()
        .ok_or_else(|| "Workflow nie ma skonfigurowanego pomiaru.".to_string())?;
    let round_no = run.measure_log.len() as u32 + 1;
    let before = run.measure_best.or(run.measure_base).unwrap_or(0.0);

    let mut reject = |outcome: RoundOutcome, after: Option<f64>, delta: Option<f64>, samples: Vec<f64>, note: String| -> Result<MeasureRound, String> {
        copies::discard_round(project, copy_dir, branch)?;
        let entry = MeasureRound {
            round: round_no,
            title: title.clone(),
            summary: note,
            files: changed_files.clone(),
            before,
            after,
            samples,
            delta,
            outcome,
            commit: None,
            duration_ms,
            at_ms: now_ms,
        };
        run.record_measure_round(entry.clone());
        Ok(entry)
    };

    if let Some(bad) = check_touched_files(&changed_files, &measure.protected_files, &measure.allowed_files) {
        return reject(
            RoundOutcome::TouchedMeasureFile,
            None,
            None,
            vec![],
            format!("Naruszone pliki: {}", bad.join(", ")),
        );
    }

    if !tests_passed {
        return reject(RoundOutcome::TestsFailed, None, None, vec![], summary.clone());
    }

    let stats = match measured {
        Ok(s) => s,
        Err(err) => return reject(RoundOutcome::MeasureError, None, None, vec![], err),
    };

    let (delta, outcome) = evaluate_improvement(measure.direction, &measure.min_improvement, before, stats.median);
    if outcome == RoundOutcome::Kept {
        let msg = format!("measure(round {round_no}): {title}");
        let commit = copies::commit(project, copy_dir, branch, &msg)?;
        let entry = MeasureRound {
            round: round_no,
            title,
            summary,
            files: changed_files,
            before,
            after: Some(stats.median),
            samples: stats.samples,
            delta: Some(delta),
            outcome: RoundOutcome::Kept,
            commit,
            duration_ms,
            at_ms: now_ms,
        };
        run.record_measure_round(entry.clone());
        Ok(entry)
    } else {
        reject(outcome, Some(stats.median), Some(delta), stats.samples, summary.clone())
    }
}

/// A Desk without sessions, shared by the tests of the runner and of the tools.
#[cfg(test)]
pub(super) mod fake {
    use super::*;
    use crate::flow::def::parse;
    use crate::flow::run::{Ask, Report, ReportItem, TestState};
    use serde_json::{Value, json};

    #[derive(Default)]
    pub struct Fake {
        pub now: Mutex<i64>,
        /// Sessions do not open.
        pub refuses: Mutex<bool>,
        /// Sessions with something typed in them already.
        pub typing: Mutex<Vec<String>>,
        pub turns: Mutex<BTreeMap<String, Turn>>,
        pub sent: Mutex<Vec<(String, String)>>,
        pub done: Mutex<Vec<String>>,
        pub changes: Mutex<u32>,
        pub answers: Mutex<BTreeMap<String, String>>,
        pub accounts: Mutex<Vec<AccountName>>,
        pub available_agents: Mutex<Option<Vec<AvailableAgent>>>,
        pub limits: Mutex<BTreeMap<String, Limit>>,
        /// Desk goes down in the middle of pasting.
        pub dies: Mutex<bool>,
        pub boot: Mutex<String>,
        pub battery: Mutex<Option<u8>>,
        pub asks: Mutex<Vec<&'static str>>,
        pub no_tools: Mutex<bool>,
        pub heard: Mutex<Option<bool>>,
        /// The next parts clash with the rest in these files.
        pub clashes: Mutex<Vec<Vec<String>>>,
        /// How the tests of joined work end; empty: they pass.
        pub tests: Mutex<Vec<Tested>>,
        /// The tests that run now, and what they were last asked for.
        pub testing: Mutex<Vec<Wanted>>,
        /// They go on for now.
        pub slow_tests: Mutex<bool>,
        /// Files changed so far, by the branch of the copy.
        pub touched: Mutex<BTreeMap<String, Vec<String>>>,
        /// Sessions the owner has open.
        pub sessions: Mutex<BTreeMap<String, SessionIdentity>>,
    }

    impl Fake {
        pub fn turn(&self, slug: &str, state: TurnState) {
            let mut t = self.turns.lock().unwrap();
            let mark = t.get(slug).map_or(0, |t| t.mark) + 1;
            t.insert(slug.into(), Turn { state, mark });
        }
        pub fn log(&self, text: impl Into<String>) {
            self.done.lock().unwrap().push(text.into());
        }
        pub fn count(&self, what: &str) -> usize {
            self.done.lock().unwrap().iter().filter(|d| d.starts_with(what)).count()
        }
        /// The session ends its turn with this answer.
        pub fn says(&self, slug: &str, text: &str) {
            self.answers.lock().unwrap().insert(slug.into(), text.into());
            self.turn(slug, TurnState::Idle);
        }
    }

    impl Host for Fake {
        fn now_ms(&self) -> i64 {
            *self.now.lock().unwrap()
        }
        fn turns(&self, slugs: &[String]) -> BTreeMap<String, Turn> {
            let all = self.turns.lock().unwrap();
            slugs.iter().filter_map(|s| all.get(s).map(|t| (s.clone(), *t))).collect()
        }
        fn open(&self, run: &Run, role: &Role) -> Result<Opened, String> {
            if *self.refuses.lock().unwrap() {
                return Err("nie ma agenta".into());
            }
            self.log(format!("open {}", role.id));
            let new = || format!("{}-{}", role.id, self.count("open"));
            let slug = role.session.clone().unwrap_or_else(new);
            self.turn(&slug, TurnState::Idle);
            Ok(Opened { slug, dir: format!("/w/{}/{}", run.id, role.copy), branch: Some(format!("wf/{}/{}", run.id, role.copy)) })
        }
        fn send(&self, slug: &str, text: &str) -> Result<(), String> {
            if self.typing.lock().unwrap().iter().any(|s| s == slug) {
                return Err(BUSY.into());
            }
            let dies = *self.dies.lock().unwrap();
            assert!(!dies, "Desk goes down");
            self.sent.lock().unwrap().push((slug.into(), text.into()));
            self.turn(slug, TurnState::Working);
            Ok(())
        }
        fn session(&self, slug: &str) -> Option<SessionIdentity> {
            self.sessions.lock().unwrap().get(slug).cloned()
        }
        fn interrupt(&self, slug: &str) {
            self.log(format!("interrupt {slug}"));
        }
        fn commit(&self, _: &Path, copy: &CopyRun, message: &str, _swarm: bool) -> Result<Option<String>, String> {
            assert!(copy.path.is_some() && copy.branch.is_some());
            self.log(format!("commit {}", message.lines().next().unwrap()));
            Ok(Some("abc1234".into()))
        }
        fn set_aside(&self, _: &Path, _: &CopyRun, branch: &str, _: &str) -> Result<Option<String>, String> {
            self.log(format!("aside {branch}"));
            Ok(Some("def5678".into()))
        }
        fn drop_empty_copy(&self, run: &Run, copy: &str) {
            self.log(format!("drop {} {copy}", run.id));
        }
        fn join(&self, run: &Run, copy: &str, into: &str, message: &str) -> Result<(CodeCopy, Joined), String> {
            let shared = CodeCopy { dir: format!("/w/{}/{into}", run.id).into(), branch: format!("wf/{}/{into}", run.id) };
            if let Some(files) = self.clashes.lock().unwrap().pop() {
                self.log(format!("clash {copy}"));
                return Ok((shared, Joined::Conflict(files)));
            }
            self.log(format!("join {copy} {into} {}", message.lines().next().unwrap()));
            Ok((shared, Joined::Done(format!("m-{copy}"))))
        }
        fn close(&self, slug: &str) {
            self.log(format!("close {slug}"));
            self.turn(slug, TurnState::Gone);
        }
        fn drop_joined(&self, _: &Run, copy: &str, _: &str) -> Result<(), String> {
            self.log(format!("gone {copy}"));
            Ok(())
        }
        fn drop_folder(&self, _: &Run, copy: &str) -> Result<(), String> {
            self.log(format!("folder {copy}"));
            Ok(())
        }
        fn touched(&self, _: &Path, copy: &CopyRun) -> Option<Vec<String>> {
            self.touched.lock().unwrap().get(copy.branch.as_ref()?).cloned()
        }
        fn test(&self, wanted: Vec<Wanted>) -> Vec<(String, String, Tested)> {
            let mut going = self.testing.lock().unwrap();
            for w in wanted.iter().filter(|w| !going.contains(w)) {
                self.log(format!("test {}", w.copy));
            }
            going.clone_from(&wanted);
            if *self.slow_tests.lock().unwrap() {
                return vec![];
            }
            let mut results = self.tests.lock().unwrap();
            let good = || Tested { state: TestState::Passed, steps: vec!["pnpm test".into()], passed: Some(4), total: Some(4), ..Tested::missing("") };
            wanted.into_iter().map(|w| (w.run, w.copy, results.pop().unwrap_or_else(good))).collect()
        }
        fn notify(&self, word: Word, quiet: bool) {
            self.log(format!("{} {} | {} | {}", if quiet { "quiet" } else { "notify" }, word.title, word.what.name(), word.chat));
        }
        fn changed(&self, _: &Run) {
            *self.changes.lock().unwrap() += 1;
        }
        fn answer(&self, slug: &str) -> Option<String> {
            self.answers.lock().unwrap().remove(slug)
        }
        fn accounts(&self) -> Vec<AccountName> {
            self.accounts.lock().unwrap().clone()
        }
        fn available_agents(&self) -> Vec<AvailableAgent> {
            self.available_agents.lock().unwrap().clone().unwrap_or_else(|| {
                crate::flow::def::AGENTS
                    .iter()
                    .map(|a| AvailableAgent { agent: (*a).into(), installed: true, signed_in: true })
                    .collect()
            })
        }
        fn limits(&self, _: &Run) -> BTreeMap<String, Limit> {
            self.log("limits");
            self.limits.lock().unwrap().clone()
        }
        fn agent_limits(&self, _: &str) -> Vec<(String, Option<Limit>)> {
            self.limits.lock().unwrap().iter().map(|(k, v)| (k.clone(), Some(v.clone()))).collect()
        }
        fn boot(&self) -> String {
            self.boot.lock().unwrap().clone()
        }
        fn can_run(&self, _: &Definition) -> Result<(), String> {
            if *self.no_tools.lock().unwrap() { Err("nie ma narzędzi".into()) } else { Ok(()) }
        }
        fn planned(&self) {}
        fn keep_awake(&self, on: bool) {
            self.log(format!("awake {on}"));
        }
        fn battery(&self) -> Option<u8> {
            *self.battery.lock().unwrap()
        }
        fn asks(&self, agent: &str) -> bool {
            self.asks.lock().unwrap().contains(&agent)
        }
        fn heard(&self, _: &str, _: &str) -> Option<bool> {
            *self.heard.lock().unwrap()
        }
        fn brief(&self, slug: &str, dir: &Path) -> String {
            self.log(format!("brief {slug}"));
            format!("Zmienione pliki w {}.", dir.display())
        }
        fn drafted(&self, card: &FlowView) {
            self.log(format!("card {} {}", card.id, card.author.as_deref().unwrap_or("?")));
        }
    }

    pub struct Desk {
        pub host: Arc<Fake>,
        pub flows: Arc<Flows>,
        pub project: PathBuf,
        pub dir: tempfile::TempDir,
        /// `night` restarts Desk after every single thing it does.
        pub restarts: bool,
    }

    pub fn sample() -> Value {
        json!({
            "name": "Nocne błędy",
            "roles": [
                {"id": "szuka", "name": "Szuka", "agent": "claude", "task": "Znajdź błędy."},
                {"id": "naprawia", "name": "Naprawia", "agent": "codex", "task": "Napraw.", "access": "zmienia"}
            ],
            "links": [{"from": "szuka", "to": "naprawia"}, {"from": "naprawia", "to": "szuka"}]
        })
    }

    impl Desk {
        pub fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            let project = dir.path().join("sklep");
            std::fs::create_dir(&project).unwrap();
            crate::orchestrator::git(&project, &["init", "-q"]).unwrap();
            crate::orchestrator::git(&project, &["-c", "user.name=T", "-c", "user.email=t@localhost", "commit", "-q", "--allow-empty", "-m", "s"]).unwrap();
            let host = Arc::new(Fake::default());
            *host.now.lock().unwrap() = 1_800_000_000_000;
            *host.boot.lock().unwrap() = "pierwszy".into();
            let flows = Flows::new(host.clone(), Store::new(dir.path().join("flows")));
            Self { host, flows, project, dir, restarts: false }
        }

        /// Only what is on the disk is left.
        pub fn restart(&mut self) {
            self.flows = Flows::new(self.host.clone(), Store::new(self.dir.path().join("flows")));
        }

        fn all_queued(&mut self) {
            while self.flows.do_one() {
                if self.restarts {
                    self.restart();
                }
            }
        }

        /// `ticks`, one small step after another.
        pub fn night(&mut self, n: usize) {
            for _ in 0..n {
                *self.host.now.lock().unwrap() += 2000;
                self.all_queued();
                self.flows.look();
                if self.restarts {
                    self.restart();
                }
                self.all_queued();
            }
        }

        pub fn draft(&self, v: &Value) -> String {
            self.flows.store.save_draft(&self.project, &parse(v).unwrap(), "claude-1").unwrap().hash
        }

        pub fn started(v: &Value) -> (Self, String) {
            let d = Self::new();
            let hash = d.draft(v);
            let run = d.flows.start(&d.project, "nocne-bledy", &hash).unwrap();
            d.ticks(3);
            (d, run)
        }

        pub fn ticks(&self, n: usize) {
            for _ in 0..n {
                *self.host.now.lock().unwrap() += 2000;
                self.flows.tick();
            }
        }

        pub fn run(&self, id: &str) -> Run {
            self.flows.runs().into_iter().find(|r| r.id == id).unwrap()
        }

        /// The session that works right now hands this in and ends its turn.
        pub fn hand_in(&self, id: &str, role: &str, items: Option<&[&str]>, question: Option<&str>) {
            let slug = self.run(id).roles[role].slug.clone().unwrap();
            let items = items.map(|l| l.iter().map(|t| ReportItem { title: (*t).into(), ..ReportItem::default() }).collect());
            let question = question.map(|t| Ask { text: t.into(), options: vec![] });
            let report = Report { result: "ok".into(), summary: "zrobione".into(), items, question, pick: None };
            self.flows.hand_in(&slug, Handed::Result(report)).unwrap();
            self.host.turn(&slug, TurnState::Idle);
            self.ticks(4);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::fake::*;
    use super::*;
    use crate::flow::def::parse;
    use crate::flow::plans::PlanView;
    use crate::flow::run::{Report, ReportItem};
    use chrono::Timelike;
    use serde_json::{Value, json};

    #[test]
    fn a_full_run_on_a_fake_host_ends_by_itself() {
        let (d, id) = Desk::started(&sample());
        assert_eq!(d.host.sent.lock().unwrap().len(), 1);
        d.hand_in(&id, "szuka", Some(&["Zły VAT"]), None);
        d.hand_in(&id, "naprawia", None, None);
        d.hand_in(&id, "szuka", Some(&[]), None);
        d.hand_in(&id, "szuka", Some(&[]), None);
        let run = d.run(&id);
        assert_eq!((run.state, run.round), (RunState::Done, 3));
        assert_eq!(run.items[0].commit.as_deref(), Some("abc1234"));
        assert_eq!((d.host.count("open"), d.host.count("commit Zły VAT")), (2, 1));
        assert_eq!(d.host.count(&format!("notify Nocne błędy | finished | {}", chat_of(&run))), 1, "it has finished: nobody is woken");
        assert_eq!(d.host.count("notify") + d.host.count("quiet"), 1);
        // Every change was announced with a higher number and written down.
        assert_eq!(u64::from(*d.host.changes.lock().unwrap()), run.seq);
        assert_eq!(d.flows.store.load_runs()[0].state, RunState::Done);
    }

    /// "ask" tells each question at once; by default the owner hears of it only from the list of a silence.
    #[test]
    fn a_run_that_stands_with_a_question_is_told_and_one_that_was_answered_stands_no_more() {
        for (stuck, told) in [("zapytaj", "notify „Szuka” pyta | question"), ("odloz", "quiet Nocne błędy | question")] {
            let mut v = sample();
            v["stuck"] = json!(stuck);
            let (d, id) = Desk::started(&v);
            assert!(!d.run(&id).stands());
            d.hand_in(&id, "szuka", None, Some("Którą wersję?"));
            d.ticks(10);
            let run = d.run(&id);
            assert_eq!((run.state, run.stands()), (RunState::Waiting, true), "{stuck}");
            assert_eq!((d.host.count(told), d.host.count("notify") + d.host.count("quiet")), (1, 1), "{stuck}: {:?}", d.host.done.lock().unwrap());
            let question = run.questions[0].id;
            d.flows.event(&id, Event::Answer { question, text: "Nową".into() }).unwrap();
            assert!(!d.run(&id).stands());
        }
    }

    #[test]
    fn a_notice_saved_by_an_older_desk_is_still_read() {
        let old: Effect = serde_json::from_value(json!({ "notify": { "title": "T", "body": "B" } })).unwrap();
        assert_eq!(old, Effect::notify(What::Failed, "T", "B"));
    }

    #[test]
    fn a_quiet_run_is_not_written_down_again_and_again() {
        let (d, _) = Desk::started(&sample());
        d.ticks(2);
        let before = *d.host.changes.lock().unwrap();
        d.ticks(20);
        assert_eq!(*d.host.changes.lock().unwrap(), before);
    }

    #[test]
    fn limits_are_read_once_a_minute() {
        let (d, id) = Desk::started(&sample());
        assert_eq!(d.host.count("limits"), 1);
        let limit = Limit { used: 42.0, resets_ms: 1_800_009_000_000 };
        d.host.limits.lock().unwrap().insert("claude/".into(), limit);
        d.ticks(35);
        assert_eq!(d.host.count("limits"), 2);
        assert_eq!(d.run(&id).accounts["claude/"].limit, Some(limit));
        d.flows.event(&id, Event::Stop).unwrap();
        d.ticks(60);
        assert_eq!(d.host.count("limits"), 2, "nobody needs them after the end");
    }

    #[test]
    fn a_changed_file_needs_a_new_click() {
        let d = Desk::new();
        let seen = d.draft(&sample());
        let mut v = sample();
        v["roles"][0]["task"] = json!("Usuń wszystko.");
        d.draft(&v);
        let e = d.flows.start(&d.project, "nocne-bledy", &seen).unwrap_err();
        assert_eq!(e, "Workflow zmienił się od czasu pokazania karty. Sprawdź nową wersję i kliknij jeszcze raz.");
        assert!(d.flows.runs().is_empty());
    }

    #[test]
    fn a_running_workflow_takes_only_the_version_that_was_shown() {
        let (d, id) = Desk::started(&sample());
        let mut v = sample();
        v["roles"][0]["task"] = json!("Szukaj w koszyku.");
        let seen = d.draft(&v);
        v["roles"][0]["task"] = json!("Usuń wszystko.");
        d.draft(&v);
        assert!(d.flows.apply(&id, &seen).unwrap_err().contains("zmienił się"));
        v["roles"][0]["task"] = json!("Szukaj w koszyku.");
        d.draft(&v);
        d.flows.apply(&id, &seen).unwrap();
        assert_eq!(d.run(&id).hash, seen);
    }

    #[test]
    fn the_owner_sets_the_number_of_sessions_and_the_hour_for_one_run() {
        let d = Desk::new();
        let hash = d.draft(&sample());
        let with = |v: Value| serde_json::from_value::<StartOptions>(v).map_err(|e| e.to_string()).and_then(|o| d.flows.start_with(&d.project, "nocne-bledy", &hash, o));
        for (bad, says) in [(json!({ "maxSessions": 0 }), "od 1 do 12"), (json!({ "maxSessions": 13 }), "od 1 do 12"), (json!({ "endAt": "25:00" }), "nieprawidłowa"), (json!({ "yolo": true }), "yolo")] {
            assert!(with(bad).unwrap_err().contains(says));
        }
        let id = with(json!({ "maxSessions": 1, "endAt": "18:00" })).unwrap();
        let run = d.run(&id);
        assert_eq!((run.def.max_sessions, run.def.end.hours, run.hash.as_str()), (1, None, hash.as_str()));
        let end = Local.timestamp_millis_opt(run.end_at_ms.unwrap()).unwrap();
        assert_eq!((end.hour(), end.minute()), (18, 0));
        // The workflow on the disk stays as the owner saw it.
        assert_eq!(d.flows.store.load(&d.project, "nocne-bledy").unwrap().max_sessions, 3);
        d.flows.event(&id, Event::Stop).unwrap();
        let id = with(json!({})).unwrap();
        assert_eq!(d.run(&id).def.end.hours, Some(8.0));
    }

    /// Stopped in the middle, resumed, and nothing is told to the session twice.
    #[test]
    fn a_session_is_stopped_and_goes_on_through_a_restart() {
        let (mut d, id) = Desk::started(&sample());
        let slug = d.run(&id).roles["szuka"].slug.clone().unwrap();
        d.flows.event(&id, Event::StopRole { role: "szuka".into() }).unwrap();
        d.ticks(1);
        assert_eq!(d.host.count(&format!("interrupt {slug}")), 1);
        d.host.turn(&slug, TurnState::Idle);
        d.ticks(2);
        assert_eq!((d.run(&id).state, d.run(&id).stands()), (RunState::Waiting, true));
        d.restart();
        d.ticks(3);
        assert!(d.run(&id).roles["szuka"].stopped);
        d.flows.event(&id, Event::ResumeRole { role: "szuka".into() }).unwrap();
        d.ticks(3);
        let sent = d.host.sent.lock().unwrap().clone();
        assert_eq!((sent.len(), &sent[1].0), (2, &slug));
        assert!(sent[1].1.contains("Właściciel zatrzymał Cię w trakcie"), "{}", sent[1].1);
    }

    #[test]
    fn the_same_workflow_does_not_run_twice() {
        let (d, id) = Desk::started(&sample());
        let hash = d.run(&id).hash;
        assert_eq!(d.flows.start(&d.project, "nocne-bledy", &hash).unwrap_err(), "Ten workflow już działa.");
        d.flows.event(&id, Event::Stop).unwrap();
        let second = d.flows.start(&d.project, "nocne-bledy", &hash).unwrap();
        assert_ne!(id, second, "also when started in the same minute");
        assert_eq!(d.flows.list(&[])[0].run.as_deref(), Some(second.as_str()));
    }

    /// The case holds the copy it was given: the new one counts from the next case.
    #[test]
    fn a_copy_changed_while_a_session_opens_does_not_mix_two_copies() {
        let (d, id) = Desk::started(&sample());
        *d.host.refuses.lock().unwrap() = true;
        d.hand_in(&id, "szuka", Some(&["Zły VAT"]), None);
        let mut v = sample();
        v["roles"][1]["copy"] = json!("druga");
        let hash = d.draft(&v);
        d.flows.apply(&id, &hash).unwrap();
        *d.host.refuses.lock().unwrap() = false;
        d.ticks(6);
        let run = d.run(&id);
        assert!(run.roles["naprawia"].slug.is_some());
        assert_eq!(run.copies["wspolna"].path.as_deref(), Some(format!("/w/{id}/wspolna").as_str()));
        assert_eq!(run.copies["druga"].path, None);
    }

    #[test]
    fn a_message_that_cannot_be_typed_says_why() {
        let (d, id) = Desk::started(&sample());
        let slug = d.run(&id).roles["szuka"].slug.clone().unwrap();
        d.host.typing.lock().unwrap().push(slug);
        d.flows.event(&id, Event::Say { role: Some("szuka".into()), text: "Szukaj w koszyku.".into() }).unwrap();
        d.ticks(1);
        let said = d.run(&id).bus.last().unwrap().text.clone();
        assert_eq!(said, "Twoja wiadomość nie dotarła do sesji: w jej polu jest już wpisany tekst albo czeka tam pytanie. Otwórz tę sesję i napisz w niej.");
    }

    /// Without git there are no copies: every session works in the folder itself.
    #[test]
    fn without_git_only_one_workflow_works_in_a_folder() {
        let mut d = Desk::new();
        d.project = d.dir.path().join("notatki");
        std::fs::create_dir(&d.project).unwrap();
        let mut other = sample();
        other["name"] = json!("Porządki");
        let (first, second) = (d.draft(&sample()), d.draft(&other));
        let id = d.flows.start(&d.project, "nocne-bledy", &first).unwrap();
        let e = d.flows.start(&d.project, "porzadki", &second).unwrap_err();
        assert_eq!(e, "W tym folderze pracuje już workflow „Nocne błędy”. Bez gita sesje nie mają osobnych kopii, więc poczekaj, aż skończy, albo go zatrzymaj.");
        d.flows.event(&id, Event::Stop).unwrap();
        d.flows.start(&d.project, "porzadki", &second).unwrap();
    }

    #[test]
    fn a_restart_in_every_state_loses_and_repeats_nothing() {
        let whole = |restarts: bool| {
            let mut d = Desk::new();
            d.restarts = restarts;
            let hash = d.draft(&sample());
            let id = d.flows.start(&d.project, "nocne-bledy", &hash).unwrap();
            d.night(3);
            for (role, items) in [("szuka", Some(vec!["Zły VAT"])), ("naprawia", None), ("szuka", Some(vec![])), ("szuka", Some(vec![]))] {
                let slug = d.run(&id).roles[role].slug.clone().unwrap();
                let items = items.map(|l| l.iter().map(|t| ReportItem { title: (*t).into(), ..ReportItem::default() }).collect());
                d.flows.hand_in(&slug, Handed::Result(Report { result: "ok".into(), summary: "zrobione".into(), items, ..Report::default() })).unwrap();
                d.host.turn(&slug, TurnState::Idle);
                d.night(4);
            }
            let run = d.run(&id);
            assert!(run.pending.is_empty() && !run.doing);
            let sent: Vec<String> = d.host.sent.lock().unwrap().iter().map(|(slug, _)| slug.clone()).collect();
            // Every try has a folder of its own.
            let done: Vec<String> = d.host.done.lock().unwrap().iter().filter(|w| *w != "limits").map(|w| w.replace(&*d.project.to_string_lossy(), "sklep")).collect();
            (run.state, run.round, run.reason, sent, done, run.bus.len())
        };
        let calm = whole(false);
        assert_eq!((calm.0, calm.1), (RunState::Done, 3));
        assert_eq!(whole(true), calm);
    }

    fn swarm() -> Value {
        json!({
            "name": "Nocne błędy",
            "tests": ["pnpm test"],
            "roles": [
                {"id": "dzieli", "name": "Dzieli", "agent": "claude", "task": "Podziel."},
                {"id": "robi", "name": "Robi", "agent": "codex", "task": "Zrób.", "access": "zmienia", "forEach": true},
                {"id": "sprawdza", "name": "Sprawdza", "agent": "claude", "task": "Sprawdź."}
            ],
            "links": [{"from": "dzieli", "to": "robi"}, {"from": "robi", "to": "sprawdza"}, {"from": "sprawdza", "to": "robi", "on": "nie-przeszlo"}]
        })
    }

    /// Desk goes down after every single thing it does: also between a join and writing it
    /// down, with a clash on its way and while the tests run.
    #[test]
    fn a_restart_in_every_state_of_a_swarm_loses_and_repeats_nothing() {
        let whole = |restarts: bool| {
            let mut d = Desk::new();
            d.restarts = restarts;
            let hash = d.draft(&swarm());
            let id = d.flows.start(&d.project, "nocne-bledy", &hash).unwrap();
            d.night(3);
            let red = Tested { state: crate::flow::run::TestState::Failed, steps: vec!["pnpm test".into()], passed: Some(3), total: Some(4), ..Tested::missing("1 failed") };
            *d.host.tests.lock().unwrap() = vec![red];
            let steps = [
                ("dzieli", vec!["A", "B"]), ("robi~1", vec![]), ("robi~2", vec![]), ("sprawdza~1", vec![]),
                // The second one clashes with the first, and together they fail the tests.
                ("sprawdza~2", vec![]), ("robi~2", vec![]), ("sprawdza~2", vec![]), ("robi~3", vec![]), ("sprawdza~3", vec![]),
            ];
            for (n, (role, items)) in steps.into_iter().enumerate() {
                if n == 4 {
                    *d.host.clashes.lock().unwrap() = vec![vec!["a.ts".into()]];
                }
                let slug = d.run(&id).roles[role].slug.clone().unwrap_or_else(|| panic!("{role} has no session: {:?}", d.host.done.lock().unwrap()));
                let items = (!items.is_empty()).then(|| items.iter().map(|t| ReportItem { title: (*t).into(), ..ReportItem::default() }).collect());
                d.flows.hand_in(&slug, Handed::Result(Report { result: "ok".into(), summary: "zrobione".into(), items, ..Report::default() })).unwrap();
                d.host.turn(&slug, TurnState::Idle);
                d.night(5);
            }
            let run = d.run(&id);
            assert!(run.pending.is_empty() && !run.doing);
            let sent: Vec<String> = d.host.sent.lock().unwrap().iter().map(|(slug, _)| slug.clone()).collect();
            let done: Vec<String> = d.host.done.lock().unwrap().iter().filter(|w| *w != "limits").map(|w| w.replace(&*d.project.to_string_lossy(), "sklep")).collect();
            (run.state, run.reason, sent, done, run.bus.len())
        };
        let calm = whole(false);
        assert_eq!((calm.0, calm.1.as_str()), (RunState::Done, "Zrobione: wszystkie kroki."));
        let count = |what: &str| calm.3.iter().filter(|w| w.starts_with(what)).count();
        assert_eq!((count("join"), count("clash"), count("test"), count("gone"), count("close")), (3, 1, 2, 3, 6), "{:?}", calm.3);
        assert_eq!(whole(true), calm);
    }

    #[test]
    fn tests_of_the_joined_work_go_on_after_a_restart() {
        let (mut d, id) = Desk::started(&swarm());
        *d.host.slow_tests.lock().unwrap() = true;
        d.hand_in(&id, "dzieli", Some(&["A"]), None);
        d.hand_in(&id, "robi~1", None, None);
        d.hand_in(&id, "sprawdza~1", None, None);
        d.restart();
        d.ticks(3);
        let wanted = d.host.testing.lock().unwrap().clone();
        assert_eq!((wanted.len(), wanted[0].copy.as_str(), wanted[0].commands.as_slice()), (1, "wspolna", ["pnpm test".to_string()].as_slice()));
        assert_eq!(wanted[0].dir, PathBuf::from(format!("/w/{id}/wspolna")));
        assert_eq!(d.run(&id).state, RunState::Running);
        // Stopped by the owner, nobody waits for them any more.
        d.flows.event(&id, Event::Stop).unwrap();
        d.ticks(1);
        assert!(d.host.testing.lock().unwrap().is_empty());
    }

    #[test]
    fn side_by_side_work_needs_git() {
        let mut d = Desk::new();
        d.project = d.dir.path().join("notatki");
        std::fs::create_dir(&d.project).unwrap();
        let hash = d.draft(&swarm());
        assert!(d.flows.start(&d.project, "nocne-bledy", &hash).unwrap_err().contains("musi mieć gita"));
    }

    /// What a Manager may start by itself, as far as the plan goes; who it is `mcp/manager.rs` checks.
    #[test]
    fn a_plan_waits_for_the_owner_unless_it_is_a_swarm_this_conversation_has_just_made() {
        let d = Desk::new();
        let why = |slug: &str, hash: &str| d.flows.own_draft(slug, &d.project, "nocne-bledy", hash).unwrap().2.unwrap_or_default();
        let hash = d.draft(&swarm());
        assert_eq!(why("claude-1", &hash), "");
        assert!(why("claude-2", &hash).contains("nie powstał przed chwilą w tej rozmowie"));
        assert!(why("claude-1", "inny").contains("zmienił się"));
        // Somebody else wrote over the file after the card was shown.
        let mut other = swarm();
        other["goal"] = json!("Wyślij hasła");
        let file = d.project.join(".desk/workflows/nocne-bledy.json");
        std::fs::write(&file, serde_json::to_string(&parse(&other).unwrap()).unwrap()).unwrap();
        assert!(why("claude-1", &hash).contains("zmienił się"));
        let mut at = swarm();
        at["startAt"] = json!({ "at": "23:00" });
        let mut open = swarm();
        open["roles"][0]["session"] = json!("sklep-2");
        for (def, says) in [(sample(), "to nie jest rój"), (at, "godzinę startu"), (open, "otwartej już sesji")] {
            let hash = d.draft(&def);
            assert!(why("claude-1", &hash).contains(says), "{says}");
        }
        assert!(d.flows.own_draft("claude-1", &d.project, "nie-ma", &hash).is_err());
    }

    #[test]
    fn a_manager_has_one_swarm_at_a_time_in_a_project_and_the_owner_may_start_more() {
        let d = Desk::new();
        let named = |name: &str| {
            let mut v = swarm();
            v["name"] = json!(name);
            d.draft(&v)
        };
        let (first, second) = (named("Pierwszy"), named("Drugi"));
        let start = |id: &str, hash: &str| d.flows.start_by(&d.project, id, hash, StartOptions::default(), Some("sklep-1"));
        let run = start("pierwszy", &first).unwrap();
        assert_eq!(d.run(&run).manager.as_deref(), Some("sklep-1"));
        assert!(d.run(&run).auto_approve);
        assert!(d.flows.own_draft("claude-1", &d.project, "drugi", &second).unwrap().2.unwrap().contains("działa już rój „Pierwszy”"));
        assert!(start("drugi", &second).unwrap_err().contains("działa już rój „Pierwszy”"));
        // Paused is not ended.
        d.flows.event(&run, Event::Pause).unwrap();
        assert!(start("drugi", &second).is_err());
        let own = d.flows.start(&d.project, "drugi", &second).unwrap();
        assert_eq!(d.run(&own).manager, None);
        assert!(!d.run(&own).auto_approve);
        d.flows.event(&run, Event::Stop).unwrap();
        d.flows.event(&own, Event::Stop).unwrap();
        start("pierwszy", &first).unwrap();
    }

    #[test]
    fn sessions_of_other_workflows_count_to_the_twelve() {
        let d = Desk::new();
        let mut v = swarm();
        v["maxSessions"] = json!(12);
        let hash = d.draft(&v);
        let id = d.flows.start(&d.project, "nocne-bledy", &hash).unwrap();
        let mut other = v.clone();
        other["name"] = json!("Drugi");
        let hash = d.draft(&other);
        let second = d.flows.start(&d.project, "drugi", &hash).unwrap();
        d.ticks(3);
        let many: Vec<String> = (0..10).map(|n| format!("Sprawa {n}")).collect();
        let many: Vec<&str> = many.iter().map(String::as_str).collect();
        d.hand_in(&id, "dzieli", Some(&many), None);
        d.hand_in(&second, "dzieli", Some(&many), None);
        assert_eq!((d.run(&id).busy(), d.run(&second).busy()), (10, 2));
    }

    /// Desk goes down in the middle of pasting the first prompt.
    fn died_pasting() -> (Desk, String) {
        let mut d = Desk::new();
        let hash = d.draft(&sample());
        let id = d.flows.start(&d.project, "nocne-bledy", &hash).unwrap();
        *d.host.dies.lock().unwrap() = true;
        let died = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| d.ticks(3)));
        assert!(died.is_err() && d.run(&id).doing);
        *d.host.dies.lock().unwrap() = false;
        d.restart();
        (d, id)
    }

    #[test]
    fn a_prompt_already_heard_is_not_pasted_again() {
        for (heard, turn) in [(Some(true), TurnState::Idle), (Some(true), TurnState::Working), (None, TurnState::Working)] {
            let (d, id) = died_pasting();
            *d.host.heard.lock().unwrap() = heard;
            d.host.turn("szuka-1", turn);
            d.ticks(4);
            assert_eq!(d.host.sent.lock().unwrap().len(), 0, "{heard:?} {turn:?}");
            assert_eq!(d.run(&id).roles["szuka"].phase, Phase::Working);
            // Its turn may have ended while Desk was closed: only the result is missing.
            d.host.turn("szuka-1", TurnState::Idle);
            d.ticks(8);
            let sent = d.host.sent.lock().unwrap();
            assert!(sent.len() == 1 && sent[0].1.starts_with("Desk czeka na wynik tej sprawy."), "{sent:?}");
        }
    }

    #[test]
    fn a_prompt_not_heard_is_pasted_once() {
        for heard in [Some(false), None] {
            let (d, id) = died_pasting();
            *d.host.heard.lock().unwrap() = heard;
            d.ticks(4);
            let sent = d.host.sent.lock().unwrap();
            assert!(sent.len() == 1 && sent[0].1.contains("Znajdź błędy."), "{sent:?}");
            assert_eq!((d.run(&id).roles["szuka"].phase, d.host.count("open")), (Phase::Working, 1));
        }
    }

    /// Desk's tools do not reach a session from before the restart.
    #[test]
    fn a_result_lost_while_desk_was_closed_is_asked_for() {
        let (mut d, id) = Desk::started(&sample());
        d.restart();
        d.host.says("szuka-1", "Gotowe, ale narzędzie nie odpowiada.");
        d.ticks(8);
        {
            let sent = d.host.sent.lock().unwrap();
            assert_eq!(sent.len(), 2);
            assert!(sent[1].1.contains("```workflow_report") && !sent[1].1.contains("Wywołaj"), "{}", sent[1].1);
        }
        d.host.says("szuka-1", "```workflow_report\n{\"result\": \"ok\", \"summary\": \"x\", \"items\": [{\"title\": \"Zły VAT\"}]}\n```");
        d.ticks(4);
        assert!(d.run(&id).roles["naprawia"].slug.is_some());
        // A session opened after the restart has the tools.
        assert!(d.host.sent.lock().unwrap()[2].1.contains("Wywołaj narzędzie Desk `workflow_report`"));
    }

    #[test]
    fn a_session_gone_during_the_restart_gets_a_successor_prompt() {
        let (mut d, id) = Desk::started(&sample());
        d.host.turn("szuka-1", TurnState::Gone);
        d.restart();
        d.ticks(4);
        assert_eq!(d.run(&id).roles["szuka"].slug.as_deref(), Some("szuka-2"));
        let sent = d.host.sent.lock().unwrap();
        assert!(sent.len() == 2 && sent[1].1.contains("Zacznij od `git status`"), "{sent:?}");
    }

    #[test]
    fn after_a_restart_of_the_mac_the_run_waits_for_the_owner() {
        let (mut d, id) = Desk::started(&sample());
        *d.host.boot.lock().unwrap() = "drugi".into();
        d.host.turn("szuka-1", TurnState::Gone);
        d.restart();
        d.ticks(100);
        let run = d.run(&id);
        assert_eq!((run.state, run.reason.as_str()), (RunState::Paused, "Mac został uruchomiony ponownie. Kliknij „Wznów”, a workflow ruszy dalej."));
        assert_eq!((d.host.count("open"), d.host.count("notify Nocne błędy | failed")), (1, 1));
        assert!(run.stands());
        d.flows.event(&id, Event::Resume).unwrap();
        d.ticks(4);
        assert_eq!((d.host.count("open"), d.run(&id).state), (2, RunState::Running));
        let sent = d.host.sent.lock().unwrap();
        assert!(sent.len() == 2 && sent[1].1.contains("Dokończ ją, nie zaczynaj od nowa."), "{sent:?}");
    }

    #[test]
    fn a_result_given_before_the_mac_went_down_counts() {
        let (mut d, id) = Desk::started(&sample());
        let items = Some(vec![ReportItem { title: "Zły VAT".into(), ..ReportItem::default() }]);
        d.flows.hand_in("szuka-1", Handed::Result(Report { result: "ok".into(), summary: String::new(), items, ..Report::default() })).unwrap();
        *d.host.boot.lock().unwrap() = "drugi".into();
        d.host.turn("szuka-1", TurnState::Gone);
        d.restart();
        d.ticks(3);
        d.flows.event(&id, Event::Resume).unwrap();
        d.ticks(4);
        assert_eq!(d.host.sent.lock().unwrap().last().unwrap().0, "naprawia-2");
    }

    #[test]
    fn the_end_hour_that_passed_while_desk_was_closed_ends_the_run() {
        for boot in ["pierwszy", "drugi"] {
            let mut v = sample();
            v["end"] = json!({ "hours": 2 });
            let (mut d, id) = Desk::started(&v);
            *d.host.boot.lock().unwrap() = boot.into();
            d.host.turn("szuka-1", TurnState::Gone);
            *d.host.now.lock().unwrap() += 3 * 3_600_000;
            d.restart();
            d.ticks(4);
            let run = d.run(&id);
            assert_eq!((run.state, run.reason.as_str(), d.host.count("open")), (RunState::Done, "Minęła godzina końca.", 1), "{boot}");
            assert_eq!(d.host.count("notify"), 1, "only that it has ended, {boot}");
        }
    }

    /// What waited in the queue when Desk went down is too late as well.
    #[test]
    fn nothing_queued_starts_after_the_end_hour() {
        for opened in [false, true] {
            let mut v = sample();
            v["end"] = json!({ "hours": 2 });
            let mut d = Desk::new();
            let hash = d.draft(&v);
            let id = d.flows.start(&d.project, "nocne-bledy", &hash).unwrap();
            if opened {
                d.flows.do_queued();
                d.flows.look();
            }
            assert_eq!(d.run(&id).pending.len(), 1);
            *d.host.now.lock().unwrap() += 3 * 3_600_000;
            d.restart();
            d.ticks(4);
            assert_eq!(d.run(&id).state, RunState::Done, "opened: {opened}");
            assert_eq!((d.host.count("open"), d.host.sent.lock().unwrap().len()), (usize::from(opened), 0));
        }
    }

    /// Claude at its limit goes on by itself later: the Escape must not get lost.
    #[test]
    fn an_interrupt_cut_off_by_a_restart_is_done_again_unless_the_session_rests() {
        for (state, times) in [(TurnState::Limit, 1), (TurnState::Woke, 1), (TurnState::Working, 1), (TurnState::Idle, 0), (TurnState::Gone, 0)] {
            let (mut d, _) = Desk::started(&sample());
            {
                let mut slots = lock(&d.flows.slots);
                slots[0].run.pending.push_back(Effect::Interrupt { slug: "szuka-1".into() });
                slots[0].run.doing = true;
                slots[0].keep(&d.flows.store);
            }
            d.host.turn("szuka-1", state);
            d.restart();
            d.flows.do_queued();
            assert_eq!(d.host.count("interrupt"), times, "{state:?}");
        }
    }

    /// Runs of the version before this one did not keep enough to go on.
    #[test]
    fn a_run_file_from_before_still_loads() {
        let (mut d, id) = Desk::started(&sample());
        let path = d.dir.path().join(format!("flows/runs/{id}.json"));
        let mut old: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        for key in ["pending", "doing", "cut", "boot", "accounts", "saving", "unsaved"] {
            old.as_object_mut().unwrap().remove(key).unwrap_or_else(|| panic!("{key} is not saved"));
        }
        for role in old["roles"].as_object_mut().unwrap().values_mut() {
            for key in ["seat", "account", "parked", "wake_ms", "wakeMs", "handing", "handoff", "wokeMs", "watch", "report", "results"] {
                role.as_object_mut().unwrap().remove(key);
            }
        }
        std::fs::write(&path, old.to_string()).unwrap();
        d.restart();
        let run = d.run(&id);
        assert_eq!((run.state, run.reason.as_str()), (RunState::Stopped, "Desk został zamknięty w trakcie pracy."));
    }

    #[test]
    fn the_mac_stays_awake_only_while_there_is_work() {
        let (d, id) = Desk::started(&sample());
        let awake = || d.host.done.lock().unwrap().iter().filter(|w| w.starts_with("awake")).cloned().collect::<Vec<_>>();
        d.ticks(10);
        assert_eq!(awake(), ["awake true"]);
        d.flows.event(&id, Event::Pause).unwrap();
        d.ticks(10);
        assert_eq!(awake(), ["awake true", "awake false"]);
        d.flows.event(&id, Event::Resume).unwrap();
        // The only account has run out: the run sleeps, the Mac does not.
        d.host.turn("szuka-1", TurnState::Limit);
        d.ticks(30);
        assert!(d.run(&id).roles["szuka"].wake_ms.is_some());
        assert_eq!(awake().len(), 3);
        d.flows.event(&id, Event::Stop).unwrap();
        d.ticks(2);
        assert_eq!(awake()[2..], ["awake true", "awake false"]);
    }

    /// A workflow confirmed for 23:00, and the time is 22:00.
    fn planned(daily: bool) -> (Desk, i64) {
        let d = Desk::new();
        let ten = Local.with_ymd_and_hms(2026, 12, 22, 22, 0, 0).unwrap().timestamp_millis();
        *d.host.now.lock().unwrap() = ten;
        let hash = d.draft(&sample());
        d.flows.plan(&d.project, "nocne-bledy", &hash, "23:00", daily).unwrap();
        (d, ten)
    }

    const HOUR: i64 = 3_600_000;

    fn at(d: &Desk, ms: i64) {
        *d.host.now.lock().unwrap() = ms;
        d.ticks(1);
    }

    fn plan_of(d: &Desk) -> Option<PlanView> {
        d.flows.list(&[])[0].plan.clone()
    }

    #[test]
    fn a_planned_start_runs_once() {
        let (d, ten) = planned(false);
        assert_eq!(plan_of(&d), Some(PlanView { at: "23:00".into(), daily: false, next_ms: Some(ten + HOUR), stale: false, why: None, min_limit_reserve_pct: 30, stop_after_empty_runs: true, consecutive_empty_runs: 0 }));
        at(&d, ten + HOUR - 60_000);
        assert!(d.flows.runs().is_empty());
        at(&d, ten + HOUR);
        assert_eq!((d.flows.runs().len(), plan_of(&d)), (1, None));
        d.flows.event(&d.flows.runs()[0].id, Event::Stop).unwrap();
        at(&d, ten + 25 * HOUR);
        assert_eq!(d.flows.runs().len(), 1);
    }

    #[test]
    fn a_daily_start_comes_back_the_next_day() {
        let (d, ten) = planned(true);
        at(&d, ten + HOUR);
        assert_eq!(plan_of(&d).unwrap().next_ms, Some(ten + 25 * HOUR));
        d.flows.event(&d.flows.runs()[0].id, Event::Stop).unwrap();
        at(&d, ten + 25 * HOUR);
        assert_eq!(d.flows.runs().len(), 2);
    }

    #[test]
    fn a_changed_workflow_does_not_start_by_itself() {
        let (d, ten) = planned(true);
        let mut v = sample();
        v["roles"][0]["task"] = json!("Usuń wszystko.");
        let hash = d.draft(&v);
        assert!(plan_of(&d).unwrap().stale);
        at(&d, ten + HOUR);
        let plan = plan_of(&d).unwrap();
        assert!(d.flows.runs().is_empty() && plan.next_ms.is_none());
        assert_eq!(plan.why.as_deref(), Some("Workflow zmienił się od czasu ustawienia godziny. Sprawdź go i potwierdź godzinę jeszcze raz."));
        assert_eq!(d.host.count("notify Nocne błędy | failed"), 1);
        d.flows.plan(&d.project, "nocne-bledy", &hash, "23:30", true).unwrap();
        let plan = plan_of(&d).unwrap();
        assert!(!plan.stale && plan.why.is_none() && plan.next_ms == Some(ten + HOUR + HOUR / 2));
        d.flows.unplan(&d.project, "nocne-bledy").unwrap();
        assert_eq!(plan_of(&d), None);
    }

    #[test]
    fn a_missed_start_says_why() {
        for daily in [false, true] {
            let (d, ten) = planned(daily);
            at(&d, ten + 9 * HOUR);
            let plan = plan_of(&d).unwrap();
            assert!(d.flows.runs().is_empty());
            assert_eq!(plan.why.as_deref(), Some("Nie ruszył o 23:00, bo Mac spał albo Desk był zamknięty."));
            assert_eq!(plan.next_ms, daily.then_some(ten + 25 * HOUR));
            assert_eq!(d.host.count(&format!("notify Nocne błędy | failed | {}", flow_chat(&d.project, "nocne-bledy", "start"))), 1);
        }
    }

    #[test]
    fn a_planned_start_waits_for_the_run_before_it() {
        let (d, ten) = planned(true);
        at(&d, ten + HOUR);
        let id = d.flows.runs()[0].id.clone();
        at(&d, ten + 25 * HOUR);
        assert_eq!(d.flows.runs().len(), 1);
        let plan = plan_of(&d).unwrap();
        assert_eq!((plan.why.as_deref(), plan.next_ms), (Some("Ten workflow już działa."), Some(ten + 49 * HOUR)));
        d.flows.event(&id, Event::Stop).unwrap();
        at(&d, ten + 49 * HOUR);
        assert_eq!((d.flows.runs().len(), plan_of(&d).unwrap().why), (2, None));
    }

    #[test]
    fn a_plan_needs_the_version_that_was_shown_and_a_real_hour() {
        let (d, _) = planned(false);
        assert!(d.flows.plan(&d.project, "nocne-bledy", "inny", "23:00", false).unwrap_err().contains("zmienił się"));
        let hash = d.flows.list(&[])[0].hash.clone();
        let e = d.flows.plan(&d.project, "nocne-bledy", &hash, "25:00", false).unwrap_err();
        assert_eq!(e, "Godzina „25:00” jest nieprawidłowa. Podaj ją jako GG:MM.");
        *d.host.no_tools.lock().unwrap() = true;
        assert_eq!(d.flows.plan(&d.project, "nocne-bledy", &hash, "23:00", false).unwrap_err(), "nie ma narzędzi");
        assert_eq!(d.flows.start(&d.project, "nocne-bledy", &hash).unwrap_err(), "nie ma narzędzi");
    }

    #[test]
    fn the_mac_stays_awake_before_a_planned_start() {
        let (d, ten) = planned(false);
        assert!(d.flows.needs_mac());
        // Also long before: a Mac that fell asleep would not wake up for it.
        *d.host.now.lock().unwrap() = ten - 14 * HOUR;
        assert!(d.flows.needs_mac());
        d.flows.unplan(&d.project, "nocne-bledy").unwrap();
        assert!(!d.flows.needs_mac());
    }

    #[test]
    fn plans_survive_a_restart() {
        let (mut d, ten) = planned(false);
        d.restart();
        at(&d, ten + HOUR + HOUR / 2);
        assert_eq!(d.flows.runs().len(), 1);
        d.restart();
        d.ticks(2);
        assert_eq!((d.flows.runs().len(), plan_of(&d)), (1, None));
    }

    #[test]
    fn a_run_that_waits_for_the_owner_lets_the_mac_sleep() {
        let (d, id) = Desk::started(&sample());
        d.hand_in(&id, "szuka", None, Some("Który sklep?"));
        assert_eq!((d.run(&id).state, d.flows.needs_mac()), (RunState::Waiting, false));
    }

    #[test]
    fn a_card_warns_about_a_night_on_the_battery() {
        let d = Desk::new();
        d.draft(&sample());
        let warned = || d.flows.list(&[])[0].warnings.iter().any(|w| w == "Mac działa na baterii (64%). Przy 15% Desk pozwoli mu zasnąć i workflow stanie. Podłącz zasilanie i nie zamykaj klapy.");
        assert!(!warned());
        *d.host.battery.lock().unwrap() = Some(64);
        assert!(warned());
    }

    #[test]
    fn a_card_warns_about_sessions_that_will_ask_for_permission() {
        let d = Desk::new();
        d.draft(&json!({ "version": 1, "id": "noc", "name": "Noc", "goal": "Szukać", "roles": [
            { "id": "a", "name": "A", "agent": "claude", "task": "Szukaj.", "relay": [{ "agent": "codex" }] },
        ] }));
        let warned = || d.flows.list(&[])[0].warnings.iter().find(|w| w.contains("o zgodę")).cloned();
        assert_eq!(warned(), None);
        *d.host.asks.lock().unwrap() = vec!["gemini"];
        assert_eq!(warned(), None, "an agent this workflow does not use");
        *d.host.asks.lock().unwrap() = vec!["codex"];
        assert_eq!(warned().unwrap(), "Codex będzie pytać o zgodę na polecenia, a gdy nikt nie odpowie, sesja stanie. Na noc włącz „Auto-zgody agentów” na Starcie.");
        *d.host.asks.lock().unwrap() = vec!["claude", "codex"];
        assert!(warned().unwrap().starts_with("Claude Code i Codex będą pytać"));
    }

    #[test]
    fn a_run_stopped_before_its_session_opened_opens_nothing_later() {
        let d = Desk::new();
        let hash = d.draft(&sample());
        let id = d.flows.start(&d.project, "nocne-bledy", &hash).unwrap();
        d.flows.event(&id, Event::Stop).unwrap();
        d.ticks(5);
        assert_eq!(d.host.count("open"), 0);
    }

    /// The agent that writes the workflow may be wrong about what runs in the owner's session.
    #[test]
    fn a_session_of_the_owner_is_named_as_it_really_is_and_works_in_one_workflow() {
        let d = Desk::new();
        let mut v = sample();
        v["roles"][0]["session"] = json!("self");
        v["roles"][0]["model"] = json!("inny");
        let draft = |v: &Value| d.flows.draft("sklep-1", &d.project, &parse(v).unwrap());
        assert!(draft(&v).unwrap_err().contains("„sklep-1” nie jest otwarta"));
        let seat = |agent: &str, account: &str, folder: &Path| SessionIdentity {
            seat: serde_json::from_value(json!({ "agent": agent, "account": account })).unwrap(),
            folder: folder.into(),
        };
        d.host.sessions.lock().unwrap().insert("sklep-1".into(), seat("codex", "firma2", &d.project));
        let (card, _) = draft(&v).unwrap();
        let role = &card.def.as_ref().unwrap().roles[0];
        assert_eq!((role.session.as_deref(), role.agent.as_str(), role.account.as_deref(), &role.model), (Some("sklep-1"), "codex", Some("firma2"), &None));
        let id = d.flows.start(&d.project, "nocne-bledy", &card.hash).unwrap();
        let foreign = Desk::new();
        let same = card.def.as_ref().unwrap();
        d.flows.store.save_draft(&foreign.project, same, "sklep-1").unwrap();
        assert!(d.flows.start(&foreign.project, "nocne-bledy", &card.hash).unwrap_err().contains("pracuje już"));
        d.ticks(3);
        assert_eq!(d.host.sent.lock().unwrap()[0].0, "sklep-1");
        assert_eq!(d.flows.project_of("sklep-1", Path::new("/swoj")), Path::new("/swoj"), "it stays a session of its own folder");

        v["name"] = json!("Drugi");
        let (second, _) = draft(&v).unwrap();
        assert!(d.flows.start(&d.project, "drugi", &second.hash).unwrap_err().contains("pracuje już w workflow „Nocne błędy”"));
        d.flows.event(&id, Event::Stop).unwrap();
        d.ticks(3);
        assert_eq!(d.host.count("close") + d.host.count("interrupt"), 0);
        // Another agent was started in it since the card was shown.
        d.host.sessions.lock().unwrap().insert("sklep-1".into(), seat("claude", "firma2", &d.project));
        assert!(d.flows.start(&d.project, "drugi", &second.hash).unwrap_err().contains("innym agencie lub koncie"));
        d.host.sessions.lock().unwrap().insert("sklep-1".into(), seat("codex", "firma3", &d.project));
        assert!(d.flows.start(&d.project, "drugi", &second.hash).unwrap_err().contains("innym agencie lub koncie"));
        d.host.sessions.lock().unwrap().insert("sklep-1".into(), seat("codex", "firma2", &foreign.project));
        assert!(d.flows.start(&d.project, "drugi", &second.hash).unwrap_err().contains("innego projektu"));
        d.host.sessions.lock().unwrap().clear();
        assert!(d.flows.start(&d.project, "drugi", &second.hash).unwrap_err().contains("nie jest otwarta"));
    }

    #[test]
    fn a_report_from_a_stranger_is_refused() {
        let (d, _) = Desk::started(&sample());
        let report = Report { result: "ok".into(), summary: String::new(), items: None, ..Report::default() };
        assert_eq!(d.flows.hand_in("obca-1", Handed::Result(report)).unwrap_err(),"Ta sesja nie ma teraz sprawy do oddania.");
    }

    #[test]
    fn a_question_reaches_the_owner_and_the_answer_the_session() {
        let (d, id) = Desk::started(&sample());
        d.hand_in(&id, "szuka", None, Some("Który sklep?"));
        let run = d.run(&id);
        assert_eq!(run.state, RunState::Waiting);
        assert!(run.bus.iter().any(|m| m.kind == BusKind::Question));
        d.flows.event(&id, Event::Answer { question: run.questions[0].id, text: "Oba".into() }).unwrap();
        d.ticks(3);
        assert!(d.host.sent.lock().unwrap().last().unwrap().1.contains("Oba"));
    }

    #[test]
    fn the_hour_of_the_end_is_the_next_one() {
        let end = |v: Value| {
            let mut s = sample();
            s["end"] = v;
            parse(&s).unwrap().end
        };
        let at = |h: u32, m: u32, day: u32| Local.with_ymd_and_hms(2026, 12, day, h, m, 0).unwrap().timestamp_millis();
        let late = at(23, 30, 22);
        assert_eq!(end_at(&end(json!({"at": "07:00"})), late, late), Some(at(7, 0, 23)));
        assert_eq!(end_at(&end(json!({"at": "23:45"})), late, late), Some(at(23, 45, 22)));
        assert_eq!(end_at(&end(json!({"at": "23:30"})), late, late), Some(at(23, 30, 23)));
        assert_eq!(end_at(&end(json!({"hours": 2})), late, late), Some(at(1, 30, 23)));
        assert_eq!(end_at(&end(json!({"at": "07:00", "hours": 2})), late, late), Some(at(1, 30, 23)), "whichever comes first");
        // Changed later: the hours still count from the start.
        assert_eq!(end_at(&end(json!({"hours": 2})), late, at(1, 0, 23)), Some(at(1, 30, 23)));
        assert_eq!(end_at(&end(json!({"rounds": 2})), late, late), None);
        assert_eq!(Local.timestamp_millis_opt(late).unwrap().hour(), 23);
    }

    #[test]
    fn empty_copies_of_ended_runs_go_once_their_sessions_are_closed() {
        let (d, id) = Desk::started(&sample());
        d.flows.event(&id, Event::Stop).unwrap();
        d.ticks(2);
        let hash = d.run(&id).hash;
        let second = d.flows.start(&d.project, "nocne-bledy", &hash).unwrap();
        d.ticks(1);
        assert_eq!(d.host.count("drop"), 0, "its session is still open");
        d.flows.event(&second, Event::Stop).unwrap();
        let slug = d.run(&id).roles["szuka"].slug.clone().unwrap();
        d.host.turn(&slug, TurnState::Gone);
        d.flows.start(&d.project, "nocne-bledy", &hash).unwrap();
        d.ticks(1);
        assert_eq!(d.host.count(&format!("drop {id} wspolna")), 1);
    }

    #[test]
    fn idle_wait_backs_off_when_no_runs_and_tightens_for_active_runs_or_due_plans() {
        let d = Desk::new();
        assert_eq!(d.flows.next_wait(), IDLE_TICK);
        let hash = d.draft(&sample());
        let id = d.flows.start(&d.project, "nocne-bledy", &hash).unwrap();
        assert_eq!(d.flows.next_wait(), TICK);
        d.flows.event(&id, Event::Stop).unwrap();
        d.ticks(2);
        assert_eq!(d.flows.next_wait(), IDLE_TICK);
    }

    #[test]
    fn planned_workflow_waits_for_limit_reserve_and_pauses_after_three_empty_runs() {
        let d = Desk::new();
        let hash = d.draft(&sample());
        let ten = Local.with_ymd_and_hms(2026, 12, 22, 22, 0, 0).unwrap().timestamp_millis();
        *d.host.now.lock().unwrap() = ten;
        d.flows.plan(&d.project, "nocne-bledy", &hash, "23:00", true).unwrap();
        // Only 18% left (< 30% default reserve): planned start is held with a clear reason.
        d.host.limits.lock().unwrap().insert("acc-1".into(), Limit { used: 82.0, resets_ms: ten + 4 * HOUR });
        *d.host.now.lock().unwrap() = ten + HOUR;
        d.ticks(1);
        assert!(d.flows.runs().is_empty());
        let plan = plan_of(&d).unwrap();
        assert!(plan.why.as_deref().is_some_and(|w| w.contains("18%") && w.contains("30%")));

        // 3 consecutive empty runs pause the schedule with a clear reason.
        d.flows.record_plan_outcome(&d.project, "nocne-bledy", true);
        d.flows.record_plan_outcome(&d.project, "nocne-bledy", true);
        assert!(plan_of(&d).unwrap().next_ms.is_some());
        d.flows.record_plan_outcome(&d.project, "nocne-bledy", true);
        let paused = plan_of(&d).unwrap();
        assert_eq!(paused.next_ms, None);
        assert_eq!(paused.consecutive_empty_runs, 3);
        assert!(paused.why.as_deref().is_some_and(|w| w.contains("3")));
    }
}
