//! Accounts whose plan limit has just stopped a session, kept until the time the agent named ("resets Dec 25 at 11pm").
//! The usage readings do not know every account, and they come up to five minutes late: without this the next task would
//! go to the same account and fail the same way. Also: whether a session that got a task stopped before it did anything.

use crate::chat::ChatEvent;
use crate::usage::Window;
use chrono::{DateTime, Datelike, Days, Duration as Span, Local, NaiveDate, NaiveTime, TimeZone};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

const FILE: &str = "account-limits.json";
/// The agent did not say when the limit comes back.
const UNKNOWN_SECS: i64 = 15 * 60;
/// No plan has a longer window; a later date was misread.
const LONGEST_DAYS: i64 = 32;
/// An answer that merely speaks of limits is longer than the notice of the agent.
const NOTICE_CHARS: usize = 500;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Spent {
    pub agent: String,
    pub account: String,
    /// The limit counts only for models with this word in their name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// "5h" or "7d", like the usage readings.
    pub label: String,
    /// Unix seconds.
    pub until: i64,
    /// When the agent said it, Unix seconds.
    pub at: i64,
}

impl Spent {
    /// The key in `Availability::spent`.
    pub fn key(&self) -> String {
        let model = self.model.as_ref().map(|m| format!("/{m}")).unwrap_or_default();
        format!("account:{}{model}", self.account)
    }

    pub fn why(&self) -> String {
        let model = self.model.as_ref().map(|m| format!(" modelu {m}")).unwrap_or_default();
        format!("limit {}{model} wyczerpany do {}", self.label, when(self.until))
    }
}

pub fn when(until: i64) -> String {
    Local.timestamp_opt(until, 0).single().map_or_else(String::new, |t| t.format("%-d.%m %H:%M").to_string())
}

/// The agent says that the plan of the account is used up. Not a server that is busy for a moment, which clears by itself.
pub fn is_notice(text: &str) -> bool {
    let t = text.to_lowercase();
    text.chars().count() <= NOTICE_CHARS
        && !t.contains("not your usage limit")
        && (t.contains("hit your") && t.contains("limit")
            || ["usage limit", "usage_limit", "weekly limit", "5-hour limit", "session limit", "limit reached", "credits_required"].iter().any(|w| t.contains(w)))
}

/// "11pm", "3:45pm", "10:00".
fn clock(word: &str, next: Option<&str>) -> Option<NaiveTime> {
    let half = |w: &str| if w.ends_with("am") { Some(0) } else if w.ends_with("pm") { Some(12) } else { None };
    let own = half(word);
    let digits = if own.is_some() { &word[..word.len() - 2] } else { word };
    let add = own.or_else(|| next.filter(|n| matches!(*n, "am" | "pm")).and_then(half));
    // A bare number is a day, not an hour.
    if add.is_none() && !digits.contains(':') { return None; }
    let (hour, minute) = digits.split_once(':').unwrap_or((digits, "0"));
    let (hour, minute): (u32, u32) = (hour.parse().ok()?, minute.parse().ok()?);
    let hour = match add {
        Some(_) if !(1..=12).contains(&hour) => return None,
        Some(add) => hour % 12 + add,
        None => hour,
    };
    NaiveTime::from_hms_opt(hour, minute, 0)
}

fn month(word: &str) -> Option<u32> {
    let all = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    all.iter().position(|m| word.starts_with(m)).map(|i| i as u32 + 1)
}

fn weekday(word: &str) -> Option<u32> {
    let all = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
    all.iter().position(|d| word.starts_with(d)).map(|i| i as u32)
}

/// "in 3 days 4 hours", "in 2h 15m".
fn span(words: &[&str]) -> Option<Span> {
    let mut sum = Span::zero();
    let mut number = None;
    for word in words {
        let cut = word.find(|c: char| !c.is_ascii_digit()).unwrap_or(word.len());
        let (digits, unit) = word.split_at(cut);
        number = digits.parse::<i64>().ok().or(number);
        if unit.is_empty() { continue; }
        let Some(n) = number.take() else { break };
        let part = match unit.chars().next()? {
            'd' => Span::try_days(n)?,
            'h' => Span::try_hours(n)?,
            'm' => Span::try_minutes(n)?,
            's' => Span::try_seconds(n)?,
            'w' => Span::try_weeks(n)?,
            _ => break,
        };
        sum = sum.checked_add(&part)?;
    }
    (sum > Span::zero()).then_some(sum)
}

