//! Remote access: the phone reaches this desk over an iroh endpoint (QUIC,
//! end-to-end encrypted, dialed by public key). Direct on the LAN, hole-punched
//! over the internet, or through a relay (n0's public ones, or one of your own
//! via `RemoteSettings::relay_url`).
//!
//! Layers, bottom up:
//! - frames: `u32` big-endian length + JSON, one request/response per
//!   bidirectional stream, ALPN `desk/1`;
//! - `Core`: pairing tokens, the paired-device store and the request handler,
//!   independent of iroh and of Tauri (the app side is the `Bridge` trait);
//! - `Remote`: the iroh endpoint and router around a `Core`, plus a monitor
//!   that reports each device's route (LAN / internet / relay) and latency;
//! - `Cloudflared`: an optional `cloudflared tunnel run <name>` process.
//!
//! Only paired devices (by their authenticated node id) may call anything but
//! `pair`. Nothing is exposed until the user starts remote access.

use crate::evening::Silence;
use base64::Engine;
use iroh::endpoint::Connection;
use iroh::protocol::{AcceptError, ProtocolHandler, Router};
use iroh::{Endpoint, EndpointId, RelayMode, SecretKey, TransportAddr};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

pub const ALPN: &[u8] = b"desk/1";
/// A pairing code is valid this long.
pub const PAIRING_TTL_SECS: u64 = 5 * 60;
/// Largest frame either side accepts.
pub const MAX_FRAME: usize = 1024 * 1024;
const MAX_LINES: u32 = 2000;
const MAX_TEXT: usize = 8 * 1024;
const ROUTE_POLL: Duration = Duration::from_secs(2);
const MAX_CONCURRENT_STREAMS: usize = 16;
const MAX_MEMORY_BUDGET: usize = 4 * 1024 * 1024;
const REQUEST_READ_TIMEOUT: Duration = Duration::from_secs(10);
const RESPONSE_WRITE_TIMEOUT: Duration = Duration::from_secs(10);
const STREAM_STOP_TIMEOUT: Duration = Duration::from_secs(5);
/// Voice calls a phone may hold at once, per desk.
pub const MAX_CALLS: usize = 2;
/// A call nobody spoke into for this long is ended (the phone went away).
const CALL_IDLE_SECS: u64 = 10 * 60;
/// How often abandoned calls are looked for.
const CALL_REAP_EVERY: Duration = Duration::from_secs(60);
/// How long a test notification waits for the phone's word. A phone that
/// sleeps may need a moment to wake up. (The Android emulator took up to ten seconds, but that was its
/// own network: after a pause it gives packets from 127.0.0.1 a wrong sender, and Android drops them.)
const TEST_WAIT: Duration = Duration::from_secs(20);
/// How long an Android phone may stay away when nothing is to be expected (`Bridge::idle`), and how
/// long that has to last first: between two steps of one piece of work nothing works for a moment.
pub const PHONE_REST_SECS: u32 = 10 * 60;
const QUIET_SECS: u64 = 5 * 60;
/// The agent's spoken reply is cut here (a call answer is a few sentences).
const MAX_CALL_REPLY: usize = 12 * 1024;
/// How long one `callSay` waits for the agent's turn; shorter than the phone's
/// own request timeout (30 s). On `timeout` the turn keeps running and the phone
/// asks again with empty text to go on waiting.
pub const CALL_TURN_TIMEOUT: Duration = Duration::from_secs(25);
/// A turn still running after this long is interrupted.
pub const CALL_TURN_HARD_LIMIT: Duration = Duration::from_secs(180);
/// A call from the desktop rings on the phone for this long.
const PENDING_CALL_TTL_SECS: u64 = 60;
const MAX_PENDING_CALLS: usize = 4;
/// Queued bot replies retained per paired device (fits within MAX_FRAME even escaped).
const MAX_BOT_REPLIES: usize = 32;
/// Undelivered bot replies expire after 24 hours.
const BOT_REPLY_TTL_SECS: u64 = 24 * 60 * 60;

pub fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

// ---------------------------------------------------------------- frames ----

#[derive(Debug)]
struct BudgetGuard {
    budget: Arc<tokio::sync::Semaphore>,
    held: usize,
}

impl BudgetGuard {
    fn new(budget: Arc<tokio::sync::Semaphore>) -> Self {
        Self { budget, held: 0 }
    }

    fn try_reserve(&mut self, bytes: usize) -> Result<(), String> {
        if bytes == 0 {
            return Ok(());
        }
        let n = u32::try_from(bytes).map_err(|_| "server busy".to_string())?;
        let permit = self
            .budget
            .try_acquire_many(n)
            .map_err(|_| "server busy".to_string())?;
        permit.forget();
        self.held = self.held.saturating_add(bytes);
        Ok(())
    }
}

impl Drop for BudgetGuard {
    fn drop(&mut self) {
        if self.held > 0 {
            self.budget.add_permits(self.held);
        }
    }
}

struct LimitedVec {
    buf: Vec<u8>,
    limit: usize,
    guard: Option<BudgetGuard>,
    overflow: bool,
    busy: bool,
}

impl Write for LimitedVec {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
        if self.buf.len().saturating_add(data.len()) > self.limit {
            self.overflow = true;
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "frame too large",
            ));
        }
        if let Some(guard) = &mut self.guard {
            if guard.try_reserve(data.len()).is_err() {
                self.busy = true;
                return Err(std::io::Error::new(
                    std::io::ErrorKind::WouldBlock,
                    "server busy",
                ));
            }
        }
        self.buf.extend_from_slice(data);
        Ok(data.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn serialize_frame<T: Serialize>(
    v: &T,
    limit: usize,
    budget: Option<Arc<tokio::sync::Semaphore>>,
) -> Result<(Vec<u8>, Option<BudgetGuard>), String> {
    let mut out = LimitedVec {
        buf: Vec::new(),
        limit,
        guard: budget.map(BudgetGuard::new),
        overflow: false,
        busy: false,
    };
    match serde_json::to_writer(&mut out, v) {
        Ok(()) => Ok((out.buf, out.guard)),
        Err(_) if out.overflow => Err("frame too large".into()),
        Err(_) if out.busy => Err("server busy".into()),
        Err(e) => Err(e.to_string()),
    }
}

fn json_char_escaped_len(c: char) -> usize {
    match c {
        '"' | '\\' | '\x08' | '\x0c' | '\n' | '\r' | '\t' => 2,
        '\x00'..='\x1f' => 6,
        _ => c.len_utf8(),
    }
}

fn json_escaped_len(s: &str) -> usize {
    s.chars().map(json_char_escaped_len).sum()
}

fn tail_fitting_json(text: &str, budget: usize) -> String {
    let mut total = 0usize;
    let mut fits = true;
    for c in text.chars() {
        total = total.saturating_add(json_char_escaped_len(c));
        if total > budget {
            fits = false;
            break;
        }
    }
    if fits {
        return text.to_string();
    }
    const MARKER: &str = "... [truncated]\n";
    let marker_len = json_escaped_len(MARKER);
    if budget <= marker_len {
        return String::new();
    }
    let avail = budget - marker_len;
    let mut used = 0usize;
    let mut start = text.len();
    for (idx, ch) in text.char_indices().rev() {
        let clen = json_char_escaped_len(ch);
        if used.saturating_add(clen) > avail {
            break;
        }
        used += clen;
        start = idx;
    }
    let tail = &text[start..];
    let aligned = match tail.find('\n') {
        Some(pos) if pos + 1 < tail.len() => &tail[pos + 1..],
        _ => tail,
    };
    format!("{MARKER}{aligned}")
}

/// `text` cut to at most `max` bytes at a character boundary, with an ellipsis.
fn tail_fitting_json_head(text: &str, max: usize) -> String {
    if text.len() <= max {
        return text.to_string();
    }
    let mut end = max.saturating_sub(3);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}...", &text[..end])
}

/// All of them in one frame: the oldest whole, and once half of the frame is used the rest cut
/// short, so that the phone still lists them but allows them only on the computer.
fn fit_requests(mut requests: Vec<PermissionRequest>) -> Vec<PermissionRequest> {
    let mut used = 0;
    for r in &mut requests {
        let size = serde_json::to_string(r).map_or(0, |s| s.len());
        if used + size <= MAX_FRAME / 2 {
            used += size;
            continue;
        }
        for text in [&mut r.input, &mut r.message].into_iter().flatten() {
            if let Some((end, _)) = text.char_indices().nth(600) {
                text.truncate(end);
                r.input_truncated = true;
            }
        }
    }
    requests
}

fn truncate_lines_response(slug: String, text: &str, max_frame: usize) -> Response {
    let empty = Response::Lines {
        slug: slug.clone(),
        text: String::new(),
    };
    let Ok((empty_bytes, _)) = serialize_frame(&empty, max_frame, None) else {
        return error("too_large", "response exceeds frame limit");
    };
    let budget = max_frame.saturating_sub(empty_bytes.len());
    Response::Lines {
        slug,
        text: tail_fitting_json(text, budget),
    }
}

pub async fn write_frame<W: AsyncWrite + Unpin, T: Serialize>(w: &mut W, v: &T) -> Result<(), String> {
    let (body, _guard) = serialize_frame(v, MAX_FRAME, None)?;
    w.write_all(&(body.len() as u32).to_be_bytes())
        .await
        .map_err(|e| e.to_string())?;
    w.write_all(&body).await.map_err(|e| e.to_string())
}

async fn write_frame_with_limits<W: AsyncWrite + Unpin, T: Serialize>(
    w: &mut W,
    v: &T,
    timeout: Duration,
    budget: &Arc<tokio::sync::Semaphore>,
) -> Result<(), String> {
    let (body, _guard) = serialize_frame(v, MAX_FRAME, Some(budget.clone()))?;
    tokio::time::timeout(timeout, async {
        w.write_all(&(body.len() as u32).to_be_bytes())
            .await
            .map_err(|e| e.to_string())?;
        w.write_all(&body).await.map_err(|e| e.to_string())
    })
    .await
    .map_err(|_| "response timed out".to_string())?
}

pub async fn read_frame<R: AsyncRead + Unpin, T: for<'de> Deserialize<'de>>(r: &mut R) -> Result<T, String> {
    let mut len = [0u8; 4];
    r.read_exact(&mut len).await.map_err(|e| e.to_string())?;
    let len = u32::from_be_bytes(len) as usize;
    if len > MAX_FRAME {
        return Err("frame too large".into());
    }
    let mut body = vec![0u8; len];
    r.read_exact(&mut body).await.map_err(|e| e.to_string())?;
    serde_json::from_slice(&body).map_err(|e| format!("bad frame: {e}"))
}

async fn read_frame_with_limits<R: AsyncRead + Unpin, T: for<'de> Deserialize<'de>>(
    r: &mut R,
    timeout: Duration,
    budget: &Arc<tokio::sync::Semaphore>,
) -> Result<T, String> {
    tokio::time::timeout(timeout, async {
        let mut len = [0u8; 4];
        r.read_exact(&mut len).await.map_err(|e| e.to_string())?;
        let len = u32::from_be_bytes(len) as usize;
        if len > MAX_FRAME {
            return Err("frame too large".into());
        }
        let mut guard = BudgetGuard::new(budget.clone());
        guard.try_reserve(len)?;
        let mut body = vec![0u8; len];
        r.read_exact(&mut body).await.map_err(|e| e.to_string())?;
        serde_json::from_slice(&body).map_err(|e| format!("bad frame: {e}"))
    })
    .await
    .map_err(|_| "request timed out".to_string())?
}

