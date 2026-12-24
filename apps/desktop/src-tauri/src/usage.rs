//! Plan usage limits per harness, read from local files only (no API calls,
//! no tokens):
//! - Claude Code passes `rate_limits` to the status line command. desk wraps
//!   the user's status line (see `STATUSLINE_SCRIPT`), saves that input to
//!   `state/<slug>.status` and then runs the user's own command unchanged.
//! - Codex writes `rate_limits` into `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`.
//!
//! A session only fetches Claude's limits when it works, so desk also asks
//! Anthropic itself every 5 minutes (`account`): the same usage request
//! `/usage` makes, with Claude Code's own login. No model, no tokens.

mod claude;
pub mod history;

pub use claude::Answer;

use serde::Serialize;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub const STATUSLINE_SCRIPT: &str = r#"#!/bin/sh
# Written by desk. Saves Claude Code's status line input (it carries the plan's
# rate limits) for desk, then runs your own status line command with it.
input=$(cat)
if [ -n "$DESK_SLUG" ] && [ -n "$DESK_STATE_DIR" ]; then
  tmp="$DESK_STATE_DIR/.$DESK_SLUG.status.$$"
  printf '%s' "$input" > "$tmp" && mv -f "$tmp" "$DESK_STATE_DIR/$DESK_SLUG.status"
fi
if [ -n "$DESK_STATUSLINE" ]; then
  printf '%s' "$input" | sh -c "$DESK_STATUSLINE"
fi
exit 0
"#;

/// `desk --desk-statusline`: what STATUSLINE_SCRIPT does, for Windows. Saves
/// the input, then runs the user's status line with the shell Claude Code
/// would use (Git Bash when installed, else PowerShell) and passes its output on.
pub fn run_statusline() {
    use std::io::{Read, Write};
    use std::process::{Command, Stdio};
    let mut input = String::new();
    let _ = std::io::stdin().read_to_string(&mut input);
    if let (Ok(slug), Ok(dir)) = (std::env::var("DESK_SLUG"), std::env::var("DESK_STATE_DIR"))
        && !slug.is_empty()
    {
        let dir = Path::new(&dir);
        let tmp = dir.join(format!(".{slug}.status.{}", std::process::id()));
        if std::fs::write(&tmp, &input).is_ok() {
            let _ = std::fs::rename(&tmp, dir.join(format!("{slug}.status")));
        }
    }
    let user = std::env::var("DESK_STATUSLINE").unwrap_or_default();
    if user.trim().is_empty() {
        return;
    }
    let mut cmd = if !cfg!(windows) {
        let mut c = Command::new("sh");
        c.args(["-c", &user]);
        c
    } else if let Some(bash) = git_bash_exe() {
        let mut c = Command::new(bash);
        c.args(["-c", &user]);
        c
    } else {
        let mut c = Command::new("powershell.exe");
        c.args(["-NoProfile", "-Command", &user]);
        c
    };
    if let Ok(mut child) = cmd.stdin(Stdio::piped()).stdout(Stdio::inherit()).spawn() {
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(input.as_bytes());
        }
        let _ = child.wait();
    }
}

