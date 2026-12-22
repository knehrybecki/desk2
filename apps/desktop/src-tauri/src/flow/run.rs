//! One run of a workflow as a plain state machine: events in, effects out.
//! No clock, files or terminals here; `runner.rs` supplies those.
//!
//! A *case* (`Job`) is what travels between sessions. A round starts with one
//! case for every starting session. When a session answers with a list of items,
//! every new item becomes a case of its own. A case that comes back to a
//! starting session ends, and its changes are committed. When all cases of a
//! round have ended, the next round starts or the run ends.
use super::def::{Access, Definition, Link};
use super::prompt;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// How long open turns may finish after the hour of the end.
const LAST_TURN_MS: i64 = 10 * 60_000;
const MAX_BUS: usize = 500;
const MAX_TEXT: usize = 12_000;
const MAX_ITEMS: usize = 200;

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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Handover {
    pub role: String,
    pub result: String,
    pub text: String,
    pub items: Vec<ReportItem>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum JobState {
    Queued,
    Active,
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
    pub from: Vec<Handover>,
    /// Code copies with this case's uncommitted changes.
    pub copies: Vec<String>,
    /// Sessions the case has been to.
    pub visited: Vec<String>,
    /// Times the case went back over a link.
    pub tries: BTreeMap<String, u8>,
    /// Where its unfinished changes were put.
    pub branch: Option<String>,
    pub answer: Option<String>,
    pub decided: bool,
    pub reopened: u8,
}

impl Job {
    pub fn new(id: u32, role: &str, round: u32) -> Self {
        Self {
            id,
            role: role.into(),
            state: JobState::Queued,
            round,
            item: None,
            from: vec![],
            copies: vec![],
            visited: vec![],
            tries: BTreeMap::new(),
            branch: None,
            answer: None,
            decided: false,
            reopened: 0,
        }
    }

    /// Still on its way, or with files not saved yet.
    fn open(&self) -> bool {
        matches!(self.state, JobState::Queued | JobState::Active | JobState::Saving) || !self.copies.is_empty()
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
    #[serde(skip)]
    mark: u64,
    #[serde(skip)]
    report: Option<Report>,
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
            mark: 0,
            report: None,
        }
    }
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
    /// Goes up with every visible change (set by the runner).
    pub seq: u64,
    pub git: bool,
    msgs: u64,
    ids: u32,
    asides: u32,
    round_commits: u32,
    /// A case came back to a starting session in this round.
    returned: bool,
    /// A session looked and found nothing new.
    nothing_new: bool,
    /// What came back, for the next round's starting sessions.
    returns: Vec<Handover>,
    closing: Option<(String, i64)>,
}