/// When the limit comes back, from the words of the agent at the time `said`. The agents write in the time of this
/// computer, so a zone in brackets says nothing new.
pub fn resets_at(text: &str, said: DateTime<Local>) -> Option<i64> {
    let t = text.to_lowercase();
    let rest = ["resets", "try again"].iter().find_map(|w| t.split_once(w)).map(|(_, rest)| rest)?;
    let rest = rest.split(['(', '\n', '·']).next()?;
    let words: Vec<&str> = rest.split([' ', ',', '\u{a0}', '\u{202f}']).map(|w| w.trim_matches('.')).filter(|w| !w.is_empty() && !matches!(*w, "at" | "on")).collect();
    let until = if words.first() == Some(&"in") {
        said.checked_add_signed(span(&words[1..])?)?
    } else {
        let (mut day, mut mon, mut week, mut year, mut time) = (None, None, None, None, None);
        for (i, word) in words.iter().enumerate() {
            if time.is_none() && let Some(t) = clock(word, words.get(i + 1).copied()) { time = Some(t); }
            else if mon.is_none() && let Some(m) = month(word) { mon = Some(m); }
            else if week.is_none() && let Some(d) = weekday(word) { week = Some(d); }
            else if let Ok(n) = word.trim_end_matches(['s', 't', 'n', 'd', 'r', 'h']).parse::<u32>() {
                if n > 2000 { year = Some(n as i32); } else if day.is_none() && mon.is_some() { day = Some(n); }
            }
        }
        let today = said.date_naive();
        let at = |date: NaiveDate, time: NaiveTime| Local.from_local_datetime(&date.and_time(time)).earliest();
        // Without an hour the whole day counts.
        let hour = time.unwrap_or(NaiveTime::from_hms_opt(23, 59, 0)?);
        match (mon.zip(day), week) {
            (Some((m, d)), _) => {
                let first = at(NaiveDate::from_ymd_opt(year.unwrap_or(today.year()), m, d)?, hour)?;
                if first <= said && year.is_none() { at(NaiveDate::from_ymd_opt(today.year() + 1, m, d)?, hour)? } else { first }
            }
            (None, Some(w)) => {
                let ahead = (w + 7 - today.weekday().num_days_from_monday()) % 7;
                let first = at(today.checked_add_days(Days::new(ahead.into()))?, hour)?;
                if first <= said { at(first.date_naive().checked_add_days(Days::new(7))?, hour)? } else { first }
            }
            (None, None) => {
                let first = at(today, time?)?;
                if first <= said { at(today.succ_opt()?, time?)? } else { first }
            }
        }
    };
    (until > said && until <= said + Span::try_days(LONGEST_DAYS)?).then(|| until.timestamp())
}

fn read(text: &str, agent: &str, account: &str, said: DateTime<Local>, resets: Option<i64>) -> Spent {
    let t = text.to_lowercase();
    let until = resets.or_else(|| resets_at(text, said)).unwrap_or(said.timestamp() + UNKNOWN_SECS);
    let label = if t.contains("week") { "7d" } else if t.contains("5-hour") || t.contains("session") || until - said.timestamp() <= 5 * 3600 { "5h" } else { "7d" };
    let model = ["opus", "sonnet", "haiku", "fable"].iter().find(|m| t.contains(&format!("{m} limit")) || t.contains(&format!("{m} weekly limit")));
    Spent { agent: agent.into(), account: account.into(), model: model.map(|m| m.to_string()), label: label.into(), until, at: said.timestamp() }
}

type Store = BTreeMap<String, Spent>;

fn load(support: &Path) -> Store {
    std::fs::read_to_string(support.join(FILE)).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default()
}

fn change(support: &Path, now: i64, f: impl FnOnce(&mut Store)) -> Result<(), String> {
    crate::accounts::with_store_lock(support, FILE, || {
        let mut all = load(support);
        all.retain(|_, s| s.until > now);
        f(&mut all);
        let text = serde_json::to_string_pretty(&all).map_err(|e| e.to_string())?;
        crate::accounts::write_atomic(&support.join(FILE), text.as_bytes())
    })
}

