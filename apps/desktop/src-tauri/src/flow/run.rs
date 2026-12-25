//! One run of a workflow as a plain state machine: events in, effects out.
//! No clock, files or terminals here; `runner.rs` supplies those.
//!
//! A *case* (`Job`) is what travels between sessions. A round starts with one
//! case for every starting session. When a session answers with a list of items,
//! every new item becomes a case of its own. A case that comes back to a
//! starting session ends, and its changes are committed. When all cases of a
//! round have ended, the next round starts or the run ends.
use super::def::{ASIDE, Access, Definition, Link, Role, Seat, Stuck, slug};
use super::prompt;
use seats::Handing;
pub use seats::{AccountRun, Limit, Parked};
use crate::owner_events::What;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, VecDeque};

#[path = "run/seats.rs"]
mod seats;

/// How long open turns may finish after the hour of the end.
const LAST_TURN_MS: i64 = 10 * 60_000;
/// No sign of life for this long: the session is stuck.
const QUIET_MS: i64 = 15 * 60_000;
/// A turn has ended for good, not just paused between two steps.
const ENDED_MS: i64 = 10_000;
/// A pasted prompt must have started a turn by now.
const STARTED_MS: i64 = 45_000;
/// An agent must be ready for its first prompt by now.
const READY_MS: i64 = 5 * 60_000;
const RETRY_MS: i64 = 10_000;
const REMINDERS: u8 = 2;
const ATTEMPTS: u8 = 3;
/// Rounds in a row in which every case got stuck.
const STUCK_ROUNDS: u32 = 3;
/// `SendFailed` with this text: someone writes in the session, try again when it is free.
pub const BUSY: &str = "busy";
const MAX_BUS: usize = 500;
const MAX_TEXT: usize = 12_000;
const MAX_ITEMS: usize = 200;
/// Longest text of one message in the Bus.
const MAX_MSG: usize = 4_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum RunState {
    Running,
    Paused,
    /// Nothing can go on until the owner answers.
    Waiting,
    Done,
    Stopped,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Phase {
    Idle,
    Opening,
    Sending,
    Working,
    Approval,
    /// Its account is near the limit: the case is being described for the next one.
    Handing,
}

/// What a session does right now, read from its hooks, transcript and screen.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum TurnState {
    /// The agent is still coming up.
    Starting,
    Idle,
    Working,
    /// It asks for permission in its terminal.
    Approval,
    /// The turn broke off on the limit of the account.
    Limit,
    /// The agent went on by itself after such a limit; nobody told it to.
    Woke,
    /// The session is gone.
    Gone,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Turn {
    pub state: TurnState,
    /// Changes with every sign of life.
    pub mark: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportItem {
    pub title: String,
    #[serde(default)]
    pub detail: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Ask {
    pub text: String,
    #[serde(default)]
    pub options: Vec<String>,
}

/// What a session hands in through `workflow_report`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub result: String,
    pub summary: String,
    pub items: Option<Vec<ReportItem>>,
    pub question: Option<Ask>,
}

impl Report {
    /// Cut to size once, before any of it is kept or handed on.
    fn tidy(mut self) -> Self {
        self.result = slug(&self.result);
        self.summary = clip(&self.summary, MAX_TEXT);
        if let Some(items) = &mut self.items {
            items.truncate(MAX_ITEMS);
            for i in items {
                (i.title, i.detail) = (clip(&i.title, 200), clip(&i.detail, MAX_TEXT));
            }
        }
        if let Some(q) = &mut self.question {
            q.text = clip(&q.text, 2000);
            q.options.truncate(6);
            for o in &mut q.options {
                *o = clip(o, 200);
            }
        }
        self
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Handover {
    pub role: String,
    pub result: String,
    pub text: String,
    pub items: Vec<ReportItem>,
}

/// Where one session sends the case it had.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Step {
    from: Handover,
    /// Also back to a starting session, for the next round.
    back: bool,
    next: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum JobState {
    Queued,
    Active,
    /// Several sessions have its changes at once, each as a part of its own.
    Split,
    /// Ended; its changes are being committed.
    Saving,
    /// Set aside until the owner answers.
    Aside,
    Done,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub id: u32,
    /// The session that has the case, or gets it next.
    pub role: String,
    pub state: JobState,
    pub round: u32,
    pub item: Option<u32>,
    /// The case this is a part of. Copies, visits and tries are kept there.
    pub parent: Option<u32>,
    pub from: Vec<Handover>,
    /// Code copies with this case's uncommitted changes.
    pub copies: Vec<String>,
    /// Sessions the case has been to.
    pub visited: Vec<String>,
    /// Times the case went back to a session.
    pub tries: BTreeMap<String, u8>,
    /// Where its unfinished changes were put.
    pub branches: Vec<String>,
    /// The same from the time before, while the newest ones are being put away.
    #[serde(default)]
    earlier: Vec<String>,
    /// Questions it waits with, and once answered the ones to show in the next prompt.
    pub asked: Vec<u32>,
    pub decided: bool,
    pub reopened: u8,
    /// A limit broke the case off: what the session before says about it, if anything.
    #[serde(default)]
    pub brief: Option<String>,
    /// What the last session that changes files said it did.
    work: String,
    /// What its parts came back with.
    parts: Vec<Step>,
    /// A part asked the owner: once the others end, the whole case waits.
    halted: bool,
}

impl Job {
    pub fn new(id: u32, role: &str, round: u32) -> Self {
        Self {
            id,
            role: role.into(),
            state: JobState::Queued,
            round,
            item: None,
            parent: None,
            from: vec![],
            copies: vec![],
            visited: vec![],
            tries: BTreeMap::new(),
            branches: vec![],
            earlier: vec![],
            asked: vec![],
            decided: false,
            reopened: 0,
            brief: None,
            work: String::new(),
            parts: vec![],
            halted: false,
        }
    }

    /// Still on its way, or with files not saved yet.
    fn open(&self) -> bool {
        !matches!(self.state, JobState::Aside | JobState::Done) || !self.copies.is_empty()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ItemState {
    New,
    Aside,
    Done,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub id: u32,
    pub title: String,
    pub detail: String,
    pub state: ItemState,
    pub round: u32,
    pub commit: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyRun {
    pub path: Option<String>,
    pub branch: Option<String>,
    /// The case whose changes are in this copy.
    pub held_by: Option<u32>,
    pub commits: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoleRun {
    pub slug: Option<String>,
    pub copy: String,
    pub phase: Phase,
    pub turn: TurnState,
    pub job: Option<u32>,
    pub since_ms: i64,
    /// Cases this session has handed in.
    pub done: u32,
    /// The owner's words for the next prompt.
    pub notes: Vec<String>,
    /// Which of its accounts works now, and that account as [`Seat::key`] names it.
    #[serde(default)]
    pub seat: usize,
    #[serde(default)]
    pub account: String,
    /// The sessions of its other accounts.
    #[serde(default)]
    pub parked: BTreeMap<usize, Parked>,
    /// Every account has run out: the case waits until then.
    #[serde(default)]
    pub wake_ms: Option<i64>,
    #[serde(default)]
    handing: Option<Handing>,
    /// What the session wrote for the next one.
    #[serde(default)]
    handoff: Option<String>,
    /// When a session going on by itself was last stopped.
    #[serde(default)]
    woke_ms: i64,
    /// The definition changed so much that the next case needs a new session.
    renew: bool,
    #[serde(default)]
    watch: Watch,
    #[serde(default)]
    report: Option<Report>,
    /// The results its prompt named, also when the definition has changed since.
    #[serde(default)]
    results: Vec<String>,
}

/// Signs of life of the current turn. Most of it changes with every look and says
/// nothing after a restart: only the reminders are written down.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct Watch {
    #[serde(skip)]
    mark: u64,
    /// When `mark` last changed.
    #[serde(skip)]
    alive_ms: i64,
    /// The turn has been seen running since the last paste.
    #[serde(skip)]
    busy: bool,
    #[serde(skip)]
    idle_since: Option<i64>,
    #[serde(default)]
    reminders: u8,
    #[serde(skip)]
    errors: u8,
    #[serde(skip)]
    retry_ms: i64,
    /// Since when the session has been refusing its prompt (a message left unsent in it).
    #[serde(skip)]
    refused_ms: Option<i64>,
}

impl RoleRun {
    fn new(copy: &str) -> Self {
        Self {
            slug: None,
            copy: copy.into(),
            phase: Phase::Idle,
            turn: TurnState::Gone,
            job: None,
            since_ms: 0,
            done: 0,
            notes: vec![],
            seat: 0,
            account: String::new(),
            parked: BTreeMap::new(),
            wake_ms: None,
            handing: None,
            handoff: None,
            woke_ms: i64::MIN / 2,
            renew: false,
            watch: Watch::default(),
            report: None,
            results: vec![],
        }
    }

    fn forget_session(&mut self) {
        self.slug = None;
        self.turn = TurnState::Gone;
    }

    /// Lets go of its case; the session itself stays open.
    fn leave(&mut self, now: i64) -> Option<u32> {
        (self.phase, self.since_ms) = (Phase::Idle, now);
        (self.report, self.handing, self.handoff) = (None, None, None);
        self.job.take()
    }

    /// Its sessions on every account.
    pub fn sessions(&self) -> impl Iterator<Item = &String> {
        self.slug.iter().chain(self.parked.values().map(|p| &p.slug))
    }
}

/// What happens to the session of a case that got stuck.
#[derive(Clone, Copy, PartialEq, Eq)]
enum After {
    Keep,
    /// It stays open for the owner; the next case gets a new one.
    Replace,
    /// The same, and its turn is stopped.
    Interrupt,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum BusKind {
    Round,
    Handover,
    Question,
    Answer,
    Owner,
    Note,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BusMsg {
    pub seq: u64,
    pub at: i64,
    pub kind: BusKind,
    pub from: Option<String>,
    pub to: Option<String>,
    pub text: String,
    pub result: Option<String>,
    pub items: Vec<String>,
    pub question: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Question {
    pub id: u32,
    pub job: u32,
    pub role: String,
    /// The session that asked, also when the role has another one by now.
    pub slug: Option<String>,
    pub text: String,
    pub options: Vec<String>,
    pub asked_ms: i64,
    pub answer: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub id: String,
    pub flow_id: String,
    pub name: String,
    pub project: String,
    pub hash: String,
    pub def: Definition,
    pub state: RunState,
    /// Why it ended or waits.
    pub reason: String,
    pub started_ms: i64,
    pub ended_ms: Option<i64>,
    pub end_at_ms: Option<i64>,
    pub round: u32,
    pub empty_rounds: u32,
    pub roles: BTreeMap<String, RoleRun>,
    pub jobs: Vec<Job>,
    pub items: Vec<Item>,
    pub copies: BTreeMap<String, CopyRun>,
    pub bus: Vec<BusMsg>,
    pub questions: Vec<Question>,
    /// The accounts it works on, by [`Seat::key`].
    #[serde(default)]
    pub accounts: BTreeMap<String, AccountRun>,
    /// Goes up with every visible change (set by the runner).
    pub seq: u64,
    pub git: bool,
    msgs: u64,
    ids: u32,
    asides: u32,
    round_commits: u32,
    stuck_rounds: u32,
    /// A case came back to a starting session in this round.
    returned: bool,
    /// A session looked and found nothing new.
    nothing_new: bool,
    /// What came back, for the next round's starting sessions.
    returns: Vec<Handover>,
    closing: Option<(String, i64)>,
    /// Commits on their way, and the ones that failed and wait for "resume".
    #[serde(default)]
    saving: Vec<Effect>,
    #[serde(default)]
    unsaved: Vec<Effect>,
    /// What it asked for and Desk has not done yet, in order.
    #[serde(default)]
    pub pending: VecDeque<Effect>,
    /// The first of them is being done to a session right now.
    #[serde(default)]
    pub doing: bool,
    /// Sessions from before a restart of Desk: its tools do not reach them any more.
    #[serde(default)]
    pub cut: BTreeSet<String>,
    /// The start of the computer it was last seen in.
    #[serde(default)]
    pub boot: String,
    #[serde(default)]
    left: BTreeMap<String, seats::Left>,
}

pub enum Event {
    /// Sessions as they are now, by slug.
    Tick(BTreeMap<String, Turn>),
    Opened { role: String, slug: String, dir: String, branch: Option<String> },
    OpenFailed { role: String, error: String },
    /// The disk for the code copies is away: the run waits for it, and no try is lost.
    NoDisk { role: String, why: String },
    Sent { role: String },
    /// Pasted before Desk went down: the session has it, and may even be done with it.
    Heard { role: String },
    SendFailed { role: String, error: String },
    Reported { role: String, report: Report },
    /// What the accounts show as used, by [`Seat::key`].
    Limits(BTreeMap<String, Limit>),
    /// A session near its limit describes the case for the next one...
    HandedOff { role: String, text: String },
    /// ...or Desk does it.
    Briefed { role: String, text: String },
    Saved { job: u32, copy: String, commit: Option<String> },
    SaveFailed { job: u32, copy: String, error: String },
    Answer { question: u32, text: String },
    Say { role: Option<String>, text: String },
    Pause,
    Resume,
    Stop,
    Apply { def: Box<Definition>, end_at_ms: Option<i64> },
    /// Something the owner should read in the Bus.
    Note { kind: BusKind, text: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Effect {
    Open { role: String },
    Send { role: String, slug: String, text: String },
    /// The owner's words, typed into a session as they are.
    Say { slug: String, text: String },
    Interrupt { slug: String },
    /// Describe what the session did so far, for the one that takes over.
    Brief { role: String, slug: String, dir: String },
    Commit { job: u32, copy: String, message: String },
    SetAside { job: u32, copy: String, branch: String, message: String },
    /// `quiet`: said only after "Done for today", when it is kept for the morning.
    Notify { title: String, body: String, #[serde(default = "stands")] what: What, #[serde(default)] quiet: bool },
}

/// A run saved by an older Desk does not say what its notice is.
fn stands() -> What {
    What::Failed
}

impl Effect {
    pub fn notify(what: What, title: impl Into<String>, body: impl Into<String>) -> Self {
        Self::Notify { title: title.into(), body: body.into(), what, quiet: false }
    }

    pub fn quiet(what: What, title: impl Into<String>, body: impl Into<String>) -> Self {
        Self::Notify { title: title.into(), body: body.into(), what, quiet: true }
    }

    /// Doing it a second time could be seen in a session.
    pub fn reaches_a_session(&self) -> bool {
        matches!(self, Self::Open { .. } | Self::Send { .. } | Self::Say { .. } | Self::Interrupt { .. })
    }

    fn saves(&self, id: u32, name: &str) -> bool {
        matches!(self, Self::Commit { job, copy, .. } | Self::SetAside { job, copy, .. } if *job == id && copy == name)
    }
}

/// Without git every session works in the project folder itself.
const PROJECT_COPY: &str = "projekt";

fn copy_of(git: bool, copy: &str) -> &str {
    if git { copy } else { PROJECT_COPY }
}

fn clip(text: &str, max: usize) -> String {
    let text = text.trim();
    if text.chars().count() <= max {
        return text.to_string();
    }
    let cut: String = text.chars().take(max.saturating_sub(1)).collect();
    format!("{}…", cut.trim_end())
}

/// Two spellings of one item: case, spaces and punctuation do not matter.
fn same_title(text: &str) -> String {
    text.to_lowercase().chars().map(|c| if c.is_alphanumeric() { c } else { ' ' }).collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ")
}

impl Run {
    #[allow(clippy::too_many_arguments)]
    pub fn new(id: String, project: String, def: Definition, hash: String, now_ms: i64, end_at_ms: Option<i64>, git: bool) -> Self {
        let roles: BTreeMap<_, _> = def.roles.iter().map(|r| (r.id.clone(), RoleRun::new(copy_of(git, &r.copy)))).collect();
        let copies = roles.values().map(|r| (r.copy.clone(), CopyRun::default())).collect();
        Self {
            id,
            flow_id: def.id.clone(),
            name: def.name.clone(),
            project,
            hash,
            def,
            state: RunState::Running,
            reason: String::new(),
            started_ms: now_ms,
            ended_ms: None,
            end_at_ms,
            round: 0,
            empty_rounds: 0,
            roles,
            jobs: vec![],
            items: vec![],
            copies,
            bus: vec![],
            questions: vec![],
            accounts: BTreeMap::new(),
            seq: 0,
            git,
            msgs: 0,
            ids: 0,
            asides: 0,
            round_commits: 0,
            stuck_rounds: 0,
            returned: false,
            nothing_new: false,
            returns: vec![],
            closing: None,
            saving: vec![],
            unsaved: vec![],
            pending: VecDeque::new(),
            doing: false,
            cut: BTreeSet::new(),
            boot: String::new(),
            left: BTreeMap::new(),
        }
    }

    /// Is it still time to do this? Opening and pasting may have waited in a queue.
    pub fn wants(&self, effect: &Effect) -> bool {
        let role = |id: &str| self.roles.get(id).filter(|r| r.job.is_some());
        match effect {
            Effect::Open { role: id } => role(id).is_some_and(|r| r.phase == Phase::Opening && r.slug.is_none()),
            Effect::Send { role: id, slug, .. } => role(id).is_some_and(|r| r.phase == Phase::Sending && r.slug.as_ref() == Some(slug)),
            Effect::Brief { role: id, .. } => role(id).is_some_and(|r| r.handing == Some(Handing::Collecting)),
            _ => true,
        }
    }

    /// A role as its session is to be opened: on the account whose turn it is, in the
    /// copy its case was given, also when a newer definition already names another one.
    pub fn to_open(&self, id: &str) -> Option<Role> {
        let (role, r) = (self.def.role(id)?, self.roles.get(id)?);
        Some(Role { copy: r.copy.clone(), ..role.at(r.seat) })
    }

    /// Every session of the run, also the ones whose account rests.
    pub fn slugs(&self) -> Vec<String> {
        self.roles.values().flat_map(RoleRun::sessions).chain(self.left.keys()).cloned().collect()
    }

    /// Desk was closed in the middle of the run, and its file does not say enough to go on.
    pub fn interrupted(&mut self, now: i64) {
        self.end(RunState::Stopped, tr!("Desk został zamknięty w trakcie pracy.", "Desk was closed in the middle of the work.").into(), now);
    }

    /// Desk has started again and read this run from its file.
    pub fn reattach(&mut self, boot: &str, now: i64) {
        // Where the system does not say, a session that is gone shows it by itself.
        let same = boot.is_empty() || self.boot == boot;
        if !same {
            // The sessions went down together with the computer; git and the owner are still there.
            self.pending.retain(|e| !e.reaches_a_session() && !matches!(e, Effect::Brief { .. }));
        }
        let old = !same && self.boot.is_empty();
        self.boot = boot.into();
        if !self.active() {
            return;
        }
        if old {
            return self.interrupted(now);
        }
        for (id, r) in &mut self.roles {
            self.cut.extend(r.sessions().cloned());
            r.since_ms = now;
            // What was pasted counts as begun: the turn may have ended while Desk was closed.
            let begun = matches!(r.phase, Phase::Working | Phase::Approval | Phase::Handing);
            let asked = self.pending.iter().any(|e| matches!(e, Effect::Open { role } if role == id));
            let again = r.phase == Phase::Opening && r.slug.is_none() && !asked;
            let reminders = r.watch.reminders;
            r.watch = Watch { alive_ms: now, busy: begun, reminders, retry_ms: if again { now.max(1) } else { 0 }, ..Watch::default() };
            r.handing = r.handing.map(|h| match h {
                Handing::Stopping(_) => Handing::Stopping(now),
                Handing::Writing(_) => Handing::Writing(now),
                Handing::Collecting => Handing::Collecting,
            });
        }
        self.end_hour(now);
        if !same {
            self.left.clear();
            self.lost_sessions(now);
        }
        self.doing &= same;
        if self.closing.is_some() {
            self.drop_late();
        }
    }

    /// The hour passed while Desk was closed: what waited in the queue starts no more.
    fn drop_late(&mut self) {
        let now_pasted = self.pending.front().filter(|_| self.doing).cloned();
        for e in &self.pending {
            let Effect::Send { role, .. } = e else { continue };
            let Some(r) = self.roles.get_mut(role).filter(|r| r.phase == Phase::Sending) else { continue };
            if now_pasted.as_ref() == Some(e) || r.watch.reminders > 0 || r.handing.is_some() {
                // It has work from before, or perhaps this prompt: its turn may still end.
                (r.phase, r.handing) = (Phase::Working, None);
            } else {
                let job = r.leave(r.since_ms);
                if let Some(j) = self.jobs.iter_mut().find(|j| Some(j.id) == job) {
                    j.state = JobState::Queued;
                }
            }
        }
        let late = |e: &Effect| matches!(e, Effect::Open { .. } | Effect::Send { .. });
        self.doing &= !self.pending.front().is_some_and(late);
        self.pending.retain(|e| !late(e));
    }

    /// The computer was started again: every case waits for a new session, and all of
    /// them for the owner.
    fn lost_sessions(&mut self, now: i64) {
        for id in self.roles.keys().cloned().collect::<Vec<_>>() {
            let Some(r) = self.roles.get_mut(&id) else { continue };
            r.parked.clear();
            r.turn = TurnState::Gone;
            let told = match r.phase {
                Phase::Idle | Phase::Opening => false,
                Phase::Sending => self.doing || r.watch.reminders > 0 || r.handing.is_some(),
                Phase::Working | Phase::Approval | Phase::Handing => true,
            };
            if r.report.is_some() {
                // The next look finds the session gone and hands its result on.
                r.phase = Phase::Working;
                r.handing = None;
                continue;
            }
            let text = r.handoff.take().unwrap_or_default();
            if told {
                self.relieve(&id, text, now);
            } else {
                self.take_back(&id);
            }
            if let Some(r) = self.roles.get_mut(&id) {
                r.forget_session();
            }
        }
        if self.closing.is_none() {
            self.state = RunState::Paused;
            self.reason = tr!(
                "Mac został uruchomiony ponownie. Kliknij „Wznów”, a workflow ruszy dalej.",
                "The Mac was restarted. Click \"Resume\" and the workflow goes on."
            )
            .into();
            self.note(now, self.reason.clone());
            self.pending.push_back(Effect::notify(What::Failed, &self.name, &self.reason));
        }
    }

    /// A paused run whose work could not be saved: resuming tries it again.
    pub fn has_unsaved(&self) -> bool {
        !self.unsaved.is_empty()
    }

    pub fn active(&self) -> bool {
        !matches!(self.state, RunState::Done | RunState::Stopped)
    }

    /// Something goes on here without the owner, or will once a limit is back.
    pub fn works(&self) -> bool {
        self.state == RunState::Running || (self.active() && self.closing.is_some())
    }

    /// Something in it waits for the owner.
    pub fn stands(&self) -> bool {
        self.active() && (matches!(self.state, RunState::Paused | RunState::Waiting) || self.questions.iter().any(|q| q.answer.is_none()))
    }

    /// The role a session has in this run.
    pub fn role_of(&self, slug: &str) -> Option<&str> {
        self.roles.iter().find(|(_, r)| r.slug.as_deref() == Some(slug)).map(|(id, _)| id.as_str())
    }

    pub fn item(&self, id: Option<u32>) -> Option<&Item> {
        id.and_then(|id| self.items.iter().find(|i| i.id == id))
    }

    pub fn role_name(&self, id: &str) -> String {
        self.def.role(id).map_or_else(|| id.to_string(), |r| r.name.clone())
    }

    pub fn on(&mut self, ev: Event, now: i64) -> Result<Vec<Effect>, String> {
        let mut fx = Vec::new();
        match ev {
            Event::Tick(turns) => self.tick(&turns, now, &mut fx),
            Event::Opened { role, slug, dir, branch } => {
                if let Some(r) = self.roles.get_mut(&role) {
                    self.cut.remove(&slug);
                    r.slug = Some(slug);
                    r.turn = TurnState::Starting;
                    r.since_ms = now;
                    (r.watch.alive_ms, r.watch.errors) = (now, 0);
                    if let Some(c) = self.copies.get_mut(&r.copy) {
                        c.path = Some(dir);
                        c.branch = branch;
                    }
                }
            }
            Event::Sent { role } => self.sent(&role, false, now),
            Event::Heard { role } => self.sent(&role, true, now),
            Event::OpenFailed { role, error } => {
                let text = tr!(format!("Nie udało się otworzyć sesji: {error}"), format!("The session could not be opened: {error}"));
                self.failed(&role, text, now, &mut fx);
            }
            Event::NoDisk { role, why } => {
                if let Some(r) = self.roles.get_mut(&role) {
                    // The next look after "Resume" opens it again.
                    r.watch.retry_ms = now.max(1);
                }
                if self.state == RunState::Running && self.closing.is_none() {
                    self.state = RunState::Paused;
                    self.reason.clone_from(&why);
                    fx.push(Effect::quiet(What::Failed, &self.name, &why));
                    self.note(now, why);
                }
            }
            Event::SendFailed { role, error } => {
                if let Some(r) = self.roles.get_mut(&role).filter(|r| r.phase == Phase::Sending) {
                    r.phase = Phase::Opening;
                    r.since_ms = now;
                    if r.handing.is_some() {
                        self.collect(&role, now, &mut fx);
                    } else if error == BUSY {
                        r.watch.refused_ms.get_or_insert(now);
                    } else {
                        let text = tr!(format!("Nie udało się wkleić polecenia: {error}"), format!("The prompt could not be pasted: {error}"));
                        self.failed(&role, text, now, &mut fx);
                    }
                }
            }
            Event::Reported { role, report } => self.reported(&role, report)?,
            Event::HandedOff { role, text } => self.handed_off(&role, &text)?,
            Event::Briefed { role, text } => self.briefed(&role, text, now),
            Event::Limits(all) => {
                for (key, limit) in all {
                    self.accounts.entry(key).or_default().limit = Some(limit);
                }
            }
            Event::Saved { job, copy, commit } => self.saved(job, &copy, commit, now),
            Event::Note { kind, text } => drop(self.say(now, kind, None, None, text)),
            Event::SaveFailed { job, copy, error } => self.save_failed(job, &copy, &error, now, &mut fx),
            Event::Answer { question, text } => self.answer(question, &text, now)?,
            Event::Say { role, text } => self.owner_says(role.as_deref(), &text, now, &mut fx)?,
            Event::Pause => {
                self.still_active()?;
                self.state = RunState::Paused;
                self.note(now, tr!("Wstrzymane. Trwające tury się dokończą.", "Paused. Open turns will finish.").into());
            }
            Event::Resume => {
                self.still_active()?;
                if self.state == RunState::Paused {
                    self.state = RunState::Running;
                    self.reason.clear();
                    for r in self.roles.values_mut() {
                        r.since_ms = now;
                        (r.watch.alive_ms, r.watch.idle_since) = (now, None);
                    }
                    self.note(now, tr!("Wznowione.", "Resumed.").into());
                    for e in std::mem::take(&mut self.unsaved) {
                        self.save(e, &mut fx);
                    }
                }
            }
            Event::Stop => {
                self.still_active()?;
                if self.jobs.iter().any(|j| !j.copies.is_empty()) {
                    self.note(now, tr!("Niesprawdzone zmiany zostały niezapisane w kopii kodu.", "Unchecked changes are still uncommitted in the code copy.").into());
                }
                self.end(RunState::Stopped, tr!("Zatrzymane przez Ciebie.", "Stopped by you.").into(), now);
            }
            Event::Apply { def, end_at_ms } => self.apply(*def, end_at_ms, now)?,
        }
        if self.active() {
            self.advance(now, &mut fx);
        }
        Ok(fx)
    }

    // ── Sessions ────────────────────────────────────────────────────────────

    fn sent(&mut self, id: &str, busy: bool, now: i64) {
        let Some(r) = self.roles.get_mut(id).filter(|r| r.phase == Phase::Sending) else { return };
        if r.handing.is_some() {
            (r.phase, r.handing) = (Phase::Handing, Some(Handing::Writing(now)));
        } else {
            r.phase = Phase::Working;
            r.notes.clear();
        }
        r.since_ms = now;
        let w = &mut r.watch;
        (w.alive_ms, w.busy, w.idle_since, w.errors, w.refused_ms) = (now, busy, None, 0, None);
    }

    fn tick(&mut self, turns: &BTreeMap<String, Turn>, now: i64, fx: &mut Vec<Effect>) {
        let ids: Vec<String> = self.roles.keys().cloned().collect();
        for id in ids {
            let Some(r) = self.roles.get_mut(&id) else { continue };
            for p in r.parked.values_mut() {
                p.turn = turns.get(&p.slug).map_or(p.turn, |t| t.state);
            }
            r.parked.retain(|_, p| p.turn != TurnState::Gone);
            if let Some(turn) = r.slug.as_ref().and_then(|s| turns.get(s)) {
                if turn.mark != r.watch.mark || r.watch.alive_ms == 0 {
                    (r.watch.mark, r.watch.alive_ms) = (turn.mark, now);
                }
                r.turn = match turn.state {
                    // With a case of its own it does what it should, whoever woke it.
                    TurnState::Woke if r.phase != Phase::Idle => TurnState::Working,
                    // The limit of an earlier turn: a new prompt can go in.
                    TurnState::Limit if r.phase == Phase::Opening => TurnState::Idle,
                    state => state,
                };
                self.watch(&id, now, fx);
            }
            self.stop_woken(&id, now, fx);
        }
        self.stop_left(turns, now, fx);
        // A session still to be opened has no turn to look at.
        let again: Vec<String> = self
            .roles
            .iter()
            .filter(|(_, r)| r.phase == Phase::Opening && r.slug.is_none() && r.watch.retry_ms > 0 && now >= r.watch.retry_ms)
            .map(|(id, _)| id.clone())
            .collect();
        for role in again.into_iter().filter(|_| self.state == RunState::Running && self.closing.is_none()) {
            if let Some(r) = self.roles.get_mut(&role) {
                r.watch.retry_ms = 0;
            }
            fx.push(Effect::Open { role });
        }
    }

    fn watch(&mut self, id: &str, now: i64, fx: &mut Vec<Effect>) {
        let held = self.state == RunState::Paused || self.closing.is_some();
        let Some(r) = self.roles.get_mut(id) else { return };
        if r.turn == TurnState::Gone {
            return self.gone(id, now, fx);
        }
        let has_case = matches!(r.phase, Phase::Working | Phase::Approval | Phase::Handing) && r.handing != Some(Handing::Collecting);
        if r.turn == TurnState::Limit && has_case {
            // Right after a paste it may still be the limit of the turn before.
            if r.watch.busy || now - r.since_ms >= STARTED_MS {
                self.ran_out(id, now, fx);
            }
            return;
        }
        let quiet = now - r.watch.alive_ms >= QUIET_MS;
        match r.phase {
            Phase::Idle | Phase::Sending => {}
            Phase::Opening => match r.turn {
                _ if held => (r.since_ms, r.watch.refused_ms) = (now, None),
                TurnState::Idle if quiet && r.watch.refused_ms.is_some_and(|t| now - t >= QUIET_MS) => {
                    let who = self.role_name(id);
                    let why = tr!(
                        format!("W sesji „{who}” od 15 minut czeka niewysłana wiadomość. Desk otwiera dla tej sprawy nową sesję."),
                        format!("A message has been waiting unsent in the session \"{who}\" for 15 minutes. Desk opens a new session for this case.")
                    );
                    self.refused(id, why, now, fx);
                }
                TurnState::Idle if now >= r.watch.retry_ms => self.send(id, now, fx),
                TurnState::Working if quiet => {
                    // It must not come back to life next to the new one.
                    fx.extend(r.slug.clone().map(|slug| Effect::Interrupt { slug }));
                    let who = self.role_name(id);
                    let why = tr!(
                        format!("Sesja „{who}” od 15 minut stoi i nie przyjmuje polecenia. Desk otwiera dla tej sprawy nową."),
                        format!("The session \"{who}\" has been standing still for 15 minutes and takes no prompt. Desk opens a new one for this case.")
                    );
                    self.refused(id, why, now, fx);
                }
                // The owner writes there first: wait for the end of that turn.
                TurnState::Working => (r.since_ms, r.watch.refused_ms) = (now, None),
                TurnState::Idle => r.since_ms = now,
                _ if now - r.since_ms >= READY_MS => {
                    let text = tr!("Sesja nie jest gotowa do pracy. Otwórz ją i sprawdź, o co pyta.", "The session is not ready to work. Open it and see what it asks.");
                    if !self.skip_account(id, text, now) {
                        self.stuck(id, text.into(), vec![], After::Replace, now, fx);
                    }
                }
                _ => {}
            },
            Phase::Handing => self.hand_over(id, now, fx),
            Phase::Working | Phase::Approval => {
                r.phase = if r.turn == TurnState::Approval { Phase::Approval } else { Phase::Working };
                if r.turn != TurnState::Idle {
                    (r.watch.busy, r.watch.idle_since) = (true, None);
                    let goes_on = r.phase == Phase::Working && r.report.is_none() && !held;
                    if quiet && self.state != RunState::Paused {
                        self.quiet(id, now, fx);
                    } else if goes_on && self.nearly_out(id, now) {
                        self.stop_for_relief(id, now, fx);
                    }
                } else if let Some(report) = r.report.take() {
                    self.finish(id, report, now, fx);
                } else if held && self.closing.is_none() {
                    r.watch.idle_since = None;
                } else {
                    let (since, busy) = (*r.watch.idle_since.get_or_insert(now), r.watch.busy);
                    if now - since < if busy { ENDED_MS } else { STARTED_MS } {
                        return;
                    }
                    if self.closing.is_some() {
                        // Past the hour nobody reminds it: its changes are set aside.
                        return self.take_back(id);
                    }
                    if busy && self.relief(id, now) {
                        self.ask_handoff(id, now, fx);
                    } else {
                        self.nudge(id, now, fx);
                    }
                }
            }
        }
    }

    /// Nothing has moved in the session for a long time.
    fn quiet(&mut self, id: &str, now: i64, fx: &mut Vec<Effect>) {
        let Some(r) = self.roles.get_mut(id) else { return };
        if let Some(report) = r.report.take() {
            return self.finish(id, report, now, fx);
        }
        let text = if r.phase == Phase::Approval {
            tr!("Sesja czeka w terminalu na zgodę.", "The session waits for a permission in its terminal.")
        } else {
            tr!("Przez 15 minut nic się w tej sesji nie działo.", "Nothing happened in this session for 15 minutes.")
        };
        self.stuck(id, text.into(), vec![], After::Interrupt, now, fx);
    }

    /// The turn ended without a report.
    fn nudge(&mut self, id: &str, now: i64, fx: &mut Vec<Effect>) {
        let Some(r) = self.roles.get_mut(id) else { return };
        if r.watch.reminders >= REMINDERS {
            let text = tr!("Sesja skończyła bez oddania wyniku, mimo dwóch przypomnień.", "The session finished without handing in a result, despite two reminders.");
            // Its result may still come: in a new session it cannot pass for the next case's.
            return self.stuck(id, text.into(), vec![], After::Interrupt, now, fx);
        }
        r.watch.reminders += 1;
        if !r.watch.busy {
            return self.send(id, now, fx);
        }
        if let Some(role) = self.to_open(id) {
            let text = prompt::reminder(self, &role);
            self.name_results(id);
            self.paste(id, text, now, fx);
        }
    }

    fn name_results(&mut self, id: &str) {
        let results = self.def.results(id);
        if let Some(r) = self.roles.get_mut(id) {
            r.results = results;
        }
    }

    /// The owner closed the session, or it died.
    fn gone(&mut self, id: &str, now: i64, fx: &mut Vec<Effect>) {
        let Some(r) = self.roles.get_mut(id) else { return };
        if let Some(report) = r.report.take() {
            r.forget_session();
            return self.finish(id, report, now, fx);
        }
        let Some(job) = r.job else { return r.forget_session() };
        if self.closing.is_some() || self.def.role(id).is_none() {
            r.forget_session();
            return self.take_back(id);
        }
        if let Some(handing) = r.handing {
            // Its conversation can still be read.
            if handing != Handing::Collecting {
                self.collect(id, now, fx);
            }
            return;
        }
        let who = self.role_name(id);
        let why = tr!(
            format!("Sesja „{who}” została zamknięta w trakcie. Desk otwiera ją jeszcze raz."),
            format!("The session \"{who}\" was closed in the middle. Desk opens it once more.")
        );
        if !self.reopen(id, job, why, now, fx) {
            let text = tr!("Sesja została zamknięta w trakcie pracy, dwa razy.", "The session was closed in the middle of its work, twice.");
            self.stuck(id, text.into(), vec![], After::Replace, now, fx);
        }
    }

    /// Nothing was told to the session yet and it takes no prompt: the case goes to a new one.
    fn refused(&mut self, id: &str, why: String, now: i64, fx: &mut Vec<Effect>) {
        let Some(job) = self.roles.get(id).and_then(|r| r.job) else { return };
        if !self.reopen(id, job, why, now, fx) {
            let text = tr!(
                "Sesja nie przyjmuje poleceń, druga z kolei. Otwórz ją i sprawdź, co na niej widać.",
                "The session takes no prompts, the second one in a row. Open it and see what is on it."
            );
            self.stuck(id, text.into(), vec![], After::Replace, now, fx);
        }
    }

    /// Opens a new session for the same case; false when that was already done once.
    fn reopen(&mut self, id: &str, job: u32, why: String, now: i64, fx: &mut Vec<Effect>) -> bool {
        let Some(j) = self.jobs.iter_mut().find(|j| j.id == job).filter(|j| j.reopened == 0) else { return false };
        j.reopened += 1;
        let Some(r) = self.roles.get_mut(id) else { return false };
        r.forget_session();
        (r.phase, r.since_ms, r.watch) = (Phase::Opening, now, Watch::default());
        fx.push(Effect::Open { role: id.into() });
        self.note(now, why);
        true
    }

    /// Opening or pasting failed: twice it is tried again, then the owner is asked.
    fn failed(&mut self, id: &str, text: String, now: i64, fx: &mut Vec<Effect>) {
        let Some(r) = self.roles.get_mut(id).filter(|r| r.job.is_some()) else { return };
        r.watch.errors += 1;
        r.watch.retry_ms = now + RETRY_MS;
        if r.watch.errors >= ATTEMPTS && !self.skip_account(id, &text, now) {
            self.stuck(id, text, vec![], After::Replace, now, fx);
        }
    }

    fn send(&mut self, id: &str, now: i64, fx: &mut Vec<Effect>) {
        let Some(job) = self.roles.get(id).and_then(|r| r.job) else { return };
        if self.def.role(id).is_none() {
            return self.take_back(id);
        }
        // The rights may have changed since the case was given.
        self.hold(self.case_of(job), id);
        let (Some(role), Some(job)) = (self.to_open(id), self.jobs.iter().find(|j| j.id == job)) else { return };
        let text = prompt::job_prompt(self, &role, job);
        self.name_results(id);
        self.paste(id, text, now, fx);
    }

    fn paste(&mut self, id: &str, text: String, now: i64, fx: &mut Vec<Effect>) {
        if let Some(r) = self.roles.get_mut(id)
            && let Some(slug) = r.slug.clone()
        {
            r.phase = Phase::Sending;
            r.since_ms = now;
            fx.push(Effect::Send { role: id.into(), slug, text });
        }
    }

    fn reported(&mut self, id: &str, report: Report) -> Result<(), String> {
        // Before its prompt a session can only hand in something left from an earlier case.
        let told = |r: &RoleRun| r.phase != Phase::Opening && (r.phase != Phase::Sending || r.watch.reminders > 0 || r.handing.is_some());
        let r = self.roles.get_mut(id).filter(|r| r.job.is_some() && told(r));
        let r = r.ok_or_else(|| tr!("Ta sesja nie ma teraz sprawy do oddania.", "This session has nothing to hand in right now.").to_string())?;
        if r.report.is_some() {
            return Err(tr!("Wynik tej sprawy jest już oddany. Zakończ turę.", "The result of this case is already in. End your turn.").into());
        }
        let report = report.tidy();
        // Guessing the way on from an unknown word could pass a refused fix off as a good one.
        if report.question.is_none() && !r.results.contains(&report.result) {
            let (result, allowed) = (&report.result, r.results.join(", "));
            return Err(tr!(format!("Wynik „{result}” nie pasuje. Dozwolone: {allowed}."), format!("The result \"{result}\" does not fit. Allowed: {allowed}.")));
        }
        r.report = Some(report);
        // Calling a tool means the turn goes on: the case moves when it has ended.
        r.turn = TurnState::Working;
        Ok(())
    }

    fn finish(&mut self, id: &str, mut report: Report, now: i64, fx: &mut Vec<Effect>) {
        if let Some(ask) = report.question.take() {
            let listens = self.roles.get(id).is_some_and(|r| r.slug.is_some() && r.turn == TurnState::Idle);
            let decides = self.def.stuck == Stuck::Zdecyduj && self.closing.is_none() && listens;
            let case = self.roles.get(id).and_then(|r| r.job).map(|j| self.case_of(j));
            if let Some(j) = self.jobs.iter_mut().find(|j| Some(j.id) == case).filter(|j| decides && !j.decided) {
                j.decided = true;
                self.say(now, BusKind::Question, Some(id), None, ask.text);
                let text = tr!(
                    "Zdecyduj sam: wybierz bezpieczniejsze wyjście i opisz je w podsumowaniu.",
                    "Decide yourself: choose the safer way and describe it in the summary."
                );
                self.say(now, BusKind::Answer, None, Some(id), text.into());
                return self.paste(id, text.into(), now, fx);
            }
            if !report.summary.is_empty() {
                self.say(now, BusKind::Note, Some(id), None, report.summary);
            }
            return self.stuck(id, ask.text, ask.options, After::Keep, now, fx);
        }
        let Some(r) = self.roles.get_mut(id) else { return };
        let Some(job) = r.leave(now) else { return };
        r.done += 1;
        self.route(job, id, report, now, fx);
    }

    /// The case cannot go on: it waits for the owner and the rest carries on.
    fn stuck(&mut self, id: &str, text: String, options: Vec<String>, after: After, now: i64, fx: &mut Vec<Effect>) {
        let Some(r) = self.roles.get_mut(id) else { return };
        let Some(job) = r.leave(now) else { return };
        let slug = r.slug.clone();
        if after != After::Keep {
            r.forget_session();
        }
        if after == After::Interrupt
            && let Some(slug) = slug.clone()
        {
            fx.push(Effect::Interrupt { slug });
        }
        self.ask_owner(job, id, slug, text, options, now, fx);
    }

    #[allow(clippy::too_many_arguments)]
    fn ask_owner(&mut self, job: u32, id: &str, slug: Option<String>, text: String, options: Vec<String>, now: i64, fx: &mut Vec<Effect>) {
        let case = self.case_of(job);
        self.ids += 1;
        let question = self.ids;
        self.questions.push(Question {
            id: question,
            job: case,
            role: id.into(),
            slug,
            text: text.clone(),
            options,
            asked_ms: now,
            answer: None,
        });
        self.say(now, BusKind::Question, Some(id), None, text.clone()).question = Some(question);
        // Parts not started yet have nothing to do any more; the ones at work finish first.
        for j in self.jobs.iter_mut().filter(|j| j.parent == Some(case) && (j.id == job || j.state == JobState::Queued)) {
            j.state = JobState::Done;
        }
        if let Some(j) = self.job_mut(case) {
            if !j.halted && j.state != JobState::Aside {
                j.asked.clear();
            }
            j.asked.push(question);
            j.halted = true;
        }
        if !self.parts_at_work(case) {
            self.set_aside(case, fx);
        }
        if self.def.stuck == Stuck::Zapytaj {
            let who = self.role_name(id);
            fx.push(Effect::notify(What::Question, tr!(format!("„{who}” pyta"), format!("\"{who}\" asks")), text));
        }
    }

    // ── The owner ───────────────────────────────────────────────────────────

    fn still_active(&self) -> Result<(), String> {
        if self.active() { Ok(()) } else { Err(tr!("Ten workflow już się skończył.", "This workflow has already ended.").into()) }
    }

    fn answer(&mut self, question: u32, text: &str, now: i64) -> Result<(), String> {
        self.still_active()?;
        let text = clip(text, MAX_TEXT);
        if text.is_empty() {
            return Err(tr!("Odpowiedź jest pusta.", "The answer is empty.").into());
        }
        if self.closing.is_some() {
            return Err(tr!("Ten workflow właśnie się kończy.", "This workflow is just ending.").into());
        }
        let q = self.questions.iter_mut().find(|q| q.id == question);
        let q = q.ok_or_else(|| tr!("Nie ma takiego pytania.", "There is no such question.").to_string())?;
        if q.answer.is_some() {
            return Err(tr!("Na to pytanie już jest odpowiedź.", "This question has already been answered.").into());
        }
        q.answer = Some(text.clone());
        let (job, role) = (q.job, q.role.clone());
        self.say(now, BusKind::Answer, None, Some(&role), text).question = Some(question);
        self.revive(job);
        Ok(())
    }

    /// A case set aside goes on once its changes are off the copy and every question has an answer.
    fn revive(&mut self, case: u32) {
        let answered = |q: &u32| self.questions.iter().any(|x| x.id == *q && x.answer.is_some());
        let Some(j) = self.jobs.iter_mut().find(|j| j.id == case) else { return };
        if j.state != JobState::Aside || !j.copies.is_empty() || j.asked.is_empty() || !j.asked.iter().all(answered) {
            return;
        }
        let earlier = std::mem::take(&mut j.earlier);
        if j.branches.is_empty() {
            j.branches = earlier;
        }
        let Some(j) = self.jobs.iter().find(|j| j.id == case) else { return };
        let writes = |id: &String| self.def.role(id).is_some_and(|r| r.access == Access::Zmienia);
        let asker = self.questions.iter().find(|q| Some(&q.id) == j.asked.first()).map(|q| q.role.clone());
        let asker = asker.filter(|r| self.def.role(r).is_some()).unwrap_or_else(|| self.def.start[0].clone());
        // Its changes are on a branch: only a session that may change files can bring them back.
        let writer = j.visited.iter().rev().find(|r| writes(r)).filter(|_| !j.branches.is_empty() && !writes(&asker));
        let (role, item, round) = (writer.cloned().unwrap_or(asker), j.item, self.round);
        if let Some(j) = self.job_mut(case) {
            (j.state, j.round, j.role, j.reopened, j.brief) = (JobState::Queued, round, role, 0, None);
            j.tries.clear();
        }
        if let Some(i) = self.items.iter_mut().find(|i| Some(i.id) == item) {
            i.state = ItemState::New;
        }
        if self.state == RunState::Waiting {
            self.state = RunState::Running;
            self.reason.clear();
            self.stuck_rounds = 0;
        }
    }

    fn owner_says(&mut self, role: Option<&str>, text: &str, now: i64, fx: &mut Vec<Effect>) -> Result<(), String> {
        self.still_active()?;
        let text = clip(text, MAX_TEXT);
        if text.is_empty() {
            return Err(tr!("Wiadomość jest pusta.", "The message is empty.").into());
        }
        if role.is_some_and(|r| !self.roles.contains_key(r)) {
            return Err(tr!("Nie ma takiej sesji w tym workflow.", "There is no such session in this workflow.").into());
        }
        // A session without a case would start working next to the one that has the copy.
        let used: Vec<String> = self.copies.iter().filter(|(_, c)| c.held_by.is_some()).map(|(name, _)| name.clone()).collect();
        let used: Vec<String> = self.roles.values().filter(|r| r.job.is_some()).map(|r| r.copy.clone()).chain(used).collect();
        let mut later = vec![];
        for (id, r) in self.roles.iter_mut().filter(|(id, _)| role.is_none_or(|r| r == id.as_str())) {
            let at_once = if r.job.is_some() { r.phase != Phase::Opening } else { role.is_some() && !used.contains(&r.copy) };
            match r.slug.as_ref().filter(|_| at_once) {
                Some(slug) => fx.push(Effect::Say { slug: slug.clone(), text: text.clone() }),
                None => {
                    r.notes.push(text.clone());
                    later.push(id.clone());
                }
            }
        }
        self.say(now, BusKind::Owner, None, role, text);
        if !later.is_empty() {
            let names: Vec<String> = self.def.roles.iter().filter(|r| later.contains(&r.id)).map(|r| r.name.clone()).collect();
            let names = names.join(", ");
            self.note(now, tr!(format!("Wiadomość trafi z następną sprawą do: {names}."), format!("The message goes with the next case to: {names}.")));
        }
        Ok(())
    }

    /// A changed definition counts from the next step; open turns finish as they were.
    fn apply(&mut self, def: Definition, end_at_ms: Option<i64>, now: i64) -> Result<(), String> {
        self.still_active()?;
        if def.id != self.flow_id {
            return Err(tr!("To jest inny workflow.", "This is a different workflow.").into());
        }
        for new in &def.roles {
            let copy = copy_of(self.git, &new.copy);
            self.copies.entry(copy.to_string()).or_default();
            let old = self.def.role(&new.id);
            let same = old.is_some_and(|o| o.seats() == new.seats() && o.copy == new.copy);
            let r = self.roles.entry(new.id.clone()).or_insert_with(|| RoleRun::new(copy));
            r.renew |= !same;
        }
        (self.hash, self.name, self.end_at_ms) = (def.hash(), def.name.clone(), end_at_ms);
        self.def = def;
        // Not told anything yet and not part of it any more: the case goes to someone else.
        let gone: Vec<String> = self.roles.iter().filter(|(id, r)| r.phase == Phase::Opening && self.def.role(id).is_none()).map(|(id, _)| id.clone()).collect();
        for id in gone {
            self.take_back(&id);
        }
        self.note(now, tr!("Nowa wersja workflow działa od następnego kroku.", "The new version of the workflow counts from the next step.").into());
        Ok(())
    }

    /// The session was not told about its case yet: the case waits in the queue again.
    fn take_back(&mut self, id: &str) {
        let Some(r) = self.roles.get_mut(id) else { return };
        let job = r.leave(r.since_ms);
        if let Some(j) = self.jobs.iter_mut().find(|j| Some(j.id) == job) {
            j.state = JobState::Queued;
        }
    }

    /// Sessions the new definition no longer has: their cases go back to whoever sent them.
    fn drop_removed(&mut self, now: i64, fx: &mut Vec<Effect>) {
        let gone: Vec<(u32, String)> =
            self.jobs.iter().filter(|j| j.state == JobState::Queued && self.def.role(&j.role).is_none()).map(|j| (j.id, j.role.clone())).collect();
        for (job, role) in gone {
            let back = self.jobs.iter().find(|j| j.id == job).and_then(|j| j.from.last()).map(|h| h.role.clone());
            let back = back.filter(|r| self.def.role(r).is_some()).unwrap_or_else(|| self.def.start[0].clone());
            let text = tr!(format!("Sesji „{role}” nie ma już w tym workflow. Co zrobić z tą sprawą?"), format!("The session \"{role}\" is no longer in this workflow. What should happen to this case?"));
            self.ask_owner(job, &back, None, text, vec![], now, fx);
        }
        let gone: Vec<String> = self.roles.iter().filter(|(id, r)| r.job.is_none() && self.def.role(id).is_none()).map(|(id, _)| id.clone()).collect();
        for id in gone {
            self.let_go(&id);
        }
        let def = &self.def;
        self.roles.retain(|id, r| r.job.is_some() || def.role(id).is_some());
    }

    // ── Cases ───────────────────────────────────────────────────────────────

    fn job_mut(&mut self, id: u32) -> Option<&mut Job> {
        self.jobs.iter_mut().find(|j| j.id == id)
    }

    /// The whole case a part belongs to; for any other job the job itself.
    fn case_of(&self, job: u32) -> u32 {
        self.jobs.iter().find(|j| j.id == job).and_then(|j| j.parent).unwrap_or(job)
    }

    fn parts_at_work(&self, case: u32) -> bool {
        self.jobs.iter().any(|j| j.parent == Some(case) && matches!(j.state, JobState::Queued | JobState::Active))
    }

    fn add_job(&mut self, role: &str, item: Option<u32>, from: Vec<Handover>) -> &mut Job {
        self.ids += 1;
        self.jobs.push(Job { item, from, ..Job::new(self.ids, role, self.round) });
        let last = self.jobs.len() - 1;
        &mut self.jobs[last]
    }

    /// Hands the result of `id` on along its links.
    fn route(&mut self, job: u32, id: &str, report: Report, now: i64, fx: &mut Vec<Effect>) {
        if self.def.role(id).is_none() || !self.def.results(id).contains(&report.result) {
            let (who, result) = (self.role_name(id), &report.result);
            let text = tr!(
                format!("Nowa wersja workflow nie mówi, co dalej po wyniku „{result}” od „{who}”. Co zrobić z tą sprawą?"),
                format!("The new version of the workflow does not say what follows the result \"{result}\" of \"{who}\". What should happen to this case?")
            );
            let slug = self.roles.get(id).and_then(|r| r.slug.clone());
            return self.ask_owner(job, id, slug, text, vec![], now, fx);
        }
        let links: Vec<Link> = self.def.links.iter().filter(|l| l.from == id && l.on == report.result).cloned().collect();
        let (back, forward): (Vec<Link>, Vec<Link>) = links.into_iter().partition(|l| self.def.start.contains(&l.to));
        let Some(item) = self.jobs.iter().find(|j| j.id == job).map(|j| j.item) else { return };
        let case = self.case_of(job);
        if self.def.role(id).is_some_and(|r| r.access == Access::Zmienia)
            && let Some(j) = self.job_mut(case)
        {
            j.work.clone_from(&report.summary);
        }
        let hand = |items: Vec<ReportItem>| Handover { role: id.into(), result: report.result.clone(), text: report.summary.clone(), items };
        let given = report.items.clone().unwrap_or_default();

        // Agents add a list without new cases also next to work they have done. It says "nothing
        // new" only where nobody who changes files has had the case: work goes on to be checked.
        let writes = |r: &String| self.def.role(r).is_some_and(|r| r.access == Access::Zmienia);
        let worked = self.jobs.iter().any(|j| j.id == case && j.visited.iter().any(writes));
        let lists = item.is_none() && report.items.is_some();
        let new = if lists { self.take_items(id, given.clone(), now) } else { vec![] };

        if lists && !(new.is_empty() && worked) {
            if new.is_empty() {
                self.nothing_new = true;
                self.note(now, tr!(format!("„{}”: nic nowego.", self.role_name(id)), format!("\"{}\": nothing new.", self.role_name(id))));
                return self.step(job, Step { from: hand(vec![]), back: false, next: vec![] }, now, fx);
            }
            let titles: Vec<String> = new.iter().map(|(_, i)| i.title.clone()).collect();
            for l in back.iter().chain(&forward) {
                self.handed(now, id, l, &report, titles.clone());
            }
            let visited = self.jobs.iter().find(|j| j.id == case).map(|j| j.visited.clone()).unwrap_or_default();
            for (item, one) in &new {
                for to in self.targets(&forward) {
                    self.add_job(&to, Some(*item), vec![hand(vec![one.clone()])]).visited.clone_from(&visited);
                }
                if forward.is_empty()
                    && let Some(i) = self.items.iter_mut().find(|i| i.id == *item)
                {
                    i.state = ItemState::Done;
                }
            }
            let from = hand(new.into_iter().map(|(_, i)| i).collect());
            return self.step(job, Step { from, back: !back.is_empty(), next: vec![] }, now, fx);
        }

        for l in back.iter().chain(&forward) {
            self.handed(now, id, l, &report, given.iter().map(|i| i.title.clone()).collect());
        }
        let next = self.targets(&forward);
        self.step(job, Step { from: hand(given), back: !back.is_empty(), next }, now, fx);
    }

    /// One session is done with the case. Parts of a case wait for each other.
    fn step(&mut self, job: u32, step: Step, now: i64, fx: &mut Vec<Effect>) {
        let case = self.case_of(job);
        if case == job {
            return self.go_on(case, vec![step], now, fx);
        }
        if let Some(j) = self.job_mut(job) {
            j.state = JobState::Done;
        }
        let Some(j) = self.job_mut(case) else { return };
        j.parts.push(step);
        if self.parts_at_work(case) {
            return;
        }
        let Some(j) = self.job_mut(case) else { return };
        let (halted, steps) = (j.halted, std::mem::take(&mut j.parts));
        if halted { self.set_aside(case, fx) } else { self.go_on(case, steps, now, fx) }
    }

    fn go_on(&mut self, case: u32, mut steps: Vec<Step>, now: i64, fx: &mut Vec<Effect>) {
        let Some(j) = self.jobs.iter().find(|j| j.id == case) else { return };
        let (item, visited, held) = (j.item, j.visited.clone(), !j.copies.is_empty());
        // One checker sends the case back: what the others said counts after the next look.
        let sent_back = |s: &Step| s.next.iter().any(|to| visited.contains(to));
        if steps.len() > 1 && steps.iter().any(sent_back) {
            steps.retain(sent_back);
        }
        let summary = steps.iter().map(|s| s.from.text.as_str()).filter(|t| !t.is_empty()).collect::<Vec<_>>().join("\n\n");
        let mut next: Vec<(String, Vec<Handover>)> = vec![];
        for s in steps {
            if s.back {
                self.returned = true;
                self.returns.push(s.from.clone());
            }
            for to in s.next {
                match next.iter_mut().find(|(role, _)| *role == to) {
                    Some((_, from)) => from.push(s.from.clone()),
                    None => next.push((to, vec![s.from.clone()])),
                }
            }
        }
        let max = self.def.max_tries;
        let Some(j) = self.job_mut(case) else { return };
        (j.asked, j.reopened, j.brief) = (vec![], 0, None);
        let mut over = None;
        for (to, _) in next.iter().filter(|(to, _)| visited.contains(to)) {
            let tries = j.tries.entry(to.clone()).or_default();
            *tries += 1;
            if *tries > max {
                over = over.or(Some(to.clone()));
            }
        }
        if let Some(to) = over {
            j.from = next.into_iter().find(|(role, _)| *role == to).map(|(_, from)| from).unwrap_or_default();
            let (who, slug) = (self.role_name(&to), self.roles.get(&to).and_then(|r| r.slug.clone()));
            let times = plural(max.into(), tr!("raz", "time"), tr!("razy", "times"), tr!("razy", "times"));
            let text = tr!(
                format!("Sprawa wróciła już {max} {times} do „{who}” i dalej nie przechodzi."),
                format!("The case has gone back to \"{who}\" {max} {times} and still does not pass.")
            );
            return self.ask_owner(case, &to, slug, text, vec![], now, fx);
        }
        if held && next.len() > 1 {
            // They all look at the same uncommitted changes, so the case stays one.
            j.state = JobState::Split;
            for (to, from) in next {
                self.add_job(&to, item, from).parent = Some(case);
            }
            return;
        }
        let mut next = next.into_iter();
        let Some((to, from)) = next.next() else { return self.close(case, &summary, fx) };
        (j.role, j.from, j.state) = (to, from, JobState::Queued);
        for (to, from) in next {
            self.add_job(&to, item, from).visited.clone_from(&visited);
        }
    }

    /// Every plain link, and of the links that share the work the one with the least to do.
    fn targets(&self, links: &[Link]) -> Vec<String> {
        let mut out: Vec<String> = links.iter().filter(|l| !l.split).map(|l| l.to.clone()).collect();
        let load = |role: &str| self.jobs.iter().filter(|j| j.role == role && matches!(j.state, JobState::Queued | JobState::Active)).count();
        if let Some(l) = links.iter().filter(|l| l.split).min_by_key(|l| load(&l.to)) {
            out.push(l.to.clone());
        }
        out
    }

    /// Writes new items down; the ones known from before are named and dropped.
    fn take_items(&mut self, id: &str, given: Vec<ReportItem>, now: i64) -> Vec<(u32, ReportItem)> {
        let mut new = Vec::new();
        let mut known = Vec::new();
        for item in given {
            let key = same_title(&item.title);
            if key.is_empty() || self.items.iter().any(|i| same_title(&i.title) == key) {
                known.push(item.title);
                continue;
            }
            self.ids += 1;
            self.items.push(Item {
                id: self.ids,
                title: item.title.clone(),
                detail: item.detail.clone(),
                state: ItemState::New,
                round: self.round,
                commit: None,
            });
            new.push((self.ids, item));
        }
        if !known.is_empty() {
            let (who, list) = (self.role_name(id), known.join("; "));
            self.note(now, tr!(format!("„{who}”: pominięte, bo już były: {list}"), format!("\"{who}\": skipped, already known: {list}")));
        }
        new
    }

    /// The case has reached its end: commit what it changed.
    fn close(&mut self, job: u32, summary: &str, fx: &mut Vec<Effect>) {
        let git = self.git;
        let Some(j) = self.jobs.iter().find(|j| j.id == job) else { return };
        let (copies, item) = (j.copies.clone(), j.item);
        if git && !copies.is_empty() {
            let message = self.commit_message(item, if j.work.is_empty() { summary } else { &j.work });
            if let Some(j) = self.job_mut(job) {
                j.state = JobState::Saving;
            }
            for copy in copies {
                self.save(Effect::Commit { job, copy, message: message.clone() }, fx);
            }
            return;
        }
        for copy in copies {
            self.release(job, &copy);
        }
        self.done(job);
    }

    fn commit_message(&self, item: Option<u32>, summary: &str) -> String {
        let round = self.round;
        let first = summary.lines().map(str::trim).find(|l| !l.is_empty());
        let title = match (self.item(item), first) {
            (Some(i), _) => clip(&i.title, 72),
            (None, Some(l)) => clip(l, 72),
            (None, None) => tr!(format!("Runda {round}"), format!("Round {round}")),
        };
        let name = &self.name;
        let from = tr!(format!("Workflow „{name}”, runda {round}."), format!("Workflow \"{name}\", round {round}."));
        let body = clip(summary, 2000);
        if body.is_empty() || body == title { format!("{title}\n\n{from}") } else { format!("{title}\n\n{body}\n\n{from}") }
    }

    fn release(&mut self, job: u32, copy: &str) {
        if let Some(c) = self.copies.get_mut(copy).filter(|c| c.held_by == Some(job)) {
            c.held_by = None;
        }
        if let Some(j) = self.job_mut(job) {
            j.copies.retain(|c| c != copy);
        }
    }

    fn done(&mut self, job: u32) {
        let Some(j) = self.job_mut(job) else { return };
        j.state = JobState::Done;
        let item = j.item;
        let others = self.jobs.iter().any(|j| j.item == item && j.state != JobState::Done);
        if let Some(i) = self.items.iter_mut().find(|i| Some(i.id) == item).filter(|_| !others) {
            i.state = ItemState::Done;
        }
    }

    fn save(&mut self, effect: Effect, fx: &mut Vec<Effect>) {
        self.saving.push(effect.clone());
        fx.push(effect);
    }

    /// The copy keeps the changes of its case, so nothing else may start in it: the
    /// run pauses and tries again when the owner resumes it.
    fn save_failed(&mut self, job: u32, copy: &str, error: &str, now: i64, fx: &mut Vec<Effect>) {
        let error = clip(error, 1000);
        self.say(now, BusKind::Error, None, None, tr!(
            format!("Nie udało się zapisać zmian w kopii „{copy}”: {error}. Zostały w niej niezapisane."),
            format!("The changes in the copy \"{copy}\" could not be saved: {error}. They are still there, uncommitted.")
        ));
        let (failed, saving): (Vec<Effect>, Vec<Effect>) = std::mem::take(&mut self.saving).into_iter().partition(|e| e.saves(job, copy));
        self.saving = saving;
        self.unsaved.extend(failed);
        if self.active() && self.closing.is_none() {
            self.state = RunState::Paused;
            self.reason = tr!(
                "Nie udało się zapisać zmian. Po naprawie kliknij „Wznów”, a Desk spróbuje jeszcze raz.",
                "The changes could not be saved. Once fixed, click \"Resume\" and Desk will try again."
            )
            .into();
            self.note(now, self.reason.clone());
            fx.push(Effect::notify(What::Failed, &self.name, &self.reason));
        }
    }

    fn saved(&mut self, job: u32, copy: &str, commit: Option<String>, now: i64) {
        let aside = self.saving.iter().find(|e| e.saves(job, copy)).and_then(|e| match e {
            Effect::SetAside { branch, .. } => Some(branch.clone()),
            _ => None,
        });
        self.saving.retain(|e| !e.saves(job, copy));
        if let Some(branch) = aside.filter(|_| commit.is_some()) {
            let title = self.case_title(self.jobs.iter().find(|j| j.id == job).and_then(|j| j.item));
            self.note(now, tr!(
                format!("Niesprawdzone zmiany do „{title}” są na gałęzi {branch}."),
                format!("Unchecked changes for \"{title}\" are on the branch {branch}.")
            ));
            if let Some(j) = self.job_mut(job) {
                j.branches.push(branch);
            }
        }
        self.release(job, copy);
        self.revive(job);
        let Some(j) = self.jobs.iter().find(|j| j.id == job) else { return };
        let (state, item, left) = (j.state, j.item, !j.copies.is_empty());
        if state != JobState::Saving {
            return;
        }
        if let Some(commit) = commit {
            self.round_commits += 1;
            if let Some(c) = self.copies.get_mut(copy) {
                c.commits += 1;
            }
            if let Some(i) = self.items.iter_mut().find(|i| Some(i.id) == item) {
                i.commit = Some(commit);
            }
        }
        if !left {
            self.done(job);
        }
    }

    // ── Order, rounds and the end ───────────────────────────────────────────

    fn advance(&mut self, now: i64, fx: &mut Vec<Effect>) {
        self.end_hour(now);
        if let Some((reason, since)) = self.closing.clone() {
            return self.wind_down(reason, since, now, fx);
        }
        self.drop_removed(now, fx);
        if self.state != RunState::Running {
            return;
        }
        if self.round == 0 {
            self.begin_round(now);
        } else if !self.jobs.iter().any(Job::open) {
            self.close_round(now);
            if self.state != RunState::Running {
                return;
            }
        }
        self.assign(now, fx);
    }

    fn end_hour(&mut self, now: i64) {
        if self.closing.is_none() && self.end_at_ms.is_some_and(|t| now >= t) {
            let reason = tr!("Minęła godzina końca.", "The end time has passed.").to_string();
            self.note(now, reason.clone());
            self.closing = Some((reason, now));
        }
    }

    /// Past the hour: open turns finish, nothing new starts.
    fn wind_down(&mut self, reason: String, since: i64, now: i64, fx: &mut Vec<Effect>) {
        // Not told anything yet: do not start them.
        let opening: Vec<String> = self.roles.iter().filter(|(_, r)| r.phase == Phase::Opening).map(|(id, _)| id.clone()).collect();
        for id in opening {
            self.take_back(&id);
        }
        if self.roles.values().any(|r| r.job.is_some()) {
            if now - since >= LAST_TURN_MS {
                self.note(now, tr!(
                    "Ostatnia tura nie skończyła się na czas. Jej zmiany zostały niezapisane w kopii kodu.",
                    "The last turn did not finish in time. Its changes are still uncommitted in the code copy."
                ).to_string());
                self.end(RunState::Done, reason, now);
            }
            return;
        }
        // Saving failed and nobody is here to help: the files stay where they are.
        for e in std::mem::take(&mut self.unsaved) {
            if let Effect::Commit { job, copy, .. } | Effect::SetAside { job, copy, .. } = e {
                self.release(job, &copy);
            }
        }
        let unchecked: Vec<u32> =
            self.jobs.iter().filter(|j| matches!(j.state, JobState::Queued | JobState::Split) && !j.copies.is_empty()).map(|j| j.id).collect();
        for job in unchecked {
            self.set_aside(job, fx);
        }
        if !self.jobs.iter().any(|j| !j.copies.is_empty()) {
            self.end(RunState::Done, reason, now);
        }
    }

    fn case_title(&self, item: Option<u32>) -> String {
        self.item(item).map_or_else(|| tr!(format!("Runda {}", self.round), format!("Round {}", self.round)), |i| i.title.clone())
    }

    /// Puts the case's uncommitted changes on a branch of their own, so the copy is clean again.
    fn set_aside(&mut self, job: u32, fx: &mut Vec<Effect>) {
        let Some(j) = self.jobs.iter().find(|j| j.id == job) else { return };
        let (copies, item) = (j.copies.clone(), j.item);
        let title = self.case_title(item);
        for j in self.jobs.iter_mut().filter(|j| j.parent == Some(job)) {
            j.state = JobState::Done;
        }
        if let Some(j) = self.job_mut(job) {
            (j.state, j.halted, j.parts) = (JobState::Aside, false, vec![]);
            // Kept until there are newer changes: this time there may be none.
            if !copies.is_empty() && !j.branches.is_empty() {
                j.earlier = std::mem::take(&mut j.branches);
            }
        }
        if let Some(i) = self.items.iter_mut().find(|i| Some(i.id) == item) {
            i.state = ItemState::Aside;
        }
        for copy in copies {
            if !self.git {
                self.release(job, &copy);
                continue;
            }
            self.asides += 1;
            let branch = format!("wf/{}/{ASIDE}{}", self.id, self.asides);
            let message = tr!(format!("Odłożone: {}", clip(&title, 60)), format!("Set aside: {}", clip(&title, 60)));
            self.save(Effect::SetAside { job, copy, branch, message }, fx);
        }
        self.revive(job);
    }

    fn end(&mut self, state: RunState, reason: String, now: i64) {
        self.state = state;
        self.reason = reason.clone();
        self.ended_ms = Some(now);
        for r in self.roles.values_mut() {
            r.leave(now);
            r.wake_ms = None;
        }
        self.note(now, reason);
    }

    fn begin_round(&mut self, now: i64) {
        self.round += 1;
        (self.round_commits, self.returned, self.nothing_new) = (0, false, false);
        let returns = std::mem::take(&mut self.returns);
        let round = self.round;
        self.say(now, BusKind::Round, None, None, tr!(format!("Runda {round}"), format!("Round {round}")));
        for id in self.def.start.clone() {
            self.add_job(&id, None, returns.clone());
        }
    }

    fn close_round(&mut self, now: i64) {
        let goes_back = self.def.links.iter().any(|l| self.def.start.contains(&l.to));
        let aside = |j: &&Job| j.state == JobState::Aside && j.round == self.round;
        let case_stuck = self.jobs.iter().any(|j| aside(&j));
        let start_stuck = self.jobs.iter().filter(aside).any(|j| j.item.is_none() && self.def.start.contains(&j.role));
        let again = self.returned || ((self.nothing_new || case_stuck) && goes_back);
        let in_vain = case_stuck && !self.returned && self.round_commits == 0;
        let waits = if again {
            (start_stuck && !self.returned) || (in_vain && self.stuck_rounds + 1 >= STUCK_ROUNDS)
        } else {
            self.jobs.iter().any(|j| j.state == JobState::Aside)
        };
        if waits {
            self.state = RunState::Waiting;
            self.reason = tr!("Czeka na Twoją odpowiedź.", "Waiting for your answer.").into();
            return self.note(now, self.reason.clone());
        }
        self.stuck_rounds = if in_vain { self.stuck_rounds + 1 } else { 0 };
        // Without lists of items the only sign of work is a commit.
        let lists = !self.items.is_empty() || self.nothing_new;
        let empty = if lists { !self.items.iter().any(|i| i.round == self.round) } else { self.round_commits == 0 };
        self.empty_rounds = if empty { self.empty_rounds + 1 } else { 0 };
        if !again {
            return self.end(RunState::Done, tr!("Zrobione: wszystkie kroki.", "Done: every step.").into(), now);
        }
        if self.def.end.rounds.is_some_and(|n| self.round >= n) {
            let n = self.round;
            return self.end(RunState::Done, tr!(format!("Zrobione: ustalona liczba rund ({n})."), format!("Done: the set number of rounds ({n}).")), now);
        }
        if self.def.end.empty_rounds.is_some_and(|n| self.empty_rounds >= n) {
            let n = self.empty_rounds;
            return self.end(
                RunState::Done,
                tr!(
                    format!("Zrobione: {n} {} pod rząd bez nowych pozycji.", plural(n, "runda", "rundy", "rund")),
                    format!("Done: {n} rounds in a row without anything new.")
                ),
                now,
            );
        }
        self.begin_round(now);
    }

    /// Gives waiting cases to free sessions.
    fn assign(&mut self, now: i64, fx: &mut Vec<Effect>) {
        let mut queue: Vec<u32> = self.jobs.iter().filter(|j| j.state == JobState::Queued).map(|j| j.id).collect();
        // A case with changes in a copy goes first: the others wait for that copy.
        let holds = |id: u32| self.jobs.iter().any(|j| j.id == self.case_of(id) && !j.copies.is_empty());
        queue.sort_by_key(|id| (!holds(*id), *id));
        for (id, r) in &mut self.roles {
            // Nothing left to wait for: the case went another way.
            r.wake_ms = r.wake_ms.filter(|_| self.jobs.iter().any(|j| j.state == JobState::Queued && j.role == *id));
        }
        for id in &queue {
            self.give(*id, now, fx);
        }
        // Cases waiting for each other's copy would wait forever: the newest steps back.
        let at_rest = self.roles.values().all(|r| r.job.is_none()) && !self.jobs.iter().any(|j| j.state == JobState::Saving);
        if at_rest
            && queue.iter().all(|id| self.held(*id))
            && let Some(id) = queue.iter().filter(|id| self.jobs.iter().any(|j| j.id == self.case_of(**id) && !j.copies.is_empty())).max().copied()
            && let Some(role) = self.jobs.iter().find(|j| j.id == id).map(|j| j.role.clone())
        {
            let text = tr!(
                "Ta sprawa i inna czekały nawzajem na swoje kopie kodu. Ta ustąpiła.",
                "This case and another one waited for each other's code copies. This one stepped back."
            );
            self.ask_owner(id, &role, None, text.into(), vec![], now, fx);
        }
    }

    /// The copy this job needs has uncommitted changes of another case.
    fn held(&self, id: u32) -> bool {
        let case = self.case_of(id);
        let copy = self.jobs.iter().find(|j| j.id == id).and_then(|j| self.roles.get(&j.role)).and_then(|r| self.copies.get(&r.copy));
        copy.and_then(|c| c.held_by).is_some_and(|h| h != case)
    }

    /// A session that may change files keeps its copy for this case until they are saved.
    fn hold(&mut self, case: u32, role: &str) {
        if self.def.role(role).is_none_or(|r| r.access != Access::Zmienia) {
            return;
        }
        let Some(copy) = self.roles.get(role).map(|r| r.copy.clone()) else { return };
        if let Some(j) = self.job_mut(case).filter(|j| !j.copies.contains(&copy)) {
            j.copies.push(copy.clone());
        }
        if let Some(c) = self.copies.get_mut(&copy) {
            c.held_by = Some(case);
        }
    }

    fn give(&mut self, id: u32, now: i64, fx: &mut Vec<Effect>) {
        let case = self.case_of(id);
        let Some(role) = self.jobs.iter().find(|j| j.id == id).map(|j| j.role.clone()) else { return };
        let new_copy = self.def.role(&role).map(|d| copy_of(self.git, &d.copy).to_string());
        let Some(r) = self.roles.get_mut(&role) else { return };
        if r.job.is_some() {
            return;
        }
        if r.renew {
            self.let_go(&role);
            let Some(r) = self.roles.get_mut(&role) else { return };
            r.forget_session();
            r.renew = false;
            r.copy = new_copy.unwrap_or_else(|| r.copy.clone());
            (r.seat, r.parked) = (0, BTreeMap::new());
        }
        let Some(copy) = self.roles.get(&role).map(|r| r.copy.clone()) else { return };
        let taken = self.roles.values().any(|o| o.job.is_some() && o.copy == copy);
        if taken || self.held(id) {
            return;
        }
        // Before the number of sessions: one that sleeps takes nobody's place.
        let Some(seat) = self.seat_for(&role, now) else { return };
        if self.roles.values().filter(|r| r.job.is_some()).count() >= usize::from(self.def.max_sessions) {
            return;
        }
        self.sit(&role, seat, now);
        let Some(r) = self.roles.get_mut(&role) else { return };
        // Mid-turn (the owner may be writing there): wait until it ends, unless it hangs.
        if r.slug.is_some() && !matches!(r.turn, TurnState::Idle | TurnState::Limit) {
            if now - r.watch.alive_ms < QUIET_MS {
                return;
            }
            fx.extend(r.slug.clone().map(|slug| Effect::Interrupt { slug }));
            r.forget_session();
        }
        if let Some(j) = self.job_mut(id) {
            j.state = JobState::Active;
        }
        if let Some(j) = self.job_mut(case) {
            j.visited.push(role.clone());
        }
        self.hold(case, &role);
        let Some(r) = self.roles.get_mut(&role) else { return };
        r.job = Some(id);
        r.report = None;
        r.since_ms = now;
        (r.watch.reminders, r.watch.errors, r.watch.retry_ms, r.watch.refused_ms) = (0, 0, 0, None);
        if r.slug.is_some() {
            self.send(&role, now, fx);
        } else {
            r.phase = Phase::Opening;
            fx.push(Effect::Open { role });
        }
    }

    // ── Bus ─────────────────────────────────────────────────────────────────

    fn say(&mut self, now: i64, kind: BusKind, from: Option<&str>, to: Option<&str>, text: String) -> &mut BusMsg {
        self.msgs += 1;
        if self.bus.len() >= MAX_BUS {
            // The owner answers a question in the Bus: an open one stays there.
            let open = |m: &BusMsg| m.kind == BusKind::Question && self.questions.iter().any(|q| Some(q.id) == m.question && q.answer.is_none());
            let oldest = self.bus.iter().position(|m| !open(m)).unwrap_or(0);
            self.bus.remove(oldest);
        }
        self.bus.push(BusMsg {
            seq: self.msgs,
            at: now,
            kind,
            from: from.map(str::to_string),
            to: to.map(str::to_string),
            text: clip(&text, MAX_MSG),
            result: None,
            items: vec![],
            question: None,
        });
        let last = self.bus.len() - 1;
        &mut self.bus[last]
    }

    fn note(&mut self, now: i64, text: String) {
        self.say(now, BusKind::Note, None, None, text);
    }

    fn handed(&mut self, now: i64, from: &str, link: &Link, report: &Report, items: Vec<String>) {
        let m = self.say(now, BusKind::Handover, Some(from), Some(&link.to), report.summary.clone());
        m.result = Some(report.result.clone());
        m.items = items;
    }
}

/// Polish plural of a counted noun.
pub fn plural<'a>(n: u32, one: &'a str, few: &'a str, many: &'a str) -> &'a str {
    match (n, n % 10, n % 100) {
        (1, ..) => one,
        (_, 2..=4, t) if !(12..=14).contains(&t) => few,
        _ => many,
    }
}

#[cfg(test)]
#[path = "run/chaos.rs"]
mod chaos;
#[cfg(test)]
#[path = "run/night.rs"]
mod night;
#[cfg(test)]
#[path = "run/tests.rs"]
mod tests;
#[cfg(test)]
#[path = "run/trouble.rs"]
mod trouble;