pub enum Event {
    /// Sessions as they are now, by slug.
    Tick(BTreeMap<String, Turn>),
    Opened { role: String, slug: String, dir: String, branch: Option<String> },
    OpenFailed { role: String, error: String },
    Sent { role: String },
    SendFailed { role: String, error: String },
    Reported { role: String, report: Report },
    Saved { job: u32, copy: String, commit: Option<String> },
    SaveFailed { job: u32, copy: String, error: String },
    Answer { question: u32, text: String },
    Say { role: Option<String>, text: String },
    Pause,
    Resume,
    Stop,
    Apply { def: Box<Definition>, end_at_ms: Option<i64> },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Effect {
    Open { role: String },
    Send { role: String, slug: String, text: String },
    /// The owner's words, typed into a session as they are.
    Say { slug: String, text: String },
    Interrupt { slug: String },
    Commit { job: u32, copy: String, message: String },
    SetAside { job: u32, copy: String, branch: String, message: String },
    Notify { title: String, body: String },
}

/// Without git every session works in the project folder itself.
const PROJECT_COPY: &str = "projekt";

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
        let copy_of = |copy: &str| if git { copy.to_string() } else { PROJECT_COPY.to_string() };
        let roles: BTreeMap<_, _> = def.roles.iter().map(|r| (r.id.clone(), RoleRun::new(&copy_of(&r.copy)))).collect();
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
            seq: 0,
            git,
            msgs: 0,
            ids: 0,
            asides: 0,
            round_commits: 0,
            returned: false,
            nothing_new: false,
            returns: vec![],
            closing: None,
        }
    }

    pub fn active(&self) -> bool {
        !matches!(self.state, RunState::Done | RunState::Stopped)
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
                    r.slug = Some(slug);
                    r.turn = TurnState::Starting;
                    r.since_ms = now;
                    if let Some(c) = self.copies.get_mut(&r.copy) {
                        c.path = Some(dir);
                        c.branch = branch;
                    }
                }
            }
            Event::Sent { role } => {
                if let Some(r) = self.roles.get_mut(&role).filter(|r| r.phase == Phase::Sending) {
                    r.phase = Phase::Working;
                    r.since_ms = now;
                }
            }
            Event::Reported { role, report } => self.reported(&role, report)?,
            Event::Saved { job, copy, commit } => self.saved(job, &copy, commit),
            Event::OpenFailed { .. }
            | Event::SendFailed { .. }
            | Event::SaveFailed { .. }
            | Event::Answer { .. }
            | Event::Say { .. }
            | Event::Pause
            | Event::Resume
            | Event::Stop
            | Event::Apply { .. } => {}
        }
        if self.active() {
            self.advance(now, &mut fx);
        }
        Ok(fx)
    }

    // ── Sessions ────────────────────────────────────────────────────────────

    fn tick(&mut self, turns: &BTreeMap<String, Turn>, now: i64, fx: &mut Vec<Effect>) {
        let ids: Vec<String> = self.roles.keys().cloned().collect();
        for id in ids {
            let Some(r) = self.roles.get_mut(&id) else { continue };
            let Some(turn) = r.slug.as_ref().and_then(|s| turns.get(s)) else { continue };
            r.mark = turn.mark;
            r.turn = turn.state;
            self.watch(&id, now, fx);
        }
    }

    fn watch(&mut self, id: &str, now: i64, fx: &mut Vec<Effect>) {
        let Some(r) = self.roles.get_mut(id) else { return };
        match r.phase {
            Phase::Idle | Phase::Sending => {}
            Phase::Opening => {
                if r.turn == TurnState::Idle {
                    self.send(id, now, fx);
                }
            }
            Phase::Working | Phase::Approval => {
                r.phase = if r.turn == TurnState::Approval { Phase::Approval } else { Phase::Working };
                if r.turn == TurnState::Idle
                    && let Some(report) = r.report.take()
                {
                    self.finish(id, report, now, fx);
                }
            }
        }
    }

    fn send(&mut self, id: &str, now: i64, fx: &mut Vec<Effect>) {
        let Some(job) = self.roles.get(id).and_then(|r| r.job) else { return };
        let (Some(role), Some(job)) = (self.def.role(id), self.jobs.iter().find(|j| j.id == job)) else { return };
        let text = prompt::job_prompt(self, role, job);
        if let Some(r) = self.roles.get_mut(id)
            && let Some(slug) = r.slug.clone()
        {
            r.phase = Phase::Sending;
            r.since_ms = now;
            r.notes.clear();
            fx.push(Effect::Send { role: id.into(), slug, text });
        }
    }

    fn reported(&mut self, id: &str, report: Report) -> Result<(), String> {
        let r = self.roles.get_mut(id).filter(|r| r.job.is_some());
        let r = r.ok_or_else(|| tr!("Ta sesja nie ma teraz sprawy do oddania.", "This session has nothing to hand in right now.").to_string())?;
        r.report = Some(report);
        // Calling a tool means the turn goes on: the case moves when it has ended.
        r.turn = TurnState::Working;
        Ok(())
    }

    fn finish(&mut self, id: &str, mut report: Report, now: i64, fx: &mut Vec<Effect>) {
        report.summary = clip(&report.summary, MAX_TEXT);
        let Some(r) = self.roles.get_mut(id) else { return };
        let Some(job) = r.job.take() else { return };
        r.phase = Phase::Idle;
        r.since_ms = now;
        r.done += 1;
        self.route(job, id, report, now, fx);
    }

    // ── Cases ───────────────────────────────────────────────────────────────

    fn job_mut(&mut self, id: u32) -> Option<&mut Job> {
        self.jobs.iter_mut().find(|j| j.id == id)
    }

    fn add_job(&mut self, role: &str, item: Option<u32>, from: Vec<Handover>, visited: Vec<String>) -> u32 {
        self.ids += 1;
        let job = Job { item, from, visited, ..Job::new(self.ids, role, self.round) };
        self.jobs.push(job);
        self.ids
    }

    /// Hands the result of `id` on along its links.
    fn route(&mut self, job: u32, id: &str, report: Report, now: i64, fx: &mut Vec<Effect>) {
        let links: Vec<Link> = self.def.links.iter().filter(|l| l.from == id && l.on == report.result).cloned().collect();
        let (back, forward): (Vec<Link>, Vec<Link>) = links.into_iter().partition(|l| self.def.start.contains(&l.to));
        let Some((item, visited)) = self.jobs.iter().find(|j| j.id == job).map(|j| (j.item, j.visited.clone())) else { return };
        let hand = |items: Vec<ReportItem>| Handover { role: id.into(), result: report.result.clone(), text: report.summary.clone(), items };
        let given = report.items.clone().unwrap_or_default();

        if item.is_none() && report.items.is_some() {
            let new = self.take_items(id, given, now);
            if new.is_empty() {
                self.nothing_new = true;
                self.note(now, tr!(format!("„{}”: nic nowego.", self.role_name(id)), format!("\"{}\": nothing new.", self.role_name(id))));
                self.close(job, &report.summary, fx);
                return;
            }
            let titles: Vec<String> = new.iter().map(|(_, i)| i.title.clone()).collect();
            for l in back.iter().chain(&forward) {
                self.handed(now, id, l, &report, titles.clone());
            }
            if !back.is_empty() {
                self.returned = true;
                self.returns.push(hand(new.iter().map(|(_, i)| i.clone()).collect()));
            }
            for (item, one) in &new {
                for to in self.targets(&forward) {
                    self.add_job(&to, Some(*item), vec![hand(vec![one.clone()])], visited.clone());
                }
                if forward.is_empty()
                    && let Some(i) = self.items.iter_mut().find(|i| i.id == *item)
                {
                    i.state = ItemState::Done;
                }
            }
            self.close(job, &report.summary, fx);
            return;
        }

        for l in back.iter().chain(&forward) {
            self.handed(now, id, l, &report, given.iter().map(|i| i.title.clone()).collect());
        }
        if !back.is_empty() {
            self.returned = true;
            self.returns.push(hand(given.clone()));
        }
        let targets = self.targets(&forward);
        let Some((first, rest)) = targets.split_first() else {
            self.close(job, &report.summary, fx);
            return;
        };
        for to in rest {
            self.add_job(to, item, vec![hand(given.clone())], visited.clone());
        }
        let from = vec![hand(given)];
        if let Some(j) = self.job_mut(job) {
            j.role.clone_from(first);
            j.from = from;
            j.answer = None;
            j.state = JobState::Queued;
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
        for item in given.into_iter().take(MAX_ITEMS) {
            let item = ReportItem { title: clip(&item.title, 200), detail: clip(&item.detail, MAX_TEXT) };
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
            let message = self.commit_message(item, summary);
            if let Some(j) = self.job_mut(job) {
                j.state = JobState::Saving;
            }
            for copy in copies {
                fx.push(Effect::Commit { job, copy, message: message.clone() });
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

    fn saved(&mut self, job: u32, copy: &str, commit: Option<String>) {
        self.release(job, copy);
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
        if self.closing.is_none() && self.end_at_ms.is_some_and(|t| now >= t) {
            let reason = tr!("Minęła godzina końca.", "The end time has passed.").to_string();
            self.note(now, reason.clone());
            self.closing = Some((reason, now));
        }
        if let Some((reason, since)) = self.closing.clone() {
            return self.wind_down(reason, since, now, fx);
        }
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

    /// Past the hour: open turns finish, nothing new starts.
    fn wind_down(&mut self, reason: String, since: i64, now: i64, fx: &mut Vec<Effect>) {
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
        let unchecked: Vec<u32> = self.jobs.iter().filter(|j| j.state == JobState::Queued && !j.copies.is_empty()).map(|j| j.id).collect();
        for job in unchecked {
            self.set_aside(job, now, fx);
        }
        if !self.jobs.iter().any(|j| !j.copies.is_empty()) {
            self.end(RunState::Done, reason, now);
        }
    }

    /// Puts the case's uncommitted changes on a branch of their own, so the copy is clean again.
    fn set_aside(&mut self, job: u32, now: i64, fx: &mut Vec<Effect>) {
        let Some(j) = self.jobs.iter().find(|j| j.id == job) else { return };
        let (copies, item) = (j.copies.clone(), j.item);
        let title = self.item(item).map_or_else(|| tr!(format!("Runda {}", self.round), format!("Round {}", self.round)), |i| i.title.clone());
        if let Some(j) = self.job_mut(job) {
            j.state = JobState::Aside;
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
            let branch = format!("wf/{}/odlozone-{}", self.id, self.asides);
            self.note(now, tr!(
                format!("Niesprawdzone zmiany do „{title}” są na gałęzi {branch}."),
                format!("Unchecked changes for \"{title}\" are on the branch {branch}.")
            ));
            if let Some(j) = self.job_mut(job) {
                j.branch = Some(branch.clone());
            }
            let message = tr!(format!("Odłożone: {}", clip(&title, 60)), format!("Set aside: {}", clip(&title, 60)));
            fx.push(Effect::SetAside { job, copy, branch, message });
        }
    }

    fn end(&mut self, state: RunState, reason: String, now: i64) {
        self.state = state;
        self.reason = reason.clone();
        self.ended_ms = Some(now);
        for r in self.roles.values_mut() {
            r.phase = Phase::Idle;
            r.job = None;
            r.report = None;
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
            self.add_job(&id, None, returns.clone(), vec![]);
        }
    }

    fn close_round(&mut self, now: i64) {
        let empty = if self.items.is_empty() { self.round_commits == 0 } else { !self.items.iter().any(|i| i.round == self.round) };
        self.empty_rounds = if empty { self.empty_rounds + 1 } else { 0 };
        let goes_back = self.def.links.iter().any(|l| self.def.start.contains(&l.to));
        if !self.returned && !(self.nothing_new && goes_back) {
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
        queue.sort_by_key(|id| (self.jobs.iter().find(|j| j.id == *id).is_none_or(|j| j.copies.is_empty()), *id));
        for id in &queue {
            self.give(*id, false, now, fx);
        }
        // Two cases holding each other's copy would wait forever: let the older one through.
        if let Some(first) = queue.first()
            && self.roles.values().all(|r| r.job.is_none())
            && !self.jobs.iter().any(|j| j.state != JobState::Queued && j.open())
        {
            self.give(*first, true, now, fx);
        }
    }

    fn give(&mut self, id: u32, ignore_holds: bool, now: i64, fx: &mut Vec<Effect>) {
        if self.roles.values().filter(|r| r.job.is_some()).count() >= usize::from(self.def.max_sessions) {
            return;
        }
        let Some(role) = self.jobs.iter().find(|j| j.id == id).map(|j| j.role.clone()) else { return };
        let Some(r) = self.roles.get(&role) else { return };
        // Mid-turn (the owner may be writing there): wait until it ends.
        if r.job.is_some() || (r.slug.is_some() && r.turn != TurnState::Idle) {
            return;
        }
        let copy = r.copy.clone();
        let taken = self.roles.values().any(|o| o.job.is_some() && o.copy == copy);
        let held = self.copies.get(&copy).and_then(|c| c.held_by).is_some_and(|h| h != id);
        if taken || (held && !ignore_holds) {
            return;
        }
        let writes = self.def.role(&role).is_some_and(|r| r.access == Access::Zmienia);
        if let Some(j) = self.job_mut(id) {
            j.state = JobState::Active;
            j.visited.push(role.clone());
            if writes && !j.copies.contains(&copy) {
                j.copies.push(copy.clone());
            }
        }
        if writes && let Some(c) = self.copies.get_mut(&copy) {
            c.held_by = Some(id);
        }
        let Some(r) = self.roles.get_mut(&role) else { return };
        r.job = Some(id);
        r.report = None;
        r.since_ms = now;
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
            self.bus.remove(0);
        }
        self.bus.push(BusMsg {
            seq: self.msgs,
            at: now,
            kind,
            from: from.map(str::to_string),
            to: to.map(str::to_string),
            text,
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
#[path = "run/tests.rs"]
mod tests;
#[cfg(test)]
#[path = "run/trouble.rs"]
mod trouble;
