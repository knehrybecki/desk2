//! What wakes a bot. Things that happened wait here, and one run takes them together: Desk compares and counts, the
//! agent starts only when there is something for it.
//!
//! What waits is in `automations.json` before anything runs, and the run that takes it is written in the same step. So a
//! restart neither loses a thing nor gives it to the bot twice. A run that was cut short is not repeated by itself: the
//! owner has a button for that.

use super::{Automations, Bot, Run, RunStatus, Store, Trigger, events, folder, local, local_day_key, now_ms, webhook};
use chrono::{Duration as Span, Local, Timelike};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;
use std::time::Duration;

/// Things that come within this time of the first one are one run.
pub(super) const MERGE_MS: i64 = 120_000;
/// A file that is still being copied changes until it is whole.
const CALM_MS: i64 = 10_000;
/// What a bot writes at its very end is noticed a moment after the run.
const AFTER_RUN_MS: i64 = 10_000;
/// One run takes so many things. The others wait for the next one.
const BATCH: usize = 50;
const WAITING_MAX: usize = 2_000;
/// After so many failed runs in a row the bot is not woken any more.
const FAILURES: u32 = 3;
/// A source that cannot be read is told of after so many looks: a network is often away for a minute.
const TELL_AFTER: u32 = 3;
const LOOK_EVERY: Duration = Duration::from_secs(30);
/// "Once a day, in the morning" and the end of a night without an hour of its own.
const MORNING_HOUR: u32 = 7;

/// How often things may wake the bot.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum Pace {
    #[default]
    Now,
    Hourly,
    Daily,
}

/// How a bot is woken by things that happen. Schedules do not ask here.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct Wake {
    pub pace: Pace,
    /// Times a day. The rest waits for tomorrow.
    pub limit: u32,
    /// Collect in the night and wake the bot once in the morning.
    pub night: bool,
}

impl Default for Wake {
    fn default() -> Self {
        Wake { pace: Pace::Now, limit: 10, night: true }
    }
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum What {
    Added,
    Changed,
    Removed,
    Push,
    Pull,
    Issue,
    TestResult,
    Call,
}

impl What {
    fn trigger(self) -> &'static str {
        match self {
            Self::Added | Self::Changed | Self::Removed => "file-change",
            Self::Push => "git-push",
            Self::Pull => "git-pr",
            Self::Issue => "git-issue",
            Self::TestResult => "test-result",
            Self::Call => "webhook",
        }
    }

    fn report_only(self) -> bool {
        matches!(self, Self::Pull | Self::Issue | Self::TestResult)
    }
}

fn not(on: &bool) -> bool {
    !on
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Happening {
    /// The same thing has the same key, whenever and however often it is seen.
    pub key: String,
    pub what: What,
    /// A path in the folder, a branch or a number. Never text that somebody else wrote.
    pub name: String,
    /// External text is never interpolated into a task, a trigger name or an argument.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub github: Option<serde_json::Value>,
    /// Where a file is.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub folder: String,
    /// Rules of the bot that matched this happening.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub rules: Vec<String>,
    pub at_ms: i64,
    /// Came while the bot worked, so it may be the bot's own.
    #[serde(default, skip_serializing_if = "not")]
    pub during: bool,
    /// Came while the bot worked on nothing but such things. It does not wake the bot by itself, or a bot that writes
    /// into its own folder would never stop.
    #[serde(default, skip_serializing_if = "not")]
    pub held: bool,
}

impl Happening {
    pub(super) fn new(key: String, what: What, name: String) -> Self {
        Happening { key, what, name, github: None, folder: String::new(), rules: Vec::new(), at_ms: 0, during: false, held: false }
    }

    /// A file. Two folders can have files with one name.
    pub(super) fn in_folder(mut self, folder: &std::path::Path) -> Self {
        self.folder = folder.to_string_lossy().into_owned();
        self.key = format!("{}/{}", self.folder, self.key);
        self
    }
}

/// What a run was woken by.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Woke {
    pub by: Vec<Happening>,
    /// Something of it had waited for the morning.
    #[serde(default, skip_serializing_if = "not")]
    pub night: bool,
}

impl Woke {
    pub(super) fn report_only(&self) -> bool {
        self.by.iter().any(|h| h.what.report_only())
    }

    fn is_after_itself(&self) -> bool {
        self.by.iter().all(|h| h.during)
    }

    /// Only the isolated reader receives text from GitHub.
    pub(super) fn data(&self) -> Option<String> {
        let of = |kinds: &[What]| -> Vec<&Happening> { self.by.iter().filter(|h| kinds.contains(&h.what)).collect() };
        let mut data = serde_json::Map::new();
        let files = of(&[What::Added, What::Changed, What::Removed]);
        if !files.is_empty() {
            let mut folders = BTreeMap::<&str, Vec<_>>::new();
            for h in files {
                folders.entry(&h.folder).or_default().push(serde_json::json!({ "name": h.name, "what": h.what }));
            }
            data.insert("filesByFolder".into(), serde_json::json!(folders));
        }
        let branches = of(&[What::Push]);
        if !branches.is_empty() {
            data.insert("branches".into(), branches.iter().map(|h| h.name.clone()).collect::<Vec<_>>().into());
        }
        let pulls = of(&[What::Pull]);
        if !pulls.is_empty() {
            data.insert("pullRequests".into(), pulls.iter().filter_map(|h| h.name.parse::<u64>().ok()).collect::<Vec<_>>().into());
        }
        if self.report_only() {
            data.insert("github".into(), self.by.iter().filter_map(|h| h.github.as_ref()).cloned().collect::<Vec<_>>().into());
        }
        (!data.is_empty()).then(|| serde_json::Value::Object(data).to_string())
    }
}

/// Why a source cannot be read.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Trouble {
    pub since_ms: i64,
    pub text: String,
    #[serde(default)]
    looks: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub(super) struct State {
    waiting: Vec<Happening>,
    /// The local day that `woken` and `checks` count.
    day: String,
    woken: u32,
    /// Looks that found nothing for the agent. Kept in memory and written with the next change.
    checks: u32,
    checked_ms: i64,
    last_ms: i64,
    failures: u32,
    /// The day for which it was said that the limit is used up.
    told_limit: String,
    /// Already said that the waiting queue is full; reset once room frees up.
    #[serde(default, skip_serializing_if = "not")]
    told_full: bool,
    /// By source, as `events::places` names them.
    troubles: BTreeMap<String, Trouble>,
}

impl State {
    fn today(&mut self, now: i64) -> &mut Self {
        let day = local_day_key(now);
        if self.day != day {
            (self.day, self.woken, self.checks) = (day, 0, 0);
        }
        self
    }
}

/// Why the bot sleeps although something may have happened.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Hold {
    Ready,
    Nothing,
    /// A moment for others that belong to the same run.
    Merging,
    Night,
    Limit,
    Stopped,
    Pace,
    Working,
    /// Only what changed while the bot worked on its own changes.
    Own,
}

/// Now, and what is around the bot.
#[derive(Clone, Copy)]
struct Around {
    now: i64,
    /// The end of the night, while it is night.
    night: Option<i64>,
    merge: i64,
    working: bool,
    /// Runs of every kind today, for the older limit of the bot.
    runs: u32,
}

