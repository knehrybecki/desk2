//! The limits of a Claude account from its two sources: the answer of the account itself, and the status lines of the
//! sessions. A session writes its status line every 10 seconds with the numbers it got last, however old they are, so
//! the time of the file says nothing. Nor is the higher number the newer one, because a limit can be reset before its
//! time. A number is as new as the session's last reply, or its start when it never replied; later as new as the moment
//! Desk saw it change. A session belongs to the account in whose folder its conversation is.
use super::{Window, claude_windows, freshest, iso_seconds};
use crate::router::SPENT_PERCENT;
use serde_json::Value;
use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

/// How far back in a conversation the last reply is looked for.
const TAIL: u64 = 2 * 1024 * 1024;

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
                (resets_at > now).then(|| Window { label: (*label).into(), used_percent, resets_at, group: None })
            })
            .collect()
    }

    /// The weekly limits of single models, on top of the plan's own.
    pub fn models(&self, now: u64) -> Vec<Window> {
        let limits = self.value.get("limits").and_then(Value::as_array).into_iter().flatten();
        limits
            .filter(|l| l.get("kind").and_then(Value::as_str) == Some("weekly_scoped"))
            .filter_map(|l| {
                let model = l.get("scope")?.get("model")?;
                let name = ["display_name", "id"].iter().find_map(|k| model.get(k).and_then(Value::as_str))?;
                let resets_at = l.get("resets_at").and_then(Value::as_str).and_then(iso_seconds).unwrap_or(self.at + 7 * 86_400);
                let used_percent = l.get("percent")?.as_f64()?;
                (resets_at > now).then(|| Window { label: "7d".into(), used_percent, resets_at, group: Some(name.into()) })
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

/// One window as one session's status line says it.
#[derive(Debug, Clone)]
pub struct Reading {
    pub window: Window,
    /// Unix seconds: the number is at least this new. 0: its age is not known.
    pub at: u64,
    /// The config folder of the account that the session signs in with; None when the status line does not say.
    pub config_dir: Option<PathBuf>,
    session: String,
    api_ms: u64,
}

/// The status lines of the sessions, as Desk saw them change.
#[derive(Default)]
pub struct Files {
    looked: bool,
    seen: HashMap<(PathBuf, String), Reading>,
}

impl Files {
    pub fn look(&mut self, state_dir: &Path, now: u64) -> Vec<Reading> {
        if let Ok(dir) = std::fs::read_dir(state_dir) {
            let mut seen = HashMap::new();
            for path in dir.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "status")) {
                let status = std::fs::read(&path).ok().and_then(|text| serde_json::from_slice::<Value>(&text).ok());
                let Some(status) = status else {
                    // Not readable now: what it said before must not pass for news the next time.
                    seen.extend(self.seen.iter().filter(|((p, _), _)| *p == path).map(|(k, v)| (k.clone(), v.clone())));
                    continue;
                };
                let session = status.get("session_id").and_then(Value::as_str).unwrap_or_default().to_string();
                let api_ms = status.pointer("/cost/total_api_duration_ms").and_then(Value::as_u64).unwrap_or(0);
                let transcript = status.get("transcript_path").and_then(Value::as_str).map(Path::new);
                let mut age = None;
                for window in claude_windows(&status, 0).unwrap_or_default() {
                    let key = (path.clone(), window.label.clone());
                    let at = match self.seen.get(&key).filter(|old| old.session == session) {
                        // A new reply confirms or changes the number.
                        Some(old) if old.window == window && api_ms <= old.api_ms => old.at,
                        Some(_) => now,
                        None => {
                            // The conversation is read only for a window that still counts.
                            let known = if window.resets_at > now {
                                *age.get_or_insert_with(|| age_of(&path, &status, transcript, now))
                            } else {
                                0
                            };
                            if known > 0 { known } else if self.looked { now } else { 0 }
                        }
                    };
                    let config_dir = transcript.and_then(config_of);
                    seen.insert(key, Reading { window, at, config_dir, session: session.clone(), api_ms });
                }
            }
            self.seen = seen;
            self.looked = true;
        }
        self.seen.values().cloned().collect()
    }
}

/// The config folder that holds this conversation (`<folder>/projects/...`).
fn config_of(transcript: &Path) -> Option<PathBuf> {
    transcript.ancestors().find(|p| p.file_name().is_some_and(|n| n == "projects"))?.parent().map(Path::to_path_buf)
}

/// How new the numbers of a status line are at least: a session gets them when it starts and with every reply.
fn age_of(file: &Path, status: &Value, transcript: Option<&Path>, now: u64) -> u64 {
    let started = status.pointer("/cost/total_duration_ms").and_then(Value::as_u64).filter(|ms| *ms > 0).and_then(|ms| {
        let written = std::fs::metadata(file).ok()?.modified().ok()?;
        Some(written.duration_since(std::time::UNIX_EPOCH).ok()?.as_secs().saturating_sub(ms / 1000))
    });
    started.max(transcript.and_then(last_reply)).unwrap_or(0).min(now)
}

/// When the model last answered in this conversation. Only the time of the line is taken.
fn last_reply(transcript: &Path) -> Option<u64> {
    let mut file = std::fs::File::open(transcript).ok()?;
    let from = file.metadata().ok()?.len().saturating_sub(TAIL);
    file.seek(SeekFrom::Start(from)).ok()?;
    let mut tail = Vec::new();
    file.take(TAIL).read_to_end(&mut tail).ok()?;
    tail.rsplit(|byte| *byte == b'\n').find_map(|line| {
        let mark = br#""type":"assistant""#;
        line.windows(mark.len()).any(|part| part == mark).then_some(())?;
        let v: Value = serde_json::from_slice(line).ok()?;
        // Claude Code writes such lines itself too, for example when a limit stops it.
        let own = v.get("isApiErrorMessage").and_then(Value::as_bool) == Some(true)
            || v.pointer("/message/model").and_then(Value::as_str) == Some("<synthetic>");
        (v.get("type")?.as_str()? == "assistant" && !own).then(|| iso_seconds(v.get("timestamp")?.as_str()?))?
    })
}

/// The answer of the account goes first. A session counts when its number is newer than that answer and speaks of the
/// same window. Without any answer, the newest reading counts. Also says when the shown numbers were read.
pub fn merge(files: &[Reading], answer: Option<&Answer>, now: u64) -> (Vec<Window>, Option<u64>) {
    let said = answer.map(|a| a.windows(now)).unwrap_or_default();
    let mut read_at = None;
    let mut windows: Vec<Window> = WINDOWS
        .iter()
        .filter_map(|(key, label, _)| {
            let said = said.iter().find(|w| w.label == *label);
            // The time of a window that has not begun is not known yet.
            let time = said.filter(|_| answer.is_some_and(|a| a.resets_at(key).is_some())).map(|w| w.resets_at);
            let news = |r: &&Reading| {
                r.window.label == *label
                    && r.window.resets_at > now
                    && answer.is_none_or(|a| r.at > a.at)
                    && time.is_none_or(|t| t.abs_diff(r.window.resets_at) < 3600)
            };
            let last = files.iter().filter(news).map(|r| r.at).max();
            let newest = files.iter().filter(news).filter(|r| Some(r.at) == last).map(|r| vec![r.window.clone()]);
            let from_session = freshest(newest).pop();
            let at = if from_session.is_some() { last } else { said.and(answer).map(|a| a.at) };
            read_at = read_at.max(at.filter(|at| *at > 0));
            from_session.or_else(|| said.cloned())
        })
        .collect();
    windows.extend(answer.map(|a| a.models(now)).unwrap_or_default());
    (windows, read_at)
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
            assert_eq!(files.look(dir.path(), now).iter().map(|f| f.at).collect::<Vec<_>>(), [0]);
        }
    }

    #[test]
    fn a_full_limit_of_one_model_is_a_window_of_its_own() {
        let answer = Answer::new(json!({
            "five_hour": {"utilization": 3.0, "resets_at": null}, "seven_day": {"utilization": 54.0, "resets_at": null},
            "limits": [
                {"kind": "weekly_all", "percent": 54, "resets_at": null, "scope": null},
                {"kind": "weekly_scoped", "percent": 95, "resets_at": "1970-01-02T00:00:00Z", "scope": {"model": {"id": null, "display_name": "Fable"}}}
            ]}), 10).unwrap();
        let (windows, at) = merge(&[], Some(&answer), 20);
        let got: Vec<_> = windows.iter().map(|w| (w.label.as_str(), w.used_percent, w.group.as_deref())).collect();
        assert_eq!(got, [("5h", 3.0, None), ("7d", 54.0, None), ("7d", 95.0, Some("Fable"))]);
        assert_eq!(at, Some(10));
        assert_eq!(crate::usage::deciding(&windows).len(), 2, "one model's limit does not stop the account");
        assert!(answer.models(100_000).is_empty(), "expired");
    }
}