pub fn git_bash_exe() -> Option<PathBuf> {
    if let Some(p) = std::env::var_os("CLAUDE_CODE_GIT_BASH_PATH") {
        return Some(PathBuf::from(p));
    }
    let program_files =
        std::env::var("ProgramFiles").unwrap_or_else(|_| r"C:\Program Files".into());
    let bash = Path::new(&program_files).join(r"Git\bin\bash.exe");
    bash.is_file()
        .then_some(bash)
        .or_else(|| crate::agents::which("bash"))
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Window {
    /// "5h" or "7d".
    pub label: String,
    pub used_percent: f64,
    /// Unix seconds.
    pub resets_at: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub agent: String,
    pub windows: Vec<Window>,
}

fn now() -> u64 {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    #[cfg(test)]
    let now = now + fake::LATER.get();
    now
}

/// The account and the clock of one test (each test runs in a thread of its own).
#[cfg(test)]
pub(crate) mod fake {
    use super::*;
    use std::cell::{Cell, RefCell};

    thread_local! {
        /// Seconds added to the clock.
        pub static LATER: Cell<u64> = const { Cell::new(0) };
        /// What the account answers; None: the request fails.
        pub static ANSWER: RefCell<Option<Value>> = const { RefCell::new(None) };
        pub static ASKED: Cell<usize> = const { Cell::new(0) };
    }

    pub fn answer(value: Option<Value>) {
        ANSWER.set(value);
    }

    pub fn wait(secs: u64) {
        LATER.set(LATER.get() + secs);
    }

    pub fn clock() -> u64 {
        now()
    }

    /// A made-up login in the config folder of an account.
    pub fn login(config_dir: &Path) {
        std::fs::create_dir_all(config_dir).unwrap();
        let text = serde_json::json!({"claudeAiOauth": {"accessToken": "made-up", "expiresAt": u64::MAX / 2}}).to_string();
        std::fs::write(config_dir.join(".credentials.json"), text).unwrap();
    }

    /// The time as the account writes it.
    pub fn iso(secs: u64) -> String {
        chrono::DateTime::from_timestamp(secs as i64, 0).unwrap().to_rfc3339()
    }
}

pub fn usage(agents: &[String], state_dir: &Path, home: &Path) -> Vec<Usage> {
    let now = now();
    agents
        .iter()
        .filter_map(|a| {
            let windows = match a.as_str() {
                "claude" => claude(state_dir, home, now),
                "codex" => codex(&home.join(".codex/sessions"), now),
                "agy" => agy_usage_json().and_then(|v| agy_windows(&v, now)),
                _ => None,
            }?;
            Some(Usage {
                agent: a.clone(),
                windows,
            })
        })
        .collect()
}

/// `agy usage --output-format json`: quota per model group. Each bucket reports what is
/// left; the plan view shows the worst group per window.
pub fn agy_usage_json() -> Option<Value> {
    use std::sync::{Mutex, OnceLock};
    use std::time::{Duration, Instant};
    static CACHE: OnceLock<Mutex<Option<(Instant, Option<Value>)>>> = OnceLock::new();
    let mut cached = CACHE.get_or_init(|| Mutex::new(None)).lock().ok()?;
    if let Some((at, value)) = cached.as_ref() {
        if at.elapsed() < Duration::from_secs(60) { return value.clone(); }
    }
    let value = read_agy_usage_json();
    *cached = Some((Instant::now(), value.clone()));
    value
}

fn read_agy_usage_json() -> Option<Value> {
    // New usage subcommand is read-only and never opens a login browser. Never
    // fall back to print /usage: older versions can bill it as a model prompt.
    let exe = crate::agents::which("agy")?;
    let v = crate::routing_runtime::capture(&exe, &["--version"], std::time::Duration::from_secs(5))?;
    let version = v.split_whitespace().find_map(|s| crate::update::parse_version(s.trim_start_matches("v")))?;
    if (version.major, version.minor, version.patch) < (1, 5, 22) { return None; }
    let text = crate::routing_runtime::capture(&exe, &["usage", "--output-format", "json"], std::time::Duration::from_secs(30))?;
    serde_json::from_str(&text).ok()
}

/// Quota buckets of `agy usage --output-format json` as (group, windows), a group being a
/// set of models that share a weekly and a 5-hour limit.
pub fn agy_groups(v: &Value, now: u64) -> Vec<(String, Vec<Window>)> {
    let groups = v.pointer("/command/data/groups").and_then(Value::as_array);
    groups
        .into_iter()
        .flatten()
        .filter_map(|g| {
            let name = g.get("name")?.as_str()?.to_string();
            let w: Vec<Window> = g
                .get("buckets")?
                .as_array()?
                .iter()
                .filter_map(|b| {
                    let label = match b.get("window")?.as_str()? {
                        "5h" => "5h",
                        "weekly" => "7d",
                        _ => return None,
                    };
                    if b.get("disabled").and_then(Value::as_bool) == Some(true) { return None; }
                    let fraction = b.get("remaining_fraction")?.as_f64()?;
                    if !fraction.is_finite() { return None; }
                    let used = ((1.0 - fraction) * 100.0).clamp(0.0, 100.0);
                    // A full 5h bucket has no reset time: nothing to wait for.
                    let at = b.get("reset_time").and_then(Value::as_str).and_then(iso_seconds).unwrap_or(now + 1);
                    if at <= now && used >= 99.5 { return None; }
                    Some(Window { label: label.into(), used_percent: used, resets_at: at })
                })
                .collect();
            Some((name, w))
        })
        .collect()
}

/// The worst group per window label.
pub fn agy_windows(v: &Value, now: u64) -> Option<Vec<Window>> {
    let mut worst: Vec<Window> = vec![];
    for (_, ws) in agy_groups(v, now) {
        for w in ws {
            match worst.iter_mut().find(|x| x.label == w.label) {
                Some(x) if x.used_percent >= w.used_percent => {}
                Some(x) => *x = w,
                None => worst.push(w),
            }
        }
    }
    worst.sort_by(|a, b| a.label.cmp(&b.label));
    (!worst.is_empty()).then_some(worst)
}

/// Spent groups of Antigravity as router keys (`agy/gemini`, `agy/other`).
pub fn agy_spent(v: &Value, now: u64) -> std::collections::BTreeMap<String, String> {
    let mut out = std::collections::BTreeMap::new();
    for (name, ws) in agy_groups(v, now) {
        if let Some(w) = ws.iter().find(|w| w.used_percent >= 99.5) {
            let key = if name.to_ascii_lowercase().contains("gemini") { "agy/gemini" } else { "agy/other" };
            out.insert(key.to_string(), format!("{} window full", w.label));
        }
    }
    out
}

#[cfg(not(test))]
const USAGE_URL: &str = "https://api.anthropic.com/api/oauth/usage";
/// Seconds of the wall clock, so that the sleep of the computer counts too.
const ACCOUNT_EVERY: u64 = 5 * 60;

/// Claude Code's login: the access token while it is valid. desk never
/// refreshes it (that would rotate the refresh token under Claude Code).
fn claude_token(home: &Path, config_dir: Option<&Path>, now: u64) -> Option<String> {
    // The keychain item belongs to the default login; a Desk-managed account
    // folder keeps its own `.credentials.json`.
    let json = if cfg!(target_os = "macos") && !cfg!(test) && config_dir.is_none() {
        let out = std::process::Command::new("/usr/bin/security")
            .args(["find-generic-password", "-s", "Claude Code-credentials", "-w"])
            .output()
            .ok()?;
        out.status.success().then(|| String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        None
    }
    .or_else(|| {
        let dir = config_dir.map(Path::to_path_buf).unwrap_or_else(|| {
            if cfg!(test) { home.join(".claude") } else { std::env::var_os("CLAUDE_CONFIG_DIR").map_or_else(|| home.join(".claude"), PathBuf::from) }
        });
        std::fs::read_to_string(dir.join(".credentials.json")).ok()
    })?;
    token_from(&serde_json::from_str(&json).ok()?, now)
}

pub fn token_from(creds: &Value, now: u64) -> Option<String> {
    let o = creds.get("claudeAiOauth")?;
    let expires_ms = o.get("expiresAt")?.as_u64()?;
    // A minute's margin: a token about to expire gets a 401 anyway.
    (expires_ms / 1000 > now + 60).then(|| o.get("accessToken")?.as_str().map(str::to_string))?
}

/// GET the usage with `curl` (on every system desk supports); the token goes
/// in on stdin, never on the command line where other programs could see it.
#[cfg(not(test))]
fn fetch_account(token: &str) -> Option<Value> {
    use std::io::Write;
    use std::process::{Command, Stdio};
    let mut cmd = Command::new("curl");
    cmd.args(["-sS", "--fail", "--max-time", "10", "-H", "@-", USAGE_URL])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = cmd.spawn().ok()?;
    let headers = format!("Authorization: Bearer {token}\nanthropic-beta: oauth-2025-04-20\nAccept: application/json\n");
    child.stdin.take()?.write_all(headers.as_bytes()).ok()?;
    let out = child.wait_with_output().ok()?;
    out.status.success().then(|| serde_json::from_slice(&out.stdout).ok())?
}

// Production polling must never run from the isolated test suite.
#[cfg(test)]
fn fetch_account(_token: &str) -> Option<Value> {
    fake::ASKED.set(fake::ASKED.get() + 1);
    fake::ANSWER.with_borrow(Clone::clone)
}

/// "2026-10-26T10:09:59.519952+00:00" (UTC, as the API sends it) -> Unix seconds.
pub fn iso_seconds(s: &str) -> Option<u64> {
    let (date, time) = s.split_once('T')?;
    let mut d = date.split('-').map(|x| x.parse::<i64>().ok());
    let (y, m, day) = (d.next()??, d.next()??, d.next()??);
    let hms = &time[..time.find(|c: char| c != ':' && !c.is_ascii_digit()).unwrap_or(time.len())];
    let mut t = hms.split(':').map(|x| x.parse::<i64>().ok());
    let (h, min, sec) = (t.next()??, t.next()??, t.next().flatten().unwrap_or(0));
    let offset = time.rfind(['+', '-']).filter(|&i| i >= 8).map_or(0, |i| {
        let sign = if &time[i..=i] == "-" { -1 } else { 1 };
        let mut o = time[i + 1..].split(':').map(|x| x.parse::<i64>().unwrap_or(0));
        sign * (o.next().unwrap_or(0) * 3600 + o.next().unwrap_or(0) * 60)
    });
    // Days from the civil date (Howard Hinnant's algorithm).
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    u64::try_from(days * 86_400 + h * 3600 + min * 60 + sec - offset).ok()
}

/// The last answer of the account, asked for at most every 5 minutes (also after a failure, which keeps the answer
/// before it). `config_dir` None is the default login; a Desk-managed account passes its folder.
fn account(home: &Path, config_dir: Option<&Path>, now: u64) -> Option<Answer> {
    use std::collections::HashMap;
    use std::sync::Mutex;
    /// When it was asked last, and its last good answer.
    type Cache = HashMap<PathBuf, (u64, Option<Answer>)>;
    static LAST: Mutex<Option<Cache>> = Mutex::new(None);
    let mut guard = LAST.lock().unwrap_or_else(|e| e.into_inner());
    let last = guard.get_or_insert_with(HashMap::new);
    let key = config_dir.map_or_else(|| home.join(".claude"), Path::to_path_buf);
    if last.get(&key).is_none_or(|(asked, _)| asked.abs_diff(now) >= ACCOUNT_EVERY) {
        let got = claude_token(home, config_dir, now).and_then(|t| fetch_account(&t)).and_then(|v| Answer::new(v, now));
        let known = last.remove(&key).and_then(|(_, answer)| answer);
        last.insert(key.clone(), (now, got.or(known)));
    }
    last.get(&key)?.1.clone()
}

/// The last answer of a Claude account; see `account` for how often it is asked.
pub fn claude_answer(dir: &Path, is_default: bool, home: &Path) -> Option<Answer> {
    account(home, (!is_default).then_some(dir), now())
}

/// Limits of one account folder (see `accounts.rs`). The default account is
/// read as before (status line files of every session plus the login).
/// A Desk-managed Claude account has no status files of its own, so only its
/// login is asked; a Codex one reads the rollouts under its `CODEX_HOME`.
pub fn usage_for_account(
    agent: &str,
    dir: &Path,
    is_default: bool,
    state_dir: &Path,
    home: &Path,
) -> Option<Vec<Window>> {
    let now = now();
    match (agent, is_default) {
        ("claude", true) => claude(state_dir, home, now),
        ("claude", false) => account(home, Some(dir), now).map(|a| a.windows(now)).filter(|w| !w.is_empty()),
        ("codex", _) => codex(&dir.join("sessions"), now),
        _ => None,
    }
}

/// The limits of the default account: its own answer, and what its sessions have
/// learned since then (see `claude.rs`).
fn claude(state_dir: &Path, home: &Path, now: u64) -> Option<Vec<Window>> {
    use std::collections::HashMap;
    use std::sync::Mutex;
    static FILES: Mutex<Option<HashMap<PathBuf, claude::Files>>> = Mutex::new(None);
    // Before the question: what the files say by then is older than the answer.
    let files = FILES
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get_or_insert_with(HashMap::new)
        .entry(state_dir.to_path_buf())
        .or_default()
        .look(state_dir, now);
    let w = claude::merge(&files, account(home, None, now).as_ref(), now);
    (!w.is_empty()).then_some(w)
}

/// Per window label, the latest of readings whose age is not known: usage in a
/// window mostly grows, and a reset moves `resets_at` on by hours. So the later
/// window wins, and in the same one (reset times differ by rounding only) the
/// higher share. A limit reset before its time breaks this rule, so readings
/// with a known age go through `claude::merge`. 5h comes before 7d.
pub fn freshest(readings: impl IntoIterator<Item = Vec<Window>>) -> Vec<Window> {
    let mut out: Vec<Window> = Vec::new();
    for w in readings.into_iter().flatten() {
        match out.iter_mut().find(|o| o.label == w.label) {
            Some(o)
                if if w.resets_at.abs_diff(o.resets_at) < 3600 {
                    w.used_percent > o.used_percent
                } else {
                    w.resets_at > o.resets_at
                } =>
            {
                *o = w
            }
            Some(_) => {}
            None => out.push(w),
        }
    }
    out.sort_by_key(|w| if w.label == "5h" { 0 } else { 1 });
    out
}

pub fn claude_windows(status: &Value, now: u64) -> Option<Vec<Window>> {
    let rl = status.get("rate_limits")?;
    let w: Vec<Window> = [("five_hour", "5h"), ("seven_day", "7d")]
        .iter()
        .filter_map(|(key, label)| {
            let x = rl.get(key)?;
            window(
                label,
                x.get("used_percentage")?.as_f64()?,
                x.get("resets_at")?,
                now,
            )
        })
        .collect();
    (!w.is_empty()).then_some(w)
}

/// Newest rollout with a `rate_limits` event; only the last few files are read.
fn codex(sessions: &Path, now: u64) -> Option<Vec<Window>> {
    let mut files = Vec::new();
    collect_rollouts(sessions, 3, &mut files);
    files.sort_by_key(|f| std::cmp::Reverse(f.0));
    files.iter().take(10).find_map(|(_, p)| {
        let text = std::fs::read_to_string(p).ok()?;
        text.lines()
            .rev()
            .filter(|l| l.contains("\"rate_limits\""))
            .find_map(|l| {
                let v: Value = serde_json::from_str(l).ok()?;
                codex_windows(v.get("payload")?.get("rate_limits")?, now)
            })
    })
}

/// Walk YYYY/MM/DD newest first, collecting rollout files from at most a few days.
fn collect_rollouts(dir: &Path, depth: usize, out: &mut Vec<(SystemTime, PathBuf)>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<_> = entries.flatten().map(|e| e.path()).collect();
    entries.sort();
    entries.reverse();
    for p in entries {
        if out.len() >= 10 {
            return;
        }
        if depth > 0 && p.is_dir() {
            collect_rollouts(&p, depth - 1, out);
        } else if p.extension().is_some_and(|x| x == "jsonl")
            && let Ok(t) = p.metadata().and_then(|m| m.modified())
        {
            out.push((t, p));
        }
    }
}

pub fn codex_windows(rl: &Value, now: u64) -> Option<Vec<Window>> {
    let w: Vec<Window> = ["primary", "secondary"]
        .iter()
        .filter_map(|key| {
            let x = rl.get(key)?;
            let minutes = x.get("window_minutes")?.as_u64()?;
            let label = if minutes <= 24 * 60 {
                format!("{}h", minutes / 60)
            } else {
                format!("{}d", minutes / (24 * 60))
            };
            window(
                &label,
                x.get("used_percent")?.as_f64()?,
                x.get("resets_at")?,
                now,
            )
        })
        .collect();
    (!w.is_empty()).then_some(w)
}

/// A window whose reset time has passed no longer says anything: skip it.
fn window(label: &str, used: f64, resets_at: &Value, now: u64) -> Option<Window> {
    let resets_at = resets_at
        .as_u64()
        .or_else(|| resets_at.as_f64().map(|f| f as u64))?;
    (resets_at > now).then(|| Window {
        label: label.to_string(),
        used_percent: used,
        resets_at,
    })
}

/// The user's own status line command from ~/.claude/settings.json. desk's
/// `--settings` replaces it, so the wrapper runs it. A project's
/// `.claude/settings*.json` is not followed: desk would run a command chosen
/// by whoever wrote that repository.
pub fn user_statusline(home: &Path) -> Option<String> {
    let text = std::fs::read_to_string(home.join(".claude/settings.json")).ok()?;
    let v: Value = serde_json::from_str(&text).ok()?;
    let sl = v.get("statusLine")?;
    (sl.get("type")?.as_str()? == "command")
        .then(|| sl.get("command")?.as_str().map(str::to_string))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn claude_rate_limits_from_status_line_input() {
        let v = json!({"model": {}, "rate_limits": {
            "five_hour": {"used_percentage": 42.5, "resets_at": 2000},
            "seven_day": {"used_percentage": 18, "resets_at": 999}
        }});
        let w = claude_windows(&v, 1000).unwrap();
        assert_eq!(w.len(), 1, "expired 7d window dropped");
        assert_eq!(w[0].label, "5h");
        assert_eq!(w[0].used_percent, 42.5);
        assert!(claude_windows(&json!({"model": {}}), 0).is_none());
    }

    #[test]
    fn codex_rate_limits_from_rollout_event() {
        let rl = json!({"primary": {"used_percent": 23.0, "window_minutes": 300, "resets_at": 5000},
                        "secondary": {"used_percent": 4.0, "window_minutes": 10080, "resets_at": 9000}});
        let w = codex_windows(&rl, 1000).unwrap();
        assert_eq!(w[0].label, "5h");
        assert_eq!(w[1].label, "7d");
        assert_eq!(w[1].used_percent, 4.0);
    }

    #[test]
    fn reads_newest_codex_rollout_and_status_files() {
        let tmp = tempfile::tempdir().unwrap();
        let day = tmp.path().join(".codex/sessions/2026/10/25");
        std::fs::create_dir_all(&day).unwrap();
        let line = json!({"type": "event_msg", "payload": {"type": "token_count", "rate_limits":
            {"primary": {"used_percent": 7.0, "window_minutes": 300, "resets_at": u64::MAX / 2}}}});
        std::fs::write(
            day.join("rollout-a.jsonl"),
            format!("{{}}\n{line}\n{{\"x\":1}}\n"),
        )
        .unwrap();
        let state = tmp.path().join("state");
        std::fs::create_dir_all(&state).unwrap();
        std::fs::write(
            state.join("p-1.status"),
            json!({"rate_limits": {"five_hour": {"used_percentage": 50, "resets_at": u64::MAX / 2}}}).to_string(),
        )
        .unwrap();
        let u = usage(
            &["claude".into(), "codex".into(), "shell".into()],
            &state,
            tmp.path(),
        );
        assert_eq!(u.len(), 2);
        assert_eq!(u[0].windows[0].used_percent, 50.0);
        assert_eq!(u[1].windows[0].used_percent, 7.0);
    }

    #[test]
    fn usage_per_account_folder() {
        let tmp = tempfile::tempdir().unwrap();
        let day = tmp.path().join("acc2/sessions/2026/10/25");
        std::fs::create_dir_all(&day).unwrap();
        let line = json!({"payload": {"rate_limits":
            {"primary": {"used_percent": 33.0, "window_minutes": 300, "resets_at": u64::MAX / 2}}}});
        std::fs::write(day.join("rollout-a.jsonl"), format!("{line}\n")).unwrap();
        let w = usage_for_account("codex", &tmp.path().join("acc2"), false, tmp.path(), tmp.path()).unwrap();
        assert_eq!(w[0].used_percent, 33.0);
        // Another folder has no sessions: no reading, not the first account's.
        assert!(usage_for_account("codex", &tmp.path().join("acc3"), false, tmp.path(), tmp.path()).is_none());
        // A Claude account folder without a login has no reading either.
        assert!(usage_for_account("claude", &tmp.path().join("acc4"), false, tmp.path(), tmp.path()).is_none());
    }

    #[test]
    fn idle_sessions_old_limits_lose_to_fresh_ones() {
        let w = |label: &str, used: f64, resets_at: u64| Window { label: label.into(), used_percent: used, resets_at };
        let got = freshest([
            vec![w("7d", 75.0, 9000)],                // idle since this morning
            vec![w("5h", 13.0, 30_000), w("7d", 80.0, 9000)], // working now
            vec![w("5h", 40.0, 12_000)],              // before the last 5h reset
            vec![w("7d", 76.0, 9000)],
        ]);
        assert_eq!(got, vec![w("5h", 13.0, 30_000), w("7d", 80.0, 9000)]);
        assert!(freshest(Vec::<Vec<Window>>::new()).is_empty());
        // Same window, reset times rounded differently: the higher share wins.
        let got = freshest([vec![w("7d", 80.0, 9000)], vec![w("7d", 84.0, 8999)]]);
        assert_eq!(got, vec![w("7d", 84.0, 8999)]);
    }

    /// A default account with a made-up login, and the files its sessions write.
    struct Desk {
        dir: tempfile::TempDir,
        week: u64,
    }

    impl Desk {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            fake::login(&dir.path().join(".claude"));
            std::fs::create_dir_all(dir.path().join("state")).unwrap();
            Self { dir, week: fake::clock() + 4 * 86_400 }
        }

        /// What the status line of a session writes every 10 seconds, also while the session is idle.
        fn session(&self, slug: &str, used: f64) {
            let text = json!({"rate_limits": {"seven_day": {"used_percentage": used, "resets_at": self.week}}}).to_string();
            std::fs::write(self.dir.path().join(format!("state/{slug}.status")), text).unwrap();
        }

        fn account(&self, used: f64) {
            fake::answer(Some(json!({"five_hour": null, "seven_day": {"utilization": used, "resets_at": fake::iso(self.week)}})));
        }

        /// The used share of the week, as every screen gets it.
        fn week(&self) -> Option<f64> {
            let of = |w: Vec<Window>| w.into_iter().find(|w| w.label == "7d").map(|w| w.used_percent);
            let (state, home) = (self.dir.path().join("state"), self.dir.path());
            let account = usage_for_account("claude", &home.join(".claude"), true, &state, home).and_then(of);
            let agent = usage(&["claude".into()], &state, home).pop().and_then(|u| of(u.windows));
            assert_eq!(account, agent, "both ways to read the limit agree");
            account
        }
    }

    #[test]
    fn a_limit_reset_before_its_time_shows_within_five_minutes() {
        let desk = Desk::new();
        desk.session("idle", 98.0);
        desk.account(98.0);
        assert_eq!(desk.week(), Some(98.0));
        // The owner resets the limit by hand: the time of the next reset stays, the idle session repeats its old number.
        desk.account(2.0);
        fake::wait(299);
        desk.session("idle", 98.0);
        assert_eq!((desk.week(), fake::ASKED.get()), (Some(98.0), 1), "the account is asked at most every 5 minutes");
        fake::wait(1);
        assert_eq!((desk.week(), fake::ASKED.get()), (Some(2.0), 2));
        // A session that works now is newer than the answer, the idle one is not.
        fake::wait(60);
        desk.session("idle", 98.0);
        desk.session("works", 3.0);
        assert_eq!((desk.week(), fake::ASKED.get()), (Some(3.0), 2));
    }

    #[test]
    fn a_reset_limit_without_a_next_reset_time_is_unused() {
        let desk = Desk::new();
        desk.session("idle", 98.0);
        fake::answer(Some(json!({"five_hour": null, "seven_day": {"utilization": 0.0, "resets_at": null}})));
        assert_eq!(desk.week(), Some(0.0));
        fake::wait(60);
        desk.session("works", 1.0);
        assert_eq!(desk.week(), Some(1.0), "the first work opens the window");
    }

    #[test]
    fn a_failed_question_keeps_the_last_answer() {
        let desk = Desk::new();
        desk.session("idle", 98.0);
        desk.account(2.0);
        assert_eq!(desk.week(), Some(2.0));
        for answer in [None, Some(json!({"error": "overloaded"}))] {
            fake::answer(answer);
            fake::wait(300);
            desk.session("idle", 98.0);
            assert_eq!(desk.week(), Some(2.0));
        }
        assert_eq!(fake::ASKED.get(), 3);
        // A session that worked since then knows better.
        fake::wait(60);
        desk.session("works", 5.0);
        assert_eq!(desk.week(), Some(5.0));
    }

    #[test]
    fn without_any_answer_the_session_that_changed_last_decides() {
        let desk = Desk::new();
        fake::answer(None);
        desk.session("idle", 98.0);
        desk.session("works", 97.0);
        assert_eq!(desk.week(), Some(98.0), "nobody knows yet which one is newer");
        fake::wait(60);
        desk.session("idle", 98.0);
        desk.session("works", 1.0);
        assert_eq!(desk.week(), Some(1.0));
        fake::wait(60);
        assert_eq!(desk.week(), Some(1.0));
    }

    #[test]
    fn a_session_of_another_account_does_not_pass_for_this_one() {
        let desk = Desk::new();
        desk.account(2.0);
        assert_eq!(desk.week(), Some(2.0));
        fake::wait(60);
        let text = json!({"rate_limits": {"seven_day": {"used_percentage": 90, "resets_at": desk.week + 86_400}}}).to_string();
        std::fs::write(desk.dir.path().join("state/other.status"), text).unwrap();
        assert_eq!(desk.week(), Some(2.0));
    }

    #[test]
    fn reads_the_account_usage_answer() {
        assert_eq!(iso_seconds("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(iso_seconds("2026-10-26T10:09:59.519952+00:00"), Some(1_793_009_399));
        assert_eq!(iso_seconds("2026-10-26T12:09:59+02:00"), Some(1_793_009_399));
        assert_eq!(iso_seconds("nonsense"), None);
        let v = json!({
            "five_hour": {"utilization": 12.0, "resets_at": "2026-10-26T10:09:59.519952+00:00"},
            "seven_day": {"utilization": 84.0, "resets_at": "2026-10-28T02:59:59.519975+00:00"},
            "seven_day_opus": null
        });
        let w = Answer::new(v, 1_792_960_000).unwrap().windows(1_792_960_000);
        assert_eq!((w[0].label.as_str(), w[0].used_percent, w[0].resets_at), ("5h", 12.0, 1_793_009_399));
        assert_eq!((w[1].label.as_str(), w[1].used_percent), ("7d", 84.0));
    }

    #[test]
    fn uses_only_a_valid_login() {
        let creds = |expires_ms: u64| json!({"claudeAiOauth": {"accessToken": "tok", "expiresAt": expires_ms}});
        assert_eq!(token_from(&creds(2_000_000), 1000).as_deref(), Some("tok"));
        assert_eq!(token_from(&creds(1_030_000), 1000), None, "about to expire");
        assert_eq!(token_from(&json!({}), 1000), None);
    }

    /// `cargo test live_usage -- --ignored --nocapture` prints this machine's limits.
    #[test]
    #[ignore]
    fn live_usage() {
        let home = crate::env::home();
        let state = crate::env::support_dir().join("state");
        println!(
            "{:?}",
            usage(&["claude".into(), "codex".into()], &state, &home)
        );
    }

    #[test]
    fn follows_only_the_user_statusline() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        std::fs::create_dir_all(home.join(".claude")).unwrap();
        assert_eq!(user_statusline(&home), None);
        std::fs::write(
            home.join(".claude/settings.json"),
            r#"{"statusLine":{"type":"command","command":"~/.claude/statusline.sh"}}"#,
        )
        .unwrap();
        assert_eq!(
            user_statusline(&home).as_deref(),
            Some("~/.claude/statusline.sh")
        );
    }

    #[test]
    fn agy_quota_groups_become_windows_and_spent_keys() {
        let v = json!({"command": {"data": {"groups": [
            {"name": "Gemini Models", "buckets": [
                {"window": "weekly", "remaining_fraction": 0.0, "reset_time": "2026-12-26T15:43:31Z"},
                {"window": "5h", "remaining_fraction": 0.64, "reset_time": "2026-12-20T20:22:25Z"}]},
            {"name": "Claude and GPT models", "buckets": [
                {"window": "weekly", "remaining_fraction": 0.5, "reset_time": "2026-12-27T10:32:30Z"},
                {"window": "5h", "remaining_fraction": 1}]}
        ]}}});
        let now = 1_700_000_000;
        let w = agy_windows(&v, now).unwrap();
        assert_eq!(w.len(), 2);
        let weekly = w.iter().find(|x| x.label == "7d").unwrap();
        assert_eq!(weekly.used_percent, 100.0);
        let spent = agy_spent(&v, now);
        assert!(spent.contains_key("agy/gemini") && !spent.contains_key("agy/other"));
    }
}