// -------------------------------------------------------------- protocol ----

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Request {
    /// The only call an unpaired device may make.
    Pair { token: String, name: String },
    /// Pairing with the rights the owner left on in the phone. It needs the same one-time code.
    /// An older Desk does not know it, and the phone then pairs with `Pair`.
    Connect { token: String, name: String, rights: crate::phone::Rights },
    /// Gives up rights. A phone can only take from itself; the computer gives.
    KeepRights { rights: crate::phone::Rights },
    /// Everything beyond the terminals and approvals: see `phone.rs`.
    Do { action: crate::phone::Action },
    ListSessions,
    DeskInfo,
    ReadLines { slug: String, lines: u32 },
    SendText { slug: String, text: String },
    ListPermissions,
    /// Acknowledge the last reply the phone actually received, then read the next batch.
    BotReplies { ack: Option<String> },
    AnswerPermission { id: String, allow: bool },
    /// Opens a voice call (a text chat thread with the main agent). `project`
    /// must be a known project; none means home in Read mode. `incoming_id`
    /// answers a call the desktop started (see `PendingCalls`).
    CallStart { project: Option<String>, incoming_id: Option<String> },
    /// One spoken turn: the agent's reply text.
    CallSay { call_id: String, text: String },
    /// Live progress (what the agent is doing and partial reply text) during an active turn.
    CallProgress { call_id: String },
    /// Hangs up; for a still-ringing desktop call id, declines it.
    CallEnd { call_id: String },
    /// Phone confirms that an incoming call is actively ringing (or reports that system settings silenced it).
    CallRinging {
        call_id: String,
        #[serde(default)]
        blocked: bool,
    },
    /// Calls the desktop is ringing the phone with.
    PendingCalls,
    PushSubscription,
    /// The address that Apple gave the app on this iPhone; none when the phone wants no notifications.
    PushToken { token: Option<String>, language: Option<String>, key: Option<String> },
    /// An Android phone comes for its notices: `ack` are the ones it has shown, `allowed` whether it
    /// may show any, `wait` how many seconds to hold the answer when there is nothing.
    Notices {
        ack: Vec<String>,
        allowed: bool,
        wait: u32,
        language: Option<String>,
        #[serde(default)]
        ring_cap: bool,
        #[serde(default)]
        ring_blocked: bool,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Response {
    Paired,
    Done { data: serde_json::Value },
    PushSubscription { subscription: Option<crate::remote_delivery::Subscription> },
    Sessions { sessions: Vec<RemoteSession> },
    DeskInfo { info: DeskInfo },
    Lines { slug: String, text: String },
    Sent,
    Permissions { requests: Vec<PermissionRequest> },
    BotReplies { replies: Vec<BotReply> },
    Answered,
    CallStarted {
        call_id: String,
        project: Option<String>,
        greeting: Option<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        can: Vec<String>,
    },
    CallReply { call_id: String, text: String },
    CallProgress {
        call_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        activity: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        text: Option<String>,
    },
    CallEnded,
    PendingCalls { calls: Vec<PendingCall> },
    Error { code: String, message: String },
}

/// Only the redacted summary of a run explicitly addressed to paired phones.
/// No terminal snapshot, approval actions, prompt, credentials or memory.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotReply {
    pub id: String,
    pub name: String,
    pub failed: bool,
    pub summary: String,
    pub ts: u64,
}

fn locked_error() -> Response {
    error("locked", "desk is locked: unlock it on the computer first")
}

fn error(code: &str, message: impl Into<String>) -> Response {
    Response::Error {
        code: code.into(),
        message: message.into(),
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSession {
    pub slug: String,
    pub path: String,
    pub agent: String,
    pub instance: u32,
    /// `working` / `waiting` / `idle` / `exited`, when the hooks reported one.
    pub state: Option<String>,
    /// Current git branch of `path`, when known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    /// Unix seconds of the last hook event for this session, when known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_active_ts: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DeskOs {
    Macos,
    Windows,
    Linux,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeskInfo {
    pub name: String,
    pub os: DeskOs,
    pub worktrees: u32,
    pub active_sessions: u32,
}

pub fn host_os() -> DeskOs {
    if cfg!(target_os = "macos") {
        DeskOs::Macos
    } else if cfg!(target_os = "windows") {
        DeskOs::Windows
    } else {
        DeskOs::Linux
    }
}

/// Counts distinct non-empty session paths (`worktrees`) and sessions in
/// `working` or `waiting` state (`active_sessions`).
pub fn summarize_sessions(sessions: &[RemoteSession]) -> (u32, u32) {
    let worktrees = sessions
        .iter()
        .map(|s| s.path.as_str())
        .filter(|p| !p.is_empty())
        .collect::<std::collections::HashSet<_>>()
        .len() as u32;
    let active_sessions = sessions
        .iter()
        .filter(|s| matches!(s.state.as_deref(), Some("working" | "waiting")))
        .count() as u32;
    (worktrees, active_sessions)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissionRequest {
    /// Unique identifier for this pending permission request (consumed once).
    pub id: String,
    pub slug: String,
    pub message: Option<String>,
    /// The tool the agent wants to run; None when the hook did not say.
    #[serde(default)]
    pub tool: Option<String>,
    /// That tool's real arguments (target file, command, ...), as readable lines.
    #[serde(default)]
    pub input: Option<String>,
    /// `input` was shortened; the phone refuses to approve it.
    #[serde(default)]
    pub input_truncated: bool,
    pub ts: u64,
    /// Who asks, when the phone may not have this conversation on its lists.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    /// Until when it can be answered; without it the phone counts from `ts`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<u64>,
}

/// A call the desktop is ringing (`call://incoming`), offered to the phone.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingCall {
    pub id: String,
    pub agent: String,
    pub title: String,
    pub reason: String,
    /// Project folder (already validated against the known projects).
    pub project: Option<String>,
    /// The first thing the user said, sent as the first turn after answering.
    pub initial_prompt: Option<String>,
    pub ts: u64,
}

/// What `call_start` hands back.
#[derive(Debug, Clone, PartialEq)]
pub struct StartedCall {
    pub call_id: String,
    pub project: Option<String>,
    pub greeting: Option<String>,
}

/// Rings waiting for an answer from the phone (short-lived, capped).
#[derive(Default)]
pub struct PendingCalls(Mutex<Vec<PendingCall>>);

impl PendingCalls {
    pub fn push(&self, call: PendingCall) {
        let mut list = self.0.lock().unwrap();
        list.retain(|c| c.id != call.id);
        list.push(call);
        let extra = list.len().saturating_sub(MAX_PENDING_CALLS);
        list.drain(..extra);
    }

    pub fn list(&self, now: u64) -> Vec<PendingCall> {
        let mut list = self.0.lock().unwrap();
        list.retain(|c| now.saturating_sub(c.ts) < PENDING_CALL_TTL_SECS);
        list.clone()
    }

    /// The ring if it is still waiting, without taking it.
    pub fn peek(&self, id: &str, now: u64) -> Option<PendingCall> {
        let mut list = self.0.lock().unwrap();
        list.retain(|c| now.saturating_sub(c.ts) < PENDING_CALL_TTL_SECS);
        list.iter().find(|c| c.id == id).cloned()
    }

    /// Removes and returns the ring (answered or declined).
    pub fn take(&self, id: &str, now: u64) -> Option<PendingCall> {
        let mut list = self.0.lock().unwrap();
        list.retain(|c| now.saturating_sub(c.ts) < PENDING_CALL_TTL_SECS);
        let at = list.iter().position(|c| c.id == id)?;
        Some(list.remove(at))
    }

    /// Removes the ring only if it is still the very offer that was `peek`ed: a newer
    /// ring that replaced it under the same id stays ringing.
    pub fn take_exact(&self, seen: &PendingCall, now: u64) -> Option<PendingCall> {
        let mut list = self.0.lock().unwrap();
        list.retain(|c| now.saturating_sub(c.ts) < PENDING_CALL_TTL_SECS);
        let at = list.iter().position(|c| c == seen)?;
        Some(list.remove(at))
    }
}

/// Live snapshot of an in-progress agent turn during a voice call.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CallProgress {
    pub activity: Option<String>,
    pub text: Option<String>,
}

/// Short, localized activity labels for voice call progress.
pub fn thinking_activity() -> String {
    tr!("Analizuję", "Analyzing").into()
}

pub fn compacting_activity() -> String {
    tr!("Porządkuję rozmowę", "Summarizing conversation").into()
}

pub fn working_session_activity() -> String {
    tr!("Pracuję w sesji", "Working in the session").into()
}

/// Short, safe description of a tool call for voice call progress (basename only, never secrets or raw args).
pub fn describe_tool_activity(name: &str, input: &str) -> String {
    let lower = name.trim().to_ascii_lowercase();
    let parsed: serde_json::Value = serde_json::from_str(input).unwrap_or(serde_json::Value::Null);
    let file = ["file_path", "path", "notebook_path", "target_file"]
        .iter()
        .find_map(|k| parsed[k].as_str())
        .and_then(|p| Path::new(p).file_name())
        .and_then(|n| n.to_str())
        .map(|s| s.chars().filter(|c| !c.is_control()).take(48).collect::<String>())
        .filter(|s| !s.is_empty());

    if matches!(lower.as_str(), "read" | "read_file" | "view_file" | "read_resource") {
        return match file {
            Some(f) => tr!(format!("Czytam {f}"), format!("Reading {f}")),
            None => tr!("Czytam plik", "Reading a file").into(),
        };
    }
    if matches!(lower.as_str(), "edit" | "write" | "notebookedit" | "edit_file" | "write_file" | "apply_patch" | "replace") {
        return match file {
            Some(f) => tr!(format!("Zmieniam {f}"), format!("Editing {f}")),
            None => tr!("Zmieniam plik", "Editing a file").into(),
        };
    }
    if matches!(lower.as_str(), "grep" | "glob" | "search" | "find" | "grep_search" | "find_by_name") {
        return tr!("Szukam w plikach", "Searching files").into();
    }
    if matches!(lower.as_str(), "bash" | "run_command" | "shell") {
        let cmd = parsed["command"]
            .as_str()
            .or_else(|| parsed["cmd"].as_str())
            .or_else(|| (!input.trim_start().starts_with('{')).then_some(input))
            .unwrap_or_default()
            .to_ascii_lowercase();
        if cmd.contains("test") || cmd.contains("pytest") || cmd.contains("vitest") {
            return tr!("Uruchamiam testy", "Running tests").into();
        }
        if cmd.contains("git ") || cmd.starts_with("git") {
            return tr!("Sprawdzam git", "Checking git").into();
        }
        return tr!("Uruchamiam polecenie", "Running a command").into();
    }
    if matches!(lower.as_str(), "webfetch" | "websearch" | "search_web") {
        return tr!("Szukam w sieci", "Searching the web").into();
    }
    if matches!(lower.as_str(), "agent" | "task" | "invoke_subagent") {
        return tr!("Pytam pomocnika", "Asking a helper").into();
    }
    tr!("Korzystam z narzędzia", "Using a tool").into()
}

#[derive(Default)]
struct TurnState {
    running: bool,
    /// Bumped by every `begin`, so a watchdog never interrupts a later turn.
    turn: u64,
    text: String,
    activity: Option<String>,
    done: bool,
    interrupted: bool,
    error: Option<String>,
    /// A request thread is already waiting for this turn's result.
    waiting: bool,
}

/// Collects one agent turn from the chat's event sink and lets the request
/// thread wait for its end.
#[derive(Default)]
pub struct TurnWaiter {
    state: Mutex<TurnState>,
    cv: Condvar,
}

impl TurnWaiter {
    /// Starts a turn; one at a time per call. A turn that already ended but was
    /// never collected (its request died) is discarded, so the call is not stuck.
    /// Returns the new turn's id: the caller's watchdog and its `wait_turn` belong to
    /// that turn only.
    pub fn begin(&self) -> Result<u64, String> {
        let mut s = self.state.lock().unwrap();
        if s.running && !s.done {
            return Err("busy".into());
        }
        let turn = s.turn + 1;
        *s = TurnState {
            running: true,
            turn,
            ..TurnState::default()
        };
        Ok(turn)
    }

    /// The turn a request without new text should go on waiting for, if one is running.
    pub fn running_turn(&self) -> Option<u64> {
        let s = self.state.lock().unwrap();
        s.running.then_some(s.turn)
    }

    /// Whether a turn has begun and its text was not collected yet.
    pub fn running(&self) -> bool {
        self.state.lock().unwrap().running
    }

    /// Whether the agent still works on the turn.
    pub fn in_progress(&self) -> bool {
        let s = self.state.lock().unwrap();
        s.running && !s.done
    }

    /// The id of the current turn (for `limit_reached`).
    pub fn turn(&self) -> u64 {
        self.state.lock().unwrap().turn
    }

    /// Gives up a turn that never started (the chat refused the text).
    pub fn cancel(&self) {
        let mut s = self.state.lock().unwrap();
        s.running = false;
        s.done = false;
        // Wakes a watchdog that was started before the send.
        self.cv.notify_all();
    }

    pub fn push(&self, text: &str) {
        self.state.lock().unwrap().text.push_str(text);
    }

    /// Replaces the partial/final text snapshot for the current turn (used by bot calls).
    pub fn set_text(&self, text: String) {
        self.state.lock().unwrap().text = text;
    }

    /// Separates text before a tool call so subsequent sentences do not run into the previous one.
    pub fn separate_text(&self) {
        let mut s = self.state.lock().unwrap();
        if !s.text.is_empty() && !s.text.ends_with(char::is_whitespace) {
            s.text.push('\n');
        }
    }

    pub fn set_activity(&self, activity: Option<String>) {
        self.state.lock().unwrap().activity = activity.and_then(|a| {
            let clean: String = a.chars().filter(|c| !c.is_control()).collect();
            let clean = clean.trim();
            (!clean.is_empty()).then(|| tail_fitting_json_head(clean, 200))
        });
    }

    /// Snapshot of the current turn's live activity and partial text.
    pub fn progress(&self) -> CallProgress {
        let s = self.state.lock().unwrap();
        if !s.running {
            return CallProgress::default();
        }
        CallProgress {
            activity: s.activity.clone(),
            text: (!s.text.is_empty()).then(|| s.text.clone()),
        }
    }

    pub fn fail(&self, message: String) {
        self.state.lock().unwrap().error = Some(message);
    }

    pub fn finish(&self, interrupted: bool) {
        let mut s = self.state.lock().unwrap();
        s.done = true;
        s.interrupted = interrupted;
        self.cv.notify_all();
    }

    /// Blocks until `turn` ends (or another turn replaced it) or `limit` passes;
    /// true only when the limit passed with that turn still running. Needs no
    /// request thread, so the hard limit holds even when the phone stopped asking.
    pub fn limit_reached(&self, turn: u64, limit: Duration) -> bool {
        let guard = self.state.lock().unwrap();
        let (s, _) = self
            .cv
            .wait_timeout_while(guard, limit, |s| s.turn == turn && s.running && !s.done)
            .unwrap();
        s.turn == turn && s.running && !s.done
    }

    /// The turn's text; an error or an interruption ends it as `Err`. On
    /// `timeout` the turn is still running: wait again. Only one waiter at a time
    /// (the other gets `busy` and asks again), so the reply is never split.
    pub fn wait(&self, timeout: Duration) -> Result<String, String> {
        let turn = self.state.lock().unwrap().turn;
        self.wait_turn(turn, timeout)
    }

    /// Like `wait`, for one specific turn: a caller whose turn was replaced meanwhile
    /// (it finished before this request ran, and the next one began) gets `superseded`
    /// instead of the next turn's text. Another waiter on the same turn gets `collecting`.
    pub fn wait_turn(&self, turn: u64, timeout: Duration) -> Result<String, String> {
        let mut s = self.state.lock().unwrap();
        if s.turn != turn {
            return Err("superseded".into());
        }
        if s.waiting {
            return Err("collecting".into());
        }
        if !s.running {
            return Err("no turn is running".into());
        }
        s.waiting = true;
        let (mut s, _) = self
            .cv
            .wait_timeout_while(s, timeout, |s| s.turn == turn && !s.done)
            .unwrap();
        if s.turn != turn {
            return Err("superseded".into());
        }
        s.waiting = false;
        if !s.done {
            return Err("timeout".into());
        }
        s.running = false;
        if let Some(e) = s.error.take() {
            return Err(e);
        }
        if s.interrupted {
            return Err("interrupted".into());
        }
        Ok(std::mem::take(&mut s.text).trim().to_string())
    }
}

/// The folder a call may run in: it must be one of the known projects
/// (compared canonicalized), else the call is refused.
pub fn resolve_call_project(project: &str, allowed: &[PathBuf]) -> Result<PathBuf, String> {
    let canon = Path::new(project)
        .canonicalize()
        .ok()
        .filter(|p| p.is_dir())
        .ok_or("project folder does not exist")?;
    if allowed.iter().filter_map(|p| p.canonicalize().ok()).any(|p| p == canon) {
        Ok(canon)
    } else {
        Err("project is not one of the known projects".into())
    }
}

/// What the handlers need from desk; faked in tests, `AppBridge` in lib.rs
/// calls `tmux.rs` and the `hooks.rs` state.
pub trait Bridge: Send + Sync {
    fn sessions(&self) -> Vec<RemoteSession>;
    /// Summary of this computer for the phone's home screen.
    fn desk_info(&self) -> DeskInfo {
        let sessions = self.sessions();
        let (worktrees, active_sessions) = summarize_sessions(&sessions);
        DeskInfo {
            name: String::new(),
            os: host_os(),
            worktrees,
            active_sessions,
        }
    }
    fn read_lines(&self, slug: &str, lines: u32) -> Result<String, String>;
    fn send_text(&self, slug: &str, text: &str) -> Result<(), String>;
    fn permissions(&self) -> Vec<PermissionRequest>;
    fn answer_permission(&self, id: &str, allow: bool) -> Result<(), String>;
    /// Opens a call thread with the main agent (Ask in a project, else Read at home).
    fn call_start(&self, _project: Option<&str>, _incoming_id: Option<&str>) -> Result<StartedCall, String> {
        Err("voice calls are not available".into())
    }
    /// Sends one turn and waits (up to `CALL_TURN_TIMEOUT`) for the reply text;
    /// blank `text` goes on waiting for the turn that is still running.
    fn call_say(&self, _call_id: &str, _text: &str) -> Result<String, String> {
        Err("voice calls are not available".into())
    }
    /// Capabilities announced in `callStarted.can` (e.g. `["progress"]`). Empty mimics an older Desk.
    fn call_capabilities(&self) -> Vec<String> {
        Vec::new()
    }
    /// Live activity and partial reply text for an active call turn.
    fn call_progress(&self, _call_id: &str) -> Result<CallProgress, String> {
        Err("call progress is not available".into())
    }
    fn call_end(&self, _call_id: &str) {}
    /// Desk is locked: nothing may be typed or approved from outside until it is unlocked.
    fn locked(&self) -> bool {
        false
    }
    /// The call opened for ring `incoming_id` is now owned by a device: only now may
    /// the desktop be told the ring was handled.
    fn call_committed(&self, _incoming_id: &str) {}
    fn pending_calls(&self) -> Vec<PendingCall> {
        Vec::new()
    }
    /// Carries out an action the device has the right to.
    fn phone(&self, _node: &str, _action: crate::phone::Action) -> Result<serde_json::Value, String> {
        Err("not available on this computer".into())
    }
    /// Declines a ring; false when there is none by that id.
    fn decline_pending_call(&self, _id: &str) -> bool {
        false
    }
    /// Nothing works here and the owner has left, so no notice is to be expected soon.
    fn idle(&self) -> bool {
        false
    }
    /// Seconds until the earliest known scheduled call or snoozed ring, so a resting phone wakes in time.
    fn next_wake_secs(&self) -> Option<u32> {
        None
    }
    /// "Done for today" of this Desk, asked for once.
    fn silence(&self) -> Silence {
        Silence::default()
    }
}

// ----------------------------------------------------------- device store ----

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    pub name: String,
    pub node_id: String,
    pub paired_at: u64,
    pub last_seen: u64,
    /// Defaults to false until explicitly enabled on desktop.
    #[serde(default)]
    pub terminal_access: bool,
    /// What else it may do. None: paired before these rights existed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rights: Option<crate::phone::Rights>,
}

impl Device {
    /// `terminal_access` stays the switch for sessions. It used to cover approvals too,
    /// and for a device paired back then it still does.
    pub fn rights(&self) -> crate::phone::Rights {
        crate::phone::Rights {
            sessions: self.terminal_access,
            ..self.rights.unwrap_or(crate::phone::Rights { approvals: self.terminal_access, ..Default::default() })
        }
    }
}

#[derive(Debug, Default)]
pub struct DeviceStore {
    path: PathBuf,
    devices: Vec<Device>,
}

fn save_devices(path: &Path, devices: &[Device]) -> Result<(), String> {
    let text = serde_json::to_string_pretty(devices).map_err(|e| e.to_string())?;
    let dir = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("remote-devices.json");
    let nonce: u64 = rand::random();
    let tmp = dir.join(format!(".{name}.{nonce:016x}.tmp"));
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let write_res = (|| -> Result<(), String> {
        let mut file = opts.open(&tmp).map_err(|e| e.to_string())?;
        file.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
        drop(file);
        std::fs::rename(&tmp, path).map_err(|e| e.to_string())?;
        Ok(())
    })();
    if write_res.is_err() {
        let _ = std::fs::remove_file(&tmp);
        return write_res;
    }
    #[cfg(unix)]
    if let Ok(d) = std::fs::File::open(dir) {
        let _ = d.sync_all();
    }
    Ok(())
}

impl DeviceStore {
    pub fn load(path: &Path) -> Self {
        let devices = std::fs::read_to_string(path)
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or_default();
        Self {
            path: path.to_path_buf(),
            devices,
        }
    }

    pub fn list(&self) -> &[Device] {
        &self.devices
    }

    pub fn add(&mut self, name: &str, node_id: &str, now: u64) -> Result<(), String> {
        self.add_with(name, node_id, now, None)
    }

    pub fn add_with(&mut self, name: &str, node_id: &str, now: u64, rights: Option<crate::phone::Rights>) -> Result<(), String> {
        let mut next = self.devices.clone();
        next.retain(|d| d.node_id != node_id);
        next.push(Device {
            name: name.trim().chars().take(60).collect(),
            node_id: node_id.to_string(),
            paired_at: now,
            last_seen: now,
            terminal_access: rights.is_some_and(|r| r.sessions),
            rights,
        });
        save_devices(&self.path, &next)?;
        self.devices = next;
        Ok(())
    }

    pub fn rights(&self, node_id: &str) -> crate::phone::Rights {
        self.devices.iter().find(|d| d.node_id == node_id).map(Device::rights).unwrap_or_default()
    }

    pub fn set_rights(&mut self, node_id: &str, rights: crate::phone::Rights) -> Result<bool, String> {
        let Some(idx) = self.devices.iter().position(|d| d.node_id == node_id) else {
            return Ok(false);
        };
        let mut next = self.devices.clone();
        next[idx].terminal_access = rights.sessions;
        next[idx].rights = Some(rights);
        save_devices(&self.path, &next)?;
        self.devices = next;
        Ok(true)
    }

    pub fn revoke(&mut self, node_id: &str) -> Result<bool, String> {
        let mut next = self.devices.clone();
        let before = next.len();
        next.retain(|d| d.node_id != node_id);
        if next.len() == before {
            return Ok(false);
        }
        save_devices(&self.path, &next)?;
        self.devices = next;
        Ok(true)
    }

    pub fn set_terminal_access(&mut self, node_id: &str, enabled: bool) -> Result<bool, String> {
        let Some(idx) = self.devices.iter().position(|d| d.node_id == node_id) else {
            return Ok(false);
        };
        let mut next = self.devices.clone();
        next[idx].terminal_access = enabled;
        save_devices(&self.path, &next)?;
        self.devices = next;
        Ok(true)
    }

    pub fn has_terminal_access(&self, node_id: &str) -> bool {
        self.devices
            .iter()
            .any(|d| d.node_id == node_id && d.terminal_access)
    }

    /// Marks the device seen; false if it is not paired.
    pub fn touch(&mut self, node_id: &str, now: u64) -> bool {
        let Some(idx) = self.devices.iter().position(|d| d.node_id == node_id) else {
            return false;
        };
        // A write per request would be noisy: once a minute is enough.
        if now.saturating_sub(self.devices[idx].last_seen) >= 60 {
            let mut next = self.devices.clone();
            next[idx].last_seen = now;
            if save_devices(&self.path, &next).is_ok() {
                self.devices = next;
            }
        }
        true
    }
}

// ----------------------------------------------------------- pairing token ----

/// At most one outstanding code; a new one replaces the old.
#[derive(Debug, Default)]
pub struct PairingTokens {
    current: Option<(String, u64)>,
}

impl PairingTokens {
    /// Returns the token and the unix second it expires.
    pub fn issue(&mut self, now: u64) -> (String, u64) {
        let bytes: [u8; 16] = rand::random();
        let token = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes);
        let expires = now + PAIRING_TTL_SECS;
        self.current = Some((token.clone(), expires));
        (token, expires)
    }

    /// True once per issued token, and only before it expires.
    pub fn redeem(&mut self, token: &str, now: u64) -> bool {
        let Some((t, expires)) = self.current.take() else {
            return false;
        };
        if now < expires && constant_time_eq(t.as_bytes(), token.as_bytes()) {
            true
        } else {
            // A wrong guess must not burn a still-valid code; expiry drops it.
            if now < expires {
                self.current = Some((t, expires));
            }
            false
        }
    }
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// What the QR code carries; the phone dials `node` (via `relay` if it can't
/// find it otherwise) and sends `Request::Pair` with `token`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PairingPayload {
    pub v: u32,
    pub node: String,
    pub relay: Option<String>,
    pub token: String,
    /// Shown on the phone before it connects.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

const PAYLOAD_PREFIX: &str = "desk://pair/";

pub fn encode_payload(p: &PairingPayload) -> String {
    let json = serde_json::to_vec(p).unwrap_or_default();
    format!(
        "{PAYLOAD_PREFIX}{}",
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(json)
    )
}

pub fn decode_payload(s: &str) -> Result<PairingPayload, String> {
    let b64 = s.strip_prefix(PAYLOAD_PREFIX).ok_or("not a desk pairing code")?;
    let json = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(b64)
        .map_err(|e| e.to_string())?;
    serde_json::from_slice(&json).map_err(|e| e.to_string())
}

// ------------------------------------------------------------------ routes ----

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum RouteKind {
    /// Direct, on the same local network.
    Lan,
    /// Direct over the internet (hole-punched).
    Direct,
    Relay,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteInfo {
    pub kind: RouteKind,
    pub latency_ms: u32,
}

pub fn is_local_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => v.is_private() || v.is_loopback() || v.is_link_local(),
        IpAddr::V6(v) => {
            let first = v.segments()[0];
            v.is_loopback() || (first & 0xfe00) == 0xfc00 || (first & 0xffc0) == 0xfe80
        }
    }
}

pub fn classify(addr: &TransportAddr) -> RouteKind {
    match addr {
        TransportAddr::Ip(sa) if is_local_ip(sa.ip()) => RouteKind::Lan,
        TransportAddr::Ip(_) => RouteKind::Direct,
        _ => RouteKind::Relay,
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceStatus {
    #[serde(flatten)]
    pub device: Device,
    /// None while the device is not connected.
    pub route: Option<RouteInfo>,
}

// -------------------------------------------------------------------- core ----

pub type StatusSink = Box<dyn Fn(Vec<DeviceStatus>) + Send + Sync>;

fn load_bot_replies(
    path: &Path,
    devices: &[Device],
    now: u64,
) -> HashMap<String, Vec<BotReply>> {
    if path.as_os_str().is_empty() {
        return HashMap::new();
    }
    let mut map: HashMap<String, Vec<BotReply>> = std::fs::read_to_string(path)
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default();
    map.retain(|peer, queue| {
        if !devices.iter().any(|d| d.node_id == *peer) {
            return false;
        }
        queue.retain(|r| now.saturating_sub(r.ts) < BOT_REPLY_TTL_SECS);
        let extra = queue.len().saturating_sub(MAX_BOT_REPLIES);
        queue.drain(..extra);
        !queue.is_empty()
    });
    map
}

fn save_bot_replies(path: &Path, queues: &HashMap<String, Vec<BotReply>>) -> Result<(), String> {
    if path.as_os_str().is_empty() {
        return Ok(());
    }
    let text = serde_json::to_string_pretty(queues).map_err(|e| e.to_string())?;
    let dir = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("remote-bot-replies.json");
    let nonce: u64 = rand::random();
    let tmp = dir.join(format!(".{name}.{nonce:016x}.tmp"));
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let write_res = (|| -> Result<(), String> {
        let mut file = opts.open(&tmp).map_err(|e| e.to_string())?;
        #[cfg(windows)]
        restrict_windows_acl(&tmp)?;
        file.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
        drop(file);
        std::fs::rename(&tmp, path).map_err(|e| e.to_string())?;
        Ok(())
    })();
    if write_res.is_err() {
        let _ = std::fs::remove_file(&tmp);
        return write_res;
    }
    #[cfg(unix)]
    if let Ok(d) = std::fs::File::open(dir) {
        let _ = d.sync_all();
    }
    Ok(())
}

pub struct Core {
    store: Mutex<DeviceStore>,
    pub push: crate::remote_delivery::PushStore,
    tokens: Mutex<PairingTokens>,
    bridge: Arc<dyn Bridge>,
    routes: Mutex<HashMap<String, RouteInfo>>,
    on_status: StatusSink,
    replies_path: PathBuf,
    bot_replies: Mutex<HashMap<String, Vec<BotReply>>>,
    /// Open voice calls: id -> (owning device, last activity).
    calls: Mutex<HashMap<String, (String, u64)>>,
    /// Call slots promised to a start that is still opening its thread. Only changed
    /// while `calls` is locked, so capacity is checked and reserved in one step.
    starting: AtomicUsize,
    /// One counter per device, bumped whenever its authorization shrinks or restarts
    /// (revoked, terminal access off, paired again). Work that began under an older
    /// value must not commit or release its result.
    generations: Mutex<HashMap<String, u64>>,
    /// Remote access was switched off: nothing is served until `resume`.
    stopped: AtomicBool,
    /// When a phone that came for its notices last found something going on here.
    busy: AtomicU64,
    /// "Done for today".
    silence: Silence,
}

impl Core {
    pub fn new(store: DeviceStore, bridge: Arc<dyn Bridge>, on_status: StatusSink) -> Arc<Self> {
        let replies_path = if store.path.as_os_str().is_empty() {
            PathBuf::new()
        } else {
            store.path.with_file_name("remote-bot-replies.json")
        };
        let bot_replies = load_bot_replies(&replies_path, store.list(), now());
        let push_path = if store.path.as_os_str().is_empty() { PathBuf::new() } else { store.path.with_file_name("remote-push.json") };
        Arc::new(Self {
            push: crate::remote_delivery::PushStore::new(push_path).heeding(bridge.silence()),
            silence: bridge.silence(),
            store: Mutex::new(store),
            tokens: Mutex::new(PairingTokens::default()),
            bridge,
            routes: Mutex::new(HashMap::new()),
            on_status,
            replies_path,
            bot_replies: Mutex::new(bot_replies),
            calls: Mutex::new(HashMap::new()),
            starting: AtomicUsize::new(0),
            generations: Mutex::new(HashMap::new()),
            stopped: AtomicBool::new(false),
            busy: AtomicU64::new(now()),
        })
    }

    /// How many seconds the phone may hang up and rest: an open connection costs battery,
    /// but we never rest during an active call or past an upcoming scheduled call.
    fn rest_secs(&self, now: u64) -> Option<u32> {
        // A call lives on this connection, on this phone or on another one.
        if !self.calls.lock().unwrap().is_empty() || !self.bridge.idle() {
            self.busy.store(now, Ordering::SeqCst);
        }
        if now.saturating_sub(self.busy.load(Ordering::SeqCst)) < QUIET_SECS {
            return None;
        }
        const WAKE_LEAD_SECS: u32 = 90;
        const MIN_REST_SECS: u32 = 60;
        match self.bridge.next_wake_secs() {
            Some(due_in) => {
                let target = due_in.saturating_sub(WAKE_LEAD_SECS);
                (target >= MIN_REST_SECS).then(|| target.min(PHONE_REST_SECS))
            }
            None => Some(PHONE_REST_SECS),
        }
    }

    fn queue_bot_reply(&self, reply: BotReply) -> bool {
        let has_devices = {
            let store = self.store.lock().unwrap();
            let devices = store.list();
            if devices.is_empty() {
                return false;
            }
            let mut queues = self.bot_replies.lock().unwrap();
            for device in devices {
                let queue = queues.entry(device.node_id.clone()).or_default();
                queue.retain(|r| r.id != reply.id && reply.ts.saturating_sub(r.ts) < BOT_REPLY_TTL_SECS);
                queue.push(reply.clone());
                // With 4000 chars per summary even worst-case JSON escaping fits MAX_FRAME.
                let extra = queue.len().saturating_sub(MAX_BOT_REPLIES);
                queue.drain(..extra);
            }
            if let Err(e) = save_bot_replies(&self.replies_path, &queues) {
                eprintln!("remote: cannot persist bot replies: {e}");
            }
            true
        };
        has_devices
    }

    fn generation(&self, peer: &str) -> u64 {
        self.generations.lock().unwrap().get(peer).copied().unwrap_or(0)
    }

    /// The device's authorization changed: older in-flight work is void. Hangs up its calls.
    fn invalidate(&self, peer: &str) {
        *self.generations.lock().unwrap().entry(peer.to_string()).or_insert(0) += 1;
        {
            let mut queues = self.bot_replies.lock().unwrap();
            if queues.remove(peer).is_some()
                && let Err(e) = save_bot_replies(&self.replies_path, &queues)
            {
                eprintln!("remote: cannot persist bot replies: {e}");
            }
        }
        self.end_calls_of(peer);
    }

    /// Remote access is being switched off: refuse late requests, drop the pairing code
    /// and hang up every call, so no agent keeps running for a service that is off.
    pub fn shutdown(&self) {
        self.stopped.store(true, Ordering::SeqCst);
        *self.tokens.lock().unwrap() = PairingTokens::default();
        let ids: Vec<String> = {
            let mut calls = self.calls.lock().unwrap();
            calls.drain().map(|(id, _)| id).collect()
        };
        for id in ids {
            self.bridge.call_end(&id);
        }
    }

    /// Remote access is on again.
    pub fn resume(&self) {
        self.stopped.store(false, Ordering::SeqCst);
    }

    /// The device may still use terminal features, as of generation `epoch`.
    fn still_authorized(&self, peer: &str, epoch: u64) -> bool {
        !self.stopped.load(Ordering::SeqCst)
            && self.generation(peer) == epoch
            && self.store.lock().unwrap().has_terminal_access(peer)
    }

    /// Hangs up every call a device holds (revoked, or its access taken away).
    fn end_calls_of(&self, peer: &str) {
        let ids: Vec<String> = {
            let mut calls = self.calls.lock().unwrap();
            let ids: Vec<String> =
                calls.iter().filter(|(_, (p, _))| p == peer).map(|(id, _)| id.clone()).collect();
            for id in &ids {
                calls.remove(id);
            }
            ids
        };
        for id in ids {
            self.bridge.call_end(&id);
        }
    }

    /// Hangs up calls nobody has spoken into for `CALL_IDLE_SECS`; true when any was.
    pub fn reap_idle_calls(&self, now: u64) -> bool {
        let stale: Vec<String> = {
            let mut calls = self.calls.lock().unwrap();
            let stale: Vec<String> = calls
                .iter()
                .filter(|(_, (_, last))| now.saturating_sub(*last) >= CALL_IDLE_SECS)
                .map(|(id, _)| id.clone())
                .collect();
            for id in &stale {
                calls.remove(id);
            }
            stale
        };
        for id in &stale {
            self.bridge.call_end(id);
        }
        !stale.is_empty()
    }

    fn owns_call(&self, peer: &str, id: &str) -> bool {
        matches!(self.calls.lock().unwrap().get(id), Some((owner, _)) if owner == peer)
    }

    /// The call `peer` holds under `id`, marked active now; none for another device's.
    fn touch_call(&self, peer: &str, id: &str, now: u64) -> bool {
        match self.calls.lock().unwrap().get_mut(id) {
            Some((owner, last)) if owner == peer => {
                *last = now;
                true
            }
            _ => false,
        }
    }

    pub fn issue_token(&self, now: u64) -> (String, u64) {
        self.tokens.lock().unwrap().issue(now)
    }

    pub fn status(&self) -> Vec<DeviceStatus> {
        let routes = self.routes.lock().unwrap();
        self.store
            .lock()
            .unwrap()
            .list()
            .iter()
            .map(|d| DeviceStatus {
                device: d.clone(),
                route: routes.get(&d.node_id).cloned(),
            })
            .collect()
    }

    fn publish(&self) {
        (self.on_status)(self.status());
    }

    /// Phones that nothing can reach before their app is updated. The app names itself "Android" when
    /// it pairs; a new one comes for its notices, an older one may use ntfy or be switched off here.
    fn old_androids(&self) -> usize {
        let push = self.push.view();
        self.status().iter().map(|d| &d.device).filter(|d| d.name == "Android" && !push.direct.contains_key(&d.node_id)
            && match push.devices.get(&d.node_id) { Some(on) => *on && push.server.is_empty(), None => true }).count()
    }

    pub fn revoke(&self, node_id: &str) -> Result<bool, String> {
        let removed = self.store.lock().unwrap().revoke(node_id)?;
        if removed {
            self.invalidate(node_id);
            let _ = self.push.revoke(node_id);
            self.routes.lock().unwrap().remove(node_id);
            self.publish();
        }
        Ok(removed)
    }

    pub fn set_terminal_access(&self, node_id: &str, enabled: bool) -> Result<bool, String> {
        let updated = self
            .store
            .lock()
            .unwrap()
            .set_terminal_access(node_id, enabled)?;
        if updated {
            if !enabled {
                self.invalidate(node_id);
            }
            self.publish();
        }
        Ok(updated)
    }

    pub fn set_rights(&self, node_id: &str, rights: crate::phone::Rights) -> Result<bool, String> {
        self.change_rights(node_id, |_| rights)
    }

    /// Reads and writes under one lock: a phone that gives a right up must not bring back one
    /// that the owner takes away at the same moment.
    fn change_rights(&self, node_id: &str, next: impl FnOnce(crate::phone::Rights) -> crate::phone::Rights) -> Result<bool, String> {
        let taken = {
            let mut store = self.store.lock().unwrap();
            let before = store.rights(node_id);
            let rights = next(before);
            store.set_rights(node_id, rights)? && before.and(rights) != before
        };
        if taken {
            // Something was taken away: work begun under the old rights is void.
            self.invalidate(node_id);
        }
        self.publish();
        Ok(self.store.lock().unwrap().list().iter().any(|d| d.node_id == node_id))
    }

    fn set_route(&self, node_id: &str, route: Option<RouteInfo>) {
        {
            let mut routes = self.routes.lock().unwrap();
            let changed = match &route {
                Some(r) => routes.insert(node_id.to_string(), r.clone()).as_ref() != Some(r),
                None => routes.remove(node_id).is_some(),
            };
            if !changed {
                return;
            }
        }
        self.publish();
    }

    /// Answers one request from `peer` (its authenticated node id).
    pub fn handle(&self, peer: &str, req: Request, now: u64) -> Response {
        if self.stopped.load(Ordering::SeqCst) {
            return error("stopped", "remote access is switched off");
        }
        let pairing = match &req {
            Request::Pair { token, name } => Some((token, name, None)),
            Request::Connect { token, name, rights } => Some((token, name, Some(*rights))),
            _ => None,
        };
        if let Some((token, name, rights)) = pairing {
            if !self.tokens.lock().unwrap().redeem(token, now) {
                return error("token", "pairing code is wrong, spent or expired");
            }
            if let Err(e) = self.store.lock().unwrap().add_with(name, peer, now, rights) {
                return error("internal", format!("could not save paired device: {e}"));
            }
            // Pairing again resets the device (terminal access off): calls it held and
            // work started under the old grant end here.
            self.invalidate(peer);
            let _ = self.push.revoke(peer);
            self.publish();
            return Response::Paired;
        }
        // Taken before the rights are read: a right withdrawn in between voids the result.
        let epoch = self.generation(peer);
        let rights = {
            let mut store = self.store.lock().unwrap();
            if !store.touch(peer, now) {
                return error("unauthorized", "device is not paired");
            }
            store.rights(peer)
        };
        let terminal_access = rights.sessions;
        match req {
            Request::Pair { .. } | Request::Connect { .. } => unreachable!(),
            Request::KeepRights { rights: wanted } => {
                let mut kept = wanted;
                match self.change_rights(peer, |now| {
                    kept = now.and(wanted);
                    kept
                }) {
                    Ok(_) => Response::Done { data: serde_json::json!({ "rights": kept }) },
                    Err(e) => error("internal", e),
                }
            }
            Request::Do { action } => {
                if !rights.allows(action.right()) {
                    return error("forbidden", "this phone does not have the right to do this");
                }
                if let Err(e) = action.check() {
                    return error("bad_request", e);
                }
                if !action.while_locked() && self.bridge.locked() {
                    return locked_error();
                }
                let about = action == crate::phone::Action::Computer;
                let list = matches!(action, crate::phone::Action::Inbox { .. });
                let result = self.bridge.phone(peer, action);
                // A picture or a conversation is released only to a device that may still see it.
                if self.stopped.load(Ordering::SeqCst) || self.generation(peer) != epoch {
                    return error("forbidden", "the right to do this was withdrawn");
                }
                match result {
                    Ok(mut data) => {
                        if about {
                            data["rights"] = serde_json::json!(rights);
                        }
                        if list {
                            crate::phone::Action::keep_within(rights, &mut data);
                        }
                        Response::Done { data }
                    }
                    Err(e) => error("action", e),
                }
            }
            Request::PushSubscription => {
                if self.bridge.locked() { return locked_error(); }
                let store = self.store.lock().unwrap();
                let subscription = store.list().iter().find(|d| d.node_id == peer)
                    .and_then(|d| self.push.subscription(peer, d.paired_at));
                Response::PushSubscription { subscription }
            }
            Request::PushToken { token, language, key } => {
                // Not under the lock of the devices: a notice on its way to Apple holds the other one.
                let paired = self.store.lock().unwrap().list().iter().find(|d| d.node_id == peer).map(|d| d.paired_at);
                let Some(paired_at) = paired else {
                    return error("unauthorized", "device is not paired");
                };
                match self.push.apple_token(peer, paired_at, token.as_deref(), language.as_deref() == Some("en"), key.as_deref()) {
                    Ok(()) => Response::Done { data: serde_json::json!({}) },
                    Err(e) => error("bad_request", e),
                }
            }
            Request::Notices { ack, allowed, wait, language, ring_cap, ring_blocked } => {
                let paired = self.store.lock().unwrap().list().iter().find(|d| d.node_id == peer).map(|d| d.paired_at);
                let Some(paired_at) = paired else {
                    return error("unauthorized", "device is not paired");
                };
                let ask = crate::remote_delivery::Ask {
                    node: peer,
                    paired_at,
                    may: rights.into(),
                    allowed,
                    english: language.as_deref() == Some("en"),
                    ack: &ack,
                    ring_cap,
                    ring_blocked,
                };
                let alive = || !self.stopped.load(Ordering::SeqCst) && self.generation(peer) == epoch;
                let wait = Duration::from_secs(wait.into()).min(CALL_TURN_TIMEOUT);
                let asked = Instant::now();
                match self.push.notices(&ask, now, wait, &alive) {
                    Ok(_) if self.stopped.load(Ordering::SeqCst) => error("stopped", "remote access is switched off"),
                    Ok(_) if !self.store.lock().unwrap().list().iter().any(|d| d.node_id == peer && d.paired_at == paired_at) =>
                        error("unauthorized", "device is not paired"),
                    // Its rights have changed: it asks again at once. After an error it would rest first.
                    Ok(_) if !alive() => Response::Done { data: serde_json::json!({ "notices": [], "on": self.push.view().devices.get(peer) }) },
                    Ok(notices) => {
                        let now = now + asked.elapsed().as_secs();
                        let ringing = !self.bridge.pending_calls().is_empty();
                        let rest = if notices.is_empty() { self.rest_secs(now) } else { None };
                        // After "Done for today" the phone takes its alarms away; `ringing` lets Android drop stale call rings.
                        let mut data = serde_json::json!({
                            "notices": notices,
                            "on": self.push.view().devices.get(peer),
                            "open": self.push.counts(),
                            "silent": self.silence.is_on(now),
                            "ringing": ringing,
                        });
                        // An older app does not know it and stays connected.
                        if let Some(secs) = rest {
                            data["rest"] = secs.into();
                        }
                        // The phone must hear the agent also with its screen off, as long as they talk.
                        if self.calls.lock().unwrap().values().any(|(owner, _)| owner == peer) {
                            data["call"] = true.into();
                        }
                        Response::Done { data }
                    }
                    Err(e) => error("internal", e),
                }
            }
            Request::ListSessions => Response::Sessions {
                sessions: self.bridge.sessions(),
            },
            Request::DeskInfo => Response::DeskInfo {
                info: self.bridge.desk_info(),
            },
            Request::ReadLines { slug, lines } => {
                if !terminal_access {
                    return error("forbidden", "terminal access is disabled for this device");
                }
                match self.bridge.read_lines(&slug, lines.clamp(1, MAX_LINES)) {
                    Ok(text) => truncate_lines_response(slug, &text, MAX_FRAME),
                    Err(e) => error("session", e),
                }
            }
            Request::SendText { slug, text } => {
                if !terminal_access {
                    return error("forbidden", "terminal access is disabled for this device");
                }
                if text.len() > MAX_TEXT {
                    return error("too_long", "text is too long");
                }
                if self.bridge.locked() {
                    return locked_error();
                }
                match self.bridge.send_text(&slug, &text) {
                    Ok(()) => Response::Sent,
                    Err(e) => error("session", e),
                }
            }
            Request::BotReplies { ack } => {
                if self.bridge.locked() { return locked_error(); }
                let mut queues = self.bot_replies.lock().unwrap();
                let Some(queue) = queues.get_mut(peer) else {
                    return Response::BotReplies { replies: vec![] };
                };
                let before_len = queue.len();
                if let Some(i) = queue.iter().position(|r| Some(&r.id) == ack.as_ref()) {
                    queue.drain(..=i);
                }
                queue.retain(|r| now.saturating_sub(r.ts) < BOT_REPLY_TTL_SECS);
                // The phone tells of each one that it gets, so during "Done for today" they wait here.
                let out = if self.silence.is_on(now) { vec![] } else { queue.clone() };
                if queue.len() != before_len {
                    if queue.is_empty() {
                        queues.remove(peer);
                    }
                    if let Err(e) = save_bot_replies(&self.replies_path, &queues) {
                        eprintln!("remote: cannot persist bot replies: {e}");
                    }
                }
                Response::BotReplies { replies: out }
            }
            Request::ListPermissions => {
                if !rights.approvals {
                    return error("forbidden", "terminal access is disabled for this device");
                }
                Response::Permissions {
                    requests: fit_requests(self.bridge.permissions()),
                }
            }
            Request::CallStart { project, incoming_id } => {
                if !terminal_access {
                    return error("forbidden", "terminal access is disabled for this device");
                }
                if self.bridge.locked() {
                    return locked_error();
                }
                // Hang up calls nobody has spoken into for a long time first.
                self.reap_idle_calls(now);
                let epoch = self.generation(peer);
                // Reserve the slot before the bridge opens anything or claims a ring: a start
                // that loses the last slot must fail before it can take the ring from everyone.
                {
                    let calls = self.calls.lock().unwrap();
                    if calls.len() + self.starting.load(Ordering::SeqCst) >= MAX_CALLS {
                        return error("busy", "too many calls are open");
                    }
                    self.starting.fetch_add(1, Ordering::SeqCst);
                }
                let release = || {
                    let _calls = self.calls.lock().unwrap();
                    self.starting.fetch_sub(1, Ordering::SeqCst);
                };
                match self.bridge.call_start(project.as_deref(), incoming_id.as_deref()) {
                    Ok(started) => {
                        // Commit the slot against the authorization the start began under: a
                        // revoke, a downgrade, a re-pair or a stop in between hangs it up.
                        let mut calls = self.calls.lock().unwrap();
                        self.starting.fetch_sub(1, Ordering::SeqCst);
                        if !self.still_authorized(peer, epoch) {
                            drop(calls);
                            self.bridge.call_end(&started.call_id);
                            return error("forbidden", "terminal access is disabled for this device");
                        }
                        calls.insert(started.call_id.clone(), (peer.to_string(), now));
                        drop(calls);
                        if let Some(ring) = incoming_id.as_deref() {
                            self.push.mark_call_reach(ring, crate::remote_delivery::CallReach::Confirmed);
                            self.bridge.call_committed(ring);
                        }
                        Response::CallStarted {
                            call_id: started.call_id,
                            project: started.project,
                            greeting: started.greeting,
                            can: self.bridge.call_capabilities(),
                        }
                    }
                    Err(e) => {
                        release();
                        error("call", e)
                    }
                }
            }
            Request::CallSay { call_id, text } => {
                if !terminal_access {
                    return error("forbidden", "terminal access is disabled for this device");
                }
                // Empty text goes on waiting for a turn that timed out earlier.
                if text.len() > MAX_TEXT {
                    return error("too_long", "text is too long");
                }
                if self.bridge.locked() {
                    return locked_error();
                }
                if !self.touch_call(peer, &call_id, now) {
                    return error("no_call", "no such call");
                }
                let epoch = self.generation(peer);
                let result = self.bridge.call_say(&call_id, &text);
                // The reply is private: release it only if the device still holds this call
                // under the same authorization (it may have been revoked while the agent thought).
                if result.is_ok() && !(self.still_authorized(peer, epoch) && self.owns_call(peer, &call_id)) {
                    return error("forbidden", "terminal access was withdrawn during the turn");
                }
                match result {
                    Ok(reply) => {
                        Response::CallReply {
                            text: tail_fitting_json_head(&reply, MAX_CALL_REPLY),
                            call_id,
                        }
                    }
                    // The text was refused: the previous turn is still running.
                    Err(e) if e == "busy" => error("busy", "the agent is still answering the previous turn"),
                    // Another request is already collecting this turn's reply.
                    Err(e) if e == "collecting" => error("collecting", "another request is collecting this turn"),
                    Err(e) if e == "timeout" => error("timeout", "the agent took too long to answer"),
                    Err(e) => error("call", e),
                }
            }
            Request::CallProgress { call_id } => {
                if !terminal_access {
                    return error("forbidden", "terminal access is disabled for this device");
                }
                if self.bridge.locked() {
                    return locked_error();
                }
                if !self.touch_call(peer, &call_id, now) {
                    return error("no_call", "no such call");
                }
                let epoch = self.generation(peer);
                let result = self.bridge.call_progress(&call_id);
                if result.is_ok() && !(self.still_authorized(peer, epoch) && self.owns_call(peer, &call_id)) {
                    return error("forbidden", "terminal access was withdrawn during the turn");
                }
                match result {
                    Ok(progress) => Response::CallProgress {
                        call_id,
                        activity: progress.activity.map(|a| tail_fitting_json_head(&a, 200)),
                        text: progress.text.map(|t| tail_fitting_json_head(&t, MAX_CALL_REPLY)),
                    },
                    Err(e) => error("no_call", e),
                }
            }
            Request::CallEnd { call_id } => {
                if !terminal_access {
                    return error("forbidden", "terminal access is disabled for this device");
                }
                let owned = {
                    let mut calls = self.calls.lock().unwrap();
                    match calls.get(&call_id) {
                        Some((owner, _)) if owner == peer => {
                            calls.remove(&call_id);
                            true
                        }
                        _ => false,
                    }
                };
                if owned {
                    self.bridge.call_end(&call_id);
                    Response::CallEnded
                } else if self.bridge.decline_pending_call(&call_id) {
                    self.push.mark_call_reach(&call_id, crate::remote_delivery::CallReach::Confirmed);
                    Response::CallEnded
                } else {
                    error("no_call", "no such call")
                }
            }
            Request::CallRinging { call_id, blocked } => {
                if !terminal_access {
                    return error("forbidden", "terminal access is disabled for this device");
                }
                let reach = if blocked {
                    crate::remote_delivery::CallReach::Blocked
                } else {
                    crate::remote_delivery::CallReach::Confirmed
                };
                self.push.mark_call_reach(&call_id, reach);
                Response::Done { data: serde_json::json!({ "ok": true }) }
            }
            Request::PendingCalls => {
                if !terminal_access {
                    return error("forbidden", "terminal access is disabled for this device");
                }
                let calls = self.bridge.pending_calls();
                for c in &calls {
                    self.push.mark_call_reach(&c.id, crate::remote_delivery::CallReach::OldApp);
                }
                Response::PendingCalls { calls }
            }
            Request::AnswerPermission { id, allow } => {
                if !rights.approvals {
                    return error("forbidden", "terminal access is disabled for this device");
                }
                if self.bridge.locked() {
                    return locked_error();
                }
                match self.bridge.answer_permission(&id, allow) {
                    Ok(()) => Response::Answered,
                    Err(e) if e == "stale" => {
                        error("stale", "permission prompt changed before answer was sent")
                    }
                    Err(e) => error("session", e),
                }
            }
        }
    }
}

// ------------------------------------------------------------------- iroh ----

struct Handler {
    core: Arc<Core>,
    stream_slots: Arc<tokio::sync::Semaphore>,
    mem_budget: Arc<tokio::sync::Semaphore>,
}

impl std::fmt::Debug for Handler {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Handler")
    }
}

impl Handler {
    /// Reports the connection's selected path every `ROUTE_POLL` until it closes.
    fn monitor(&self, conn: Connection, peer: String) {
        let core = self.core.clone();
        tokio::spawn(async move {
            loop {
                let route = conn.paths().iter().find(|p| p.is_selected()).map(|p| RouteInfo {
                    kind: classify(p.remote_addr()),
                    latency_ms: p.rtt().as_millis().min(u32::MAX as u128) as u32,
                });
                core.set_route(&peer, route);
                tokio::select! {
                    _ = conn.closed() => break,
                    _ = tokio::time::sleep(ROUTE_POLL) => {}
                }
            }
            core.set_route(&peer, None);
        });
    }
}

async fn handle_stream<R, W>(
    core: Arc<Core>,
    peer: String,
    mut recv: R,
    mut send: W,
    read_timeout: Duration,
    write_timeout: Duration,
    budget: Arc<tokio::sync::Semaphore>,
) -> bool
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    let (resp, should_reply) = match read_frame_with_limits::<_, Request>(&mut recv, read_timeout, &budget).await {
        Ok(req) => {
            let r = tokio::task::spawn_blocking(move || core.handle(&peer, req, now()))
                .await
                .unwrap_or_else(|_| error("internal", "handler failed"));
            (r, true)
        }
        Err(e) if e == "request timed out" => (error("timeout", e), false),
        Err(e) if e == "server busy" => (error("busy", e), true),
        Err(e) => (error("bad_request", e), true),
    };
    if !should_reply {
        return false;
    }
    match write_frame_with_limits(&mut send, &resp, write_timeout, &budget).await {
        Ok(()) => true,
        Err(e) if e == "frame too large" => {
            let err_resp = error("too_large", "response exceeds frame limit");
            tokio::time::timeout(write_timeout, write_frame(&mut send, &err_resp))
                .await
                .is_ok_and(|r| r.is_ok())
        }
        Err(e) if e == "server busy" => {
            let err_resp = error("busy", "server busy");
            tokio::time::timeout(write_timeout, write_frame(&mut send, &err_resp))
                .await
                .is_ok_and(|r| r.is_ok())
        }
        Err(_) => false,
    }
}

impl ProtocolHandler for Handler {
    async fn accept(&self, conn: Connection) -> Result<(), AcceptError> {
        let peer = conn.remote_id().to_string();
        self.monitor(conn.clone(), peer.clone());
        while let Ok((mut send, recv)) = conn.accept_bi().await {
            let Ok(slot) = self.stream_slots.clone().try_acquire_owned() else {
                let _ = send.finish();
                continue;
            };
            let core = self.core.clone();
            let peer = peer.clone();
            let budget = self.mem_budget.clone();
            tokio::spawn(async move {
                let _slot = slot;
                if handle_stream(
                    core,
                    peer,
                    recv,
                    &mut send,
                    REQUEST_READ_TIMEOUT,
                    RESPONSE_WRITE_TIMEOUT,
                    budget,
                )
                .await
                {
                    let _ = send.finish();
                    // Let the peer read the answer before the stream is dropped.
                    let _ = tokio::time::timeout(STREAM_STOP_TIMEOUT, send.stopped()).await;
                }
            });
        }
        Ok(())
    }
}

/// One request on a fresh stream (what the phone does).
pub async fn call(conn: &Connection, req: &Request) -> Result<Response, String> {
    let (mut send, mut recv) = conn.open_bi().await.map_err(|e| e.to_string())?;
    write_frame(&mut send, req).await?;
    send.finish().map_err(|e| e.to_string())?;
    read_frame(&mut recv).await
}

pub struct Remote {
    endpoint: Endpoint,
    router: Router,
    core: Arc<Core>,
    /// Hangs up abandoned calls on a timer (see `Core::reap_idle_calls`).
    reaper: tokio::task::JoinHandle<()>,
}

impl Remote {
    /// Serves `core` on an already bound endpoint.
    pub fn serve(endpoint: Endpoint, core: Arc<Core>) -> Self {
        core.resume();
        let handler = Handler {
            core: core.clone(),
            stream_slots: Arc::new(tokio::sync::Semaphore::new(MAX_CONCURRENT_STREAMS)),
            mem_budget: Arc::new(tokio::sync::Semaphore::new(MAX_MEMORY_BUDGET)),
        };
        let router = Router::builder(endpoint.clone())
            .accept(ALPN, handler)
            .spawn();
        let reaper = {
            let core = core.clone();
            tokio::spawn(async move {
                let mut tick = tokio::time::interval(CALL_REAP_EVERY);
                loop {
                    tick.tick().await;
                    core.reap_idle_calls(now());
                }
            })
        };
        Self {
            endpoint,
            router,
            core,
            reaper,
        }
    }

    /// The production endpoint: n0's discovery and relays, or `relay_url` as
    /// the only relay for a self-hosted one.
    pub async fn bind(key: SecretKey, relay_url: Option<&str>) -> Result<Endpoint, String> {
        use iroh::endpoint::presets;
        let mut b = Endpoint::builder(presets::N0).secret_key(key);
        if let Some(url) = relay_url.map(str::trim).filter(|u| !u.is_empty()) {
            let url = url.parse().map_err(|e| format!("bad relay url: {e}"))?;
            b = b.relay_mode(RelayMode::custom([url]));
        }
        b.bind().await.map_err(|e| e.to_string())
    }

    pub fn node_id(&self) -> String {
        self.endpoint.id().to_string()
    }

    /// Where the phone can reach us besides direct addresses (empty until the
    /// home relay answered, or with relays disabled).
    pub fn relay_url(&self) -> Option<String> {
        self.endpoint
            .addr()
            .relay_urls()
            .next()
            .map(|u| u.to_string())
    }

    pub async fn wait_online(&self, limit: Duration) {
        let _ = tokio::time::timeout(limit, self.endpoint.online()).await;
    }

    pub fn payload(&self, token: String) -> PairingPayload {
        PairingPayload {
            v: 1,
            node: self.node_id(),
            relay: self.relay_url(),
            token,
            name: Some(crate::computer_name()).filter(|n| !n.is_empty()),
        }
    }

    pub fn core(&self) -> &Arc<Core> {
        &self.core
    }

    pub async fn shutdown(self) {
        // Stop serving and hang up first: a call must not outlive the service that carried it.
        self.core.shutdown();
        self.reaper.abort();
        let _ = self.router.shutdown().await;
    }
}

pub fn parse_node_id(s: &str) -> Result<EndpointId, String> {
    s.parse().map_err(|e| format!("bad node id: {e}"))
}

#[cfg(windows)]
pub(crate) fn restrict_windows_acl(path: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let who = std::process::Command::new("whoami")
        .args(["/user", "/fo", "csv", "/nh"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("whoami failed: {e}"))?;
    if !who.status.success() {
        return Err(format!("whoami exited with {}", who.status));
    }
    let out = String::from_utf8_lossy(&who.stdout);
    let sid = out
        .trim()
        .rsplit(',')
        .next()
        .map(|s| s.trim().trim_matches('"'))
        .filter(|s| {
            s.len() > 4
                && s.starts_with("S-1-")
                && !s.ends_with('-')
                && s[4..].bytes().all(|b| b.is_ascii_digit() || b == b'-')
        })
        .ok_or_else(|| "could not determine current Windows user SID".to_string())?;
    let grant = format!("*{sid}:(F)");
    let status = std::process::Command::new("icacls")
        .arg(path)
        .args(["/inheritance:r", "/grant:r", &grant])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("icacls failed: {e}"))?;
    if !status.status.success() {
        return Err(format!(
            "icacls failed ({}): {}",
            status.status,
            String::from_utf8_lossy(&status.stderr).trim()
        ));
    }
    Ok(())
}

fn read_existing_key(path: &Path, meta: &std::fs::Metadata) -> Result<SecretKey, String> {
    if !meta.file_type().is_file() {
        return Err(format!("remote key {} is not a regular file", path.display()));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = meta.permissions().mode() & 0o777;
        if mode & 0o077 != 0 {
            return Err(format!(
                "remote key {} has insecure permissions {:04o}; expected 0600",
                path.display(),
                mode
            ));
        }
    }
    #[cfg(windows)]
    restrict_windows_acl(path)?;

    let mut opts = std::fs::OpenOptions::new();
    opts.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(libc::O_NOFOLLOW);
    }
    let file = opts.open(path).map_err(|e| e.to_string())?;
    let fmeta = file.metadata().map_err(|e| e.to_string())?;
    if !fmeta.file_type().is_file() {
        return Err(format!("remote key {} is not a regular file", path.display()));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = fmeta.permissions().mode() & 0o777;
        if mode & 0o077 != 0 {
            return Err(format!(
                "remote key {} has insecure permissions {:04o}; expected 0600",
                path.display(),
                mode
            ));
        }
    }
    let mut bytes = Vec::with_capacity(33);
    file.take(33)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    let arr = <[u8; 32]>::try_from(bytes.as_slice())
        .map_err(|_| format!("remote key {} has invalid length", path.display()))?;
    Ok(SecretKey::from_bytes(&arr))
}

