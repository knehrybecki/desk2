//! "Done for today": one silence until an hour of the morning. The phones, the notifications and sounds of this
//! computer and the calls of agents and bots all ask here whether it is on (`Silence`), and nobody else keeps an hour
//! of their own. What comes meanwhile waits in the list of the owner (`inbox.rs`). Only two things are said at once:
//! all work has stopped, and the computer is about to fall asleep. At the end comes one notice with the counts.
//!
//! What the night has brought stays for the page of the morning on Start (`Morning`), also after a restart.
//!
//! The quiet hours of the phones (`remote_delivery.rs`) and of the calls (`agent_calls.rs`) stay as they are beside it.

use crate::coffee::{self, Holder, Level};
use crate::remote_delivery::Note;
use crate::{AppCoffee, inbox, lock, owner_events, remote};
use chrono::{DateTime, Days, Local, LocalResult, NaiveDateTime, TimeDelta, TimeZone, Timelike};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, Runtime, State};

/// The silence has begun, has another hour, or is over.
pub const EVENT: &str = "evening://changed";
const HOURS: std::ops::RangeInclusive<u32> = 5..=9;
/// Allowed durations in minutes for shorter away modes (1h, 2h, 3h, 4h).
const DURATIONS_MIN: [u32; 4] = [60, 120, 180, 240];
/// Maximum recorded preflight default decisions per away period.
const MAX_AUTO_DECISIONS: usize = 30;
/// Said before the guard of `coffee.rs` lets the computer sleep.
const LOW_BATTERY: u8 = 20;
/// Between two steps nobody works for a moment.
const STILL_SECS: u64 = 60;
const LOOK_EVERY: Duration = Duration::from_secs(20);
/// Start shows the page of the morning for so long after the owner has first been at Desk.
const MORNING_SECS: u64 = 6 * 3600;
/// More than this in one night nobody reads.
const STEPS: usize = 200;

/// Whether nobody may disturb the owner now. All its copies are the same one.
#[derive(Clone, Debug, Default)]
pub struct Silence(Arc<AtomicU64>);

impl Silence {
    pub fn is_on(&self, now: u64) -> bool {
        now < self.0.load(Ordering::SeqCst)
    }
    /// In Unix seconds; 0 when it has never begun.
    pub fn ends(&self) -> u64 {
        self.0.load(Ordering::SeqCst)
    }
    /// `at` in Unix seconds; 0 ends it.
    pub fn until(&self, at: u64) {
        self.0.store(at, Ordering::SeqCst);
    }
}

/// Is the silence of "Done for today" on?
pub fn is_silent<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.try_state::<Evening>().is_some_and(|e| e.silence.is_on(remote::now()))
}

/// The one of this Desk, for those who are made before anybody can ask with the app at hand.
pub fn silence<R: Runtime>(app: &AppHandle<R>) -> Silence {
    app.try_state::<Evening>().map(|e| e.silence.clone()).unwrap_or_default()
}

/// Who has ended the silence.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum By<'a> {
    /// Its hour has come.
    Clock,
    /// The owner, in the window of Desk.
    Window,
    /// The owner, on this phone (its node).
    Phone(&'a str),
}

/// Length mode of "Done for today" / away silence.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AwayMode {
    Hour,
    Hours,
    #[default]
    Night,
}

/// Agreed to for one night: once `from` is used up, its sessions may go on at `to`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Move {
    from: String,
    to: String,
}

/// Reversible default decision recorded when the owner skips a preflight question before leaving.
/// Never represents a safety brake approval (`Send`, `Pay`, `Publish`, `Delete`, `ProjectRule`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoDecision {
    pub id: String,
    pub chat: String,
    pub name: String,
    pub agent: String,
    pub project: String,
    pub question: String,
    pub chosen: String,
    #[serde(default)]
    pub alternatives: Vec<String>,
    #[serde(default)]
    pub reversibility: String,
}

/// What Desk did by itself while it was silent. `name`, `agent` and `project`: of the session, as it was called then.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "is", rename_all = "camelCase")]
enum Step {
    /// The account `from` was used up, and the session went on at `to`.
    Moved { at: u64, chat: String, name: String, agent: String, project: String, from: String, to: String },
    /// Its failed tests on GitHub went back to the agent. `root` and `branch`: the place of `ci_return`.
    Tests {
        at: u64, chat: String, name: String, agent: String, project: String, root: String, branch: String, attempt: u32, tests: Vec<String>,
        /// How it is now, as in `ci_return::watch::View`. Only for the window.
        #[serde(default, skip_deserializing)]
        now: String,
    },
    /// Reversible default option taken by an agent for a skipped preflight question.
    AutoDecision {
        at: u64,
        id: String,
        chat: String,
        name: String,
        agent: String,
        project: String,
        question: String,
        chosen: String,
        #[serde(default)]
        alternatives: Vec<String>,
        #[serde(default)]
        reversibility: String,
    },
    /// What was said although it was silent: the battery, or that all work has stopped.
    Said { at: u64, battery: bool },
}

impl Step {
    fn chat(&mut self) -> Option<&mut String> {
        match self {
            Self::Moved { chat, .. } | Self::Tests { chat, .. } | Self::AutoDecision { chat, .. } => Some(chat),
            Self::Said { .. } => None,
        }
    }
}

/// The last night, for Start.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Morning {
    since: u64,
    ended: u64,
    #[serde(default)]
    mode: AwayMode,
    /// The oldest first.
    steps: Vec<Step>,
    /// As the list of the owner had it at the end. Reading them there takes nothing away here.
    results: Vec<inbox::Entry>,
    /// When the owner was first at Desk after it.
    #[serde(skip_serializing_if = "Option::is_none")]
    seen: Option<u64>,
}

/// The session goes on under another slug, and so does what is known of it.
fn renamed(steps: &mut [Step], old: &str, new: &str) {
    steps.iter_mut().filter_map(Step::chat).filter(|c| *c == old).for_each(|c| *c = new.into());
}