/// Keeps the limit an agent has just reported for the account. `resets`: its time, when the agent gave it as a number.
/// None: it is no such notice, or the limit is back already.
pub fn note(support: &Path, agent: &str, account: &str, text: &str, said: DateTime<Local>, resets: Option<i64>) -> Option<Spent> {
    if account.is_empty() || !is_notice(text) { return None; }
    let now = Local::now().timestamp();
    let spent = read(text, agent, account, said, resets.filter(|t| *t > said.timestamp()));
    if spent.until <= now { return None; }
    let kept = change(support, now, |all| {
        // A notice without a time must not cut short what is known.
        let known = all.get(&spent.key()).is_some_and(|old| old.until > spent.until && resets_at(text, said).is_none() && resets.is_none());
        if !known { all.insert(spent.key(), spent.clone()); }
    });
    if let Err(e) = kept { eprintln!("spent: the limit of {account} was not saved: {e}"); }
    Some(spent)
}

/// The account answered a message sent at `since`: its limit is back sooner than it said.
pub fn worked(support: &Path, account: &str, since: i64) {
    let key = format!("account:{account}");
    if load(support).get(&key).is_some_and(|s| s.at < since)
        && let Err(e) = change(support, Local::now().timestamp(), |all| { all.remove(&key); })
    {
        eprintln!("spent: the limit of {account} was not cleared: {e}");
    }
}

/// The account itself was asked at `at`. A limit that stopped a session before that and has room now was reset early.
pub fn measured(support: &Path, agent: &str, account: &str, at: i64, has_room: impl Fn(&Spent) -> bool) {
    let over = |s: &Spent| s.agent == agent && s.account == account && s.at < at && has_room(s);
    if load(support).values().any(over)
        && let Err(e) = change(support, Local::now().timestamp(), |all| all.retain(|_, s| !over(s)))
    {
        eprintln!("spent: the limit of {account} was not cleared: {e}");
    }
}

pub fn current(support: &Path) -> Vec<Spent> {
    let now = Local::now().timestamp();
    load(support).into_values().filter(|s| s.until > now).collect()
}

/// The usage readings with what the agents said: such an account is full, also when nothing else is known of it.
pub fn overlay(readings: &mut Vec<crate::accounts::AccountUsage>, spent: &[Spent], agents: &[String], exists: impl Fn(&Spent) -> bool) {
    for s in spent.iter().filter(|s| s.model.is_none() && agents.contains(&s.agent) && exists(s)) {
        let full = Window { label: s.label.clone(), used_percent: 100.0, resets_at: s.until as u64, group: None };
        let row = match readings.iter().position(|r| r.agent == s.agent && r.account_id == s.account) {
            Some(i) => &mut readings[i],
            None => {
                readings.push(crate::accounts::AccountUsage { account_id: s.account.clone(), agent: s.agent.clone(), windows: vec![] });
                readings.last_mut().expect("just pushed")
            }
        };
        match row.windows.iter_mut().find(|w| w.label == s.label && w.group.is_none()) {
            Some(w) => *w = full,
            None => row.windows.push(full),
        }
        // The account's own windows first, then the ones of model groups in their order.
        row.windows.sort_by_key(|w| (w.group.is_some(), w.group.is_none() && w.label != "5h"));
    }
}

// ── A chat as it goes ───────────────────────────────────────────────────────

/// Follows the events of one chat for the account that pays for it.
pub struct Follow {
    agent: String,
    account: String,
    since: i64,
    failed: bool,
    answered: bool,
    resets: Option<i64>,
}

impl Follow {
    pub fn new(agent: &str, account: Option<String>) -> Self {
        Self { agent: agent.into(), account: account.unwrap_or_default(), since: 0, failed: false, answered: false, resets: None }
    }

    pub fn see(&mut self, support: &Path, chat: &str, event: &ChatEvent) {
        match event {
            ChatEvent::TurnStart => (self.since, self.failed, self.answered, self.resets) = (Local::now().timestamp(), false, false, None),
            ChatEvent::ClaudeQuota { resets_at, .. } => self.resets = resets_at.map(|t| t as i64),
            ChatEvent::Error { message } => {
                self.failed = true;
                if is_notice(message) {
                    note(support, &self.agent, &self.account, message, Local::now(), self.resets);
                    settle(chat, Early::Stopped(message.clone()));
                }
            }
            // The CLI says the limit in place of an answer first, then as an error.
            ChatEvent::TextDelta { text } if is_notice(text) => {}
            ChatEvent::TextDelta { .. } | ChatEvent::ThinkingDelta { .. } | ChatEvent::ToolCall { .. } | ChatEvent::PermissionRequest { .. } => settle(chat, Early::Works),
            // A command that the CLI answers by itself uses no tokens and proves nothing.
            ChatEvent::Usage { output_tokens, .. } => self.answered |= *output_tokens > 0,
            ChatEvent::TurnEnd { interrupted, .. } => {
                if self.answered && !self.failed && !interrupted && !self.account.is_empty() { worked(support, &self.account, self.since); }
                settle(chat, Early::Works);
            }
            _ => {}
        }
    }
}

