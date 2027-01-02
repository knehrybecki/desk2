//! One run of a workflow as a plain state machine: events in, effects out.
//! No clock, files or terminals here; `runner.rs` supplies those.
//!
//! A *case* (`Job`) is what travels between sessions. A round starts with one
//! case for every starting session. When a session answers with a list of items,
//! every new item becomes a case of its own. A case that comes back to a
//! starting session ends, and its changes are committed. When all cases of a
//! round have ended, the next round starts or the run ends.
use super::def::{ASIDE, Access, Definition, Link, MAX_FILES, MAX_SESSIONS, Role, Seat, Stuck, Task, base, clean_path, on_part, part_no, same_title, slug};
use super::prompt;
use parts::Part;
pub use parts::{TestState, Tested, Tests};
use seats::Handing;
pub use seats::{AccountRun, Limit, Parked};
pub use board::{Post, Woken, handle};
pub use versions::{Version, VersionState};
use crate::owner_events::What;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, VecDeque};

#[path = "run/board.rs"]
mod board;
#[path = "run/leader.rs"]
mod leader;
#[path = "run/home.rs"]
mod home;
#[path = "run/story.rs"]
mod story;
pub use home::{MainState, Way, MAIN_PROOF};
pub use story::FileChange;
use home::Main;
use story::{Check, Mark, Outcome, Session, Trouble};
#[path = "run/parts.rs"]
mod parts;
#[path = "run/seats.rs"]
mod seats;
#[path = "run/stops.rs"]
mod stops;
#[path = "run/versions.rs"]
mod versions;

/// How long open turns may finish after the hour of the end.
const LAST_TURN_MS: i64 = 10 * 60_000;
/// How long after that hour the tests of the joined work may still run.
const LAST_TESTS_MS: i64 = 30 * 60_000;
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

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ReportItem {
    pub title: String,
    pub detail: String,
    /// Files and folders it is about, where the session knows them.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Ask {
    pub text: String,
    #[serde(default)]
    pub options: Vec<String>,
}

/// What a session hands in through `workflow_report`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub result: String,
    pub summary: String,
    pub items: Option<Vec<ReportItem>>,
    pub question: Option<Ask>,
    /// The number of the version it has chosen.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pick: Option<u8>,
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
                i.files = i.files.iter().filter(|f| !f.trim().is_empty()).filter_map(|f| clean_path(f)).take(MAX_FILES).collect();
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
    /// For the cases in `after`, or a session that rests until something happens.
    Waiting,
    Active,
    /// Several sessions have its changes at once, each as a part of its own.
    Split,
    /// Ended; its changes are being committed.
    Saving,
    /// A finished part, waiting for its turn to be joined with the rest.
    Merging,
    /// Set aside until the owner answers.
    Aside,
    Done,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub abandoned: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trouble: Option<Trouble>,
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
    /// It is worked on in a code copy of its own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub part: Option<Part>,
    /// It is one of several tries at the same case.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<Version>,
    /// It chooses one of the versions of this case.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chooses: Option<u32>,
    /// It repairs this: what the tests of the joined work wrote.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failed: Option<String>,
    /// This job checks the joined whole (`afterJoin`) in this copy.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub whole_copy: Option<String>,
    /// Its number in the list of tasks, from 1.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task: Option<u32>,
    /// The case of the session that handed it out and waits for it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    boss: Option<u32>,
    /// Files and folders it is to touch: work on the same ones goes one after another.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<String>,
    /// The cases it waits for now, and of those the ones it has asked for by number.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub after: Vec<u32>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    needs: Vec<u32>,
    /// What the last session said when it was over.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    outcome: String,
    /// How it ended, as the session that waits for it has heard, and as the prompt on its
    /// way there says.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    told: Option<JobState>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    telling: Option<JobState>,
    /// The session that rests with it, and still knows what it is about. Empty: nobody has
    /// begun, there is only something to wait for.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rested: Option<String>,
    /// Since when it rests, waiting for an answer.
    #[serde(default, skip_serializing_if = "is_zero")]
    rest_ms: i64,
    /// Turns it got because nobody had answered.
    #[serde(default, skip_serializing_if = "is_zero")]
    alarms: u8,
    /// Why it gets a turn again, for the prompt.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub woken: Option<Woken>,
    /// Posts on the board of the session that has it.
    #[serde(default, skip_serializing_if = "is_zero")]
    posts: u8,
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
            trouble: None,
            abandoned: false,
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
            part: None,
            version: None,
            chooses: None,
            failed: None,
            whole_copy: None,
            task: None,
            boss: None,
            files: vec![],
            after: vec![],
            needs: vec![],
            outcome: String::new(),
            told: None,
            telling: None,
            rested: None,
            rest_ms: 0,
            alarms: 0,
            woken: None,
            posts: 0,
            work: String::new(),
            parts: vec![],
            halted: false,
        }
    }

    /// Still on its way, or with files not saved yet. The copy of a part is nobody else's,
    /// so there they may wait for the owner's answer.
    fn open(&self) -> bool {
        !matches!(self.state, JobState::Aside | JobState::Done) || self.part.is_none() && !self.copies.is_empty()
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
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub owner: bool,
    pub commit: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CopyRun {
    pub start_from: Option<String>,
    pub retired: bool,
    pub path: Option<String>,
    pub branch: Option<String>,
    /// The case whose changes are in this copy.
    pub held_by: Option<u32>,
    pub commits: u32,
    /// The copy of one part: it starts from this copy and is joined into it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub into: Option<String>,
    /// The tests of the work joined here.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tests: Option<Tests>,
    /// Something was joined since the last tests...
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub untested: bool,
    /// ...and this session did it.
    #[serde(skip_serializing_if = "Option::is_none")]
    last: Option<String>,
    /// Its part is finished, and then: its sessions are being closed.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub over: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    leaving: bool,
    /// A version that was not chosen: its folder goes, its branch stays.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub spare: bool,
    /// Joined work changed since the whole-check (`afterJoin`) last accepted it.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub whole_pending: bool,
    /// Whole-check (`afterJoin`) has accepted the current joined work.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub whole_checked: bool,
    /// Whole-check repairs in a row that did not pass.
    #[serde(skip_serializing_if = "is_zero")]
    pub whole_repairs: u8,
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
    /// Why something it wrote down was not taken.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refused: Option<String>,
    /// The last post on the board it has seen, and the one its prompt on the way shows.
    #[serde(default, skip_serializing_if = "is_zero")]
    read: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    reading: Option<u64>,
    /// The last message in the Bus when its turn began.
    #[serde(default, skip_serializing_if = "is_zero")]
    turn_seq: u64,
    /// Once this turn has ended it waits for an answer.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    waits: bool,
    /// The owner has stopped it: it gets no case until they let it go on.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub stopped: bool,
}

fn is_zero<T: Default + PartialEq>(n: &T) -> bool {
    *n == T::default()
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
    /// When posts were last put in front of it.
    #[serde(skip)]
    told_ms: Option<i64>,
    /// Its turn was broken off and has not been seen to end: so often it is told once more.
    #[serde(skip)]
    halts: u8,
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
            refused: None,
            read: 0,
            reading: None,
            turn_seq: 0,
            waits: false,
            stopped: false,
        }
    }

    /// It has a case and its prompt: before that it can only hand in something left from
    /// an earlier one.
    fn heard(&self) -> bool {
        self.job.is_some() && self.phase != Phase::Opening && (self.phase != Phase::Sending || self.watch.reminders > 0 || self.handing.is_some())
    }

    fn forget_session(&mut self) {
        self.slug = None;
        self.turn = TurnState::Gone;
    }

    /// Lets go of its case; the session itself stays open.
    fn leave(&mut self, now: i64) -> Option<u32> {
        (self.phase, self.since_ms) = (Phase::Idle, now);
        (self.report, self.handing, self.handoff, self.refused) = (None, None, None, None);
        self.waits = false;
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
    /// Written on the board by a session, or by Desk when it has no sender.
    Post,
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
    /// Sessions a post is meant for: one, all with this id, or `*`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub mentions: Vec<String>,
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
    #[serde(default)]
    pub owner_answer_seq: Option<u64>,
    pub answer: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    #[serde(default)]
    pub sessions: BTreeMap<String, Session>,
    #[serde(default)]
    pub log: Vec<Mark>,
    #[serde(default)]
    pub outcome: Option<Outcome>,
    #[serde(default)]
    pub main: Option<Main>,
    #[serde(default)]
    pub result_base: Option<String>,
    #[serde(default)]
    pub result_name: Option<String>,
    #[serde(default)]
    correction: Option<home::Correction>,
    #[serde(default)]
    checks: Vec<Check>,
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
    /// Sessions at work in the other runs on this computer (set by the runner).
    #[serde(skip)]
    pub others: usize,
    msgs: u64,
    ids: u32,
    /// Parts so far: the last number given.
    #[serde(default)]
    parts: u32,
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
    /// Baseline metric captured before round 1 of a measured nightly run.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub measure_base: Option<f64>,
    /// Best accepted metric so far in a measured nightly run.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub measure_best: Option<f64>,
    /// Full log of every measured round (kept and rejected).
    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    pub measure_log: Vec<super::measure::MeasureRound>,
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
    /// The owner's own sessions that work here too: Desk neither closes nor interrupts them.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub borrowed: BTreeSet<String>,
    /// The tile of the Manager that started it by itself; `None`: the owner did.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub manager: Option<String>,
    /// Owner opted into auto-approvals for this run only (global Start setting stays untouched).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub auto_approve: bool,
    /// Owner confirmed folder trust for this run and its working copies (agent config files stay untouched).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub trust_folder: bool,
}