impl Morning {
    fn is_over(&self, now: u64) -> bool {
        self.seen.is_some_and(|at| now >= at + MORNING_SECS)
    }
}

/// Kept in a file, so a restart of Desk does not end it.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Night {
    moves: Vec<Move>,
    /// By conversation: the accounts it has been at this night. It comes back to none of them.
    used: BTreeMap<String, BTreeSet<String>>,
    since: u64,
    until: u64,
    #[serde(default)]
    mode: AwayMode,
    /// What the owner had set for the lid before this night.
    lid: Option<Level>,
    /// When it was last said that all work has stopped.
    halted: Option<u64>,
    /// Said that the battery is low.
    low: bool,
    steps: Vec<Step>,
    #[serde(skip)]
    still: Option<u64>,
}

/// What one look finds.
#[derive(Clone, Copy, Debug, Default)]
struct Look {
    now: u64,
    works: bool,
    /// When the newest thing came that a session, a workflow or a disk stands still for.
    stuck: Option<u64>,
    /// While work goes on: how full the battery is, when the computer runs on it.
    battery: Option<u8>,
}

impl Night {
    fn agree(&mut self, moves: Vec<Move>) {
        for m in moves {
            self.moves.retain(|old| old.from != m.from);
            self.moves.push(m);
        }
    }

    /// Where a conversation goes on now that `from` is used up: what was agreed to, or with `auto` the freest one.
    /// `free`: the accounts with known room, the freest first. `conversation`: all the names it has had.
    fn account(&mut self, conversation: &[String], from: &str, auto: bool, free: &[String]) -> Option<String> {
        let mut used: BTreeSet<String> = conversation.iter().filter_map(|c| self.used.get(c)).flatten().cloned().collect();
        used.insert(from.into());
        let agreed = self.moves.iter().find(|m| m.from == from).map(|m| &m.to);
        let to = agreed.filter(|to| free.contains(to)).into_iter().chain(free.iter().filter(|_| auto)).find(|to| !used.contains(*to))?.clone();
        used.insert(to.clone());
        for name in conversation {
            self.used.insert(name.clone(), used.clone());
        }
        Some(to)
    }

    fn step(&mut self, step: Step) {
        // One branch has one state: the newest try says it.
        if let Step::Tests { root, branch, .. } = &step {
            self.steps.retain(|old| !matches!(old, Step::Tests { root: r, branch: b, .. } if r == root && b == branch));
        }
        self.steps.push(step);
        let more = self.steps.len().saturating_sub(STEPS);
        self.steps.drain(..more);
    }

    /// What has to be said although it is silent, each once.
    fn look(&mut self, l: Look) -> Vec<Note> {
        let mut say = vec![];
        if l.works {
            self.still = None;
            let low = l.battery.is_some_and(|p| p <= LOW_BATTERY);
            if low && !self.low {
                say.push(Note::Battery);
            }
            self.low = low;
            return say;
        }
        let still = *self.still.get_or_insert(l.now);
        // Work that has simply ended waits for the morning like everything else.
        let stuck = l.stuck.filter(|at| self.halted.is_none_or(|told| *at > told));
        if stuck.is_some() && l.now.saturating_sub(still) >= STILL_SECS {
            self.halted = Some(l.now);
            say.push(Note::Halted);
        }
        say
    }
}

pub struct Evening {
    path: PathBuf,
    morning_path: PathBuf,
    silence: Silence,
    night: Mutex<Option<Night>>,
    morning: Mutex<Option<Morning>>,
    /// Held while the silence begins, ends or is looked at: an old look must not hold the computer awake again.
    turn: Mutex<()>,
}

impl Evening {
    pub fn new(support: &Path) -> Self {
        let path = support.join("evening.json");
        // One that has ended while Desk was off is still there: its notice is due.
        let night: Option<Night> = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok());
        let silence = Silence::default();
        silence.until(night.as_ref().map_or(0, |n| n.until));
        let morning_path = support.join("morning.json");
        let morning = std::fs::read(&morning_path).ok().and_then(|b| serde_json::from_slice(&b).ok());
        Self { path, morning_path, silence, night: Mutex::new(night), morning: Mutex::new(morning), turn: Mutex::default() }
    }

    /// One with a silence that is on until then.
    #[cfg(test)]
    pub fn silent(support: &Path, until: u64) -> Self {
        let evening = Self::new(support);
        evening.begin(remote::now(), until, None, false).unwrap();
        evening
    }

    fn night(&self) -> MutexGuard<'_, Option<Night>> {
        self.night.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn turn(&self) -> MutexGuard<'_, ()> {
        self.turn.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn morning(&self) -> MutexGuard<'_, Option<Morning>> {
        self.morning.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn save(&self, night: &Night) -> Result<(), String> {
        write(&self.path, night)
    }

    /// None: the page is over. One that cannot be written is there until Desk ends.
    fn keep(&self, morning: Option<Morning>) {
        let mut kept = self.morning();
        let done = match &morning {
            Some(m) => write(&self.morning_path, m),
            None if self.morning_path.exists() => std::fs::remove_file(&self.morning_path).map_err(|e| e.to_string()),
            None => Ok(()),
        };
        if let Err(e) = done {
            eprintln!("evening: {e}");
        }
        *kept = morning;
    }

    /// Another hour for the same night, or a new one. `lid`: what was set for the lid when this night changes it.
    #[cfg(test)]
    fn begin(&self, now: u64, until: u64, lid: Option<Level>, low: bool) -> Result<(), String> {
        self.begin_with_mode(now, until, lid, low, AwayMode::Night)
    }

    fn begin_with_mode(&self, now: u64, until: u64, lid: Option<Level>, low: bool, mode: AwayMode) -> Result<(), String> {
        let mut night = self.night();
        let next = match &*night {
            Some(n) if self.silence.is_on(now) => Night { until, mode, lid: n.lid.or(lid), ..n.clone() },
            _ => Night { since: now, until, mode, lid, low, ..Night::default() },
        };
        self.save(&next)?;
        self.silence.until(until);
        *night = Some(next);
        Ok(())
    }

    /// Only one of those who end it gets the night.
    fn finish(&self) -> Option<Night> {
        let night = self.night().take()?;
        self.silence.until(0);
        if let Err(e) = std::fs::remove_file(&self.path) {
            eprintln!("evening: {e}");
        }
        Some(night)
    }

    fn change<T>(&self, change: impl FnOnce(&mut Night) -> T) -> Option<T> {
        let mut night = self.night();
        let night = night.as_mut()?;
        let before = night.clone();
        let out = change(night);
        if *night != before && let Err(e) = self.save(night) {
            eprintln!("evening: {e}");
        }
        Some(out)
    }
}

