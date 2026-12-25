//! When a failure goes back to the agent, how often, and when it waits for a person. No clock, network or window here:
//! all of that is the `Host`. What has been decided is on the disk before anything is sent, so a restart of Desk
//! neither loses it nor sends it twice.
use super::message;
use super::report::{Check, Report, Verdict};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;
use std::sync::Mutex;

/// So many times the agent gets a failure back before it waits for a person.
pub(super) const TRIES: u32 = 3;
/// GitHub is asked again after so many seconds: while the tests run, once the agent has the failure, and while it
/// waits for a person. After an error the pause doubles up to the last one.
const FIRST: u64 = 60;
const RUNNING: u64 = 120;
const SENT: u64 = 600;
const WAITS: u64 = 1800;
const LONGEST: u64 = 3600;
/// A change without any tests for so long has none.
const NO_TESTS: u64 = 900;
/// A cancelled run that was started again may show its old result for so long.
const RERUN: u64 = 1800;
/// A failure read longer ago is read once more before it is sent.
const FRESH: u64 = 120;
/// The agent rests for so long and there is still no new change on GitHub.
const STALLED: u64 = 1800;
/// A branch nobody has touched for so long is forgotten.
const KEEP: u64 = 30 * 86_400;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum State {
    Idle,
    Working,
    Waiting,
}

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Session {
    pub slug: String,
    pub agent: String,
    /// Empty when nobody knows it.
    pub model: String,
    /// None: nobody can tell, and sending finds out.
    pub state: Option<State>,
    pub active: u64,
}

/// A branch with open sessions.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Place {
    pub project: String,
    pub branch: String,
    pub folder: PathBuf,
    /// "owner/name" on GitHub.
    pub repo: String,
    pub head: String,
    /// What was last pushed from here or fetched.
    pub pushed: String,
    /// The address this folder makes its commits with.
    pub me: String,
    /// The newest change was made here and did not come from somewhere else. An address alone can be forged.
    pub made_here: bool,
    pub sessions: Vec<Session>,
}

/// What a person has to know.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Matter {
    pub key: String,
    pub id: String,
    pub chat: String,
    pub text: String,
}

pub(super) trait Host: Send + Sync {
    fn now(&self) -> u64;
    fn places(&self, projects: &BTreeSet<String>) -> Vec<Place>;
    /// None: no network, no `gh`, nobody signed in, or no such branch.
    fn ask(&self, place: &Place) -> Option<Report>;
    fn log(&self, place: &Place, job: u64) -> Option<String>;
    fn rerun(&self, place: &Place, run: u64, failed_only: bool) -> bool;
    fn unlocked(&self) -> bool;
    /// The session is still open and neither works nor waits for an answer.
    fn free(&self, slug: &str) -> bool;
    /// The account of the session is not used up.
    fn room(&self, session: &Session) -> bool;
    /// The error says whether it may have got there after all.
    fn send(&self, slug: &str, text: &str, key: &str) -> Result<(), bool>;
    /// The agent has these failures now.
    fn returned(&self, slug: &str, place: &Place, attempt: u32, tests: &[String]);
    fn tell(&self, matter: &Matter);
    /// The matter of this key waits for nobody any more.
    fn settle(&self, chat: &str, key: &str);
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Why {
    /// All tries are used up.
    Tried,
    /// The same tests fail on the branch it goes to.
    Goal,
    /// Cancelled, or GitHub had no machine, twice.
    Cut,
    /// The agent rests, and there is no new change.
    NoChange,
    /// The agent rests, and its change was not pushed.
    NotPushed,
    /// The change was not made on this computer.
    Others,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "is")]