fn hold(bot: &Bot, state: &State, a: Around) -> (Hold, Option<i64>) {
    let wake = &bot.spec.wake;
    let day = local_day_key(a.now);
    let woken = if state.day == day { state.woken } else { 0 };
    if state.failures >= FAILURES {
        return (Hold::Stopped, None);
    }
    if woken >= wake.limit || bot.spec.daily_limit.is_some_and(|limit| a.runs >= limit) {
        return (Hold::Limit, None);
    }
    if let Some(end) = a.night.filter(|_| wake.night) {
        return (Hold::Night, Some(end));
    }
    if a.working {
        return (Hold::Working, None);
    }
    let free: Vec<_> = state.waiting.iter().filter(|h| !h.held).collect();
    let (Some(first), Some(last)) = (free.iter().map(|h| h.at_ms).min(), free.iter().map(|h| h.at_ms).max()) else {
        return (if state.waiting.is_empty() { Hold::Nothing } else { Hold::Own }, None);
    };
    match wake.pace {
        Pace::Hourly if (0..3_600_000).contains(&(a.now - state.last_ms)) => return (Hold::Pace, Some(state.last_ms + 3_600_000)),
        Pace::Daily if local(a.now).hour() < MORNING_HOUR => return (Hold::Pace, Some(next_morning(a.now, MORNING_HOUR * 60))),
        Pace::Daily if state.last_ms > 0 && local_day_key(state.last_ms) == day => return (Hold::Pace, Some(next_morning(a.now, MORNING_HOUR * 60))),
        _ => {}
    }
    // Whoever calls a webhook waits for the bot. A clock that was set back holds nothing either.
    if free.iter().any(|h| h.what == What::Call) || a.now < first {
        return (Hold::Ready, None);
    }
    let calm = CALM_MS.min(a.merge);
    let ready_at = (first + a.merge).max((last + calm).min(first + 2 * a.merge));
    if a.now < ready_at { (Hold::Merging, Some(ready_at)) } else { (Hold::Ready, None) }
}

/// The next time the clock shows this minute of the day.
pub(super) fn next_morning(now: i64, minute: u32) -> i64 {
    let at = local(now);
    let today = at.date().and_hms_opt(minute / 60 % 24, minute % 60, 0).unwrap_or(at);
    let next = if today > at { today } else { today + Span::days(1) };
    next.and_local_timezone(Local).earliest().map_or(now + 3_600_000, |t| t.timestamp_millis())
}

/// The end of the night by the clock, or `None` by day. Minutes of the day, as the quiet hours of the phones have them.
pub(super) fn night_by_clock(now: i64, start: u32, end: u32) -> Option<i64> {
    let (start, end) = if start == end { (22 * 60, MORNING_HOUR * 60) } else { (start, end) };
    let minute = local(now).hour() * 60 + local(now).minute();
    let night = if start < end { (start..end).contains(&minute) } else { minute >= start || minute < end };
    night.then(|| next_morning(now, end))
}

/// What a run that is asked for may pass over.
#[derive(Clone, Debug, Default)]
pub(super) struct Ask {
    /// The owner asks: neither the night, the limit nor failed runs hold it.
    pub forced: bool,
    /// Once more what this run had.
    pub again: Option<String>,
}

pub(super) const NOTHING: &str = "nothing waits for this bot";

/// Takes what the next run gets, in the same step in which that run is written.
pub(super) fn take(store: &mut Store, bot: &Bot, ask: &Ask, working: bool, night: Option<i64>, merge: i64, now: i64) -> Result<Woke, String> {
    if working {
        return Err(if ask.forced { tr!("Bot już pracuje.", "The bot is already working.").into() } else { NOTHING.into() });
    }
    let runs = store.daily_counts.get(&bot.id).and_then(|m| m.get(&local_day_key(now))).copied().unwrap_or(0);
    let log = store.runs.get(&bot.id).cloned().unwrap_or_default();
    let state = store.wakes.entry(bot.id.clone()).or_default();
    if !ask.forced && (bot.spec.paused || hold(bot, state, Around { now, night, merge, working, runs }).0 != Hold::Ready) {
        return Err(NOTHING.into());
    }
    let mut by: Vec<Happening> = vec![];
    if ask.forced {
        // Runs that failed have used up what they got, so "try again" brings it back.
        let failed = log.iter().rev().filter(|r| r.woke.is_some()).take_while(|r| r.status == RunStatus::Failed).take(state.failures as usize);
        let named = log.iter().filter(|r| ask.again.as_deref() == Some(&r.id));
        for h in failed.chain(named).filter_map(|r| r.woke.as_ref()).flat_map(|w| &w.by) {
            if let Some(existing) = by.iter_mut().find(|b| b.key == h.key) {
                for id in &h.rules {
                    if !existing.rules.contains(id) {
                        existing.rules.push(id.clone());
                    }
                }
            } else {
                by.push(h.clone());
            }
        }
    }
    let room = BATCH.saturating_sub(by.len());
    let keys: BTreeSet<_> = by.iter().map(|h| h.key.clone()).collect();
    for h in &state.waiting {
        if let Some(existing) = by.iter_mut().find(|b| b.key == h.key) {
            for id in &h.rules {
                if !existing.rules.contains(id) {
                    existing.rules.push(id.clone());
                }
            }
        }
    }
    state.waiting.retain(|h| !keys.contains(&h.key));
    // A folder task must not be consumed by a GitHub report (or vice versa).
    let report = by.first().or_else(|| state.waiting.iter().find(|h| !h.held))
        .or_else(|| state.waiting.first()).is_some_and(|h| h.what.report_only());
    let mut left = room;
    state.waiting.retain(|h| {
        if left > 0 && h.what.report_only() == report {
            by.push(h.clone());
            left -= 1;
            false
        } else {
            true
        }
    });
    if state.waiting.len() < WAITING_MAX {
        state.told_full = false;
    }
    if by.is_empty() {
        return Err(if ask.forced { tr!("Nic nie czeka na tego bota.", "Nothing waits for this bot.").into() } else { NOTHING.into() });
    }
    let waited = wake_was_night(bot, &by, now);
    state.today(now).woken += 1;
    state.last_ms = now;
    if ask.forced {
        state.failures = 0;
    }
    Ok(Woke { by, night: waited })
}

/// Did it wait for the morning? More than an hour, and it came on another day or before the morning.
fn wake_was_night(bot: &Bot, by: &[Happening], now: i64) -> bool {
    bot.spec.wake.night
        && local(now).hour() < 12
        && by.iter().any(|h| now - h.at_ms > 3_600_000 && (local_day_key(h.at_ms) != local_day_key(now) || local(h.at_ms).hour() < MORNING_HOUR))
}

/// After a run that things had woken. True when the bot is not woken any more from now on.
pub(super) fn ended(store: &mut Store, run: &Run, status: RunStatus) -> bool {
    if run.woke.is_none() {
        return false;
    }
    let state = store.wakes.entry(run.bot_id.clone()).or_default();
    match status {
        RunStatus::Ok => state.failures = 0,
        RunStatus::Failed => state.failures = state.failures.saturating_add(1),
        _ => {}
    }
    status == RunStatus::Failed && state.failures == FAILURES
}