fn write_key_new(path: &Path, key: &SecretKey) -> Result<(), String> {
    if let Some(dir) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts.open(path).map_err(|e| e.to_string())?;
    let write_res = (|| -> Result<(), String> {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(std::fs::Permissions::from_mode(0o600))
                .map_err(|e| e.to_string())?;
        }
        #[cfg(windows)]
        restrict_windows_acl(path)?;
        file.write_all(&key.to_bytes()).map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
        Ok(())
    })();
    drop(file);
    if write_res.is_err() {
        let _ = std::fs::remove_file(path);
        return write_res;
    }
    #[cfg(unix)]
    if let Some(dir) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
        if let Ok(d) = std::fs::File::open(dir) {
            let _ = d.sync_all();
        }
    }
    Ok(())
}

/// The endpoint's persistent key; created exclusively with private permissions
/// (0600 on unix, user-only ACL on windows) on first use.
pub fn load_or_create_key(path: &Path) -> Result<SecretKey, String> {
    match std::fs::symlink_metadata(path) {
        Ok(meta) => read_existing_key(path, &meta),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let key = SecretKey::generate();
            write_key_new(path, &key)?;
            Ok(key)
        }
        Err(e) => Err(e.to_string()),
    }
}

// ---------------------------------------------------------------- settings ----

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RemoteSettings {
    /// A self-hosted iroh relay; None uses n0's public ones.
    pub relay_url: Option<String>,
    /// Name of a Cloudflare tunnel the user created (`cloudflared tunnel run <name>`).
    pub cloudflare_tunnel: Option<String>,
}

