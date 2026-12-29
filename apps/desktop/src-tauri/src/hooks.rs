//! Claude Code hooks injected with `claude --settings <file>` (merged with the
//! user's own hooks, see docs/hooks.md). Each hook runs `desk-hook.sh` (on
//! Windows `desk.exe --desk-hook`, see `record`), which writes the event
//! payload to `state/<DESK_SLUG>.json`; desk watches that dir.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

const SCRIPT: &str = r#"#!/bin/sh
# Written by desk. Records the Claude Code session state for the desk app.
# Does nothing for sessions not started by desk.
# For PermissionRequest it then waits (bounded) for the decision file desk
# writes for exactly this request, and prints it; with no decision (timeout, desk
# not running) it prints nothing and Claude shows its normal terminal dialog.
[ -n "$DESK_SLUG" ] && [ -n "$DESK_STATE_DIR" ] || { cat >/dev/null; exit 0; }
payload=$(cat)
[ -n "$payload" ] || payload=null
mkdir -p "$DESK_STATE_DIR" || exit 0
# The word that Claude waits for input comes a minute after an answer and says nothing of what still works there, waits for approval, or wakes it.
if [ "$1" = Notification ]; then
  case $payload in *'"notification_type":"idle_prompt"'*)
    grep -q -e '^{"event":"PermissionRequest",' -e '"notification_type":"permission_prompt"' -e '"notification_type":"elicitation_dialog"' -e '^{"event":"Stop",.*"background_tasks":\[{' -e '^{"event":"Stop",.*"session_crons":\[{.*"recurring":false' "$DESK_STATE_DIR/$DESK_SLUG.json" 2>/dev/null && exit 0 ;;
  esac
fi
now=$(date +%s)
tmp="$DESK_STATE_DIR/.$DESK_SLUG.$$"
printf '{"event":"%s","ts":%s,"payload":%s}\n' "$1" "$now" "$payload" > "$tmp" &&
  mv -f "$tmp" "$DESK_STATE_DIR/$DESK_SLUG.json"
if [ "$1" = PermissionRequest ]; then
  alive="$DESK_STATE_DIR/desk.alive"
  # Desk refreshes the marker every 2 s while a phone can answer: wait only
  # for a fresh marker of a running Desk (not one left by a crash).
  [ -n "$(find "$alive" -mmin -1 2>/dev/null)" ] || exit 0
  pid=$(cat "$alive" 2>/dev/null)
  [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null || exit 0
  pend="$DESK_STATE_DIR/pending"
  (umask 077; mkdir -p "$pend") || exit 0
  id="$DESK_SLUG.$now.$$"
  req="$pend/$id.req"
  dec="$pend/$id.decision"
  trap 'rm -f "$req" "$req.tmp" "$req.closed" "$dec"' EXIT
  trap 'exit 0' HUP INT TERM
  (umask 077; printf '{"event":"PermissionRequest","ts":%s,"payload":%s}\n' "$now" "$payload" > "$req.tmp") &&
    mv -f "$req.tmp" "$req" || exit 0
  emit() {
    [ -f "$dec" ] || return 1
    word=$(cat "$dec")
    # Tells Desk that this answer was taken, before the request goes away.
    (umask 077; printf '%s' "$word" > "$pend/$id.taken")
    case $word in
      allow) printf '%s\n' '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}' ;;
      deny) printf '%s\n' '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny","message":"Denied from the Desk phone app"}}}' ;;
    esac
    return 0
  }
  i=0
  while [ "$i" -lt "${DESK_HOOK_WAIT:-55}" ]; do
    emit && exit 0
    # The phone disconnected or Desk locked: stop holding the terminal dialog.
    [ -f "$alive" ] || break
    sleep 1
    i=$((i + 1))
  done
  # Close the request first (Desk refuses answers once .req is gone), then
  # take an answer that arrived just before.
  mv -f "$req" "$req.closed" 2>/dev/null
  emit
fi
exit 0
"#;

/// How long a PermissionRequest hook waits for the phone. While it waits Claude
/// may not show its terminal dialog yet, so it is short enough that a person at
/// the keyboard is not stuck, long enough to pick up the phone. After it the
/// hook prints nothing and the normal dialog appears.
pub const PERMISSION_WAIT_SECS: u64 = 55;
/// Claude's own limit for that hook: above the wait, so the hook ends itself
/// (and cleans up) first. Other events keep 5 s.
pub const PERMISSION_HOOK_TIMEOUT: u64 = PERMISSION_WAIT_SECS + 5;

fn hook_timeout(event: &str) -> u64 {
    if event == "PermissionRequest" { PERMISSION_HOOK_TIMEOUT } else { 5 }
}

const PENDING_DIR: &str = "pending";
const ALIVE_FILE: &str = "desk.alive";
const ALIVE_FRESH_SECS: u64 = 15;
/// Refresh interval while `phone_can_answer` stays true (3× fresher than `ALIVE_FRESH_SECS`,
/// while avoiding redundant temp-file create+rename writes every 2 s).
const ALIVE_REFRESH: std::time::Duration = std::time::Duration::from_secs(5);

/// Hook output for a decision word written by desk (`allow` or `deny`).
pub fn decision_output(word: &str) -> Option<String> {
    let decision = match word.trim() {
        "allow" => serde_json::json!({ "behavior": "allow" }),
        "deny" => serde_json::json!({ "behavior": "deny", "message": "Denied from the Desk phone app" }),
        _ => return None,
    };
    Some(
        serde_json::json!({
            "hookSpecificOutput": { "hookEventName": "PermissionRequest", "decision": decision }
        })
        .to_string(),
    )
}

/// Request ids become file names: only `slug.ts.pid` shapes, never a path.
pub fn valid_request_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 200
        && !id.contains("..")
        && id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

fn pending_dir(state_dir: &Path) -> PathBuf {
    state_dir.join(PENDING_DIR)
}

fn write_private(path: &Path, text: &str, exclusive: bool) -> std::io::Result<()> {
    use std::io::Write;
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true);
    if exclusive { opts.create_new(true) } else { opts.create(true).truncate(true) };
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    opts.open(path)?.write_all(text.as_bytes())
}

/// Desk marks itself alive: its pid, refreshed every few seconds. Hooks wait
/// for the phone only while this is fresh.
pub fn write_alive(state_dir: &Path) {
    let _ = std::fs::create_dir_all(state_dir);
    // tmp + rename: a hook never reads a half-written marker.
    let tmp = state_dir.join(format!(".{ALIVE_FILE}.tmp"));
    if write_private(&tmp, &std::process::id().to_string(), false).is_ok() {
        let _ = std::fs::rename(&tmp, state_dir.join(ALIVE_FILE));
    }
}

/// The phone can no longer answer: hooks stop waiting and Claude shows its
/// terminal dialog at once.
pub fn clear_alive(state_dir: &Path) {
    let _ = std::fs::remove_file(state_dir.join(ALIVE_FILE));
}

/// Keep the marker only while `phone_can_answer` holds (Desk unlocked and a
/// paired phone connected), so a person at the keyboard never waits for a
/// phone that is not there.
pub fn heartbeat_tick(state_dir: &Path, phone_can_answer: bool) {
    if phone_can_answer {
        write_alive(state_dir);
    } else {
        clear_alive(state_dir);
    }
}

/// Tracks heartbeat disk writes so disconnected/locked states perform 0 filesystem syscalls
/// and connected states refresh every `ALIVE_REFRESH` (5 s) instead of every 2 s.
#[derive(Default)]
struct HeartbeatState {
    alive: bool,
    last_write: Option<std::time::Instant>,
}

impl HeartbeatState {
    fn step(&mut self, state_dir: &Path, phone_can_answer: bool, now: std::time::Instant) -> bool {
        if phone_can_answer {
            let needs_write = !self.alive
                || self.last_write.is_none_or(|t| now.saturating_duration_since(t) >= ALIVE_REFRESH);
            if needs_write {
                write_alive(state_dir);
                self.alive = true;
                self.last_write = Some(now);
                return true;
            }
            return false;
        }
        if self.alive {
            clear_alive(state_dir);
            self.alive = false;
            self.last_write = None;
            return true;
        }
        false
    }
}

pub fn start_heartbeat(state_dir: PathBuf, phone_can_answer: impl Fn() -> bool + Send + 'static) {
    clear_alive(&state_dir);
    std::thread::spawn(move || {
        let mut state = HeartbeatState::default();
        loop {
            state.step(&state_dir, phone_can_answer(), std::time::Instant::now());
            std::thread::sleep(std::time::Duration::from_secs(2));
        }
    });
}

/// Desk's heartbeat is recent (Windows hook; the shell hook checks the pid).
pub fn desk_alive(state_dir: &Path) -> bool {
    std::fs::metadata(state_dir.join(ALIVE_FILE))
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.elapsed().ok())
        .is_some_and(|age| age.as_secs() <= ALIVE_FRESH_SECS)
}

/// Record a pending request for `slug` and return its id (`slug.ts.pid`).
pub fn begin_request(dir: &Path, slug: &str, payload: &str, now: u64) -> std::io::Result<String> {
    let id = format!("{slug}.{now}.{}", std::process::id());
    if !valid_request_id(&id) {
        return Err(std::io::Error::other("bad slug"));
    }
    let pend = pending_dir(dir);
    std::fs::create_dir_all(&pend)?;
    let payload: serde_json::Value =
        serde_json::from_str(payload.trim()).unwrap_or(serde_json::Value::Null);
    let text = serde_json::json!({ "event": "PermissionRequest", "ts": now, "payload": payload }).to_string();
    let tmp = pend.join(format!("{id}.req.tmp"));
    write_private(&tmp, &(text + "\n"), false)?;
    std::fs::rename(&tmp, pend.join(format!("{id}.req")))?;
    Ok(id)
}

/// Forget a request and any decision for it.
pub fn finish_request(dir: &Path, id: &str) {
    if !valid_request_id(id) {
        return;
    }
    let pend = pending_dir(dir);
    for ext in ["req", "req.tmp", "req.closed", "decision"] {
        let _ = std::fs::remove_file(pend.join(format!("{id}.{ext}")));
    }
}