pub(super) enum Phase {
    Watching,
    /// The failure waits until the session can take it.
    Ready { new: Vec<Check>, known: Vec<String>, goal: String, read: u64 },
    #[serde(rename_all = "camelCase")]
    Sent { attempt: u32, names: Vec<String>, rests_since: Option<u64> },
    Passed,
    Human { why: Why, names: Vec<String>, goal: String, told: bool },
    /// Nothing to do for this change.
    Quiet,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Rerun {
    at: u64,
    jobs: Vec<Option<u64>>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Case {
    sha: String,
    phase: Phase,
    /// How many failures the agent got since the tests passed or a person wrote.
    attempts: u32,
    /// The titles of the changes that did not help.
    tried: Vec<String>,
    /// A person has stopped it for this branch.
    stopped: bool,
    /// The session that has the failure, or whose matter it is.
    session: Option<String>,
    rerun: Option<Rerun>,
    /// When this change was first seen here.
    since: u64,
    ask_at: u64,
    errors: u32,
    touched: u64,
}

impl Case {
    fn new(sha: &str, now: u64) -> Self {
        Self {
            sha: sha.into(), phase: Phase::Watching, attempts: 0, tried: vec![], stopped: false, session: None, rerun: None,
            since: now, ask_at: now, errors: 0, touched: now,
        }
    }
    fn from_zero(&mut self) {
        self.attempts = 0;
        self.tried.clear();
    }
    fn human(&mut self, why: Why, names: Vec<String>, goal: &str) {
        self.phase = Phase::Human { why, names, goal: goal.into(), told: false };
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Data {
    /// The projects where it is switched on.
    on: BTreeSet<String>,
    cases: BTreeMap<String, Case>,
}

/// For the window.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub on: bool,
    pub branch: String,
    /// "none", "watching", "ready", "sent", "passed", "tried", "goal", "cut", "noChange", "notPushed", "others" or "stopped".
    pub state: &'static str,
    pub attempt: u32,
    pub of: u32,
    pub tests: Vec<String>,
    pub goal: String,
}

fn key(project: &str, branch: &str) -> String {
    format!("{project}\n{branch}")
}

fn names(checks: &[Check]) -> Vec<String> {
    checks.iter().map(|c| c.name.clone()).collect()
}

pub(super) struct Watch<H> {
    pub host: H,
    path: PathBuf,
    data: Mutex<Data>,
}

impl<H: Host> Watch<H> {
    /// A file that cannot be read means that it is switched off everywhere.
    pub fn new(host: H, path: PathBuf) -> Self {
        let data = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        Self { host, path, data: Mutex::new(data) }
    }

    fn data(&self) -> std::sync::MutexGuard<'_, Data> {
        self.data.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The change is only made when it is also on the disk.
    fn edit(&self, change: impl FnOnce(&mut Data)) -> Result<(), String> {
        let mut data = self.data();
        let mut new = data.clone();
        change(&mut new);
        if new != *data {
            crate::accounts::write_atomic(&self.path, &serde_json::to_vec(&new).map_err(|e| e.to_string())?)?;
            *data = new;
        }
        Ok(())
    }

    /// Writes down what follows from `seen`. False: a person or another change was faster, or the disk refused.
    fn put(&self, key: &str, seen: Option<&Case>, new: &Case) -> bool {
        let mut same = false;
        let written = self.edit(|d| {
            same = d.cases.get(key) == seen && key.split_once('\n').is_some_and(|(project, _)| d.on.contains(project));
            if same {
                d.cases.insert(key.into(), new.clone());
            }
        });
        same && written.map_err(|e| eprintln!("ci-return: {e}")).is_ok()
    }

    // ── What a person does ──────────────────────────────────────────────────

    pub fn set(&self, project: &str, on: bool) -> Result<(), String> {
        self.edit(|d| {
            if on { d.on.insert(project.into()); } else { d.on.remove(project); }
        })
    }

    /// `stop` false: from the beginning, with all tries.
    pub fn stop(&self, project: &str, branch: &str, stop: bool) -> Result<(), String> {
        let now = self.host.now();
        let mut matter = None;
        self.edit(|d| {
            let case = d.cases.entry(key(project, branch)).or_insert_with(|| Case::new("", now));
            (case.stopped, case.touched) = (stop, now);
            matter = case.session.clone().filter(|_| matches!(case.phase, Phase::Human { .. }));
            if !stop {
                case.from_zero();
                // The agent that has this failure already does not get it again.
                if !matches!(case.phase, Phase::Sent { .. }) {
                    (case.phase, case.ask_at, case.since, case.rerun) = (Phase::Watching, now, now, None);
                }
            }
        })?;
        if let Some(chat) = matter {
            self.host.settle(&chat, &key(project, branch));
        }
        Ok(())
    }

    /// A person wrote in this session, so they know of the failure and the tries begin anew.
    pub fn person_wrote(&self, slug: &str) {
        if !self.data().cases.values().any(|c| c.session.as_deref() == Some(slug)) {
            return;
        }
        let mut settled = vec![];
        let written = self.edit(|d| {
            for (key, case) in d.cases.iter_mut().filter(|(_, c)| c.session.as_deref() == Some(slug)) {
                case.from_zero();
                if matches!(case.phase, Phase::Human { .. }) {
                    case.phase = Phase::Quiet;
                    settled.push(key.clone());
                }
            }
        });
        if let Err(e) = written {
            return eprintln!("ci-return: {e}");
        }
        settled.iter().for_each(|key| self.host.settle(slug, key));
    }

    pub fn view(&self, project: &str, branch: &str) -> View {
        let data = self.data();
        let mut view = View { on: data.on.contains(project), branch: branch.into(), state: "none", of: TRIES, ..View::default() };
        let Some(case) = data.cases.get(&key(project, branch)).filter(|_| view.on) else { return view };
        view.attempt = case.attempts;
        view.state = match &case.phase {
            Phase::Watching => "watching",
            Phase::Ready { new, .. } => {
                (view.attempt, view.tests) = (case.attempts + 1, names(new));
                "ready"
            }
            Phase::Sent { attempt, names, .. } => {
                (view.attempt, view.tests) = (*attempt, names.clone());
                "sent"
            }
            Phase::Passed => "passed",
            Phase::Human { why, names, goal, .. } => {
                (view.tests, view.goal) = (names.clone(), goal.clone());
                match why {
                    Why::Tried => "tried",
                    Why::Goal => "goal",
                    Why::Cut => "cut",
                    Why::NoChange => "noChange",
                    Why::NotPushed => "notPushed",
                    Why::Others => "others",
                }
            }
            Phase::Quiet => "none",
        };
        if case.stopped {
            view.state = "stopped";
        }
        view
    }

    // ── What Desk does ──────────────────────────────────────────────────────

    /// One look at everything. Without a project that wants it nobody is asked anything.
    pub fn tick(&self) {
        let on = self.data().on.clone();
        if on.is_empty() {
            return;
        }
        for place in self.host.places(&on) {
            self.look(&place);
        }
        let now = self.host.now();
        let _ = self.edit(|d| d.cases.retain(|_, c| c.touched + KEEP > now));
    }

    fn look(&self, place: &Place) {
        let (now, key) = (self.host.now(), key(&place.project, &place.branch));
        let mut seen = self.data().cases.get(&key).cloned();
        let mut case = seen.clone().unwrap_or_else(|| Case::new(&place.pushed, now));
        // Once a day is enough to know that somebody still works here.
        if now > case.touched + 86_400 {
            case.touched = now;
        }
        if case.sha != place.pushed && place.head == place.pushed {
            if case.sha.is_empty() {
                (case.sha, case.since, case.ask_at) = (place.pushed.clone(), now, now);
            } else {
                if let (Phase::Human { .. }, Some(chat)) = (&case.phase, &case.session) {
                    self.host.settle(chat, &key);
                }
                // The tests of a change that was just pushed need a moment to begin.
                case = Case { sha: place.pushed.clone(), phase: Phase::Watching, rerun: None, since: now, ask_at: now + FIRST, errors: 0, touched: now, ..case };
            }
        }
        if !case.stopped {
            self.stalled(&mut case, place, now);
            // Results of an older change than the one here say nothing of the work now.
            if place.head == place.pushed && case.sha == place.pushed && case.ask_at <= now && !matches!(case.phase, Phase::Passed | Phase::Quiet | Phase::Ready { .. }) {
                self.read(&mut case, place, &key, now, &mut seen);
            }
        }
        let changed = seen.as_ref() != Some(&case);
        if changed && !self.put(&key, seen.as_ref(), &case) {
            return;
        }
        if case.stopped {
            return;
        }
        match case.phase {
            Phase::Ready { .. } if place.head == place.pushed => self.send(case, place, &key, now),
            Phase::Human { told: false, .. } => self.tell(case, place, &key),
            _ => {}
        }
    }

    /// The agent has the failure and rests, and nothing new comes to GitHub.
    fn stalled(&self, case: &mut Case, place: &Place, now: u64) {
        let Phase::Sent { names, rests_since, .. } = &mut case.phase else { return };
        let session = place.sessions.iter().find(|s| Some(&s.slug) == case.session.as_ref());
        if session.is_some_and(|s| matches!(s.state, Some(State::Working | State::Waiting))) {
            *rests_since = None;
            return;
        }
        if now < *rests_since.get_or_insert(now) + STALLED {
            return;
        }
        let names = std::mem::take(names);
        if case.attempts == 0 {
            // A person wrote to the agent after it got this one.
            case.phase = Phase::Quiet;
        } else {
            case.human(if place.head == place.pushed { Why::NoChange } else { Why::NotPushed }, names, "");
        }
    }

    /// Asks GitHub and draws the conclusion. `seen`: what the disk holds.
    fn read(&self, case: &mut Case, place: &Place, key: &str, now: u64, seen: &mut Option<Case>) {
        let Some(report) = self.host.ask(place).filter(|r| r.sha == place.pushed) else {
            case.errors += 1;
            case.ask_at = now + (RUNNING << case.errors.min(10)).min(LONGEST);
            return;
        };
        case.errors = 0;
        let verdict = report.verdict();
        if verdict == Verdict::Passed {
            case.from_zero();
            if let (Phase::Human { .. }, Some(chat)) = (&case.phase, &case.session) {
                self.host.settle(chat, key);
            }
            case.phase = Phase::Passed;
            return;
        }
        match case.phase {
            Phase::Sent { .. } => return case.ask_at = now + SENT,
            Phase::Human { .. } => return case.ask_at = now + WAITS,
            _ => case.ask_at = now + RUNNING,
        }
        // What others wrote is no work of this agent, and the words in its log are not for it either.
        let own = place.made_here && !place.me.is_empty() && place.me.eq_ignore_ascii_case(&report.email);
        match verdict {
            Verdict::Pending => {}
            // Not on the main branch, where nearly every change is of somebody else.
            Verdict::Failed { new, .. } if !own && !report.goal.is_empty() && !new.is_empty() => case.human(Why::Others, names(&new), ""),
            Verdict::Cut(_) | Verdict::Failed { .. } if !own => case.phase = Phase::Quiet,
            Verdict::Nothing if now < case.since + NO_TESTS => {}
            Verdict::Passed | Verdict::Nothing | Verdict::Unclear => case.phase = Phase::Quiet,
            Verdict::Cut(cut) => self.cut(case, place, key, now, seen, cut),
            Verdict::Failed { new, known } => self.failed(case, now, report, new, known),
        }
    }

    /// Started once more without a word to the agent, then it is for a person.
    fn cut(&self, case: &mut Case, place: &Place, key: &str, now: u64, seen: &mut Option<Case>, cut: Vec<Check>) {
        let jobs: Vec<_> = cut.iter().map(|c| c.id).collect();
        if let Some(again) = &case.rerun {
            if now < again.at + RERUN && jobs.iter().all(|j| again.jobs.contains(j)) {
                return;
            }
            return case.human(Why::Cut, names(&cut), "");
        }
        let runs: BTreeMap<u64, bool> = cut.iter().fold(BTreeMap::new(), |mut runs, c| {
            if let Some(run) = c.run {
                // Only a whole run brings back what was cancelled.
                *runs.entry(run).or_insert(true) &= c.outcome == super::report::Outcome::NoMachine;
            }
            runs
        });
        if runs.is_empty() {
            return case.human(Why::Cut, names(&cut), "");
        }
        if !self.host.unlocked() {
            return;
        }
        // Written down first: a second start of the same run would be one too many.
        let before = case.clone();
        case.rerun = Some(Rerun { at: now, jobs });
        if !self.put(key, seen.as_ref(), case) {
            *case = before;
            return;
        }
        *seen = Some(case.clone());
        let started = runs.into_iter().fold(true, |all, (run, failed_only)| self.host.rerun(place, run, failed_only) && all);
        if !started {
            case.human(Why::Cut, names(&cut), "");
        }
    }

    fn failed(&self, case: &mut Case, now: u64, report: Report, new: Vec<Check>, known: Vec<String>) {
        if new.is_empty() {
            return case.human(Why::Goal, known, &report.goal);
        }
        if case.attempts > case.tried.len() as u32 {
            case.tried.push(report.title);
        }
        if case.attempts >= TRIES {
            return case.human(Why::Tried, names(&new), "");
        }
        case.phase = Phase::Ready { new, known, goal: report.goal, read: now };
    }

    /// Only to a session that is free now; otherwise the next look tries again.
    fn send(&self, mut case: Case, place: &Place, key: &str, now: u64) {
        let known = place.sessions.iter().find(|s| Some(&s.slug) == case.session.as_ref());
        let Some(session) = known.or_else(|| place.sessions.iter().max_by_key(|s| s.active)) else { return };
        if matches!(session.state, Some(State::Working | State::Waiting)) || !self.host.unlocked() || !self.host.room(session) {
            return;
        }
        let ready = case.phase.clone();
        let Phase::Ready { read, .. } = &ready else { return };
        if case.errors > 0 && now < case.ask_at {
            return;
        }
        if now > read + FRESH {
            // Somebody may have started the tests again in the meantime.
            let mut seen = Some(case.clone());
            case.phase = Phase::Watching;
            self.read(&mut case, place, key, now, &mut seen);
            if case.errors > 0 {
                // Without an answer the failure waits on.
                case.phase = ready;
            }
            if !self.put(key, seen.as_ref(), &case) || case.errors > 0 || !matches!(case.phase, Phase::Ready { .. }) {
                return;
            }
        }
        let ready = case.clone();
        let Phase::Ready { new, known, goal, .. } = &ready.phase else { return };
        let logs = new.iter().take(message::LOGS).map(|c| c.id.and_then(|job| self.host.log(place, job))).collect::<Vec<_>>();
        let attempt = case.attempts + 1;
        let text = message::failure(&message::Failure { place, attempt, new, logs: &logs, known, goal });
        // The logs took a while, and Desk may have been locked meanwhile.
        if !self.host.free(&session.slug) || !self.host.unlocked() {
            return;
        }
        case.phase = Phase::Sent { attempt, names: names(new), rests_since: None };
        (case.attempts, case.session, case.ask_at) = (attempt, Some(session.slug.clone()), now + SENT);
        // A restart in the middle must not send it again, so it counts as sent from here on.
        if !self.put(key, Some(&ready), &case) {
            return;
        }
        let once = format!("ci:{key}:{}:{attempt}:{now}", place.pushed);
        if self.host.send(&session.slug, &text, &once) == Err(false) {
            // It surely has not got there. One that perhaps has is not repeated. The pause spares GitHub.
            self.put(key, Some(&case), &Case { errors: 1, ask_at: now + RUNNING, ..ready });
        } else {
            self.host.returned(&session.slug, place, attempt, &names(new));
        }
    }

    fn tell(&self, mut case: Case, place: &Place, key: &str) {
        let known = place.sessions.iter().find(|s| Some(&s.slug) == case.session.as_ref());
        let Some(session) = known.or_else(|| place.sessions.iter().max_by_key(|s| s.active)) else { return };
        // The next step of a session that works would take the matter off the list.
        if session.state == Some(State::Working) {
            return;
        }
        let seen = case.clone();
        let text = message::matter(&case.phase, &place.branch, &case.tried);
        if let Phase::Human { told, .. } = &mut case.phase {
            *told = true;
        }
        case.session = Some(session.slug.clone());
        if self.put(key, Some(&seen), &case) {
            let id = format!("ci:{key}:{}:{}", case.sha, self.host.now());
            self.host.tell(&Matter { key: key.into(), id, chat: session.slug.clone(), text });
        }
    }
}

#[cfg(test)]
#[path = "watch_tests.rs"]
mod tests;