// ── The first moments of a session that got a task ──────────────────────────

#[derive(Debug, Clone, PartialEq, Eq)]
enum Early {
    Unknown,
    Works,
    Stopped(String),
}

static EARLY: Mutex<Option<HashMap<String, Early>>> = Mutex::new(None);

fn early<T>(f: impl FnOnce(&mut HashMap<String, Early>) -> T) -> T {
    f(EARLY.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_default())
}

/// Only the first thing that happens counts, and only in a chat that somebody watches.
fn settle(chat: &str, what: Early) {
    early(|all| if let Some(now) = all.get_mut(chat).filter(|now| **now == Early::Unknown) { *now = what; });
}

/// Watches a chat from before it gets its task.
pub struct Start(String);

impl Start {
    pub fn watch(chat: &str) -> Self {
        early(|all| all.insert(chat.into(), Early::Unknown));
        Self(chat.into())
    }

    /// The words of the agent, when the limit stopped it before it did anything. Returns as soon as it works.
    pub fn stopped(&self, wait: Duration) -> Option<String> {
        let until = Instant::now() + wait;
        loop {
            match early(|all| all.get(&self.0).cloned()) {
                Some(Early::Stopped(said)) => return Some(said),
                Some(Early::Unknown) if Instant::now() < until => std::thread::sleep(Duration::from_millis(100)),
                _ => return None,
            }
        }
    }
}