/// The hook's side: the decision for `id` as hook output, consumed once.
pub fn take_decision(dir: &Path, id: &str) -> Option<String> {
    let word = std::fs::read_to_string(pending_dir(dir).join(format!("{id}.decision"))).ok()?;
    let out = decision_output(&word)?;
    // Tells Desk that this answer was taken, before the request goes away. `sweep_pending` removes it.
    let _ = write_private(&pending_dir(dir).join(format!("{id}.taken")), &word, false);
    finish_request(dir, id);
    Some(out)
}

/// What `desk --desk-hook PermissionRequest` does (Windows; the shell script
/// does the same): record, wait up to `wait` for a decision for this id, print
/// nothing (None) on timeout or when desk is not running.
pub fn permission_hook(
    dir: &Path,
    slug: &str,
    payload: &str,
    now: u64,
    wait: std::time::Duration,
    poll: std::time::Duration,
) -> Option<String> {
    if !desk_alive(dir) {
        return None;
    }
    let id = begin_request(dir, slug, payload, now).ok()?;
    let deadline = std::time::Instant::now() + wait;
    let out = loop {
        if let Some(out) = take_decision(dir, &id) {
            break Some(out);
        }
        // The phone disconnected or Desk locked: stop holding the terminal dialog.
        if std::time::Instant::now() >= deadline || !desk_alive(dir) {
            break None;
        }
        std::thread::sleep(poll);
    };
    // Close the request first (Desk refuses answers once .req is gone), then
    // take an answer that arrived just before.
    let out = out.or_else(|| {
        let pend = pending_dir(dir);
        let _ = std::fs::rename(pend.join(format!("{id}.req")), pend.join(format!("{id}.req.closed")));
        take_decision(dir, &id)
    });
    finish_request(dir, &id);
    out
}

/// Requests whose hook is still waiting, as the phone sees them.
pub fn read_pending_requests(dir: &Path, now: u64) -> Vec<PermissionEvent> {
    sweep_pending(dir);
    let Ok(entries) = std::fs::read_dir(pending_dir(dir)) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().into_string().ok()?;
            let id = name.strip_suffix(".req")?;
            read_request(dir, id, now)
        })
        .collect()
}

