//! Keeps the runs, gives them the time and the state of their sessions, and does
//! what they ask for through a [`Host`].
use super::def::{Definition, End, Role, Stuck, slug as slug_of};
use super::plans::{Due, Plan, due, next};
use super::prompt::writes_results;
use super::run::{BUSY, BusKind, CopyRun, Effect, Event, Limit, Phase, Run, RunState, Turn, TurnState};
use super::store::{FlowView, Store, has_commits, too_old};
use super::tools::{Handed, written};
use crate::owner_events::{What, Word, flow_chat};
use chrono::{Local, TimeZone};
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

/// The place of a run in the list of the owner.
pub fn chat_of(run: &Run) -> String {
    flow_chat(Path::new(&run.project), &run.flow_id, &run.id)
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

pub trait Host: Send + Sync + 'static {
    fn now_ms(&self) -> i64;
    fn accounts(&self) -> Vec<AccountName>;
    /// What is known about the limits of the accounts of this run, by `Seat::key`.
    fn limits(&self, run: &Run) -> BTreeMap<String, Limit>;
    fn turns(&self, slugs: &[String]) -> BTreeMap<String, Turn>;
    fn open(&self, run: &Run, role: &Role) -> Result<Opened, String>;
    /// `Err(run::BUSY)`: someone writes there right now.
    fn send(&self, slug: &str, text: &str) -> Result<(), String>;
    fn interrupt(&self, slug: &str);
    /// One commit with everything that changed in the copy; `None` when nothing did.
    fn commit(&self, project: &Path, copy: &CopyRun, message: &str) -> Result<Option<String>, String>;
    /// The same on a branch of its own, and the copy is clean again.
    fn set_aside(&self, project: &Path, copy: &CopyRun, branch: &str, message: &str) -> Result<Option<String>, String>;
    /// Removes a copy nobody uses and that has no work in it.
    fn drop_empty_copy(&self, run: &Run, copy: &str);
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
    /// Which start of the computer this is; empty when that is not known.
    fn boot(&self) -> String;
    /// Is `text` the last message the session got? `None`: its conversation is not known.
    fn heard(&self, slug: &str, text: &str) -> Option<bool>;
    /// What the session did so far, put together from its conversation and its folder.
    fn brief(&self, slug: &str, dir: &Path) -> String;
    /// A session wrote or corrected a workflow: its card goes to the owner.
    fn drafted(&self, card: &FlowView);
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
    /// The computer is being held awake.
    awake: Mutex<bool>,
    plans: Mutex<Vec<Plan>>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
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
            awake: Mutex::default(),
        })
    }

    /// How long `watch()` may sleep before the next tick: 2 s while any run is active or
    /// has pending work, otherwise up to 30 s bounded by the nearest scheduled plan.
    fn next_wait(&self) -> Duration {
        let active = lock(&self.slots)
            .iter()
            .any(|s| s.run.active() || !s.run.pending.is_empty());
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
        Err(tr!(
            "Workflow zmienił się od czasu pokazania karty. Sprawdź nową wersję i kliknij jeszcze raz.",
            "The workflow has changed since the card was shown. Check the new version and click again."
        )
        .into())
    }

    /// Only the owner's click leads here, now or on an hour they confirmed.
    pub fn start(&self, project: &Path, id: &str, hash: &str) -> Result<String, String> {
        let def = self.shown(project, id, hash)?;
        self.host.can_run(&def)?;
        let (now, git) = (self.host.now_ms(), has_commits(project));
        let folder = project.to_string_lossy().into_owned();
        let run_id = {
            let mut slots = lock(&self.slots);
            if slots.iter().any(|s| s.run.active() && s.run.flow_id == def.id && s.run.project == folder) {
                return Err(tr!("Ten workflow już działa.", "This workflow is already running.").into());
            }
            if let Some(other) = slots.iter().find(|s| !git && s.run.active() && s.run.project == folder) {
                let name = &other.run.name;
                return Err(tr!(
                    format!("W tym folderze pracuje już workflow „{name}”. Bez gita sesje nie mają osobnych kopii, więc poczekaj, aż skończy, albo go zatrzymaj."),
                    format!("The workflow \"{name}\" is already working in this folder. Without git the sessions have no copies of their own, so wait until it ends or stop it.")
                ));
            }
            let run_id = new_id(&def.id, now, |id| slots.iter().any(|s| s.run.id == id));
            let end = end_at(&def.end, now, now);
            let mut run = Run::new(run_id.clone(), folder, def, hash.into(), now, end, git);
            run.boot = self.host.boot();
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
        slots.iter_mut().find(|s| s.run.id == run).ok_or_else(no_such_run)?.on(ev, self.host.now_ms())?;
        self.keep(slots, Some(run));
        *lock(&self.news) = true;
        self.wake.notify_all();
        Ok(())
    }

    /// The project a session works on. One of a run sits in a copy of it.
    pub fn project_of(&self, slug: &str, folder: &Path) -> PathBuf {
        let of_run = lock(&self.slots).iter().rev().find(|s| s.run.slugs().iter().any(|s| s == slug)).map(|s| s.run.project.clone().into());
        of_run.unwrap_or_else(|| folder.into())
    }

    /// Writes a workflow down and shows its card; true when the workflow is running now.
    pub fn draft(&self, slug: &str, folder: &Path, def: &Definition) -> Result<(FlowView, bool), String> {
        let project = self.project_of(slug, folder);
        let foreign = self.store.load(&project, &def.id).is_ok() && self.store.author(&project, &def.id).as_deref() != Some(slug);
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
            // What does not fit is not an answer: the session gets a reminder, as for none at all.
            if let Some(handed) = self.host.answer(&slug).as_deref().and_then(written)
                && let Err(e) = self.hand_in(&slug, handed)
            {
                eprintln!("workflow {run}: the written result of {slug} was not taken: {e}");
            }
        }
    }

    /// What a session handed in through `workflow_report`; the answer is for that session.
    pub fn hand_in(&self, slug: &str, handed: Handed) -> Result<String, String> {
        let found = lock(&self.slots).iter().filter(|s| s.run.active()).find_map(|s| Some((s.run.id.clone(), s.run.role_of(slug)?.to_string())));
        let (run, role) = found.ok_or_else(|| tr!("Ta sesja nie ma teraz sprawy do oddania.", "This session has nothing to hand in right now.").to_string())?;
        let report = match handed {
            Handed::Result(report) => report,
            Handed::Description(text) => {
                self.event(&run, Event::HandedOff { role, text })?;
                return Ok(tr!("Opis przyjęty. Zakończ turę, sprawę dokończy następna sesja.", "The description is in. End your turn, the next session finishes the case.").into());
            }
        };
        let (asks, result) = (report.question.is_some(), slug_of(&report.result));
        self.event(&run, Event::Reported { role: role.clone(), report })?;
        if asks {
            return Ok(tr!("Pytanie zapisane. Zakończ turę, sprawa wróci razem z odpowiedzią.", "The question is written down. End your turn, the case comes back with the answer.").into());
        }
        let mut next: Vec<String> = Vec::new();
        if let Some(s) = lock(&self.slots).iter().find(|s| s.run.id == run) {
            for l in s.run.def.links.iter().filter(|l| l.from == role && l.on == result) {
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
        let next_ms = next(at, self.host.now_ms()).ok_or_else(|| {
            tr!(format!("Godzina „{at}” jest nieprawidłowa. Podaj ją jako GG:MM."), format!("The hour \"{at}\" is not valid. Write it as HH:MM."))
        })?;
        let plan = Plan { project: project.into(), id: id.into(), hash: hash.into(), at: at.into(), daily, next_ms: Some(next_ms), why: None };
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
                self.start(&plan.project, &plan.id, &plan.hash).err()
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
        }
    }

    fn read_limits(&self, id: &str) {
        let now = self.host.now_ms();
        if lock(&self.limits_ms).get(id).is_some_and(|last| now - last < LIMITS_MS) {
            return;
        }
        lock(&self.limits_ms).insert(id.into(), now);
        let run = lock(&self.slots).iter().find(|s| s.run.id == id).map(|s| s.run.clone());
        let limits = run.map(|run| self.host.limits(&run)).unwrap_or_default();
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
            self.keep(slots, Some(&id));
            (run, effect, again)
        };
        let answer = self.perform(&run, effect, again);
        let mut slots = lock(&self.slots);
        if let Some(slot) = slots.iter_mut().find(|s| s.run.id == run.id) {
            slot.run.pending.pop_front();
            slot.run.doing = false;
            if let Some(ev) = answer
                && let Err(e) = slot.on(ev, self.host.now_ms())
            {
                eprintln!("workflow {}: {e}", run.id);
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
            Effect::Open { role } => match self.host.open(run, &run.to_open(&role)?) {
                Ok(o) => Event::Opened { role, slug: o.slug, dir: o.dir, branch: o.branch },
                Err(why) if crate::worktree_disk::is_away(&why) => Event::NoDisk { role, why },
                Err(error) => Event::OpenFailed { role, error },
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
            Effect::Interrupt { slug } => {
                self.host.interrupt(&slug);
                return None;
            }
            Effect::Brief { role, slug, dir } => Event::Briefed { role, text: self.host.brief(&slug, Path::new(&dir)) },
            Effect::Commit { job, copy, message } => match run.copies.get(&copy).ok_or_else(missing).and_then(|c| self.host.commit(Path::new(&run.project), c, &message)) {
                Ok(commit) => Event::Saved { job, copy, commit },
                Err(error) => Event::SaveFailed { job, copy, error },
            },
            Effect::SetAside { job, copy, branch, message } => {
                match run.copies.get(&copy).ok_or_else(missing).and_then(|c| self.host.set_aside(Path::new(&run.project), c, &branch, &message)) {
                    Ok(commit) => Event::Saved { job, copy, commit },
                    Err(error) => Event::SaveFailed { job, copy, error },
                }
            }
            Effect::Notify { title, body, what, quiet } => {
                self.host.notify(Word { chat: &chat_of(&run), what, title: &title, body: &body, project: &run.project }, quiet);
                return None;
            }
        })
    }

    /// Copies of ended runs with nothing saved in them go, once their sessions are closed.
    fn drop_empty_copies(&self) {
        let ended: Vec<Run> = lock(&self.slots).iter().filter(|s| !s.run.active()).map(|s| s.run.clone()).collect();
        for run in ended {
            for (name, _) in run.copies.iter().filter(|(_, c)| c.commits == 0 && c.path.is_some()) {
                let slugs: Vec<String> = run.roles.values().filter(|r| r.copy == *name).flat_map(|r| r.sessions()).cloned().collect();
                let turns = self.host.turns(&slugs);
                if slugs.iter().any(|s| turns.get(s).is_none_or(|t| t.state != TurnState::Gone)) {
                    continue;
                }
                self.host.drop_empty_copy(&run, name);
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
        let slots = lock(&self.slots);
        for v in &mut all {
            v.warnings.extend(battery.clone());
            v.warnings.extend(v.def.as_ref().and_then(|d| self.will_ask(d)));
            v.plan = plans.iter().find(|p| p.of(Path::new(&v.project), &v.id)).map(|p| p.view(&v.hash));
            v.run = slots.iter().rev().find(|s| s.run.flow_id == v.id && s.run.project == v.project).map(|s| s.run.id.clone());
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

fn no_such_run() -> String {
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
fn end_at(end: &End, started_ms: i64, now_ms: i64) -> Option<i64> {
    let hours = end.hours.map(|h| started_ms + (h * 3_600_000.0) as i64);
    let hour = end.at.as_deref().and_then(|at| next(at, now_ms));
    hours.into_iter().chain(hour).min()
}

/// A Desk without sessions, shared by the tests of the runner and of the tools.
#[cfg(test)]
pub(super) mod fake {
    use super::*;
    use crate::flow::def::parse;
    use crate::flow::run::{Ask, Report, ReportItem};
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
        pub limits: Mutex<BTreeMap<String, Limit>>,
        /// Desk goes down in the middle of pasting.
        pub dies: Mutex<bool>,
        pub boot: Mutex<String>,
        pub battery: Mutex<Option<u8>>,
        pub asks: Mutex<Vec<&'static str>>,
        pub no_tools: Mutex<bool>,
        pub heard: Mutex<Option<bool>>,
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
            let slug = format!("{}-{}", role.id, self.count("open"));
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
        fn interrupt(&self, slug: &str) {
            self.log(format!("interrupt {slug}"));
        }
        fn commit(&self, _: &Path, copy: &CopyRun, message: &str) -> Result<Option<String>, String> {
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
        fn limits(&self, _: &Run) -> BTreeMap<String, Limit> {
            self.log("limits");
            self.limits.lock().unwrap().clone()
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
            let items = items.map(|l| l.iter().map(|t| ReportItem { title: (*t).into(), detail: String::new() }).collect());
            let question = question.map(|t| Ask { text: t.into(), options: vec![] });
            let report = Report { result: "ok".into(), summary: "zrobione".into(), items, question };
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
                let items = items.map(|l| l.iter().map(|t| ReportItem { title: (*t).into(), detail: String::new() }).collect());
                d.flows.hand_in(&slug, Handed::Result(Report { result: "ok".into(), summary: "zrobione".into(), items, question: None })).unwrap();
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
        let items = Some(vec![ReportItem { title: "Zły VAT".into(), detail: String::new() }]);
        d.flows.hand_in("szuka-1", Handed::Result(Report { result: "ok".into(), summary: String::new(), items, question: None })).unwrap();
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
        assert_eq!(plan_of(&d), Some(PlanView { at: "23:00".into(), daily: false, next_ms: Some(ten + HOUR), stale: false, why: None }));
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

    #[test]
    fn a_report_from_a_stranger_is_refused() {
        let (d, _) = Desk::started(&sample());
        let report = Report { result: "ok".into(), summary: String::new(), items: None, question: None };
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
}