impl Drop for Start {
    fn drop(&mut self) {
        early(|all| all.remove(&self.0));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::accounts::AccountUsage;

    fn at(text: &str) -> DateTime<Local> {
        Local.from_local_datetime(&chrono::NaiveDateTime::parse_from_str(text, "%Y-%m-%d %H:%M").unwrap()).unwrap()
    }

    #[test]
    fn the_time_of_the_reset_is_read_from_the_words_of_the_agent() {
        // A Wednesday.
        let said = at("2026-12-23 11:50");
        for (text, want) in [
            ("You've hit your weekly limit · resets Dec 25 at 11pm", "2026-12-25 23:00"),
            ("You've hit your weekly limit · resets Dec 25, 11:30pm (Europe/Warsaw)", "2026-12-25 23:30"),
            ("You've hit your 5-hour limit · resets 8am (Europe/Warsaw)", "2026-12-24 08:00"),
            ("You've hit your limit · resets 3:45pm", "2026-12-23 15:45"),
            ("You've hit your limit · resets 12am", "2026-12-24 00:00"),
            ("You've hit your weekly limit · resets Fri 10:00", "2026-12-25 10:00"),
            ("You've hit your weekly limit · resets Wed 10:00", "2026-12-30 10:00"),
            ("You've hit your weekly limit · resets Jan 2 at 9am", "2027-01-02 09:00"),
            ("Limit resets in 3 hours", "2026-12-23 14:50"),
            ("You've hit your usage limit. Try again in 1 day 2 hours 5 minutes.", "2026-12-24 13:55"),
            ("You've hit your usage limit. Upgrade to Pro or try again at Dec 25th, 2026 3:04 PM.", "2026-12-25 15:04"),
        ] {
            assert_eq!(resets_at(text, said), Some(at(want).timestamp()), "{text}");
        }
        for text in ["You've hit your weekly limit", "resets soon", "resets Dec 99 at 11pm", "resets Aug 3 at 11pm", "connection reset by peer",
            "resets in 99999999999 days", "resets in 106751991167 days 106751991167 days", "resets in 99999999999999999999 h", "resets Dec 25 99999 at 11pm"] {
            assert_eq!(resets_at(text, said), None, "{text}");
        }
    }

    #[test]
    fn only_a_used_up_plan_is_a_notice() {
        for text in ["You've hit your weekly limit · resets Dec 25 at 11pm", "You’ve hit your usage limit.", "Claude usage limit reached", "credits_required"] { assert!(is_notice(text), "{text}"); }
        let long = format!("Opisałem, co robi weekly limit. {}", "x".repeat(600));
        for text in ["Server is temporarily limiting requests (not your usage limit)", "429 Too Many Requests", "syntax error", &long] { assert!(!is_notice(text), "{text}"); }
    }

    #[test]
    fn a_limit_is_kept_until_its_time_and_an_answer_ends_it_sooner() {
        let dir = tempfile::tempdir().unwrap();
        let now = Local::now();
        let said = "You've hit your weekly limit · resets in 3 days";
        assert!(note(dir.path(), "claude", "", said, now, None).is_none(), "whose limit it is, is not known");
        assert!(note(dir.path(), "claude", "firma2", "syntax error", now, None).is_none());
        assert!(note(dir.path(), "claude", "firma2", said, now - Span::days(4), None).is_none(), "it is back already");
        let kept = note(dir.path(), "claude", "firma2", said, now, None).unwrap();
        assert_eq!((kept.label.as_str(), kept.until, kept.key().as_str()), ("7d", (now + Span::days(3)).timestamp(), "account:firma2"));
        // The same without a time does not shorten it.
        note(dir.path(), "claude", "firma2", "You've hit your weekly limit", now, None);
        assert_eq!(current(dir.path()), [kept]);
        worked(dir.path(), "firma2", now.timestamp() - 60);
        assert_eq!(current(dir.path()).len(), 1, "that answer was asked for before the limit");
        worked(dir.path(), "firma2", now.timestamp() + 1);
        assert!(current(dir.path()).is_empty());
        // The limit of one model leaves the others.
        assert_eq!(note(dir.path(), "claude", "firma2", "You've hit your Opus limit · resets in 3 days", now, None).unwrap().key(), "account:firma2/opus");
        // The exact time of the CLI goes before its words.
        assert_eq!(note(dir.path(), "claude", "x", said, now, Some(now.timestamp() + 99)).unwrap().until, now.timestamp() + 99);
    }

    #[test]
    fn a_stopped_account_is_among_the_limits_even_when_no_reading_knows_it() {
        let spent = |account: &str, model: Option<&str>| Spent { agent: "claude".into(), account: account.into(), model: model.map(Into::into), label: "7d".into(), until: 900, at: 1 };
        let window = |label: &str, used: f64| Window { label: label.into(), used_percent: used, resets_at: 5, group: None };
        let mut rows = vec![AccountUsage { account_id: "claude-default".into(), agent: "claude".into(), windows: vec![window("5h", 33.0), window("7d", 64.0)] }];
        let all = [spent("firma2", None), spent("claude-default", Some("opus")), spent("removed", None)];
        overlay(&mut rows, &all, &["codex".into()], |_| true);
        assert_eq!(rows.len(), 1, "another agent was asked about");
        overlay(&mut rows, &all, &["claude".into()], |s| s.account != "removed");
        assert_eq!(rows[0].windows, [window("5h", 33.0), window("7d", 64.0)], "one model is not the whole account");
        assert_eq!((rows.len(), rows[1].account_id.as_str(), &rows[1].windows), (2, "firma2", &vec![Window { label: "7d".into(), used_percent: 100.0, resets_at: 900, group: None }]));
        overlay(&mut rows, &[spent("claude-default", None)], &["claude".into()], |_| true);
        assert_eq!(rows[0].windows[1].used_percent, 100.0);
    }

    #[test]
    fn a_session_that_the_limit_stops_at_once_is_told_from_one_that_works() {
        let dir = tempfile::tempdir().unwrap();
        let said = "You've hit your weekly limit · resets in 3 days";
        let text = |t: &str| ChatEvent::TextDelta { text: t.into() };
        let error = || ChatEvent::Error { message: said.into() };
        let end = || ChatEvent::TurnEnd { session_id: None, interrupted: false };
        let run = |chat: &str, account: &str, events: &[ChatEvent]| {
            let start = Start::watch(chat);
            let mut follow = Follow::new("claude", Some(account.into()));
            for event in events { follow.see(dir.path(), chat, event); }
            start.stopped(Duration::from_millis(1))
        };
        assert_eq!(run("spent-a", "firma2", &[ChatEvent::TurnStart, text(said), error(), end()]).as_deref(), Some(said));
        assert_eq!(current(dir.path())[0].account, "firma2");
        assert_eq!(run("spent-b", "other", &[ChatEvent::TurnStart, text("Czytam kod."), error(), end()]), None, "it has begun");
        assert_eq!(run("spent-c", "third", &[ChatEvent::TurnStart, ChatEvent::Error { message: "syntax error".into() }, end()]), None);
        assert_eq!(run("spent-d", "third", &[ChatEvent::TurnStart]), None, "nothing yet");
        assert_eq!(current(dir.path()).len(), 2);
    }
}
