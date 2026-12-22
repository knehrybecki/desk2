//! Keeps the runs, gives them the time and the state of their sessions, and does
//! what they ask for through a [`Host`].
use super::def::{Definition, End, Role, minute_of_day, slug as slug_of};
use super::prompt::writes_results;
use super::run::{BUSY, BusKind, CopyRun, Effect, Event, Limit, Phase, Run, RunState, Turn, TurnState};
use super::store::{FlowView, Store, has_commits, too_old};
use super::tools::{Handed, written};
use chrono::{Days, Local, TimeZone};
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

pub const TICK: Duration = Duration::from_secs(2);
/// How often the limits of the accounts are read.
const LIMITS_MS: i64 = 60_000;
/// A host's answer when Desk got locked in the meantime: do it after the lock is gone.
pub const LOCKED: &str = "locked";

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
    fn locked(&self) -> bool;
    fn turns(&self, slugs: &[String]) -> BTreeMap<String, Turn>;
    fn open(&self, run: &Run, role: &Role) -> Result<Opened, String>;
    /// `Err(run::BUSY)`: someone writes there right now. Like `open`, it looks at
    /// the lock itself right before the act: `Err(LOCKED)`.
    fn send(&self, slug: &str, text: &str) -> Result<(), String>;
    fn interrupt(&self, slug: &str);
    /// One commit with everything that changed in the copy; `None` when nothing did.
    fn commit(&self, project: &Path, copy: &CopyRun, message: &str) -> Result<Option<String>, String>;
    /// The same on a branch of its own, and the copy is clean again.
    fn set_aside(&self, project: &Path, copy: &CopyRun, branch: &str, message: &str) -> Result<Option<String>, String>;
    /// Removes a copy nobody uses and that has no work in it.
    fn drop_empty_copy(&self, run: &Run, copy: &str);
    fn notify(&self, title: &str, body: &str);
    fn changed(&self, run: &Run);
    /// What the session wrote in the turn that has ended, once: the next call finds nothing.
    fn answer(&self, slug: &str) -> Option<String>;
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
    /// What the runs asked for and nobody has done yet, in order.
    queue: Mutex<VecDeque<(String, Effect)>>,
    /// Something was put in the queue between two looks.
    news: Mutex<bool>,
    wake: Condvar,
    /// Runs that already said they wait for the lock to go.
    told_locked: Mutex<BTreeSet<String>>,
    /// When the limits were last read, for each run.
    limits_ms: Mutex<BTreeMap<String, i64>>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl Flows {
    pub fn new(host: Arc<dyn Host>, store: Store) -> Arc<Self> {
        let now = host.now_ms();
        let slots = store
            .load_runs()
            .into_iter()
            .map(|mut run| {
                let saved = serde_json::to_string(&run).unwrap_or_default();
                if run.active() {
                    run.interrupted(now);
                }
                let mut slot = Slot { run, saved };
                slot.keep(&store);
                slot
            })
            .collect();
        Arc::new(Self {
            host,
            store,
            slots: Mutex::new(slots),
            queue: Mutex::default(),
            news: Mutex::default(),
            wake: Condvar::new(),
            told_locked: Mutex::default(),
            limits_ms: Mutex::default(),
        })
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
                let until = Instant::now() + TICK;
                loop {
                    let left = until.saturating_duration_since(Instant::now());
                    let (mut news, _) = flows.wake.wait_timeout_while(lock(&flows.news), left, |n| !*n).unwrap_or_else(|e| e.into_inner());
                    if !std::mem::take(&mut *news) {
                        break;
                    }
                    drop(news);
                    let one = std::panic::AssertUnwindSafe(|| flows.do_queued());
                    let _ = std::panic::catch_unwind(one);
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

    /// Only the owner's click leads here.
    pub fn start(&self, project: &Path, id: &str, hash: &str) -> Result<String, String> {
        let def = self.shown(project, id, hash)?;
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
            let run = Run::new(run_id.clone(), folder, def, hash.into(), now, end, git);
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
        let changed = {
            let mut slots = lock(&self.slots);
            let slot = slots.iter_mut().find(|s| s.run.id == run).ok_or_else(no_such_run)?;
            let before = slot.run.active();
            let effects = slot.run.on(ev, self.host.now_ms())?;
            let mut queue = lock(&self.queue);
            queue.extend(effects.into_iter().map(|e| (run.to_string(), e)));
            if before && slot.run.state == RunState::Done {
                queue.push_back((run.into(), Effect::Notify { title: slot.run.name.clone(), body: slot.run.reason.clone() }));
            }
            drop(queue);
            slot.keep(&self.store).then(|| slot.run.clone())
        };
        if let Some(run) = changed {
            self.host.changed(&run);
        }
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
        let writes = |s: &Slot, id: &str| s.run.to_open(id).is_some_and(|role| writes_results(&role));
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

    /// Looks at the sessions of every run and does what follows from it.
    pub fn tick(&self) {
        self.do_queued();
        let active: Vec<_> = lock(&self.slots).iter().filter(|s| s.run.active()).map(|s| (s.run.id.clone(), s.run.slugs())).collect();
        for (run, slugs) in active {
            if self.host.locked() {
                let _ = self.event(&run, Event::Locked);
            }
            self.read_limits(&run);
            let turns = self.host.turns(&slugs);
            self.read_answers(&run, &turns);
            let _ = self.event(&run, Event::Tick(turns));
            self.do_queued();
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
        if !self.host.locked() {
            lock(&self.told_locked).clear();
        }
        let mut waiting = VecDeque::new();
        loop {
            let Some((run, effect)) = lock(&self.queue).pop_front() else { break };
            let reaches_a_session = matches!(effect, Effect::Open { .. } | Effect::Send { .. } | Effect::Say { .. });
            // Asked each time: opening a session takes seconds, and the owner may lock Desk meanwhile.
            if !(reaches_a_session && self.host.locked()) && self.perform(&run, effect.clone()) {
                continue;
            }
            if lock(&self.told_locked).insert(run.clone()) {
                let text = tr!("Desk jest zablokowany, workflow czeka.", "Desk is locked, the workflow waits.").into();
                let _ = self.event(&run, Event::Note { kind: BusKind::Note, text });
            }
            waiting.push_back((run, effect));
        }
        let mut queue = lock(&self.queue);
        waiting.append(&mut queue);
        *queue = waiting;
    }

    /// False: Desk is locked, so nothing was done.
    fn perform(&self, id: &str, effect: Effect) -> bool {
        let Some(run) = lock(&self.slots).iter().find(|s| s.run.id == id && s.run.wants(&effect)).map(|s| s.run.clone()) else { return true };
        let missing = || tr!("nie ma kopii kodu", "there is no code copy").to_string();
        let answer = match effect {
            Effect::Open { role } => match run.to_open(&role).map(|r| self.host.open(&run, &r)) {
                Some(Ok(o)) => Event::Opened { role, slug: o.slug, dir: o.dir, branch: o.branch },
                Some(Err(e)) if e == LOCKED => return false,
                Some(Err(error)) => Event::OpenFailed { role, error },
                None => return true,
            },
            Effect::Send { role, slug, text } => match self.host.send(&slug, &text) {
                Ok(()) => Event::Sent { role },
                Err(e) if e == LOCKED => return false,
                Err(error) => Event::SendFailed { role, error },
            },
            Effect::Say { slug, text } => match self.host.send(&slug, &text) {
                Ok(()) => return true,
                Err(e) if e == LOCKED => return false,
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
                return true;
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
            Effect::Notify { title, body } => {
                self.host.notify(&title, &body);
                return true;
            }
        };
        if let Err(e) = self.event(id, answer) {
            eprintln!("workflow {id}: {e}");
        }
        true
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
        let slots = lock(&self.slots);
        for v in &mut all {
            v.run = slots.iter().rev().find(|s| s.run.flow_id == v.id && s.run.project == v.project).map(|s| s.run.id.clone());
        }
        all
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
    let hour = end.at.as_deref().and_then(minute_of_day).and_then(|m| {
        let today = Local.timestamp_millis_opt(now_ms).single()?.date_naive();
        (0..3u64)
            .filter_map(|d| Local.from_local_datetime(&(today + Days::new(d)).and_hms_opt((m / 60).into(), (m % 60).into(), 0)?).earliest())
            .map(|t| t.timestamp_millis())
            .find(|t| *t > now_ms)
    });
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
        pub locked: Mutex<bool>,
        /// The owner locks Desk while a session is being opened.
        pub locks_itself: Mutex<bool>,
        /// Locked between the runner's look and the act itself.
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
        fn locked(&self) -> bool {
            *self.locked.lock().unwrap()
        }
        fn turns(&self, slugs: &[String]) -> BTreeMap<String, Turn> {
            let all = self.turns.lock().unwrap();
            slugs.iter().filter_map(|s| all.get(s).map(|t| (s.clone(), *t))).collect()
        }
        fn open(&self, run: &Run, role: &Role) -> Result<Opened, String> {
            if *self.refuses.lock().unwrap() {
                return Err(LOCKED.into());
            }
            if *self.locks_itself.lock().unwrap() {
                *self.locked.lock().unwrap() = true;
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
        fn notify(&self, title: &str, _: &str) {
            self.log(format!("notify {title}"));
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
            let flows = Flows::new(host.clone(), Store::new(dir.path().join("flows")));
            Self { host, flows, project, dir }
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
    use crate::flow::run::Report;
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
        assert_eq!(d.host.count("notify Nocne błędy"), 1);
        // Every change was announced with a higher number and written down.
        assert_eq!(u64::from(*d.host.changes.lock().unwrap()), run.seq);
        assert_eq!(d.flows.store.load_runs()[0].state, RunState::Done);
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
        d.ticks(4);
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

    #[test]
    fn a_session_starting_under_a_locked_desk_is_not_called_stuck() {
        let d = Desk::new();
        let hash = d.draft(&sample());
        let id = d.flows.start(&d.project, "nocne-bledy", &hash).unwrap();
        d.flows.do_queued();
        let slug = d.run(&id).roles["szuka"].slug.clone().unwrap();
        d.host.turn(&slug, TurnState::Starting);
        *d.host.locked.lock().unwrap() = true;
        d.ticks(400);
        assert_eq!((d.run(&id).state, d.run(&id).questions.len()), (RunState::Running, 0));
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
    fn a_run_active_at_startup_is_stopped_with_a_reason() {
        let (d, id) = Desk::started(&sample());
        let again = Flows::new(d.host.clone(), Store::new(d.dir.path().join("flows")));
        let run = again.runs().into_iter().find(|r| r.id == id).unwrap();
        assert_eq!((run.state, run.reason.as_str()), (RunState::Stopped, "Desk został zamknięty w trakcie pracy."));
        assert!(run.ended_ms.is_some());
        assert_eq!(again.store.load_runs()[0].state, RunState::Stopped);
    }

    #[test]
    fn a_locked_desk_waits() {
        let d = Desk::new();
        let hash = d.draft(&sample());
        *d.host.locked.lock().unwrap() = true;
        let id = d.flows.start(&d.project, "nocne-bledy", &hash).unwrap();
        d.ticks(400);
        assert_eq!((d.host.count("open"), d.host.sent.lock().unwrap().len()), (0, 0));
        let said = |id: &str| d.run(id).bus.iter().filter(|m| m.text == "Desk jest zablokowany, workflow czeka.").count();
        assert_eq!((said(&id), d.run(&id).questions.len()), (1, 0));
        *d.host.locked.lock().unwrap() = false;
        d.ticks(3);
        assert_eq!((d.host.count("open"), d.host.sent.lock().unwrap().len()), (1, 1));
    }

    fn two_starts() -> Value {
        let mut v = sample();
        v["roles"].as_array_mut().unwrap().push(json!({"id": "czyta", "name": "Czyta", "agent": "claude", "task": "Przeczytaj.", "copy": "druga"}));
        v["links"].as_array_mut().unwrap().push(json!({"from": "czyta", "to": "naprawia"}));
        v["start"] = json!(["szuka", "czyta"]);
        v
    }

    #[test]
    fn a_lock_in_the_middle_of_the_queue_holds_the_rest_of_it() {
        let d = Desk::new();
        let hash = d.draft(&two_starts());
        *d.host.locks_itself.lock().unwrap() = true;
        d.flows.start(&d.project, "nocne-bledy", &hash).unwrap();
        d.ticks(5);
        assert_eq!((d.host.count("open"), d.host.sent.lock().unwrap().len()), (1, 0), "locked while the first session was opening");
        *d.host.locks_itself.lock().unwrap() = false;
        *d.host.locked.lock().unwrap() = false;
        d.ticks(3);
        assert_eq!((d.host.count("open"), d.host.sent.lock().unwrap().len()), (2, 2));
    }

    #[test]
    fn a_refusal_because_of_the_lock_is_not_a_failure() {
        let d = Desk::new();
        let hash = d.draft(&sample());
        *d.host.refuses.lock().unwrap() = true;
        let id = d.flows.start(&d.project, "nocne-bledy", &hash).unwrap();
        d.ticks(400);
        assert_eq!((d.run(&id).state, d.run(&id).questions.len()), (RunState::Running, 0));
        *d.host.refuses.lock().unwrap() = false;
        d.ticks(3);
        assert_eq!((d.host.count("open"), d.host.sent.lock().unwrap().len()), (1, 1));
    }

    #[test]
    fn a_run_stopped_while_desk_was_locked_opens_nothing_later() {
        let d = Desk::new();
        let hash = d.draft(&sample());
        *d.host.locked.lock().unwrap() = true;
        let id = d.flows.start(&d.project, "nocne-bledy", &hash).unwrap();
        d.ticks(2);
        d.flows.event(&id, Event::Stop).unwrap();
        *d.host.locked.lock().unwrap() = false;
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
}
