//! Starting at an hour the owner has confirmed, once or every day.
use super::def::minute_of_day;
use chrono::{Days, Local, TimeZone};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// Later than this the start is missed: the night it was meant for is over.
const LATE_MS: i64 = 60 * 60_000;

fn default_plan_reserve() -> u8 { 30 }
fn default_stop_after_empty() -> bool { true }

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub project: PathBuf,
    pub id: String,
    /// The version the owner saw. Another one does not start by itself.
    pub hash: String,
    pub at: String,
    pub daily: bool,
    /// `None`: it will not start any more, `why` says what happened.
    pub next_ms: Option<i64>,
    #[serde(default)]
    pub why: Option<String>,
    /// Minimum remaining limit % required for scheduled start (0 disables).
    #[serde(default = "default_plan_reserve")]
    pub min_limit_reserve_pct: u8,
    /// Pause schedule after 3 consecutive empty runs.
    #[serde(default = "default_stop_after_empty")]
    pub stop_after_empty_runs: bool,
    /// Number of consecutive empty runs recorded for this schedule.
    #[serde(default)]
    pub consecutive_empty_runs: u32,
}

/// The same for the card.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanView {
    pub at: String,
    pub daily: bool,
    pub next_ms: Option<i64>,
    /// The workflow has changed since: the owner has to confirm the hour again.
    pub stale: bool,
    pub why: Option<String>,
    pub min_limit_reserve_pct: u8,
    pub stop_after_empty_runs: bool,
    pub consecutive_empty_runs: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Due {
    No,
    Now,
    Missed,
}

/// The first time after `after_ms` when the clock shows `at`.
pub fn next(at: &str, after_ms: i64) -> Option<i64> {
    let minute = minute_of_day(at)?;
    let today = Local.timestamp_millis_opt(after_ms).single()?.date_naive();
    let on = |day, minute: u16| Local.from_local_datetime(&(today + Days::new(day)).and_hms_opt((minute / 60).into(), (minute % 60).into(), 0)?).earliest();
    (0..3u64)
        // In spring one hour does not exist: then the one after it.
        .filter_map(|day| on(day, minute).or_else(|| on(day, minute + 60)))
        .map(|t| t.timestamp_millis())
        .find(|t| *t > after_ms)
}

pub fn due(plan: &Plan, now_ms: i64) -> Due {
    match plan.next_ms {
        Some(t) if now_ms - t > LATE_MS => Due::Missed,
        Some(t) if now_ms >= t => Due::Now,
        _ => Due::No,
    }
}

impl Plan {
    pub fn of(&self, project: &Path, id: &str) -> bool {
        self.project == project && self.id == id
    }

    /// `hash`: of the version that is on the disk now.
    pub fn view(&self, hash: &str) -> PlanView {
        PlanView {
            at: self.at.clone(),
            daily: self.daily,
            next_ms: self.next_ms,
            stale: self.hash != hash,
            why: self.why.clone(),
            min_limit_reserve_pct: self.min_limit_reserve_pct,
            stop_after_empty_runs: self.stop_after_empty_runs,
            consecutive_empty_runs: self.consecutive_empty_runs,
        }
    }

    /// After a start, or instead of one: every day it comes back, once it is over.
    pub fn go_on(&mut self, why: Option<String>, now_ms: i64) {
        self.next_ms = next(&self.at, now_ms).filter(|_| self.daily);
        self.why = why;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Timelike;

    fn at(month: u32, day: u32, h: u32, m: u32) -> i64 {
        Local.with_ymd_and_hms(2026, month, day, h, m, 0).unwrap().timestamp_millis()
    }

    #[test]
    fn the_next_start_is_today_or_tomorrow() {
        assert_eq!(next("23:00", at(12, 22, 21, 10)), Some(at(12, 22, 23, 0)));
        assert_eq!(next("23:00", at(12, 22, 23, 0)), Some(at(12, 23, 23, 0)));
        assert_eq!(next("06:30", at(12, 31, 22, 0)).map(|t| Local.timestamp_millis_opt(t).unwrap().format("%Y-%m-%d %H:%M").to_string()).as_deref(), Some("2027-01-01 06:30"));
        assert_eq!(next("25:00", at(12, 22, 21, 10)), None);
    }

    /// 23 or 25 hours apart, but always the same hour on the clock.
    #[test]
    fn the_hour_stays_the_same_when_the_clocks_change() {
        for (month, day) in [(3, 28), (3, 29), (10, 24), (10, 25)] {
            let found = Local.timestamp_millis_opt(next("23:00", at(month, day, 23, 0)).unwrap()).unwrap();
            assert_eq!((found.hour(), found.format("%-d").to_string()), (23, (day + 1).to_string()));
            // The hour that may not exist is not a lost day.
            let night = next("02:30", at(month, day, 1, 0)).unwrap();
            assert!(night - at(month, day, 1, 0) <= 3 * 60 * 60_000, "{month}-{day}");
        }
    }

    #[test]
    fn an_hour_late_is_too_late() {
        let start = at(12, 22, 23, 0);
        let plan = Plan { project: "/p".into(), id: "n".into(), hash: "h".into(), at: "23:00".into(), daily: false, next_ms: Some(start), why: None, min_limit_reserve_pct: 30, stop_after_empty_runs: true, consecutive_empty_runs: 0 };
        let after = |min: i64| due(&plan, start + min * 60_000);
        assert_eq!([after(-1), after(0), after(59), after(61)], [Due::No, Due::Now, Due::Now, Due::Missed]);
        assert_eq!(due(&Plan { next_ms: None, ..plan }, start), Due::No);
    }
}
