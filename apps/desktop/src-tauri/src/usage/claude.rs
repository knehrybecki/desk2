//! The limits of a Claude account from its two sources: the answer of the account itself, and the status lines of the
//! sessions. A session writes its status line every 10 seconds with the numbers it got last, however old they are, so
//! the time of the file says nothing: only a number that has changed is news. Nor is the higher number the newer one,
//! because a limit can be reset before its time.
use super::{Window, claude_windows, freshest, iso_seconds};
use crate::router::SPENT_PERCENT;
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// The name in the answer, the label, the length in seconds.
const WINDOWS: [(&str, &str, u64); 2] = [("five_hour", "5h", 5 * 3600), ("seven_day", "7d", 7 * 86_400)];

/// What an account said about its limits, and when (Unix seconds).
#[derive(Debug, Clone)]
pub struct Answer {
    value: Value,
    pub at: u64,
}

impl Answer {
    /// None: the answer has no limits in it.
    pub fn new(value: Value, at: u64) -> Option<Self> {
        let answer = Self { value, at };
        WINDOWS.iter().any(|(key, ..)| answer.used(key).is_some()).then_some(answer)
    }

    fn used(&self, key: &str) -> Option<f64> {
        self.value.get(key)?.get("utilization")?.as_f64()
    }

    /// None: nothing was used since the reset, so the window has not begun.
    fn resets_at(&self, key: &str) -> Option<u64> {
        iso_seconds(self.value.get(key)?.get("resets_at")?.as_str()?)
    }

    /// The windows still open now. One that has not begun would last its whole length.
    pub fn windows(&self, now: u64) -> Vec<Window> {
        WINDOWS
            .iter()
            .filter_map(|(key, label, length)| {
                let used_percent = self.used(key)?;
                let resets_at = self.resets_at(key).unwrap_or(self.at + length);
                (resets_at > now).then(|| Window { label: (*label).into(), used_percent, resets_at })
            })
            .collect()
    }

    /// Whether the account can work again after the limit `label`, of one `model` or of all.
    pub fn has_room(&self, label: &str, model: Option<&str>) -> bool {
        let free = |used: f64| used < SPENT_PERCENT;
        if let Some(model) = model {
            return self.used(&format!("seven_day_{model}")).is_some_and(free);
        }
        WINDOWS.iter().any(|(key, l, _)| *l == label && self.used(key).is_some())
            && WINDOWS.iter().filter_map(|(key, ..)| self.used(key)).all(free)
    }
}

/// The status lines of the sessions, as Desk saw them change.
#[derive(Default)]
pub struct Files {
    looked: bool,
    seen: HashMap<(PathBuf, String), (Window, u64)>,
}

impl Files {
    /// Every number with the time Desk first saw it. 0: it was there before Desk looked, so its age is not known.
    pub fn look(&mut self, state_dir: &Path, now: u64) -> Vec<(Window, u64)> {
        if let Ok(dir) = std::fs::read_dir(state_dir) {
            let mut seen = HashMap::new();
            for path in dir.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "status")) {
                let status = std::fs::read(&path).ok().and_then(|text| serde_json::from_slice::<Value>(&text).ok());
                let Some(status) = status else {
                    // Not readable now: what it said before must not pass for news the next time.
                    seen.extend(self.seen.iter().filter(|((p, _), _)| *p == path).map(|(k, v)| (k.clone(), v.clone())));
                    continue;
                };
                for window in claude_windows(&status, 0).unwrap_or_default() {
                    let key = (path.clone(), window.label.clone());
                    let since = match self.seen.get(&key) {
                        Some((old, since)) if *old == window => *since,
                        None if !self.looked => 0,
                        _ => now,
                    };
                    seen.insert(key, (window, since));
                }
            }
            self.seen = seen;
            self.looked = true;
        }
        self.seen.values().cloned().collect()
    }
}

/// The answer of the account goes first. A session counts when its number changed after that answer and speaks of the
/// same window: sessions of other accounts write to the same folder. Without any answer, the last change counts.
pub fn merge(files: &[(Window, u64)], answer: Option<&Answer>, now: u64) -> Vec<Window> {
    let said = answer.map(|a| a.windows(now)).unwrap_or_default();
    WINDOWS
        .iter()
        .filter_map(|(key, label, _)| {
            let said = said.iter().find(|w| w.label == *label);
            // The time of a window that has not begun is not known yet.
            let time = said.filter(|_| answer.is_some_and(|a| a.resets_at(key).is_some())).map(|w| w.resets_at);
            let news = |(w, since): &&(Window, u64)| {
                w.label == *label
                    && w.resets_at > now
                    && answer.is_none_or(|a| *since > a.at)
                    && time.is_none_or(|t| t.abs_diff(w.resets_at) < 3600)
            };
            let last = files.iter().filter(news).map(|(_, since)| *since).max();
            let newest = files.iter().filter(news).filter(|(_, since)| Some(*since) == last).map(|(w, _)| vec![w.clone()]);
            freshest(newest).pop().or_else(|| said.cloned())
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_stopped_account_has_room_only_when_everything_it_measures_has() {
        let answer = |five: f64, week: f64| Answer::new(json!({"five_hour": {"utilization": five, "resets_at": null},
            "seven_day": {"utilization": week, "resets_at": null}, "seven_day_opus": {"utilization": 3.0}, "seven_day_sonnet": null}), 10).unwrap();
        assert!(answer(0.0, 2.0).has_room("7d", None));
        assert!(!answer(100.0, 2.0).has_room("7d", None), "another window is full");
        assert!(!answer(0.0, 99.5).has_room("5h", None));
        assert!(answer(100.0, 100.0).has_room("7d", Some("opus")));
        assert!(!answer(0.0, 0.0).has_room("7d", Some("sonnet")), "not measured");
        let only_five = Answer::new(json!({"five_hour": {"utilization": 1.0}, "seven_day": null}), 10).unwrap();
        assert!(only_five.has_room("5h", None) && !only_five.has_room("7d", None));
        assert!(Answer::new(json!({"five_hour": null, "seven_day": null}), 10).is_none());
    }

    #[test]
    fn a_file_that_could_not_be_read_for_a_moment_is_no_news() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("idle.status");
        let text = json!({"rate_limits": {"seven_day": {"used_percentage": 98, "resets_at": 9000}}}).to_string();
        let mut files = Files::default();
        for (now, content) in [(100, text.as_str()), (160, "{"), (220, text.as_str())] {
            std::fs::write(&path, content).unwrap();
            assert_eq!(files.look(dir.path(), now).iter().map(|f| f.1).collect::<Vec<_>>(), [0]);
        }
    }
}