fn write(path: &Path, what: &impl Serialize) -> Result<(), String> {
    let dir = path.parent().ok_or("no folder")?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    // Private (0600), and never half written.
    let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    tmp.write_all(&serde_json::to_vec(what).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    tmp.persist(path).map_err(|e| e.to_string())?;
    Ok(())
}

/// The next time a clock on the wall shows this hour. `on`: what that is in real time, which a change of the clocks
/// moves; an hour that it leaves out comes one later.
fn next<T: TimeZone>(hour: u32, now: &NaiveDateTime, on: impl Fn(&NaiveDateTime) -> LocalResult<DateTime<T>>) -> Option<DateTime<T>> {
    let today = now.date().and_hms_opt(hour, 0, 0)?;
    let wall = if today > *now { today } else { today.checked_add_days(Days::new(1))? };
    on(&wall).earliest().or_else(|| on(&(wall + TimeDelta::hours(1))).earliest())
}

// ── Desk ────────────────────────────────────────────────────────────────────

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Hours {
    since: u64,
    until: u64,
    mode: AwayMode,
    moves: Vec<Move>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    night: Option<Hours>,
    /// None: this computer has none.
    battery: Option<coffee::Battery>,
    /// Work goes on also with the lid closed.
    lid: bool,
    /// At least one phone is told of things.
    phone: bool,
    /// The night that has ended, as long as Start shows it. It names sessions, so not while Desk is locked.
    #[serde(skip_serializing_if = "Option::is_none")]
    morning: Option<Morning>,
}

fn morning_view<R: Runtime>(app: &AppHandle<R>) -> Option<Morning> {
    let evening = app.state::<Evening>();
    let now = remote::now();
    if evening.silence.is_on(now) || app.try_state::<lock::Lock>().is_some_and(|l| l.is_locked()) {
        return None;
    }
    let mut morning = evening.morning().clone().filter(|m| !m.is_over(now))?;
    for step in &mut morning.steps {
        if let Step::Tests { root, branch, now, .. } = step {
            *now = crate::ci_return::state(app, root, branch).into();
        }
    }
    Some(morning)
}

fn view(app: &AppHandle) -> View {
    let evening = app.state::<Evening>();
    let night = evening.night().as_ref().filter(|n| remote::now() < n.until).map(|n| Hours { since: n.since, until: n.until, mode: n.mode, moves: n.moves.clone() });
    View {
        night,
        battery: coffee::battery(),
        lid: app.state::<AppCoffee>().0.level() == Level::Lid,
        phone: app.try_state::<remote::RemoteState>().is_some_and(|r| r.phones_hear()),
        morning: morning_view(app),
    }
}

/// What a phone asks for.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "act", rename_all = "camelCase")]
pub enum Act {
    /// Begins the silence, or gives it another hour/duration. `lid`: only what the owner has changed there.
    Start {
        #[serde(default)]
        hour: Option<u32>,
        #[serde(default)]
        lid: Option<bool>,
        #[serde(default)]
        mode: Option<AwayMode>,
        #[serde(default, rename = "durationMin")]
        duration_min: Option<u32>,
    },
    End,
}

/// For a phone, which may keep another time than this computer: so the hour as the clock here shows it. It names no
/// session, so a phone gets it also while Desk is locked.
pub fn for_phone(app: &AppHandle) -> Value {
    let night = app.state::<Evening>().night().as_ref().filter(|n| remote::now() < n.until).map(|n| (n.since, n.until, n.mode));
    let hour = |at: u64| i64::try_from(at).ok().and_then(|at| Local.timestamp_opt(at, 0).earliest()).map(|t| t.hour());
    let coffee = &app.state::<AppCoffee>().0;
    json!({
        "night": night.map(|(since, until, mode)| json!({ "since": since, "until": until, "hour": hour(until), "mode": mode })),
        "lid": coffee.level() == Level::Lid,
        "lidAsks": coffee.lid_asks(),
    })
}

/// `node`: the phone that asks. It has the answer before its eyes, so it hears nothing more of it.
pub fn from_phone(app: &AppHandle, act: Act, node: &str) -> Result<Value, String> {
    app.state::<lock::Lock>().begin_unlocked()?;
    match act {
        Act::Start { hour, lid, mode, duration_min } => {
            // Nobody would see the question for a password, and the phone would wait for it.
            if lid == Some(true) && app.state::<AppCoffee>().0.lid_asks() {
                return Err(tr!("Pracę z zamkniętą klapą włącz pierwszy raz na Macu, bo zapyta o hasło.", "Switch on work with the lid closed on the Mac the first time: it asks for a password.").into());
            }
            let effective = mode.unwrap_or(if duration_min.is_some() { AwayMode::Hour } else { AwayMode::Night });
            start(app, hour, lid, vec![], effective, duration_min, vec![])?;
        }
        Act::End => back(app, By::Phone(node)),
    }
    Ok(for_phone(app))
}

/// The silence has changed, or Desk was unlocked and may name sessions again.
pub fn changed<R: Runtime>(app: &AppHandle<R>) {
    let _ = app.emit_to("main", EVENT, ());
}

#[tauri::command(async)]
pub fn evening_view(app: AppHandle) -> View {
    view(&app)
}

#[tauri::command(async)]
pub fn evening_start(
    app: AppHandle,
    desk: State<lock::Lock>,
    hour: Option<u32>,
    lid: bool,
    moves: Option<Vec<Move>>,
    mode: Option<AwayMode>,
    duration_min: Option<u32>,
    decisions: Option<Vec<AutoDecision>>,
) -> Result<View, String> {
    crate::unlocked(&desk)?;
    let effective = mode.unwrap_or(if duration_min.is_some() { AwayMode::Hour } else { AwayMode::Night });
    start(&app, hour, Some(lid), moves.unwrap_or_default(), effective, duration_min, decisions.unwrap_or_default())?;
    Ok(view(&app))
}

/// The account at which a session goes on now that its own is used up; none: it waits for the morning. Only while it is
/// silent, and only when that was agreed to for this night or Desk may change accounts by itself. Each account once in a
/// night, and written down before the session moves: one that fails there is not sent around.
#[tauri::command(async)]
pub fn evening_account(app: AppHandle, desk: State<lock::Lock>, conversation: Vec<String>, from: String) -> Result<Option<String>, String> {
    crate::unlocked(&desk)?;
    let evening = app.state::<Evening>();
    if conversation.is_empty() || !evening.silence.is_on(remote::now()) {
        return Ok(None);
    }
    let auto = crate::layout::load(&crate::layout::desk2_path(&crate::env::support_dir())).auto_switch_accounts;
    if !auto && !evening.night().as_ref().is_some_and(|n| n.moves.iter().any(|m| m.from == from)) {
        return Ok(None);
    }
    let free = crate::delegation::with_room("claude");
    Ok(evening.change(|n| n.account(&conversation, &from, auto, &free)).flatten())
}

/// The session goes on at the account `to` under the slug `new`: what the old one stopped for waits for nobody.
#[tauri::command(async)]
pub fn evening_moved(app: AppHandle, desk: State<lock::Lock>, slug: String, new: String, from: String, to: String) -> Result<(), String> {
    crate::unlocked(&desk)?;
    moved(&app, &slug, &new, from, to);
    Ok(())
}

/// These conversations are gone for good: the page of the morning does not lead to them.
pub fn forget<R: Runtime>(app: &AppHandle<R>, gone: impl Fn(&str) -> bool) {
    let Some(evening) = app.try_state::<Evening>() else { return };
    let kept = evening.morning().clone();
    if let Some(mut m) = kept.filter(|m| m.results.iter().any(|e| gone(&e.chat))) {
        m.results.retain(|e| !gone(&e.chat));
        evening.keep(Some(m));
        changed(app);
    }
}

fn moved<R: Runtime>(app: &AppHandle<R>, slug: &str, new: &str, from: String, to: String) {
    let who = owner_events::about(app, &[new, slug]);
    inbox::works(app, slug);
    inbox::renamed(app, slug, new);
    let at = remote::now();
    let evening = app.state::<Evening>();
    let kept = evening.morning().clone();
    if let Some(mut m) = kept {
        renamed(&mut m.steps, slug, new);
        m.results.iter_mut().filter(|e| e.chat == slug).for_each(|e| e.chat = new.into());
        evening.keep(Some(m));
        changed(app);
    }
    let silent = evening.silence.is_on(at);
    evening.change(|n| {
        renamed(&mut n.steps, slug, new);
        if silent {
            n.step(Step::Moved { at, chat: new.into(), name: who.name, agent: who.agent, project: who.project, from, to });
        }
    });
}

/// `ci_return` has given these failed tests back to the session. By day Review shows it, and nobody has missed it.
pub fn tests_returned<R: Runtime>(app: &AppHandle<R>, slug: &str, root: &str, branch: &str, attempt: u32, tests: &[String]) {
    let Some(evening) = app.try_state::<Evening>().filter(|e| e.silence.is_on(remote::now())) else { return };
    let who = owner_events::about(app, &[slug]);
    evening.change(|n| {
        n.step(Step::Tests {
            at: remote::now(), chat: slug.into(), name: who.name, agent: who.agent, project: who.project,
            root: root.into(), branch: branch.into(), attempt, tests: tests.to_vec(), now: String::new(),
        });
    });
}

#[tauri::command(async)]
pub fn evening_end(app: AppHandle, desk: State<lock::Lock>) -> Result<View, String> {
    crate::unlocked(&desk)?;
    back(&app, By::Window);
    Ok(view(&app))
}

/// `lid`: none leaves it as it is.
fn start(
    app: &AppHandle,
    hour: Option<u32>,
    lid: Option<bool>,
    moves: Vec<Move>,
    mode: AwayMode,
    duration_min: Option<u32>,
    decisions: Vec<AutoDecision>,
) -> Result<(), String> {
    let now = remote::now();
    let (until, effective_mode) = if mode != AwayMode::Night || duration_min.is_some() {
        let mins = duration_min.unwrap_or(match mode {
            AwayMode::Hour => 60,
            AwayMode::Hours => 180,
            AwayMode::Night => 60,
        });
        if !DURATIONS_MIN.contains(&mins) {
            return Err(tr!("Wyjście czasowe może trwać 1, 2, 3 albo 4 godziny.", "A timed away period can last 1, 2, 3 or 4 hours.").into());
        }
        let resolved = if mins == 60 { AwayMode::Hour } else { AwayMode::Hours };
        (now.saturating_add(u64::from(mins) * 60), resolved)
    } else {
        let h = hour.unwrap_or(7);
        if !HOURS.contains(&h) {
            return Err(tr!("Cisza trwa do godziny między 5:00 a 9:00.", "The silence ends at an hour between 5:00 and 9:00.").into());
        }
        let at = next(h, &Local::now().naive_local(), |t| Local.from_local_datetime(t))
            .and_then(|t| u64::try_from(t.timestamp()).ok())
            .ok_or_else(|| tr!("Nie udało się ustawić godziny.", "The hour could not be set.").to_string())?;
        (at, AwayMode::Night)
    };
    let coffee = &app.state::<AppCoffee>().0;
    let before = coffee.level();
    // It may ask for a password and wait for it, so before anything else has changed.
    let shut = lid == Some(true) && before != Level::Lid;
    if shut {
        coffee.set(Level::Lid)?;
    }
    let evening = app.state::<Evening>();
    let turn = evening.turn();
    let low = coffee::on_battery().is_some_and(|p| p <= LOW_BATTERY);
    let began = evening.begin_with_mode(now, until, shut.then_some(before), low, effective_mode);
    if began.is_err() && shut {
        let _ = coffee.set(before);
    }
    began?;
    evening.change(|n| {
        n.agree(moves);
        for d in decisions.into_iter().take(MAX_AUTO_DECISIONS) {
            if d.question.trim().is_empty() || d.chosen.trim().is_empty() {
                continue;
            }
            n.step(Step::AutoDecision {
                at: now,
                id: d.id,
                chat: d.chat,
                name: d.name,
                agent: d.agent,
                project: d.project,
                question: d.question,
                chosen: d.chosen,
                alternatives: d.alternatives,
                reversibility: d.reversibility,
            });
        }
    });
    evening.keep(None);
    if lid == Some(false) {
        // Switched off by the owner: what this night had set, or the owner before it.
        let own = evening.change(|n| n.lid.take()).flatten();
        lid_back(coffee, own.or(Some(Level::Awake)));
    }
    if let Some(r) = app.try_state::<remote::RemoteState>() {
        r.push().quiet_begins();
    }
    coffee.hold(Holder::Evening, work_goes_on(app));
    drop(turn);
    changed(app);
    Ok(())
}

/// The owner is back.
fn back<R: Runtime>(app: &AppHandle<R>, by: By) {
    let evening = app.state::<Evening>();
    let turn = evening.turn();
    end(app, &evening, by);
    drop(turn);
    changed(app);
}

/// The lid as it was before this night, unless somebody has set it since.
fn lid_back(coffee: &coffee::Coffee, before: Option<Level>) {
    if let Some(before) = before.filter(|_| coffee.level() == Level::Lid)
        && let Err(e) = coffee.set(before)
    {
        eprintln!("evening: the lid stays as it is: {e}");
    }
}

fn end<R: Runtime>(app: &AppHandle<R>, evening: &Evening, by: By) {
    let Some(night) = evening.finish() else { return };
    let coffee = &app.state::<AppCoffee>().0;
    coffee.hold(Holder::Evening, false);
    lid_back(coffee, night.lid);
    // Desk may have been off at the hour, so it is not always now.
    let ended = remote::now().min(night.until);
    evening.keep(Some(Morning { since: night.since, ended, mode: night.mode, steps: night.steps, results: inbox::results(app, night.since), seen: None }));
    if let Some(r) = app.try_state::<remote::RemoteState>() {
        r.push().quiet_ends();
    }
    owner_events::say(app, Note::Morning, &format!("evening:{}:{}", night.since, night.until), by);
}

/// The night that still goes on. One whose hour has come ends here.
fn going_on<R: Runtime>(app: &AppHandle<R>, evening: &Evening, now: u64) -> Option<Night> {
    let night = evening.night().clone()?;
    if now < night.until {
        return Some(night);
    }
    end(app, evening, By::Clock);
    changed(app);
    None
}

/// Somebody works, or has left a build or a test suite running and goes on when it ends.
fn work_goes_on(app: &AppHandle) -> bool {
    crate::somebody_works(app) || crate::heavy_works(app)
}

/// The page of the morning counts from when the owner is at Desk, not from the end of the silence: it may be Monday.
fn look_at_morning<R: Runtime>(app: &AppHandle<R>, evening: &Evening, now: u64, here: impl FnOnce() -> bool) {
    let Some(morning) = evening.morning().clone() else { return };
    if morning.is_over(now) {
        evening.keep(None);
        changed(app);
    } else if morning.seen.is_none() && here() {
        evening.keep(Some(Morning { seen: Some(now), ..morning }));
    }
}

fn tick(app: &AppHandle) {
    let evening = app.state::<Evening>();
    let _turn = evening.turn();
    let now = remote::now();
    let Some(night) = going_on(app, &evening, now) else {
        return look_at_morning(app, &evening, now, || owner_events::is_at_desk(app));
    };
    let works = work_goes_on(app);
    app.state::<AppCoffee>().0.hold(Holder::Evening, works);
    let look = Look {
        now,
        // Work in the cloud goes on without this computer.
        works: works || crate::cloud_works(app),
        stuck: inbox::stuck_since(app, night.since),
        battery: if works { coffee::on_battery() } else { None },
    };
    for note in evening.change(|n| n.look(look)).unwrap_or_default() {
        evening.change(|n| n.step(Step::Said { at: now, battery: note == Note::Battery }));
        owner_events::say(app, note, &format!("evening:{}:{now}:{note:?}", night.since), By::Clock);
    }
}

/// Desk has started: a night that goes on, or one that ended meanwhile.
fn started<R: Runtime>(app: &AppHandle<R>) {
    let evening = app.state::<Evening>();
    // Desk lets the lid go when it ends.
    if evening.silence.is_on(remote::now()) && evening.night().as_ref().is_some_and(|n| n.lid.is_some()) {
        let _ = app.state::<AppCoffee>().0.set(Level::Lid);
    }
    // The phones count from the list, and after a start nobody has told them yet: a silence that ended while Desk
    // was off would have nothing to say.
    inbox::changed(app);
    let _turn = evening.turn();
    going_on(app, &evening, remote::now());
}

/// After the phones, the calls and the list are there.
pub fn watch(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        started(&app);
        loop {
            tick(&app);
            std::thread::sleep(LOOK_EVERY);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::owner_events::{What, Word};
    use chrono::{FixedOffset, NaiveDate};

    const HOUR: u64 = 3600;

    fn wall(day: u32, month: u32, hour: u32, minute: u32) -> NaiveDateTime {
        NaiveDate::from_ymd_opt(2027, month, day).unwrap().and_hms_opt(hour, minute, 0).unwrap()
    }
    /// Winter time until 28 March 2027 2:00 and from 31 October 2027 3:00, as in Warsaw.
    fn warsaw(t: &NaiveDateTime) -> LocalResult<DateTime<FixedOffset>> {
        let at = |hours: i32| FixedOffset::east_opt(hours * 3600).unwrap().from_local_datetime(t).unwrap();
        let (spring, autumn) = (wall(28, 3, 2, 0), wall(31, 10, 2, 0));
        let hour = TimeDelta::hours(1);
        if *t >= spring && *t < spring + hour {
            LocalResult::None
        } else if *t >= autumn && *t < autumn + hour {
            LocalResult::Ambiguous(at(2), at(1))
        } else if *t >= spring && *t < autumn {
            LocalResult::Single(at(2))
        } else {
            LocalResult::Single(at(1))
        }
    }
    fn hours_until(from: NaiveDateTime, hour: u32) -> i64 {
        let until = next(hour, &from, warsaw).unwrap();
        assert_eq!(until.naive_local().format("%H:%M").to_string(), format!("{hour:02}:00"));
        (until - warsaw(&from).earliest().unwrap()).num_hours()
    }

    #[test]
    fn it_ends_at_the_next_seven_on_the_clock_before_and_after_midnight() {
        assert_eq!(hours_until(wall(10, 1, 22, 0), 7), 9);
        assert_eq!(hours_until(wall(11, 1, 0, 0), 7), 7);
        assert_eq!(hours_until(wall(11, 1, 1, 0), 7), 6, "after midnight it is this very morning");
        assert_eq!(hours_until(wall(11, 1, 7, 0), 7), 24, "never at once");
        assert_eq!(hours_until(wall(31, 12, 23, 0), 5), 6, "over the new year");
    }

    #[test]
    fn a_change_of_the_clocks_moves_the_end_and_not_the_hour() {
        assert_eq!(hours_until(wall(27, 3, 22, 0), 7), 8, "one hour is left out");
        assert_eq!(hours_until(wall(30, 10, 22, 0), 7), 10, "one hour comes twice");
        let skipped = next(2, &wall(27, 3, 22, 0), warsaw).unwrap();
        assert_eq!(skipped.naive_local(), wall(28, 3, 3, 0), "an hour that is not there that day");
    }

    #[test]
    fn a_restart_does_not_end_it_and_one_that_ended_meanwhile_is_still_told() {
        let tmp = tempfile::tempdir().unwrap();
        let e = Evening::new(tmp.path());
        assert!(!e.silence.is_on(1000) && e.night().is_none());
        e.begin(1000, 1000 + 9 * HOUR, Some(Level::Off), false).unwrap();
        e.change(|n| n.halted = Some(2000));
        let again = Evening::new(tmp.path());
        assert!(again.silence.is_on(1000 + 9 * HOUR - 1) && !again.silence.is_on(1000 + 9 * HOUR));
        let night = again.finish().unwrap();
        assert_eq!((night.since, night.lid, night.halted), (1000, Some(Level::Off), Some(2000)));
        assert!(again.finish().is_none(), "told once");
        assert!(Evening::new(tmp.path()).night().is_none());
        std::fs::write(tmp.path().join("evening.json"), "{").unwrap();
        assert!(Evening::new(tmp.path()).night().is_none(), "a broken file is no silence");
    }

    #[test]
    fn back_in_the_middle_of_the_night_ends_it_for_everybody_who_asks() {
        let tmp = tempfile::tempdir().unwrap();
        let e = Evening::new(tmp.path());
        let (phones, calls) = (e.silence.clone(), e.silence.clone());
        e.begin(1000, 1000 + 9 * HOUR, None, false).unwrap();
        assert!(phones.is_on(5000) && calls.is_on(5000));
        e.finish().unwrap();
        assert!(!phones.is_on(5000) && !calls.is_on(5000));
        e.begin(6000, 7000, None, false).unwrap();
        assert_eq!(e.night().as_ref().unwrap().since, 6000, "a new night");
    }

    #[test]
    fn another_hour_belongs_to_the_same_night() {
        let tmp = tempfile::tempdir().unwrap();
        let e = Evening::new(tmp.path());
        e.begin(1000, 9000, Some(Level::Awake), false).unwrap();
        e.change(|n| n.low = true);
        e.begin(2000, 12_000, None, false).unwrap();
        let night = e.night().clone().unwrap();
        assert_eq!((night.since, night.until, night.lid, night.low), (1000, 12_000, Some(Level::Awake), true));
    }

    fn names(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }
    fn to_second() -> Vec<Move> {
        vec![Move { from: "home".into(), to: "second".into() }]
    }

    #[test]
    fn a_move_is_agreed_to_for_one_night_and_outlives_a_restart() {
        let tmp = tempfile::tempdir().unwrap();
        let e = Evening::new(tmp.path());
        e.begin(1000, 9000, None, false).unwrap();
        e.change(|n| n.agree(to_second()));
        // Another hour asks for nothing new and takes nothing back.
        e.begin(2000, 12_000, None, false).unwrap();
        e.change(|n| n.agree(vec![]));
        let again = Evening::new(tmp.path());
        assert_eq!(again.night().as_ref().unwrap().moves, to_second());
        let free = names(&["third", "second"]);
        assert_eq!(again.change(|n| n.account(&names(&["talk"]), "home", false, &free)).flatten().as_deref(), Some("second"));
        let used = Evening::new(tmp.path()).night().clone().unwrap().used;
        assert_eq!(used["talk"], ["home", "second"].map(String::from).into(), "written down before the session moves");
        again.finish().unwrap();
        again.begin(20_000, 30_000, None, false).unwrap();
        assert!(again.night().as_ref().is_some_and(|n| n.moves.is_empty() && n.used.is_empty()), "the next night asks again");
        // One with a file of an older Desk.
        std::fs::write(tmp.path().join("evening.json"), r#"{"since":1,"until":2}"#).unwrap();
        assert!(Evening::new(tmp.path()).night().as_ref().is_some_and(|n| n.moves.is_empty()));
    }

    #[test]
    fn a_session_is_at_each_account_once_in_a_night_and_then_waits_for_the_morning() {
        let mut n = Night::default();
        let free = names(&["second", "third", "home"]);
        let talk = names(&["talk", "s-home"]);
        assert_eq!(n.account(&talk, "home", false, &free), None, "nobody agreed to it");
        assert!(n.used.is_empty());
        assert_eq!(n.account(&talk, "home", true, &free).as_deref(), Some("second"));
        // The same conversation under its next slug.
        let talk = names(&["talk", "s-second", "s-home"]);
        assert_eq!(n.account(&talk, "second", true, &free).as_deref(), Some("third"));
        assert_eq!(n.account(&talk, "third", true, &free), None, "all were used up once");
        assert_eq!(n.account(&names(&["s-home"]), "home", true, &free), None, "known by its old slug too");
        assert_eq!(n.account(&names(&["other"]), "home", true, &free).as_deref(), Some("second"));

        let mut n = Night { moves: to_second(), ..Night::default() };
        assert_eq!(n.account(&names(&["a"]), "home", false, &names(&["third"])), None, "the agreed one has no room, and no other was agreed to");
        assert_eq!(n.account(&names(&["a"]), "home", true, &names(&["third"])).as_deref(), Some("third"));
        assert_eq!(n.account(&names(&["b"]), "home", true, &names(&["third", "second"])).as_deref(), Some("second"), "what was agreed to goes first");
        assert_eq!(n.account(&names(&["b"]), "second", false, &names(&["home", "third"])), None, "agreed to for the first account only");
    }

    fn at(now: u64) -> Look {
        Look { now, ..Look::default() }
    }

    #[test]
    fn work_that_has_ended_waits_for_the_morning_and_work_that_stands_is_told_once() {
        let mut n = Night::default();
        assert_eq!(n.look(Look { works: true, ..at(0) }), []);
        assert_eq!(n.look(at(100)), []);
        assert_eq!(n.look(at(100 + HOUR)), [], "it has only ended");

        let mut n = Night::default();
        let stands = |now| Look { stuck: Some(90), ..at(now) };
        assert_eq!(n.look(Look { works: true, stuck: Some(90), ..at(95) }), [], "another one still works");
        assert_eq!(n.look(stands(100)), []);
        assert_eq!(n.look(stands(100 + STILL_SECS - 1)), [], "the next step may follow");
        assert_eq!(n.look(stands(100 + STILL_SECS)), [Note::Halted]);
        assert_eq!(n.look(stands(100 + HOUR)), []);
        // A bot works for a while; nothing new stands still after it.
        assert_eq!(n.look(Look { works: true, ..stands(200 + HOUR) }), []);
        assert_eq!(n.look(stands(300 + HOUR)), []);
        assert_eq!(n.look(stands(400 + HOUR)), []);
        // It went on, and stands again for another reason.
        assert_eq!(n.look(Look { stuck: Some(500 + HOUR), ..at(600 + HOUR) }), [Note::Halted]);
    }

    #[test]
    fn a_workflow_or_a_disk_that_stops_everything_is_told_and_one_that_has_ended_is_not() {
        for (what, told) in [(What::Finished, vec![]), (What::Failed, vec![Note::Halted]), (What::Question, vec![Note::Halted])] {
            for chat in ["flow:/p/shop\nnight\nrun-1", "disk:d1"] {
                let (dir, app) = (tempfile::tempdir().unwrap(), tauri::test::mock_app());
                let app = app.handle();
                let since = remote::now();
                app.manage(inbox::Inbox::new(dir.path().join("inbox.json")));
                app.manage(Evening::silent(dir.path(), since + HOUR));
                owner_events::show(app, Word { chat, what, title: "Night errors", body: "x", project: "" }, true);
                let mut n = Night { since, ..Night::default() };
                let look = |now| Look { stuck: inbox::stuck_since(app, since), ..at(now) };
                assert_eq!(n.look(look(since)), []);
                assert_eq!(n.look(look(since + STILL_SECS)), told, "{what:?} {chat}");
                // It goes on: nothing stands any more.
                inbox::works(app, chat);
                assert_eq!(inbox::stuck_since(app, since), None);
            }
        }
    }

    /// Desk starts again after the hour: one notice with the counts, and the night is over.
    #[test]
    fn a_silence_that_ended_while_desk_was_off_is_told_once_at_the_start() {
        let dir = tempfile::tempdir().unwrap();
        let now = remote::now();
        Evening::new(dir.path()).begin(now - 9 * HOUR, now - HOUR, None, false).unwrap();
        let app = tauri::test::mock_app();
        let app = app.handle();
        app.manage(AppCoffee(coffee::Coffee::new(dir.path())));
        app.manage(inbox::Inbox::new(dir.path().join("inbox.json")));
        inbox::add(app, inbox::Entry::new("1".into(), "s1".into(), What::Finished, now - 2 * HOUR), false);
        app.manage(Evening::new(dir.path()));
        app.manage(remote::RemoteState::with_a_phone(dir.path()));
        app.manage(crate::mac_notices::Shown::default());
        let shown = || app.state::<crate::mac_notices::Shown>().0.lock().unwrap().len();
        assert!(!is_silent(app), "nobody is kept silent after the hour");

        started(app);
        let told = || app.state::<remote::RemoteState>().push().notes();
        assert_eq!((told(), shown()), (vec![Note::Morning], 1), "the phones and this computer hear of the night");
        assert!(app.state::<Evening>().night().is_none() && !dir.path().join("evening.json").exists());
        started(app);
        assert_eq!((told().len(), shown()), (1, 1), "once");
    }

    fn desk(dir: &Path) -> (tauri::App<tauri::test::MockRuntime>, AppHandle<tauri::test::MockRuntime>) {
        let app = tauri::test::mock_app();
        let handle = app.handle().clone();
        handle.manage(AppCoffee(coffee::Coffee::new(dir)));
        handle.manage(inbox::Inbox::new(dir.join("inbox.json")));
        handle.manage(Evening::new(dir));
        handle.manage(crate::mac_notices::Shown::default());
        (app, handle)
    }

    #[test]
    fn the_morning_keeps_what_the_night_has_brought_after_a_restart_and_after_it_was_read() {
        let dir = tempfile::tempdir().unwrap();
        let now = remote::now();
        {
            let (_app, app) = desk(dir.path());
            app.state::<Evening>().begin(now, now + HOUR, None, false).unwrap();
            assert_eq!(morning_view(&app), None, "not while it is silent");
            inbox::add(&app, inbox::Entry::new("1".into(), "s1".into(), What::Finished, now), false);
            tests_returned(&app, "a", "/p", "feat/x", 1, &["unit".into()]);
            tests_returned(&app, "a", "/p", "feat/x", 2, &["unit".into()]);
            inbox::add(&app, inbox::Entry::new("2".into(), "a".into(), What::Failed, now), false);
            moved(&app, "a", "b", "home".into(), "second".into());
            assert_eq!(inbox::stuck_since(&app, 0), None);
            inbox::add(&app, inbox::Entry::new("3".into(), "b".into(), What::Finished, now), false);
            moved(&app, "b", "c", "second".into(), "third".into());
            back(&app, By::Window);
            inbox::seen(&app, &["s1".into()]);
        }
        let (_app, app) = desk(dir.path());
        let m = morning_view(&app).unwrap();
        assert_eq!((m.since, m.results.iter().map(|e| e.id.as_str()).collect::<Vec<_>>()), (now, vec!["3", "1"]));
        assert_eq!(m.results[0].chat, "c");
        let steps: Vec<_> = m.steps.iter().map(|s| match s {
            Step::Tests { chat, attempt, now, .. } => format!("tests {chat} {attempt} {now}"),
            Step::Moved { chat, from, to, .. } => format!("{chat} {from} {to}"),
            Step::AutoDecision { .. } | Step::Said { .. } => String::new(),
        }).collect();
        assert_eq!(steps, ["tests c 2 none", "c home second", "c second third"], "one state of a branch, and every step leads to the session of now");
        moved(&app, "c", "d", "third".into(), "home".into());
        tests_returned(&app, "d", "/p", "feat/x", 3, &[]);
        let mut day = morning_view(&app).unwrap();
        assert_eq!((day.steps.len(), day.results[0].chat.as_str(), day.steps[0].chat().unwrap().as_str()), (3, "d", "d"), "nothing of the day comes to it, and it leads to the session of now");
    }

    #[test]
    fn a_quiet_night_has_a_page_too_and_it_lasts_from_when_the_owner_comes() {
        let dir = tempfile::tempdir().unwrap();
        let (_app, app) = desk(dir.path());
        let evening = app.state::<Evening>();
        let now = remote::now();
        evening.begin(now - 9 * HOUR, now - HOUR, None, false).unwrap();
        started(&app);
        let m = morning_view(&app).unwrap();
        assert_eq!((m.ended, m.steps.len(), m.results.len()), (now - HOUR, 0, 0));
        look_at_morning(&app, &evening, now + 48 * HOUR, || false);
        assert_eq!(evening.morning().as_ref().unwrap().seen, None, "nobody has been here all weekend");
        look_at_morning(&app, &evening, now, || true);
        assert!(morning_view(&app).is_some());
        look_at_morning(&app, &evening, now + MORNING_SECS - 1, || true);
        assert_eq!(evening.morning().as_ref().unwrap().seen, Some(now), "the first time counts");
        look_at_morning(&app, &evening, now + MORNING_SECS, || true);
        assert!(evening.morning().is_none() && !dir.path().join("morning.json").exists());
        std::fs::write(dir.path().join("morning.json"), "{").unwrap();
        assert!(Evening::new(dir.path()).morning().is_none(), "a broken file is no morning");
    }

    #[test]
    fn a_phone_that_ends_it_hears_nothing_of_it_and_the_others_do() {
        let told_after = |by: By| {
            let dir = tempfile::tempdir().unwrap();
            let app = tauri::test::mock_app();
            let app = app.handle();
            app.manage(AppCoffee(coffee::Coffee::new(dir.path())));
            app.manage(inbox::Inbox::new(dir.path().join("inbox.json")));
            inbox::add(app, inbox::Entry::new("1".into(), "s1".into(), What::Finished, remote::now()), false);
            app.manage(Evening::silent(dir.path(), remote::now() + HOUR));
            app.manage(remote::RemoteState::with_a_phone(dir.path()));
            app.manage(crate::mac_notices::Shown::default());
            inbox::changed(app);
            back(app, by);
            assert!(!is_silent(app));
            (app.state::<remote::RemoteState>().push().notes(), app.state::<crate::mac_notices::Shown>().0.lock().unwrap().len())
        };
        assert_eq!(told_after(By::Phone("phone")), (vec![], 1), "the computer says it all the same");
        assert_eq!(told_after(By::Phone("another")), (vec![Note::Morning], 1));
        assert_eq!(told_after(By::Window), (vec![Note::Morning], 1), "Desk is not in front here");
    }

    #[test]
    fn a_low_battery_is_told_once_while_there_is_work() {
        let mut n = Night::default();
        let on = |battery| Look { works: true, battery, ..at(100) };
        assert_eq!(n.look(on(Some(21))), []);
        assert_eq!(n.look(on(Some(20))), [Note::Battery]);
        assert_eq!(n.look(on(Some(18))), []);
        assert_eq!(n.look(on(None)), [], "plugged in");
        assert_eq!(n.look(on(Some(20))), [Note::Battery], "and pulled out again");
        assert_eq!(Night::default().look(Look { battery: Some(5), ..at(100) }), [], "without work it may sleep");
        assert_eq!(Night { low: true, ..Night::default() }.look(on(Some(17))), [], "the window has said it already");
    }
}