/// Canonical identifier of an event trigger on a bot.
pub(super) fn rule_id(trigger: &Trigger, project: &str) -> Option<String> {
    match trigger {
        Trigger::FileChange { .. } => {
            let f = folder::of(trigger, project)?;
            let glob = f.glob.replace('\\', "/");
            let mode = if f.added { "added" } else { "any" };
            Some(format!("file|{}|{glob}|{mode}", f.folder.display()))
        }
        Trigger::GitPush { branch } => (!project.is_empty()).then(|| match branch {
            Some(b) => format!("push|{project}|branch:{b}"),
            None => format!("push|{project}|any"),
        }),
        Trigger::GitPr => (!project.is_empty()).then(|| format!("pull|{project}")),
        Trigger::GitIssue { label } => (!project.is_empty()).then(|| format!("issue|{project}|{label}")),
        Trigger::TestResult { branch, failures_only } => (!project.is_empty()).then(|| format!("ci|{project}|{branch:?}|{failures_only}")),
        Trigger::Webhook { path } => Some(format!("webhook|{}", webhook::route(path).ok()?)),
        Trigger::Schedule { .. } | Trigger::Manual => None,
    }
}

fn trigger_matches(bot: &Bot, trigger: &Trigger, h: &Happening) -> bool {
    let s = &bot.spec;
    if !s.host.is_empty() && s.host != "local" {
        return false;
    }
    match (trigger, h.what) {
        (Trigger::FileChange { .. }, What::Added | What::Changed | What::Removed) => {
            folder::matches_happening(trigger, &s.project_path, h)
        }
        (Trigger::GitPush { branch }, What::Push) if !s.project_path.is_empty() => {
            let same_project = h.rules.is_empty()
                || h.rules.iter().any(|r| r.starts_with(&format!("push|{}|", s.project_path)));
            same_project && branch.as_ref().is_none_or(|b| b == &h.name)
        }
        (Trigger::GitPr, What::Pull) => same_source(h, "pull", &s.project_path),
        (Trigger::GitIssue { label }, What::Issue) => same_source(h, "issue", &s.project_path)
            && (label.is_empty() || h.github.as_ref().and_then(|d| d["labels"].as_array())
                .is_some_and(|labels| labels.iter().any(|l| l.as_str() == Some(label.as_str())))),
        (Trigger::TestResult { branch, failures_only }, What::TestResult) => same_source(h, "ci", &s.project_path)
            && h.github.as_ref().is_some_and(|d| {
                (!failures_only || d["failed"] == true)
                    && branch.as_ref().is_none_or(|b| d["branch"].as_str() == Some(b.as_str()))
            }),
        (Trigger::Webhook { path }, What::Call) => webhook::route(path).as_ref() == Ok(&h.name),
        _ => false,
    }
}

fn same_source(h: &Happening, kind: &str, project: &str) -> bool {
    !project.is_empty() && h.key.rsplit_once('|').is_some_and(|(source, _)| source == format!("{kind}|{project}"))
}

pub(super) fn matching_rules(bot: &Bot, h: &Happening) -> Vec<String> {
    let mut rules = Vec::new();
    for trigger in &bot.spec.triggers {
        if trigger_matches(bot, trigger, h)
            && let Some(id) = rule_id(trigger, &bot.spec.project_path)
            && !rules.contains(&id)
        {
            rules.push(id);
        }
    }
    rules
}

/// A bot that sleeps by its owner's choice does not catch up on that time, and what came from a source that its owner
/// took away does not wake it either.
pub(super) fn forget_paused(store: &mut Store) {
    let paused: BTreeSet<_> = store.bots.iter().filter(|b| b.spec.paused || !events::listens(b)).map(|b| b.id.clone()).collect();
    for (id, state) in &mut store.wakes {
        if paused.contains(id) {
            state.waiting.clear();
            state.troubles.clear();
            state.failures = 0;
            state.told_full = false;
        }
    }
    for bot in &store.bots {
        let Some(state) = store.wakes.get_mut(&bot.id) else { continue };
        let places = events::places(bot);
        state.troubles.retain(|source, _| places.contains(source));
        state.waiting.retain_mut(|h| {
            let rules = matching_rules(bot, h);
            if rules.is_empty() {
                false
            } else {
                h.rules = rules;
                true
            }
        });
        if state.waiting.len() < WAITING_MAX {
            state.told_full = false;
        }
    }
}

/// How the bot sleeps, for its screen.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub hold: Hold,
    pub until_ms: Option<i64>,
    pub waiting: usize,
    /// Since when the oldest of them waits.
    pub since_ms: Option<i64>,
    pub woken: u32,
    pub checks: u32,
    pub checked_ms: i64,
    /// Of the source that has been silent the longest.
    pub trouble: Option<SourceTrouble>,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SourceTrouble {
    pub source: String,
    #[serde(flatten)]
    pub trouble: Trouble,
}

impl Automations {
    fn around(&self, state: &super::StoreState, bot: &str, now: i64) -> Around {
        Around {
            now,
            night: self.night_until(),
            merge: self.merge_ms,
            working: state.active_runs.contains_key(bot),
            runs: state.data.daily_counts.get(bot).and_then(|m| m.get(&local_day_key(now))).copied().unwrap_or(0),
        }
    }