impl RemoteSettings {
    pub fn load(path: &Path) -> Self {
        std::fs::read_to_string(path)
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or_default()
    }

    pub fn save(&self, path: &Path) -> Result<(), String> {
        let text = serde_json::to_string_pretty(self).map_err(|e| e.to_string())?;
        std::fs::write(path, text).map_err(|e| e.to_string())
    }
}

// -------------------------------------------------------------- cloudflared ----

/// The `cloudflared` binary in `path_var` (or PATH). Desk never installs it.
pub fn find_cloudflared(path_var: Option<std::ffi::OsString>) -> Option<PathBuf> {
    let path_var = path_var.or_else(|| std::env::var_os("PATH"))?;
    let name = if cfg!(windows) { "cloudflared.exe" } else { "cloudflared" };
    std::env::split_paths(&path_var)
        .map(|d| d.join(name))
        .find(|p| p.is_file())
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum TunnelStatus {
    NotInstalled,
    Stopped,
    Running { pid: u32 },
    Exited { code: Option<i32> },
}

#[derive(Default)]
pub struct Cloudflared {
    child: Option<std::process::Child>,
    exited: Option<Option<i32>>,
}

impl Cloudflared {
    /// Starts `<bin> tunnel run <tunnel>`; what it exposes is whatever the
    /// user configured for that tunnel in Cloudflare, nothing from desk.
    pub fn start(&mut self, bin: &Path, tunnel: &str) -> Result<(), String> {
        let tunnel = tunnel.trim();
        if tunnel.is_empty() || tunnel.starts_with('-') {
            return Err("set the name of your Cloudflare tunnel first".into());
        }
        if matches!(self.status(Some(bin)), TunnelStatus::Running { .. }) {
            return Ok(());
        }
        let child = std::process::Command::new(bin)
            .args(["tunnel", "run", tunnel])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .map_err(|e| format!("cloudflared: {e}"))?;
        self.child = Some(child);
        self.exited = None;
        Ok(())
    }

    pub fn status(&mut self, bin: Option<&Path>) -> TunnelStatus {
        if let Some(child) = &mut self.child {
            match child.try_wait() {
                Ok(None) => return TunnelStatus::Running { pid: child.id() },
                Ok(Some(s)) => {
                    self.exited = Some(s.code());
                    self.child = None;
                }
                Err(_) => self.child = None,
            }
        }
        if let Some(code) = self.exited {
            return TunnelStatus::Exited { code };
        }
        if bin.is_none() {
            TunnelStatus::NotInstalled
        } else {
            TunnelStatus::Stopped
        }
    }

    pub fn stop(&mut self) {
        if let Some(mut c) = self.child.take() {
            let _ = c.kill();
            let _ = c.wait();
        }
        self.exited = None;
    }
}

impl Drop for Cloudflared {
    fn drop(&mut self) {
        self.stop();
    }
}

// ---------------------------------------------------------- tauri-side state ----

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteInfo {
    pub running: bool,
    pub node_id: Option<String>,
    pub relay_url: Option<String>,
    pub devices: Vec<DeviceStatus>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingInfo {
    /// Render as a QR code.
    pub payload: String,
    /// Unix seconds.
    pub expires_at: u64,
}

pub struct RemoteState {
    dir: PathBuf,
    core: Arc<Core>,
    running: tokio::sync::Mutex<Option<Remote>>,
    cloudflared: Mutex<Cloudflared>,
}

impl RemoteState {
    pub fn new(dir: &Path, bridge: Arc<dyn Bridge>, on_status: StatusSink) -> Self {
        let store = DeviceStore::load(&dir.join("remote-devices.json"));
        Self {
            dir: dir.to_path_buf(),
            core: Core::new(store, bridge, on_status),
            running: tokio::sync::Mutex::new(None),
            cloudflared: Mutex::new(Cloudflared::default()),
        }
    }

    fn settings_path(&self) -> PathBuf {
        self.dir.join("remote.json")
    }

    pub fn settings(&self) -> RemoteSettings {
        RemoteSettings::load(&self.settings_path())
    }

    pub async fn set_settings(&self, s: RemoteSettings) -> Result<(), String> {
        let relay_changed = self.settings().relay_url != s.relay_url;
        s.save(&self.settings_path())?;
        let mut running = self.running.lock().await;
        if relay_changed && running.is_some() {
            self.stop_in(&mut running).await;
            self.start_in(&mut running).await?;
        }
        Ok(())
    }

    async fn bind(&self) -> Result<Remote, String> {
        let key = load_or_create_key(&self.dir.join("remote-key"))?;
        let endpoint = Remote::bind(key, self.settings().relay_url.as_deref()).await?;
        Ok(Remote::serve(endpoint, self.core.clone()))
    }

    /// Starts under the lock of `running`, which `switch_off` holds too: never while the owner
    /// keeps remote access off.
    async fn start_in(&self, running: &mut Option<Remote>) -> Result<(), String> {
        if self.off_path().exists() {
            return Err(tr!("Zdalny dostęp jest wyłączony.", "Remote access is switched off.").into());
        }
        if running.is_none() {
            *running = Some(self.bind().await?);
        }
        Ok(())
    }

    /// The owner's switch, the other way: only an explicit click ends "off".
    pub async fn switch_on(&self) -> Result<RemoteInfo, String> {
        let mut running = self.running.lock().await;
        match std::fs::remove_file(self.off_path()) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.to_string()),
            _ => self.start_in(&mut running).await?,
        }
        Ok(self.info_of(running.as_ref()))
    }

    /// There while the owner keeps remote access switched off.
    fn off_path(&self) -> PathBuf {
        self.dir.join("remote-off")
    }

    /// Remote access comes back with Desk for phones that are already paired, unless the owner
    /// switched it off: after a restart of the computer nobody may be there to open its screen.
    /// A Desk that was locked when it ended comes back unlocked, so it waits for the owner too.
    pub fn resumes(&self) -> bool {
        self.wanted() && self.dir.join(crate::lock::OPEN_FILE).exists()
    }

    fn wanted(&self) -> bool {
        !self.core.store.lock().unwrap().list().is_empty() && !self.off_path().exists()
    }

    /// One attempt to come back; true when there is nothing more to try. Checks and binds under
    /// the lock of `running`, so that it cannot undo a switch-off made meanwhile.
    pub async fn resume(&self) -> bool {
        let mut running = self.running.lock().await;
        !self.wanted() || self.start_in(&mut running).await.is_ok()
    }

    /// The owner's switch: stays off after a restart.
    pub async fn switch_off(&self) -> Result<(), String> {
        let mut running = self.running.lock().await;
        let saved = std::fs::write(self.off_path(), "").map_err(|e| e.to_string());
        self.stop_in(&mut running).await;
        saved
    }

    async fn stop_in(&self, running: &mut Option<Remote>) {
        self.core.stopped.store(true, Ordering::SeqCst);
        if let Some(r) = running.take() {
            r.shutdown().await;
        }
    }

    fn info_of(&self, r: Option<&Remote>) -> RemoteInfo {
        RemoteInfo {
            running: r.is_some(),
            node_id: r.map(Remote::node_id),
            relay_url: r.and_then(Remote::relay_url),
            devices: self.core.status(),
        }
    }

    pub async fn info(&self) -> RemoteInfo {
        self.info_of(self.running.lock().await.as_ref())
    }

    /// A fresh one-time code. Starts remote access, but not when the owner switched it off:
    /// the settings page asks for a code by itself.
    pub async fn pairing(&self) -> Result<PairingInfo, String> {
        let mut running = self.running.lock().await;
        self.start_in(&mut running).await?;
        let remote = running.as_ref().ok_or("remote access is not running")?;
        remote.wait_online(Duration::from_secs(5)).await;
        let (token, expires_at) = self.core.issue_token(now());
        Ok(PairingInfo {
            payload: encode_payload(&remote.payload(token)),
            expires_at,
        })
    }

    /// Queues a bot reply for every paired phone. Never starts remote access: only
    /// the owner does that, so a reply waits until remote access is on.
    pub async fn push_bot_reply(&self, reply: BotReply) -> Result<(), String> {
        let _ = self.core.push.send(&format!("bot:{}", reply.id), crate::owner_events::What::BotReply, now());
        self.core.queue_bot_reply(reply);
        Ok(())
    }

    pub fn push(&self) -> &crate::remote_delivery::PushStore { &self.core.push }

    /// Is there a phone that is told of things?
    pub fn phones_hear(&self) -> bool {
        self.wanted() && self.core.push.view().devices.values().any(|on| *on)
    }

    pub fn set_push_device(&self, node_id: &str, enabled: bool) -> Result<(), String> {
        let store = self.core.store.lock().unwrap();
        let d = store.list().iter().find(|d| d.node_id == node_id).ok_or("Urządzenie nie jest sparowane.")?;
        self.core.push.device(node_id, d.paired_at, enabled)
    }

    /// Is remote access currently switched on and running?
    pub fn is_running(&self) -> bool {
        !self.core.stopped.load(Ordering::SeqCst) && self.running.try_lock().is_ok_and(|r| r.is_some())
    }

    pub fn poll_push(&self, sender: &dyn crate::remote_delivery::Sender) -> Result<crate::remote_delivery::Delivery, String> {
        let now = now();
        if self.core.stopped.load(Ordering::SeqCst) || !self.running.try_lock().is_ok_and(|r| r.is_some()) {
            return Ok(crate::remote_delivery::Delivery { at: now, ..Default::default() });
        }
        let calls = self.core.bridge.pending_calls().into_iter().map(|p| (p.id,p.ts)).collect::<Vec<_>>();
        self.core.push.observe(&calls,now);
        self.core.push.dispatch(&self.push_targets(),now,crate::remote_delivery::PushStore::minute_now(),sender)
    }

    fn push_targets(&self) -> Vec<(String, u64, crate::remote_delivery::May)> {
        self.devices().into_iter().map(|d| (d.device.node_id.clone(), d.device.paired_at, d.device.rights().into())).collect()
    }

    pub fn test_push(&self, sender: &dyn crate::remote_delivery::Sender) -> Result<crate::remote_delivery::Delivery, String> {
        if self.core.stopped.load(Ordering::SeqCst) {
            return Err("Włącz dostęp zdalny, żeby wysłać powiadomienie.".into());
        }
        let old = self.core.old_androids();
        self.core.push.test(&self.push_targets(), old as u32, now(), TEST_WAIT, sender)
    }

    pub fn devices(&self) -> Vec<DeviceStatus> {
        self.core.status()
    }

    pub fn revoke(&self, node_id: &str) -> Result<bool, String> {
        self.core.revoke(node_id)
    }

    pub fn set_terminal_access(&self, node_id: &str, enabled: bool) -> Result<bool, String> {
        self.core.set_terminal_access(node_id, enabled)
    }

    pub fn set_rights(&self, node_id: &str, rights: crate::phone::Rights) -> Result<bool, String> {
        self.core.set_rights(node_id, rights)
    }

    pub fn tunnel_status(&self) -> TunnelStatus {
        let bin = find_cloudflared(None);
        self.cloudflared.lock().unwrap().status(bin.as_deref())
    }

    pub fn tunnel_start(&self) -> Result<TunnelStatus, String> {
        let bin = find_cloudflared(None).ok_or("cloudflared is not installed")?;
        let name = self.settings().cloudflare_tunnel.unwrap_or_default();
        let mut cf = self.cloudflared.lock().unwrap();
        cf.start(&bin, &name)?;
        Ok(cf.status(Some(&bin)))
    }

    pub fn tunnel_stop(&self) -> TunnelStatus {
        let mut cf = self.cloudflared.lock().unwrap();
        cf.stop();
        cf.status(find_cloudflared(None).as_deref())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    impl RemoteState {
        /// With one phone that is told of everything.
        pub fn with_a_phone(dir: &Path) -> Self {
            let state = Self::new(dir, Arc::new(Fake::default()), Box::new(|_| {}));
            state.push().apple_token("phone", 1, Some(&"ab".repeat(32)), false, None).unwrap();
            state
        }
    }

    #[derive(Default)]
    struct Fake {
        sent: Mutex<Vec<(String, String)>>,
        answers: Mutex<Vec<(String, bool)>>,
        permission_reads: Mutex<usize>,
        started: Mutex<Vec<(Option<String>, Option<String>)>>,
        said: Mutex<Vec<(String, String)>>,
        ended: Mutex<Vec<String>>,
        declined: Mutex<Vec<String>>,
        locked: AtomicBool,
        /// What `call_say` answers instead of echoing, once set.
        say_error: Mutex<Option<String>>,
        idle: AtomicBool,
        silence: Silence,
    }

    impl Bridge for Fake {
        fn silence(&self) -> Silence {
            self.silence.clone()
        }
        fn idle(&self) -> bool {
            self.idle.load(Ordering::SeqCst)
        }
        fn phone(&self, _node: &str, action: crate::phone::Action) -> Result<serde_json::Value, String> {
            match action {
                crate::phone::Action::Inbox { .. } => Ok(serde_json::json!({ "rows": [
                    { "kind": "approval", "part": "waiting", "text": "rm x", "command": "rm x", "request": "r", "answers": [] },
                    { "kind": "finished", "part": "finished", "text": "gotowe" },
                ], "dots": ["a"], "muted": [] })),
                _ => Err("not available on this computer".into()),
            }
        }
        fn locked(&self) -> bool {
            self.locked.load(Ordering::SeqCst)
        }
        fn call_start(&self, project: Option<&str>, incoming: Option<&str>) -> Result<StartedCall, String> {
            if project == Some("/nope") {
                return Err("project is not one of the known projects".into());
            }
            let mut started = self.started.lock().unwrap();
            started.push((project.map(Into::into), incoming.map(Into::into)));
            Ok(StartedCall {
                call_id: format!("call-{}", started.len()),
                project: project.map(Into::into),
                greeting: incoming.map(|_| "Cześć, tu agent".to_string()),
            })
        }
        fn call_say(&self, call_id: &str, text: &str) -> Result<String, String> {
            self.said.lock().unwrap().push((call_id.into(), text.into()));
            if let Some(e) = self.say_error.lock().unwrap().clone() {
                return Err(e);
            }
            match text {
                "" => Ok("late reply".into()),
                "slow" => Err("timeout".into()),
                "long" => Ok("ą".repeat(MAX_CALL_REPLY)),
                _ => Ok(format!("echo: {text}")),
            }
        }
        fn call_end(&self, call_id: &str) {
            self.ended.lock().unwrap().push(call_id.into());
        }
        fn pending_calls(&self) -> Vec<PendingCall> {
            vec![PendingCall {
                id: "ring-1".into(),
                agent: "claude".into(),
                title: "Deploy".into(),
                reason: "Gotowe do wdrożenia".into(),
                project: None,
                initial_prompt: None,
                ts: 7,
            }]
        }
        fn decline_pending_call(&self, id: &str) -> bool {
            let known = id == "ring-1";
            if known {
                self.declined.lock().unwrap().push(id.into());
            }
            known
        }
        fn sessions(&self) -> Vec<RemoteSession> {
            vec![RemoteSession {
                slug: "app-1234".into(),
                path: "/p/app".into(),
                agent: "claude".into(),
                instance: 0,
                state: Some("waiting".into()),
                branch: None,
                last_active_ts: None,
            }]
        }
        fn read_lines(&self, slug: &str, lines: u32) -> Result<String, String> {
            if slug == "app-1234" {
                Ok(format!("last {lines} lines"))
            } else {
                Err("no such session".into())
            }
        }
        fn send_text(&self, slug: &str, text: &str) -> Result<(), String> {
            self.sent.lock().unwrap().push((slug.into(), text.into()));
            Ok(())
        }
        fn permissions(&self) -> Vec<PermissionRequest> {
            *self.permission_reads.lock().unwrap() += 1;
            vec![PermissionRequest {
                id: "app-1234".into(),
                slug: "app-1234".into(),
                message: Some("Run rm?".into()),
                tool: None,
                input: None,
                input_truncated: false,
                ts: 5,
                agent: None,
                expires_at: None,
            }]
        }
        fn answer_permission(&self, id: &str, allow: bool) -> Result<(), String> {
            self.answers.lock().unwrap().push((id.into(), allow));
            Ok(())
        }
    }

    fn core_in(dir: &Path) -> (Arc<Core>, Arc<Fake>) {
        let fake = Arc::new(Fake::default());
        let core = Core::new(DeviceStore::load(&dir.join("d.json")), fake.clone(), Box::new(|_| {}));
        (core, fake)
    }


    #[test]
    fn push_subscription_is_only_for_this_pair_and_never_grants_terminal_access() {
        let dir = tempfile::tempdir().unwrap();
        let (core, fake) = core_in(dir.path());
        assert!(matches!(core.handle("unknown", Request::PushSubscription, 100),
            Response::Error { code, .. } if code == "unauthorized"));
        for phone in ["a", "b"] {
            let (token, _) = core.issue_token(100);
            assert_eq!(core.handle(phone, Request::Pair { token, name: "Phone".into() }, 101), Response::Paired);
        }
        core.push.settings(crate::remote_delivery::SettingsInput {
            server:"https://notify.example.test".into(),token:Some("publisher".into()),
            preferences:Default::default()
        }).unwrap();
        core.push.device("a",101,true).unwrap();
        assert!(matches!(core.handle("b", Request::PushSubscription, 102),
            Response::PushSubscription { subscription:None }));
        let response=core.handle("a", Request::PushSubscription, 102);
        assert!(matches!(&response, Response::PushSubscription { subscription:Some(_) }));
        assert!(!serde_json::to_string(&response).unwrap().contains("publisher"));
        assert!(!core.store.lock().unwrap().has_terminal_access("a"));
        fake.locked.store(true, Ordering::SeqCst);
        assert!(matches!(core.handle("a", Request::PushSubscription, 103),
            Response::Error { code, .. } if code == "locked"));
        fake.locked.store(false, Ordering::SeqCst);
        core.revoke("a").unwrap();
        assert!(matches!(core.handle("a", Request::PushSubscription, 104),
            Response::Error { code, .. } if code == "unauthorized"));
    }

    #[test]
    fn an_android_phone_comes_only_for_its_own_notices() {
        let dir = tempfile::tempdir().unwrap();
        let (core, fake) = core_in(dir.path());
        let come = |ack: &str, now| core.handle("a", serde_json::from_str(&format!(
            r#"{{"type":"notices","ack":[{ack}],"allowed":true,"wait":0,"language":"pl"}}"#)).unwrap(), now);
        let nothing = || Response::Done { data: serde_json::json!({ "notices": [], "on": true, "open": { "waiting": 0, "finished": 0 }, "silent": false, "ringing": true }) };
        assert!(matches!(come("", 100), Response::Error { code, .. } if code == "unauthorized"));
        let (token, _) = core.issue_token(100);
        assert_eq!(core.handle("a", Request::Pair { token, name: "Android".into() }, 101), Response::Paired);
        assert_eq!(come("", 102), nothing());
        core.push.send("finished:app-1234:7", crate::remote_delivery::EventKind::Finished, 103).unwrap();
        let Response::Done { data } = come("", 104) else { panic!("no answer") };
        assert_eq!(data["notices"][0]["kind"], "desk-finished");
        assert!(!data.to_string().contains("app-1234"));
        let id = data["notices"][0]["id"].to_string();
        assert_eq!(come(&id, 105), nothing());
        fake.silence.until(106);
        assert!(matches!(come("", 105), Response::Done { data } if data["silent"] == true));
        // A right taken away while it waits: it hears no error, so it asks again at once.
        let wait: Request = serde_json::from_str(r#"{"type":"notices","ack":[],"allowed":true,"wait":20,"language":"pl"}"#).unwrap();
        std::thread::scope(|t| {
            let waits = t.spawn(|| core.handle("a", wait, 105));
            std::thread::sleep(Duration::from_millis(100));
            core.set_rights("a", crate::phone::Rights { approvals: true, ..Default::default() }).unwrap();
            core.set_rights("a", crate::phone::Rights::default()).unwrap();
            assert_eq!(waits.join().unwrap(), Response::Done { data: serde_json::json!({ "notices": [], "on": true }) }, "nor any counts");
        });
        core.revoke("a").unwrap();
        assert!(matches!(come("", 106), Response::Error { code, .. } if code == "unauthorized"));
    }

    #[test]
    fn a_phone_may_rest_only_after_a_while_with_nothing_going_on() {
        let dir = tempfile::tempdir().unwrap();
        let (core, bridge) = core_in(dir.path());
        let start = now();
        let (token, _) = core.issue_token(start);
        core.handle("a", Request::Pair { token, name: "Android".into() }, start);
        let come = |at: u64| {
            let ask = serde_json::from_str(r#"{"type":"notices","ack":[],"allowed":true,"wait":0,"language":"pl"}"#).unwrap();
            let Response::Done { data } = core.handle("a", ask, at) else { panic!("no answer") };
            data
        };
        let rest = |at: u64| come(at)["rest"].as_u64();
        assert_eq!(rest(start + QUIET_SECS + 1), None, "an agent works");
        bridge.idle.store(true, Ordering::SeqCst);
        assert_eq!(rest(start + QUIET_SECS + 60), None, "it has just finished, and the next step may follow");
        assert_eq!(rest(start + 2 * QUIET_SECS + 1), Some(PHONE_REST_SECS.into()));
        core.calls.lock().unwrap().insert("call".into(), ("b".into(), start));
        assert_eq!(rest(start + 2 * QUIET_SECS + 2), None, "somebody talks with an agent");
        assert!(come(start + 2 * QUIET_SECS + 2)["call"].is_null(), "on another phone");
        core.calls.lock().unwrap().insert("call".into(), ("a".into(), start));
        assert_eq!(come(start + 2 * QUIET_SECS + 2)["call"], true, "this phone has to hear the agent with its screen off");
        core.calls.lock().unwrap().clear();
        core.push.send("finished:app-1:1", crate::remote_delivery::EventKind::Finished, start + 3 * QUIET_SECS).unwrap();
        assert_eq!(rest(start + 3 * QUIET_SECS + 3), None, "it has to say first that it has shown this one");
    }

    #[test]
    fn only_an_android_phone_that_nothing_reaches_is_too_old() {
        let dir = tempfile::tempdir().unwrap();
        let (core, _) = core_in(dir.path());
        let (token, _) = core.issue_token(100);
        core.handle("a", Request::Pair { token, name: "Android".into() }, 101);
        assert_eq!(core.old_androids(), 1);
        core.push.settings(crate::remote_delivery::SettingsInput {
            server: "https://notify.example.test".into(), token: None, preferences: Default::default(),
        }).unwrap();
        core.push.device("a", 101, true).unwrap();
        assert_eq!(core.old_androids(), 0, "it gets them from ntfy");
        core.push.device("a", 101, false).unwrap();
        assert_eq!(core.old_androids(), 0, "switched off in Desk");
    }

    #[test]
    fn an_iphone_registers_its_apple_token_only_for_itself() {
        let dir = tempfile::tempdir().unwrap();
        let (core, _) = core_in(dir.path());
        let request = || serde_json::from_str::<Request>(&format!(
            r#"{{"type":"pushToken","token":"{}","language":"en"}}"#, "ab".repeat(32))).unwrap();
        assert!(matches!(core.handle("i", request(), 100), Response::Error { code, .. } if code == "unauthorized"));
        let pair = |now| {
            let (token, _) = core.issue_token(now);
            assert_eq!(core.handle("i", Request::Pair { token, name: "iPhone".into() }, now), Response::Paired);
        };
        pair(101);
        assert_eq!(core.handle("i", request(), 102), Response::Done { data: serde_json::json!({}) });
        assert_eq!(core.push.view().apple, ["i"]);
        let bad = Request::PushToken { token: Some("no".into()), language: None, key: None };
        assert!(matches!(core.handle("i", bad, 103), Response::Error { code, .. } if code == "bad_request"));
        pair(200);
        assert!(core.push.view().apple.is_empty(), "a new pairing starts clean");
        core.handle("i", request(), 201);
        core.revoke("i").unwrap();
        assert!(core.push.view().apple.is_empty());
    }

    #[test]
    fn token_expires_after_five_minutes() {
        let mut t = PairingTokens::default();
        let (tok, exp) = t.issue(1000);
        assert_eq!(exp, 1000 + 300);
        assert!(!t.redeem(&tok, exp), "expired exactly at the deadline");
        assert!(!t.redeem(&tok, 1001), "an expired code is dropped");
    }

    #[test]
    fn token_is_single_use_and_wrong_guess_keeps_it() {
        let mut t = PairingTokens::default();
        let (tok, _) = t.issue(0);
        assert!(!t.redeem("nope", 1));
        assert!(t.redeem(&tok, 2));
        assert!(!t.redeem(&tok, 3));
    }

    #[test]
    fn new_token_replaces_old() {
        let mut t = PairingTokens::default();
        let (a, _) = t.issue(0);
        let (b, _) = t.issue(0);
        assert!(!t.redeem(&a, 1));
        assert!(t.redeem(&b, 1));
    }

    #[test]
    fn device_store_round_trip_and_revoke() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("d.json");
        let mut s = DeviceStore::load(&path);
        s.add("  iPhone ", "node-a", 100).unwrap();
        s.add("Pixel", "node-b", 200).unwrap();
        let s2 = DeviceStore::load(&path);
        assert_eq!(s2.list(), s.list());
        assert_eq!(s2.list()[0].name, "iPhone");
        assert_eq!(s2.list()[0].paired_at, 100);
        assert!(!s2.list()[0].terminal_access);
        let mut s2 = s2;
        assert!(s2.touch("node-a", 500));
        assert!(!s2.touch("node-z", 500));
        assert_eq!(DeviceStore::load(&path).list()[0].last_seen, 500);
        assert!(s2.revoke("node-a").unwrap());
        assert!(!s2.revoke("node-a").unwrap());
        assert_eq!(DeviceStore::load(&path).list().len(), 1);
    }

    #[test]
    fn revoke_and_terminal_access_fail_without_mutating_when_persist_fails() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("d.json");
        let mut store = DeviceStore::load(&path);
        store.add("iPhone", "node-a", 100).unwrap();
        let events = Arc::new(Mutex::new(Vec::<Vec<DeviceStatus>>::new()));
        let events_cb = events.clone();
        let fake = Arc::new(Fake::default());
        let core = Core::new(
            store,
            fake,
            Box::new(move |list| events_cb.lock().unwrap().push(list)),
        );
        core.set_route("node-a", Some(RouteInfo { kind: RouteKind::Lan, latency_ms: 4 }));
        let before_events = events.lock().unwrap().len();

        // Replacing the file with a directory makes atomic rename fail on Unix and Windows.
        std::fs::remove_file(&path).unwrap();
        std::fs::create_dir(&path).unwrap();

        assert!(core.set_terminal_access("node-a", true).is_err());
        assert!(!core.status()[0].device.terminal_access);
        assert!(core.revoke("node-a").is_err());
        assert_eq!(core.status().len(), 1);
        assert!(core.status()[0].route.is_some());
        assert_eq!(events.lock().unwrap().len(), before_events);
    }

    /// Pairs `peer` with these rights, as the phone app does.
    fn connect(core: &Core, peer: &str, rights: crate::phone::Rights) {
        let (token, _) = core.issue_token(0);
        assert_eq!(core.handle(peer, Request::Connect { token, name: peer.into(), rights }, 0), Response::Paired);
    }

    fn refused(resp: Response) -> String {
        match resp { Response::Error { code, .. } => code, other => format!("{other:?}") }
    }

    #[test]
    fn the_list_shows_a_phone_only_what_its_rights_cover() {
        use crate::phone::{Action, Rights};
        let dir = tempfile::tempdir().unwrap();
        let (core, _) = core_in(dir.path());
        connect(&core, "reads", Rights { sessions: true, ..Default::default() });
        connect(&core, "answers", Rights { approvals: true, ..Default::default() });
        let ask = |peer: &str, act: serde_json::Value| match core.handle(peer, Request::Do { action: serde_json::from_value::<Action>(serde_json::json!({ "kind": "inbox", "act": act })).unwrap() }, 0) {
            Response::Done { data } => data["rows"].as_array().unwrap().iter().map(|r| r["text"].as_str().unwrap().to_string()).collect::<Vec<_>>(),
            other => vec![refused(other)],
        };
        let yes = serde_json::json!({ "act": "answer", "id": "1", "allow": true });
        assert_eq!(ask("reads", serde_json::Value::Null), ["", "gotowe"]);
        assert_eq!(ask("reads", yes.clone()), ["forbidden"]);
        assert_eq!(ask("answers", yes), ["rm x"]);
        assert_eq!(ask("answers", serde_json::Value::Null), ["forbidden"]);
    }

    #[test]
    fn a_phone_gets_exactly_the_rights_chosen_with_the_one_time_code() {
        use crate::phone::{Action, Rights};
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("devices.json");
        let core = Core::new(DeviceStore::load(&path), Arc::new(Fake::default()), Box::new(|_| {}));
        let full = Rights { sessions: true, approvals: true, screen: true, power: true, unlock: true, files: true };
        let bad = Request::Connect { token: "guess".into(), name: "x".into(), rights: full };
        assert_eq!(refused(core.handle("stranger", bad, 0)), "token");
        assert_eq!(refused(core.handle("stranger", Request::Do { action: Action::Computer }, 0)), "unauthorized");

        connect(&core, "phone", Rights { screen: false, ..full });
        assert_eq!(DeviceStore::load(&path).rights("phone"), Rights { screen: false, ..full });
        let screen = || Request::Do { action: Action::Screen { width: 100, after: None } };
        assert_eq!(refused(core.handle("phone", screen(), 0)), "forbidden");
        // The bridge of this test carries nothing out, so "action" means that it was asked.
        assert_eq!(refused(core.handle("phone", Request::Do { action: Action::Clipboard }, 0)), "action");

        // It can give rights up, and cannot take any for itself.
        core.handle("phone", Request::KeepRights { rights: Rights { files: false, ..full } }, 0);
        assert_eq!(core.store.lock().unwrap().rights("phone"), Rights { screen: false, files: false, ..full });
        assert_eq!(refused(core.handle("phone", screen(), 0)), "forbidden");
        assert!(core.set_rights("phone", full).unwrap());
        assert_eq!(refused(core.handle("phone", screen(), 0)), "action");
    }

    #[test]
    fn a_phone_paired_before_the_rights_keeps_what_it_had() {
        let old: Device = serde_json::from_str(r#"{"name":"a","nodeId":"n","pairedAt":1,"lastSeen":1,"terminalAccess":true}"#).unwrap();
        let rights = old.rights();
        assert!(rights.sessions && rights.approvals);
        assert!(!rights.screen && !rights.power && !rights.files);
    }

    #[test]
    fn legacy_device_json_defaults_terminal_access_off() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("d.json");
        std::fs::write(
            &path,
            r#"[{"name":"Old phone","nodeId":"old-1","pairedAt":10,"lastSeen":20}]"#,
        )
        .unwrap();
        let store = DeviceStore::load(&path);
        assert_eq!(store.list().len(), 1);
        assert!(!store.list()[0].terminal_access);
        assert!(!store.has_terminal_access("old-1"));
    }

    #[test]
    fn terminal_access_toggle_persists_and_enforces_per_device() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("d.json");
        let (core, fake) = core_in(dir.path());
        let (tok_a, _) = core.issue_token(100);
        assert_eq!(
            core.handle("phone-a", Request::Pair { token: tok_a, name: "A".into() }, 101),
            Response::Paired
        );
        let (tok_b, _) = core.issue_token(102);
        assert_eq!(
            core.handle("phone-b", Request::Pair { token: tok_b, name: "B".into() }, 103),
            Response::Paired
        );
        assert!(core.set_terminal_access("phone-a", true).unwrap());
        assert!(!core.set_terminal_access("missing", true).unwrap());

        let reloaded = DeviceStore::load(&path);
        assert!(reloaded.has_terminal_access("phone-a"));
        assert!(!reloaded.has_terminal_access("phone-b"));

        // Phone B can list sessions, but cannot read lines, send text, list permissions, or answer permissions.
        assert!(matches!(
            core.handle("phone-b", Request::ListSessions, 104),
            Response::Sessions { .. }
        ));
        for req in [
            Request::ReadLines { slug: "app-1234".into(), lines: 10 },
            Request::SendText { slug: "app-1234".into(), text: "ls".into() },
            Request::ListPermissions,
            Request::AnswerPermission { id: "app-1234".into(), allow: true },
        ] {
            assert!(
                matches!(core.handle("phone-b", req, 104), Response::Error { code, .. } if code == "forbidden")
            );
        }
        assert!(fake.sent.lock().unwrap().is_empty());
        assert!(fake.answers.lock().unwrap().is_empty());
        assert_eq!(*fake.permission_reads.lock().unwrap(), 0);

        // Phone A has terminal access enabled and succeeds.
        assert!(matches!(
            core.handle("phone-a", Request::ReadLines { slug: "app-1234".into(), lines: 5 }, 104),
            Response::Lines { .. }
        ));
        assert_eq!(
            core.handle("phone-a", Request::SendText { slug: "app-1234".into(), text: "ok".into() }, 104),
            Response::Sent
        );
        assert!(matches!(
            core.handle("phone-a", Request::ListPermissions, 104),
            Response::Permissions { requests } if requests.len() == 1
        ));
        assert_eq!(*fake.permission_reads.lock().unwrap(), 1);
        assert_eq!(
            core.handle("phone-a", Request::AnswerPermission { id: "app-1234".into(), allow: true }, 104),
            Response::Answered
        );
    }

    #[test]
    fn list_permissions_requires_terminal_access() {
        let dir = tempfile::tempdir().unwrap();
        let (core, fake) = core_in(dir.path());
        let (tok, _) = core.issue_token(100);
        assert_eq!(
            core.handle("phone", Request::Pair { token: tok, name: "Phone".into() }, 101),
            Response::Paired
        );

        assert!(matches!(
            core.handle("phone", Request::ListPermissions, 102),
            Response::Error { code, .. } if code == "forbidden"
        ));
        assert_eq!(*fake.permission_reads.lock().unwrap(), 0);

        assert!(core.set_terminal_access("phone", true).unwrap());
        assert!(matches!(
            core.handle("phone", Request::ListPermissions, 103),
            Response::Permissions { requests } if requests.len() == 1
        ));
        assert_eq!(*fake.permission_reads.lock().unwrap(), 1);
    }

    struct StaleBridge;
    impl Bridge for StaleBridge {
        fn sessions(&self) -> Vec<RemoteSession> {
            Vec::new()
        }
        fn read_lines(&self, _slug: &str, _lines: u32) -> Result<String, String> {
            Ok(String::new())
        }
        fn send_text(&self, _slug: &str, _text: &str) -> Result<(), String> {
            Ok(())
        }
        fn permissions(&self) -> Vec<PermissionRequest> {
            Vec::new()
        }
        fn answer_permission(&self, _id: &str, _allow: bool) -> Result<(), String> {
            Err("stale".into())
        }
    }

    #[test]
    fn stale_permission_answer_returns_stale_error() {
        let dir = tempfile::tempdir().unwrap();
        let core = Core::new(
            DeviceStore::load(&dir.path().join("d.json")),
            Arc::new(StaleBridge),
            Box::new(|_| {}),
        );
        let (tok, _) = core.issue_token(100);
        assert_eq!(
            core.handle("phone", Request::Pair { token: tok, name: "Phone".into() }, 101),
            Response::Paired
        );
        assert!(core.set_terminal_access("phone", true).unwrap());
        assert!(matches!(
            core.handle("phone", Request::AnswerPermission { id: "old".into(), allow: true }, 102),
            Response::Error { code, .. } if code == "stale"
        ));
    }

    #[test]
    fn pairing_payload_round_trip() {
        let p = PairingPayload {
            v: 1,
            node: "abc".into(),
            relay: Some("https://relay.example.com/".into()),
            token: "t".into(),
            name: Some("Studio Łukasza".into()),
        };
        let s = encode_payload(&p);
        assert!(s.starts_with("desk://pair/"));
        assert_eq!(decode_payload(&s).unwrap(), p);
        assert!(decode_payload("https://x").is_err());
    }

    #[tokio::test]
    async fn frames_round_trip_and_reject_oversized() {
        let (mut a, mut b) = tokio::io::duplex(64 * 1024);
        let req = Request::SendText {
            slug: "s".into(),
            text: "héllo".into(),
        };
        write_frame(&mut a, &req).await.unwrap();
        assert_eq!(read_frame::<_, Request>(&mut b).await.unwrap(), req);
        // The wire format: 4-byte big-endian length, then JSON with a "type" tag.
        write_frame(&mut a, &Request::ListSessions).await.unwrap();
        let mut len = [0u8; 4];
        b.read_exact(&mut len).await.unwrap();
        let mut body = vec![0u8; u32::from_be_bytes(len) as usize];
        b.read_exact(&mut body).await.unwrap();
        assert_eq!(body, br#"{"type":"listSessions"}"#);
        a.write_all(&((MAX_FRAME as u32) + 1).to_be_bytes()).await.unwrap();
        assert!(read_frame::<_, Request>(&mut b).await.is_err());
    }

    #[test]
    fn unpaired_device_is_rejected_everywhere() {
        let dir = tempfile::tempdir().unwrap();
        let (core, fake) = core_in(dir.path());
        for req in [
            Request::ListSessions,
            Request::DeskInfo,
            Request::ReadLines { slug: "app-1234".into(), lines: 5 },
            Request::SendText { slug: "app-1234".into(), text: "rm -rf".into() },
            Request::ListPermissions,
            Request::AnswerPermission { id: "app-1234".into(), allow: true },
        ] {
            match core.handle("stranger", req, 10) {
                Response::Error { code, .. } => assert_eq!(code, "unauthorized"),
                other => panic!("{other:?}"),
            }
        }
        assert!(fake.sent.lock().unwrap().is_empty());
        assert!(fake.answers.lock().unwrap().is_empty());
    }

    #[test]
    fn pair_then_call_handlers() {
        let dir = tempfile::tempdir().unwrap();
        let (core, fake) = core_in(dir.path());
        let (token, _) = core.issue_token(100);
        let pair = |t: &str| Request::Pair { token: t.into(), name: "iPhone".into() };
        assert_eq!(core.handle("phone", pair(&token), 101), Response::Paired);
        // Spent: a second device cannot reuse it.
        assert!(matches!(core.handle("other", pair(&token), 102), Response::Error { .. }));
        assert!(matches!(core.handle("other", Request::ListSessions, 102), Response::Error { .. }));

        assert!(matches!(core.handle("phone", Request::ListSessions, 103), Response::Sessions { sessions } if sessions.len() == 1));
        assert_eq!(
            core.handle("phone", Request::DeskInfo, 103),
            Response::DeskInfo {
                info: DeskInfo {
                    name: String::new(),
                    os: host_os(),
                    worktrees: 1,
                    active_sessions: 1,
                }
            }
        );
        assert!(matches!(
            core.handle("phone", Request::ReadLines { slug: "app-1234".into(), lines: 5 }, 103),
            Response::Error { code, .. } if code == "forbidden"
        ));
        assert!(matches!(
            core.handle("phone", Request::SendText { slug: "app-1234".into(), text: "yes".into() }, 103),
            Response::Error { code, .. } if code == "forbidden"
        ));
        assert!(matches!(
            core.handle("phone", Request::ListPermissions, 103),
            Response::Error { code, .. } if code == "forbidden"
        ));
        assert!(matches!(
            core.handle("phone", Request::AnswerPermission { id: "app-1234".into(), allow: false }, 103),
            Response::Error { code, .. } if code == "forbidden"
        ));
        assert!(core.set_terminal_access("phone", true).unwrap());
        assert_eq!(
            core.handle("phone", Request::ReadLines { slug: "app-1234".into(), lines: 99999 }, 103),
            Response::Lines { slug: "app-1234".into(), text: "last 2000 lines".into() }
        );
        assert!(matches!(
            core.handle("phone", Request::ReadLines { slug: "x".into(), lines: 1 }, 103),
            Response::Error { .. }
        ));
        assert_eq!(
            core.handle("phone", Request::SendText { slug: "app-1234".into(), text: "yes".into() }, 103),
            Response::Sent
        );
        assert_eq!(fake.sent.lock().unwrap()[0], ("app-1234".to_string(), "yes".to_string()));
        assert!(matches!(core.handle("phone", Request::ListPermissions, 103), Response::Permissions { requests } if requests.len() == 1));
        assert_eq!(
            core.handle("phone", Request::AnswerPermission { id: "app-1234".into(), allow: false }, 103),
            Response::Answered
        );
        assert_eq!(fake.answers.lock().unwrap()[0], ("app-1234".to_string(), false));

        assert!(core.revoke("phone").unwrap());
        assert!(matches!(core.handle("phone", Request::ListSessions, 104), Response::Error { .. }));
    }

    #[test]
    fn desk_info_wire_format_and_session_summary() {
        let req_json = serde_json::to_value(Request::DeskInfo).unwrap();
        assert_eq!(req_json, serde_json::json!({"type": "deskInfo"}));
        let parsed: Request = serde_json::from_str(r#"{"type":"deskInfo"}"#).unwrap();
        assert_eq!(parsed, Request::DeskInfo);

        let info = DeskInfo {
            name: "MacBook-Pro".into(),
            os: DeskOs::Macos,
            worktrees: 2,
            active_sessions: 1,
        };
        let resp_json = serde_json::to_value(Response::DeskInfo { info: info.clone() }).unwrap();
        assert_eq!(
            resp_json,
            serde_json::json!({
                "type": "deskInfo",
                "info": {
                    "name": "MacBook-Pro",
                    "os": "macos",
                    "worktrees": 2,
                    "activeSessions": 1
                }
            })
        );
        assert!(resp_json["info"].get("stats").is_none());

        let mk = |slug: &str, path: &str, state: Option<&str>| RemoteSession {
            slug: slug.into(),
            path: path.into(),
            agent: "claude".into(),
            instance: 0,
            state: state.map(Into::into),
            branch: None,
            last_active_ts: None,
        };
        let sessions = vec![
            mk("a", "/p/one", Some("working")),
            mk("b", "/p/one", Some("waiting")),
            mk("c", "/p/two", Some("idle")),
            mk("d", "/p/two", Some("exited")),
            mk("e", "", Some("working")),
            mk("f", "/p/three", None),
        ];
        assert_eq!(summarize_sessions(&sessions), (3, 3));

        let legacy: RemoteSession = serde_json::from_str(
            r#"{"slug":"s","path":"/p","agent":"claude","instance":0,"state":"idle"}"#,
        )
        .unwrap();
        assert_eq!(legacy.branch, None);
        assert_eq!(legacy.last_active_ts, None);
        let serialized_legacy = serde_json::to_value(&legacy).unwrap();
        assert!(serialized_legacy.get("branch").is_none());
        assert!(serialized_legacy.get("lastActiveTs").is_none());

        let rich = RemoteSession {
            branch: Some("feat/home".into()),
            last_active_ts: Some(1234),
            ..legacy
        };
        assert_eq!(
            serde_json::to_value(&rich).unwrap(),
            serde_json::json!({
                "slug": "s",
                "path": "/p",
                "agent": "claude",
                "instance": 0,
                "state": "idle",
                "branch": "feat/home",
                "lastActiveTs": 1234
            })
        );
    }

    #[test]
    fn expired_token_does_not_pair() {
        let dir = tempfile::tempdir().unwrap();
        let (core, _) = core_in(dir.path());
        let (token, exp) = core.issue_token(0);
        let r = core.handle("p", Request::Pair { token, name: "x".into() }, exp + 1);
        assert!(matches!(r, Response::Error { code, .. } if code == "token"));
        assert!(core.status().is_empty());
    }

    #[test]
    fn route_kinds() {
        let ip = |s: &str| TransportAddr::Ip(s.parse().unwrap());
        assert_eq!(classify(&ip("10.20.30.24:5000")), RouteKind::Lan);
        assert_eq!(classify(&ip("10.0.0.2:1")), RouteKind::Lan);
        assert_eq!(classify(&ip("[fe80::1]:1")), RouteKind::Lan);
        assert_eq!(classify(&ip("[fd00::1]:1")), RouteKind::Lan);
        assert_eq!(classify(&ip("8.8.8.8:1")), RouteKind::Direct);
        assert_eq!(classify(&ip("[2001:db8::1]:1")), RouteKind::Direct);
        let relay = TransportAddr::Relay("https://relay.example.com".parse().unwrap());
        assert_eq!(classify(&relay), RouteKind::Relay);
    }

    #[test]
    fn secret_key_is_persistent() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("k");
        let a = load_or_create_key(&p).unwrap();
        let b = load_or_create_key(&p).unwrap();
        assert_eq!(a.to_bytes(), b.to_bytes());
    }

    #[cfg(unix)]
    #[test]
    fn load_or_create_key_enforces_private_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let created = dir.path().join("created-key");
        let _ = load_or_create_key(&created).unwrap();
        let mode = std::fs::metadata(&created).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);

        let open = dir.path().join("open-key");
        std::fs::write(&open, [7u8; 32]).unwrap();
        std::fs::set_permissions(&open, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert!(load_or_create_key(&open).is_err());

        let link = dir.path().join("link-key");
        std::os::unix::fs::symlink(&created, &link).unwrap();
        assert!(load_or_create_key(&link).is_err());
    }

    #[test]
    fn many_long_approvals_still_reach_the_phone_and_the_cut_ones_say_so() {
        let one = |i: usize| PermissionRequest {
            id: format!("mcp-{i}"), slug: "s".into(), message: None, tool: Some("desk.x".into()), input: Some("\u{1}".repeat(40_000)),
            input_truncated: false, ts: i as u64, agent: None, expires_at: None,
        };
        let sent = fit_requests((0..40).map(one).collect());
        assert_eq!(sent.len(), 40);
        assert_eq!(sent.iter().map(|r| r.input_truncated).collect::<Vec<_>>(), (0..40).map(|i| i >= 2).collect::<Vec<_>>());
        assert_eq!(sent[0].input.as_ref().unwrap().len(), 40_000);
        assert!(serialize_frame(&Response::Permissions { requests: sent }, MAX_FRAME, None).is_ok());
    }

    #[test]
    fn serialize_frame_rejects_oversized_and_lines_truncate_to_frame_limit() {
        let huge = "x".repeat(MAX_FRAME + 128);
        let resp = Response::Lines {
            slug: "app-1234".into(),
            text: huge.clone(),
        };
        assert_eq!(
            serialize_frame(&resp, MAX_FRAME, None).unwrap_err(),
            "frame too large"
        );

        let with_lines = format!("old-line\n{huge}\ntail-marker");
        let truncated = truncate_lines_response("app-1234".into(), &with_lines, MAX_FRAME);
        match &truncated {
            Response::Lines { text, .. } => {
                assert!(text.starts_with("... [truncated]\n"));
                assert!(text.ends_with("tail-marker"));
            }
            other => panic!("{other:?}"),
        }
        let wire = serde_json::to_vec(&truncated).unwrap();
        assert!(wire.len() <= MAX_FRAME, "len={}", wire.len());
    }

    struct HugeSessions;
    impl Bridge for HugeSessions {
        fn sessions(&self) -> Vec<RemoteSession> {
            (0..2000)
                .map(|i| RemoteSession {
                    slug: format!("s-{i}"),
                    path: "x".repeat(600),
                    agent: "claude".into(),
                    instance: 0,
                    state: None,
                    branch: None,
                    last_active_ts: None,
                })
                .collect()
        }
        fn read_lines(&self, _slug: &str, _lines: u32) -> Result<String, String> {
            Ok(String::new())
        }
        fn send_text(&self, _slug: &str, _text: &str) -> Result<(), String> {
            Ok(())
        }
        fn permissions(&self) -> Vec<PermissionRequest> {
            Vec::new()
        }
        fn answer_permission(&self, _id: &str, _allow: bool) -> Result<(), String> {
            Ok(())
        }
    }

    #[tokio::test]
    async fn handle_stream_enforces_timeout_budget_and_structured_too_large() {
        let dir = tempfile::tempdir().unwrap();
        // 1. Stalled client times out instead of holding the task indefinitely.
        let (core, _) = core_in(dir.path());
        let (_client_w, server_r) = tokio::io::duplex(1024);
        let (server_w, _client_r) = tokio::io::duplex(1024);
        let budget = Arc::new(tokio::sync::Semaphore::new(MAX_MEMORY_BUDGET));
        let replied = tokio::time::timeout(
            Duration::from_secs(1),
            handle_stream(
                core.clone(),
                "phone".into(),
                server_r,
                server_w,
                Duration::from_millis(50),
                Duration::from_millis(50),
                budget.clone(),
            ),
        )
        .await
        .expect("timed out waiting for handle_stream deadline");
        assert!(!replied);

        // 2. Exhausted memory budget returns a structured busy error.
        let (mut client_w, server_r) = tokio::io::duplex(1024);
        let (server_w, mut client_r) = tokio::io::duplex(1024);
        let tiny_budget = Arc::new(tokio::sync::Semaphore::new(4));
        write_frame(&mut client_w, &Request::ListSessions).await.unwrap();
        let replied = handle_stream(
            core,
            "phone".into(),
            server_r,
            server_w,
            Duration::from_secs(1),
            Duration::from_secs(1),
            tiny_budget,
        )
        .await;
        assert!(replied);
        assert!(matches!(
            read_frame::<_, Response>(&mut client_r).await.unwrap(),
            Response::Error { code, .. } if code == "busy"
        ));

        // 3. Oversized response returns a structured too_large error.
        let huge_core = Core::new(
            DeviceStore::load(&dir.path().join("huge.json")),
            Arc::new(HugeSessions),
            Box::new(|_| {}),
        );
        let (tok, _) = huge_core.issue_token(now());
        assert_eq!(
            huge_core.handle("phone", Request::Pair { token: tok, name: "p".into() }, now()),
            Response::Paired
        );
        let (mut client_w, server_r) = tokio::io::duplex(1024);
        let (server_w, mut client_r) = tokio::io::duplex(1024);
        write_frame(&mut client_w, &Request::ListSessions).await.unwrap();
        let replied = handle_stream(
            huge_core,
            "phone".into(),
            server_r,
            server_w,
            Duration::from_secs(1),
            Duration::from_secs(1),
            budget,
        )
        .await;
        assert!(replied);
        assert!(matches!(
            read_frame::<_, Response>(&mut client_r).await.unwrap(),
            Response::Error { code, .. } if code == "too_large"
        ));
    }

    #[tokio::test]
    async fn remote_access_comes_back_for_paired_phones_until_it_is_switched_off() {
        let dir = tempfile::tempdir().unwrap();
        let state = RemoteState::new(dir.path(), Arc::new(Fake::default()), Box::new(|_| {}));
        assert!(!state.resumes());
        state.core.store.lock().unwrap().add_with("phone", "node", 1, None).unwrap();
        // Desk that ended locked leaves no such file.
        assert!(!state.resumes());
        std::fs::write(dir.path().join(crate::lock::OPEN_FILE), "").unwrap();
        assert!(state.resumes());
        state.switch_off().await.unwrap();
        let after_restart = RemoteState::new(dir.path(), Arc::new(Fake::default()), Box::new(|_| {}));
        assert!(!after_restart.resumes());
        // Neither a late attempt to come back nor the settings page undoes the switch.
        assert!(after_restart.resume().await && !after_restart.info().await.running);
        assert!(after_restart.pairing().await.is_err() && !after_restart.info().await.running);
    }

    #[test]
    fn settings_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("remote.json");
        assert_eq!(RemoteSettings::load(&p), RemoteSettings::default());
        let s = RemoteSettings {
            relay_url: Some("https://relay.example.com".into()),
            cloudflare_tunnel: Some("desk".into()),
        };
        s.save(&p).unwrap();
        assert_eq!(RemoteSettings::load(&p), s);
    }

    #[cfg(unix)]
    fn fake_bin(dir: &Path, body: &str) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let p = dir.join("cloudflared");
        std::fs::write(&p, format!("#!/bin/sh\n{body}\n")).unwrap();
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
        p
    }

    #[cfg(unix)]
    #[test]
    fn cloudflared_is_found_only_when_present_and_runs_as_a_process() {
        let dir = tempfile::tempdir().unwrap();
        let empty = std::env::join_paths([dir.path()]).unwrap();
        assert_eq!(find_cloudflared(Some(empty.clone())), None);
        let mut cf = Cloudflared::default();
        assert_eq!(cf.status(None), TunnelStatus::NotInstalled);

        let bin = fake_bin(dir.path(), "sleep 30");
        assert_eq!(find_cloudflared(Some(empty)), Some(bin.clone()));
        assert_eq!(cf.status(Some(&bin)), TunnelStatus::Stopped);
        assert!(cf.start(&bin, "").is_err());
        assert!(cf.start(&bin, "--evil").is_err());
        cf.start(&bin, "desk").unwrap();
        assert!(matches!(cf.status(Some(&bin)), TunnelStatus::Running { .. }));
        cf.stop();
        assert_eq!(cf.status(Some(&bin)), TunnelStatus::Stopped);
    }

    #[cfg(unix)]
    #[test]
    fn cloudflared_reports_exit() {
        let dir = tempfile::tempdir().unwrap();
        let bin = fake_bin(dir.path(), "exit 3");
        let mut cf = Cloudflared::default();
        cf.start(&bin, "desk").unwrap();
        // Up to 10 s: under a parallel test run the fake process can be slow to exit.
        for _ in 0..500 {
            if !matches!(cf.status(Some(&bin)), TunnelStatus::Running { .. }) {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(cf.status(Some(&bin)), TunnelStatus::Exited { code: Some(3) });
    }

    /// Two in-process endpoints over loopback, no relay and no discovery.
    async fn local_endpoint(key: SecretKey) -> Endpoint {
        use iroh::endpoint::presets;
        Endpoint::builder(presets::Minimal)
            .secret_key(key)
            .relay_mode(RelayMode::Disabled)
            .clear_ip_transports()
            .bind_addr("127.0.0.1:0")
            .unwrap()
            .bind()
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn two_endpoints_pair_and_talk_over_loopback() {
        let dir = tempfile::tempdir().unwrap();
        let (core, fake) = core_in(dir.path());
        let server = Remote::serve(local_endpoint(SecretKey::generate()).await, core.clone());
        let addr = server.endpoint.addr();
        let (token, _) = core.issue_token(now());

        let phone = local_endpoint(SecretKey::generate()).await;
        let conn = phone.connect(addr.clone(), ALPN).await.unwrap();
        assert!(matches!(
            call(&conn, &Request::ListSessions).await.unwrap(),
            Response::Error { code, .. } if code == "unauthorized"
        ));
        assert_eq!(
            call(&conn, &Request::Pair { token: token.clone(), name: "Test phone".into() })
                .await
                .unwrap(),
            Response::Paired
        );
        assert!(matches!(
            call(&conn, &Request::ListSessions).await.unwrap(),
            Response::Sessions { sessions } if sessions[0].slug == "app-1234"
        ));
        assert!(matches!(
            call(&conn, &Request::SendText { slug: "app-1234".into(), text: "hi".into() })
                .await
                .unwrap(),
            Response::Error { code, .. } if code == "forbidden"
        ));
        assert!(fake.sent.lock().unwrap().is_empty());
        assert!(core.set_terminal_access(&phone.id().to_string(), true).unwrap());
        call(&conn, &Request::SendText { slug: "app-1234".into(), text: "hi".into() })
            .await
            .unwrap();
        assert_eq!(fake.sent.lock().unwrap().len(), 1);

        // The route monitor sees a direct loopback path.
        let mut route = None;
        for _ in 0..50 {
            route = core.status().first().and_then(|d| d.route.clone());
            if route.is_some() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert_eq!(route.map(|r| r.kind), Some(RouteKind::Lan));

        // A second phone with a spent code stays out.
        let other = local_endpoint(SecretKey::generate()).await;
        let conn2 = other.connect(addr, ALPN).await.unwrap();
        assert!(matches!(
            call(&conn2, &Request::Pair { token, name: "x".into() }).await.unwrap(),
            Response::Error { code, .. } if code == "token"
        ));
        assert!(matches!(
            call(&conn2, &Request::ListPermissions).await.unwrap(),
            Response::Error { code, .. } if code == "unauthorized"
        ));

        // Revoked at once.
        let id = phone.id().to_string();
        assert!(core.revoke(&id).unwrap());
        assert!(matches!(
            call(&conn, &Request::ListSessions).await.unwrap(),
            Response::Error { code, .. } if code == "unauthorized"
        ));
        conn.close(0u32.into(), b"bye");
        phone.close().await;
        other.close().await;
        server.shutdown().await;
    }

    fn paired_phone(core: &Core, access: bool) {
        let (tok, _) = core.issue_token(100);
        assert_eq!(
            core.handle("phone", Request::Pair { token: tok, name: "Phone".into() }, 101),
            Response::Paired
        );
        if access {
            assert!(core.set_terminal_access("phone", true).unwrap());
        }
    }

    fn start(core: &Core, peer: &str, now: u64) -> Response {
        core.handle(peer, Request::CallStart { project: Some("/p/app".into()), incoming_id: None }, now)
    }

    #[test]
    fn bot_replies_are_isolated_by_pairing_retried_until_ack_and_cleared_on_revoke() {
        let dir = tempfile::tempdir().unwrap();
        let (core, _) = core_in(dir.path());
        let poll = || Request::BotReplies { ack: None };
        let empty = Response::BotReplies { replies: vec![] };
        let reply = BotReply { id: "run-1".into(), name: "Desk".into(), summary: "ok".into(), failed: false, ts: 102 };
        assert!(!core.queue_bot_reply(reply.clone()));
        assert!(matches!(core.handle("phone", poll(), 100), Response::Error { .. }));
        paired_phone(&core, false);
        assert!(core.queue_bot_reply(reply.clone()));
        let (token, _) = core.issue_token(103);
        assert_eq!(core.handle("other", Request::Pair { token, name: "other".into() }, 104), Response::Paired);
        assert_eq!(core.handle("other", poll(), 105), empty);
        let expected = Response::BotReplies { replies: vec![reply.clone()] };
        assert_eq!(core.handle("phone", poll(), 106), expected);
        assert_eq!(core.handle("phone", poll(), 107), expected);
        assert_eq!(core.handle("phone", Request::BotReplies { ack: Some(reply.id.clone()) }, 108), empty);
        assert_eq!(core.handle("phone", poll(), 109), empty);
        core.queue_bot_reply(reply);
        core.revoke("phone").unwrap();
        paired_phone(&core, false);
        assert_eq!(core.handle("phone", poll(), 110), empty);
        assert_eq!(core.handle("other", poll(), 111), expected);
        assert_eq!(core.handle("other", poll(), 86503), empty);
    }

    #[test]
    fn done_for_today_the_replies_of_bots_wait_for_the_phone() {
        let dir = tempfile::tempdir().unwrap();
        let (core, fake) = core_in(dir.path());
        paired_phone(&core, false);
        let reply = |id: &str| BotReply { id: id.into(), name: "Desk".into(), summary: "ok".into(), failed: false, ts: 102 };
        core.queue_bot_reply(reply("1"));
        core.queue_bot_reply(reply("2"));
        fake.silence.until(200);
        let poll = |ack: Option<&str>, now| core.handle("phone", Request::BotReplies { ack: ack.map(Into::into) }, now);
        assert_eq!(poll(Some("1"), 150), Response::BotReplies { replies: vec![] }, "what the phone has is still taken off");
        assert_eq!(poll(None, 200), Response::BotReplies { replies: vec![reply("2")] });
    }

    #[test]
    fn bot_replies_persist_bounded_with_ttl_across_restart() {
        let dir = tempfile::tempdir().unwrap();
        let t = now();
        let (core, _) = core_in(dir.path());
        paired_phone(&core, false);
        assert!(core.queue_bot_reply(BotReply {
            id: "expired".into(),
            name: "Old".into(),
            summary: "stale".into(),
            failed: false,
            ts: t.saturating_sub(BOT_REPLY_TTL_SECS + 10),
        }));
        for i in 0..35 {
            assert!(core.queue_bot_reply(BotReply {
                id: format!("run-{i}"),
                name: "Bot".into(),
                summary: format!("msg {i}"),
                failed: false,
                ts: t,
            }));
        }
        drop(core);

        let (reloaded, _) = core_in(dir.path());
        let Response::BotReplies { replies } =
            reloaded.handle("phone", Request::BotReplies { ack: None }, t)
        else {
            panic!("expected bot replies");
        };
        assert_eq!(replies.len(), MAX_BOT_REPLIES);
        assert_eq!(replies.first().unwrap().id, "run-3");
        assert_eq!(replies.last().unwrap().id, "run-34");

        // Ack only through run-10 and confirm the remainder survives another restart.
        let Response::BotReplies { replies: remaining } = reloaded.handle(
            "phone",
            Request::BotReplies {
                ack: Some("run-10".into()),
            },
            t,
        ) else {
            panic!("expected bot replies");
        };
        assert_eq!(remaining.len(), 24);
        assert_eq!(remaining.first().unwrap().id, "run-11");
        drop(reloaded);

        let (reloaded2, _) = core_in(dir.path());
        let Response::BotReplies { replies: after_restart } =
            reloaded2.handle("phone", Request::BotReplies { ack: None }, t)
        else {
            panic!("expected bot replies");
        };
        assert_eq!(after_restart, remaining);
        // Revoking removes persisted replies too.
        reloaded2.revoke("phone").unwrap();
        drop(reloaded2);
        let (reloaded3, _) = core_in(dir.path());
        assert!(!dir.path().join("remote-bot-replies.json").as_os_str().is_empty());
        assert!(matches!(
            reloaded3.handle("phone", Request::BotReplies { ack: None }, t),
            Response::Error { code, .. } if code == "unauthorized"
        ));
        let stored: HashMap<String, Vec<BotReply>> = serde_json::from_str(
            &std::fs::read_to_string(dir.path().join("remote-bot-replies.json")).unwrap(),
        )
        .unwrap();
        assert!(!stored.contains_key("phone"));
    }

    #[test]
    fn call_requests_require_terminal_access() {
        let dir = tempfile::tempdir().unwrap();
        let (core, fake) = core_in(dir.path());
        paired_phone(&core, false);
        for req in [
            Request::CallStart { project: None, incoming_id: None },
            Request::CallSay { call_id: "call-1".into(), text: "hej".into() },
            Request::CallEnd { call_id: "call-1".into() },
            Request::PendingCalls,
        ] {
            assert!(matches!(
                core.handle("phone", req, 102),
                Response::Error { code, .. } if code == "forbidden"
            ));
        }
        assert!(fake.started.lock().unwrap().is_empty());
        assert!(fake.said.lock().unwrap().is_empty());
        // An unpaired device is turned away before anything else.
        assert!(matches!(start(&core, "stranger", 102), Response::Error { code, .. } if code == "unauthorized"));
    }

    #[test]
    fn call_lifecycle_belongs_to_the_device_that_started_it() {
        let dir = tempfile::tempdir().unwrap();
        let (core, fake) = core_in(dir.path());
        paired_phone(&core, true);
        let Response::CallStarted { call_id, project, greeting, .. } = start(&core, "phone", 110) else {
            panic!("call did not start")
        };
        assert_eq!((call_id.as_str(), project.as_deref(), greeting), ("call-1", Some("/p/app"), None));
        assert_eq!(
            core.handle("phone", Request::CallSay { call_id: call_id.clone(), text: "hej".into() }, 111),
            Response::CallReply { call_id: call_id.clone(), text: "echo: hej".into() }
        );
        // Another paired device cannot speak into, or hang up, this call.
        let (tok, _) = core.issue_token(100);
        core.handle("tablet", Request::Pair { token: tok, name: "Tablet".into() }, 101);
        core.set_terminal_access("tablet", true).unwrap();
        for req in [
            Request::CallSay { call_id: call_id.clone(), text: "x".into() },
            Request::CallEnd { call_id: call_id.clone() },
        ] {
            assert!(matches!(core.handle("tablet", req, 112), Response::Error { code, .. } if code == "no_call"));
        }
        assert_eq!(fake.said.lock().unwrap().len(), 1);
        assert!(matches!(
            core.handle("phone", Request::CallSay { call_id: "call-9".into(), text: "x".into() }, 112),
            Response::Error { code, .. } if code == "no_call"
        ));
        // Blank text goes on waiting for the turn that timed out.
        assert_eq!(
            core.handle("phone", Request::CallSay { call_id: call_id.clone(), text: "".into() }, 112),
            Response::CallReply { call_id: call_id.clone(), text: "late reply".into() }
        );
        assert!(matches!(
            core.handle("phone", Request::CallSay { call_id: call_id.clone(), text: "x".repeat(MAX_TEXT + 1) }, 112),
            Response::Error { code, .. } if code == "too_long"
        ));
        assert!(matches!(
            core.handle("phone", Request::CallSay { call_id: call_id.clone(), text: "slow".into() }, 112),
            Response::Error { code, .. } if code == "timeout"
        ));
        let Response::CallReply { text, .. } =
            core.handle("phone", Request::CallSay { call_id: call_id.clone(), text: "long".into() }, 113)
        else {
            panic!("no reply")
        };
        assert!(text.len() <= MAX_CALL_REPLY && text.ends_with("..."), "reply is cut at the limit");
        assert_eq!(
            core.handle("phone", Request::CallEnd { call_id: call_id.clone() }, 114),
            Response::CallEnded
        );
        assert_eq!(*fake.ended.lock().unwrap(), vec![call_id.clone()]);
        assert!(matches!(
            core.handle("phone", Request::CallSay { call_id, text: "x".into() }, 115),
            Response::Error { code, .. } if code == "no_call"
        ));
    }

    #[test]
    fn call_start_failures_do_not_open_a_call() {
        let dir = tempfile::tempdir().unwrap();
        let (core, fake) = core_in(dir.path());
        paired_phone(&core, true);
        assert!(matches!(
            core.handle("phone", Request::CallStart { project: Some("/nope".into()), incoming_id: None }, 110),
            Response::Error { code, message } if code == "call" && message.contains("known projects")
        ));
        assert!(core.calls.lock().unwrap().is_empty());
        assert!(fake.started.lock().unwrap().is_empty());
    }

    #[test]
    fn calls_are_capped_and_idle_ones_are_hung_up() {
        let dir = tempfile::tempdir().unwrap();
        let (core, fake) = core_in(dir.path());
        paired_phone(&core, true);
        for _ in 0..MAX_CALLS {
            assert!(matches!(start(&core, "phone", 200), Response::CallStarted { .. }));
        }
        assert!(matches!(start(&core, "phone", 201), Response::Error { code, .. } if code == "busy"));
        assert_eq!(fake.started.lock().unwrap().len(), MAX_CALLS, "no thread was opened over the cap");
        // Later the old ones count as abandoned and make room.
        let later = 200 + CALL_IDLE_SECS;
        assert!(matches!(start(&core, "phone", later), Response::CallStarted { .. }));
        assert_eq!(fake.ended.lock().unwrap().len(), MAX_CALLS);
    }

    #[test]
    fn abandoned_calls_are_reaped_without_a_new_call_start() {
        let dir = tempfile::tempdir().unwrap();
        let (core, fake) = core_in(dir.path());
        paired_phone(&core, true);
        assert!(matches!(start(&core, "phone", 200), Response::CallStarted { .. }));
        assert!(!core.reap_idle_calls(200 + CALL_IDLE_SECS - 1));
        assert!(core.reap_idle_calls(200 + CALL_IDLE_SECS));
        assert_eq!(fake.ended.lock().unwrap().len(), 1);
        assert!(core.calls.lock().unwrap().is_empty());
    }

    #[test]
    fn a_ring_can_be_peeked_without_taking_it() {
        let p = PendingCalls::default();
        p.push(PendingCall {
            id: "a".into(),
            agent: "claude".into(),
            title: "t".into(),
            reason: "r".into(),
            project: None,
            initial_prompt: None,
            ts: 100,
        });
        assert!(p.peek("a", 101).is_some());
        assert!(p.peek("a", 101).is_some(), "peeking leaves it ringing");
        assert!(p.take("a", 101).is_some());
        assert!(p.peek("a", 101).is_none());
    }

    #[test]
    fn revoking_or_cutting_access_hangs_up_the_calls() {
        let dir = tempfile::tempdir().unwrap();
        let (core, fake) = core_in(dir.path());
        paired_phone(&core, true);
        assert!(matches!(start(&core, "phone", 110), Response::CallStarted { .. }));
        assert!(core.set_terminal_access("phone", false).unwrap());
        assert_eq!(fake.ended.lock().unwrap().len(), 1);
        assert!(core.set_terminal_access("phone", true).unwrap());
        assert!(matches!(start(&core, "phone", 111), Response::CallStarted { .. }));
        assert!(core.revoke("phone").unwrap());
        assert_eq!(fake.ended.lock().unwrap().len(), 2);
        assert!(core.calls.lock().unwrap().is_empty());
    }

    #[test]
    fn desktop_ring_is_listed_answered_and_declined() {
        let dir = tempfile::tempdir().unwrap();
        let (core, fake) = core_in(dir.path());
        paired_phone(&core, true);
        assert!(matches!(
            core.handle("phone", Request::PendingCalls, 102),
            Response::PendingCalls { calls } if calls.len() == 1 && calls[0].id == "ring-1"
        ));
        let Response::CallStarted { greeting, .. } = core.handle(
            "phone",
            Request::CallStart { project: None, incoming_id: Some("ring-1".into()) },
            103,
        ) else {
            panic!("ring was not answered")
        };
        assert_eq!(greeting.as_deref(), Some("Cześć, tu agent"));
        assert_eq!(fake.started.lock().unwrap()[0].1.as_deref(), Some("ring-1"));
        // Hanging up the ring id itself declines it.
        assert_eq!(
            core.handle("phone", Request::CallEnd { call_id: "ring-1".into() }, 104),
            Response::CallEnded
        );
        assert_eq!(*fake.declined.lock().unwrap(), vec!["ring-1".to_string()]);
        assert!(matches!(
            core.handle("phone", Request::CallEnd { call_id: "ring-2".into() }, 104),
            Response::Error { code, .. } if code == "no_call"
        ));
    }

    #[test]
    fn call_wire_format_is_camel_case() {
        let req: Request = serde_json::from_str(
            r#"{"type":"callStart","project":"/p","incomingId":"r1"}"#,
        )
        .unwrap();
        assert_eq!(req, Request::CallStart { project: Some("/p".into()), incoming_id: Some("r1".into()) });
        let bare: Request = serde_json::from_str(r#"{"type":"callStart"}"#).unwrap();
        assert_eq!(bare, Request::CallStart { project: None, incoming_id: None });
        let say: Request = serde_json::from_str(r#"{"type":"callSay","callId":"c","text":"t"}"#).unwrap();
        assert_eq!(say, Request::CallSay { call_id: "c".into(), text: "t".into() });
        assert_eq!(
            serde_json::to_value(Response::CallReply { call_id: "c".into(), text: "t".into() }).unwrap(),
            serde_json::json!({"type":"callReply","callId":"c","text":"t"})
        );
        assert_eq!(
            serde_json::to_value(Response::CallStarted { call_id: "c".into(), project: None, greeting: None, can: vec![] }).unwrap(),
            serde_json::json!({"type":"callStarted","callId":"c","project":null,"greeting":null})
        );
        assert_eq!(serde_json::to_value(Response::CallEnded).unwrap(), serde_json::json!({"type":"callEnded"}));
    }

    #[test]
    fn pending_calls_expire_and_are_taken_once() {
        let ring = |id: &str, ts: u64| PendingCall {
            id: id.into(),
            agent: "claude".into(),
            title: "t".into(),
            reason: "r".into(),
            project: None,
            initial_prompt: None,
            ts,
        };
        let p = PendingCalls::default();
        p.push(ring("a", 100));
        assert_eq!(p.list(100 + PENDING_CALL_TTL_SECS - 1).len(), 1);
        assert!(p.take("a", 100 + PENDING_CALL_TTL_SECS).is_none(), "an old ring is gone");
        p.push(ring("b", 200));
        assert!(p.take("b", 201).is_some());
        assert!(p.take("b", 201).is_none(), "answered once");
        for i in 0..(MAX_PENDING_CALLS + 3) {
            p.push(ring(&format!("c{i}"), 300));
        }
        assert_eq!(p.list(300).len(), MAX_PENDING_CALLS);
        assert_eq!(p.list(300).last().unwrap().id, format!("c{}", MAX_PENDING_CALLS + 2));
    }

    #[test]
    fn turn_waiter_returns_the_text_or_why_it_failed() {
        let w = Arc::new(TurnWaiter::default());
        w.begin().unwrap();
        assert_eq!(w.begin(), Err("busy".into()), "one turn at a time");
        let w2 = w.clone();
        let t = std::thread::spawn(move || {
            w2.push("Dzień ");
            w2.push("dobry. ");
            w2.finish(false);
        });
        assert_eq!(w.wait(Duration::from_secs(5)), Ok("Dzień dobry.".into()));
        t.join().unwrap();

        w.begin().unwrap();
        assert_eq!(w.wait(Duration::from_millis(10)), Err("timeout".into()));
        assert!(w.running(), "a timed-out turn is still running");
        assert_eq!(w.begin(), Err("busy".into()));
        w.push("spóźniona odpowiedź");
        w.finish(false);
        assert_eq!(w.wait(Duration::from_secs(1)), Ok("spóźniona odpowiedź".into()), "waiting again collects it");
        assert!(!w.running());
        w.begin().unwrap();
        w.fail("agent crashed".into());
        w.finish(false);
        assert_eq!(w.wait(Duration::from_secs(1)), Err("agent crashed".into()));
        w.begin().unwrap();
        w.finish(true);
        assert_eq!(w.wait(Duration::from_secs(1)), Err("interrupted".into()));
    }

    #[test]
    fn a_finished_uncollected_turn_does_not_block_the_call() {
        let w = TurnWaiter::default();
        w.begin().unwrap();
        assert_eq!(w.wait(Duration::from_millis(10)), Err("timeout".into()));
        w.push("odpowiedź");
        w.finish(false); // ends later, nobody collects
        for _ in 0..3 {
            w.begin().expect("the finished turn is discarded");
            w.push("x");
            w.finish(false);
        }
    }

    #[test]
    fn only_one_waiter_gets_the_reply() {
        let w = Arc::new(TurnWaiter::default());
        w.begin().unwrap();
        let (a, b) = (w.clone(), w.clone());
        let ta = std::thread::spawn(move || a.wait(Duration::from_secs(2)));
        std::thread::sleep(Duration::from_millis(50));
        assert_eq!(b.wait(Duration::from_secs(2)), Err("collecting".into()), "a second waiter is turned away");
        w.push("pełna odpowiedź");
        w.finish(false);
        assert_eq!(ta.join().unwrap(), Ok("pełna odpowiedź".into()));
        assert_eq!(w.wait(Duration::from_millis(10)), Err("no turn is running".into()));
    }

    #[test]
    fn the_hard_limit_needs_no_waiter() {
        let w = TurnWaiter::default();
        w.begin().unwrap();
        let turn = w.turn();
        assert!(w.limit_reached(turn, Duration::from_millis(20)), "still running at the limit");
        w.finish(false);
        assert!(!w.limit_reached(turn, Duration::from_millis(20)), "a finished turn is left alone");
        w.begin().unwrap();
        assert!(!w.limit_reached(turn, Duration::from_millis(20)), "an older turn's watchdog ignores a newer turn");
    }

    #[test]
    fn call_project_must_be_a_known_folder() {
        let dir = tempfile::tempdir().unwrap();
        let known = dir.path().join("app");
        let other = dir.path().join("other");
        std::fs::create_dir_all(&known).unwrap();
        std::fs::create_dir_all(&other).unwrap();
        let allowed = vec![known.clone()];
        assert_eq!(
            resolve_call_project(known.to_str().unwrap(), &allowed).unwrap(),
            known.canonicalize().unwrap()
        );
        assert!(resolve_call_project(other.to_str().unwrap(), &allowed).is_err());
        assert!(resolve_call_project(dir.path().join("missing").to_str().unwrap(), &allowed).is_err());
        // A symlink into a known folder resolves to it; one out of it is refused.
        #[cfg(unix)]
        {
            let link = dir.path().join("link");
            std::os::unix::fs::symlink(&other, &link).unwrap();
            assert!(resolve_call_project(link.to_str().unwrap(), &allowed).is_err());
        }
    }

    #[tokio::test]
    async fn a_call_round_trips_over_loopback() {
        let dir = tempfile::tempdir().unwrap();
        let (core, fake) = core_in(dir.path());
        let server = Remote::serve(local_endpoint(SecretKey::generate()).await, core.clone());
        let addr = server.endpoint.addr();
        let (token, _) = core.issue_token(now());
        let phone = local_endpoint(SecretKey::generate()).await;
        let conn = phone.connect(addr, ALPN).await.unwrap();
        call(&conn, &Request::Pair { token, name: "Phone".into() }).await.unwrap();
        assert!(core.set_terminal_access(&phone.id().to_string(), true).unwrap());

        let Response::CallStarted { call_id, .. } = call(
            &conn,
            &Request::CallStart { project: Some("/p/app".into()), incoming_id: None },
        )
        .await
        .unwrap() else {
            panic!("no call")
        };
        assert_eq!(
            call(&conn, &Request::CallSay { call_id: call_id.clone(), text: "Cześć".into() }).await.unwrap(),
            Response::CallReply { call_id: call_id.clone(), text: "echo: Cześć".into() }
        );
        assert_eq!(call(&conn, &Request::CallEnd { call_id }).await.unwrap(), Response::CallEnded);
        assert_eq!(fake.ended.lock().unwrap().len(), 1);
        conn.close(0u32.into(), b"bye");
        phone.close().await;
        server.shutdown().await;
    }

    // ---- review round 5a: authorization, locks, ring claims, turn ownership ----

    /// A bridge whose `call_start` / `call_say` can be paused to interleave other requests.
    struct Slow {
        ring: PendingCalls,
        gate: std::sync::Barrier,
        pause_start_for: Mutex<Option<String>>,
        pause_say: AtomicBool,
        ended: Mutex<Vec<String>>,
        committed: Mutex<Vec<String>>,
        on_start: Mutex<Option<Box<dyn Fn() + Send + Sync>>>,
    }

    impl Slow {
        fn new() -> Arc<Self> {
            Arc::new(Self {
                ring: PendingCalls::default(),
                gate: std::sync::Barrier::new(2),
                pause_start_for: Mutex::new(None),
                pause_say: AtomicBool::new(false),
                ended: Mutex::default(),
                committed: Mutex::default(),
                on_start: Mutex::new(None),
            })
        }
    }

    impl Bridge for Slow {
        fn sessions(&self) -> Vec<RemoteSession> {
            vec![]
        }
        fn read_lines(&self, _: &str, _: u32) -> Result<String, String> {
            unreachable!()
        }
        fn send_text(&self, _: &str, _: &str) -> Result<(), String> {
            unreachable!()
        }
        fn permissions(&self) -> Vec<PermissionRequest> {
            vec![]
        }
        fn answer_permission(&self, _: &str, _: bool) -> Result<(), String> {
            unreachable!()
        }
        fn call_start(&self, project: Option<&str>, incoming: Option<&str>) -> Result<StartedCall, String> {
            if let Some(f) = self.on_start.lock().unwrap().as_ref() {
                f();
            }
            let id = match incoming {
                Some(ring) => {
                    // The AppBridge shape: look at the ring, open slowly, then claim that very offer.
                    let seen = self.ring.peek(ring, 1).ok_or("that call is no longer ringing")?;
                    if self.pause_start_for.lock().unwrap().as_deref() == Some(ring) {
                        self.gate.wait();
                        self.gate.wait();
                    }
                    self.ring.take_exact(&seen, 1).ok_or("that call is no longer ringing")?;
                    "answer".to_string()
                }
                None => project.unwrap_or("home").to_string(),
            };
            Ok(StartedCall { call_id: id, project: None, greeting: None })
        }
        fn call_say(&self, _: &str, _: &str) -> Result<String, String> {
            if self.pause_say.load(Ordering::SeqCst) {
                self.gate.wait();
                self.gate.wait();
            }
            Ok("completed before the hangup".into())
        }
        fn call_end(&self, id: &str) {
            self.ended.lock().unwrap().push(id.into());
        }
        fn call_committed(&self, incoming: &str) {
            self.committed.lock().unwrap().push(incoming.into());
        }
    }

    fn slow_core(dir: &Path) -> (Arc<Core>, Arc<Slow>) {
        let bridge = Slow::new();
        let core = Core::new(DeviceStore::load(&dir.join("d.json")), bridge.clone(), Box::new(|_| {}));
        paired_phone(&core, true);
        (core, bridge)
    }

    fn ring(id: &str, title: &str, ts: u64) -> PendingCall {
        PendingCall {
            id: id.into(),
            agent: "claude".into(),
            title: title.into(),
            reason: String::new(),
            project: None,
            initial_prompt: None,
            ts,
        }
    }

    #[test]
    fn review_locked_desk_refuses_typing_approvals_and_calls() {
        let dir = tempfile::tempdir().unwrap();
        let (core, fake) = core_in(dir.path());
        paired_phone(&core, true);
        let Response::CallStarted { call_id, .. } = start(&core, "phone", 110) else { panic!("call") };
        fake.locked.store(true, Ordering::SeqCst);
        for req in [
            Request::SendText { slug: "app-1234".into(), text: "rm -rf /\n".into() },
            Request::AnswerPermission { id: "app-1234".into(), allow: true },
            Request::CallStart { project: None, incoming_id: None },
            Request::CallSay { call_id: call_id.clone(), text: "hej".into() },
        ] {
            assert!(
                matches!(core.handle("phone", req, 111), Response::Error { code, .. } if code == "locked"),
                "a locked desk refuses it"
            );
        }
        assert!(fake.sent.lock().unwrap().is_empty(), "nothing typed");
        assert!(fake.answers.lock().unwrap().is_empty(), "nothing approved");
        assert!(fake.said.lock().unwrap().is_empty(), "no new turn");
        // Hanging up and reading stay possible: the terminals are intentionally visible.
        assert!(matches!(core.handle("phone", Request::ReadLines { slug: "app-1234".into(), lines: 5 }, 112), Response::Lines { .. }));
        assert!(matches!(core.handle("phone", Request::CallEnd { call_id }, 113), Response::CallEnded));
        fake.locked.store(false, Ordering::SeqCst);
        assert!(matches!(
            core.handle("phone", Request::SendText { slug: "app-1234".into(), text: "ls".into() }, 114),
            Response::Sent
        ));
    }

    #[test]
    fn review_pair_again_ends_calls_and_resets_access() {
        let dir = tempfile::tempdir().unwrap();
        let (core, fake) = core_in(dir.path());
        paired_phone(&core, true);
        assert!(matches!(start(&core, "phone", 110), Response::CallStarted { .. }));
        let (token, _) = core.issue_token(111);
        assert_eq!(
            core.handle("phone", Request::Pair { token, name: "same phone".into() }, 112),
            Response::Paired
        );
        assert!(!core.status()[0].device.terminal_access, "pairing again starts without access");
        assert_eq!(fake.ended.lock().unwrap().len(), 1, "the call it held is hung up");
        assert!(core.calls.lock().unwrap().is_empty());
    }

    #[test]
    fn review_reply_is_not_released_after_revocation() {
        let dir = tempfile::tempdir().unwrap();
        let (core, bridge) = slow_core(dir.path());
        assert!(matches!(start(&core, "phone", 110), Response::CallStarted { .. }));
        bridge.pause_say.store(true, Ordering::SeqCst);
        let c = core.clone();
        let say = std::thread::spawn(move || {
            c.handle("phone", Request::CallSay { call_id: "/p/app".into(), text: "example".into() }, 111)
        });
        bridge.gate.wait();
        core.revoke("phone").unwrap();
        bridge.gate.wait();
        let res = say.join().unwrap();
        assert!(matches!(res, Response::Error { .. }), "reply crossed the revocation: {res:?}");
    }

    #[test]
    fn review_start_that_loses_its_grant_midway_is_hung_up() {
        let dir = tempfile::tempdir().unwrap();
        let (core, bridge) = slow_core(dir.path());
        let c = core.clone();
        // The grant goes away and comes back while the thread is still opening.
        *bridge.on_start.lock().unwrap() = Some(Box::new(move || {
            c.set_terminal_access("phone", false).unwrap();
            c.set_terminal_access("phone", true).unwrap();
        }));
        let res = start(&core, "phone", 110);
        assert!(matches!(res, Response::Error { ref code, .. } if code == "forbidden"), "{res:?}");
        assert!(core.calls.lock().unwrap().is_empty(), "no orphan registered");
        assert_eq!(*bridge.ended.lock().unwrap(), vec!["/p/app".to_string()]);
    }

    #[test]
    fn review_last_slot_claim_is_atomic() {
        let dir = tempfile::tempdir().unwrap();
        let (core, bridge) = slow_core(dir.path());
        assert!(matches!(start(&core, "phone", 110), Response::CallStarted { .. }));
        bridge.ring.push(ring("ring", "offered", 1));
        *bridge.pause_start_for.lock().unwrap() = Some("ring".into());
        let c = core.clone();
        let answering = std::thread::spawn(move || {
            c.handle("phone", Request::CallStart { project: None, incoming_id: Some("ring".into()) }, 111)
        });
        bridge.gate.wait();
        // The answer is slow; an outgoing start wants the last slot meanwhile.
        let competitor = core.handle(
            "phone",
            Request::CallStart { project: Some("other".into()), incoming_id: None },
            112,
        );
        bridge.gate.wait();
        let answer = answering.join().unwrap();
        assert!(
            matches!(competitor, Response::Error { ref code, .. } if code == "busy"),
            "the slot belongs to the answer: {competitor:?}"
        );
        assert!(matches!(answer, Response::CallStarted { .. }), "{answer:?}");
        assert_eq!(*bridge.committed.lock().unwrap(), vec!["ring".to_string()], "handled only after commit");
    }

    #[test]
    fn review_ring_refused_for_busy_keeps_ringing_and_is_not_announced() {
        let dir = tempfile::tempdir().unwrap();
        let (core, bridge) = slow_core(dir.path());
        assert!(matches!(start(&core, "phone", 110), Response::CallStarted { .. }));
        assert!(matches!(
            core.handle("phone", Request::CallStart { project: Some("b".into()), incoming_id: None }, 111),
            Response::CallStarted { .. }
        ));
        bridge.ring.push(ring("ring", "offered", 1));
        let res = core.handle("phone", Request::CallStart { project: None, incoming_id: Some("ring".into()) }, 112);
        assert!(matches!(res, Response::Error { ref code, .. } if code == "busy"), "{res:?}");
        assert!(bridge.ring.peek("ring", 1).is_some(), "nobody lost the ring");
        assert!(bridge.committed.lock().unwrap().is_empty());
    }

    #[test]
    fn review_replaced_ring_must_not_lose_new_call() {
        let list = PendingCalls::default();
        list.push(ring("demo-call-1", "first", 1));
        let seen = list.peek("demo-call-1", 1).unwrap();
        list.push(ring("demo-call-1", "second", 2));
        assert!(list.take_exact(&seen, 2).is_none(), "the replaced offer is gone: nothing to claim");
        assert_eq!(list.peek("demo-call-1", 2).unwrap().title, "second", "the new ring still rings");
    }

    #[test]
    fn review_prior_wait_cannot_receive_next_result() {
        let w = TurnWaiter::default();
        let first = w.begin().unwrap();
        w.push("first");
        w.finish(false);
        // The first caller is delayed before it starts waiting; the next turn begins and ends.
        let second = w.begin().unwrap();
        assert_ne!(first, second);
        w.push("second");
        w.finish(false);
        assert_eq!(w.wait_turn(first, Duration::ZERO), Err("superseded".into()), "old waiter gets nothing");
        assert_eq!(w.wait_turn(second, Duration::ZERO), Ok("second".into()));
    }

    #[test]
    fn review_old_waiter_waking_late_leaves_the_new_turns_waiting_flag() {
        let w = Arc::new(TurnWaiter::default());
        let first = w.begin().unwrap();
        let old = w.clone();
        let waiter = std::thread::spawn(move || old.wait_turn(first, Duration::from_secs(5)));
        std::thread::sleep(Duration::from_millis(50));
        w.finish(false);
        let _ = waiter.join();
        let second = w.begin().unwrap();
        let (a, b) = (w.clone(), w.clone());
        let ta = std::thread::spawn(move || a.wait_turn(second, Duration::from_secs(2)));
        std::thread::sleep(Duration::from_millis(50));
        assert_eq!(b.wait_turn(second, Duration::ZERO), Err("collecting".into()));
        w.push("x");
        w.finish(false);
        assert_eq!(ta.join().unwrap(), Ok("x".into()));
    }

    #[test]
    fn review_a_refused_text_and_a_second_collector_have_their_own_codes() {
        let dir = tempfile::tempdir().unwrap();
        let (core, fake) = core_in(dir.path());
        paired_phone(&core, true);
        let Response::CallStarted { call_id, .. } = start(&core, "phone", 110) else { panic!("call") };
        let say = |text: &str| core.handle("phone", Request::CallSay { call_id: call_id.clone(), text: text.into() }, 111);
        *fake.say_error.lock().unwrap() = Some("busy".into());
        assert!(matches!(say("new words"), Response::Error { code, .. } if code == "busy"));
        *fake.say_error.lock().unwrap() = Some("collecting".into());
        assert!(matches!(say(""), Response::Error { code, .. } if code == "collecting"));
        *fake.say_error.lock().unwrap() = Some("timeout".into());
        assert!(matches!(say(""), Response::Error { code, .. } if code == "timeout"));
    }

    #[test]
    fn review_turn_ids_let_the_watchdog_start_with_its_turn() {
        let w = TurnWaiter::default();
        let turn = w.begin().unwrap();
        assert_eq!(turn, w.turn());
        assert_eq!(w.running_turn(), Some(turn));
        let w = Arc::new(w);
        let watchdog = {
            let w = w.clone();
            std::thread::spawn(move || w.limit_reached(turn, Duration::from_secs(5)))
        };
        std::thread::sleep(Duration::from_millis(30));
        w.cancel(); // the send was refused: the watchdog is released at once
        assert!(!watchdog.join().unwrap());
        assert_eq!(w.running_turn(), None);
    }

    #[test]
    fn review_stopping_remote_access_hangs_up_calls_and_drops_the_pairing_code() {
        let dir = tempfile::tempdir().unwrap();
        let (core, fake) = core_in(dir.path());
        paired_phone(&core, true);
        assert!(matches!(start(&core, "phone", 110), Response::CallStarted { .. }));
        let (token, _) = core.issue_token(111);
        core.shutdown();
        assert_eq!(fake.ended.lock().unwrap().len(), 1, "the call is closed with the service");
        assert!(core.calls.lock().unwrap().is_empty());
        assert!(
            matches!(core.handle("phone", Request::ListSessions, 112), Response::Error { code, .. } if code == "stopped"),
            "late requests are refused"
        );
        core.resume();
        assert!(
            matches!(core.handle("other", Request::Pair { token, name: "x".into() }, 113), Response::Error { code, .. } if code == "token"),
            "an unused code does not survive a restart"
        );
        assert!(matches!(core.handle("phone", Request::ListSessions, 114), Response::Sessions { .. }));
    }

    #[test]
    fn review_call_that_finishes_opening_after_stop_is_hung_up() {
        let dir = tempfile::tempdir().unwrap();
        let (core, bridge) = slow_core(dir.path());
        let c = core.clone();
        *bridge.on_start.lock().unwrap() = Some(Box::new(move || c.shutdown()));
        let res = start(&core, "phone", 110);
        assert!(matches!(res, Response::Error { .. }), "{res:?}");
        assert!(core.calls.lock().unwrap().is_empty());
        assert_eq!(bridge.ended.lock().unwrap().len(), 1);
    }

    #[test]
    fn permission_request_wire_format_carries_the_tool_and_its_input() {
        let p = PermissionRequest {
            id: "a".into(),
            slug: "s".into(),
            message: Some("Write\nfile_path: a.txt".into()),
            tool: Some("Write".into()),
            input: Some("file_path: a.txt".into()),
            input_truncated: false,
            ts: 1,
            agent: Some("codex".into()),
            expires_at: Some(1801),
        };
        let v = serde_json::to_value(&p).unwrap();
        assert_eq!((&v["agent"], &v["expiresAt"]), (&serde_json::json!("codex"), &serde_json::json!(1801)));
        assert_eq!(v["tool"], "Write");
        assert_eq!(v["input"], "file_path: a.txt");
        let old: PermissionRequest = serde_json::from_str(r#"{"id":"a","slug":"s","message":null,"ts":1}"#).unwrap();
        assert_eq!((old.tool, old.input), (None, None), "an older desktop's reply still parses");
    }

    #[test]
    fn review_frame_agreement_with_the_phone_client() {
        // The native client (apps/mobile/native/desk-iroh) must refuse exactly what this side would.
        let client = include_str!("../../../mobile/native/desk-iroh/src/lib.rs");
        let line = client
            .lines()
            .find(|l| l.starts_with("pub const MAX_FRAME"))
            .expect("the client declares its frame limit");
        assert_eq!(MAX_FRAME, 1024 * 1024);
        assert!(line.ends_with("= 1024 * 1024;"), "client: {line}");
    }

    #[test]
    fn call_progress_enforces_ownership_access_lock_and_closed_call() {
        struct ProgressBridge {
            waiter: Arc<TurnWaiter>,
            locked: AtomicBool,
            open: AtomicBool,
        }
        impl Bridge for ProgressBridge {
            fn sessions(&self) -> Vec<RemoteSession> { vec![] }
            fn read_lines(&self, _: &str, _: u32) -> Result<String, String> { Ok(String::new()) }
            fn send_text(&self, _: &str, _: &str) -> Result<(), String> { Ok(()) }
            fn permissions(&self) -> Vec<PermissionRequest> { vec![] }
            fn answer_permission(&self, _: &str, _: bool) -> Result<(), String> { Ok(()) }
            fn locked(&self) -> bool { self.locked.load(Ordering::SeqCst) }
            fn call_capabilities(&self) -> Vec<String> { vec!["progress".into()] }
            fn call_start(&self, _: Option<&str>, _: Option<&str>) -> Result<StartedCall, String> {
                self.open.store(true, Ordering::SeqCst);
                Ok(StartedCall { call_id: "call-p1".into(), project: None, greeting: None })
            }
            fn call_progress(&self, id: &str) -> Result<CallProgress, String> {
                if !self.open.load(Ordering::SeqCst) || id != "call-p1" {
                    return Err("no such call".into());
                }
                Ok(self.waiter.progress())
            }
            fn call_end(&self, _: &str) {
                self.open.store(false, Ordering::SeqCst);
            }
        }

        let dir = tempfile::tempdir().unwrap();
        let waiter = Arc::new(TurnWaiter::default());
        let bridge = Arc::new(ProgressBridge {
            waiter: waiter.clone(),
            locked: AtomicBool::new(false),
            open: AtomicBool::new(false),
        });
        let core = Core::new(DeviceStore::load(&dir.path().join("devices.json")), bridge.clone(), Box::new(|_| {}));
        paired_phone(&core, true);

        let Response::CallStarted { call_id, can, .. } = start(&core, "phone", 110) else {
            panic!("call did not start");
        };
        assert_eq!(can, vec!["progress"]);

        // Active turn reports live activity and partial reply text.
        let _turn = waiter.begin().unwrap();
        waiter.set_activity(Some("Czytam app.ts".into()));
        waiter.push("Pierwsze zdanie. Drugie");
        assert_eq!(
            core.handle("phone", Request::CallProgress { call_id: call_id.clone() }, 111),
            Response::CallProgress {
                call_id: call_id.clone(),
                activity: Some("Czytam app.ts".into()),
                text: Some("Pierwsze zdanie. Drugie".into()),
            }
        );

        // Another paired device cannot read progress of someone else's call ("cudza rozmowa").
        let (tok, _) = core.issue_token(112);
        core.handle("tablet", Request::Pair { token: tok, name: "Tablet".into() }, 113);
        core.set_terminal_access("tablet", true).unwrap();
        assert!(matches!(
            core.handle("tablet", Request::CallProgress { call_id: call_id.clone() }, 114),
            Response::Error { ref code, .. } if code == "no_call"
        ));

        // Locked Desk refuses progress.
        bridge.locked.store(true, Ordering::SeqCst);
        assert!(matches!(
            core.handle("phone", Request::CallProgress { call_id: call_id.clone() }, 115),
            Response::Error { ref code, .. } if code == "locked"
        ));
        bridge.locked.store(false, Ordering::SeqCst);

        // Closed call refuses progress ("zamknięta rozmowa").
        assert_eq!(core.handle("phone", Request::CallEnd { call_id: call_id.clone() }, 116), Response::CallEnded);
        assert!(matches!(
            core.handle("phone", Request::CallProgress { call_id: call_id.clone() }, 117),
            Response::Error { ref code, .. } if code == "no_call"
        ));

        // Revoked access ends the call and refuses progress ("odebrany dostęp").
        let Response::CallStarted { call_id: c2, .. } = start(&core, "phone", 120) else { panic!("start") };
        core.set_terminal_access("phone", false).unwrap();
        assert!(matches!(
            core.handle("phone", Request::CallProgress { call_id: c2 }, 121),
            Response::Error { ref code, .. } if code == "forbidden"
        ));
    }

    #[test]
    fn call_progress_wire_compatibility_old_and_new() {
        // New Desk -> old app: extra `can` field is harmless to an older client schema.
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct OldAppCallStarted {
            #[serde(rename = "type")]
            kind: String,
            call_id: String,
            project: Option<String>,
            greeting: Option<String>,
        }
        let wire = serde_json::to_string(&Response::CallStarted {
            call_id: "c1".into(),
            project: None,
            greeting: Some("Cześć".into()),
            can: vec!["progress".into()],
        })
        .unwrap();
        let old_app: OldAppCallStarted = serde_json::from_str(&wire).unwrap();
        assert_eq!((old_app.kind.as_str(), old_app.call_id.as_str(), old_app.project, old_app.greeting.as_deref()), ("callStarted", "c1", None, Some("Cześć")));

        // Old Desk -> new app: missing `can` deserializes as empty vec.
        let from_old_desk: Response = serde_json::from_str(r#"{"type":"callStarted","callId":"c0","project":null,"greeting":null}"#).unwrap();
        assert_eq!(
            from_old_desk,
            Response::CallStarted { call_id: "c0".into(), project: None, greeting: None, can: vec![] }
        );

        // CallProgress wire round-trip.
        let req: Request = serde_json::from_str(r#"{"type":"callProgress","callId":"c1"}"#).unwrap();
        assert_eq!(req, Request::CallProgress { call_id: "c1".into() });
        assert_eq!(
            serde_json::to_value(Response::CallProgress { call_id: "c1".into(), activity: Some("Czytam".into()), text: None }).unwrap(),
            serde_json::json!({"type":"callProgress","callId":"c1","activity":"Czytam"})
        );
    }

    #[test]
    fn describe_tool_activity_stays_safe_and_concise() {
        let read = describe_tool_activity("Read", r#"{"file_path":"/secret/project/src/cart.ts"}"#);
        assert!(read.contains("cart.ts") && !read.contains("/secret/"), "{read}");
        let secret_bash = describe_tool_activity("Bash", r#"{"command":"curl -H 'Authorization: Bearer SUPERSECRET' https://example.test"}"#);
        assert!(!secret_bash.contains("SUPERSECRET") && !secret_bash.contains("example.test"), "{secret_bash}");
        let test_bash = describe_tool_activity("Bash", r#"{"command":"pnpm test"}"#);
        assert!(test_bash.to_lowercase().contains("test"), "{test_bash}");
    }

    #[test]
    fn rest_caps_before_scheduled_call_and_reports_ringing_state() {
        struct WakeBridge {
            idle: AtomicBool,
            wake: Mutex<Option<u32>>,
            pending: PendingCalls,
        }
        impl Bridge for WakeBridge {
            fn sessions(&self) -> Vec<RemoteSession> { vec![] }
            fn read_lines(&self, _: &str, _: u32) -> Result<String, String> { Ok(String::new()) }
            fn send_text(&self, _: &str, _: &str) -> Result<(), String> { Ok(()) }
            fn permissions(&self) -> Vec<PermissionRequest> { vec![] }
            fn answer_permission(&self, _: &str, _: bool) -> Result<(), String> { Ok(()) }
            fn idle(&self) -> bool { self.idle.load(Ordering::SeqCst) && self.pending.list(now()).is_empty() }
            fn next_wake_secs(&self) -> Option<u32> { *self.wake.lock().unwrap() }
            fn pending_calls(&self) -> Vec<PendingCall> { self.pending.list(now()) }
        }
        let dir = tempfile::tempdir().unwrap();
        let bridge = Arc::new(WakeBridge {
            idle: AtomicBool::new(true),
            wake: Mutex::new(None),
            pending: PendingCalls::default(),
        });
        let core = Core::new(DeviceStore::load(&dir.path().join("devices.json")), bridge.clone(), Box::new(|_| {}));
        paired_phone(&core, true);
        let t = now() + QUIET_SECS + 10;
        let ask = |at: u64| {
            let Response::Done { data } = core.handle(
                "phone",
                Request::Notices { ack: vec![], allowed: true, wait: 0, language: Some("pl".into()), ring_cap: true, ring_blocked: false },
                at,
            ) else { panic!("notices") };
            data
        };

        // Far away scheduled call: full rest (600 s).
        *bridge.wake.lock().unwrap() = Some(3600);
        let d = ask(t);
        assert_eq!(d["rest"], PHONE_REST_SECS);
        assert_eq!(d["ringing"], false);

        // Scheduled call in 240 s: rest shortened to 150 s (wakes 90 s early).
        *bridge.wake.lock().unwrap() = Some(240);
        assert_eq!(ask(t)["rest"], 150);

        // Scheduled call in 100 s: too close (< 60 s after lead), do not rest.
        *bridge.wake.lock().unwrap() = Some(100);
        assert!(ask(t).get("rest").is_none());

        // Active pending ring: never rest and report `ringing: true`.
        *bridge.wake.lock().unwrap() = None;
        bridge.pending.push(PendingCall {
            id: "ring-1".into(), agent: "claude".into(), title: "Bot dzwoni".into(),
            reason: "Wynik".into(), project: None, initial_prompt: None, ts: now(),
        });
        let r = ask(t);
        assert!(r.get("rest").is_none());
        assert_eq!(r["ringing"], true);

        // Polling `PendingCalls` records only OldApp until a newer phone confirms with `CallRinging`.
        assert_eq!(core.push.call_reach("ring-1"), None);
        assert!(matches!(core.handle("phone", Request::PendingCalls, t), Response::PendingCalls { calls } if calls.len() == 1));
        assert_eq!(core.push.call_reach("ring-1"), Some(crate::remote_delivery::CallReach::OldApp));
        assert!(core.push.was_call_reached("ring-1"));

        // New phone confirms active ringing -> upgraded to Confirmed.
        assert!(matches!(
            core.handle("phone", Request::CallRinging { call_id: "ring-1".into(), blocked: false }, t),
            Response::Done { .. }
        ));
        assert_eq!(core.push.call_reach("ring-1"), Some(crate::remote_delivery::CallReach::Confirmed));

        // Backward compatibility: older Android app omits `ringCap` / `ringBlocked` in `Notices` JSON.
        let legacy: Request = serde_json::from_value(serde_json::json!({
            "type": "notices", "ack": [], "allowed": true, "wait": 0, "language": "pl"
        })).unwrap();
        assert_eq!(
            legacy,
            Request::Notices { ack: vec![], allowed: true, wait: 0, language: Some("pl".into()), ring_cap: false, ring_blocked: false }
        );
    }
}