pub enum Event {
    Usage(BTreeMap<String, u64>),
    Summed { files: Vec<FileChange>, revision: Result<(String, String), String> },
    MergeHome,
    Approached(Result<Way, String>),
    Forwarded(Result<(), String>),
    UnmergeHome,
    Reverted(Result<(), String>),
    Swept(Vec<(String, Option<String>)>),
    Fix { text: String },
    /// Sessions as they are now, by slug.
    Tick(BTreeMap<String, Turn>),
    Opened { role: String, slug: String, dir: String, branch: Option<String> },
    OpenFailed { role: String, error: String, alternatives: Vec<String> },
    /// The disk for the code copies is away: the run waits for it, and no try is lost.
    NoDisk { role: String, why: String },
    Sent { role: String },
    /// Pasted before Desk went down: the session has it, and may even be done with it.
    Heard { role: String },
    SendFailed { role: String, error: String },
    Reported { role: String, report: Report },
    /// The session that divides the work hands these out.
    Tasks { role: String, tasks: Vec<Task> },
    /// It wrote something down that could not be taken.
    Refused { role: String, why: String },
    /// A session writes on the board, has read it up to `read`, or wants to wait for an answer.
    Board { role: String, text: Option<String>, wait: bool, read: u64 },
    /// Posts were put in front of a session at work.
    Told { role: String, upto: u64 },
    /// Files the parts have changed so far, by copy.
    Touched(BTreeMap<String, Vec<String>>),
    /// What the accounts show as used, by [`Seat::key`].
    Limits(BTreeMap<String, Limit>),
    /// A session near its limit describes the case for the next one...
    HandedOff { role: String, text: String },
    /// ...or Desk does it.
    Briefed { role: String, text: String },
    Saved { job: u32, copy: String, commit: Option<String> },
    SaveFailed { job: u32, copy: String, error: String },
    /// A part is in the joined copy, which is in `dir`. No commit: it had changed nothing.
    Merged { job: u32, commit: Option<String>, dir: String, branch: String },
    /// It changes the same as the joined work: the clash is laid out in the copy of the part.
    Conflict { job: u32, files: Vec<String> },
    /// The copy of a finished part is gone, or stays, and why.
    Dropped { copy: String, kept: Option<String> },
    Tested { copy: String, result: Tested },
    Answer { question: u32, text: String },
    Say { role: Option<String>, text: String },
    Pause,
    Resume,
    /// One session, or all with this name; the others go on.
    StopRole { role: String },
    ResumeRole { role: String },
    Stop,
    Apply { def: Box<Definition>, end_at_ms: Option<i64> },
    /// Something the owner should read in the Bus.
    Note { kind: BusKind, text: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Effect {
    Sum { copy: String },
    Approach,
    Forward { before: String, tip: String },
    Back { before: String, tip: String },
    Sweep,
    Open { role: String },
    Send { role: String, slug: String, text: String },
    /// The owner's words, typed into a session as they are.
    Say { slug: String, text: String },
    /// Posts for a session in the middle of its work.
    Tell { role: String, slug: String, upto: u64, text: String },
    Interrupt { slug: String },
    /// Describe what the session did so far, for the one that takes over.
    Brief { role: String, slug: String, dir: String },
    Commit { job: u32, copy: String, message: String },
    SetAside { job: u32, copy: String, branch: String, message: String },
    /// Joins the finished part in `copy` with the rest of the work in `into`.
    Merge { job: u32, copy: String, into: String, message: String },
    /// The part this session worked on is joined: nobody needs it any more.
    Close { slug: String },
    /// `keep`: only the folder, the work in it stays on its branch.
    DropCopy { copy: String, #[serde(default)] keep: bool },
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
        matches!(self, Self::Open { .. } | Self::Send { .. } | Self::Say { .. } | Self::Tell { .. } | Self::Interrupt { .. })
    }

    fn saves(&self, id: u32, name: &str) -> bool {
        self.held().is_some_and(|(job, copy)| job == id && copy == name)
    }

    /// The case this keeps in a copy until it is done, and the copy.
    fn held(&self) -> Option<(u32, &str)> {
        match self {
            Self::Commit { job, copy, .. } | Self::SetAside { job, copy, .. } | Self::Merge { job, into: copy, .. } => Some((*job, copy)),
            _ => None,
        }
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

impl Run {
    #[allow(clippy::too_many_arguments)]
    pub fn new(id: String, project: String, def: Definition, hash: String, now_ms: i64, end_at_ms: Option<i64>, git: bool) -> Self {
        let roles: BTreeMap<_, _> = def.roles.iter().map(|r| (r.id.clone(), RoleRun::new(copy_of(git, &r.copy)))).collect();
        let copies = roles.values().map(|r| (r.copy.clone(), CopyRun::default())).collect();
        Self {
            id,
            sessions: BTreeMap::new(),
            log: vec![],
            outcome: None,
            main: None,
            result_base: None,
            result_name: None,
            correction: None,
            checks: vec![],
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
            others: 0,
            msgs: 0,
            ids: 0,
            parts: 0,
            asides: 0,
            round_commits: 0,
            stuck_rounds: 0,
            returned: false,
            nothing_new: false,
            returns: vec![],
            closing: None,
            saving: vec![],
            unsaved: vec![],
            measure_base: None,
            measure_best: None,
            measure_log: vec![],
            pending: VecDeque::new(),
            doing: false,
            cut: BTreeSet::new(),
            boot: String::new(),
            left: BTreeMap::new(),
            borrowed: BTreeSet::new(),
            manager: None,
            auto_approve: false,
            trust_folder: false,
        }
    }

    /// Records the outcome of a measured round, updating `measure_best` on improvement
    /// or incrementing `empty_rounds` when the round was rejected.
    pub fn record_measure_round(&mut self, round: super::measure::MeasureRound) {
        if self.measure_base.is_none() {
            self.measure_base = Some(round.before);
        }
        if round.outcome == super::measure::RoundOutcome::Kept {
            if let Some(after) = round.after {
                self.measure_best = Some(after);
            }
            self.empty_rounds = 0;
            self.round_commits += 1;
        } else {
            self.empty_rounds += 1;
        }
        self.measure_log.push(round);
    }

    /// Is it still time to do this? Opening and pasting may have waited in a queue.
    pub fn wants(&self, effect: &Effect) -> bool {
        let role = |id: &str| self.roles.get(id).filter(|r| r.job.is_some());
        match effect {
            Effect::Sweep => !self.active(),
            Effect::Open { role: id } => role(id).is_some_and(|r| r.phase == Phase::Opening && r.slug.is_none()),
            Effect::Send { role: id, slug, .. } => role(id).is_some_and(|r| r.phase == Phase::Sending && r.slug.as_ref() == Some(slug)),
            Effect::Brief { role: id, .. } => role(id).is_some_and(|r| r.handing == Some(Handing::Collecting)),
            Effect::Tell { role: id, slug, upto, .. } => {
                role(id).is_some_and(|r| r.phase == Phase::Working && r.report.is_none() && r.slug.as_ref() == Some(slug) && r.read < *upto)
            }
            _ => true,
        }
    }

    /// A role as its session is to be opened: on the account whose turn it is, in the
    /// copy its case was given, also when a newer definition already names another one.
    pub fn to_open(&self, id: &str) -> Option<Role> {
        let (role, r) = (self.def.role(id)?, self.roles.get(id)?);
        Some(Role { id: id.into(), name: self.role_name(id), copy: r.copy.clone(), ..role.at(r.seat) })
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
        self.wait_anew(now);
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
        self.state == RunState::Running || (self.active() && self.closing.is_some()) || self.proving_main().is_some()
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

    /// "Naprawia", and "Naprawia 2" for the one that works on the second part.
    pub fn role_name(&self, id: &str) -> String {
        let name = self.def.role(id).map_or_else(|| base(id).to_string(), |r| r.name.clone());
        part_no(id).map_or(name.clone(), |no| format!("{name} {no}"))
    }

    pub fn on(&mut self, ev: Event, now: i64) -> Result<Vec<Effect>, String> {
        let was_active = self.active();
        let mut fx = Vec::new();
        match ev {
            Event::Usage(all) => self.used(all),
            Event::Summed { files, revision } => self.summed(files, revision, now),
            Event::MergeHome => self.merge_home(now, &mut fx)?,
            Event::Approached(way) => self.approached(way, now, &mut fx),
            Event::Forwarded(result) => self.moved_forward(result, now, &mut fx),
            Event::UnmergeHome => self.take_home_back(&mut fx)?,
            Event::Reverted(result) => self.moved_back(result, now),
            Event::Swept(copies) => {
                for (copy, kept) in copies {
                    self.dropped(&copy, kept, now);
                }
            }
            Event::Fix { text } => self.fix(&text, super::runner::end_at(&self.def.end, now, now), now)?,
            Event::Tick(turns) => self.tick(&turns, now, &mut fx),
            Event::Opened { role, slug, dir, branch } => {
                if self.def.role(&role).is_some_and(|d| d.session.as_ref() == Some(&slug)) {
                    self.borrowed.insert(slug.clone());
                }
                if self.def.is_swarm() {
                    self.session_opened(&role, &slug, now);
                }
                if let Some(r) = self.roles.get_mut(&role) {
                    self.cut.remove(&slug);
                    r.slug = Some(slug);
                    r.turn = TurnState::Starting;
                    r.since_ms = now;
                    // A new session has seen nothing yet.
                    (r.read, r.reading) = (0, None);
                    (r.watch.alive_ms, r.watch.errors) = (now, 0);
                    if let Some(c) = self.copies.get_mut(&r.copy) {
                        c.path = Some(dir);
                        c.branch = branch;
                    }
                }
            }
            Event::Sent { role } => self.sent(&role, false, now, &mut fx),
            Event::Heard { role } => self.sent(&role, true, now, &mut fx),
            Event::OpenFailed { role, error, alternatives } => {
                let text = tr!(format!("Nie udało się otworzyć sesji: {error}"), format!("The session could not be opened: {error}"));
                if !alternatives.is_empty() {
                    let options: Vec<String> = alternatives.iter().map(|a| switch_option(a)).collect();
                    if !self.skip_account(&role, &text, now) {
                        self.stuck(&role, text, options, After::Replace, now, &mut fx);
                    }
                } else {
                    self.failed(&role, text, now, &mut fx);
                }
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
            Event::Tasks { role, tasks } => self.add_tasks(&role, tasks, now)?,
            Event::Refused { role, why } => self.refuse(&role, &why),
            Event::Board { role, text, wait, read } => self.posted(&role, text.as_deref(), wait, read, now)?,
            Event::Told { role, upto } => self.heard_posts(&role, upto, now),
            Event::Touched(files) => self.touched(&files, now),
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
            Event::Merged { job, commit, dir, branch } => self.merged(job, commit, dir, branch, now),
            Event::Conflict { job, files } => self.conflict(job, files, now, &mut fx),
            Event::Dropped { copy, kept } => self.dropped(&copy, kept, now),
            Event::Tested { copy, result } => {
                if !self.proven_home(&copy, &result, now, &mut fx) && copy != MAIN_PROOF {
                    self.tested(&copy, result, now, &mut fx);
                }
            }
            Event::Answer { question, text } => self.answer(question, &text, now)?,
            Event::Say { role, text } => self.owner_says(role.as_deref(), &text, now, &mut fx)?,
            Event::Pause => {
                self.still_active()?;
                let was_paused = std::mem::replace(&mut self.state, RunState::Paused) == RunState::Paused;
                if self.def.is_swarm() {
                    self.note(now, tr!("Wstrzymane. Nikt teraz nie pracuje, a zmiany czekają w kopiach.", "Paused. Nobody works now and the changes wait in the copies.").into());
                    self.halt_all(was_paused, now, &mut fx);
                } else {
                    self.note(now, tr!("Wstrzymane. Trwające tury się dokończą.", "Paused. Open turns will finish.").into());
                }
            }
            Event::StopRole { role } => self.stop_session(&role, now, &mut fx)?,
            Event::ResumeRole { role } => self.resume_session(&role, now)?,
            Event::Resume => {
                self.still_active()?;
                if self.state == RunState::Paused {
                    self.state = RunState::Running;
                    self.reason.clear();
                    for r in self.roles.values_mut() {
                        r.since_ms = now;
                        (r.watch.alive_ms, r.watch.idle_since) = (now, None);
                    }
                    self.wait_anew(now);
                    self.note(now, tr!("Wznowione.", "Resumed.").into());
                    for e in std::mem::take(&mut self.unsaved) {
                        self.save(e, &mut fx);
                    }
                }
            }
            Event::Stop => {
                self.still_active()?;
                if let Some(correction) = &mut self.correction {
                    correction.cancelled = true;
                    self.state = RunState::Paused;
                    self.halt_all(true, now, &mut fx);
                    self.closing = Some((tr!("Poprawka zakończona przez Ciebie.", "Correction ended by you.").into(), now));
                } else {
                    if self.jobs.iter().any(|j| !j.copies.is_empty()) {
                        self.note(now, tr!("Niesprawdzone zmiany zostały niezapisane w kopii kodu.", "Unchecked changes are still uncommitted in the code copy.").into());
                    }
                    self.end(RunState::Stopped, tr!("Zatrzymane przez Ciebie.", "Stopped by you.").into(), now);
                }
            }
            Event::Apply { def, end_at_ms } => self.apply(*def, end_at_ms, now)?,
        }
        if self.active() {
            self.advance(now, &mut fx);
        }
        // In the owner's own session a turn is broken off only when they stop it.
        let leaves_alone = |e: &Effect| match e {
            Effect::Close { slug } => self.borrowed.contains(slug),
            Effect::Interrupt { slug } => self.borrowed.contains(slug) && !self.role_of(slug).is_some_and(|id| self.stands_by(id)),
            _ => false,
        };
        fx.retain(|e| !leaves_alone(e));
        for e in &fx {
            if let Effect::Close { slug } = e {
                self.session_closed(slug, now);
            }
        }
        self.sum_up(now, &mut fx);
        if was_active && !self.active() && self.def.is_swarm() {
            fx.push(Effect::Sweep);
        }
        self.write_log(now, &fx);
        // Whatever an agent, a file name or a test wrote into it: in a terminal it stays a text.
        for e in &mut fx {
            if let Effect::Send { text, .. } | Effect::Say { text, .. } | Effect::Tell { text, .. } = e {
                *text = prompt::plain(text);
            }
        }
        Ok(fx)
    }

    // ── Sessions ────────────────────────────────────────────────────────────

    fn sent(&mut self, id: &str, busy: bool, now: i64, fx: &mut Vec<Effect>) {
        self.halt_late(id, now, fx);
        let seq = self.msgs;
        let Some(r) = self.roles.get_mut(id).filter(|r| r.phase == Phase::Sending) else { return };
        if r.handing.is_some() {
            (r.phase, r.handing) = (Phase::Handing, Some(Handing::Writing(now)));
        } else {
            r.phase = Phase::Working;
            r.notes.clear();
        }
        (r.since_ms, r.refused, r.waits) = (now, None, false);
        (r.read, r.turn_seq) = (r.reading.take().unwrap_or(0).max(r.read), seq);
        let w = &mut r.watch;
        (w.alive_ms, w.busy, w.idle_since, w.errors, w.refused_ms) = (now, busy, None, 0, None);
        if let Some(job) = r.job {
            self.told(job);
            if let Some(j) = self.job_mut(job) {
                j.woken = None;
            }
        }
    }

    fn tick(&mut self, turns: &BTreeMap<String, Turn>, now: i64, fx: &mut Vec<Effect>) {
        let swarm = self.def.is_swarm();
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
                let asked = swarm && r.turn != TurnState::Approval && turn.state == TurnState::Approval && r.phase == Phase::Opening;
                r.turn = match turn.state {
                    // With a case of its own it does what it should, whoever woke it.
                    TurnState::Woke if r.phase != Phase::Idle => TurnState::Working,
                    // The limit of an earlier turn: a new prompt can go in.
                    TurnState::Limit if r.phase == Phase::Opening => TurnState::Idle,
                    state => state,
                };
                if asked {
                    let who = self.role_name(&id);
                    let text = tr!(
                        format!("Sesja „{who}” czeka na Ciebie. Otwórz ją w roju i odpowiedz na pytanie programu."),
                        format!("The session \"{who}\" is waiting for you. Open it in the swarm and answer the program's question.")
                    );
                    fx.push(Effect::notify(What::Approval, &self.name, text));
                }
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
        let swarm = self.def.is_swarm();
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
                TurnState::Approval if swarm => r.since_ms = now,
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
                    if busy && (self.rest_for_answer(id, now) || self.rest(id, now)) {
                        return;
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
            self.shows_posts(id);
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
        if self.rest_closed(id, now) {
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
        let (text, job) = (prompt::job_prompt(self, &role, job), job.id);
        if role.leader {
            self.telling(job);
        }
        self.name_results(id);
        self.shows_posts(id);
        self.paste(id, text, now, fx);
    }

    /// The prompt on its way has all posts for the session in it.
    fn shows_posts(&mut self, id: &str) {
        let upto = self.unread(id).last().map(|m| m.seq);
        if let Some(r) = self.roles.get_mut(id) {
            r.reading = upto;
        }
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
        let still_out = self.still_out(id).or_else(|| self.wrong_pick(id, report.pick));
        let r = self.roles.get_mut(id).filter(|r| r.heard());
        let r = r.ok_or_else(|| tr!("Ta sesja nie ma teraz sprawy do oddania.", "This session has nothing to hand in right now.").to_string())?;
        // Taken or not: its turn has run, also when it was too short to be seen.
        (r.watch.busy, r.watch.idle_since) = (true, None);
        if r.report.is_some() {
            return Err(tr!("Wynik tej sprawy jest już oddany. Zakończ turę.", "The result of this case is already in. End your turn.").into());
        }
        let report = report.tidy();
        // Guessing the way on from an unknown word could pass a refused fix off as a good one.
        if report.question.is_none() && !r.results.contains(&report.result) {
            let (result, allowed) = (&report.result, r.results.join(", "));
            return Err(tr!(format!("Wynik „{result}” nie pasuje. Dozwolone: {allowed}."), format!("The result \"{result}\" does not fit. Allowed: {allowed}.")));
        }
        if let Some(why) = still_out.filter(|_| report.question.is_none()) {
            return Err(why);
        }
        r.report = Some(report);
        // Calling a tool means the turn goes on: the case moves when it has ended.
        r.turn = TurnState::Working;
        Ok(())
    }

    fn finish(&mut self, id: &str, mut report: Report, now: i64, fx: &mut Vec<Effect>) {
        if let Some(ask) = report.question.take() {
            let listens = self.roles.get(id).is_some_and(|r| r.slug.is_some() && r.turn == TurnState::Idle);
            let decides = self.def.stuck == Stuck::Zdecyduj && self.closing.is_none() && listens && !self.stands_by(id);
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
        let question = self.question(case, id, slug, text.clone(), options, now);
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

    fn question(&mut self, job: u32, id: &str, slug: Option<String>, text: String, options: Vec<String>, now: i64) -> u32 {
        self.ids += 1;
        let question = self.ids;
        self.questions.push(Question { id: question, job, role: id.into(), slug, text: text.clone(), options, asked_ms: now, owner_answer_seq: None, answer: None });
        self.say(now, BusKind::Question, Some(id), None, text).question = Some(question);
        question
    }

    // ── The owner ───────────────────────────────────────────────────────────

    fn still_active(&self) -> Result<(), String> {
        if self.active() {
            Ok(())
        } else if self.def.is_swarm() {
            Err(tr!("Ten rój już się skończył.", "This swarm has already ended.").into())
        } else {
            Err(tr!("Ten workflow już się skończył.", "This workflow has already ended.").into())
        }
    }

    fn answer(&mut self, question: u32, text: &str, now: i64) -> Result<(), String> {
        self.still_active()?;
        let text = clip(text, MAX_TEXT);
        if text.is_empty() {
            return Err(tr!("Odpowiedź jest pusta.", "The answer is empty.").into());
        }
        if self.closing.is_some() {
            return Err(if self.def.is_swarm() {
                tr!("Ten rój właśnie się kończy.", "This swarm is just ending.")
            } else {
                tr!("Ten workflow właśnie się kończy.", "This workflow is just ending.")
            }
            .into());
        }
        let q = self.questions.iter_mut().find(|q| q.id == question);
        let q = q.ok_or_else(|| tr!("Nie ma takiego pytania.", "There is no such question.").to_string())?;
        if q.answer.is_some() {
            return Err(tr!("Na to pytanie już jest odpowiedź.", "This question has already been answered.").into());
        }
        let (job, role, switch_allowed) = (
            q.job,
            q.role.clone(),
            q.options.iter().any(|o| o == &text)
                || q.text.contains("nie jest zainstalowany")
                || q.text.contains("is not installed"),
        );
        let about_tests = self.may_run(question, &text)?;
        let switched = if !about_tests && switch_allowed {
            chosen_agent(&text).inspect(|agent| self.switch_role_agent(&role, agent))
        } else {
            None
        };
        let event = self.say(now, BusKind::Answer, None, Some(&role), text.clone());
        event.question = Some(question);
        let seq = event.seq;
        if let Some(q) = self.questions.iter_mut().find(|q| q.id == question) {
            q.answer = Some(text.clone());
            q.owner_answer_seq = Some(seq);
        }
        if switched.is_some() {
            // One click switches the missing role and revives every part blocked on the same missing agent.
            let target_base = base(&role).to_string();
            let siblings: Vec<(u32, u32)> = self
                .questions
                .iter()
                .filter(|other| {
                    other.id != question
                        && other.answer.is_none()
                        && base(&other.role) == target_base
                        && (other.text.contains("nie jest zainstalowany") || other.text.contains("is not installed"))
                })
                .map(|other| (other.id, other.job))
                .collect();
            for (other_id, other_job) in siblings {
                if let Some(other) = self.questions.iter_mut().find(|q| q.id == other_id) {
                    other.answer = Some(text.clone());
                    other.owner_answer_seq = Some(seq);
                }
                self.revive(other_job);
            }
        }
        if about_tests { self.wake() } else { self.revive(job) }
        Ok(())
    }

    /// Replaces the missing agent on `role`'s base definition with an installed one chosen by the owner.
    fn switch_role_agent(&mut self, role: &str, agent: &str) {
        let target = base(role).to_string();
        if let Some(def_role) = self.def.roles.iter_mut().find(|r| r.id == target) {
            def_role.agent = agent.into();
            def_role.account = None;
            def_role.model = None;
            def_role.effort = None;
        }
        for (id, r) in &mut self.roles {
            if base(id) == target {
                r.seat = 0;
                r.account.clear();
            }
        }
    }

    /// The owner has said something: a run that waited for it goes on.
    fn wake(&mut self) {
        if self.state == RunState::Waiting {
            self.state = RunState::Running;
            self.reason.clear();
            self.stuck_rounds = 0;
        }
    }

    /// A case set aside goes on once its changes are off the copy and every question has an answer.
    fn revive(&mut self, case: u32) {
        let answered = |q: &u32| self.questions.iter().any(|x| x.id == *q && x.answer.is_some());
        let Some(j) = self.jobs.iter_mut().find(|j| j.id == case) else { return };
        let away = j.part.is_some() || j.copies.is_empty();
        if j.state != JobState::Aside || !away || j.asked.is_empty() || !j.asked.iter().all(answered) {
            return;
        }
        let earlier = std::mem::take(&mut j.earlier);
        if j.branches.is_empty() {
            j.branches = earlier;
        }
        let Some(j) = self.jobs.iter().find(|j| j.id == case) else { return };
        let writes = |id: &String| self.def.role(id).is_some_and(|r| r.access == Access::Zmienia);
        let asker = self.questions.iter().find(|q| Some(&q.id) == j.asked.first()).map(|q| base(&q.role).to_string());
        let asker = asker.filter(|r| self.def.role(r).is_some()).unwrap_or_else(|| self.def.start[0].clone());
        // A part has its changes still in its own copy.
        let begun = j.part.is_some() && !j.copies.is_empty();
        // Its changes are on a branch: only a session that may change files can bring them back.
        let must_revisit = self.def.is_swarm() && j.part.is_some() && self.questions.iter().any(|q| j.asked.contains(&q.id) && q.owner_answer_seq.is_some());
        let writer = j.visited.iter().rev().find(|r| writes(r)).filter(|_| (must_revisit || !j.branches.is_empty()) && !writes(&asker));
        let (role, item, round) = (writer.cloned().unwrap_or(asker), j.item, self.round);
        if let Some(j) = self.job_mut(case) {
            (j.state, j.round, j.role, j.reopened, j.brief, j.rested) = (JobState::Queued, round, role, 0, begun.then(String::new), None);
            (j.alarms, j.posts, j.woken) = (0, 0, None);
            j.tries.clear();
        }
        if let Some(i) = self.items.iter_mut().find(|i| Some(i.id) == item) {
            i.state = ItemState::New;
        }
        self.wake();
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
        // Words for "Naprawia" are for all its sessions, also the ones to come.
        for (id, r) in self.roles.iter_mut().filter(|(id, _)| role.is_none_or(|r| r == id.as_str() || r == base(id))) {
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
            let place = |id: &String| self.def.roles.iter().position(|r| r.id == base(id));
            later.sort_by_key(place);
            let names = later.iter().filter(|id| place(id).is_some()).map(|id| self.role_name(id)).collect::<Vec<_>>().join(", ");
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
        self.keeps_choice(&def)?;
        for new in &def.roles {
            let copy = copy_of(self.git, &new.copy);
            self.copies.entry(copy.to_string()).or_default();
            let old = self.def.role(&new.id);
            let same = old.is_some_and(|o| o.seats() == new.seats() && o.copy == new.copy && o.session == new.session);
            self.roles.entry(new.id.clone()).or_insert_with(|| RoleRun::new(copy));
            for r in self.roles.iter_mut().filter(|(id, _)| base(id) == new.id).map(|(_, r)| r) {
                r.renew |= !same;
            }
        }
        (self.hash, self.name, self.end_at_ms) = (def.hash(), def.name.clone(), end_at_ms);
        self.def = def;
        // Not told anything yet and not part of it any more: the case goes to someone else.
        let gone: Vec<String> = self.roles.iter().filter(|(id, r)| r.phase == Phase::Opening && self.def.role(id).is_none()).map(|(id, _)| id.clone()).collect();
        for id in gone {
            self.take_back(&id);
        }
        self.note(
            now,
            if self.def.is_swarm() {
                tr!("Nowa wersja roju działa od następnego kroku.", "The new version of the swarm counts from the next step.")
            } else {
                tr!("Nowa wersja workflow działa od następnego kroku.", "The new version of the workflow counts from the next step.")
            }
            .into(),
        );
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
            self.jobs.iter().filter(|j| matches!(j.state, JobState::Queued | JobState::Waiting) && self.def.role(&j.role).is_none()).map(|j| (j.id, j.role.clone())).collect();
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
    pub fn case_of(&self, job: u32) -> u32 {
        self.jobs.iter().find(|j| j.id == job).and_then(|j| j.parent).unwrap_or(job)
    }

    fn parts_at_work(&self, case: u32) -> bool {
        self.jobs.iter().any(|j| j.parent == Some(case) && matches!(j.state, JobState::Queued | JobState::Active | JobState::Waiting))
    }

    fn add_job(&mut self, role: &str, item: Option<u32>, from: Vec<Handover>) -> &mut Job {
        self.ids += 1;
        self.jobs.push(Job { item, from, ..Job::new(self.ids, role, self.round) });
        let last = self.jobs.len() - 1;
        &mut self.jobs[last]
    }

    /// The case goes on in one more direction, as a case of its own.
    fn fork(&mut self, case: u32, to: &str, from: Vec<Handover>) {
        let Some((item, visited, files)) = self.jobs.iter().find(|j| j.id == case).map(|j| (j.item, j.visited.clone(), j.files.clone())) else { return };
        let j = self.add_job(to, item, from);
        (j.visited, j.files) = (visited, files);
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
        let job = self.choose(job, id, report.pick, now).unwrap_or(job);
        if let Some(whole_copy) = self.jobs.iter().find(|j| j.id == job).and_then(|j| j.whole_copy.clone()) {
            let hand = Handover { role: id.into(), result: report.result.clone(), text: report.summary.clone(), items: report.items.clone().unwrap_or_default() };
            let ok = report.result == "ok";
            self.count_check(job, id, !ok);
            self.done(job);
            if ok {
                let more = self.jobs.iter().any(|j| j.whole_copy.as_deref() == Some(whole_copy.as_str()) && j.state != JobState::Done);
                let accepted = !more
                    && self.copies.get_mut(&whole_copy).is_some_and(|c| {
                        if c.whole_pending {
                            return false;
                        }
                        c.whole_checked = true;
                        c.whole_repairs = 0;
                        true
                    });
                if accepted {
                    let who = self.role_name(id);
                    self.note(now, tr!(
                        format!("„{who}” sprawdził całość bez uwag."),
                        format!("\"{who}\" checked the whole with no issues.")
                    ));
                }
            } else {
                if let Some(c) = self.copies.get_mut(&whole_copy) {
                    c.whole_checked = false;
                }
                self.repair_whole(&whole_copy, id, hand, now, fx);
            }
            return;
        }
        let links: Vec<Link> = self.def.links.iter().filter(|l| l.from == base(id) && l.on == report.result).cloned().collect();
        let (back, mut forward): (Vec<Link>, Vec<Link>) = links.into_iter().partition(|l| self.def.is_back(l));
        let Some(item) = self.jobs.iter().find(|j| j.id == job).map(|j| j.item) else { return };
        let case = self.case_of(job);
        if self.part_of(case).is_some() {
            // `afterJoin` roles run once on the joined copy after all parts are joined, never per part.
            forward.retain(|l| self.def.role(&l.to).is_none_or(|r| !r.after_join));
        }
        if self.def.role(id).is_some_and(|r| r.access == Access::Zmienia) {
            if let Some(j) = self.job_mut(case) {
                j.work.clone_from(&report.summary);
            }
            self.authored(case, id);
        }
        let hand = |items: Vec<ReportItem>| Handover { role: id.into(), result: report.result.clone(), text: report.summary.clone(), items };
        let given = report.items.clone().unwrap_or_default();

        // Agents add a list without new cases also next to work they have done. It says "nothing
        // new" only where nobody who changes files has had the case: work goes on to be checked.
        let writes = |r: &String| self.def.role(r).is_some_and(|r| r.access == Access::Zmienia);
        let worked = self.jobs.iter().any(|j| j.id == case && j.visited.iter().any(writes));
        // A part goes on as it is: a list must not carry its changes past the one who checks them.
        // Whoever divides the work gives it away as tasks, where the limits of the card count.
        let leads = self.def.role(id).is_some_and(|r| r.leader);
        let lists = item.is_none() && report.items.is_some() && self.part_of(case).is_none() && !leads;
        let new = if lists { self.take_items(id, given.clone(), now) } else { vec![] };

        if lists && !(new.is_empty() && worked) {
            if new.is_empty() {
                self.nothing_new = true;
                self.note(now, tr!(format!("„{}”: nic nowego.", self.role_name(id)), format!("\"{}\": nothing new.", self.role_name(id))));
                return self.step(job, Step { from: hand(vec![]), back: false, next: vec![] }, now, fx);
            }
            let titles: Vec<String> = new.iter().map(|(_, i)| i.title.clone()).collect();
            for l in back.iter().chain(&forward) {
                self.handed(now, id, None, l, &report, titles.clone());
            }
            let visited = self.jobs.iter().find(|j| j.id == case).map(|j| j.visited.clone()).unwrap_or_default();
            for (item, one) in &new {
                for to in self.targets(&forward) {
                    let j = self.add_job(&to, Some(*item), vec![hand(vec![one.clone()])]);
                    (j.visited, j.files) = (visited.clone(), one.files.clone());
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

        let part = self.part_of(job).map(|p| p.no);
        for l in back.iter().chain(&forward) {
            self.handed(now, id, part, l, &report, given.iter().map(|i| i.title.clone()).collect());
        }
        let sent_back = self.jobs.iter().find(|j| j.id == case).is_some_and(|j| {
            forward.iter().any(|l| j.visited.contains(&l.to) && self.def.role(&l.to).is_some_and(|r| r.access == Access::Zmienia))
        });
        self.count_check(job, id, sent_back || !back.is_empty());
        if let Some(j) = self.job_mut(case) {
            j.trouble = None;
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
        (j.asked, j.reopened, j.brief, j.rested) = (vec![], 0, None, None);
        (j.alarms, j.posts, j.woken) = (0, 0, None);
        let mut over = None;
        for (to, _) in next.iter().filter(|(to, _)| visited.contains(to)) {
            let tries = j.tries.entry(to.clone()).or_default();
            *tries += 1;
            if *tries > max {
                over = over.or(Some(to.clone()));
            }
        }
        let part = j.part.as_ref().map(|p| p.no);
        if let Some(to) = over {
            j.from = next.into_iter().find(|(role, _)| *role == to).map(|(_, from)| from).unwrap_or_default();
            let to = part.map_or(to.clone(), |no| on_part(&to, no));
            let (who, slug) = (self.role_name(&to), self.roles.get(&to).and_then(|r| r.slug.clone()));
            let times = plural(max.into(), tr!("raz", "time"), tr!("razy", "times"), tr!("razy", "times"));
            let text = tr!(
                format!("Sprawa wróciła już {max} {times} do „{who}” i dalej nie przechodzi."),
                format!("The case has gone back to \"{who}\" {max} {times} and still does not pass.")
            );
            return self.ask_owner(case, &to, slug, text, vec![], now, fx);
        }
        if let Some((to, from)) = self.meets_choice(case, &mut next) {
            return self.ready(case, to, from, &summary, fx);
        }
        if held && part.is_none() {
            // A part starts from what is saved: these changes are committed first.
            let (apart, rest): (Vec<_>, Vec<_>) = next.into_iter().partition(|(to, _)| self.for_each(to));
            for (to, from) in apart {
                self.fork(case, &to, from);
            }
            next = rest;
        }
        if (held || part.is_some()) && next.len() > 1 {
            // They all look at the same uncommitted changes, so the case stays one.
            if let Some(j) = self.job_mut(case) {
                j.state = JobState::Split;
            }
            for (to, from) in next {
                self.add_job(&to, item, from).parent = Some(case);
            }
            return;
        }
        let Some(j) = self.job_mut(case) else { return };
        let mut next = next.into_iter();
        let Some((to, from)) = next.next() else { return self.close(case, &summary, fx) };
        let owner = to.clone();
        (j.role, j.from, j.state) = (to, from.clone(), JobState::Queued);
        if visited.contains(&owner) {
            self.sent_back(case, &owner, &from);
        }
        for (to, from) in next {
            self.fork(case, &to, from);
        }
    }

    /// Every case that comes to this session gets a copy of its own.
    fn for_each(&self, role: &str) -> bool {
        self.git && self.def.role(role).is_some_and(|r| r.for_each)
    }

    /// Every plain link, and of the links that share the work the one with the least to do.
    fn targets(&self, links: &[Link]) -> Vec<String> {
        let mut out: Vec<String> = links.iter().filter(|l| !l.split).map(|l| l.to.clone()).collect();
        let load = |role: &str| self.jobs.iter().filter(|j| j.role == role && matches!(j.state, JobState::Queued | JobState::Active)).count();
        let stands = |role: &str| self.roles.get(role).is_some_and(|r| r.stopped);
        if let Some(l) = links.iter().filter(|l| l.split).min_by_key(|l| (stands(&l.to), load(&l.to))) {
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
                owner: false,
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
        let Some(j) = self.job_mut(job) else { return };
        j.outcome = clip(summary, MAX_MSG);
        let (copies, item, work) = (j.copies.clone(), j.item, j.work.clone());
        if git && !copies.is_empty() {
            let message = if self.def.is_swarm() {
                self.swarm_commit_message(job, false)
            } else {
                self.commit_message(item, if work.is_empty() { summary } else { &work })
            };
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
        self.saved_all(job);
    }

    /// Nothing of the case is unsaved any more. A part with commits still has to be joined.
    fn saved_all(&mut self, job: u32) {
        if let Some(j) = self.job_mut(job).filter(|j| j.awaits_choice()) {
            j.state = JobState::Waiting;
            return;
        }
        let part = self.jobs.iter().find(|j| j.id == job).and_then(|j| j.part.as_ref());
        let joins = part.is_some_and(|p| p.commit.is_none() && self.copies.get(&p.copy).is_some_and(|c| c.commits > 0));
        match self.job_mut(job).filter(|_| joins) {
            Some(j) => j.state = JobState::Merging,
            None => self.done(job),
        }
    }

    fn swarm_commit_message(&self, job: u32, join: bool) -> String {
        let no = self.part_of(job).map_or(job, |p| p.no);
        let title = if join {
            tr!(format!("Scal zmiany części {no}"), format!("Join changes for part {no}"))
        } else {
            tr!(format!("Zapisz zmiany części {no}"), format!("Save changes for part {no}"))
        };
        format!("{title}\n\nDesk: {}/{job}", self.id)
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
        self.part_over(job);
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
        let (state, item, left, apart) = (j.state, j.item, !j.copies.is_empty(), j.part.is_some());
        if state != JobState::Saving {
            return;
        }
        if let Some(commit) = commit {
            let swarm = self.def.is_swarm();
            if let Some(c) = self.copies.get_mut(copy) {
                c.commits += 1;
                c.untested |= swarm && !apart;
            }
            // The commit of a part counts once it is joined.
            if !apart {
                self.round_commits += 1;
                if let Some(i) = self.items.iter_mut().find(|i| Some(i.id) == item) {
                    i.commit = Some(commit);
                }
            }
        }
        if !left {
            self.saved_all(job);
        }
    }

    // ── Order, rounds and the end ───────────────────────────────────────────

    fn advance(&mut self, now: i64, fx: &mut Vec<Effect>) {
        self.end_hour(now);
        if let Some((reason, since)) = self.closing.clone() {
            return self.wind_down(reason, since, now, fx);
        }
        self.drop_removed(now, fx);
        self.clear_parts(fx);
        if self.state != RunState::Running {
            return;
        }
        self.join_parts(fx);
        let first = self.round == 0;
        if first {
            self.begin_round(now);
        }
        self.line_up();
        self.gather(now);
        self.wake_mentioned();
        self.sound_alarm(now, fx);
        self.deliver(now, fx);
        self.end_sleep();
        if !first && !self.moves() {
            if self.waits_for_stopped(now) {
                return;
            }
            // Whoever waits for results hears them once the tests have had their say.
            if self.prove(now) {
                return;
            }
            if self.review_whole(now) {
                self.assign(now, fx);
                return;
            }
            if !self.wake_leader() {
                self.close_round(now);
            }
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
        let cancelled = self.correction.as_ref().is_some_and(|c| c.cancelled);
        if cancelled && self.roles.values().any(|r| r.slug.is_some()
            && matches!(r.turn, TurnState::Working | TurnState::Approval | TurnState::Woke))
        {
            if now - since >= LAST_TURN_MS {
                self.end(RunState::Stopped, reason, now);
            }
            return;
        }
        // Saving failed and nobody is here to help: the files stay where they are.
        for e in std::mem::take(&mut self.unsaved) {
            let Some((job, copy)) = e.held().map(|(job, copy)| (job, copy.to_string())) else { continue };
            self.release(job, &copy);
            if self.jobs.iter().any(|j| j.id == job && j.state == JobState::Merging) {
                self.leave_apart(job, now);
            }
        }
        let waits = |j: &&Job| matches!(j.state, JobState::Queued | JobState::Waiting | JobState::Split) || j.part.is_some() && j.state == JobState::Aside;
        let unchecked: Vec<u32> = self.jobs.iter().filter(waits).filter(|j| !j.copies.is_empty()).map(|j| j.id).collect();
        for job in unchecked {
            self.set_aside(job, fx);
        }
        // What has been checked is still joined and proven.
        self.join_parts(fx);
        if !self.saving.is_empty() || self.jobs.iter().any(|j| !j.copies.is_empty()) {
            return;
        }
        if cancelled {
            self.end(RunState::Stopped, reason, now);
            return;
        }
        let merging: Vec<u32> = self.jobs.iter().filter(|j| j.state == JobState::Merging).map(|j| j.id).collect();
        // They can only wait for the tests, which may hang.
        if (!merging.is_empty() || self.prove(now)) && now - since < LAST_TESTS_MS {
            return;
        }
        for job in self.unjoined() {
            self.leave_apart(job, now);
        }
        self.clear_parts(fx);
        self.end(RunState::Done, reason, now);
    }

    fn case_title(&self, item: Option<u32>) -> String {
        self.item(item).map_or_else(|| tr!(format!("Runda {}", self.round), format!("Round {}", self.round)), |i| i.title.clone())
    }

    /// Puts the case's uncommitted changes on a branch of their own, so the copy is clean again.
    fn set_aside(&mut self, job: u32, fx: &mut Vec<Effect>) {
        let Some(j) = self.jobs.iter().find(|j| j.id == job) else { return };
        // Nobody else needs the copy of a part: while the run goes on they can wait there.
        let stay = j.part.is_some() && self.closing.is_none();
        let (copies, item) = (if stay { vec![] } else { j.copies.clone() }, j.item);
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

    fn end(&mut self, state: RunState, mut reason: String, now: i64) {
        if let Some(note) = self.proof_note().filter(|_| state == RunState::Done) {
            reason = if self.def.tests.is_empty() { format!("{reason} {note}") } else { note.into() };
        }
        self.state = state;
        self.reason = reason.clone();
        self.ended_ms = Some(now);
        for r in self.roles.values_mut() {
            r.leave(now);
            (r.wake_ms, r.stopped) = (None, false);
        }
        self.note(now, reason);
    }

    fn begin_round(&mut self, now: i64) {
        self.round += 1;
        (self.round_commits, self.returned, self.nothing_new) = (0, false, false);
        let returns = std::mem::take(&mut self.returns);
        let round = self.round;
        self.say(now, BusKind::Round, None, None, tr!(format!("Runda {round}"), format!("Round {round}")));
        if round == 1 && !self.def.tasks.is_empty() {
            // Divided on the card already: whoever leads gets the results.
            let leader = self.def.leader().map(|l| l.id.clone());
            let boss = leader.map(|id| {
                let j = self.add_job(&id, None, vec![]);
                (j.state, j.rested) = (JobState::Waiting, Some(String::new()));
                j.id
            });
            return self.hand_out(boss, "", self.def.tasks.clone(), now);
        }
        for id in self.def.start.clone() {
            self.add_job(&id, None, returns.clone());
        }
    }

    fn close_round(&mut self, now: i64) {
        // Where one session hands out the work, it also says when there is enough of it.
        let led = self.def.leader().is_some();
        let goes_back = self.def.links.iter().any(|l| self.def.is_back(l));
        let aside = |j: &&Job| j.state == JobState::Aside && j.round == self.round;
        let case_stuck = self.jobs.iter().any(|j| aside(&j));
        let start_stuck = self.jobs.iter().filter(aside).any(|j| j.item.is_none() && self.def.start.contains(&j.role));
        let again = !led && (self.returned || ((self.nothing_new || case_stuck) && goes_back));
        let in_vain = case_stuck && !self.returned && self.round_commits == 0;
        let waits = if again {
            (start_stuck && !self.returned) || (in_vain && self.stuck_rounds + 1 >= STUCK_ROUNDS)
        } else {
            self.jobs.iter().any(|j| j.state == JobState::Aside)
        };
        // Without lists of items the only sign of work is a commit.
        let lists = !self.items.is_empty() || self.nothing_new;
        let empty = if lists { !self.items.iter().any(|i| i.round == self.round) } else { self.round_commits == 0 };
        let empty_rounds = if empty { self.empty_rounds + 1 } else { 0 };
        let limits = &self.def.end;
        let last = !again || limits.rounds.is_some_and(|n| self.round >= n) || limits.empty_rounds.is_some_and(|n| empty_rounds >= n);
        // Nothing is built on joined work that does not pass its tests. Tests that wait for a
        // yes hold only the end: another round may still change what they are about.
        let red = self.unproven() == Some(TestState::Failed) && self.jobs.iter().any(|j| j.state == JobState::Aside);
        if waits || red || last && self.asks_to_run(None).is_some() {
            self.state = RunState::Waiting;
            self.reason = tr!("Czeka na Twoją odpowiedź.", "Waiting for your answer.").into();
            return self.note(now, self.reason.clone());
        }
        self.stuck_rounds = if in_vain { self.stuck_rounds + 1 } else { 0 };
        self.empty_rounds = empty_rounds;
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

    /// Sessions that slept until a limit is back and have nothing left to wait for: the case
    /// went another way.
    fn end_sleep(&mut self) {
        let wanted: BTreeSet<String> = self.jobs.iter().filter(|j| j.state == JobState::Queued).map(|j| self.worker(j)).collect();
        for (id, r) in &mut self.roles {
            r.wake_ms = r.wake_ms.filter(|_| wanted.contains(id));
        }
    }

    /// Gives waiting cases to free sessions.
    fn assign(&mut self, now: i64, fx: &mut Vec<Effect>) {
        let mut queue: Vec<u32> = self.jobs.iter().filter(|j| j.state == JobState::Queued).map(|j| j.id).collect();
        // A case with changes in a copy goes first: the others wait for that copy.
        let holds = |id: u32| self.jobs.iter().any(|j| j.id == self.case_of(id) && !j.copies.is_empty());
        queue.sort_by_key(|id| (!holds(*id), *id));
        for id in &queue {
            self.give(*id, now, fx);
        }
        // Cases waiting for each other's copy would wait forever: the newest steps back.
        let at_rest = self.roles.values().all(|r| r.job.is_none()) && self.saving.is_empty() && !self.jobs.iter().any(|j| j.state == JobState::Saving);
        if at_rest
            && queue.iter().all(|id| self.held(*id))
            && let Some(id) = queue.iter().filter(|id| self.jobs.iter().any(|j| j.id == self.case_of(**id) && !j.copies.is_empty())).max().copied()
            && let Some(role) = self.jobs.iter().find(|j| j.id == id).map(|j| self.worker(j))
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
        self.held_by(id).is_some()
    }

    fn held_by(&self, id: u32) -> Option<u32> {
        let case = self.case_of(id);
        let j = self.jobs.iter().find(|j| j.id == id)?;
        // A new part starts from what is saved in the joined copy.
        let from = self.def.role(&j.role).filter(|_| self.becomes_part(id)).map(|r| &r.copy);
        let own = self.part_of(id).map(|p| &p.copy);
        let copy = from.or(own).or_else(|| self.roles.get(&j.role).map(|r| &r.copy)).and_then(|name| self.copies.get(name));
        copy.and_then(|c| c.held_by).filter(|h| *h != case || from.is_some())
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

    /// Another session may work: both here and on the whole computer.
    fn has_place(&self) -> bool {
        let busy = self.busy();
        busy < usize::from(self.def.max_sessions) && busy + self.others < usize::from(MAX_SESSIONS)
    }

    /// Sessions at work right now.
    pub fn busy(&self) -> usize {
        self.roles.values().filter(|r| r.job.is_some()).count()
    }

    fn give(&mut self, id: u32, now: i64, fx: &mut Vec<Effect>) {
        if self.jobs.iter().any(|j| j.id == id && self.is_stopped(j)) {
            return;
        }
        let case = self.case_of(id);
        if self.becomes_part(id) {
            if self.held(id) || !self.has_place() {
                return;
            }
            self.spread(id);
            self.begin_part(id);
        }
        let Some((role, visits)) = self.jobs.iter().find(|j| j.id == id).map(|j| (self.worker(j), j.role.clone())) else { return };
        self.seat_on_part(&role, id);
        let apart = self.part_of(id).map(|p| p.copy.clone());
        let whole = self.jobs.iter().find(|j| j.id == id).and_then(|j| j.whole_copy.clone());
        let new_copy = apart.clone().or_else(|| whole.clone()).or_else(|| self.def.role(&role).map(|d| copy_of(self.git, &d.copy).to_string()));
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
        // Several may read one part (or the joined whole) at once; its author works alone.
        let reads = |id: &str| self.def.role(id).is_some_and(|r| r.access == Access::Czyta);
        let beside = |other: &String| (apart.is_some() || whole.is_some()) && reads(&role) && reads(other);
        let taken = self.roles.iter().any(|(other, o)| o.job.is_some() && o.copy == copy && !beside(other)) || self.testing(&copy);
        if taken || self.held(id) {
            return;
        }
        // Before the number of sessions: one that sleeps takes nobody's place.
        let Some(seat) = self.seat_for(&role, now) else { return };
        if !self.has_place() {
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
            j.visited.push(visits);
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
            let oldest = self.bus.iter().position(|m| !open(m) && !self.awaits_reader(m)).unwrap_or(0);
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
            mentions: vec![],
        });
        let last = self.bus.len() - 1;
        &mut self.bus[last]
    }

    fn note(&mut self, now: i64, text: String) {
        self.say(now, BusKind::Note, None, None, text);
    }

    fn handed(&mut self, now: i64, from: &str, part: Option<u32>, link: &Link, report: &Report, items: Vec<String>) {
        // Within a part the work stays with the sessions of that part.
        let to = part.filter(|_| !self.def.is_back(link)).map_or(link.to.clone(), |no| on_part(&link.to, no));
        let m = self.say(now, BusKind::Handover, Some(from), Some(&to), report.summary.clone());
        m.result = Some(report.result.clone());
        m.items = items;
    }
}

/// Label for a quick-pick option that switches a role to an installed agent (N-13).
fn switch_option(agent: &str) -> String {
    match agent {
        "claude" => tr!("Użyj Claude Code", "Use Claude Code").into(),
        "codex" => tr!("Użyj Codex", "Use Codex").into(),
        "gemini" => tr!("Użyj Gemini", "Use Gemini").into(),
        other => format!("{} {other}", tr!("Użyj", "Use")),
    }
}

/// Maps a quick-pick agent switch answer back to the canonical workflow agent id.
fn chosen_agent(text: &str) -> Option<&'static str> {
    match text.trim() {
        "Użyj Claude Code" | "Use Claude Code" | "claude" => Some("claude"),
        "Użyj Codex" | "Use Codex" | "codex" => Some("codex"),
        "Użyj Gemini" | "Use Gemini" | "gemini" => Some("gemini"),
        _ => None,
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
#[path = "run/borrowed.rs"]
mod borrowed;
#[cfg(test)]
#[path = "run/chaos.rs"]
mod chaos;
#[cfg(test)]
#[path = "run/leading.rs"]
mod leading;
#[cfg(test)]
#[path = "run/night.rs"]
mod night;
#[cfg(test)]
#[path = "run/posts.rs"]
mod posts;
#[cfg(test)]
#[path = "run/stopping.rs"]
mod stopping;
#[cfg(test)]
#[path = "run/swarm.rs"]
mod swarm;
#[cfg(test)]
#[path = "run/tests.rs"]
mod tests;
#[cfg(test)]
#[path = "run/trouble.rs"]
mod trouble;
#[cfg(test)]
#[path = "run/trying.rs"]
mod trying;