    pub(super) fn night_until(&self) -> Option<i64> {
        *self.night.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// `None` for a bot that nothing wakes.
    pub fn wake_view(&self, bot: &Bot) -> Option<View> {
        if !events::listens(bot) {
            return None;
        }
        let now = now_ms();
        let store = self.store.lock().ok()?;
        let mut state = store.data.wakes.get(&bot.id).cloned().unwrap_or_default();
        state.today(now);
        let (hold, until_ms) = hold(bot, &state, self.around(&store, &bot.id, now));
        Some(View {
            hold,
            until_ms,
            waiting: state.waiting.len(),
            since_ms: state.waiting.iter().map(|h| h.at_ms).min(),
            woken: state.woken,
            checks: state.checks,
            checked_ms: state.checked_ms,
            trouble: state.troubles.into_iter().min_by_key(|(_, t)| t.since_ms).map(|(source, trouble)| SourceTrouble { source, trouble }),
        })
    }

    /// Something happened. Returns the keys there was no room for: they have to come again.
    pub(super) fn happened(&self, bot_id: &str, new: Vec<Happening>, now: i64) -> Result<BTreeSet<String>, String> {
        let working = self.store.lock().map_err(|_| "automations state poisoned")?.active_runs.get(bot_id).cloned();
        let (refused, tell_full) = self.with_store(|s| {
            let bot = s.bots.iter().find(|b| b.id == bot_id).ok_or("no such bot")?;
            if bot.spec.paused {
                return Ok((BTreeSet::new(), false));
            }
            let log = s.runs.get(bot_id).map(Vec::as_slice).unwrap_or_default();
            // The run that is on, or the one that has just ended.
            let beside = match &working {
                Some(id) => log.iter().find(|r| &r.id == id),
                None => log.iter().rev().find(|r| r.status != RunStatus::Skipped).filter(|r| r.ended_ms.is_some_and(|at| (0..AFTER_RUN_MS).contains(&(now - at)))),
            };
            let during = beside.is_some();
            let held = beside.and_then(|r| r.woke.as_ref()).is_some_and(Woke::is_after_itself);
            let known: BTreeSet<String> = log.iter().filter_map(|r| r.woke.as_ref()).flat_map(|w| &w.by).map(|h| h.key.clone()).collect();
            let state = s.wakes.entry(bot_id.to_string()).or_default();
            let mut refused = BTreeSet::new();
            for mut h in new {
                let own = matches!(h.what, What::Added | What::Changed | What::Removed);
                let rules = matching_rules(bot, &h);
                if rules.is_empty() {
                    continue;
                }
                h.rules = rules;
                if known.contains(&h.key) {
                    continue;
                }
                if let Some(w) = state.waiting.iter_mut().find(|w| w.key == h.key) {
                    for id in h.rules {
                        if !w.rules.contains(&id) {
                            w.rules.push(id);
                        }
                    }
                    continue;
                }
                // The same file once more: only its newest state counts.
                if let Some(w) = state.waiting.iter_mut().find(|w| own && w.what == h.what && w.name == h.name && w.folder == h.folder) {
                    (w.key, w.at_ms, w.held, w.rules) = (h.key, now, w.held && held, h.rules);
                    continue;
                }
                if state.waiting.len() >= WAITING_MAX {
                    refused.insert(h.key);
                    continue;
                }
                state.waiting.push(Happening { at_ms: now, during: during && own, held: held && own, ..h });
            }
            let tell_full = !refused.is_empty() && !state.told_full;
            if tell_full {
                state.told_full = true;
            }
            Ok((refused, tell_full))
        })?;
        if tell_full {
            self.tell(
                bot_id,
                "full",
                tr!(
                    "Kolejka bota jest pełna, więc nowe zdarzenia czekają na zwolnienie miejsca.",
                    "The bot's queue is full, so new events are waiting for room to free up."
                ).into(),
            );
        }
        Ok(refused)
    }

    /// A source was read. It costs nothing, so it is only counted; the next change writes it down.
    pub(super) fn looked(&self, bots: &[String], source: &str, now: i64) {
        let healed = {
            let Ok(mut state) = self.store.lock() else { return };
            let mut healed = false;
            for id in bots {
                let s = state.data.wakes.entry(id.clone()).or_default().today(now);
                s.checks = s.checks.saturating_add(1);
                s.checked_ms = now;
                healed |= s.troubles.contains_key(source);
            }
            healed
        };
        if healed {
            let _ = self.with_store(|s| {
                for id in bots {
                    if let Some(state) = s.wakes.get_mut(id) {
                        state.troubles.remove(source);
                    }
                }
                Ok(())
            });
        }
    }

    /// A source could not be read. The bot sleeps, and its owner hears of it once.
    pub(super) fn trouble(&self, bots: &[String], source: &str, text: &str, now: i64) {
        let told = self.with_store(|s| {
            let mut told = vec![];
            for id in bots {
                let state = s.wakes.entry(id.clone()).or_default();
                let t = state.troubles.entry(source.into()).or_insert_with(|| Trouble { since_ms: now, text: String::new(), looks: 0 });
                t.text = text.into();
                t.looks = t.looks.saturating_add(1);
                if t.looks == TELL_AFTER {
                    told.push(id.clone());
                }
            }
            Ok(told)
        });
        for id in told.unwrap_or_default() {
            self.tell(&id, "source", tr!(format!("Bot śpi, bo Desk nie może sprawdzić źródła. {text}"), format!("The bot sleeps, because Desk cannot check its source. {text}")));
        }
    }

    /// Says something about the waking of a bot where its owner hears of its runs. It is not a run, so no log has it.
    pub(super) fn tell(&self, bot_id: &str, what: &str, text: String) {
        let Some(bot) = self.list().into_iter().find(|b| b.id == bot_id) else { return };
        let now = now_ms();
        let run = Run {
            id: self.id(&format!("wake-{what}-")),
            bot_id: bot_id.into(),
            trigger: "event".into(),
            started_ms: now,
            ended_ms: Some(now),
            status: RunStatus::Skipped,
            summary: text,
            late: None,
            woke: None,
        };
        (self.notify)(&run, Some(&bot));
    }

    /// The bots that can start now, and when to ask again. A limit that is used up is said once a day.
    pub(super) fn ready(&self, now: i64) -> (Vec<String>, Option<i64>) {
        let (mut ready, mut next, mut limited) = (vec![], None::<i64>, vec![]);
        {
            let Ok(store) = self.store.lock() else { return (ready, next) };
            for bot in store.data.bots.iter().filter(|b| !b.spec.paused) {
                let Some(state) = store.data.wakes.get(&bot.id).filter(|s| !s.waiting.is_empty()) else { continue };
                match hold(bot, state, self.around(&store, &bot.id, now)) {
                    (Hold::Ready, _) => ready.push(bot.id.clone()),
                    (Hold::Limit, _) if state.told_limit != local_day_key(now) => limited.push((bot.id.clone(), state.waiting.len())),
                    (_, Some(until)) => next = Some(next.map_or(until, |n| n.min(until))),
                    _ => {}
                }
            }
        }
        for (id, waiting) in limited {
            let marked = self.with_store(|s| {
                s.wakes.entry(id.clone()).or_default().told_limit = local_day_key(now);
                Ok(())
            });
            if marked.is_ok() {
                self.tell(&id, "limit", tr!(
                    format!("Limit obudzeń na dziś wykorzystany. Czeka: {waiting}. Bot zajmie się tym jutro."),
                    format!("The limit of today is used up. Waiting: {waiting}. The bot takes it tomorrow.")
                ));
            }
        }
        (ready, next)
    }

    /// Runs the bot on what waits for it, and blocks until the agent finishes.
    pub(super) fn wake(&self, bot_id: &str, ask: Ask) -> Result<Run, String> {
        self.run(bot_id, "event", !ask.forced, Some(&ask))
    }

    /// "Wake now", or once more what the run `again` had.
    pub fn wake_now(&self, bot_id: &str, again: Option<String>) -> Result<Run, String> {
        self.wake(bot_id, Ask { forced: true, again })
    }

    /// "Run now", also at a run that failed: if things had woken that one, the bot gets them again.
    pub fn run_now(&self, bot_id: &str, again: Option<String>) -> Result<Run, String> {
        match again.filter(|id| self.runs(bot_id).iter().any(|r| &r.id == id && r.woke.is_some())) {
            Some(id) => self.wake_now(bot_id, Some(id)),
            None => self.run_blocking(bot_id, "manual", false),
        }
    }

    /// A try on the newest file that is already there.
    pub fn wake_try(&self, bot_id: &str) -> Result<Run, String> {
        let bot = self.list().into_iter().find(|b| b.id == bot_id).ok_or("no such bot")?;
        let found = bot.spec.triggers.iter().filter_map(|t| folder::of(t, &bot.spec.project_path)).find_map(|f| f.newest().map(|name| name.map(|name| (f.folder, name))).transpose());
        let (folder, name) = found.transpose()?.ok_or(tr!("W tym folderze nie ma jeszcze pasującego pliku.", "This folder has no matching file yet."))?;
        self.happened(bot_id, vec![Happening::new(self.id("try-"), What::Added, name).in_folder(&folder)], now_ms())?;
        self.wake_now(bot_id, None)
    }
}

/// Until when it is night, asked before each look.
pub(super) type Night = Arc<dyn Fn() -> Option<i64> + Send + Sync>;

/// Wakes the bots when their time has come. Every change of the store asks again, so nothing here has to be exact.
pub(super) fn start(engine: &Arc<Automations>, night: Night, report: events::Report) {
    let engine = engine.clone();
    let mut changes = engine.changes.subscribe();
    tauri::async_runtime::spawn(async move {
        loop {
            *engine.night.lock().unwrap_or_else(|e| e.into_inner()) = night();
            let now = now_ms();
            let (ready, next) = engine.ready(now);
            for id in ready {
                let (engine, report) = (engine.clone(), report.clone());
                tauri::async_runtime::spawn_blocking(move || match engine.wake(&id, Ask::default()) {
                    Err(e) if e != NOTHING && e != "no such bot" => report(e),
                    _ => {}
                });
            }
            let wait = next.map_or(LOOK_EVERY, |at| Duration::from_millis(u64::try_from(at - now).unwrap_or(0).max(50)).min(LOOK_EVERY));
            tokio::select! {
                changed = changes.changed() => if changed.is_err() { break },
                () = tokio::time::sleep(wait) => {}
            }
        }
    });
}

/// The words the owner gave to the triggers that this run is about.
pub(super) fn tasks(bot: &Bot, woke: &Woke) -> Vec<String> {
    let mut matched = BTreeSet::new();
    for h in &woke.by {
        if h.rules.is_empty() {
            matched.extend(matching_rules(bot, h));
        } else {
            matched.extend(h.rules.iter().cloned());
        }
    }
    let mut tasks = Vec::new();
    for t in &bot.spec.triggers {
        let Trigger::FileChange { task, .. } = t else { continue };
        let task = task.trim();
        if task.is_empty() {
            continue;
        }
        if rule_id(t, &bot.spec.project_path).is_some_and(|id| matched.contains(&id))
            && !tasks.iter().any(|existing| existing == task)
        {
            tasks.push(task.to_string());
        }
    }
    tasks
}

/// How a run that things had woken is called in the log.
pub(super) fn trigger_of(woke: &Woke) -> &'static str {
    woke.by.iter().find(|h| h.what.report_only()).or_else(|| woke.by.first()).map_or("event", |h| h.what.trigger())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::automations::{BotRunner, BotSpec, RunRequest, full_prompt};
    use chrono::NaiveDate;
    use std::path::Path;
    use std::sync::Mutex;