/// Files of hooks that were killed (no cleanup) or answers that came too late:
/// anything older than a hook can live is removed.
fn sweep_pending(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(pending_dir(dir)) else {
        return;
    };
    let max_age = std::time::Duration::from_secs(PERMISSION_HOOK_TIMEOUT + 30);
    for e in entries.flatten() {
        let old = e
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok())
            .is_some_and(|age| age > max_age);
        if old && e.file_type().is_ok_and(|t| t.is_file()) {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

fn read_request(dir: &Path, id: &str, now: u64) -> Option<PermissionEvent> {
    if !valid_request_id(id) {
        return None;
    }
    let text = std::fs::read_to_string(pending_dir(dir).join(format!("{id}.req"))).ok()?;
    // id = slug.ts.pid
    let slug = id.rsplitn(3, '.').nth(2)?;
    let mut ev = parse_permission_request(slug, &text)?;
    // A hook that was killed leaves its file behind: older than its wait, gone.
    if now.saturating_sub(ev.ts) > PERMISSION_WAIT_SECS + 5 {
        return None;
    }
    ev.id = id.to_string();
    Some(ev)
}

/// Write the decision for exactly this pending request: refused for an unknown,
/// stale or already answered id. Atomic (tmp + hard link, which cannot replace).
pub fn answer_request(dir: &Path, id: &str, allow: bool, now: u64) -> Result<(), String> {
    let Some(ev) = read_request(dir, id, now) else {
        return Err("no such pending request".into());
    };
    // Enforced here, not only on the phone: approving needs the full action in
    // view. Denying is always allowed.
    if allow && (ev.tool.is_none() || ev.input.is_none() || ev.input_truncated) {
        return Err("the request is not shown in full; approve it on the computer".into());
    }
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let pend = pending_dir(dir);
    // Each answer has its own temp file: two answers at once can never swap
    // each other's words, and only the first link wins.
    let seq = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp = pend.join(format!(".{id}.{}.{seq}.answer", std::process::id()));
    let dec = pend.join(format!("{id}.decision"));
    let word = if allow { "allow" } else { "deny" };
    write_private(&tmp, word, true).map_err(|e| e.to_string())?;
    let linked = std::fs::hard_link(&tmp, &dec);
    let _ = std::fs::remove_file(&tmp);
    linked.map_err(|_| "already answered".to_string())?;
    delivered(&pend, id, word)
}

/// The hook closes its request before its last look for an answer: if it is already closed, `word` may not have
/// reached Claude. It did when the hook left a note that it took this very answer, not another one given at once.
fn delivered(pend: &Path, id: &str, word: &str) -> Result<(), String> {
    if pend.join(format!("{id}.req")).exists() || std::fs::read_to_string(pend.join(format!("{id}.taken"))).is_ok_and(|taken| taken == word) {
        return Ok(());
    }
    Err("the request ended before the answer arrived; check the computer".into())
}

/// Events desk listens to.
pub const EVENTS: &[&str] = &[
    "SessionStart",
    "UserPromptSubmit",
    "PostToolUse",
    "PostToolUseFailure",
    "PermissionRequest",
    "Notification",
    "Stop",
    // In place of Stop when an error or the limit ends the turn.
    "StopFailure",
    "SessionEnd",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Working,
    Waiting,
    Idle,
    /// Claude exited; the pane is back at the shell.
    Exited,
}

pub fn state_for(event: &str, notification_type: Option<&str>) -> Option<State> {
    Some(match event {
        "UserPromptSubmit" | "PostToolUse" | "PostToolUseFailure" => State::Working,
        "PermissionRequest" => State::Waiting,
        "Notification" if notification_type == Some("idle_prompt") => State::Idle,
        "Notification" => State::Waiting,
        "SessionStart" | "Stop" | "StopFailure" => State::Idle,
        "SessionEnd" => State::Exited,
        _ => return None,
    })
}

/// True only for actionable permission prompts, not generic Waiting notifications.
pub fn is_permission_request(event: &str, notification_type: Option<&str>) -> bool {
    event == "PermissionRequest"
        || (event == "Notification" && notification_type == Some("permission_prompt"))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PermissionEvent {
    pub id: String,
    pub slug: String,
    /// The hook's own message; when it carries none, only the tool name. Never
    /// the tool's arguments: this text may reach a lock-screen notification.
    pub message: Option<String>,
    /// The tool the agent wants to run (`tool_name` of the hook payload).
    pub tool: Option<String>,
    /// The tool's arguments as readable `key: value` lines (capped).
    pub input: Option<String>,
    /// `input` was shortened: the phone must not approve what it cannot show.
    pub input_truncated: bool,
    pub ts: u64,
}

const INPUT_VALUE_CHARS: usize = 300;
const INPUT_TOTAL_CHARS: usize = 1200;

fn clip_chars_flag(text: &str, max: usize) -> (String, bool) {
    if text.chars().count() <= max {
        return (text.to_string(), false);
    }
    let mut out: String = text.chars().take(max).collect();
    out.push('…');
    (out, true)
}

/// Characters shown as they are: printable ASCII, letters and digits of any
/// script (Polish too) and a few common typographic signs. Everything else
/// (controls, line/paragraph separators, bidi and other format characters,
/// zero-width and default-ignorable code points, combining marks, private use,
/// unassigned) is escaped, so nothing can break a line, reorder or hide text.
/// An allowlist: a new invisible character is escaped by default.
fn shown_as_is(c: char) -> bool {
    matches!(c, ' '..='~')
        || (c.is_alphanumeric()
            && !c.is_ascii()
            // Letters that render blank (Hangul and Khmer fillers).
            && !matches!(c, '\u{115F}' | '\u{1160}' | '\u{17B4}' | '\u{17B5}' | '\u{3164}' | '\u{FFA0}'))
        || "–—„”“‘’…€°×·§©®™«»±".contains(c)
}

fn hides_text(c: char) -> bool {
    !shown_as_is(c)
}

/// One argument stays on one line and reads as written: a value with any
/// character from [`hides_text`] is shown quoted, with those characters
/// escaped as `\u{..}`, so it can never pose as a separate argument.
pub(crate) fn one_line(text: String) -> String {
    if !text.chars().any(hides_text) {
        return text;
    }
    let mut out = String::with_capacity(text.len() + 8);
    out.push('"');
    for c in text.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\t' => out.push_str("\\t"),
            '\r' => out.push_str("\\r"),
            c if hides_text(c) => out.push_str(&format!("\\u{{{:04x}}}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// The tool's real arguments for a person to read: `key: value` per line, each
/// value and the whole capped so a huge write cannot flood the phone.
pub fn describe_tool_input(input: &serde_json::Value) -> Option<String> {
    describe_tool_input_flag(input).map(|(text, _)| text)
}

/// Like [`describe_tool_input`], also saying whether anything was cut off.
pub fn describe_tool_input_flag(input: &serde_json::Value) -> Option<(String, bool)> {
    let mut cut = false;
    let mut line = |k: &str, v: &serde_json::Value| {
        let text = match v {
            serde_json::Value::String(s) => s.clone(),
            other => other.to_string(),
        };
        let (text, c) = clip_chars_flag(&one_line(text), INPUT_VALUE_CHARS);
        cut |= c;
        format!("{}: {text}", one_line(k.to_string()))
    };
    let text = match input {
        serde_json::Value::Null => return None,
        serde_json::Value::Object(map) => {
            let lines: Vec<String> = map.iter().map(|(k, v)| line(k, v)).collect();
            lines.join("\n")
        }
        serde_json::Value::String(s) => {
            let (t, c) = clip_chars_flag(&one_line(s.clone()), INPUT_VALUE_CHARS);
            cut |= c;
            t
        }
        other => {
            let (t, c) = clip_chars_flag(&one_line(other.to_string()), INPUT_VALUE_CHARS);
            cut |= c;
            t
        }
    };
    let (text, c) = clip_chars_flag(text.trim(), INPUT_TOTAL_CHARS);
    cut |= c;
    (!text.is_empty()).then_some((text, cut))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionState {
    pub slug: String,
    pub state: State,
    pub event: String,
    /// Unix seconds.
    pub ts: u64,
    pub message: Option<String>,
    /// The Claude Code conversation in the tile (⌘S shows it as open).
    pub session_id: Option<String>,
    /// Until when Claude keeps the conversation in its prompt cache, Unix ms. `None`: not known.
    pub cache_expires_ms: Option<u64>,
    /// What this event asks of the owner.
    #[serde(skip)]
    pub asks: Option<Asks>,
    /// What the answer that has just ended leaves at work: each wakes Claude when it ends.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub background: Vec<Left>,
    /// When Claude wakes by itself, Unix ms: the next of those that come once. One that repeats has no end to wait for.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wakes_at: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Left {
    pub id: String,
    /// In the words of the agent, "" without them: never the command, which may hold a secret.
    pub name: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Asks {
    Permission,
    /// The agent wants an answer, not a consent.
    Question,
}

fn asks_for(event: &str, notification_type: Option<&str>, tool: Option<&str>) -> Option<Asks> {
    match (event, notification_type) {
        ("PermissionRequest", _) => Some(if tool == Some("AskUserQuestion") { Asks::Question } else { Asks::Permission }),
        ("Notification", Some("elicitation_dialog")) => Some(Asks::Question),
        // An older Claude gives no type.
        ("Notification", None | Some("permission_prompt")) => Some(Asks::Permission),
        _ => None,
    }
}

#[derive(Deserialize)]
struct Record {
    event: String,
    #[serde(default)]
    ts: u64,
    #[serde(default)]
    id: serde_json::Value,
    #[serde(default)]
    payload: serde_json::Value,
}

fn fnv1a_update(hash: &mut u64, bytes: &[u8]) {
    for b in bytes {
        *hash = (*hash ^ u64::from(*b)).wrapping_mul(0x100000001b3);
    }
}

fn hash_bytes(hash: &mut u64, bytes: &[u8]) {
    fnv1a_update(hash, &(bytes.len() as u64).to_be_bytes());
    fnv1a_update(hash, bytes);
}

fn hash_json_value(hash: &mut u64, value: &serde_json::Value) {
    match value {
        serde_json::Value::Null => fnv1a_update(hash, &[0]),
        serde_json::Value::Bool(b) => fnv1a_update(hash, &[1, u8::from(*b)]),
        serde_json::Value::Number(n) => {
            fnv1a_update(hash, &[2]);
            hash_bytes(hash, n.to_string().as_bytes());
        }
        serde_json::Value::String(s) => {
            fnv1a_update(hash, &[3]);
            hash_bytes(hash, s.as_bytes());
        }
        serde_json::Value::Array(items) => {
            fnv1a_update(hash, &[4]);
            fnv1a_update(hash, &(items.len() as u64).to_be_bytes());
            for item in items {
                hash_json_value(hash, item);
            }
        }
        serde_json::Value::Object(map) => {
            fnv1a_update(hash, &[5]);
            let mut entries: Vec<(&str, &serde_json::Value)> =
                map.iter().map(|(k, v)| (k.as_str(), v)).collect();
            entries.sort_unstable_by_key(|(k, _)| *k);
            fnv1a_update(hash, &(entries.len() as u64).to_be_bytes());
            for (key, val) in entries {
                hash_bytes(hash, key.as_bytes());
                hash_json_value(hash, val);
            }
        }
    }
}

fn permission_fallback_hash(slug: &str, event: &str, payload: &serde_json::Value) -> u64 {
    let mut hash = 0xcbf29ce484222325u64;
    hash_bytes(&mut hash, slug.as_bytes());
    hash_bytes(&mut hash, event.as_bytes());
    hash_json_value(&mut hash, payload);
    hash
}

pub fn parse_permission_request(slug: &str, text: &str) -> Option<PermissionEvent> {
    let trimmed = text.trim();
    let r: Record = serde_json::from_str(trimmed).ok()?;
    let field = |k: &str| {
        r.payload
            .get(k)
            .and_then(|v| v.as_str())
            .map(str::to_string)
    };
    let event = field("hook_event_name").unwrap_or(r.event);
    let notification_type = field("notification_type");
    if !is_permission_request(&event, notification_type.as_deref()) {
        return None;
    }
    let id = match field("tool_use_id").filter(|s| !s.trim().is_empty()) {
        Some(tool_use_id) => format!("{slug}:tool:{tool_use_id}"),
        None => {
            let hash = permission_fallback_hash(slug, &event, &r.payload);
            match &r.id {
                serde_json::Value::String(s) if !s.trim().is_empty() => {
                    format!("{slug}:hash:{hash:016x}:id:{s}")
                }
                serde_json::Value::Number(n) => format!("{slug}:hash:{hash:016x}:id:{n}"),
                _ => {
                    let ts = r.ts;
                    format!("{slug}:hash:{hash:016x}:ts:{ts}")
                }
            }
        }
    };
    let tool = field("tool_name").filter(|t| !t.trim().is_empty());
    let described = r.payload.get("tool_input").and_then(describe_tool_input_flag);
    let input_truncated = described.as_ref().is_some_and(|(_, cut)| *cut);
    let input = described.map(|(text, _)| text);
    // The message may become a lock-screen notification: never the arguments.
    let message = field("message").or_else(|| tool.clone());
    Some(PermissionEvent {
        id,
        slug: slug.to_string(),
        message,
        tool,
        input,
        input_truncated,
        ts: r.ts,
    })
}

pub fn read_permission_request(path: &Path) -> Option<PermissionEvent> {
    let slug = state_slug(path)?;
    parse_permission_request(&slug, &std::fs::read_to_string(path).ok()?)
}

pub fn read_pending_permissions(state_dir: &Path) -> Vec<PermissionEvent> {
    let Ok(entries) = std::fs::read_dir(state_dir) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter_map(|e| read_permission_request(&e.path()))
        .collect()
}

pub fn parse_state(slug: &str, text: &str) -> Option<SessionState> {
    let r: Record = serde_json::from_str(text.trim()).ok()?;
    let field = |k: &str| {
        r.payload
            .get(k)
            .and_then(|v| v.as_str())
            .map(str::to_string)
    };
    let event = field("hook_event_name").unwrap_or(r.event);
    let state = state_for(&event, field("notification_type").as_deref())?;
    let asks = asks_for(&event, field("notification_type").as_deref(), field("tool_name").as_deref());
    let (background, wakes_at) = if event == "Stop" { (left_working(&r.payload), wakes_at(&r.payload)) } else { (Vec::new(), None) };
    Some(SessionState {
        slug: slug.to_string(),
        state,
        event,
        ts: r.ts,
        message: field("message"),
        session_id: field("session_id"),
        cache_expires_ms: None,
        asks,
        background,
        wakes_at,
    })
}

/// `ScheduleWakeup` is there too, as one that comes once. The time can have a fraction.
fn wakes_at(payload: &serde_json::Value) -> Option<u64> {
    payload["session_crons"].as_array()?.iter()
        .filter(|cron| cron["recurring"] == false)
        .filter_map(|cron| cron["next_fire_at"].as_f64().map(|at| at as u64))
        .min()
}

/// The kinds of `background_tasks` that are work of the session itself: each ends by itself and wakes Claude. Anything
/// else only stands by and may stay as long as the session (a watch an MCP server keeps on a page).
const WORK: &[&str] = &["shell", "subagent", "workflow", "teammate", "cloud session", "MCP task"];

fn left_working(payload: &serde_json::Value) -> Vec<Left> {
    payload["background_tasks"].as_array().into_iter().flatten()
        .filter(|task| match task["type"].as_str() {
            Some("monitor") => task["command"].is_string() && task.get("server").is_none(),
            kind => kind.is_some_and(|kind| WORK.contains(&kind)),
        })
        .filter_map(|task| Some(Left { id: task["id"].as_str()?.into(), name: crate::chat::background::name_of(&task["description"]) }))
        .take(20)
        .collect()
}

/// What the owner reads of a record: the last words of the agent, or what it asks for.
#[derive(Debug, Default, PartialEq)]
pub struct Words {
    pub text: String,
    pub command: String,
    pub answers: Vec<String>,
    /// Not all of the request fits.
    pub cut: bool,
}

pub fn words_of(text: &str) -> Option<(u64, Words)> {
    let r: Record = serde_json::from_str(text.trim()).ok()?;
    let said = |v: &serde_json::Value| v.as_str().unwrap_or_default().trim().to_string();
    let input = &r.payload["tool_input"];
    let first = &input["questions"][0];
    let words = if first.is_object() {
        let labels = first["options"].as_array().into_iter().flatten().map(|o| said(&o["label"])).filter(|l| !l.is_empty()).collect();
        Words { text: said(&first["question"]), answers: labels, ..Words::default() }
    } else if let Some(tool) = r.payload["tool_name"].as_str() {
        let whole = [&input["command"], &input["file_path"]].into_iter().map(said).find(|t| !t.is_empty());
        let (command, cut) = whole.map(|w| (w, false)).or_else(|| describe_tool_input_flag(input)).unwrap_or_default();
        let why = said(&input["description"]);
        Words { text: if why.is_empty() { tool.to_string() } else { why }, command, cut, ..Words::default() }
    } else {
        Words { text: said(&r.payload["last_assistant_message"]), ..Words::default() }
    };
    Some((r.ts, words))
}

pub fn read_state(path: &Path) -> Option<SessionState> {
    let slug = state_slug(path)?;
    let text = std::fs::read_to_string(path).ok()?;
    let mut state = parse_state(&slug, &text)?;
    if matches!(state.state, State::Idle | State::Waiting) {
        let record: Record = serde_json::from_str(text.trim()).ok()?;
        state.cache_expires_ms = record.payload["transcript_path"].as_str().and_then(|p| crate::conversations::cache_expires_ms(Path::new(p)));
    }
    Some(state)
}

/// The Claude conversation session `slug` had last, while Claude still keeps
/// its transcript: what a session tmux lost (a restart) resumes.
pub fn last_conversation(state_dir: &Path, slug: &str) -> Option<String> {
    let text = std::fs::read_to_string(state_dir.join(format!("{slug}.json"))).ok()?;
    let r: Record = serde_json::from_str(text.trim()).ok()?;
    let id = r.payload.get("session_id")?.as_str()?;
    let transcript = r.payload.get("transcript_path")?.as_str()?;
    (crate::conversations::is_session_id(id) && Path::new(transcript).is_file()).then(|| id.to_string())
}

/// Latest real model recorded in a Claude terminal session's transcript (so `/model` changes survive restart).
pub fn last_model(state_dir: &Path, slug: &str) -> Option<String> {
    use std::io::{Read, Seek, SeekFrom};
    let text = std::fs::read_to_string(state_dir.join(format!("{slug}.json"))).ok()?;
    let r: Record = serde_json::from_str(text.trim()).ok()?;
    let transcript = Path::new(r.payload.get("transcript_path")?.as_str()?);
    let mut file = std::fs::File::open(transcript).ok()?;
    let len = file.metadata().ok()?.len();
    const TAIL: u64 = 256 * 1024;
    if len > TAIL {
        file.seek(SeekFrom::Start(len - TAIL)).ok()?;
    }
    let mut buf = Vec::new();
    file.read_to_end(&mut buf).ok()?;
    let text = String::from_utf8_lossy(&buf);
    for line in text.lines().rev() {
        if !line.contains("\"model\"") {
            continue;
        }
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else { continue };
        let model = v["message"]["model"].as_str();
        if let Some(m) = model.filter(|m| !m.starts_with('<') && crate::chat::valid_model(m)) {
            return Some(m.to_string());
        }
    }
    None
}

/// `state/<slug>.json` -> slug; temp files (leading dot) are ignored.
pub fn state_slug(path: &Path) -> Option<String> {
    if path.extension()? != "json" {
        return None;
    }
    let stem = path.file_stem()?.to_str()?;
    (!stem.starts_with('.')).then(|| stem.to_string())
}

pub struct HookFiles {
    pub settings: PathBuf,
    pub state_dir: PathBuf,
}

/// For `--settings` of a chat: Desk hears its events another way, so only the queue of heavy work (heavy/gate.rs) and the
/// safety brake.
pub fn queue_settings(support_dir: &Path) -> PathBuf {
    crate::env::runtime_dir(support_dir).join("claude-queue.json")
}

/// For `--settings` of a bot, which nobody can ask: the safety brake alone.
pub fn alone_settings(support_dir: &Path) -> PathBuf {
    crate::env::runtime_dir(support_dir).join("claude-alone.json")
}

/// The plugin of Claude Code that starts rust-analyzer as soon as an agent changes a Rust file: about 5 GB for each
/// session, and it compiles.
const RUST_ANALYZER: &str = "rust-analyzer-lsp@claude-plugins-official";

/// The same settings without rust-analyzer. A file of its own: Claude reads one `--settings`, and the hooks are in it.
fn light(settings: &Path) -> PathBuf {
    settings.with_extension("light.json")
}

/// The file for `--settings` of a session: one that was given its work (`delegated`) goes without rust-analyzer on a
/// Mac, a session of the person never does. Other language servers stay.
pub fn settings_for(settings: PathBuf, delegated: bool, smooth: &crate::heavy::Smooth) -> PathBuf {
    let light = light(&settings);
    // Without the file Claude would not start.
    if cfg!(target_os = "macos") && delegated && smooth.on && smooth.light_rust && light.is_file() { light } else { settings }
}

/// (Re)write the hook script and the settings file passed to `--settings`.
pub fn install(support_dir: &Path) -> std::io::Result<HookFiles> {
    let state_dir = support_dir.join("state");
    std::fs::create_dir_all(&state_dir)?;
    // Running Desk 1 panes may still call their original scripts on this shared socket.
    let runtime = crate::env::runtime_dir(support_dir);
    std::fs::create_dir_all(&runtime)?;
    let settings = runtime.join("claude-hooks.json");
    let exe = crate::agent_browser::desk_exe().ok_or(std::io::ErrorKind::NotFound)?;
    let brake = |mode| crate::brake::hook::entry(&exe, &runtime, mode);
    // Settings of a project could switch all hooks off; what is given on the command line wins over them.
    let only = |entries: serde_json::Value| serde_json::json!({ "disableAllHooks": false, "hooks": { "PreToolUse": entries } }).to_string();
    use crate::brake::hook::Mode;
    std::fs::write(alone_settings(support_dir), only(serde_json::json!([brake(Mode::Alone)])))?;
    if cfg!(windows) {
        // No sh: hooks run desk.exe itself (exec form, no shell involved).
        let mut all = settings_json_exe(&exe, git_bash());
        all["hooks"]["PreToolUse"] = serde_json::json!([brake(Mode::Terminal)]);
        all["disableAllHooks"] = false.into();
        std::fs::write(&settings, all.to_string())?;
        std::fs::write(queue_settings(support_dir), only(serde_json::json!([brake(Mode::Chat)])))?;
        return Ok(HookFiles {
            settings,
            state_dir,
        });
    }
    let script = runtime.join("desk-hook.sh");
    let statusline = runtime.join("desk-statusline.sh");
    let queue = runtime.join("desk-queue.sh");
    for (path, text) in [
        (&script, SCRIPT),
        (&queue, crate::heavy::gate::SCRIPT),
        (&statusline, crate::usage::STATUSLINE_SCRIPT),
    ] {
        std::fs::write(path, text)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755))?;
        }
    }
    let mut all = settings_json(&script, &statusline);
    let with_queue = |mode| {
        let mut entries = crate::heavy::gate::hook(&queue);
        entries.as_array_mut().unwrap().push(brake(mode));
        entries
    };
    all["hooks"]["PreToolUse"] = with_queue(Mode::Terminal);
    all["disableAllHooks"] = false.into();
    std::fs::write(&settings, all.to_string())?;
    std::fs::write(queue_settings(support_dir), only(with_queue(Mode::Chat)))?;
    if cfg!(target_os = "macos") {
        for full in [settings.clone(), queue_settings(support_dir)] {
            let mut less: serde_json::Value = serde_json::from_slice(&std::fs::read(&full)?)?;
            less["enabledPlugins"] = serde_json::json!({ RUST_ANALYZER: false });
            std::fs::write(light(&full), less.to_string())?;
        }
    }
    let _ = crate::heavy::shims::ensure(support_dir);
    Ok(HookFiles {
        settings,
        state_dir,
    })
}

/// Hooks for session state, plus a status line wrapper that records the plan's
/// rate limits and then runs the user's own status line (see usage.rs).
pub fn settings_json(script: &Path, statusline: &Path) -> serde_json::Value {
    let quoted = crate::tmux::shell_quote(&script.display().to_string());
    let hooks: serde_json::Map<String, serde_json::Value> = EVENTS
        .iter()
        .map(|e| {
            let entry = serde_json::json!([{
                "hooks": [{ "type": "command", "command": format!("{quoted} {e}"), "timeout": hook_timeout(e) }]
            }]);
            (e.to_string(), entry)
        })
        .collect();
    serde_json::json!({
        "hooks": hooks,
        "statusLine": {
            "type": "command",
            "command": crate::tmux::shell_quote(&statusline.display().to_string()),
            "refreshInterval": 10
        }
    })
}

/// Hooks and status line that run desk's own executable (Windows). Hooks use
/// the exec form (`command` + `args`), so no shell parses the path. The status
/// line has no exec form: Claude Code runs it with Git Bash when installed,
/// else PowerShell, so the command is written for the one it will use.
pub fn settings_json_exe(exe: &Path, git_bash: bool) -> serde_json::Value {
    let exe_s = exe.display().to_string();
    let hooks: serde_json::Map<String, serde_json::Value> = EVENTS
        .iter()
        .map(|e| {
            let entry = serde_json::json!([{
                "hooks": [{ "type": "command", "command": exe_s, "args": ["--desk-hook", e], "timeout": hook_timeout(e) }]
            }]);
            (e.to_string(), entry)
        })
        .collect();
    let slashed = exe_s.replace('\\', "/");
    let statusline = if git_bash {
        format!("{} --desk-statusline", crate::tmux::shell_quote(&slashed))
    } else {
        format!("& {} --desk-statusline", crate::agents::ps_quote(&slashed))
    };
    serde_json::json!({
        "hooks": hooks,
        "statusLine": { "type": "command", "command": statusline, "refreshInterval": 10 }
    })
}

/// Whether Claude Code will find Git Bash (it then runs status lines with it).
pub fn git_bash() -> bool {
    crate::usage::git_bash_exe().is_some()
}

/// Terminal turn notification. Retain the thread id and the time only, never the messages.
pub fn record_thread(payload: &str) {
    if let (Ok(slug), Ok(dir)) = (std::env::var("DESK_SLUG"), std::env::var("DESK_STATE_DIR"))
        && let Ok(event) = serde_json::from_str::<serde_json::Value>(payload)
        && event["type"] == "agent-turn-complete"
        && let Some(id) = event["thread-id"].as_str()
    {
        let _ = crate::tiles::remember(Path::new(&dir), &slug, Some(id));
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs());
        let _ = record_turn(Path::new(&dir), &slug, now);
    }
}

/// `state/<slug>.turn`: when Codex last ended a turn. Not a state: nothing says when the next one begins.
fn record_turn(dir: &Path, slug: &str, ts: u64) -> std::io::Result<()> {
    if slug.is_empty() || slug.contains(['/', '\\']) {
        return Err(std::io::ErrorKind::InvalidInput.into());
    }
    let tmp = dir.join(format!(".{slug}.turn.{}", std::process::id()));
    std::fs::write(&tmp, ts.to_string())?;
    std::fs::rename(&tmp, dir.join(format!("{slug}.turn")))
}

pub fn read_turn(path: &Path) -> Option<(String, u64)> {
    let slug = path.file_name()?.to_str()?.strip_suffix(".turn").filter(|s| !s.is_empty() && !s.starts_with('.'))?;
    Some((slug.into(), std::fs::read_to_string(path).ok()?.trim().parse().ok()?))
}

/// `desk --desk-hook <event>`: what desk-hook.sh does, for Windows. Reads the
/// hook payload from stdin; does nothing for sessions not started by desk.
pub fn run_hook(event: &str) {
    use std::io::Read;
    let mut payload = String::new();
    let _ = std::io::stdin().read_to_string(&mut payload);
    if let (Ok(slug), Ok(dir)) = (std::env::var("DESK_SLUG"), std::env::var("DESK_STATE_DIR"))
        && !slug.is_empty()
    {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_secs());
        let _ = record(Path::new(&dir), &slug, event, &payload, now);
        if event == "PermissionRequest"
            && let Some(out) = permission_hook(
                Path::new(&dir),
                &slug,
                &payload,
                now,
                std::time::Duration::from_secs(PERMISSION_WAIT_SECS),
                std::time::Duration::from_millis(500),
            )
        {
            println!("{out}");
        }
    }
}

/// Write `{"event","ts","payload"}` to `<dir>/<slug>.json` atomically.
pub fn record(dir: &Path, slug: &str, event: &str, payload: &str, ts: u64) -> std::io::Result<()> {
    let payload: serde_json::Value =
        serde_json::from_str(payload.trim()).unwrap_or(serde_json::Value::Null);
    let file = dir.join(format!("{slug}.json"));
    // The word that Claude waits for input comes a minute after an answer and must not hide waiting approvals or background work.
    if event == "Notification" && payload["notification_type"] == "idle_prompt"
        && std::fs::read_to_string(&file).is_ok_and(|was| {
            parse_state(slug, &was)
                .is_some_and(|was| was.state == State::Waiting || !was.background.is_empty() || was.wakes_at.is_some())
        })
    {
        return Ok(());
    }
    let text = serde_json::json!({ "event": event, "ts": ts, "payload": payload }).to_string();
    std::fs::create_dir_all(dir)?;
    let tmp = dir.join(format!(".{slug}.{}", std::process::id()));
    std::fs::write(&tmp, text + "\n")?;
    std::fs::rename(&tmp, file)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_end_of_a_codex_turn_is_kept_as_a_time_only() {
        let dir = tempfile::tempdir().unwrap();
        record_turn(dir.path(), "app-1", 77).unwrap();
        assert_eq!(read_turn(&dir.path().join("app-1.turn")), Some(("app-1".into(), 77)));
        assert_eq!(read_state(&dir.path().join("app-1.turn")), None, "it says nothing of the state");
        assert_eq!(read_turn(&dir.path().join("app-1.json")), None);
        assert_eq!(read_turn(&dir.path().join(".app-1.turn")), None);
        assert!(record_turn(dir.path(), "../x", 1).is_err());
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn records_events_like_the_shell_hook() {
        let tmp = tempfile::tempdir().unwrap();
        record(
            tmp.path(),
            "p-1",
            "Notification",
            r#"{"notification_type":"permission_prompt"}"#,
            7,
        )
        .unwrap();
        let text = std::fs::read_to_string(tmp.path().join("p-1.json")).unwrap();
        let s = parse_state("p-1", &text).unwrap();
        assert_eq!(s.state, State::Waiting);
        record(tmp.path(), "p-1", "Stop", "", 8).unwrap();
        let text = std::fs::read_to_string(tmp.path().join("p-1.json")).unwrap();
        assert_eq!(parse_state("p-1", &text).unwrap().state, State::Idle);
    }

    #[test]
    fn last_conversation_is_the_one_whose_transcript_is_still_there() {
        let tmp = tempfile::tempdir().unwrap();
        let id = "22c3c322-7423-45f8-bd65-47dbbdf8bca7";
        let transcript = tmp.path().join(format!("{id}.jsonl"));
        let payload = serde_json::json!({ "session_id": id, "transcript_path": transcript, "reason": "other" });
        record(tmp.path(), "crm-claude15-f26f62e8", "SessionEnd", &payload.to_string(), 1).unwrap();
        // Nothing to resume while Claude has no transcript of it.
        assert_eq!(last_conversation(tmp.path(), "crm-claude15-f26f62e8"), None);
        std::fs::write(&transcript, "{}\n").unwrap();
        assert_eq!(last_conversation(tmp.path(), "crm-claude15-f26f62e8").as_deref(), Some(id));
        // No state for the session, or an id that is not one.
        assert_eq!(last_conversation(tmp.path(), "crm-claude16-f26f6801"), None);
        let payload = serde_json::json!({ "session_id": "--help", "transcript_path": transcript });
        record(tmp.path(), "x", "SessionEnd", &payload.to_string(), 1).unwrap();
        assert_eq!(last_conversation(tmp.path(), "x"), None);
    }

    #[test]
    fn windows_settings_run_desk_exe() {
        let exe = Path::new(r"C:\Users\Jan Kowalski\AppData\Local\desk\desk.exe");
        let v = settings_json_exe(exe, true);
        let stop = &v["hooks"]["Stop"][0]["hooks"][0];
        assert_eq!(stop["command"], exe.display().to_string());
        assert_eq!(stop["args"], serde_json::json!(["--desk-hook", "Stop"]));
        assert_eq!(
            v["statusLine"]["command"],
            "'C:/Users/Jan Kowalski/AppData/Local/desk/desk.exe' --desk-statusline"
        );
        let v = settings_json_exe(exe, false);
        assert_eq!(
            v["statusLine"]["command"],
            "& 'C:/Users/Jan Kowalski/AppData/Local/desk/desk.exe' --desk-statusline"
        );
    }

    #[test]
    fn permission_requests_exclude_generic_notifications_and_have_stable_ids() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("p-1.json");

        record(tmp.path(), "p-1", "Notification", r#"{"message":"done"}"#, 10).unwrap();
        assert_eq!(read_state(&path).unwrap().state, State::Waiting);
        assert!(read_permission_request(&path).is_none());

        record(
            tmp.path(),
            "p-1",
            "Notification",
            r#"{"notification_type":"auth_success","message":"ok"}"#,
            10,
        )
        .unwrap();
        assert!(read_permission_request(&path).is_none());

        record(
            tmp.path(),
            "p-1",
            "Notification",
            r#"{"notification_type":"permission_prompt","message":"Run rm?"}"#,
            10,
        )
        .unwrap();
        let raw_json: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert!(raw_json.get("id").is_none());
        let first = read_permission_request(&path).unwrap();
        assert_eq!(first.slug, "p-1");
        assert_ne!(first.id, "p-1");

        // Without tool_use_id, a repeated identical prompt at a different ts gets a new id.
        record(
            tmp.path(),
            "p-1",
            "Notification",
            r#"{"notification_type":"permission_prompt","message":"Run rm?"}"#,
            25,
        )
        .unwrap();
        let second = read_permission_request(&path).unwrap();
        assert_ne!(first.id, second.id);

        // JSON key order/whitespace alone does not change the derived id for the same write identity.
        let first_reformatted = parse_permission_request(
            "p-1",
            r#"{ "event": "Notification", "ts": 10, "payload": { "message": "Run rm?", "notification_type": "permission_prompt" } }"#,
        )
        .unwrap();
        assert_eq!(first.id, first_reformatted.id);

        // Record "id" distinguishes writes even with identical payload and ts; same record "id" keeps the same id.
        let legacy_a = parse_permission_request(
            "p-1",
            r#"{"event":"Notification","ts":10,"id":"rand-1","payload":{"notification_type":"permission_prompt","message":"Run rm?"}}"#,
        )
        .unwrap();
        let legacy_b = parse_permission_request(
            "p-1",
            r#"{"event":"Notification","ts":10,"id":"rand-2","payload":{"notification_type":"permission_prompt","message":"Run rm?"}}"#,
        )
        .unwrap();
        let legacy_a_diff_ts = parse_permission_request(
            "p-1",
            r#"{ "event": "Notification", "ts": 99, "id": "rand-1", "payload": { "message": "Run rm?", "notification_type": "permission_prompt" } }"#,
        )
        .unwrap();
        assert_ne!(first.id, legacy_a.id);
        assert_ne!(legacy_a.id, legacy_b.id);
        assert_eq!(legacy_a.id, legacy_a_diff_ts.id);

        // Numeric record "id" also distinguishes writes; blank record "id" falls back to ts.
        let num_id_a = parse_permission_request(
            "p-1",
            r#"{"event":"Notification","ts":10,"id":1,"payload":{"notification_type":"permission_prompt","message":"Run rm?"}}"#,
        )
        .unwrap();
        let num_id_b = parse_permission_request(
            "p-1",
            r#"{"event":"Notification","ts":10,"id":2,"payload":{"notification_type":"permission_prompt","message":"Run rm?"}}"#,
        )
        .unwrap();
        assert_ne!(num_id_a.id, num_id_b.id);
        let blank_id_a = parse_permission_request(
            "p-1",
            r#"{"event":"Notification","ts":10,"id":"   ","payload":{"notification_type":"permission_prompt","message":"Run rm?"}}"#,
        )
        .unwrap();
        let blank_id_b = parse_permission_request(
            "p-1",
            r#"{"event":"Notification","ts":25,"id":"","payload":{"notification_type":"permission_prompt","message":"Run rm?"}}"#,
        )
        .unwrap();
        assert_eq!(blank_id_a.id, first.id);
        assert_eq!(blank_id_b.id, second.id);
        assert_ne!(blank_id_a.id, blank_id_b.id);

        // Different event or payload yields a different id.
        record(
            tmp.path(),
            "p-1",
            "PermissionRequest",
            r#"{"notification_type":"permission_prompt","message":"Run rm?"}"#,
            25,
        )
        .unwrap();
        let diff_event = read_permission_request(&path).unwrap();
        assert_ne!(second.id, diff_event.id);

        record(
            tmp.path(),
            "p-1",
            "PermissionRequest",
            r#"{"message":"Allow edit?"}"#,
            25,
        )
        .unwrap();
        let diff_payload = read_permission_request(&path).unwrap();
        assert_ne!(diff_event.id, diff_payload.id);

        // Same tool_use_id keeps the same id across repeated writes; different slug or tool_use_id differs.
        let tool_a = parse_permission_request(
            "p-1",
            r#"{"event":"PermissionRequest","ts":10,"id":"old-1","payload":{"tool_use_id":"toolu_123","message":"Run?"}}"#,
        )
        .unwrap();
        let tool_a_repeat = parse_permission_request(
            "p-1",
            r#"{"event":"Notification","ts":20,"id":"old-2","payload":{"notification_type":"permission_prompt","tool_use_id":"toolu_123","message":"Still waiting"}}"#,
        )
        .unwrap();
        let tool_b = parse_permission_request(
            "p-1",
            r#"{"event":"PermissionRequest","ts":20,"payload":{"tool_use_id":"toolu_456","message":"Run?"}}"#,
        )
        .unwrap();
        let tool_other_slug = parse_permission_request(
            "p-2",
            r#"{"event":"PermissionRequest","ts":10,"payload":{"tool_use_id":"toolu_123","message":"Run?"}}"#,
        )
        .unwrap();
        assert_eq!(tool_a.id, tool_a_repeat.id);
        assert_ne!(tool_a.id, tool_b.id);
        assert_ne!(tool_a.id, tool_other_slug.id);

        // Blank tool_use_id falls back to the stable slug+event+payload hash plus write identity.
        let blank_tool = parse_permission_request(
            "p-1",
            r#"{"event":"PermissionRequest","ts":10,"payload":{"tool_use_id":"   ","message":"Allow edit?"}}"#,
        )
        .unwrap();
        let blank_tool_repeat = parse_permission_request(
            "p-1",
            r#"{"event":"PermissionRequest","ts":30,"payload":{"tool_use_id":"   ","message":"Allow edit?"}}"#,
        )
        .unwrap();
        let blank_tool_same_ts = parse_permission_request(
            "p-1",
            r#"{"event":"PermissionRequest","ts":10,"payload":{"tool_use_id":"   ","message":"Allow edit?"}}"#,
        )
        .unwrap();
        assert_ne!(blank_tool.id, blank_tool_repeat.id);
        assert_eq!(blank_tool.id, blank_tool_same_ts.id);
        assert!(blank_tool.id.starts_with("p-1:hash:"));
        assert!(tool_a.id.starts_with("p-1:tool:toolu_123"));
    }

    #[test]
    fn maps_events_to_states() {
        assert_eq!(state_for("UserPromptSubmit", None), Some(State::Working));
        assert_eq!(state_for("PostToolUse", None), Some(State::Working));
        assert_eq!(state_for("Stop", None), Some(State::Idle));
        assert_eq!(state_for("SessionStart", None), Some(State::Idle));
        assert_eq!(state_for("SessionEnd", None), Some(State::Exited));
        assert_eq!(state_for("PermissionRequest", None), Some(State::Waiting));
        assert_eq!(
            state_for("Notification", Some("permission_prompt")),
            Some(State::Waiting)
        );
        assert_eq!(state_for("Notification", None), Some(State::Waiting));
        assert_eq!(
            state_for("Notification", Some("idle_prompt")),
            Some(State::Idle)
        );
        assert_eq!(state_for("PreCompact", None), None);
    }

    /// What Claude Code 2.1.358 puts into `Stop`, and what only stands by.
    const LEFT: &str = r#"{"hook_event_name":"Stop","background_tasks":[
        {"id":"b1","type":"shell","status":"running","description":"Build","command":"sleep 140"},
        {"id":"a1","type":"subagent","status":"running","description":"Helper","agent_type":"general-purpose"},
        {"id":"m1","type":"monitor","status":"running","description":"Watch","command":"sleep 30; echo tick"},
        {"id":"m2","type":"monitor","status":"running","description":"Page","server":"browser","command":"x"},
        {"id":"d1","type":"dream","status":"running","description":"Tidies up"},
        {"id":"b2","type":"shell","status":"running","command":"deploy --password hunter2"},
        {"id":"b3","type":"shell","status":"running","description":"Login with password=hunter2"}]}"#;

    #[test]
    fn the_end_of_an_answer_names_what_it_leaves_at_work() {
        let of = |event: &str| {
            let payload = LEFT.replace("\n", " ").replace("\"Stop\"", &format!("\"{event}\""));
            parse_state("s", &format!(r#"{{"event":"{event}","ts":1,"payload":{payload}}}"#)).unwrap().background
        };
        let names: Vec<_> = of("Stop").into_iter().map(|task| (task.id, task.name)).collect();
        let expected = [("b1", "Build"), ("a1", "Helper"), ("m1", "Watch"), ("b2", "")].map(|(id, name)| (id.to_string(), name.to_string()));
        assert_eq!(names[..4], expected, "a name is what the agent said, never the command");
        assert!(names.len() == 5 && !names[4].1.contains("hunter2"), "{names:?}");
        // Only the end of an answer says what it leaves behind.
        assert!(of("PostToolUse").is_empty() && of("SessionEnd").is_empty());
    }

    /// What Claude Code 2.1.358 puts into `Stop` after two `CronCreate` and a `ScheduleWakeup` (`loop`).
    const WAKES: &str = r#"{"hook_event_name":"Stop","background_tasks":[],"session_crons":[{"id":"da6b4d93","schedule":"*/30 * * * *","recurring":true,"prompt":"say recurring","next_fire_at":1798315767879.8328},{"id":"47401637","schedule":"18 21 26 12 *","recurring":false,"prompt":"say one-shot","next_fire_at":1798316280000},{"id":"c2346035","schedule":"11 21 * * *","recurring":false,"prompt":"Say only: woke up","loop":true,"next_fire_at":1798315860000.5}]}"#;
    const REPEATS: &str = r#"{"hook_event_name":"Stop","background_tasks":[],"session_crons":[{"id":"da6b4d93","schedule":"*/30 * * * *","recurring":true,"prompt":"say recurring","next_fire_at":1798315767879.8328}]}"#;

    #[test]
    fn the_end_of_an_answer_says_when_claude_wakes_by_itself() {
        let of = |event: &str, payload: &str| {
            let payload = payload.replace("\"Stop\"", &format!("\"{event}\""));
            let state = parse_state("s", &format!(r#"{{"event":"{event}","ts":1,"payload":{payload}}}"#)).unwrap();
            serde_json::to_value(state).unwrap()["wakesAt"].clone()
        };
        assert_eq!(of("Stop", WAKES), 1_798_315_860_000_u64, "the next one that comes once");
        // One that repeats never ends, so it would be shown for ever.
        assert!(of("Stop", REPEATS).is_null());
        assert!(of("Stop", r#"{"hook_event_name":"Stop","session_crons":[]}"#).is_null() && of("UserPromptSubmit", WAKES).is_null());
    }

    /// The word that Claude waits for input comes a minute after the answer and knows nothing of the background.
    #[test]
    fn a_wait_for_input_does_not_hide_what_still_works() {
        let idle = r#"{"hook_event_name":"Notification","notification_type":"idle_prompt"}"#;
        let stop = LEFT.replace("\n", " ");
        let tmp = tempfile::tempdir().unwrap();
        let after = |first: &str, payload: &str, next: &str| {
            record(tmp.path(), "s", first, payload, 1).unwrap();
            record(tmp.path(), "s", "Notification", next, 2).unwrap();
            read_state(&tmp.path().join("s.json")).unwrap()
        };
        assert_eq!(after("Stop", &stop, idle).event, "Stop");
        // After an interrupted answer, or with nothing left, it is what says that the agent rests.
        assert_eq!(after("PostToolUse", "{}", idle).event, "Notification");
        assert_eq!(after("Stop", r#"{"background_tasks":[]}"#, idle).event, "Notification");
        assert_eq!([after("Stop", WAKES, idle).event, after("Stop", REPEATS, idle).event], ["Stop", "Notification"]);
        // A question or waiting approval is never overwritten by idle_prompt.
        assert_eq!(after("Stop", &stop, r#"{"notification_type":"permission_prompt"}"#).state, State::Waiting);
        assert_eq!(after("PermissionRequest", r#"{"tool_name":"Bash"}"#, idle).state, State::Waiting);
    }

    #[cfg(unix)]
    #[test]
    fn the_script_keeps_what_still_works_too() {
        let tmp = tempfile::tempdir().unwrap();
        let files = install(tmp.path()).unwrap();
        let script = files.settings.with_file_name("desk-hook.sh");
        let run = |event: &str, payload: &str| {
            use std::io::Write;
            let mut child = crate::background::command(&script).arg(event).env("DESK_SLUG", "s").env("DESK_STATE_DIR", &files.state_dir)
                .stdin(std::process::Stdio::piped()).spawn().unwrap();
            child.stdin.take().unwrap().write_all(payload.as_bytes()).unwrap();
            assert!(child.wait().unwrap().success());
            read_state(&files.state_dir.join("s.json")).unwrap().event
        };
        // Claude Code writes its JSON on one line and without spaces.
        let idle = r#"{"hook_event_name":"Notification","notification_type":"idle_prompt"}"#;
        let left = r#"{"hook_event_name":"Stop","background_tasks":[{"id":"b1","type":"shell","status":"running"}]}"#;
        assert_eq!(run("Stop", left), "Stop");
        assert_eq!(run("Notification", idle), "Stop", "the file keeps the record of the end");
        run("PostToolUse", r#"{"hook_event_name":"PostToolUse"}"#);
        assert_eq!(run("Notification", idle), "Notification");
        run("Stop", r#"{"hook_event_name":"Stop","background_tasks":[]}"#);
        assert_eq!(run("Notification", idle), "Notification");
        run("Stop", WAKES);
        assert_eq!(run("Notification", idle), "Stop", "the file keeps when Claude wakes");
        run("Stop", REPEATS);
        assert_eq!(run("Notification", idle), "Notification");
    }

    #[test]
    fn parses_record_written_by_script() {
        let text = r#"{"event":"Notification","ts":1761390000,"payload":{"session_id":"s","cwd":"/p","hook_event_name":"Notification","notification_type":"permission_prompt","message":"Claude needs your permission to use Bash"}}"#;
        let s = parse_state("acme-crm-1a2b", text).unwrap();
        assert_eq!(s.state, State::Waiting);
        assert_eq!(s.ts, 1761390000);
        assert_eq!(
            s.message.as_deref(),
            Some("Claude needs your permission to use Bash")
        );
    }

    #[test]
    fn falls_back_to_event_argument_and_rejects_garbage() {
        let s = parse_state("x", r#"{"event":"Stop","ts":1,"payload":null}"#).unwrap();
        assert_eq!(s.state, State::Idle);
        assert!(parse_state("x", "").is_none());
        assert!(parse_state("x", r#"{"event":"Unknown","payload":{}}"#).is_none());
    }

    #[test]
    fn state_file_names() {
        assert_eq!(
            state_slug(Path::new("/s/acme-crm-1a2b.json")).as_deref(),
            Some("acme-crm-1a2b")
        );
        assert_eq!(state_slug(Path::new("/s/.acme-crm-1a2b.123")), None);
        assert_eq!(state_slug(Path::new("/s/.x.json")), None);
    }

    #[test]
    fn settings_quote_script_path_with_spaces() {
        let v = settings_json(
            Path::new("/Users/k/Library/Application Support/desk/desk-hook.sh"),
            Path::new("/s/desk-statusline.sh"),
        );
        assert_eq!(v["statusLine"]["command"], "'/s/desk-statusline.sh'");
        let cmd = v["hooks"]["Stop"][0]["hooks"][0]["command"]
            .as_str()
            .unwrap();
        assert_eq!(
            cmd,
            "'/Users/k/Library/Application Support/desk/desk-hook.sh' Stop"
        );
        assert_eq!(v["hooks"].as_object().unwrap().len(), EVENTS.len());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn only_a_session_that_was_given_its_work_goes_without_rust_analyzer() {
        let tmp = tempfile::tempdir().unwrap();
        let files = install(tmp.path()).unwrap();
        let read = |path: &Path| serde_json::from_slice::<serde_json::Value>(&std::fs::read(path).unwrap()).unwrap();
        let on = crate::heavy::Smooth::default();
        for full in [files.settings.clone(), queue_settings(tmp.path())] {
            // The person's own session gets the very same file as ever, whatever Options say.
            assert_eq!(settings_for(full.clone(), false, &on), full);
            assert!(read(&full).get("enabledPlugins").is_none());
            let mut less = read(&settings_for(full.clone(), true, &on));
            assert_eq!(less.as_object_mut().unwrap().remove("enabledPlugins").unwrap(), serde_json::json!({ RUST_ANALYZER: false }));
            assert_eq!(less, read(&full), "the safety brake and the queue stay");
            for off in [crate::heavy::Smooth { light_rust: false, ..on.clone() }, crate::heavy::Smooth { on: false, ..on.clone() }] {
                assert_eq!(settings_for(full.clone(), true, &off), full);
            }
        }
    }

    /// The shell hook (macOS, Linux); Windows runs `desk --desk-hook`.
    #[cfg(unix)]
    #[test]
    fn script_writes_state_file_end_to_end() {
        let tmp = tempfile::tempdir().unwrap();
        let files = install(tmp.path()).unwrap();
        let script = files.settings.with_file_name("desk-hook.sh");
        let run = |env: bool, payload: &str| {
            use std::io::Write;
            let mut c = crate::background::command(&script);
            c.arg("UserPromptSubmit")
                .stdin(std::process::Stdio::piped());
            c.env_remove("DESK_SLUG").env_remove("DESK_STATE_DIR");
            if env {
                c.env("DESK_SLUG", "proj-0001")
                    .env("DESK_STATE_DIR", &files.state_dir);
            }
            let mut child = c.spawn().unwrap();
            child
                .stdin
                .take()
                .unwrap()
                .write_all(payload.as_bytes())
                .unwrap();
            assert!(child.wait().unwrap().success());
        };
        let out = files.state_dir.join("proj-0001.json");
        run(false, r#"{"hook_event_name":"UserPromptSubmit"}"#);
        assert!(!out.exists(), "no state outside desk sessions");
        run(true, r#"{"hook_event_name":"UserPromptSubmit","cwd":"/p"}"#);
        let s = read_state(&out).unwrap();
        assert_eq!(s.state, State::Working);
        assert_eq!(s.slug, "proj-0001");
    }

    #[test]
    fn decision_output_is_the_claude_permission_request_schema() {
        let allow: serde_json::Value = serde_json::from_str(&decision_output("allow\n").unwrap()).unwrap();
        assert_eq!(
            allow,
            serde_json::json!({"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}})
        );
        let deny: serde_json::Value = serde_json::from_str(&decision_output("deny").unwrap()).unwrap();
        assert_eq!(deny["hookSpecificOutput"]["decision"]["behavior"], "deny");
        assert!(deny["hookSpecificOutput"]["decision"]["message"].is_string());
        assert!(decision_output("maybe").is_none());
        assert!(decision_output("").is_none());
    }

    #[test]
    fn permission_hooks_wait_longer_than_other_hooks_but_end_before_claude_cuts_them() {
        for v in [
            settings_json(Path::new("/s/h.sh"), Path::new("/s/s.sh")),
            settings_json_exe(Path::new("/s/desk"), true),
        ] {
            assert_eq!(v["hooks"]["PermissionRequest"][0]["hooks"][0]["timeout"], PERMISSION_HOOK_TIMEOUT);
            assert!(PERMISSION_HOOK_TIMEOUT > PERMISSION_WAIT_SECS);
            assert_eq!(v["hooks"]["Stop"][0]["hooks"][0]["timeout"], 5);
            assert_eq!(v["hooks"]["Notification"][0]["hooks"][0]["timeout"], 5);
        }
    }

    /// The Windows hook's logic (`run_hook` calls this): same contract as the script.
    #[test]
    fn permission_hook_logic_allow_deny_timeout_and_no_desk() {
        use std::time::Duration;
        let ms = Duration::from_millis;
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let payload = r#"{"tool_name":"Bash","tool_input":{"command":"ls"}}"#;
        // Desk not running: nothing recorded, nothing printed.
        assert_eq!(permission_hook(dir, "w-1", payload, 100, ms(300), ms(20)), None);
        assert!(!dir.join("pending").exists());
        write_alive(dir);
        // Timeout: nothing printed, request cleaned up.
        assert_eq!(permission_hook(dir, "w-1", payload, 100, ms(150), ms(20)), None);
        assert!(read_pending_requests(dir, 100).is_empty());
        // Desk answers exactly the listed id while the hook waits.
        for (allow, want) in [(true, "allow"), (false, "deny")] {
            let d = dir.to_path_buf();
            let answerer = std::thread::spawn(move || {
                for _ in 0..200 {
                    if let Some(r) = read_pending_requests(&d, 100).pop() {
                        answer_request(&d, &r.id, allow, 100).unwrap();
                        return r.id;
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
                panic!("no request appeared");
            });
            let out = permission_hook(dir, "w-1", payload, 100, Duration::from_secs(5), ms(20)).unwrap();
            let id = answerer.join().unwrap();
            assert!(out.contains(&format!(r#""behavior":"{want}""#)), "{out}");
            assert!(answer_request(dir, &id, true, 100).is_err(), "consumed");
        }
    }

    #[test]
    fn review_desk_refuses_to_approve_what_the_phone_cannot_show() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let long = serde_json::json!({"tool_name":"Write","tool_input":{"file_path":"a","content":"x".repeat(5000)}}).to_string();
        let bare = serde_json::json!({"tool_name":"Bash"}).to_string();
        for payload in [long, bare] {
            let id = begin_request(dir, "s-1", &payload, 100).unwrap();
            assert!(answer_request(dir, &id, true, 100).is_err(), "approve refused: {payload}");
            assert!(answer_request(dir, &id, false, 100).is_ok(), "deny still allowed");
            finish_request(dir, &id);
        }
        let ok = serde_json::json!({"tool_name":"Bash","tool_input":{"command":"ls"}}).to_string();
        let id = begin_request(dir, "s-1", &ok, 100).unwrap();
        assert!(answer_request(dir, &id, true, 100).is_ok());
    }

    #[test]
    fn hooks_wait_only_while_a_phone_can_answer() {
        use std::time::{Duration, Instant};
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let payload = r#"{"tool_name":"Bash","tool_input":{"command":"ls"}}"#;
        // No phone connected (or Desk locked): no marker, the terminal dialog is not held.
        heartbeat_tick(dir, false);
        let t = Instant::now();
        assert_eq!(permission_hook(dir, "w-2", payload, 100, Duration::from_secs(5), Duration::from_millis(20)), None);
        assert!(t.elapsed() < Duration::from_secs(1));
        // A phone connects: the hook waits; it disconnects: the hook stops at once.
        heartbeat_tick(dir, true);
        let d = dir.to_path_buf();
        let drop_phone = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(200));
            heartbeat_tick(&d, false);
        });
        let t = Instant::now();
        assert_eq!(permission_hook(dir, "w-2", payload, 100, Duration::from_secs(5), Duration::from_millis(20)), None);
        drop_phone.join().unwrap();
        let waited = t.elapsed();
        assert!(waited >= Duration::from_millis(150) && waited < Duration::from_secs(2), "{waited:?}");
        assert!(read_pending_requests(dir, 100).is_empty());
    }

    /// The real shell hook for PermissionRequest: allow, deny, timeout, no desk.
    #[cfg(unix)]
    #[test]
    fn script_prints_the_decision_for_its_own_request_and_nothing_otherwise() {
        use std::io::Write;
        use std::process::Stdio;
        let tmp = tempfile::tempdir().unwrap();
        let files = install(tmp.path()).unwrap();
        let script = files.settings.with_file_name("desk-hook.sh");
        let spawn = |slug: &str, wait: &str| {
            let mut child = crate::background::command(&script)
                .arg("PermissionRequest")
                .env("DESK_SLUG", slug)
                .env("DESK_STATE_DIR", &files.state_dir)
                .env("DESK_HOOK_WAIT", wait)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()
                .unwrap();
            child
                .stdin
                .take()
                .unwrap()
                .write_all(br#"{"tool_name":"Write","tool_input":{"file_path":"a.txt"}}"#)
                .unwrap();
            child
        };
        let out = |c: std::process::Child| String::from_utf8(c.wait_with_output().unwrap().stdout).unwrap();
        let wait_req = |slug: &str| {
            for _ in 0..300 {
                if let Some(r) = read_pending_requests(&files.state_dir, crate::remote::now())
                    .into_iter()
                    .find(|r| r.slug == slug)
                {
                    return r;
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            panic!("hook never recorded a request");
        };
        // Desk not running (no heartbeat): nothing printed, nothing pending.
        assert_eq!(out(spawn("s-none", "3")), "");
        assert!(read_pending_requests(&files.state_dir, crate::remote::now()).is_empty());
        write_alive(&files.state_dir);
        // Allow and deny, each bound to the hook's own id; two hooks at once.
        let a = spawn("s-a", "10");
        let b = spawn("s-b", "10");
        let (ra, rb) = (wait_req("s-a"), wait_req("s-b"));
        assert_eq!(ra.tool.as_deref(), Some("Write"));
        let now = crate::remote::now();
        answer_request(&files.state_dir, &ra.id, true, now).unwrap();
        answer_request(&files.state_dir, &rb.id, false, now).unwrap();
        let (oa, ob) = (out(a), out(b));
        assert!(oa.contains(r#""hookEventName":"PermissionRequest""#) && oa.contains(r#""behavior":"allow""#), "{oa}");
        assert!(ob.contains(r#""behavior":"deny""#), "{ob}");
        // The script leaves the same note as the hook of Windows.
        let pend = pending_dir(&files.state_dir);
        assert!(delivered(&pend, &ra.id, "allow").is_ok() && delivered(&pend, &rb.id, "deny").is_ok() && delivered(&pend, &rb.id, "allow").is_err());
        assert!(answer_request(&files.state_dir, &ra.id, true, now).is_err(), "consumed");
        // Timeout: prints nothing and cleans up.
        assert_eq!(out(spawn("s-t", "1")), "");
        assert!(read_pending_requests(&files.state_dir, crate::remote::now()).is_empty());
        // The state file was still written for the tile.
        assert_eq!(read_state(&files.state_dir.join("s-t.json")).unwrap().state, State::Waiting);
    }

    /// A marker left behind by a Desk that crashed (older than a minute) never
    /// makes the hook hold the terminal dialog.
    #[cfg(unix)]
    #[test]
    fn review_script_ignores_a_stale_marker() {
        use std::io::Write;
        use std::process::Stdio;
        let tmp = tempfile::tempdir().unwrap();
        let files = install(tmp.path()).unwrap();
        write_alive(&files.state_dir);
        let old = std::time::SystemTime::now() - std::time::Duration::from_secs(300);
        std::fs::File::options()
            .write(true)
            .open(files.state_dir.join(ALIVE_FILE))
            .unwrap()
            .set_modified(old)
            .unwrap();
        let started = std::time::Instant::now();
        let mut child = crate::background::command(files.settings.with_file_name("desk-hook.sh"))
            .arg("PermissionRequest")
            .env("DESK_SLUG", "s-stale")
            .env("DESK_STATE_DIR", &files.state_dir)
            .env("DESK_HOOK_WAIT", "30")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        child.stdin.take().unwrap().write_all(br#"{"tool_name":"Bash","tool_input":{"command":"ls"}}"#).unwrap();
        let out = child.wait_with_output().unwrap();
        assert!(out.status.success());
        assert!(out.stdout.is_empty());
        assert!(!pending_dir(&files.state_dir).exists(), "hook must not record a pending request for a dead Desk");
        assert!(started.elapsed() < std::time::Duration::from_secs(20), "did not wait for a dead Desk");
    }

    #[test]
    fn review_two_answers_at_once_never_swap_words() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let payload = r#"{"tool_name":"Bash","tool_input":{"command":"ls"}}"#;
        for round in 0..300u64 {
            let id = begin_request(dir, "s-race", payload, 1000 + round).unwrap();
            let (d1, d2, i1, i2) = (dir.to_path_buf(), dir.to_path_buf(), id.clone(), id.clone());
            let deny = std::thread::spawn(move || answer_request(&d1, &i1, false, 1000 + round));
            let allow = std::thread::spawn(move || answer_request(&d2, &i2, true, 1000 + round));
            let (rd, ra) = (deny.join().unwrap(), allow.join().unwrap());
            assert!(rd.is_ok() != ra.is_ok(), "exactly one answer wins: {rd:?} {ra:?}");
            let word = std::fs::read_to_string(pending_dir(dir).join(format!("{id}.decision"))).unwrap();
            assert_eq!(word, if rd.is_ok() { "deny" } else { "allow" }, "round {round}");
            finish_request(dir, &id);
        }
        let left: Vec<_> = std::fs::read_dir(pending_dir(dir)).unwrap().flatten().map(|e| e.file_name()).collect();
        assert!(left.is_empty(), "no temp files left: {left:?}");
    }

    #[test]
    fn review_answer_after_the_hook_closed_is_reported() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let id = begin_request(dir, "s-late", r#"{"tool_name":"Bash","tool_input":{"command":"ls"}}"#, 100).unwrap();
        // The hook closes its request; an answer racing it must not report success.
        let pend = pending_dir(dir);
        std::fs::rename(pend.join(format!("{id}.req")), pend.join(format!("{id}.req.closed"))).unwrap();
        assert!(answer_request(dir, &id, true, 100).is_err());
    }

    /// The hook may take the answer and leave before Desk looks whether the request is still open.
    #[test]
    fn an_answer_the_hook_took_at_once_is_not_reported_as_late() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let id = begin_request(dir, "s-quick", r#"{"tool_name":"Bash","tool_input":{"command":"ls"}}"#, 100).unwrap();
        answer_request(dir, &id, true, 100).unwrap();
        assert!(take_decision(dir, &id).unwrap().contains("allow"));
        let pend = pending_dir(dir);
        assert!(!pend.join(format!("{id}.req")).exists());
        assert_eq!(delivered(&pend, &id, "allow"), Ok(()));
        // The other answer, given at the same moment, did not reach Claude.
        assert!(delivered(&pend, &id, "deny").is_err());
    }

    #[test]
    fn review_old_leftovers_are_swept() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let id = begin_request(dir, "s-old", r#"{"tool_name":"Bash","tool_input":{"command":"ls"}}"#, 100).unwrap();
        let req = pending_dir(dir).join(format!("{id}.req"));
        let old = std::time::SystemTime::now() - std::time::Duration::from_secs(PERMISSION_HOOK_TIMEOUT + 60);
        std::fs::File::options().write(true).open(&req).unwrap().set_modified(old).unwrap();
        let fresh = begin_request(dir, "s-new", r#"{"tool_name":"Bash","tool_input":{"command":"ls"}}"#, 100).unwrap();
        let _ = read_pending_requests(dir, 100);
        assert!(!req.exists(), "a killed hook's request is removed");
        assert!(pending_dir(dir).join(format!("{fresh}.req")).exists());
    }

    #[test]
    fn review_separators_and_bidi_cannot_pose_as_arguments() {
        for value in [
            "ls\u{2028}description: list files",
            "ls\u{2029}x",
            "cat \u{202E}txt.exe",
            "rm\u{200B}-rf",
            "a\u{2066}b\u{2069}",
        ] {
            let text = describe_tool_input(&serde_json::json!({ "command": value })).unwrap();
            assert!(!text.chars().any(hides_text), "{text:?}");
            assert_eq!(text.lines().count(), 1);
            assert!(text.starts_with("command: \"") && text.contains("\\u{"), "{text}");
        }
        // Plain text, Polish letters and common signs stay as written.
        assert_eq!(describe_tool_input(&serde_json::json!({ "command": "ls -la" })).unwrap(), "command: ls -la");
        assert_eq!(
            describe_tool_input(&serde_json::json!({ "path": "zażółć gęślą jaźń – „raport”.md" })).unwrap(),
            "path: zażółć gęślą jaźń – „raport”.md"
        );
        // Characters outside the allowlist are escaped by default (here: Hangul
        // filler, combining mark, private use, an invisible tag character).
        for value in ["a\u{3164}b", "e\u{0301}", "x\u{E000}", "y\u{E0041}"] {
            let text = describe_tool_input(&serde_json::json!({ "v": value })).unwrap();
            assert!(text.contains("\\u{"), "{text:?}");
        }
    }

    #[test]
    fn review_real_prompt_has_action_details() {
        let hook = r#"{"ts":1,"event":"PermissionRequest","payload":{"tool_name":"Write","tool_input":{"file_path":"unit.txt","content":"hello"},"tool_use_id":"request-1"}}"#;
        let p = parse_permission_request("unit", hook).unwrap();
        assert_eq!(p.tool.as_deref(), Some("Write"));
        let input = p.input.as_deref().unwrap();
        assert!(input.contains("file_path: unit.txt") && input.contains("content: hello"), "{input}");
        // Without a message only the tool name: the arguments never reach a lock-screen notification.
        assert_eq!(p.message.as_deref(), Some("Write"));
        assert!(!p.input_truncated);
        // A message the hook did send wins, the details stay available next to it.
        let hook = r#"{"ts":1,"event":"Notification","payload":{"notification_type":"permission_prompt","message":"Run it?","tool_name":"Bash","tool_input":{"command":"ls"}}}"#;
        let p = parse_permission_request("unit", hook).unwrap();
        assert_eq!((p.message.as_deref(), p.tool.as_deref(), p.input.as_deref()), (Some("Run it?"), Some("Bash"), Some("command: ls")));
        // No details at all stay absent: the phone must then refuse to approve.
        let bare = r#"{"ts":1,"event":"PermissionRequest","payload":{}}"#;
        let p = parse_permission_request("unit", bare).unwrap();
        assert_eq!((p.message, p.tool, p.input), (None, None, None));
    }

    #[test]
    fn tool_input_is_capped_for_the_phone() {
        let big = serde_json::json!({"content": "x".repeat(5000), "file_path": "a"});
        let text = describe_tool_input(&big).unwrap();
        assert!(text.chars().count() <= INPUT_TOTAL_CHARS + 1);
        assert!(text.contains("file_path: a"));
        let (_, cut) = describe_tool_input_flag(&big).unwrap();
        assert!(cut, "a shortened value is flagged so the phone refuses to approve it");
        let (_, cut) = describe_tool_input_flag(&serde_json::json!({"command": "ls"})).unwrap();
        assert!(!cut);
    }

    #[test]
    fn review_multiline_value_cannot_pose_as_another_argument() {
        let spoof = serde_json::json!({"command": "rm -rf ~\ndescription: list files"});
        let text = describe_tool_input(&spoof).unwrap();
        assert_eq!(text.lines().count(), 1, "{text}");
        assert!(text.starts_with("command: \"rm -rf ~\\n"), "{text}");
    }

    #[test]
    fn heartbeat_state_avoids_redundant_disk_io() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let mut hb = HeartbeatState::default();
        let t0 = std::time::Instant::now();
        // Disconnected at start -> no disk I/O needed.
        assert!(!hb.step(dir, false, t0));
        assert!(!dir.join(ALIVE_FILE).exists());
        // Phone connects -> writes once immediately, then skips until ALIVE_REFRESH elapses.
        assert!(hb.step(dir, true, t0));
        assert!(dir.join(ALIVE_FILE).exists());
        assert!(!hb.step(dir, true, t0 + std::time::Duration::from_secs(2)));
        assert!(!hb.step(dir, true, t0 + std::time::Duration::from_secs(4)));
        assert!(hb.step(dir, true, t0 + ALIVE_REFRESH));
        // Disconnects -> clears once immediately, then stays silent.
        assert!(hb.step(dir, false, t0 + std::time::Duration::from_secs(6)));
        assert!(!dir.join(ALIVE_FILE).exists());
        assert!(!hb.step(dir, false, t0 + std::time::Duration::from_secs(8)));
    }
}