    /// Fails while `Mutex` holds true, and remembers its prompts.
    struct Fake(Mutex<bool>, Mutex<Vec<String>>);
    impl BotRunner for Fake {
        fn run(&self, req: &RunRequest) -> Result<String, String> {
            self.1.lock().unwrap().push(full_prompt(req));
            if *self.0.lock().unwrap() { Err("the model did not answer".into()) } else { Ok("done".into()) }
        }
    }

    type Told = Arc<Mutex<Vec<String>>>;

    // A full path has a drive on Windows, and a bot takes only a full path.
    const INVOICES: &str = if cfg!(windows) { "C:/invoices" } else { "/invoices" };
    const CONTRACTS: &str = if cfg!(windows) { "C:/contracts" } else { "/contracts" };

    fn engine(dir: &Path) -> (Automations, Arc<Fake>, Told) {
        let fake = Arc::new(Fake(Mutex::new(false), Mutex::new(vec![])));
        let told: Told = Arc::default();
        let sink = told.clone();
        let engine = Automations::new(dir, fake.clone(), Arc::new(move |run, bot| {
            if bot.is_some() && run.id.starts_with("wake-") {
                sink.lock().unwrap().push(run.summary.clone());
            }
        }));
        (engine, fake, told)
    }

    fn at(day: u32, hour: u32, minute: u32) -> i64 {
        NaiveDate::from_ymd_opt(2026, 3, day).unwrap().and_hms_opt(hour, minute, 0).unwrap()
            .and_local_timezone(Local).unwrap().timestamp_millis()
    }

    fn file(name: &str) -> Happening {
        Happening::new(format!("{name}|1"), What::Added, name.into()).in_folder(Path::new(INVOICES))
    }

    fn listener(engine: &Automations, wake: Wake) -> Bot {
        engine.create(BotSpec {
            name: "test".into(),
            wake,
            triggers: vec![Trigger::FileChange { glob: "**/*.pdf".into(), folder: INVOICES.into(), added: true, task: "List the sums".into() }],
            ..BotSpec::default()
        }).unwrap()
    }

    fn names(run: &Run) -> Vec<&str> {
        run.woke.as_ref().unwrap().by.iter().map(|h| h.name.as_str()).collect()
    }

    fn state(engine: &Automations, id: &str) -> State {
        engine.store.lock().unwrap().data.wakes.get(id).cloned().unwrap_or_default()
    }

    #[test]
    fn things_that_come_together_are_one_run_and_never_come_twice() {
        let dir = tempfile::tempdir().unwrap();
        let (e, fake, _) = engine(dir.path());
        let bot = listener(&e, Wake::default());
        let noon = at(2, 12, 0);
        e.happened(&bot.id, vec![file("a.pdf")], noon).unwrap();
        e.happened(&bot.id, vec![file("a.pdf"), file("b.pdf")], noon + 30_000).unwrap();
        assert_eq!(e.ready(noon + 60_000), (vec![], Some(noon + MERGE_MS)));
        assert_eq!(e.ready(noon + MERGE_MS).0, vec![bot.id.clone()]);

        // Desk closes before the run: what waits is on the disk.
        let (e, fake2, _) = engine(dir.path());
        assert_eq!(e.ready(noon + MERGE_MS).0, vec![bot.id.clone()]);
        let run = e.wake_now(&bot.id, None).unwrap();
        assert_eq!((names(&run), run.trigger.as_str()), (vec!["a.pdf", "b.pdf"], "file-change"));
        let prompt = fake2.1.lock().unwrap()[0].clone();
        assert!(prompt.contains(r#"{"name":"a.pdf","what":"added"}"#) && prompt.contains("/invoices") && prompt.contains("List the sums"), "{prompt}");
        assert!(fake.1.lock().unwrap().is_empty());

        // Seen again after a restart: it is the same thing.
        let (e, ..) = engine(dir.path());
        e.happened(&bot.id, vec![file("a.pdf")], now_ms()).unwrap();
        assert!(state(&e, &bot.id).waiting.is_empty());
        assert!(e.wake(&bot.id, Ask::default()).is_err_and(|err| err == NOTHING));
        assert_eq!(e.runs(&bot.id).len(), 1, "a bot with nothing to do leaves nothing in the log");
    }

    #[test]
    fn a_file_that_is_still_being_written_holds_the_run_but_not_for_ever() {
        let dir = tempfile::tempdir().unwrap();
        let (e, ..) = engine(dir.path());
        let bot = listener(&e, Wake::default());
        let noon = at(2, 12, 0);
        let big = |size: u32| Happening::new(format!("big.pdf|{size}"), What::Added, "big.pdf".into()).in_folder(Path::new(INVOICES));
        e.happened(&bot.id, vec![big(1)], noon).unwrap();
        e.happened(&bot.id, vec![file("other.pdf")], noon).unwrap();
        e.happened(&bot.id, vec![big(2)], noon + MERGE_MS - 1_000).unwrap();
        assert_eq!(state(&e, &bot.id).waiting.len(), 2, "one file is one thing");
        assert_eq!(e.ready(noon + MERGE_MS).0, Vec::<String>::new());
        assert_eq!(e.ready(noon + MERGE_MS + CALM_MS).0, vec![bot.id.clone()]);
        e.happened(&bot.id, vec![big(3)], noon + 2 * MERGE_MS - 1).unwrap();
        assert_eq!(e.ready(noon + 2 * MERGE_MS).0, vec![bot.id.clone()]);
    }

    #[test]
    fn the_night_the_limit_and_the_pace_hold_and_the_owner_can_wake_anyway() {
        let dir = tempfile::tempdir().unwrap();
        let (e, _, told) = engine(dir.path());
        let bot = listener(&e, Wake { limit: 1, ..Wake::default() });
        let evening = at(2, 23, 0);
        assert_eq!(night_by_clock(evening, 1320, 420), Some(at(3, 7, 0)));
        assert_eq!(night_by_clock(at(3, 3, 0), 0, 0), Some(at(3, 7, 0)), "without hours of its own");
        assert_eq!(night_by_clock(at(3, 7, 0), 1320, 420), None);
        *e.night.lock().unwrap() = Some(at(3, 7, 0));
        e.happened(&bot.id, vec![file("a.pdf"), file("b.pdf")], evening).unwrap();
        assert_eq!(e.ready(evening + MERGE_MS), (vec![], Some(at(3, 7, 0))));
        *e.night.lock().unwrap() = None;
        assert_eq!(e.ready(at(3, 7, 0)).0, vec![bot.id.clone()]);

        // The day has its one run: the next thing waits and is said once.
        let now = now_ms();
        e.wake_now(&bot.id, None).unwrap();
        e.happened(&bot.id, vec![file("c.pdf")], now - MERGE_MS).unwrap();
        for _ in 0..2 {
            assert!(e.ready(now).0.is_empty());
        }
        assert_eq!(told.lock().unwrap().len(), 1);
        assert_eq!(e.wake_view(&bot).unwrap().hold, Hold::Limit);
        assert!(e.wake(&bot.id, Ask::default()).is_err());
        assert_eq!(names(&e.wake_now(&bot.id, None).unwrap()), ["c.pdf"]);

        let hourly = listener(&e, Wake { pace: Pace::Hourly, ..Wake::default() });
        e.happened(&hourly.id, vec![file("a.pdf")], now - MERGE_MS).unwrap();
        e.wake(&hourly.id, Ask::default()).unwrap();
        let later = now_ms();
        e.happened(&hourly.id, vec![file("b.pdf")], later).unwrap();
        assert!(e.ready(later + MERGE_MS).0.is_empty());
        // Tomorrow at noon: an hour later may be past midnight or in another limit. Today's noon may be minutes away.
        let tomorrow = next_morning(later, 0);
        assert_eq!(e.ready(next_morning(tomorrow, 12 * 60)).0, vec![hourly.id.clone()]);

        let daily = listener(&e, Wake { pace: Pace::Daily, ..Wake::default() });
        e.happened(&daily.id, vec![file("a.pdf")], at(4, 5, 0)).unwrap();
        assert!(!e.ready(at(4, 6, 59)).0.contains(&daily.id));
        assert!(e.ready(at(4, 7, 0)).0.contains(&daily.id));
    }

    #[test]
    fn three_failed_runs_stop_the_waking_and_nothing_is_lost() {
        let dir = tempfile::tempdir().unwrap();
        let (e, fake, told) = engine(dir.path());
        let bot = listener(&e, Wake::default());
        *fake.0.lock().unwrap() = true;
        let long_ago = now_ms() - 2 * MERGE_MS;
        for name in ["a.pdf", "b.pdf", "c.pdf"] {
            e.happened(&bot.id, vec![file(name)], long_ago).unwrap();
            assert_eq!(e.wake(&bot.id, Ask::default()).unwrap().status, RunStatus::Failed);
        }
        assert_eq!(told.lock().unwrap().len(), 1);
        e.happened(&bot.id, vec![file("d.pdf")], long_ago).unwrap();
        assert!(e.ready(now_ms()).0.is_empty());
        assert_eq!(e.wake_view(&bot).unwrap().hold, Hold::Stopped);

        *fake.0.lock().unwrap() = false;
        let run = e.wake_now(&bot.id, None).unwrap();
        assert_eq!(names(&run).into_iter().collect::<BTreeSet<_>>(), BTreeSet::from(["a.pdf", "b.pdf", "c.pdf", "d.pdf"]));
        assert_eq!(e.wake_view(&bot).unwrap().hold, Hold::Nothing);
        assert_eq!(names(&e.run_now(&bot.id, Some(run.id)).unwrap()).len(), 4, "a run can be repeated with what it had");
        assert!(e.run_now(&bot.id, None).unwrap().woke.is_none());
        assert!(e.run_now(&bot.id, Some("run-gone".into())).unwrap().woke.is_none());
    }

    #[test]
    fn a_bot_that_writes_in_its_folder_does_not_wake_itself_for_ever() {
        let dir = tempfile::tempdir().unwrap();
        let (e, ..) = engine(dir.path());
        let bot = listener(&e, Wake::default());
        let mut outcomes = vec![];
        e.happened(&bot.id, vec![file("from-the-owner.pdf")], now_ms() - 2 * MERGE_MS).unwrap();
        for i in 0..3 {
            let ran = e.wake(&bot.id, Ask::default()).is_ok();
            outcomes.push(ran);
            // Noticed a moment after the run that wrote it. The clock goes on for the next round.
            e.happened(&bot.id, vec![file(&format!("own-{i}.pdf"))], now_ms()).unwrap();
            e.with_store(|s| {
                s.wakes.get_mut(&bot.id).unwrap().waiting.iter_mut().for_each(|h| h.at_ms -= 2 * MERGE_MS);
                Ok(())
            }).unwrap();
        }
        assert_eq!(outcomes, [true, true, false], "once, because it may have been the owner's file");
        let view = e.wake_view(&bot).unwrap();
        assert_eq!((view.hold, view.waiting), (Hold::Own, 2));
        assert_eq!(names(&e.wake_now(&bot.id, None).unwrap()).len(), 2);
    }

    #[test]
    fn a_source_that_cannot_be_read_is_said_once_and_heals() {
        let dir = tempfile::tempdir().unwrap();
        let (e, _, told) = engine(dir.path());
        let bot = listener(&e, Wake::default());
        let ids = [bot.id.clone()];
        let here = folder::place(Path::new(INVOICES));
        for i in 0..6 {
            e.trouble(&ids, &here, "The folder is not there.", i);
            assert_eq!(told.lock().unwrap().len(), usize::from(i >= 2));
        }
        let trouble = e.wake_view(&bot).unwrap().trouble.unwrap();
        assert_eq!((trouble.source.as_str(), trouble.trouble.since_ms), (here.as_str(), 0));
        e.looked(&ids, "folder|/other", now_ms());
        assert!(e.wake_view(&bot).unwrap().trouble.is_some(), "another folder says nothing of this one");
        e.looked(&ids, &here, now_ms());
        let view = e.wake_view(&bot).unwrap();
        assert_eq!((view.trouble, view.checks), (None, 2));
    }

    #[test]
    fn a_pause_forgets_what_waited_and_a_flood_goes_in_parts() {
        let dir = tempfile::tempdir().unwrap();
        let (e, fake, _) = engine(dir.path());
        let bot = listener(&e, Wake::default());
        let many = (0..WAITING_MAX + 3).map(|i| file(&format!("{i}.pdf"))).collect();
        assert_eq!(e.happened(&bot.id, many, 0).unwrap().len(), 3, "what has no room has to come again");
        assert_eq!(names(&e.wake_now(&bot.id, None).unwrap()).len(), BATCH);
        assert_eq!(state(&e, &bot.id).waiting.len(), WAITING_MAX - BATCH);
        e.set_paused(&bot.id, true).unwrap();
        assert!(state(&e, &bot.id).waiting.is_empty());
        e.happened(&bot.id, vec![file("late.pdf")], 0).unwrap();
        assert!(state(&e, &bot.id).waiting.is_empty());

        // The owner takes the folder away from the bot, and with it what came there.
        e.set_paused(&bot.id, false).unwrap();
        e.happened(&bot.id, vec![file("a.pdf")], 0).unwrap();
        e.trouble(std::slice::from_ref(&bot.id), &folder::place(Path::new(INVOICES)), "away", 0);
        e.update(&bot.id, BotSpec {
            triggers: vec![Trigger::FileChange { glob: "*.pdf".into(), folder: CONTRACTS.into(), added: true, task: "Read it".into() }],
            ..bot.spec.clone()
        }).unwrap();
        let left = state(&e, &bot.id);
        assert!(left.waiting.is_empty() && left.troubles.is_empty());
        e.happened(&bot.id, vec![Happening::new("x".into(), What::Added, "x.pdf".into()).in_folder(Path::new(CONTRACTS))], 0).unwrap();
        e.wake_now(&bot.id, None).unwrap();
        let prompt = fake.1.lock().unwrap().last().unwrap().clone();
        assert!(prompt.contains("Read it") && prompt.contains("/contracts") && !prompt.contains("List the sums"), "{prompt}");
    }

    #[test]
    fn only_matching_rules_give_their_tasks_and_repeat_keeps_them() {
        let dir = tempfile::tempdir().unwrap();
        let (e, fake, _) = engine(dir.path());
        let bot = e.create(BotSpec {
            name: "test".into(),
            triggers: vec![
                Trigger::FileChange { glob: "**/*.pdf".into(), folder: INVOICES.into(), added: true, task: "Check PDF".into() },
                Trigger::FileChange { glob: "**/*.csv".into(), folder: INVOICES.into(), added: true, task: "Import CSV".into() },
            ],
            ..BotSpec::default()
        }).unwrap();
        let noon = at(2, 12, 0);
        e.happened(&bot.id, vec![file("a.pdf")], noon).unwrap();
        let run = e.wake_now(&bot.id, None).unwrap();
        let prompt = fake.1.lock().unwrap().last().unwrap().clone();
        assert!(prompt.contains("Check PDF") && !prompt.contains("Import CSV"), "PDF must not get CSV task: {prompt}");
        assert_eq!(run.woke.as_ref().unwrap().by[0].rules.len(), 1);

        // "Run again" keeps only the PDF task even after another rule is added on the same folder.
        e.update(&bot.id, BotSpec {
            triggers: vec![
                Trigger::FileChange { glob: "**/*.pdf".into(), folder: INVOICES.into(), added: true, task: "Check PDF".into() },
                Trigger::FileChange { glob: "**/*.csv".into(), folder: INVOICES.into(), added: true, task: "Import CSV".into() },
                Trigger::FileChange { glob: "**/*".into(), folder: INVOICES.into(), added: true, task: "Log any file".into() },
            ],
            ..bot.spec.clone()
        }).unwrap();
        e.run_now(&bot.id, Some(run.id)).unwrap();
        let repeated = fake.1.lock().unwrap().last().unwrap().clone();
        assert!(repeated.contains("Check PDF") && !repeated.contains("Import CSV") && !repeated.contains("Log any file"), "repeat must keep original rule only: {repeated}");

        // When two rules match the same file (even reported twice by separate watchers), bot gets both tasks once.
        e.happened(&bot.id, vec![file("both.pdf")], noon).unwrap();
        e.happened(&bot.id, vec![file("both.pdf")], noon + 1_000).unwrap();
        assert_eq!(state(&e, &bot.id).waiting.len(), 1);
        let both_run = e.wake_now(&bot.id, None).unwrap();
        let both_prompt = fake.1.lock().unwrap().last().unwrap().clone();
        assert_eq!(both_prompt.matches("Check PDF").count(), 1, "{both_prompt}");
        assert_eq!(both_prompt.matches("Log any file").count(), 1, "{both_prompt}");
        assert!(!both_prompt.contains("Import CSV"), "{both_prompt}");

        // Repeating the dual-rule run preserves both tasks once.
        e.run_now(&bot.id, Some(both_run.id)).unwrap();
        let both_repeated = fake.1.lock().unwrap().last().unwrap().clone();
        assert_eq!(both_repeated.matches("Check PDF").count(), 1, "{both_repeated}");
        assert_eq!(both_repeated.matches("Log any file").count(), 1, "{both_repeated}");
        assert!(!both_repeated.contains("Import CSV"), "{both_repeated}");
    }

    #[test]
    fn legacy_events_without_rule_ids_load_and_match_sensibly() {
        let dir = tempfile::tempdir().unwrap();
        let (e, _, _) = engine(dir.path());
        let bot = e.create(BotSpec {
            name: "test".into(),
            triggers: vec![
                Trigger::FileChange { glob: "**/*.pdf".into(), folder: INVOICES.into(), added: true, task: "Check PDF".into() },
                Trigger::FileChange { glob: "**/*.csv".into(), folder: INVOICES.into(), added: true, task: "Import CSV".into() },
                Trigger::FileChange { glob: "**/*".into(), folder: INVOICES.into(), added: true, task: "Log any file".into() },
            ],
            ..BotSpec::default()
        }).unwrap();
        let noon = at(2, 12, 0);
        // Simulate automations.json written before `rules` existed on Happening.
        let store_path = dir.path().join("automations.json");
        let mut raw: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&store_path).unwrap()).unwrap();
        raw["wakes"] = serde_json::json!({
            &bot.id: {
                "waiting": [
                    { "key": "/invoices/legacy.pdf|1", "what": "added", "name": "legacy.pdf", "folder": INVOICES, "atMs": noon }
                ]
            }
        });
        raw["runs"] = serde_json::json!({
            &bot.id: [
                {
                    "id": "run-legacy",
                    "botId": &bot.id,
                    "trigger": "file-change",
                    "startedMs": noon,
                    "endedMs": noon + 100,
                    "status": "ok",
                    "summary": "done",
                    "woke": {
                        "by": [
                            { "key": "/invoices/old.csv|1", "what": "added", "name": "old.csv", "folder": INVOICES, "atMs": noon }
                        ]
                    }
                }
            ]
        });
        std::fs::write(&store_path, serde_json::to_string_pretty(&raw).unwrap()).unwrap();

        let (reloaded, fake, _) = engine(dir.path());
        assert_eq!(state(&reloaded, &bot.id).waiting.len(), 1);
        assert!(state(&reloaded, &bot.id).waiting[0].rules.is_empty());

        reloaded.wake_now(&bot.id, None).unwrap();
        let prompt = fake.1.lock().unwrap().last().unwrap().clone();
        assert_eq!(prompt.matches("Check PDF").count(), 1, "{prompt}");
        assert_eq!(prompt.matches("Log any file").count(), 1, "{prompt}");
        assert!(!prompt.contains("Import CSV"), "{prompt}");

        // Repeating a legacy run without rule IDs matches all rules matching its source today.
        reloaded.run_now(&bot.id, Some("run-legacy".into())).unwrap();
        let repeated = fake.1.lock().unwrap().last().unwrap().clone();
        assert_eq!(repeated.matches("Import CSV").count(), 1, "{repeated}");
        assert_eq!(repeated.matches("Log any file").count(), 1, "{repeated}");
        assert!(!repeated.contains("Check PDF"), "{repeated}");
    }

    #[test]
    fn full_queue_tells_once_and_resets_when_room_opens() {
        let dir = tempfile::tempdir().unwrap();
        let (e, _, told) = engine(dir.path());
        let bot = listener(&e, Wake::default());
        let many = (0..WAITING_MAX + 2).map(|i| file(&format!("{i}.pdf"))).collect();
        assert_eq!(e.happened(&bot.id, many, 0).unwrap().len(), 2);
        assert_eq!(told.lock().unwrap().len(), 1, "human should see one sentence when queue fills");

        // Another overflow attempt while still full does not spam.
        assert_eq!(e.happened(&bot.id, vec![file("extra.pdf")], 0).unwrap().len(), 1);
        assert_eq!(told.lock().unwrap().len(), 1, "must not repeat on every attempt");

        // Free room, then fill up again -> tells once more.
        e.wake_now(&bot.id, None).unwrap();
        let refill = (0..BATCH + 1).map(|i| file(&format!("refill-{i}.pdf"))).collect();
        assert_eq!(e.happened(&bot.id, refill, 0).unwrap().len(), 1);
        assert_eq!(told.lock().unwrap().len(), 2);
    }

    #[test]
    fn saving_trigger_changes_rematches_all_waiting_events() {
        let dir = tempfile::tempdir().unwrap();
        let (e, ..) = engine(dir.path());
        let bot = e.create(BotSpec {
            name: "test".into(),
            project_path: "/repo".into(),
            triggers: vec![
                Trigger::FileChange { glob: "**/*.pdf".into(), folder: INVOICES.into(), added: true, task: "PDF".into() },
                Trigger::GitPush { branch: Some("main".into()) },
                Trigger::GitPr,
                Trigger::Webhook { path: "hook".into() },
            ],
            ..BotSpec::default()
        }).unwrap();
        let noon = at(2, 12, 0);
        e.happened(&bot.id, vec![
            file("a.pdf"),
            Happening::new("push|main|111".into(), What::Push, "main".into()),
            Happening::new("pull|/repo|42".into(), What::Pull, "42".into()),
            Happening::new("call-1".into(), What::Call, "/hook".into()),
        ], noon).unwrap();
        assert_eq!(state(&e, &bot.id).waiting.len(), 4);
        let pdf = format!("{INVOICES}/a.pdf|1");

        // Removing GitPush drops only the pending push; PR, webhook, and PDF stay.
        e.update(&bot.id, BotSpec {
            triggers: vec![
                Trigger::FileChange { glob: "**/*.pdf".into(), folder: INVOICES.into(), added: true, task: "PDF".into() },
                Trigger::GitPr,
                Trigger::Webhook { path: "hook".into() },
            ],
            ..bot.spec.clone()
        }).unwrap();
        let left: Vec<_> = state(&e, &bot.id).waiting.into_iter().map(|h| h.key).collect();
        assert_eq!(left, vec![pdf.as_str(), "pull|/repo|42", "call-1"]);

        // Removing GitPr drops the PR; webhook and PDF stay.
        e.update(&bot.id, BotSpec {
            triggers: vec![
                Trigger::FileChange { glob: "**/*.pdf".into(), folder: INVOICES.into(), added: true, task: "PDF".into() },
                Trigger::Webhook { path: "hook".into() },
            ],
            ..bot.spec.clone()
        }).unwrap();
        let left: Vec<_> = state(&e, &bot.id).waiting.into_iter().map(|h| h.key).collect();
        assert_eq!(left, vec![pdf.as_str(), "call-1"]);

        // Changing webhook path drops the old webhook call; PDF stays.
        e.update(&bot.id, BotSpec {
            triggers: vec![
                Trigger::FileChange { glob: "**/*.pdf".into(), folder: INVOICES.into(), added: true, task: "PDF".into() },
                Trigger::Webhook { path: "other".into() },
            ],
            ..bot.spec.clone()
        }).unwrap();
        let left: Vec<_> = state(&e, &bot.id).waiting.into_iter().map(|h| h.key).collect();
        assert_eq!(left, vec![pdf.as_str()]);

        // Changing glob in the same folder from PDF to CSV drops the pending PDF.
        e.update(&bot.id, BotSpec {
            triggers: vec![
                Trigger::FileChange { glob: "**/*.csv".into(), folder: INVOICES.into(), added: true, task: "CSV".into() },
                Trigger::Webhook { path: "other".into() },
            ],
            ..bot.spec.clone()
        }).unwrap();
        assert!(state(&e, &bot.id).waiting.is_empty());

        // Narrowing GitPush branch filter keeps matching branch + remaining triggers, drops non-matching branch.
        e.update(&bot.id, BotSpec {
            triggers: vec![
                Trigger::GitPush { branch: None },
                Trigger::Webhook { path: "other".into() },
            ],
            ..bot.spec.clone()
        }).unwrap();
        e.happened(&bot.id, vec![
            Happening::new("push|main|222".into(), What::Push, "main".into()),
            Happening::new("push|dev|333".into(), What::Push, "dev".into()),
            Happening::new("call-2".into(), What::Call, "/other".into()),
        ], noon).unwrap();
        e.update(&bot.id, BotSpec {
            triggers: vec![
                Trigger::GitPush { branch: Some("main".into()) },
                Trigger::Webhook { path: "other".into() },
            ],
            ..bot.spec.clone()
        }).unwrap();
        let left: Vec<_> = state(&e, &bot.id).waiting.into_iter().map(|h| h.key).collect();
        assert_eq!(left, vec!["push|main|222", "call-2"]);

        // Disabling (pausing) clears pending events so the bot will not wake.
        e.update(&bot.id, BotSpec {
            paused: true,
            triggers: vec![
                Trigger::GitPush { branch: Some("main".into()) },
                Trigger::Webhook { path: "other".into() },
            ],
            ..bot.spec.clone()
        }).unwrap();
        assert!(state(&e, &bot.id).waiting.is_empty());
        assert!(e.ready(noon + 2 * MERGE_MS).0.is_empty());
    }
}
